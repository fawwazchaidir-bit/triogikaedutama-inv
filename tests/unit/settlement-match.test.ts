import { describe, expect, it } from "vitest";
import type { SettlementCsvRow } from "@/lib/integration/settlement-csv";
import {
  SETTLEMENT_REASONS, SETTLEMENT_REASON_ORDER, decidePayment, duplicateKey, isSettlementReason, judgeRow, type ExpectedPayment,
} from "@/lib/integration/settlement-match";

/** R7-C2 (#113): aturan keputusan pencocokan (murni). Nominal TIDAK ditoleransi; status tidak dikenal TIDAK dianggap bukti. */
const EXP: ExpectedPayment = { midtransOrderId: "ORD-1", midtransTransactionId: "trx-1", expectedAmount: 1_004_440, programAmount: 1_000_000 };
let n = 1;
const row = (over: Partial<SettlementCsvRow> = {}): SettlementCsvRow => ({
  rowNo: n++, orderId: "ORD-1", transactionId: "trx-1", grossAmount: 1_004_440, statusText: "settlement", paymentType: "bank_transfer", fraudStatusText: null, settlementDate: "2027-02-02", ...over,
});

describe("judgeRow", () => {
  it("settlement + nominal sama + transaksi sama = sah", () => {
    expect(judgeRow(EXP, row())).toEqual({ ok: true, reason: null, detail: null });
  });

  it("id transaksi di baris boleh kosong (tidak ada kolomnya) tetapi bila ada harus sama", () => {
    expect(judgeRow(EXP, row({ transactionId: null })).ok).toBe(true);
    expect(judgeRow(EXP, row({ transactionId: "trx-LAIN" }))).toMatchObject({ ok: false, reason: "TRANSAKSI_BERBEDA" });
  });

  it("nominal beda Rp1 pun SELISIH (tanpa toleransi); detail memuat kedua nominal dan selisihnya", () => {
    const v = judgeRow(EXP, row({ grossAmount: 1_004_439 }));
    expect(v).toMatchObject({ ok: false, reason: "NOMINAL_BERBEDA" });
    expect(v.detail).toContain("Rp1.004.439");
    expect(v.detail).toContain("Rp1.004.440");
    expect(v.detail).toContain("Rp-1");
  });

  it("nominal laporan = nominal program TANPA biaya layanan → petunjuk khusus (laporan memakai nominal bersih?)", () => {
    expect(judgeRow(EXP, row({ grossAmount: 1_000_000 })).detail).toContain("TANPA biaya layanan");
    expect(judgeRow({ ...EXP, programAmount: null }, row({ grossAmount: 1_000_000 })).detail).not.toContain("TANPA biaya layanan");
  });

  it("status: refund/chargeback, expire/cancel/pending/deny, dan teks asing semuanya SELISIH dengan alasan berbeda", () => {
    expect(judgeRow(EXP, row({ statusText: "refund" }))).toMatchObject({ ok: false, reason: "REFUND_CHARGEBACK" });
    expect(judgeRow(EXP, row({ statusText: "Chargeback" }))).toMatchObject({ ok: false, reason: "REFUND_CHARGEBACK" });
    for (const s of ["expire", "cancel", "pending", "deny", "failure"]) expect(judgeRow(EXP, row({ statusText: s })), s).toMatchObject({ ok: false, reason: "STATUS_BUKAN_SETTLEMENT" });
    expect(judgeRow(EXP, row({ statusText: "lorem ipsum" }))).toMatchObject({ ok: false, reason: "STATUS_TIDAK_DIKENAL" });
  });

  it("status kosong/tidak ada tidak membatalkan bukti (laporan settlement hanya memuat yang diselesaikan)", () => {
    expect(judgeRow(EXP, row({ statusText: null })).ok).toBe(true);
  });

  it("capture hanya sah bila fraud accept (kolom fraud ada); capture tanpa kolom fraud sah; settlement dengan fraud lain tidak memengaruhi", () => {
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "accept" })).ok).toBe(true);
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: null })).ok).toBe(true);
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "challenge" }))).toMatchObject({ ok: false, reason: "FRAUD_BUKAN_ACCEPT" });
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "deny" }))).toMatchObject({ ok: false, reason: "FRAUD_BUKAN_ACCEPT" });
    expect(judgeRow(EXP, row({ statusText: "settlement", fraudStatusText: "challenge" })).ok).toBe(true);
  });

  it("prioritas pemeriksaan dalam satu baris: transaksi berbeda → status → fraud → nominal", () => {
    expect(judgeRow(EXP, row({ transactionId: "x", statusText: "refund", grossAmount: 1 })).reason).toBe("TRANSAKSI_BERBEDA");
    expect(judgeRow(EXP, row({ statusText: "refund", grossAmount: 1 })).reason).toBe("REFUND_CHARGEBACK");
    expect(judgeRow(EXP, row({ statusText: "capture", fraudStatusText: "deny", grossAmount: 1 })).reason).toBe("FRAUD_BUKAN_ACCEPT");
  });
});

