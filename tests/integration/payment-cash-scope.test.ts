import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, legacyPayment, makeProof, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { createCashAccount } from "@/server/services/cash-accounts";
import { createEntry } from "@/server/services/cash-entries";
import { createCoaAccount } from "@/server/services/finance-coa";
import { decideReversal } from "@/server/services/reversal-review";
import { getCashFlow } from "@/server/services/finance-statements";
import { loadStmtData } from "@/server/services/finance-data";
import { accountBalance } from "@/lib/accounting/statements";
import { getDashboard } from "@/server/services/dashboard";
import { runReport } from "@/server/services/reports";
import { loadInvoicePaymentCash } from "@/server/services/payment-cash";
import { toCsv, toXlsx } from "@/server/export";
import { PAYMENT_BOOK_STATUS_LABEL } from "@/lib/accounting/payment-cash";

/**
 * LAPORAN PEMBAYARAN & DASHBOARD vs BUKU KAS. Tabel pembayaran adalah RIWAYAT (pembayaran, pembalikan, refund); buku kas memakai aturan tambahan (sebelum saldo awal akun,
 * belum berakun, pembalikan salah catat dilewati). Temuan tinjauan: angka berlabel "penerimaan kas" pada laporan/dashboard dapat berbeda dari buku kas pada rentang yang sama.
 * Yang dijaga di sini, pada rentang 9–12 Nov (contoh invoice 01151): riwayat dan "dihitung sebagai kas" TAMPIL TERPISAH dengan sebab selisihnya, memakai SATU aturan yang sama dengan
 * Arus Kas, pada ruang lingkup yang sama (pembayaran invoice saja), di Rekap Pembayaran, Rekap Bulanan, Dashboard, serta ekspor CSV/Excel.
 */
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const FROM = "2026-11-09", TO = "2026-11-12";
const M = 19_500_000;
let fx: Fixtures;
let bniId = "";

