/**
 * Pembayaran invoice: RIWAYAT TRANSAKSI vs UANG YANG DIHITUNG SEBAGAI KAS — aturan MURNI (tanpa IO), SATU-SATUNYA definisi bagi Arus Kas, Rekap Pembayaran, Rekap Bulanan, dan Dashboard.
 *
 * Kenapa dipisah: tabel pembayaran adalah RIWAYAT (pembayaran, pembalikan, refund, DP) dan menjumlahkannya menurut tanggal menghasilkan "neto riwayat". Buku kas memakai aturan tambahan
 * sehingga tidak semua baris riwayat dihitung sebagai uang pada saldo rekening:
 *   • pembayaran/DP bertanggal SEBELUM saldo awal akunnya  → diperlakukan sebagai bagian saldo awal (belum tentu terbukti), TIDAK dihitung di periode pembukuan;
 *   • pembayaran yang BELUM BERAKUN                         → belum berada di saldo rekening mana pun (pendapatannya lewat akun penampung 1-1450);
 *   • pembalikan SALAH CATAT atas pembayaran pra-pembukuan   → dilewati bersama aslinya (netral; lihat reversal.ts).
 * Contoh invoice 01151 (9–12 Nov): neto riwayat = 0 (dua pembayaran, dua pembalikan), tetapi buku menghitung +Rp19.500.000 karena pembayaran pra-pembukuan dan pembalikan salah catatnya dilewati.
 *
 * Ruang lingkup: HANYA pembayaran invoice. Buku kas juga memuat penerimaan lain, pengeluaran, dan transfer — bandingkan "dihitung sebagai kas" dengan baris "Penerimaan dari invoice"
 * pada Arus Kas (ruang lingkup yang sama), bukan dengan saldo/mutasi seluruh buku kas.
 */
export type PaymentBookStatus = "COUNTED" | "BEFORE_OPENING" | "NO_ACCOUNT" | "SKIPPED_REVERSAL";
export type NotCountedStatus = Exclude<PaymentBookStatus, "COUNTED">;

export const PAYMENT_BOOK_STATUS_LABEL: Record<PaymentBookStatus, string> = {
  COUNTED: "Dihitung sebagai kas",
  BEFORE_OPENING: "Sebelum saldo awal akun",
  NO_ACCOUNT: "Belum berakun",
  SKIPPED_REVERSAL: "Pembalikan salah catat (dilewati)",
};

export const NOT_COUNTED_ORDER: readonly NotCountedStatus[] = ["BEFORE_OPENING", "NO_ACCOUNT", "SKIPPED_REVERSAL"];

export interface PaymentCashFact {
  /** tanggal pembayaran (YYYY-MM-DD) */
  date: string;
  accountId: string | null;
  /** pembalikan salah catat yang dilewati buku (lihat loadExcludedReversalIds) */
  excluded?: boolean;
}

/** Tanggal saldo awal per akun kas/bank (id → YYYY-MM-DD). */
export type AccountOpenings = ReadonlyMap<string, string>;

/** Nasib satu baris pembayaran di buku. Urutan pemeriksaan = aturan Arus Kas (`buildCashFlow`). */
export function classifyPaymentForBook(p: PaymentCashFact, openings: AccountOpenings): PaymentBookStatus {
  if (p.excluded) return "SKIPPED_REVERSAL";
  if (!p.accountId) return "NO_ACCOUNT";
  const opening = openings.get(p.accountId);
  if (opening === undefined) return "NO_ACCOUNT"; // akun tidak dikenal = tidak dapat dihitung di saldo mana pun
  return p.date >= opening ? "COUNTED" : "BEFORE_OPENING";
}

export const isCountedAsCash = (p: PaymentCashFact, openings: AccountOpenings): boolean => classifyPaymentForBook(p, openings) === "COUNTED";

export interface PaymentCashBucket { count: number; amount: number }

export interface PaymentCashSummary {
  /** Neto RIWAYAT: jumlah semua baris (pembayaran +, pembalikan/refund −). Angka inilah yang dulu berlabel "penerimaan kas". */
  history: number;
  /** Bagian yang DIHITUNG sebagai kas di buku (lingkup: pembayaran invoice saja). */
  counted: PaymentCashBucket;
  /** Bagian yang tidak dihitung, dipisah menurut sebabnya. history = counted + Σ notCounted. */
  notCounted: Record<NotCountedStatus, PaymentCashBucket>;
  /** history − counted.amount: selisih yang harus dijelaskan bila riwayat dibandingkan dengan buku kas. */
  difference: number;
}

export const emptyPaymentCashSummary = (): PaymentCashSummary => ({
  history: 0,
  counted: { count: 0, amount: 0 },
  notCounted: { BEFORE_OPENING: { count: 0, amount: 0 }, NO_ACCOUNT: { count: 0, amount: 0 }, SKIPPED_REVERSAL: { count: 0, amount: 0 } },
  difference: 0,
});

/** Tambahkan satu baris yang sudah diklasifikasikan ke ringkasan (mengubah `s`). */
export function addToPaymentCashSummary(s: PaymentCashSummary, amount: number, status: PaymentBookStatus): PaymentCashSummary {
  s.history += amount;
  const bucket = status === "COUNTED" ? s.counted : s.notCounted[status];
  bucket.count += 1;
  bucket.amount += amount;
  s.difference = s.history - s.counted.amount;
  return s;
}

export function summarizePaymentCash(items: readonly { amount: number; status: PaymentBookStatus }[]): PaymentCashSummary {
  const s = emptyPaymentCashSummary();
  for (const it of items) addToPaymentCashSummary(s, it.amount, it.status);
  return s;
}

/** Jumlah semua yang TIDAK dihitung (= history − counted). */
export const notCountedTotal = (s: PaymentCashSummary): number => NOT_COUNTED_ORDER.reduce((a, k) => a + s.notCounted[k].amount, 0);
