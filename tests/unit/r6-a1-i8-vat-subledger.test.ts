import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants, checkProfitBridge, checkVatSubledger, netBalance, vatSubledger } from "@/lib/accounting/accrual/invariants";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import type { AccrualInput, AccrualLine } from "@/lib/accounting/accrual/types";
import { atIssue, base, bal, checkDates, creditNote, id, invoice, payment, program } from "../helpers/accrual";

/**
 * R6-A1 (audit PR #6 A-01): I-8 sub-buku PPN keluaran 2-1210 per sumber. Ekspektasi dari MASUKAN, sisi buku dari baris mesin.
 * Lampiran A laporan audit: perusakan seimbang a–e — setiap kasus memicu ≥ 1 invarian; (d) "kaki PPN R1 → 4-1100" WAJIB memicu I-8 (sebelumnya
 * lolos I-1…I-7). Hitung tangan per sumber, rentang, dan regresi positif palsu (setoran PPN lewat entri kas / jurnal manual).
 */
const tamper = (r: AccrualResult, f: (l: AccrualLine) => AccrualLine | null): AccrualResult =>
  ({ ...r, lines: r.lines.map(f).filter((l): l is AccrualLine => l !== null) });
const codes = (v: { code: string }[]) => [...new Set(v.map((x) => x.code))].sort();
const move = (source: string, sourceId: string | null, from: string, to: string) => (l: AccrualLine) =>
  (l.source === source && (sourceId === null || l.sourceId === sourceId) && l.accountId === id(from) ? { ...l, accountId: id(to) } : l);
/** Semua pemeriksa (I-1…I-6 + I-7 rentang S…to + I-8 rentang S…to). */
const all = (input: AccrualInput, r: AccrualResult, to: string) => [
  ...checkAccrualInvariants(input, r, checkDates([], input.startDate, 6).filter((d) => d <= to)),
  ...checkProfitBridge(input, r, input.startDate, to), ...checkVatSubledger(input, r, input.startDate, to),
];

// Lampiran A: satu invoice ≥ S berpajak + pembayaran sebagian.
const invA = invoice({ id: "A", date: "2027-02-01", tax: 110_000, lines: [{ net: 1_000_000, plans: [program("2027-02-10", "2027-03-20")] }] });
const inputA = base({ invoices: [invA], payments: [payment("A", "2027-02-05", 600_000, { id: "pa", vat: 60_000 })] });
const TO = "2027-06-30";

// H2 (keputusan #89, accrual-b11-branch-b.test.ts): pembalik salah catat ≥ S → kaki PPN R3c; lalu batal.
const S2 = "2026-11-10";
const bni = { id: "bni", name: "BNI", kind: "BANK" as const, openingBalance: 0, openingDate: "2026-11-09", coaAccountId: id("1-1120") };
const inputH2 = base({
  startDate: S2, accounts: [...base().accounts, bni],
  invoices: [invoice({ id: "X", date: "2026-11-02", tax: 220_000, cancel: "2026-11-20", lines: [{ net: 2_000_000, plans: [atIssue()] }] })],
  payments: [
    payment("X", "2026-11-08", 2_220_000, { id: "x8", vat: 220_000, accountId: "bni" }),
    payment("X", "2026-11-11", -2_220_000, { id: "x11", vat: -220_000, accountId: "bni", excluded: true }),
  ],
});

