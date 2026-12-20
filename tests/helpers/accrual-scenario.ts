/**
 * Generator skenario acak bersemi untuk mesin akrual murni (dipakai fuzz WP-02 `accrual-engine-fuzz` dan fuzz rekonsiliasi laba WP-04).
 * Dipindahkan apa adanya dari tests/unit/accrual-engine-fuzz.test.ts agar dapat dipakai ulang.
 */
import type { AccrualCreditNote, AccrualInput, AccrualInvoice, AccrualPayment } from "@/lib/accounting/accrual/types";
import type { RecognitionPlan } from "@/lib/accounting/accrual/recognition";
import { vatForPayment } from "@/lib/accounting/tax";
import { reversalNeedsReview } from "@/lib/accounting/reversal";
import { addCalendarDays, diffDays } from "@/lib/finance/due-date";
import { base, id } from "./accrual";

export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}
export const add = addCalendarDays;
export const maxD = (a: string, b: string) => (a > b ? a : b);
export const minD = (a: string, b: string) => (a < b ? a : b);
export const monthEndOf = (d: string) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0)).toISOString().slice(0, 10);

// ─────────────────────────────── generator ───────────────────────────────
export function scenario(seed: number): AccrualInput {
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