describe("decidePayment", () => {
  it("semua baris sah → COCOK (dasar = baris pertama)", () => {
    const rows = [row({ rowNo: 10 }), row({ rowNo: 11 })];
    const d = decidePayment(EXP, rows);
    expect(d).toMatchObject({ status: "COCOK", reason: null, detail: null });
    expect(d.basis.rowNo).toBe(10);
  });

  it("satu baris bermasalah cukup untuk SELISIH; baris yang sah tidak menutupinya (settlement lalu refund)", () => {
    const d = decidePayment(EXP, [row({ rowNo: 3 }), row({ rowNo: 4, statusText: "refund", grossAmount: 1_004_440 })]);
    expect(d.status).toBe("SELISIH");
    expect(d.reason).toBe("REFUND_CHARGEBACK");
    expect(d.basis.rowNo).toBe(4);
    expect(d.detail).toContain("Baris 4");
  });

  it("beberapa alasan → alasan terberat menurut SETTLEMENT_REASON_ORDER; jumlah baris bermasalah lain disebut", () => {
    const d = decidePayment(EXP, [row({ rowNo: 1, grossAmount: 5 }), row({ rowNo: 2, statusText: "expire" }), row({ rowNo: 3, statusText: "refund" })]);
    expect(d.reason).toBe("REFUND_CHARGEBACK");
    expect(d.detail).toContain("+2 baris bermasalah lain");
    expect(decidePayment(EXP, [row({ grossAmount: 5 }), row({ statusText: "expire" })]).reason).toBe("NOMINAL_BERBEDA");
  });

  it("tanpa baris → galat pemrograman (keputusan tidak pernah dibuat dari ketiadaan bukti)", () => {
    expect(() => decidePayment(EXP, [])).toThrow();
  });
});

describe("katalog alasan & baris kembar", () => {
  it("setiap alasan punya label & petunjuk, urutan prioritas memuat semuanya sekali, dan cocok dengan CHECK basis data", () => {
    expect([...SETTLEMENT_REASON_ORDER].sort()).toEqual(Object.keys(SETTLEMENT_REASONS).sort());
    for (const r of SETTLEMENT_REASON_ORDER) { expect(SETTLEMENT_REASONS[r].label.length).toBeGreaterThan(5); expect(SETTLEMENT_REASONS[r].hint.length).toBeGreaterThan(20); expect(isSettlementReason(r)).toBe(true); }
    expect(isSettlementReason("NGAWUR")).toBe(false);
    expect(isSettlementReason(null)).toBe(false);
  });

  it("duplicateKey: isi sama = kembar walau tanggal/jenis pembayaran berbeda; nominal/status/transaksi berbeda = bukan kembar", () => {
    const a = row();
    expect(duplicateKey(a)).toBe(duplicateKey(row({ settlementDate: "2027-03-01", paymentType: "qris", rowNo: 99 })));
    expect(duplicateKey(a)).toBe(duplicateKey(row({ statusText: "SETTLEMENT" })));
    for (const o of [{ grossAmount: 1 }, { statusText: "refund" }, { transactionId: "t2" }, { orderId: "ORD-2" }, { fraudStatusText: "deny" }] as Partial<SettlementCsvRow>[]) expect(duplicateKey(a)).not.toBe(duplicateKey(row(o)));
  });
});
