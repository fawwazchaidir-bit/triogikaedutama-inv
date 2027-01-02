import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma, type SettlementMatchStatus, type SettlementRowOutcome } from "@prisma/client";
import { prisma, type Tx } from "../db";
import { env } from "../env";
import { AppError } from "../errors";
import { assertCan, type Actor } from "../actor";
import { parseInput } from "../validate";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { todayIso } from "@/lib/format";
import {
  SETTLEMENT_MAX_CHARS, canonicalizeCsvText, classifyDateHeader, cleanText, neutralizeFormula, parseSettlementCsv, restoreFormula,
  type SettlementCsvIssue, type SettlementCsvOk, type SettlementCsvRow,
} from "@/lib/integration/settlement-csv";
import {
  SETTLEMENT_REASONS, SETTLEMENT_REASON_DETAIL_MAX, decidePaymentWithHistory, duplicateKey, isSameSelisihState, isSettlementReason, type EvidenceRow, type PaymentDecision, type SettlementReasonCode,
} from "@/lib/integration/settlement-match";
import {
  isSettlementReviewed, isStaleUnmatched, settlementNeedsAttention, settlementReviewKey, type SettlementReviewDto, type SettlementReviewKey,
} from "@/lib/integration/settlement-review";
import { loadLatestReviewMarks, loadReviewHistories } from "./integration-settlement-review";
import { uuid } from "@/lib/validation/common";

/**
 * ═══════════ PENCOCOKAN SETTLEMENT MIDTRANS (R7-C2; keputusan CEO #113, #107(1), #117) ═══════════
 * FMS tidak memercayai website begitu saja: pembayaran web berstatus BELUM_DICOCOKKAN sampai FMS melihatnya di LAPORAN SETTLEMENT Midtrans (CSV dari dashboard
 * Midtrans). Pelaksana harian: Alfina Nur Atika (Administrator), cadangan Elva Aditya (Finance Manager) — izin `integration:settlement`.
 *
 *   • SATU baris `integration_settlement_matches` per pembayaran web, dibuat DI TRANSAKSI YANG SAMA dengan pembayarannya (`createSettlementMatchTx`; gagal = seluruh pemrosesan
 *     dibatalkan seperti langkah lain). Pembayaran yang barisnya belum ada (dicatat sebelum fitur ini) dibuatkan oleh `backfillSettlementMatches` (aman diulang) saat impor.
 *   • IMPOR CSV (`importSettlementCsv`): parser toleran (lib/integration/settlement-csv.ts) → baris dicocokkan per order id (+ id transaksi bila ada) dengan nominal BRUTO
 *     → COCOK / SELISIH (alasan terstruktur) / tak dikenal (informasi, bukan galat). Berkas yang sama (SHA-256 isi) tidak diproses dua kali. Seluruh impor satu transaksi
 *     yang diserialkan (kunci penasihat): tidak ada setengah impor.
 *   • ATURAN LENGKET (R7-E1, P7R-1): keputusan satu pembayaran dinilai dari SEMUA barisnya — baris berkas yang sedang diimpor DITAMBAH baris tersimpan dari semua impor sebelumnya
 *     (`loadSettlementHistory`); refund/chargeback dan fraud selain accept tidak hilang karena laporan lama diimpor ulang (aturan lengkapnya di lib/integration/settlement-match.ts).
 *   • Perubahan status yang membalik keputusan sebelumnya (COCOK → SELISIH atau SELISIH → COCOK) TIDAK diam-diam: masuk audit log (`integration.settlement.status-changed`),
 *     dihitung di berkas impor (`changedCount`), dan ditandai di hasil impor.
 *   • CATATAN TINJAUAN (R7-E8, #121): pembayaran SELISIH / BELUM_DICOCOKKAN dapat diberi catatan tinjauan (`integration-settlement-review.ts`; tabel `integration_settlement_reviews`,
 *     append-only). Lonceng, ringkasan harian, dan butir peringatan tutup buku hanya menghitung yang BELUM ditinjau menurut SATU aturan efektif (`lib/integration/settlement-review.ts`;
 *     dibuka kembali otomatis bila impor mengubah alasan, nominal laporan, atau isi baris dasar (SELISIH → SELISIH ditulis ulang dengan batch baru, R7-F3/T2-3) atau membalik keputusan — dihitung, tanpa UPDATE); tab status dan daftar tetap menampilkan semuanya.
 *   • TIDAK mengubah buku: pencocokan hanya bukti. Tidak ada jurnal, tidak ada pembayaran/invoice yang diubah; selisih pencairan (4-2100 / 6-1800, #109) TIDAK diautomasi di sini.
 */

export const SETTLEMENT_PERMISSION = "integration:settlement" as const;
/** Sama dengan `WEB_SOURCE` di participant-payments.ts (tidak diimpor dari sana: modul itu mengimpor berkas ini). */
const WEB_PAYMENT_SOURCE = "web-utama";
const TX_OPTIONS = { maxWait: 10_000, timeout: 120_000 } as const;
/** Pembayaran web yang belum dicocokkan lebih dari sekian hari dihitung "terlambat": ringkasan di halaman, lonceng, dan notifikasi harian memakai angka yang sama. */
export const STALE_UNMATCHED_DAYS = 2;
const PREVIEW_ROW_LIMIT = 300;

// ───────────────────────────── Sisi tulis pembayaran web ─────────────────────────────

export interface WebPaymentForSettlement {
  paymentId: string;
  /** payment.externalId (kunci alami pembayaran dari web). */
  externalId: string;
  midtransOrderId: string;
  midtransTransactionId: string;
  /** Nominal bruto yang di-charge Midtrans (= amount + serviceFee pada kontrak). */
  grossAmount: number;
  paidAt: Date | null;
}

/** Dipanggil DI DALAM transaksi pencatatan pembayaran web (`recordWebPayment`). Baris baru berstatus BELUM_DICOCOKKAN; tidak menyentuh tabel kas mana pun. */
export async function createSettlementMatchTx(tx: Pick<Tx, "integrationSettlementMatch">, p: WebPaymentForSettlement): Promise<void> {
  await tx.integrationSettlementMatch.create({
    data: {
      paymentId: p.paymentId, externalId: p.externalId, midtransOrderId: p.midtransOrderId, midtransTransactionId: p.midtransTransactionId,
      expectedAmount: BigInt(p.grossAmount), paidAt: p.paidAt,
    },
  });
}

interface WebMeta { paidAt?: unknown; grossAmount?: unknown; midtrans?: { orderId?: unknown; transactionId?: unknown } }

