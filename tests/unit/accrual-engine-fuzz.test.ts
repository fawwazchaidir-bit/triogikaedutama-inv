import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import type { AccrualCreditNote, AccrualInput, AccrualInvoice, AccrualPayment } from "@/lib/accounting/accrual/types";
import type { RecognitionPlan } from "@/lib/accounting/accrual/recognition";
import { vatForPayment } from "@/lib/accounting/tax";
import { reversalNeedsReview } from "@/lib/accounting/reversal";
import { addCalendarDays, diffDays } from "@/lib/finance/due-date";
import { bal, base, COA, id } from "../helpers/accrual";

/**
 * FUZZ MURNI (WP-02): 1.000 skenario acak bersemi tetap. Untuk setiap skenario:
 *   1. pemeriksa invarian I-1…I-5 (invariants.ts) pada akhir bulan + tanggal kejadian;
 *   2. MODEL BAYANGAN di file ini — ditulis ulang dari §5 RENCANA-AKRUAL secara terpisah (simulasi HARI-PER-HARI, alokasi sisa terbesar sendiri,
 *      tidak memakai recognition.ts/allocation.ts/derive.ts) — harus menghasilkan saldo 1-1300, 2-1300, 2-1310, 2-1210, 4-1100, 4-1900 yang sama
 *      dengan mesin pada setiap tanggal periksa, serta sisa ditangguhkan per baris.
 */
const SEED = 20_270_101;
const SCENARIOS = 1_000;

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}
const add = addCalendarDays;
const maxD = (a: string, b: string) => (a > b ? a : b);
const minD = (a: string, b: string) => (a < b ? a : b);
const monthEndOf = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).toISOString().slice(0, 10);

