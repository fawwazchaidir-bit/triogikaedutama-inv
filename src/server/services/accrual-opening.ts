import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma, type Tx } from "../db";
import { env } from "../env";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { actorCan, assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { getAccrualStartDate } from "./accrual-settings";
import { accrualCrossChecks, loadAccrualGlTx, type AccrualGl } from "./accrual-ledger";
import { accrualOpeningLocked } from "./accrual-opening-lock";
import { lockInvoice } from "./invoice-lock";
import { backfillRefundCreditNotes } from "./credit-notes";
import { createAccrualJournalTx } from "./accrual-journals";
import { checkVendorDuplicates, createVendorBillTx, vendorSchema } from "./vendor-bills";
import { createPrepaidScheduleTx } from "./prepaid";
import { byCode, hashTb } from "./period-hash";
import { balanceSheet, trialBalance, CODE_OPENING_EQUITY, type GlAccount, type GlLine } from "@/lib/accounting/ledger";
import { parseCsv, CSV_MAX_CHARS, CSV_MAX_ROWS } from "@/lib/accounting/bank-csv";
import { programPeriodErrors } from "@/lib/accounting/accrual/program-period";
import { prevDay } from "@/lib/accounting/accrual/recognition";
import { CODE_ACCRUED_EXPENSE, CODE_RECEIVABLE } from "@/lib/accounting/accrual/accounts";
import { asGlLines, describeDiagnostic, errorDiagnostics } from "@/lib/accounting/accrual/types";
import { periodLabel } from "@/lib/accounting/periods";
import type { CheckItem } from "@/lib/accounting/periods";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { formatRupiah } from "@/lib/finance/money";
import { refKey } from "@/lib/finance/reference";
import { formatDateLong, monthLabel, todayIso } from "@/lib/format";
import { getAccrualLockedThrough, lockedAccrualThrough } from "./accrual-period-lock";
import { isoDate, normalizeName, uuid } from "@/lib/validation/common";

/**
 * ═══════════ SALDO AWAL AKRUAL (WP-09) ═══════════
 * Wizard `/accruals/opening`: menampilkan R0 (dihitung mesin `buildAccrualOpening`, tidak disimpan), menulis data sumbernya (inventarisasi periode
 * program, impor G0-1/G0-3/G0-4/G0-5), lalu MENGUNCI saldo awal: baris `accrual_openings` berisi foto R0 + sha256 + pernyataan Finance Manager.
 * Setelah dikunci, data yang menentukan R0 beku (trigger `accrual_opening_frozen`); foto diperiksa ulang di wizard dan `db:reconcile`.
 * Keputusan pimpinan 8 Des 2026: docs/RENCANA-AKRUAL.md §8 WP-09. Urutan kunci advisory: `books_lock` (bersama) → `accrual_opening`.
 */

const rp = (n: number) => formatRupiah(n, "PLAIN");
/** Hilangkan −0 (hasil negasi saldo nol) dari angka yang dikirim ke klien. */
const nz = (n: number) => n || 0;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** JSON kanonik (kunci objek terurut) — hash foto tidak bergantung urutan kunci jsonb. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

// ───────────────────────────── foto saldo awal ─────────────────────────────

/**
 * SOP K-9 (8 Des 2026) untuk jurnal manual kas < S yang menyentuh 1-1300/2-1100: koreksi diselesaikan sebelum tutup buku bulan terakhir
 * sebelum S; pembalikan sesudah S dicatat buku akrual sebagai koreksi saldo awal (R10a). S = 2027-01-01 → "Desember 2026" / "1 Januari 2027".
 */
export const k9SopText = (S: string): string =>
  `Koreksi atas jurnal ini sebaiknya diselesaikan sebelum tutup buku ${monthLabel(prevDay(S).slice(0, 7))}. Pembalikan pada atau sesudah ${formatDateLong(S)} dicatat sebagai koreksi saldo awal di buku akrual.`;

export const OPENING_PARTS = ["transfer", "receivable", "deferred", "advance", "payable", "prepaid", "accrued"] as const;
export type OpeningPart = (typeof OPENING_PARTS)[number];
export const OPENING_PART_LABEL: Record<OpeningPart, string> = {
  transfer: "Pindahan buku kas", receivable: "Piutang usaha & PPN belum dibayar", deferred: "Pendapatan diterima di muka", advance: "Uang muka pelanggan",
  payable: "Utang usaha (tagihan pemasok pembuka)", prepaid: "Beban dibayar di muka", accrued: "Beban masih harus dibayar pembuka",
};
const partOf = (sourceId: string): OpeningPart => (sourceId.startsWith("opening:jurnal:") ? "accrued" : (sourceId.slice("opening:".length) as OpeningPart));

export interface OpeningSnapshot {
  version: 1;
  startDate: string;
  /** Hash neraca saldo buku kas per S−1 (rumus sama dengan foto tutup buku). */
  cashTbHash: string;
  /** Pengaruh tiap bagian ke 3-2100 (kredit − debit). */
  equity: Record<OpeningPart, number>;
  totals: { receivable: number; vatUnpaid: number; deferred: number; advances: number; advancesVat: number; payable: number; payableVat: number; prepaid: number; accrued: number };
  /** Neraca saldo baris saldo awal akrual (sumber ACCRUAL_OPENING) per S: [kode, debit − kredit]. */
  rows: [string, number][];
}

const openingLines = (gl: AccrualGl): GlLine[] => asGlLines(gl.result.lines.filter((l) => l.source === "ACCRUAL_OPENING"));

function buildSnapshot(gl: AccrualGl): OpeningSnapshot {
  const S = gl.startDate, eve = prevDay(S), o = gl.result.opening;
  const cashTb = trialBalance(gl.result.cashLines, gl.coa, eve);
  const equityId = gl.coa.find((a) => a.code === CODE_OPENING_EQUITY)!.id;
  const equity = Object.fromEntries(OPENING_PARTS.map((p) => [p, 0])) as Record<OpeningPart, number>;
  const lines = openingLines(gl);
  for (const l of lines) if (l.accountId === equityId) equity[partOf(l.sourceId)] += l.credit - l.debit;
  for (const p of OPENING_PARTS) equity[p] = nz(equity[p]);
  const tb = trialBalance(lines, gl.coa, S);
  return {
    version: 1, startDate: S, cashTbHash: hashTb(eve, cashTb.rows.map((r) => ({ code: r.code, net: r.net }))), equity,
    totals: {
      receivable: o.receivable.total, vatUnpaid: o.receivable.vatUnpaid, deferred: o.deferred.total, advances: o.advances.total, advancesVat: o.advances.vatBooked,
      payable: o.payables.target, payableVat: o.payableBills.vat, prepaid: o.prepaid.total, accrued: o.accruedExpenses.total,
    },
    rows: tb.rows.filter((r) => r.net !== 0).map((r): [string, number] => [r.code, r.net]).sort((a, b) => byCode(a[0], b[0])),
  };
}
const snapshotHash = (s: OpeningSnapshot) => sha256(canonical(s));
/** B-08: hash foto saldo awal akrual dihitung ulang dari buku akrual yang dimuat (rumus sama dengan saat kunci & `verifyAccrualOpening`). */
export const recomputeOpeningHash = (gl: AccrualGl): string => snapshotHash(buildSnapshot(gl));

// ───────────────────────────── data wizard ─────────────────────────────

export interface InventoryLineDto {
  itemId: string; invoiceId: string; invoiceNumber: string; customer: string; invoiceDate: string; cancelDate: string | null; lineNo: number; description: string;
  dpp: number; plan: { seq: number; recognition: "PROGRAM" | "AT_ISSUE"; programStart: string | null; programEnd: string | null; effectiveFrom: string } | null;
  /** Sisa pendapatan diterima di muka baris ini per S (masuk 2-1300 saldo awal). */
  deferredAtStart: number;
  /** "PRE" = invoice < S (menentukan saldo awal); "POST_MISSING" = invoice ≥ S yang terbit tanpa periode (sebelum WP-03). */
  group: "PRE" | "POST_MISSING";
  editable: boolean;
}
export interface SubledgerJournalDto { sourceId: string; label: string; date: string; lines: { code: string; debit: number; credit: number }[]; receivableNet: number; payableNet: number }
export interface OpeningLockDto {
  id: string; startDate: string; lockedAt: string; lockedByName: string; reason: string; snapshotHash: string; statement: unknown;
  reopenedAt: string | null; reopenedByName: string | null; reopenReason: string | null;
}
export interface SummaryRowDto { code: string; name: string; type: string; cash: number; accrual: number; difference: number }

export interface AccrualOpeningWizardDto {
  startDate: string | null;
  eve: string | null;
  /** Galat yang membuat wizard tidak dapat disusun (mis. buku akrual belum aktif / bagan akun belum siap). */
  unavailable: string | null;
  lock: OpeningLockDto | null;
  /** Foto kunci aktif masih cocok dengan hitung ulang hari ini. */
  lockVerified: boolean | null;
  history: OpeningLockDto[];
  can: { prepare: boolean; inventory: boolean };
  previewHash: string | null;
  transfer: { rows: { code: string; name: string; type: string; net: number }[]; profitToEquity: number } | null;
  receivable: { rows: { invoiceId: string; number: string; customer: string; invoiceDate: string; total: number; settled: number; receivable: number; vatUnpaid: number }[]; total: number; cashBookBalance: number; adjustment: number; vatUnpaid: number } | null;
  subledgerJournals: SubledgerJournalDto[];
  inventory: { lines: InventoryLineDto[]; withoutPlan: number; deferredTotal: number } | null;
  advances: { rows: { invoiceId: string; number: string; customer: string; invoiceDate: string; settled: number; vatBooked: number }[]; total: number; vatBooked: number } | null;
  payables: { rows: { billId: string; number: string; vendor: string; billNumber: string; billDate: string; total: number; paidBefore: number; remaining: number; vat: number }[]; total: number; vat: number; cashBookBalance: number; adjustment: number; pending: number } | null;
  accrued: { rows: { journalId: string; label: string; description: string; amount: number }[]; total: number } | null;
  prepaid: { rows: { entryId: string; entryDate: string; description: string; counterCode: string; amount: number; amortizedBefore: number; remaining: number }[]; total: number; cashBookBalance: number; adjustment: number; pending: number } | null;
  summary: { rows: SummaryRowDto[]; equityParts: { part: OpeningPart; label: string; amount: number }[]; cash: { assets: number; liabilities: number; equity: number }; accrual: { assets: number; liabilities: number; equity: number; balanced: boolean } } | null;
  checks: CheckItem[];
  canLock: boolean;
}

const userName = { select: { name: true } } as const;
type OpeningRow = Prisma.AccrualOpeningGetPayload<{ include: { lockedBy: typeof userName; reopenedBy: typeof userName } }>;
const toLockDto = (r: OpeningRow): OpeningLockDto => ({
  id: r.id, startDate: dateToIso(r.startDate), lockedAt: r.lockedAt.toISOString(), lockedByName: r.lockedBy.name, reason: r.reason, snapshotHash: r.snapshotHash,
  statement: r.statement, reopenedAt: r.reopenedAt?.toISOString() ?? null, reopenedByName: r.reopenedBy?.name ?? null, reopenReason: r.reopenReason,
});
const historyOf = (db: Tx | typeof prisma) => db.accrualOpening.findMany({ orderBy: { lockedAt: "desc" }, include: { lockedBy: userName, reopenedBy: userName } });

/** Pemeriksaan WAJIB sebelum mengunci (keputusan 2, 8 Des 2026). Pernyataan FM (jurnal manual, inventarisasi, "tidak ada") diperiksa saat mengunci. */
async function computeChecks(db: Tx | typeof prisma, gl: AccrualGl): Promise<CheckItem[]> {
  const S = gl.startDate, eve = prevDay(S);
  const y = Number(eve.slice(0, 4)), m = Number(eve.slice(5, 7));
  const checks: CheckItem[] = [];
  const add = (id: string, label: string, ok: boolean, detail: string) => checks.push({ id, label, severity: "HARD", ok, detail });
  const period = await db.accountingPeriod.findUnique({ where: { year_month: { year: y, month: m } } });
  const closed = period?.status === "CLOSED";
  add("cash-closed", `Periode kas ${periodLabel(y, m)} sudah ditutup`, closed, closed ? `Ditutup; buku kas sampai ${formatDateLong(eve)} terkunci` : `${periodLabel(y, m)} belum ditutup — tutup lewat halaman Tutup Buku (G0-8)`);
  const cashHash = hashTb(eve, trialBalance(gl.result.cashLines, gl.coa, eve).rows.map((r) => ({ code: r.code, net: r.net })));
  const same = closed && period!.snapshotHash === cashHash;
  add("cash-snapshot", `Neraca saldo kas per ${formatDateLong(eve)} sama dengan foto tutup buku`, same,
    !closed ? "Menunggu penutupan periode" : same ? "Hash cocok" : "Angka buku kas berubah sejak periode ditutup — periksa audit log");
  const pendingBills = await db.vendorBill.count({ where: { isOpening: true, status: "PENDING" } });
  add("pending-bills", "Tidak ada tagihan pemasok pembuka yang menunggu persetujuan", pendingBills === 0, pendingBills === 0 ? "Tidak ada" : `${pendingBills} tagihan menunggu — setujui atau tolak dulu`);
  const pendingPrepaid = await db.cashEntry.count({ where: { status: "PENDING", entryDate: { lt: isoToDate(S) }, prepaidSchedules: { some: {} } } });
  add("pending-prepaid", `Tidak ada pengeluaran sebelum ${formatDateLong(S)} berjadwal prabayar yang menunggu persetujuan`, pendingPrepaid === 0, pendingPrepaid === 0 ? "Tidak ada" : `${pendingPrepaid} pengeluaran menunggu — setujui atau tolak dulu`);
  const tb = trialBalance(gl.lines, gl.coa, S), bs = balanceSheet(gl.lines, gl.coa, S);
  // B-06: pemeriksa silang yang SAMA dengan neraca akrual dan tutup buku (prabayar per entri, jurnal seimbang, dst.).
  const c = accrualCrossChecks(gl, S);
  const why = (vs: { message: string }[]) => (vs.length ? ` — ${vs.slice(0, 2).map((x) => x.message).join("; ")}${vs.length > 2 ? ` (+${vs.length - 2} lainnya)` : ""}` : "");
  const balancedOk = tb.balanced && bs.balanced && c.balanced.ok;
  add("balanced", "Neraca saldo & neraca akrual seimbang", balancedOk, balancedOk ? `Aset ${rp(bs.totalAssets)}` : `Selisih debit/kredit ${rp(tb.totalDebit - tb.totalCredit)}, aset vs pasiva ${rp(bs.totalAssets - bs.totalLiabilities - bs.totalEquity)}${why(c.violations.balanced)}`);
  add("cross-cash", "Kas & bank buku akrual = buku kas", c.cash.ok, c.cash.ok ? rp(c.cash.cash) : `Selisih ${rp(c.cash.difference)}${why(c.violations.cash)}`);
  add("cross-receivable", "Piutang usaha = sub-buku invoice", c.receivable.ok, c.receivable.ok ? rp(c.receivable.ledger) : `Selisih ${rp(c.receivable.difference)}${why(c.violations.receivable)}`);
  add("cross-payable", "Utang usaha = sub-buku tagihan pemasok", c.payable.ok, c.payable.ok ? rp(c.payable.ledger) : `Selisih ${rp(c.payable.difference)}${why(c.violations.payable)}`);
  add("cross-prepaid", "Beban dibayar di muka = jadwal prabayar", c.prepaid.ok, c.prepaid.ok ? rp(c.prepaid.ledger) : `Selisih ${rp(c.prepaid.difference)}${why(c.violations.prepaid)}`);
  // P0-2: data sumber yang dilewati/dibatasi mesin (diagnostik ERROR) tidak boleh ikut terkunci ke saldo awal.
  const errs = errorDiagnostics(gl.result.diagnostics, S);
  add("diagnostics", "Data sumber buku akrual sah (tidak ada diagnostik galat mesin)", errs.length === 0,
    errs.length === 0 ? "Tidak ada masalah data" : errs.slice(0, 3).map(describeDiagnostic).join("; ") + (errs.length > 3 ? ` (+${errs.length - 3} lainnya)` : "") + " — perbaiki datanya (hubungi Administrator)");
  return checks;
}

function subledgerJournals(gl: AccrualGl): SubledgerJournalDto[] {
  const byId = new Map<string, SubledgerJournalDto>();
  for (const r of gl.result.opening.subledgerJournals) {
    const j = byId.get(r.sourceId) ?? byId.set(r.sourceId, { sourceId: r.sourceId, label: r.label, date: r.date, lines: [], receivableNet: 0, payableNet: 0 }).get(r.sourceId)!;
    j.lines.push({ code: r.code, debit: r.debit, credit: r.credit });
    if (r.code === CODE_RECEIVABLE) j.receivableNet += r.debit - r.credit; else j.payableNet += r.debit - r.credit;
  }
  return [...byId.values()].sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}

function inventoryLines(gl: AccrualGl, editable: { pre: boolean; post: boolean }): InventoryLineDto[] {
  const S = gl.startDate;
  const deferred = new Map(gl.result.opening.deferred.rows.map((r) => [r.itemId, r.amount]));
  const out: InventoryLineDto[] = [];
  for (const inv of gl.input.invoices) {
    const pre = inv.invoiceDate < S;
    const info = gl.invoices.get(inv.id)!;
    const cancelDate = info.cancelDate; // P2 C-12: tanggal batal nyata (masukan mesin menyembunyikan pembatalan setelah upTo = S)
    if (pre ? cancelDate !== null && cancelDate < S : cancelDate !== null) continue;
    for (const it of inv.items) {
      if (!pre && it.plans.length > 0) continue;
      const last = it.plans[it.plans.length - 1] ?? null;
      out.push({
        itemId: it.id, invoiceId: inv.id, invoiceNumber: info.number, customer: info.customer, invoiceDate: inv.invoiceDate, cancelDate,
        lineNo: it.lineNo, description: info.items.get(it.id)?.description ?? "", dpp: it.netAmount,
        plan: last ? { seq: last.seq, recognition: last.recognition, programStart: last.programStart, programEnd: last.programEnd, effectiveFrom: last.effectiveFrom } : null,
        deferredAtStart: deferred.get(it.id) ?? 0, group: pre ? "PRE" : "POST_MISSING", editable: pre ? editable.pre : editable.post,
      });
    }
  }
  return out;
}

const emptyWizard = (S: string | null, unavailable: string, history: OpeningLockDto[], can: AccrualOpeningWizardDto["can"]): AccrualOpeningWizardDto => ({
  startDate: S, eve: S ? prevDay(S) : null, unavailable, lock: history.find((h) => !h.reopenedAt) ?? null, lockVerified: null, history, can, previewHash: null,
  transfer: null, receivable: null, subledgerJournals: [], inventory: null, advances: null, payables: null, accrued: null, prepaid: null, summary: null, checks: [], canLock: false,
});

/** Data wizard (pratinjau dapat dibuka kapan saja; Staf hanya-baca). */
export async function getAccrualOpeningWizard(actor: Actor): Promise<AccrualOpeningWizardDto> {
  assertCan(actor, "finance:view");
  const can = { prepare: actorCan(actor, "accrual:open"), inventory: actorCan(actor, "revenue:reschedule") };
  return prisma.$transaction(async (tx) => {
    const S = await getAccrualStartDate(tx);
    const history = (await historyOf(tx)).map(toLockDto);
    if (!S) return emptyWizard(null, "Buku akrual belum diaktifkan (tanggal mulai diisi migrasi). Hubungi Administrator.", history, can);
    let gl: AccrualGl;
    try { gl = await loadAccrualGlTx(tx, S); }
    catch (e) { return emptyWizard(S, e instanceof Error ? e.message : String(e), history, can); }
    const eve = prevDay(S), o = gl.result.opening;
    const lock = history.find((h) => !h.reopenedAt) ?? null;
    const snap = buildSnapshot(gl), hash = snapshotHash(snap);
    const coaById = new Map(gl.coa.map((a) => [a.id, a]));
    const inv = (id: string) => gl.invoices.get(id)!;
    const billInfo = (id: string) => gl.bills.get(id);
    const preInfo = (id: string) => gl.prepaid.get(id);

    // ringkasan: neraca kas per S−1 vs saldo awal akrual per S, per akun neraca; 3-2100 kas termasuk laba buku kas yang dipindah.
    const cashTb = trialBalance(gl.result.cashLines, gl.coa, eve);
    const openTb = trialBalance(openingLines(gl), gl.coa, S);
    const pl = (t: string) => t === "PENDAPATAN" || t === "BEBAN";
    const cashNet = new Map(cashTb.rows.filter((r) => !pl(r.type)).map((r) => [r.code, r.net]));
    cashNet.set(CODE_OPENING_EQUITY, (cashNet.get(CODE_OPENING_EQUITY) ?? 0) - o.transfer.profitToEquity);
    const openNet = new Map(openTb.rows.map((r) => [r.code, r.net]));
    const codes = [...new Set([...cashNet.keys(), ...openNet.keys()])].sort();
    const summaryRows = codes.map((code) => {
      const a = gl.coa.find((x) => x.code === code)!;
      const cash = cashNet.get(code) ?? 0, accrual = openNet.get(code) ?? 0;
      return { code, name: a.name, type: a.type, cash: nz(cash), accrual: nz(accrual), difference: nz(accrual - cash) };
    }).filter((r) => r.cash !== 0 || r.accrual !== 0);
    const cashBs = balanceSheet(gl.result.cashLines, gl.coa, eve), openBs = balanceSheet(openingLines(gl), gl.coa, S);

    const checks = await computeChecks(tx, gl);
    if (lock) checks.push({ id: "not-locked", label: "Saldo awal akrual belum dikunci", severity: "HARD", ok: false, detail: `Sudah dikunci ${formatDateLong(lock.lockedAt.slice(0, 10))} oleh ${lock.lockedByName}` });
    const pendingBills = await tx.vendorBill.count({ where: { isOpening: true, status: "PENDING" } });
    const pendingPrepaid = await tx.cashEntry.count({ where: { status: "PENDING", entryDate: { lt: isoToDate(S) }, prepaidSchedules: { some: {} } } });

    return {
      startDate: S, eve, unavailable: null, lock, lockVerified: lock ? lock.snapshotHash === hash && lock.startDate === S : null, history, can, previewHash: hash,
      transfer: { rows: o.transfer.rows.filter((r) => r.net !== 0).map((r) => ({ code: r.code, name: coaById.get(r.accountId)!.name, type: coaById.get(r.accountId)!.type, net: r.net })), profitToEquity: o.transfer.profitToEquity },
      receivable: {
        rows: o.receivable.rows.filter((r) => r.receivable !== 0 || r.vatUnpaid !== 0).map((r) => ({ invoiceId: r.invoiceId, number: inv(r.invoiceId).number, customer: inv(r.invoiceId).customer, invoiceDate: inv(r.invoiceId).invoiceDate, total: r.total, settled: r.settled, receivable: r.receivable, vatUnpaid: r.vatUnpaid })),
        total: nz(o.receivable.total), cashBookBalance: nz(o.receivable.cashBookBalance), adjustment: nz(o.receivable.adjustment), vatUnpaid: nz(o.receivable.vatUnpaid),
      },
      subledgerJournals: subledgerJournals(gl),
      inventory: (() => {
        const lines = inventoryLines(gl, { pre: can.inventory && !lock, post: can.inventory });
        return { lines, withoutPlan: lines.filter((l) => !l.plan).length, deferredTotal: o.deferred.total };
      })(),
      advances: { rows: o.advances.rows.map((r) => ({ invoiceId: r.invoiceId, number: inv(r.invoiceId).number, customer: inv(r.invoiceId).customer, invoiceDate: inv(r.invoiceId).invoiceDate, settled: r.settled, vatBooked: r.vatBooked })), total: o.advances.total, vatBooked: o.advances.vatBooked },
      payables: {
        rows: o.payableBills.rows.map((r) => ({ billId: r.billId, number: r.label, vendor: billInfo(r.billId)?.vendorName ?? "", billNumber: billInfo(r.billId)?.billNumber ?? "", billDate: r.billDate, total: r.total, paidBefore: r.paidBefore, remaining: r.remaining, vat: r.vat })),
        total: nz(o.payableBills.total), vat: nz(o.payableBills.vat), cashBookBalance: nz(o.payables.cashBookBalance), adjustment: nz(o.payables.adjustment), pending: pendingBills,
      },
      accrued: { rows: o.accruedExpenses.rows, total: o.accruedExpenses.total },
      prepaid: {
        rows: o.prepaid.rows.map((r) => ({ entryId: r.entryId, entryDate: r.entryDate, description: preInfo(r.entryId)?.description ?? r.label, counterCode: coaById.get(r.counterAccountId)?.code ?? "", amount: r.amount, amortizedBefore: r.amortizedBefore, remaining: r.remaining })),
        total: nz(o.prepaid.total), cashBookBalance: nz(o.prepaid.cashBookBalance), adjustment: nz(o.prepaid.adjustment), pending: pendingPrepaid,
      },
      summary: {
        rows: summaryRows,
        equityParts: OPENING_PARTS.filter((p) => p !== "transfer").map((p) => ({ part: p, label: OPENING_PART_LABEL[p], amount: snap.equity[p] })),
        cash: { assets: cashBs.totalAssets, liabilities: cashBs.totalLiabilities, equity: cashBs.totalEquity },
        accrual: { assets: openBs.totalAssets, liabilities: openBs.totalLiabilities, equity: openBs.totalEquity, balanced: openBs.balanced },
      },
      checks, canLock: can.prepare && !lock && checks.every((c) => c.ok),
    };
  }, { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 60_000 });
}

// ───────────────────────────── kunci & buka kembali ─────────────────────────────

export const lockOpeningSchema = z.object({
  reason: z.string().trim().min(5, "Alasan/pernyataan minimal 5 karakter").max(1000),
  /** Hash pratinjau yang dilihat Finance Manager; berbeda = data berubah sejak dibuka. */
  expectedHash: z.string().regex(/^[0-9a-f]{64}$/, "Hash pratinjau tidak valid"),
  /** sourceId setiap jurnal manual kas < S yang menyentuh 1-1300/2-1100 (dikonfirmasi satu per satu). */
  confirmedJournals: z.array(z.string().min(1).max(100)).max(1000).default([]),
  inventoryComplete: z.literal(true, { error: "Nyatakan inventarisasi periode program sudah lengkap" }),
  /** Pernyataan "tidak ada" untuk bagian 5–7 yang kosong. */
  none: z.object({ bills: z.boolean().optional(), accrued: z.boolean().optional(), prepaid: z.boolean().optional() }).strict().default({}),
}).strict();

export async function lockAccrualOpening(actor: Actor, raw: unknown): Promise<AccrualOpeningWizardDto> {
  assertCan(actor, "accrual:open");
  const input = parseInput(lockOpeningSchema, raw);
  await backfillRefundCreditNotes(actor); // nota kredit refund yang tertinggal (idempoten) — sebelum foto
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('books_lock'))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('accrual_opening'))`;
    if (await accrualOpeningLocked(tx)) throw Errors.conflict("Saldo awal akrual sudah dikunci.");
    const S = await getAccrualStartDate(tx);
    if (!S) throw Errors.conflict("Buku akrual belum diaktifkan: saldo awal akrual tidak dapat dikunci.");
    const gl = await loadAccrualGlTx(tx, S);
    const failed = (await computeChecks(tx, gl)).filter((c) => !c.ok);
    if (failed.length) throw Errors.conflict(`Saldo awal akrual belum dapat dikunci: ${failed.map((c) => `${c.label} (${c.detail})`).join("; ")}.`, { reason: "CHECKS_FAILED", failed });
    const snap = buildSnapshot(gl), hash = snapshotHash(snap);
    if (hash !== input.expectedHash) throw Errors.conflict("Angka saldo awal akrual berubah sejak halaman dibuka. Muat ulang, periksa kembali, lalu kunci.", { reason: "OPENING_CHANGED" });
    const journals = subledgerJournals(gl);
    const confirmed = new Set(input.confirmedJournals);
    const missing = journals.filter((j) => !confirmed.has(j.sourceId));
    const unknown = [...confirmed].filter((id) => !journals.some((j) => j.sourceId === id));
    if (missing.length || unknown.length) {
      throw Errors.validation(missing.length ? `Konfirmasi setiap jurnal manual yang menyentuh piutang/utang usaha (${missing.map((j) => j.label).join(", ")}).` : "Daftar jurnal yang dikonfirmasi tidak sesuai; muat ulang halaman.", { confirmedJournals: "Konfirmasi semua jurnal" });
    }
    const o = gl.result.opening;
    const needNone = { bills: o.payableBills.rows.length === 0, accrued: o.accruedExpenses.rows.length === 0, prepaid: o.prepaid.rows.length === 0 };
    const fe: Record<string, string> = {};
    if (needNone.bills && !input.none.bills) fe["none.bills"] = "Nyatakan tidak ada tagihan pemasok pembuka";
    if (needNone.accrued && !input.none.accrued) fe["none.accrued"] = "Nyatakan tidak ada beban masih harus dibayar pembuka";
    if (needNone.prepaid && !input.none.prepaid) fe["none.prepaid"] = "Nyatakan tidak ada beban dibayar di muka pembuka";
    if (Object.keys(fe).length) throw Errors.validation("Bagian yang kosong harus dinyatakan \"tidak ada\".", fe);
    const inventory = inventoryLines(gl, { pre: false, post: false });
    const statement = {
      version: 1, inventoryComplete: true,
      inventory: { lines: inventory.filter((l) => l.group === "PRE").length, withPlan: inventory.filter((l) => l.group === "PRE" && l.plan).length, deferredTotal: o.deferred.total },
      confirmedJournals: journals,
      none: { bills: needNone.bills, accrued: needNone.accrued, prepaid: needNone.prepaid },
    };
    const row = await tx.accrualOpening.create({
      data: { startDate: isoToDate(S), snapshot: snap as unknown as Prisma.InputJsonValue, snapshotHash: hash, statement: statement as unknown as Prisma.InputJsonValue, reason: input.reason, lockedById: actor.userId },
    });
    await writeAudit(tx, actor, {
      action: "accrual.opening.lock", entityType: "AccrualOpening", entityId: row.id, reason: input.reason,
      summary: `Saldo awal akrual per ${formatDateLong(S)} dikunci (hash ${hash.slice(0, 12)}…)`,
      after: { startDate: S, snapshotHash: hash, equity: snap.equity, totals: snap.totals, confirmedJournals: journals.length, none: statement.none },
    });
  }, { maxWait: 10_000, timeout: 60_000 });
  return getAccrualOpeningWizard(actor);
}

export const reopenOpeningSchema = z.object({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(1000) }).strict();

/** Buka kembali kunci saldo awal (RENCANA WP-09/WP-10: hanya bila belum ada periode akrual yang ditutup/dibekukan). */
export async function reopenAccrualOpening(actor: Actor, raw: unknown): Promise<AccrualOpeningWizardDto> {
  assertCan(actor, "accrual:open");
  const input = parseInput(reopenOpeningSchema, raw);
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('books_lock'))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('accrual_opening'))`;
    const r = await tx.accrualOpening.findFirst({ where: { reopenedAt: null } });
    if (!r) throw Errors.conflict("Saldo awal akrual belum dikunci.");
    const frozen = await getAccrualLockedThrough(tx); // WP-10 (pagar akhirnya trigger `accrual_openings_zz_period_snapshots`)
    if (frozen) {
      throw Errors.conflict(`Saldo awal akrual tidak dapat dibuka kembali: buku akrual sudah ditutup sampai ${formatDateLong(frozen)}. Buka kembali periode-periodenya dulu (mulai dari yang terakhir) di halaman Tutup Buku.`, { reason: "ACCRUAL_PERIODS_CLOSED" });
    }
    await tx.accrualOpening.update({ where: { id: r.id }, data: { reopenedAt: new Date(), reopenedById: actor.userId, reopenReason: input.reason } });
    await writeAudit(tx, actor, {
      action: "accrual.opening.reopen", entityType: "AccrualOpening", entityId: r.id, reason: input.reason,
      summary: `Kunci saldo awal akrual per ${formatDateLong(dateToIso(r.startDate))} dibuka kembali`, before: { snapshotHash: r.snapshotHash },
    });
  }, { maxWait: 10_000, timeout: 30_000 });
  return getAccrualOpeningWizard(actor);
}

