import "server-only";
import { queueNotification } from "./push";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { Errors } from "../errors";
import { parseInput } from "../validate";
import { actorCan, assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { lockInvoice } from "./invoice-lock";
import { assertBooksOpen } from "./books-lock";
import { getAccrualStartDate } from "./accrual-settings";
import { isoToDate, dateToIso } from "../json";
import { todayIso } from "@/lib/format";
import { formatRupiah } from "@/lib/finance/money";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { formatInvoiceNumber, scopeKeyFor } from "@/lib/finance/invoice-number";
import { isoDate, rupiah, uuid } from "@/lib/validation/common";
import {
  CREDIT_NOTE_NUMBER_FORMAT, balanceAfterCredit, creditNoteRoom, creditNoteVat, refundCreditNote, refundMakesCreditNote,
  type CreditNoteInvoiceState,
} from "@/lib/accounting/credit-note";
import type { AccrualCreditNote } from "@/lib/accounting/accrual/types";
import type { CreditNoteDto, InvoiceCreditSummaryDto, Paged } from "@/lib/types";

/**
 * ═══════════ NOTA KREDIT (buku akrual WP-05, docs/RENCANA-AKRUAL.md) ═══════════
 *  • Dua jalur:
 *    (a) MANUAL — pengurangan tagihan tanpa uang keluar: DRAFT → (SUBMITTED) → ISSUED oleh penyetuju (`creditnote:approve`), ≤ sisa tagihan setelah nota kredit.
 *        Batal (ISSUED → CANCELLED) = jurnal balik bertanggal hari pembatalan; aslinya tetap di buku.
 *    (b) OTOMATIS — refund bertanggal ≥ tanggal mulai buku akrual dan ≥ tanggal invoice membuat nota kredit TERBIT dalam transaksi refund yang sama
 *        (cermin baris REFUND), dan pembalikan refund membatalkannya dalam transaksi yang sama. Angka kas refund tidak berubah.
 *  • Nota kredit TIDAK mengubah paid/balance/paymentStatus invoice (ledger pembayaran tetap satu-satunya sumber); yang ditampilkan tambahan:
 *    "Nota kredit" dan "Sisa setelah nota kredit". Invoice dengan sisa setelah nota kredit = 0 karena nota kredit → "Selesai (nota kredit)".
 *  • Nomor NK/{YYYY}/{SEQ:4} dialokasikan dalam transaksi penerbitan (UPDATE … RETURNING pada credit_note_number_sequences), tidak pernah dipakai ulang.
 *  • Pagar akhir: trigger `credit_notes_check`, `credit_notes_delete_guard`, dan constraint trigger `payments_credit_notes` (diperiksa saat COMMIT).
 */

const cnInclude = {
  invoice: { select: { number: true, invoiceDate: true, customerNameSnapshot: true } },
  createdBy: { select: { name: true } },
  submittedBy: { select: { name: true } },
  returnedBy: { select: { name: true } },
  issuedBy: { select: { name: true } },
  cancelledBy: { select: { name: true } },
} satisfies Prisma.CreditNoteInclude;
type CnRow = Prisma.CreditNoteGetPayload<{ include: typeof cnInclude }>;

export function toCreditNoteDto(r: CnRow): CreditNoteDto {
  return {
    id: r.id, number: r.number, status: r.status, invoiceId: r.invoiceId, invoiceNumber: r.invoice.number, invoiceDate: dateToIso(r.invoice.invoiceDate),
    customerName: r.invoice.customerNameSnapshot, creditNoteDate: dateToIso(r.creditNoteDate), amount: Number(r.amount), vatAmount: Number(r.vatAmount),
    reason: r.reason, refundPaymentId: r.refundPaymentId, cancelPaymentId: r.cancelPaymentId,
    createdById: r.createdById, createdByName: r.createdBy.name, createdAt: r.createdAt.toISOString(),
    submittedAt: r.submittedAt?.toISOString() ?? null, submittedByName: r.submittedBy?.name ?? null,
    returnedAt: r.returnedAt?.toISOString() ?? null, returnedByName: r.returnedBy?.name ?? null, returnReason: r.returnReason,
    issuedAt: r.issuedAt?.toISOString() ?? null, issuedByName: r.issuedBy?.name ?? null,
    cancelledAt: r.cancelledAt?.toISOString() ?? null, cancelledByName: r.cancelledBy?.name ?? null, cancelReason: r.cancelReason,
    cancelDate: r.cancelDate ? dateToIso(r.cancelDate) : null, updatedAt: r.updatedAt.toISOString(), version: r.version,
  };
}

const loadRow = (db: Tx | typeof prisma, id: string) => db.creditNote.findUnique({ where: { id }, include: cnInclude });

// ───────────────────────────── keadaan tagihan ─────────────────────────────

/** Keadaan tagihan invoice untuk nota kredit (panggil SETELAH lockInvoice bila hasilnya dipakai untuk menulis). */
export async function invoiceCreditState(db: Tx | typeof prisma, invoiceId: string, excludeId?: string): Promise<CreditNoteInvoiceState & { status: string; invoiceDate: string; number: string | null }> {
  const [inv, pay, cn] = await Promise.all([
    db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { totalAmount: true, taxAmount: true, status: true, invoiceDate: true, number: true } }),
    db.payment.aggregate({ where: { invoiceId }, _sum: { amount: true, withholdingAmount: true, vatAmount: true } }),
    db.creditNote.aggregate({ where: { invoiceId, status: "ISSUED", ...(excludeId ? { id: { not: excludeId } } : {}) }, _sum: { amount: true, vatAmount: true } }),
  ]);
  return {
    total: Number(inv.totalAmount), tax: Number(inv.taxAmount),
    paid: Number(pay._sum.amount ?? 0n) + Number(pay._sum.withholdingAmount ?? 0n), paidVat: Number(pay._sum.vatAmount ?? 0n),
    credited: Number(cn._sum.amount ?? 0n), creditedVat: Number(cn._sum.vatAmount ?? 0n),
    status: inv.status, invoiceDate: dateToIso(inv.invoiceDate), number: inv.number,
  };
}

