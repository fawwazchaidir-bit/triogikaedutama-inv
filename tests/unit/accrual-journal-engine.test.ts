import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import { accrualJournalAccountBlock, accrualJournalShapeError, autoReverseDate } from "@/lib/accounting/accrual/adjustments";
import { deriveLines, glIncome, groupJournals } from "@/lib/accounting/ledger";
import { asGlLines, type AccrualInput, type AccrualJournal, type AccrualJournalKind } from "@/lib/accounting/accrual/types";
import { add, rng, scenario } from "../helpers/accrual-scenario";
import { base, bal, checkDates, COA, id, journal, S } from "../helpers/accrual";

/**
 * WP-06 — jurnal penyesuaian akrual (R6) di mesin murni:
 *   • hitung tangan: beban/pendapatan masih harus dibayar/diterima + pembalik otomatis 1 bulan berikutnya, pembalikan manual, pergantian tahun,
 *     OPENING (§5.3) baik aktif maupun dibalik, OTHER tanpa pembalik otomatis;
 *   • buku kas TIDAK berubah (cashLines identik dengan deriveLines), invarian I-1…I-5 & rekonsiliasi laba (I-7) tetap 0;
 *   • fuzz 400 skenario (generator WP-02 + jurnal akrual acak dari RNG terpisah): mutasi per akun = model bayangan independen, I-2 & I-7.
 */
let seq = 0;
const ts = () => `2027-06-01T00:00:00.${String(seq++).padStart(6, "0")}Z`;
function aj(o: Partial<AccrualJournal> & { kind: AccrualJournalKind; date: string; lines: AccrualJournal["lines"] }): AccrualJournal {
  const n = seq;
  return { id: `j${n}`, label: `JA-${String(n).padStart(6, "0")}`, createdAt: ts(), autoReverse: o.kind !== "OTHER", description: `jurnal ${n}`, reversal: null, ...o };
}
const dr = (code: string, amount: number) => ({ accountId: id(code), debit: amount, credit: 0 });
const cr = (code: string, amount: number) => ({ accountId: id(code), debit: 0, credit: amount });
const cashEntry = (date: string, amount: number, counter: string, direction: "IN" | "OUT" = "OUT") =>
  ({ id: `e${seq++}`, date, createdAt: ts(), direction, amount, accountId: "bank", counterAccountId: id(counter), description: "entri", entryType: "ENTRY" as const });
const profit = (r: AccrualResult, from: string, to: string) => glIncome(asGlLines(r.lines), COA, from, to).netProfit;
const bridge = (input: AccrualInput, r: AccrualResult, from: string, to: string) => profitBridge({ coa: COA, cashLines: r.cashLines, accrualLines: r.lines, from, to });
function clean(input: AccrualInput, r: AccrualResult, dates = checkDates([], S, 14)) {
  expect(checkAccrualInvariants(input, r, dates)).toEqual([]);
  expect(r.cashLines).toEqual(deriveLines(input)); // buku kas tidak tersentuh
  for (const j of groupJournals(asGlLines(r.lines))) expect(j.lines.reduce((s, l) => s + l.debit - l.credit, 0)).toBe(0);
}

