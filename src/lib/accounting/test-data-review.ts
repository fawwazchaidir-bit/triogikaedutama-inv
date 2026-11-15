/**
 * Penandaan "DATA UJI — SUDAH DIPERIKSA" untuk pembayaran lama — aturan kelayakan MURNI (tanpa IO), SATU-SATUNYA definisi bagi server (menolak/menyimpan), mesin pemeriksaan
 * (menentukan yang masih perlu tindakan dan mendeteksi keputusan yang kedaluwarsa), skrip audit, dan dialog di layar. Pagar basis data (trigger) memeriksa ulang syarat yang sama.
 *
 * Latar belakang: transaksi percobaan awal (pembayaran yang lalu dibalik pada hari yang sama, invoice dibatalkan "CONTOH SAJA", tidak ada uang bergerak) tidak punya rekening,
 * sehingga terus tampil sebagai "tanpa akun — perlu tindakan" padahal tidak ada yang perlu dialokasikan. Mengalokasikannya ke rekening sembarang akan MENGARANG pergerakan uang;
 * menandainya sebagai data uji hanya MENUTUP PEMERIKSAAN (tidak mengubah pembukuan sedikit pun).
 *
 * Cakupan awal sengaja sempit — hanya kasus seperti invoice 00434: SEMUA syarat di bawah harus terpenuhi. Pembayaran yang netral saja, atau invoice yang dibatalkan saja, atau
 * pembayaran yang sudah dibalik saja TIDAK otomatis terbukti sebagai data uji: yang menyatakan adalah Finance Manager/Administrator (konfirmasi + alasan), bukan sistem.
 */

export type TestDataCheckCode =
  | "PAYMENT_ROW" | "INVOICE_CANCELLED" | "HAS_REVERSAL" | "NEUTRAL" | "SAME_DATE" | "PAYMENT_NO_ACCOUNT" | "REVERSAL_NO_ACCOUNT" | "NO_ACTIVE_REFUND" | "NO_BANK_MATCH";

export interface TestDataRowFacts {
  entryType: string;
  /** YYYY-MM-DD */
  date: string;
  amount: number;
  withholding: number;
  vat: number;
  accountId: string | null;
}

export interface TestDataFacts {
  invoiceStatus: string;
  payment: TestDataRowFacts;
  /** Pembalik yang menunjuk pembayaran ini LANGSUNG (reversesPaymentId); null = belum dibalik. */
  reversal: TestDataRowFacts | null;
  /** Refund atas pembayaran ini yang belum dibatalkan. */
  activeRefunds: number;
  /** Pencocokan mutasi bank (rekening koran draft/final) pada pembayaran / pembaliknya. */
  bankMatches: { payment: number; reversal: number };
}

export interface TestDataCheck {
  code: TestDataCheckCode;
  ok: boolean;
  /** Syarat (dibaca pengguna). */
  label: string;
  /** Keadaan sebenarnya yang ditemukan di data. */
  detail: string;
}

export interface TestDataEligibility {
  eligible: boolean;
  checks: TestDataCheck[];
  /** Hanya yang gagal (alasan penolakan, siap ditampilkan). */
  failures: TestDataCheck[];
}

const INVOICE_STATUS_LABEL: Record<string, string> = { DRAFT: "Draft", SUBMITTED: "Diajukan", ISSUED: "Diterbitkan", CANCELLED: "Dibatalkan" };
const rp = (n: number) => `${n < 0 ? "-" : ""}Rp${Math.abs(n).toLocaleString("id-ID")}`;
const acct = (id: string | null) => (id ? "sudah berakun kas/bank" : "belum berakun kas/bank");

