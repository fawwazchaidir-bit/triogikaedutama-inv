/**
 * BUKU AKRUAL — saldo awal akrual R0 pada tanggal S (fungsi MURNI). Lihat docs/RENCANA-AKRUAL.md §5.3.
 *
 *  a. PINDAHAN buku kas per S−1: setiap akun neraca → saldonya; total akun laba rugi → 3-2100.
 *  b. PENYESUAIAN akrual (lawan selalu 3-2100):
 *     • Piutang  : invoice terbit < S, tidak batal < S. Piutang = total − Σ s (SEMUA baris riwayat < S, tanpa aturan buku); PPN belum dibayar = pajak − Σ PPN baris < S.
 *                  1-1300 di-RESET ke Σ piutang (selisih terhadap saldo 1-1300 buku kas = jurnal manual kas lama), Cr 2-1210 Σ PPN belum dibayar.
 *     • Pendapatan diterima di muka : Dr 3-2100 / Cr 2-1300 porsi DPP baris invoice < S untuk hari ≥ S (dari rencana pengakuan / inventarisasi).
 *     • Uang muka pelanggan : baris pembayaran < S pada invoice bertanggal ≥ S → Cr 2-1310 Σ s; Dr 2-1210 PPN yang SUDAH DIBUKUKAN buku kas atas baris itu; sisanya Dr 3-2100.
 *     • Utang usaha : 2-1100 di-RESET ke Σ sisa tagihan pemasok pembuka per S−1 (WP-07, bills.ts) + Dr 1-1410 PPN pro-rata atas sisa.
 *     • Beban masih harus dibayar pembuka: jurnal penyesuaian akrual OPENING (WP-06) — dibukukan R6 (adjustments.ts); di sini hanya ringkasannya.
 *     • Beban dibayar di muka: 1-1500 di-RESET ke Σ sisa jadwal prabayar entri < S per S−1 (WP-08, prepaid.ts), lawan 3-2100.
 * Setiap bagian adalah jurnal seimbang tersendiri (sumber ACCRUAL_OPENING) sehingga rinciannya dapat ditampilkan wizard WP-09.
 */
import { CODE_OPENING_EQUITY, trialBalance, type GlAccount, type GlLine } from "../ledger";
import { CODE_VAT_OUT } from "../tax";
import type { OpeningPayableRow } from "./bills";
import type { OpeningPrepaidRow } from "./prepaid";
import { CODE_CUSTOMER_ADVANCE, CODE_DEFERRED_REVENUE, CODE_PAYABLE, CODE_RECEIVABLE } from "./accounts";
import { prevDay } from "./recognition";
import type { AccrualInvoice, AccrualJournal, AccrualLine, AccrualPayment } from "./types";

export { CODE_PAYABLE, CODE_RECEIVABLE }; // kompatibilitas (P2 C-07: sumbernya accounts.ts)

export interface OpeningReceivableRow { invoiceId: string; label: string; total: number; settled: number; receivable: number; tax: number; vatSettled: number; vatUnpaid: number }
export interface OpeningAdvanceRow { invoiceId: string; label: string; settled: number; vatBooked: number }
export interface OpeningDeferredRow { invoiceId: string; itemId: string; amount: number }
export interface SubledgerJournalRow { sourceId: string; label: string; date: string; code: string; debit: number; credit: number }

