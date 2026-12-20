import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import type { AccrualBillPayment, AccrualInput, AccrualVendorBill } from "@/lib/accounting/accrual/types";
import type { GlEntry } from "@/lib/accounting/ledger";
import { base, bal, checkDates, COA, id, journal, S } from "../helpers/accrual";
import { add } from "../helpers/accrual-scenario";
import { diffDays as diff } from "@/lib/finance/due-date";

/**
 * MESIN R7/R8 + R0 tagihan pembuka (WP-07), murni.
 *   • hitung tangan: tagihan biasa, pembayaran sebagian, entri tertaut sebagian (sisa tetap beban), pembalikan, pembatalan, tagihan pembuka (PPN pro-rata);
 *   • fuzz 600 skenario bersemi: MODEL BAYANGAN independen di file ini (selisih buku akrual dengan vs tanpa tagihan per akun per tanggal),
 *     I-1…I-6, dan baris buku kas (cashLines) identik dengan/tanpa tagihan — tagihan & tautan tidak pernah menyentuh buku kas.
 */
let n = 0;
const at = () => `2026-06-01T00:00:${String(n++).padStart(6, "0")}Z`;
const bill = (o: Partial<AccrualVendorBill> & { id: string; billDate: string; lines: { accountId: string; amount: number }[] }): AccrualVendorBill => {
  const vat = o.vat ?? 0;
  return { label: `TP-${o.id}`, createdAt: at(), isOpening: o.billDate < S, total: o.lines.reduce((s, l) => s + l.amount, 0) + vat, vat, cancelDate: null, ...o };
};
const out = (eid: string, date: string, amount: number, counter: string, type: GlEntry["entryType"] = "ENTRY"): GlEntry =>
  ({ id: eid, date, createdAt: at(), direction: type === "ENTRY" ? "OUT" : "IN", amount, accountId: "bank", counterAccountId: id(counter), description: eid, entryType: type });
const link = (billId: string, cashEntryId: string, amount: number, reversal: AccrualBillPayment["reversal"] = null): AccrualBillPayment =>
  ({ id: `l-${billId}-${cashEntryId}`, billId, cashEntryId, amount, reversal });
const ok = (input: AccrualInput, extra: string[] = []) => {
  const r = deriveAccrual(input);
  expect(checkAccrualInvariants(input, r, checkDates(extra))).toEqual([]);
  return r;
};

describe("hitung tangan R7/R8", () => {
  it("tagihan 10 jt + PPN 1,1 jt; entri 12 jt tertaut 11,1 jt → 900 rb tetap beban; pembalikan membuka utang lagi; batal = cermin", () => {
    const b = bill({ id: "b1", billDate: "2027-01-10", vat: 1_100_000, lines: [{ accountId: id("5-1100"), amount: 6_000_000 }, { accountId: id("6-1600"), amount: 4_000_000 }] });
    const e = out("e1", "2027-02-05", 12_000_000, "5-1100");
    const rv = out("e1r", "2027-03-02", 12_000_000, "5-1100", "REVERSAL");
    let input = base({ vendorBills: [b], entries: [e], billPayments: [link("b1", "e1", 11_100_000)] });
    let r = ok(input, ["2027-01-10", "2027-02-05"]);
    expect(journal(r, "BILL", "b1")).toEqual({ "5-1100": 6_000_000, "6-1600": 4_000_000, "1-1410": 1_100_000, "2-1100": -11_100_000 });
    expect(journal(r, "CASH_ENTRY", "e1")).toEqual({ "1-1200": -12_000_000, "5-1100": 900_000, "2-1100": 11_100_000 });
    expect([bal(r.lines, "2-1100", "2027-01-09"), bal(r.lines, "2-1100", "2027-01-10"), bal(r.lines, "2-1100", "2027-02-05")]).toEqual([0, 11_100_000, 0]);
    expect(bal(r.lines, "5-1100", "2027-02-28")).toBe(6_900_000);

    input = base({ vendorBills: [{ ...b, cancelDate: "2027-03-10" }], entries: [e, rv], billPayments: [link("b1", "e1", 11_100_000, { entryId: "e1r", date: "2027-03-02" })] });
    r = ok(input, ["2027-03-01", "2027-03-02", "2027-03-10"]);
    expect(journal(r, "CASH_ENTRY", "e1r")).toEqual({ "1-1200": 12_000_000, "5-1100": -900_000, "2-1100": -11_100_000 });
    expect([bal(r.lines, "2-1100", "2027-03-01"), bal(r.lines, "2-1100", "2027-03-02"), bal(r.lines, "2-1100", "2027-03-10")]).toEqual([0, 11_100_000, 0]);
    expect([bal(r.lines, "5-1100", "2027-03-10"), bal(r.lines, "1-1410", "2027-03-10")]).toEqual([0, 0]);
    // buku kas = entri dan pembaliknya saja
    expect(r.cashLines).toEqual(deriveAccrual(base({ entries: [e, rv] })).cashLines);
  });

  it("tagihan pembuka: sisa per S−1 + PPN pro-rata (sisa terbesar); dibayar sebelum tagihan & sebelum S; pembalikan entri pra-S sesudah S membuka utang", () => {
    const a = bill({ id: "a", billDate: "2026-12-15", vat: 220_001, lines: [{ accountId: id("6-1300"), amount: 2_000_000 }] });
    const c = bill({ id: "c", billDate: "2026-12-20", lines: [{ accountId: id("6-1600"), amount: 500_000 }], cancelDate: "2026-12-28" });
    const e = out("e1", "2026-12-10", 1_000_000, "6-1300");
    const rv = out("e1r", "2027-01-20", 1_000_000, "6-1300", "REVERSAL");
    const input = base({ vendorBills: [a, c], entries: [e, rv], billPayments: [link("a", "e1", 1_000_000, { entryId: "e1r", date: "2027-01-20" })] });
    const r = ok(input, ["2027-01-19", "2027-01-20"]);
    // sisa 1.220.001; PPN = 1.220.001 × 220.001 / 2.220.001 = 120.901,…  → 120.901 (pecahan DPP lebih besar)
    expect(r.opening.payableBills).toEqual({ rows: [{ billId: "a", label: "TP-a", billDate: "2026-12-15", total: 2_220_001, paidBefore: 1_000_000, remaining: 1_220_001, vat: 120_901 }], total: 1_220_001, vat: 120_901 });
    expect([bal(r.lines, "2-1100", S), bal(r.lines, "1-1410", S), bal(r.lines, "2-1100", "2027-01-20")]).toEqual([1_220_001, 120_901, 2_220_001]);
  });
});

