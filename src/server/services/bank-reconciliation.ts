import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { createEntryTx, parseEntryInput, reverseEntryTx } from "./cash-entries";
import { entryHasPrepaid } from "./prepaid";
import { entryBillLinks } from "./vendor-bills";
import { getBooksLock } from "./books-lock";
import { lockBankItems, reversalsOfMatched, reversedKeys } from "./bank-match-guard";
import type { ReportTable } from "../export";
import {
  CSV_MAX_CHARS, detectMapping, parseCsv, parseStatementLines, type CsvMapping, type ParsedLine,
} from "@/lib/accounting/bank-csv";
import { itemKey, reconSummary, suggestMatches, type BookItem, type ReconSummary } from "@/lib/accounting/bank-match";
import { loadExcludedReversalIds } from "./reversal-review";
import { CASH_AMOUNT_MAX } from "@/lib/accounting/limits";
import { formatRupiah } from "@/lib/finance/money";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { formatDateLong, todayIso } from "@/lib/format";
import { isoDate, optionalText, requiredText, uuid } from "@/lib/validation/common";

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * ═══════════ REKONSILIASI BANK ═══════════
 * Rekening koran (impor CSV) dicocokkan dengan transaksi buku akun kas/bank yang sama:
 *   selisih = saldo akhir bank + transaksi buku yang belum cocok (≤ akhir periode) − saldo buku pada akhir periode  → harus 0 untuk difinalisasi.
 *  • Pencocokan 1 baris ↔ n transaksi (setoran gabungan); satu transaksi hanya dapat dicocokkan SEKALI per akun (unik di DB).
 *  • Baris yang tidak ada di buku (biaya admin, bunga, penerimaan belum dicatat) dicatat sebagai entri kas LALU dicocokkan.
 *  • Rekening koran FINALIZED tidak dapat diubah; hanya yang terakhir pada akun itu yang dapat dibuka kembali (alasan wajib).
 */

// ───────────────────────────── Tipe ─────────────────────────────
export interface BookItemDto extends BookItem {
  matchedIn: "THIS" | "EARLIER" | "LATER" | null;
  /** Entri kas yang dibuat dari baris mutasi ini (nomor baris) tetapi belum dicocokkan ke barisnya — perlu ditindaklanjuti sebelum finalisasi. */
  fromLineNo?: number;
  /** Entri kas yang dibuat dari sebuah baris mutasi AKTIF (bukan arsip): hanya boleh dicocokkan ke baris asalnya. */
  originLineId?: string;
  originLineNo?: number;
  /** Pembalik atas transaksi yang SUDAH dicocokkan dengan mutasi bank (kemungkinan kas palsu — periksa). */
  reversesMatched?: true;
}
export interface StatementLineDto {
  id: string; lineNo: number; txDate: string; description: string; reference: string | null; amount: number; matched: number;
  matches: { id: string; itemKey: string; label: string; amount: number; method: "AUTO" | "MANUAL" }[];
  /** Entri kas yang SUDAH dibuat dari baris ini (menunggu persetujuan, atau berlaku & belum dicocokkan): baris tidak boleh diajukan lagi. */
  claim: { entryId: string; status: "PENDING" | "APPROVED"; createdByName: string } | null;
}
export interface StatementSummaryDto {
  id: string; cashAccountId: string; accountName: string; periodStart: string; periodEnd: string; openingBalance: number; closingBalance: number;
  label: string | null; status: "DRAFT" | "FINALIZED" | "ARCHIVED"; archivedAt: string | null; archiveReason: string | null; lineCount: number; unmatchedLines: number; finalizedAt: string | null; finalizedByName: string | null; reopenReason: string | null; createdAt: string;
}
export interface StatementWorkspace {
  statement: StatementSummaryDto;
  lines: StatementLineDto[];
  /** Transaksi buku (≤ akhir periode) yang belum dicocokkan pada rekening koran ini maupun sebelumnya. */
  outstanding: BookItemDto[];
  summary: ReconSummary & { unmatchedLines: number; canFinalize: boolean; problems: string[]; warnings: string[]; bound: { pending: number; approved: number } };
}

// ───────────────────────────── Transaksi buku sebuah akun ─────────────────────────────
interface AccountBook { account: { id: string; name: string; openingBalance: number; openingDate: string; kind: "KAS" | "BANK"; isActive: boolean }; items: BookItem[] }

