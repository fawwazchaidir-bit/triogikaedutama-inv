import { describe, expect, it } from "vitest";
import {
  REVIEW_PENDING_KEY, REVIEW_REASON_MAX, REVIEW_REASON_MIN, SETTLEMENT_REVIEW_KEYS, isSettlementReviewKey, isSettlementReviewed, isStaleUnmatched, reviewKeyLabel,
  settlementNeedsAttention, settlementNeedsReview, settlementReviewKey, type ReviewMark, type ReviewableMatch,
} from "@/lib/integration/settlement-review";
import { SETTLEMENT_REASONS } from "@/lib/integration/settlement-match";

/**
 * R7-E8 (keputusan #121): ATURAN "sudah ditinjau" (fungsi murni). Pembayaran web berstatus "ditinjau" bila catatan TERBARU ada, `reasonAtReview` = kunci keadaan pencocokan
 * sekarang (kode alasan selisih, atau BELUM_DICOCOKKAN), dan `batchIdAtReview` = berkas impor yang menetapkan keadaan sekarang. COCOK tidak pernah ditinjau.
 * "Perlu perhatian" (lonceng, ringkasan harian, butir tutup buku) = belum ditinjau DAN (SELISIH, atau BELUM_DICOCOKKAN lebih dari 2 hari).
 */
const sel = (reasonCode: string, batchId = "B1"): ReviewableMatch => ({ status: "SELISIH", reasonCode, batchId });
const belum: ReviewableMatch = { status: "BELUM_DICOCOKKAN", reasonCode: null, batchId: null };
const cocok: ReviewableMatch = { status: "COCOK", reasonCode: null, batchId: "B1" };
const mark = (reasonAtReview: string, batchIdAtReview: string | null): ReviewMark => ({ reasonAtReview, batchIdAtReview });

describe("kunci keadaan yang ditinjau", () => {
  it("BELUM_DICOCOKKAN → kuncinya sendiri; SELISIH → kode alasannya; COCOK → null (tidak dapat ditinjau)", () => {
    expect(settlementReviewKey(belum)).toBe("BELUM_DICOCOKKAN");
    expect(settlementReviewKey(sel("REFUND_CHARGEBACK"))).toBe("REFUND_CHARGEBACK");
    expect(settlementReviewKey(sel("NOMINAL_BERBEDA"))).toBe("NOMINAL_BERBEDA");
    expect(settlementReviewKey(cocok)).toBeNull();
  });
  it("SELISIH dengan alasan yang tidak dikenal / kosong → null (gagal-aman: tidak dapat ditinjau, dan CHECK basis data mencegahnya terjadi)", () => {
    expect(settlementReviewKey({ status: "SELISIH", reasonCode: "NGAWUR" })).toBeNull();
    expect(settlementReviewKey({ status: "SELISIH", reasonCode: null })).toBeNull();
  });
  it("katalog kunci = BELUM_DICOCOKKAN + SEMUA kode alasan selisih (tidak ada yang tertinggal bila alasan baru ditambahkan)", () => {
    expect([...SETTLEMENT_REVIEW_KEYS].sort()).toEqual([REVIEW_PENDING_KEY, ...Object.keys(SETTLEMENT_REASONS)].sort());
    for (const k of SETTLEMENT_REVIEW_KEYS) expect(isSettlementReviewKey(k)).toBe(true);
    expect(isSettlementReviewKey("COCOK")).toBe(false);
    expect(isSettlementReviewKey("")).toBe(false);
    expect(isSettlementReviewKey(null)).toBe(false);
    expect(reviewKeyLabel("BELUM_DICOCOKKAN")).toBe("Belum dicocokkan");
    expect(reviewKeyLabel("NOMINAL_BERBEDA")).toBe("Nominal berbeda");
    expect(reviewKeyLabel("TIDAK-ADA")).toBe("TIDAK-ADA");
  });
  it("batas alasan: 5 sampai 400 karakter", () => { expect([REVIEW_REASON_MIN, REVIEW_REASON_MAX]).toEqual([5, 400]); });
});

