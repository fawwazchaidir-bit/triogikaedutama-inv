import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { effectiveCancelDate } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants, checkCrossInvariants, checkPrepaid, crossViolations, expectedReceivable, netBalance, type InvariantViolation } from "@/lib/accounting/accrual/invariants";
import { expectedPrepaid, prepaidRemainingAt } from "@/lib/accounting/accrual/prepaid";
import { CODE_PREPAID_EXPENSE } from "@/lib/accounting/accrual/accounts";
import type { AccrualResult } from "@/lib/accounting/accrual/derive";
import type { AccrualPrepaidSchedule } from "@/lib/accounting/accrual/types";
import { base, COA, id, S as HS } from "../helpers/accrual";
import { billRemainingAt, expectedPayable } from "@/lib/accounting/accrual/bills";
import { deriveLines } from "@/lib/accounting/ledger";
import type { AccrualBillPayment, AccrualInput, AccrualVendorBill } from "@/lib/accounting/accrual/types";
import type { GlEntry } from "@/lib/accounting/ledger";
import { add, monthEndOf, rng, scenario } from "../helpers/accrual-scenario";

/**
 * B-09 (P1) — optimasi kinerja TIDAK boleh mengubah hasil. Versi lama disalin beku di bawah (sebelum optimasi) dan dibandingkan dengan versi baru
 * atas skenario fuzz: sub-buku piutang (I-3) dan utang usaha (I-6) per akhir bulan, serta buku akrual dengan baris buku kas yang dioper pemanggil.
 */

// ── salinan beku versi sebelum B-09 ──
function legacyExpectedReceivable(input: AccrualInput, d: string): number {
  let total = 0;
  for (const inv of input.invoices) {
    if (inv.invoiceDate > d) continue;
    const c = effectiveCancelDate(inv);
    if (c !== null && c <= d) continue;
    const settled = input.payments.filter((p) => p.invoiceId === inv.id && p.date <= d).reduce((s, p) => s + p.amount + p.withholding, 0);
    const noted = input.creditNotes.filter((n) => n.invoiceId === inv.id && n.date <= d && !(n.cancelDate != null && n.cancelDate <= d)).reduce((s, n) => s + n.amount, 0);
    total += inv.total - settled - noted;
  }
  return total;
}
function legacyExpectedPayable(bills: readonly AccrualVendorBill[], payments: readonly AccrualBillPayment[], entries: readonly GlEntry[], S: string, d: string): number {
  const entryDate = new Map(entries.map((e) => [e.id, e.date]));
  let total = 0;
  for (const b of bills) {
    if (!b.isOpening && b.billDate > d) continue;
    if (b.cancelDate != null && (b.cancelDate <= d || b.cancelDate < S)) continue;
    total += billRemainingAt(b, payments, entryDate, d);
  }
  return total;
}

const datesOf = (input: AccrualInput) => {
  const out = [add(input.startDate, -1), input.startDate];
  for (let d = monthEndOf(input.startDate), k = 0; k < 14; k++, d = monthEndOf(add(d, 1))) out.push(d);
  return out;
};

/** Tagihan pemasok & tautan pembayaran acak (termasuk tautan ke tagihan lain, dibalik, entri hilang, tagihan batal/pembuka). */
function bills(seed: number, S: string): { bills: AccrualVendorBill[]; links: AccrualBillPayment[]; entries: GlEntry[] } {
  const r = rng(seed);
  const out: AccrualVendorBill[] = [], links: AccrualBillPayment[] = [], entries: GlEntry[] = [];
  for (let k = 0; k < r.int(0, 25); k++) {
    const billDate = add(S, r.int(-60, 200)), total = r.int(1, 400) * 10_000;
    out.push({ id: `b${k}`, label: `TG-${k}`, billDate, createdAt: `${billDate}T01:00:00Z`, isOpening: r.chance(0.1), total, vat: 0, lines: [{ accountId: "x", amount: total }],
      cancelDate: r.chance(0.15) ? add(billDate, r.int(-10, 90)) : null });
  }
  for (let k = 0; k < r.int(0, 40) && out.length; k++) {
    const b = r.pick(out), entryId = `e${k}`, date = add(b.billDate, r.int(0, 120));
    entries.push({ id: entryId, date } as GlEntry);
    links.push({ id: `l${k}`, billId: b.id, cashEntryId: entryId, amount: r.int(1, Math.max(1, b.total / 10_000)) * 10_000, reversal: r.chance(0.15) ? { entryId: `rv${k}`, date: add(date, r.int(0, 60)) } : null });
  }
  return { bills: out, links, entries };
}

