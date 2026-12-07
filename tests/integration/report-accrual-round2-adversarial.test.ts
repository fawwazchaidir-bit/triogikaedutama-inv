import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, legacyPayment, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { createEntry, createTransfer } from "@/server/services/cash-entries";
import { createJournal } from "@/server/services/journals";
import { rescheduleInvoice } from "@/server/services/revenue-plans";
import { runStatement } from "@/server/services/finance-statements";
import { getJournalBook } from "@/server/services/finance-ledger";
import { loadAccrualGl } from "@/server/services/accrual-ledger";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import { comparativeRange } from "@/lib/accounting/compare";
import type { ReportTable } from "@/server/export";
import type { AppError } from "@/server/errors";
import { sameEverywhere } from "../helpers/report-formats";

/**
 * ═══════════ LAPORAN AKRUAL · PUTARAN 2 — ADVERSARIAL (docs/RENCANA-AKRUAL.md WP-04) ═══════════
 * Buku dengan data "nakal" di sekitar S = 1 Jun 2026: jurnal manual kas ke piutang sebelum S (di-reset saldo awal), DP pra-S atas invoice ≥ S
 * (uang muka pembuka), PPh dipotong, program lintas S, pembayaran tanpa akun, pembalikan, refund, pembatalan, ubah jadwal, baris tanpa periode
 * (rencana dihapus lewat SQL langsung), transfer, beban. Untuk setiap akhir bulan dan rentang acak:
 *   • pemeriksaan silang neraca akrual (kas I-1, piutang I-3) cocok, neraca & neraca saldo seimbang;
 *   • rekonsiliasi laba: selisih tidak terjelaskan = 0, tanpa akun lain; pendapatan diterima di muka & uang muka = saldo akunnya;
 *   • kolom pembanding = laporan biasa pada rentang pembanding (termasuk yang terpotong S);
 *   • I-1…I-5 pada buku dari pemuat produksi; Staf melihat angka yang sama dengan Finance; layar = CSV = Excel = PDF.
 */
