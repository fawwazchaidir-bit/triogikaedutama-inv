import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { asGlLines } from "@/lib/accounting/accrual/types";
import { accrualDashboardFigures } from "@/lib/accounting/accrual/dashboard";
import { glIncome } from "@/lib/accounting/ledger";
import { compactRupiah, niceRange, niceScale } from "@/components/trend-chart";
import { scenario } from "../helpers/accrual-scenario";
import { COA, S, atIssue, base, invoice, id } from "../helpers/accrual";

/**
 * Keputusan #94 (WP-11): angka dashboard buku akrual = Laba Rugi basis akrual (glIncome totalRevenue) & saldo 2-1300; tren per bulan
 * menjumlah ke total; bulan sebelum S / sesudah asOf = null; nilai bulan boleh negatif.
 */
const MONTHS = ["2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06"];

describe("accrualDashboardFigures", () => {
  it("fuzz 60 skenario: diakui = Laba Rugi akrual rentang yang sama; Σ tren = diakui; diterima di muka = −saldo 2-1300", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = deriveAccrual(scenario(seed), { diagnose: true });
      const lines = asGlLines(r.lines);
      const asOf = "2027-05-17";
      const f = accrualDashboardFigures(lines, COA, S, "2026-11-01", asOf, MONTHS);
      expect(f.recognized, `seed ${seed}`).toBe(glIncome(lines, COA, S, asOf).totalRevenue);
      expect(f.trend.reduce((s, t) => s + (t.recognized ?? 0), 0), `seed ${seed}`).toBe(f.recognized);
      const def = lines.filter((l) => l.accountId === id("2-1300") && l.date <= asOf).reduce((s, l) => s + l.credit - l.debit, 0);
      expect(f.deferred, `seed ${seed}`).toBe(def);
      expect(f.trend.find((t) => t.month === "2026-12")!.recognized).toBeNull(); // sebelum S
      expect(f.trend.find((t) => t.month === "2027-06")!.recognized).toBeNull(); // sesudah asOf
      expect([f.from, f.to, f.clamped]).toEqual([S, asOf, true]);
    }
  });

  it("bulan bisa negatif: invoice diakui Januari, dibatalkan Februari → Februari < 0", () => {
    const inv = { ...invoice({ id: "i1", date: "2027-01-05", lines: [{ net: 1_000_000, plans: [atIssue()] }] }), cancelDate: "2027-02-10" };
    const lines = asGlLines(deriveAccrual(base({ invoices: [inv] })).lines);
    const f = accrualDashboardFigures(lines, COA, S, "2027-01-01", "2027-02-28", ["2027-01", "2027-02"]);
    expect(f.trend.map((t) => t.recognized)).toEqual([1_000_000, -1_000_000]);
    expect([f.recognized, f.contra]).toEqual([0, 1_000_000]);
  });
});

describe("niceRange (sumbu dengan nilai negatif)", () => {
  it("tanpa negatif = niceScale; dengan negatif mencakup min & max, langkah rata, memuat 0", () => {
    expect(niceRange(0, 37_000_000)).toEqual({ bottom: 0, ...niceScale(37_000_000) });
    const r = niceRange(-3_000_000, 12_000_000);
    expect(r.bottom).toBeLessThanOrEqual(-3_000_000);
    expect(r.top).toBeGreaterThanOrEqual(12_000_000);
    expect(r.ticks).toContain(0);
    const steps = r.ticks.slice(1).map((t, i) => t - r.ticks[i]!);
    expect(new Set(steps).size).toBe(1);
  });
  it("review WP-11: label sumbu negatif diringkas (−5 Jt), positif tetap", () => {
    expect([compactRupiah(-5_000_000), compactRupiah(-1_500), compactRupiah(5_000_000), compactRupiah(0)]).toEqual(["−5 Jt", "−1,5 Rb", "5 Jt", "0"]);
  });
});