describe("R6 hitung tangan", () => {
  it("gaji Januari dibayar 5 Februari: beban Januari, Februari netral; 2-1400 kembali 0 tanggal 1 Februari; jembatan laba terjelaskan", () => {
    const j = aj({ kind: "ACCRUED_EXPENSE", date: "2027-01-31", lines: [dr("5-1100", 10_000_000), cr("2-1400", 10_000_000)] });
    const input = base({ accrualJournals: [j], entries: [cashEntry("2027-02-05", 10_000_000, "5-1100")] });
    const r = deriveAccrual(input);
    clean(input, r);
    expect(journal(r, "ACCRUAL_JOURNAL", j.id)).toEqual({ "5-1100": 10_000_000, "2-1400": -10_000_000 });
    expect(journal(r, "ACCRUAL_JOURNAL", `${j.id}:balik`)).toEqual({ "5-1100": -10_000_000, "2-1400": 10_000_000 });
    expect(r.lines.filter((l) => l.sourceId === `${j.id}:balik`).every((l) => l.date === "2027-02-01")).toBe(true);
    expect([bal(r.lines, "2-1400", "2027-01-31"), bal(r.lines, "2-1400", "2027-02-01")]).toEqual([10_000_000, 0]);
    expect(profit(r, "2027-01-01", "2027-01-31")).toBe(-10_000_000);
    expect(profit(r, "2027-02-01", "2027-02-28")).toBe(0); // kas 10 jt − pembalik 10 jt
    const jan = bridge(input, r, "2027-01-01", "2027-01-31");
    expect([jan.difference, jan.rows.find((x) => x.key === "accrued-expense")!.amount, jan.unexplained]).toEqual([-10_000_000, -10_000_000, 0]);
    const feb = bridge(input, r, "2027-02-01", "2027-02-28");
    expect([feb.difference, feb.unexplained]).toEqual([10_000_000, 0]);
  });

  it("pendapatan masih harus diterima: Dr 1-1310 / Cr 4-1100, pembalik 1 bulan berikutnya; pergantian tahun Desember → 1 Januari", () => {
    const a = aj({ kind: "ACCRUED_REVENUE", date: "2027-03-31", lines: [dr("1-1310", 4_000_000), cr("4-1100", 4_000_000)] });
    const b = aj({ kind: "ACCRUED_REVENUE", date: "2027-12-15", lines: [dr("1-1310", 1_500_000), cr("4-2100", 1_500_000)] });
    const input = base({ accrualJournals: [a, b] });
    const r = deriveAccrual(input);
    clean(input, r, checkDates(["2028-01-01"], S, 14));
    expect([bal(r.lines, "1-1310", "2027-03-31"), bal(r.lines, "1-1310", "2027-04-01")]).toEqual([4_000_000, 0]);
    expect(profit(r, "2027-03-01", "2027-03-31")).toBe(4_000_000);
    expect(profit(r, "2027-04-01", "2027-04-30")).toBe(-4_000_000);
    expect(r.lines.filter((l) => l.sourceId === `${b.id}:balik`).map((l) => l.date)).toEqual(["2028-01-01", "2028-01-01"]);
    expect(bridge(input, r, "2027-03-01", "2027-04-30").unexplained).toBe(0);
    expect(autoReverseDate("2027-12-31")).toBe("2028-01-01");
    expect(autoReverseDate("2027-01-31")).toBe("2027-02-01");
  });

  it("OTHER tanpa pembalik otomatis tetap di buku; pembalikan manual menggantikan pembalik otomatis", () => {
    const other = aj({ kind: "OTHER", date: "2027-02-10", autoReverse: false, lines: [dr("6-1600", 700_000), cr("2-1400", 700_000)] });
    const manual = aj({ kind: "ACCRUED_EXPENSE", date: "2027-02-15", lines: [dr("6-1300", 2_000_000), cr("2-1400", 2_000_000)] });
    manual.reversal = { id: "rev1", label: "JA-R1", date: "2027-02-20", createdAt: ts(), reason: "salah nominal" };
    const input = base({ accrualJournals: [other, manual] });
    const r = deriveAccrual(input);
    clean(input, r);
    expect(bal(r.lines, "2-1400", "2027-12-31")).toBe(700_000); // OTHER tidak dibalik
    expect(journal(r, "ACCRUAL_JOURNAL", "rev1")).toEqual({ "6-1300": -2_000_000, "2-1400": 2_000_000 });
    expect(r.lines.some((l) => l.sourceId === `${manual.id}:balik`)).toBe(false);
    expect(r.lines.filter((l) => l.sourceId === "rev1").every((l) => l.date === "2027-02-20")).toBe(true);
    expect(profit(r, "2027-02-01", "2027-02-28")).toBe(-700_000);
  });

  it("OPENING (§5.3): Dr 3-2100 / Cr 2-1400 sebagai saldo awal, pembalik Dr 2-1400 / Cr beban pada S menetralkan pembayaran kas Januari", () => {
    const j = aj({ kind: "OPENING", date: S, lines: [dr("5-1100", 3_000_000), dr("6-1300", 500_000), cr("2-1400", 3_500_000)] });
    const input = base({ accrualJournals: [j], entries: [cashEntry("2027-01-10", 3_000_000, "5-1100"), cashEntry("2027-01-10", 500_000, "6-1300")] });
    const r = deriveAccrual(input);
    clean(input, r);
    expect(journal(r, "ACCRUAL_OPENING", `opening:jurnal:${j.id}`)).toEqual({ "3-2100": 3_500_000, "2-1400": -3_500_000 });
    expect(journal(r, "ACCRUAL_JOURNAL", `${j.id}:balik`)).toEqual({ "5-1100": -3_000_000, "6-1300": -500_000, "2-1400": 3_500_000 });
    expect(bal(r.lines, "2-1400", S)).toBe(0);
    expect(profit(r, "2027-01-01", "2027-01-31")).toBe(0); // beban Desember tidak diakui ulang di Januari
    expect(r.opening.accruedExpenses).toEqual({ rows: [{ journalId: j.id, label: j.label, description: j.description, amount: 3_500_000 }], total: 3_500_000 });
    const jan = bridge(input, r, "2027-01-01", "2027-01-31");
    expect([jan.difference, jan.rows.find((x) => x.key === "accrued-expense")!.amount, jan.unexplained]).toEqual([3_500_000, 3_500_000, 0]);
  });

  it("OPENING yang dibalik: saldo awal dicerminkan pada S, tanpa pembalik otomatis — seakan tidak pernah ada", () => {
    const j = aj({ kind: "OPENING", date: S, lines: [dr("5-1100", 3_000_000), cr("2-1400", 3_000_000)] });
    j.reversal = { id: "r-open", label: "JA-RO", date: S, createdAt: ts(), reason: "dobel catat" };
    const input = base({ accrualJournals: [j], entries: [cashEntry("2027-01-10", 3_000_000, "5-1100")] });
    const r = deriveAccrual(input);
    clean(input, r);
    expect(journal(r, "ACCRUAL_OPENING", `opening:jurnal:${j.id}:batal`)).toEqual({ "3-2100": -3_000_000, "2-1400": 3_000_000 });
    expect(r.lines.some((l) => l.source === "ACCRUAL_JOURNAL")).toBe(false);
    expect(bal(r.lines, "3-2100", S)).toBe(bal(deriveAccrual(base({ entries: input.entries })).lines, "3-2100", S));
    expect(profit(r, "2027-01-01", "2027-01-31")).toBe(-3_000_000);
    expect(r.opening.accruedExpenses.total).toBe(0);
  });

  it("menolak masukan yang tidak mungkin (pagar trigger juga ada di database)", () => {
    const L = [dr("5-1100", 1), cr("2-1400", 1)];
    expect(() => deriveAccrual(base({ accrualJournals: [aj({ kind: "OPENING", date: "2027-01-02", lines: L })] }))).toThrow(/bukan tanggal mulai/);
    expect(() => deriveAccrual(base({ accrualJournals: [aj({ kind: "OTHER", date: "2026-12-31", lines: L })] }))).toThrow(/sebelum buku akrual/);
    expect(() => deriveAccrual(base({ accrualJournals: [aj({ kind: "OTHER", date: "2027-01-05", lines: [dr("5-1100", 2), cr("2-1400", 1)] })] }))).toThrow(/tidak seimbang/);
    const late = aj({ kind: "ACCRUED_EXPENSE", date: "2027-01-05", lines: L, reversal: { id: "x", label: "x", date: "2027-02-01", createdAt: ts(), reason: "terlambat" } });
    expect(() => deriveAccrual(base({ accrualJournals: [late] }))).toThrow(/dibalik otomatis/);
    const early = aj({ kind: "OTHER", date: "2027-01-05", lines: L, reversal: { id: "y", label: "y", date: "2027-01-04", createdAt: ts(), reason: "mendahului" } });
    expect(() => deriveAccrual(base({ accrualJournals: [early] }))).toThrow(/mendahului/);
  });

  it("aturan akun & bentuk per jenis (dipakai service; sama dengan trigger)", () => {
    const acct = (code: string) => COA.find((a) => a.code === code)!;
    expect(["5-1100", "4-1100", "4-2100", "1-1310", "2-1400"].map((c) => accrualJournalAccountBlock(acct(c)))).toEqual([null, null, null, null, null]);
    for (const c of ["1-1200", "1-1300", "1-1450", "1-1500", "2-1100", "2-1300", "2-1310", "3-2100", "3-2200", "4-1900"]) expect(accrualJournalAccountBlock(acct(c)), c).not.toBeNull();
    const l = (code: string, debit: number, credit: number) => ({ ...acct(code), debit, credit });
    expect(accrualJournalShapeError("ACCRUED_EXPENSE", [l("5-1100", 1, 0), l("4-2100", 0, 1)])).toMatch(/kredit 2-1400/);
    expect(accrualJournalShapeError("ACCRUED_REVENUE", [l("5-1100", 1, 0), l("4-2100", 0, 1)])).toMatch(/debit 1-1310/);
    expect(accrualJournalShapeError("OPENING", [l("1-1310", 1, 0), l("2-1400", 0, 1)])).toMatch(/pembuka hanya boleh/);
    expect(accrualJournalShapeError("OPENING", [l("5-1100", 1, 0), l("2-1400", 0, 1)])).toBeNull();
    expect(accrualJournalShapeError("OTHER", [l("5-1100", 1, 0), l("4-2100", 0, 1)])).toBeNull();
  });
});

