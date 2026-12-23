import { SETTLEMENT_REASONS, SETTLEMENT_REASON_ORDER, isSettlementReason, type SettlementReasonCode } from "./settlement-match";

/**
 * ═══════════ CATATAN TINJAUAN SETTLEMENT — ATURAN "SUDAH DITINJAU" (R7-E8; keputusan CEO #121) — fungsi MURNI, tanpa DB ═══════════
 * Pembayaran web yang SELISIH atau BELUM_DICOCOKKAN dapat diberi catatan tinjauan oleh Finance Manager / Administrator (`integration_settlement_reviews`, append-only).
 * Catatan HANYA menutup lonceng, ringkasan harian, dan butir peringatan tutup buku; ia tidak mengubah status pencocokan, pembayaran, invoice, atau buku, dan tab status
 * tetap menampilkan semuanya.
 *
 * ── ATURAN EFEKTIF (satu definisi untuk lonceng, ringkasan harian, halaman, pemeriksaan pembayaran, dan butir tutup buku R7-E3) ──
 *   Sebuah pembayaran berstatus "sudah ditinjau" bila: (1) ada catatan tinjauan untuk pembayaran itu — yang DIPAKAI hanya yang TERBARU (seq terbesar); (2) `reasonAtReview` catatan itu
 *   sama dengan KUNCI keadaan pencocokan sekarang (`settlementReviewKey`: kode alasan selisih, atau BELUM_DICOCOKKAN); dan (3) `batchIdAtReview` sama dengan berkas impor yang menetapkan
 *   keadaan sekarang (`matches.batchId`; null untuk BELUM_DICOCOKKAN). Selebihnya = "belum ditinjau". Tidak pernah ada UPDATE: dibuka kembali = DIHITUNG.
 *     • SELISIH nominal → impor berikutnya mengubahnya menjadi SELISIH refund: kunci beda → belum ditinjau lagi.
 *     • SELISIH ditinjau → impor koreksi menjadikannya COCOK (keluar dari lonceng dengan sendirinya) → laporan berikutnya membuatnya SELISIH lagi dengan alasan YANG SAMA:
 *       berkasnya berbeda (syarat 3), jadi catatan lama tidak berlaku: belum ditinjau lagi.
 *     • SELISIH ditinjau → laporan berikutnya menunjukkan SELISIH dengan alasan SAMA tetapi NOMINAL LAPORAN atau ISI baris dasar berbeda (mis. Rp2.500 → Rp5.000.000, pending → deny; R7-F3,
 *       temuan T2-3): impor menulis ulang baris pencocokan dengan berkas baru (`isSameSelisihState` di settlement-match.ts), jadi syarat 3 tidak terpenuhi: belum ditinjau lagi.
 *     • Impor ulang yang TIDAK mengubah keadaan (status, alasan, nominal laporan, dan isi baris dasar sama — letak baris, nama berkas, dan tanggal baris tidak dihitung) tidak menyentuh baris
 *       pencocokan: catatan tetap berlaku — tetapi mengimpor ulang laporan lama BUKAN cara membersihkan lonceng (keputusan #121; aturan lengket R7-E1 menjaga agar impor lama tidak membalikkan refund).
 *   COCOK tidak pernah perlu ditinjau (kuncinya null).
 *
 * ── PERLU PERHATIAN (lonceng, ringkasan harian, butir SOFT tutup buku R7-E3) ──
 *   `settlementNeedsAttention` = BELUM ditinjau DAN (SELISIH — berapa pun umurnya — ATAU BELUM_DICOCOKKAN yang umurnya lebih dari `STALE_UNMATCHED_DAYS` hari kalender WIB).
 */

/** Kunci keadaan "belum dicocokkan" pada catatan tinjauan; keadaan SELISIH memakai kode alasannya. */
export const REVIEW_PENDING_KEY = "BELUM_DICOCOKKAN" as const;
export type SettlementReviewKey = typeof REVIEW_PENDING_KEY | SettlementReasonCode;
/** Semua kunci yang sah (dipakai validasi masukan dan diuji sama dengan CHECK basis data). */
export const SETTLEMENT_REVIEW_KEYS: readonly SettlementReviewKey[] = [REVIEW_PENDING_KEY, ...SETTLEMENT_REASON_ORDER];
export const isSettlementReviewKey = (v: unknown): v is SettlementReviewKey => typeof v === "string" && (SETTLEMENT_REVIEW_KEYS as readonly string[]).includes(v);

