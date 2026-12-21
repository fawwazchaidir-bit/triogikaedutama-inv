import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants, checkProfitBridge } from "@/lib/accounting/accrual/invariants";
import type { AccrualInput } from "@/lib/accounting/accrual/types";
import { atIssue, bal, base, checkDates, id, invoice, journal, payment } from "../helpers/accrual";

/**
 * B-11 cabang B (keputusan #89): PPN atas pembayaran invoice < S yang DILEWATI buku kas (berakun & sebelum saldo awal akun penerimanya, atau
 * pembalikan salah catat) sudah SELESAI di saldo awal. Akibatnya (hitung tangan):
 *   • pembatalan ≥ S (R5) tidak lagi membalik PPN itu → tanpa residu 2-1210 (dulu tersisa debit sebesar PPN baris yang dilewati);
 *   • pembalik salah catat ≥ S atas pembayaran < S (akun dibuka ≤ S) memulihkan piutang BESERTA utang PPN-nya (kaki 2-1210 lawan 3-2100);
 *   • saldo awal (R0) tidak berubah; invoice ≥ S dan baris dilewati bertanggal ≥ S pada akun yang dibuka > S tidak tersentuh.
 * Setiap kasus juga: I-1…I-6 bersih dan jembatan laba I-7 bersih.
 */
const kas = (openingDate: string, idv = "kas") => ({ id: idv, name: "Kas", kind: "KAS" as const, openingBalance: 0, openingDate, coaAccountId: id("1-1100") });
function ok(input: AccrualInput, extra: string[] = []): AccrualResult {
  const r = deriveAccrual(input, { diagnose: true });
  expect(r.diagnostics.filter((d) => d.severity === "ERROR")).toEqual([]);
  expect(checkAccrualInvariants(input, r, checkDates(extra, input.startDate, 4))).toEqual([]);
  expect(checkProfitBridge(input, r, input.startDate, checkDates([], input.startDate, 4).at(-1)!)).toEqual([]);
  return r;
}

