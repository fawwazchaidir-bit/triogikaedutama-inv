/**
 * BUKU AKRUAL — pemeriksa invarian I-1…I-7 (fungsi MURNI; I-7 = `checkProfitBridge` atas jembatan laba bridge.ts). Lihat docs/RENCANA-AKRUAL.md §6.
 * Dipakai test (hitung tangan & fuzz) dan kelak daftar periksa tutup buku (WP-10) serta `db:reconcile`.
 *
 *   I-1  pada setiap tanggal ≥ S, saldo SETIAP akun kas/bank di buku akrual = buku kas
 *   I-2  setiap jurnal seimbang; neraca saldo seimbang; Aset = Liabilitas + Ekuitas
 *   I-3  saldo 1-1300 = Σ invoice terbit ≤ d dan tidak batal ≤ d dari (total − Σ s baris ≤ d − Σ nota kredit ≤ d)
 *   I-4  saldo 2-1310 = Σ s baris ≤ d pada invoice yang tanggalnya > d
 *   I-5  per baris invoice: diakui + sisa ditangguhkan + nota kredit ke 2-1300 + pembatalan = porsi DPP (dibuktikan dari baris BUKU BESAR, bukan hanya jejak mesin)
 *   I-6  saldo 2-1100 = Σ sisa tagihan pemasok disetujui (WP-07); saldo 1-1500 = Σ sisa jadwal prabayar (WP-08) — per entri dibuktikan dari baris
 *        BUKU BESAR (kaki lawan entri & pembaliknya, amortisasi, bagian saldo awal), tidak pernah negatif, nol setelah manfaat berakhir / entri dibalik
 *   I-7  jembatan laba kas ↔ akrual (`checkProfitBridge`). Catatan (audit PR #6 A-01): I-7(a) "selisih tidak terjelaskan = 0" SETARA dengan I-2 —
 *        terpenuhi setiap jurnal seimbang, sehingga salah posting yang seimbang (mis. kaki PPN ke pendapatan) lolos I-7(a).
 *   I-8  sub-buku PPN keluaran 2-1210 (`checkVatSubledger`, R6-A1): mutasi 2-1210 per SUMBER = ekspektasi yang dihitung dari MASUKAN. Inilah
 *        pemeriksa PPN; salah posting PPN ↔ pendapatan yang lolos I-1…I-7 tertangkap di sini.
 */
import { balanceSheet, CODE_REVENUE, groupJournals, trialBalance, type GlAccount } from "../ledger";
import { CODE_CUSTOMER_ADVANCE, CODE_DEFERRED_REVENUE, CODE_PAYABLE, CODE_PREPAID_EXPENSE, CODE_RECEIVABLE } from "./accounts";
import { expectedPrepaid, prepaidRemainingAt } from "./prepaid";
import { expectedPayable } from "./bills";
import { effectiveCancelDate, type AccrualResult } from "./derive";
import { asGlLines, deferredDelta, type AccrualInput, type AccrualLine } from "./types";
import { profitBridge, type ProfitBridge } from "./bridge";
import { CODE_OPENING_EQUITY } from "../ledger";
import { CODE_VAT_OUT } from "../tax";
import { classifyPaymentForBook } from "../payment-cash";
import type { AccrualSource } from "./types";

export type InvariantCode = "I-1" | "I-2" | "I-3" | "I-4" | "I-5" | "I-6" | "I-7" | "I-8";
export interface InvariantViolation { code: InvariantCode; date: string; message: string }

/** Saldo debit − kredit akun sampai dengan `d`. */
export function netBalance(lines: readonly { date: string; accountId: string; debit: number; credit: number }[], accountId: string, d: string): number {
  let n = 0;
  for (const l of lines) if (l.accountId === accountId && l.date <= d) n += l.debit - l.credit;
  return n;
}

const idOf = (coa: GlAccount[], code: string) => coa.find((a) => a.code === code)?.id ?? "";

/** I-1: akun bagan yang dipetakan ke kas/bank — saldo akrual vs kas per tanggal. */
export function checkCashAccounts(input: AccrualInput, result: AccrualResult, dates: readonly string[]): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  const cashCoa = [...new Set(input.accounts.map((a) => a.coaAccountId))];
  for (const d of dates) {
    if (d < input.startDate) continue;
    for (const id of cashCoa) {
      const acc = netBalance(result.lines, id, d), cash = netBalance(result.cashLines, id, d);
      if (acc !== cash) out.push({ code: "I-1", date: d, message: `akun kas/bank ${input.coa.find((a) => a.id === id)?.code}: akrual ${acc} ≠ kas ${cash}` });
    }
  }
  return out;
}

