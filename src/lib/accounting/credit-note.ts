/**
 * NOTA KREDIT (buku akrual WP-05) — fungsi MURNI. Lihat docs/RENCANA-AKRUAL.md WP-05 dan keputusan pimpinan 7 Des 2026.
 *
 *  • Nota kredit tanpa refund = pengurangan tagihan: nilainya ≤ SISA TAGIHAN SETELAH NOTA KREDIT
 *    (total invoice − pembayaran bersih − nota kredit terbit lain). Pengembalian uang wajib lewat refund (yang membuat nota kreditnya sendiri).
 *  • PPN kumulatif proporsional, pola yang SAMA dengan PPN pembayaran (`vatForPayment`): pembayaran bersih dan nota kredit terbit dianggap
 *    "sudah terlunasi", sehingga Σ PPN pembayaran + Σ PPN nota kredit tidak pernah melebihi pajak invoice. Tepat sama bila pelunasan terakhir
 *    berupa NOTA KREDIT. Bila pelunasan terakhir berupa PEMBAYARAN setelah nota kredit, PPN pembayaran (buku kas, `vatForNewPayment`, tidak
 *    memperhitungkan nota kredit) dapat kurang ≤ Rp1 per invoice → selisih 2-1210 antar-buku; keputusan #91: buku kas tidak diubah, selisih
 *    diberi label (`accrual/vat-residual.ts`, Rekonsiliasi Laba, db:reconcile).
 *  • Nota kredit dari refund: cermin persis baris REFUND (`amount = −(uang + PPh)`, `vat = −PPN refund`), tanggal = tanggal refund.
 *    Refund bertanggal sebelum tanggal invoice (pengembalian uang muka) dan sebelum buku akrual dimulai TIDAK membuat nota kredit.
 *  Pagar akhir: trigger `credit_notes_check` menghitung ulang rumus yang sama.
 */
import { vatForPayment } from "./tax";

/** Keadaan tagihan satu invoice untuk nota kredit. Semua nilai rupiah bulat; `paid`/`paidVat` = Σ seluruh baris pembayaran (neto refund/pembalikan). */
export interface CreditNoteInvoiceState {
  total: number;
  tax: number;
  paid: number;
  paidVat: number;
  /** Σ nota kredit TERBIT lain (tidak termasuk yang sedang dihitung). */
  credited: number;
  creditedVat: number;
}

/** Sisa tagihan setelah nota kredit = total − pembayaran bersih − nota kredit terbit. */
export function balanceAfterCredit(s: Pick<CreditNoteInvoiceState, "total" | "paid" | "credited">): number {
  return s.total - s.paid - s.credited;
}

/** Nilai maksimal nota kredit tanpa refund (tidak pernah negatif). */
export function creditNoteRoom(s: Pick<CreditNoteInvoiceState, "total" | "paid" | "credited">): number {
  return Math.max(balanceAfterCredit(s), 0);
}

/** PPN nota kredit tanpa refund (kumulatif proporsional, sama dengan pembayaran). */
export function creditNoteVat(s: CreditNoteInvoiceState, amount: number): number {
  return vatForPayment({ total: s.total, vat: s.tax, settledBefore: s.paid + s.credited, vatBefore: s.paidVat + s.creditedVat, settled: amount });
}

/** Nilai nota kredit dari satu baris REFUND (baris refund bernilai negatif). */
export function refundCreditNote(refund: { amount: number; withholdingAmount: number; vatAmount: number }): { amount: number; vat: number } {
  return { amount: 0 - (refund.amount + refund.withholdingAmount), vat: 0 - refund.vatAmount }; // "0 −" menghindari -0
}

/** Apakah refund ini membuat nota kredit: buku akrual aktif, tanggal refund ≥ tanggal mulai DAN ≥ tanggal invoice. */
export function refundMakesCreditNote(refundDate: string, invoiceDate: string, accrualStart: string | null): boolean {
  return accrualStart !== null && refundDate >= accrualStart && refundDate >= invoiceDate;
}

/** Format nomor bawaan nota kredit (RENCANA WP-05). Penghitung per tahun tanggal nota kredit. */
export const CREDIT_NOTE_NUMBER_FORMAT = "NK/{YYYY}/{SEQ:4}";
