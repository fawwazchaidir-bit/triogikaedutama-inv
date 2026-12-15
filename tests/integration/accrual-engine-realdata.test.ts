import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, makeProof, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, reversePayment } from "@/server/services/payments";
import { createCashAccount } from "@/server/services/cash-accounts";
import { createEntry } from "@/server/services/cash-entries";
import { createCoaAccount } from "@/server/services/finance-coa";
import { decideReversal } from "@/server/services/reversal-review";
import { loadGl } from "@/server/services/finance-ledger";
import { dateToIso } from "@/server/json";
import { cancelDateOf, deriveAccrual, type AccrualResult } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import type { AccrualInput } from "@/lib/accounting/accrual/types";

/**
 * WP-02 di atas DATA NYATA (dibangun lewat service aplikasi, bukan larik tangan): mesin akrual murni dijalankan atas masukan yang dimuat `loadGl` (buku kas, TIDAK diubah)
 * ditambah invoice terbit. Pemuat di file ini hanya untuk test — pemuat produksi `loadAccrualGl` adalah lingkup WP-04.
 *
 * Skenario disalin dari case-01151-full-history (DP sebelum saldo awal BNI; pasangan 10→12 Nov) dan pre-opening-reversal (pembayaran 8 Nov sebelum saldo awal
 * dibalik 11 Nov dan diputuskan SALAH CATAT → R3c; pengembalian dana nyata 11 Nov → tetap dihitung). S dipilih 10 Nov 2026 agar pembalik jatuh ≥ S.
 */
const S = "2026-11-10";
const sql = (q: string) => prisma.$executeRawUnsafe(q);
let fx: Fixtures;
let bniId = "";

async function accrualInput(): Promise<AccrualInput> {
  const { input } = await loadGl("2027-12-31");
  const invoices = await prisma.invoice.findMany({ where: { status: { in: ["ISSUED", "CANCELLED"] } }, include: { items: { orderBy: { lineNo: "asc" } } } });
  const payInvoice = new Map((await prisma.payment.findMany({ select: { id: true, invoiceId: true } })).map((p) => [p.id, p.invoiceId]));
  return {
    ...input, startDate: S,
    payments: input.payments.map((p) => ({ ...p, invoiceId: payInvoice.get(p.id)! })),
    invoices: invoices.map((i) => ({
      id: i.id, label: i.number!, invoiceDate: dateToIso(i.invoiceDate), cancelDate: i.cancelledAt ? cancelDateOf(i.cancelledAt) : null,
      total: Number(i.totalAmount), tax: Number(i.taxAmount), extraDiscount: Number(i.extraDiscountAmount),
      items: i.items.map((it) => ({ id: it.id, lineNo: it.lineNo, netAmount: Number(it.netAmount), plans: [] })),
    })),
    creditNotes: [], accrualJournals: [], vendorBills: [], billPayments: [], prepaidSchedules: [],
  };
}
const invoice = async (note: string, o: Record<string, unknown> = {}) =>
  issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-11-02", paymentTermDays: 30, lines: [{ ...demiChefInput(fx).lines[0]!, description: note }], ...o }))).id);
const pay = (invoiceId: string, accountId: string, amount: number, date: string, reference: string) =>
  recordPayment(fx.finance, { invoiceId, cashAccountId: accountId, method: "Transfer", amount, paymentDate: date, reference, confirmOpeningDate: true, requestKey: randomUUID() });
const shift = async (id: string, date: string) => {
  await sql(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try { await sql(`UPDATE payments SET "paymentDate" = '${date}' WHERE id = '${id}'`); } finally { await sql(`ALTER TABLE payments ENABLE TRIGGER USER`); }
};
const bni = async () => {
  const coa = await createCoaAccount(fx.admin, { code: "1-1120", name: "Bank BNI", type: "ASET", section: "OPERASI", manualEntry: false });
  bniId = (await createCashAccount(fx.admin, { name: "Bank BNI", kind: "BANK", coaAccountId: coa.id, openingBalance: 10_000_000, openingDate: "2026-11-09" })).id;
  return coa.id;
};
/** Saldo debit − kredit akun `code` sampai `d`. */
const net = (r: AccrualResult, lines: AccrualResult["lines"] | AccrualResult["cashLines"], coaId: string, d: string) => {
  void r;
  return lines.filter((l) => l.accountId === coaId && l.date <= d).reduce((s, l) => s + l.debit - l.credit, 0);
};
const coaId = async (code: string) => (await prisma.coaAccount.findUniqueOrThrow({ where: { code } })).id;
const DATES = ["2026-11-10", "2026-11-11", "2026-11-12", "2026-11-30", "2026-12-31"];

beforeEach(async () => { await resetDb(); fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" }); });
afterAll(async () => { await prisma.$disconnect(); });

describe("case-01151-full-history: DP 7 Nov sebelum saldo awal BNI, pelunasan 10 Nov dibalik 12 Nov lalu dicatat ulang", () => {
  it("saldo awal piutang memakai riwayat (DP dihitung lunas walau dilewati buku kas); BNI akrual = buku kas tiap tanggal; I-1…I-5 berlaku", async () => {
    const bniCoa = await bni();
    const inv = await invoice("Invoice 01151", { invoiceDate: "2026-11-06", transport: 5_500_000, downPayment: 4_500_000, dpReceivedDate: "2026-11-09", dpCashAccountId: bniId, dpMethod: "Transfer", dpReference: "DP-01151", dpOpeningConfirmed: true });
    const dp = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id, isDownPayment: true } });
    await shift(dp.id, "2026-11-07");
    const p10 = await pay(inv.id, bniId, 15_000_000, "2026-11-10", "SALAH-TGL-10");
    const r12 = await reversePayment(fx.finance, p10.id, { reason: "Salah tanggal: uang masuk 12 Nov" });
    await shift(r12.id, "2026-11-12");
    await pay(inv.id, bniId, 15_000_000, "2026-11-12", "TRF-01151");
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-11-10", cashAccountId: bniId, counterAccountId: fx.coa["6-1300"], amount: 8_400, description: "BPJS Kesehatan", proofFileId: await makeProof(fx.finance) });

    const input = await accrualInput();
    const r = deriveAccrual(input);
    expect(checkAccrualInvariants(input, r, DATES)).toEqual([]);
    expect(r.opening.receivable.rows.find((x) => x.invoiceId === inv.id)).toMatchObject({ total: 19_500_000, settled: 4_500_000, receivable: 15_000_000 });
    for (const d of ["2026-11-10", "2026-11-11", "2026-11-12"]) expect(net(r, r.lines, bniCoa, d), d).toBe(net(r, r.cashLines, bniCoa, d));
    expect(net(r, r.lines, bniCoa, "2026-11-12")).toBe(25_000_000 - 8_400);
    const piutang = await coaId("1-1300");
    expect(net(r, r.lines, piutang, "2026-11-10")).toBe(0);
    expect(net(r, r.lines, piutang, "2026-11-11")).toBe(0);
    expect(net(r, r.lines, piutang, "2026-11-12")).toBe(0);
  });
});

