import "server-only";
import { isVatRounding, vatRoundingResiduals } from "@/lib/accounting/accrual/vat-residual";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db";
import { env } from "../env";
import { AppError, Errors } from "../errors";
import { assertCan, type Actor } from "../actor";
import { dateToIso, isoToDate } from "../json";
import type { ReportTable } from "../export";
import { loadGl } from "./finance-ledger";
import { getAccrualStartDate } from "./accrual-settings";
import { accrualInvoiceSelect, toAccrualInvoice } from "./revenue-plans";
import { loadAccrualCreditNotes } from "./credit-notes";
import { loadAccrualJournals } from "./accrual-journals";
import { loadAccrualVendorBills, type VendorBillInfo } from "./vendor-bills";
import { loadAccrualPrepaid, type PrepaidInfo } from "./prepaid";
import {
  balanceRows, comparativeTable, generalLedgerTable, head, incomeRows, line, lines as itemLines, NOT_AVAILABLE, periodText, statementColumns, trialBalanceTable, type Row,
} from "./statement-rows";
import {
  balanceSheet, CODE_OPENING_EQUITY, CODE_REVENUE, CODE_UNALLOCATED, generalLedger, glIncome, naturalBalance, trialBalance,
  type GlAccount, type GlLine,
} from "@/lib/accounting/ledger";
import { CODE_PPH_CREDIT, CODE_VAT_OUT } from "@/lib/accounting/tax";
import { comparativeRange, type CompareMode } from "@/lib/accounting/compare";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { CODE_CUSTOMER_ADVANCE, CODE_DEFERRED_REVENUE, CODE_PREPAID_EXPENSE, CODE_REVENUE_CONTRA } from "@/lib/accounting/accrual/accounts";
import { expectedPrepaid, prepaidRemainingAt } from "@/lib/accounting/accrual/prepaid";
import { CODE_PAYABLE, CODE_RECEIVABLE } from "@/lib/accounting/accrual/accounts";
import { checkCrossInvariants, checkVatSubledger, expectedAdvances, expectedReceivable, netBalance, vatSubledger } from "@/lib/accounting/accrual/invariants";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { billRemainingAt, expectedPayable } from "@/lib/accounting/accrual/bills";
import { diffDays } from "@/lib/finance/due-date";
import { planTimeline } from "@/lib/accounting/accrual/recognition";
import { asGlLines, errorDiagnostics, type AccrualInput } from "@/lib/accounting/accrual/types";
import { formatDateLong, formatDateShort, todayIso } from "@/lib/format";

/**
 * ═══════════ BUKU & LAPORAN AKRUAL (WP-04) ═══════════
 * Buku akrual tidak disimpan: `loadAccrualGl` memuat sumber yang SAMA dengan buku kas (loadGl, tanpa diubah) + invoice terbit beserta rencana
 * pengakuannya, lalu menurunkan baris buku besar lewat mesin murni `deriveAccrual` (WP-02). Laporan dibangun dengan fungsi laporan buku kas yang
 * sama (trialBalance, glIncome, balanceSheet, generalLedger) dan susunan baris yang sama (statement-rows.ts) → layar = CSV = Excel = PDF.
 */

type Client = PrismaClient | Prisma.TransactionClient;

export const ACCRUAL_REPORT_TYPES = ["profit-bridge", "deferred-revenue", "customer-advances", "payables", "prepaid-expenses"] as const;
export type AccrualReportType = (typeof ACCRUAL_REPORT_TYPES)[number];
export type AccrualStatementType = "income-statement" | "balance-sheet" | "trial-balance" | "general-ledger" | AccrualReportType;

/** K-2 / RENCANA §8 WP-04 butir 4: penafian laporan basis akrual (layar, CSV, Excel, PDF). */
export const ACCRUAL_DISCLAIMER = "Laporan Keuangan — Basis Akrual (SAK EMKM). Belum dilengkapi Catatan atas Laporan Keuangan.";

/** Akun sistem yang dibutuhkan buku akrual (selain akun buku kas yang sudah diperiksa loadGl). */
const ACCRUAL_SYSTEM_CODES = [CODE_RECEIVABLE, CODE_PAYABLE, CODE_DEFERRED_REVENUE, CODE_CUSTOMER_ADVANCE, CODE_REVENUE_CONTRA, CODE_REVENUE, CODE_VAT_OUT, CODE_PPH_CREDIT, CODE_OPENING_EQUITY, CODE_UNALLOCATED];

/** `cancelDate` = tanggal batal NYATA (tanpa saring upTo; tampilan & inventaris saldo awal) — masukan mesin menyembunyikan pembatalan > upTo (C-12). */
export interface AccrualInvoiceInfo { number: string; customer: string; invoiceDate: string; cancelDate: string | null; total: number; items: Map<string, { lineNo: number; description: string }> }

export interface AccrualGl {
  startDate: string;
  upTo: string;
  coa: GlAccount[];
  input: AccrualInput;
  result: AccrualResult;
  /** Baris buku akrual sebagai GlLine (adaptor `asGlLines`) — BISA bertanggal setelah `upTo` (jadwal pengakuan); fungsi laporan menyaring per tanggal. */
  lines: GlLine[];
  invoices: Map<string, AccrualInvoiceInfo>;
  /** WP-07: info tampilan tagihan pemasok (pemasok, nomor, jatuh tempo). */
  bills: Map<string, VendorBillInfo>;
  /** WP-08: info tampilan entri berjadwal prabayar (penerima, keterangan, akun beban). */
  prepaid: Map<string, PrepaidInfo>;
}

