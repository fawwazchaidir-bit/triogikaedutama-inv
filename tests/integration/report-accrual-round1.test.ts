import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { createEntry } from "@/server/services/cash-entries";
import { getAccountLedger, runStatement, CASH_BASIS_LABEL } from "@/server/services/finance-statements";
import { getJournalBook, journalBookQueryFor } from "@/server/services/finance-ledger";
import { parseQuery } from "@/server/query";
import { isoDate } from "@/lib/validation/common";
import { z } from "zod";
import { ACCRUAL_DISCLAIMER, getAccrualVatBalanceToday, getAccrualVatSummary, loadAccrualGl } from "@/server/services/accrual-ledger";
import { todayIso } from "@/lib/format";
import { env } from "@/server/env";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import type { ReportTable } from "@/server/export";
import { sameEverywhere } from "../helpers/report-formats";
import type { AppError } from "@/server/errors";

/**
 * ═══════════ LAPORAN AKRUAL · PUTARAN 1 — HITUNG TANGAN (docs/RENCANA-AKRUAL.md WP-04) ═══════════
 *
 * S = 1 Jan 2027 (jam uji dibekukan pada Maret 2027). Bank saldo awal 10.000.000, kas kecil 1.000.000 (1 Jan 2026).
 *   A  invoice 10 Des 2026, 7 × 2.000.000 = 14.000.000 tanpa PPN, program 22 Des 2026 – 10 Jan 2027 (20 hari: 10 hari Des + 10 hari Jan).
 *      DP 4.000.000 (20 Des 2026, buku kas). Pelunasan 10.000.000 (25 Jan 2027).
 *      Saldo awal akrual: piutang 10.000.000; pendapatan diterima di muka 7.000.000 (porsi Jan). Pengakuan Jan: 7.000.000 pada 10 Jan.
 *   B  invoice 20 Jan 2027, 5 × 2.000.000 = 10.000.000 + PPN 11% = 11.100.000, program 1–28 Feb 2027 (diakui 28 Feb).
 *      DP 3.330.000 diterima 15 Jan (SEBELUM tanggal invoice → uang muka pelanggan; PPN bagiannya 330.000). Pelunasan 7.770.000 (10 Feb).
 *   Beban ATK 500.000 dari kas kecil (31 Jan).
 *
 *   Januari: laba akrual 7.000.000 − 500.000 = 6.500.000; laba kas (10.000.000 + 3.000.000) − 500.000 = 12.500.000; selisih −6.000.000
 *            = Δpiutang (11.100.000 − 3.330.000 − 10.000.000 = −2.230.000) − Δpendapatan diterima di muka (+10.000.000 − 7.000.000 → −3.000.000)
 *              + selisih PPN (akrual −1.100.000 vs kas −330.000 → −770.000).
 *   Februari: laba akrual 10.000.000; laba kas 7.000.000; selisih 3.000.000 = −7.770.000 + 10.000.000 + 770.000.
 */
const S = "2027-01-01";
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const setAccrualStart = (d: string | null) => prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: d ? new Date(`${d}T00:00:00.000Z`) : null } });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as AppError | null;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-12-01");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await setAccrualStart(S);
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

const line = (o: Record<string, unknown>) => ({ ...demiChefInput(fx).lines[0]!, ...o });
async function books() {
  setDay("2026-12-10");
  const a = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2026-12-10", paymentTermDays: 30, lines: [line({ programStart: "2026-12-22", programEnd: "2027-01-10" })],
  }))).id);
  setDay("2026-12-20");
  await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: a.id, paymentDate: "2026-12-20", amount: 4_000_000, method: "Transfer" });
  setDay("2027-01-20");
  const b = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2027-01-20", paymentTermDays: 30, downPayment: 3_330_000, dpReceivedDate: "2027-01-15",
    lines: [line({ quantity: 5, taxConfigId: fx.ppnId, programStart: "2027-02-01", programEnd: "2027-02-28" })],
  }))).id);
  setDay("2027-01-25");
  await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: a.id, paymentDate: "2027-01-25", amount: 10_000_000, method: "Transfer" });
  setDay("2027-01-31");
  await createEntry(fx.finance, { entryDate: "2027-01-31", cashAccountId: fx.cashAcctId, counterAccountId: fx.coa["6-1600"]!, amount: 500_000, description: "ATK" });
  setDay("2027-02-10");
  await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: b.id, paymentDate: "2027-02-10", amount: 7_770_000, method: "Transfer" });
  setDay("2027-03-05");
  return { a, b };
}

