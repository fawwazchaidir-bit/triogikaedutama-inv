import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import type { AccrualCreditNote } from "@/lib/accounting/accrual/types";
import { atIssue, bal, base, creditNote, invoice, journal, payment, program } from "../helpers/accrual";

/**
 * B-18 (cabang derive.ts yang belum tertutup): urutan nota kredit & pembatalannya pada hari yang sama, pembalik salah catat tanpa akun,
 * dan penjaga internal (jurnal tidak seimbang, pembatalan sebelum terbit, nota/pembatalan tersisa setelah invoice batal).
 * Angka dihitung tangan dari R4 (RENCANA-AKRUAL) dan kode derive.ts.
 */
const progInv = (idv: string) => invoice({ id: idv, date: "2027-04-01", tax: 330_000, lines: [{ net: 3_000_000, plans: [program("2027-05-01", "2027-05-31")] }] });
const nk = (invoiceId: string, idv: string, createdAt: string, o: Partial<AccrualCreditNote> = {}): AccrualCreditNote =>
  ({ ...creditNote(invoiceId, "2027-04-10", 111_000, 11_000, idv), createdAt, ...o });
const orderOf = (r: ReturnType<typeof deriveAccrual>, sourceId: string): string[] =>
  [...new Set(r.lines.filter((l) => l.source === "CREDIT_NOTE" && l.sourceId === sourceId).map((l) => l.order))];

describe("B-18 derive.ts — urutan nota kredit pada hari yang sama", () => {
  it("dua nota kredit bertanggal & waktu terbit SAMA → diurutkan menurut id (seri terakhir)", () => {
    const t = "2027-04-10T02:00:00.000Z";
    const r = deriveAccrual(base({ invoices: [progInv("B")], creditNotes: [nk("B", "nb", t), nk("B", "na", t)] }));
    expect(orderOf(r, "na")).toEqual(["1-4-0000-na"]);
    expect(orderOf(r, "nb")).toEqual(["1-4-0001-nb"]);
    const each = { "2-1210": 11_000, "2-1300": 100_000, "1-1300": -111_000 };
    expect(journal(r, "CREDIT_NOTE", "na")).toEqual(each);
    expect(journal(r, "CREDIT_NOTE", "nb")).toEqual(each);
    expect(bal(r.lines, "1-1300", "2027-04-10")).toBe(3_330_000 - 222_000);
    expect(journal(r, "REVENUE_RECOGNITION", "B@2027-05-31")).toEqual({ "2-1300": 2_800_000, "4-1100": -2_800_000 });
  });

  it("pembatalan pada hari yang sama: yang ber-waktu batal lebih dulu; tanpa waktu batal → seri menurut id", () => {
    const cancel = "2027-04-20";
    const z = nk("C", "z", "2027-04-10T01:00:00.000Z", { cancelDate: cancel });
    const a = nk("C", "a", "2027-04-10T02:00:00.000Z", { cancelDate: cancel });
    const m = nk("C", "m", "2027-04-10T03:00:00.000Z", { cancelDate: cancel, cancelledAt: "2027-04-20T03:00:00.000Z" });
    const r = deriveAccrual(base({ invoices: [progInv("C")], creditNotes: [z, m, a] }));
    // terbit 10 Apr menurut waktu terbit
    expect([orderOf(r, "z"), orderOf(r, "a"), orderOf(r, "m")]).toEqual([["1-4-0000-z"], ["1-4-0001-a"], ["1-4-0002-m"]]);
    // batal 20 Apr: m (ada waktu batal) lebih dulu; a & z tanpa waktu batal → di akhir, a sebelum z (id)
    expect([orderOf(r, "m:batal"), orderOf(r, "a:batal"), orderOf(r, "z:batal")]).toEqual([["1-4-0000-m"], ["1-4-0001-a"], ["1-4-0002-z"]]);
    for (const k of ["m:batal", "a:batal", "z:batal"]) expect(journal(r, "CREDIT_NOTE", k)).toEqual({ "1-1300": 111_000, "2-1210": -11_000, "2-1300": -100_000 });
    expect(r.lines.filter((l) => l.sourceId.endsWith(":batal")).every((l) => l.date === cancel)).toBe(true);
    expect(bal(r.lines, "1-1300", "2027-04-19")).toBe(3_330_000 - 333_000);
    expect([bal(r.lines, "1-1300", cancel), bal(r.lines, "2-1210", cancel), bal(r.lines, "2-1300", cancel)]).toEqual([3_330_000, 330_000, 3_000_000]);
    expect(journal(r, "REVENUE_RECOGNITION", "C@2027-05-31")).toEqual({ "2-1300": 3_000_000, "4-1100": -3_000_000 });
  });

  it("terbit & batal pada hari yang sama dengan waktu batal < waktu terbit → batal tetap diproses SETELAH terbitnya", () => {
    const q = nk("D", "q", "2027-04-10T05:00:00.000Z", { cancelDate: "2027-04-10", cancelledAt: "2027-04-10T03:00:00.000Z" });
    const r = deriveAccrual(base({ invoices: [progInv("D")], creditNotes: [q] }));
    expect(orderOf(r, "q")).toEqual(["1-4-0000-q"]);
    expect(orderOf(r, "q:batal")).toEqual(["1-4-0001-q"]);
    expect(journal(r, "CREDIT_NOTE", "q")).toEqual({ "2-1210": 11_000, "2-1300": 100_000, "1-1300": -111_000 });
    expect(journal(r, "CREDIT_NOTE", "q:batal")).toEqual({ "1-1300": 111_000, "2-1210": -11_000, "2-1300": -100_000 });
    expect([bal(r.lines, "1-1300", "2027-04-10"), bal(r.lines, "2-1300", "2027-04-10")]).toEqual([3_330_000, 3_000_000]);
    expect(journal(r, "REVENUE_RECOGNITION", "D@2027-05-31")).toEqual({ "2-1300": 3_000_000, "4-1100": -3_000_000 });
  });
});