const S = "2026-06-01";
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as AppError | null;
const line = (o: Record<string, unknown>) => ({ ...demiChefInput(fx).lines[0]!, ...o });
const issue = async (day: string, o: Record<string, unknown>) => { setDay(day); return issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: day, paymentTermDays: 30, ...o }))).id); };
const pay = (invoiceId: string, day: string, amount: number, o: Record<string, unknown> = {}) => { setDay(day); return recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate: day, amount, method: "Transfer", ...o }); };

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-03-01");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
  const c = (code: string) => fx.coa[code]!;

  // ── sebelum S ──
  const p1 = await issue("2026-04-10", { lines: [line({ taxConfigId: fx.ppnId, programStart: "2026-05-15", programEnd: "2026-06-30" })] });
  await pay(p1.id, "2026-05-01", 5_000_000, { withholdingAmount: 200_000 });
  setDay("2026-05-10");
  await createJournal(fx.finance, { journalDate: "2026-05-10", description: "Koreksi piutang lama (jurnal manual kas)", lines: [{ accountId: c("1-1300"), debit: 500_000, credit: 0 }, { accountId: c("3-1100"), debit: 0, credit: 500_000 }] });
  await issue("2026-06-10", { downPayment: 2_000_000, dpReceivedDate: "2026-05-20", lines: [line({ quantity: 3, programStart: "2026-06-10", programEnd: "2026-08-20" })] }); // DP pra-S → uang muka pembuka
  setDay("2026-05-25");
  await createEntry(fx.finance, { entryDate: "2026-05-25", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1300"), amount: 300_000, description: "Listrik Mei" });

  // ── sesudah S ──
  const q1 = await issue("2026-06-15", { extraDiscount: 100_000, transport: 250_000, admin: 50_000, lines: [line({ programStart: "2026-07-01", programEnd: "2026-09-30" }), line({ quantity: 2, programStart: "2026-06-20", programEnd: "2026-06-25" })] });
  await pay(q1.id, "2026-07-05", 8_000_000);
  const q2 = await issue("2026-07-01", { lines: [line({ quantity: 1, programStart: "2026-08-01", programEnd: "2026-08-31" })] });
  setDay("2026-07-20");
  await cancelInvoice(fx.finance, q2.id, { reason: "Peserta batal seluruhnya" });
  const q3 = await issue("2026-07-10", { lines: [line({ quantity: 4, taxConfigId: fx.ppnId, programStart: "2026-07-10", programEnd: "2026-07-31" })] });
  const q3p = await pay(q3.id, "2026-07-12", 4_440_000);
  setDay("2026-07-15");
  const q3r = await pay(q3.id, "2026-07-14", 1_000_000, { cashAccountId: fx.cashAcctId, method: "Tunai" });
  await reversePayment(fx.finance, q3r.id, { reason: "Salah catat tunai" });
  setDay("2026-08-03");
  await refundPayment(fx.finance, q3p.id, { amount: 1_110_000, withholdingAmount: 0, refundDate: "2026-08-03", method: "Transfer", cashAccountId: fx.bankAcctId, reason: "Satu peserta batal" });
  const q4 = await issue("2026-08-05", { lines: [line({ quantity: 2, programStart: "2026-08-05", programEnd: "2026-08-06" })] });
  setDay("2026-08-07");
  await legacyPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: q4.id, paymentDate: "2026-08-07", amount: 1_500_000, method: "Transfer" }, { unallocated: true });
  const q5 = await issue("2026-08-15", { lines: [line({ quantity: 1, programStart: "2026-09-01", programEnd: "2026-09-10" })] });
  // baris tanpa rencana (mis. diterbitkan sebelum WP-03 live): hapus rencananya lewat SQL langsung
  await sql(`ALTER TABLE revenue_recognition_plans DISABLE TRIGGER USER`);
  try { await sql(`DELETE FROM revenue_recognition_plans WHERE "invoiceItemId" IN (SELECT id FROM invoice_items WHERE "invoiceId" = '${q5.id}')`); }
  finally { await sql(`ALTER TABLE revenue_recognition_plans ENABLE TRIGGER USER`); }
  setDay("2026-08-20");
  const items = await prisma.invoiceItem.findMany({ where: { invoiceId: q1.id }, orderBy: { lineNo: "asc" } });
  await rescheduleInvoice(fx.finance, q1.id, { reason: "Jadwal diundur", lines: [{ itemId: items[0]!.id, programStart: "2026-07-01", programEnd: "2026-10-15" }] });
  setDay("2026-09-01");
  await createTransfer(fx.finance, { transferDate: "2026-09-01", fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 700_000, description: "Isi kas kecil" });
  setDay("2026-09-12");
  await createEntry(fx.finance, { entryDate: "2026-09-12", cashAccountId: fx.cashAcctId, counterAccountId: c("5-1100"), amount: 650_000, description: "Konsumsi peserta" });
  setDay("2026-10-31");
}, 120_000);
afterEach(() => { setDay("2026-10-31"); });
afterAll(async () => { vi.useRealTimers(); await prisma.$disconnect(); });

const MONTH_ENDS = ["2026-06-01", "2026-06-30", "2026-07-31", "2026-08-31", "2026-09-30", "2026-10-31"];
const accrual = (type: string, q: Record<string, unknown>, who: "finance" | "staff" = "finance") => runStatement(fx[who], type, { ...q, basis: "accrual" });
const find = (t: ReportTable, re: RegExp) => { const r = t.rows.find((x) => re.test(String(x.item))); if (!r) throw new Error(`${re} tidak ada`); return r; };
const noTime = (t: ReportTable) => ({ ...t, generatedAt: "" });