/**
 * Buat baris pencocokan untuk pembayaran web yang BELUM punya (dicatat sebelum fitur ini ada, atau tertinggal). Aman diulang (hanya menambah yang belum ada; tidak mengubah
 * baris yang ada) dan hanya membaca `payments`. Pembayaran yang `externalMeta`-nya tidak lengkap dilewati dan dilaporkan di `skipped` (tidak pernah ada pada data hasil jalur POST).
 * Dipanggil otomatis oleh impor; Administrator dapat menjalankannya sendiri lewat `npm run db:settlement-backfill`.
 */
export async function backfillSettlementMatches(db: Pick<Tx, "payment" | "integrationSettlementMatch">): Promise<{ created: number; skipped: string[] }> {
  const missing = await db.payment.findMany({
    where: { externalSource: WEB_PAYMENT_SOURCE, entryType: "PAYMENT", settlementMatch: null },
    select: { id: true, externalRef: true, externalMeta: true }, orderBy: { createdAt: "asc" },
  });
  const data: Prisma.IntegrationSettlementMatchCreateManyInput[] = [];
  const skipped: string[] = [];
  for (const p of missing) {
    const m = (p.externalMeta ?? null) as WebMeta | null;
    const orderId = m?.midtrans?.orderId, trx = m?.midtrans?.transactionId, gross = m?.grossAmount;
    if (!p.externalRef || typeof orderId !== "string" || typeof trx !== "string" || orderId === "" || trx === "" || typeof gross !== "number" || !Number.isSafeInteger(gross) || gross < 0) { skipped.push(p.id); continue; }
    const paid = typeof m?.paidAt === "string" ? new Date(m.paidAt) : null;
    data.push({ paymentId: p.id, externalId: p.externalRef, midtransOrderId: orderId, midtransTransactionId: trx, expectedAmount: BigInt(gross), paidAt: paid && !Number.isNaN(paid.getTime()) ? paid : null });
  }
  const r = data.length > 0 ? await db.integrationSettlementMatch.createMany({ data, skipDuplicates: true }) : { count: 0 };
  return { created: r.count, skipped };
}

export interface SettlementState {
  status: SettlementMatchStatus;
  reasonCode: SettlementReasonCode | null;
  reasonDetail: string | null;
  matchedAt: string | null;
  settlementDate: string | null;
  /** Berkas impor yang menetapkan keadaan sekarang (null selama BELUM_DICOCOKKAN) — bagian dari aturan "sudah ditinjau" (R7-E8). */
  batchId: string | null;
}
/** Status pencocokan untuk sekumpulan pembayaran (kunci = paymentId). Pembayaran web tanpa baris dianggap BELUM_DICOCOKKAN oleh pemanggil. Tanpa pemeriksaan izin (dipakai mesin pemeriksaan pembayaran). */
export async function loadSettlementStates(db: Pick<Tx, "integrationSettlementMatch">, paymentIds: string[]): Promise<Map<string, SettlementState>> {
  if (paymentIds.length === 0) return new Map();
  const rows = await db.integrationSettlementMatch.findMany({ where: { paymentId: { in: paymentIds } } });
  return new Map(rows.map((r) => [r.paymentId, {
    status: r.status, reasonCode: isSettlementReason(r.reasonCode) ? r.reasonCode : null, reasonDetail: r.reasonDetail,
    matchedAt: r.matchedAt?.toISOString() ?? null, settlementDate: r.settlementDate ? dateToIso(r.settlementDate) : null, batchId: r.batchId,
  }]));
}

// ───────────────────────────── Masukan ─────────────────────────────

export const settlementImportSchema = z.object({
  fileName: z.string({ error: "Nama berkas wajib diisi" }).trim().min(1, "Nama berkas wajib diisi").max(200, "Nama berkas maksimal 200 karakter"),
  text: z.string({ error: "Isi berkas wajib diisi" }).min(1, "Berkas kosong").max(SETTLEMENT_MAX_CHARS, `Berkas terlalu besar (maksimal ${SETTLEMENT_MAX_CHARS / 1000} ribu karakter)`),
});

const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" || v === null ? undefined : v), schema.optional());
export const settlementMatchListSchema = z.object({
  status: optional(z.enum(["BELUM_DICOCOKKAN", "COCOK", "SELISIH"], { error: "Status harus BELUM_DICOCOKKAN, COCOK, atau SELISIH" })),
  /** Hanya yang BELUM_DICOCOKKAN dan umurnya lebih dari sekian hari (sejak tanggal bayar WIB). */
  staleOnly: optional(z.union([z.boolean(), z.enum(["1", "true"]).transform(() => true)])),
  /** Tinjauan (R7-E8): `belum` = SELISIH/BELUM_DICOCOKKAN yang belum ditinjau (atau tinjauannya sudah tidak berlaku); `sudah` = yang catatan terbarunya masih menutup keadaan sekarang. */
  review: optional(z.enum(["belum", "sudah"], { error: "Tinjauan harus belum atau sudah" })),
  q: optional(z.string().trim().max(100, "Kata kunci maksimal 100 karakter")),
  page: optional(z.coerce.number({ error: "Halaman harus berupa angka" }).int().min(1)),
  pageSize: optional(z.coerce.number({ error: "Ukuran halaman harus berupa angka" }).int().min(1).max(100)),
});
export const settlementBatchListSchema = z.object({
  page: optional(z.coerce.number({ error: "Halaman harus berupa angka" }).int().min(1)),
  pageSize: optional(z.coerce.number({ error: "Ukuran halaman harus berupa angka" }).int().min(1).max(100)),
});
export const settlementBatchDetailSchema = z.object({
  outcome: optional(z.enum(["COCOK", "SELISIH", "SUDAH_COCOK", "TAK_DIKENAL", "DUPLIKAT", "AMBIGU"], { error: "Hasil baris tidak dikenal" })),
  page: optional(z.coerce.number({ error: "Halaman harus berupa angka" }).int().min(1)),
  pageSize: optional(z.coerce.number({ error: "Ukuran halaman harus berupa angka" }).int().min(1).max(500)),
});

// ───────────────────────────── Rencana pencocokan (baca saja) ─────────────────────────────

type MatchRecord = Prisma.IntegrationSettlementMatchGetPayload<{ include: { payment: { select: { amount: true; invoice: { select: { number: true; customerNameSnapshot: true } } } } } }>;

export interface RowPlan {
  row: SettlementCsvRow;
  outcome: SettlementRowOutcome;
  matchId: string | null;
  detail: string | null;
}
export type PaymentChange = "NEW_COCOK" | "NEW_SELISIH" | "CHANGED_TO_COCOK" | "CHANGED_TO_SELISIH" | "UPDATED_SELISIH" | "UNCHANGED";
export interface PaymentPlan { match: MatchRecord; decision: PaymentDecision; change: PaymentChange }
export interface ImportPlan {
  rows: RowPlan[];
  payments: PaymentPlan[];
  counts: { matched: number; mismatch: number; changed: number; unknown: number; alreadyMatched: number; duplicate: number; ambiguous: number };
}