describe("B-18 derive.ts — pembalik salah catat tanpa akun & penjaga internal", () => {
  it("pembalik salah catat ≥ S tanpa akun atas invoice < S: tanpa kaki PPN (tidak ada tanggal saldo awal akun), lawan 3-2100", () => {
    const inv = invoice({ id: "N", date: "2026-12-01", tax: 110_000, lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const n0 = payment("N", "2026-12-10", 1_110_000, { id: "n0", vat: 110_000, accountId: null });
    const n1 = payment("N", "2027-01-10", -1_110_000, { id: "n1", vat: -110_000, accountId: null, excluded: true });
    const r = deriveAccrual(base({ invoices: [inv], payments: [n0, n1] }), { diagnose: true });
    expect(r.diagnostics.filter((d) => d.severity === "ERROR")).toEqual([]);
    expect(journal(r, "INVOICE_PAYMENT", "n1")).toEqual({ "1-1300": 1_110_000, "3-2100": -1_110_000 });
    const lines = r.lines.filter((l) => l.source === "INVOICE_PAYMENT" && l.sourceId === "n1");
    expect(lines.length).toBe(2);
    expect(lines.every((l) => l.date === "2027-01-10" && l.description.endsWith("(pembalikan salah catat — koreksi saldo awal)"))).toBe(true);
  });

  it("penjaga jurnal seimbang: kaki tidak berhingga (PPh NaN) → throw, juga dalam mode diagnose", () => {
    const inv = invoice({ id: "I", date: "2027-01-05", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const p = payment("I", "2027-01-10", 1_000_000, { id: "pn", withholding: Number.NaN });
    expect(() => deriveAccrual(base({ invoices: [inv], payments: [p] }), { diagnose: true, cashLines: [] }))
      .toThrow("Jurnal akrual tidak seimbang (INVOICE_PAYMENT invoice INV-I)");
  });

  it("penjaga urutan internal: pembatalan nota kredit yang terurut sebelum terbitnya (waktu terbit tidak berformat ISO) → throw", () => {
    // waktu terbit "￿￿" diurutkan SETELAH penanda "tanpa waktu batal" ("￿") → pembatalan diproses lebih dulu
    const q = nk("E", "q", "￿￿", { cancelDate: "2027-04-10" });
    expect(() => deriveAccrual(base({ invoices: [progInv("E")], creditNotes: [q] }), { diagnose: true }))
      .toThrow("Nota kredit NK-q dibatalkan sebelum terbit");
  });

  it("penjaga setelah invoice batal: nota kredit tersisa (tanggal non-ISO: urutan localeCompare ≠ urutan kode) → throw", () => {
    // "2027-04-10B" < "2027-04-10a" menurut kode (lolos noteProblem: tidak setelah tanggal batal), tetapi localeCompare mengurutkan "…a" lebih dulu
    // → pada hari batal "…10a" hanya n1 yang terambil; n2 tersisa saat invoice dibatalkan.
    const inv = invoice({ id: "F", date: "2027-04-01", tax: 110_000, cancel: "2027-04-10a", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const n1 = creditNote("F", "2027-04-10a", 111_000, 11_000, "n1");
    const n2 = creditNote("F", "2027-04-10B", 111_000, 11_000, "n2");
    expect(() => deriveAccrual(base({ invoices: [inv], creditNotes: [n2, n1] }), { diagnose: true }))
      .toThrow("Nota kredit NK-n2 bertanggal setelah invoicenya dibatalkan");
  });

  it("penjaga setelah invoice batal: pembatalan nota kredit tersisa (tanggal batal non-ISO) → throw", () => {
    const inv = invoice({ id: "G", date: "2027-04-01", tax: 110_000, cancel: "2027-04-10a", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const n1: AccrualCreditNote = { ...creditNote("G", "2027-04-05", 111_000, 11_000, "n1"), cancelDate: "2027-04-10a" };
    const n2: AccrualCreditNote = { ...creditNote("G", "2027-04-05", 111_000, 11_000, "n2"), cancelDate: "2027-04-10B" };
    expect(() => deriveAccrual(base({ invoices: [inv], creditNotes: [n2, n1] }), { diagnose: true }))
      .toThrow("Nota kredit NK-n2 dibatalkan setelah invoicenya dibatalkan");
  });
});
