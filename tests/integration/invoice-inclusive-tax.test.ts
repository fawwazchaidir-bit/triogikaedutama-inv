import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice, submitInvoice } from "@/server/services/invoices";
import { errorResponse } from "@/server/http";
import type { AppError } from "@/server/errors";
import { INCLUSIVE_TAX_BLOCKED } from "@/lib/accounting/accrual/accounts";

/**
 * P0-6 (K-13 cabang A, audit B-10): pajak bermetode INCLUSIVE ditolak pada invoice bertanggal ≥ S saat diajukan/diterbitkan (service, galat per
 * kolom `lines.<i>.taxConfigId`) dan oleh trigger `invoices_zz_inclusive_tax` (SQL langsung → 422). Invoice < S tidak terpengaruh.
 */
let fx: Fixtures;
let inclusiveId: string;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const setStart = (d: string | null) => prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: d ? new Date(`${d}T00:00:00.000Z`) : null } });
const draft = (date: string, tax: string | null = inclusiveId, actor = fx.finance) => {
  const base = demiChefInput(fx, { invoiceDate: date });
  return createDraft(actor, { ...base, lines: [{ ...base.lines[0]!, taxConfigId: tax, programStart: date, programEnd: date }] });
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await setStart("2027-01-01");
  inclusiveId = (await prisma.taxConfiguration.create({ data: { code: "PPN-INC", name: "PPN 11% (termasuk)", rateBps: 1100, method: "INCLUSIVE" } })).id;
  // pajak bawaan produk = INCLUSIVE, agar Staf (tanpa hak override) dapat membuat draft berpajak itu
  await prisma.product.update({ where: { id: fx.productId }, data: { taxConfigId: inclusiveId } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("pajak INCLUSIVE pada invoice ≥ S", () => {
  it("service: diajukan & diterbitkan ditolak dengan galat per kolom; invoice < S dan pajak eksklusif tetap boleh", async () => {
    const d = await draft("2027-01-05", inclusiveId, fx.staff);
    const e1 = await err(submitInvoice(fx.staff, d.id));
    expect(e1?.code).toBe("VALIDATION");
    expect(e1?.fieldErrors).toEqual({ "lines.0.taxConfigId": INCLUSIVE_TAX_BLOCKED });
    expect(e1?.message).toBe(`${INCLUSIVE_TAX_BLOCKED} (baris 1)`);
    const e2 = await err(issueInvoice(fx.finance, d.id));
    expect(e2?.code).toBe("VALIDATION");
    expect(e2?.fieldErrors?.["lines.0.taxConfigId"]).toBe(INCLUSIVE_TAX_BLOCKED);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: d.id } })).status).toBe("DRAFT");
    // invoice bertanggal sebelum S tidak terpengaruh
    setDay("2026-12-20");
    const old = await draft("2026-12-20");
    expect((await issueInvoice(fx.finance, old.id)).status).toBe("ISSUED");
    // pajak eksklusif ≥ S tetap boleh
    setDay("2027-01-05");
    expect((await issueInvoice(fx.finance, (await draft("2027-01-05", fx.ppnId)).id)).status).toBe("ISSUED");
    // buku akrual belum aktif → tidak ditolak
    await setStart(null);
    expect((await issueInvoice(fx.finance, (await draft("2027-01-05")).id)).status).toBe("ISSUED");
  });

  it("sudah diajukan sebelum aturan berlaku → terbit ditolak sebagai konflik (kembalikan ke staf)", async () => {
    await setStart(null);
    const d = await draft("2027-01-05", inclusiveId, fx.staff);
    await submitInvoice(fx.staff, d.id);
    await setStart("2027-01-01");
    const e = await err(issueInvoice(fx.finance, d.id));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.message).toMatch(/Kembalikan ke staf untuk diganti sebelum diterbitkan/);
  });

  it("SQL langsung: transisi ke SUBMITTED/ISSUED ditolak trigger, galat terpetakan 422; invoice < S lolos trigger", async () => {
    const d = await draft("2027-01-05");
    const submitSql = (id: string) => `UPDATE invoices SET status = 'SUBMITTED', "submittedAt" = now(), "submittedById" = '${fx.staff.userId}' WHERE id = '${id}'`;
    const e = await err(prisma.$executeRawUnsafe(submitSql(d.id)));
    expect(String(e)).toMatch(/Pajak 'harga sudah termasuk PPN' tidak dapat dipakai pada invoice bertanggal mulai 2027-01-01 \(keputusan #80; baris 1\)/);
    const res = errorResponse(e);
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/keputusan #80/);
    setDay("2026-12-20");
    const old = await draft("2026-12-20");
    await prisma.$executeRawUnsafe(submitSql(old.id));
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: old.id } })).status).toBe("SUBMITTED");
  });
});