export interface AccrualOpening {
  date: string;
  transfer: { rows: { accountId: string; code: string; net: number }[]; profitToEquity: number };
  receivable: { rows: OpeningReceivableRow[]; total: number; cashBookBalance: number; adjustment: number; vatUnpaid: number };
  deferred: { rows: OpeningDeferredRow[]; total: number };
  advances: { rows: OpeningAdvanceRow[]; total: number; vatBooked: number };
  payables: { target: number; cashBookBalance: number; adjustment: number };
  /** Tagihan pemasok pembuka (WP-07): sisa per S−1 per tagihan dan bagian PPN masukannya (Dr 1-1410). */
  payableBills: { rows: OpeningPayableRow[]; total: number; vat: number };
  /** Beban masih harus dibayar pembuka (jurnal akrual OPENING yang tidak dibalik): Dr 3-2100 / Cr 2-1400 pada S. */
  accruedExpenses: { rows: { journalId: string; label: string; description: string; amount: number }[]; total: number };
  /** Beban dibayar di muka pembuka (WP-08): sisa per S−1 per entri berjadwal < S → Dr 1-1500 / Cr 3-2100. */
  prepaid: { rows: OpeningPrepaidRow[]; total: number; cashBookBalance: number; adjustment: number };
  /** Jurnal manual kas < S yang menyentuh 1-1300/2-1100: saldonya DIGANTI saldo sub-buku (wizard WP-09 wajib menampilkannya untuk dikonfirmasi). */
  subledgerJournals: SubledgerJournalRow[];
}

export interface OpeningArgs {
  coa: GlAccount[];
  /** Seluruh baris buku kas (`deriveLines`). */
  cashLines: GlLine[];
  startDate: string;
  invoices: AccrualInvoice[];
  payments: AccrualPayment[];
  /** Tanggal batal efektif per invoice (lihat derive.ts). */
  effectiveCancel: ReadonlyMap<string, string | null>;
  /** Sisa ditangguhkan per baris invoice < S pada akhir S−1 (dihitung mesin pengakuan). */
  deferredAtStart: OpeningDeferredRow[];
  /** Jurnal penyesuaian akrual (hanya jenis OPENING yang tidak dibalik diringkas). */
  accrualJournals?: readonly AccrualJournal[];
  /** Tagihan pemasok pembuka (dihitung `planBills`); `vatInId` dipanggil hanya bila ada PPN. */
  payableBills?: { rows: OpeningPayableRow[]; total: number; vat: number };
  vatInId?: () => string;
  /** Jadwal prabayar entri < S (dihitung `planPrepaid`); `prepaidId` dipanggil hanya bila ada sisa. */
  prepaid?: { rows: OpeningPrepaidRow[]; total: number };
  prepaidId?: () => string;
}

const code = (coa: GlAccount[], c: string): string => {
  const a = coa.find((x) => x.code === c);
  if (!a) throw new Error(`Akun sistem ${c} tidak ditemukan di bagan akun`);
  return a.id;
};
const settledOf = (p: AccrualPayment) => p.amount + p.withholding;

