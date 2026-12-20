import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { expectedAdvances, expectedReceivable, netBalance } from "@/lib/accounting/accrual/invariants";
import { prevDay } from "@/lib/accounting/accrual/recognition";
import type { AccrualInput, AccrualLine } from "@/lib/accounting/accrual/types";
import { add, rng, scenario } from "../helpers/accrual-scenario";
import { base, COA, creditNote, id, invoice, payment, program } from "../helpers/accrual";

/**
 * REKONSILIASI LABA KAS ↔ AKRUAL (I-7, bridge.ts):
 *   • hitung tangan: setiap pos jembatan;
 *   • fuzz 1.000 skenario (generator WP-02) × rentang acak ≥ S: selisih tidak terjelaskan = 0, tidak ada akun neraca lain yang berbeda, dan pos piutang /
 *     uang muka = ORACLE sub-buku independen (expectedReceivable / expectedAdvances, bukan baris buku besar);
 *   • uji mutasi: buku yang rusak HARUS menghasilkan selisih tidak terjelaskan ≠ 0.
 */
const run = (input: AccrualInput, r: AccrualResult, from: string, to: string) =>
  profitBridge({ coa: input.coa, cashLines: r.cashLines, accrualLines: r.lines, from, to });
const row = (b: ReturnType<typeof profitBridge>, key: string) => b.rows.find((x) => x.key === key)!.amount;

describe("rekonsiliasi laba: hitung tangan", () => {
  it("invoice ber-PPN, DP sebelum tanggal invoice, pelunasan, nota kredit", () => {
    // A: 1.000.000 + PPN 110.000, program 10 Feb – 20 Mar (39 hari). DP 333.000 (1 Feb, sebelum invoice 5 Feb), pelunasan 777.000 (25 Feb).
    const input = base({
      invoices: [invoice({ id: "A", date: "2027-02-05", tax: 110_000, lines: [{ net: 1_000_000, plans: [program("2027-02-10", "2027-03-20")] }] })],
      payments: [payment("A", "2027-02-01", 333_000, { id: "dp", vat: 33_000 }), payment("A", "2027-02-25", 777_000, { id: "p2", vat: 77_000 })],
    });
    const r = deriveAccrual(input);
    const b = run(input, r, "2027-02-01", "2027-02-28");
    // akrual: 19/39 × 1.000.000 diakui 28 Feb = 487.179; kas: (333.000 − 33.000) + (777.000 − 77.000) = 1.000.000
    expect(b.accrualProfit).toBe(487_179);
    expect(b.cashProfit).toBe(1_000_000);
    expect(row(b, "receivable")).toBe(0); // 1.110.000 − 333.000 (uang muka → pelunasan) − 777.000
    expect(row(b, "advance")).toBe(0); // dibentuk 1 Feb, dipakai 5 Feb
    expect(row(b, "deferred")).toBe(-(1_000_000 - 487_179));
    expect(row(b, "tax")).toBe(0); // akrual Cr 110.000 saat terbit; kas Cr 33.000 + 77.000
    expect(b.unexplained).toBe(0);
    expect(b.otherAccounts).toEqual([]);
    // sebelum invoice terbit: hanya uang muka
    const early = run(input, r, "2027-02-01", "2027-02-03");
    expect([early.accrualProfit, early.cashProfit, row(early, "advance"), row(early, "tax"), early.unexplained]).toEqual([0, 300_000, -333_000, 33_000, 0]);
    // dengan nota kredit Maret
    const withNote = base({ ...input, creditNotes: [creditNote("A", "2027-03-01", 111_000, 11_000, "nk")] });
    const b2 = run(withNote, deriveAccrual(withNote), "2027-03-01", "2027-03-31");
    expect(b2.unexplained).toBe(0);
    expect(row(b2, "receivable")).toBe(-111_000);
    expect(row(b2, "tax")).toBe(11_000);
  });
});

