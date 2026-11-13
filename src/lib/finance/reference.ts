/**
 * Kunci pembanding nomor referensi / NTPN / nomor bukti untuk deteksi transaksi serupa.
 * Huruf kecil dan HANYA huruf/angka: spasi (juga di tengah), tanda hubung, titik, garis miring, dan tanda baca lain diabaikan,
 * sehingga "ABC123", "abc 123", "ABC-123", dan " A B C 1 2 3 " dianggap sama. Referensi yang hanya tanda baca menghasilkan "" (dianggap kosong).
 */
export function refKey(s: string | null | undefined): string {
  return (s ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
