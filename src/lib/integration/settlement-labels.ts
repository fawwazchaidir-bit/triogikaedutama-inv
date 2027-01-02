/**
 * Label & nada tampilan untuk halaman Pencocokan settlement Midtrans (R7-C2 bagian 2; keputusan #113). Fungsi/konstanta murni, aman diimpor server maupun klien.
 * Status tidak pernah hanya berupa warna: setiap status/hasil punya teks yang sama-sama terbaca oleh pembaca layar.
 */
export type SettlementStatusKey = "BELUM_DICOCOKKAN" | "COCOK" | "SELISIH";
export type SettlementOutcomeKey = "COCOK" | "SELISIH" | "SUDAH_COCOK" | "TAK_DIKENAL" | "DUPLIKAT" | "AMBIGU";
export type SettlementChangeKey = "NEW_COCOK" | "NEW_SELISIH" | "CHANGED_TO_COCOK" | "CHANGED_TO_SELISIH" | "UPDATED_SELISIH" | "UNCHANGED";
type Tone = "gray" | "green" | "amber" | "red" | "blue" | "purple" | "dark";

export const STATUS_LABEL: Record<SettlementStatusKey, string> = { BELUM_DICOCOKKAN: "Belum dicocokkan", COCOK: "Cocok", SELISIH: "Selisih" };
export const STATUS_TONE: Record<SettlementStatusKey, Tone> = { BELUM_DICOCOKKAN: "amber", COCOK: "green", SELISIH: "red" };
export const STATUS_HELP: Record<SettlementStatusKey, string> = {
  BELUM_DICOCOKKAN: "Belum muncul di laporan settlement Midtrans yang pernah diimpor. Belum terbukti.",
  COCOK: "Muncul di laporan settlement Midtrans dengan nominal bruto yang sama persis. Terbukti.",
  SELISIH: "Muncul di laporan tetapi ada yang berbeda (nominal, status, refund/chargeback, dst.). Perlu ditinjau.",
};

export const OUTCOME_LABEL: Record<SettlementOutcomeKey, string> = {
  COCOK: "Cocok", SELISIH: "Selisih", SUDAH_COCOK: "Sudah cocok (menguatkan)", TAK_DIKENAL: "Tak dikenal (informasi)", DUPLIKAT: "Baris kembar", AMBIGU: "Ambigu",
};
export const OUTCOME_TONE: Record<SettlementOutcomeKey, Tone> = { COCOK: "green", SELISIH: "red", SUDAH_COCOK: "gray", TAK_DIKENAL: "blue", DUPLIKAT: "gray", AMBIGU: "amber" };
export const OUTCOME_HELP: Record<SettlementOutcomeKey, string> = {
  COCOK: "Order ID dikenal dan nominal bruto sama persis: pembayaran web ini terbukti.",
  SELISIH: "Order ID dikenal tetapi ada yang berbeda dari catatan FMS; alasannya tertera pada baris.",
  SUDAH_COCOK: "Pembayaran ini sudah berstatus cocok; baris ini hanya menguatkan, tidak ada yang berubah.",
  TAK_DIKENAL: "Order ID tidak ditemukan pada pembayaran web di FMS (mungkin pesanan lain/manual, atau pembayaran web belum sampai ke FMS). Informasi saja, bukan galat.",
  DUPLIKAT: "Isi baris sama persis dengan baris sebelumnya di berkas ini; hanya yang pertama dihitung.",
  AMBIGU: "Order ID cocok dengan lebih dari satu pembayaran web dan ID transaksi tidak membedakannya; tidak dicocokkan, tidak ditebak.",
};
/** Urutan tampil ringkasan hasil per baris. */
export const OUTCOME_ORDER: readonly SettlementOutcomeKey[] = ["COCOK", "SELISIH", "SUDAH_COCOK", "TAK_DIKENAL", "AMBIGU", "DUPLIKAT"];

export const CHANGE_LABEL: Record<SettlementChangeKey, string> = {
  NEW_COCOK: "Baru cocok", NEW_SELISIH: "Baru selisih", CHANGED_TO_COCOK: "DIBALIK: selisih → cocok", CHANGED_TO_SELISIH: "DIBALIK: cocok → selisih", UPDATED_SELISIH: "Selisih berubah (alasan, nominal, atau rincian)", UNCHANGED: "Tidak berubah",
};
export const CHANGE_TONE: Record<SettlementChangeKey, Tone> = { NEW_COCOK: "green", NEW_SELISIH: "red", CHANGED_TO_COCOK: "amber", CHANGED_TO_SELISIH: "amber", UPDATED_SELISIH: "red", UNCHANGED: "gray" };
/** Pembalikan keputusan sebelumnya: ditonjolkan karena memengaruhi bukti yang sudah dipegang Finance. */
export const isReversal = (c: SettlementChangeKey): boolean => c === "CHANGED_TO_COCOK" || c === "CHANGED_TO_SELISIH";

/** Umur sejak dibayar dalam kata ("hari ini", "1 hari", "5 hari"); null = waktu bayar tidak diketahui. */
export function ageLabel(days: number | null): string {
  if (days === null) return "—";
  if (days <= 0) return "hari ini";
  return `${days} hari`;
}