const matchInclude = { payment: { select: { amount: true, invoice: { select: { number: true, customerNameSnapshot: true } } } } } as const;

/**
 * Baris yang SUDAH TERSIMPAN untuk pembayaran-pembayaran ini (semua batch, urutan impor), dikembalikan ke bentuk baris laporan agar dinilai ulang bersama baris berkas baru (R7-E1).
 * Hanya baris yang dikaitkan ke pembayaran (`matchId`; hasil COCOK/SELISIH/SUDAH_COCOK) — baris TAK_DIKENAL/AMBIGU/DUPLIKAT bukan bukti untuk pembayaran mana pun. Teks yang disimpan
 * dalam bentuk aman-rumus dikembalikan ke aslinya (`restoreFormula`); "berkas punya kolom status" dibaca dari `mapping` berkas impornya (R7-E5).
 * PERAN KOLOM TANGGAL (R7-F1, T2-1) diturunkan dari judul kolom tanggal di `mapping.date` batch asal baris (`classifyDateHeader`, fungsi yang sama dengan parser): batch lama yang `mapping`-nya
 * tidak memuat judul tanggal (atau judulnya generik/asing) menjadi peran TAK DIKENAL — tidak dapat menggantikan baris lengket dan tidak dapat digantikan (gagal-aman).
 */
async function loadSettlementHistory(db: Pick<Tx, "integrationSettlementRow">, matchIds: string[]): Promise<Map<string, EvidenceRow[]>> {
  const out = new Map<string, EvidenceRow[]>();
  if (matchIds.length === 0) return out;
  const stored = await db.integrationSettlementRow.findMany({
    where: { matchId: { in: matchIds } },
    include: { batch: { select: { fileName: true, mapping: true } } },
    orderBy: [{ batch: { importedAt: "asc" } }, { batchId: "asc" }, { rowNo: "asc" }],
  });
  for (const r of stored) {
    const mapping = (r.batch.mapping ?? {}) as Record<string, unknown>;
    const row: SettlementCsvRow = {
      rowNo: r.rowNo, orderId: restoreFormula(r.midtransOrderId), transactionId: r.midtransTransactionId === null ? null : restoreFormula(r.midtransTransactionId), grossAmount: Number(r.grossAmount),
      statusText: r.statusText, paymentType: r.paymentType, fraudStatusText: r.fraudStatusText, settlementDate: r.settlementDate ? dateToIso(r.settlementDate) : null, statusColumn: mapping.status !== undefined,
      dateRole: classifyDateHeader(typeof mapping.date === "string" ? mapping.date : null),
    };
    out.set(r.matchId!, [...(out.get(r.matchId!) ?? []), { row, fileName: r.batch.fileName }]);
  }
  return out;
}

/** Rencana pencocokan: membaca saja (tidak menulis). Dipakai pratinjau dan impor (impor menghitungnya ulang DI DALAM transaksi, di bawah kunci). */
export async function planSettlementImport(db: Pick<Tx, "integrationSettlementMatch" | "integrationSettlementRow">, rows: SettlementCsvRow[]): Promise<ImportPlan> {
  const orderIds = [...new Set(rows.map((r) => r.orderId))];
  const found = orderIds.length === 0 ? [] : await db.integrationSettlementMatch.findMany({ where: { midtransOrderId: { in: orderIds } }, include: matchInclude });
  const byOrder = new Map<string, MatchRecord[]>();
  for (const m of found) byOrder.set(m.midtransOrderId, [...(byOrder.get(m.midtransOrderId) ?? []), m]);

  const plans = new Map<number, RowPlan>();
  const perPayment = new Map<string, { match: MatchRecord; rows: SettlementCsvRow[] }>();
  const firstSeen = new Map<string, number>();
  for (const row of rows) {
    // Kembar di dalam satu berkas = isi sama DAN tanggal sama — kunci yang sama dengan bukti antar-berkas (`decidePaymentWithHistory`). Isi sama dengan tanggal berbeda adalah dua bukti
    // (yang kedua lebih baru), jadi tidak dibuang: kalau dibuang, baris refund 15 Jan yang kembar dengan refund 10 Jan lenyap dan satu baris settlement 12 Jan dapat membalik refund —
    // hasil bergantung pada apakah baris-baris itu datang dalam SATU berkas atau beberapa (R7-E1, tinjauan adversarial tahap 2).
    const key = `${duplicateKey(row)}\u0002${row.settlementDate ?? ""}`;
    const first = firstSeen.get(key);
    if (first !== undefined) { plans.set(row.rowNo, { row, outcome: "DUPLIKAT", matchId: null, detail: `Baris kembar dari baris ${first}; tidak dihitung dua kali` }); continue; }
    firstSeen.set(key, row.rowNo);
    const candidates = byOrder.get(row.orderId) ?? [];
    if (candidates.length === 0) { plans.set(row.rowNo, { row, outcome: "TAK_DIKENAL", matchId: null, detail: "Order ID tidak ditemukan pada pembayaran web mana pun di FMS (informasi: mungkin pesanan lain/manual, atau pembayaran web belum sampai ke FMS)" }); continue; }
    const chosen = candidates.length === 1 ? candidates[0]! : (() => { const t = candidates.filter((c) => c.midtransTransactionId === row.transactionId); return t.length === 1 ? t[0]! : null; })();
    if (!chosen) { plans.set(row.rowNo, { row, outcome: "AMBIGU", matchId: null, detail: `Order ID cocok dengan ${candidates.length} pembayaran web dan ID transaksi tidak membedakannya; tidak dicocokkan — periksa data pembayaran` }); continue; }
    const entry = perPayment.get(chosen.id) ?? { match: chosen, rows: [] };
    entry.rows.push(row);
    perPayment.set(chosen.id, entry);
  }

  const payments: PaymentPlan[] = [];
  const history = await loadSettlementHistory(db, [...perPayment.values()].map((e) => e.match.id));
  for (const { match, rows: pr } of perPayment.values()) {
    const decision = decidePaymentWithHistory({
      midtransOrderId: match.midtransOrderId, midtransTransactionId: match.midtransTransactionId, expectedAmount: Number(match.expectedAmount), programAmount: Number(match.payment.amount),
    }, pr, history.get(match.id) ?? []);
    const prev = match.status;
    let change: PaymentChange;
    if (decision.status === "COCOK") change = prev === "COCOK" ? "UNCHANGED" : prev === "BELUM_DICOCOKKAN" ? "NEW_COCOK" : "CHANGED_TO_COCOK";
    else if (prev === "BELUM_DICOCOKKAN") change = "NEW_SELISIH";
    else if (prev === "COCOK") change = "CHANGED_TO_SELISIH";
    // R7-F3 (T2-3): SELISIH → SELISIH hanya "tidak berubah" bila kode alasan, nominal laporan, DAN isi baris dasar sama; selain itu ditulis ulang (batch baru) sehingga tinjauan lama gugur.
    else change = isSameSelisihState({ reasonCode: match.reasonCode, reasonDetail: match.reasonDetail, reportAmount: match.reportAmount === null ? null : Number(match.reportAmount) }, decision) ? "UNCHANGED" : "UPDATED_SELISIH";
    payments.push({ match, decision, change });
    for (const { row, verdict } of decision.verdicts) {
      const outcome: SettlementRowOutcome = verdict.ok ? (prev === "COCOK" ? "SUDAH_COCOK" : "COCOK") : "SELISIH";
      const detail = verdict.ok
        ? (decision.status === "SELISIH" ? `Baris ini sesuai, tetapi pembayaran berstatus SELISIH karena ${decision.detail}` : null)
        : `${SETTLEMENT_REASONS[verdict.reason!].label}: ${verdict.detail}`;
      plans.set(row.rowNo, { row, outcome, matchId: match.id, detail });
    }
  }
  const ordered = rows.map((r) => plans.get(r.rowNo)!);
  const countOf = (o: SettlementRowOutcome) => ordered.filter((p) => p.outcome === o).length;
  return {
    rows: ordered, payments,
    counts: {
      matched: payments.filter((p) => p.change === "NEW_COCOK" || p.change === "CHANGED_TO_COCOK").length,
      mismatch: payments.filter((p) => p.decision.status === "SELISIH").length,
      changed: payments.filter((p) => p.change === "CHANGED_TO_COCOK" || p.change === "CHANGED_TO_SELISIH").length,
      unknown: countOf("TAK_DIKENAL"), alreadyMatched: countOf("SUDAH_COCOK"), duplicate: countOf("DUPLIKAT"), ambiguous: countOf("AMBIGU"),
    },
  };
}