/** Tanggal mulai buku akrual, atau galat yang menjelaskan mengapa laporan akrual belum dapat dibuat untuk tanggal `upTo`. */
export async function requireAccrualStart(upTo: string, db: Client = prisma): Promise<string> {
  const S = await getAccrualStartDate(db);
  if (!S) throw Errors.conflict("Buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi). Gunakan laporan basis kas.");
  if (upTo < S) throw Errors.validation(`Buku akrual dimulai ${formatDateLong(S)}.`, { to: `Harus ≥ ${formatDateShort(S)}` });
  return S;
}

/** Muat sumber buku akrual (≤ `upTo`, invoice terbit tanpa batas tanggal) lalu turunkan seluruh baris buku besar akrual. Satu snapshot (REPEATABLE READ). */
export async function loadAccrualGl(upTo: string): Promise<AccrualGl> {
  return prisma.$transaction((tx) => loadAccrualGlTx(tx, upTo), { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 60_000 });
}

/** Buku kas yang sudah dimuat pemanggil (`loadGl(upTo, tx)` pada transaksi yang sama). */
export type LoadedCashGl = Awaited<ReturnType<typeof loadGl>>;

/**
 * Sama dengan `loadAccrualGl`, di dalam transaksi pemanggil (kunci saldo awal akrual WP-09 memuatnya setelah memegang kunci).
 * B-09: `cash` = hasil `loadGl(upTo, tx)` yang sudah dimuat pemanggil di transaksi YANG SAMA untuk tanggal YANG SAMA (tutup buku) — tidak dimuat &
 * diturunkan ulang.
 */
export async function loadAccrualGlTx(tx: Prisma.TransactionClient, upTo: string, cash?: LoadedCashGl): Promise<AccrualGl> {
  {
    const startDate = await requireAccrualStart(upTo, tx);
    const { input, coa, lines: cashLines } = cash ?? await loadGl(upTo, tx);
    const missing = ACCRUAL_SYSTEM_CODES.filter((c) => !coa.some((a) => a.code === c));
    if (missing.length) throw Errors.conflict(`Bagan akun belum siap untuk buku akrual (akun ${missing.join(", ")} tidak ada). Buka Pengaturan → Keuangan lalu terapkan bagan akun usulan.`);
    const until = isoToDate(upTo);
    const [payInvoice, rows, creditNotes, accrualJournals, bills, prepaid, preStart] = await Promise.all([
      tx.payment.findMany({ where: { paymentDate: { lte: until } }, select: { id: true, invoiceId: true } }),
      // SEMUA invoice yang pernah terbit (tanpa batas tanggal): pembayaran ≤ upTo dapat merujuk invoice bertanggal setelahnya (uang muka pelanggan).
      tx.invoice.findMany({ where: { status: { in: ["ISSUED", "CANCELLED"] } }, orderBy: [{ invoiceDate: "asc" }, { number: "asc" }], select: accrualInvoiceSelect }), // B-09: kolom yang dipakai saja
      loadAccrualCreditNotes(tx, upTo), // WP-05: nota kredit terbit/batal ≤ upTo
      loadAccrualJournals(tx, upTo), // WP-06: jurnal penyesuaian akrual ≤ upTo (pembalik otomatis diturunkan mesin)
      loadAccrualVendorBills(tx, upTo), // WP-07: tagihan pemasok disetujui ≤ upTo + tautan pembayaran pada entri disetujui ≤ upTo
      loadAccrualPrepaid(tx, upTo), // WP-08: jadwal prabayar pada entri disetujui ≤ upTo (pembalikan ≤ upTo)
      // R10a (K-9): jurnal manual pembalik ≥ S (≤ upTo) atas jurnal bertanggal < S — snapshot yang sama.
      tx.journalEntry.findMany({
        where: { entryType: "REVERSAL", journalDate: { gte: isoToDate(startDate), lte: until }, reverses: { journalDate: { lt: isoToDate(startDate) } } },
        select: { id: true },
      }),
    ]);
    const tz = env().APP_TIMEZONE;
    const invoiceOf = new Map(payInvoice.map((p) => [p.id, p.invoiceId]));
    const accrualInput: AccrualInput = {
      ...input, startDate,
      payments: input.payments.map((p) => ({ ...p, invoiceId: invoiceOf.get(p.id)! })),
      invoices: rows.map((i) => toAccrualInvoice(i, tz, upTo)),
      creditNotes, accrualJournals, vendorBills: bills.vendorBills, billPayments: bills.billPayments, prepaidSchedules: prepaid.prepaidSchedules,
      preStartReversalIds: preStart.map((j) => j.id),
    };
    let result: AccrualResult;
    try { result = deriveAccrual(accrualInput, { diagnose: true, cashLines }); } // P0-2: data tidak sah → diagnostik, bukan throw
    catch (e) {
      // Hanya galat PEMROGRAMAN/konfigurasi yang masih dilempar mesin (data bisnis menjadi diagnostik): galat yang dapat ditampilkan, bukan 500.
      if (e instanceof AppError) throw e;
      throw Errors.conflict(`Buku akrual tidak dapat disusun: ${e instanceof Error ? e.message : String(e)}. Hubungi Administrator.`);
    }
    const invoices = new Map(rows.map((i): [string, AccrualInvoiceInfo] => [i.id, {
      number: i.number ?? "—", customer: i.customerNameSnapshot, invoiceDate: dateToIso(i.invoiceDate), cancelDate: toAccrualInvoice(i, tz).cancelDate, total: Number(i.totalAmount),
      items: new Map(i.items.map((it) => [it.id, { lineNo: it.lineNo, description: it.description }])),
    }]));
    return { startDate, upTo, coa, input: accrualInput, result, lines: asGlLines(result.lines), invoices, bills: bills.info, prepaid: prepaid.info };
  }
}

// ───────────────────────────── laporan ─────────────────────────────