/** I-2: jurnal seimbang, neraca saldo seimbang, neraca seimbang. */
export function checkBalanced(input: AccrualInput, result: AccrualResult, dates: readonly string[]): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  const gl = asGlLines(result.lines);
  for (const j of groupJournals(gl)) {
    const dr = j.lines.reduce((s, l) => s + l.debit, 0), cr = j.lines.reduce((s, l) => s + l.credit, 0);
    if (dr !== cr) out.push({ code: "I-2", date: j.date, message: `jurnal ${j.key} tidak seimbang (${dr} ≠ ${cr})` });
  }
  for (const d of dates) {
    if (d < input.startDate) continue;
    const tb = trialBalance(gl, input.coa, d);
    if (!tb.balanced) out.push({ code: "I-2", date: d, message: `neraca saldo tidak seimbang (${tb.totalDebit} ≠ ${tb.totalCredit})` });
    const bs = balanceSheet(gl, input.coa, d);
    if (!bs.balanced) out.push({ code: "I-2", date: d, message: `neraca tidak seimbang (selisih ${bs.difference})` });
  }
  return out;
}

/** Saldo piutang yang SEHARUSNYA menurut sub-buku invoice (I-3). */
export function expectedReceivable(input: AccrualInput, d: string): number {
  // B-09: pembayaran & nota kredit dikelompokkan per invoice SEKALI (urutan masukan dipertahankan) — bukan disaring ulang per invoice (O(I×P)).
  const paysOf = groupBy(input.payments, (p) => p.invoiceId), notesOf = groupBy(input.creditNotes, (n) => n.invoiceId);
  let total = 0;
  for (const inv of input.invoices) {
    if (inv.invoiceDate > d) continue;
    const c = effectiveCancelDate(inv);
    if (c !== null && c <= d) continue;
    const settled = (paysOf.get(inv.id) ?? []).filter((p) => p.date <= d).reduce((s, p) => s + p.amount + p.withholding, 0);
    const noted = (notesOf.get(inv.id) ?? []).filter((n) => n.date <= d && !(n.cancelDate != null && n.cancelDate <= d)).reduce((s, n) => s + n.amount, 0);
    total += inv.total - settled - noted;
  }
  return total;
}

/** Kelompokkan menurut kunci; urutan relatif dalam tiap kelompok = urutan masukan. */
function groupBy<T>(xs: readonly T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) { const k = key(x); const g = m.get(k); if (g) g.push(x); else m.set(k, [x]); }
  return m;
}

/** Saldo uang muka pelanggan yang SEHARUSNYA (I-4). */
export function expectedAdvances(input: AccrualInput, d: string): number {
  const later = new Set(input.invoices.filter((i) => i.invoiceDate > d).map((i) => i.id));
  return input.payments.filter((p) => later.has(p.invoiceId) && p.date <= d).reduce((s, p) => s + p.amount + p.withholding, 0);
}

export function checkSubledgers(input: AccrualInput, result: AccrualResult, dates: readonly string[]): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  const receivable = idOf(input.coa, CODE_RECEIVABLE), advance = idOf(input.coa, CODE_CUSTOMER_ADVANCE);
  for (const d of dates) {
    if (d < input.startDate) continue;
    const r = netBalance(result.lines, receivable, d), er = expectedReceivable(input, d);
    if (r !== er) out.push({ code: "I-3", date: d, message: `piutang 1-1300: buku ${r} ≠ sub-buku invoice ${er}` });
    const a = -netBalance(result.lines, advance, d), ea = expectedAdvances(input, d);
    if (a !== ea) out.push({ code: "I-4", date: d, message: `uang muka 2-1310: buku ${a} ≠ sub-buku ${ea}` });
  }
  return out;
}

/**
 * I-5 dari BUKU BESAR: per baris invoice, porsi DPP = diakui (4-1100 ≥ S + yang diakui sebelum S) + saldo 2-1300 + nota kredit ke 2-1300 + pembatalan.
 * Juga: saldo 2-1300 per baris = sisa ditangguhkan jejak mesin, tidak pernah negatif; Σ saldo 2-1300 seluruh baris = saldo akun 2-1300.
 */