// ───────────────────────────── DTO ─────────────────────────────

export interface SettlementIssueDto { row: number; severity: "ERROR" | "WARNING"; message: string }
export interface SettlementPaymentChangeDto {
  paymentId: string; invoiceNumber: string | null; customerName: string; externalId: string; midtransOrderId: string; expectedAmount: number;
  from: SettlementMatchStatus; to: "COCOK" | "SELISIH"; change: PaymentChange; reason: SettlementReasonCode | null; reasonLabel: string | null; detail: string | null;
}
export interface SettlementRowDto {
  rowNo: number; midtransOrderId: string; midtransTransactionId: string | null; grossAmount: number; statusText: string | null; paymentType: string | null; fraudStatusText: string | null;
  settlementDate: string | null; outcome: SettlementRowOutcome; detail: string | null; paymentId: string | null; invoiceNumber: string | null;
}
export interface SettlementBatchDto {
  id: string; fileName: string; fileSha256: string; importedAt: string; importedByName: string;
  counts: { rows: number; errors: number; matched: number; mismatch: number; changed: number; unknown: number; alreadyMatched: number; duplicate: number; ambiguous: number };
  /** Peran kolom → judul kolom di berkas (yang terdeteksi). */
  mapping: Record<string, string>;
  issues: SettlementIssueDto[];
}
export interface SettlementPreviewDto {
  fileName: string; fileSha256: string;
  /** Berkas yang sama persis sudah pernah diimpor: impor akan ditolak. */
  alreadyImported: { batchId: string; importedAt: string; importedByName: string } | null;
  delimiter: string; headerRowNo: number; mapping: Record<string, string>; issues: SettlementIssueDto[];
  counts: SettlementBatchDto["counts"];
  changes: SettlementPaymentChangeDto[];
  rows: SettlementRowDto[];
  rowsTruncated: boolean;
}
export interface SettlementImportResultDto extends Omit<SettlementPreviewDto, "alreadyImported"> { batch: SettlementBatchDto }

const mappingDto = (p: SettlementCsvOk): Record<string, string> => Object.fromEntries(Object.entries(p.mapping).map(([role, m]) => [role, m!.header]));
const issuesDto = (issues: SettlementCsvIssue[]): SettlementIssueDto[] => issues.map((i) => ({ row: i.row, severity: i.severity, message: i.message }));

function planCountsDto(p: SettlementCsvOk, plan: ImportPlan): SettlementBatchDto["counts"] {
  return { rows: p.rows.length, errors: p.errorCount, matched: plan.counts.matched, mismatch: plan.counts.mismatch, changed: plan.counts.changed, unknown: plan.counts.unknown, alreadyMatched: plan.counts.alreadyMatched, duplicate: plan.counts.duplicate, ambiguous: plan.counts.ambiguous };
}
const changesDto = (plan: ImportPlan): SettlementPaymentChangeDto[] =>
  plan.payments.filter((p) => p.change !== "UNCHANGED").map((p) => ({
    paymentId: p.match.paymentId, invoiceNumber: p.match.payment.invoice.number, customerName: p.match.payment.invoice.customerNameSnapshot, externalId: p.match.externalId,
    midtransOrderId: p.match.midtransOrderId, expectedAmount: Number(p.match.expectedAmount), from: p.match.status, to: p.decision.status, change: p.change,
    reason: p.decision.reason, reasonLabel: p.decision.reason ? SETTLEMENT_REASONS[p.decision.reason].label : null, detail: p.decision.detail,
  }));
const rowsDto = (plan: ImportPlan, invoiceOf: Map<string, { paymentId: string; number: string | null }>, limit = PREVIEW_ROW_LIMIT): SettlementRowDto[] =>
  plan.rows.slice(0, limit).map((p) => ({
    rowNo: p.row.rowNo, midtransOrderId: neutralizeFormula(p.row.orderId), midtransTransactionId: p.row.transactionId === null ? null : neutralizeFormula(p.row.transactionId), grossAmount: p.row.grossAmount,
    statusText: p.row.statusText === null ? null : neutralizeFormula(p.row.statusText), paymentType: p.row.paymentType === null ? null : neutralizeFormula(p.row.paymentType),
    fraudStatusText: p.row.fraudStatusText === null ? null : neutralizeFormula(p.row.fraudStatusText), settlementDate: p.row.settlementDate, outcome: p.outcome, detail: p.detail,
    paymentId: p.matchId ? invoiceOf.get(p.matchId)?.paymentId ?? null : null, invoiceNumber: p.matchId ? invoiceOf.get(p.matchId)?.number ?? null : null,
  }));
const invoiceIndex = (plan: ImportPlan) => new Map(plan.payments.map((p) => [p.match.id, { paymentId: p.match.paymentId, number: p.match.payment.invoice.number }]));

// ───────────────────────────── Parse + hash ─────────────────────────────

