import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { checkProfitBridge } from "@/lib/accounting/accrual/invariants";
import type { AccrualInput } from "@/lib/accounting/accrual/types";
import { id } from "../helpers/accrual";
import { add, monthEndOf, rng, scenario } from "../helpers/accrual-scenario";

/**
 * B-07 (P1): jembatan laba kas ↔ akrual (I-7) tidak lagi tautologis.
 *   • rincian 3-2100 & pajak per sumber: Σ rincian = baris ember (r3c / tax) — angka laporan lama tidak berubah;
 *   • `checkProfitBridge` bersih pada keluaran mesin (fuzz 400 skenario × beberapa rentang);
 *   • mutasi yang dulu terserap ember 3-2100 sekarang tertangkap: nominal R3c salah, kaki R10a bocor, akun neraca lain berbeda.
 */
const bridgeOf = (input: AccrualInput, r: AccrualResult, from: string, to: string) =>
  profitBridge({ coa: input.coa, cashLines: r.cashLines, accrualLines: r.lines, from, to, payments: input.payments, ...(input.preStartReversalIds ? { preStartReversalIds: input.preStartReversalIds } : {}) });
const ranges = (S: string) => {
  const out: [string, string][] = [[S, monthEndOf(S)]];
  for (let d = monthEndOf(S), k = 0; k < 6; k++, d = monthEndOf(add(d, 1))) out.push([S, d], [add(d, 1), monthEndOf(add(d, 1))]);
  return out;
};

