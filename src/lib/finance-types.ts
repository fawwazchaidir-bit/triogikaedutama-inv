/** DTO modul keuangan (basis kas). Nominal = bilangan bulat Rupiah. */
import type { CashFlowSectionValue, CoaTypeValue } from "./accounting/coa-seed";
import type { SettlementReviewDto } from "./integration/settlement-review";

export interface CoaAccountDto {
  id: string; code: string; name: string; type: CoaTypeValue; section: CashFlowSectionValue;
  manualEntry: boolean; isSystem: boolean; isActive: boolean;
  /** Sudah dipakai entri kas atau dipetakan ke akun kas/bank (kode & jenis terkunci). */
  inUse: boolean;
}

export interface CashAccountDto {
  id: string; name: string; kind: "KAS" | "BANK"; coaAccountId: string; coaCode: string; coaName: string;
  isDefault: boolean; isActive: boolean; openingBalance: number; openingDate: string; notes: string | null;
  /** Saldo per hari ini (saldo awal + mutasi sejak tanggal saldo awal). */
  balance: number;
  hasMovements: boolean;
}

/** `isDefault` hanya SARAN di layar (tidak pernah dipakai diam-diam oleh server); `openingDate` dipakai UI untuk memperingatkan tanggal sebelum/sama dengan saldo awal. */
export interface CashAccountOptionDto { id: string; name: string; kind: "KAS" | "BANK"; isDefault: boolean; openingDate: string }

export interface CashEntryDto {
  id: string; entryType: "ENTRY" | "REVERSAL"; reversesEntryId: string | null; reversedByEntryId: string | null;
  entryDate: string; direction: "IN" | "OUT"; amount: number;
  cashAccountId: string; cashAccountName: string;
  counterAccountId: string; counterCode: string; counterName: string; counterType: CoaTypeValue;
  description: string; payee: string | null; reference: string | null; proofFileId: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED"; reason: string | null;
  createdById: string; createdByName: string; createdAt: string;
  approvedByName: string | null; approvedAt: string | null;
  rejectedByName: string | null; rejectedAt: string | null; rejectionReason: string | null;
  /** Bagian dari pasangan KOREKSI (pembalik/pengganti): tidak ada uang yang bergerak. */
  isCorrection: boolean;
  /** Jadwal prabayar berlaku (seq terbesar, WP-08); null = tidak berjadwal. */
  prepaid: { seq: number; coverageStart: string; coverageEnd: string; amount: number } | null;
  /** Entri tertaut tagihan pemasok (WP-07) — tidak dapat diberi jadwal prabayar. */
  billLinked: boolean;
}

export interface CashTransferDto {
  id: string; entryType: "ENTRY" | "REVERSAL"; reversesTransferId: string | null; reversedByTransferId: string | null;
  transferDate: string; fromAccountId: string; fromName: string; toAccountId: string; toName: string; amount: number;
  description: string | null; reference: string | null; reason: string | null; createdByName: string; createdAt: string;
}

