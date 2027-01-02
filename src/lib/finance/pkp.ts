/**
 * Kesiapan PKP (keputusan CEO #129; kontrak LMS→FMS v2 F-7). MURNI (tanpa DB) agar dipakai layanan, halaman, dan uji.
 *
 *  (a) Status PKP = SAKLAR MANUAL Administrator dengan tanggal berlaku (`pkp_status_changes`, append-only). Status pada tanggal D = perubahan dengan tanggal berlaku ≤ D
 *      yang terbesar; bila beberapa berlaku pada tanggal yang sama, yang dicatat terakhir (seq terbesar). Belum ada perubahan → `null` (saklar belum pernah dipakai).
 *  (b) Indikator omzet kumulatif tahun berjalan terhadap batas pengusaha kecil Rp4,8 M, peringatan di 80% (Rp3,84 M) — HANYA INFORMASI: tidak ada tindakan otomatis,
 *      sistem tidak pernah mengubah status PKP berdasarkan omzet.
 *  (c) Selama status PKP aktif pada tanggal invoice, pengaman #110 menolak pesanan web/LMS (`TAX_PROFILE_MISMATCH`) — penegakannya di layanan integrasi.
 */

/** Batas peredaran bruto pengusaha kecil (Rp4.800.000.000 setahun). */
export const PKP_THRESHOLD = 4_800_000_000;
/** Peringatan dini: 80% batas (#129(b)) = Rp3.840.000.000. */
export const PKP_WARN_BPS = 8_000;
export const PKP_WARN_AT = (PKP_THRESHOLD * PKP_WARN_BPS) / 10_000;

export interface PkpChangeLike { seq: number; isPkp: boolean; effectiveDate: string }

/** Perubahan yang berlaku pada `date` (YYYY-MM-DD), atau null bila belum ada yang berlaku. */
export function pkpChangeAt<T extends PkpChangeLike>(changes: readonly T[], date: string): T | null {
  let best: T | null = null;
  for (const c of changes) {
    if (c.effectiveDate > date) continue;
    if (!best || c.effectiveDate > best.effectiveDate || (c.effectiveDate === best.effectiveDate && c.seq > best.seq)) best = c;
  }
  return best;
}

export type OmzetLevel = "normal" | "warning" | "over";

export interface OmzetIndicator {
  /** Omzet kumulatif (Rupiah bulat) yang dinilai. */
  amount: number;
  threshold: number;
  warnAt: number;
  /** Persentase terhadap batas, dibulatkan ke bawah ke 0,01% (basis poin). */
  bps: number;
  /** normal < 80% ≤ warning < 100% ≤ over. */
  level: OmzetLevel;
  /** Sisa sampai batas (0 bila sudah melewati). */
  remaining: number;
}

export function omzetIndicator(amount: number): OmzetIndicator {
  const a = Math.trunc(amount);
  const bps = a <= 0 ? 0 : Math.floor((a * 10_000) / PKP_THRESHOLD);
  const level: OmzetLevel = a >= PKP_THRESHOLD ? "over" : a >= PKP_WARN_AT ? "warning" : "normal";
  return { amount: a, threshold: PKP_THRESHOLD, warnAt: PKP_WARN_AT, bps, level, remaining: Math.max(PKP_THRESHOLD - a, 0) };
}

/** Sumber penjualan untuk rincian laporan Penjualan (asal invoice). */
export type SalesSource = "manual" | "web" | "lms";

export const SALES_SOURCE_LABEL: Record<SalesSource, string> = { manual: "Invoice manual (B2B)", web: "Web utama", lms: "Checkout LMS" };

/** Asal invoice dari kolom `externalSource` (null = dibuat manusia). Asal lain yang belum dikenal dihitung sebagai manual agar total tidak hilang. */
export function salesSourceOf(externalSource: string | null): SalesSource {
  if (externalSource === "web-utama") return "web";
  if (externalSource === "lms-checkout") return "lms";
  return "manual";
}