/** Σ nota kredit TERBIT per invoice (untuk DTO/daftar invoice dan laporan piutang). */
export async function creditedByInvoice(db: Tx | typeof prisma, invoiceIds: string[]): Promise<Map<string, number>> {
  if (invoiceIds.length === 0) return new Map();
  const rows = await db.creditNote.groupBy({ by: ["invoiceId"], where: { invoiceId: { in: invoiceIds }, status: "ISSUED" }, _sum: { amount: true } });
  return new Map(rows.map((r) => [r.invoiceId, Number(r._sum.amount ?? 0n)]));
}

/**
 * B-13: Σ nota kredit TERBIT atas invoice yang memenuhi `where` dan masih bersisa (balance > 0) — himpunan yang sama dengan laporan Daftar Piutang,
 * agar "sisa setelah nota kredit" di lonceng/dashboard = laporan. Satu query agregat (tanpa N+1).
 */
export async function creditedSum(db: Tx | typeof prisma, where: Prisma.InvoiceWhereInput): Promise<number> {
  const r = await db.creditNote.aggregate({ where: { status: "ISSUED", invoice: { ...where, balanceAmount: { gt: 0n } } }, _sum: { amount: true } });
  return Number(r._sum.amount ?? 0n);
}

/** Kolom tampilan invoice terkait nota kredit (paid/balance/paymentStatus tidak diubah). */
export function creditNoteColumns(status: string, balance: number, credited: number) {
  const issued = status === "ISSUED";
  const after = issued ? balance - credited : 0;
  return { creditNoteAmount: credited, balanceAfterCreditNote: after, settledByCreditNote: issued && credited > 0 && after <= 0 };
}

/**
 * Filter Prisma: invoice yang sisa tagihannya habis oleh nota kredit (balance ≤ Σ nota kredit terbit). Dipakai untuk mengeluarkan invoice tersebut dari
 * daftar/ringkasan jatuh tempo & terlambat. Prisma tidak dapat membandingkan kolom dengan agregat relasi, jadi dihitung lewat SQL lalu dipakai sebagai daftar ID.
 */
