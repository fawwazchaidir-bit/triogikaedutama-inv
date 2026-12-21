import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { loadAccrualGl } from "@/server/services/accrual-ledger";

/**
 * R6-A2 (A-07): skrip pra-deploy C-14 memakai tanggal batal WIB yang benar (`AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta'`) dan tanggal batal
 * EFEKTIF mesin (GREATEST(tanggal batal, tanggal invoice)). Hasil skrip = persis pembayaran yang diberi diagnostik PAYMENT_AFTER_CANCEL oleh mesin.
 */
const S = "2027-01-01";
let fx: Fixtures;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const script = readFileSync(path.resolve(__dirname, "../../scripts/sql/pra-deploy-c14-bayar-setelah-batal.sql"), "utf8");
/** Pernyataan SELECT dari skrip (baris psql `\echo` dan komentar dibuang). */
const selectSql = script.split("\n").filter((l) => !l.startsWith("\\") && !l.trimStart().startsWith("--")).join("\n").trim().replace(/;$/, "");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-20T05:00:00.000Z"));
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

/** Invoice terbit + satu pembayaran; lalu (lewat SQL, trigger dimatikan — keadaan ini hanya mungkin dari SQL/restore) invoice dibatalkan pada
 *  `cancelledAtUtc` dan pembayaran dipindah ke `payDate`. */
async function paidThenCancelled(invoiceDate: string, cancelledAtUtc: string, payDate: string) {
  const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate, paymentTermDays: 30,
    lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: 1_000_000, discount: 0, taxConfigId: null, programStart: invoiceDate, programEnd: invoiceDate }],
  }))).id);
  const pay = await recordPayment(fx.finance, { invoiceId: inv.id, cashAccountId: fx.bankAcctId, method: "Transfer", amount: 100_000, paymentDate: invoiceDate, reference: `TRF-${randomUUID().slice(0, 6)}`, confirmOpeningDate: true, requestKey: randomUUID() });
  await sql(`ALTER TABLE invoices DISABLE TRIGGER USER`);
  await sql(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try {
    await sql(`UPDATE invoices SET status = 'CANCELLED', "cancelledAt" = '${cancelledAtUtc}', "cancelReason" = 'uji R6-A2' WHERE id = '${inv.id}'`);
    await sql(`UPDATE payments SET "paymentDate" = '${payDate}' WHERE id = '${pay.id}'`);
  } finally {
    await sql(`ALTER TABLE invoices ENABLE TRIGGER USER`);
    await sql(`ALTER TABLE payments ENABLE TRIGGER USER`);
  }
  return { invoiceId: inv.id, paymentId: pay.id };
}

const scriptRows = async () => (await prisma.$queryRawUnsafe<{ pembayaran: string }[]>(selectSql)).map((r) => r.pembayaran).sort();
const engineFlags = async () =>
  (await loadAccrualGl("2027-01-31")).result.diagnostics.filter((d) => d.code === "PAYMENT_AFTER_CANCEL").map((d) => d.sourceId).sort();

describe("R6-A2 skrip pra-deploy C-14", () => {
  it("tidak melanggar menurut mesin → hasil kosong: batal 00.30 WIB (= hari sebelumnya di UTC) lalu bayar hari itu; batal sebelum tanggal invoice", async () => {
    // Batal 11 Jan 00.30 WIB = 10 Jan 17.30 UTC; bayar 11 Jan → tanggal batal WIB 11 Jan, bayar tidak SETELAH-nya.
    await paidThenCancelled("2027-01-05", "2027-01-10 17:30:00", "2027-01-11");
    // Batal 4 Jan (sebelum tanggal invoice 8 Jan) → tanggal batal efektif 8 Jan; bayar 8 Jan tidak setelahnya.
    await paidThenCancelled("2027-01-08", "2027-01-04 03:00:00", "2027-01-08");
    expect(await engineFlags()).toEqual([]);
    expect(await scriptRows()).toEqual([]);
  });

  it("melanggar menurut mesin → muncul di skrip, sama persis dengan diagnostik mesin (batal 23.30 WIB, bayar keesokan harinya)", async () => {
    // Batal 12 Jan 23.30 WIB = 12 Jan 16.30 UTC; bayar 13 Jan > 12 Jan → melanggar.
    const bad = await paidThenCancelled("2027-01-05", "2027-01-12 16:30:00", "2027-01-13");
    await paidThenCancelled("2027-01-08", "2027-01-04 03:00:00", "2027-01-08");
    expect(await engineFlags()).toEqual([bad.paymentId]);
    expect(await scriptRows()).toEqual([bad.paymentId]);
  });

  it("skrip hanya berisi SELECT (tanpa perubahan data)", () => {
    expect(selectSql).toMatch(/^SELECT/);
    expect(script).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|CREATE)\b/i);
  });
});
