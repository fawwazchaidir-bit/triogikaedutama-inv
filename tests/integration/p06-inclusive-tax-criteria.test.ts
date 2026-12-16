import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { errorResponse } from "@/server/http";
import type { AppError } from "@/server/errors";

/**
 * P-06 (audit P0): kriteria pajak "harga sudah termasuk PPN" pada invoice ≥ S.
 *   • Service memeriksa konfigurasi pajak baris SETELAH snapshot pajak baris dibekukan (urutan bekukan → ubah status), sehingga pada titik trigger
 *     memeriksa (konfigurasi ATAU snapshot), keduanya sama — kriteria service = trigger.
 *   • Invoice yang sudah terbit tidak dapat diberi baris/snapshot inklusif lewat SQL langsung: pagar rincian invoice (invoice_items_guard) menolaknya.
 */
let fx: Fixtures;
let tick = 0;
let inclusiveId = "";
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const draft = (date: string, tax: string | null) => {
  const base = demiChefInput(fx, { invoiceDate: date });
  return createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, taxConfigId: tax, programStart: date, programEnd: date }] });
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
  inclusiveId = (await prisma.taxConfiguration.create({ data: { code: "PPN-INC", name: "PPN 11% (termasuk)", rateBps: 1100, method: "INCLUSIVE" } })).id;
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("P-06 kriteria pajak inklusif service = trigger", () => {
  it("konfigurasi diubah ke eksklusif setelah draft dibuat: service membekukan snapshot baru lalu lolos (trigger melihat snapshot yang sama)", async () => {
    const d = await draft("2027-01-05", inclusiveId);
    expect((await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: d.id } })).taxSnapshot).toMatchObject({ method: "INCLUSIVE" });
    await prisma.taxConfiguration.update({ where: { id: inclusiveId }, data: { method: "EXCLUSIVE" } });
    expect(await err(issueInvoice(fx.finance, d.id))).toBeNull();
    expect((await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: d.id } })).taxSnapshot).toMatchObject({ method: "EXCLUSIVE" });
  });

  it("invoice terbit tidak dapat diberi snapshot pajak inklusif lewat SQL langsung (409, pagar rincian invoice)", async () => {
    const inv = await issueInvoice(fx.finance, (await draft("2027-01-05", fx.ppnId)).id);
    const e = await prisma.$executeRawUnsafe(`UPDATE invoice_items SET "taxSnapshot" = jsonb_set("taxSnapshot", '{method}', '"INCLUSIVE"') WHERE "invoiceId" = '${inv.id}'`).then(() => null, (x: unknown) => x);
    expect(e).not.toBeNull();
    const res = errorResponse(e);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/^Rincian invoice hanya dapat diubah saat invoice berstatus DRAFT/);
  });
});
