import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { AppError } from "@/server/errors";
import { errorResponse } from "@/server/http";
import { createCoaAccount, updateCoaAccount } from "@/server/services/finance-coa";
import { approveVendorBill, createVendor, createVendorBill } from "@/server/services/vendor-bills";
import { createAccrualJournal, createAccrualTemplate } from "@/server/services/accrual-journals";
import { createDraft, issueInvoice } from "@/server/services/invoices";

/**
 * B-16 (P1): pesan trigger yang dapat dicapai lewat aplikasi tidak lagi menjadi "Terjadi kesalahan pada server" (500).
 *   • service bagan akun memeriksa lebih dulu (409 berpesan jelas): akun yang dipakai tagihan pemasok / jurnal / templat penyesuaian akrual;
 *   • bila service kalah balapan, pesan trigger dipetakan `errorResponse` (409/422, tidak peka huruf besar) — disimulasikan lewat SQL langsung.
 */
const S = "2027-01-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
/** Galat Postgres asli dari SQL langsung, lalu dipetakan seperti handler API. */
const viaSql = async (sql: string) => {
  const e = await prisma.$executeRawUnsafe(sql).then(() => null, (x: unknown) => x);
  expect(e, `SQL harus ditolak trigger: ${sql}`).not.toBeNull();
  const res = errorResponse(e);
  return { status: res.status, body: (await res.json()) as { error: { code: string; message: string; fieldErrors?: Record<string, string> } } };
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-20");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2027-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("B-16 akun bagan yang dipakai buku akrual", () => {
  it("dipakai tagihan pemasok: service 409 berpesan jelas; trigger (SQL) 409 dengan pesan trigger utuh", async () => {
    const acc = await createCoaAccount(fx.admin, { code: "5-1910", name: "Honor tambahan", type: "BEBAN", section: "OPERASI", manualEntry: true });
    const v = await createVendor(fx.finance, { name: "CV Mitra" });
    await approveVendorBill(fx.finance, (await createVendorBill(fx.staff, { vendorId: v.id, billNumber: "TG-1", billDate: "2027-01-10", description: "Honor", vatAmount: 0, lines: [{ accountId: acc.id, amount: 900_000 }], proofFileId: await proof(fx.staff) })).id);
    const e = await err(updateCoaAccount(fx.admin, acc.id, { code: "5-1911" }));
    expect([e?.code, e?.message]).toEqual(["CONFLICT", "Akun sudah dipakai tagihan pemasok: kode/jenis tidak dapat diubah. Nonaktifkan lalu buat akun baru."]);
    expect(await err(updateCoaAccount(fx.admin, acc.id, { name: "Honor tambahan (asesor)" }))).toBeNull(); // nama tetap boleh
    const r = await viaSql(`UPDATE coa_accounts SET code = '5-1912' WHERE id = '${acc.id}'`);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", message: "Akun 5-1910 sudah dipakai tagihan pemasok: kode/jenis tidak boleh diubah" });
  });

  it("dipakai jurnal penyesuaian akrual atau templatnya: service 409; trigger 409; pemetaan ke akun kas/bank → 422 per kolom", async () => {
    const accJ = await createCoaAccount(fx.admin, { code: "6-1910", name: "Beban akrual uji", type: "BEBAN", section: "OPERASI", manualEntry: true });
    await createAccrualJournal(fx.finance, { requestKey: randomUUID(), kind: "ACCRUED_EXPENSE", journalDate: "2027-01-15", description: "Listrik Januari",
      lines: [{ accountId: accJ.id, debit: 500_000, credit: 0 }, { accountId: c("2-1400"), debit: 0, credit: 500_000 }] }, { requireKey: true });
    const accT = await createCoaAccount(fx.admin, { code: "6-1920", name: "Beban templat uji", type: "BEBAN", section: "OPERASI", manualEntry: true });
    await createAccrualTemplate(fx.finance, { kind: "ACCRUED_EXPENSE", name: "Honor bulanan", accountId: accT.id, estimatedAmount: 1_000_000 });
    for (const a of [accJ, accT]) {
      const e = await err(updateCoaAccount(fx.admin, a.id, { type: "ASET", code: a.code.replace(/^6/, "1") }));
      expect([e?.code, e?.message], a.code).toEqual(["CONFLICT", "Akun sudah dipakai jurnal/templat penyesuaian akrual: kode/jenis tidak dapat diubah. Nonaktifkan lalu buat akun baru."]);
    }
    const r = await viaSql(`UPDATE coa_accounts SET section = 'INVESTASI' WHERE id = '${accJ.id}'`);
    expect([r.status, r.body.error.message]).toEqual([409, "Akun 6-1910 sudah dipakai jurnal/templat penyesuaian akrual: kode/jenis tidak boleh diubah"]);
    // pemetaan akun bagan yang dipakai jurnal akrual ke akun kas/bank (kalah balapan) → 422 dengan galat per kolom, bukan 500
    const m = await viaSql(`UPDATE cash_accounts SET "coaAccountId" = '${accJ.id}' WHERE id = '${fx.cashAcctId}'`);
    expect(m.status).toBe(422);
    expect(m.body.error.code).toBe("VALIDATION");
    expect(m.body.error.fieldErrors?.coaAccountId).toBe(m.body.error.message);
    expect(m.body.error.message).toMatch(/^Akun /);
  });
});