const base = (periodLabel: string) => ({ disclaimer: ACCRUAL_DISCLAIMER, periodLabel, generatedAt: new Date().toISOString(), totals: null });
const ok = (good: boolean, label: string) => (good ? `${label} (harus 0) ✓ cocok` : `${label} (harus 0) — TIDAK COCOK, hubungi Administrator`);

/** Rentang yang tersedia di buku akrual: tanggal awal sebelum S dipotong ke S (tidak ada baris akrual sebelum S). */
function clamp(from: string, startDate: string): { from: string; clamped: boolean } {
  return from < startDate ? { from: startDate, clamped: true } : { from, clamped: false };
}
const clampNote = (S: string) => ` Buku akrual dimulai ${formatDateLong(S)}; angka sebelum tanggal itu tidak tersedia.`;

function diagnosticsNote(gl: AccrualGl, to: string): string {
  const open = gl.result.diagnostics.filter((d) => (d.code === "PLAN_MISSING" || d.code === "PLAN_INVALID") && d.date <= to);
  if (!open.length) return "";
  const missing = open.filter((d) => d.code === "PLAN_MISSING").length, invalid = open.length - missing;
  return ` Perhatian: ${[missing ? `${missing} baris invoice belum berperiode program` : "", invalid ? `${invalid} baris berperiode tidak valid` : ""].filter(Boolean).join(", ")} — sementara diakui penuh pada tanggal invoice.`;
}

/**
 * Pemeriksaan silang neraca akrual: kas & bank (I-1), jurnal & neraca seimbang (I-2), piutang usaha (I-3), utang usaha dan beban dibayar di muka (I-6).
 * R6-A1: PPN keluaran 2-1210 vs sub-buku per sumber (I-8) — ikut `ok`, bukan gerbang kunci saldo awal (accrual-opening memakai field per baris).
 * B-06: angka (buku besar vs sub-buku) untuk baris laporan, sedangkan status `ok` juga memakai pemeriksa invarian yang SAMA dengan daftar periksa tutup
 * buku (`checkCrossInvariants`: prabayar per entri, baris 1-1500 liar, sisa negatif, jurnal seimbang) — neraca, kunci saldo awal, dan tutup buku tidak
 * dapat lagi berbeda pendapat.
 */
export function accrualCrossChecks(gl: AccrualGl, d: string) {
  if (d < gl.startDate) throw new Error(`accrualCrossChecks: tanggal ${d} sebelum mulai buku akrual ${gl.startDate}`);
  const v = checkCrossInvariants(gl.input, gl.result, [d]);
  const cashCoa = [...new Set(gl.input.accounts.map((a) => a.coaAccountId))];
  const perAccount = cashCoa.map((id) => ({ id, accrual: netBalance(gl.result.lines, id, d), cash: netBalance(gl.result.cashLines, id, d) }));
  const accrualCash = perAccount.reduce((s, a) => s + a.accrual, 0), cashCash = perAccount.reduce((s, a) => s + a.cash, 0);
  const receivableId = gl.coa.find((a) => a.code === CODE_RECEIVABLE)!.id;
  const receivable = netBalance(gl.result.lines, receivableId, d), expected = expectedReceivable(gl.input, d);
  const payableId = gl.coa.find((a) => a.code === CODE_PAYABLE)!.id;
  const payable = -netBalance(gl.result.lines, payableId, d) || 0;
  const expectedPay = expectedPayable(gl.input.vendorBills, gl.input.billPayments, gl.input.entries, gl.startDate, d);
  const prepaidId = gl.coa.find((a) => a.code === CODE_PREPAID_EXPENSE)?.id;
  const prepaid = prepaidId ? netBalance(gl.result.lines, prepaidId, d) : 0;
  const expectedPre = expectedPrepaid(gl.result.prepaid, d);
  const cash = { accrual: accrualCash, cash: cashCash, difference: accrualCash - cashCash, ok: perAccount.every((a) => a.accrual === a.cash) && v.cash.length === 0 };
  const prepaidRow = { ledger: prepaid, subledger: expectedPre, difference: prepaid - expectedPre, ok: prepaid === expectedPre && v.prepaid.length === 0 };
  const receivableRow = { ledger: receivable, subledger: expected, difference: receivable - expected, ok: receivable === expected && v.receivable.length === 0 };
  const payableRow = { ledger: payable, subledger: expectedPay, difference: payable - expectedPay, ok: payable === expectedPay && v.payable.length === 0 };
  const balanced = { ok: v.balanced.length === 0 };
  // R6-A1 (audit PR #6 A-01): PPN keluaran 2-1210 vs sub-buku per sumber (I-8) — saldo kewajiban ditampilkan positif. Bukan gerbang kunci saldo awal.
  const vatId = gl.coa.find((a) => a.code === CODE_VAT_OUT)?.id;
  const vatSub = vatSubledger(gl.input, gl.result, gl.startDate, d);
  const vatLedger = vatId ? -netBalance(gl.result.lines, vatId, d) || 0 : 0, vatExpected = -vatSub.expected || 0;
  const vatViolations = checkVatSubledger(gl.input, gl.result, gl.startDate, d);
  const vat = { ledger: vatLedger, subledger: vatExpected, difference: vatLedger - vatExpected, ok: vatLedger === vatExpected && vatViolations.length === 0, violations: vatViolations };
  return {
    cash, prepaid: prepaidRow, receivable: receivableRow, payable: payableRow, vat, balanced, violations: v,
    ok: cash.ok && prepaidRow.ok && receivableRow.ok && payableRow.ok && vat.ok && balanced.ok,
  };
}