/** Alasan tinjauan: minimal 5 karakter (setelah spasi ujung dibuang), maksimal 400 — sama dengan CHECK basis data. */
export const REVIEW_REASON_MIN = 5;
export const REVIEW_REASON_MAX = 400;

/** Bagian baris pencocokan yang menentukan keadaan yang ditinjau. */
export interface ReviewableMatch {
  status: "BELUM_DICOCOKKAN" | "COCOK" | "SELISIH";
  reasonCode: string | null;
  /** Berkas impor yang menetapkan status terakhir (`integration_settlement_matches.batchId`). */
  batchId: string | null;
}
/** Penanda pada catatan tinjauan TERBARU sebuah pembayaran. */
export interface ReviewMark { reasonAtReview: string; batchIdAtReview: string | null }

/** Kunci keadaan pencocokan yang dapat ditinjau; `null` = tidak dapat ditinjau (COCOK, atau SELISIH tanpa alasan sah — tidak mungkin terjadi: dijaga CHECK basis data). */
export function settlementReviewKey(m: Pick<ReviewableMatch, "status" | "reasonCode">): SettlementReviewKey | null {
  if (m.status === "COCOK") return null;
  if (m.status === "BELUM_DICOCOKKAN") return REVIEW_PENDING_KEY;
  return isSettlementReason(m.reasonCode) ? m.reasonCode : null;
}

/** Catatan TERBARU menutup keadaan pencocokan SEKARANG (aturan efektif di kepala berkas). Tanpa catatan, atau keadaannya berubah sejak ditinjau = false. */
export function isSettlementReviewed(m: ReviewableMatch, latest: ReviewMark | null): boolean {
  if (!latest) return false;
  const key = settlementReviewKey(m);
  return key !== null && latest.reasonAtReview === key && latest.batchIdAtReview === m.batchId;
}

/** Dapat ditinjau tetapi belum (atau tinjauannya sudah tidak berlaku). COCOK = false. */
export function settlementNeedsReview(m: ReviewableMatch, latest: ReviewMark | null): boolean {
  return settlementReviewKey(m) !== null && !isSettlementReviewed(m, latest);
}

/** Umur dalam hari kalender WIB (null = waktu bayar tidak diketahui) dan ambang "terlambat" dipasok pemanggil — lihat `STALE_UNMATCHED_DAYS` di service. */
export interface AttentionFacts { status: ReviewableMatch["status"]; ageDays: number | null }
export function isStaleUnmatched(f: AttentionFacts, staleDays: number): boolean {
  return f.status === "BELUM_DICOCOKKAN" && f.ageDays !== null && f.ageDays > staleDays;
}

/**
 * SATU definisi "perlu perhatian" untuk lonceng, ringkasan harian, dan butir peringatan tutup buku (R7-E3): belum ditinjau DAN (SELISIH, atau BELUM_DICOCOKKAN lebih dari
 * `staleDays` hari). Pembayaran yang sudah ditinjau (menurut aturan efektif) tidak dihitung — tetapi tetap tampil di daftarnya.
 */
export function settlementNeedsAttention(m: ReviewableMatch, latest: ReviewMark | null, f: AttentionFacts, staleDays: number): boolean {
  if (isSettlementReviewed(m, latest)) return false;
  return m.status === "SELISIH" || isStaleUnmatched(f, staleDays);
}

/** Satu catatan tinjauan untuk tampilan (daftar, riwayat, pemeriksaan pembayaran). */
export interface SettlementReviewDto {
  id: string; paymentId: string; seq: number; reason: string;
  /** Keadaan pencocokan saat ditinjau: `BELUM_DICOCOKKAN` atau kode alasan selisih, dan labelnya. */
  reasonAtReview: string; reasonAtReviewLabel: string;
  reviewedById: string; reviewedByName: string; reviewedAt: string;
  /** true hanya pada catatan TERBARU bila ia masih menutup keadaan pencocokan SEKARANG; catatan lama / keadaan yang sudah berubah = false. */
  current: boolean;
}

/** Label tampilan untuk kunci keadaan yang ditinjau. */
export const reviewKeyLabel = (key: string): string =>
  key === REVIEW_PENDING_KEY ? "Belum dicocokkan" : isSettlementReason(key) ? SETTLEMENT_REASONS[key].label : key;