function parseOrThrow(raw: unknown): { fileName: string; sha: string; parsed: SettlementCsvOk } {
  const input = parseInput(settlementImportSchema, raw);
  const parsed = parseSettlementCsv(input.text);
  if (!parsed.ok) {
    throw new AppError("VALIDATION", parsed.message, { text: parsed.message }, { reason: parsed.reason === "NO_HEADER" ? "HEADER_NOT_RECOGNIZED" : parsed.reason, ...(parsed.headers ? { headers: parsed.headers } : {}) });
  }
  if (parsed.rows.length === 0) {
    const first = parsed.issues.find((i) => i.severity === "ERROR");
    const message = `Tidak ada baris yang dapat diproses (${parsed.errorCount} baris ditolak${first ? `; contoh baris ${first.row}: ${first.message}` : ""}). Berkas tidak diimpor.`;
    throw new AppError("VALIDATION", message, { text: message }, { reason: "NO_VALID_ROWS", issues: issuesDto(parsed.issues.slice(0, 20)) });
  }
  const sha = createHash("sha256").update(canonicalizeCsvText(input.text), "utf8").digest("hex");
  return { fileName: neutralizeFormula(cleanText(input.fileName)) || "berkas.csv", sha, parsed };
}

const alreadyImportedOf = async (db: Pick<Tx, "integrationSettlementBatch">, sha: string) => {
  const b = await db.integrationSettlementBatch.findUnique({ where: { fileSha256: sha }, include: { importedBy: { select: { name: true } } } });
  return b ? { batchId: b.id, importedAt: b.importedAt.toISOString(), importedByName: b.importedBy.name, fileName: b.fileName } : null;
};

// ───────────────────────────── Pratinjau & impor ─────────────────────────────

/** Penanda internal: pratinjau berjalan dalam transaksi yang SELALU dibatalkan (tidak ada yang tersimpan). */
class PreviewRollback extends Error {}

/** Pratinjau: apa yang AKAN terjadi bila berkas ini diimpor (tidak menulis apa pun). */
export async function previewSettlementImport(actor: Actor, raw: unknown): Promise<SettlementPreviewDto> {
  assertCan(actor, SETTLEMENT_PERMISSION);
  const { fileName, sha, parsed } = parseOrThrow(raw);
  const existing = await alreadyImportedOf(prisma, sha);
  // Baris pencocokan yang belum ada (pembayaran lama) ikut dihitung seolah sudah dibuat: pratinjau dijalankan dalam transaksi yang selalu di-rollback.
  let dto: SettlementPreviewDto | null = null;
  try {
    await prisma.$transaction(async (tx) => {
      await backfillSettlementMatches(tx);
      const plan = await planSettlementImport(tx, parsed.rows);
      dto = {
        fileName, fileSha256: sha, alreadyImported: existing ? { batchId: existing.batchId, importedAt: existing.importedAt, importedByName: existing.importedByName } : null,
        delimiter: parsed.delimiter, headerRowNo: parsed.headerRowNo, mapping: mappingDto(parsed), issues: issuesDto(parsed.issues), counts: planCountsDto(parsed, plan),
        changes: changesDto(plan), rows: rowsDto(plan, invoiceIndex(plan)), rowsTruncated: plan.rows.length > PREVIEW_ROW_LIMIT,
      };
      throw new PreviewRollback();
    }, TX_OPTIONS);
  } catch (e) {
    if (!(e instanceof PreviewRollback)) throw e;
  }
  return dto!;
}

/**
 * Impor berkas settlement: parse → (di bawah kunci penasihat) tolak berkas kembar → baris pencocokan yang belum ada dibuat → rencana → tulis berkas, baris, status, dan audit.
 * Atomik: galat di mana pun membatalkan seluruhnya (berkas tidak tercatat, sehingga dapat diimpor ulang setelah diperbaiki).
 */