/** Pemeriksaan ulang foto kunci aktif (db:reconcile). null = belum dikunci. */
export async function verifyAccrualOpening(): Promise<{ ok: boolean; message: string } | null> {
  const r = await prisma.accrualOpening.findFirst({ where: { reopenedAt: null } });
  if (!r) return null;
  const S = await getAccrualStartDate();
  if (S !== dateToIso(r.startDate)) return { ok: false, message: `tanggal saldo awal ${dateToIso(r.startDate)} ≠ tanggal mulai buku akrual ${S}` };
  const gl = await prisma.$transaction((tx) => loadAccrualGlTx(tx, S), { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 60_000 });
  const hash = recomputeOpeningHash(gl);
  const stored = sha256(canonical(r.snapshot));
  if (stored !== r.snapshotHash) return { ok: false, message: "isi foto tersimpan tidak cocok dengan hash-nya" };
  return hash === r.snapshotHash ? { ok: true, message: `foto ${hash.slice(0, 12)}… cocok` } : { ok: false, message: `saldo awal akrual berubah sejak dikunci (hash ${hash.slice(0, 12)}… ≠ ${r.snapshotHash.slice(0, 12)}…)` };
}

// ───────────────────────────── inventarisasi periode program ─────────────────────────────

export const inventorySchema = z.object({
  lines: z.array(z.object({
    itemId: uuid,
    programStart: isoDate.refine(isValidIsoDate, "Tanggal mulai program tidak valid"),
    programEnd: isoDate.refine(isValidIsoDate, "Tanggal selesai program tidak valid"),
    /** Alasan per baris (catatan CSV); bawaan: `reason`. */
    reason: z.string().trim().max(300).optional(),
  }).strict()).min(1, "Pilih minimal satu baris").max(CSV_MAX_ROWS),
  reason: z.string().trim().max(300).optional(),
}).strict();
type InventoryInput = z.infer<typeof inventorySchema>;