function crossCheckRows(gl: AccrualGl, d: string): Row[] {
  const c = accrualCrossChecks(gl, d);
  return [
    head("Pemeriksaan silang buku akrual"),
    line("   Saldo kas & bank menurut buku akrual", c.cash.accrual),
    line("   Saldo kas & bank menurut buku kas", c.cash.cash),
    line(ok(c.cash.ok, "Selisih kas"), c.cash.difference),
    line("   Piutang usaha (1-1300) menurut buku besar", c.receivable.ledger),
    line("   Piutang usaha menurut sub-buku invoice", c.receivable.subledger),
    line(ok(c.receivable.ok, "Selisih piutang"), c.receivable.difference),
    line("   Utang usaha (2-1100) menurut buku besar", c.payable.ledger),
    line("   Utang usaha menurut sub-buku tagihan pemasok", c.payable.subledger),
    line(ok(c.payable.ok, "Selisih utang usaha"), c.payable.difference),
    line("   Beban dibayar di muka (1-1500) menurut buku besar", c.prepaid.ledger),
    line("   Beban dibayar di muka menurut jadwal prabayar", c.prepaid.subledger),
    line(ok(c.prepaid.ok, "Selisih beban dibayar di muka"), c.prepaid.difference),
    line("   PPN keluaran (2-1210) menurut buku besar", c.vat.ledger),
    line("   PPN keluaran menurut sub-buku per sumber (I-8)", c.vat.subledger),
    line(ok(c.vat.ok, "Selisih PPN keluaran"), c.vat.difference),
    // B-06: jurnal/neraca saldo tidak seimbang (I-2) — hanya muncul bila gagal (kondisi normal: keluaran tidak berubah).
    ...(c.balanced.ok ? [] : [{ item: "Jurnal buku akrual seimbang — TIDAK COCOK, hubungi Administrator", amount: null, kind: "total" } satisfies Row]),
  ];
}

async function buildAccrual(type: AccrualStatementType, p: { from: string; to: string; accountId?: string }, gl?: AccrualGl): Promise<ReportTable> {
  const { to, accountId } = p;
  const g = gl ?? (await loadAccrualGl(to));
  const S = g.startDate;
  const { from, clamped } = clamp(p.from, S);
  const columns = statementColumns;
  const asOf = `Per ${formatDateLong(to)}`;

  if (type === "income-statement") {
    const r = glIncome(g.lines, g.coa, from, to);
    return {
      type, title: "Laporan Laba Rugi (Basis Akrual)", columns, rows: incomeRows(r), ...base(periodText(from, to)),
      description: `Dari buku akrual: pendapatan diakui saat program dilaksanakan, bukan saat uang diterima.${clamped ? clampNote(S) : ""}${diagnosticsNote(g, to)}`,
    };
  }
  if (type === "balance-sheet") {
    const r = balanceSheet(g.lines, g.coa, to);
    return {
      type, title: "Laporan Posisi Keuangan / Neraca (Basis Akrual)", columns, rows: [...balanceRows(r), ...crossCheckRows(g, to)], ...base(asOf),
      description: `Per ${formatDateLong(to)}.${diagnosticsNote(g, to)}`,
    };
  }
  if (type === "trial-balance") {
    const tb = trialBalance(g.lines, g.coa, to);
    const t = trialBalanceTable(tb);
    return { type, title: "Neraca Saldo (Basis Akrual)", description: "Saldo seluruh akun buku akrual; total debit harus sama dengan total kredit.", ...t, ...base(asOf), totals: t.totals, balanced: tb.balanced };
  }
  if (type === "general-ledger") {
    if (!accountId) throw Errors.validation("Pilih akun untuk buku besar.", { accountId: "Wajib dipilih" });
    const account = g.coa.find((a) => a.id === accountId);
    if (!account) throw Errors.notFound("Akun");
    const t = generalLedgerTable(generalLedger(g.lines, account, from, to));
    return {
      type, title: `Buku Besar (Basis Akrual) — ${account.code} ${account.name}`, ...t, ...base(periodText(from, to)), totals: t.totals,
      description: `Mutasi akun buku akrual dengan saldo berjalan menurut sisi normal akun.${clamped ? clampNote(S) : ""}`,
    };
  }
  if (type === "profit-bridge") {
    const b = profitBridge({ coa: g.coa, cashLines: g.result.cashLines, accrualLines: g.result.lines, from, to, payments: g.input.payments, ...(g.input.preStartReversalIds ? { preStartReversalIds: g.input.preStartReversalIds } : {}) });
    const rows: Row[] = [
      head("Laba (rugi) bersih menurut kedua buku"),
      line("   Laba (rugi) bersih — buku akrual", b.accrualProfit),
      line("   Laba (rugi) bersih — buku kas", b.cashProfit),
      line("Selisih laba akrual − laba kas", b.difference),
      head("Dijelaskan oleh mutasi akun akrual"),
      ...b.rows.map((r) => line(`   ${r.label} (${r.codes.join(", ")})`, r.amount)),
      line("Jumlah yang dijelaskan", b.explained),
      // B-07: rincian informatif (tidak ikut dijumlah) — ember 3-2100 dan pajak per sumber baris.
      ...(b.equityBySource.length ? [head("Rincian koreksi saldo awal 3-2100 menurut sumber"), ...b.equityBySource.map((r) => line(`      · ${r.label}`, r.amount))] : []),
      ...(b.taxBySource.length ? [head("Rincian selisih pengakuan pajak menurut sumber"), ...b.taxBySource.map((r) => line(`      · ${r.label}`, r.amount))] : []),
      // Keputusan #91 (C-13): selisih pembulatan PPN setelah nota kredit (≤ Rp1/invoice) pada invoice yang LUNAS di periode ini — buku kas tidak
      // diubah; diberi label, tidak dijumlah (informasi).
      // R6-A5: selisih > Rp1 bukan pembulatan — baris tersendiri tanpa label pembulatan.
      ...(() => {
        const all = vatRoundingResiduals(g.input, to, from);
        const list = (v: typeof all) => `${v.length} invoice: ${v.slice(0, 5).map((x) => x.label).join(", ")}${v.length > 5 ? ", …" : ""}`;
        const sum = (v: typeof all) => v.reduce((s, x) => s + x.residual, 0);
        const rounding = all.filter(isVatRounding), beyond = all.filter((x) => !isVatRounding(x));
        return [
          ...(rounding.length ? [line(`      Informasi: selisih pembulatan PPN nota kredit pada invoice yang lunas di periode ini (${list(rounding)}; keputusan #91 — buku kas tidak diubah)`, sum(rounding))] : []),
          ...(beyond.length ? [line(`      Selisih PPN di luar pembulatan pada invoice yang lunas di periode ini (${list(beyond)}) — hubungi Administrator`, sum(beyond))] : []),
        ];
      })(),
      ...(b.otherAccounts.length ? [head("Akun neraca lain yang berbeda antara kedua buku (seharusnya tidak ada)"), ...itemLines(b.otherAccounts)] : []),
      line(ok(b.unexplained === 0, "Selisih tidak terjelaskan"), b.unexplained),
    ];
    return {
      type, title: "Rekonsiliasi Laba Kas ↔ Akrual", columns, rows, ...base(periodText(from, to)),
      description: `Laba akrual − laba kas = perubahan piutang, pendapatan diterima di muka, uang muka pelanggan, dan akun akrual lain pada periode yang sama.${clamped ? clampNote(S) : ""}`,
    };
  }
  if (type === "deferred-revenue") return deferredRevenueTable(g, to);
  if (type === "payables") return payablesTable(g, to);
  if (type === "prepaid-expenses") return prepaidTable(g, to);
  return customerAdvancesTable(g, to);
}