// ───────────────────────────── Pembalikan atas pembayaran pra-saldo-awal ─────────────────────────────
/** Satu pembalikan pembayaran yang pembayaran ASLINYA bertanggal sebelum saldo awal akunnya (buku melewati yang asli, tetapi pembaliknya dihitung). */
export interface ReversalReviewDto {
  reversalId: string;
  invoiceId: string; invoiceNumber: string | null; customerName: string;
  accountId: string; accountName: string; openingDate: string;
  original: { id: string; date: string; amount: number; withholding: number; vat: number; method: string; reference: string | null };
  reversal: { date: string; amount: number; withholding: number; vat: number; reason: string | null; recordedByName: string };
  /** Keputusan Finance yang berlaku (null = belum diputuskan: pembalik tetap dihitung seperti biasa, tetapi ditandai). */
  decision: { kind: "RECORDING_ERROR" | "MONEY_MOVED"; reason: string; decidedByName: string; decidedAt: string } | null;
  /** Riwayat keputusan (terlama → terbaru); tidak pernah dihapus. */
  history: { kind: "RECORDING_ERROR" | "MONEY_MOVED"; reason: string; decidedByName: string; decidedAt: string }[];
  /** Pembalik sedang dilewati buku (keputusan berlaku = salah catat). */
  excluded: boolean;
  /** Bukti uang nyata: pembalik sudah dicocokkan dengan mutasi bank → tidak boleh dinyatakan salah catat. */
  matchedToBank: { statementStatus: "DRAFT" | "FINALIZED"; periodStart: string; periodEnd: string } | null;
  /** Pembayaran lain yang masih berlaku pada invoice yang sama, dicatat sesudah pembayaran asal (kandidat pembayaran pengganti) beserta status cocok banknya. */
  replacements: { id: string; date: string; amount: number; reference: string | null; matchedToBank: boolean }[];
  /** SARAN (tidak pernah diterapkan otomatis): dari bukti yang ada — pencocokan bank ⇒ uang nyata; pembayaran pengganti bernominal sama tanpa mutasi bank untuk pembalik ⇒ pola salah catat. */
  suggestion: { kind: "RECORDING_ERROR" | "MONEY_MOVED"; why: string } | null;
  /** Perubahan angka bila pembalik dinyatakan SALAH CATAT (dilewati) dibanding dihitung: saldo akun sejak tanggal pembalik, pendapatan, PPN keluaran, PPh dipotong. */
  impactIfRecordingError: { cash: number; revenue: number; vat: number; withholding: number };
  /** Mengubah status dihitung/dilewati dikunci (periode ditutup atau rekonsiliasi FINAL terdampak); keputusan tanpa perubahan status tetap boleh. */
  effectLock: { blocked: boolean; reason: string | null };
}

// ───────────────────────────── Pemeriksaan pembayaran lama (Tahap 2) ─────────────────────────────
export type PaymentCheckFlag = "NO_ACCOUNT" | "ACCOUNT_UNPROVEN" | "BEFORE_OPENING" | "AT_OPENING" | "HAS_REVERSAL" | "HAS_REFUND" | "POSSIBLE_DUPLICATE"
  /** [R7-C2, #113] Pembayaran web yang belum muncul di laporan settlement Midtrans: BELUM TERBUKTI (peringatan; tidak menahan tutup buku). */
  | "SETTLEMENT_PENDING"
  /** [R7-C2, #113] Laporan settlement memuat pembayaran web ini tetapi berbeda (nominal/status/transaksi): temuan yang harus ditinjau (masuk `needsAttention`). */
  | "SETTLEMENT_MISMATCH";
/** Lima kelompok pemeriksaan: 1 tanpa akun · 2 rekening mungkin salah · 3 sebelum/tepat saldo awal · 4 ada pembalikan/refund · 5 mungkin sudah dicatat sebagai penerimaan lain. */
export type PaymentCheckCategory = "NO_ACCOUNT" | "ACCOUNT" | "OPENING" | "REVERSAL_REFUND" | "DUPLICATE";
export type PaymentCheckKindValue = "ALLOCATE" | "CONFIRM_ACCOUNT" | "CONFIRM_IN_OPENING" | "CONFIRM_OPENING_EXCLUDES" | "CONFIRM_NOT_DUPLICATE";

