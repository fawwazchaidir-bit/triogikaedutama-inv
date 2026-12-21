import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import type { AccrualInput } from "@/lib/accounting/accrual/types";
import type { RecognitionPlan } from "@/lib/accounting/accrual/recognition";
import { diffDays } from "@/lib/finance/due-date";
import { bal, COA, id } from "../helpers/accrual";

/**
 * FUZZ MURNI (WP-02): 1.000 skenario acak bersemi tetap. Untuk setiap skenario:
 *   1. pemeriksa invarian I-1…I-5 (invariants.ts) pada akhir bulan + tanggal kejadian;
 *   2. MODEL BAYANGAN di file ini — ditulis ulang dari §5 RENCANA-AKRUAL secara terpisah (simulasi HARI-PER-HARI, alokasi sisa terbesar sendiri,
 *      tidak memakai recognition.ts/allocation.ts/derive.ts) — harus menghasilkan saldo 1-1300, 2-1300, 2-1310, 2-1210, 4-1100, 4-1900 yang sama
 *      dengan mesin pada setiap tanggal periksa, serta sisa ditangguhkan per baris.
 */
const SEED = 20_270_101;
const SCENARIOS = 1_000;

import { add, maxD, monthEndOf, scenario } from "../helpers/accrual-scenario";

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

/**
 * B-11 cabang B (keputusan #89, pengecualian §2.4): PPN baris pembayaran invoice < S yang DILEWATI buku kas (berakun & sebelum saldo awal akunnya, atau
 * pembalikan salah catat) selesai di saldo awal. Definisi model independen dari ledger.ts / payment-cash.ts.
 */
function settledInOpeningM(input: AccrualInput, p: AccrualInput["payments"][number], invoiceDate: string): boolean {
  const S = input.startDate;
  if (invoiceDate >= S) return false;
  const open = p.accountId ? input.accounts.find((a) => a.id === p.accountId)?.openingDate : undefined;
  const skipped = p.excluded === true || (open !== undefined && p.date < open);
  if (!skipped) return false;
  return p.date < S || (p.excluded === true && open !== undefined && open <= S);
}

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
        const vatRem = inv.tax - cn.reduce((s, n) => s + n.vat, 0)
          - pay.filter((p) => p.date <= t && settledInOpeningM(input, p, inv.invoiceDate)).reduce((s, p) => s + p.vat, 0); // #89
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
  // #89: kaki PPN R3c — pembalik salah catat ≥ S atas pembayaran < S invoice < S (invoice tidak batal sebelum S)
  const invById = new Map(input.invoices.map((i) => [i.id, i]));
  for (const p of input.payments) {
    const inv = invById.get(p.invoiceId);
    if (!inv || p.date < S || p.date > d) continue;
    const cancel = inv.cancelDate === null ? null : maxD(inv.cancelDate, inv.invoiceDate);
    if (cancel !== null && cancel < S) continue;
    if (settledInOpeningM(input, p, inv.invoiceDate)) addTo("2-1210", p.vat);
  }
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

/**
 * P0-1 · R10a (K-9): jurnal manual pra-S acak (1-1300 / 2-1100 / laba rugi / neraca lain) dan pembaliknya ≥ S (sebagian), ditambah pembalik
 * jurnal ≥ S (tidak boleh dialihkan). ORACLE INDEPENDEN: buku dengan pembalik = buku TANPA pembalik + kaki pembalik yang dipetakan ulang di test ini
 * (1-1300, 2-1100, PENDAPATAN, BEBAN → 3-2100; akun lain tetap). Juga: I-1…I-6 lulus, laba akrual tidak tersentuh pembalik, jembatan laba
 * tidak menyisakan selisih tak terjelaskan, dan baris "Koreksi periode lalu" = kaki laba rugi pembalik di buku kas.
 */