describe("aturan efektif: sudah ditinjau?", () => {
  it("tanpa catatan → belum; catatan untuk keadaan yang sama (kunci dan berkas) → sudah", () => {
    expect(isSettlementReviewed(sel("NOMINAL_BERBEDA"), null)).toBe(false);
    expect(isSettlementReviewed(sel("NOMINAL_BERBEDA", "B1"), mark("NOMINAL_BERBEDA", "B1"))).toBe(true);
    expect(isSettlementReviewed(belum, mark("BELUM_DICOCOKKAN", null))).toBe(true);
  });
  it("alasan selisih berubah (nominal → refund) → belum ditinjau lagi, walau berkasnya sama", () => {
    expect(isSettlementReviewed(sel("REFUND_CHARGEBACK", "B1"), mark("NOMINAL_BERBEDA", "B1"))).toBe(false);
  });
  it("selisih yang SAMA muncul lagi lewat berkas lain (sempat COCOK di antaranya) → belum ditinjau lagi", () => {
    expect(isSettlementReviewed(sel("NOMINAL_BERBEDA", "B3"), mark("NOMINAL_BERBEDA", "B1"))).toBe(false);
  });
  it("belum dicocokkan lalu berubah jadi selisih → belum ditinjau; catatan BELUM tidak menutup SELISIH dan sebaliknya", () => {
    expect(isSettlementReviewed(sel("NOMINAL_BERBEDA", "B1"), mark("BELUM_DICOCOKKAN", null))).toBe(false);
    expect(isSettlementReviewed(belum, mark("NOMINAL_BERBEDA", "B1"))).toBe(false);
  });
  it("COCOK tidak pernah 'ditinjau' maupun 'perlu ditinjau' — walau ada catatan lama", () => {
    expect(isSettlementReviewed(cocok, mark("NOMINAL_BERBEDA", "B1"))).toBe(false);
    expect(settlementNeedsReview(cocok, null)).toBe(false);
    expect(settlementNeedsReview(cocok, mark("NOMINAL_BERBEDA", "B1"))).toBe(false);
  });
  it("perlu ditinjau = dapat ditinjau dan belum ditinjau", () => {
    expect(settlementNeedsReview(sel("NOMINAL_BERBEDA"), null)).toBe(true);
    expect(settlementNeedsReview(sel("NOMINAL_BERBEDA"), mark("NOMINAL_BERBEDA", "B1"))).toBe(false);
    expect(settlementNeedsReview(belum, null)).toBe(true);
    expect(settlementNeedsReview(belum, mark("BELUM_DICOCOKKAN", null))).toBe(false);
  });
});

describe("perlu perhatian (satu definisi untuk lonceng, ringkasan harian, butir tutup buku)", () => {
  const F = (status: ReviewableMatch["status"], ageDays: number | null) => ({ status, ageDays });
  it("ambang 'lebih dari' 2 hari: tepat 2 hari belum terlambat; waktu bayar tak diketahui tidak pernah terlambat; hanya BELUM_DICOCOKKAN", () => {
    expect(isStaleUnmatched(F("BELUM_DICOCOKKAN", 3), 2)).toBe(true);
    expect(isStaleUnmatched(F("BELUM_DICOCOKKAN", 2), 2)).toBe(false);
    expect(isStaleUnmatched(F("BELUM_DICOCOKKAN", null), 2)).toBe(false);
    expect(isStaleUnmatched(F("SELISIH", 30), 2)).toBe(false);
    expect(isStaleUnmatched(F("COCOK", 30), 2)).toBe(false);
  });
  it("SELISIH belum ditinjau (berapa pun umurnya) dan BELUM > 2 hari belum ditinjau dihitung; yang sudah ditinjau tidak", () => {
    expect(settlementNeedsAttention(sel("NOMINAL_BERBEDA"), null, F("SELISIH", 0), 2)).toBe(true);
    expect(settlementNeedsAttention(sel("NOMINAL_BERBEDA"), mark("NOMINAL_BERBEDA", "B1"), F("SELISIH", 0), 2)).toBe(false);
    expect(settlementNeedsAttention(belum, null, F("BELUM_DICOCOKKAN", 3), 2)).toBe(true);
    expect(settlementNeedsAttention(belum, mark("BELUM_DICOCOKKAN", null), F("BELUM_DICOCOKKAN", 3), 2)).toBe(false);
  });
  it("belum dicocokkan yang masih baru (≤ 2 hari) atau tanpa waktu bayar, dan COCOK, tidak pernah perlu perhatian", () => {
    expect(settlementNeedsAttention(belum, null, F("BELUM_DICOCOKKAN", 2), 2)).toBe(false);
    expect(settlementNeedsAttention(belum, null, F("BELUM_DICOCOKKAN", null), 2)).toBe(false);
    expect(settlementNeedsAttention(cocok, null, F("COCOK", 99), 2)).toBe(false);
  });
  it("catatan yang keadaannya sudah berubah tidak menutup: dibuka kembali (dihitung)", () => {
    expect(settlementNeedsAttention(sel("REFUND_CHARGEBACK", "B2"), mark("NOMINAL_BERBEDA", "B1"), F("SELISIH", 5), 2)).toBe(true);
  });
});
