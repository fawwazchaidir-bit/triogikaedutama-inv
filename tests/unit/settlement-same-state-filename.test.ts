import { describe, expect, it } from "vitest";
import type { SettlementCsvRow } from "@/lib/integration/settlement-csv";
import {
  SETTLEMENT_REASON_DETAIL_MAX, decidePaymentWithHistory, evidenceCore, isSameSelisihState,
  type EvidenceRow, type ExpectedPayment, type PaymentDecision, type StoredSelisihState,
} from "@/lib/integration/settlement-match";

/**
 * R7-F3 (tinjauan adversarial tahap 3): NAMA BERKAS dengan tanda kurung tidak boleh membuat bukti yang SAMA dianggap berbeda.
 *
 * Penanda letak baris pada rincian alasan lengket ditulis "Baris N (berkas NAMA), tanggal D: <inti bukti>"; `evidenceCore` membuangnya dengan satu ekspresi reguler yang mencari tanda kurung penutup
 * PERTAMA yang diikuti ": " (atau ", tanggal D: "). Nama berkas yang memuat ")" tepat sebelum ": " (mis. "laporan (final): v2.csv") menghentikan pencarian di dalam nama itu, sehingga sisa nama berkas
 * terbawa ke "inti" dan inti dari rincian yang memuat nama itu berbeda dari inti rincian tanpa nama (rincian PERTAMA ditulis dari berkas baru, tanpa nama berkas) — impor ulang laporan lama yang
 * bukti dasarnya SAMA lalu ditulis ulang dan MENGGUGURKAN catatan tinjauan Finance tanpa alasan (cacat "tinjauan gugur terlalu sering"; arahnya aman, tetapi melanggar kontrak T2-3: bukti yang
 * sama tidak membuka tinjauan). Perbaikan: nama berkas pada penanda letak ditulis tanpa tanda kurung (kurung → siku), sehingga tanda kurung penutup pertama selalu penutup penanda.
 */
const EXP: ExpectedPayment = { midtransOrderId: "ORD-1", midtransTransactionId: "trx-1", expectedAmount: 1_004_440, programAmount: 1_000_000 };
let n = 1;
const row = (over: Partial<SettlementCsvRow> = {}): SettlementCsvRow => ({
  rowNo: n++, orderId: "ORD-1", transactionId: "trx-1", grossAmount: 1_004_440, statusText: "settlement", paymentType: "bank_transfer", fraudStatusText: null, settlementDate: "2027-01-10", statusColumn: true,
  dateRole: "SETTLEMENT", ...over,
});
const stored = (d: PaymentDecision): StoredSelisihState => ({ reasonCode: d.reason, reasonDetail: (d.detail ?? "").slice(0, SETTLEMENT_REASON_DETAIL_MAX), reportAmount: d.basis.grossAmount });
const ev = (over: Partial<SettlementCsvRow>, fileName: string | null): EvidenceRow => ({ row: row(over), fileName });

const NAMES = [
  "laporan (final): v2.csv",
  "settlement (1): jan.csv",
  "a), tanggal 2027-01-10: b.csv",
  "(: ).csv",
  "x) y): z.csv",
  "laporan (1).csv",
  "plain.csv",
];

describe("nama berkas bertanda kurung tidak mengubah inti bukti (R7-F3, tinjauan tahap 3)", () => {
  it.each(NAMES)("impor ulang laporan lama dengan baris dasar dari RIWAYAT berkas %j ⇒ keadaan SAMA, inti bukti sama", (name) => {
    // impor 1: refund 15 Jan datang dari berkas baru (tanpa nama berkas pada rincian)
    const first = decidePaymentWithHistory(EXP, [row({ statusText: "refund", settlementDate: "2027-01-15", rowNo: 2 })], [ev({ statusText: "settlement", settlementDate: "2027-01-10", rowNo: 2 }, "10jan.csv")]);
    expect(first.reason).toBe("REFUND_CHARGEBACK");
    // impor 2: laporan lama (settlement 10 Jan) diunduh ulang; refund 15 Jan kini dari RIWAYAT berkas `name` ⇒ rincian memuat nama berkas
    const again = decidePaymentWithHistory(EXP, [row({ statusText: "settlement", settlementDate: "2027-01-10", rowNo: 5 })], [
      ev({ statusText: "settlement", settlementDate: "2027-01-10", rowNo: 2 }, "10jan.csv"), ev({ statusText: "refund", settlementDate: "2027-01-15", rowNo: 2 }, name),
    ]);
    expect(again.reason).toBe("REFUND_CHARGEBACK");
    expect(again.detail).toContain("(berkas ");
    expect(evidenceCore(again.detail)).toBe(evidenceCore(first.detail));
    expect(isSameSelisihState(stored(first), again)).toBe(true);
  });

  it.each(NAMES)("dua berkas BERBEDA (%j dan 'lain.csv') memuat bukti yang sama ⇒ inti bukti sama pada kedua arah; bukti yang berbeda (refund Rp500.000) tetap berbeda", (name) => {
    const hist = (file: string, gross = 1_004_440): EvidenceRow[] => [ev({ statusText: "settlement", settlementDate: "2027-01-10", rowNo: 2 }, "10jan.csv"), ev({ statusText: "refund", settlementDate: "2027-01-15", rowNo: 3, grossAmount: gross }, file)];
    const fresh = () => [row({ statusText: "settlement", settlementDate: "2027-01-10", rowNo: 9 })];
    const a = decidePaymentWithHistory(EXP, fresh(), hist(name));
    const b = decidePaymentWithHistory(EXP, fresh(), hist("lain.csv"));
    expect(isSameSelisihState(stored(a), b)).toBe(true);
    expect(isSameSelisihState(stored(b), a)).toBe(true);
    const other = decidePaymentWithHistory(EXP, fresh(), hist(name, 500_000));
    expect(other.basis.grossAmount).toBe(500_000);
    expect(isSameSelisihState(stored(a), other)).toBe(false);
    expect(isSameSelisihState(stored(other), a)).toBe(false);
  });

  it("nama berkas tetap dikenali pada rincian (hanya tanda kurung yang diganti siku)", () => {
    const d = decidePaymentWithHistory(EXP, [row({ statusText: "settlement", settlementDate: "2027-01-10", rowNo: 9 })], [ev({ statusText: "refund", settlementDate: "2027-01-15", rowNo: 3 }, "laporan (final): v2.csv")]);
    expect(d.detail).toContain("laporan [final]: v2.csv");
    expect(d.basisFile).toBe("laporan (final): v2.csv"); // jejak audit memakai nama asli
  });
});
