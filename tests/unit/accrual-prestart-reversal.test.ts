import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import { profitBridge, PRIOR_PERIOD_LABEL } from "@/lib/accounting/accrual/bridge";
import { glIncome, type GlManualJournal } from "@/lib/accounting/ledger";
import { asGlLines } from "@/lib/accounting/accrual/types";
import { atIssue, bal, base, checkDates, COA, id, invoice, S } from "../helpers/accrual";

/**
 * P0-1 · R10a (K-9): pembalik jurnal manual kas bertanggal ≥ S atas jurnal bertanggal < S = koreksi saldo awal di buku akrual.
 * Kaki 1-1300, 2-1100, dan seluruh kaki PENDAPATAN/BEBAN dialihkan ke 3-2100; kaki neraca lain tetap; buku kas tidak berubah.
 *
 * Hitung tangan (lampiran A laporan audit): invoice 1 Jun 2026 Rp1.000.000 belum dibayar; JU-1 15 Mar 2026 Dr 1-1300 / Cr 4-2100 Rp500.000;
 * JU-2 10 Jan 2027 membalik JU-1 (Dr 4-2100 / Cr 1-1300 Rp500.000).
 *   • R0: 1-1300 di-reset ke sub-buku invoice = 1.000.000 (jurnal JU-1 sudah dinetralkan ke 3-2100).
 *   • R10a: kaki Cr 1-1300 500.000 → Cr 3-2100; kaki Dr 4-2100 500.000 → Dr 3-2100. Maka 1-1300 per 31 Jan = 1.000.000, laba Jan = 0,
 *     3-2100 menerima koreksi Cr 500.000 (bekas kaki piutang) dan Dr 500.000 (bekas kaki pendapatan) — saldo bersih 3-2100 tidak berubah.
 *   • Buku kas: JU-2 tetap Dr 4-2100 / Cr 1-1300 (laba kas Jan = −500.000).
 */
const mj = (idv: string, label: string, date: string, legs: [string, number, number][]): GlManualJournal => ({
  id: idv, label, date, createdAt: `${date}T01:00:00Z`, description: `jurnal ${label}`,
  lines: legs.map(([code, debit, credit]) => ({ accountId: id(code), debit, credit, memo: null })),
});
const mirror = (j: GlManualJournal, idv: string, label: string, date: string): GlManualJournal => ({
  ...j, id: idv, label, date, createdAt: `${date}T02:00:00Z`, description: `Pembalikan: ${j.description}`,
  lines: j.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })),
});
const JAN = "2027-01-31";
const profit = (lines: Parameters<typeof asGlLines>[0], from: string, to: string) => glIncome(asGlLines(lines), COA, from, to).netProfit;
/** Mutasi debit/kredit 3-2100 dari jurnal tertentu di buku akrual. */
const equityLegs = (r: ReturnType<typeof deriveAccrual>, sourceId: string) => r.lines
  .filter((l) => l.source === "MANUAL" && l.sourceId === sourceId && l.accountId === id("3-2100"))
  .reduce((a, l) => ({ debit: a.debit + l.debit, credit: a.credit + l.credit }), { debit: 0, credit: 0 });

