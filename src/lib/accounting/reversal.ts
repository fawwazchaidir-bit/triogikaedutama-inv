/**
 * Pembalikan pembayaran yang pembayaran ASLINYA bertanggal sebelum saldo awal akunnya — aturan MURNI (tanpa IO), dipakai semua penghitung lewat satu pemuat.
 *
 * Latar belakang: buku MELEWATI baris pembayaran bertanggal sebelum saldo awal akun (diperlakukan sebagai bagian saldo awal; belum tentu terbukti), tetapi pembaliknya bertanggal HARI
 * KOREKSI (≥ saldo awal) sehingga tetap dihitung → uang "keluar" tanpa pasangan (terbukti pada invoice 01151: pembayaran salah tanggal 8 Nov dibalik 11 Nov).
 * TIDAK ADA aturan umum "semua pembalikan setelah saldo awal diabaikan": pembalik bisa saja berkaitan dengan uang yang benar-benar keluar. Yang diputuskan
 * Finance PER PEMBALIKAN:
 *   RECORDING_ERROR (salah catat, uang tidak pernah bergerak pada akun ini)  → pembalik ikut DILEWATI bersama aslinya (netral);
 *   MONEY_MOVED     (uang nyata keluar/berpindah)                            → pembalik TETAP dihitung;
 *   belum diputuskan                                                         → TETAP dihitung (perilaku lama, tidak ada laporan yang berubah diam-diam) dan ditandai "perlu klasifikasi".
 */
export type ReversalKindValue = "RECORDING_ERROR" | "MONEY_MOVED";

export interface ReversalFacts {
  /** keputusan Finance yang berlaku (terbaru), null = belum ada */
  kind: ReversalKindValue | null;
  originalDate: string; originalAccountId: string | null;
  reversalDate: string; reversalAccountId: string | null;
  /** saldo awal akun pembayaran asal (null bila akun tidak diketahui) */
  openingDate: string | null;
}

/** Pembayaran asal dilewati buku (berakun, bertanggal sebelum saldo awal akunnya) dan pembaliknya dihitung → ada yang perlu diputuskan. */
export function reversalNeedsReview(f: Omit<ReversalFacts, "kind">): boolean {
  return f.originalAccountId !== null && f.originalAccountId === f.reversalAccountId && f.openingDate !== null
    && f.originalDate < f.openingDate && f.reversalDate >= f.openingDate;
}

/** Pembalik DILEWATI buku (netral bersama aslinya) hanya bila perlu diputuskan DAN keputusan yang berlaku = salah catat. */
export function reversalIsExcluded(f: ReversalFacts): boolean {
  return f.kind === "RECORDING_ERROR" && reversalNeedsReview(f);
}
