/**
 * Tahun acuan untuk test yang memakai tanggal tetap dalam setahun (mis. 31 Januari, 20 Februari) atau "N hari yang lalu": tahun SEBELUM `today`.
 *
 * Aplikasi dan trigger database menolak tanggal di masa depan (jam nyata, tidak dapat dibekukan dari test) serta tanggal sebelum saldo awal akun.
 * Dengan tahun berjalan, tanggal tetap itu baru sah bila hari ini sudah lewat jauh di dalam tahun, sehingga suite gagal setiap awal Januari.
 * Dengan tahun lalu (saldo awal 1 Januari tahun lalu), SELURUH tanggal tahun acuan sudah lewat dan "N hari yang lalu" (N ≤ 365) selalu sesudah
 * saldo awal, kapan pun suite dijalankan.
 */
export function refYear(today: string): number {
  return Number(today.slice(0, 4)) - 1;
}

/** Hari terakhir bulan `month` (1–12) sebagai YYYY-MM-DD; 29 Februari pada tahun kabisat. */
export function endOfMonth(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}