// ─────────────────────────────── generator ───────────────────────────────
function scenario(seed: number): AccrualInput {
  const r = rng(seed);
  const S = r.chance(0.7) ? "2027-01-01" : add("2026-11-01", r.int(0, 120));
  const kasOpen = r.chance(0.4) ? add(S, r.int(0, 60)) : add(S, -r.int(30, 200));
  const accounts = [
    { id: "bank", name: "Bank", kind: "BANK" as const, openingBalance: 50_000_000, openingDate: add(S, -r.int(60, 300)), coaAccountId: id("1-1200") },
    { id: "kas", name: "Kas", kind: "KAS" as const, openingBalance: r.int(0, 3_000_000), openingDate: kasOpen, coaAccountId: id("1-1100") },
  ];
  const opening = new Map(accounts.map((a) => [a.id, a.openingDate]));
  const invoices: AccrualInvoice[] = [];
  const payments: AccrualPayment[] = [];
  const creditNotes: AccrualCreditNote[] = [];
  let ts = 0;
  const stamp = () => `2026-01-01T00:00:00.${String(ts++).padStart(6, "0")}Z`;
  const nInv = r.int(2, 9);
  for (let k = 0; k < nInv; k++) {
    const invId = `i${k}`;
    const date = add(S, r.int(-100, 150));
    const nLines = r.int(1, 3);
    const nets = Array.from({ length: nLines }, () => (r.chance(0.1) ? 0 : r.int(1, 400) * 25_000 + r.int(0, 999)));
    const subtotal = nets.reduce((a, b) => a + b, 0);
    const extra = r.chance(0.3) ? r.int(0, subtotal) : 0;
    const transport = r.chance(0.3) ? r.int(0, 2_000_000) : 0, admin = r.chance(0.2) ? r.int(0, 300_000) : 0;
    const tax = r.chance(0.4) ? Math.floor((subtotal - extra) * 0.11) : 0;
    const total = subtotal - extra + tax + transport + admin;
    const items = nets.map((net, j) => {
      const plans: RecognitionPlan[] = [];
      const roll = r.next();
      const mkProgram = (seq: number, eff: string): RecognitionPlan => {
        const start = add(date, r.int(-45, 70));
        return { seq, recognition: "PROGRAM", programStart: start, programEnd: add(start, r.pick([0, 0, r.int(1, 40), r.int(20, 120), r.int(100, 365)])), effectiveFrom: eff };
      };
      if (roll < 0.12) { /* tanpa rencana */ } else if (roll < 0.22) plans.push({ seq: 1, recognition: "AT_ISSUE", programStart: null, programEnd: null, effectiveFrom: date });
      else if (roll < 0.25) plans.push({ seq: 1, recognition: "PROGRAM", programStart: add(date, 5), programEnd: r.chance(0.5) ? null : add(date, 1), effectiveFrom: date });
      else plans.push(mkProgram(1, date));
      if (plans.length && r.chance(0.25)) {
        const eff = add(date, r.int(-10, 120));
        plans.push(r.chance(0.2) ? { seq: 2, recognition: "AT_ISSUE", programStart: null, programEnd: null, effectiveFrom: eff } : mkProgram(2, eff));
        if (r.chance(0.3)) plans.push(mkProgram(3, add(eff, r.int(-20, 60))));
      }
      return { id: `${invId}-${j + 1}`, lineNo: j + 1, netAmount: net, plans };
    });
    const cancel = r.chance(0.18) ? add(date, r.int(-15, 120)) : null;
    const effCancel = cancel === null ? null : maxD(cancel, date);
    invoices.push({ id: invId, label: `INV-${invId}`, invoiceDate: date, cancelDate: cancel, total, tax, extraDiscount: extra, items });

    // pembayaran & turunannya — semua bertanggal ≤ batal efektif
    const last = effCancel ?? add(date, 160);
    let settled = 0, vatSoFar = 0;
    const own: AccrualPayment[] = [];
    const nPay = r.int(0, 3);
    for (let q = 0; q < nPay && settled < total; q++) {
      const pd = minD(add(date, r.int(-30, 120)), last);
      const s = q === nPay - 1 && r.chance(0.5) ? total - settled : r.int(1, total - settled);
      const wh = r.chance(0.25) ? Math.floor(s * 0.02) : 0;
      const vat = vatForPayment({ total, vat: tax, settledBefore: settled, vatBefore: vatSoFar, settled: s });
      const accountId = r.chance(0.12) ? null : r.pick(["bank", "kas"]);
      if (s - wh <= 0) continue;
      const p: AccrualPayment = { id: `${invId}p${q}`, invoiceId: invId, date: pd, createdAt: stamp(), amount: s - wh, withholding: wh, vat, accountId, label: `invoice INV-${invId}`, kind: "PAYMENT" };
      own.push(p); settled += s; vatSoFar += vat;
    }
    for (const p of [...own]) {
      const roll = r.next();
      if (roll < 0.25) { // pembalikan (pasangan persis); salah catat atas pembayaran pra-pembukuan → excluded (≈50%)
        const open = p.accountId ? opening.get(p.accountId)! : null;
        // pembayaran pra-pembukuan: pembalik sering bertanggal sesudah saldo awal akun (kasus 01151) agar R3c teruji
        const rd = minD(open && p.date < open && r.chance(0.8) ? add(open, r.int(0, 10)) : add(p.date, r.int(0, 30)), last);
        if (rd < p.date) continue;
        const excluded = reversalNeedsReview({ originalDate: p.date, originalAccountId: p.accountId, reversalDate: rd, reversalAccountId: p.accountId, openingDate: open }) && r.chance(0.7);
        own.push({ ...p, id: `${p.id}r`, date: rd, createdAt: stamp(), amount: -p.amount, withholding: -p.withholding, vat: -p.vat, kind: "REVERSAL", ...(excluded ? { excluded: true } : {}) });
      } else if (roll < 0.35 && p.accountId) { // refund sebagian (+ kadang pembalikan refund)
        const rd = minD(add(p.date, r.int(0, 40)), last);
        if (rd < p.date) continue;
        const amt = r.int(1, p.amount);
        const rv = Math.floor((amt * p.vat) / Math.max(p.amount + p.withholding, 1));
        own.push({ ...p, id: `${p.id}f`, date: rd, createdAt: stamp(), amount: -amt, withholding: 0, vat: -rv, kind: "REFUND" });
        if (r.chance(0.3)) {
          const rr = minD(add(rd, r.int(0, 10)), last);
          if (rr >= rd) own.push({ ...p, id: `${p.id}fr`, date: rr, createdAt: stamp(), amount: amt, withholding: 0, vat: rv, kind: "REFUND_REVERSAL" });
        }
      }
    }
    payments.push(...own);
    // nota kredit: ≥ max(S, tanggal invoice), ≤ batal efektif
    const lo = maxD(S, date);
    let noted = 0;
    for (let q = r.int(0, 2); q > 0; q--) {
      const hi = effCancel ?? add(lo, 150);
      if (hi < lo || noted >= total) break;
      const amt = r.int(1, total - noted);
      creditNotes.push({ id: `${invId}n${q}`, invoiceId: invId, label: `NK-${invId}-${q}`, date: add(lo, r.int(0, diffDays(lo, hi))), createdAt: stamp(), amount: amt, vat: total ? Math.floor((amt * tax) / total) : 0 });
      noted += amt;
    }
  }
  // buku kas lain: entri (termasuk setoran PPN), transfer, jurnal manual (sebelum S boleh 1-1300/2-1100)
  const entries = Array.from({ length: r.int(0, 8) }, (_, k) => {
    const d = add(S, r.int(-90, 150));
    const acc = r.pick(accounts);
    const counter = r.pick(["6-1600", "5-1100", "3-1100", "2-1210", "4-2100", "1-2100"]);
    return { id: `e${k}`, date: d, createdAt: stamp(), direction: (counter === "3-1100" || counter === "4-2100" ? "IN" : "OUT") as "IN" | "OUT", amount: r.int(1, 2_000_000), accountId: acc.id, counterAccountId: id(counter), description: `entri ${k}`, entryType: "ENTRY" as const };
  });
  const transfers = r.chance(0.5) ? [{ id: "t1", date: add(S, r.int(-30, 60)), createdAt: stamp(), fromId: "bank", toId: "kas", amount: r.int(1, 1_000_000), description: "transfer" }] : [];
  const manual = Array.from({ length: r.int(0, 4) }, (_, k) => {
    const d = add(S, r.int(-120, 120));
    const sub = d < S && r.chance(0.6) ? r.pick(["1-1300", "2-1100"]) : r.pick(["1-2100", "2-2100"]);
    const amt = r.int(1, 3_000_000);
    return { id: `m${k}`, label: `JU-${k}`, date: d, createdAt: stamp(), description: `jurnal ${k}`, lines: [{ accountId: id(sub), debit: amt, credit: 0, memo: null }, { accountId: id(r.pick(["3-1100", "4-2100", "6-1600"])), debit: 0, credit: amt, memo: null }] };
  });
  return base({ startDate: S, accounts, invoices, payments, creditNotes, entries, transfers, manual });
}

