import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import type { AccrualBillPayment, AccrualInput, AccrualPrepaidSchedule, AccrualVendorBill } from "@/lib/accounting/accrual/types";
import type { GlEntry } from "@/lib/accounting/ledger";
import { base, bal, checkDates, COA, id, journal, S } from "../helpers/accrual";
import { add } from "../helpers/accrual-scenario";
import { diffDays } from "@/lib/finance/due-date";

/**
 * MESIN R9 + R0 bagian 1-1500 (WP-08), murni.
 *   • hitung tangan: catch-up pada tanggal entri, segmen bulanan §5.1, jadwal sebagian (sisa tetap beban), pembalikan di tengah jalan,
 *     entri < S (saldo awal), perubahan jadwal (selisih nominal & "hentikan"), penolakan masukan tidak mungkin;
 *   • fuzz 600 skenario bersemi: MODEL BAYANGAN independen di file ini (selisih buku akrual dengan vs tanpa jadwal per akun per tanggal),
 *     I-1…I-6, dan baris buku kas identik dengan/tanpa jadwal — jadwal tidak pernah menyentuh buku kas.
 */
let n = 0;
const at = () => `2026-06-01T00:00:${String(n++).padStart(6, "0")}Z`;
const out = (eid: string, date: string, amount: number, counter: string, type: GlEntry["entryType"] = "ENTRY"): GlEntry =>
  ({ id: eid, date, createdAt: at(), direction: type === "ENTRY" ? "OUT" : "IN", amount, accountId: "bank", counterAccountId: id(counter), description: eid, entryType: type });
type V = AccrualPrepaidSchedule["versions"][number];
const v = (coverageStart: string, coverageEnd: string, amount: number, seq = 1, effectiveFrom = coverageStart): V => ({ seq, coverageStart, coverageEnd, amount, effectiveFrom });
const sched = (e: GlEntry, versions: V[], reversal: GlEntry | null = null): AccrualPrepaidSchedule =>
  ({ cashEntryId: e.id, label: `PB-${e.id}`, versions: versions.map((x, i) => ({ ...x, seq: i + 1, effectiveFrom: i === 0 ? e.date : x.effectiveFrom < e.date ? e.date : x.effectiveFrom })), reversal: reversal ? { entryId: reversal.id, date: reversal.date } : null });
const ok = (input: AccrualInput, extra: string[] = []) => {
  const r = deriveAccrual(input);
  expect(checkAccrualInvariants(input, r, checkDates(extra, S, 14))).toEqual([]);
  return r;
};
const amort = (r: ReturnType<typeof deriveAccrual>, eid: string) =>
  r.lines.filter((l) => l.source === "PREPAID_AMORTIZATION" && l.sourceId.startsWith(`${eid}@`) && l.accountId === id("1-1500")).map((l) => [l.date, l.credit - l.debit] as const);