export async function creditSettledInvoiceIds(db: Tx | typeof prisma = prisma): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT i.id FROM invoices i
      JOIN (SELECT "invoiceId", SUM(amount) AS credited FROM credit_notes WHERE status = 'ISSUED' GROUP BY "invoiceId") c ON c."invoiceId" = i.id
     WHERE i.status = 'ISSUED' AND i."balanceAmount" > 0 AND i."balanceAmount" <= c.credited`;
  return rows.map((r) => r.id);
}

/** Fragmen where: keluarkan invoice yang selesai oleh nota kredit (untuk daftar/ringkasan jatuh tempo & terlambat). */
export async function notCreditSettled(db: Tx | typeof prisma = prisma): Promise<Prisma.InvoiceWhereInput> {
  const ids = await creditSettledInvoiceIds(db);
  return ids.length ? { id: { notIn: ids } } : {};
}

// ───────────────────────────── nomor ─────────────────────────────

/** Alokasikan nomor nota kredit berikutnya (penghitung per tahun tanggal nota kredit). HARUS di dalam transaksi penerbitan. */
export async function allocateCreditNoteNumber(tx: Tx, date: string): Promise<{ number: string; scopeKey: string; seq: number }> {
  const scopeKey = scopeKeyFor("YEARLY", date);
  await tx.$executeRaw`
    INSERT INTO credit_note_number_sequences ("scopeKey", "nextValue", "updatedAt") VALUES (${scopeKey}, 1, now())
    ON CONFLICT ("scopeKey") DO NOTHING`;
  const rows = await tx.$queryRaw<{ seq: number }[]>`
    UPDATE credit_note_number_sequences SET "nextValue" = "nextValue" + 1, "updatedAt" = now()
     WHERE "scopeKey" = ${scopeKey} RETURNING "nextValue" - 1 AS seq`;
  const seq = Number(rows[0]?.seq);
  if (!Number.isInteger(seq) || seq < 1) throw new Error("Gagal mengalokasikan nomor nota kredit");
  return { number: formatInvoiceNumber({ format: CREDIT_NOTE_NUMBER_FORMAT, seq, date }), scopeKey, seq };
}

// ───────────────────────────── validasi ─────────────────────────────

// Minimal 5 karakter dihitung per code point — sama dengan CHECK database `length(btrim(…)) >= 5` (C-04): emoji dihitung 1, bukan 2.
const min5 = (s: string) => [...s].length >= 5;
const reasonText = z.string().trim().refine(min5, "Alasan nota kredit wajib diisi (minimal 5 karakter)").pipe(z.string().max(500, "Alasan maksimal 500 karakter"));
export const creditNoteInputSchema = z.object({
  invoiceId: uuid,
  creditNoteDate: isoDate.refine(isValidIsoDate, "Tanggal nota kredit tidak valid"),
  amount: rupiah("Nilai nota kredit").min(1, "Nilai nota kredit harus lebih dari 0"),
  reason: reasonText,
  requestKey: z.preprocess((v) => (v === "" || v === null ? undefined : v), uuid.optional()),
});
export const creditNoteUpdateSchema = creditNoteInputSchema.omit({ invoiceId: true, requestKey: true }).extend({
  expectedVersion: z.number().int().positive().optional(),
});
const reasonSchema = z.object({ reason: z.string().trim().refine(min5, "Alasan wajib diisi (minimal 5 karakter)").pipe(z.string().max(300)) });

const cnHash = (i: z.infer<typeof creditNoteInputSchema>) =>
  createHash("sha256").update(JSON.stringify([i.invoiceId, i.creditNoteDate, i.amount, i.reason.replace(/\s+/g, " ")])).digest("hex");

/** Staff hanya dapat menyunting/mengajukan nota kredit yang dibuatnya sendiri; penyetuju (approve) semua. */
function canEdit(actor: Actor, cn: { createdById: string }): boolean {
  if (!actorCan(actor, "creditnote:submit")) return false;
  return actorCan(actor, "creditnote:approve") || cn.createdById === actor.userId;
}

/** Periksa isi nota kredit manual terhadap invoice (dipanggil SETELAH lockInvoice). Mengembalikan PPN (pratinjau/final). */
async function checkManual(tx: Tx, invoiceId: string, date: string, amount: number, excludeId: string | undefined, today: string): Promise<{ vat: number; number: string | null }> {
  const S = await getAccrualStartDate(tx);
  if (!S) throw Errors.conflict("Nota kredit belum dapat dibuat: buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi).", { reason: "ACCRUAL_NOT_STARTED" });
  const st = await invoiceCreditState(tx, invoiceId, excludeId);
  if (st.status !== "ISSUED") throw Errors.conflict(st.status === "CANCELLED" ? "Invoice sudah dibatalkan; nota kredit tidak dapat dibuat." : "Nota kredit hanya untuk invoice yang sudah diterbitkan.");
  if (date > today) throw Errors.validation("Tanggal nota kredit tidak boleh di masa depan.", { creditNoteDate: "Tidak boleh di masa depan" });
  if (date < S) throw Errors.validation(`Tanggal nota kredit tidak boleh sebelum buku akrual dimulai (${S}).`, { creditNoteDate: `Minimal ${S}` });
  if (date < st.invoiceDate) throw Errors.validation(`Tanggal nota kredit tidak boleh sebelum tanggal invoice (${st.invoiceDate}).`, { creditNoteDate: `Minimal ${st.invoiceDate}` });
  const room = creditNoteRoom(st);
  if (room <= 0) throw Errors.conflict(`Invoice ${st.number ?? ""} tidak memiliki sisa tagihan setelah nota kredit. Pengembalian uang yang sudah dibayar dilakukan lewat Refund (nota kredit dibuat otomatis).`.replace("  ", " "), { reason: "CREDIT_NOTE_NO_ROOM" });
  if (amount > room) throw Errors.validation(`Nota kredit melebihi sisa tagihan setelah nota kredit (${formatRupiah(room, "PLAIN")}).`, { amount: `Maksimal ${formatRupiah(room, "PLAIN")}` });
  return { vat: creditNoteVat(st, amount), number: st.number };
}

const notFound = () => Errors.notFound("Nota kredit");

// ───────────────────────────── baca ─────────────────────────────

export async function getCreditNote(actor: Actor, id: string): Promise<CreditNoteDto> {
  assertCan(actor, "invoice:view");
  uuid.parse(id);
  const r = await loadRow(prisma, id);
  if (!r) throw notFound();
  return toCreditNoteDto(r);
}

export interface CreditNoteListQuery { status?: string; q?: string; from?: string; to?: string; page?: number; pageSize?: number }

export async function listCreditNotes(actor: Actor, query: CreditNoteListQuery = {}): Promise<Paged<CreditNoteDto>> {
  assertCan(actor, "invoice:view");
  const int = (v: number | undefined, d: number) => (Number.isInteger(v) ? v! : d);
  const pageSize = Math.min(Math.max(int(query.pageSize, 25), 1), 100);
  const page = Math.max(int(query.page, 1), 1);
  const status = ["DRAFT", "SUBMITTED", "ISSUED", "CANCELLED"].includes(query.status ?? "") ? (query.status as CreditNoteDto["status"]) : undefined;
  const q = query.q?.trim();
  const from = isValidIsoDate(query.from) ? query.from : undefined; // tanggal tidak valid diabaikan (rute sudah menolaknya dengan 422)
  const to = isValidIsoDate(query.to) ? query.to : undefined;
  const where: Prisma.CreditNoteWhereInput = {
    ...(status ? { status } : {}),
    ...(from || to ? { creditNoteDate: { ...(from ? { gte: isoToDate(from) } : {}), ...(to ? { lte: isoToDate(to) } : {}) } } : {}),
    ...(q ? { OR: [
      { number: { contains: q, mode: "insensitive" } },
      { reason: { contains: q, mode: "insensitive" } },
      { invoice: { number: { contains: q, mode: "insensitive" } } },
      { invoice: { customerNameSnapshot: { contains: q, mode: "insensitive" } } },
    ] } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.creditNote.count({ where }),
    prisma.creditNote.findMany({ where, include: cnInclude, orderBy: [{ creditNoteDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { items: rows.map(toCreditNoteDto), total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1) };
}

/** Kartu nota kredit pada halaman invoice. */
export async function getInvoiceCreditSummary(actor: Actor, invoiceId: string): Promise<InvoiceCreditSummaryDto> {
  assertCan(actor, "invoice:view");
  uuid.parse(invoiceId);
  const [S, st, rows] = await Promise.all([
    getAccrualStartDate(),
    invoiceCreditState(prisma, invoiceId).catch(() => { throw Errors.notFound("Invoice"); }),
    prisma.creditNote.findMany({ where: { invoiceId }, include: cnInclude, orderBy: [{ creditNoteDate: "asc" }, { createdAt: "asc" }] }),
  ]);
  const issued = st.status === "ISSUED";
  return {
    accrualStartDate: S, totalAmount: st.total, paidAmount: st.paid, creditNoteAmount: st.credited,
    balanceAfterCreditNote: issued ? balanceAfterCredit(st) : 0, room: issued ? creditNoteRoom(st) : 0,
    items: rows.map(toCreditNoteDto),
  };
}

// ───────────────────────────── draft ─────────────────────────────

/** Buat draft nota kredit manual. Klik ganda aman lewat `requestKey` (ID sama + isi sama → draft yang sama dikembalikan). */
export async function createCreditNote(actor: Actor, raw: unknown): Promise<CreditNoteDto> {
  assertCan(actor, "creditnote:submit");
  const input = parseInput(creditNoteInputSchema, raw);
  const today = todayIso(env().APP_TIMEZONE);
  const hash = cnHash(input);
  return transaction(async (tx) => {
    // P2 C-03: kunci per ID permintaan SEBELUM kunci invoice — ID yang sama dikirim serentak untuk dua invoice berbeda berakhir di
    // REQUEST_KEY_MISMATCH (bukan galat unik generik).
    if (input.requestKey) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`creditnote-request:${input.requestKey}`}, 0))`;
    await lockInvoice(tx, input.invoiceId);
    if (input.requestKey) {
      const mismatch = () => Errors.conflict("ID permintaan ini sudah dipakai untuk nota kredit lain. Muat ulang halaman lalu periksa daftar nota kredit.", { reason: "REQUEST_KEY_MISMATCH" });
      const prev = await tx.creditNote.findUnique({ where: { requestKey: input.requestKey }, include: cnInclude });
      if (prev) {
        if (prev.createdById !== actor.userId || prev.requestHash !== hash) throw mismatch();
        return { ...toCreditNoteDto(prev), replayed: true };
      }
      // Draft yang sudah dihapus pencatatnya (jejak request_tombstones): kirim ulang tidak membuat draft baru (keputusan #93).
      const gone = await tx.requestTombstone.findUnique({ where: { requestKey: input.requestKey } });
      if (gone) {
        // R6-A4: jejak entri kas yang dibatalkan (cakupan lain) = ID dipakai untuk dokumen lain.
        if (gone.scope !== "CREDIT_NOTE" || gone.actorId !== actor.userId || (gone.requestHash && gone.requestHash !== hash)) throw mismatch();
        throw Errors.conflict("Draft nota kredit ini sudah dihapus. Buat nota kredit baru bila masih diperlukan.", { reason: "REQUEST_CANCELLED" });
      }
    }
    const { vat, number } = await checkManual(tx, input.invoiceId, input.creditNoteDate, input.amount, undefined, today);
    const row = await tx.creditNote.create({
      data: {
        invoiceId: input.invoiceId, creditNoteDate: isoToDate(input.creditNoteDate), amount: BigInt(input.amount), vatAmount: BigInt(vat),
        reason: input.reason, status: "DRAFT", createdById: actor.userId, requestKey: input.requestKey ?? null, requestHash: input.requestKey ? hash : null,
      },
      include: cnInclude,
    });
    await writeAudit(tx, actor, {
      action: "creditnote.create", entityType: "CreditNote", entityId: row.id,
      summary: `Draft nota kredit ${formatRupiah(input.amount, "PLAIN")} untuk invoice ${number ?? ""} dibuat`,
      after: { invoiceId: input.invoiceId, date: input.creditNoteDate, amount: input.amount, vatPreview: vat, reason: input.reason },
    });
    return toCreditNoteDto(row);
  });
}

