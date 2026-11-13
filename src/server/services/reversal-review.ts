import "server-only";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma, transaction, type Tx } from "../db";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso } from "../json";
import { lockInvoice } from "./invoice-lock";
import { lockBankItems } from "./bank-match-guard";
import { getBooksLock, shareLockFreeze } from "./books-lock";
import { reversalIsExcluded, reversalNeedsReview, type ReversalKindValue } from "@/lib/accounting/reversal";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong } from "@/lib/format";
import { requiredText, uuid } from "@/lib/validation/common";
import type { ReversalReviewDto } from "@/lib/finance-types";

type Client = PrismaClient | Prisma.TransactionClient;

/** Satu pembalikan + fakta yang menentukan nasibnya di buku. `kind` = keputusan terbaru (null = belum ada). */
export interface ReversalReviewFacts {
  reversalId: string; kind: ReversalKindValue | null; excluded: boolean; needsReview: boolean; reversalDate: string; accountId: string;
}

/**
 * SATU-SATUNYA sumber "pembalikan yang dilewati buku": id baris REVERSAL yang keputusan terbarunya = salah catat DAN masih sah (pembayaran asal berakun, bertanggal
 * sebelum saldo awal akun itu, pembaliknya pada/sesudah saldo awal). Dipakai pemuat saldo, buku besar, buku kas, dan rekonsiliasi agar semuanya sepakat.
 * Dihitung dari data (bukan disimpan) sehingga ikut berubah bila saldo awal akun dikoreksi.
 */
export async function loadExcludedReversalIds(db: Client = prisma): Promise<Set<string>> {
  const reviews = await db.paymentReversalReview.findMany({
    orderBy: { seq: "asc" },
    select: { reversalPaymentId: true, kind: true, reversal: { select: { paymentDate: true, cashAccountId: true, reverses: { select: { paymentDate: true, cashAccountId: true } } } } },
  });
  if (reviews.length === 0) return new Set();
  const accounts = await db.cashAccount.findMany({ select: { id: true, openingDate: true } });
  const opening = new Map(accounts.map((a) => [a.id, dateToIso(a.openingDate)]));
  const latest = new Map<string, (typeof reviews)[number]>();
  for (const r of reviews) latest.set(r.reversalPaymentId, r); // urut seq naik → yang terakhir menang
  const out = new Set<string>();
  for (const [id, r] of latest) {
    const o = r.reversal.reverses;
    if (!o) continue;
    if (reversalIsExcluded({
      kind: r.kind, originalDate: dateToIso(o.paymentDate), originalAccountId: o.cashAccountId, reversalDate: dateToIso(r.reversal.paymentDate),
      reversalAccountId: r.reversal.cashAccountId, openingDate: o.cashAccountId ? (opening.get(o.cashAccountId) ?? null) : null,
    })) out.add(id);
  }
  return out;
}

/** Fakta per pembalikan (hanya yang perlu diputuskan: asal dilewati buku, pembalik dihitung). Dipakai daftar tinjauan, peringatan, dan pemeriksaan tutup buku. */
export async function loadReversalReviewFacts(db: Client = prisma): Promise<ReversalReviewFacts[]> {
  const rows = await db.payment.findMany({
    where: { entryType: "REVERSAL", reversesPaymentId: { not: null }, cashAccountId: { not: null } },
    select: { id: true, paymentDate: true, cashAccountId: true, reverses: { select: { paymentDate: true, cashAccountId: true } }, reviews: { orderBy: { seq: "desc" }, take: 1, select: { kind: true } } },
  });
  const accounts = await db.cashAccount.findMany({ select: { id: true, openingDate: true } });
  const opening = new Map(accounts.map((a) => [a.id, dateToIso(a.openingDate)]));
  const out: ReversalReviewFacts[] = [];
  for (const r of rows) {
    const o = r.reverses;
    if (!o) continue;
    const facts = {
      originalDate: dateToIso(o.paymentDate), originalAccountId: o.cashAccountId, reversalDate: dateToIso(r.paymentDate),
      reversalAccountId: r.cashAccountId, openingDate: o.cashAccountId ? (opening.get(o.cashAccountId) ?? null) : null,
    };
    if (!reversalNeedsReview(facts)) continue;
    const kind = r.reviews[0]?.kind ?? null;
    out.push({ reversalId: r.id, kind, needsReview: kind === null, excluded: reversalIsExcluded({ ...facts, kind }), reversalDate: facts.reversalDate, accountId: r.cashAccountId! });
  }
  return out;
}