describe("B-09 kesetaraan optimasi", () => {
  it("expectedReceivable berindeks = versi lama (600 skenario × 16 tanggal)", () => {
    let nonZero = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const input = scenario(seed);
      for (const d of datesOf(input)) {
        const v = expectedReceivable(input, d);
        expect(v, `benih ${seed} tanggal ${d}`).toBe(legacyExpectedReceivable(input, d));
        if (v !== 0) nonZero++;
      }
    }
    expect(nonZero, "skenario harus memuat piutang terbuka").toBeGreaterThan(1000);
  });

  it("expectedPayable berindeks = versi lama (600 skenario × 16 tanggal)", () => {
    let nonZero = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const S = "2027-01-01", b = bills(seed, S);
      for (let d = add(S, -30), k = 0; k < 16; k++, d = add(d, 23)) {
        const v = expectedPayable(b.bills, b.links, b.entries, S, d);
        expect(v, `benih ${seed} tanggal ${d}`).toBe(legacyExpectedPayable(b.bills, b.links, b.entries, S, d));
        if (v !== 0) nonZero++;
      }
    }
    expect(nonZero).toBeGreaterThan(1000);
  });

  it("deriveAccrual dengan baris buku kas yang dioper = tanpa opsi (diagnose & ketat, 300 skenario)", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const input = scenario(seed);
      const plain = deriveAccrual(input, { diagnose: true });
      const passed = deriveAccrual(input, { diagnose: true, cashLines: deriveLines(input) });
      expect(JSON.stringify(passed), `benih ${seed}`).toBe(JSON.stringify(plain));
    }
  });

  it("deriveLines tidak membaca bagian akrual masukan: baris kas dari masukan buku kas murni = dari masukan akrual", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const input = scenario(seed);
      const { startDate: _s, invoices: _i, creditNotes: _c, accrualJournals: _j, vendorBills: _v, billPayments: _b, prepaidSchedules: _p, preStartReversalIds: _r, ...cashOnly } = input;
      void _s; void _i; void _c; void _j; void _v; void _b; void _p; void _r;
      const payments = input.payments.map(({ invoiceId: _x, ...p }) => { void _x; return p; });
      expect(JSON.stringify(deriveLines({ ...cashOnly, payments } as unknown as AccrualInput))).toBe(JSON.stringify(deriveLines(input)));
    }
  });
});

// ── B-06: checkPrepaid berindeks vs salinan beku versi lama ──
function legacyCheckPrepaid(input: AccrualInput, result: AccrualResult, dates: readonly string[]): InvariantViolation[] {
  const out: InvariantViolation[] = [];
  const prepaid = input.coa.find((a) => a.code === CODE_PREPAID_EXPENSE)?.id ?? "";
  if (!prepaid) return out;
  const owner = new Map<string, string>();
  for (const t of result.prepaid) { owner.set(t.entryId, t.entryId); if (t.reversal) owner.set(t.reversal.entryId, t.entryId); }
  const openingOf = new Map(result.opening.prepaid.rows.map((r) => [r.entryId, r.remaining]));
  const glOf = (entryId: string, d: string) => {
    let n = openingOf.get(entryId) ?? 0;
    for (const l of result.lines) {
      if (l.accountId !== prepaid || l.date > d || l.source === "ACCRUAL_OPENING") continue;
      const eid = l.source === "CASH_ENTRY" ? owner.get(l.sourceId) : l.source === "PREPAID_AMORTIZATION" ? l.sourceId.slice(0, l.sourceId.indexOf("@")) : undefined;
      if (eid === entryId) n += l.debit - l.credit;
    }
    return n;
  };
  const attributed = new Set(result.prepaid.map((t) => t.entryId));
  for (const d of dates) {
    if (d < input.startDate) continue;
    const b = netBalance(result.lines, prepaid, d), e = expectedPrepaid(result.prepaid, d);
    if (b !== e) out.push({ code: "I-6", date: d, message: `beban dibayar di muka 1-1500: buku ${b} ≠ sub-buku jadwal ${e}` });
    const stray = result.lines.filter((l) => l.accountId === prepaid && l.date <= d && l.source !== "ACCRUAL_OPENING" && l.source !== "MANUAL"
      && !attributed.has(l.source === "CASH_ENTRY" ? owner.get(l.sourceId) ?? "" : l.sourceId.slice(0, Math.max(0, l.sourceId.indexOf("@")))));
    if (stray.length) out.push({ code: "I-6", date: d, message: `1-1500: ${stray.length} baris tanpa jadwal prabayar` });
    for (const t of result.prepaid) {
      const rem = prepaidRemainingAt(t, d), gl = glOf(t.entryId, d);
      if (gl !== rem) out.push({ code: "I-6", date: d, message: `1-1500 entri ${t.label}: buku ${gl} ≠ jejak ${rem}` });
      if (rem < 0) out.push({ code: "I-6", date: d, message: `1-1500 entri ${t.label}: sisa negatif ${rem}` });
      const done = (t.reversal && t.reversal.date <= d) || d >= [t.current.coverageEnd, ...t.movements.map((m) => m.date)].sort().at(-1)!;
      if (done && rem !== 0) out.push({ code: "I-6", date: d, message: `1-1500 entri ${t.label}: sisa ${rem} setelah manfaat berakhir/dibalik` });
    }
  }
  return out;
}

