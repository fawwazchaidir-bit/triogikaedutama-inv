import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { checkBalanced, checkCashAccounts, checkSubledgers } from "@/lib/accounting/accrual/invariants";
import { errorDiagnostics } from "@/lib/accounting/accrual/types";
import { atIssue, bal, base, invoice, payment, S } from "../helpers/accrual";

/**
 * P2 C-14: pembayaran/refund/pembalik ≥ S bertanggal SETELAH tanggal batal efektif invoicenya (hanya mungkin lewat SQL/restore — service mewajibkan
 * invoice ISSUED) menjadi diagnostik ERROR `PAYMENT_AFTER_CANCEL`. Posting tidak berubah: sisi kas tetap (I-1), lawannya 1-1300; I-3 menyimpang.
 */
const inv = invoice({ id: "i1", date: "2027-01-05", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
const cancelled = { ...inv, cancelDate: "2027-03-10" };
const run = (o: Parameters<typeof base>[0]) => deriveAccrual(base(o), { diagnose: true });
const codes = (r: ReturnType<typeof run>) => r.diagnostics.filter((d) => d.code === "PAYMENT_AFTER_CANCEL");

describe("C-14 PAYMENT_AFTER_CANCEL", () => {
  it("pembayaran setelah batal → 1 diagnostik ERROR; posting identik dengan buku tanpa diagnostik; mode ketat melempar", () => {
    const p = payment("i1", "2027-03-15", 300_000, { id: "pX", label: "PAY-X" });
    const input = base({ invoices: [cancelled], payments: [p] });
    const r = deriveAccrual(input, { diagnose: true });
    expect(codes(r).map((d) => [d.severity, d.source, d.sourceId, d.label, d.date, d.message])).toEqual([
      ["ERROR", "INVOICE_PAYMENT", "pX", "PAY-X", "2027-03-15", "Pembayaran PAY-X bertanggal 2027-03-15 setelah invoicenya dibatalkan (2027-03-10)"],
    ]);
    const dates = ["2027-03-15", "2027-03-31"];
    expect([...checkCashAccounts(input, r, dates), ...checkBalanced(input, r, dates)]).toEqual([]);
    expect(bal(r.lines, "1-1200", "2027-03-31")).toBe(10_000_000 + 300_000);
    expect(bal(r.lines, "1-1300", "2027-03-31")).toBe(-300_000); // invoice batal → piutangnya 0; pembayaran tetap mengkredit 1-1300
    expect(checkSubledgers(input, r, ["2027-03-31"]).map((v) => v.code)).toContain("I-3");
    expect(errorDiagnostics(r.diagnostics, "2027-03-31").some((d) => d.code === "PAYMENT_AFTER_CANCEL")).toBe(true);
    expect(errorDiagnostics(r.diagnostics, "2027-03-14").some((d) => d.code === "PAYMENT_AFTER_CANCEL")).toBe(false);
    expect(() => deriveAccrual(input)).toThrow("Pembayaran PAY-X bertanggal 2027-03-15 setelah invoicenya dibatalkan (2027-03-10)");
  });

  it("pembayaran PADA hari batal dan sebelum batal: tidak ada diagnostik", () => {
    expect(codes(run({ invoices: [cancelled], payments: [payment("i1", "2027-03-10", 200_000), payment("i1", "2027-03-10", -200_000)] }))).toEqual([]);
    expect(codes(run({ invoices: [cancelled], payments: [payment("i1", "2027-02-01", 500_000)] }))).toEqual([]);
  });

  it("refund & pembalik setelah batal masing-masing terdeteksi; pasangan bayar + pembalik neto nol tetap 2 diagnostik", () => {
    const r = run({ invoices: [cancelled], payments: [payment("i1", "2027-03-20", 400_000, { id: "a" }), payment("i1", "2027-03-21", -400_000, { id: "b", kind: "REVERSAL" }), payment("i1", "2027-03-22", -100_000, { id: "c", kind: "REFUND" })] });
    expect(codes(r).map((d) => d.sourceId)).toEqual(["a", "b", "c"]);
  });

  it("invoice < S batal < S dengan pembayaran ≥ S terdeteksi; pembayaran < S setelah batal < S tidak (diserap saldo awal)", () => {
    const pre = invoice({ id: "i0", date: "2026-11-05", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const preCancelled = { ...pre, cancelDate: "2026-12-01" };
    expect(codes(run({ invoices: [preCancelled], payments: [payment("i0", "2027-01-10", 100_000)] })).map((d) => d.date)).toEqual(["2027-01-10"]);
    expect(codes(run({ invoices: [preCancelled], payments: [payment("i0", "2026-12-15", 100_000)] }))).toEqual([]);
    expect(S).toBe("2027-01-01");
  });
});