export interface InventoryResult { created: number; corrected: number; unchanged: number }

/**
 * Tulis periode program (inventarisasi): baris tanpa rencana → seq 1 (berlaku sejak tanggal invoice); baris invoice < S yang sudah berencana →
 * koreksi mundur seq berikutnya berlaku sejak tanggal invoice (keputusan 6), alasan wajib, hanya sebelum saldo awal dikunci.
 * Invoice ≥ S yang sudah berencana diubah lewat "Ubah jadwal" pada invoice (bukan di sini).
 */
async function writeInventoryTx(tx: Tx, actor: Actor, input: InventoryInput): Promise<InventoryResult> {
  assertCan(actor, "revenue:reschedule");
  const S = await getAccrualStartDate(tx);
  if (!S) throw Errors.conflict("Buku akrual belum diaktifkan: inventarisasi periode program belum dapat dicatat.");
  const fe: Record<string, string> = {};
  input.lines.forEach((l, i) => { for (const [k, m] of Object.entries(programPeriodErrors(l))) fe[`lines.${i}.${k}`] = m; });
  if (Object.keys(fe).length) throw Errors.validation("Periode program tidak valid.", fe);
  if (new Set(input.lines.map((l) => l.itemId)).size !== input.lines.length) throw Errors.validation("Baris invoice yang sama tercantum lebih dari sekali.");
  const tz = env().APP_TIMEZONE;
  const items = await tx.invoiceItem.findMany({ where: { id: { in: input.lines.map((l) => l.itemId) } }, select: { id: true, invoiceId: true } });
  const invoiceOf = new Map(items.map((i) => [i.id, i.invoiceId]));
  for (const [i, l] of input.lines.entries()) if (!invoiceOf.has(l.itemId)) throw Errors.validation("Baris invoice tidak ditemukan.", { [`lines.${i}.itemId`]: "Baris tidak ditemukan" });
  for (const id of [...new Set(items.map((i) => i.invoiceId))].sort()) await lockInvoice(tx, id);
  const locked = await accrualOpeningLocked(tx);
  const frozenThrough = await lockedAccrualThrough(tx); // WP-10: kunci bersama 'books_lock' lalu baca kunci buku akrual
  const res: InventoryResult = { created: 0, corrected: 0, unchanged: 0 };
  const audits = new Map<string, { number: string; changes: unknown[] }>();
  for (const [i, l] of input.lines.entries()) {
    const it = await tx.invoiceItem.findUniqueOrThrow({ where: { id: l.itemId }, include: { invoice: true, recognitionPlans: { orderBy: { seq: "asc" } } } });
    const inv = it.invoice, invoiceDate = dateToIso(inv.invoiceDate), label = `${inv.number ?? "—"} baris ${it.lineNo}`;
    const pre = invoiceDate < S;
    const cancelDay = inv.cancelledAt ? todayIso(tz, inv.cancelledAt) : null;
    if (inv.status !== "ISSUED" && !(inv.status === "CANCELLED" && pre && cancelDay !== null && cancelDay >= S)) {
      throw Errors.conflict(`${label}: ${inv.status === "CANCELLED" ? "invoice dibatalkan sebelum buku akrual dimulai" : "invoice belum terbit"}; tidak perlu diinventarisasi.`);
    }
    const last = it.recognitionPlans[it.recognitionPlans.length - 1];
    if (pre && locked) throw Errors.conflict(`${label}: saldo awal akrual sudah dikunci — periode program invoice sebelum ${formatDateLong(S)} tidak dapat diubah lagi (buka kunci saldo awal dulu, atau ubah jadwal yang berlaku mulai ${formatDateLong(S)} dari halaman invoice).`);
    if (last && !pre) throw Errors.conflict(`${label} sudah memiliki periode program; ubah lewat "Ubah jadwal" di halaman invoice.`);
    if (!pre && frozenThrough && invoiceDate <= frozenThrough) {
      const message = `Buku akrual sudah ditutup sampai ${formatDateLong(frozenThrough)}: periode program ${label} (invoice bertanggal ${formatDateLong(invoiceDate)}) tidak dapat dicatat. Buka kembali periodenya di halaman Tutup Buku (Finance Manager/Admin).`;
      throw Errors.validation(message, { [`lines.${i}.programStart`]: message });
    }
    if (last && last.recognition === "PROGRAM" && last.programStart && dateToIso(last.programStart) === l.programStart && last.programEnd && dateToIso(last.programEnd) === l.programEnd) { res.unchanged++; continue; }
    const reason = (l.reason || input.reason || "").trim();
    if (last && reason.length < 5) throw Errors.validation(`${label}: alasan koreksi periode program wajib diisi (minimal 5 karakter).`, { [`lines.${i}.reason`]: "Wajib diisi, minimal 5 karakter", reason: "Wajib diisi, minimal 5 karakter" });
    const seq = (last?.seq ?? 0) + 1;
    await tx.revenueRecognitionPlan.create({
      data: {
        invoiceItemId: it.id, seq, recognition: "PROGRAM", programStart: isoToDate(l.programStart), programEnd: isoToDate(l.programEnd),
        effectiveFrom: inv.invoiceDate, reason: seq > 1 ? reason : null, createdById: actor.userId,
      },
    });
    if (seq === 1) res.created++; else res.corrected++;
    const a = audits.get(inv.id) ?? audits.set(inv.id, { number: inv.number ?? "—", changes: [] }).get(inv.id)!;
    a.changes.push({ lineNo: it.lineNo, seq, programStart: l.programStart, programEnd: l.programEnd, before: last ? { recognition: last.recognition, programStart: last.programStart ? dateToIso(last.programStart) : null, programEnd: last.programEnd ? dateToIso(last.programEnd) : null } : null, ...(seq > 1 ? { reason } : {}) });
  }
  for (const [invoiceId, a] of audits) {
    await writeAudit(tx, actor, {
      action: "revenue.inventory", entityType: "Invoice", entityId: invoiceId,
      summary: `Inventarisasi periode program ${a.number}: ${a.changes.length} baris`, after: a.changes, ...(input.reason ? { reason: input.reason } : {}),
    });
  }
  return res;
}

