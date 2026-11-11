/**
 * Aturan ukuran (piksel) gambar CAP/STEMPEL dan TANDA TANGAN pada invoice. Dipakai bersama oleh server (validasi + normalisasi)
 * dan UI (petunjuk unggah) agar angkanya tidak pernah berbeda.
 *
 * Gambar apa pun yang lolos aturan diubah (dinormalkan) menjadi PNG TRANSPARAN berukuran baku di bawah: latar putih dihapus,
 * area kosong di tepi dipangkas, lalu gambar diletakkan di tengah kanvas baku. Hasilnya selalu pas di kotak yang disediakan PDF.
 */
export type SealKind = "STAMP" | "SIGNATURE";

export interface SealRule {
  label: string;
  /** Ukuran kanvas baku hasil normalisasi (px). */
  width: number;
  height: number;
  /** Batas berkas unggahan (px): sisi terpendek minimal, sisi terpanjang maksimal. */
  minShortSide: number;
  minLongSide: number;
  maxSide: number;
  /** Batas rasio lebar/tinggi berkas unggahan. */
  minRatio: number;
  maxRatio: number;
  /** Margin (px, pada kanvas baku) di sekeliling gambar setelah dipangkas. */
  margin: number;
}

export const SEAL_RULES: Record<SealKind, SealRule> = {
  STAMP: { label: "Cap / stempel", width: 400, height: 400, minShortSide: 200, minLongSide: 200, maxSide: 4000, minRatio: 0.8, maxRatio: 1.25, margin: 6 },
  SIGNATURE: { label: "Tanda tangan", width: 600, height: 240, minShortSide: 100, minLongSide: 250, maxSide: 4000, minRatio: 1.5, maxRatio: 4, margin: 6 },
};

/** Teks petunjuk singkat untuk UI. */
export function sealHint(kind: SealKind): string {
  const r = SEAL_RULES[kind];
  const ratio = kind === "STAMP" ? "kira-kira persegi (1:1)" : "memanjang (lebar : tinggi antara 1,5 : 1 dan 4 : 1)";
  return `Ideal PNG transparan ${r.width}×${r.height} px. Diterima PNG/JPG ${r.minLongSide}–${r.maxSide} px, bentuk ${ratio}. Latar putih dihapus otomatis; gambar diubah ke ${r.width}×${r.height} px.`;
}