// ─────────────────────────────── fuzz + model bayangan ───────────────────────────────
const SEED = 20_271_207, SCENARIOS = 600;
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const EXP = ["5-1100", "6-1300", "6-1600"];
const CODES = ["2-1100", "1-1410", "3-2100", "1-1200", ...EXP];

function gen(rand: () => number) {
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const day = (from: string, span: number) => add(from, int(0, span));
  const bills: AccrualVendorBill[] = [], entries: GlEntry[] = [], links: AccrualBillPayment[] = [];
  for (let k = 0; k < int(1, 5); k++) {
    const billDate = day("2026-11-01", 170);
    const lines = Array.from({ length: int(1, 3) }, () => ({ accountId: id(EXP[int(0, 2)]!), amount: int(1, 40) * 50_000 + int(0, 999) }));
    const sub = lines.reduce((s, l) => s + l.amount, 0);
    const b = bill({ id: `b${k}`, billDate, lines, vat: rand() < 0.5 ? Math.floor(sub * 0.11) : 0 });
    // urutan waktu nyata: "sekarang" maju; entri boleh bertanggal mundur (≥ tanggal tagihan, kecuali tagihan pembuka), pembalikan bertanggal "sekarang";
    // nominal tautan ≤ kapasitas pada tanggal entri (aturan layanan: Σ tautan berlaku tidak pernah > total pada tanggal mana pun).
    const mine: AccrualBillPayment[] = [], dateOf = new Map<string, string>();
    const activeAt = (t: string) => mine.filter((l) => dateOf.get(l.cashEntryId)! <= t && !(l.reversal && l.reversal.date <= t)).reduce((x, l) => x + l.amount, 0);
    let now = billDate;
    for (let j = 0; j < int(0, 5); j++) {
      now = add(now, int(0, 30));
      const live = mine.filter((l) => !l.reversal);
      if (live.length && rand() < 0.35) {
        const l = live[int(0, live.length - 1)]!, e = entries.find((x) => x.id === l.cashEntryId)!;
        entries.push(out(`${e.id}r`, now, e.amount, e.counterAccountId.slice(2), "REVERSAL"));
        l.reversal = { entryId: `${e.id}r`, date: now };
        continue;
      }
      const lower = b.isOpening && rand() < 0.4 ? add(billDate, -20) : billDate;
      const date = add(lower, int(0, diff(lower, now)));
      const cap = b.total - Math.max(...[date, ...mine.map((l) => dateOf.get(l.cashEntryId)!).filter((t) => t > date)].map(activeAt));
      if (cap <= 0) continue;
      const amount = rand() < 0.5 ? cap : int(1, cap);
      const eid = `e${k}-${j}`;
      entries.push(out(eid, date, amount + (rand() < 0.3 ? int(1, 300_000) : 0), b.lines[int(0, b.lines.length - 1)]!.accountId.slice(2)));
      dateOf.set(eid, date);
      mine.push(link(b.id, eid, amount));
    }
    links.push(...mine);
    if (mine.every((l) => l.reversal) && rand() < 0.35) b.cancelDate = add(now, int(0, 40));
    bills.push(b);
  }
  // entri tak tertaut (latar)
  for (let j = 0; j < int(0, 3); j++) entries.push(out(`x${j}`, day("2026-11-01", 200), int(1, 50) * 10_000, EXP[int(0, 2)]!));
  return { bills, entries, links };
}