function deferredRevenueTable(g: AccrualGl, d: string): ReportTable {
  const deferredId = g.coa.find((a) => a.code === CODE_DEFERRED_REVENUE)!.id;
  const rows: Row[] = [];
  let total = { dpp: 0, recognized: 0, reduced: 0, remaining: 0 };
  for (const t of g.result.items) {
    const inv = g.invoices.get(t.invoiceId)!;
    if (inv.invoiceDate > d) continue;
    const done = t.movements.filter((m) => m.date <= d);
    const sum = (kinds: string[]) => done.filter((m) => kinds.includes(m.kind)).reduce((s, m) => s + m.amount, 0);
    const recognized = sum(["ISSUE_RECOGNIZED", "RECOGNIZE"]), reduced = sum(["CREDIT_NOTE", "CANCEL"]) - sum(["CREDIT_NOTE_CANCEL"]);
    const remaining = t.dpp - recognized - reduced;
    if (remaining === 0) continue;
    const next = t.movements.find((m) => m.date > d && m.kind === "RECOGNIZE" && m.amount !== 0) ?? null;
    const plan = planTimeline(g.input.invoices.find((i) => i.id === t.invoiceId)!.items.find((it) => it.id === t.itemId)!.plans, inv.invoiceDate).at(-1)?.plan ?? null;
    const period = plan?.recognition === "PROGRAM" && plan.programStart && plan.programEnd ? `${formatDateShort(plan.programStart)} – ${formatDateShort(plan.programEnd)}` : plan ? "Diakui saat terbit" : "Belum diisi";
    rows.push({
      number: inv.number, customer: inv.customer, invoiceDate: inv.invoiceDate, lineNo: t.lineNo, description: inv.items.get(t.itemId)?.description ?? "", period,
      dpp: t.dpp, recognized, reduced, remaining, nextDate: next?.date ?? null, nextAmount: next?.amount ?? null,
    });
    total = { dpp: total.dpp + t.dpp, recognized: total.recognized + recognized, reduced: total.reduced + reduced, remaining: total.remaining + remaining };
  }
  const ledger = 0 - netBalance(g.result.lines, deferredId, d);
  return {
    type: "deferred-revenue", title: "Pendapatan Diterima di Muka (Basis Akrual)",
    description: `Sisa pendapatan program yang belum dilaksanakan per ${formatDateLong(d)}, per baris invoice, beserta jadwal pengakuan berikutnya.${diagnosticsNote(g, d)}`,
    columns: [
      { key: "number", label: "No. invoice", type: "text", width: 16 }, { key: "customer", label: "Pelanggan", type: "text", width: 24 },
      { key: "invoiceDate", label: "Tgl invoice", type: "date", width: 11 }, { key: "lineNo", label: "Baris", type: "number", width: 6 },
      { key: "description", label: "Uraian", type: "text", width: 24 }, { key: "period", label: "Periode program", type: "text", width: 20 },
      { key: "dpp", label: "Nilai (DPP)", type: "money", width: 14 }, { key: "recognized", label: "Diakui", type: "money", width: 14 },
      { key: "reduced", label: "Nota kredit/batal", type: "money", width: 13 }, { key: "remaining", label: "Sisa ditangguhkan", type: "money", width: 14 },
      { key: "nextDate", label: "Pengakuan berikutnya", type: "date", width: 12 }, { key: "nextAmount", label: "Nilai berikutnya", type: "money", width: 13 },
    ],
    rows, ...base(`Per ${formatDateLong(d)}`),
    totals: { number: "TOTAL", customer: null, invoiceDate: null, lineNo: null, description: null, period: null, dpp: total.dpp, recognized: total.recognized, reduced: total.reduced, remaining: total.remaining, nextDate: null, nextAmount: null },
    summary: {
      heading: "Pemeriksaan silang",
      lines: [
        { label: "Jumlah sisa ditangguhkan per baris invoice", count: rows.length, amount: total.remaining },
        { label: "Saldo akun 2-1300 Pendapatan Diterima di Muka (buku akrual)", amount: ledger },
        { label: ledger === total.remaining ? "Selisih (harus 0) ✓ cocok" : "Selisih (harus 0) — TIDAK COCOK, hubungi Administrator", amount: ledger - total.remaining, emphasis: true },
      ],
      note: "Nilai (DPP) = porsi baris setelah diskon tambahan, termasuk bagian transport/administrasi. Pendapatan diakui per segmen kalender program (akhir bulan / akhir program).",
    },
  };
}