export function evaluateTestDataEligibility(f: TestDataFacts): TestDataEligibility {
  const checks: TestDataCheck[] = [];
  const add = (code: TestDataCheckCode, ok: boolean, label: string, detail: string) => checks.push({ code, ok, label, detail });
  const r = f.reversal;

  add("PAYMENT_ROW", f.payment.entryType === "PAYMENT" && f.payment.amount > 0, "Yang ditandai adalah baris pembayaran (uang masuk), bukan pembalik atau refund",
    f.payment.entryType === "PAYMENT" ? (f.payment.amount > 0 ? `Pembayaran ${rp(f.payment.amount)}` : "Nilai pembayaran bukan angka positif") : `Baris bertipe ${f.payment.entryType}`);
  add("INVOICE_CANCELLED", f.invoiceStatus === "CANCELLED", "Invoice sudah DIBATALKAN", `Status invoice: ${INVOICE_STATUS_LABEL[f.invoiceStatus] ?? f.invoiceStatus}`);
  add("HAS_REVERSAL", r !== null, "Pembayaran punya pembalik yang menunjuknya langsung", r ? `Pembalik tanggal ${r.date} ${rp(r.amount)}` : "Belum ada pembalik");
  if (r) {
    const dAmount = f.payment.amount + r.amount, dWh = f.payment.withholding + r.withholding, dVat = f.payment.vat + r.vat;
    add("NEUTRAL", dAmount === 0 && dWh === 0 && dVat === 0, "Pembayaran dan pembalik saling meniadakan — uang, PPh yang dipotong, dan PPN",
      dAmount === 0 && dWh === 0 && dVat === 0
        ? `Neto uang ${rp(0)}, PPh ${rp(0)}, PPN ${rp(0)}`
        : `Tidak netral: selisih uang ${rp(dAmount)}, PPh ${rp(dWh)}, PPN ${rp(dVat)}`);
    add("SAME_DATE", f.payment.date === r.date, "Tanggal pembayaran dan tanggal pembalik sama",
      f.payment.date === r.date ? `Keduanya ${f.payment.date}` : `Pembayaran ${f.payment.date}, pembalik ${r.date}`);
  } else {
    add("NEUTRAL", false, "Pembayaran dan pembalik saling meniadakan — uang, PPh yang dipotong, dan PPN", "Tidak ada pembalik untuk dibandingkan");
    add("SAME_DATE", false, "Tanggal pembayaran dan tanggal pembalik sama", "Tidak ada pembalik untuk dibandingkan");
  }
  add("PAYMENT_NO_ACCOUNT", f.payment.accountId === null, "Pembayaran asli TIDAK punya akun kas/bank", `Pembayaran asli ${acct(f.payment.accountId)}`);
  add("REVERSAL_NO_ACCOUNT", r !== null && r.accountId === null, "Pembalik juga TIDAK punya akun kas/bank", r ? `Pembalik ${acct(r.accountId)}` : "Tidak ada pembalik");
  add("NO_ACTIVE_REFUND", f.activeRefunds === 0, "Tidak ada refund yang masih berlaku", f.activeRefunds === 0 ? "Tidak ada refund aktif" : `${f.activeRefunds} refund masih berlaku — uang keluar dicatat, bertentangan dengan klaim data uji`);
  const bm = f.bankMatches.payment + f.bankMatches.reversal;
  add("NO_BANK_MATCH", bm === 0, "Tidak ada pencocokan mutasi bank pada pembayaran maupun pembaliknya",
    bm === 0 ? "Tidak ada yang dicocokkan dengan rekening koran" : `Ada ${bm} pencocokan mutasi bank (pembayaran ${f.bankMatches.payment}, pembalik ${f.bankMatches.reversal}) — bertentangan dengan klaim tidak ada uang berpindah`);

  const failures = checks.filter((c) => !c.ok);
  return { eligible: failures.length === 0, checks, failures };
}

/** Pernyataan yang harus dicentang (disimpan apa adanya pada jejak keputusan). */
export const TEST_DATA_CONFIRMATION = "Saya memastikan transaksi ini hanya data uji dan tidak ada uang yang benar-benar berpindah.";

/** Kalimat penjelas di dialog: penandaan ini hanya menutup pemeriksaan. */
export const TEST_DATA_SCOPE_STATEMENT =
  "Penandaan ini HANYA menutup pemeriksaan Finance atas transaksi ini. Tidak ada angka pembukuan yang berubah: pembayaran dan pembaliknya tetap tersimpan apa adanya, rekening tidak diisi, " +
  "dan tidak ada pembayaran, refund, jurnal, atau pembalikan baru. Saldo bank, akun penampung 1-1450, pendapatan, PPN, PPh, status invoice, dan PDF invoice tidak berubah.";

/** Keadaan penandaan pada satu pembayaran. */
export type TestDataState =
  /** belum pernah ditandai */
  | "NONE"
  /** penandaan berlaku dan syaratnya MASIH terpenuhi */
  | "REVIEWED"
  /** penandaan terakhir, tetapi syarat sudah TIDAK terpenuhi lagi → tidak dianggap selesai */
  | "STALE"
  /** pernah ditandai lalu dibuka kembali (riwayat tersimpan; pemeriksaan kembali terbuka) */
  | "REOPENED";

export interface TestDataDecisionLike { action: "MARK" | "REOPEN" }

/** Keadaan dari keputusan TERBARU (append-only: yang terbaru berlaku) dan hasil kelayakan saat ini. */
export function deriveTestDataState(decisions: readonly TestDataDecisionLike[], eligibleNow: boolean): TestDataState {
  const latest = decisions[decisions.length - 1];
  if (!latest) return "NONE";
  if (latest.action === "REOPEN") return "REOPENED";
  return eligibleNow ? "REVIEWED" : "STALE";
}

/**
 * Kelompok pemeriksaan yang DITUTUP oleh penandaan yang masih berlaku. Hanya dua, dan hanya untuk pembayaran tanpa akun:
 * "tanpa akun" dan "sebelum/tepat saldo awal" (keduanya akibat tidak adanya akun). Kelompok lain — mis. "mungkin sudah dicatat juga sebagai penerimaan lain" — TIDAK ikut tertutup.
 */
export const TEST_DATA_RESOLVES = ["NO_ACCOUNT", "OPENING"] as const;
