import "server-only";
import { z } from "zod";
import { type Tx, transaction } from "../db";
import { AppError, Errors } from "../errors";
import { assertCan, type Actor } from "../actor";
import { parseInput } from "../validate";
import { writeAudit } from "../audit";
import { requiredText, uuid } from "@/lib/validation/common";
import {
  REVIEW_REASON_MAX, REVIEW_REASON_MIN, isSettlementReviewKey, isSettlementReviewed, reviewKeyLabel, settlementReviewKey,
  type ReviewMark, type ReviewableMatch, type SettlementReviewDto, type SettlementReviewKey,
} from "@/lib/integration/settlement-review";

/**
 * ═══════════ CATATAN TINJAUAN SETTLEMENT (R7-E8; keputusan CEO #121, usulan W-5 opsi C) ═══════════
 * Finance Manager / Administrator (izin `integration:settlement`) memberi CATATAN TINJAUAN pada pembayaran web yang SELISIH atau BELUM_DICOCOKKAN: alasan ≥ 5 karakter, pelaku
 * manusia, waktu — di tabel integrasi baru `integration_settlement_reviews` (append-only; `seq` naik per pembayaran). Aturan "sudah ditinjau" yang dipakai lonceng, ringkasan harian, halaman,
 * pemeriksaan pembayaran, dan butir tutup buku ada di `lib/integration/settlement-review.ts` (dihitung dari keadaan pencocokan SEKARANG; tidak pernah di-UPDATE).
 *
 *   • TIDAK mengubah apa pun selain menambah satu baris catatan + satu baris audit: status pencocokan, pembayaran, invoice, dan buku tidak tersentuh. Tidak ada endpoint ubah/hapus.
 *   • Hanya pembayaran web yang SELISIH atau BELUM_DICOCOKKAN; COCOK dan pembayaran non-web ditolak dengan pesan jelas.
 *   • Peninjau menyebut KEADAAN yang ia lihat (`reasonAtReview`); bila impor sudah mengubahnya sejak layar dibuka, ditolak 409 `SETTLEMENT_STATE_CHANGED` (tinjau keadaan yang berlaku).
 *   • Baris pencocokan dikunci (FOR UPDATE) selama catatan ditulis: impor yang mengubah keadaan menunggu, sehingga keadaan yang diperiksa = keadaan yang tersimpan.
 *   • IDEMPOTEN: catatan dengan alasan yang sama persis untuk keadaan yang sudah tertutup tidak menggandakan baris (klik ganda → 200, `created: false`); alasan yang berbeda menambah
 *     catatan baru (`seq` + 1; riwayat append-only, terbaru di atas).
 *   • Pelaku wajib pengguna manusia (pengguna sistem integrasi ditolak; sesi mereka pun tidak pernah sah) — juga dijaga trigger basis data.
 */

const PERMISSION = "integration:settlement" as const;
/** Sama dengan `WEB_SOURCE` di participant-payments.ts (tidak diimpor dari sana: modul itu mengimpor modul settlement). */
const WEB_PAYMENT_SOURCE = "web-utama";

/**
 * Teks alasan tidak boleh memuat NUL atau separuh pasangan surrogate (Postgres/driver menolaknya saat menulis → galat tak terduga 500, bukan 422), dan harus memuat paling sedikit
 * `REVIEW_REASON_MIN` karakter YANG TERLIHAT: karakter format/kontrol (zero-width space, penanda arah, BOM, dst.) tidak dihitung, sehingga lima karakter tak terlihat bukan "alasan".
 * (R7-E8, tinjauan adversarial tahap 2.)
 *
 * R7-F8 (audit tahap 2, T2-9): karakter KOSONG yang bukan format/kontrol Unicode juga tidak dihitung — U+3164 HANGUL FILLER (Lo) dan U+2800 BRAILLE PATTERN BLANK (So) lolos `\p{Cf}\p{Cc}`
 * padahal tidak menggambar apa pun, jadi lima U+3164 berturut-turut dulu diterima sebagai alasan. Daftarnya `Default_Ignorable_Code_Point` (Hangul filler U+115F/U+1160/U+3164/U+FFA0, vokal Khmer bawaan
 * U+17B4/U+17B5, penyambung grafem U+034F, pemilih variasi, penanda tag, ...) + U+2800 (satu-satunya blank yang bukan Default_Ignorable). Huruf Hangul, titik braille berisi, dan spasi biasa
 * tetap dihitung. Pagarnya HANYA di layanan: CHECK basis data (`length(btrim(reason)) >= 5`, migrasi 20261224000300) lebih longgar — CHECK Postgres tidak dapat menyatakan kelas Unicode ini tanpa
 * daftar panjang yang cepat basi, dan satu-satunya penulis tabel ini adalah layanan ini (tanpa jalur lain); tidak ada migrasi baru.
 */