/** Lock invoice nota kredit lalu baca ulang barisnya (urutan kunci sama dengan refund/pembayaran: invoice dulu). */
async function lockAndLoad(tx: Tx, id: string): Promise<CnRow> {
  uuid.parse(id);
  const pre = await tx.creditNote.findUnique({ where: { id }, select: { invoiceId: true } });
  if (!pre) throw notFound();
  await lockInvoice(tx, pre.invoiceId);
  const r = await loadRow(tx, id);
  if (!r) throw notFound();
  return r;
}

export async function updateCreditNote(actor: Actor, id: string, raw: unknown): Promise<CreditNoteDto> {
  assertCan(actor, "creditnote:submit");
  const input = parseInput(creditNoteUpdateSchema, raw);
  const today = todayIso(env().APP_TIMEZONE);
  return transaction(async (tx) => {
    const cur = await lockAndLoad(tx, id);
    if (!canEdit(actor, cur)) throw notFound();
    if (cur.status !== "DRAFT") throw Errors.conflict(cur.status === "SUBMITTED" ? "Nota kredit sedang diajukan; tarik kembali dulu untuk mengubahnya." : "Nota kredit yang sudah terbit/dibatalkan tidak dapat diubah.");
    if (input.expectedVersion !== undefined && input.expectedVersion !== cur.version) {
      throw Errors.conflict("Nota kredit ini sudah diubah oleh pengguna lain. Muat ulang halaman.", { reason: "VERSION_MISMATCH" });
    }
    const { vat } = await checkManual(tx, cur.invoiceId, input.creditNoteDate, input.amount, cur.id, today);
    const row = await tx.creditNote.update({
      where: { id }, include: cnInclude,
      data: { creditNoteDate: isoToDate(input.creditNoteDate), amount: BigInt(input.amount), vatAmount: BigInt(vat), reason: input.reason, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, {
      action: "creditnote.update", entityType: "CreditNote", entityId: id, summary: "Draft nota kredit diubah",
      before: { date: dateToIso(cur.creditNoteDate), amount: Number(cur.amount), reason: cur.reason },
      after: { date: input.creditNoteDate, amount: input.amount, vatPreview: vat, reason: input.reason },
    });
    return toCreditNoteDto(row);
  });
}

export async function deleteCreditNote(actor: Actor, id: string): Promise<void> {
  assertCan(actor, "creditnote:submit");
  await transaction(async (tx) => {
    const cur = await lockAndLoad(tx, id);
    if (!canEdit(actor, cur)) throw notFound();
    if (cur.status !== "DRAFT") throw Errors.conflict("Hanya draft nota kredit yang dapat dihapus (yang terbit hanya dapat dibatalkan).");
    await tx.creditNote.delete({ where: { id } });
    if (cur.requestKey) { // P2 C-03: jejak ID permintaan (kirim ulang → REQUEST_CANCELLED, bukan draft baru)
      await tx.requestTombstone.create({ data: { requestKey: cur.requestKey, scope: "CREDIT_NOTE", actorId: cur.createdById, /* pemilik ID permintaan; penghapus tercatat di audit */ requestHash: cur.requestHash, outcome: "CANCELLED", summary: `Draft nota kredit ${formatRupiah(Number(cur.amount), "PLAIN")} dihapus`.slice(0, 300) } });
    }
    await writeAudit(tx, actor, {
      action: "creditnote.delete", entityType: "CreditNote", entityId: id, summary: `Draft nota kredit ${formatRupiah(Number(cur.amount), "PLAIN")} dihapus`,
      before: { invoiceId: cur.invoiceId, amount: Number(cur.amount), reason: cur.reason },
    });
  });
}

export async function submitCreditNote(actor: Actor, id: string): Promise<CreditNoteDto> {
  assertCan(actor, "creditnote:submit");
  const today = todayIso(env().APP_TIMEZONE);
  return transaction(async (tx) => {
    const cur = await lockAndLoad(tx, id);
    if (!canEdit(actor, cur)) throw notFound();
    if (cur.status === "SUBMITTED") throw Errors.conflict("Nota kredit ini sudah diajukan dan menunggu persetujuan.");
    if (cur.status !== "DRAFT") throw Errors.conflict("Nota kredit ini sudah terbit/dibatalkan.");
    const { vat } = await checkManual(tx, cur.invoiceId, dateToIso(cur.creditNoteDate), Number(cur.amount), cur.id, today);
    const row = await tx.creditNote.update({
      where: { id }, include: cnInclude,
      data: { status: "SUBMITTED", vatAmount: BigInt(vat), submittedAt: new Date(), submittedById: actor.userId, returnedAt: null, returnedById: null, returnReason: null, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, {
      action: "creditnote.submit", entityType: "CreditNote", entityId: id,
      summary: `Nota kredit ${formatRupiah(Number(cur.amount), "PLAIN")} untuk invoice ${cur.invoice.number ?? ""} diajukan untuk persetujuan`,
      before: { status: "DRAFT" }, after: { status: "SUBMITTED", amount: Number(cur.amount), vatPreview: vat },
    });
    // B-12 (P2): notifikasi desktop untuk penyetuju — ikut transaksi (batal bersama pengajuan); tanpa nominal di isi push.
    await queueNotification(tx, {
      category: "creditnote.submitted", exceptUserId: actor.userId, title: "Nota kredit menunggu persetujuan",
      body: `Invoice ${cur.invoice.number ?? ""} — diajukan oleh ${actor.name}`, url: "/credit-notes?status=SUBMITTED", tag: `creditnote-${id}`,
      dedupeKey: `creditnote.submitted:${id}:${cur.version}`,
    });
    return toCreditNoteDto(row);
  });
}

export async function recallCreditNote(actor: Actor, id: string): Promise<CreditNoteDto> {
  assertCan(actor, "creditnote:submit");
  return transaction(async (tx) => {
    const cur = await lockAndLoad(tx, id);
    if (!canEdit(actor, cur)) throw notFound();
    if (cur.status !== "SUBMITTED") throw Errors.conflict("Hanya nota kredit yang menunggu persetujuan yang dapat ditarik kembali.");
    const row = await tx.creditNote.update({ where: { id }, include: cnInclude, data: { status: "DRAFT", submittedAt: null, submittedById: null, version: { increment: 1 } } });
    await writeAudit(tx, actor, { action: "creditnote.recall", entityType: "CreditNote", entityId: id, summary: "Pengajuan nota kredit ditarik kembali menjadi draft", before: { status: "SUBMITTED" }, after: { status: "DRAFT" } });
    return toCreditNoteDto(row);
  });
}

/** Penyetuju mengembalikan pengajuan ke pembuat dengan alasan wajib. */
export async function returnCreditNote(actor: Actor, id: string, raw: unknown): Promise<CreditNoteDto> {
  assertCan(actor, "creditnote:approve");
  const { reason } = parseInput(reasonSchema, raw);
  return transaction(async (tx) => {
    const cur = await lockAndLoad(tx, id);
    if (cur.status !== "SUBMITTED") throw Errors.conflict("Hanya nota kredit yang menunggu persetujuan yang dapat dikembalikan.");
    const row = await tx.creditNote.update({
      where: { id }, include: cnInclude,
      data: { status: "DRAFT", submittedAt: null, submittedById: null, returnedAt: new Date(), returnedById: actor.userId, returnReason: reason, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, { action: "creditnote.return", entityType: "CreditNote", entityId: id, summary: "Pengajuan nota kredit dikembalikan ke pembuat", before: { status: "SUBMITTED" }, after: { status: "DRAFT" }, reason });
    return toCreditNoteDto(row);
  });
}

// ───────────────────────────── terbit & batal (manual) ─────────────────────────────

/**
 * SETUJUI & TERBITKAN nota kredit manual (penyetuju). Dari SUBMITTED (alur normal) atau DRAFT (penyetuju menerbitkan langsung). Satu transaksi:
 * kunci invoice → baca ulang → validasi ulang (sisa tagihan, tanggal, buku) → hitung ulang PPN → alokasi nomor → terbit → audit.
 * Klik ganda/dua penyetuju: yang kedua menunggu kunci lalu melihat ISSUED dan ditolak (tidak ada nomor ganda).
 */
/** expectedVersion (dikirim UI): versi yang DILIHAT penyetuju — bila draft sudah diubah pembuatnya sejak itu → VERSION_MISMATCH (tidak menerbitkan isi yang belum ditinjau). */
const issueSchema = z.object({ expectedVersion: z.number().int().min(0).optional() }).strict();

export async function issueCreditNote(actor: Actor, id: string, raw: unknown = {}): Promise<CreditNoteDto> {
  assertCan(actor, "creditnote:approve");
  const input = parseInput(issueSchema, raw ?? {});
  const today = todayIso(env().APP_TIMEZONE);
  return transaction(async (tx) => {
    const cur = await lockAndLoad(tx, id);
    if (cur.status === "ISSUED") throw Errors.conflict(`Nota kredit ini sudah diterbitkan (${cur.number}).`, { reason: "CREDIT_NOTE_ALREADY_ISSUED" });
    if (cur.status === "CANCELLED") throw Errors.conflict("Nota kredit ini sudah dibatalkan.");
    if (input.expectedVersion !== undefined && input.expectedVersion !== cur.version) {
      throw Errors.conflict("Nota kredit ini sudah diubah sejak Anda membukanya. Muat ulang halaman dan periksa kembali nilainya sebelum menerbitkan.", { reason: "VERSION_MISMATCH" });
    }
    const date = dateToIso(cur.creditNoteDate);
    await assertBooksOpen(tx, date, "nota kredit", "creditNoteDate", "diterbitkan");
    const { vat } = await checkManual(tx, cur.invoiceId, date, Number(cur.amount), cur.id, today);
    const num = await allocateCreditNoteNumber(tx, date);
    const row = await tx.creditNote.update({
      where: { id }, include: cnInclude,
      data: { status: "ISSUED", vatAmount: BigInt(vat), number: num.number, numberScope: num.scopeKey, numberSeq: num.seq, issuedAt: new Date(), issuedById: actor.userId, version: { increment: 1 } },
    });
    await writeAudit(tx, actor, {
      action: "creditnote.issue", entityType: "CreditNote", entityId: id,
      summary: `Nota kredit ${num.number} ${formatRupiah(Number(cur.amount), "PLAIN")} atas invoice ${cur.invoice.number ?? ""} diterbitkan`,
      before: { status: cur.status }, after: { status: "ISSUED", number: num.number, date, amount: Number(cur.amount), vat },
    });
    return toCreditNoteDto(row);
  });
}

/**
 * Batalkan nota kredit MANUAL yang sudah terbit (penyetuju). Buku akrual: jurnal balik bertanggal hari pembatalan (Asia/Jakarta); nota aslinya tetap di buku.
 * Nota kredit dari refund hanya batal lewat pembalikan refund-nya.
 */
export async function cancelCreditNote(actor: Actor, id: string, raw: unknown): Promise<CreditNoteDto> {
  assertCan(actor, "creditnote:approve");
  const { reason } = parseInput(reasonSchema, raw);
  const today = todayIso(env().APP_TIMEZONE);
  return transaction(async (tx) => {
    const cur = await lockAndLoad(tx, id);
    if (cur.status === "CANCELLED") throw Errors.conflict("Nota kredit ini sudah dibatalkan.");
    if (cur.status !== "ISSUED") throw Errors.conflict("Hanya nota kredit terbit yang dapat dibatalkan (draft cukup dihapus).");
    if (cur.refundPaymentId) throw Errors.conflict("Nota kredit ini dibuat otomatis oleh refund; batalkan dengan membalikkan refund-nya (salah catat).", { reason: "CREDIT_NOTE_FROM_REFUND" });
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: cur.invoiceId }, select: { status: true, number: true } });
    if (inv.status !== "ISSUED") throw Errors.conflict(`Invoice ${inv.number ?? ""} sudah dibatalkan; nota kreditnya tidak dapat dibatalkan.`.replace("  ", " "));
    await assertBooksOpen(tx, today, "pembatalan nota kredit", "cancelDate", "dicatat");
    const row = await tx.creditNote.update({
      where: { id }, include: cnInclude,
      data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: actor.userId, cancelReason: reason, cancelDate: isoToDate(today), version: { increment: 1 } },
    });
    await writeAudit(tx, actor, {
      action: "creditnote.cancel", entityType: "CreditNote", entityId: id, summary: `Nota kredit ${cur.number} dibatalkan (jurnal balik ${today})`,
      before: { status: "ISSUED" }, after: { status: "CANCELLED", cancelDate: today }, reason,
    });
    return toCreditNoteDto(row);
  });
}

// ───────────────────────────── jalur refund (dipanggil dari payments.ts) ─────────────────────────────

/**
 * Buat nota kredit TERBIT untuk baris REFUND yang baru dicatat (di dalam transaksi refund, SETELAH lockInvoice). Mengembalikan nomornya, atau null bila refund
 * ini tidak membuat nota kredit (buku akrual belum aktif, refund sebelum tanggal mulai, atau sebelum tanggal invoice = pengembalian uang muka).
 */
export async function createRefundCreditNoteTx(
  tx: Tx, actor: Actor,
  refund: { id: string; invoiceId: string; paymentDate: Date; amount: bigint; withholdingAmount: bigint; vatAmount: bigint; reason: string | null },
): Promise<string | null> {
  const S = await getAccrualStartDate(tx);
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: refund.invoiceId }, select: { invoiceDate: true, number: true } });
  const date = dateToIso(refund.paymentDate);
  if (!refundMakesCreditNote(date, dateToIso(inv.invoiceDate), S)) return null;
  const v = refundCreditNote({ amount: Number(refund.amount), withholdingAmount: Number(refund.withholdingAmount), vatAmount: Number(refund.vatAmount) });
  const num = await allocateCreditNoteNumber(tx, date);
  const now = new Date();
  const row = await tx.creditNote.create({
    data: {
      invoiceId: refund.invoiceId, creditNoteDate: refund.paymentDate, amount: BigInt(v.amount), vatAmount: BigInt(v.vat), reason: refund.reason ?? "Refund",
      status: "ISSUED", refundPaymentId: refund.id, number: num.number, numberScope: num.scopeKey, numberSeq: num.seq,
      createdById: actor.userId, issuedAt: now, issuedById: actor.userId,
    },
    select: { id: true },
  });
  await writeAudit(tx, actor, {
    action: "creditnote.refund_issue", entityType: "CreditNote", entityId: row.id,
    summary: `Nota kredit ${num.number} ${formatRupiah(v.amount, "PLAIN")} terbit otomatis dari refund atas invoice ${inv.number ?? ""}`,
    after: { number: num.number, refundId: refund.id, date, amount: v.amount, vat: v.vat },
  });
  return num.number;
}

