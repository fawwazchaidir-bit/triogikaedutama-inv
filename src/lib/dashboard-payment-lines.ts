/**
 * Baris tambahan pada tile "Pembayaran Invoice" di Dashboard (aturan MURNI): satu baris "dihitung sebagai kas di buku" dan, bila angka buku berbeda dari riwayat, SATU tautan "Lihat selisih".
 * Hitungan TIDAK berubah dibanding sebelumnya — hanya tampilannya yang dirapikan: penjelasan lengkap (selisih, riwayat, dan sebabnya) tidak lagi dicetak panjang di kartu, tetapi tersedia
 * sebagai tooltip dan teks pembaca layar, dan rinciannya per transaksi tetap di Rekap Pembayaran (seluruh kartu menaut ke sana).
 */
export interface KpiLine {
  text: string;
  /** kuning: perlu perhatian */
  warn?: boolean;
  /** ditampilkan sebagai tautan "Lihat selisih →" (kartu seluruhnya adalah tautan ke Rekap Pembayaran) */
  link?: boolean;
  /** penjelasan lengkap untuk tooltip & pembaca layar */
  detail?: string;
}

export interface PaymentCashTile {
  countedAmount: number;
  difference: number;
  notCounted: { beforeOpening: number; noAccount: number; skippedReversal: number };
}

export const DIFF_LINK_TEXT = "Lihat selisih";

export function paymentCashLines(pc: PaymentCashTile, history: number, R: (v: number) => string): KpiLine[] {
  const lines: KpiLine[] = [{ text: `Dihitung sebagai kas di buku: ${R(pc.countedAmount)} (pembayaran invoice saja)` }];
  if (pc.difference !== 0) {
    const why = [
      pc.notCounted.beforeOpening !== 0 && `sebelum saldo awal akun ${R(pc.notCounted.beforeOpening)}`,
      pc.notCounted.noAccount !== 0 && `belum berakun ${R(pc.notCounted.noAccount)}`,
      pc.notCounted.skippedReversal !== 0 && `pembalikan salah catat dilewati ${R(pc.notCounted.skippedReversal)}`,
    ].filter(Boolean).join("; ");
    lines.push({ text: DIFF_LINK_TEXT, warn: true, link: true, detail: `Beda ${R(pc.difference)} dari riwayat ${R(history)}: ${why}. Rincian di Rekap Pembayaran.` });
  }
  return lines;
}