// ─────────────────────────────── fuzz ───────────────────────────────
const EXPENSES = ["5-1100", "6-1300", "6-1600"], REVENUES = ["4-1100", "4-2100"];
function randomJournals(input: AccrualInput, seed: number): AccrualJournal[] {
  const r = rng(seed);
  const S0 = input.startDate;
  const out: AccrualJournal[] = [];
  const n = r.int(0, 7);
  for (let k = 0; k < n; k++) {
    const kind = r.pick(["ACCRUED_EXPENSE", "ACCRUED_REVENUE", "OTHER", "OPENING"] as const);
    const date = kind === "OPENING" ? S0 : add(S0, r.int(0, 200));
    const amt = () => r.int(1, 50) * 100_000;
    let lines: AccrualJournal["lines"];
    if (kind === "ACCRUED_EXPENSE" || kind === "OPENING") {
      const parts = Array.from({ length: r.int(1, 2) }, () => ({ code: r.pick(EXPENSES), a: amt() }));
      lines = [...parts.map((p) => dr(p.code, p.a)), cr("2-1400", parts.reduce((s, p) => s + p.a, 0))];
    } else if (kind === "ACCRUED_REVENUE") {
      const a = amt(); lines = [dr("1-1310", a), cr(r.pick(REVENUES), a)];
    } else {
      const a = amt(); lines = r.pick([[dr(r.pick(EXPENSES), a), cr(r.pick(REVENUES), a)], [dr("1-1310", a), cr("2-1400", a)], [dr(r.pick(EXPENSES), a), cr("2-1400", a)]]);
    }
    const autoReverse = kind === "OPENING" ? true : kind === "OTHER" ? r.chance(0.3) : r.chance(0.85);
    const j: AccrualJournal = { id: `fz${seed}-${k}`, label: `JA-${seed}-${k}`, kind, date, createdAt: `2027-01-01T00:00:00.${String(k).padStart(6, "0")}Z`, autoReverse, description: "fuzz", lines, reversal: null };
    if (r.chance(0.3)) {
      const limit = kind === "OPENING" ? 0 : autoReverse ? Math.max(0, Math.round((Date.parse(autoReverseDate(date)) - Date.parse(date)) / 86_400_000) - 1) : 90;
      j.reversal = { id: `${j.id}r`, label: `${j.label}R`, date: kind === "OPENING" ? S0 : add(date, r.int(0, limit)), createdAt: "2027-12-31T00:00:00.000000Z", reason: "fuzz" };
    }
    out.push(j);
  }
  return out;
}

