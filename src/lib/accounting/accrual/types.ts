/**
 * BUKU AKRUAL — tipe masukan & keluaran mesin (MURNI). Tipe buku kas (`ledger.ts`) TIDAK diubah; buku akrual memakai superset sumbernya
 * dan adaptor `asGlLines` agar fungsi laporan yang ada (trialBalance, glIncome, balanceSheet, generalLedger, groupJournals) dipakai ulang tanpa perubahan.
 */
import type { GlInput, GlLine, GlPayment, GlSource } from "../ledger";
import type { RecognitionPlan } from "./recognition";

export type AccrualSource =
  | GlSource
  | "ACCRUAL_OPENING"
  | "INVOICE_ISSUE"
  | "REVENUE_RECOGNITION"
  | "CREDIT_NOTE"
  | "INVOICE_CANCEL"
  | "BILL"
  | "PREPAID_AMORTIZATION"
  | "ACCRUAL_JOURNAL";

export interface AccrualLine extends Omit<GlLine, "source"> {
  source: AccrualSource;
  /** Baris invoice yang diwakili (hanya baris 2-1300 / 4-1100 per baris invoice) — dipakai pemeriksa kekekalan I-5 dan laporan pendapatan ditangguhkan. */
  invoiceItemId?: string;
}

/** Pembayaran invoice (baris riwayat) beserta invoicenya. Tanda & makna kolom sama dengan buku kas (`GlPayment`). */
export interface AccrualPayment extends GlPayment { invoiceId: string }

export interface AccrualInvoiceItem {
  id: string;
  lineNo: number;
  /** Nilai bersih baris (setelah diskon baris, sebelum diskon tambahan). */
  netAmount: number;
  /** Seluruh versi rencana pengakuan (append-only, `seq`). Kosong = belum ada rencana. */
  plans: RecognitionPlan[];
}

/** Invoice yang PERNAH TERBIT (status ISSUED, atau CANCELLED setelah terbit). Draft/diajukan tidak dimasukkan. */
export interface AccrualInvoice {
  id: string;
  label: string;
  invoiceDate: string;
  /** Tanggal batal menurut Asia/Jakarta (lihat `cancelDateOf`), null bila tidak batal. */
  cancelDate: string | null;
  total: number;
  /** Pajak yang DITAMBAHKAN ke total (invoice.taxAmount; PPN eksklusif). */
  tax: number;
  extraDiscount: number;
  items: AccrualInvoiceItem[];
}

/**
 * Nota kredit TERBIT (WP-05). `amount` termasuk PPN; `vat` = bagian PPN-nya.
 * `cancelDate` (opsional): nota kredit yang dibatalkan → jurnal balik persis pada tanggal itu (keputusan 7 Des 2026); nota kredit tetap di buku pada
 * tanggal terbitnya. `cancelledAt` mengurutkan pembatalan pada tanggal yang sama.
 */
export interface AccrualCreditNote {
  id: string; invoiceId: string; label: string; date: string; createdAt: string; amount: number; vat: number;
  cancelDate?: string | null; cancelledAt?: string;
}

export type AccrualJournalKind = "ACCRUED_EXPENSE" | "ACCRUED_REVENUE" | "OPENING" | "OTHER";

/**
 * Jurnal penyesuaian akrual (WP-06, R6) beserta pembaliknya bila ada. Baris = sebagaimana disimpan (positif).
 *  • ENTRY non-OPENING: dibukukan pada `date`; bila `autoReverse` dan tidak dibalik manual → cermin otomatis tanggal 1 bulan berikutnya.
 *  • OPENING (§5.3): pada S dibukukan sebagai bagian saldo awal (kaki beban diganti 3-2100) + pembalik otomatis pada S (Dr 2-1400 / Cr beban).
 *  • `reversal`: pembalikan manual (koreksi) — cermin baris pada tanggalnya; pembalik otomatis tidak dibukukan.
 */