export function checkConservation(input: AccrualInput, result: AccrualResult, dates: readonly string[]): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  const S = input.startDate;
  const deferred = idOf(input.coa, CODE_DEFERRED_REVENUE), revenue = idOf(input.coa, CODE_REVENUE);
  const byItem = new Map<string, AccrualLine[]>();
  for (const l of result.lines) if (l.invoiceItemId) (byItem.get(l.invoiceItemId) ?? byItem.set(l.invoiceItemId, []).get(l.invoiceItemId)!).push(l);
  const invoiceDate = new Map(input.invoices.map((i) => [i.id, i.invoiceDate]));
  for (const d of dates) {
    if (d < S) continue;
    let sumDeferred = 0;
    for (const t of result.items) {
      const issued = invoiceDate.get(t.invoiceId)!;
      if (issued > d) continue;
      const ls = (byItem.get(t.itemId) ?? []).filter((l) => l.date <= d);
      const deferredGl = ls.filter((l) => l.accountId === deferred).reduce((s, l) => s + l.credit - l.debit, 0);
      const recognizedGl = ls.filter((l) => l.accountId === revenue).reduce((s, l) => s + l.credit - l.debit, 0);
      // Bersih per sumber: nota kredit yang dibatalkan mengembalikan (kredit) porsi yang sebelumnya keluar (debit) dari 2-1300.
      const outflow = (source: string) => ls.filter((l) => l.accountId === deferred && l.source === source).reduce((s, l) => s + l.debit - l.credit, 0);
      const recognizedBefore = t.movements.filter((m) => m.date < S && (m.kind === "ISSUE_RECOGNIZED" || m.kind === "RECOGNIZE")).reduce((s, m) => s + m.amount, 0);
      const sum = recognizedBefore + recognizedGl + deferredGl + outflow("CREDIT_NOTE") + outflow("INVOICE_CANCEL");
      const where = `baris ${t.lineNo} invoice ${t.invoiceId}`;
      if (sum !== t.dpp) out.push({ code: "I-5", date: d, message: `${where}: diakui+ditangguhkan+nota kredit+batal = ${sum} ≠ porsi DPP ${t.dpp}` });
      const track = t.movements.filter((m) => m.date <= d).reduce((s, m) => s + deferredDelta(m), 0);
      if (track !== deferredGl) out.push({ code: "I-5", date: d, message: `${where}: saldo 2-1300 buku ${deferredGl} ≠ sisa ditangguhkan ${track}` });
      if (deferredGl < 0) out.push({ code: "I-5", date: d, message: `${where}: sisa ditangguhkan negatif (${deferredGl})` });
      sumDeferred += deferredGl;
    }
    const acct = -netBalance(result.lines, deferred, d);
    if (acct !== sumDeferred) out.push({ code: "I-5", date: d, message: `saldo 2-1300 ${acct} ≠ Σ per baris ${sumDeferred}` });
  }
  return out;
}

/** I-6: saldo 2-1100 = Σ sisa tagihan pemasok disetujui (sisa = total − tautan berlaku). Tanpa tagihan → 0 (saldo awal me-reset 2-1100). */
export function checkPayables(input: AccrualInput, result: AccrualResult, dates: readonly string[]): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  const payable = idOf(input.coa, CODE_PAYABLE);
  if (!payable) return out;
  for (const d of dates) {
    if (d < input.startDate) continue;
    const b = -netBalance(result.lines, payable, d), e = expectedPayable(input.vendorBills, input.billPayments, input.entries, input.startDate, d);
    if (b !== e) out.push({ code: "I-6", date: d, message: `utang usaha 2-1100: buku ${b} ≠ sub-buku tagihan ${e}` });
  }
  return out;
}