describe("laporan akrual pada data nakal", () => {
  it("I-1…I-5 dari pemuat produksi; diagnosis baris tanpa periode tampil di laporan", async () => {
    const gl = await loadAccrualGl("2026-10-31");
    const dates = [...MONTH_ENDS, "2026-07-12", "2026-07-14", "2026-07-20", "2026-08-03", "2026-08-07"];
    expect(checkAccrualInvariants(gl.input, gl.result, dates)).toEqual([]);
    expect(gl.result.diagnostics.map((d) => d.code)).toEqual(["PLAN_MISSING"]);
    expect(gl.result.opening.subledgerJournals.length).toBe(1); // jurnal manual 1-1300 sebelum S → di-reset
    expect(gl.result.opening.advances.total).toBe(2_000_000);
    expect((await accrual("income-statement", { from: S, to: "2026-08-31" })).description).toMatch(/Perhatian: 1 baris invoice belum berperiode program/);
    expect((await accrual("income-statement", { from: S, to: "2026-08-10" })).description).not.toMatch(/Perhatian/); // invoice q5 terbit 15 Agu
  });

  it("neraca: seimbang + pemeriksaan silang kas & piutang cocok; neraca saldo seimbang — setiap akhir bulan", async () => {
    for (const d of MONTH_ENDS) {
      const bs = await accrual("balance-sheet", { to: d });
      expect(find(bs, /^Selisih \(aset/).amount, d).toBe(0);
      expect(find(bs, /^Selisih kas/).item, d).toBe("Selisih kas (harus 0) ✓ cocok");
      expect(find(bs, /^Selisih piutang/).item, d).toBe("Selisih piutang (harus 0) ✓ cocok");
      const tb = await accrual("trial-balance", { to: d });
      expect(tb.totals!.debit, d).toBe(tb.totals!.credit);
      const dr = await accrual("deferred-revenue", { to: d });
      expect(dr.summary!.lines.at(-1), d).toMatchObject({ amount: 0, label: "Selisih (harus 0) ✓ cocok" });
      const adv = await accrual("customer-advances", { to: d });
      expect(adv.summary!.lines.at(-1), d).toMatchObject({ amount: 0, label: "Selisih (harus 0) ✓ cocok" });
    }
    expect((await accrual("customer-advances", { to: S })).rows.map((r) => r.received)).toEqual([2_000_000]);
  });

  it("rekonsiliasi laba: selisih tidak terjelaskan = 0 per bulan dan rentang panjang; R3c & PPN/PPh muncul sebagai pos", async () => {
    const ranges = [[S, "2026-06-30"], ["2026-07-01", "2026-07-31"], ["2026-08-01", "2026-08-31"], ["2026-09-01", "2026-09-30"], ["2026-10-01", "2026-10-31"], [S, "2026-10-31"], ["2026-06-12", "2026-08-09"]];
    let taxSeen = false;
    for (const [from, to] of ranges) {
      const b = await accrual("profit-bridge", { from, to });
      expect(find(b, /^Selisih tidak terjelaskan/), `${from}..${to}`).toMatchObject({ amount: 0, item: "Selisih tidak terjelaskan (harus 0) ✓ cocok" });
      expect(b.rows.some((r) => /seharusnya tidak ada/.test(String(r.item)))).toBe(false);
      if (find(b, /PPN\/PPh/).amount !== 0) taxSeen = true;
    }
    expect(taxSeen).toBe(true);
    // rentang sebelum S dipotong
    const clamped = await accrual("profit-bridge", { from: "2026-05-01", to: "2026-06-30" });
    expect(clamped.rows).toEqual((await accrual("profit-bridge", { from: S, to: "2026-06-30" })).rows);
  });

  it("pembanding acak = laporan biasa pada rentang pembanding; rentang yang terpotong S diberi label \"sebagian\"", async () => {
    const value = (t: ReportTable) => new Map(t.rows.filter((r) => r.kind !== "head").map((r) => [String(r.item), r.amount]));
    const cases: [string, string, string, "previous" | "year"][] = [
      ["income-statement", "2026-08-01", "2026-08-31", "previous"], ["income-statement", "2026-07-01", "2026-09-30", "previous"],
      ["income-statement", "2026-06-16", "2026-07-15", "previous"], ["income-statement", "2026-07-01", "2026-07-31", "year"],
      ["balance-sheet", "2026-09-01", "2026-09-30", "previous"], ["balance-sheet", "2026-06-02", "2026-06-30", "previous"],
    ];
    for (const [type, from, to, mode] of cases) {
      const cmp = await accrual(type, { from, to, compare: mode });
      const prevRange = comparativeRange(type === "balance-sheet" ? "asof" : "range", from, to, mode);
      if (prevRange.to < S) { expect(cmp.rows.filter((r) => r.amount !== null).every((r) => r.prev === "tidak tersedia"), `${type} ${from}`).toBe(true); continue; }
      const cur = value(await accrual(type, { from, to })), prev = value(await accrual(type, prevRange));
      for (const r of cmp.rows.filter((x) => x.kind !== "head")) {
        expect(r.amount, `${type} ${from} ${r.item}`).toBe(cur.get(String(r.item)) ?? 0);
        expect(r.prev, `${type} ${from} ${r.item}`).toBe(prev.get(String(r.item)) ?? 0);
      }
      if (type === "income-statement" && prevRange.from < S) expect(cmp.compareLabel).toMatch(/sebagian: buku akrual dimulai 1 Juni 2026/);
    }
  });

  it("Staf melihat angka yang sama dengan Finance; layar = CSV = Excel = PDF", async () => {
    for (const [type, q] of [["income-statement", { from: S, to: "2026-10-31" }], ["balance-sheet", { to: "2026-08-31", compare: "previous", from: "2026-08-01" }], ["profit-bridge", { from: S, to: "2026-10-31" }], ["deferred-revenue", { to: "2026-08-31" }], ["customer-advances", { to: S }], ["general-ledger", { accountId: fx.coa["2-1310"]!, from: S, to: "2026-10-31" }]] as const) {
      const fin = await accrual(type, q), staff = await accrual(type, q, "staff");
      expect(noTime(staff)).toEqual(noTime(fin));
      await sameEverywhere(fin, `adv-${type}`);
    }
    const j = await getJournalBook(fx.staff, { basis: "accrual", from: S, to: "2026-10-31", pageSize: 100 });
    expect(j).toEqual(await getJournalBook(fx.finance, { basis: "accrual", from: S, to: "2026-10-31", pageSize: 100 }));
    // WP-05: refund 3 Agu 2026 (≥ S) kini membuat nota kredit otomatis → sumber CREDIT_NOTE ikut muncul.
    expect(new Set(j.items.map((x) => x.source))).toEqual(new Set(["ACCRUAL_OPENING", "INVOICE_ISSUE", "REVENUE_RECOGNITION", "INVOICE_PAYMENT", "CREDIT_NOTE", "INVOICE_CANCEL", "CASH_ENTRY", "TRANSFER"]));
    for (const x of j.items) expect(x.lines.reduce((s, l) => s + l.debit - l.credit, 0)).toBe(0);
  });

  it("tanggal: masa depan ditolak; S dipindah ke tanggal lain → laporan sebelum S baru ditolak, angka dihitung ulang dari S baru", async () => {
    expect(await err(accrual("income-statement", { from: S, to: "2026-11-30" }))).toMatchObject({ code: "VALIDATION", message: "Tanggal akhir tidak boleh di masa depan." });
    try {
      await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2026-08-01T00:00:00.000Z") } });
      expect(await err(accrual("balance-sheet", { to: "2026-07-31" }))).toMatchObject({ message: "Buku akrual dimulai 1 Agustus 2026." });
      const bs = await accrual("balance-sheet", { to: "2026-10-31" });
      expect(find(bs, /^Selisih piutang/).item).toBe("Selisih piutang (harus 0) ✓ cocok");
      expect(find(await accrual("profit-bridge", { from: "2026-08-01", to: "2026-10-31" }), /^Selisih tidak terjelaskan/).amount).toBe(0);
      const gl = await loadAccrualGl("2026-10-31");
      expect(checkAccrualInvariants(gl.input, gl.result, MONTH_ENDS)).toEqual([]);
    } finally {
      await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
    }
  });
});