// ─────────────────────────────── model bayangan (independen) ───────────────────────────────
/** Sisa terbesar, seri indeks terkecil; `cap` → bagian tidak melebihi bobot. */
function shareOut(total: number, weights: number[], cap: boolean): number[] {
  const W = weights.reduce((a, b) => a + b, 0);
  if (W === 0) return weights.map((_, i) => (cap ? 0 : i === 0 ? total : 0));
  const T = BigInt(total), BW = BigInt(W);
  const res = weights.map((w) => Number((T * BigInt(w)) / BW));
  let left = total - res.reduce((a, b) => a + b, 0);
  const idx = weights.map((w, i) => ({ i, rem: (T * BigInt(w)) % BW })).sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  for (const { i } of idx) { if (!left) break; if (!cap || res[i]! < weights[i]!) { res[i]! += 1; left--; } }
  return res;
}
const floorDiv = (a: number, b: number, c: number) => Number((BigInt(a) * BigInt(b)) / BigInt(c));
const days = (a: string, b: string) => diffDays(a, b) + 1;

interface Posting { date: string; code: string; amount: number /* + debit */ }
interface ModelOut { postings: Posting[]; deferredByItemAt: (itemId: string, d: string) => number }

function model(input: AccrualInput): ModelOut {
  const S = input.startDate, eve = add(S, -1);
  const postings: Posting[] = [];
  const itemHist = new Map<string, { date: string; deferred: number }[]>();
  for (const inv of input.invoices) {
    const cancel = inv.cancelDate === null ? null : maxD(inv.cancelDate, inv.invoiceDate);
    if (inv.invoiceDate < S && cancel !== null && cancel < S) continue;
    const nets = inv.items.map((i) => i.netAmount);
    const bases = shareOut(inv.extraDiscount, nets, true).map((x, i) => nets[i]! - x);
    const dpp = shareOut(inv.total - inv.tax, bases, false);
    const pay = input.payments.filter((p) => p.invoiceId === inv.id);
    const notes = input.creditNotes.filter((n) => n.invoiceId === inv.id).sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const P = (date: string, code: string, amount: number) => { if (amount) postings.push({ date, code, amount }); };
    const lines = inv.items.map((it, k) => {
      const sorted = [...it.plans].sort((a, b) => a.seq - b.seq);
      const anchored = sorted.map((p, j) => ({ p, from: j === 0 ? inv.invoiceDate : maxD(p.effectiveFrom, inv.invoiceDate) }));
      const planAt = (t: string) => anchored.filter((a) => a.from <= t).reduce<{ p: RecognitionPlan; from: string } | null>((b, a) => (!b || a.p.seq > b.p.seq ? a : b), null)?.p ?? null;
      return { it, dpp: dpp[k]!, deferred: dpp[k]!, next: null as string | null, end: null as string | null, planAt, hist: [] as { date: string; deferred: number }[] };
    });
    const valid = (p: RecognitionPlan | null) => !!p && p.recognition === "PROGRAM" && !!p.programStart && !!p.programEnd && p.programStart <= p.programEnd;
    const recognize = (ln: (typeof lines)[number], t: string, amt: number, viaIssue: boolean) => {
      ln.deferred -= amt;
      if (!viaIssue) { P(t, "2-1300", amt); P(t, "4-1100", -amt); }
    };
    const horizonParts = [inv.invoiceDate, ...(cancel ? [cancel] : []), ...notes.map((n) => n.date), ...inv.items.flatMap((i) => i.plans.flatMap((p) => [p.effectiveFrom, p.programEnd ?? inv.invoiceDate]))];
    const horizon = add(horizonParts.reduce(maxD), 2);
    let stopped = false;
    for (let t = inv.invoiceDate; t <= horizon && !stopped; t = add(t, 1)) {
      if (t === inv.invoiceDate) {
        P(t, "1-1300", inv.total); P(t, "2-1210", -inv.tax);
        for (const ln of lines) {
          const p = ln.planAt(t);
          let catchUp = 0;
          if (valid(p) && p!.programEnd! > t) {
            ln.end = p!.programEnd!;
            if (p!.programStart! <= t) { catchUp = floorDiv(ln.deferred, days(p!.programStart!, t), days(p!.programStart!, ln.end)); ln.next = add(t, 1); } else ln.next = p!.programStart!;
          } else catchUp = ln.deferred;
          recognize(ln, t, catchUp, true);
          P(t, "4-1100", -catchUp); P(t, "2-1300", -(ln.dpp - catchUp));
        }
        const adv = pay.filter((p) => p.date < t).reduce((s, p) => s + p.amount + p.withholding, 0);
        P(t, "2-1310", adv); P(t, "1-1300", -adv);
      } else {
        for (const ln of lines) {
          const p = ln.planAt(t);
          if (p === ln.planAt(add(t, -1))) continue;
          ln.next = null; ln.end = null;
          if (valid(p) && p!.programEnd! >= t) { ln.end = p!.programEnd!; ln.next = maxD(p!.programStart!, t); } else recognize(ln, t, ln.deferred, false);
        }
      }
      for (const n of notes.filter((x) => x.date === t)) {
        const dppN = n.amount - n.vat;
        const avail = lines.reduce((s, l) => s + l.deferred, 0);
        const take = Math.min(dppN, avail);
        const parts = shareOut(take, lines.map((l) => l.deferred), true);
        lines.forEach((l, k) => { l.deferred -= parts[k]!; P(t, "2-1300", parts[k]!); });
        P(t, "2-1210", n.vat); P(t, "4-1900", dppN - take); P(t, "1-1300", -n.amount);
      }
      if (cancel === t) {
        const settled = pay.filter((p) => p.date <= t).reduce((s, p) => s + p.amount + p.withholding, 0);
        const cn = notes.filter((n) => n.date <= t);
        const receivable = inv.total - settled - cn.reduce((s, n) => s + n.amount, 0);
        const vatRem = inv.tax - cn.reduce((s, n) => s + n.vat, 0);
        const def = lines.reduce((s, l) => s + l.deferred, 0);
        P(t, "1-1300", -receivable); P(t, "2-1210", vatRem); P(t, "2-1300", def); P(t, "4-1900", receivable - vatRem - def);
        for (const l of lines) { l.deferred = 0; l.next = null; }
        stopped = true;
      } else {
        for (const ln of lines) {
          if (!ln.next || !ln.end || t < ln.next) continue;
          if (t !== monthEndOf(t) && t !== eve && t !== ln.end) continue;
          const last = t === ln.end;
          recognize(ln, t, last ? ln.deferred : floorDiv(ln.deferred, days(ln.next, t), days(ln.next, ln.end)), false);
          if (last) { ln.next = null; ln.end = null; } else ln.next = add(t, 1);
        }
      }
      for (const ln of lines) ln.hist.push({ date: t, deferred: ln.deferred });
    }
    for (const ln of lines) itemHist.set(ln.it.id, ln.hist);
  }
  return {
    postings,
    deferredByItemAt: (itemId, d) => {
      const h = itemHist.get(itemId) ?? [];
      let v = 0;
      for (const x of h) if (x.date <= d) v = x.deferred;
      return v;
    },
  };
}