describe("hitung tangan R9", () => {
  it("12 jt dibayar 10 Jan untuk 10 Jan–31 Des: catch-up 1 hari tetap beban, sisanya Dr 1-1500; segmen akhir bulan; segmen terakhir mengambil sisa", () => {
    const e = out("e1", "2027-01-10", 12_000_000, "6-1600");
    const r = ok(base({ entries: [e], prepaidSchedules: [sched(e, [v("2027-01-10", "2027-12-31", 12_000_000)])] }), ["2027-01-10"]);
    // 356 hari manfaat; catch-up ⌊12.000.000 × 1/356⌋ = 33.707 → ditangguhkan 11.966.293
    expect(journal(r, "CASH_ENTRY", "e1")).toEqual({ "1-1200": -12_000_000, "6-1600": 33_707, "1-1500": 11_966_293 });
    const segs = amort(r, "e1");
    // Jan: ⌊11.966.293 × 21/355⌋ = 707.865; Feb: ⌊11.258.428 × 28/334⌋ = 943.820
    expect(segs.slice(0, 2)).toEqual([["2027-01-31", 707_865], ["2027-02-28", 943_820]]);
    expect(segs.map((s) => s[0])).toEqual(checkDates([], S, 12).filter((d) => d !== S));
    expect(segs.reduce((s, x) => s + x[1], 0)).toBe(11_966_293);
    expect(journal(r, "PREPAID_AMORTIZATION", "e1@2027-01-31")).toEqual({ "6-1600": 707_865, "1-1500": -707_865 });
    expect([bal(r.lines, "1-1500", "2027-01-10"), bal(r.lines, "1-1500", "2027-02-28"), bal(r.lines, "1-1500", "2027-12-31")]).toEqual([11_966_293, 10_314_608, 0]);
    expect(bal(r.lines, "6-1600", "2027-12-31")).toBe(12_000_000);
    expect(r.cashLines).toEqual(deriveAccrual(base({ entries: [e] })).cashLines);
  });

  it("jadwal sebagian: 15 jt dibayar, 12 jt dijadwalkan → 3 jt + catch-up tetap beban pada tanggal entri", () => {
    const e = out("e2", "2027-01-10", 15_000_000, "6-1600");
    const r = ok(base({ entries: [e], prepaidSchedules: [sched(e, [v("2027-01-10", "2027-12-31", 12_000_000)])] }));
    expect(journal(r, "CASH_ENTRY", "e2")).toEqual({ "1-1200": -15_000_000, "6-1600": 3_033_707, "1-1500": 11_966_293 });
  });

  it("pembalikan 15 Mar: amortisasi berhenti (segmen Maret tidak dibukukan), Cr 1-1500 sisa + Cr beban bagian teramortisasi → laba rugi entri nol", () => {
    const e = out("e3", "2027-01-10", 12_000_000, "6-1600");
    const rv = out("e3r", "2027-03-15", 12_000_000, "6-1600", "REVERSAL");
    const r = ok(base({ entries: [e, rv], prepaidSchedules: [sched(e, [v("2027-01-10", "2027-12-31", 12_000_000)], rv)] }), ["2027-03-14", "2027-03-15"]);
    expect(amort(r, "e3")).toEqual([["2027-01-31", 707_865], ["2027-02-28", 943_820]]);
    expect(journal(r, "CASH_ENTRY", "e3r")).toEqual({ "1-1200": 12_000_000, "6-1600": -1_685_392, "1-1500": -10_314_608 });
    expect([bal(r.lines, "1-1500", "2027-03-15"), bal(r.lines, "6-1600", "2027-03-15"), bal(r.lines, "6-1600", "2027-12-31")]).toEqual([0, 0, 0]);
  });

  it("entri < S: sisa per S−1 menjadi saldo awal Dr 1-1500 / Cr 3-2100, amortisasi berlanjut ≥ S; pembalikan ≥ S menutup sisanya", () => {
    const e = out("e4", "2026-11-15", 1_200_000, "6-1300");
    const r = ok(base({ entries: [e], prepaidSchedules: [sched(e, [v("2026-11-15", "2027-04-30", 1_200_000)])] }));
    // 167 hari; catch-up 7.185; Nov ⌊1.192.815 × 15/166⌋ = 107.784; Des ⌊1.085.031 × 31/151⌋ = 222.754 → sisa 862.277
    expect(r.opening.prepaid.rows).toEqual([{ entryId: "e4", label: "PB-e4", entryDate: "2026-11-15", counterAccountId: id("6-1300"), amount: 1_200_000, amortizedBefore: 330_538, remaining: 862_277 }]);
    expect(journal(r, "ACCRUAL_OPENING", "opening:prepaid")).toEqual({ "1-1500": 862_277, "3-2100": -862_277 });
    expect(amort(r, "e4")[0]).toEqual(["2027-01-31", 222_754]); // ⌊862.277 × 31/120⌋
    expect([bal(r.lines, "1-1500", S), bal(r.lines, "1-1500", "2027-04-30"), bal(r.lines, "6-1300", "2027-04-30")]).toEqual([862_277, 0, 862_277]);

    const rv = out("e4r", "2027-02-10", 1_200_000, "6-1300", "REVERSAL");
    const r2 = ok(base({ entries: [e, rv], prepaidSchedules: [sched(e, [v("2026-11-15", "2027-04-30", 1_200_000)], rv)] }), ["2027-02-10"]);
    expect(journal(r2, "CASH_ENTRY", "e4r")).toEqual({ "1-1200": 1_200_000, "6-1300": -560_477, "1-1500": -639_523 });
    // laba rugi ≥ S: amortisasi Jan 222.754 − Cr beban pembalik 560.477 = −337.723 = kebalikan beban < S (1.200.000 − 862.277) yang sudah masuk 3-2100
    expect(bal(r2.lines, "6-1300", "2027-02-10")).toBe(-337_723);

    // dibalik sebelum S: tidak ada saldo awal 1-1500
    const early = out("e4x", "2026-12-20", 1_200_000, "6-1300", "REVERSAL");
    const r3 = ok(base({ entries: [e, early], prepaidSchedules: [sched(e, [v("2026-11-15", "2027-04-30", 1_200_000)], early)] }));
    expect(r3.opening.prepaid.total).toBe(0);
    expect(r3.lines.some((l) => l.accountId === id("1-1500"))).toBe(false);
  });

  it("perubahan jadwal: seq 2 berlaku sejak tanggal entri menggantikan seluruhnya; seq berlaku kemudian (jalur WP-10) — selisih nominal & hentikan", () => {
    const e = out("e5", "2027-01-10", 12_000_000, "6-1600");
    const s1 = v("2027-01-10", "2027-12-31", 12_000_000);
    const replaced = ok(base({ entries: [e], prepaidSchedules: [sched(e, [s1, v("2027-02-01", "2027-07-31", 6_000_000, 2, "2027-01-10")])] }));
    // seq 2 menggantikan sejak 10 Jan: mulai 1 Feb (tanpa catch-up) → 6 jt ditangguhkan, 6 jt beban pada tanggal entri
    expect(journal(replaced, "CASH_ENTRY", "e5")).toEqual({ "1-1200": -12_000_000, "6-1600": 6_000_000, "1-1500": 6_000_000 });
    expect(amort(replaced, "e5")[0]).toEqual(["2027-02-28", 928_176]); // ⌊6.000.000 × 28/181⌋

    // seq 2 berlaku 1 Apr (setelah WP-10): nominal 10 jt & manfaat berakhir 31 Mar → selisih −2 jt dan seluruh sisa dibebankan pada 1 Apr
    const later = ok(base({ entries: [e], prepaidSchedules: [sched(e, [s1, v("2027-01-10", "2027-03-31", 10_000_000, 2, "2027-04-01")])] }), ["2027-04-01"]);
    expect(amort(later, "e5").slice(2)).toEqual([["2027-03-31", 1_044_943], ["2027-04-01", 2_000_000], ["2027-04-01", 7_269_665]]); // Mar ⌊10.314.608 × 31/306⌋
    expect(journal(later, "PREPAID_AMORTIZATION", "e5@2027-04-01~adj")).toEqual({ "6-1600": 2_000_000, "1-1500": -2_000_000 });
    expect([bal(later.lines, "1-1500", "2027-03-31"), bal(later.lines, "1-1500", "2027-04-01"), bal(later.lines, "6-1600", "2027-12-31")]).toEqual([9_269_665, 0, 12_000_000]);
    // nominal naik setelah amortisasi selesai: selisih Dr 1-1500 lalu disebar atas manfaat baru
    const up = ok(base({ entries: [out("e7", "2027-01-10", 12_000_000, "6-1600")], prepaidSchedules: [sched(out("e7", "2027-01-10", 1, "6-1600"), [v("2027-01-10", "2027-02-28", 1_000_000), v("2027-05-01", "2027-06-30", 3_000_000, 2, "2027-05-01")])] }), ["2027-05-01"]);
    expect(journal(up, "PREPAID_AMORTIZATION", "e7@2027-05-01~adj")).toEqual({ "6-1600": -2_000_000, "1-1500": 2_000_000 });
    expect([bal(up.lines, "1-1500", "2027-04-30"), bal(up.lines, "1-1500", "2027-05-01"), bal(up.lines, "1-1500", "2027-06-30")]).toEqual([0, 2_000_000, 0]);
  });

  it("menolak masukan yang tidak mungkin", () => {
    const e = out("e6", "2027-01-10", 1_000_000, "6-1600");
    const sc = (o: Partial<AccrualPrepaidSchedule>, entries: GlEntry[] = [e]) => () => deriveAccrual(base({ entries, prepaidSchedules: [{ ...sched(e, [v("2027-01-10", "2027-06-30", 1_000_000)]), ...o }] }));
    expect(sc({ versions: [v("2027-01-10", "2027-06-30", 1_000_001)] })).toThrow(/nominal jadwal tidak valid/);
    expect(sc({ versions: [v("2027-07-10", "2027-06-30", 1_000)] })).toThrow(/periode manfaat tidak valid/);
    expect(sc({ versions: [{ ...v("2027-01-10", "2027-06-30", 1_000), seq: 2 }] })).toThrow(/tidak berurutan/);
    expect(sc({ versions: [] })).toThrow(/tidak ada versi/);
    expect(sc({ reversal: { entryId: "zz", date: "2027-02-01" } })).toThrow(/pembalik tidak konsisten/);
    const income = { ...e, direction: "IN" as const };
    expect(sc({}, [income])).toThrow(/harus pengeluaran/);
    const asset = out("e6", "2027-01-10", 1_000_000, "1-2100");
    expect(sc({}, [asset])).toThrow(/bukan akun beban/);
    expect(() => deriveAccrual(base({ entries: [e], prepaidSchedules: [sched(e, [v("2027-01-10", "2027-06-30", 1_000)]), sched(e, [v("2027-01-10", "2027-06-30", 1_000)])] }))).toThrow(/lebih dari satu/);
    // nominal baru di bawah bagian yang sudah diamortisasi
    expect(() => deriveAccrual(base({ entries: [e], prepaidSchedules: [sched(e, [v("2027-01-10", "2027-06-30", 1_000_000), v("2027-01-10", "2027-06-30", 10, 2, "2027-05-01")])] }))).toThrow(/sudah diamortisasi/);
    // tertaut tagihan sekaligus berjadwal
    const bill: AccrualVendorBill = { id: "b", label: "TP-b", billDate: "2027-01-05", createdAt: at(), isOpening: false, total: 1_000_000, vat: 0, lines: [{ accountId: id("6-1600"), amount: 1_000_000 }], cancelDate: null };
    const link: AccrualBillPayment = { id: "l", billId: "b", cashEntryId: "e6", amount: 500_000, reversal: null };
    expect(() => deriveAccrual(base({ entries: [e], vendorBills: [bill], billPayments: [link], prepaidSchedules: [sched(e, [v("2027-01-10", "2027-06-30", 1_000)])] }))).toThrow(/tertaut tagihan pemasok sekaligus/);
  });
});