describe("pre-opening-reversal (01151): R3c — pembalik SALAH CATAT dilewati sisi kas dan menjadi koreksi saldo awal; pengembalian dana NYATA tetap dihitung", () => {
  it("Dr 1-1300 / Cr 3-2100 untuk pembalik salah catat; Dr 1-1300 / Cr BNI untuk uang nyata; BNI akrual = buku kas = mutasi bank; I-1…I-5 berlaku", async () => {
    const bniCoa = await bni();
    const i1 = await invoice("Invoice 01151", { invoiceDate: "2026-11-06", transport: 5_500_000 });
    const p1 = await pay(i1.id, bniId, 19_500_000, "2026-11-09", "SALAH-TGL");
    const r1 = await reversePayment(fx.finance, p1.id, { reason: "Salah tanggal: uang masuk 9 Nov" });
    await shift(p1.id, "2026-11-08"); await shift(r1.id, "2026-11-11");
    await pay(i1.id, bniId, 19_500_000, "2026-11-09", "TRF-01151");
    const i3 = await invoice("Invoice 3");
    const p6 = await pay(i3.id, bniId, 4_000_000, "2026-11-09", "TRF-LAMA");
    const r6 = await reversePayment(fx.finance, p6.id, { reason: "Dana dikembalikan ke pelanggan" });
    await shift(p6.id, "2026-11-05"); await shift(r6.id, "2026-11-11");
    await decideReversal(fx.finance, r1.id, { kind: "RECORDING_ERROR", reason: "Dibuktikan dari mutasi bank" });
    await decideReversal(fx.finance, r6.id, { kind: "MONEY_MOVED", reason: "Dibuktikan dari mutasi bank" });

    const input = await accrualInput();
    expect(input.payments.find((p) => p.id === r1.id)?.excluded).toBe(true);
    const r = deriveAccrual(input);
    expect(checkAccrualInvariants(input, r, DATES)).toEqual([]);
    const [piutang, equity] = [await coaId("1-1300"), await coaId("3-2100")];
    const legs = (sourceId: string) => r.lines.filter((l) => l.sourceId === sourceId).map((l) => [l.accountId, l.debit - l.credit]);
    expect(legs(r1.id)).toEqual([[piutang, 19_500_000], [equity, -19_500_000]]); // R3c
    expect(legs(r6.id)).toEqual([[piutang, 4_000_000], [bniCoa, -4_000_000]]); // uang nyata
    // saldo awal: i1 = 19.500.000 − (19.500.000 + 19.500.000 riwayat < S) = −19.500.000 (kesalahan baru dikoreksi 11 Nov); i3 = 14.000.000 − 4.000.000
    expect(r.opening.receivable.rows.find((x) => x.invoiceId === i1.id)!.receivable).toBe(-19_500_000);
    expect(r.opening.receivable.rows.find((x) => x.invoiceId === i3.id)!.receivable).toBe(10_000_000);
    const bank: Record<string, number> = { "2026-11-10": 29_500_000, "2026-11-11": 25_500_000, "2026-11-12": 25_500_000 }; // 10 jt + 19,5 jt; −4 jt 11 Nov
    for (const [d, v] of Object.entries(bank)) {
      expect(net(r, r.lines, bniCoa, d), d).toBe(v);
      expect(net(r, r.cashLines, bniCoa, d), d).toBe(v);
    }
    expect(net(r, r.lines, piutang, "2026-11-11")).toBe(14_000_000); // i1 lunas (0) + i3 dikembalikan (14 jt)
  });
});