/** Saldo yang diharapkan per akun sub-buku pada `d` ≥ S menurut model: saldo awal (rumus §5.3) + posting model ≥ S + kaki pembayaran R3. */
function expected(input: AccrualInput, r: AccrualResult, m: ModelOut, d: string): Record<string, number> {
  const S = input.startDate, eve = add(S, -1);
  const out: Record<string, number> = { "1-1300": 0, "2-1300": 0, "2-1310": 0, "2-1210": 0, "4-1100": 0, "4-1900": 0 };
  const sign: Record<string, number> = { "1-1300": 1, "2-1300": -1, "2-1310": -1, "2-1210": -1, "4-1100": -1, "4-1900": -1 }; // saldo normal (sama dengan `bal`): 4-1900 berjenis PENDAPATAN → saldo debit tampil negatif
  const addTo = (code: string, debitPlus: number) => { out[code]! += sign[code]! * debitPlus; };
  // saldo awal
  for (const inv of input.invoices) {
    const cancel = inv.cancelDate === null ? null : maxD(inv.cancelDate, inv.invoiceDate);
    const before = input.payments.filter((p) => p.invoiceId === inv.id && p.date < S);
    if (inv.invoiceDate < S) {
      if (cancel !== null && cancel < S) continue;
      addTo("1-1300", inv.total - before.reduce((s, p) => s + p.amount + p.withholding, 0));
      addTo("2-1210", -(inv.tax - before.reduce((s, p) => s + p.vat, 0)));
      for (const it of inv.items) addTo("2-1300", -m.deferredByItemAt(it.id, eve));
    } else {
      addTo("2-1310", -before.reduce((s, p) => s + p.amount + p.withholding, 0));
    }
  }
  // PPN: saldo buku kas per S−1, dikurangi PPN yang dibukukan kas atas uang muka, ditambah mutasi 2-1210 buku kas ≥ S yang BUKAN pembayaran invoice
  const vatId = id("2-1210");
  const laterInv = new Set(input.invoices.filter((i) => i.invoiceDate >= S).map((i) => i.id));
  const advancePay = new Set(input.payments.filter((p) => p.date < S && laterInv.has(p.invoiceId)).map((p) => p.id));
  for (const l of r.cashLines) {
    if (l.accountId !== vatId) continue;
    if (l.date <= eve) addTo("2-1210", l.debit - l.credit);
    if (l.date <= eve && l.source === "INVOICE_PAYMENT" && advancePay.has(l.sourceId)) addTo("2-1210", -(l.debit - l.credit));
    if (l.date >= S && l.date <= d && l.source !== "INVOICE_PAYMENT") addTo("2-1210", l.debit - l.credit);
  }
  for (const p of m.postings) if (p.date >= S && p.date <= d) addTo(p.code, p.amount);
  const invDate = new Map(input.invoices.map((i) => [i.id, i.invoiceDate]));
  for (const p of input.payments) if (p.date >= S && p.date <= d) addTo(p.date < invDate.get(p.invoiceId)! ? "2-1310" : "1-1300", -(p.amount + p.withholding));
  return out;
}