/** I-6 (bagian 1-1500, WP-08): saldo 1-1500 = Σ sisa jadwal; per entri saldo buku besar = sisa jejak, ≥ 0, dan 0 setelah manfaat berakhir/dibalik. */
export function checkPrepaid(input: AccrualInput, result: AccrualResult, dates: readonly string[]): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  const prepaid = idOf(input.coa, CODE_PREPAID_EXPENSE);
  if (!prepaid) return out;
  const owner = new Map<string, string>(); // entri (asli & pembalik) → entri asli
  for (const t of result.prepaid) { owner.set(t.entryId, t.entryId); if (t.reversal) owner.set(t.reversal.entryId, t.entryId); }
  const openingOf = new Map(result.opening.prepaid.rows.map((r) => [r.entryId, r.remaining]));
  // B-06: baris 1-1500 (bukan saldo awal) beserta entri pemiliknya dihitung SEKALI — sebelumnya disisir ulang seluruh buku per entri per tanggal.
  // Kunci atribusi sama persis dengan versi lama (CASH_ENTRY → pemilik; PREPAID_AMORTIZATION → bagian sebelum "@"; lainnya tidak teratribusi).
  const prepaidLines = result.lines.filter((l) => l.accountId === prepaid && l.source !== "ACCRUAL_OPENING")
    .map((l) => ({ l, id: l.source === "CASH_ENTRY" ? owner.get(l.sourceId) : l.source === "PREPAID_AMORTIZATION" ? l.sourceId.slice(0, l.sourceId.indexOf("@")) : undefined }));
  const glAt = (d: string) => {
    const n = new Map(openingOf);
    for (const { l, id } of prepaidLines) if (id !== undefined && l.date <= d) n.set(id, (n.get(id) ?? 0) + l.debit - l.credit);
    return n;
  };
  const lastDate = result.prepaid.map((t) => [t.current.coverageEnd, ...t.movements.map((m) => m.date)].sort().at(-1)!); // per jejak (indeks sama)
  const attributed = new Set(result.prepaid.map((t) => t.entryId));
  for (const d of dates) {
    if (d < input.startDate) continue;
    const b = netBalance(result.lines, prepaid, d), e = expectedPrepaid(result.prepaid, d);
    if (b !== e) out.push({ code: "I-6", date: d, message: `beban dibayar di muka 1-1500: buku ${b} ≠ sub-buku jadwal ${e}` });
    const stray = result.lines.filter((l) => l.accountId === prepaid && l.date <= d && l.source !== "ACCRUAL_OPENING" && l.source !== "MANUAL"
      && !attributed.has(l.source === "CASH_ENTRY" ? owner.get(l.sourceId) ?? "" : l.sourceId.slice(0, Math.max(0, l.sourceId.indexOf("@")))));
    if (stray.length) out.push({ code: "I-6", date: d, message: `1-1500: ${stray.length} baris tanpa jadwal prabayar` });
    const glOf = glAt(d);
    result.prepaid.forEach((t, k) => {
      const rem = prepaidRemainingAt(t, d), gl = glOf.get(t.entryId) ?? 0;
      if (gl !== rem) out.push({ code: "I-6", date: d, message: `1-1500 entri ${t.label}: buku ${gl} ≠ jejak ${rem}` });
      if (rem < 0) out.push({ code: "I-6", date: d, message: `1-1500 entri ${t.label}: sisa negatif ${rem}` });
      const done = (t.reversal && t.reversal.date <= d) || d >= lastDate[k]!;
      if (done && rem !== 0) out.push({ code: "I-6", date: d, message: `1-1500 entri ${t.label}: sisa ${rem} setelah manfaat berakhir/dibalik` });
    });
  }
  return out;
}

/** Pelanggaran pemeriksaan silang per kelompok (B-06). */
export interface CrossInvariantGroups { cash: InvariantViolation[]; balanced: InvariantViolation[]; receivable: InvariantViolation[]; payable: InvariantViolation[]; prepaid: InvariantViolation[] }

/**
 * B-06: SATU-SATUNYA pemeriksa silang buku akrual — I-1 (kas & bank), I-2 (jurnal & neraca seimbang), I-3 (piutang), I-6 (utang usaha dan 1-1500 per
 * entri, baris liar, sisa negatif). Dipakai neraca akrual (baris pemeriksaan silang), syarat kunci saldo awal, dan daftar periksa tutup buku.
 */
export function checkCrossInvariants(input: AccrualInput, result: AccrualResult, dates: readonly string[]): CrossInvariantGroups {
  return {
    cash: checkCashAccounts(input, result, dates), balanced: checkBalanced(input, result, dates),
    receivable: checkSubledgers(input, result, dates).filter((v) => v.code === "I-3"),
    payable: checkPayables(input, result, dates), prepaid: checkPrepaid(input, result, dates),
  };
}

/** Urutan sama dengan `checkAccrualInvariants(...)` yang disaring ke I-1/I-2/I-3/I-6. */
export const crossViolations = (g: CrossInvariantGroups): InvariantViolation[] => [...g.cash, ...g.balanced, ...g.receivable, ...g.payable, ...g.prepaid];

/** Semua invarian I-1…I-6 pada tanggal-tanggal yang diberikan (tanggal < S diabaikan). */
export function checkAccrualInvariants(input: AccrualInput, result: AccrualResult, dates: readonly string[]): InvariantViolation[] {
  return [
    ...checkCashAccounts(input, result, dates), ...checkBalanced(input, result, dates),
    ...checkSubledgers(input, result, dates), ...checkConservation(input, result, dates), ...checkPayables(input, result, dates),
    ...checkPrepaid(input, result, dates),
  ];
}