/** Keadaan DATA LAMA: tanggal baris digeser lewat SQL (aplikasi kini menolak pembayaran sebelum saldo awal; pembalik bertanggal hari pencatatan). */
const shift = async (id: string, date: string) => {
  await sql(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try { await sql(`UPDATE payments SET "paymentDate" = '${date}' WHERE id = '${id}'`); } finally { await sql(`ALTER TABLE payments ENABLE TRIGGER USER`); }
};
const invoice = async (o: Record<string, unknown> = {}) =>
  issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-11-02", paymentTermDays: 30, transport: 5_500_000, ...o }))).id); // total Rp19.500.000
const pay = (invoiceId: string, amount: number, date: string, reference: string, accountId: string | null = bniId) =>
  recordPayment(fx.finance, { invoiceId, ...(accountId ? { cashAccountId: accountId } : {}), method: "Transfer", amount, paymentDate: date, reference, confirmOpeningDate: true, requestKey: randomUUID() });

/** Riwayat 9–12 Nov: P9 (9 Nov, sebelum saldo awal BNI 10 Nov) +M · P10 (10 Nov) +M · R11 (11 Nov, pembalik P9) −M · R12 (12 Nov, pembalik P8 yang bertanggal 8 Nov) −M ⇒ neto riwayat Rp0. */
async function buildMisrecord(classify: boolean) {
  const inv = await invoice();
  const p8 = await pay(inv.id, M, "2026-11-10", "P8");
  const r12 = await reversePayment(fx.finance, p8.id, { reason: "Salah catat 8 Nov" });
  await shift(p8.id, "2026-11-08"); await shift(r12.id, "2026-11-12");
  const p9 = await pay(inv.id, M, "2026-11-10", "P9");
  const r11 = await reversePayment(fx.finance, p9.id, { reason: "Salah catat 9 Nov" });
  await shift(p9.id, "2026-11-09"); await shift(r11.id, "2026-11-11");
  const p10 = await pay(inv.id, M, "2026-11-10", "P10");
  if (classify) {
    await decideReversal(fx.finance, r11.id, { kind: "RECORDING_ERROR", reason: "Dibuktikan dari mutasi bank: uang tidak pernah masuk (9 Nov)" });
    await decideReversal(fx.finance, r12.id, { kind: "RECORDING_ERROR", reason: "Dibuktikan dari mutasi bank: uang tidak pernah masuk (8 Nov)" });
  }
  return { inv, p8, r12, p9, r11, p10 };
}

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  const coa = await createCoaAccount(fx.admin, { code: "1-1120", name: "Bank BNI", type: "ASET", section: "OPERASI", manualEntry: false });
  bniId = (await createCashAccount(fx.admin, { name: "Bank BNI", kind: "BANK", coaAccountId: coa.id, openingBalance: 10_000_000, openingDate: "2026-11-10" })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("pembalikan salah catat (contoh 01151, rentang 9–12 Nov)", () => {
  it("SEBELUM diklasifikasikan: pembalik tetap dihitung (perilaku lama) — riwayat Rp0, dihitung sebagai kas −Rp19,5jt, pembayaran pra-saldo-awal tampil terpisah", async () => {
    await buildMisrecord(false);
    const pc = await loadInvoicePaymentCash({ from: FROM, to: TO });
    expect(pc.total.history).toBe(0);
    expect(pc.total.counted).toEqual({ count: 3, amount: -M });      // P10 +M, R11 −M, R12 −M
    expect(pc.total.notCounted.BEFORE_OPENING).toEqual({ count: 1, amount: M });
    expect(pc.total.notCounted.SKIPPED_REVERSAL.count).toBe(0);
    expect(pc.total.difference).toBe(M);
  });

  it("SESUDAH diklasifikasikan salah catat: riwayat tetap Rp0, tetapi DIHITUNG SEBAGAI KAS +Rp19,5jt — dan keduanya tampil terpisah dengan sebab selisih", async () => {
    await buildMisrecord(true);
    const pc = await loadInvoicePaymentCash({ from: FROM, to: TO });
    expect(pc.total.history).toBe(0);
    expect(pc.total.counted).toEqual({ count: 1, amount: M });
    expect(pc.total.notCounted.BEFORE_OPENING).toEqual({ count: 1, amount: M });
    expect(pc.total.notCounted.NO_ACCOUNT).toEqual({ count: 0, amount: 0 });
    expect(pc.total.notCounted.SKIPPED_REVERSAL).toEqual({ count: 2, amount: -2 * M });
    expect(pc.total.history).toBe(pc.total.counted.amount + Object.values(pc.total.notCounted).reduce((a, b) => a + b.amount, 0)); // identitas
    expect(pc.total.difference).toBe(-M);
  });

  it("REKAP PEMBAYARAN: total berlabel NETO RIWAYAT (bukan 'penerimaan kas'), tiap baris punya status 'Di Buku Kas', ringkasan memisahkan yang dihitung dari yang dilewati", async () => {
    await buildMisrecord(true);
    const t = await runReport(fx.finance, "payments", { from: FROM, to: TO });
    expect(t.rows).toHaveLength(4);
    expect(t.totals).toMatchObject({ date: "NETO RIWAYAT PEMBAYARAN INVOICE", amount: 0 });
    expect(JSON.stringify(t)).not.toMatch(/PENERIMAAN KAS BERSIH|Uang Diterima/);
    expect(t.description).toMatch(/RIWAYAT/);
    expect(t.description).toMatch(/Bukan buku kas/);
    const byRef = Object.fromEntries(t.rows.map((r) => [`${r.type}:${r.reference}`, r.book]));
    expect(byRef["Pembayaran:P9"]).toBe(PAYMENT_BOOK_STATUS_LABEL.BEFORE_OPENING);
    expect(byRef["Pembayaran:P10"]).toBe(PAYMENT_BOOK_STATUS_LABEL.COUNTED);
    const reversals = t.rows.filter((r) => r.type === "Pembalikan");
    expect(reversals).toHaveLength(2);
    expect(reversals.every((r) => r.book === PAYMENT_BOOK_STATUS_LABEL.SKIPPED_REVERSAL)).toBe(true);
    const line = (needle: RegExp) => t.summary!.lines.find((l) => needle.test(l.label))!;
    expect(line(/^Neto riwayat/).amount).toBe(0);
    expect(line(/^Dihitung sebagai kas/)).toMatchObject({ amount: M, count: 1 });
    expect(line(/sebelum saldo awal/)).toMatchObject({ amount: M, count: 1 });
    expect(line(/belum berakun/)).toMatchObject({ amount: 0, count: 0 });
    expect(line(/pembalikan salah catat/)).toMatchObject({ amount: -2 * M, count: 2 });
    expect(t.summary!.note).toMatch(/hanya pembayaran invoice/);
    expect(t.summary!.note).toMatch(/Penerimaan dari invoice/);
  });

  it("REKAP BULANAN: kolom riwayat dan 'dihitung sebagai kas' terpisah per bulan dan total tahun (tidak ada kolom 'Penerimaan Kas' ambigu)", async () => {
    await buildMisrecord(true);
    const t = await runReport(fx.finance, "monthly", { from: "2026-11-01", to: "2026-12-31" });
    expect(t.columns.map((c) => c.label)).toEqual(expect.arrayContaining(["Pembayaran Invoice (Riwayat)", "Dihitung sebagai Kas (Buku)", "Selisih (Invoice − Pembayaran)"]));
    expect(t.columns.map((c) => c.label)).not.toContain("Penerimaan Kas");
    const nov = t.rows.find((r) => String(r.period).includes("2026") && !String(r.period).startsWith("TOTAL"))!;
    // seluruh November: P8 (8 Nov) ikut serta → riwayat: +M −M +M −M +M = +M ; dihitung: hanya P10 = +M
    expect(nov).toMatchObject({ received: M, cashCounted: M });
    const year = t.rows.find((r) => String(r.period) === "TOTAL TAHUN 2026")!;
    expect(year).toMatchObject({ received: M, cashCounted: M });
    expect(t.summary!.lines.find((l) => /^Dihitung sebagai kas/.test(l.label))!.amount).toBe(M);
  });

  it("DASHBOARD: angka utama adalah RIWAYAT; 'dihitung sebagai kas' dan sebab selisih disertakan; tren memuat keduanya", async () => {
    await buildMisrecord(true);
    const d = await getDashboard(fx.finance, { from: FROM, to: TO });
    expect(d.receivedAmount).toBe(0);
    expect(d.paymentCash).toEqual({ countedAmount: M, difference: -M, notCounted: { beforeOpening: M, noAccount: 0, skippedReversal: -2 * M } });
    expect(d.trend).toEqual([{ month: "2026-11", invoiced: expect.any(Number), received: 0, cashCounted: M }]);
  });

  it("ARUS KAS (buku) pada rentang yang sama sepakat dengan 'dihitung sebagai kas': Penerimaan dari invoice = +Rp19,5jt; yang tidak masuk saldo = −Rp19,5jt", async () => {
    await buildMisrecord(true);
    const cf = await getCashFlow(fx.finance, { from: FROM, to: TO });
    expect(cf.operating.invoiceReceipts).toBe(M);
    expect(cf.notInBalances).toBe(-M);
  });

  it("TIGA PERMUKAAN SEPAKAT: Rekap Pembayaran = Dashboard = Arus Kas untuk angka yang dihitung; Rekap Pembayaran = Dashboard untuk riwayat", async () => {
    await buildMisrecord(true);
    const [rep, dash, cf] = await Promise.all([
      runReport(fx.finance, "payments", { from: FROM, to: TO }), getDashboard(fx.finance, { from: FROM, to: TO }), getCashFlow(fx.finance, { from: FROM, to: TO }),
    ]);
    const counted = rep.summary!.lines.find((l) => /^Dihitung sebagai kas/.test(l.label))!.amount;
    expect(counted).toBe(dash.paymentCash.countedAmount);
    expect(counted).toBe(cf.operating.invoiceReceipts);
    expect(rep.totals!.amount).toBe(dash.receivedAmount);
  });

  it("EKSPOR: CSV dan Excel memuat ringkasan pemisah yang sama dengan layar", async () => {
    await buildMisrecord(true);
    const t = await runReport(fx.finance, "payments", { from: FROM, to: TO });
    const csv = toCsv(t);
    expect(csv).toContain("Riwayat pembayaran vs uang yang dihitung sebagai kas");
    expect(csv).toContain("Dihitung sebagai kas di buku (pembayaran invoice),1,19500000");
    expect(csv).toContain("Di Buku Kas");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await toXlsx(t)) as unknown as ArrayBuffer);
    const cells: string[] = [];
    wb.worksheets[0]!.eachRow((row) => row.eachCell((c) => cells.push(String(c.value ?? ""))));
    expect(cells).toContain("Riwayat pembayaran vs uang yang dihitung sebagai kas");
    expect(cells.some((c) => c.startsWith("Dihitung sebagai kas di buku"))).toBe(true);
    expect(cells).toContain(PAYMENT_BOOK_STATUS_LABEL.SKIPPED_REVERSAL);
  });
});

