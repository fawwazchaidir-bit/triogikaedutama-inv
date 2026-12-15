import { describe, expect, it } from "vitest";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { effectiveCancelDate } from "@/lib/accounting/accrual/derive";
import { expectedReceivable } from "@/lib/accounting/accrual/invariants";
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