type R = Record<string, string | number | null>;
const find = (t: ReportTable, re: RegExp): R => {
  const r = t.rows.find((x) => re.test(String(x.item)));
  if (!r) throw new Error(`baris ${re} tidak ada: ${t.rows.map((x) => x.item).join(" | ")}`);
  return r;
};
const amt = (t: ReportTable, re: RegExp) => find(t, re).amount;
const jan = { from: "2027-01-01", to: "2027-01-31" }, feb = { from: "2027-02-01", to: "2027-02-28" };
const accrual = (type: string, q: Record<string, unknown>) => runStatement(fx.finance, type, { ...q, basis: "accrual" });

describe("buku akrual: hitung tangan", () => {
  it("laba rugi, neraca (dengan pemeriksaan silang), neraca saldo, rekonsiliasi laba — Januari & Februari", async () => {
    await books();
    const pl = await accrual("income-statement", jan);
    expect(pl.title).toBe("Laporan Laba Rugi (Basis Akrual)");
    expect(pl.disclaimer).toBe(ACCRUAL_DISCLAIMER);
    expect(pl.disclaimer).toBe("Laporan Keuangan — Basis Akrual (SAK EMKM). Belum dilengkapi Catatan atas Laporan Keuangan.");
    expect(amt(pl, /^ {3}4-1100 /)).toBe(7_000_000);
    expect(amt(pl, /^Jumlah beban operasional$/)).toBe(500_000);
    expect(amt(pl, /^Laba \(rugi\) bersih sebelum/)).toBe(6_500_000);
    expect(amt(await accrual("income-statement", feb), /^Laba \(rugi\) bersih sebelum/)).toBe(10_000_000);
    // pembanding basis kas pada rentang yang sama
    expect(amt(await runStatement(fx.finance, "income-statement", jan), /^Laba \(rugi\) bersih sebelum/)).toBe(12_500_000);

    const bs = await accrual("balance-sheet", { to: "2027-01-31" });
    expect(bs.title).toBe("Laporan Posisi Keuangan / Neraca (Basis Akrual)");
    expect(amt(bs, /^ {3}1-1200 /)).toBe(27_330_000);
    expect(amt(bs, /^ {3}1-1100 /)).toBe(500_000);
    expect(amt(bs, /^ {3}1-1300 /)).toBe(7_770_000);
    expect(amt(bs, /^ {3}2-1210 /)).toBe(1_100_000);
    expect(amt(bs, /^ {3}2-1300 /)).toBe(10_000_000);
    expect(bs.rows.some((r) => /^ {3}2-1310 /.test(String(r.item)))).toBe(false);
    expect(amt(bs, /^ {3}3-2100 /)).toBe(18_000_000); // 11.000.000 saldo awal kas + 4.000.000 laba kas 2026 + 10.000.000 piutang − 7.000.000 ditangguhkan
    expect(amt(bs, /^ {3}Laba \(rugi\) tahun berjalan$/)).toBe(6_500_000);
    expect(amt(bs, /^Jumlah aset$/)).toBe(35_600_000);
    expect(amt(bs, /^Selisih \(aset/)).toBe(0);
    expect(amt(bs, /^ {3}Saldo kas & bank menurut buku akrual$/)).toBe(27_830_000);
    expect(amt(bs, /^ {3}Saldo kas & bank menurut buku kas$/)).toBe(27_830_000);
    expect(find(bs, /^Selisih kas/).item).toBe("Selisih kas (harus 0) ✓ cocok");
    expect(amt(bs, /^ {3}Piutang usaha menurut sub-buku invoice$/)).toBe(7_770_000);
    expect(find(bs, /^Selisih piutang/)).toMatchObject({ item: "Selisih piutang (harus 0) ✓ cocok", amount: 0 });

    const tb = await accrual("trial-balance", { to: "2027-01-31" });
    expect(tb.title).toBe("Neraca Saldo (Basis Akrual)");
    expect(tb.totals!.debit).toBe(tb.totals!.credit);
    expect(tb.rows.find((r) => r.code === "2-1300")).toMatchObject({ debit: 0, credit: 10_000_000 });

    const br = await accrual("profit-bridge", jan);
    expect(br.title).toBe("Rekonsiliasi Laba Kas ↔ Akrual");
    expect(amt(br, /buku akrual$/)).toBe(6_500_000);
    expect(amt(br, /buku kas$/)).toBe(12_500_000);
    expect(amt(br, /^Selisih laba/)).toBe(-6_000_000);
    expect(amt(br, /piutang usaha \(1-1300\)/)).toBe(-2_230_000);
    expect(amt(br, /pendapatan diterima di muka \(2-1300\)/)).toBe(-3_000_000);
    expect(amt(br, /uang muka pelanggan \(2-1310\)/)).toBe(0);
    expect(amt(br, /PPN\/PPh/)).toBe(-770_000);
    expect(find(br, /^Selisih tidak terjelaskan/)).toMatchObject({ item: "Selisih tidak terjelaskan (harus 0) ✓ cocok", amount: 0 });
    const brFeb = await accrual("profit-bridge", feb);
    expect([amt(brFeb, /^Selisih laba/), amt(brFeb, /piutang usaha/), amt(brFeb, /2-1300/), amt(brFeb, /PPN\/PPh/), amt(brFeb, /^Selisih tidak/)]).toEqual([3_000_000, -7_770_000, 10_000_000, 770_000, 0]);

    // mesin + pemuat: invarian I-1…I-5 pada data nyata
    const gl = await loadAccrualGl("2027-03-05");
    expect(checkAccrualInvariants(gl.input, gl.result, ["2027-01-01", "2027-01-10", "2027-01-15", "2027-01-20", "2027-01-31", "2027-02-28", "2027-03-05"])).toEqual([]);
  });

  it("pendapatan diterima di muka & uang muka pelanggan: per baris, jadwal berikutnya, pemeriksaan silang", async () => {
    const { a, b } = await books();
    const d5 = await accrual("deferred-revenue", { to: "2027-01-05" });
    expect(d5.rows).toEqual([{
      number: a.number, customer: "CV Bima Satria Jaya", invoiceDate: "2026-12-10", lineNo: 1, description: expect.any(String), period: "22/12/2026 – 10/01/2027",
      dpp: 14_000_000, recognized: 7_000_000, reduced: 0, remaining: 7_000_000, nextDate: "2027-01-10", nextAmount: 7_000_000,
    }]);
    expect(d5.summary!.lines.map((l) => l.amount)).toEqual([7_000_000, 7_000_000, 0]);
    const d31 = await accrual("deferred-revenue", { to: "2027-01-31" });
    expect(d31.rows.map((r) => [r.number, r.remaining, r.nextDate, r.nextAmount])).toEqual([[b.number, 10_000_000, "2027-02-28", 10_000_000]]);
    expect(d31.totals).toMatchObject({ dpp: 10_000_000, recognized: 0, remaining: 10_000_000 });
    expect(d31.summary!.lines.at(-1)).toMatchObject({ label: "Selisih (harus 0) ✓ cocok", amount: 0 });
    expect((await accrual("deferred-revenue", { to: "2027-02-28" })).rows).toEqual([]);

    const adv = await accrual("customer-advances", { to: "2027-01-17" });
    expect(adv.rows).toEqual([{ number: b.number, customer: "CV Bima Satria Jaya", invoiceDate: "2027-01-20", total: 11_100_000, count: 1, received: 3_330_000, balance: 7_770_000 }]);
    expect(adv.summary!.lines.map((l) => l.amount)).toEqual([3_330_000, 3_330_000, 0]);
    expect((await accrual("customer-advances", { to: "2027-01-20" })).rows).toEqual([]);
    expect((await accrual("customer-advances", { to: "2027-01-14" })).rows).toEqual([]);
  });

  it("pembanding: kolom pembanding = laporan biasa periode itu; sebelum S \"tidak tersedia\"; rentang sebelum S dipotong", async () => {
    await books();
    const cmp = await accrual("income-statement", { ...feb, compare: "previous" });
    const cur = await accrual("income-statement", feb), prev = await accrual("income-statement", jan);
    const value = (t: ReportTable) => new Map(t.rows.filter((r) => r.kind !== "head").map((r) => [String(r.item), r.amount]));
    const cv = value(cur), pv = value(prev);
    for (const r of cmp.rows.filter((x) => x.kind !== "head")) {
      expect(r.amount).toBe(cv.get(String(r.item)) ?? 0);
      expect(r.prev).toBe(pv.get(String(r.item)) ?? 0);
      expect(r.change).toBe((r.amount as number) - (r.prev as number));
    }
    for (const k of [...cv.keys(), ...pv.keys()]) expect(cmp.rows.some((r) => r.item === k)).toBe(true);
    expect(cmp.compareLabel).toBe("1 Januari 2027 – 31 Januari 2027");

    const bsCmp = await accrual("balance-sheet", { from: "2027-02-01", to: "2027-02-28", compare: "previous" });
    const bsPrev = value(await accrual("balance-sheet", { to: "2027-01-31" }));
    for (const r of bsCmp.rows.filter((x) => x.kind !== "head")) expect(r.prev).toBe(bsPrev.get(String(r.item)) ?? 0);

    const year = await accrual("income-statement", { ...feb, compare: "year" });
    expect(year.compareLabel).toBe("1 Februari 2026 – 28 Februari 2026 (tidak tersedia: buku akrual dimulai 1 Januari 2027)");
    for (const r of year.rows) expect(r.prev).toBe(r.amount === null ? null : "tidak tersedia");
    expect(year.rows.every((r) => r.change === null && r.pct === null)).toBe(true);
    const bsYear = await accrual("balance-sheet", { to: "2027-01-31", compare: "previous" }); // pembanding 31 Des 2026 < S
    expect(bsYear.rows.filter((r) => r.amount !== null).every((r) => r.prev === "tidak tersedia")).toBe(true);
    await sameEverywhere(year, "pl-year");

    // tanggal awal sebelum S: dipotong ke S, angka = rentang S..to
    const clamped = await accrual("income-statement", { from: "2026-12-01", to: "2027-01-31" });
    expect(clamped.rows).toEqual((await accrual("income-statement", jan)).rows);
    expect(clamped.periodLabel).toBe("1 Januari 2027 – 31 Januari 2027");
    expect(clamped.description).toMatch(/Buku akrual dimulai 1 Januari 2027/);
  });

  it("layar = CSV = Excel = PDF untuk setiap laporan akrual", async () => {
    const { a, b } = await books();
    const bankCoa = fx.coa["1-1200"]!;
    const tables: [string, ReportTable][] = [
      ["pl", await accrual("income-statement", jan)],
      ["pl-cmp", await accrual("income-statement", { ...feb, compare: "previous" })],
      ["bs", await accrual("balance-sheet", { to: "2027-01-31" })],
      ["bs-cmp", await accrual("balance-sheet", { from: "2027-02-01", to: "2027-02-28", compare: "previous" })],
      ["tb", await accrual("trial-balance", { to: "2027-02-28" })],
      ["gl", await accrual("general-ledger", { accountId: fx.coa["2-1300"]!, ...jan })],
      ["gl-bank", await accrual("general-ledger", { accountId: bankCoa, from: "2027-01-01", to: "2027-02-28" })],
      ["bridge", await accrual("profit-bridge", jan)],
      ["deferred", await accrual("deferred-revenue", { to: "2027-01-31" })],
      ["advances", await accrual("customer-advances", { to: "2027-01-17" })],
    ];
    for (const [name, t] of tables) {
      expect(t.disclaimer).toBe(ACCRUAL_DISCLAIMER);
      const text = await sameEverywhere(t, name);
      if (name === "bridge") expect(text).toContain("Rekonsiliasi Laba Kas <-> Akrual");
    }
    const gl = tables.find(([n]) => n === "gl")![1];
    expect(gl.title).toBe("Buku Besar (Basis Akrual) — 2-1300 Pendapatan Diterima di Muka");
    expect(gl.rows.map((r) => [r.date, r.ref, r.debit, r.credit, r.balance])).toEqual([
      ["2027-01-01", "", null, null, 0],
      ["2027-01-01", "Saldo awal akrual", null, 7_000_000, 7_000_000],
      ["2027-01-10", a.number, 7_000_000, null, 0],
      ["2027-01-20", b.number, null, 10_000_000, 10_000_000],
    ]);
  });

  it("aturan tanggal & aktivasi: sebelum S ditolak, S kosong = konflik; basis kas eksplisit; arus kas mengabaikan basis", async () => {
    await books();
    const e = await err(accrual("income-statement", { from: "2026-12-01", to: "2026-12-31" }));
    expect(e).toMatchObject({ code: "VALIDATION", message: "Buku akrual dimulai 1 Januari 2027." });
    expect(await err(accrual("deferred-revenue", { to: "2026-12-31" }))).toMatchObject({ message: "Buku akrual dimulai 1 Januari 2027." });
    expect(await err(runStatement(fx.finance, "profit-bridge", { ...jan, basis: "cash" }))).toMatchObject({ code: "VALIDATION" });
    expect(await err(runStatement(fx.finance, "nope", { basis: "accrual" }))).toMatchObject({ code: "NOT_FOUND" });

    // basis kas eksplisit = laporan tanpa basis + penanda laporan manajemen internal
    for (const type of ["income-statement", "balance-sheet", "trial-balance"]) {
      const plain = await runStatement(fx.finance, type, jan), cash = await runStatement(fx.finance, type, { ...jan, basis: "cash" });
      expect(cash).toEqual({ ...plain, generatedAt: cash.generatedAt, disclaimer: `${CASH_BASIS_LABEL} ${plain.disclaimer}` });
      expect(cash.disclaimer.startsWith("Laporan Manajemen — Basis Kas (internal). ")).toBe(true);
    }
    // arus kas: basis apa pun = laporan arus kas yang sama
    const cf = await runStatement(fx.finance, "cash-flow", jan);
    for (const basis of ["cash", "accrual"]) expect({ ...(await runStatement(fx.finance, "cash-flow", { ...jan, basis })), generatedAt: cf.generatedAt }).toEqual(cf);

    // buku kas per akun: identik (I-1), tetapi hanya dalam rentang buku akrual
    const q = { accountId: fx.bankAcctId, from: "2027-01-01", to: "2027-02-28" };
    expect(await getAccountLedger(fx.finance, { ...q, basis: "accrual" })).toEqual(await getAccountLedger(fx.finance, q));
    expect(await err(getAccountLedger(fx.finance, { ...q, to: "2026-12-31", from: "2026-12-01", basis: "accrual" }))).toMatchObject({ code: "VALIDATION" });
    // tanggal awal sebelum S dipotong ke S (+ catatan), saldo awal = saldo pada awal hari S; tanpa basis tidak ada `note`
    const cut = await getAccountLedger(fx.finance, { ...q, from: "2026-06-01", basis: "accrual" });
    expect(cut).toEqual({ ...(await getAccountLedger(fx.finance, q)), note: "Buku akrual dimulai 1 Januari 2027; mutasi sebelum tanggal itu tidak tersedia. Saldo awal periode = saldo pada awal hari 1 Januari 2027." });
    expect("note" in (await getAccountLedger(fx.finance, { ...q, from: "2026-06-01" }))).toBe(false);

    await setAccrualStart(null);
    expect(await err(accrual("income-statement", jan))).toMatchObject({ code: "CONFLICT" });
    expect(await err(runStatement(fx.finance, "deferred-revenue", { to: "2027-01-31" }))).toMatchObject({ code: "CONFLICT" });
  });

  it("buku jurnal akrual: sumber akrual, tidak ada jurnal setelah tanggal akhir; filter sumber akrual hanya di basis akrual", async () => {
    await books();
    const all = await getJournalBook(fx.finance, { from: "2027-01-01", to: "2027-01-31", basis: "accrual", pageSize: 100 });
    expect(all.items.every((j) => j.date >= "2027-01-01" && j.date <= "2027-01-31")).toBe(true);
    expect(new Set(all.items.map((j) => j.source))).toEqual(new Set(["ACCRUAL_OPENING", "INVOICE_ISSUE", "REVENUE_RECOGNITION", "INVOICE_PAYMENT", "CASH_ENTRY", "OPENING_CASH"].filter((s) => all.items.some((j) => j.source === s))));
    expect(all.items.some((j) => j.source === "REVENUE_RECOGNITION" && j.date === "2027-01-10" && j.total === 7_000_000)).toBe(true);
    expect(all.items.some((j) => j.date === "2027-02-28")).toBe(false);
    for (const j of all.items) expect(j.lines.reduce((s, l) => s + l.debit - l.credit, 0)).toBe(0);
    const rec = await getJournalBook(fx.finance, { from: "2027-01-01", to: "2027-03-05", basis: "accrual", source: "REVENUE_RECOGNITION" });
    expect(rec.items.map((j) => [j.date, j.total])).toEqual([["2027-02-28", 10_000_000], ["2027-01-10", 7_000_000]]);
    // tanpa basis: sumber akrual ditolak oleh validasi skema dengan galat yang SAMA seperti skema route lama (sebelum WP-04)
    const oldRoute = z.object({ from: isoDate.optional(), to: isoDate.optional(), source: z.enum(["OPENING_CASH", "INVOICE_PAYMENT", "CASH_ENTRY", "TRANSFER", "MANUAL"]).optional(), page: z.coerce.number().int().min(1).optional(), pageSize: z.coerce.number().int().min(1).max(100).optional() });
    const url = (qs: string) => new Request(`http://fms.test/api/finance/journal-book?${qs}`);
    const viaRoute = (qs: string) => err((async () => parseQuery(url(qs), journalBookQueryFor(new URLSearchParams(qs).get("basis"))))());
    const before = await err((async () => parseQuery(url("source=REVENUE_RECOGNITION"), oldRoute))());
    expect(await viaRoute("source=REVENUE_RECOGNITION")).toEqual(before);
    expect(await viaRoute("source=REVENUE_RECOGNITION&basis=cash")).toEqual(before);
    expect(await err(getJournalBook(fx.finance, { source: "REVENUE_RECOGNITION" }))).toEqual(before);
    expect(await err(getJournalBook(fx.finance, { to: "2026-12-31", basis: "accrual" }))).toMatchObject({ code: "VALIDATION" });
  });

  it("pajak: saldo 2-1210 menurut buku akrual per masa (sebelum S tidak tersedia)", async () => {
    await books();
    const v = await getAccrualVatSummary(fx.finance, { from: "2026-12-01", to: "2027-02-28" });
    expect(v.months).toEqual([
      { month: "2026-12", asOf: "2026-12-31", ending: null },
      { month: "2027-01", asOf: "2027-01-31", ending: 1_100_000 },
      { month: "2027-02", asOf: "2027-02-28", ending: 1_100_000 },
    ]);
    expect(v.ending).toBe(1_100_000);
    const before = await getAccrualVatSummary(fx.finance, { from: "2026-11-01", to: "2026-12-31" });
    expect(before.months.every((m) => m.ending === null) && before.ending === null).toBe(true);
    const today = todayIso(env().APP_TIMEZONE);
    expect(await getAccrualVatBalanceToday(fx.finance)).toEqual({ startDate: "2027-01-01", asOf: today, balance: (await getAccrualVatSummary(fx.finance, { from: today, to: today })).ending });

    // data rusak lewat SQL langsung (pembayaran merujuk invoice yang tidak terbit). PENGECUALIAN §2.4 (P0-2, audit B-04): sebelumnya buku akrual gagal
    // disusun (409, kartu pajak menampilkan galat); kini mesin tidak melempar atas data bisnis — diagnostik PAYMENT_ORPHAN, laporan tetap tampil
    // dengan spanduk "Data perlu ditinjau", kartu pajak tetap menampilkan saldo.
    await prisma.$transaction([
      prisma.$executeRawUnsafe("SET LOCAL session_replication_role = replica"),
      prisma.$executeRawUnsafe(`UPDATE invoices SET status = 'DRAFT', number = NULL WHERE id = (SELECT "invoiceId" FROM payments ORDER BY "paymentDate" DESC LIMIT 1)`),
    ]);
    const vatToday = await getAccrualVatBalanceToday(fx.finance);
    expect(vatToday).toMatchObject({ startDate: "2027-01-01" });
    expect(vatToday.error).toBeUndefined();
    const damaged = await runStatement(fx.finance, "balance-sheet", { to: "2027-01-31", basis: "accrual" });
    expect(damaged.alert).toMatch(/^Data perlu ditinjau: 1 masalah — .*merujuk invoice yang tidak terbit/);
  });
});

