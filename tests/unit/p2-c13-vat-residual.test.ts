import { describe, expect, it } from "vitest";
import { vatRoundingResiduals } from "@/lib/accounting/accrual/vat-residual";
import { creditNoteVat } from "@/lib/accounting/credit-note";
import { vatForPayment } from "@/lib/accounting/tax";
import { invoice, payment, creditNote, atIssue } from "../helpers/accrual";

/**
 * Keputusan #91 (C-13, opsi A) — hitung tangan audit: total 111, PPN 11. NK 50 → PPN ⌊50·11/111⌋ = 4; pelunasan dengan PEMBAYARAN 61 → PPN
 * ⌊61·11/111⌋ = 6 (buku kas tidak memperhitungkan NK); Σ = 10 ≠ 11 → selisih 1 diberi label, bukan dikoreksi. Pelunasan dengan NK selalu tepat.
 */
const inv = { ...invoice({ id: "i1", date: "2027-01-05", lines: [{ net: 100, plans: [atIssue()] }] }), total: 111, tax: 11, label: "INV-1" };

describe("C-13 selisih pembulatan PPN setelah nota kredit", () => {
  it("rumus buku kas & nota kredit menghasilkan selisih 1 pada urutan NK → bayar pelunasan", () => {
    const nkVat = creditNoteVat({ total: 111, tax: 11, paid: 0, paidVat: 0, credited: 0, creditedVat: 0 } as never, 50);
    const payVat = vatForPayment({ total: 111, vat: 11, settledBefore: 0, vatBefore: 0, settled: 61 });
    expect([nkVat, payVat]).toEqual([4, 6]);
  });

  it("vatRoundingResiduals: invoice lunas dengan NK + pembayaran terakhir → residual 1; belum lunas / tanpa NK / pelunasan NK → tidak ada", () => {
    const nk = { ...creditNote("i1", "2027-01-10", 50, 4), id: "cn1" };
    const pay = payment("i1", "2027-01-20", 61, { vat: 6 });
    expect(vatRoundingResiduals({ invoices: [inv], payments: [pay], creditNotes: [nk] }, "2027-01-31")).toEqual([
      { invoiceId: "i1", label: "INV-1", tax: 11, paymentVat: 6, creditNoteVat: 4, residual: 1 },
    ]);
    expect(vatRoundingResiduals({ invoices: [inv], payments: [pay], creditNotes: [nk] }, "2027-01-15")).toEqual([]); // belum lunas per tanggal itu
    expect(vatRoundingResiduals({ invoices: [inv], payments: [{ ...pay, amount: 111, vat: 11 }], creditNotes: [] }, "2027-01-31")).toEqual([]); // tanpa NK
    // bayar 61 (PPN 6) lalu NK pelunasan 50: PPN NK memperhitungkan pembayaran → 11 − 6 = 5 → tepat
    const payFirst = payment("i1", "2027-01-08", 61, { vat: 6 });
    expect(vatRoundingResiduals({ invoices: [inv], payments: [payFirst], creditNotes: [{ ...nk, vat: 5 }] }, "2027-01-31")).toEqual([]);
    // NK dibatalkan → bukan NK terbit
    expect(vatRoundingResiduals({ invoices: [inv], payments: [pay], creditNotes: [{ ...nk, cancelDate: "2027-01-25" }] }, "2027-01-31")).toEqual([]);
  });

  it("review P2: pembayaran pra-saldo-awal + pembalikan salah catat (excluded) saling meniadakan — residual tidak membengkak", () => {
    const big = { ...invoice({ id: "i7", date: "2027-01-05", lines: [{ net: 10_000_000, plans: [atIssue()] }] }), total: 11_100_000, tax: 1_100_000, label: "INV-7" };
    const p1 = payment("i7", "2027-01-06", 11_100_000, { id: "p1", vat: 1_100_000 });
    const rev = payment("i7", "2027-01-07", -11_100_000, { id: "r1", vat: -1_100_000, excluded: true, kind: "REVERSAL" });
    const nk = { ...creditNote("i7", "2027-01-10", 1_110_000, 110_000), id: "cn7" };
    const p2 = payment("i7", "2027-01-20", 9_990_000, { id: "p2", vat: 990_000 });
    expect(vatRoundingResiduals({ invoices: [big], payments: [p1, rev, p2], creditNotes: [nk] }, "2027-01-31")).toEqual([]);
  });

  it("review P2: per periode — hanya invoice yang lunas di periode itu (settledFrom)", () => {
    const nk = { ...creditNote("i1", "2027-01-10", 50, 4), id: "cn1" };
    const pay = payment("i1", "2027-01-20", 61, { vat: 6 });
    const all = { invoices: [inv], payments: [pay], creditNotes: [nk] };
    expect(vatRoundingResiduals(all, "2027-01-31", "2027-01-01").map((r) => r.residual)).toEqual([1]);
    expect(vatRoundingResiduals(all, "2027-03-31", "2027-03-01")).toEqual([]); // lunas Januari → tidak muncul di Maret
    expect(vatRoundingResiduals(all, "2027-03-31").map((r) => r.residual)).toEqual([1]); // kumulatif (db:reconcile)
  });
});
