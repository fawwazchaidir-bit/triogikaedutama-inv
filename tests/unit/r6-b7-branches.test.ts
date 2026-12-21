import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { checkVatSubledger } from "@/lib/accounting/accrual/invariants";
import { vatRoundingResiduals } from "@/lib/accounting/accrual/vat-residual";
import { atIssue, base, creditNote, invoice, payment, program } from "../helpers/accrual";

/**
 * R6-B7 (audit PR #6 A-14): cabang I-8 (sub-buku PPN) dan residu PPN nota kredit yang belum terjangkau test lain — hitung tangan singkat,
 * agar angka cakupan mesin akrual di PR, catatan rilis, dan vitest.config.mts berasal dari satu run yang bersih.
 */
const TO = "2027-06-30";

describe("I-8 — cabang jarang", () => {
  it("pembalik salah catat ≥ S tanpa akun (invoice < S lalu batal ≥ S): mesin dan I-8 sepakat tanpa kaki PPN", () => {
    const S = "2027-01-01";
    const inv = invoice({ id: "N", date: "2026-12-01", tax: 110_000, cancel: "2027-02-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const p = payment("N", "2026-12-10", 1_110_000, { id: "n1", vat: 110_000 });
    const back = payment("N", "2027-01-10", -1_110_000, { id: "n2", vat: -110_000, accountId: null, excluded: true });
    const input = base({ startDate: S, invoices: [inv], payments: [p, back] });
    const r = deriveAccrual(input, { diagnose: true });
    expect(checkVatSubledger(input, r, S, TO)).toEqual([]);
  });

  it("dua nota kredit satu invoice, satu dibatalkan sebelum invoice batal: hanya nota yang masih berlaku dikurangkan dari PPN pembatalan", () => {
    const inv = invoice({ id: "M", date: "2027-02-01", tax: 220_000, cancel: "2027-04-01", lines: [{ net: 2_000_000, plans: [program("2027-02-05", "2027-03-05")] }] });
    const a = { ...creditNote("M", "2027-02-10", 555_000, 55_000, "cnA"), cancelDate: "2027-03-01" };
    const b = creditNote("M", "2027-02-20", 333_000, 33_000, "cnB");
    const input = base({ invoices: [inv], creditNotes: [a, b] });
    const r = deriveAccrual(input, { diagnose: true });
    expect(r.diagnostics.filter((d) => d.severity === "ERROR")).toEqual([]);
    expect(checkVatSubledger(input, r, "2027-01-01", TO)).toEqual([]);
  });
});

describe("residu PPN nota kredit — invoice tanpa pembayaran", () => {
  it("lunas seluruhnya lewat nota kredit: residu = PPN invoice − PPN nota kredit", () => {
    const inv = invoice({ id: "K", date: "2027-02-01", tax: 110_000, lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const input = { invoices: [inv], payments: [], creditNotes: [creditNote("K", "2027-02-15", 1_110_000, 109_999, "cnK")] };
    expect(vatRoundingResiduals(input, TO)).toEqual([{ invoiceId: "K", label: "INV-K", tax: 110_000, paymentVat: 0, creditNoteVat: 109_999, residual: 1 }]);
  });

  it("dilewati: invoice tanpa PPN, invoice sesudah tanggal laporan, dan invoice batal ≤ tanggal laporan (walau ber-nota kredit)", () => {
    const noTax = invoice({ id: "T0", date: "2027-02-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const later = invoice({ id: "T1", date: "2027-07-05", tax: 110_000, lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const gone = invoice({ id: "T2", date: "2027-02-01", tax: 110_000, cancel: "2027-03-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const notes = [creditNote("T0", "2027-02-10", 1_000_000, 0, "n0"), creditNote("T1", "2027-06-01", 1_110_000, 109_999, "n1"), creditNote("T2", "2027-02-10", 1_110_000, 109_999, "n2")];
    expect(vatRoundingResiduals({ invoices: [noTax, later, gone], payments: [], creditNotes: notes }, TO)).toEqual([]);
  });
});