describe("I-8 sub-buku PPN keluaran — buku bersih", () => {
  it("hitung tangan per sumber: terbit −110.000, nota kredit +11.000 lalu batal −11.000; saldo 2-1210 = −Σ ekspektasi", () => {
    const input = base({
      invoices: [invA, invoice({ id: "B", date: "2027-05-01", tax: 55_000, lines: [{ net: 500_000, plans: [program("2027-05-01", "2027-05-31")] }] })],
      payments: [payment("A", "2027-02-05", 600_000, { id: "pa", vat: 60_000 })],
      creditNotes: [{ ...creditNote("A", "2027-03-01", 111_000, 11_000, "nka"), cancelDate: "2027-03-15", cancelledAt: "2027-03-15T03:00:00Z" }],
    });
    const r = deriveAccrual(input);
    expect(checkVatSubledger(input, r, input.startDate, TO)).toEqual([]);
    const v = vatSubledger(input, r, input.startDate, TO);
    // nota kredit +11.000 lalu batal −11.000 = bersih 0 di kedua sisi → baris tidak ditampilkan
    expect(v.rows).toEqual([{ key: "INVOICE_ISSUE", book: -165_000, expected: -165_000, difference: 0 }]);
    expect(vatSubledger(input, r, "2027-03-01", "2027-03-01").rows).toEqual([{ key: "CREDIT_NOTE", book: 11_000, expected: 11_000, difference: 0 }]);
    expect(vatSubledger(input, r, "2027-03-15", "2027-03-31").rows).toEqual([{ key: "CREDIT_NOTE", book: -11_000, expected: -11_000, difference: 0 }]);
    expect(-v.expected).toBe(bal(r.lines, "2-1210", TO)); // saldo kewajiban 2-1210 = Σ ekspektasi
    // per bulan juga bersih
    for (const [f, t] of [["2027-01-01", "2027-01-31"], ["2027-02-01", "2027-02-28"], ["2027-03-01", "2027-03-31"], ["2027-05-01", "2027-05-31"]] as const) {
      expect(checkVatSubledger(input, r, f, t), `${f}…${t}`).toEqual([]);
    }
  });

  it("rentang: dipotong ke ≥ S; seluruhnya < S → kosong; saldo awal hanya muncul bila S di dalam rentang", () => {
    const input = base({
      invoices: [invoice({ id: "O", date: "2026-12-10", tax: 110_000, lines: [{ net: 1_000_000, plans: [atIssue()] }] })],
      payments: [payment("O", "2026-12-20", 555_000, { id: "po", vat: 55_000 })],
    });
    const r = deriveAccrual(input);
    expect(vatSubledger(input, r, "2026-01-01", "2026-12-31")).toMatchObject({ from: "2027-01-01", rows: [] });
    const v = vatSubledger(input, r, "2026-06-01", "2027-01-31");
    expect(v.from).toBe("2027-01-01");
    // pindahan buku kas: PPN pembayaran < S dikredit buku kas (−55.000); b1: PPN belum dibayar 55.000 (−55.000)
    expect(v.rows).toEqual([
      { key: "ACCRUAL_OPENING:opening:receivable", book: -55_000, expected: -55_000, difference: 0 },
      { key: "ACCRUAL_OPENING:opening:transfer", book: -55_000, expected: -55_000, difference: 0 },
    ]);
    expect(vatSubledger(input, r, "2027-01-02", "2027-01-31").rows).toEqual([]);
    expect(-v.expected).toBe(bal(r.lines, "2-1210", "2027-01-31"));
  });

  it("uang muka < S atas invoice ≥ S (b3): PPN yang dibukukan buku kas pindah ke 2-1210 akrual lalu invoice terbit", () => {
    const input = base({
      invoices: [invoice({ id: "U", date: "2027-01-15", tax: 110_000, lines: [{ net: 1_000_000, plans: [atIssue()] }] })],
      payments: [payment("U", "2026-12-20", 1_110_000, { id: "pu", vat: 110_000 })],
    });
    const r = deriveAccrual(input);
    expect(checkVatSubledger(input, r, input.startDate, TO)).toEqual([]);
    expect(vatSubledger(input, r, input.startDate, TO).rows).toEqual([
      { key: "ACCRUAL_OPENING:opening:advance", book: 110_000, expected: 110_000, difference: 0 },
      { key: "ACCRUAL_OPENING:opening:transfer", book: -110_000, expected: -110_000, difference: 0 },
      { key: "INVOICE_ISSUE", book: -110_000, expected: -110_000, difference: 0 },
    ]);
  });

  it("H2 (#89): kaki PPN R3c −220.000 dan pembatalan +220.000 cocok; regresi: setoran PPN lewat entri kas & jurnal manual = cermin buku kas", () => {
    const r = deriveAccrual(inputH2, { diagnose: true });
    expect(vatSubledger(inputH2, r, S2, "2026-11-30").rows).toEqual([
      { key: "INVOICE_CANCEL", book: 220_000, expected: 220_000, difference: 0 },
      { key: "INVOICE_PAYMENT", book: -220_000, expected: -220_000, difference: 0 },
    ]);
    const entry = { id: "setor", date: "2027-02-15", createdAt: "2027-02-15T01:00:00Z", direction: "OUT" as const, amount: 50_000, accountId: "bank", counterAccountId: id("2-1210"), description: "Setor PPN", entryType: "ENTRY" as const };
    const manual = { id: "mj", label: "JM-1", date: "2027-03-01", createdAt: "2027-03-01T01:00:00Z", description: "Koreksi PPN", lines: [
      { accountId: id("2-1210"), debit: 5_000, credit: 0, memo: null }, { accountId: id("4-2100"), debit: 0, credit: 5_000, memo: null }] };
    const input = { ...inputA, entries: [entry], manual: [manual] };
    const rr = deriveAccrual(input);
    expect(checkVatSubledger(input, rr, input.startDate, TO)).toEqual([]);
    expect(vatSubledger(input, rr, input.startDate, TO).rows.map((x) => [x.key, x.expected])).toEqual([["CASH_ENTRY", 50_000], ["INVOICE_ISSUE", -110_000], ["MANUAL", 5_000]]);
  });
});