/** Batalkan nota kredit refund bersama pembalikan refund-nya (di dalam transaksi yang sama). Mengembalikan nomornya, atau null bila refund itu tanpa nota kredit. */
export async function cancelRefundCreditNoteTx(tx: Tx, actor: Actor, refundId: string, reversal: { id: string; paymentDate: Date }, reason: string): Promise<string | null> {
  const cn = await tx.creditNote.findUnique({ where: { refundPaymentId: refundId }, select: { id: true, number: true, status: true } });
  if (!cn) return null;
  if (cn.status !== "ISSUED") throw Errors.conflict(`Nota kredit ${cn.number} sudah dibatalkan.`);
  await tx.creditNote.update({
    where: { id: cn.id },
    data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: actor.userId, cancelReason: reason, cancelDate: reversal.paymentDate, cancelPaymentId: reversal.id, version: { increment: 1 } },
  });
  await writeAudit(tx, actor, {
    action: "creditnote.refund_cancel", entityType: "CreditNote", entityId: cn.id,
    summary: `Nota kredit ${cn.number} dibatalkan bersama pembalikan refund (jurnal balik ${dateToIso(reversal.paymentDate)})`,
    before: { status: "ISSUED" }, after: { status: "CANCELLED", cancelPaymentId: reversal.id, cancelDate: dateToIso(reversal.paymentDate) }, reason,
  });
  return cn.number;
}