describe("B-07 jembatan laba per sumber & I-7", () => {
  it("fuzz: Σ rincian = baris ember; checkProfitBridge bersih; R3c benar-benar muncul di sebagian skenario", () => {
    let r3cSeen = 0, taxSeen = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const input = scenario(seed);
      let r: AccrualResult;
      try { r = deriveAccrual(input, { diagnose: true }); } catch { continue; }
      for (const [from, to] of ranges(input.startDate)) {
        const b = bridgeOf(input, r, from, to);
        const row = (k: string) => b.rows.find((x) => x.key === k)!.amount;
        expect(b.equityBySource.reduce((s, x) => s + x.amount, 0), `benih ${seed} ${from}…${to} 3-2100`).toBe(row("r3c"));
        expect(b.taxBySource.reduce((s, x) => s + x.amount, 0), `benih ${seed} ${from}…${to} pajak`).toBe(row("tax"));
        expect(checkProfitBridge(input, r, from, to, b), `benih ${seed} ${from}…${to}`).toEqual([]);
        if (b.equityBySource.some((x) => x.key.startsWith("r3c-") && x.amount !== 0)) r3cSeen++;
        if (b.taxBySource.length) taxSeen++;
      }
    }
    expect(r3cSeen, "fuzz harus melewati R3c").toBeGreaterThan(20);
    expect(taxSeen).toBeGreaterThan(100);
  });

  it("tanpa bridge diberikan: hasil sama dengan bridge yang dioper; rentang sebelum S dipotong ke S", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const input = scenario(seed);
      const r = deriveAccrual(input, { diagnose: true });
      const to = monthEndOf(input.startDate);
      expect(checkProfitBridge(input, r, add(input.startDate, -40), to)).toEqual(checkProfitBridge(input, r, input.startDate, to, bridgeOf(input, r, input.startDate, to)));
      expect(checkProfitBridge(input, r, to, add(input.startDate, -1))).toEqual([]);
    }
  });

  it("mutasi: nominal R3c di buku akrual diubah (kaki 3-2100 & lawannya) → I-7 R3c; dulu selisih tidak terjelaskan tetap 0", () => {
    let caught = 0;
    for (let seed = 1; seed <= 400 && caught < 15; seed++) {
      const input = scenario(seed);
      const r = deriveAccrual(input, { diagnose: true });
      const k = r.lines.findIndex((l) => l.source === "INVOICE_PAYMENT" && l.accountId === id("3-2100") && l.date >= input.startDate);
      if (k < 0) continue;
      const pay = r.lines[k]!;
      const lines = r.lines.map((l) => (l.source === "INVOICE_PAYMENT" && l.sourceId === pay.sourceId && (l.accountId === id("3-2100") || l.accountId === id("1-1300") || l.accountId === id("2-1310"))
        ? { ...l, debit: l.debit ? l.debit + 1_000 : 0, credit: l.credit ? l.credit + 1_000 : 0 } : l));
      const bad = { ...r, lines };
      const to = monthEndOf(add(pay.date, 0)), from = input.startDate;
      expect(bridgeOf(input, bad, from, to).unexplained, "pemeriksaan lama tidak melihat apa pun").toBe(0);
      expect(checkProfitBridge(input, bad, from, to).map((v) => v.message).join(" | ")).toMatch(/koreksi saldo awal R3c 3-2100 .*: buku akrual -?\d+ ≠ Σ pembayaran yang tidak dibukukan buku kas/);
      caught++;
    }
    expect(caught).toBeGreaterThan(5);
  });

  it("mutasi: kaki laba rugi pembalik jurnal pra-S bocor (tidak dialihkan ke 3-2100) → I-7 R10a", () => {
    const S = "2027-01-01";
    const base = scenario(3);
    const input: AccrualInput = {
      ...base, startDate: S,
      manual: [
        { id: "j-lama", label: "JU-1", date: "2026-12-10", createdAt: "2026-12-10T01:00:00Z", description: "Koreksi honor", lines: [{ accountId: id("5-1100"), debit: 700_000, credit: 0, memo: null }, { accountId: id("2-1100"), debit: 0, credit: 700_000, memo: null }] },
        { id: "j-balik", label: "JU-2", date: "2027-01-20", createdAt: "2027-01-20T01:00:00Z", description: "Balik koreksi honor", lines: [{ accountId: id("2-1100"), debit: 700_000, credit: 0, memo: null }, { accountId: id("5-1100"), debit: 0, credit: 700_000, memo: null }] },
      ],
      preStartReversalIds: ["j-balik"],
    };
    let r: AccrualResult;
    try { r = deriveAccrual(input, { diagnose: true }); } catch (e) { throw new Error(`skenario tidak valid: ${String(e)}`); }
    expect(checkProfitBridge(input, r, S, "2027-01-31")).toEqual([]);
    const leak = r.lines.map((l) => (l.source === "MANUAL" && l.sourceId === "j-balik" && l.accountId === id("3-2100") && l.credit === 700_000 ? { ...l, accountId: id("5-1100") } : l));
    const v = checkProfitBridge(input, { ...r, lines: leak }, S, "2027-01-31").map((x) => x.message).join(" | ");
    expect(v).toMatch(/koreksi periode lalu R10a 3-2100 .*: buku akrual -?\d+ ≠ Σ kaki pembalik di buku kas -?\d+/);
  });

  it("mutasi di akun neraca lain (3-1100 modal, lawan beban) → I-7 menyebut akun yang berbeda dan selisih tidak terjelaskan", () => {
    const r0 = rng(99);
    let caught = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const input = scenario(seed);
      const r = deriveAccrual(input, { diagnose: true });
      const to = monthEndOf(add(input.startDate, 40));
      const extra = { ...r.lines[0]!, date: add(input.startDate, r0.int(0, 30)), accountId: id("3-1100"), debit: 5_000, credit: 0, source: "BILL" as const, sourceId: "liar" };
      const bad = { ...r, lines: [...r.lines, extra, { ...extra, accountId: id("6-1600"), debit: 0, credit: 5_000 }] };
      const v = checkProfitBridge(input, bad, input.startDate, to);
      expect(v.map((x) => x.message).join(" | "), `benih ${seed}`).toMatch(/akun 3-1100 Modal berbeda antara buku akrual dan buku kas sebesar 5000/);
      expect(v.some((x) => /selisih tidak terjelaskan/.test(x.message)), `benih ${seed}`).toBe(true);
      caught++;
    }
    expect(caught).toBe(60);
  });
});