/**
 * I-7 (B-07, P1): jembatan laba kas ↔ akrual untuk rentang [from, to] (dipotong ke ≥ S) bukan sekadar tautologi. Hanya pemeriksaan yang ditetapkan
 * dokumen (RENCANA §6 I-7, §5.2 R3c & "pembayaran sebelum saldo awal akun kas", K-9/R10a):
 *   a. selisih tidak terjelaskan = 0;   b. tidak ada akun neraca lain yang mutasinya berbeda antara kedua buku;
 *   c. R3c: mutasi 3-2100 dari pembayaran = Σ (uang + PPh) pembayaran dalam rentang yang TIDAK dibukukan buku kas (dihitung dari keluaran buku kas,
 *      bukan dari klasifikasi mesin akrual);
 *   d. R10a: mutasi 3-2100 dari jurnal pembalik pra-S = Σ kaki laba rugi, piutang, utang usaha, dan 3-2100 jurnal yang sama di buku kas.
 * Pembatalan tagihan pemasok pembuka hanya DIRINCI (bridge.ts). Selisih pajak: PPN keluaran 2-1210 diperiksa per sumber oleh I-8
 * (`checkVatSubledger`); I-7(a) setara I-2 sehingga tidak menangkap salah posting seimbang.
 */
export function checkProfitBridge(input: AccrualInput, result: AccrualResult, from: string, to: string, bridge?: ProfitBridge): InvariantViolation[] {
  const f = from < input.startDate ? input.startDate : from;
  if (to < f) return [];
  const out: InvariantViolation[] = [];
  const b = bridge && bridge.from === f && bridge.to === to ? bridge : profitBridge({ // jembatan pemanggil hanya dipakai bila rentangnya sama
    coa: input.coa, cashLines: result.cashLines, accrualLines: result.lines, from: f, to, payments: input.payments,
    ...(input.preStartReversalIds ? { preStartReversalIds: input.preStartReversalIds } : {}),
  });
  const range = `${f}…${to}`;
  if (b.unexplained !== 0) out.push({ code: "I-7", date: to, message: `jembatan laba ${range}: selisih tidak terjelaskan ${b.unexplained} (laba akrual ${b.accrualProfit} − laba kas ${b.cashProfit} − pos dijelaskan ${b.explained})` });
  for (const a of b.otherAccounts) out.push({ code: "I-7", date: to, message: `jembatan laba ${range}: akun ${a.code} ${a.name} berbeda antara buku akrual dan buku kas sebesar ${a.amount}` });
  const equity = idOf(input.coa, CODE_OPENING_EQUITY);
  const inRange = (d: string) => d >= f && d <= to;
  const booked = new Set(result.cashLines.filter((l) => l.source === "INVOICE_PAYMENT").map((l) => l.sourceId));
  // #89 (B-11 cabang B): pembalik salah catat ≥ S atas pembayaran < S invoice < S membawa kaki PPN 2-1210 → bagian 3-2100 = s − PPN.
  // R6-B8 (audit A-16): ekspektasi diturunkan dari baris saldo awal b1 — PPN yang sudah dikeluarkan dari "PPN belum dibayar" per invoice
  // (`opening.receivable.rows[].vatSettled`), bukan menyalin predikat mesin. Hanya invoice yang punya baris b1 (invoice < S, tidak batal < S, sah)
  // yang PPN-nya "selesai" di saldo awal; pembalik salah catat (ditandai `excluded`) pada akun yang dibuka ≤ S membalik pembayaran yang pasti < S
  // (pembayaran yang dilewati buku kas bertanggal sebelum saldo awal akunnya). PPN yang dibalik tidak dapat melebihi PPN yang selesai di b1.
  const S0 = input.startDate;
  const openingOf = new Map(input.accounts.map((a) => [a.id, a.openingDate]));
  const vatLeft = new Map(result.opening.receivable.rows.map((r) => [r.invoiceId, r.vatSettled]));
  // Fakta masukan (bukan klasifikasi mesin) ikut diperiksa silang: invoice yang menurut masukan batal < S tidak punya PPN "selesai" di saldo awal.
  const cancelledBeforeS = new Set(input.invoices.filter((i) => { const c = effectiveCancelDate(i); return c !== null && c < S0; }).map((i) => i.id));
  const legVat = (p: AccrualInput["payments"][number]) => {
    const left = vatLeft.get(p.invoiceId);
    const open = p.accountId ? openingOf.get(p.accountId) : undefined;
    if (left === undefined || cancelledBeforeS.has(p.invoiceId) || !p.excluded || open === undefined || open > S0) return 0;
    const v = p.vat < 0 ? -Math.min(-p.vat, Math.max(left, 0)) : p.vat;
    vatLeft.set(p.invoiceId, left + v);
    return v;
  };
  let r3cExpected = 0;
  // legVat berstatus (sisa PPN b1 per invoice): pembayaran ≥ S dihitung urut tanggal sejak S, termasuk yang sebelum rentang laporan.
  const order = (x: { date: string; createdAt: string }) => `${x.date}|${x.createdAt}`;
  for (const p of input.payments.filter((x) => x.date >= S0 && x.date <= to).sort((x, y) => (order(x) < order(y) ? -1 : order(x) > order(y) ? 1 : 0))) {
    if (p.amount + p.withholding === 0 || booked.has(p.id)) continue;
    const v = legVat(p);
    if (inRange(p.date)) r3cExpected += p.amount + p.withholding - v;
  }
  let r3cBook = 0, r10aBook = 0;
  const reversals = new Set(input.preStartReversalIds ?? []);
  for (const l of result.lines) {
    if (l.accountId !== equity || !inRange(l.date)) continue;
    if (l.source === "INVOICE_PAYMENT") r3cBook += l.debit - l.credit;
    else if (l.source === "MANUAL" && reversals.has(l.sourceId)) r10aBook += l.debit - l.credit;
  }
  if (r3cBook !== r3cExpected) out.push({ code: "I-7", date: to, message: `koreksi saldo awal R3c 3-2100 ${range}: buku akrual ${r3cBook} ≠ Σ pembayaran yang tidak dibukukan buku kas ${r3cExpected} (− PPN kaki R3c, #89)` });
  if (reversals.size) {
    const moved = new Set([...input.coa.filter((a) => a.type === "PENDAPATAN" || a.type === "BEBAN").map((a) => a.id), idOf(input.coa, CODE_RECEIVABLE), idOf(input.coa, CODE_PAYABLE), equity]);
    let r10aExpected = 0;
    for (const l of result.cashLines) if (l.source === "MANUAL" && reversals.has(l.sourceId) && inRange(l.date) && moved.has(l.accountId)) r10aExpected += l.debit - l.credit;
    if (r10aBook !== r10aExpected) out.push({ code: "I-7", date: to, message: `koreksi periode lalu R10a 3-2100 ${range}: buku akrual ${r10aBook} ≠ Σ kaki pembalik di buku kas ${r10aExpected}` });
  }
  return out;
}