export interface PaymentCheckItemDto {
  paymentId: string; invoiceId: string; invoiceNumber: string | null; customerName: string; invoiceStatus: string;
  date: string; amount: number; withholding: number; vat: number; method: string; reference: string | null; isDownPayment: boolean;
  accountId: string | null; accountName: string | null; accountKind: "KAS" | "BANK" | null; accountOpeningDate: string | null; accountActive: boolean | null;
  flags: PaymentCheckFlag[];
  /** Bukti rekening: tercocok mutasi bank, dikonfirmasi Finance, belum terbukti (NONE), atau belum berakun (N/A). */
  /**
   * Pembayaran asal integrasi (web utama) terbukti HANYA bila dicocokkan dengan laporan settlement Midtrans (R7-C2, #113): EXTERNAL = COCOK;
   * EXTERNAL_PENDING = belum dicocokkan (menunggu settlement; belum terbukti); EXTERNAL_MISMATCH = SELISIH (harus ditinjau).
   */
  accountProof: "BANK_MATCHED" | "CONFIRMED" | "EXTERNAL" | "EXTERNAL_PENDING" | "EXTERNAL_MISMATCH" | "NONE" | "N/A";
  /** Kelompok yang masih perlu tindakan (bendera tanpa konfirmasi/alokasi yang memenuhi). Kosong = tidak ada yang perlu dikerjakan. */
  open: PaymentCheckCategory[];
  /** Penjelasan per bendera (bahasa awam, memuat bukti). */
  notes: string[];
  evidence: {
    /** Tercocok dengan mutasi bank pada akunnya (bukti kuat rekening benar). */
    matchedToBank: { statementStatus: "DRAFT" | "FINALIZED"; periodStart: string; periodEnd: string; accountName: string } | null;
    /** Mutasi bank bernominal sama (±5 hari) yang belum tercocok pada AKUN LAIN — petunjuk salah rekening. */
    otherAccountLines: { accountName: string; date: string; description: string }[];
    /** Pembayaran lain pada invoice yang sama memakai akun berbeda. */
    otherAccountsOnInvoice: string[];
    /** Penerimaan lain (entri kas masuk) bernominal sama ±7 hari. */
    similarEntries: { id: string; date: string; accountName: string; description: string; status: string }[];
    reversal: { id: string; date: string; amount: number } | null;
    /** Riwayat refund atas pembayaran ini. `reversed` = refund sudah dibatalkan (dibalik): tidak dihitung dalam `refundNet`. */
    refunds: { date: string; amount: number; withholding: number; accountName: string | null; reversed: boolean }[];
    /** Uang yang BENAR-BENAR keluar sebagai refund setelah dikurangi refund yang dibatalkan, dan PPh dipotong yang dibatalkan (refund khusus PPh). */
    refundNet: { money: number; withholding: number };
  };
  /** Tindakan yang sudah tercatat (append-only). */
  checks: { kind: PaymentCheckKindValue; accountName: string | null; reason: string; byName: string; at: string }[];
  /** Penandaan "data uji — sudah diperiksa" (kasus seperti invoice 00434): keadaan, syarat kelayakan SAAT INI, dan seluruh riwayat keputusan. */
  testData: TestDataReviewDto;
  /** Status pencocokan settlement Midtrans untuk pembayaran asal web (R7-C2, #113); null untuk pembayaran biasa. */
  settlement: PaymentCheckSettlementDto | null;
  /** Perlu perhatian Finance: masih ada kelompok terbuka, ATAU penandaan data uji tidak berlaku lagi (syarat berubah), ATAU pembayaran web SELISIH dengan laporan settlement. */
  needsAttention: boolean;
}

export interface PaymentCheckSettlementDto {
  status: "BELUM_DICOCOKKAN" | "COCOK" | "SELISIH";
  reasonCode: string | null; reasonLabel: string | null; reasonDetail: string | null;
  matchedAt: string | null; settlementDate: string | null;
  /** Catatan tinjauan (R7-E8, #121): `review` = catatan terbaru yang masih menutup keadaan sekarang; `reviews` = semua catatan (terbaru di atas). Hanya tampilan: tidak mengubah angka pemeriksaan. */
  review: SettlementReviewDto | null; reviews: SettlementReviewDto[];
}