/** PPN atas sisa: sisa terbesar antara DPP dan PPN, seri → DPP. */
function shadowVat(rem: number, total: number, vat: number) {
  if (rem <= 0 || vat <= 0) return 0;
  const R = BigInt(rem), T = BigInt(total), V = BigInt(vat), D = T - V;
  const fv = (R * V) / T, fd = (R * D) / T;
  return Number(fv) + (Number(R - fv - fd) === 1 && (R * V) % T > (R * D) % T ? 1 : 0);
}
/** Δ(debit − kredit) per kode yang DITAMBAHKAN tagihan & tautan ke buku akrual pada akhir hari d ≥ S (§5 R0/R7/R8). */
function shadowDelta(bills: AccrualVendorBill[], entries: GlEntry[], links: AccrualBillPayment[], d: string): Record<string, number> {
  const D: Record<string, number> = Object.fromEntries(CODES.map((c) => [c, 0]));
  const code = (accId: string) => COA.find((a) => a.id === accId)!.code;
  const put = (c: string, v: number) => { D[c] = (D[c] ?? 0) + v; };
  const eDate = new Map(entries.map((e) => [e.id, e]));
  for (const b of bills) {
    const end = b.cancelDate ?? "9999-12-31";
    if (!b.isOpening) {
      if (b.billDate <= d && d < end) { for (const l of b.lines) put(code(l.accountId), l.amount); put("1-1410", b.vat); put("2-1100", -b.total); }
      continue;
    }
    if (end < S) continue;
    const eve = add(S, -1);
    const rem = b.total - links.filter((l) => l.billId === b.id && eDate.get(l.cashEntryId)!.date <= eve && !(l.reversal && l.reversal.date <= eve)).reduce((s, l) => s + l.amount, 0);
    const v = shadowVat(rem, b.total, b.vat);
    put("2-1100", -rem); put("1-1410", v); put("3-2100", rem - v);
    // batal ≥ S (tanpa tautan berlaku): seluruh total — saldo awal + bagian yang terbuka lagi karena pembalikan entri pra-S — dihapus
    // terhadap koreksi saldo awal 3-2100; PPN masukan yang dibuka di saldo awal dibalik.
    if (d >= end) { put("2-1100", b.total); put("1-1410", -v); put("3-2100", -(b.total - v)); }
  }
  for (const l of links) {
    const e = eDate.get(l.cashEntryId)!, c = code(e.counterAccountId);
    if (e.date >= S && e.date <= d) { put(c, -l.amount); put("2-1100", l.amount); }
    if (l.reversal && l.reversal.date >= S && l.reversal.date <= d) { put(c, l.amount); put("2-1100", -l.amount); }
  }
  return D;
}
const signed = (lines: ReturnType<typeof deriveAccrual>["lines"], c: string, d: string) =>
  lines.filter((l) => l.accountId === id(c) && l.date <= d).reduce((s, l) => s + l.debit - l.credit, 0);

describe(`fuzz R7/R8 + tagihan pembuka: ${SCENARIOS} skenario bersemi (seed ${SEED})`, () => {
  it("model bayangan = mesin; I-1…I-6; buku kas identik dengan/tanpa tagihan", () => {
    const rand = rng(SEED);
    const cover = { opening: 0, cancelled: 0, reversed: 0, partial: 0, links: 0 };
    for (let s = 0; s < SCENARIOS; s++) {
      const { bills, entries, links } = gen(rand);
      const withBills = base({ vendorBills: bills, entries, billPayments: links });
      const without = base({ entries });
      const r = deriveAccrual(withBills), r0 = deriveAccrual(without);
      const events = [...bills.flatMap((b) => [b.billDate, ...(b.cancelDate ? [b.cancelDate] : [])]), ...entries.map((e) => e.date)].filter((x) => x >= S);
      const dates = checkDates(events, S, 9);
      const v = checkAccrualInvariants(withBills, r, dates);
      if (v.length) throw new Error(`skenario ${s}: ${JSON.stringify(v.slice(0, 3))}`);
      expect(r.cashLines, `skenario ${s}: buku kas`).toEqual(r0.cashLines);
      for (const d of dates) {
        const exp = shadowDelta(bills, entries, links, d);
        for (const c of CODES) {
          const got = signed(r.lines, c, d) - signed(r0.lines, c, d);
          if (got !== exp[c]) throw new Error(`skenario ${s}, ${c} @ ${d}: mesin Δ ${got}, model ${exp[c]}\n${JSON.stringify({ bills, entries, links })}`);
        }
      }
      cover.opening += bills.filter((b) => b.isOpening).length; cover.cancelled += bills.filter((b) => b.cancelDate).length;
      cover.reversed += links.filter((l) => l.reversal).length; cover.links += links.length;
      cover.partial += entries.filter((e) => e.entryType === "ENTRY" && links.some((l) => l.cashEntryId === e.id && l.amount < e.amount)).length;
    }
    // cakupan: setiap cabang benar-benar terlatih
    expect(Object.values(cover).every((x) => x > 50)).toBe(true);
  });
});