export async function importSettlementCsv(actor: Actor, raw: unknown): Promise<SettlementImportResultDto> {
  assertCan(actor, SETTLEMENT_PERMISSION);
  const { fileName, sha, parsed } = parseOrThrow(raw);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('integration-settlement-import', 0))`;
    const dup = await alreadyImportedOf(tx, sha);
    if (dup) {
      throw new AppError(
        "CONFLICT",
        `Berkas ini sudah pernah diimpor (${dup.fileName}, ${dup.importedAt.slice(0, 16).replace("T", " ")} UTC oleh ${dup.importedByName}); isinya sama persis, jadi tidak diproses lagi dan tidak ada yang berubah. Untuk pembayaran yang baru sampai ke FMS sesudahnya, impor laporan yang lebih baru (berkas dengan isi berbeda).`,
        undefined, { reason: "FILE_ALREADY_IMPORTED", batchId: dup.batchId, importedAt: dup.importedAt, importedByName: dup.importedByName },
      );
    }
    await backfillSettlementMatches(tx);
    const plan = await planSettlementImport(tx, parsed.rows);
    const counts = planCountsDto(parsed, plan);
    const now = new Date();
    const batch = await tx.integrationSettlementBatch.create({
      data: {
        fileName, fileSha256: sha, rowCount: counts.rows, errorCount: counts.errors, matchedCount: counts.matched, mismatchCount: counts.mismatch, changedCount: counts.changed,
        unknownCount: counts.unknown, alreadyMatchedCount: counts.alreadyMatched, duplicateCount: counts.duplicate, ambiguousCount: counts.ambiguous,
        mapping: mappingDto(parsed), errors: issuesDto(parsed.issues) as unknown as Prisma.InputJsonValue, importedById: actor.userId,
      },
    });
    // Baris laporan beserta hasilnya (jejak bukti; teks dari berkas disimpan dalam bentuk aman-rumus).
    await tx.integrationSettlementRow.createMany({
      data: plan.rows.map((p): Prisma.IntegrationSettlementRowCreateManyInput => ({
        batchId: batch.id, rowNo: p.row.rowNo, midtransOrderId: neutralizeFormula(p.row.orderId), midtransTransactionId: p.row.transactionId === null ? null : neutralizeFormula(p.row.transactionId),
        grossAmount: BigInt(p.row.grossAmount), statusText: p.row.statusText === null ? null : neutralizeFormula(p.row.statusText),
        paymentType: p.row.paymentType === null ? null : neutralizeFormula(p.row.paymentType), fraudStatusText: p.row.fraudStatusText === null ? null : neutralizeFormula(p.row.fraudStatusText),
        settlementDate: p.row.settlementDate ? isoToDate(p.row.settlementDate) : null, outcome: p.outcome, matchId: p.matchId, detail: p.detail,
      })),
    });
    // Status pembayaran (hanya yang berubah) + audit.
    for (const p of plan.payments) {
      if (p.change === "UNCHANGED") continue;
      const d = p.decision;
      const data: Prisma.IntegrationSettlementMatchUncheckedUpdateManyInput = d.status === "COCOK"
        ? { status: "COCOK", matchedAt: now, batchId: batch.id, reasonCode: null, reasonDetail: null, reportAmount: BigInt(d.basis.grossAmount), settlementDate: d.basis.settlementDate ? isoToDate(d.basis.settlementDate) : null }
        : { status: "SELISIH", matchedAt: null, batchId: batch.id, reasonCode: d.reason, reasonDetail: (d.detail ?? "").slice(0, SETTLEMENT_REASON_DETAIL_MAX), reportAmount: BigInt(d.basis.grossAmount), settlementDate: d.basis.settlementDate ? isoToDate(d.basis.settlementDate) : null };
      // Compare-and-set pada status yang dibaca: kunci penasihat sudah menyerialkan impor; ini pagar terakhir bila ada penulis lain.
      const r = await tx.integrationSettlementMatch.updateMany({ where: { id: p.match.id, status: p.match.status }, data });
      if (r.count !== 1) throw new AppError("CONFLICT", "Status pencocokan berubah oleh proses lain selama impor. Impor dibatalkan; ulangi.", undefined, { reason: "SETTLEMENT_CONCURRENT_CHANGE" });
      const isChange = p.change === "CHANGED_TO_COCOK" || p.change === "CHANGED_TO_SELISIH";
      await writeAudit(tx, actor, {
        action: isChange ? "integration.settlement.status-changed" : d.status === "COCOK" ? "integration.settlement.matched" : "integration.settlement.mismatch",
        entityType: "Payment", entityId: p.match.paymentId,
        summary: `${isChange ? "Status settlement DIBALIK" : "Pembayaran web"} ${p.match.externalId}: ${p.match.status} → ${d.status}${d.reason ? ` (${SETTLEMENT_REASONS[d.reason].label})` : ""} — berkas ${fileName}`,
        before: { status: p.match.status, reasonCode: p.match.reasonCode, batchId: p.match.batchId },
        after: {
          status: d.status, reasonCode: d.reason, reasonDetail: d.detail, batchId: batch.id, batchFile: fileName, midtransOrderId: p.match.midtransOrderId, midtransTransactionId: p.match.midtransTransactionId,
          expectedAmount: Number(p.match.expectedAmount), reportAmount: d.basis.grossAmount, settlementDate: d.basis.settlementDate, rowNo: d.basis.rowNo, basisFile: d.basisFile,
        },
      });
    }
    await writeAudit(tx, actor, {
      action: "integration.settlement.import", entityType: "IntegrationSettlementBatch", entityId: batch.id,
      summary: `Impor laporan settlement Midtrans ${fileName}: ${counts.rows} baris, ${counts.matched} baru cocok, ${counts.mismatch} selisih, ${counts.unknown} tak dikenal${counts.changed > 0 ? `, ${counts.changed} status dibalik` : ""}`,
      after: { fileName, fileSha256: sha, ...counts, mapping: mappingDto(parsed) },
    });
    const dto: SettlementBatchDto = {
      id: batch.id, fileName, fileSha256: sha, importedAt: batch.importedAt.toISOString(), importedByName: actor.name, counts, mapping: mappingDto(parsed), issues: issuesDto(parsed.issues),
    };
    return {
      batch: dto, fileName, fileSha256: sha, delimiter: parsed.delimiter, headerRowNo: parsed.headerRowNo, mapping: mappingDto(parsed), issues: issuesDto(parsed.issues), counts,
      changes: changesDto(plan), rows: rowsDto(plan, invoiceIndex(plan)), rowsTruncated: plan.rows.length > PREVIEW_ROW_LIMIT,
    };
  }, TX_OPTIONS);
}

// ───────────────────────────── Daftar & detail ─────────────────────────────

const pageOf = (page: number | undefined, size: number | undefined, dflt: number) => ({ page: page ?? 1, pageSize: size ?? dflt });

function batchRowToDto(b: Prisma.IntegrationSettlementBatchGetPayload<{ include: { importedBy: { select: { name: true } } } }>): SettlementBatchDto {
  return {
    id: b.id, fileName: b.fileName, fileSha256: b.fileSha256, importedAt: b.importedAt.toISOString(), importedByName: b.importedBy.name,
    counts: { rows: b.rowCount, errors: b.errorCount, matched: b.matchedCount, mismatch: b.mismatchCount, changed: b.changedCount, unknown: b.unknownCount, alreadyMatched: b.alreadyMatchedCount, duplicate: b.duplicateCount, ambiguous: b.ambiguousCount },
    mapping: (b.mapping ?? {}) as Record<string, string>, issues: (Array.isArray(b.errors) ? b.errors : []) as unknown as SettlementIssueDto[],
  };
}

export async function listSettlementBatches(actor: Actor, raw: unknown = {}): Promise<{ items: SettlementBatchDto[]; page: number; pageSize: number; total: number }> {
  assertCan(actor, SETTLEMENT_PERMISSION);
  const q = parseInput(settlementBatchListSchema, raw ?? {});
  const { page, pageSize } = pageOf(q.page, q.pageSize, 20);
  const [total, rows] = await Promise.all([
    prisma.integrationSettlementBatch.count(),
    prisma.integrationSettlementBatch.findMany({ orderBy: [{ importedAt: "desc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize, include: { importedBy: { select: { name: true } } } }),
  ]);
  return { items: rows.map(batchRowToDto), page, pageSize, total };
}

export async function getSettlementBatch(actor: Actor, idRaw: string, raw: unknown = {}): Promise<{ batch: SettlementBatchDto; rows: SettlementRowDto[]; page: number; pageSize: number; filtered: number }> {
  assertCan(actor, SETTLEMENT_PERMISSION);
  const id = uuid.safeParse(idRaw);
  const q = parseInput(settlementBatchDetailSchema, raw ?? {});
  const { page, pageSize } = pageOf(q.page, q.pageSize, 100);
  const b = id.success ? await prisma.integrationSettlementBatch.findUnique({ where: { id: id.data }, include: { importedBy: { select: { name: true } } } }) : null;
  if (!b) throw new AppError("NOT_FOUND", "Berkas impor settlement tidak ditemukan.");
  const where: Prisma.IntegrationSettlementRowWhereInput = { batchId: b.id, ...(q.outcome ? { outcome: q.outcome } : {}) };
  const [filtered, rows] = await Promise.all([
    prisma.integrationSettlementRow.count({ where }),
    prisma.integrationSettlementRow.findMany({
      where, orderBy: { rowNo: "asc" }, skip: (page - 1) * pageSize, take: pageSize,
      include: { match: { select: { paymentId: true, payment: { select: { invoice: { select: { number: true } } } } } } },
    }),
  ]);
  return {
    batch: batchRowToDto(b), page, pageSize, filtered,
    rows: rows.map((r): SettlementRowDto => ({
      rowNo: r.rowNo, midtransOrderId: r.midtransOrderId, midtransTransactionId: r.midtransTransactionId, grossAmount: Number(r.grossAmount), statusText: r.statusText, paymentType: r.paymentType,
      fraudStatusText: r.fraudStatusText, settlementDate: r.settlementDate ? dateToIso(r.settlementDate) : null, outcome: r.outcome, detail: r.detail,
      paymentId: r.match?.paymentId ?? null, invoiceNumber: r.match?.payment.invoice.number ?? null,
    })),
  };
}

export interface SettlementMatchDto {
  id: string; paymentId: string; invoiceId: string; invoiceNumber: string | null; customerName: string; externalId: string; midtransOrderId: string; midtransTransactionId: string;
  /** Nominal bruto yang di-charge (pembanding laporan) dan nominal program yang tercatat di FMS. */
  expectedAmount: number; amount: number;
  paidAt: string | null; status: SettlementMatchStatus; matchedAt: string | null; settlementDate: string | null; reportAmount: number | null;
  reason: SettlementReasonCode | null; reasonLabel: string | null; reasonDetail: string | null;
  /** Umur sejak tanggal bayar (hari kalender WIB); null bila waktu bayar tidak diketahui. */
  ageDays: number | null; stale: boolean;
  /**
   * CATATAN TINJAUAN (R7-E8, #121). `reviewKey` = keadaan yang dapat ditinjau (BELUM_DICOCOKKAN atau kode alasan selisih; dikirim kembali saat meninjau), null untuk COCOK.
   * `reviewed` = catatan terbaru masih menutup keadaan sekarang (`review` = catatan itu); `reviews` = SEMUA catatan (terbaru di atas, append-only), termasuk yang sudah tidak berlaku.
   */
  reviewKey: SettlementReviewKey | null; reviewable: boolean; reviewed: boolean; review: SettlementReviewDto | null; reviews: SettlementReviewDto[];
}
export interface SettlementMatchSummary {
  total: number; belumDicocokkan: number; cocok: number; selisih: number; belumLebihDari2Hari: number; staleDays: number;
  /** Yang BELUM ditinjau (angka lonceng): selisih, dan belum dicocokkan lebih dari `staleDays` hari. */
  selisihBelumDitinjau: number; belumLebihDari2HariBelumDitinjau: number;
  /** Pembayaran web yang barisnya belum ada (dicatat sebelum fitur ini): dibuatkan oleh impor berikutnya atau `npm run db:settlement-backfill`. Tidak ada pada data baru. */
  missingRows: number;
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** Umur sejak dibayar dalam hari KALENDER menurut zona waktu aplikasi (dibayar 21 Des 23:50 WIB, hari ini 23 Des 00:10 WIB → 2 hari); null bila waktu bayar tidak diketahui. */
const ageInDays = (paidAt: Date | null, tz: string, today: string): number | null => (paidAt ? daysBetween(todayIso(tz, paidAt), today) : null);
/** Terlambat = BELUM dicocokkan dan umurnya LEBIH dari `STALE_UNMATCHED_DAYS` (tepat 2 hari belum terlambat). */
const isStaleAge = (age: number | null): boolean => age !== null && age > STALE_UNMATCHED_DAYS;

export interface SettlementAttention {
  /** Pembayaran web BELUM_DICOCOKKAN yang umurnya lebih dari `staleDays` hari dan BELUM ditinjau (R7-E8). */
  staleUnmatched: number;
  /** Pembayaran web berstatus SELISIH yang BELUM ditinjau (R7-E8, #121): yang sudah diberi catatan tinjauan tidak dihitung selama keadaannya tidak berubah. */
  mismatch: number;
  staleDays: number;
}
/** Satu pembayaran yang LAYAK diperhatikan: SELISIH (berapa pun umurnya) atau BELUM_DICOCOKKAN lebih dari `STALE_UNMATCHED_DAYS` hari — sudah/belum ditinjau ditandai. */
export interface SettlementAttentionRow {
  matchId: string; paymentId: string; status: "BELUM_DICOCOKKAN" | "SELISIH"; reasonCode: string | null; paidAt: Date | null; ageDays: number | null;
  /** BELUM_DICOCOKKAN dan umurnya lebih dari `STALE_UNMATCHED_DAYS`. */
  stale: boolean;
  /** Catatan tinjauan terbaru masih menutup keadaan sekarang (aturan efektif, lib/integration/settlement-review.ts). */
  reviewed: boolean;
  /** `settlementNeedsAttention`: belum ditinjau DAN (SELISIH atau terlambat). Hanya baris inilah yang dihitung lonceng, ringkasan harian, dan butir tutup buku. */
  needsAttention: boolean;
}
/**
 * SATU sumber "pembayaran web yang perlu diperhatikan" untuk lonceng, ringkasan harian, kartu halaman, dan butir peringatan tutup buku (R7-E3 memakai `paidThrough`). Hanya membaca;
 * tanpa pemeriksaan izin (pemanggil memastikan penerimanya pemegang izin `integration:settlement`). `now` untuk uji (umur dihitung pada hari kalender zona waktu aplikasi).
 * `paidThrough` (YYYY-MM-DD, opsional) = hanya yang tanggal bayarnya (WIB) ≤ tanggal itu — mis. akhir bulan yang ditutup; waktu bayar tak diketahui (SELISIH) tetap dihitung (gagal-aman).
 */
export async function loadSettlementAttention(
  db: Pick<Tx, "integrationSettlementMatch" | "integrationSettlementReview"> = prisma, now: Date = new Date(), opts: { paidThrough?: string } = {},
): Promise<SettlementAttentionRow[]> {
  const tz = env().APP_TIMEZONE;
  const today = todayIso(tz, now);
  const matches = await db.integrationSettlementMatch.findMany({
    where: { status: { in: ["BELUM_DICOCOKKAN", "SELISIH"] } }, select: { id: true, paymentId: true, status: true, reasonCode: true, batchId: true, paidAt: true }, // indeks (status, paidAt)
  });
  const candidates = matches.flatMap((m) => {
    const ageDays = ageInDays(m.paidAt, tz, today);
    const stale = isStaleUnmatched({ status: m.status, ageDays }, STALE_UNMATCHED_DAYS);
    if (m.status !== "SELISIH" && !stale) return []; // belum dicocokkan yang masih baru: tidak perlu perhatian (dan tidak perlu mencari catatannya)
    if (opts.paidThrough && m.paidAt && todayIso(tz, m.paidAt) > opts.paidThrough) return [];
    return [{ m, ageDays, stale }];
  });
  const marks = await loadLatestReviewMarks(db, candidates.map((c) => c.m.paymentId));
  return candidates.map(({ m, ageDays, stale }): SettlementAttentionRow => {
    const mark = marks.get(m.paymentId) ?? null;
    return {
      matchId: m.id, paymentId: m.paymentId, status: m.status as "BELUM_DICOCOKKAN" | "SELISIH", reasonCode: m.reasonCode, paidAt: m.paidAt, ageDays, stale,
      reviewed: isSettlementReviewed(m, mark), needsAttention: settlementNeedsAttention(m, mark, { status: m.status, ageDays }, STALE_UNMATCHED_DAYS),
    };
  });
}

/**
 * Hitungan untuk lonceng dan ringkasan harian (#113, #117, #121): dua angka, hanya yang BELUM ditinjau, tanpa pemeriksaan izin (pemanggil — `getNotifications`/`enqueueSettlementDigest` —
 * memastikan penerimanya pemegang izin `integration:settlement`). Hanya membaca. Definisi "perlu perhatian" ada di `loadSettlementAttention` (satu untuk semua pemakai).
 */
export async function countSettlementAttention(
  db: Pick<Tx, "integrationSettlementMatch" | "integrationSettlementReview"> = prisma, now: Date = new Date(), opts: { paidThrough?: string } = {},
): Promise<SettlementAttention> {
  const rows = (await loadSettlementAttention(db, now, opts)).filter((r) => r.needsAttention);
  return { staleUnmatched: rows.filter((r) => r.status === "BELUM_DICOCOKKAN").length, mismatch: rows.filter((r) => r.status === "SELISIH").length, staleDays: STALE_UNMATCHED_DAYS };
}

/** Daftar pembayaran web beserta status pencocokannya (+ ringkasan). Hanya membaca. Tab status menampilkan SEMUANYA — catatan tinjauan hanya diberi tanda (dan dapat disaring). */
export async function listSettlementMatches(actor: Actor, raw: unknown = {}): Promise<{ items: SettlementMatchDto[]; summary: SettlementMatchSummary; page: number; pageSize: number; filtered: number }> {
  assertCan(actor, SETTLEMENT_PERMISSION);
  const q = parseInput(settlementMatchListSchema, raw ?? {});
  const { page, pageSize } = pageOf(q.page, q.pageSize, 30);
  const tz = env().APP_TIMEZONE;
  const today = todayIso(tz);
  const ageOf = (paidAt: Date | null) => ageInDays(paidAt, tz, today);
  const [counts, attention, missingRows] = await Promise.all([
    prisma.integrationSettlementMatch.groupBy({ by: ["status"], _count: { _all: true } }),
    loadSettlementAttention(prisma, new Date()),
    prisma.payment.count({ where: { externalSource: WEB_PAYMENT_SOURCE, entryType: "PAYMENT", settlementMatch: null } }),
  ]);
  const n = (s: SettlementMatchStatus) => counts.find((c) => c.status === s)?._count._all ?? 0;
  const staleRows = attention.filter((a) => a.stale);
  const staleIds = staleRows.map((a) => a.matchId);
  const summary: SettlementMatchSummary = {
    total: n("BELUM_DICOCOKKAN") + n("COCOK") + n("SELISIH"), belumDicocokkan: n("BELUM_DICOCOKKAN"), cocok: n("COCOK"), selisih: n("SELISIH"), belumLebihDari2Hari: staleIds.length, staleDays: STALE_UNMATCHED_DAYS,
    selisihBelumDitinjau: attention.filter((a) => a.status === "SELISIH" && a.needsAttention).length, belumLebihDari2HariBelumDitinjau: staleRows.filter((a) => a.needsAttention).length, missingRows,
  };
  // Saringan tinjauan: yang BELUM ditinjau / SUDAH ditinjau menurut aturan efektif, di antara pembayaran yang dapat ditinjau (SELISIH + BELUM_DICOCOKKAN, berapa pun umurnya).
  let reviewIds: string[] | null = null;
  if (q.review) {
    const reviewable = await prisma.integrationSettlementMatch.findMany({ where: { status: { in: ["BELUM_DICOCOKKAN", "SELISIH"] } }, select: { id: true, paymentId: true, status: true, reasonCode: true, batchId: true } });
    const marks = await loadLatestReviewMarks(prisma, reviewable.map((m) => m.paymentId));
    reviewIds = reviewable.filter((m) => isSettlementReviewed(m, marks.get(m.paymentId) ?? null) === (q.review === "sudah")).map((m) => m.id);
  }
  const where: Prisma.IntegrationSettlementMatchWhereInput = {
    ...(q.staleOnly ? { id: { in: staleIds } } : {}), ...(reviewIds ? { AND: [{ id: { in: reviewIds } }] } : {}), ...(q.status ? { status: q.status } : {}),
    ...(q.q ? { OR: [
      { midtransOrderId: { contains: q.q, mode: "insensitive" } }, { midtransTransactionId: { contains: q.q, mode: "insensitive" } }, { externalId: { contains: q.q, mode: "insensitive" } },
      { payment: { invoice: { OR: [{ number: { contains: q.q } }, { customerNameSnapshot: { contains: q.q, mode: "insensitive" } }] } } },
    ] } : {}),
  };
  const [filtered, rows] = await Promise.all([
    prisma.integrationSettlementMatch.count({ where }),
    prisma.integrationSettlementMatch.findMany({
      where, orderBy: [{ paidAt: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize,
      include: { payment: { select: { amount: true, invoiceId: true, invoice: { select: { number: true, customerNameSnapshot: true } } } } },
    }),
  ]);
  const histories = await loadReviewHistories(prisma, new Map(rows.map((m) => [m.paymentId, m])));
  return {
    summary, page, pageSize, filtered,
    items: rows.map((m): SettlementMatchDto => {
      const age = ageOf(m.paidAt);
      const reason = isSettlementReason(m.reasonCode) ? m.reasonCode : null;
      const reviews = histories.get(m.paymentId) ?? [];
      const review = reviews.find((r) => r.current) ?? null;
      const key = settlementReviewKey(m);
      return {
        id: m.id, paymentId: m.paymentId, invoiceId: m.payment.invoiceId, invoiceNumber: m.payment.invoice.number, customerName: m.payment.invoice.customerNameSnapshot, externalId: m.externalId,
        midtransOrderId: m.midtransOrderId, midtransTransactionId: m.midtransTransactionId, expectedAmount: Number(m.expectedAmount), amount: Number(m.payment.amount),
        paidAt: m.paidAt?.toISOString() ?? null, status: m.status, matchedAt: m.matchedAt?.toISOString() ?? null, settlementDate: m.settlementDate ? dateToIso(m.settlementDate) : null,
        reportAmount: m.reportAmount === null ? null : Number(m.reportAmount), reason, reasonLabel: reason ? SETTLEMENT_REASONS[reason].label : null, reasonDetail: m.reasonDetail,
        ageDays: age, stale: m.status === "BELUM_DICOCOKKAN" && isStaleAge(age),
        reviewKey: key, reviewable: key !== null, reviewed: review !== null, review, reviews,
      };
    }),
  };
}