/**
 * WP-07: Daftar Utang & umur utang per tanggal `d` (pola laporan piutang): tagihan pemasok disetujui yang masih bersisa pada `d`
 * (sisa = total − pembayaran tertaut yang berlaku pada `d`), umur dihitung dari jatuh tempo. Pemeriksaan silang I-6 terhadap saldo 2-1100.
 */
function payablesTable(g: AccrualGl, d: string): ReportTable {
  const payableId = g.coa.find((a) => a.code === CODE_PAYABLE)!.id;
  const entryDate = new Map(g.input.entries.map((e) => [e.id, e.date]));
  const rows: Row[] = [];
  let total = 0, paid = 0, remaining = 0;
  for (const b of g.input.vendorBills) {
    if (b.cancelDate != null && (b.cancelDate <= d || b.cancelDate < g.startDate)) continue;
    const rest = billRemainingAt(b, g.input.billPayments, entryDate, d);
    if (rest <= 0) continue;
    const info = g.bills.get(b.id)!;
    const late = Math.max(0, diffDays(info.dueDate, d));
    rows.push({
      number: info.number, vendor: info.vendorName, billNumber: info.billNumber, billDate: info.billDate, dueDate: info.dueDate, description: info.description,
      total: b.total, paid: b.total - rest, remaining: rest, daysOverdue: late,
      aging: late === 0 ? "Belum jatuh tempo" : late <= 30 ? "1–30 hari" : late <= 60 ? "31–60 hari" : late <= 90 ? "61–90 hari" : "> 90 hari",
    });
    total += b.total; paid += b.total - rest; remaining += rest;
  }
  rows.sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)) || String(a.number).localeCompare(String(b.number)));
  const ledger = -netBalance(g.result.lines, payableId, d) || 0;
  const expected = expectedPayable(g.input.vendorBills, g.input.billPayments, g.input.entries, g.startDate, d);
  const bucket = (label: string) => rows.filter((r) => r.aging === label);
  const buckets = ["Belum jatuh tempo", "1–30 hari", "31–60 hari", "61–90 hari", "> 90 hari"].map((label) => ({ label: `   ${label}`, count: bucket(label).length, amount: bucket(label).reduce((s, r) => s + Number(r.remaining), 0) }));
  return {
    type: "payables", title: "Daftar Utang Usaha & Umur Utang (Basis Akrual)",
    description: `Tagihan pemasok yang disetujui dan belum lunas per ${formatDateLong(d)}. Pembayaran dihitung dari entri kas yang ditautkan dan sudah disetujui; umur dihitung dari jatuh tempo.`,
    columns: [
      { key: "number", label: "No. tagihan", type: "text", width: 11 }, { key: "vendor", label: "Pemasok", type: "text", width: 26 },
      { key: "billNumber", label: "No. dari pemasok", type: "text", width: 16 }, { key: "billDate", label: "Tgl tagihan", type: "date", width: 11 },
      { key: "dueDate", label: "Jatuh tempo", type: "date", width: 11 }, { key: "description", label: "Keterangan", type: "text", width: 26 },
      { key: "total", label: "Total tagihan", type: "money", width: 14 }, { key: "paid", label: "Dibayar", type: "money", width: 14 },
      { key: "remaining", label: "Sisa utang", type: "money", width: 14 }, { key: "daysOverdue", label: "Hari terlambat", type: "number", width: 9 },
      { key: "aging", label: "Umur utang", type: "text", width: 16 },
    ],
    rows, ...base(`Per ${formatDateLong(d)}`),
    totals: { number: "TOTAL UTANG", vendor: null, billNumber: null, billDate: null, dueDate: null, description: null, total, paid, remaining, daysOverdue: null, aging: null },
    summary: {
      heading: "Umur utang & pemeriksaan silang",
      lines: [
        ...buckets,
        { label: "Jumlah sisa utang per tagihan", count: rows.length, amount: remaining },
        { label: "Saldo akun 2-1100 Utang Usaha (buku akrual)", amount: ledger },
        { label: ledger === remaining && expected === remaining ? "Selisih (harus 0) ✓ cocok" : "Selisih (harus 0) — TIDAK COCOK, hubungi Administrator", amount: ledger - remaining, emphasis: true },
      ],
      note: "Tagihan pemasok tercatat bruto (termasuk PPN masukan). Pembayaran yang entri kasnya masih menunggu persetujuan belum mengurangi utang.",
    },
  };
}

/**
 * WP-08: Beban Dibayar di Muka per tanggal `d`: entri kas berjadwal (disetujui, ≤ d) yang masih bersisa, beserta amortisasi berikutnya.
 * Pemeriksaan silang I-6 terhadap saldo 1-1500.
 */