describe("fuzz R10a: pembalik jurnal manual pra-S = koreksi saldo awal", () => {
  it("300 skenario: oracle pemetaan ulang, I-1…I-6, jembatan laba", async () => {
    const { profitBridge } = await import("@/lib/accounting/accrual/bridge");
    const { glIncome } = await import("@/lib/accounting/ledger");
    const { asGlLines } = await import("@/lib/accounting/accrual/types");
    const { rng } = await import("../helpers/accrual-scenario");
    const typeOf = new Map(COA.map((a) => [a.id, a.type]));
    const toEquity = (accountId: string) => accountId === id("1-1300") || accountId === id("2-1100") || typeOf.get(accountId) === "PENDAPATAN" || typeOf.get(accountId) === "BEBAN";
    const cov = { reversed: 0, receivable: 0, payable: 0, pl: 0, other: 0, postS: 0 };
    for (let k = 0; k < 300; k++) {
      const r0 = rng(SEED * 7 + k);
      const baseInput = scenario(SEED + 5_000 + k);
      const S = baseInput.startDate;
      const codes = ["1-1300", "2-1100", "4-2100", "6-1600", "5-1100", "1-2100", "2-2100", "3-1100"];
      const pre = Array.from({ length: r0.int(1, 4) }, (_, j) => {
        const d = add(S, -r0.int(1, 200)), amt = r0.int(1, 4_000_000);
        const a = r0.pick(codes); let b = r0.pick(codes); while (b === a) b = r0.pick(codes);
        return { id: `x${j}`, label: `JX-${j}`, date: d, createdAt: `${d}T03:00:00Z`, description: `pra-S ${j}`,
          lines: [{ accountId: id(a), debit: amt, credit: 0, memo: null }, { accountId: id(b), debit: 0, credit: amt, memo: null }] };
      });
      const reversals = pre.filter(() => r0.chance(0.7)).map((j) => {
        const d = add(S, r0.int(0, 120));
        return { ...j, id: `${j.id}r`, label: `${j.label}R`, date: d, createdAt: `${d}T04:00:00Z`, description: `Pembalikan: ${j.description}`, lines: j.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })) };
      });
      // jurnal ≥ S (akun bukan sub-buku) dan pembaliknya: tidak dialihkan
      const post = r0.chance(0.5) ? (() => {
        const d = add(S, r0.int(0, 60)), amt = r0.int(1, 900_000);
        const j = { id: "y0", label: "JY-0", date: d, createdAt: `${d}T05:00:00Z`, description: "≥S", lines: [{ accountId: id("6-1600"), debit: amt, credit: 0, memo: null }, { accountId: id("2-2100"), debit: 0, credit: amt, memo: null }] };
        const rd = add(d, r0.int(0, 30));
        return [j, { ...j, id: "y0r", label: "JY-0R", date: rd, createdAt: `${rd}T06:00:00Z`, lines: j.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })) }];
      })() : [];
      const withRev: AccrualInput = { ...baseInput, manual: [...baseInput.manual, ...pre, ...reversals, ...post], preStartReversalIds: reversals.map((j) => j.id) };
      const withoutRev: AccrualInput = { ...baseInput, manual: [...baseInput.manual, ...pre, ...post] };
      let a: AccrualResult, b: AccrualResult;
      try { a = deriveAccrual(withRev); b = deriveAccrual(withoutRev); } catch (e) { throw new Error(`skenario R10a ${k}: ${(e as Error).message}`); }
      const dates = [...new Set([S, ...reversals.map((j) => j.date), ...Array.from({ length: 6 }, (_, j) => monthEndOf(add(S, j * 31)))])].filter((d) => d >= S).sort();
      expect(checkAccrualInvariants(withRev, a, dates), `skenario R10a ${k} (S=${S})`).toEqual([]);
      for (const d of dates) {
        // oracle: saldo per akun = buku tanpa pembalik + kaki pembalik (≤ d) yang dipetakan ulang secara independen
        const exp = new Map<string, number>();
        const addTo = (acc: string, v: number) => exp.set(acc, (exp.get(acc) ?? 0) + v);
        for (const l of b.lines) if (l.date <= d) addTo(l.accountId, l.debit - l.credit);
        for (const j of reversals) if (j.date <= d) for (const l of j.lines) addTo(toEquity(l.accountId) ? id("3-2100") : l.accountId, l.debit - l.credit);
        const got = new Map<string, number>();
        for (const l of a.lines) if (l.date <= d) got.set(l.accountId, (got.get(l.accountId) ?? 0) + l.debit - l.credit);
        for (const acc of new Set([...exp.keys(), ...got.keys()])) expect(got.get(acc) ?? 0, `skenario R10a ${k} ${d} akun ${acc}`).toBe(exp.get(acc) ?? 0);
        // laba akrual tidak tersentuh pembalik pra-S
        expect(glIncome(asGlLines(a.lines), COA, S, d).netProfit, `laba ${k} ${d}`).toBe(glIncome(asGlLines(b.lines), COA, S, d).netProfit);
        const br = profitBridge({ coa: COA, cashLines: a.cashLines, accrualLines: a.lines, from: S, to: d, preStartReversalIds: withRev.preStartReversalIds! });
        expect(br.unexplained, `jembatan ${k} ${d}`).toBe(0);
        expect(br.otherAccounts, `jembatan ${k} ${d}`).toEqual([]);
        const plCash = reversals.filter((j) => j.date <= d).flatMap((j) => j.lines).filter((l) => typeOf.get(l.accountId) === "PENDAPATAN" || typeOf.get(l.accountId) === "BEBAN").reduce((s, l) => s + l.debit - l.credit, 0);
        expect(br.rows.find((x) => x.key === "prior-period")?.amount ?? 0, `koreksi periode lalu ${k} ${d}`).toBe(plCash);
      }
      for (const j of reversals) for (const l of j.lines) {
        const c = COA.find((x) => x.id === l.accountId)!.code;
        if (c === "1-1300") cov.receivable++; else if (c === "2-1100") cov.payable++; else if (toEquity(l.accountId)) cov.pl++; else cov.other++;
      }
      cov.reversed += reversals.length;
      cov.postS += post.length ? 1 : 0;
    }
    for (const [k, v] of Object.entries(cov)) expect(v, `cakupan ${k}`).toBeGreaterThan(20);
  }, 300_000);
});
