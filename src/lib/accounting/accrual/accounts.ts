/**
 * BUKU AKRUAL — akun & batas buku kas (fungsi MURNI, tanpa IO). Lihat docs/RENCANA-AKRUAL.md §1 (K-1) dan §4.
 *
 * Buku akrual (resmi, SAK EMKM) diturunkan dari data yang sama dengan buku kas mulai `accrualStartDate` (2027-01-01). Akun di bawah ini
 * DIKELOLA OTOMATIS oleh sub-buku akrual (rencana pengakuan, nota kredit, tagihan pemasok, prabayar, jurnal penyesuaian akrual) sehingga
 * buku kas tidak boleh menyentuhnya: ditolak sebagai baris jurnal manual kas dan sebagai akun lawan entri kas (service DAN trigger database).
 * Daftar yang sama ada di migrasi `20261206000000_accrual_foundation` — mengubahnya berarti membuat migrasi baru.
 */

/** K-1: buku akrual dimulai 1 Januari 2027 (nilai yang diisi migrasi data ke `company_settings.accrualStartDate`). */
export const ACCRUAL_START_DATE_DEFAULT = "2027-01-01";

export const CODE_ACCRUED_REVENUE = "1-1310"; // Pendapatan Masih Harus Diterima
export const CODE_PREPAID_EXPENSE = "1-1500"; // Beban Dibayar di Muka
export const CODE_DEFERRED_REVENUE = "2-1300"; // Pendapatan Diterima di Muka
export const CODE_CUSTOMER_ADVANCE = "2-1310"; // Uang Muka Pelanggan
export const CODE_ACCRUED_EXPENSE = "2-1400"; // Beban Masih Harus Dibayar
export const CODE_REVENUE_CONTRA = "4-1900"; // Pengurang Pendapatan (Nota Kredit & Pembatalan)

// P2 C-07: satu sumber kode akun sub-buku (sebelumnya di opening.ts / bridge.ts). Bukan akun khusus akrual (bukan ACCRUAL_ONLY_CODES).
export const CODE_RECEIVABLE = "1-1300"; // Piutang Usaha
export const CODE_PAYABLE = "2-1100"; // Utang Usaha
export const CODE_VAT_IN = "1-1410"; // PPN Masukan

/** Akun khusus buku akrual: SELALU ditolak pada jurnal manual kas dan sebagai akun lawan entri kas. */
export const ACCRUAL_ONLY_CODES: readonly string[] = [
  CODE_ACCRUED_REVENUE, CODE_PREPAID_EXPENSE, CODE_DEFERRED_REVENUE, CODE_CUSTOMER_ADVANCE, CODE_ACCRUED_EXPENSE, CODE_REVENUE_CONTRA,
];

/** Piutang usaha & utang usaha: mulai `accrualStartDate` dikelola sub-buku invoice/tagihan pemasok → ditolak pada jurnal manual kas bertanggal ≥ tanggal itu. */
export const SUBLEDGER_CODES_FROM_ACCRUAL_START: readonly string[] = [CODE_RECEIVABLE, CODE_PAYABLE];

/**
 * Alasan sebuah akun ditolak pada baris jurnal manual kas BARU (jenis ENTRY), atau `null` bila boleh.
 * Pembalik jurnal lama tidak diperiksa di sini (jurnal lama tidak terpengaruh) — sama seperti akun cadangan yang sudah ada.
 * `accrualStartDate` kosong = buku akrual belum diaktifkan → hanya akun khusus akrual yang ditolak.
 */
export function cashJournalAccountBlock(code: string, journalDate: string, accrualStartDate: string | null): string | null {
  if (ACCRUAL_ONLY_CODES.includes(code)) {
    return `akun ${code} khusus buku akrual (dikelola otomatis oleh sub-bukunya) dan tidak boleh dijurnal manual di buku kas`;
  }
  if (accrualStartDate && journalDate >= accrualStartDate && SUBLEDGER_CODES_FROM_ACCRUAL_START.includes(code)) {
    return `akun ${code} dikelola otomatis oleh sub-buku ${code === CODE_RECEIVABLE ? "invoice" : "tagihan pemasok"} mulai ${accrualStartDate} dan tidak boleh dijurnal manual`;
  }
  return null;
}

/** Alasan sebuah akun ditolak sebagai akun lawan entri kas, atau `null` bila aturan akrual tidak berkeberatan (aturan lain tetap berlaku). */
export function cashEntryCounterBlock(code: string): string | null {
  return ACCRUAL_ONLY_CODES.includes(code) ? `Akun ${code} khusus buku akrual dan tidak dapat dipakai sebagai kategori entri kas.` : null;
}

/** K-13 cabang A (P0-6, keputusan #80): pajak "harga sudah termasuk PPN" (INCLUSIVE) ditolak pada invoice bertanggal ≥ accrualStartDate. */
export const INCLUSIVE_TAX_BLOCKED = "Pajak 'harga sudah termasuk PPN' tidak dapat dipakai mulai 1 Januari 2027 (keputusan #80). Gunakan pajak eksklusif: harga yang sudah termasuk PPN dicatat dengan DPP = harga ÷ 1,11; selisih pembulatan (maksimal Rp1) disesuaikan pada baris (keputusan #85).";
/** Pajak INCLUSIVE ditolak untuk tanggal invoice ini? (`accrualStartDate` kosong = buku akrual belum aktif → tidak ditolak). */
export const inclusiveTaxBlocked = (invoiceDate: string, accrualStartDate: string | null): boolean => !!accrualStartDate && !!invoiceDate && invoiceDate >= accrualStartDate;