describe(`fuzz mesin akrual murni: ${SCENARIOS} skenario bersemi (seed ${SEED})`, () => {
  it("I-1…I-5 berlaku dan model bayangan independen = mesin pada setiap tanggal periksa", () => {
    const coverage = { invoices: 0, preS: 0, cancelled: 0, notes: 0, advances: 0, excluded: 0, beforeOpening: 0, noAccount: 0, refunds: 0, reschedules: 0, missing: 0, catchUp: 0, contra: 0 };
    for (let k = 0; k < SCENARIOS; k++) {
      const input = scenario(SEED + k);
      let r: AccrualResult;
      try { r = deriveAccrual(input); } catch (e) { throw new Error(`skenario ${k}: ${(e as Error).message}`); }
      const S = input.startDate;
      const eventDates = [...input.invoices.flatMap((i) => [i.invoiceDate, ...(i.cancelDate ? [i.cancelDate] : [])]), ...input.payments.map((p) => p.date), ...input.creditNotes.map((n) => n.date)];
      const dates = [...new Set([S, ...eventDates, ...Array.from({ length: 10 }, (_, j) => monthEndOf(add(S, j * 31)))])].filter((d) => d >= S).sort();
      const violations = checkAccrualInvariants(input, r, dates);
      expect(violations, `skenario ${k} (S=${S})`).toEqual([]);
      const m = model(input);
      for (const d of dates) {
        const exp = expected(input, r, m, d);
        const got = Object.fromEntries(Object.keys(exp).map((c) => [c, c.startsWith("4-") ? bal(r.lines, c, d) - bal(r.lines.filter((l) => l.date < S), c, d) : bal(r.lines, c, d)]));
        expect(got, `skenario ${k} (S=${S}) tanggal ${d}`).toEqual(exp);
      }
      for (const t of r.items) {
        for (const d of dates) {
          const fromTrack = t.movements.filter((mv) => mv.date <= d).reduce((s, mv) => s + (mv.kind === "ISSUE_DEFERRED" ? mv.amount : mv.kind === "ISSUE_RECOGNIZED" ? 0 : -mv.amount), 0);
          expect(fromTrack, `skenario ${k} baris ${t.itemId} ${d}`).toBe(m.deferredByItemAt(t.itemId, d));
        }
      }
      coverage.invoices += input.invoices.length;
      coverage.preS += input.invoices.filter((i) => i.invoiceDate < S).length;
      coverage.cancelled += r.lines.filter((l) => l.source === "INVOICE_CANCEL").length > 0 ? 1 : 0;
      coverage.notes += input.creditNotes.length;
      coverage.advances += r.opening.advances.rows.length + r.lines.filter((l) => l.sourceId.endsWith(":uang-muka")).length;
      coverage.excluded += input.payments.filter((p) => p.excluded && p.date >= S).length;
      coverage.beforeOpening += r.lines.filter((l) => l.source === "INVOICE_PAYMENT" && /sebelum saldo awal/.test(l.description)).length;
      coverage.noAccount += input.payments.filter((p) => p.accountId === null && p.date >= S).length;
      coverage.refunds += input.payments.filter((p) => p.kind === "REFUND").length;
      coverage.reschedules += input.invoices.flatMap((i) => i.items).filter((i) => i.plans.length > 1).length;
      coverage.missing += r.diagnostics.length;
      coverage.catchUp += r.lines.filter((l) => l.source === "INVOICE_ISSUE" && l.accountId === id("4-1100")).length;
      coverage.contra += r.lines.filter((l) => l.accountId === id("4-1900")).length;
    }
    // fuzz harus benar-benar menjangkau setiap cabang aturan
    for (const [k, v] of Object.entries(coverage)) expect(v, `cakupan ${k}`).toBeGreaterThan(10);
    expect(COA.length).toBeGreaterThan(0);
  }, 300_000);
});