function prepaidTable(g: AccrualGl, d: string): ReportTable {
  const prepaidId = g.coa.find((a) => a.code === CODE_PREPAID_EXPENSE)?.id;
  const coaById = new Map(g.coa.map((a) => [a.id, a]));
  const rows: Row[] = [];
  let scheduled = 0, expensed = 0, remaining = 0;
  for (const t of g.result.prepaid) {
    if (t.entryDate > d) continue;
    const rest = prepaidRemainingAt(t, d);
    if (rest === 0) continue;
    const info = g.prepaid.get(t.entryId);
    const acct = coaById.get(t.counterAccountId);
    const next = t.movements.find((m) => m.date > d && m.kind === "AMORTIZE" && m.amount !== 0) ?? null;
    rows.push({
      entryDate: t.entryDate, payee: info?.payee ?? "", description: info?.description ?? t.label, account: acct ? `${acct.code} ${acct.name}` : "",
      period: `${formatDateShort(t.current.coverageStart)} – ${formatDateShort(t.current.coverageEnd)}`,
      scheduled: t.current.amount, expensed: t.current.amount - rest, remaining: rest, nextDate: next?.date ?? null, nextAmount: next ? -next.amount : null,
    });
    scheduled += t.current.amount; expensed += t.current.amount - rest; remaining += rest;
  }
  rows.sort((a, b) => String(a.entryDate).localeCompare(String(b.entryDate)));
  const ledger = prepaidId ? netBalance(g.result.lines, prepaidId, d) : 0;
  const expected = expectedPrepaid(g.result.prepaid, d);
  return {
    type: "prepaid-expenses", title: "Beban Dibayar di Muka (Basis Akrual)",
    description: `Pembayaran untuk manfaat lebih dari satu bulan yang belum dibebankan per ${formatDateLong(d)}, per entri kas, beserta amortisasi berikutnya. Hanya entri yang sudah disetujui.`,
    columns: [
      { key: "entryDate", label: "Tgl bayar", type: "date", width: 11 }, { key: "payee", label: "Penerima", type: "text", width: 20 },
      { key: "description", label: "Keterangan", type: "text", width: 26 }, { key: "account", label: "Akun beban", type: "text", width: 22 },
      { key: "period", label: "Periode manfaat", type: "text", width: 20 }, { key: "scheduled", label: "Nominal dijadwalkan", type: "money", width: 14 },
      { key: "expensed", label: "Sudah dibebankan", type: "money", width: 14 }, { key: "remaining", label: "Sisa dibayar di muka", type: "money", width: 14 },
      { key: "nextDate", label: "Amortisasi berikutnya", type: "date", width: 12 }, { key: "nextAmount", label: "Nilai berikutnya", type: "money", width: 13 },
    ],
    rows, ...base(`Per ${formatDateLong(d)}`),
    totals: { entryDate: "TOTAL", payee: null, description: null, account: null, period: null, scheduled, expensed, remaining, nextDate: null, nextAmount: null },
    summary: {
      heading: "Pemeriksaan silang",
      lines: [
        { label: "Jumlah sisa dibayar di muka per entri", count: rows.length, amount: remaining },
        { label: "Saldo akun 1-1500 Beban Dibayar di Muka (buku akrual)", amount: ledger },
        { label: ledger === remaining && expected === remaining ? "Selisih (harus 0) ✓ cocok" : "Selisih (harus 0) — TIDAK COCOK, hubungi Administrator", amount: ledger - remaining, emphasis: true },
      ],
      note: "Amortisasi per segmen kalender (akhir bulan / akhir manfaat), rumus harian. Jadwal pada pengeluaran yang masih menunggu persetujuan belum dibukukan.",
    },
  };
}

function customerAdvancesTable(g: AccrualGl, d: string): ReportTable {
  const advanceId = g.coa.find((a) => a.code === CODE_CUSTOMER_ADVANCE)!.id;
  const rows: Row[] = [];
  let received = 0;
  for (const inv of g.input.invoices) {
    if (inv.invoiceDate <= d) continue;
    const pays = g.input.payments.filter((p) => p.invoiceId === inv.id && p.date <= d);
    const s = pays.reduce((sum, p) => sum + p.amount + p.withholding, 0);
    if (pays.length === 0 || s === 0) continue;
    const info = g.invoices.get(inv.id)!;
    rows.push({ number: info.number, customer: info.customer, invoiceDate: inv.invoiceDate, total: inv.total, count: pays.length, received: s, balance: inv.total - s });
    received += s;
  }
  const ledger = 0 - netBalance(g.result.lines, advanceId, d);
  const expected = expectedAdvances(g.input, d);
  return {
    type: "customer-advances", title: "Uang Muka Pelanggan (Basis Akrual)",
    description: `Uang yang sudah diterima per ${formatDateLong(d)} atas invoice yang tanggalnya masih setelah tanggal itu (dicatat sebagai kewajiban 2-1310 sampai invoice terbit).`,
    columns: [
      { key: "number", label: "No. invoice", type: "text", width: 18 }, { key: "customer", label: "Pelanggan", type: "text", width: 30 },
      { key: "invoiceDate", label: "Tgl invoice", type: "date", width: 13 }, { key: "total", label: "Total invoice", type: "money", width: 16 },
      { key: "count", label: "Jml. pembayaran", type: "number", width: 10 }, { key: "received", label: "Uang muka diterima", type: "money", width: 16 },
      { key: "balance", label: "Sisa tagihan", type: "money", width: 16 },
    ],
    rows, ...base(`Per ${formatDateLong(d)}`),
    totals: { number: "TOTAL", customer: null, invoiceDate: null, total: null, count: null, received, balance: null },
    summary: {
      heading: "Pemeriksaan silang",
      lines: [
        { label: "Jumlah uang muka per invoice", count: rows.length, amount: received },
        { label: "Saldo akun 2-1310 Uang Muka Pelanggan (buku akrual)", amount: ledger },
        { label: ledger === expected && expected === received ? "Selisih (harus 0) ✓ cocok" : "Selisih (harus 0) — TIDAK COCOK, hubungi Administrator", amount: ledger - received, emphasis: true },
      ],
      note: "Uang muka = pembayaran (termasuk PPh dipotong) yang diterima sebelum tanggal invoice. Saat invoice terbit, uang muka otomatis menjadi pelunasan piutang.",
    },
  };
}