const EXP = ["5-1100", "6-1300", "6-1600"];
function prepaidScenario(seed: number): AccrualInput {
  const r = rng(seed);
  let n = 0;
  const at = () => `2026-06-01T00:00:${String(n++).padStart(6, "0")}Z`;
  const out = (eid: string, date: string, amount: number, counter: string, type: GlEntry["entryType"] = "ENTRY"): GlEntry =>
    ({ id: eid, date, createdAt: at(), direction: type === "ENTRY" ? "OUT" : "IN", amount, accountId: "bank", counterAccountId: id(counter), description: eid, entryType: type });
  const entries: GlEntry[] = [], schedules: AccrualPrepaidSchedule[] = [];
  for (let k = 0; k < r.int(1, 5); k++) {
    const date = add("2026-09-01", r.int(0, 300)), amount = r.int(1, 400) * 25_000 + r.int(0, 999), counter = r.pick(EXP);
    const e = out(`e${k}`, date, amount, counter);
    entries.push(e);
    const versions: AccrualPrepaidSchedule["versions"] = [];
    for (let j = 0; j < (r.chance(0.6) ? 1 : r.int(2, 3)); j++) {
      const start = add(date, r.int(-45, 25));
      const minEnd = j === 0 ? [add(monthEndOf(date), 1), HS].sort()[1]! : start;
      const end = add(minEnd > start ? minEnd : start, r.int(0, j === 0 ? 500 : 300));
      versions.push({ seq: j + 1, coverageStart: start, coverageEnd: end, amount: r.chance(0.4) ? amount : r.int(1, amount), effectiveFrom: j === 0 || r.chance(0.5) ? date : add(date, r.int(1, 200)) });
    }
    let reversal: AccrualPrepaidSchedule["reversal"] = null;
    if (r.chance(0.35)) { const rv = out(`e${k}r`, add(date, r.int(0, 260)), amount, counter, "REVERSAL"); entries.push(rv); reversal = { entryId: rv.id, date: rv.date }; }
    schedules.push({ cashEntryId: e.id, label: `PB-${e.id}`, versions, reversal });
  }
  for (let j = 0; j < r.int(0, 3); j++) entries.push(out(`x${j}`, add("2026-10-01", r.int(0, 250)), r.int(1, 50) * 10_000, r.pick(EXP)));
  return base({ entries, prepaidSchedules: schedules });
}

/** Rusak hasil mesin secara acak agar cabang pelanggaran ikut dibandingkan (atribusi salah, baris liar, sourceId tanpa "@", tanggal digeser). */
function corrupt(res: AccrualResult, seed: number): AccrualResult {
  const r = rng(seed * 7 + 1);
  const pre = id("1-1500");
  const lines = res.lines.map((l) => ({ ...l }));
  for (const l of lines) {
    if (l.accountId !== pre || !r.chance(0.2)) continue;
    const k = r.int(0, 3);
    if (k === 0 && l.source === "PREPAID_AMORTIZATION") l.sourceId = l.sourceId.replace(/^[^@]*/, r.pick(["e0", "e1", "zz"]));
    else if (k === 1 && l.source === "PREPAID_AMORTIZATION") l.sourceId = l.sourceId.replace("@", "");
    else if (k === 2) l.date = add(l.date, r.int(-40, 40));
    else l.debit += r.int(1, 5_000);
  }
  if (r.chance(0.3)) lines.push({ ...lines[0]!, accountId: pre, source: "CASH_ENTRY", sourceId: "liar", debit: 1_000, credit: 0, date: add(HS, 10) });
  return { ...res, lines };
}

describe("B-06 kesetaraan pemeriksa silang", () => {
  const dates = (input: AccrualInput) => { const out = [input.startDate]; for (let d = monthEndOf(input.startDate), k = 0; k < 18; k++, d = monthEndOf(add(d, 1))) out.push(d); return out; };

  it("checkPrepaid berindeks = versi lama, termasuk hasil yang dirusak (600 skenario × 19 tanggal)", () => {
    let violations = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const input = prepaidScenario(seed);
      let res: AccrualResult;
      try { res = deriveAccrual(input, { diagnose: true }); } catch { continue; }
      for (const r of [res, corrupt(res, seed)]) {
        const v = checkPrepaid(input, r, dates(input));
        expect(v, `benih ${seed}`).toEqual(legacyCheckPrepaid(input, r, dates(input)));
        violations += v.length;
      }
    }
    expect(violations, "hasil yang dirusak harus memicu pelanggaran").toBeGreaterThan(500);
  });

  it("checkCrossInvariants = checkAccrualInvariants disaring ke I-1/I-2/I-3/I-6 (urutan sama), skenario utuh & dirusak", () => {
    for (let seed = 1; seed <= 300; seed++) {
      for (const input of [scenario(seed), prepaidScenario(seed)]) {
        let res: AccrualResult;
        try { res = deriveAccrual(input, { diagnose: true }); } catch { continue; }
        for (const r of [res, corrupt(res, seed)]) {
          const ds = dates(input);
          expect(crossViolations(checkCrossInvariants(input, r, ds)), `benih ${seed}`)
            .toEqual(checkAccrualInvariants(input, r, ds).filter((x) => ["I-1", "I-2", "I-3", "I-6"].includes(x.code)));
        }
      }
    }
    void COA;
  }, 30_000);
});