// ─────────────────────────────── fuzz + model bayangan ───────────────────────────────
const SEED = 20_271_212, SCENARIOS = 600;
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const EXP = ["5-1100", "6-1300", "6-1600"];
const CODES = ["1-1500", "3-2100", "1-1200", ...EXP];
const mEnd = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).toISOString().slice(0, 10);
const days = (a: string, b: string) => diffDays(a, b) + 1;
const fl = (x: number, num: number, den: number) => Number((BigInt(x) * BigInt(num)) / BigInt(den));

function gen(rand: () => number) {
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const entries: GlEntry[] = [], schedules: AccrualPrepaidSchedule[] = [];
  for (let k = 0; k < int(1, 4); k++) {
    const date = add("2026-09-01", int(0, 300));
    const amount = int(1, 400) * 25_000 + int(0, 999);
    const e = out(`e${k}`, date, amount, EXP[int(0, 2)]!);
    entries.push(e);
    const versions: V[] = [];
    for (let j = 0; j < (rand() < 0.6 ? 1 : int(2, 3)); j++) {
      // seq 1 mengikuti aturan layanan (akhir > akhir bulan entri dan ≥ S); seq berikutnya bebas, termasuk "hentikan" (akhir lebih awal)
      const start = add(date, int(-45, 25));
      const minEnd = j === 0 ? [add(mEnd(date), 1), S].sort()[1]! : start;
      const end = add(minEnd > start ? minEnd : start, int(0, j === 0 ? 500 : 300));
      const eff = j === 0 || rand() < 0.5 ? date : add(date, int(1, 200));
      versions.push({ seq: j + 1, coverageStart: start, coverageEnd: end, amount: rand() < 0.4 ? amount : int(1, amount), effectiveFrom: eff });
    }
    let reversal: AccrualPrepaidSchedule["reversal"] = null;
    if (rand() < 0.35) {
      const r = out(`e${k}r`, add(date, int(0, 260)), amount, e.counterAccountId.slice(2), "REVERSAL");
      entries.push(r);
      reversal = { entryId: r.id, date: r.date };
    }
    schedules.push({ cashEntryId: e.id, label: `PB-${e.id}`, versions, reversal });
  }
  for (let j = 0; j < int(0, 3); j++) entries.push(out(`x${j}`, add("2026-10-01", int(0, 250)), int(1, 50) * 10_000, EXP[int(0, 2)]!));
  return { entries, schedules };
}

