import { describe, expect, it } from "vitest";
import { planBills } from "@/lib/accounting/accrual/bills";
import type { AccrualBillPayment, AccrualVendorBill, DataIssue } from "@/lib/accounting/accrual/types";
import type { GlEntry } from "@/lib/accounting/ledger";

/**
 * B-18: cabang validasi planBills (BILL_INVALID / BILL_LINK_INVALID) dan mode ketat tanpa sink (throw pesan yang sama).
 * Perlakuan aman (types.ts): tagihan tidak sah dilewati; tautan tidak sah dilewati (entri kas tetap beban → tidak masuk linkedByEntry).
 */
const S = "2027-01-01";
const EXP = "acc-beban";
const ids = { payable: "acc-2-1100", equity: "acc-3-2100", vatIn: () => "acc-1-1410" };

const bill = (o: Partial<AccrualVendorBill> & { id: string; billDate: string }): AccrualVendorBill => {
  const lines = o.lines ?? [{ accountId: EXP, amount: 1_000_000 }];
  const vat = o.vat ?? 0;
  return {
    label: `TP-${o.id}`, createdAt: "2026-06-01T00:00:00Z", isOpening: o.billDate < S,
    total: lines.reduce((s, l) => s + l.amount, 0) + vat, vat, cancelDate: null, lines, ...o,
  };
};
const entry = (o: Partial<GlEntry> & { id: string; date: string }): GlEntry => ({
  createdAt: "2026-06-01T00:00:00Z", direction: "OUT", amount: 1_000_000, accountId: "bank", counterAccountId: EXP,
  description: o.id, entryType: "ENTRY", ...o,
});
const link = (o: Partial<AccrualBillPayment> & { billId: string; cashEntryId: string }): AccrualBillPayment => ({
  id: `l-${o.billId}-${o.cashEntryId}`, amount: 400_000, reversal: null, ...o,
});

function run(bills: AccrualVendorBill[], payments: AccrualBillPayment[] = [], entries: GlEntry[] = []) {
  const issues: DataIssue[] = [];
  const plan = planBills({ bills, payments, entries, startDate: S, ids, issue: (i) => issues.push(i) });
  return { plan, issues };
}

describe("planBills — tagihan tidak sah (BILL_INVALID) dilewati", () => {
  it("tanpa sink: masalah data dilempar sebagai Error dengan pesan diagnostik (mode ketat)", () => {
    const b = bill({ id: "x", billDate: "2027-01-10", isOpening: true });
    expect(() => planBills({ bills: [b], payments: [], entries: [], startDate: S, ids })).toThrow(
      "Tagihan TP-x: tanda pembuka tidak sesuai tanggal tagihan (2027-01-10, mulai 2027-01-01)",
    );
  });

  it("setiap jenis cacat tagihan menghasilkan diagnostik dan tagihan tidak dibukukan", () => {
    const bad = [
      bill({ id: "flag", billDate: "2027-01-10", isOpening: true }),
      bill({ id: "nolines", billDate: "2027-01-10", lines: [], total: 0 }),
      bill({ id: "frac", billDate: "2027-01-10", lines: [{ accountId: EXP, amount: 10.5 }], total: 10.5 }),
      bill({ id: "negvat", billDate: "2027-01-10", vat: -100, total: 999_900 }),
      bill({ id: "sum", billDate: "2027-01-10", total: 1_000_001 }),
      bill({ id: "cancel", billDate: "2027-01-10", cancelDate: "2027-01-09" }),
    ];
    const { plan, issues } = run(bad);
    expect(issues.map((i) => [i.code, i.source, i.sourceId, i.label, i.date, i.message])).toEqual([
      ["BILL_INVALID", "BILL", "flag", "TP-flag", "2027-01-10", "Tagihan TP-flag: tanda pembuka tidak sesuai tanggal tagihan (2027-01-10, mulai 2027-01-01)"],
      ["BILL_INVALID", "BILL", "nolines", "TP-nolines", "2027-01-10", "Tagihan TP-nolines tidak memiliki baris"],
      ["BILL_INVALID", "BILL", "frac", "TP-frac", "2027-01-10", "Tagihan TP-frac: nilai baris/PPN tidak valid"],
      ["BILL_INVALID", "BILL", "negvat", "TP-negvat", "2027-01-10", "Tagihan TP-negvat: nilai baris/PPN tidak valid"],
      ["BILL_INVALID", "BILL", "sum", "TP-sum", "2027-01-10", "Tagihan TP-sum: Σ baris + PPN ≠ total"],
      ["BILL_INVALID", "BILL", "cancel", "TP-cancel", "2027-01-10", "Tagihan TP-cancel dibatalkan sebelum tanggalnya"],
    ]);
    expect(plan.postings).toEqual([]);
    expect(plan.linkedByEntry.size).toBe(0);
    expect(plan.opening).toEqual({ rows: [], total: 0, vat: 0 });
  });
});