export type TestDataStateValue = "NONE" | "REVIEWED" | "STALE" | "REOPENED";
export interface TestDataCheckDto { code: string; ok: boolean; label: string; detail: string }
export interface TestDataDecisionDto { action: "MARK" | "REOPEN"; reason: string; byName: string; at: string; confirmed: boolean; confirmation: string | null }
export interface TestDataReviewDto {
  state: TestDataStateValue;
  /** Syarat kelayakan dibaca ulang dari data SAAT INI (bukan dari keputusan lama). */
  eligibility: { eligible: boolean; checks: TestDataCheckDto[] };
  /** Pembalik yang menunjuk pembayaran ini langsung (fakta untuk dialog). null = belum dibalik. */
  reversal: { id: string; date: string; amount: number; withholding: number; vat: number; hasAccount: boolean } | null;
  /** Seluruh keputusan (lama → baru). Keputusan lama TIDAK dihapus ketika dibuka kembali. */
  decisions: TestDataDecisionDto[];
  /** Penandaan yang sedang berlaku (null bila tidak ada, sudah dibuka kembali, atau belum pernah ditandai). */
  current: TestDataDecisionDto | null;
}

export interface PaymentCheckSummary {
  total: number;
  /** Perlu tindakan (belum dikonfirmasi/dialokasikan). Kelompok "pembalikan/refund" selalu 0: hanya informasi. */
  openByCategory: Record<PaymentCheckCategory, number>;
  /** Jumlah pembayaran yang BERBENDERA pada kelompok itu (termasuk yang sudah ditangani / hanya informasi) — dipakai kartu ringkasan. */
  flaggedByCategory: Record<PaymentCheckCategory, number>;
  /** Pembayaran yang perlu perhatian (kelompok terbuka ATAU penandaan data uji tidak berlaku lagi). */
  open: number;
  /** Penandaan data uji: berlaku dan syaratnya masih terpenuhi / tidak berlaku lagi (syarat berubah) / pernah dibuka kembali / memenuhi syarat tetapi belum ditandai. */
  testData: { reviewed: number; stale: number; reopened: number; eligibleUnreviewed: number };
  /** Pembayaran asal web menurut pencocokan settlement Midtrans (R7-C2): `pending` = peringatan (belum terbukti), `mismatch` = temuan (dihitung juga di `open`), `matched` = terbukti. */
  settlement: { pending: number; mismatch: number; matched: number };
}

export interface AllocationHold { code: "TEST_DATA_REVIEWED" | "ACCOUNT_INACTIVE" | "BEFORE_OPENING" | "PERIOD_CLOSED" | "RECON_FINAL" | "ALREADY_ALLOCATED" | "NOT_ALLOCATABLE" | "CLEARING_ACCOUNT_PAYMENT_NOT_WEB"; message: string }
export interface AllocationWarning { code: "AT_OPENING" | "POSSIBLE_DUPLICATE" | "METHOD_KIND" | "NO_BANK_EVIDENCE" | "BANK_EVIDENCE" | "REFUND_OTHER_ACCOUNT" | "DRAFT_RECON"; message: string; requires?: "confirmOpeningDate" | "notDuplicateReason" }
export interface AllocationPreview {
  paymentId: string; accountId: string; accountName: string;
  /** Baris yang akan diisi akunnya (pembayaran + pembaliknya bila ada). */
  rows: { id: string; type: "PAYMENT" | "REVERSAL"; date: string; amount: number }[];
  holds: AllocationHold[]; warnings: AllocationWarning[];
  /** true bila tidak ada penahan (peringatan yang mensyaratkan konfirmasi tetap harus dipenuhi). */
  allowed: boolean;
  impact: { accountBalanceDelta: number; accountBalanceBefore: number; accountBalanceAfter: number; unallocatedDelta: number; revenueDelta: number; vatDelta: number; note: string };
  /** Pemeriksaan ulang saat menyimpan memakai token ini: bila keadaan berubah sejak pratinjau → ditolak (pratinjau kedaluwarsa). */
  token: string;
}

