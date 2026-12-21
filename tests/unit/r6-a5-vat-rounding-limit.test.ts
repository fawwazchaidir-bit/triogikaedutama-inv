import { describe, expect, it } from "vitest";
import { isVatRounding, VAT_ROUNDING_LIMIT, vatRoundingResiduals } from "@/lib/accounting/accrual/vat-residual";
import { atIssue, creditNote, invoice, payment } from "../helpers/accrual";

/** R6-A5 (audit PR #6 A-09): hanya |selisih| ≤ Rp1 per invoice yang berlabel pembulatan (#91). */
describe("R6-A5 batas pembulatan PPN setelah nota kredit", () => {
  it("batas = Rp1; |1| pembulatan, |2| bukan (kedua tanda)", () => {
    expect(VAT_ROUNDING_LIMIT).toBe(1);
    expect([0, 1, -1, 2, -2, 100].map((residual) => isVatRounding({ residual }))).toEqual([true, true, true, false, false, false]);
  });
  it("selisih 2 dari data → tetap dilaporkan vatRoundingResiduals, ditandai bukan pembulatan", () => {
    const inv = { ...invoice({ id: "i1", date: "2027-01-05", lines: [{ net: 100, plans: [atIssue()] }] }), total: 111, tax: 11, label: "INV-1" };
    const nk = { ...creditNote("i1", "2027-01-10", 50, 4), id: "cn1" };
    const r = vatRoundingResiduals({ invoices: [inv], payments: [payment("i1", "2027-01-20", 61, { vat: 5 })], creditNotes: [nk] }, "2027-01-31");
    expect(r.map((x) => [x.residual, isVatRounding(x)])).toEqual([[2, false]]);
  });
});
