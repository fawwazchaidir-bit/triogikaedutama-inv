import { classifyStatus, isFraudAccept, normalizeHeader, type SettlementCsvRow } from "./settlement-csv";

/**
 * ═══════════ PENCOCOKAN SETTLEMENT MIDTRANS — ATURAN KEPUTUSAN (R7-C2; keputusan CEO #113) — fungsi MURNI, tanpa DB ═══════════
 * Satu pembayaran web dicatat FMS dengan nominal BRUTO yang di-charge Midtrans (`grossAmount` = nominal program + biaya layanan), order id, dan id transaksi.
 * Laporan settlement Midtrans memuat baris-baris untuk transaksi itu. Aturan:
 *   • COCOK  = SEMUA baris laporan untuk pembayaran ini sah: id transaksi (bila ada di baris) sama, status settlement/capture (fraud accept bila kolom fraud ada),
 *              dan nominal bruto SAMA PERSIS.
 *   • SELISIH = ada baris untuk pembayaran ini yang berbeda — alasan terstruktur di bawah (satu baris yang berbeda cukup; baris yang cocok tidak menutupinya).
 *   • BELUM_DICOCOKKAN = tidak ada baris untuk pembayaran ini (bukan keputusan impor; keadaan awal).
 * Tidak ada toleransi nominal: selisih Rp1 pun SELISIH — selisih pencairan akibat biaya Midtrans dibereskan Finance saat pencairan (#109), bukan disembunyikan di sini.
 */

export type SettlementReasonCode =
  | "NOMINAL_BERBEDA" | "REFUND_CHARGEBACK" | "STATUS_BUKAN_SETTLEMENT" | "STATUS_TIDAK_DIKENAL" | "TRANSAKSI_BERBEDA" | "FRAUD_BUKAN_ACCEPT";

/** Urutan = prioritas penampilan bila satu pembayaran punya beberapa baris bermasalah (yang paling berat lebih dulu). */
export const SETTLEMENT_REASON_ORDER: readonly SettlementReasonCode[] = [
  "REFUND_CHARGEBACK", "FRAUD_BUKAN_ACCEPT", "TRANSAKSI_BERBEDA", "NOMINAL_BERBEDA", "STATUS_BUKAN_SETTLEMENT", "STATUS_TIDAK_DIKENAL",
];
export const SETTLEMENT_REASONS: Record<SettlementReasonCode, { label: string; hint: string }> = {
  REFUND_CHARGEBACK: { label: "Refund / chargeback di laporan Midtrans", hint: "Laporan Midtrans mencatat uang pembayaran ini dikembalikan atau ditarik (refund/chargeback). FMS belum mendukung refund web (fase 2): periksa di dashboard Midtrans, lalu tangani manual di FMS." },
  FRAUD_BUKAN_ACCEPT: { label: "Status fraud bukan accept", hint: "Laporan menyatakan transaksi kartu ini berstatus fraud selain accept (challenge/deny). Pembayaran ini tidak boleh dianggap diterima: periksa di dashboard Midtrans." },
  TRANSAKSI_BERBEDA: { label: "ID transaksi berbeda", hint: "Order ID sama tetapi ID transaksi di laporan berbeda dari yang dikirim web. Periksa di dashboard Midtrans transaksi mana yang sebenarnya dibayar." },
  NOMINAL_BERBEDA: { label: "Nominal berbeda", hint: "Nominal bruto di laporan Midtrans berbeda dari nominal yang dicharge menurut web. Periksa pembayaran di dashboard Midtrans; selisih pencairan akibat biaya diurus Finance saat pencairan (#109), bukan di sini." },
  STATUS_BUKAN_SETTLEMENT: { label: "Status belum/bukan settlement", hint: "Laporan memuat transaksi ini tetapi statusnya belum/bukan settlement (mis. pending, expire, cancel, deny). Pembayaran ini belum terbukti: periksa di dashboard Midtrans." },
  STATUS_TIDAK_DIKENAL: { label: "Status tidak dikenal", hint: "Teks status di laporan tidak dikenali FMS, sehingga tidak dianggap bukti. Periksa statusnya di dashboard Midtrans; bila memang sah, minta pengembang menambahkan istilah itu." },
};
export const isSettlementReason = (v: unknown): v is SettlementReasonCode => typeof v === "string" && v in SETTLEMENT_REASONS;

/** Yang dicatat FMS untuk satu pembayaran web (dari `integration_settlement_matches`). */
export interface ExpectedPayment {
  midtransOrderId: string;
  midtransTransactionId: string;
  /** Nominal bruto yang di-charge (rupiah bulat). */
  expectedAmount: number;
  /** Nominal program tanpa biaya layanan (hanya untuk petunjuk pada pesan selisih). */
  programAmount?: number | null;
}

