import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createJournal, reverseJournal } from "@/server/services/journals";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening } from "@/server/services/accrual-opening";
import { accrualCrossChecks, loadAccrualGl, runAccrualStatement } from "@/server/services/accrual-ledger";
import { loadGl } from "@/server/services/finance-ledger";
import { deriveLines, trialBalance } from "@/lib/accounting/ledger";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";

/**
 * P0-1 · R10a (K-9) pada buku NYATA. S sintetis = 1 Okt 2026 (jam database Desember 2026, sehingga Oktober dapat ditutup).
 *   invoice 5 Sep 2026 Rp1.000.000 belum dibayar (sub-buku piutang = 1.000.000)
 *   JU-a 15 Sep 2026 Dr 1-1300 / Cr 4-2100 500.000, JU-b 20 Sep 2026 Dr 6-1600 / Cr 2-1100 300.000 → tutup September → kunci saldo awal
 *   10 Okt 2026: kedua jurnal dibalik (reverseJournal = tanggal hari ini ≥ S); JU-c 5 Okt Dr 6-1600 / Cr 2-2100 100.000 dibalik 10 Okt (≥ S → tidak dialihkan)
 * Harapan: neraca akrual 31 Okt → piutang 1.000.000 = sub-buku (pemeriksaan silang I-3 ✓), utang usaha 0, laba Oktober akrual 0;
 *          daftar periksa Oktober lulus semua WAJIB; buku kas = deriveLines(loadGl) apa adanya (laba kas Oktober −200.000).
 */
const S = "2026-10-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const journal = (date: string, dr: string, cr: string, amount: number) => createJournal(fx.finance, {
  journalDate: date, description: `Uji ${dr}/${cr}`, lines: [{ accountId: c(dr), debit: amount, credit: 0 }, { accountId: c(cr), debit: 0, credit: amount }],
});
const ackAll = (checks: { id: string; ok: boolean; severity: string }[]) => checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-09-25");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("R10a buku nyata: pembalik jurnal 2026 setelah kunci saldo awal", () => {
  it("neraca akrual cocok, daftar periksa Oktober lulus WAJIB, buku kas apa adanya", async () => {
    await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: "2026-09-05", paymentTermDays: 30,
      lines: [{ productId: fx.productId, description: "Diklat September", quantity: 1, unit: "Pax", unitPrice: 1_000_000, discount: 0, taxConfigId: null }],
    }))).id);
    const ja = await journal("2026-09-15", "1-1300", "4-2100", 500_000);
    const jb = await journal("2026-09-20", "6-1600", "2-1100", 300_000);
    setDay("2026-10-05");
    const jc = await journal("2026-10-05", "6-1600", "2-2100", 100_000);
    setDay("2026-12-08");
    const sep = await getPeriodChecklist(fx.finance, { year: 2026, month: 9 });
    await closePeriod(fx.finance, { year: 2026, month: 9, acknowledge: ackAll(sep.checks), note: "Tutup September (uji R10a)" });
    const w = await getAccrualOpeningWizard(fx.finance);
    expect(w.subledgerJournals.map((j) => j.sourceId).sort()).toEqual([ja.id, jb.id].sort());
    await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual uji R10a", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });

    setDay("2026-10-10");
    const ra = await reverseJournal(fx.finance, ja.id, { reason: "Koreksi piutang lama" });
    const rb = await reverseJournal(fx.finance, jb.id, { reason: "Koreksi utang lama" });
    const rc = await reverseJournal(fx.finance, jc.id, { reason: "Koreksi jurnal Oktober" });
    expect([ra.journalDate, rb.journalDate, rc.journalDate]).toEqual(["2026-10-10", "2026-10-10", "2026-10-10"]);
    setDay("2026-12-08");

    const gl = await loadAccrualGl("2026-10-31");
    expect([...gl.input.preStartReversalIds!].sort()).toEqual([ra.id, rb.id].sort()); // pembalik atas jurnal ≥ S tidak termasuk
    const cross = accrualCrossChecks(gl, "2026-10-31");
    expect(cross.receivable).toMatchObject({ ledger: 1_000_000, subledger: 1_000_000, ok: true });
    expect(cross.payable).toMatchObject({ ledger: 0, subledger: 0, ok: true });
    expect(checkAccrualInvariants(gl.input, gl.result, ["2026-10-10", "2026-10-31"])).toEqual([]);
    const bs = await runAccrualStatement(fx.finance, "balance-sheet", { from: S, to: "2026-10-31", compare: "none" });
    expect(bs.rows.filter((r) => /TIDAK COCOK/.test(String(r.item)))).toEqual([]);
    const pl = await runAccrualStatement(fx.finance, "income-statement", { from: S, to: "2026-10-31", compare: "none" });
    expect(pl.rows.find((r) => /Laba \(rugi\) bersih sebelum/i.test(String(r.item)))!.amount).toBe(0);
    const bridge = await runAccrualStatement(fx.finance, "profit-bridge", { from: S, to: "2026-10-31", compare: "none" });
    expect(bridge.rows.find((r) => /Koreksi periode lalu/.test(String(r.item)))?.amount).toBe(200_000);
    expect(bridge.rows.find((r) => /Selisih tidak terjelaskan/.test(String(r.item)))?.amount).toBe(0);

    // buku kas tidak berubah: neraca saldo buku kas = deriveLines(loadGl) (fungsi kas yang tidak diubah) = cashLines buku akrual
    const { input, coa } = await loadGl("2026-10-31");
    const cashTb = trialBalance(deriveLines(input), coa, "2026-10-31");
    expect(trialBalance(gl.result.cashLines, coa, "2026-10-31")).toEqual(cashTb);
    expect(cashTb.rows.find((r) => r.code === "1-1300")).toBeUndefined(); // 500.000 − 500.000
    const { glIncome } = await import("@/lib/accounting/ledger");
    expect(glIncome(deriveLines(input), coa, S, "2026-10-31").netProfit).toBe(-500_000 + 300_000);

    const oct = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    const hard = oct.checks.filter((x) => x.severity === "HARD" && !x.ok);
    expect(hard, JSON.stringify(hard)).toEqual([]);
    expect(oct.checks.find((x) => x.id === "accrual-invariants")).toMatchObject({ ok: true, severity: "HARD" });
    await closePeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(oct.checks), note: "Tutup Oktober (uji R10a)" });
    expect((await prisma.accountingPeriod.findFirstOrThrow({ where: { year: 2026, month: 10 } })).status).toBe("CLOSED");
  });
});