/** Pemeriksaan DP sebuah invoice: rekening yang benar-benar menerima, dan apakah nilainya sudah termasuk saldo awal. DP TIDAK otomatis perlu dicatat ulang sebagai uang masuk. */
export interface InvoiceDpCheckDto {
  invoiceId: string; invoiceNumber: string | null; customerName: string; dpAmount: number;
  payments: {
    paymentId: string; date: string; amount: number; accountName: string | null; accountOpeningDate: string | null;
    /** sebelum | tepat | sesudah saldo awal akun (null = belum berakun). */
    openingRelation: "BEFORE" | "AT" | "AFTER" | null;
    /** Dampak pada buku: saldo rekening · hanya akun penampung 1-1450 (belum berakun; masuk pendapatan, belum masuk saldo rekening mana pun) · dilewati (sebelum saldo awal akun) · dibalik. */
    bookEffect: "ACCOUNT_BALANCE" | "UNALLOCATED_ONLY" | "SKIPPED_BEFORE_OPENING" | "REVERSED";
    countedInBooks: boolean;
    /** Konfirmasi Finance bahwa DP ini sudah termasuk saldo awal rekeningnya (jejak CONFIRM_IN_OPENING); null = belum dikonfirmasi. */
    confirmedInOpening: { byName: string; at: string; reason: string } | null;
    reversed: boolean;
    bankLines: { accountName: string; date: string; amount: number; description: string; matched: boolean }[];
    conclusion: string;
  }[];
  declaredAtDraft: { date: string | null; accountName: string | null } | null;
  notes: string[];
}

// ───────────────────────────── Pengecualian integrasi (kotak masuk Finance) ─────────────────────────────

export type IntegrationExceptionStatus = "OPEN" | "RESOLVED" | "DISMISSED";

/**
 * Satu pembayaran peserta dari web utama yang ditolak aturan pembukuan. Data pribadi sengaja minimal: nama & email peserta (agar Finance tahu siapa),
 * program, nominal, dan waktu — tanpa telepon, instansi, atau kode promo; badan permintaan lengkap tetap tersimpan di server untuk "Proses ulang".
 */
export interface IntegrationExceptionDto {
  id: string;
  status: IntegrationExceptionStatus;
  /** Kode mesin alasan penolakan terakhir (mis. BOOKS_CLOSED). */
  reason: string;
  reasonLabel: string;
  /** Penyebab dan cara memperbaiki (Indonesia), dari katalog alasan. */
  cause: string;
  fix: string;
  /** true bila "Proses ulang" dapat berhasil setelah penyebabnya diperbaiki di FMS (bukan perbaikan di web utama). */
  fixableInFms: boolean;
  /** Pesan penolakan terakhir dari FMS. */
  message: string;
  orderId: string;
  externalId: string;
  clientId: string;
  clientName: string;
  /** Kredensial sudah dicabut → tidak dapat diproses ulang (hanya ditandai selesai). */
  clientRevoked: boolean;
  /** Kredensial tidak lagi berscope `participant-payments:write` (R7-C7(a)) → tidak dapat diproses ulang, hanya ditandai selesai. */
  clientScopeMissing: boolean;
  participantName: string | null;
  participantEmail: string | null;
  programTitle: string | null;
  /** Jenis (dp/penuh/pelunasan) dan nominal PROGRAM yang dilaporkan (tanpa biaya layanan). */
  kind: string | null;
  amount: number | null;
  totalBill: number | null;
  /** Waktu pembayaran menurut web (ISO-8601 dengan offset, apa adanya). */
  paidAt: string | null;
  attempts: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  resolvedByName: string | null;
  /** PROCESSED = berhasil diproses (kiriman ulang web / Proses ulang); DISMISSED = ditandai selesai oleh Finance. */
  resolution: "PROCESSED" | "DISMISSED" | null;
  resolutionNote: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  /** Hanya OPEN, kredensialnya masih aktif, dan masih berscope tulis. */
  canReprocess: boolean;
}

export interface IntegrationExceptionPage {
  items: IntegrationExceptionDto[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  /** Jumlah per status (tanpa memandang filter alasan/pencarian) — untuk tab. */
  counts: Record<IntegrationExceptionStatus, number>;
}

export interface IntegrationReprocessResultDto {
  exception: IntegrationExceptionDto;
  invoiceId: string;
  invoiceNumber: string | null;
  /** true bila pembayaran ini ternyata SUDAH tercatat sebelumnya (kiriman ulang web / Proses ulang lain) — tidak dicatat dua kali. */
  alreadyRecorded: boolean;
}