/**
 * Model bayangan (independen dari prepaid.ts/recognition.ts): mutasi 1-1500 per entri hari demi hari.
 * null = masukan tidak mungkin (nominal baru di bawah bagian yang sudah diamortisasi) — mesin wajib menolak.
 */
function shadowMoves(e: GlEntry, sch: AccrualPrepaidSchedule): { date: string; amount: number }[] | null {
  const vs = [...sch.versions].sort((a, b) => a.seq - b.seq);
  const fromOf = vs.map((x, i) => (i === 0 || x.effectiveFrom < e.date ? e.date : x.effectiveFrom));
  const activeAt = (d: string) => vs.reduce<number>((best, _x, i) => (fromOf[i]! <= d && i > best ? i : best), 0);
  const moves: { date: string; amount: number }[] = [];
  const cut = add(S, -1);
  const R = sch.reversal?.date ?? null;
  let cur = activeAt(e.date), base = vs[cur]!.amount, deferred = base;
  let next: string | null = null, end: string | null = null;
  const begin = (i: number, d: string, initial: boolean) => {
    const p = vs[i]!;
    next = null; end = null;
    if (p.coverageEnd < d || (initial && p.coverageEnd === d)) { const t = deferred; deferred = 0; return t; }
    end = p.coverageEnd;
    if (initial && p.coverageStart <= d) { next = add(d, 1); const t = fl(deferred, days(p.coverageStart, d), days(p.coverageStart, p.coverageEnd)); deferred -= t; return t; }
    next = p.coverageStart > d ? p.coverageStart : d;
    return 0;
  };
  const catchUp = begin(cur, e.date, true);
  moves.push({ date: e.date, amount: base - catchUp });
  for (let d = e.date; d <= "2029-12-31"; d = add(d, 1)) {
    if (R !== null && d === R) { moves.push({ date: d, amount: -deferred }); return moves; }
    if (d > e.date) {
      const a = activeAt(d);
      if (a !== cur && fromOf[a] === d) {
        cur = a;
        const delta = vs[a]!.amount - base;
        base = vs[a]!.amount; deferred += delta;
        if (deferred < 0) return null;
        if (delta) moves.push({ date: d, amount: delta });
        const t = begin(a, d, false);
        if (t) moves.push({ date: d, amount: -t });
      }
    }
    if (next !== null && end !== null && next <= d) {
      const segEnd = [mEnd(next), end, ...(cut >= next ? [cut] : [])].sort()[0]!;
      if (segEnd === d) {
        const last = d === end;
        const t = last ? deferred : fl(deferred, days(next, d), days(next, end));
        deferred -= t;
        moves.push({ date: d, amount: -t });
        if (last) { next = null; end = null; } else next = add(d, 1);
      }
    }
  }
  return moves;
}