/** Jumlah pembalikan yang BELUM diputuskan (masih dihitung seperti biasa tetapi ditandai). */
export async function countUnreviewedReversals(db: Client = prisma): Promise<number> {
  const r = await db.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*) AS n FROM payments r
      JOIN payments o ON o."id" = r."reversesPaymentId"
      JOIN cash_accounts a ON a."id" = o."cashAccountId"
     WHERE r."entryType" = 'REVERSAL' AND o."cashAccountId" = r."cashAccountId"
       AND o."paymentDate" < a."openingDate" AND r."paymentDate" >= a."openingDate"
       AND NOT EXISTS (SELECT 1 FROM payment_reversal_reviews v WHERE v."reversalPaymentId" = r."id")`;
  return Number(r[0]?.n ?? 0n);
}

// ───────────────────────────── Daftar tinjauan ─────────────────────────────
const KIND_LABEL: Record<ReversalKindValue, string> = { RECORDING_ERROR: "salah catat (tidak ada uang yang bergerak)", MONEY_MOVED: "uang nyata keluar/berpindah" };

/** Cek apakah mengubah status dihitung/dilewati pembalik pada `date` untuk akun itu diizinkan; kembalikan alasan penolakan atau null. */
async function effectLockReason(db: Client, accountId: string, date: string): Promise<string | null> {
  const lock = await getBooksLock(db);
  if (lock && date <= lock) return `Buku sudah ditutup sampai ${formatDateLong(lock)}: angka periode yang memuat pembalik bertanggal ${formatDateLong(date)} sudah dibekukan. Buka kembali periode terkait (Tutup Buku) bila memang perlu dikoreksi.`;
  const fin = await db.bankStatement.findFirst({
    where: { cashAccountId: accountId, status: "FINALIZED", periodEnd: { gte: new Date(`${date}T00:00:00.000Z`) } },
    orderBy: { periodEnd: "desc" }, select: { periodStart: true, periodEnd: true },
  });
  if (fin) return `Rekonsiliasi FINAL ${dateToIso(fin.periodStart)} s.d. ${dateToIso(fin.periodEnd)} pada akun ini memuat tanggal pembalik (${formatDateLong(date)}); mengubahnya akan menggeser saldo buku yang sudah difinalkan. Buka kembali rekonsiliasi terakhir lebih dulu.`;
  return null;
}

const personName = (u: { name: string } | null | undefined) => u?.name ?? "—";

/**
 * Daftar pembalikan yang perlu/sudah diputuskan (pembayaran asalnya dilewati buku, pembaliknya dihitung): beserta bukti (pencocokan bank, pembayaran pengganti),
 * dampak angka, dan apakah mengubah statusnya sedang dikunci. `status`: PENDING (belum diputuskan), DECIDED, ALL.
 */
export async function listReversalReviews(actor: Actor, raw: unknown = {}): Promise<ReversalReviewDto[]> {
  assertCan(actor, "finance:view");
  const { status } = parseInput(z.object({ status: z.enum(["PENDING", "DECIDED", "ALL"]).default("ALL") }), raw ?? {});
  const facts = await loadReversalReviewFacts();
  const wanted = facts.filter((f) => status === "ALL" || (status === "PENDING" ? f.kind === null : f.kind !== null));
  if (wanted.length === 0) return [];
  const rows = await prisma.payment.findMany({
    where: { id: { in: wanted.map((f) => f.reversalId) } },
    include: {
      invoice: { select: { id: true, number: true, customerNameSnapshot: true } }, recordedBy: { select: { name: true } }, cashAccount: { select: { id: true, name: true, openingDate: true } },
      reverses: { select: { id: true, paymentDate: true, amount: true, withholdingAmount: true, vatAmount: true, method: true, reference: true, createdAt: true } },
      reviews: { orderBy: { seq: "asc" }, include: { decidedBy: { select: { name: true } } } },
    },
    orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }],
  });
  const matches = await prisma.bankMatch.findMany({
    where: { sourceType: "PAYMENT", statement: { status: { in: ["DRAFT", "FINALIZED"] } } },
    select: { sourceId: true, statement: { select: { status: true, periodStart: true, periodEnd: true } } },
  });
  const matchBy = new Map(matches.map((m) => [m.sourceId, m.statement]));
  const out: ReversalReviewDto[] = [];
  for (const r of rows) {
    const o = r.reverses!, acct = r.cashAccount!;
    const f = wanted.find((x) => x.reversalId === r.id)!;
    const candidates = await prisma.payment.findMany({
      where: { invoiceId: r.invoiceId, entryType: "PAYMENT", reversal: { is: null }, createdAt: { gt: o.createdAt }, cashAccountId: { not: null } },
      select: { id: true, paymentDate: true, amount: true, reference: true }, orderBy: { paymentDate: "asc" }, take: 5,
    });
    const amount = Number(r.amount), wh = Number(r.withholdingAmount), vat = Number(r.vatAmount);
    const ms = matchBy.get(r.id);
    const hist = r.reviews.map((v) => ({ kind: v.kind, reason: v.reason, decidedByName: personName(v.decidedBy), decidedAt: v.createdAt.toISOString() }));
    const date = dateToIso(r.paymentDate);
    out.push({
      reversalId: r.id, invoiceId: r.invoice.id, invoiceNumber: r.invoice.number, customerName: r.invoice.customerNameSnapshot,
      accountId: acct.id, accountName: acct.name, openingDate: dateToIso(acct.openingDate),
      original: { id: o.id, date: dateToIso(o.paymentDate), amount: Number(o.amount), withholding: Number(o.withholdingAmount), vat: Number(o.vatAmount), method: o.method, reference: o.reference },
      reversal: { date, amount, withholding: wh, vat, reason: r.reason, recordedByName: r.recordedBy.name },
      decision: hist.at(-1) ?? null, history: hist, excluded: f.excluded,
      matchedToBank: ms ? { statementStatus: ms.status as "DRAFT" | "FINALIZED", periodStart: dateToIso(ms.periodStart), periodEnd: dateToIso(ms.periodEnd) } : null,
      replacements: candidates.map((c) => ({ id: c.id, date: dateToIso(c.paymentDate), amount: Number(c.amount), reference: c.reference, matchedToBank: matchBy.has(c.id) })),
      suggestion: ms
        ? { kind: "MONEY_MOVED", why: `Pembalik sudah dicocokkan dengan mutasi bank (${dateToIso(ms.periodStart)} s.d. ${dateToIso(ms.periodEnd)}): uang di bank memang bergerak.` }
        : candidates.some((c) => c.amount === o.amount)
          ? { kind: "RECORDING_ERROR", why: "Ada pembayaran pengganti bernominal sama pada invoice ini dan pembalik tidak punya mutasi bank — pola salah tanggal/akun. Pastikan di mutasi bank bahwa uangnya hanya masuk sekali." }
          : null,
      // Dilewati = kebalikan dari dihitung: pembalik bernilai negatif → saldo +|uang|, pendapatan +(uang+PPh−PPN), PPN keluaran +|PPN|, PPh +|PPh|.
      impactIfRecordingError: { cash: 0 - amount, revenue: 0 - (amount + wh - vat), vat: 0 - vat, withholding: 0 - wh },
      effectLock: await effectLockReason(prisma, acct.id, date).then((reason) => ({ blocked: reason !== null, reason })),
    });
  }
  return out;
}

// ───────────────────────────── Keputusan ─────────────────────────────
export const reversalDecisionSchema = z.object({
  kind: z.enum(["RECORDING_ERROR", "MONEY_MOVED"]),
  reason: requiredText(5, 400, "Alasan"),
});

/** Penjaga + penulisan satu keputusan dalam transaksi pemanggil (dipakai juga oleh pembalikan baru atas pembayaran pra-saldo-awal). */
export async function recordReversalDecisionTx(tx: Tx, actor: Actor, reversalId: string, kind: ReversalKindValue, reason: string, opts: { onCreate?: boolean } = {}): Promise<void> {
  const rev = await tx.payment.findUnique({
    where: { id: reversalId }, include: { reverses: true, invoice: { select: { number: true } }, reviews: { orderBy: { seq: "desc" }, take: 1, select: { kind: true } } },
  });
  if (!rev || rev.entryType !== "REVERSAL" || !rev.reverses) throw Errors.notFound("Pembalikan pembayaran");
  const acct = rev.reverses.cashAccountId ? await tx.cashAccount.findUnique({ where: { id: rev.reverses.cashAccountId } }) : null;
  const date = dateToIso(rev.paymentDate);
  const facts = {
    originalDate: dateToIso(rev.reverses.paymentDate), originalAccountId: rev.reverses.cashAccountId, reversalDate: date,
    reversalAccountId: rev.cashAccountId, openingDate: acct ? dateToIso(acct.openingDate) : null,
  };
  if (!acct || !reversalNeedsReview(facts)) {
    throw Errors.conflict("Pembalikan ini tidak perlu diklasifikasikan: pembayaran asalnya tidak mendahului saldo awal akunnya (buku menghitung keduanya), atau pembaliknya sendiri sebelum saldo awal (keduanya dilewati).", { reason: "REVIEW_NOT_APPLICABLE" });
  }
  const current = rev.reviews[0]?.kind ?? null;
  if (current === kind) throw Errors.conflict(`Pembalikan ini sudah diputuskan sebagai ${KIND_LABEL[kind]}.`, { reason: "REVIEW_ALREADY_DECIDED" });
  const willExclude = kind === "RECORDING_ERROR", wasExcluded = current === "RECORDING_ERROR";
  // Keputusan yang mengubah status dihitung/dilewati menggeser angka sejak tanggal pembalik → kunci pembekuan BERSAMA (sebelum kunci item bank): tidak lolos di sela penutupan buku /
  // finalisasi rekonsiliasi yang sedang berjalan. Keputusan yang dicatat satu transaksi dengan pembaliknya (onCreate) tidak menggeser angka beku apa pun.
  if (willExclude !== wasExcluded && !opts.onCreate) await shareLockFreeze(tx, acct.id);
  if (willExclude) {
    // Bukti uang nyata: pembalik yang sudah dicocokkan dengan mutasi bank bukan salah catat.
    await lockBankItems(tx, [{ type: "PAYMENT", id: reversalId }]);
    const m = await tx.bankMatch.findFirst({ where: { sourceType: "PAYMENT", sourceId: reversalId, statement: { status: { in: ["DRAFT", "FINALIZED"] } } }, include: { statement: { select: { status: true, periodStart: true, periodEnd: true } } } });
    if (m) {
      throw Errors.conflict(`Pembalikan ini sudah dicocokkan dengan mutasi bank pada rekening koran ${dateToIso(m.statement.periodStart)} s.d. ${dateToIso(m.statement.periodEnd)} (${m.statement.status === "DRAFT" ? "DRAFT" : "FINAL"}): uang di bank memang bergerak, jadi ini BUKAN salah catat. Pilih "uang nyata", atau lepaskan pencocokannya lebih dulu bila salah cocok.`, { reason: "REVERSAL_MATCHED_TO_BANK" });
    }
  }
  if (willExclude !== wasExcluded && !opts.onCreate) {
    const lock = await effectLockReason(tx, acct.id, date);
    if (lock) throw Errors.conflict(lock, { reason: "REVIEW_EFFECT_LOCKED" });
  }
  const created = await tx.paymentReversalReview.create({ data: { reversalPaymentId: reversalId, kind, reason: reason.trim(), decidedById: actor.userId } });
  const amount = Number(rev.amount), wh = Number(rev.withholdingAmount), vat = Number(rev.vatAmount);
  await writeAudit(tx, actor, {
    action: "payment.reversal_review", entityType: "Invoice", entityId: rev.invoiceId,
    summary: `Pembalikan ${formatRupiah(Math.abs(amount), "PLAIN")} (${date}) pada invoice ${rev.invoice.number ?? ""} atas pembayaran pra-saldo-awal ${acct.name} diputuskan: ${KIND_LABEL[kind]}`.replace("  ", " "),
    before: { decision: current, excluded: wasExcluded },
    after: { reviewId: created.id, decision: kind, excluded: willExclude, reversalId, accountId: acct.id, cashEffect: willExclude && !wasExcluded ? -amount : !willExclude && wasExcluded ? amount : 0, revenueEffect: willExclude && !wasExcluded ? -(amount + wh - vat) : !willExclude && wasExcluded ? amount + wh - vat : 0 },
    reason: reason.trim(),
  });
}

/** Finance memutuskan sifat sebuah pembalikan: salah catat (dilewati bersama aslinya) atau uang nyata (tetap dihitung). Tidak ada baris yang diubah/dihapus. */
export async function decideReversal(actor: Actor, reversalId: string, raw: unknown): Promise<ReversalReviewDto> {
  assertCan(actor, "payment:reverse");
  const id = parseInput(z.object({ id: uuid }), { id: reversalId }).id;
  const input = parseInput(reversalDecisionSchema, raw);
  await transaction(async (tx) => {
    const rev = await tx.payment.findUnique({ where: { id }, select: { invoiceId: true } });
    if (!rev) throw Errors.notFound("Pembalikan pembayaran");
    await lockInvoice(tx, rev.invoiceId);
    await recordReversalDecisionTx(tx, actor, id, input.kind, input.reason);
  });
  const item = (await listReversalReviews(actor, { status: "ALL" })).find((x) => x.reversalId === id);
  if (!item) throw Errors.notFound("Pembalikan pembayaran");
  return item;
}