describe("ruang lingkup perbandingan: pembayaran invoice saja vs seluruh kas", () => {
  it("'dihitung sebagai kas' sepadan dengan Penerimaan dari invoice, BUKAN dengan seluruh mutasi rekening (yang juga memuat penerimaan lain & pengeluaran)", async () => {
    await buildMisrecord(true);
    // Penerimaan lain +Rp2jt dan pengeluaran −Rp1jt pada BNI, 11 Nov: ikut dalam buku kas, bukan dalam pembayaran invoice.
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-11-11", cashAccountId: bniId, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 2_000_000, description: "Penerimaan lain" });
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-11-11", cashAccountId: bniId, counterAccountId: fx.coa["6-1300"], amount: 1_000_000, description: "Biaya internet", proofFileId: await makeProof(fx.finance) });
    const data = await loadStmtData(TO);
    const bni = data.accounts.find((a) => a.id === bniId)!;
    const movement = accountBalance(bni, data, TO) - bni.openingBalance;                // seluruh mutasi BNI sejak saldo awal
    const dash = await getDashboard(fx.finance, { from: FROM, to: TO });
    const cf = await getCashFlow(fx.finance, { from: FROM, to: TO });
    expect(cf.operating.invoiceReceipts).toBe(dash.paymentCash.countedAmount);          // ruang lingkup SAMA → sepakat
    expect(movement).toBe(dash.paymentCash.countedAmount + 2_000_000 - 1_000_000);       // seluruh kas = invoice + penerimaan lain − pengeluaran
    expect(movement).not.toBe(dash.receivedAmount);                                      // riwayat vs seluruh kas = ruang lingkup berbeda: memang tidak boleh dibandingkan langsung
    const t = await runReport(fx.finance, "payments", { from: FROM, to: TO });
    expect(t.summary!.note).toMatch(/penerimaan lain, pengeluaran, dan transfer/);
  });
});