describe("I-8 — Lampiran A laporan audit (perusakan seimbang)", () => {
  const r0 = () => deriveAccrual(inputA);
  it("bersih: tanpa pelanggaran apa pun", () => { expect(all(inputA, r0(), TO)).toEqual([]); });

  it("(a) bayar Cr 1-1300 → 4-1100: I-3", () => {
    expect(codes(all(inputA, tamper(r0(), move("INVOICE_PAYMENT", "pa", "1-1300", "4-1100")), TO))).toContain("I-3");
  });
  it("(b) pengakuan 4-1100 → 4-2100: I-5", () => {
    expect(codes(all(inputA, tamper(r0(), move("REVENUE_RECOGNITION", null, "4-1100", "4-2100")), TO))).toContain("I-5");
  });
  it("(c) PPN R1 2-1210 → 2-1300: I-5 dan I-8", () => {
    const v = all(inputA, tamper(r0(), move("INVOICE_ISSUE", "A", "2-1210", "2-1300")), TO);
    expect(codes(v)).toEqual(expect.arrayContaining(["I-5", "I-8"]));
  });
  it("(d) PPN R1 2-1210 → 4-1100: lolos I-1…I-7, DITANGKAP I-8 (sumber INVOICE_ISSUE, selisih +pajak)", () => {
    const r = tamper(r0(), move("INVOICE_ISSUE", "A", "2-1210", "4-1100"));
    expect(checkAccrualInvariants(inputA, r, checkDates([], inputA.startDate, 6))).toEqual([]);
    expect(checkProfitBridge(inputA, r, inputA.startDate, TO)).toEqual([]);
    expect(profitBridge({ coa: inputA.coa, cashLines: r.cashLines, accrualLines: r.lines, from: inputA.startDate, to: TO, payments: inputA.payments }).unexplained).toBe(0);
    const v = checkVatSubledger(inputA, r, inputA.startDate, TO);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ code: "I-8", date: TO });
    expect(v[0]!.message).toContain("sumber INVOICE_ISSUE: buku akrual 0 ≠ ekspektasi -110000 (selisih 110000)");
    expect(checkVatSubledger(inputA, r, "2027-02-01", "2027-02-28")).toHaveLength(1); // bulan kejadian
    expect(checkVatSubledger(inputA, r, "2027-03-01", "2027-03-31")).toEqual([]);   // bulan lain tidak terdampak
  });
  it("(e) kaki PPN R3c 2-1210 → 3-2100 (H2): I-7 dan I-8", () => {
    const r = tamper(deriveAccrual(inputH2, { diagnose: true }), move("INVOICE_PAYMENT", "x11", "2-1210", "3-2100"));
    const v = [...checkProfitBridge(inputH2, r, S2, "2026-11-30"), ...checkVatSubledger(inputH2, r, S2, "2026-11-30")];
    expect(codes(v)).toEqual(["I-7", "I-8"]);
    expect(checkVatSubledger(inputH2, r, S2, "2026-11-30")[0]!.message).toContain("sumber INVOICE_PAYMENT");
  });
});