/**
 * R10a (K-9, P0-1): jurnal manual pembalik atas jurnal < S tidak boleh menyisakan kaki 1-1300, 2-1100, atau laba rugi di buku AKRUAL
 * (semua dialihkan ke 3-2100). Dipakai `db:reconcile` (butir 12). Mengembalikan satu pesan per kaki yang lolos.
 */
export function preStartReversalLeaks(input: AccrualInput, result: AccrualResult): string[] {
  const ids = new Set(input.preStartReversalIds ?? []);
  if (!ids.size) return [];
  const coa = new Map(input.coa.map((a) => [a.id, a]));
  const out: string[] = [];
  for (const l of result.lines) {
    if (l.source !== "MANUAL" || !ids.has(l.sourceId)) continue;
    const a = coa.get(l.accountId);
    if (!a) continue;
    if (a.code === CODE_RECEIVABLE || a.code === CODE_PAYABLE || a.type === "PENDAPATAN" || a.type === "BEBAN") {
      out.push(`jurnal ${l.sourceLabel} (${l.date}): kaki ${a.code} tidak dialihkan ke 3-2100 (R10a)`);
    }
  }
  return out;
}

/** Satu kunci sub-buku PPN: sumber (ACCRUAL_OPENING dipecah per bagian `opening:<bagian>`). Nilai = debit − kredit 2-1210 dalam rentang. */
export interface VatSubledgerRow { key: string; book: number; expected: number; difference: number }
export interface VatSubledger { from: string; to: string; rows: VatSubledgerRow[]; book: number; expected: number }

const CASH_MIRROR: ReadonlySet<string> = new Set<AccrualSource>(["CASH_ENTRY", "MANUAL", "TRANSFER", "OPENING_CASH"]);