export async function saveInventory(actor: Actor, raw: unknown): Promise<InventoryResult> {
  assertCan(actor, "revenue:reschedule");
  const input = parseInput(inventorySchema, raw);
  return prisma.$transaction((tx) => writeInventoryTx(tx, actor, input), { maxWait: 10_000, timeout: 60_000 });
}

// ───────────────────────────── impor CSV (format §10 RENCANA) ─────────────────────────────

export const IMPORT_KINDS = ["programs", "bills", "accrued", "prepaid"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
const HEADERS: Record<ImportKind, string[]> = {
  programs: ["nomor_invoice", "no_baris", "tanggal_mulai", "tanggal_selesai", "catatan"],
  bills: ["pemasok", "npwp", "no_tagihan", "tanggal_tagihan", "jatuh_tempo", "kode_akun", "nominal", "ppn_masukan", "keterangan"],
  accrued: ["kode_akun", "nominal", "keterangan"],
  prepaid: ["tanggal_bayar", "nominal", "kode_akun", "manfaat_mulai", "manfaat_selesai", "keterangan"],
};
export const IMPORT_LABEL: Record<ImportKind, string> = { programs: "G0-1 inventarisasi program", bills: "G0-3 tagihan pemasok pembuka", accrued: "G0-4 beban masih harus dibayar", prepaid: "G0-5 pembayaran di muka" };

export const importSchema = z.object({
  kind: z.enum(IMPORT_KINDS),
  csv: z.string().min(1, "File CSV kosong").max(CSV_MAX_CHARS, "File CSV terlalu besar"),
  /** Impor G0-3: bukti daftar bertanda tangan (EXPENSE_PROOF yang diunggah pengguna ini). */
  proofFileId: uuid.optional(),
  /** Impor G0-3: pemasok baru di pratinjau sudah diperiksa. */
  confirmNewVendors: z.boolean().optional(),
  /** Impor G0-5: pilihan entri kas per nomor baris CSV bila calon tidak tunggal. */
  picks: z.record(z.string().regex(/^\d+$/), uuid).optional(),
  /** Impor G0-1: alasan koreksi bawaan untuk baris tanpa catatan. */
  reason: z.string().trim().max(300).optional(),
  requestKey: uuid.optional(),
}).strict();
type ImportInput = z.infer<typeof importSchema>;

interface CsvRow { rowNo: number; cells: Record<string, string> }
function readCsv(kind: ImportKind, text: string): CsvRow[] {
  const { rows } = parseCsv(text);
  if (rows.length === 0) throw Errors.validation("File CSV kosong.", { csv: "Kosong" });
  const expected = HEADERS[kind];
  const header = rows[0]!.map((c) => c.trim().toLowerCase());
  if (header.length !== expected.length || header.some((h, i) => h !== expected[i])) {
    throw Errors.validation(`Kepala kolom CSV ${IMPORT_LABEL[kind]} harus persis: ${expected.join(";")}`, { csv: "Kepala kolom tidak sesuai" });
  }
  if (rows.length - 1 > CSV_MAX_ROWS) throw Errors.validation(`Maksimal ${CSV_MAX_ROWS} baris.`, { csv: "Terlalu banyak baris" });
  if (rows.length === 1) throw Errors.validation("CSV tidak berisi baris data.", { csv: "Tidak ada data" });
  return rows.slice(1).map((r, i) => ({ rowNo: i + 2, cells: Object.fromEntries(expected.map((h, j) => [h, (r[j] ?? "").trim()])) }));
}
const num = (s: string): number | null => (/^\d{1,15}$/.test(s) ? Number(s) : null);
const dateOk = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && isValidIsoDate(s);

export interface ImportRowDto { rowNo: number; ok: boolean; message: string; [k: string]: unknown }
export interface ImportPreviewDto { kind: ImportKind; rows: ImportRowDto[]; errors: number; ready: boolean; newVendors?: { name: string; npwp: string | null }[]; groups?: number; hash: string }
interface Plan { preview: ImportPreviewDto; apply: (tx: Tx) => Promise<Record<string, number>> }

async function planPrograms(tx: Tx, actor: Actor, rows: CsvRow[], input: ImportInput, S: string, locked: boolean): Promise<Plan> {
  const numbers = [...new Set(rows.map((r) => r.cells.nomor_invoice!).filter(Boolean))];
  const invoices = await tx.invoice.findMany({ where: { number: { in: numbers } }, include: { items: { include: { recognitionPlans: { orderBy: { seq: "asc" } } } } } });
  const byNumber = new Map(invoices.map((i) => [i.number!, i]));
  const tz = env().APP_TIMEZONE;
  const frozenThrough = await getAccrualLockedThrough(tx);
  const seen = new Set<string>();
  const lines: InventoryInput["lines"] = [];
  const out: ImportRowDto[] = rows.map(({ rowNo, cells: c }) => {
    const base = { rowNo, invoiceNumber: c.nomor_invoice, lineNo: c.no_baris, programStart: c.tanggal_mulai, programEnd: c.tanggal_selesai, note: c.catatan };
    const fail = (message: string) => ({ ...base, ok: false, message });
    const inv = byNumber.get(c.nomor_invoice!);
    if (!inv) return fail("Nomor invoice tidak ditemukan");
    const it = inv.items.find((x) => String(x.lineNo) === c.no_baris);
    if (!it) return fail(`Invoice ${inv.number} tidak punya baris ${c.no_baris}`);
    if (seen.has(it.id)) return fail("Baris invoice yang sama tercantum lebih dari sekali");
    seen.add(it.id);
    if (!dateOk(c.tanggal_mulai!) || !dateOk(c.tanggal_selesai!)) return fail("Tanggal harus YYYY-MM-DD");
    const pe = programPeriodErrors({ programStart: c.tanggal_mulai!, programEnd: c.tanggal_selesai! });
    if (pe.programStart || pe.programEnd) return fail(pe.programStart ?? pe.programEnd!);
    const invoiceDate = dateToIso(inv.invoiceDate), pre = invoiceDate < S;
    const cancelDay = inv.cancelledAt ? todayIso(tz, inv.cancelledAt) : null;
    if (inv.status !== "ISSUED" && !(inv.status === "CANCELLED" && pre && cancelDay !== null && cancelDay >= S)) return fail(inv.status === "CANCELLED" ? "Invoice dibatalkan sebelum buku akrual dimulai" : "Invoice belum terbit");
    const last = it.recognitionPlans[it.recognitionPlans.length - 1];
    if (pre && locked) return fail("Saldo awal akrual sudah dikunci");
    if (last && !pre) return fail("Sudah berperiode; ubah lewat \"Ubah jadwal\" di halaman invoice");
    if (!last && !pre && frozenThrough && invoiceDate <= frozenThrough) return fail(`Buku akrual sudah ditutup sampai ${frozenThrough}`);
    const same = last && last.recognition === "PROGRAM" && last.programStart && dateToIso(last.programStart) === c.tanggal_mulai && last.programEnd && dateToIso(last.programEnd) === c.tanggal_selesai;
    if (same) return { ...base, ok: true, message: "Sama dengan periode tercatat (dilewati)", action: "SAMA" };
    const reason = (c.catatan || input.reason || "").trim();
    if (last && reason.length < 5) return fail("Koreksi periode: isi catatan/alasan (minimal 5 karakter)");
    lines.push({ itemId: it.id, programStart: c.tanggal_mulai!, programEnd: c.tanggal_selesai!, ...(reason ? { reason } : {}) });
    return { ...base, ok: true, message: last ? `Koreksi periode (sebelumnya ${last.programStart ? `${dateToIso(last.programStart)} s.d. ${dateToIso(last.programEnd!)}` : "diakui saat terbit"})` : "Periode baru", action: last ? "KOREKSI" : "BARU" };
  });
  return {
    preview: summarize("programs", out, input),
    apply: async (t) => (lines.length ? { ...(await writeInventoryTx(t, actor, { lines, ...(input.reason ? { reason: input.reason } : {}) })) } : { created: 0, corrected: 0, unchanged: 0 }),
  };
}

async function accountsByCode(tx: Tx): Promise<Map<string, GlAccount & { isActive: boolean; manualEntry: boolean }>> {
  return new Map((await tx.coaAccount.findMany({ select: { id: true, code: true, name: true, type: true, isActive: true, manualEntry: true } })).map((a) => [a.code, a]));
}

async function planBills(tx: Tx, actor: Actor, rows: CsvRow[], input: ImportInput, S: string, locked: boolean): Promise<Plan> {
  const acc = await accountsByCode(tx);
  const vendors = await tx.vendor.findMany({ select: { id: true, name: true, normalizedName: true, npwpKey: true, isActive: true } });
  type Group = { key: string; vendorName: string; npwp: string | null; billNumber: string; billDate: string; dueDate: string; rows: number[]; lines: { accountId: string; amount: number; description: string | null }[]; vat: number; description: string };
  const groups = new Map<string, Group>();
  const out: ImportRowDto[] = rows.map(({ rowNo, cells: c }) => {
    const base = { rowNo, vendor: c.pemasok, billNumber: c.no_tagihan, billDate: c.tanggal_tagihan, dueDate: c.jatuh_tempo, accountCode: c.kode_akun, amount: num(c.nominal!), vat: num(c.ppn_masukan || "0"), note: c.keterangan };
    const fail = (message: string) => ({ ...base, ok: false, message });
    if (locked) return fail("Saldo awal akrual sudah dikunci");
    if (!c.pemasok || !normalizeName(c.pemasok)) return fail("Nama pemasok wajib diisi");
    if (!c.no_tagihan || !refKey(c.no_tagihan)) return fail("Nomor tagihan wajib diisi");
    if (!dateOk(c.tanggal_tagihan!)) return fail("Tanggal tagihan harus YYYY-MM-DD");
    if (c.tanggal_tagihan! >= S) return fail(`Tanggal tagihan harus sebelum ${S} (tagihan pembuka); tagihan ${S} dst. dicatat biasa`);
    if (c.jatuh_tempo && !dateOk(c.jatuh_tempo)) return fail("Jatuh tempo harus YYYY-MM-DD");
    const a = acc.get(c.kode_akun!);
    if (!a || !a.isActive || !a.manualEntry || a.type !== "BEBAN") return fail(`Kode akun ${c.kode_akun} bukan akun beban aktif`);
    if (base.amount === null || base.amount < 1) return fail("Nominal harus bilangan bulat > 0 tanpa titik/koma");
    if (base.vat === null) return fail("PPN masukan harus bilangan bulat tanpa titik/koma (0 bila tidak ada)");
    const nameKey = normalizeName(c.pemasok)!;
    const key = `${nameKey}|${refKey(c.no_tagihan)}`;
    const g = groups.get(key);
    const dueDate = c.jatuh_tempo || c.tanggal_tagihan!;
    if (g && (g.billDate !== c.tanggal_tagihan || g.dueDate !== dueDate)) return fail(`Baris lain tagihan ${c.no_tagihan} bertanggal/jatuh tempo berbeda`);
    if (g && (c.npwp || null) !== (g.npwp ?? null) && c.npwp) return fail("NPWP berbeda dengan baris lain tagihan yang sama");
    const target = g ?? groups.set(key, { key, vendorName: c.pemasok, npwp: c.npwp || null, billNumber: c.no_tagihan, billDate: c.tanggal_tagihan!, dueDate, rows: [], lines: [], vat: 0, description: (c.keterangan ?? "").length >= 3 ? c.keterangan! : `Tagihan pembuka ${c.pemasok} no. ${c.no_tagihan}` }).get(key)!;
    target.rows.push(rowNo); target.lines.push({ accountId: a.id, amount: base.amount, description: c.keterangan ? c.keterangan.slice(0, 200) : null }); target.vat += base.vat;
    return { ...base, ok: true, message: g ? `Digabung ke tagihan ${c.no_tagihan}` : "Tagihan pembuka baru", groupKey: key };
  });
  const npwpKeyOf = (s: string | null) => { const k = (s ?? "").replace(/\D/g, ""); return k || null; };
  const newVendors: { name: string; npwp: string | null }[] = [];
  const vendorOf = new Map<string, { id: string | null; name: string }>();
  for (const g of groups.values()) {
    const nameKey = normalizeName(g.vendorName)!, npwpKey = npwpKeyOf(g.npwp);
    const v = vendors.find((x) => x.normalizedName === nameKey) ?? (npwpKey ? vendors.find((x) => x.npwpKey === npwpKey) : undefined);
    const fail = (message: string) => { for (const r of out) if (r.groupKey === g.key && r.ok) { r.ok = false; r.message = message; } };
    if (g.lines.length > 20) { fail("Satu tagihan maksimal 20 baris"); continue; }
    if (v && !v.isActive) { fail(`Pemasok ${v.name} diarsipkan — aktifkan kembali dulu`); continue; }
    if (v) {
      const dup = await tx.vendorBill.findFirst({ where: { vendorId: v.id, billNumberKey: refKey(g.billNumber), status: { in: ["PENDING", "APPROVED"] } }, select: { numberSeq: true } });
      if (dup) { fail(`Tagihan no. ${g.billNumber} dari ${v.name} sudah tercatat`); continue; }
      vendorOf.set(g.key, { id: v.id, name: v.name });
    } else {
      const parsed = vendorSchema.safeParse({ name: g.vendorName, npwp: g.npwp ?? "" });
      if (!parsed.success) { fail(`Data pemasok baru tidak valid: ${parsed.error.issues[0]?.message ?? ""}`); continue; }
      if (!newVendors.some((n) => normalizeName(n.name) === nameKey)) newVendors.push({ name: g.vendorName, npwp: g.npwp });
      vendorOf.set(g.key, { id: null, name: g.vendorName });
    }
  }
  const preview = { ...summarize("bills", out, input), newVendors, groups: groups.size };
  if (newVendors.length && !input.confirmNewVendors) preview.ready = false;
  if (!input.proofFileId) preview.ready = false;
  return {
    preview,
    apply: async (t) => {
      if (!input.proofFileId) throw Errors.validation("Unggah daftar G0-3 bertanda tangan sebagai bukti.", { proofFileId: "Bukti wajib" });
      if (newVendors.length && !input.confirmNewVendors) throw Errors.validation("Periksa dan konfirmasi pemasok baru di pratinjau.", { confirmNewVendors: "Konfirmasi pemasok baru" });
      await t.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('vendor-identity'))`;
      const created = new Map<string, string>();
      let vendorsCreated = 0, bills = 0;
      for (const g of groups.values()) {
        const v = vendorOf.get(g.key);
        if (!v) continue;
        let vendorId = v.id;
        if (!vendorId) {
          const nameKey = normalizeName(g.vendorName)!;
          vendorId = created.get(nameKey) ?? null;
          if (!vendorId) {
            const data = vendorSchema.parse({ name: g.vendorName, npwp: g.npwp ?? "" });
            const keys = await checkVendorDuplicates(t, { name: data.name, npwp: data.npwp ?? null, email: null, confirmDistinct: true });
            const nv = await t.vendor.create({ data: { name: data.name, npwp: data.npwp ?? null, ...keys, createdById: actor.userId } });
            await writeAudit(t, actor, { action: "vendor.create", entityType: "Vendor", entityId: nv.id, summary: `Pemasok ${nv.name} dibuat (impor G0-3)` });
            created.set(nameKey, nv.id); vendorId = nv.id; vendorsCreated++;
          }
        }
        await createVendorBillTx(t, actor, {
          vendorId, billNumber: g.billNumber, billDate: g.billDate, dueDate: g.dueDate, description: g.description.slice(0, 300),
          vatAmount: g.vat, proofFileId: input.proofFileId, lines: g.lines,
        });
        bills++;
      }
      return { bills, vendorsCreated };
    },
  };
}

async function planAccrued(tx: Tx, actor: Actor, rows: CsvRow[], input: ImportInput, _S: string, locked: boolean): Promise<Plan> {
  const acc = await accountsByCode(tx);
  const liability = acc.get(CODE_ACCRUED_EXPENSE);
  const todo: { accountId: string; amount: number; description: string }[] = [];
  const out: ImportRowDto[] = rows.map(({ rowNo, cells: c }) => {
    const base = { rowNo, accountCode: c.kode_akun, amount: num(c.nominal!), note: c.keterangan };
    const fail = (message: string) => ({ ...base, ok: false, message });
    if (locked) return fail("Saldo awal akrual sudah dikunci");
    if (!liability) return fail(`Akun ${CODE_ACCRUED_EXPENSE} belum ada di bagan akun`);
    const a = acc.get(c.kode_akun!);
    if (!a || !a.isActive || a.type !== "BEBAN") return fail(`Kode akun ${c.kode_akun} bukan akun beban aktif`);
    if (base.amount === null || base.amount < 1) return fail("Nominal harus bilangan bulat > 0 tanpa titik/koma");
    if ((c.keterangan ?? "").length < 3) return fail("Keterangan minimal 3 karakter");
    todo.push({ accountId: a.id, amount: base.amount, description: c.keterangan!.slice(0, 300) });
    return { ...base, ok: true, message: `Jurnal pembuka Dr ${a.code} / Cr ${CODE_ACCRUED_EXPENSE}` };
  });
  return {
    preview: summarize("accrued", out, input),
    apply: async (t) => {
      for (const r of todo) {
        await createAccrualJournalTx(t, actor, {
          kind: "OPENING", description: r.description, reference: "Impor G0-4",
          lines: [{ accountId: r.accountId, debit: r.amount, credit: 0, memo: null }, { accountId: liability!.id, debit: 0, credit: r.amount, memo: null }],
          confirmDuplicate: true, duplicateReason: "Impor daftar beban terutang (G0-4)",
        }, { dedupe: true });
      }
      return { journals: todo.length };
    },
  };
}

async function planPrepaid(tx: Tx, actor: Actor, rows: CsvRow[], input: ImportInput, S: string, locked: boolean): Promise<Plan> {
  const todo: { entryId: string; coverageStart: string; coverageEnd: string }[] = [];
  const used = new Set<string>();
  const out: ImportRowDto[] = [];
  for (const { rowNo, cells: c } of rows) {
    const base = { rowNo, paidDate: c.tanggal_bayar, amount: num(c.nominal!), accountCode: c.kode_akun, coverageStart: c.manfaat_mulai, coverageEnd: c.manfaat_selesai, note: c.keterangan };
    const fail = (message: string, extra: Record<string, unknown> = {}) => { out.push({ ...base, ...extra, ok: false, message }); };
    if (locked) { fail("Saldo awal akrual sudah dikunci"); continue; }
    if (!dateOk(c.tanggal_bayar!) || !dateOk(c.manfaat_mulai!) || !dateOk(c.manfaat_selesai!)) { fail("Tanggal harus YYYY-MM-DD"); continue; }
    if (c.tanggal_bayar! >= S) { fail(`Tanggal bayar harus sebelum ${S}; pembayaran ${S} dst. dijadwalkan dari formulir pengeluaran`); continue; }
    if (base.amount === null || base.amount < 1) { fail("Nominal harus bilangan bulat > 0 tanpa titik/koma"); continue; }
    const found = await tx.cashEntry.findMany({
      where: { entryType: "ENTRY", direction: "OUT", status: "APPROVED", entryDate: isoToDate(c.tanggal_bayar!), amount: BigInt(base.amount), counterAccount: { code: c.kode_akun! }, reversal: { is: null } },
      include: { cashAccount: { select: { name: true } }, createdBy: { select: { name: true } }, _count: { select: { billPayments: true, prepaidSchedules: true } } },
      orderBy: { createdAt: "asc" },
    });
    const candidates = found.filter((e) => e._count.billPayments === 0 && e._count.prepaidSchedules === 0 && !used.has(e.id));
    const list = candidates.map((e) => ({ id: e.id, description: e.description, cashAccount: e.cashAccount.name, createdBy: e.createdBy.name }));
    if (found.length && !candidates.length) { fail("Entri kas yang cocok sudah berjadwal prabayar / tertaut tagihan / dipakai baris lain"); continue; }
    if (!candidates.length) { fail("Tidak ada pengeluaran disetujui dengan tanggal, nominal, dan akun ini"); continue; }
    const pick = input.picks?.[String(rowNo)];
    const chosen = pick ? candidates.find((e) => e.id === pick) : candidates.length === 1 ? candidates[0] : undefined;
    if (pick && !chosen) { fail("Entri kas yang dipilih tidak termasuk calon", { candidates: list }); continue; }
    if (!chosen) { out.push({ ...base, ok: false, needsPick: true, candidates: list, message: `${candidates.length} pengeluaran cocok — pilih salah satu` }); continue; }
    used.add(chosen.id);
    todo.push({ entryId: chosen.id, coverageStart: c.manfaat_mulai!, coverageEnd: c.manfaat_selesai! });
    out.push({ ...base, ok: true, entryId: chosen.id, candidates: list, message: `Jadwal pada entri "${chosen.description}" (${chosen.cashAccount.name})` });
  }
  return {
    preview: summarize("prepaid", out, input),
    apply: async (t) => {
      for (const r of todo) await createPrepaidScheduleTx(t, actor, r.entryId, { coverageStart: r.coverageStart, coverageEnd: r.coverageEnd });
      return { schedules: todo.length };
    },
  };
}

const inputHash = (input: ImportInput) => sha256(canonical([input.kind, input.csv, input.proofFileId ?? null, input.confirmNewVendors ?? false, input.picks ?? {}, input.reason ?? null]));
function summarize(kind: ImportKind, rows: ImportRowDto[], input: ImportInput): ImportPreviewDto {
  const errors = rows.filter((r) => !r.ok).length;
  return { kind, rows, errors, ready: errors === 0, hash: inputHash(input) };
}

const PERM: Record<ImportKind, Parameters<typeof assertCan>[1]> = { programs: "revenue:reschedule", bills: "accrual:open", accrued: "accrual:open", prepaid: "accrual:open" };
const PLANNERS: Record<ImportKind, (tx: Tx, actor: Actor, rows: CsvRow[], input: ImportInput, S: string, locked: boolean) => Promise<Plan>> = {
  programs: planPrograms, bills: planBills, accrued: planAccrued, prepaid: planPrepaid,
};

/** Hak minimum sebelum isian dibaca (izin per jenis impor diperiksa setelahnya). */
function assertCanImport(actor: Actor) {
  if (!actorCan(actor, "accrual:open") && !actorCan(actor, "revenue:reschedule")) assertCan(actor, "accrual:open");
}

async function planImport(tx: Tx, actor: Actor, input: ImportInput): Promise<Plan> {
  assertCan(actor, PERM[input.kind]);
  const S = await getAccrualStartDate(tx);
  if (!S) throw Errors.conflict("Buku akrual belum diaktifkan: impor saldo awal akrual belum dapat dilakukan.");
  return PLANNERS[input.kind](tx, actor, readCsv(input.kind, input.csv), input, S, await accrualOpeningLocked(tx));
}

/** Pratinjau impor: tidak menulis apa pun. */
export async function previewOpeningImport(actor: Actor, raw: unknown): Promise<ImportPreviewDto> {
  assertCanImport(actor);
  const input = parseInput(importSchema, raw);
  return prisma.$transaction(async (tx) => (await planImport(tx, actor, input)).preview, { maxWait: 10_000, timeout: 60_000 });
}

/**
 * Terapkan impor — semua baris atau tidak sama sekali. `requestKey` wajib: kirim ulang dengan kunci yang sama mengembalikan hasil pertama
 * (dicatat di audit `accrual.opening.import`); kunci sama dengan isi berbeda ditolak.
 */
export async function commitOpeningImport(actor: Actor, raw: unknown): Promise<{ preview: ImportPreviewDto; result: Record<string, number>; replayed: boolean }> {
  assertCanImport(actor);
  const input = parseInput(importSchema, raw);
  if (!input.requestKey) throw Errors.validation("ID permintaan wajib untuk menerapkan impor.", { requestKey: "Wajib" });
  const key = input.requestKey;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`opening-import:${key}`}, 0))`;
    const prev = await tx.auditLog.findFirst({ where: { action: "accrual.opening.import", entityId: key } });
    if (prev) {
      assertCan(actor, PERM[input.kind]);
      const a = prev.after as { kind?: string; hash?: string; result?: Record<string, number> } | null;
      const hash = inputHash(input);
      if (prev.actorId !== actor.userId || a?.kind !== input.kind || a?.hash !== hash) throw Errors.conflict("ID permintaan ini sudah dipakai untuk impor lain.", { reason: "REQUEST_KEY_MISMATCH" });
      return { preview: { kind: input.kind, rows: [], errors: 0, ready: true, hash }, result: a.result ?? {}, replayed: true };
    }
    const plan = await planImport(tx, actor, input);
    if (!plan.preview.ready) {
      throw Errors.validation(plan.preview.errors ? `${plan.preview.errors} baris belum valid; perbaiki CSV lalu pratinjau ulang.` : "Lengkapi isian impor (bukti/konfirmasi/pilihan entri) dulu.", { csv: "Belum siap" });
    }
    const result = await plan.apply(tx);
    await writeAudit(tx, actor, {
      action: "accrual.opening.import", entityType: "AccrualOpeningImport", entityId: key,
      summary: `Impor ${IMPORT_LABEL[input.kind]}: ${plan.preview.rows.length} baris (${Object.entries(result).map(([k, v]) => `${k} ${v}`).join(", ")})`,
      after: { kind: input.kind, hash: plan.preview.hash, rows: plan.preview.rows.length, result, ...(input.proofFileId ? { proofFileId: input.proofFileId } : {}) },
    });
    return { preview: plan.preview, result, replayed: false };
  }, { maxWait: 10_000, timeout: 120_000 });
}