describe("refund", () => {
  it("refund (negatif, berakun, sesudah saldo awal) dihitung sebagai kas sebesar yang sama: riwayat = dihitung, tanpa selisih; pembalikan refund pun sama", async () => {
    const inv = await invoice();
    const p = await pay(inv.id, M, "2026-11-11", "BAYAR");
    const rf = await refundPayment(fx.finance, p.id, { amount: 4_000_000, cashAccountId: bniId, refundDate: "2026-11-12", method: "Transfer", reason: "Pengembalian sebagian", requestKey: randomUUID() }, { requireKey: true });
    const pc = await loadInvoicePaymentCash({ from: FROM, to: TO });
    expect(pc.total.history).toBe(M - 4_000_000);
    expect(pc.total.counted.amount).toBe(M - 4_000_000);
    expect(pc.total.difference).toBe(0);
    expect(pc.statusById.get(rf.id)).toBe("COUNTED");
    const t = await runReport(fx.finance, "payments", { from: FROM, to: TO });
    expect(t.rows.find((r) => r.type === "Refund")).toMatchObject({ amount: -4_000_000, book: PAYMENT_BOOK_STATUS_LABEL.COUNTED });
    expect((await getDashboard(fx.finance, { from: FROM, to: TO })).paymentCash.difference).toBe(0);
    expect((await getCashFlow(fx.finance, { from: FROM, to: TO })).operating.invoiceReceipts).toBe(M - 4_000_000);
  });

  it("pembayaran pra-saldo-awal yang dikembalikan: refund dihitung (uang benar-benar keluar dari rekening) sedangkan pembayarannya dilewati → selisih ditampilkan, bukan disembunyikan", async () => {
    const inv = await invoice();
    const p = await pay(inv.id, M, "2026-11-10", "LAMA");
    await shift(p.id, "2026-11-09"); // keadaan data lama: pembayaran sebelum saldo awal BNI
    await refundPayment(fx.finance, p.id, { amount: 5_000_000, cashAccountId: bniId, refundDate: "2026-11-12", method: "Transfer", reason: "Pengembalian", requestKey: randomUUID() }, { requireKey: true }).catch(() => null);
    const pc = await loadInvoicePaymentCash({ from: FROM, to: TO });
    expect(pc.total.history).toBe(pc.total.counted.amount + Object.values(pc.total.notCounted).reduce((a, b) => a + b.amount, 0));
    expect(pc.total.notCounted.BEFORE_OPENING.amount).toBe(M);
    const refunds = pc.rows.filter((r) => r.amount < 0);
    for (const r of refunds) expect(pc.statusById.get(r.id)).toBe("COUNTED");
  });
});