/**
 * I-8 (R6-A1, audit PR #6 A-01): sub-buku PPN keluaran 2-1210 buku akrual untuk rentang [from, to] (dipotong ke ≥ S). Sisi BUKU = Σ (debit − kredit)
 * baris 2-1210 hasil mesin per sumber. Sisi EKSPEKTASI dihitung dari MASUKAN (invoice, pembayaran, nota kredit, akun kas) — bukan dari baris mesin
 * akrual — dengan aturan RENCANA §5 / keputusan #89 (debit − kredit):
 *   INVOICE_ISSUE    −Σ pajak invoice terbit dalam rentang (R1)
 *   CREDIT_NOTE      +Σ PPN nota kredit terbit dalam rentang; −Σ PPN nota kredit yang dibatalkan dalam rentang (R4)
 *   INVOICE_CANCEL   +Σ (pajak − PPN nota kredit aktif − PPN pembayaran yang selesai di saldo awal, #89) atas invoice batal dalam rentang (R5)
 *   INVOICE_PAYMENT  +Σ PPN pembalik salah catat ≥ S atas pembayaran < S invoice < S (R3c, #89)
 *   ACCRUAL_OPENING  hanya bila S dalam rentang — opening:transfer = saldo 2-1210 buku kas per S−1; opening:receivable (b1) = −Σ PPN belum dibayar
 *                    invoice < S; opening:advance (b3) = +Σ PPN yang dibukukan buku kas atas uang muka < S invoice ≥ S
 *   CASH_ENTRY / MANUAL / TRANSFER / OPENING_CASH   = baris 2-1210 buku kas yang sama (setoran PPN, jurnal manual) — tafsiran R6-A1: buku akrual
 *                    menyalin baris itu apa adanya (R10), sehingga "sumber lain = 0" tidak berlaku untuknya (lihat ARCHITECTURE §10m)
 *   sumber lain      0 (REVENUE_RECOGNITION, BILL, PREPAID_AMORTIZATION, ACCRUAL_JOURNAL tidak pernah menyentuh 2-1210)
 * Keputusan validasi masukan (invoice/nota kredit tidak sah) memakai diagnostik mesin, seperti I-7(c). Entri kas tertaut tagihan pemasok / berjadwal
 * prabayar TIDAK dikecualikan: R8/R9 hanya mengganti kaki lawan berakun beban (layanan mewajibkannya), sehingga baris 2-1210-nya (bila ada) tetap
 * cermin buku kas; baris 2-1210 yang diganti/hilang pada entri itu = pelanggaran. Residu pembulatan C-13 (#91) tidak berlaku di sini: residu itu
 * berasal dari PPN pembayaran di buku KAS, sedangkan buku akrual tidak punya kaki PPN pembayaran selain R3c — toleransi = 0.
 */