export async function loadAccountBook(db: Client, accountId: string, upTo: string): Promise<AccountBook> {
  const acct = await db.cashAccount.findUnique({ where: { id: accountId } });
  if (!acct) throw Errors.notFound("Akun kas/bank");
  const lo = acct.openingDate, hi = isoToDate(upTo);
  const excluded = await loadExcludedReversalIds(db); // pembalikan salah catat atas pembayaran pra-pembukuan: bukan transaksi buku (tidak pernah ada uangnya di bank)
  const [payments, entries, transfers] = await Promise.all([
    db.payment.findMany({ where: { cashAccountId: accountId, amount: { not: 0n }, paymentDate: { gte: lo, lte: hi } }, select: { id: true, paymentDate: true, createdAt: true, amount: true, reference: true, entryType: true, invoice: { select: { number: true, customerNameSnapshot: true } } } }),
    db.cashEntry.findMany({ where: { cashAccountId: accountId, status: "APPROVED", entryDate: { gte: lo, lte: hi } }, select: { id: true, entryDate: true, createdAt: true, direction: true, amount: true, description: true, reference: true, payee: true, entryType: true } }),
    db.cashTransfer.findMany({ where: { OR: [{ fromAccountId: accountId }, { toAccountId: accountId }], transferDate: { gte: lo, lte: hi } }, select: { id: true, transferDate: true, createdAt: true, amount: true, fromAccountId: true, description: true, reference: true, entryType: true, fromAccount: { select: { name: true } }, toAccount: { select: { name: true } } } }),
  ]);
  const items: BookItem[] = [
    ...payments.filter((p) => !excluded.has(p.id)).map((p): BookItem => ({
      type: "PAYMENT", id: p.id, date: dateToIso(p.paymentDate), createdAt: p.createdAt.toISOString(), amount: Number(p.amount),
      label: `${p.entryType === "REVERSAL" ? "Pembalikan pembayaran" : p.entryType === "REFUND" ? "Refund pembayaran" : p.entryType === "REFUND_REVERSAL" ? "Pembalikan refund" : "Pembayaran"} invoice ${p.invoice.number ?? "—"} — ${p.invoice.customerNameSnapshot}`,
      hint: `${p.invoice.number ?? ""} ${p.invoice.customerNameSnapshot} ${p.reference ?? ""}`,
    })),
    ...entries.map((e): BookItem => ({
      type: "CASH_ENTRY", id: e.id, date: dateToIso(e.entryDate), createdAt: e.createdAt.toISOString(), amount: (e.direction === "IN" ? 1 : -1) * Number(e.amount),
      label: e.description, hint: `${e.description} ${e.reference ?? ""} ${e.payee ?? ""}`,
    })),
    ...transfers.map((t): BookItem => ({
      type: "TRANSFER", id: t.id, date: dateToIso(t.transferDate), createdAt: t.createdAt.toISOString(), amount: (t.fromAccountId === accountId ? -1 : 1) * Number(t.amount),
      label: `${t.entryType === "REVERSAL" ? "Pembalikan transfer" : "Transfer"} ${t.fromAccount.name} → ${t.toAccount.name}`, hint: `${t.description ?? ""} ${t.reference ?? ""}`,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  return { account: { id: acct.id, name: acct.name, openingBalance: Number(acct.openingBalance), openingDate: dateToIso(acct.openingDate), kind: acct.kind, isActive: acct.isActive }, items };
}
export const bookBalance = (b: AccountBook, upTo: string) => b.account.openingBalance + b.items.filter((i) => i.date <= upTo).reduce((s, i) => s + i.amount, 0);

// ───────────────────────────── Impor CSV ─────────────────────────────
const mappingSchema = z.object({
  hasHeader: z.boolean(),
  date: z.number().int().min(0).max(50), description: z.number().int().min(0).max(50), reference: z.number().int().min(0).max(50).nullable(),
  amount: z.number().int().min(0).max(50).nullable(), debit: z.number().int().min(0).max(50).nullable(), credit: z.number().int().min(0).max(50).nullable(),
  dateFormat: z.enum(["DMY", "YMD", "MDY"]), numberFormat: z.enum(["ID", "EN"]),
}).refine((m) => m.amount !== null || (m.debit !== null && m.credit !== null), "Pilih kolom jumlah, atau kolom debit dan kredit");

const csvInputSchema = z.object({ text: z.string().min(1, "Berkas kosong").max(CSV_MAX_CHARS, "Berkas terlalu besar (maksimal 1 MB)"), mapping: mappingSchema.optional() });
export interface CsvPreview { delimiter: string; headers: string[]; mapping: CsvMapping; sample: ParsedLine[]; lineCount: number; sum: number; errors: { row: number; message: string }[]; firstDate: string | null; lastDate: string | null }

export async function previewStatementCsv(actor: Actor, raw: unknown): Promise<CsvPreview> {
  assertCan(actor, "bank:reconcile");
  const input = parseInput(csvInputSchema, raw);
  const { delimiter, rows } = parseCsv(input.text);
  if (rows.length === 0) throw Errors.validation("Berkas tidak berisi baris data.", { text: "Kosong" });
  const mapping = input.mapping ?? detectMapping(rows);
  const parsed = parseStatementLines(rows, mapping);
  const dates = parsed.lines.map((l) => l.txDate).sort();
  return {
    delimiter, headers: (mapping.hasHeader ? rows[0] : rows[0]?.map((_, i) => `Kolom ${i + 1}`)) ?? [], mapping, sample: parsed.lines.slice(0, 15), lineCount: parsed.lines.length,
    sum: parsed.lines.reduce((s, l) => s + l.amount, 0), errors: parsed.errors.slice(0, 20), firstDate: dates[0] ?? null, lastDate: dates.at(-1) ?? null,
  };
}

// ───────────────────────────── Rekening koran ─────────────────────────────
const money = (label: string) => z.number({ error: `${label} harus berupa angka` }).int(`${label} harus bilangan bulat Rupiah`).min(-CASH_AMOUNT_MAX * 100).max(CASH_AMOUNT_MAX * 100);
export const statementCreateSchema = z.object({
  cashAccountId: uuid,
  periodStart: isoDate.refine(isValidIsoDate, "Tanggal tidak valid"),
  periodEnd: isoDate.refine(isValidIsoDate, "Tanggal tidak valid"),
  openingBalance: money("Saldo awal bank"),
  closingBalance: money("Saldo akhir bank"),
  label: optionalText(80, "Label"),
  csv: csvInputSchema.optional(),
  lines: z.array(z.object({
    txDate: isoDate.refine(isValidIsoDate, "Tanggal tidak valid"), description: requiredText(1, 300, "Uraian"), reference: optionalText(120, "Referensi"),
    amount: z.number().int().refine((n) => n !== 0 && Math.abs(n) <= CASH_AMOUNT_MAX, "Nominal tidak sah"),
  })).max(5000).optional(),
});

function toSummary(s: Prisma.BankStatementGetPayload<{ include: { cashAccount: { select: { name: true } }; finalizedBy: { select: { name: true } }; lines: { select: { id: true; amount: true } } } }>, matchedByLine: Map<string, number>): StatementSummaryDto {
  return {
    id: s.id, cashAccountId: s.cashAccountId, accountName: s.cashAccount.name, periodStart: dateToIso(s.periodStart), periodEnd: dateToIso(s.periodEnd),
    openingBalance: Number(s.openingBalance), closingBalance: Number(s.closingBalance), label: s.label, status: s.status, lineCount: s.lines.length,
    unmatchedLines: s.lines.filter((l) => (matchedByLine.get(l.id) ?? 0) !== Number(l.amount)).length,
    finalizedAt: s.finalizedAt?.toISOString() ?? null, finalizedByName: s.finalizedBy?.name ?? null, reopenReason: s.reopenReason, archivedAt: s.archivedAt?.toISOString() ?? null, archiveReason: s.archiveReason, createdAt: s.createdAt.toISOString(),
  };
}
const summaryInclude = { cashAccount: { select: { name: true } }, finalizedBy: { select: { name: true } }, lines: { select: { id: true, amount: true } } } as const;

async function matchedSums(db: Client, statementIds: string[]): Promise<Map<string, number>> {
  const ms = await db.bankMatch.groupBy({ by: ["lineId"], where: { statementId: { in: statementIds } }, _sum: { amount: true } });
  return new Map(ms.map((m) => [m.lineId, Number(m._sum.amount ?? 0n)]));
}

export async function listStatements(actor: Actor, query: { cashAccountId?: string } = {}): Promise<StatementSummaryDto[]> {
  assertCan(actor, "finance:view");
  const rows = await prisma.bankStatement.findMany({ where: query.cashAccountId ? { cashAccountId: query.cashAccountId } : {}, include: summaryInclude, orderBy: [{ periodEnd: "desc" }, { createdAt: "desc" }], take: 200 });
  const sums = await matchedSums(prisma, rows.map((r) => r.id));
  return rows.map((r) => toSummary(r, sums));
}

export interface AccountReconOverview {
  accountId: string; name: string; kind: "KAS" | "BANK"; isActive: boolean; openingDate: string;
  lastFinalizedEnd: string | null; lastClosing: number | null; draftCount: number;
  /** Awal periode berikutnya yang disarankan & saldo awal bank yang disarankan (= saldo akhir terakhir). */
  nextStart: string; suggestedOpening: number | null;
}
export async function getReconOverview(actor: Actor): Promise<AccountReconOverview[]> {
  assertCan(actor, "finance:view");
  const accounts = await prisma.cashAccount.findMany({ where: { isActive: true }, orderBy: [{ kind: "asc" }, { name: "asc" }] });
  const sts = await prisma.bankStatement.findMany({ where: { status: { not: "ARCHIVED" } }, select: { cashAccountId: true, status: true, periodStart: true, periodEnd: true, closingBalance: true }, orderBy: { periodEnd: "asc" } });
  const addDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return accounts.map((a) => {
    const mine = sts.filter((s) => s.cashAccountId === a.id);
    const fin = mine.filter((s) => s.status === "FINALIZED");
    const last = mine.at(-1);
    return {
      accountId: a.id, name: a.name, kind: a.kind, isActive: a.isActive, openingDate: dateToIso(a.openingDate),
      lastFinalizedEnd: fin.at(-1) ? dateToIso(fin.at(-1)!.periodEnd) : null, lastClosing: fin.at(-1) ? Number(fin.at(-1)!.closingBalance) : null,
      draftCount: mine.filter((s) => s.status === "DRAFT").length,
      nextStart: last ? addDay(dateToIso(last.periodEnd)) : dateToIso(a.openingDate), suggestedOpening: last ? Number(last.closingBalance) : null,
    };
  });
}

export async function createStatement(actor: Actor, raw: unknown): Promise<StatementSummaryDto> {
  assertCan(actor, "bank:reconcile");
  const input = parseInput(statementCreateSchema, raw);
  const today = todayIso(env().APP_TIMEZONE);
  if (input.periodStart > input.periodEnd) throw Errors.validation("Awal periode tidak boleh setelah akhir periode.", { periodStart: "Harus ≤ akhir periode" });
  if (input.periodEnd > today) throw Errors.validation("Akhir periode tidak boleh di masa depan.", { periodEnd: "Tidak boleh di masa depan" });
  if (!!input.csv === !!input.lines) throw Errors.validation("Isi mutasi lewat berkas CSV ATAU daftar baris (salah satu).", { csv: "Pilih salah satu" });

  let lines: ParsedLine[];
  if (input.csv) {
    const { rows } = parseCsv(input.csv.text);
    const parsed = parseStatementLines(rows, input.csv.mapping ?? detectMapping(rows));
    if (parsed.errors.length) {
      const e = parsed.errors.slice(0, 3).map((x) => `baris ${x.row}: ${x.message}`).join("; ");
      throw Errors.validation(`Berkas CSV bermasalah (${parsed.errors.length} baris) — ${e}${parsed.errors.length > 3 ? "; …" : ""}`, { csv: "Periksa pemetaan kolom & format" });
    }
    lines = parsed.lines;
  } else {
    lines = input.lines!.map((l, i) => ({ lineNo: i + 1, txDate: l.txDate, description: l.description, reference: l.reference, amount: l.amount }));
  }
  const out = lines.filter((l) => l.txDate < input.periodStart || l.txDate > input.periodEnd);
  if (out.length) throw Errors.validation(`${out.length} baris bertanggal di luar periode ${input.periodStart} s.d. ${input.periodEnd} (mis. ${out[0]!.txDate}).`, { csv: "Tanggal di luar periode" });
  const sum = lines.reduce((s, l) => s + l.amount, 0);
  if (input.openingBalance + sum !== input.closingBalance) {
    throw Errors.validation(`Mutasi tidak cocok dengan saldo: saldo awal ${formatRupiah(input.openingBalance, "PLAIN")} + mutasi ${formatRupiah(sum, "PLAIN")} = ${formatRupiah(input.openingBalance + sum, "PLAIN")}, bukan saldo akhir ${formatRupiah(input.closingBalance, "PLAIN")} (selisih ${formatRupiah(input.closingBalance - input.openingBalance - sum, "PLAIN")}). Periksa berkas lengkap/pemetaan kolom.`, { closingBalance: "Tidak cocok dengan mutasi" });
  }

  const id = await transaction(async (tx) => {
    const acct = await tx.cashAccount.findUnique({ where: { id: input.cashAccountId } });
    if (!acct) throw Errors.notFound("Akun kas/bank");
    if (input.periodStart < dateToIso(acct.openingDate)) throw Errors.validation(`Periode mendahului tanggal saldo awal akun (${dateToIso(acct.openingDate)}).`, { periodStart: `Minimal ${dateToIso(acct.openingDate)}` });
    const overlap = await tx.bankStatement.findFirst({ where: { cashAccountId: acct.id, status: { not: "ARCHIVED" }, periodStart: { lte: isoToDate(input.periodEnd) }, periodEnd: { gte: isoToDate(input.periodStart) } } });
    if (overlap) throw Errors.conflict(`Periode tumpang tindih dengan rekening koran ${dateToIso(overlap.periodStart)} s.d. ${dateToIso(overlap.periodEnd)}.`);
    const prev = await tx.bankStatement.findFirst({ where: { cashAccountId: acct.id, status: { not: "ARCHIVED" }, periodEnd: isoToDate(new Date(Date.parse(`${input.periodStart}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)) } });
    if (prev && Number(prev.closingBalance) !== input.openingBalance) {
      throw Errors.validation(`Saldo awal harus sama dengan saldo akhir rekening koran sebelumnya (${formatRupiah(Number(prev.closingBalance), "PLAIN")}).`, { openingBalance: "Tidak menyambung dengan periode sebelumnya" });
    }
    const s = await tx.bankStatement.create({
      data: {
        cashAccountId: acct.id, periodStart: isoToDate(input.periodStart), periodEnd: isoToDate(input.periodEnd), openingBalance: BigInt(input.openingBalance), closingBalance: BigInt(input.closingBalance),
        label: input.label, createdById: actor.userId,
        lines: { create: lines.map((l) => ({ lineNo: l.lineNo, txDate: isoToDate(l.txDate), description: l.description, reference: l.reference, amount: BigInt(l.amount) })) },
      },
    });
    await writeAudit(tx, actor, {
      action: "bank.statement_create", entityType: "BankStatement", entityId: s.id,
      summary: `Rekening koran ${acct.name} ${input.periodStart} s.d. ${input.periodEnd} diimpor (${lines.length} baris)`,
      after: { account: acct.name, periodStart: input.periodStart, periodEnd: input.periodEnd, opening: input.openingBalance, closing: input.closingBalance, lines: lines.length, source: input.csv ? "CSV" : "MANUAL" },
    });
    return s.id;
  });
  return (await listStatements(actor)).find((x) => x.id === id)!;
}

// ───────────────────────────── Ruang kerja ─────────────────────────────
async function buildWorkspace(db: Client, id: string): Promise<StatementWorkspace> {
  const s = await db.bankStatement.findUnique({ where: { id }, include: { ...summaryInclude, lines: { orderBy: { lineNo: "asc" }, include: { matches: true } } } });
  if (!s) throw Errors.notFound("Rekening koran");
  const end = dateToIso(s.periodEnd), start = dateToIso(s.periodStart);
  const book = await loadAccountBook(db, s.cashAccountId, end);
  const all = await db.bankMatch.findMany({ where: { cashAccountId: s.cashAccountId }, include: { statement: { select: { periodStart: true } } } });
  const byKey = new Map(all.map((m) => [`${m.sourceType}:${m.sourceId}`, m]));
  const itemByKey = new Map(book.items.map((i) => [itemKey(i), i]));

  // Entri kas yang dibuat dari baris-baris ini (menunggu persetujuan, atau berlaku — termasuk yang sudah dibalik, sebagai riwayat tautan).
  const claimRows = s.lines.length === 0 ? [] : await db.cashEntry.findMany({
    where: { bankLineId: { in: s.lines.map((l) => l.id) }, entryType: "ENTRY", status: { in: ["PENDING", "APPROVED"] } },
    select: { id: true, status: true, bankLineId: true, createdBy: { select: { name: true } }, reversal: { select: { id: true } } },
  });
  const claimByLine = new Map<string, NonNullable<StatementLineDto["claim"]>>();
  for (const r of claimRows) {
    if (r.status === "APPROVED" && r.reversal) continue; // sudah dibalik → baris bebas lagi
    claimByLine.set(r.bankLineId!, { entryId: r.id, status: r.status as "PENDING" | "APPROVED", createdByName: r.createdBy.name });
  }
  const bound = { pending: claimRows.filter((r) => r.status === "PENDING").length, approved: claimRows.filter((r) => r.status === "APPROVED").length };

  // Asal tiap entri kas di buku: entri yang dibuat dari baris mutasi AKTIF (rekening koran tidak diarsipkan) hanya boleh dicocokkan ke baris asalnya.
  const entryIds = book.items.filter((i) => i.type === "CASH_ENTRY").map((i) => i.id);
  const origins = entryIds.length === 0 ? [] : await db.cashEntry.findMany({ where: { id: { in: entryIds }, bankLineId: { not: null } }, select: { id: true, bankLineId: true } });
  const originLines = origins.length === 0 ? [] : await db.bankStatementLine.findMany({ where: { id: { in: origins.map((o) => o.bankLineId!) } }, select: { id: true, lineNo: true, statement: { select: { status: true } } } });
  const lineInfo = new Map(originLines.map((l) => [l.id, l]));
  const originOf = new Map<string, { lineId: string; lineNo: number }>();
  for (const o of origins) {
    const li = lineInfo.get(o.bankLineId!);
    if (li && li.statement.status !== "ARCHIVED") originOf.set(o.id, { lineId: li.id, lineNo: li.lineNo });
  }

  const lines: StatementLineDto[] = s.lines.map((l) => ({
    id: l.id, lineNo: l.lineNo, txDate: dateToIso(l.txDate), description: l.description, reference: l.reference, amount: Number(l.amount), matched: l.matches.reduce((a, m) => a + Number(m.amount), 0),
    matches: l.matches.map((m) => ({ id: m.id, itemKey: `${m.sourceType}:${m.sourceId}`, label: itemByKey.get(`${m.sourceType}:${m.sourceId}`)?.label ?? "(transaksi)", amount: Number(m.amount), method: m.method })),
    claim: claimByLine.get(l.id) ?? null,
  }));
  // Entri berlaku yang dibuat dari mutasi tetapi TIDAK dicocokkan ke BARIS ASALNYA (tidak dicocokkan, atau dicocokkan ke baris lain):
  // tidak boleh menyamar sebagai "transaksi beredar".
  const orphanLineNo = new Map<string, number>();
  for (const l of lines) {
    if (l.claim?.status !== "APPROVED") continue;
    if (!l.matches.some((m) => m.itemKey === `CASH_ENTRY:${l.claim!.entryId}`)) orphanLineNo.set(l.claim.entryId, l.lineNo);
  }
  const pendingLineNos = lines.filter((l) => l.claim?.status === "PENDING").map((l) => l.lineNo);
  const outstanding: BookItemDto[] = [];
  for (const it of book.items) {
    const m = byKey.get(itemKey(it));
    const where = !m ? null : m.statementId === s.id ? "THIS" : m.statement.periodStart < s.periodStart ? "EARLIER" : "LATER";
    if (where === null || where === "LATER") {
      const og = it.type === "CASH_ENTRY" ? originOf.get(it.id) : undefined;
      outstanding.push({ ...it, matchedIn: where, ...(it.type === "CASH_ENTRY" && orphanLineNo.has(it.id) ? { fromLineNo: orphanLineNo.get(it.id)! } : {}), ...(og ? { originLineId: og.lineId, originLineNo: og.lineNo } : {}) });
    }
  }
  // Jaring pengaman data lama: pembalik yang item ASLINYA sudah tercocok dengan bank bukan kesalahan pasti (mis. refund), jadi hanya PERINGATAN.
  const revOfMatched = await reversalsOfMatched(db, s.cashAccountId, outstanding.map((o) => ({ type: o.type, id: o.id })));
  for (const o of outstanding) if (revOfMatched.has(`${o.type}:${o.id}`)) o.reversesMatched = true;
  const sum = reconSummary(Number(s.closingBalance), bookBalance(book, end), outstanding);
  const unmatchedLines = lines.filter((l) => l.matched !== l.amount).length;
  const problems: string[] = [];
  if (pendingLineNos.length > 0) problems.push(`${pendingLineNos.length} pengajuan dari mutasi (baris ${pendingLineNos.join(", ")}) masih menunggu persetujuan — setujui, tolak, atau batalkan lebih dulu`);
  if (unmatchedLines > 0) problems.push(`${unmatchedLines} baris mutasi belum dicocokkan`);
  if (orphanLineNo.size > 0) problems.push(`${orphanLineNo.size} entri kas yang dibuat dari mutasi (baris ${[...orphanLineNo.values()].sort((a, b) => a - b).join(", ")}) belum dicocokkan ke barisnya — cocokkan atau balikkan`);
  if (sum.difference !== 0) problems.push(`Selisih rekonsiliasi ${formatRupiah(sum.difference, "PLAIN")}`);
  if (Number(s.openingBalance) + lines.reduce((a, l) => a + l.amount, 0) !== Number(s.closingBalance)) problems.push("Mutasi tidak cocok dengan saldo awal/akhir");
  void start;
  const warnings: string[] = [];
  if (revOfMatched.size > 0) warnings.push(`${revOfMatched.size} pembalikan di “Transaksi buku yang beredar” membalik transaksi yang sudah dicocokkan dengan mutasi bank. Bila uang tidak benar-benar kembali, saldo buku menyimpang dari saldo bank — periksa (tidak menghalangi finalisasi)`);
  return {
    statement: toSummary(s, new Map(lines.map((l) => [l.id, l.matched]))),
    lines, outstanding, summary: { ...sum, unmatchedLines, canFinalize: s.status === "DRAFT" && problems.length === 0, problems, warnings, bound },
  };
}
export async function getStatementWorkspace(actor: Actor, id: string): Promise<StatementWorkspace> {
  assertCan(actor, "finance:view");
  uuid.parse(id);
  return buildWorkspace(prisma, id);
}

async function lockStatement(tx: Tx, id: string): Promise<{ status: "DRAFT" | "FINALIZED" | "ARCHIVED"; cashAccountId: string }> {
  const r = await tx.$queryRaw<{ status: "DRAFT" | "FINALIZED" | "ARCHIVED"; cashAccountId: string }[]>`SELECT "status", "cashAccountId" FROM bank_statements WHERE id = ${id}::uuid FOR UPDATE`;
  if (r.length === 0) throw Errors.notFound("Rekening koran");
  return r[0]!;
}
const requireDraft = (st: { status: string }) => {
  if (st.status === "ARCHIVED") throw Errors.conflict("Rekening koran ini sudah diarsipkan (hanya riwayat). Impor ulang periodenya bila perlu.");
  if (st.status !== "DRAFT") throw Errors.conflict("Rekening koran sudah difinalisasi. Buka kembali (alasan wajib) untuk mengubah pencocokan.");
};

// ───────────────────────────── Pencocokan ─────────────────────────────
// ───────────────────────────── Laporan rekonsiliasi (CSV / Excel / PDF) ─────────────────────────────
export async function runReconciliationReport(actor: Actor, id: string): Promise<ReportTable> {
  const ws = await getStatementWorkspace(actor, id);
  const st = ws.statement, sm = ws.summary;
  type Row = Record<string, string | number | null>;
  const head = (item: string): Row => ({ item, amount: null, kind: "head" });
  const line = (item: string, amount: number): Row => ({ item, amount, kind: item.startsWith("   ") ? "line" : "total" });
  const rows: Row[] = [
    head("Ringkasan rekonsiliasi"),
    line("Saldo akhir menurut rekening koran", sm.closing),
    line("   Transaksi buku beredar (belum tercermin di bank), neto", sm.outstandingNet),
    line("Saldo bank disesuaikan", sm.adjustedBank),
    line("Saldo buku akun pada akhir periode", sm.bookBalance),
    line(sm.difference === 0 ? "Selisih (harus 0) - cocok" : "Selisih (harus 0) - BELUM COCOK", sm.difference),
    head("Transaksi buku beredar"),
    ...ws.outstanding.filter((i) => i.matchedIn === null).map((i) => line(`   ${i.date} ${i.label}`, i.amount)),
    head("Mutasi rekening koran"),
    ...ws.lines.map((l) => line(`   ${l.txDate} ${l.description}${l.matches.length ? ` -> ${l.matches.map((m) => m.label).join("; ")}` : " -> BELUM COCOK"}`, l.amount)),
    { item: st.status === "FINALIZED" ? `Status: FINAL oleh ${st.finalizedByName ?? "-"}` : "Status: DRAFT (belum difinalisasi)", amount: null, kind: "note" },
  ];
  return {
    type: "bank-reconciliation", title: `Laporan Rekonsiliasi Bank - ${st.accountName}`, description: "Rekening koran dicocokkan dengan transaksi buku.",
    disclaimer: "Rekonsiliasi bank: selisih = saldo akhir bank + transaksi buku yang belum cocok - saldo buku. Laporan manajemen, bukan dokumen resmi bank.",
    periodLabel: `${formatDateLong(st.periodStart)} – ${formatDateLong(st.periodEnd)}`, generatedAt: new Date().toISOString(),
    columns: [{ key: "item", label: "Uraian", type: "text", width: 70 }, { key: "amount", label: "Jumlah (Rp)", type: "money", width: 22 }], rows, totals: null,
  };
}

export const autoMatchSchema = z.object({ windowDays: z.number().int().min(0).max(14).default(5) });
export async function autoMatchStatement(actor: Actor, id: string, raw: unknown = {}): Promise<{ matched: number; unmatchedLines: number }> {
  assertCan(actor, "bank:reconcile");
  uuid.parse(id);
  const { windowDays } = parseInput(autoMatchSchema, raw ?? {});
  return transaction(async (tx) => {
    requireDraft(await lockStatement(tx, id));
    const ws = await buildWorkspace(tx, id);
    // Transaksi yang SUDAH dibalik (mis. dibalik sebelum rekening koran diimpor, padahal uangnya memang bergerak di bank) tetap boleh dicocokkan, tetapi
    // hanya sebagai pilihan TERAKHIR: usulan pertama memakai transaksi yang masih berlaku (mis. pengganti), usulan kedua baru memakai yang sudah dibalik untuk
    // baris yang tersisa. Pembaliknya yang belum tercocok ditandai peringatan kuning (lihat reversalsOfMatched).
    const poolAll = ws.outstanding.filter((i) => i.matchedIn === null);
    const revOf = await reversedKeys(tx, poolAll.map((i) => ({ type: i.type, id: i.id })));
    const free = poolAll.filter((i) => !revOf.has(itemKey(i)));
    const freeReversed = poolAll.filter((i) => revOf.has(itemKey(i)));
    // 1) Entri berlaku yang dibuat dari sebuah baris: dicocokkan LANGSUNG ke baris asalnya (bila nilainya pas) — tidak pernah ke baris lain.
    const direct: { lineId: string; item: BookItemDto }[] = [];
    for (const it of free) {
      if (!it.originLineId) continue;
      const l = ws.lines.find((x) => x.id === it.originLineId);
      if (l && l.claim?.status === "APPROVED" && l.claim.entryId === it.id && l.amount - l.matched === it.amount) direct.push({ lineId: l.id, item: it });
    }
    const directLines = new Set(direct.map((d) => d.lineId)), directItems = new Set(direct.map((d) => itemKey(d.item)));
    // 2) Usulan umum: baris dengan pengajuan TERTUNDA dilewati (harus diselesaikan dulu), dan entri yang terikat ke baris asalnya tidak masuk kolam.
    const eligible = ws.lines.filter((l) => l.claim?.status !== "PENDING" && !directLines.has(l.id)).map((l) => ({ id: l.id, date: l.txDate, amount: l.amount, description: l.description, reference: l.reference, matched: l.matched }));
    const unbound = (items: BookItemDto[]) => items.filter((i) => !i.originLineId && !directItems.has(itemKey(i)));
    const first = suggestMatches(eligible, unbound(free), windowDays);
    const usedLines = new Set(first.map((x) => x.lineId));
    const second = suggestMatches(eligible.filter((l) => !usedLines.has(l.id)), unbound(freeReversed), windowDays);
    const planned = [...direct.map((d) => ({ lineId: d.lineId, item: d.item as BookItem })), ...first, ...second];
    // Kunci item bersama jalur pembalikan sebelum menulis: pembalikan & pencocokan atas item yang sama berurutan, tidak pernah bersamaan.
    await lockBankItems(tx, planned.map((x) => ({ type: x.item.type, id: x.item.id })));
    const all = planned;
    for (const sug of all) {
      await tx.bankMatch.create({ data: { statementId: id, lineId: sug.lineId, cashAccountId: ws.statement.cashAccountId, sourceType: sug.item.type, sourceId: sug.item.id, amount: BigInt(sug.item.amount), method: "AUTO", matchedById: actor.userId } });
    }
    await writeAudit(tx, actor, { action: "bank.auto_match", entityType: "BankStatement", entityId: id, summary: `Pencocokan otomatis: ${all.length} baris dicocokkan`, after: { matched: all.length, windowDays } });
    return { matched: all.length, unmatchedLines: ws.summary.unmatchedLines - all.length };
  });
}

export const matchLineSchema = z.object({ items: z.array(z.object({ type: z.enum(["PAYMENT", "CASH_ENTRY", "TRANSFER"]), id: uuid })).min(1, "Pilih minimal satu transaksi").max(50) });
export async function matchLine(actor: Actor, lineId: string, raw: unknown): Promise<void> {
  assertCan(actor, "bank:reconcile");
  uuid.parse(lineId);
  const { items } = parseInput(matchLineSchema, raw);
  await transaction((tx) => matchLineTx(tx, actor, lineId, items));
}

/** Pencocokan manual di dalam transaksi pemanggil (agar dapat digabung atomik dengan pembuatan entri). */
async function matchLineTx(tx: Tx, actor: Actor, lineId: string, items: { type: "PAYMENT" | "CASH_ENTRY" | "TRANSFER"; id: string }[]): Promise<void> {
  const line = await tx.bankStatementLine.findUnique({ where: { id: lineId } });
  if (!line) throw Errors.notFound("Baris mutasi");
  requireDraft(await lockStatement(tx, line.statementId));
  await lockBankItems(tx, items); // kunci item bersama jalur pembalikan: pembalikan & pencocokan atas item yang sama saling menunggu, lalu membaca keadaan TERBARU
  const ws = await buildWorkspace(tx, line.statementId);
  const l = ws.lines.find((x) => x.id === lineId)!;
  if (l.claim?.status === "PENDING") {
    throw Errors.conflict(`Baris ini punya pengajuan yang menunggu persetujuan (dicatat oleh ${l.claim.createdByName}). Selesaikan dulu — setujui, tolak, atau batalkan pengajuan itu — sebelum mencocokkan baris ini dengan transaksi lain.`, { reason: "LINE_HAS_PENDING_CLAIM", entryId: l.claim.entryId });
  }
  const free = new Map(ws.outstanding.filter((i) => i.matchedIn === null).map((i) => [itemKey(i), i]));
  if (new Set(items.map((i) => itemKey(i))).size !== items.length) throw Errors.validation("Transaksi dipilih ganda.", { items: "Ada transaksi ganda" });
  const picked = items.map((i) => {
    const it = free.get(itemKey(i));
    if (!it) throw Errors.conflict("Transaksi tidak tersedia: sudah dicocokkan, bukan milik akun ini, atau bertanggal setelah akhir periode.");
    if (it.originLineId && it.originLineId !== lineId) {
      throw Errors.conflict(`Entri kas "${it.label}" dibuat dari baris mutasi #${it.originLineNo} dan hanya dapat dicocokkan ke baris asalnya. Bila baris asalnya keliru, lepaskan pencocokannya dan gunakan Koreksi (Finance Manager).`, { reason: "ENTRY_BOUND_TO_OTHER_LINE", originLineId: it.originLineId });
    }
    return it;
  });
  const total = picked.reduce((s, i) => s + i.amount, 0);
  const remaining = l.amount - l.matched;
  if (total !== remaining) {
    throw Errors.validation(`Jumlah transaksi (${formatRupiah(total, "PLAIN")}) harus sama dengan sisa nilai baris (${formatRupiah(remaining, "PLAIN")}).`, { items: "Jumlah tidak sama dengan sisa baris" });
  }
  for (const it of picked) {
    await tx.bankMatch.create({ data: { statementId: line.statementId, lineId, cashAccountId: ws.statement.cashAccountId, sourceType: it.type, sourceId: it.id, amount: BigInt(it.amount), method: "MANUAL", matchedById: actor.userId } });
  }
  await writeAudit(tx, actor, { action: "bank.match", entityType: "BankStatement", entityId: line.statementId, summary: `Baris ${l.lineNo} (${formatRupiah(l.amount, "PLAIN")}) dicocokkan dengan ${picked.length} transaksi`, after: { lineId, items: picked.map((i) => itemKey(i)) } });
}

export async function unmatchLine(actor: Actor, lineId: string): Promise<void> {
  assertCan(actor, "bank:reconcile");
  uuid.parse(lineId);
  await transaction(async (tx) => {
    const line = await tx.bankStatementLine.findUnique({ where: { id: lineId } });
    if (!line) throw Errors.notFound("Baris mutasi");
    requireDraft(await lockStatement(tx, line.statementId));
    const del = await tx.bankMatch.deleteMany({ where: { lineId } });
    if (del.count === 0) throw Errors.conflict("Baris ini belum dicocokkan.");
    await writeAudit(tx, actor, { action: "bank.unmatch", entityType: "BankStatement", entityId: line.statementId, summary: `Pencocokan baris ${line.lineNo} dilepas (${del.count} transaksi)`, after: { lineId } });
  });
}

export const entryForLineSchema = z.object({
  counterAccountId: uuid, description: optionalText(300, "Uraian"), proofFileId: z.preprocess((v) => (v === "" ? undefined : v ?? undefined), uuid.optional()),
  /** Pengguna memastikan ini transaksi BERBEDA dari transaksi buku serupa yang belum dicocokkan; wajib beralasan. */
  confirmSimilar: z.boolean().optional().default(false),
  similarReason: optionalText(300, "Alasan"),
});

/** Transaksi buku (belum dicocokkan) yang mirip dengan sisa sebuah baris mutasi: kandidat yang mungkin SUDAH tercatat sebelumnya. */
export interface SimilarBookItemDto { type: "PAYMENT" | "CASH_ENTRY" | "TRANSFER"; id: string; date: string; amount: number; label: string; accountName: string; reference: string | null; recordedByName: string | null }
const SIMILAR_WINDOW_DAYS = 7;
async function findSimilarBookItems(tx: Tx, ws: StatementWorkspace, lineDate: string, remaining: number): Promise<SimilarBookItemDto[]> {
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  const cands = ws.outstanding.filter((i) => i.matchedIn === null && i.amount === remaining && Math.abs(day(i.date) - day(lineDate)) <= SIMILAR_WINDOW_DAYS && !i.originLineId).slice(0, 5);
  if (cands.length === 0) return [];
  const ids = (t: string) => cands.filter((c) => c.type === t).map((c) => c.id);
  const [pays, ents, trs] = await Promise.all([
    ids("PAYMENT").length ? tx.payment.findMany({ where: { id: { in: ids("PAYMENT") } }, select: { id: true, reference: true, recordedBy: { select: { name: true } } } }) : [],
    ids("CASH_ENTRY").length ? tx.cashEntry.findMany({ where: { id: { in: ids("CASH_ENTRY") } }, select: { id: true, reference: true, createdBy: { select: { name: true } } } }) : [],
    ids("TRANSFER").length ? tx.cashTransfer.findMany({ where: { id: { in: ids("TRANSFER") } }, select: { id: true, reference: true, createdBy: { select: { name: true } } } }) : [],
  ]);
  const info = new Map<string, { reference: string | null; by: string }>();
  for (const p of pays) info.set(`PAYMENT:${p.id}`, { reference: p.reference, by: p.recordedBy.name });
  for (const e of ents) info.set(`CASH_ENTRY:${e.id}`, { reference: e.reference, by: e.createdBy.name });
  for (const t of trs) info.set(`TRANSFER:${t.id}`, { reference: t.reference, by: t.createdBy.name });
  return cands.map((c) => ({ type: c.type, id: c.id, date: c.date, amount: c.amount, label: c.label, accountName: ws.statement.accountName, reference: info.get(itemKey(c))?.reference ?? null, recordedByName: info.get(itemKey(c))?.by ?? null }));
}
/**
 * Baris yang tidak ada di buku (biaya admin, bunga, penerimaan/pengeluaran belum dicatat) → entri kas (tanggal & nominal = baris) lalu dicocokkan.
 * SEMUANYA DALAM SATU TRANSAKSI yang mengunci rekening koran:
 *  • pembuatan entri + pencocokan atomik (Finance Manager): bila pencocokan gagal, entri ikut batal — tidak ada entri berlaku yang tertinggal;
 *  • baris dibaca ulang di dalam kunci, dan entri diikat ke barisnya (`bankLineId`): satu baris hanya boleh punya SATU entri aktif
 *    (menunggu persetujuan, atau berlaku & belum dibalik). Permintaan kedua (klik ganda, dua tab, dua pengguna) ditolak dengan penjelasan.
 *  • Pencatat non-penyetuju (Staf): entri menunggu persetujuan; saat disetujui, otomatis dicocokkan ke barisnya (lihat `matchApprovedEntryTx`).
 */
export async function createEntryForLine(actor: Actor, lineId: string, raw: unknown): Promise<{ status: "MATCHED" | "PENDING_APPROVAL" }> {
  assertCan(actor, "bank:reconcile");
  uuid.parse(lineId);
  const input = parseInput(entryForLineSchema, raw);
  return transaction(async (tx) => {
    const line = await tx.bankStatementLine.findUnique({ where: { id: lineId } });
    if (!line) throw Errors.notFound("Baris mutasi");
    requireDraft(await lockStatement(tx, line.statementId)); // kunci → permintaan lain pada rekening koran ini menunggu giliran
    const st = await tx.bankStatement.findUniqueOrThrow({ where: { id: line.statementId } });
    const matched = (await tx.bankMatch.aggregate({ where: { lineId }, _sum: { amount: true } }))._sum.amount ?? 0n;
    const remaining = Number(line.amount) - Number(matched);
    if (remaining === 0) throw Errors.conflict("Baris mutasi ini sudah dicocokkan penuh — kemungkinan sudah diproses pengguna lain. Muat ulang halaman dan periksa transaksi yang sudah ada.", { reason: "LINE_ALREADY_MATCHED" });
    const claim = await tx.cashEntry.findFirst({
      where: { bankLineId: lineId, entryType: "ENTRY", OR: [{ status: "PENDING" }, { status: "APPROVED", reversal: { is: null } }] },
      include: { createdBy: { select: { name: true } } },
    });
    if (claim) {
      throw Errors.conflict(
        claim.status === "PENDING"
          ? `Baris ini sudah punya pengajuan yang menunggu persetujuan (dicatat oleh ${claim.createdBy.name}). Tunggu keputusan Finance Manager, atau batalkan pengajuan itu lebih dulu.`
          : `Baris ini sudah punya entri kas yang berlaku (dicatat oleh ${claim.createdBy.name}) tetapi belum dicocokkan. Gunakan "Cocokkan" untuk menautkannya, jangan mencatat ulang.`,
        { reason: "LINE_ENTRY_EXISTS", entryId: claim.id, entryStatus: claim.status, createdByName: claim.createdBy.name },
      );
    }
    // Transaksi buku serupa yang belum dicocokkan (mungkin biayanya SUDAH tercatat): tampilkan kandidat; lanjut hanya dengan konfirmasi beralasan.
    const wsNow = await buildWorkspace(tx, line.statementId);
    const similar = await findSimilarBookItems(tx, wsNow, dateToIso(line.txDate), remaining);
    if (similar.length > 0 && !input.confirmSimilar) {
      throw new AppError("DUPLICATE_SUSPECTED", `Ada ${similar.length} transaksi buku serupa yang belum dicocokkan (nominal sama, tanggal berdekatan). Biaya ini mungkin sudah tercatat: periksa dan cocokkan baris ke transaksi itu, atau lanjutkan dengan alasan bila memang transaksi berbeda.`, undefined, { reason: "SIMILAR_BOOK_ITEM", similar });
    }
    if (similar.length > 0 && (input.similarReason ?? "").trim().length < 5) {
      throw Errors.validation("Alasan wajib diisi (minimal 5 karakter) bila tetap mencatat walau ada transaksi buku serupa.", { similarReason: "Wajib diisi, minimal 5 karakter" });
    }
    const description = input.description ?? line.description;
    const entryInput = parseEntryInput(actor, {
      entryDate: dateToIso(line.txDate), cashAccountId: st.cashAccountId, counterAccountId: input.counterAccountId, direction: remaining > 0 ? "IN" : "OUT",
      amount: Math.abs(remaining), description: description.length >= 3 ? description : `${description} (mutasi bank)`, reference: line.reference ?? undefined, proofFileId: input.proofFileId,
    });
    const entry = await createEntryTx(tx, actor, entryInput, { bankLineId: lineId });
    if (similar.length > 0) {
      await writeAudit(tx, actor, { action: "bank.line_entry_similar_override", entityType: "CashEntry", entityId: entry.id, summary: `Entri dari mutasi dicatat walau ada ${similar.length} transaksi buku serupa belum dicocokkan`, reason: input.similarReason!.trim(), after: { lineId, similar: similar.map((x) => `${x.type}:${x.id}`) } });
    }
    // Pencatat bukan penyetuju (Staf): entri menunggu persetujuan; dicocokkan otomatis saat disetujui.
    if (entry.status !== "APPROVED") return { status: "PENDING_APPROVAL" as const };
    await matchLineTx(tx, actor, lineId, [{ type: "CASH_ENTRY", id: entry.id }]); // gagal → seluruh transaksi (termasuk entri) dibatalkan
    return { status: "MATCHED" as const };
  });
}

/**
 * Dipanggil di dalam transaksi persetujuan entri kas yang berasal dari baris rekening koran: persetujuan dan pencocokan ke barisnya BERHASIL BERSAMA.
 * Bila pencocokan tidak dapat dilakukan (rekening koran sudah final/diarsipkan, baris tidak ada, atau sudah dicocokkan dengan transaksi lain), persetujuan
 * DIBATALKAN (transaksi ini digulung) dan pengajuan tetap menunggu dengan alasan yang jelas — saldo kas tidak berubah.
 */
export async function matchApprovedEntryTx(tx: Tx, actor: Actor, entry: { id: string; direction: "IN" | "OUT"; amount: bigint; bankLineId: string }): Promise<void> {
  const fail = (why: string): never => { throw Errors.conflict(`Pengajuan belum dapat disetujui karena ${why}. Periksa rekonsiliasi atau tolak pengajuan ini.`, { reason: "APPROVAL_MATCH_FAILED" }); };
  const line = await tx.bankStatementLine.findUnique({ where: { id: entry.bankLineId } });
  if (!line) return fail("baris mutasi asalnya sudah tidak ada");
  const st = await lockStatement(tx, line.statementId);
  if (st.status === "FINALIZED") return fail("rekening koran asalnya sudah difinalisasi");
  if (st.status === "ARCHIVED") return fail("rekening koran asalnya sudah diarsipkan");
  const matched = (await tx.bankMatch.aggregate({ where: { lineId: line.id }, _sum: { amount: true } }))._sum.amount ?? 0n;
  const signed = (entry.direction === "IN" ? 1 : -1) * Number(entry.amount);
  if (Number(line.amount) - Number(matched) !== signed) return fail("baris mutasi sudah dicocokkan dengan transaksi lain");
  try {
    await matchLineTx(tx, actor, line.id, [{ type: "CASH_ENTRY", id: entry.id }]);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return fail(`pencocokan ke baris mutasi tidak dapat dilakukan (${e.message})`);
  }
}

// ───────────────────────────── Siklus hidup ─────────────────────────────
export async function deleteStatement(actor: Actor, id: string): Promise<void> {
  assertCan(actor, "bank:reconcile");
  uuid.parse(id);
  await transaction(async (tx) => {
    requireDraft(await lockStatement(tx, id));
    const bound = await tx.cashEntry.groupBy({ by: ["status"], where: { entryType: "ENTRY", status: { in: ["PENDING", "APPROVED"] }, bankLineId: { in: (await tx.bankStatementLine.findMany({ where: { statementId: id }, select: { id: true } })).map((l) => l.id) } }, _count: true });
    const nPending = bound.find((b) => b.status === "PENDING")?._count ?? 0, nApproved = bound.find((b) => b.status === "APPROVED")?._count ?? 0;
    if (nPending > 0) throw Errors.conflict(`Masih ada ${nPending} pengajuan dari mutasi yang menunggu persetujuan. Selesaikan dulu (setujui, tolak, atau batalkan pengajuan), lalu hapus/arsipkan draft ini.`, { reason: "STATEMENT_HAS_PENDING_ENTRIES" });
    if (nApproved > 0) throw Errors.conflict(`Draft ini tidak dapat dihapus: ada ${nApproved} entri kas berlaku yang terikat ke barisnya (menghapus akan memutus riwayat dan membuat transaksi yang sama tampak belum tercatat saat diimpor ulang). Gunakan "Arsipkan draft": entri tetap utuh dan periodenya dapat diimpor ulang.`, { reason: "STATEMENT_HAS_BOUND_ENTRIES" });
    const s = await tx.bankStatement.findUniqueOrThrow({ where: { id }, include: { cashAccount: { select: { name: true } } } });
    await tx.bankStatement.delete({ where: { id } });
    await writeAudit(tx, actor, { action: "bank.statement_delete", entityType: "BankStatement", entityId: id, summary: `Rekening koran DRAFT ${s.cashAccount.name} ${dateToIso(s.periodStart)} s.d. ${dateToIso(s.periodEnd)} dihapus` });
  });
}

export const archiveSchema = z.object({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300) });
/**
 * Mengarsipkan draft rekening koran yang salah impor (pengganti "hapus" bila sudah ada entri kas yang terikat ke barisnya).
 * Pencocokan dilepas, baris & tautan entri tetap sebagai riwayat, entri kas TIDAK disentuh (tidak dibalik/dihapus), dan periodenya dapat diimpor ulang:
 * entri lama yang berlaku muncul sebagai transaksi buku belum cocok, lalu dicocokkan ke baris hasil impor ulang (pencocokan otomatis).
 */
export async function archiveStatement(actor: Actor, id: string, raw: unknown): Promise<StatementWorkspace> {
  assertCan(actor, "bank:reconcile");
  uuid.parse(id);
  const { reason } = parseInput(archiveSchema, raw);
  await transaction(async (tx) => {
    requireDraft(await lockStatement(tx, id));
    const lineIds = (await tx.bankStatementLine.findMany({ where: { statementId: id }, select: { id: true } })).map((l) => l.id);
    const pending = await tx.cashEntry.count({ where: { bankLineId: { in: lineIds }, entryType: "ENTRY", status: "PENDING" } });
    if (pending > 0) throw Errors.conflict(`Masih ada ${pending} pengajuan dari mutasi yang menunggu persetujuan. Selesaikan dulu (setujui, tolak, atau batalkan pengajuan) sebelum mengarsipkan.`, { reason: "STATEMENT_HAS_PENDING_ENTRIES" });
    const kept = await tx.cashEntry.findMany({ where: { bankLineId: { in: lineIds }, entryType: "ENTRY", status: "APPROVED" }, select: { id: true } });
    const released = await tx.bankMatch.deleteMany({ where: { statementId: id } }); // lepas pencocokan (hanya selagi DRAFT)
    const st = await tx.bankStatement.findUniqueOrThrow({ where: { id }, include: { cashAccount: { select: { name: true } } } });
    await tx.bankStatement.update({ where: { id }, data: { status: "ARCHIVED", archivedAt: new Date(), archivedById: actor.userId, archiveReason: reason } });
    await writeAudit(tx, actor, {
      action: "bank.statement_archive", entityType: "BankStatement", entityId: id,
      summary: `Rekening koran DRAFT ${st.cashAccount.name} ${dateToIso(st.periodStart)} s.d. ${dateToIso(st.periodEnd)} diarsipkan; ${released.count} pencocokan dilepas, ${kept.length} entri kas berlaku dipertahankan`,
      reason, after: { releasedMatches: released.count, keptEntries: kept.map((k) => k.id) },
    });
  });
  return buildWorkspace(prisma, id);
}

export const correctSchema = z.object({
  counterAccountId: uuid, description: optionalText(300, "Uraian"),
  reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300),
  /** Entri aktif yang DILIHAT pengguna saat membuka dialog. Bila sudah berganti (mis. dikoreksi pengguna lain), Koreksi ditolak: muat ulang dulu (STALE_VIEW). */
  expectedEntryId: uuid,
});
/**
 * KOREKSI atomik atas entri yang dibuat dari baris mutasi (Finance Manager). Dalam SATU transaksi: (1) balik entri aktif, (2) catat entri pengganti
 * berkategori benar, (3) cocokkan ulang baris ke seluruh riwayatnya. Gagal di langkah mana pun → semuanya dibatalkan.
 *
 * TANGGAL: pembalik DAN pengganti bertanggal HARI KOREKSI (bukan tanggal transaksi asli). Dengan begitu saldo kas pada setiap tanggal sebelum hari koreksi
 * tidak berubah (asli saja = uang yang memang keluar), dan sejak hari koreksi saldo tetap benar (asli + pembalik + pengganti = satu pengeluaran).
 * Laporan periode lampau tidak ditulis ulang; reklasifikasi kategori tampak pada periode koreksi. Buku yang sudah ditutup hanya relevan bila
 * hari koreksi sendiri tertutup.
 *
 * Syarat: baris tercocok penuh HANYA dengan entri riwayat baris itu (asli, pembalik, pengganti dari koreksi sebelumnya — koreksi dapat diulang),
 * rekening koran DRAFT yang periodenya mencakup hari ini (pembalik/pengganti bertanggal hari ini harus berada pada periode yang sama; periode lain
 * ditolak dengan arahan — tanggal/periode tidak diubah otomatis). BUKAN untuk pengembalian uang: catat sebagai transaksi baru dari mutasi pengembalian.
 */
export async function correctEntryForLine(actor: Actor, lineId: string, raw: unknown): Promise<{ reversalId: string; replacementId: string }> {
  assertCan(actor, "bank:reconcile");
  assertCan(actor, "expense:void");
  uuid.parse(lineId);
  const input = parseInput(correctSchema, raw);
  return transaction(async (tx) => {
    const line = await tx.bankStatementLine.findUnique({ where: { id: lineId }, include: { statement: true } });
    if (!line) throw Errors.notFound("Baris mutasi");
    requireDraft(await lockStatement(tx, line.statementId));
    const ws = await buildWorkspace(tx, line.statementId);
    const l = ws.lines.find((x) => x.id === lineId)!;
    // Riwayat baris ini: entri yang dibuat dari baris + pembaliknya. Semua pencocokan baris harus berasal dari riwayat itu.
    const made = await tx.cashEntry.findMany({ where: { bankLineId: lineId, entryType: "ENTRY" }, select: { id: true } });
    const reversals = made.length === 0 ? [] : await tx.cashEntry.findMany({ where: { reversesEntryId: { in: made.map((m) => m.id) } }, select: { id: true } });
    const history = new Set([...made, ...reversals].map((m) => m.id));
    const lineMatches = await tx.bankMatch.findMany({ where: { lineId }, select: { sourceType: true, sourceId: true } });
    if (!l.claim || l.claim.status !== "APPROVED" || l.matched !== l.amount || lineMatches.length === 0
      || !lineMatches.every((m) => m.sourceType === "CASH_ENTRY" && history.has(m.sourceId)) || !lineMatches.some((m) => m.sourceId === l.claim!.entryId)) {
      throw Errors.conflict("Koreksi hanya untuk baris yang seluruh pencocokannya adalah entri kas yang dibuat dari baris itu (termasuk riwayat koreksinya). Baris yang dicocokkan dengan transaksi lain, mis. pembayaran invoice, tidak dapat dikoreksi di sini.", { reason: "CORRECTION_NOT_APPLICABLE" });
    }
    if (l.claim.entryId !== input.expectedEntryId) {
      throw Errors.conflict("Baris ini sudah berubah sejak Anda membukanya (mis. sudah dikoreksi pengguna lain). Muat ulang halaman, periksa kategori terkini, lalu putuskan apakah Koreksi masih diperlukan.", { reason: "STALE_VIEW", currentEntryId: l.claim.entryId });
    }
    const today = todayIso(env().APP_TIMEZONE);
    const ps = dateToIso(line.statement.periodStart), pe = dateToIso(line.statement.periodEnd);
    if (today < ps || today > pe) {
      throw Errors.conflict(`Koreksi belum tersedia untuk rekening koran periode ${ps} s.d. ${pe}: pembalik dan pengganti bertanggal hari ini (${today}) dan harus berada pada periode yang sama. Tidak ada yang diubah, dan tanggal/periode tidak diubah otomatis. Jangan membalik entri ini secara manual; catat sebagai temuan untuk ditangani Finance Manager (penanganan periode lampau menyusul).`, { reason: "CORRECTION_OUT_OF_PERIOD" });
    }
    const orig = await tx.cashEntry.findUniqueOrThrow({ where: { id: l.claim.entryId } });
    // WP-07 (keputusan 7 Des 2026): entri yang ditautkan ke tagihan pemasok tidak dikoreksi di sini — pengganti berkategori lain tidak membawa tautannya,
    // sehingga tagihan diam-diam terbuka lagi. Balikkan entri lalu bayar ulang dari halaman tagihan.
    // Kunci baris entri DULU (urutan sama dengan jalur penautan: tagihan → entri) agar penautan serentak tidak lolos di antara pemeriksaan dan pembalikan.
    await tx.$queryRaw`SELECT "id" FROM "cash_entries" WHERE "id" = ${orig.id}::uuid FOR UPDATE`;
    const billLinks = await entryBillLinks(tx, orig.id);
    if (billLinks.length) {
      throw Errors.conflict(`Entri ini tertaut ke tagihan pemasok ${billLinks.map((b) => b.number).join(", ")}: Koreksi kategori tidak tersedia. Balikkan entri lalu bayar ulang dari halaman tagihan.`, { reason: "ENTRY_LINKED_TO_BILL" });
    }
    // WP-08 (keputusan 7 Des 2026): entri berjadwal prabayar juga tidak dikoreksi di sini — pengganti bertanggal hari ini tidak membawa jadwalnya.
    if (await entryHasPrepaid(tx, orig.id)) {
      throw Errors.conflict("Entri ini memiliki jadwal beban dibayar di muka: Koreksi kategori tidak tersedia. Balikkan entri lalu catat ulang (dengan jadwalnya bila masih diperlukan).", { reason: "ENTRY_HAS_PREPAID" });
    }
    const lock = await getBooksLock(tx);
    if (lock && today <= lock) {
      throw closedErr(`Buku sudah ditutup sampai ${lock}: koreksi bertanggal hari ini (${today}) tidak dapat dicatat`);
    }
    if (orig.counterAccountId === input.counterAccountId) throw Errors.validation("Pilih kategori yang berbeda dari kategori entri saat ini.", { counterAccountId: "Harus berbeda dari kategori saat ini" });
    const entryInput = parseEntryInput(actor, {
      entryDate: today, cashAccountId: orig.cashAccountId, counterAccountId: input.counterAccountId, direction: orig.direction,
      amount: Number(orig.amount), description: input.description ?? orig.description, payee: orig.payee ?? undefined, reference: orig.reference ?? undefined, proofFileId: orig.proofFileId ?? undefined,
    });
    try {
      await tx.bankMatch.deleteMany({ where: { lineId } });
      const correctionId = randomUUID(); // menandai pembalik + pengganti sebagai pasangan KOREKSI (bukan uang bergerak) pada laporan arus kas
      const reversalId = await reverseEntryTx(tx, actor, orig.id, input.reason, { allowMatchedInDraft: true, correctionId });
      const rep = await createEntryTx(tx, actor, entryInput, { bankLineId: lineId, copyProof: true, correctionId });
      await matchLineTx(tx, actor, lineId, [...lineMatches.map((m) => ({ type: "CASH_ENTRY" as const, id: m.sourceId })), { type: "CASH_ENTRY", id: reversalId }, { type: "CASH_ENTRY", id: rep.id }]);
      await writeAudit(tx, actor, {
        action: "bank.entry_correct", entityType: "CashEntry", entityId: orig.id,
        summary: `Koreksi entri dari mutasi (baris ${l.lineNo}): dibalik, diganti kategori baru, dan dicocokkan ulang (pembalik & pengganti bertanggal ${today})`,
        reason: input.reason, before: { counterAccountId: orig.counterAccountId, entryId: orig.id, entryDate: dateToIso(orig.entryDate) }, after: { reversalId, replacementId: rep.id, counterAccountId: input.counterAccountId, date: today },
      });
      return { reversalId, replacementId: rep.id };
    } catch (e) {
      // Buku ditutup (kalah balapan dengan penutupan bulan / pagar trigger): seluruh koreksi dibatalkan oleh rollback transaksi.
      const msg = e instanceof Error ? e.message : "";
      const locked = /Buku sudah ditutup sampai[^\n"]*/.exec(msg)?.[0];
      if (locked || (e instanceof AppError && e.code === "VALIDATION" && /ditutup/i.test(e.message))) throw closedErr(locked ?? msg);
      throw e;
    }
  });
}

function closedErr(detail: string): AppError {
  return Errors.conflict(`Koreksi tidak dapat dilakukan: ${detail.replace(/\.$/, "")}. Finance Manager menangani sesuai kebijakan koreksi (tanggal dan periode tidak diubah otomatis; tidak ada yang berubah).`, { reason: "CORRECTION_PERIOD_CLOSED" });
}

export async function finalizeStatement(actor: Actor, id: string): Promise<StatementWorkspace> {
  assertCan(actor, "bank:finalize");
  uuid.parse(id);
  await transaction(async (tx) => {
    requireDraft(await lockStatement(tx, id));
    const ws = await buildWorkspace(tx, id);
    if (!ws.summary.canFinalize) throw Errors.conflict(`Belum dapat difinalisasi: ${ws.summary.problems.join("; ")}.`);
    await tx.bankStatement.update({ where: { id }, data: { status: "FINALIZED", finalizedAt: new Date(), finalizedById: actor.userId } });
    await writeAudit(tx, actor, {
      action: "bank.finalize", entityType: "BankStatement", entityId: id,
      summary: `Rekonsiliasi ${ws.statement.accountName} ${ws.statement.periodStart} s.d. ${ws.statement.periodEnd} difinalisasi (saldo bank ${formatRupiah(ws.summary.closing, "PLAIN")}, saldo buku ${formatRupiah(ws.summary.bookBalance, "PLAIN")})`,
      after: { closing: ws.summary.closing, bookBalance: ws.summary.bookBalance, outstandingNet: ws.summary.outstandingNet, outstandingItems: ws.outstanding.length },
    });
  });
  return buildWorkspace(prisma, id);
}

export const reopenSchema = z.object({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300) });
export async function reopenStatement(actor: Actor, id: string, raw: unknown): Promise<StatementWorkspace> {
  assertCan(actor, "bank:finalize");
  uuid.parse(id);
  const { reason } = parseInput(reopenSchema, raw);
  await transaction(async (tx) => {
    const st = await lockStatement(tx, id);
    if (st.status !== "FINALIZED") throw Errors.conflict("Rekening koran belum difinalisasi.");
    const later = await tx.bankStatement.findFirst({ where: { cashAccountId: st.cashAccountId, status: "FINALIZED", periodStart: { gt: (await tx.bankStatement.findUniqueOrThrow({ where: { id } })).periodEnd } } });
    if (later) throw Errors.conflict("Sudah ada rekening koran berikutnya yang difinalisasi: buka kembali yang terakhir lebih dulu.");
    await tx.bankStatement.update({ where: { id }, data: { status: "DRAFT", finalizedAt: null, finalizedById: null, reopenReason: reason } });
    await writeAudit(tx, actor, { action: "bank.reopen", entityType: "BankStatement", entityId: id, summary: "Rekonsiliasi dibuka kembali", reason });
  });
  return buildWorkspace(prisma, id);
}