export interface AccrualJournal {
  id: string;
  label: string;
  kind: AccrualJournalKind;
  date: string;
  createdAt: string;
  autoReverse: boolean;
  description: string;
  lines: { accountId: string; debit: number; credit: number }[];
  reversal?: { id: string; label: string; date: string; createdAt: string; reason: string } | null;
}

/**
 * Tagihan pemasok yang PERNAH DISETUJUI (WP-07, R7): status APPROVED, atau CANCELLED setelah disetujui. Tagihan menunggu/ditolak/ditarik tidak dimasukkan.
 * Baris hanya akun beban (keputusan 7 Des 2026); `total` = Σ baris + `vat`. `isOpening` ⇔ `billDate` < S (bagian saldo awal R0).
 * `cancelDate`: tanggal batal (Asia/Jakarta, ≥ billDate) → cermin pada tanggal itu; `cancelledAt` mengurutkan pembatalan.
 */
export interface AccrualVendorBill {
  id: string; label: string; billDate: string; createdAt: string; isOpening: boolean; total: number; vat: number;
  lines: { accountId: string; amount: number }[];
  cancelDate: string | null; cancelledAt?: string;
}

/**
 * Tautan pembayaran tagihan (WP-07, R8) yang entri kasnya DISETUJUI (ada di `entries`). `reversal`: entri pembalik atas entri itu (bila ada) —
 * sejak tanggalnya tautan tidak berlaku lagi (tagihan terbuka kembali).
 */
export interface AccrualBillPayment {
  id: string; billId: string; cashEntryId: string; amount: number;
  reversal: { entryId: string; date: string } | null;
}

/**
 * Jadwal beban dibayar di muka (WP-08, R9) atas entri kas keluar yang DISETUJUI (ada di `entries`); seluruh versi (seq) yang tersimpan.
 * `effectiveFrom`: seq 1 = tanggal entri; perubahan berlaku sejak tanggal itu (≥ tanggal entri). `reversal`: entri pembalik (bila ada, ≤ tanggal laporan).
 */
export interface AccrualPrepaidSchedule {
  cashEntryId: string; label: string;
  versions: { seq: number; coverageStart: string; coverageEnd: string; amount: number; effectiveFrom: string }[];
  reversal: { entryId: string; date: string } | null;
}

export interface AccrualInput extends GlInput {
  /** S = company_settings.accrualStartDate. */
  startDate: string;
  payments: AccrualPayment[];
  invoices: AccrualInvoice[];
  creditNotes: AccrualCreditNote[];
  /** R6: jurnal penyesuaian akrual (WP-06). */
  accrualJournals: readonly AccrualJournal[];
  /** R7/R8: tagihan pemasok & tautan pembayarannya (WP-07). */
  vendorBills: readonly AccrualVendorBill[];
  billPayments: readonly AccrualBillPayment[];
  /** R9: jadwal beban dibayar di muka (WP-08). */
  prepaidSchedules: readonly AccrualPrepaidSchedule[];
  /**
   * R10a (K-9): ID jurnal MANUAL kas berjenis REVERSAL bertanggal ≥ S yang membalik jurnal bertanggal < S. Di buku akrual kaki 1-1300, 2-1100,
   * dan seluruh kaki akun PENDAPATAN/BEBAN jurnal ini dialihkan ke 3-2100 (koreksi saldo awal). Opsional agar masukan lama tetap sah; pemuat
   * (`loadAccrualGlTx`) SELALU mengisinya. Kosong/tidak ada = tidak ada pengalihan.
   */
  preStartReversalIds?: readonly string[];
}