// ───────────────────────────── buku akrual ─────────────────────────────

/** Nota kredit untuk mesin akrual: TERBIT/BATAL bertanggal ≤ upTo; pembatalan setelah upTo belum terlihat (cancelDate = null). */
export async function loadAccrualCreditNotes(db: Tx | typeof prisma, upTo: string): Promise<AccrualCreditNote[]> {
  const until = isoToDate(upTo);
  const rows = await db.creditNote.findMany({
    where: { status: { in: ["ISSUED", "CANCELLED"] }, creditNoteDate: { lte: until } },
    select: { id: true, invoiceId: true, number: true, creditNoteDate: true, issuedAt: true, createdAt: true, amount: true, vatAmount: true, cancelDate: true, cancelledAt: true },
    orderBy: [{ creditNoteDate: "asc" }, { issuedAt: "asc" }, { id: "asc" }],
  });
  return rows.map((r) => {
    const cancelVisible = r.cancelDate && dateToIso(r.cancelDate) <= upTo;
    return {
      id: r.id, invoiceId: r.invoiceId, label: r.number ?? "Nota kredit", date: dateToIso(r.creditNoteDate), createdAt: (r.issuedAt ?? r.createdAt).toISOString(),
      amount: Number(r.amount), vat: Number(r.vatAmount),
      cancelDate: cancelVisible ? dateToIso(r.cancelDate!) : null, ...(cancelVisible && r.cancelledAt ? { cancelledAt: r.cancelledAt.toISOString() } : {}),
    };
  });
}

