import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import {
  checkAccrualInvariants, checkBalanced, checkCashAccounts, checkConservation, checkSubledgers, expectedAdvances, expectedReceivable,
} from "@/lib/accounting/accrual/invariants";
import type { AccrualLine } from "@/lib/accounting/accrual/types";
import { base, creditNote, id, invoice, payment, program } from "../helpers/accrual";

/**
 * Pemeriksa invarian HARUS menangkap buku yang rusak (uji mutasi atas pemeriksanya sendiri): setiap I-x dipicu dengan merusak keluaran mesin
 * secara terarah, dan pemeriksa lain tidak boleh ikut "menyalakan alarm" untuk kerusakan yang bukan bidangnya bila memang tidak terdampak.
 */
const inv = invoice({ id: "A", date: "2027-02-01", tax: 110_000, lines: [{ net: 1_000_000, plans: [program("2027-02-10", "2027-03-20")] }] });
const input = base({
  invoices: [inv, invoice({ id: "B", date: "2027-05-01", lines: [{ net: 500_000, plans: [program("2027-05-01", "2027-05-31")] }] })],
  payments: [payment("A", "2027-02-05", 600_000, { id: "pa" }), payment("B", "2027-03-01", 200_000, { id: "pb" })],
  creditNotes: [creditNote("A", "2027-03-01", 111_000, 11_000, "nka")],
});
const dates = ["2026-12-31", "2027-01-01", "2027-02-05", "2027-02-28", "2027-03-01", "2027-03-31", "2027-05-31"];
const good = () => deriveAccrual(input);
const tamper = (r: AccrualResult, f: (l: AccrualLine) => AccrualLine | null): AccrualResult =>
  ({ ...r, lines: r.lines.map(f).filter((l): l is AccrualLine => l !== null) });
const codes = (v: { code: string }[]) => [...new Set(v.map((x) => x.code))].sort();

describe("pemeriksa invarian", () => {
  it("buku yang benar: tanpa pelanggaran; tanggal sebelum S diabaikan", () => {
    expect(checkAccrualInvariants(input, good(), dates)).toEqual([]);
    expect(expectedReceivable(input, "2027-03-01")).toBe(1_110_000 - 600_000 - 111_000);
    expect(expectedAdvances(input, "2027-03-01")).toBe(200_000);
    expect(expectedAdvances(input, "2027-05-01")).toBe(0);
  });

  it("I-1: kaki kas pembayaran digeser ke akun lain → saldo kas akrual ≠ buku kas (dan jurnal tetap seimbang)", () => {
    const r = tamper(good(), (l) => (l.sourceId === "pa" && l.accountId === id("1-1200") ? { ...l, accountId: id("1-1450") } : l));
    expect(codes(checkCashAccounts(input, r, dates))).toEqual(["I-1"]);
    expect(checkBalanced(input, r, dates)).toEqual([]);
    expect(checkCashAccounts(input, r, ["2026-12-31"])).toEqual([]); // < S diabaikan
  });

  it("I-2: satu baris jurnal dibuang → jurnal, neraca saldo, dan neraca tidak seimbang", () => {
    let dropped = false;
    const r = tamper(good(), (l) => (!dropped && l.source === "REVENUE_RECOGNITION" && l.credit > 0 ? ((dropped = true), null) : l));
    const v = checkBalanced(input, r, dates);
    expect(v.some((x) => /jurnal .* tidak seimbang/.test(x.message))).toBe(true);
    expect(v.some((x) => /neraca saldo tidak seimbang/.test(x.message))).toBe(true);
    expect(v.some((x) => /neraca tidak seimbang/.test(x.message))).toBe(true);
  });

  it("I-3 & I-4: piutang / uang muka buku ≠ sub-buku", () => {
    const r3 = tamper(good(), (l) => (l.source === "CREDIT_NOTE" && l.accountId === id("1-1300") ? { ...l, accountId: id("1-1310") } : l));
    expect(codes(checkSubledgers(input, r3, dates))).toEqual(["I-3"]);
    const r4 = tamper(good(), (l) => (l.sourceId === "pb" && l.accountId === id("2-1310") ? { ...l, accountId: id("2-1400") } : l));
    expect(codes(checkSubledgers(input, r4, dates))).toEqual(["I-4"]);
  });

  it("I-5: pengakuan hilang dari buku besar, jejak mesin berbeda, sisa negatif, saldo akun ≠ Σ per baris", () => {
    // baris pengakuan dipindah ke akun lain: Σ diakui+ditangguhkan berubah DAN saldo 2-1300 ≠ jejak
    const r = tamper(good(), (l) => (l.source === "REVENUE_RECOGNITION" && l.accountId === id("4-1100") ? { ...l, accountId: id("4-2100") } : l));
    expect(checkConservation(input, r, dates).some((x) => /≠ porsi DPP/.test(x.message))).toBe(true);
    const g = good();
    const track = { ...g, items: g.items.map((t) => ({ ...t, movements: t.movements.map((m) => (m.kind === "RECOGNIZE" ? { ...m, amount: m.amount + 1 } : m)) })) };
    expect(checkConservation(input, track, dates).some((x) => /saldo 2-1300 buku .* ≠ sisa ditangguhkan/.test(x.message))).toBe(true);
    const neg = tamper(good(), (l) => (l.source === "INVOICE_ISSUE" && l.accountId === id("2-1300") ? { ...l, credit: 0, debit: l.credit } : l));
    const vn = checkConservation(input, neg, dates);
    expect(vn.some((x) => /negatif/.test(x.message))).toBe(true);
    const untagged = tamper(good(), (l) => (l.source === "REVENUE_RECOGNITION" && l.accountId === id("2-1300") ? { ...l, invoiceItemId: undefined } as AccrualLine : l));
    expect(checkConservation(input, untagged, dates).some((x) => /saldo 2-1300 .* ≠ Σ per baris/.test(x.message))).toBe(true);
  });
});