/**
 * Diagnostik mesin (P0-2, temuan audit B-04): mesin TIDAK melempar atas data bisnis — data yang tidak sah menjadi diagnostik dan buku tetap tersusun
 * dengan perlakuan aman yang terdokumentasi di tempat diagnostik dibuat. Galat PEMROGRAMAN (akun sistem tidak ada, argumen fungsi tidak sah,
 * urutan internal) tetap `throw`.
 *   WARNING  PLAN_MISSING / PLAN_INVALID — baris invoice tanpa rencana sah: diakui penuh pada tanggal invoice / saat rencana itu berlaku.
 *   ERROR    (semua kode lain) — sumber dilewati/dibatasi seperti dijelaskan per kode; laporan menampilkan spanduk, tutup buku gagal pada butir
 *            WAJIB `accrual-diagnostics`, dan `db:reconcile` mencetaknya sebagai galat.
 *     INVOICE_INVALID              invoice tanpa baris / DPP negatif / diskon tambahan di luar rentang → R1/R2/R4/R5 invoice itu dilewati
 *     PAYMENT_ORPHAN               pembayaran atas invoice yang tidak terbit → sisi kas tetap (I-1), lawannya 1-1300
 *     PAYMENT_AFTER_CANCEL         pembayaran/refund/pembalik ≥ S bertanggal setelah tanggal batal efektif invoicenya (P2 C-14) → posting tidak
 *                                  berubah (sisi kas I-1, lawan 1-1300); I-3 menyimpang sebesar nilainya
 *     CREDIT_NOTE_INVALID          nota kredit tidak sah (tanggal/nilai/urutan batal) → dilewati
 *     ACCRUAL_JOURNAL_INVALID      jurnal penyesuaian akrual tidak sah (tanggal/pembalikan, baris, Σ debit ≠ Σ kredit, akun kas/bank atau akun
 *                                  di luar akun penyesuaian — aturan service yang sama; PA-1) → jurnal (beserta pembaliknya) dilewati
 *     BILL_INVALID                 tagihan pemasok tidak sah → dilewati (tautannya menjadi BILL_LINK_INVALID)
 *     BILL_LINK_INVALID            tautan bayar tagihan tidak sah → dilewati (entri kas tetap beban)
 *     ENTRY_OVERLINKED             Σ tautan pada satu entri > nominal entri → tautan dibatasi sesuai urutan, sisanya tetap beban
 *     BILL_OVERPAID_ON_DATE        Σ tautan berlaku pada suatu tanggal > total tagihan → tautan dibatasi agar 2-1100 tagihan itu tidak < 0;
 *                                  kelebihan tetap beban (Dr akun beban entri)
 *     BILL_CANCELLED_WITH_PAYMENTS tagihan dibatalkan padahal masih punya tautan berlaku → pembatalan diabaikan (tagihan tetap terbuka)
 *     PREPAID_INVALID              jadwal prabayar tidak sah → dilewati (entri tetap beban)
 *     PREPAID_AND_BILL_LINKED      entri berjadwal prabayar sekaligus tertaut tagihan → jadwal dilewati (tautan tagihan berlaku)
 *     PREPAID_BELOW_AMORTIZED      nominal jadwal baru < bagian yang sudah diamortisasi → sisa 1-1500 dibatasi 0, sisa yang ada dibebankan pada
 *                                  tanggal perubahan
 */
export type AccrualDiagnosticCode =
  | "PLAN_MISSING" | "PLAN_INVALID"
  | "INVOICE_INVALID" | "PAYMENT_ORPHAN" | "PAYMENT_AFTER_CANCEL" | "CREDIT_NOTE_INVALID" | "ACCRUAL_JOURNAL_INVALID"
  | "BILL_INVALID" | "BILL_LINK_INVALID" | "ENTRY_OVERLINKED" | "BILL_OVERPAID_ON_DATE" | "BILL_CANCELLED_WITH_PAYMENTS"
  | "PREPAID_INVALID" | "PREPAID_AND_BILL_LINKED" | "PREPAID_BELOW_AMORTIZED";