describe("pembayaran belum berakun (data lama)", () => {
  it("riwayat memuatnya, 'dihitung sebagai kas' tidak; sebab 'belum berakun' tampil terpisah di laporan, dashboard, dan Arus Kas", async () => {
    const inv = await invoice();
    await legacyPayment(fx.finance, { invoiceId: inv.id, cashAccountId: bniId, paymentDate: "2026-11-11", amount: 5_000_000, method: "Transfer", reference: "TANPA-AKUN", confirmOpeningDate: true }, { unallocated: true });
    await pay(inv.id, 6_000_000, "2026-11-12", "BERAKUN");
    const t = await runReport(fx.finance, "payments", { from: FROM, to: TO });
    expect(t.totals!.amount).toBe(11_000_000);
    expect(t.rows.find((r) => r.reference === "TANPA-AKUN")!.book).toBe(PAYMENT_BOOK_STATUS_LABEL.NO_ACCOUNT);
    expect(t.rows.find((r) => r.reference === "BERAKUN")!.book).toBe(PAYMENT_BOOK_STATUS_LABEL.COUNTED);
    expect(t.summary!.lines.find((l) => /belum berakun/.test(l.label))).toMatchObject({ amount: 5_000_000, count: 1 });
    const d = await getDashboard(fx.finance, { from: FROM, to: TO });
    expect(d.receivedAmount).toBe(11_000_000);
    expect(d.paymentCash).toEqual({ countedAmount: 6_000_000, difference: 5_000_000, notCounted: { beforeOpening: 0, noAccount: 5_000_000, skippedReversal: 0 } });
    const cf = await getCashFlow(fx.finance, { from: FROM, to: TO });
    expect(cf.operating.invoiceReceipts).toBe(6_000_000);
    expect(cf.notInBalances).toBe(5_000_000);
  });
});

describe("filter menyamakan ruang lingkup di semua permukaan", () => {
  it("filter pelanggan (laporan & dashboard) dan nomor invoice (dashboard) membatasi riwayat DAN yang dihitung sebagai kas dengan cara yang sama", async () => {
    const other = await prisma.customer.create({ data: { name: "PT Lain", normalizedName: "lain", cityKey: "sleman", city: "Sleman", address: "Jl. Lain", createdById: fx.admin.userId } });
    const a = await invoice();
    const b = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { customerId: other.id, invoiceDate: "2026-11-02", paymentTermDays: 30, transport: 5_500_000 }))).id);
    await pay(a.id, 7_000_000, "2026-11-11", "A");
    await pay(b.id, 3_000_000, "2026-11-12", "B");
    const all = await getDashboard(fx.finance, { from: FROM, to: TO });
    expect([all.receivedAmount, all.paymentCash.countedAmount]).toEqual([10_000_000, 10_000_000]);
    const onlyOther = await getDashboard(fx.finance, { from: FROM, to: TO, customerId: other.id });
    expect([onlyOther.receivedAmount, onlyOther.paymentCash.countedAmount]).toEqual([3_000_000, 3_000_000]);
    const repOther = await runReport(fx.finance, "payments", { from: FROM, to: TO, customerId: other.id });
    expect(repOther.totals!.amount).toBe(3_000_000);
    expect(repOther.summary!.lines.find((l) => /^Dihitung sebagai kas/.test(l.label))!.amount).toBe(3_000_000);
    const byNumber = await getDashboard(fx.finance, { from: FROM, to: TO, q: a.number! });
    expect([byNumber.receivedAmount, byNumber.paymentCash.countedAmount]).toEqual([7_000_000, 7_000_000]);
  });
});