describe("rekonsiliasi laba: fuzz 1.000 skenario", () => {
  it("selisih tidak terjelaskan = 0; pos piutang & uang muka = oracle sub-buku", () => {
    let nonZero = 0, receivableChecks = 0;
    for (let k = 0; k < 1_000; k++) {
      const input = scenario(20_270_404 + k);
      const r = deriveAccrual(input);
      const S = input.startDate;
      const g = rng(k + 7);
      for (let t = 0; t < 4; t++) {
        const from = add(S, g.int(0, 150)), to = add(from, g.int(0, 120));
        const b = run(input, r, from, to);
        expect(b.unexplained, `skenario ${k} ${from}..${to}`).toBe(0);
        expect(b.otherAccounts, `skenario ${k} ${from}..${to}`).toEqual([]);
        expect(b.difference).toBe(b.explained);
        if (b.difference !== 0) nonZero++;
        if (from > S) {
          // oracle: perubahan sub-buku invoice (I-3/I-4) dikurangi mutasi buku kas pada akun yang sama
          const cashΔ = (code: string) => netBalance(r.cashLines, id(code), to) - netBalance(r.cashLines, id(code), prevDay(from));
          expect(row(b, "receivable"), `piutang skenario ${k}`).toBe((expectedReceivable(input, to) - expectedReceivable(input, prevDay(from)) - cashΔ("1-1300")) || 0);
          expect(row(b, "advance"), `uang muka skenario ${k}`).toBe((-(expectedAdvances(input, to) - expectedAdvances(input, prevDay(from))) - cashΔ("2-1310")) || 0);
          receivableChecks++;
        }
      }
    }
    expect(nonZero).toBeGreaterThan(1_000); // jembatan benar-benar diuji dengan laba yang berbeda
    expect(receivableChecks).toBeGreaterThan(2_000);
  }, 300_000);
});

describe("rekonsiliasi laba: uji mutasi (buku rusak → selisih tidak terjelaskan ≠ 0)", () => {
  const input = base({
    invoices: [invoice({ id: "A", date: "2027-02-05", tax: 110_000, lines: [{ net: 1_000_000, plans: [program("2027-02-10", "2027-03-20")] }] })],
    payments: [payment("A", "2027-02-25", 1_110_000, { id: "p", vat: 110_000 })],
  });
  const good = deriveAccrual(input);
  const tamper = (f: (l: AccrualLine) => AccrualLine | null) => ({ ...good, lines: good.lines.map(f).filter((l): l is AccrualLine => l !== null) });
  const at = (r: AccrualResult) => run(input, r, "2027-02-01", "2027-03-31");

  it("buku yang benar: 0", () => expect(at(good).unexplained).toBe(0));
  it("satu kaki pengakuan pendapatan dibuang (jurnal tidak seimbang)", () => {
    let dropped = false;
    const r = tamper((l) => (!dropped && l.source === "REVENUE_RECOGNITION" && l.accountId === id("2-1300") ? ((dropped = true), null) : l));
    expect(at(r).unexplained).not.toBe(0);
  });
  it("kaki kas dipindah ke akun neraca lain (I-1 rusak, jurnal tetap seimbang)", () => {
    const r = tamper((l) => (l.sourceId === "p" && l.accountId === id("1-1200") ? { ...l, accountId: id("1-2100") } : l));
    const b = at(r);
    expect(b.otherAccounts.map((a) => a.code)).toEqual(["1-1200", "1-2100"].filter((c) => b.otherAccounts.some((a) => a.code === c)));
    expect(b.otherAccounts.length).toBeGreaterThan(0);
  });
  it("pendapatan ditangguhkan diposting ke akun neraca yang salah", () => {
    const r = tamper((l) => (l.source === "INVOICE_ISSUE" && l.accountId === id("2-1300") ? { ...l, accountId: id("2-2100") } : l));
    const b = at(r);
    expect(b.otherAccounts.map((a) => a.code)).toEqual(["2-2100"]);
    expect(b.unexplained).not.toBe(0);
  });
  it("kas: beban dicatat ganda hanya di buku akrual", () => {
    const extra: AccrualLine[] = [
      { date: "2027-02-15", order: "x", source: "CASH_ENTRY", sourceId: "x", sourceLabel: "x", description: "x", accountId: id("6-1600"), debit: 50_000, credit: 0 },
      { date: "2027-02-15", order: "x", source: "CASH_ENTRY", sourceId: "x", sourceLabel: "x", description: "x", accountId: id("1-1200"), debit: 0, credit: 50_000 },
    ];
    const b = at({ ...good, lines: [...good.lines, ...extra] });
    expect(b.unexplained).toBe(-50_000);
    expect(b.otherAccounts).toEqual([{ code: "1-1200", name: expect.any(String), amount: -50_000 }]);
  });
  it("COA tanpa akun akrual opsional (1-1310, 1-1500, 2-1400, 1-1410): pos bernilai 0, tetap tidak ada selisih", () => {
    const coa = COA.filter((a) => !["1-1310", "1-1500", "2-1400", "1-1410"].includes(a.code));
    const b = profitBridge({ coa, cashLines: good.cashLines, accrualLines: good.lines, from: "2027-02-01", to: "2027-03-31" });
    expect(b.unexplained).toBe(0);
    expect(row(b, "prepaid")).toBe(0);
  });
});