export type AccrualDiagnosticSeverity = "ERROR" | "WARNING";
export interface AccrualDiagnostic {
  code: AccrualDiagnosticCode;
  severity: AccrualDiagnosticSeverity;
  /** Sumber jurnal yang terdampak (untuk tampilan & daftar periksa). */
  source: AccrualSource;
  sourceId: string;
  /** Nomor/label sumber (INV-…, NK-…, TP-…, JA-…, keterangan entri). */
  label: string;
  /** Tanggal kejadian yang bermasalah — daftar periksa tutup buku memakai diagnostik ERROR bertanggal ≤ akhir bulan. */
  date: string;
  message: string;
  /** PLAN_MISSING / PLAN_INVALID (bentuk lama). */
  invoiceId?: string; invoiceLabel?: string; itemId?: string; lineNo?: number;
}
export type DataIssue = Omit<AccrualDiagnostic, "severity">;
/**
 * Penerima masalah data bisnis. Mode `diagnose` (dipakai SEMUA pemanggil produksi): dicatat sebagai diagnostik ERROR, pemanggil melanjutkan dengan
 * perlakuan aman. Mode ketat (bawaan, kompatibel dengan test lama §2.4): `throw new Error(message)` persis seperti sebelum P0-2.
 */
export type IssueSink = (issue: DataIssue) => void;
export function issueSink(diagnose: boolean, out: AccrualDiagnostic[]): IssueSink {
  return (issue) => {
    if (!diagnose) throw new Error(issue.message);
    out.push({ ...issue, severity: "ERROR" });
  };
}
/** Diagnostik ERROR bertanggal ≤ d (daftar periksa tutup buku, spanduk laporan). */
export const errorDiagnostics = (ds: readonly AccrualDiagnostic[], d?: string): AccrualDiagnostic[] =>
  ds.filter((x) => x.severity === "ERROR" && (d === undefined || x.date <= d));

export type ItemMovementKind = "ISSUE_RECOGNIZED" | "ISSUE_DEFERRED" | "RECOGNIZE" | "CREDIT_NOTE" | "CREDIT_NOTE_CANCEL" | "CANCEL";
/**
 * Mutasi porsi DPP satu baris invoice (positif). ISSUE_DEFERRED dan CREDIT_NOTE_CANCEL (nota kredit dibatalkan) menambah sisa ditangguhkan;
 * RECOGNIZE/CREDIT_NOTE/CANCEL menguranginya.
 */
export interface ItemMovement { date: string; kind: ItemMovementKind; amount: number }
/** Pengaruh satu mutasi pada sisa ditangguhkan baris (bertanda). */
export const deferredDelta = (m: ItemMovement): number =>
  m.kind === "ISSUE_DEFERRED" || m.kind === "CREDIT_NOTE_CANCEL" ? m.amount : m.kind === "ISSUE_RECOGNIZED" ? 0 : -m.amount;

export interface ItemTrack {
  itemId: string;
  invoiceId: string;
  lineNo: number;
  /** Porsi DPP baris (d_i). */
  dpp: number;
  movements: ItemMovement[];
}

export const asGlLines = (lines: readonly AccrualLine[]): GlLine[] =>
  // Aman: fungsi laporan hanya membaca tanggal/akun/debit/kredit; `source` diteruskan apa adanya untuk tampilan (superset GlSource).
  lines as unknown as GlLine[];

/** Nama sumber untuk rincian diagnostik (daftar periksa, reconcile). */
export const DIAGNOSTIC_SOURCE_NAME: Partial<Record<AccrualSource, string>> = {
  INVOICE_ISSUE: "Invoice", INVOICE_PAYMENT: "Pembayaran invoice", CREDIT_NOTE: "Nota kredit", ACCRUAL_JOURNAL: "Jurnal akrual",
  BILL: "Tagihan pemasok", CASH_ENTRY: "Entri kas", PREPAID_AMORTIZATION: "Jadwal prabayar",
};
/** "<pesan> (<tanggal>)"; pesan yang belum menyebut labelnya diawali "<sumber> <label>:". */
export const describeDiagnostic = (d: AccrualDiagnostic): string =>
  d.message.includes(d.label) ? `${d.message} (${d.date})` : `${DIAGNOSTIC_SOURCE_NAME[d.source] ?? d.source} ${d.label}: ${d.message} (${d.date})`;