/** Δ(debit − kredit) per kode yang DITAMBAHKAN jadwal ke buku akrual pada akhir hari d ≥ S. */
function shadowDelta(entries: GlEntry[], schedules: AccrualPrepaidSchedule[], moves: Map<string, { date: string; amount: number }[]>, d: string) {
  const D: Record<string, number> = Object.fromEntries(CODES.map((c) => [c, 0]));
  const put = (c: string, x: number) => { D[c] = (D[c] ?? 0) + x; };
  for (const sch of schedules) {
    const e = entries.find((x) => x.id === sch.cashEntryId)!, c = COA.find((a) => a.id === e.counterAccountId)!.code;
    const ms = moves.get(e.id)!;
    if (e.date < S) { const rem = ms.filter((m) => m.date < S).reduce((s, m) => s + m.amount, 0); put("1-1500", rem); put("3-2100", -rem); }
    for (const m of ms) if (m.date >= S && m.date <= d) { put("1-1500", m.amount); put(c, -m.amount); }
  }
  return D;
}
const signed = (lines: ReturnType<typeof deriveAccrual>["lines"], c: string, d: string) =>
  lines.filter((l) => l.accountId === id(c) && l.date <= d).reduce((s, l) => s + l.debit - l.credit, 0);

describe(`fuzz R9 + saldo awal 1-1500: ${SCENARIOS} skenario bersemi (seed ${SEED})`, () => {
  it("model bayangan = mesin; I-1…I-6; buku kas identik dengan/tanpa jadwal", () => {
    const rand = rng(SEED);
    const cover = { opening: 0, reversed: 0, changed: 0, later: 0, partial: 0, rejected: 0 };
    for (let s = 0; s < SCENARIOS; s++) {
      const { entries, schedules } = gen(rand);
      const moves = new Map<string, { date: string; amount: number }[]>();
      let impossible = false;
      for (const sch of schedules) {
        const m = shadowMoves(entries.find((e) => e.id === sch.cashEntryId)!, sch);
        if (m === null) impossible = true; else moves.set(sch.cashEntryId, m);
      }
      const withP = base({ entries, prepaidSchedules: schedules });
      if (impossible) { expect(() => deriveAccrual(withP), `skenario ${s}`).toThrow(/sudah diamortisasi/); cover.rejected++; continue; }
      const r = deriveAccrual(withP), r0 = deriveAccrual(base({ entries }));
      const events = [...entries.map((e) => e.date), ...schedules.flatMap((x) => x.versions.flatMap((y) => [y.coverageEnd, y.effectiveFrom]))].filter((x) => x >= S);
      const dates = checkDates(events, S, 28);
      const viol = checkAccrualInvariants(withP, r, dates);
      if (viol.length) throw new Error(`skenario ${s}: ${JSON.stringify(viol.slice(0, 3))}\n${JSON.stringify(schedules)}`);
      expect(r.cashLines, `skenario ${s}: buku kas`).toEqual(r0.cashLines);
      for (const d of dates) {
        const exp = shadowDelta(entries, schedules, moves, d);
        for (const c of CODES) {
          const got = signed(r.lines, c, d) - signed(r0.lines, c, d);
          if (got !== exp[c]) throw new Error(`skenario ${s}, ${c} @ ${d}: mesin Δ ${got}, model ${exp[c]}\n${JSON.stringify({ entries, schedules })}`);
        }
      }
      cover.opening += entries.filter((e) => e.entryType === "ENTRY" && e.date < S && schedules.some((x) => x.cashEntryId === e.id)).length;
      cover.reversed += schedules.filter((x) => x.reversal).length;
      cover.changed += schedules.filter((x) => x.versions.length > 1).length;
      cover.later += schedules.filter((x) => x.versions.some((y) => y.seq > 1 && y.effectiveFrom > entries.find((e) => e.id === x.cashEntryId)!.date)).length;
      cover.partial += schedules.filter((x) => x.versions.some((y) => y.amount < entries.find((e) => e.id === x.cashEntryId)!.amount)).length;
    }
    // cakupan: setiap cabang benar-benar terlatih
    expect(Object.values(cover).every((x) => x > 20), JSON.stringify(cover)).toBe(true);
  }, 30_000);
});