const BAD_REASON_CHARS = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const INVISIBLE_CHARS = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}\u2800]/gu;
export const settlementReviewSchema = z.object({
  reason: requiredText(REVIEW_REASON_MIN, REVIEW_REASON_MAX, "Alasan tinjauan")
    .refine((v) => !BAD_REASON_CHARS.test(v), "Alasan tinjauan memuat karakter tidak valid")
    .refine((v) => [...v.replace(INVISIBLE_CHARS, "")].length >= REVIEW_REASON_MIN, `Alasan tinjauan wajib diisi (minimal ${REVIEW_REASON_MIN} karakter yang terlihat)`),
  /** Keadaan pencocokan yang dilihat peninjau: BELUM_DICOCOKKAN atau kode alasan selisih (DTO daftar: `reviewKey`). */
  reasonAtReview: z.string({ error: "Keadaan pencocokan yang ditinjau wajib disebutkan" }).refine(isSettlementReviewKey, "Keadaan pencocokan yang ditinjau tidak dikenal"),
});

export interface SettlementReviewResultDto { review: SettlementReviewDto; created: boolean }

type ReviewRow = { id: string; paymentId: string; seq: number; reason: string; reasonAtReview: string; batchIdAtReview: string | null; reviewedById: string; createdAt: Date; reviewedBy: { name: string } };

const toDto = (r: ReviewRow, current: boolean): SettlementReviewDto => ({
  id: r.id, paymentId: r.paymentId, seq: r.seq, reason: r.reason, reasonAtReview: r.reasonAtReview, reasonAtReviewLabel: reviewKeyLabel(r.reasonAtReview),
  reviewedById: r.reviewedById, reviewedByName: r.reviewedBy.name, reviewedAt: r.createdAt.toISOString(), current,
});

/**
 * Catatan TERBARU (seq terbesar) per pembayaran, hanya penandanya — dasar aturan efektif. Tanpa pemeriksaan izin (dipakai lonceng, ringkasan harian, dan pemeriksaan pembayaran;
 * pemanggil memastikan penerimanya pemegang izin). Pembayaran tanpa catatan tidak ada di hasil.
 */
export async function loadLatestReviewMarks(db: Pick<Tx, "integrationSettlementReview">, paymentIds: string[]): Promise<Map<string, ReviewMark>> {
  const out = new Map<string, ReviewMark>();
  if (paymentIds.length === 0) return out;
  const rows = await db.integrationSettlementReview.findMany({
    where: { paymentId: { in: paymentIds } }, select: { paymentId: true, reasonAtReview: true, batchIdAtReview: true }, orderBy: [{ paymentId: "asc" }, { seq: "desc" }],
  });
  for (const r of rows) if (!out.has(r.paymentId)) out.set(r.paymentId, { reasonAtReview: r.reasonAtReview, batchIdAtReview: r.batchIdAtReview }); // yang pertama per pembayaran = seq terbesar
  return out;
}

/**
 * SEMUA catatan tinjauan per pembayaran (terbaru di atas) beserta nama peninjau, untuk daftar/riwayat. `current` ditandai pada catatan terbaru bila ia masih menutup keadaan
 * `matches` (kunci = paymentId). Tanpa pemeriksaan izin (pemanggil: layar yang sudah memeriksa `integration:settlement`, dan mesin pemeriksaan pembayaran).
 */
export async function loadReviewHistories(db: Pick<Tx, "integrationSettlementReview">, matches: Map<string, ReviewableMatch>): Promise<Map<string, SettlementReviewDto[]>> {
  const out = new Map<string, SettlementReviewDto[]>();
  if (matches.size === 0) return out;
  const rows = await db.integrationSettlementReview.findMany({
    where: { paymentId: { in: [...matches.keys()] } }, orderBy: [{ paymentId: "asc" }, { seq: "desc" }], include: { reviewedBy: { select: { name: true } } },
  });
  for (const r of rows) {
    const list = out.get(r.paymentId) ?? [];
    const m = matches.get(r.paymentId)!;
    list.push(toDto(r, list.length === 0 && isSettlementReviewed(m, { reasonAtReview: r.reasonAtReview, batchIdAtReview: r.batchIdAtReview })));
    out.set(r.paymentId, list);
  }
  return out;
}

interface LockedMatch { id: string; status: ReviewableMatch["status"]; reasonCode: string | null; batchId: string | null; externalId: string; midtransOrderId: string }

const notReviewable = (message: string, reason: string) => new AppError("VALIDATION", message, undefined, { reason });