describe("R10a hitung tangan", () => {
  const inv = invoice({ id: "i1", date: "2026-06-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
  const ju1 = mj("j1", "JU-1", "2026-03-15", [["1-1300", 500_000, 0], ["4-2100", 0, 500_000]]);
  const ju2 = mirror(ju1, "j2", "JU-2", "2027-01-10");

  it("lampiran A: 1-1300 = 1.000.000, laba Jan 2027 = 0, 3-2100 menerima koreksi 500.000, I-1…I-6 lulus", () => {
    const input = base({ invoices: [inv], manual: [ju1, ju2], preStartReversalIds: ["j2"] });
    const r = deriveAccrual(input);
    expect(bal(r.lines, "1-1300", JAN)).toBe(1_000_000);
    expect(profit(r.lines, S, JAN)).toBe(0);
    expect(bal(r.lines, "4-2100", JAN) - bal(r.lines, "4-2100", "2026-12-31")).toBe(0);
    expect(equityLegs(r, "j2")).toEqual({ debit: 500_000, credit: 500_000 });
    // tanpa pembalik: saldo 3-2100 sama → koreksi bersih nol (pendapatan lama dihapus, piutang lama dihapus)
    const without = deriveAccrual(base({ invoices: [inv], manual: [ju1] }));
    expect(bal(r.lines, "3-2100", JAN)).toBe(bal(without.lines, "3-2100", JAN));
    expect(checkAccrualInvariants(input, r, checkDates(["2027-01-10"]))).toEqual([]);
    // memo baris yang dialihkan
    const moved = r.lines.filter((l) => l.sourceId === "j2");
    expect(moved.every((l) => l.description.endsWith(`Koreksi saldo awal (pembalik jurnal sebelum ${S})`))).toBe(true);
    // buku kas tidak berubah: JU-2 tetap di 4-2100 / 1-1300, laba kas Jan = −500.000
    const cash = r.cashLines.filter((l) => l.sourceId === "j2").map((l) => [COA.find((a) => a.id === l.accountId)!.code, l.debit, l.credit]);
    expect(cash.sort()).toEqual([["1-1300", 0, 500_000], ["4-2100", 500_000, 0]]);
    expect(glIncome(r.cashLines, COA, S, JAN).netProfit).toBe(-500_000);
  });

  it("tanpa R10a (ID tidak dikirim) masalah audit A-01 muncul: I-3 gagal dan laba Jan −500.000", () => {
    const input = base({ invoices: [inv], manual: [ju1, ju2] });
    const r = deriveAccrual(input);
    expect(bal(r.lines, "1-1300", JAN)).toBe(500_000);
    expect(profit(r.lines, S, JAN)).toBe(-500_000);
    expect(checkAccrualInvariants(input, r, [JAN]).map((v) => v.code)).toContain("I-3");
  });

  it("varian 2-1100: jurnal 2026 Dr beban / Cr 2-1100 dibalik Jan 2027 → 2-1100 = 0 (sub-buku tagihan kosong), laba Jan = 0, I-6 lulus", () => {
    const j = mj("p1", "JU-3", "2026-11-20", [["6-1600", 300_000, 0], ["2-1100", 0, 300_000]]);
    const input = base({ manual: [j, mirror(j, "p2", "JU-4", "2027-01-15")], preStartReversalIds: ["p2"] });
    const r = deriveAccrual(input);
    expect(bal(r.lines, "2-1100", JAN)).toBe(0);
    expect(profit(r.lines, S, JAN)).toBe(0);
    expect(equityLegs(r, "p2")).toEqual({ debit: 300_000, credit: 300_000 });
    expect(checkAccrualInvariants(input, r, checkDates(["2027-01-15"]))).toEqual([]);
    expect(glIncome(r.cashLines, COA, S, JAN).netProfit).toBe(300_000);
  });

  it("varian kaki aset tetap: 1-2100 tetap di akunnya, hanya kaki 2-1100 yang dialihkan", () => {
    const j = mj("f1", "JU-5", "2026-08-01", [["1-2100", 2_000_000, 0], ["2-1100", 0, 2_000_000]]);
    const input = base({ manual: [j, mirror(j, "f2", "JU-6", "2027-01-05")], preStartReversalIds: ["f2"] });
    const r = deriveAccrual(input);
    const legs = r.lines.filter((l) => l.sourceId === "f2").map((l) => [COA.find((a) => a.id === l.accountId)!.code, l.debit, l.credit]);
    expect(legs.sort()).toEqual([["1-2100", 0, 2_000_000], ["3-2100", 2_000_000, 0]]);
    expect(bal(r.lines, "1-2100", JAN)).toBe(0);
    expect(bal(r.lines, "2-1100", JAN)).toBe(0);
    expect(checkAccrualInvariants(input, r, checkDates(["2027-01-05"]))).toEqual([]);
  });

  it("pembalik atas jurnal ≥ S tidak dialihkan (baris akrual = baris kas)", () => {
    const j = mj("g1", "JU-7", "2027-01-03", [["6-1600", 100_000, 0], ["2-2100", 0, 100_000]]);
    const rev = mirror(j, "g2", "JU-8", "2027-01-09");
    const pre = mj("h1", "JU-9", "2026-05-01", [["1-1300", 50_000, 0], ["3-1100", 0, 50_000]]);
    const input = base({ manual: [j, rev, pre, mirror(pre, "h2", "JU-10", "2027-01-09")], preStartReversalIds: ["h2"] });
    const r = deriveAccrual(input);
    const strip = (ls: readonly { sourceId: string; accountId: string; debit: number; credit: number; description: string }[], sid: string) =>
      ls.filter((l) => l.sourceId === sid).map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, description: l.description }));
    expect(strip(r.lines, "g2")).toEqual(strip(r.cashLines, "g2"));
    expect(strip(r.lines, "g1")).toEqual(strip(r.cashLines, "g1"));
    // jurnal ≥ S yang dibalik: laba bersih 0 di kedua buku
    expect(bal(r.lines, "6-1600", JAN)).toBe(0);
    // pembalik atas jurnal pra-S pada akun modal 3-1100 (neraca lain) tetap di 3-1100; 1-1300 → 3-2100
    expect(strip(r.lines, "h2").map((l) => COA.find((a) => a.id === l.accountId)!.code).sort()).toEqual(["3-1100", "3-2100"]);
    expect(checkAccrualInvariants(input, r, checkDates(["2027-01-09"]))).toEqual([]);
  });

  it("jembatan laba: baris 'Koreksi periode lalu' = kaki laba rugi pembalik di buku kas; selisih tidak terjelaskan = 0", () => {
    const j3 = mj("p1", "JU-3", "2026-11-20", [["6-1600", 300_000, 0], ["2-1100", 0, 300_000]]);
    const input = base({ invoices: [inv], manual: [ju1, ju2, j3, mirror(j3, "p2", "JU-4", "2027-01-15")], preStartReversalIds: ["j2", "p2"] });
    const r = deriveAccrual(input);
    const b = profitBridge({ coa: COA, cashLines: r.cashLines, accrualLines: r.lines, from: S, to: JAN, preStartReversalIds: input.preStartReversalIds! });
    expect(b.cashProfit).toBe(-500_000 + 300_000);
    expect(b.accrualProfit).toBe(0);
    const row = b.rows.find((x) => x.key === "prior-period")!;
    expect(row).toMatchObject({ label: PRIOR_PERIOD_LABEL, amount: 200_000 });
    expect(b.unexplained).toBe(0);
    expect(b.otherAccounts).toEqual([]);
    // baris piutang/utang hanya mutasi sub-buku (tidak ada) dan R3c tidak menyerap koreksi ini
    expect(b.rows.find((x) => x.key === "receivable")!.amount).toBe(0);
    expect(b.rows.find((x) => x.key === "payable")!.amount).toBe(0);
    expect(b.rows.find((x) => x.key === "r3c")!.amount).toBe(0);
    // tanpa ID pembalik: tidak ada baris koreksi periode lalu (masukan lama tetap sah)
    expect(profitBridge({ coa: COA, cashLines: r.cashLines, accrualLines: r.lines, from: S, to: JAN }).rows.some((x) => x.key === "prior-period")).toBe(false);
  });
});

describe("pemeriksa R10a untuk db:reconcile", () => {
  it("buku hasil mesin bersih; kaki yang lolos (mesin dimanipulasi) dilaporkan", async () => {
    const { preStartReversalLeaks } = await import("@/lib/accounting/accrual/invariants");
    const inv = invoice({ id: "i1", date: "2026-06-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
    const ju1 = mj("j1", "JU-1", "2026-03-15", [["1-1300", 500_000, 0], ["4-2100", 0, 500_000]]);
    const input = base({ invoices: [inv], manual: [ju1, mirror(ju1, "j2", "JU-2", "2027-01-10")], preStartReversalIds: ["j2"] });
    const r = deriveAccrual(input);
    expect(preStartReversalLeaks(input, r)).toEqual([]);
    const unredirected = deriveAccrual({ ...input, preStartReversalIds: [] });
    expect(preStartReversalLeaks(input, unredirected)).toEqual([
      expect.stringMatching(/JU-2 \(2027-01-10\): kaki (1-1300|4-2100) tidak dialihkan/), expect.stringMatching(/JU-2 \(2027-01-10\): kaki (1-1300|4-2100) tidak dialihkan/),
    ]);
  });
});