describe("I-8 — perusakan per sumber", () => {
  it("pembatalan invoice (R5): kaki 2-1210 → 4-1900 → I-8 INVOICE_CANCEL", () => {
    const r = tamper(deriveAccrual(inputH2, { diagnose: true }), move("INVOICE_CANCEL", "X", "2-1210", "4-1900"));
    expect(checkVatSubledger(inputH2, r, S2, "2026-11-30").map((v) => v.message)).toEqual([expect.stringContaining("sumber INVOICE_CANCEL")]);
  });
  it("pembatalan nota kredit: kaki 2-1210 → 4-1900 → I-8 CREDIT_NOTE", () => {
    const input = base({ invoices: [invA], creditNotes: [{ ...creditNote("A", "2027-03-01", 111_000, 11_000, "nk"), cancelDate: "2027-03-10", cancelledAt: "2027-03-10T03:00:00Z" }] });
    const r = tamper(deriveAccrual(input), move("CREDIT_NOTE", "nk:batal", "2-1210", "4-1900"));
    expect(checkVatSubledger(input, r, input.startDate, TO).map((v) => v.message)).toEqual([expect.stringContaining("sumber CREDIT_NOTE")]);
  });
  it("saldo awal: pindahan, b1, b3 masing-masing → I-8 dengan kunci bagian yang tepat", () => {
    const input = base({
      invoices: [invoice({ id: "O", date: "2026-12-10", tax: 110_000, lines: [{ net: 1_000_000, plans: [atIssue()] }] }), invoice({ id: "U", date: "2027-01-15", tax: 110_000, lines: [{ net: 1_000_000, plans: [atIssue()] }] })],
      payments: [payment("O", "2026-12-20", 555_000, { id: "po", vat: 55_000 }), payment("U", "2026-12-20", 1_110_000, { id: "pu", vat: 110_000 })],
    });
    const r0 = deriveAccrual(input);
    expect(checkVatSubledger(input, r0, input.startDate, TO)).toEqual([]);
    for (const part of ["transfer", "receivable", "advance"]) {
      const r = tamper(r0, move("ACCRUAL_OPENING", `opening:${part}`, "2-1210", "3-2100"));
      expect(checkVatSubledger(input, r, input.startDate, TO).map((v) => v.message), part).toEqual([expect.stringContaining(`sumber ACCRUAL_OPENING:opening:${part}`)]);
    }
  });
  it("baris 2-1210 liar dari sumber yang tidak pernah menyentuh PPN (BILL) → I-8; baris 2-1210 pada entri kas (tertaut tagihan atau tidak) tanpa cermin di buku kas → I-8", () => {
    const r0 = deriveAccrual(inputA);
    const stray: AccrualLine[] = [
      { date: "2027-04-01", order: "9", source: "BILL", sourceId: "b1", sourceLabel: "TG-1", description: "liar", accountId: id("2-1210"), debit: 0, credit: 7_000 },
      { date: "2027-04-01", order: "9", source: "BILL", sourceId: "b1", sourceLabel: "TG-1", description: "liar", accountId: id("2-1100"), debit: 7_000, credit: 0 },
    ];
    const r = { ...r0, lines: [...r0.lines, ...stray] };
    expect(checkVatSubledger(inputA, r, inputA.startDate, TO).map((v) => v.message)).toEqual([expect.stringContaining("sumber BILL: buku akrual -7000 ≠ ekspektasi 0")]);
    // review R6-A: entri tertaut tagihan TIDAK dikecualikan (R8/R9 hanya mengganti kaki lawan berakun beban) — tidak ada titik buta, dan neraca = I-8
    const linked = { ...inputA, billPayments: [{ id: "bp", billId: "b1", cashEntryId: "e1", amount: 7_000, reversal: null }] };
    const viaEntry = { ...r0, lines: [...r0.lines, { ...stray[0]!, source: "CASH_ENTRY" as const, sourceId: "e1" }, { ...stray[1]!, source: "CASH_ENTRY" as const, sourceId: "e1" }] };
    expect(checkVatSubledger(linked, viaEntry, inputA.startDate, TO).map((v) => v.message)).toEqual([expect.stringContaining("sumber CASH_ENTRY: buku akrual -7000 ≠ ekspektasi 0")]);
    expect(checkVatSubledger(inputA, viaEntry, inputA.startDate, TO)).toHaveLength(1);
    expect(vatSubledger(linked, viaEntry, inputA.startDate, TO).book).toBe(netBalance(viaEntry.lines, id("2-1210"), TO)); // sisi buku I-8 = saldo penuh 2-1210 (sama dengan baris neraca)
  });
  it("invoice tidak sah (INVOICE_INVALID) dan invoice < S yang batal < S tidak diharapkan memukul 2-1210", () => {
    const input = base({
      invoices: [
        invoice({ id: "Z", date: "2027-02-01", tax: 110_000, lines: [] }), // tanpa baris → INVOICE_INVALID
        invoice({ id: "Q", date: "2026-11-01", tax: 110_000, cancel: "2026-12-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] }),
        invoice({ id: "W", date: "2027-03-05", tax: 22_000, cancel: "2027-03-01", lines: [{ net: 200_000, plans: [atIssue()] }] }), // batal sebelum tanggalnya → efektif 5 Mar
      ],
    });
    const r = deriveAccrual(input, { diagnose: true });
    expect(r.diagnostics.map((d) => d.code)).toContain("INVOICE_INVALID");
    expect(checkVatSubledger(input, r, input.startDate, TO)).toEqual([]);
    expect(vatSubledger(input, r, input.startDate, TO).rows.map((x) => [x.key, x.expected])).toEqual([["INVOICE_CANCEL", 22_000], ["INVOICE_ISSUE", -22_000]]);
  });
});