describe("B-16 pemetaan pesan trigger lain yang dapat dicapai", () => {
  it("templat akrual dengan akun bukan beban (SQL) → 422 per kolom accountId; urutan rencana pengakuan salah → 409 dengan pesan trigger", async () => {
    const t = await createAccrualTemplate(fx.finance, { kind: "ACCRUED_EXPENSE", name: "Sewa alat", accountId: c("6-1300"), estimatedAmount: 750_000 });
    const r = await viaSql(`UPDATE accrual_templates SET "accountId" = '${c("1-1200")}' WHERE id = '${t.id}'`);
    expect([r.status, r.body.error.code]).toEqual([422, "VALIDATION"]);
    expect(r.body.error.message).toMatch(/^Templat beban akrual harus memakai akun beban/);
    expect(r.body.error.fieldErrors).toEqual({ accountId: r.body.error.message });

    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: "2027-01-10", paymentTermDays: 30,
      lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: null, programStart: "2027-01-20", programEnd: "2027-02-10" }],
    }))).id);
    const item = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: inv.id } })).id;
    const p = await viaSql(`INSERT INTO revenue_recognition_plans (id, "invoiceItemId", seq, recognition, "programStart", "programEnd", "effectiveFrom", reason, "createdById")
      VALUES ('${randomUUID()}', '${item}', 5, 'PROGRAM', '2027-02-01', '2027-02-20', '2027-01-21', 'uji urutan', '${fx.finance.userId}')`);
    expect([p.status, p.body.error.code]).toEqual([409, "CONFLICT"]);
    expect(p.body.error.message).toMatch(/^Urutan rencana pengakuan harus 2, bukan 5/);
  });

  it("pemetaan tidak peka huruf besar dan tidak membawa ekor teks Prisma; galat tak dikenal tetap 500", async () => {
    const res = errorResponse(new Error('Raw query failed. Code: `P0001`. Message: `ERROR: AKUN 5-1100 SUDAH DIPAKAI TAGIHAN PEMASOK: kode/jenis tidak boleh diubah` severity: ERROR'));
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect([res.status, body.error.message]).toEqual([409, "AKUN 5-1100 SUDAH DIPAKAI TAGIHAN PEMASOK: kode/jenis tidak boleh diubah"]);
    const unknown = errorResponse(new Error("sesuatu yang tidak dikenal"));
    expect(unknown.status).toBe(500);
  });
});