describe("planBills — tautan tidak sah (BILL_LINK_INVALID) dilewati, entri tetap beban", () => {
  const good = bill({ id: "g", billDate: "2027-01-10" });

  it("tautan ke tagihan tak dikenal dan entri tak ada: label = id tagihan, tanggal = S", () => {
    const { plan, issues } = run([good], [link({ id: "L0", billId: "ghost", cashEntryId: "nope" })]);
    expect(issues).toEqual([{
      code: "BILL_LINK_INVALID", source: "BILL", sourceId: "L0", label: "ghost", date: S,
      message: "Tautan pembayaran L0 merujuk tagihan yang tidak disetujui (ghost)",
    }]);
    // tagihan sah tetap dibukukan (R7), tanpa tautan
    expect(plan.postings).toHaveLength(1);
    expect(plan.postings[0]?.legs).toEqual([{ accountId: EXP, amount: 1_000_000 }, { accountId: ids.payable, amount: -1_000_000 }]);
    expect(plan.linkedByEntry.size).toBe(0);
  });

  it("setiap jenis cacat tautan → pesan sesuai, tidak ada bagian tertaut", () => {
    const opening = bill({ id: "o", billDate: "2026-12-10" });
    const entries = [
      entry({ id: "eIn", date: "2027-01-15", direction: "IN" }),
      entry({ id: "eRev", date: "2027-01-15", entryType: "REVERSAL" }),
      entry({ id: "eAcc", date: "2027-01-15", counterAccountId: "acc-lain" }),
      entry({ id: "eEarly", date: "2027-01-05" }),
      entry({ id: "eZero", date: "2027-01-15" }),
      entry({ id: "eR1", date: "2027-01-15" }),
      entry({ id: "eR2", date: "2027-01-15" }),
      entry({ id: "eR2r", date: "2027-01-20", entryType: "REVERSAL" }),
      entry({ id: "eOk", date: "2027-01-16" }),
    ];
    const payments = [
      link({ id: "Lmiss", billId: "g", cashEntryId: "tidak-ada" }),
      link({ id: "Lin", billId: "g", cashEntryId: "eIn" }),
      link({ id: "Lrev", billId: "g", cashEntryId: "eRev" }),
      link({ id: "Lacc", billId: "g", cashEntryId: "eAcc" }),
      link({ id: "Learly", billId: "g", cashEntryId: "eEarly" }),
      link({ id: "Lzero", billId: "g", cashEntryId: "eZero", amount: 0 }),
      link({ id: "Lr1", billId: "g", cashEntryId: "eR1", reversal: { entryId: "tidak-ada", date: "2027-01-20" } }),
      link({ id: "Lr2", billId: "g", cashEntryId: "eR2", reversal: { entryId: "eR2r", date: "2027-01-21" } }),
      link({ id: "Lok", billId: "g", cashEntryId: "eOk", amount: 300_000 }),
    ];
    const { plan, issues } = run([good, opening], payments, entries);
    expect(issues.map((i) => [i.code, i.sourceId, i.label, i.date, i.message])).toEqual([
      ["BILL_LINK_INVALID", "Lmiss", "TP-g", S, "Tautan pembayaran Lmiss: entri kas tidak-ada tidak ada di buku"],
      ["BILL_LINK_INVALID", "Lin", "TP-g", "2027-01-15", "Tautan pembayaran Lin: entri kas bukan pengeluaran"],
      ["BILL_LINK_INVALID", "Lrev", "TP-g", "2027-01-15", "Tautan pembayaran Lrev: entri kas bukan pengeluaran"],
      ["BILL_LINK_INVALID", "Lacc", "TP-g", "2027-01-15", "Tautan pembayaran Lacc: akun lawan entri bukan akun baris tagihan TP-g"],
      ["BILL_LINK_INVALID", "Learly", "TP-g", "2027-01-05", "Tautan pembayaran Learly: entri bertanggal sebelum tagihan TP-g"],
      ["BILL_LINK_INVALID", "Lzero", "TP-g", "2027-01-15", "Tautan pembayaran Lzero: nilai tidak valid"],
      ["BILL_LINK_INVALID", "Lr1", "TP-g", "2027-01-15", "Tautan pembayaran Lr1: pembalikan entri tidak valid"],
      ["BILL_LINK_INVALID", "Lr2", "TP-g", "2027-01-15", "Tautan pembayaran Lr2: pembalikan entri tidak valid"],
    ]);
    // hanya tautan sah yang menggantikan beban (R8)
    expect([...plan.linkedByEntry]).toEqual([["eOk", 300_000]]);
    // tagihan pembuka tanpa tautan: sisa per S−1 = total (R0)
    expect(plan.opening).toEqual({
      rows: [{ billId: "o", label: "TP-o", billDate: "2026-12-10", total: 1_000_000, paidBefore: 0, remaining: 1_000_000, vat: 0 }],
      total: 1_000_000, vat: 0,
    });
  });

  it("tagihan pembuka boleh dibayar entri bertanggal sebelum tagihannya (aturan 'sebelum tagihan' hanya untuk bukan pembuka)", () => {
    const opening = bill({ id: "o", billDate: "2026-12-10" });
    const { plan, issues } = run([opening], [link({ billId: "o", cashEntryId: "e0", amount: 250_000 })], [entry({ id: "e0", date: "2026-12-01" })]);
    expect(issues).toEqual([]);
    expect(plan.opening.rows[0]).toMatchObject({ paidBefore: 250_000, remaining: 750_000 });
  });
});