export function vatSubledger(input: AccrualInput, result: AccrualResult, from: string, to: string): VatSubledger {
  const S = input.startDate;
  const f = from < S ? S : from;
  const vatId = idOf(input.coa, CODE_VAT_OUT);
  const inRange = (d: string) => d >= f && d <= to;
  const book = new Map<string, number>(), expected = new Map<string, number>();
  const add = (m: Map<string, number>, key: string, v: number) => { if (v !== 0) m.set(key, (m.get(key) ?? 0) + v); };
  if (to < f || !vatId) return { from: f, to, rows: [], book: 0, expected: 0 };

  const keyOf = (l: { source: string; sourceId: string }) => (l.source === "ACCRUAL_OPENING" ? `ACCRUAL_OPENING:${l.sourceId}` : l.source);
  for (const l of result.lines) if (l.accountId === vatId && inRange(l.date)) add(book, keyOf(l), l.debit - l.credit);

  const diag = (code: string) => new Set(result.diagnostics.filter((x) => x.code === code).map((x) => x.sourceId));
  const invalidInv = diag("INVOICE_INVALID"), invalidNote = diag("CREDIT_NOTE_INVALID");
  const bookable = (inv: AccrualInput["invoices"][number]) => {
    if (invalidInv.has(inv.id)) return false;
    const c = effectiveCancelDate(inv);
    return !(inv.invoiceDate < S && c !== null && c < S);
  };
  const openings = new Map(input.accounts.map((a) => [a.id, a.openingDate]));
  type Pay = AccrualInput["payments"][number];
  const status = (p: Pay) => classifyPaymentForBook({ date: p.date, accountId: p.accountId, ...(p.excluded ? { excluded: true } : {}) }, openings);
  /** #89: PPN pembayaran invoice < S yang dilewati buku kas sudah selesai di saldo awal (diturunkan ulang dari teks keputusan). */
  const settledInOpening = (p: Pay, inv: AccrualInput["invoices"][number]) => {
    if (inv.invoiceDate >= S) return false;
    const st = status(p);
    if (st !== "BEFORE_OPENING" && st !== "SKIPPED_REVERSAL") return false;
    if (p.date < S) return true;
    const open = p.accountId ? openings.get(p.accountId) : undefined;
    return st === "SKIPPED_REVERSAL" && open !== undefined && open <= S;
  };
  const paysOf = new Map<string, Pay[]>();
  for (const p of input.payments) (paysOf.get(p.invoiceId) ?? paysOf.set(p.invoiceId, []).get(p.invoiceId)!).push(p);
  const notesOf = new Map<string, AccrualInput["creditNotes"]>();
  for (const n of input.creditNotes) if (!invalidNote.has(n.id)) (notesOf.get(n.invoiceId) ?? notesOf.set(n.invoiceId, []).get(n.invoiceId)!).push(n);

  const vatBookedByCash = new Map<string, number>(); // PPN yang dibukukan buku kas per pembayaran (kredit − debit)
  for (const l of result.cashLines) if (l.source === "INVOICE_PAYMENT" && l.accountId === vatId) vatBookedByCash.set(l.sourceId, (vatBookedByCash.get(l.sourceId) ?? 0) + l.credit - l.debit);
  const openingInRange = inRange(S);

  for (const inv of input.invoices) {
    if (!bookable(inv)) continue;
    const pays = paysOf.get(inv.id) ?? [];
    if (inv.invoiceDate >= S && inRange(inv.invoiceDate)) add(expected, "INVOICE_ISSUE", -inv.tax);
    for (const n of notesOf.get(inv.id) ?? []) {
      if (inRange(n.date)) add(expected, "CREDIT_NOTE", n.vat);
      if (n.cancelDate != null && inRange(n.cancelDate)) add(expected, "CREDIT_NOTE", -n.vat);
    }
    const c = effectiveCancelDate(inv);
    if (c !== null && c >= S && inRange(c)) {
      const noted = (notesOf.get(inv.id) ?? []).filter((n) => n.date <= c && (n.cancelDate == null || n.cancelDate > c)).reduce((s, n) => s + n.vat, 0);
      const outside = pays.filter((p) => p.date <= c && settledInOpening(p, inv)).reduce((s, p) => s + p.vat, 0);
      add(expected, "INVOICE_CANCEL", inv.tax - noted - outside);
    }
    for (const p of pays) {
      if (p.date < S || !inRange(p.date)) continue;
      const st = status(p);
      if (st !== "COUNTED" && st !== "NO_ACCOUNT" && settledInOpening(p, inv)) add(expected, "INVOICE_PAYMENT", p.vat);
    }
    if (openingInRange) {
      const before = pays.filter((p) => p.date < S);
      if (inv.invoiceDate < S) add(expected, "ACCRUAL_OPENING:opening:receivable", -(inv.tax - before.reduce((s, p) => s + p.vat, 0)));
      else add(expected, "ACCRUAL_OPENING:opening:advance", before.reduce((s, p) => s + (vatBookedByCash.get(p.id) ?? 0), 0));
    }
  }
  for (const l of result.cashLines) {
    if (l.accountId !== vatId) continue;
    if (openingInRange && l.date < S) add(expected, "ACCRUAL_OPENING:opening:transfer", l.debit - l.credit);
    else if (l.date >= S && inRange(l.date) && CASH_MIRROR.has(l.source)) add(expected, l.source, l.debit - l.credit);
  }

  const keys = [...new Set([...book.keys(), ...expected.keys()])].sort();
  const rows = keys.map((key) => { const b = book.get(key) ?? 0, e = expected.get(key) ?? 0; return { key, book: b, expected: e, difference: b - e }; })
    .filter((r) => r.book !== 0 || r.expected !== 0); // kunci yang bersih nol di kedua sisi (mis. nota kredit terbit lalu batal) tidak ditampilkan
  return { from: f, to, rows, book: rows.reduce((s, r) => s + r.book, 0), expected: rows.reduce((s, r) => s + r.expected, 0) };
}

/** I-8: satu pelanggaran per sumber yang mutasi 2-1210-nya berbeda dari ekspektasi masukan (toleransi 0). */
export function checkVatSubledger(input: AccrualInput, result: AccrualResult, from: string, to: string): InvariantViolation[] {
  const v = vatSubledger(input, result, from, to);
  return v.rows.filter((r) => r.difference !== 0).map((r) => ({
    code: "I-8" as const, date: to,
    message: `sub-buku PPN 2-1210 ${v.from}…${v.to} sumber ${r.key}: buku akrual ${r.book} ≠ ekspektasi ${r.expected} (selisih ${r.difference})`,
  }));
}