export interface RowVerdict { ok: boolean; reason: SettlementReasonCode | null; detail: string | null }

const rp = (n: number) => `Rp${n.toLocaleString("id-ID")}`;

/** Menilai SATU baris laporan terhadap pembayaran yang dikenal. Urutan pemeriksaan = prioritas alasan. */
export function judgeRow(expected: ExpectedPayment, row: SettlementCsvRow): RowVerdict {
  const no = (reason: SettlementReasonCode, detail: string): RowVerdict => ({ ok: false, reason, detail });
  if (row.transactionId !== null && row.transactionId !== expected.midtransTransactionId) {
    return no("TRANSAKSI_BERBEDA", `ID transaksi di laporan "${row.transactionId}" berbeda dari yang dikirim web "${expected.midtransTransactionId}"`);
  }
  const kind = classifyStatus(row.statusText);
  if (kind === "REFUND") return no("REFUND_CHARGEBACK", `Status di laporan "${row.statusText}" (nominal ${rp(row.grossAmount)})`);
  if (kind === "NOT_SETTLED") return no("STATUS_BUKAN_SETTLEMENT", `Status di laporan "${row.statusText}", bukan settlement`);
  if (kind === "UNKNOWN") return no("STATUS_TIDAK_DIKENAL", `Status di laporan "${row.statusText}" tidak dikenali`);
  // Kartu: capture hanya sah bila fraud accept (#113). Kolom fraud yang kosong/tidak ada = tidak ada informasi (FMS sudah menolak capture tanpa accept saat menerima kiriman web).
  if (kind === "SETTLED" && row.statusText !== null && /^capture/.test(normalizeHeader(row.statusText)) && row.fraudStatusText !== null && !isFraudAccept(row.fraudStatusText)) {
    return no("FRAUD_BUKAN_ACCEPT", `Status capture dengan fraud status "${row.fraudStatusText}" di laporan`);
  }
  if (row.grossAmount !== expected.expectedAmount) {
    const hint = expected.programAmount != null && row.grossAmount === expected.programAmount ? " (sama dengan nominal program TANPA biaya layanan — periksa apakah laporan memakai nominal bersih)" : "";
    return no("NOMINAL_BERBEDA", `Nominal di laporan ${rp(row.grossAmount)}, nominal yang dicharge menurut web ${rp(expected.expectedAmount)}, selisih ${rp(row.grossAmount - expected.expectedAmount)}${hint}`);
  }
  return { ok: true, reason: null, detail: null };
}

export interface PaymentDecision {
  status: "COCOK" | "SELISIH";
  reason: SettlementReasonCode | null;
  detail: string | null;
  /** Baris yang menjadi dasar keputusan (COCOK: baris pertama; SELISIH: baris bermasalah terberat/pertama). */
  basis: SettlementCsvRow;
  verdicts: { row: SettlementCsvRow; verdict: RowVerdict }[];
}

/** Keputusan untuk satu pembayaran dari SEMUA barisnya (≥ 1; baris kembar sudah dibuang pemanggil). */
export function decidePayment(expected: ExpectedPayment, rows: SettlementCsvRow[]): PaymentDecision {
  if (rows.length === 0) throw new Error("decidePayment: tidak ada baris");
  const verdicts = rows.map((row) => ({ row, verdict: judgeRow(expected, row) }));
  const bad = verdicts.filter((v) => !v.verdict.ok);
  if (bad.length === 0) return { status: "COCOK", reason: null, detail: null, basis: rows[0]!, verdicts };
  const worst = [...bad].sort((a, b) => SETTLEMENT_REASON_ORDER.indexOf(a.verdict.reason!) - SETTLEMENT_REASON_ORDER.indexOf(b.verdict.reason!) || a.row.rowNo - b.row.rowNo)[0]!;
  const extra = bad.length > 1 ? ` (+${bad.length - 1} baris bermasalah lain)` : "";
  return { status: "SELISIH", reason: worst.verdict.reason, detail: `Baris ${worst.row.rowNo}: ${worst.verdict.detail}${extra}`, basis: worst.row, verdicts };
}

/** Kunci baris kembar: isi yang sama persis (order id, id transaksi, nominal, status, fraud). Tanggal tidak ikut — baris yang sama diekspor dua kali dengan tanggal berbeda tetap kembar. */
export const duplicateKey = (r: SettlementCsvRow): string =>
  [r.orderId, r.transactionId ?? "", r.grossAmount, (r.statusText ?? "").toLowerCase().replace(/[^a-z0-9]/g, ""), (r.fraudStatusText ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")].join("\u0001");