// ───────────────────────────── backfill (G0-7) ─────────────────────────────

/**
 * Backfill idempoten: nota kredit untuk refund ≥ tanggal mulai buku akrual (dan ≥ tanggal invoice) yang belum punya. Fungsi SQL
 * `backfill_refund_credit_notes()` (migrasi 20261208000000) melakukan pekerjaannya; dipanggil migrasi, skrip `npm run accrual:backfill-credit-notes`,
 * dan WAJIB oleh wizard saldo awal (WP-09) setelah tanggal mulai buku akrual diisi.
 */
export async function backfillRefundCreditNotes(actor: Actor | null, db: typeof prisma = prisma): Promise<number> {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ n: number }[]>`SELECT backfill_refund_credit_notes() AS n`;
    const n = Number(rows[0]?.n ?? 0);
    if (n > 0 && actor) {
      await writeAudit(tx, actor, { action: "creditnote.backfill", entityType: "CreditNote", entityId: null, summary: `${n} nota kredit refund dibuat oleh backfill`, after: { created: n } });
    }
    return n;
  });
}

/** P0-5 (audit B-12): nota kredit DIAJUKAN yang menunggu persetujuan — lonceng penyetuju; yang diajukan pengguna itu sendiri tidak dihitung. */
export async function countSubmittedCreditNotes(db: Pick<typeof prisma, "creditNote">, exceptUserId?: string): Promise<number> {
  return db.creditNote.count({ where: { status: "SUBMITTED", ...(exceptUserId ? { NOT: { submittedById: exceptUserId } } : {}) } });
}