/**
 * P0-2: diagnostik ERROR bertanggal ≤ `to` → spanduk "Data perlu ditinjau: N masalah" di layar (`alert`) dan di awal penafian (ikut CSV/Excel/PDF).
 * Laporan tetap tampil dengan perlakuan aman mesin; daftar periksa tutup buku menolak bulan itu (`accrual-diagnostics`).
 */
export function reviewAlert(gl: AccrualGl, to: string): string | null {
  const errs = errorDiagnostics(gl.result.diagnostics, to);
  if (!errs.length) return null;
  const shown = errs.slice(0, 3).map((d) => `${d.label}: ${d.message}`).join("; ");
  return `Data perlu ditinjau: ${errs.length} masalah — ${shown}${errs.length > 3 ? "; …" : ""}. Angka laporan memakai perlakuan aman sementara; hubungi Administrator.`;
}
function withReviewAlert(t: ReportTable, gl: AccrualGl, to: string): ReportTable {
  const alert = reviewAlert(gl, to);
  if (!alert) return t;
  const n = errorDiagnostics(gl.result.diagnostics, to).length;
  return { ...t, alert, disclaimer: `PERHATIAN — Data perlu ditinjau: ${n} masalah. ${t.disclaimer}` };
}

/** Laporan basis akrual (dipanggil `runStatement`). `compare` untuk laba rugi dan neraca. */
export async function runAccrualStatement(actor: Actor, type: AccrualStatementType, q: { from: string; to: string; accountId?: string; compare: CompareMode }): Promise<ReportTable> {
  assertCan(actor, "finance:view");
  const gl = await loadAccrualGl(q.to);
  return withReviewAlert(await runAccrualStatementOn(gl, type, q), gl, q.to);
}

async function runAccrualStatementOn(gl: AccrualGl, type: AccrualStatementType, q: { from: string; to: string; accountId?: string; compare: CompareMode }): Promise<ReportTable> {
  const cur = await buildAccrual(type, q, gl);
  if ((type !== "income-statement" && type !== "balance-sheet") || q.compare === "none") return cur;
  const asof = type === "balance-sheet";
  const prevRange = comparativeRange(asof ? "asof" : "range", q.from, q.to, q.compare);
  const label = asof ? `Per ${formatDateLong(prevRange.to)}` : periodText(prevRange.from, prevRange.to);
  if (prevRange.to < gl.startDate) return comparativeTable(cur, null, `${label} (${NOT_AVAILABLE}: buku akrual dimulai ${formatDateLong(gl.startDate)})`);
  // Pembanding = laporan biasa untuk rentang pembanding (dari snapshot yang sama: buku hanya dibaca sampai tanggal masing-masing).
  const prev = await buildAccrual(type, { ...prevRange, accountId: q.accountId }, gl);
  const partial = !asof && prevRange.from < gl.startDate;
  return comparativeTable(cur, prev, partial ? `${periodText(gl.startDate, prevRange.to)} (sebagian: buku akrual dimulai ${formatDateLong(gl.startDate)})` : label);
}

// ───────────────────────────── PPN menurut buku akrual (halaman Pajak) ─────────────────────────────

export interface AccrualVatMonth { month: string; asOf: string; ending: number | null }
export interface AccrualVatSummary { startDate: string | null; from: string; to: string; months: AccrualVatMonth[]; ending: number | null }

/**
 * Saldo utang PPN (2-1210) menurut BUKU AKRUAL per akhir bulan dalam rentang (PPN diakui saat faktur/invoice terbit, dikurangi setoran).
 * Pelengkap rekap PPN dua sisi yang ada (`getVatSummary`, tidak diubah). Bulan sebelum buku akrual dimulai: `ending = null` ("tidak tersedia").
 */
export async function getAccrualVatSummary(actor: Actor, q: { from: string; to: string }): Promise<AccrualVatSummary> {
  assertCan(actor, "finance:view");
  const S = await getAccrualStartDate();
  const months: AccrualVatMonth[] = [];
  for (let m = q.from.slice(0, 7); m <= q.to.slice(0, 7);) {
    const [y, mm] = m.split("-").map(Number) as [number, number];
    const end = new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10);
    months.push({ month: m, asOf: end < q.to ? end : q.to, ending: null });
    m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, "0")}`;
  }
  if (!S || q.to < S) return { startDate: S, from: q.from, to: q.to, months, ending: null };
  const gl = await loadAccrualGl(q.to);
  const vat = gl.coa.find((a) => a.code === CODE_VAT_OUT)!;
  const bal = (d: string) => naturalBalance(vat.type, Math.max(netBalance(gl.result.lines, vat.id, d), 0), Math.max(-netBalance(gl.result.lines, vat.id, d), 0));
  for (const m of months) if (m.asOf >= S) m.ending = bal(m.asOf);
  return { startDate: S, from: q.from, to: q.to, months, ending: bal(q.to) };
}

/** Saldo 2-1210 buku akrual per hari ini (kartu Ringkasan pajak), atau null bila buku akrual belum berlaku hari ini. */
export async function getAccrualVatBalanceToday(actor: Actor): Promise<{ startDate: string | null; asOf: string; balance: number | null; error?: string }> {
  assertCan(actor, "finance:view");
  const today = todayIso(env().APP_TIMEZONE);
  const S = await getAccrualStartDate();
  if (!S || today < S) return { startDate: S, asOf: today, balance: null };
  try {
    const r = await getAccrualVatSummary(actor, { from: today, to: today });
    return { startDate: S, asOf: today, balance: r.ending };
  } catch (e) {
    // Kartu pelengkap: buku akrual yang belum dapat disusun tidak boleh menjatuhkan halaman Pajak (rekap basis kas tetap tampil).
    if (e instanceof AppError) return { startDate: S, asOf: today, balance: null, error: e.message };
    throw e;
  }
}