describe("B-11 cabang B — PPN baris yang dilewati buku kas selesai di saldo awal", () => {
  it("H1: sebagian dibayar sebelum saldo awal akun, dibalik (tercatat) ≥ S, lalu batal → 2-1210 nol (dulu residu 55.000)", () => {
    const S = "2027-01-01";
    const inv = invoice({ id: "I", date: "2026-12-01", tax: 110_000, cancel: "2027-02-10", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const p1 = payment("I", "2026-12-10", 555_000, { id: "p1", vat: 55_000, accountId: "kas" }); // kas dibuka 15 Des → dilewati buku kas
    const r1 = payment("I", "2027-01-20", -555_000, { id: "r1", vat: -55_000, accountId: "kas" }); // dihitung buku kas
    const r = ok(base({ startDate: S, accounts: [...base().accounts, kas("2026-12-15")], invoices: [inv], payments: [p1, r1] }), ["2027-02-10"]);
    // R0 tidak berubah: piutang 555.000, PPN belum dibayar 55.000 (PPN baris p1 dianggap selesai)
    expect(r.opening.receivable).toMatchObject({ total: 555_000, vatUnpaid: 55_000 });
    expect(journal(r, "INVOICE_CANCEL", "I")).toEqual({ "1-1300": -1_110_000, "2-1210": 55_000, "4-1900": 1_055_000 });
    expect([bal(r.lines, "2-1210", "2027-02-10"), bal(r.lines, "1-1300", "2027-02-10")]).toEqual([0, 0]);
  });

  it("H2: lunas sebelum saldo awal akun lalu dibalik SALAH CATAT ≥ S → piutang & utang PPN dipulihkan; batal → nol; I-7 R3c = s − PPN", () => {
    const S = "2026-11-10";
    const inv = invoice({ id: "X", date: "2026-11-02", tax: 220_000, cancel: "2026-11-20", lines: [{ net: 2_000_000, plans: [atIssue()] }] });
    const x8 = payment("X", "2026-11-08", 2_220_000, { id: "x8", vat: 220_000, accountId: "bni" }); // BNI dibuka 9 Nov → dilewati
    const x11 = payment("X", "2026-11-11", -2_220_000, { id: "x11", vat: -220_000, accountId: "bni", excluded: true }); // salah catat
    const bni = { id: "bni", name: "BNI", kind: "BANK" as const, openingBalance: 0, openingDate: "2026-11-09", coaAccountId: id("1-1120") };
    const r = ok(base({ startDate: S, accounts: [...base().accounts, bni], invoices: [inv], payments: [x8, x11] }), ["2026-11-11", "2026-11-20"]);
    expect(r.opening.receivable).toMatchObject({ total: 0, vatUnpaid: 0 });
    expect(journal(r, "INVOICE_PAYMENT", "x11")).toEqual({ "1-1300": 2_220_000, "2-1210": -220_000, "3-2100": -2_000_000 });
    expect(bal(r.lines, "2-1210", "2026-11-11")).toBe(220_000);
    expect(journal(r, "INVOICE_CANCEL", "X")).toEqual({ "1-1300": -2_220_000, "2-1210": 220_000, "4-1900": 2_000_000 });
    expect([bal(r.lines, "2-1210", "2026-11-20"), bal(r.lines, "1-1300", "2026-11-20")]).toEqual([0, 0]);
  });

  it("H10: pembalik salah catat ≥ S pada akun yang dibuka SESUDAH S (di luar keputusan): tanpa kaki PPN, batal tetap tanpa residu", () => {
    const S = "2027-01-01";
    const inv = invoice({ id: "K", date: "2026-12-01", tax: 110_000, cancel: "2027-02-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const k1 = payment("K", "2026-12-20", 1_110_000, { id: "k1", vat: 110_000, accountId: "kas" });
    const k1r = payment("K", "2027-01-06", -1_110_000, { id: "k1r", vat: -110_000, accountId: "kas", excluded: true });
    const r = ok(base({ startDate: S, accounts: [...base().accounts, kas("2027-01-05")], invoices: [inv], payments: [k1, k1r] }), ["2027-01-06", "2027-02-01"]);
    expect(journal(r, "INVOICE_PAYMENT", "k1r")).toEqual({ "1-1300": 1_110_000, "3-2100": -1_110_000 });
    expect(journal(r, "INVOICE_CANCEL", "K")).toEqual({ "1-1300": -1_110_000, "4-1900": 1_110_000 });
    expect(bal(r.lines, "2-1210", "2027-02-01")).toBe(0);
  });

  it("H11: invoice ≥ S (uang muka dilewati buku kas) tidak tersentuh — batal membalik seluruh PPN invoice", () => {
    const S = "2027-01-01";
    const inv = invoice({ id: "U2", date: "2027-02-01", tax: 110_000, cancel: "2027-03-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const u2 = payment("U2", "2026-12-10", 1_110_000, { id: "u2", vat: 110_000, accountId: "kas" }); // kas dibuka 15 Des → dilewati
    const back = payment("U2", "2027-02-10", -1_110_000, { id: "u2r", vat: -110_000, accountId: "kas" });
    const r = ok(base({ startDate: S, accounts: [...base().accounts, kas("2026-12-15")], invoices: [inv], payments: [u2, back] }), ["2027-02-01", "2027-03-01"]);
    expect(journal(r, "INVOICE_CANCEL", "U2")).toEqual({ "1-1300": -1_110_000, "2-1210": 110_000, "4-1900": 1_000_000 });
    expect(bal(r.lines, "2-1210", "2027-03-01")).toBe(0);
  });

  it("regresi: pembayaran yang DIHITUNG buku kas tidak tersentuh — batal membalik sisa PPN seperti sebelumnya", () => {
    const inv = invoice({ id: "C", date: "2026-12-01", tax: 110_000, cancel: "2027-02-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const p = payment("C", "2026-12-10", 555_000, { id: "cp", vat: 55_000 }); // bank dibuka 1 Jan 2026 → dihitung
    const back = payment("C", "2027-01-15", -555_000, { id: "cb", vat: -55_000 });
    const r = ok(base({ invoices: [inv], payments: [p, back] }), ["2027-02-01"]);
    expect(journal(r, "INVOICE_CANCEL", "C")).toEqual({ "1-1300": -1_110_000, "2-1210": 110_000, "4-1900": 1_000_000 });
    expect(bal(r.lines, "2-1210", "2027-02-01")).toBe(0);
  });
});