/**
 * Beri catatan tinjauan pada pembayaran web (`paymentIdRaw`). Lihat kepala berkas untuk aturannya. Mengembalikan catatan yang berlaku; `created: false` bila permintaan identik
 * dengan catatan terbaru yang masih berlaku (tidak ada baris dan audit baru).
 */
export async function reviewSettlementMatch(actor: Actor, paymentIdRaw: string, raw: unknown): Promise<SettlementReviewResultDto> {
  assertCan(actor, PERMISSION);
  const { id: paymentId } = parseInput(z.object({ id: uuid }), { id: paymentIdRaw });
  const input = parseInput(settlementReviewSchema, raw);
  return transaction(async (tx) => {
    const me = await tx.user.findUnique({ where: { id: actor.userId }, select: { isSystem: true } });
    if (!me || me.isSystem) throw Errors.forbidden("Tinjauan settlement adalah keputusan manusia; pengguna sistem integrasi tidak dapat meninjau.");

    const rows = await tx.$queryRaw<LockedMatch[]>`
      SELECT "id", "status"::text AS "status", "reasonCode", "batchId", "externalId", "midtransOrderId"
        FROM "integration_settlement_matches" WHERE "paymentId" = ${paymentId}::uuid FOR UPDATE`;
    const m = rows[0];
    if (!m) {
      const pay = await tx.payment.findUnique({ where: { id: paymentId }, select: { externalSource: true } });
      if (!pay) throw Errors.notFound("Pembayaran");
      if (pay.externalSource !== WEB_PAYMENT_SOURCE) {
        throw notReviewable("Bukan pembayaran asal web: hanya pembayaran web yang dicocokkan dengan laporan settlement Midtrans, jadi hanya itu yang dapat ditinjau.", "NOT_WEB_PAYMENT");
      }
      throw notReviewable("Pembayaran web ini belum punya baris pencocokan settlement (dicatat sebelum fitur pencocokan ada). Impor laporan settlement atau jalankan npm run db:settlement-backfill, lalu tinjau lagi.", "NO_MATCH_ROW");
    }
    const key: SettlementReviewKey | null = settlementReviewKey(m);
    if (m.status === "COCOK") {
      throw Errors.conflict("Pembayaran ini sudah COCOK dengan laporan settlement Midtrans: tidak ada yang perlu ditinjau. Muat ulang daftar untuk melihat keadaan terbaru.", { reason: "SETTLEMENT_ALREADY_MATCHED" });
    }
    if (key === null) throw notReviewable("Keadaan pencocokan pembayaran ini tidak dapat ditinjau.", "NOT_REVIEWABLE");
    if (input.reasonAtReview !== key) {
      throw Errors.conflict(
        `Keadaan pencocokan pembayaran ini sudah berubah sejak layar dibuka (kini: ${reviewKeyLabel(key)}). Muat ulang daftar, baca keadaan yang berlaku, lalu tinjau lagi.`,
        { reason: "SETTLEMENT_STATE_CHANGED", currentKey: key },
      );
    }

    const latest = await tx.integrationSettlementReview.findFirst({ where: { paymentId }, orderBy: { seq: "desc" }, include: { reviewedBy: { select: { name: true } } } });
    const alreadyClosed = latest !== null && isSettlementReviewed(m, { reasonAtReview: latest.reasonAtReview, batchIdAtReview: latest.batchIdAtReview });
    if (latest && alreadyClosed && latest.reason === input.reason) return { review: toDto(latest, true), created: false }; // klik ganda / kirim ulang: tidak menggandakan

    const row = await tx.integrationSettlementReview.create({
      data: { paymentId, seq: (latest?.seq ?? 0) + 1, status: "REVIEWED", reason: input.reason, reasonAtReview: key, batchIdAtReview: m.batchId, reviewedById: actor.userId },
      include: { reviewedBy: { select: { name: true } } },
    });
    await writeAudit(tx, actor, {
      action: "integration.settlement.review", entityType: "Payment", entityId: paymentId,
      summary: `Tinjauan settlement pembayaran web ${m.externalId} (${m.midtransOrderId}): ${reviewKeyLabel(key)} — ditinjau oleh ${actor.name}`,
      before: { reviewed: alreadyClosed, reviewSeq: latest?.seq ?? null },
      after: {
        reviewId: row.id, seq: row.seq, status: row.status, reasonAtReview: key, batchIdAtReview: m.batchId, paymentId, externalId: m.externalId, midtransOrderId: m.midtransOrderId,
        matchStatus: m.status, reviewedById: actor.userId, reviewedByName: actor.name,
      },
      reason: input.reason,
    });
    return { review: toDto(row, true), created: true };
  });
}