export function buildAccrualOpening(args: OpeningArgs): { lines: AccrualLine[]; opening: AccrualOpening } {
  const { coa, cashLines, startDate: S, invoices, payments } = args;
  const eve = prevDay(S);
  const ids = {
    equity: code(coa, CODE_OPENING_EQUITY), receivable: code(coa, CODE_RECEIVABLE), payable: code(coa, CODE_PAYABLE), vat: code(coa, CODE_VAT_OUT),
    deferred: code(coa, CODE_DEFERRED_REVENUE), advance: code(coa, CODE_CUSTOMER_ADVANCE),
  };
  const byId = new Map(coa.map((a) => [a.id, a]));
  const lines: AccrualLine[] = [];
  let seq = 0;
  /** Satu jurnal bagian saldo awal: `legs` bertanda (+ debit, − kredit); lawan 3-2100 menyeimbangkan. */
  const journal = (part: string, label: string, legs: { accountId: string; amount: number; invoiceItemId?: string }[]) => {
    const net = legs.reduce((s, l) => s + l.amount, 0);
    const all = net === 0 ? legs : [...legs, { accountId: ids.equity, amount: -net }];
    for (const l of [...all.filter((x) => x.amount > 0), ...all.filter((x) => x.amount < 0)]) { // sisi debit lebih dulu
      lines.push({
        date: S, order: `0!${String(seq++).padStart(6, "0")}`, source: "ACCRUAL_OPENING", sourceId: `opening:${part}`, sourceLabel: "Saldo awal akrual",
        description: label, accountId: l.accountId, debit: l.amount > 0 ? l.amount : 0, credit: l.amount < 0 ? -l.amount : 0,
        ...(l.invoiceItemId ? { invoiceItemId: l.invoiceItemId } : {}),
      });
    }
  };

  // a. Pindahan buku kas per S−1
  const tb = trialBalance(cashLines, coa, eve);
  const transferRows = tb.rows.filter((r) => r.type !== "PENDAPATAN" && r.type !== "BEBAN").map((r) => ({ accountId: r.accountId, code: r.code, net: r.net }));
  const profitToEquity = -tb.rows.filter((r) => r.type === "PENDAPATAN" || r.type === "BEBAN").reduce((s, r) => s + r.net, 0);
  journal("transfer", `Pindahan saldo buku kas per ${eve}`, transferRows.map((r) => ({ accountId: r.accountId, amount: r.net })));
  const cashBal = (accountId: string) => tb.rows.find((r) => r.accountId === accountId)?.net ?? 0; // debit (+) / kredit (−)

  // b1. Piutang per invoice (riwayat lengkap < S)
  const cancelledBefore = (inv: AccrualInvoice) => { const c = args.effectiveCancel.get(inv.id) ?? null; return c !== null && c < S; };
  const paymentsOf = new Map<string, AccrualPayment[]>();
  for (const p of payments) (paymentsOf.get(p.invoiceId) ?? paymentsOf.set(p.invoiceId, []).get(p.invoiceId)!).push(p);
  const receivableRows: OpeningReceivableRow[] = [];
  for (const inv of invoices) {
    if (inv.invoiceDate >= S || cancelledBefore(inv)) continue;
    const before = (paymentsOf.get(inv.id) ?? []).filter((p) => p.date < S);
    const settled = before.reduce((s, p) => s + settledOf(p), 0);
    const vatSettled = before.reduce((s, p) => s + p.vat, 0);
    receivableRows.push({ invoiceId: inv.id, label: inv.label, total: inv.total, settled, receivable: inv.total - settled, tax: inv.tax, vatSettled, vatUnpaid: inv.tax - vatSettled });
  }
  const receivableTotal = receivableRows.reduce((s, r) => s + r.receivable, 0);
  const vatUnpaid = receivableRows.reduce((s, r) => s + r.vatUnpaid, 0);
  const receivableCash = cashBal(ids.receivable);
  const receivableAdj = receivableTotal - receivableCash;
  journal("receivable", "Piutang usaha per invoice (reset sub-buku) & PPN belum dibayar", [
    { accountId: ids.receivable, amount: receivableAdj }, { accountId: ids.vat, amount: -vatUnpaid },
  ]);

  // b2. Pendapatan diterima di muka (porsi hari ≥ S)
  const deferredRows = args.deferredAtStart.filter((r) => r.amount !== 0);
  const deferredTotal = deferredRows.reduce((s, r) => s + r.amount, 0);
  journal("deferred", "Pendapatan diterima di muka (porsi program ≥ tanggal mulai buku akrual)", deferredRows.map((r) => ({ accountId: ids.deferred, amount: -r.amount, invoiceItemId: r.itemId })));

  // b3. Uang muka pelanggan (diterima < S atas invoice bertanggal ≥ S)
  const vatBookedByPayment = new Map<string, number>();
  for (const l of cashLines) {
    if (l.source !== "INVOICE_PAYMENT" || l.date >= S || l.accountId !== ids.vat) continue;
    vatBookedByPayment.set(l.sourceId, (vatBookedByPayment.get(l.sourceId) ?? 0) + l.credit - l.debit);
  }
  const advanceRows: OpeningAdvanceRow[] = [];
  for (const inv of invoices) {
    if (inv.invoiceDate < S) continue;
    const before = (paymentsOf.get(inv.id) ?? []).filter((p) => p.date < S);
    if (before.length === 0) continue;
    advanceRows.push({ invoiceId: inv.id, label: inv.label, settled: before.reduce((s, p) => s + settledOf(p), 0), vatBooked: before.reduce((s, p) => s + (vatBookedByPayment.get(p.id) ?? 0), 0) });
  }
  const advanceTotal = advanceRows.reduce((s, r) => s + r.settled, 0);
  const advanceVat = advanceRows.reduce((s, r) => s + r.vatBooked, 0);
  journal("advance", "Uang muka pelanggan (diterima sebelum tanggal invoice)", [
    { accountId: ids.advance, amount: -advanceTotal }, { accountId: ids.vat, amount: advanceVat },
  ]);

  // b4. Utang usaha: reset ke Σ sisa tagihan pemasok pembuka per S−1 (+ Dr 1-1410 PPN pro-rata atas sisa)
  const payableBills = args.payableBills ?? { rows: [], total: 0, vat: 0 };
  const payableTarget = payableBills.total;
  const payableCash = -cashBal(ids.payable); // saldo normal kredit
  const payableAdj = payableTarget - payableCash;
  if (payableBills.vat > 0 && !args.vatInId) throw new Error("Akun PPN masukan tidak tersedia untuk saldo awal utang usaha");
  journal("payable", "Utang usaha (reset ke sisa tagihan pemasok pembuka)", [
    { accountId: ids.payable, amount: -payableAdj }, ...(payableBills.vat > 0 ? [{ accountId: args.vatInId!(), amount: payableBills.vat }] : []),
  ]);

  // b5. Beban dibayar di muka: reset 1-1500 ke Σ sisa jadwal prabayar per S−1 (buku kas tidak pernah memakai 1-1500 — ACCRUAL_ONLY_CODES)
  const prepaidOpen = args.prepaid ?? { rows: [], total: 0 };
  if (prepaidOpen.total !== 0 && !args.prepaidId) throw new Error("Akun beban dibayar di muka tidak tersedia untuk saldo awal");
  const prepaidCash = prepaidOpen.total !== 0 ? cashBal(args.prepaidId!()) : 0;
  const prepaidAdj = prepaidOpen.total - prepaidCash;
  if (prepaidAdj !== 0) journal("prepaid", "Beban dibayar di muka (sisa jadwal prabayar entri sebelum tanggal mulai buku akrual)", [{ accountId: args.prepaidId!(), amount: prepaidAdj }]);

  const subledgerJournals: SubledgerJournalRow[] = cashLines
    .filter((l) => l.source === "MANUAL" && l.date < S && (l.accountId === ids.receivable || l.accountId === ids.payable))
    .map((l) => ({ sourceId: l.sourceId, label: l.sourceLabel, date: l.date, code: byId.get(l.accountId)!.code, debit: l.debit, credit: l.credit }));

  const accruedRows = (args.accrualJournals ?? []).filter((j) => j.kind === "OPENING" && !j.reversal)
    .map((j) => ({ journalId: j.id, label: j.label, description: j.description, amount: j.lines.reduce((s, l) => s + l.credit, 0) }));

  return {
    lines,
    opening: {
      date: S,
      transfer: { rows: transferRows, profitToEquity },
      receivable: { rows: receivableRows, total: receivableTotal, cashBookBalance: receivableCash, adjustment: receivableAdj, vatUnpaid },
      deferred: { rows: deferredRows, total: deferredTotal },
      advances: { rows: advanceRows, total: advanceTotal, vatBooked: advanceVat },
      payables: { target: payableTarget, cashBookBalance: payableCash, adjustment: payableAdj },
      payableBills,
      prepaid: { rows: prepaidOpen.rows, total: prepaidOpen.total, cashBookBalance: prepaidCash, adjustment: prepaidAdj },
      accruedExpenses: { rows: accruedRows, total: accruedRows.reduce((s, r) => s + r.amount, 0) },
      subledgerJournals,
    },
  };
}