/** Model bayangan independen: mutasi (debit − kredit) per akun yang DITAMBAHKAN jurnal akrual sampai tanggal `d`. */
function model(js: AccrualJournal[], S0: string, d: string): Record<string, number> {
  const out: Record<string, number> = {};
  const addTo = (accountId: string, v: number) => { if (v) out[accountId] = (out[accountId] ?? 0) + v; };
  const plType = (accountId: string) => { const t = COA.find((a) => a.id === accountId)!.type; return t === "PENDAPATAN" || t === "BEBAN"; };
  for (const j of js) {
    for (const l of j.lines) {
      const v = l.debit - l.credit;
      if (j.kind === "OPENING") {
        if (d < S0) continue;
        // saldo awal: kaki beban → 3-2100; pembalik otomatis pada S: −v pada akun asal. Bila dibalik: semuanya 0.
        if (j.reversal) continue;
        if (plType(l.accountId)) { addTo(id("3-2100"), v); addTo(l.accountId, -v); }
        continue;
      }
      const end = j.reversal ? j.reversal.date : j.autoReverse ? autoReverseDate(j.date) : null;
      if (j.date <= d && !(end !== null && end <= d)) addTo(l.accountId, v);
    }
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== 0));
}

describe("fuzz R6: 400 skenario (generator WP-02 + jurnal akrual acak)", () => {
  it("mutasi per akun = model bayangan; buku kas identik; I-1…I-5 dan selisih laba tak terjelaskan = 0", () => {
    let journals = 0, reversed = 0, openings = 0;
    for (let k = 0; k < 400; k++) {
      const plain = scenario(20_271_206 + k);
      const js = randomJournals(plain, 9_000 + k);
      journals += js.length; reversed += js.filter((j) => j.reversal).length; openings += js.filter((j) => j.kind === "OPENING").length;
      const input = { ...plain, accrualJournals: js };
      let r: AccrualResult, r0: AccrualResult;
      try { r = deriveAccrual(input); r0 = deriveAccrual(plain); } catch (e) { throw new Error(`skenario ${k}: ${(e as Error).message}`); }
      const S0 = input.startDate;
      expect(r.cashLines).toEqual(r0.cashLines);
      const dates = [...new Set([S0, ...js.flatMap((j) => [j.date, autoReverseDate(j.date), ...(j.reversal ? [j.reversal.date] : [])]), ...Array.from({ length: 9 }, (_, m) => add(S0, m * 30))])].filter((d) => d >= S0).sort();
      expect(checkAccrualInvariants(input, r, dates), `skenario ${k}`).toEqual([]);
      for (const d of dates) {
        const delta: Record<string, number> = {};
        for (const l of r.lines) if (l.date <= d) delta[l.accountId] = (delta[l.accountId] ?? 0) + l.debit - l.credit;
        for (const l of r0.lines) if (l.date <= d) delta[l.accountId] = (delta[l.accountId] ?? 0) - (l.debit - l.credit);
        expect(Object.fromEntries(Object.entries(delta).filter(([, v]) => v !== 0)), `skenario ${k} tanggal ${d}`).toEqual(model(js, S0, d));
      }
      const g = rng(k + 31);
      for (let t = 0; t < 3; t++) {
        const from = add(S0, g.int(0, 150)), to = add(from, g.int(0, 120));
        const b = bridge(input, r, from, to);
        expect([b.unexplained, b.otherAccounts], `skenario ${k} ${from}..${to}`).toEqual([0, []]);
      }
    }
    expect(journals).toBeGreaterThan(1_000);
    expect(reversed).toBeGreaterThan(200);
    expect(openings).toBeGreaterThan(150);
  }, 30_000);
});
