import { describe, expect, it } from "vitest";
import { deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants, checkVatSubledger, netBalance, vatSubledger } from "@/lib/accounting/accrual/invariants";
import type { AccrualLine, AccrualSource } from "@/lib/accounting/accrual/types";
import { id } from "../helpers/accrual";
import { add, monthEndOf, rng, scenario } from "../helpers/accrual-scenario";

/**
 * R6-A1 fuzz: I-8 di atas pembangkit skenario mesin akrual yang sama dengan fuzz mesin (≥ 1.000 skenario bersemi).
 *   • buku bersih → 0 pelanggaran I-8 untuk rentang penuh dan setiap bulan; −Σ ekspektasi sub-buku = saldo 2-1210 buku akrual pada setiap akhir bulan;
 *   • SATU perusakan PPN acak per skenario (jurnal tetap seimbang: akun kaki 2-1210 diganti, sumbernya ditukar, atau sebagian nilainya digeser ke
 *     4-1100 di jurnal yang sama) → I-8 terpicu di 100% skenario yang punya baris 2-1210.
 */
const SEED = 20_261_221;
const SCENARIOS = 1_200;
const VAT = id("2-1210");
const OTHER_ACCOUNTS = ["4-1100", "4-1900", "2-1300", "3-2100", "1-1300", "2-1310"].map(id);
const OTHER_SOURCES: AccrualSource[] = ["INVOICE_ISSUE", "CREDIT_NOTE", "INVOICE_CANCEL", "INVOICE_PAYMENT", "BILL", "ACCRUAL_JOURNAL", "REVENUE_RECOGNITION", "CASH_ENTRY"];

function lastDate(r: AccrualResult, S: string) {
  return r.lines.reduce((m, l) => (l.date > m ? l.date : m), S);
}

describe(`fuzz I-8 sub-buku PPN (${SCENARIOS} skenario, seed ${SEED})`, () => {
  it("buku bersih: I-8 kosong (rentang penuh & per bulan); −Σ ekspektasi = saldo 2-1210 setiap akhir bulan", () => {
    let withVat = 0;
    const keys = new Set<string>();
    for (let k = 0; k < SCENARIOS; k++) {
      const input = scenario(SEED + k);
      const r = deriveAccrual(input);
      const S = input.startDate, last = lastDate(r, S);
      expect(checkVatSubledger(input, r, S, last), `skenario ${k}`).toEqual([]);
      for (let m = S; m <= last; m = add(monthEndOf(m), 1)) {
        const end = monthEndOf(m);
        expect(checkVatSubledger(input, r, m, end), `skenario ${k} bulan ${m}`).toEqual([]);
        expect(-vatSubledger(input, r, S, end).expected || 0, `skenario ${k} saldo ${end}`).toBe(-netBalance(r.lines, VAT, end) || 0);
      }
      const rows = vatSubledger(input, r, S, last).rows;
      if (rows.length) withVat++;
      for (const x of rows) keys.add(x.key);
    }
    expect(withVat).toBeGreaterThanOrEqual(1_000);
    // cakupan sumber: terbit, nota kredit, pembatalan, saldo awal (pindahan, b1, b3), jurnal manual
    expect([...keys].sort()).toEqual(expect.arrayContaining([
      "ACCRUAL_OPENING:opening:advance", "ACCRUAL_OPENING:opening:receivable", "ACCRUAL_OPENING:opening:transfer", "CREDIT_NOTE", "INVOICE_CANCEL", "INVOICE_ISSUE",
    ]));
  }, 30_000);

  it("satu perusakan PPN acak yang tetap seimbang → I-8 terpicu di 100% skenario; I-1…I-6 tidak selalu menangkapnya", () => {
    let tampered = 0, caught = 0, missedByOthers = 0;
    const modes = { account: 0, source: 0, shift: 0 };
    for (let k = 0; k < SCENARIOS; k++) {
      const input = scenario(SEED + 50_000 + k);
      const r = deriveAccrual(input);
      const S = input.startDate;
      const vatLines = r.lines.map((l, i) => ({ l, i })).filter(({ l }) => l.accountId === VAT);
      if (!vatLines.length) continue;
      const g = rng(SEED * 3 + k);
      const { l: target, i } = g.pick(vatLines);
      const mode = g.pick(["account", "source", "shift"] as const);
      const lines: AccrualLine[] = r.lines.map((l) => ({ ...l }));
      if (mode === "account") lines[i] = { ...target, accountId: g.pick(OTHER_ACCOUNTS) };
      else if (mode === "source") lines[i] = { ...target, source: g.pick(OTHER_SOURCES.filter((s) => s !== target.source)), sourceId: `${target.sourceId}~` };
      else {
        // geser x (1 … nilai baris) dari 2-1210 ke 4-1100 di jurnal yang sama: jurnal tetap seimbang
        const amount = target.debit || target.credit;
        const x = g.int(1, amount);
        lines[i] = target.debit ? { ...target, debit: target.debit - x } : { ...target, credit: target.credit - x };
        lines.push({ ...target, accountId: id("4-1100"), debit: target.debit ? x : 0, credit: target.credit ? x : 0 });
      }
      modes[mode]++;
      tampered++;
      const bad: AccrualResult = { ...r, lines };
      const last = lastDate(bad, S);
      const v = checkVatSubledger(input, bad, S, last);
      if (v.length) caught++;
      else throw new Error(`skenario ${k}: perusakan ${mode} pada ${target.source}/${target.sourceId} ${target.date} tidak tertangkap I-8`);
      expect(checkVatSubledger(input, bad, target.date.slice(0, 8) + "01", monthEndOf(target.date)).length, `skenario ${k} bulan kejadian`).toBeGreaterThan(0);
      if (checkAccrualInvariants(input, bad, [monthEndOf(target.date), last]).length === 0) missedByOthers++;
    }
    expect(tampered).toBeGreaterThanOrEqual(1_000);
    expect(caught).toBe(tampered);
    expect(Math.min(modes.account, modes.source, modes.shift)).toBeGreaterThan(200);
    expect(missedByOthers).toBeGreaterThan(0); // I-1…I-6 tidak menangkap semuanya — itulah alasan I-8
  });
});
