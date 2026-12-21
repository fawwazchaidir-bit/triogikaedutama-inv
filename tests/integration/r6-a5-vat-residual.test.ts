import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { AppError } from "@/server/errors";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { createEntryWithPrepaid } from "@/server/services/prepaid";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening } from "@/server/services/accrual-opening";

/**
 * R6-A5 (audit PR #6 A-09, catatan auditor #91): selisih PPN setelah nota kredit pada invoice lunas — |selisih| ≤ Rp1 tetap INFO pembulatan (#91);
 * > Rp1 = GALAT `db:reconcile` (kode keluar ≠ 0), PERINGATAN `accrual-vat-residual` di tutup buku, dan baris "Selisih PPN di luar pembulatan" di
 * Rekonsiliasi Laba. Selisih dibuat dengan menyetel PPN baris pembayaran lewat SQL (trigger dimatikan) — layanan selalu menghitung PPN sendiri.
 */
const S = "2026-10-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
const ackAll = (checks: { id: string; ok: boolean; severity: string }[]) => checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id);
const invoice = async (date: string, price: number, programStart: string, programEnd: string) => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
  invoiceDate: date, paymentTermDays: 30,
  lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: price, discount: 0, taxConfigId: null, programStart, programEnd }],
}))).id);
const pay = (invoiceId: string, amount: number, date: string) =>
  recordPayment(fx.finance, { invoiceId, cashAccountId: fx.bankAcctId, method: "Transfer", amount, paymentDate: date, reference: `TRF-${randomUUID().slice(0, 6)}`, confirmOpeningDate: true, requestKey: randomUUID() });

async function closeMonth(month: number) {
  const list = await getPeriodChecklist(fx.finance, { year: 2026, month });
  const hard = list.checks.filter((x) => x.severity === "HARD" && !x.ok);
  expect(hard, JSON.stringify(hard)).toEqual([]);
  return closePeriod(fx.finance, { year: 2026, month, acknowledge: ackAll(list.checks), note: `Tutup bulan ${month} (uji B-08)` });
}

/** Data pra-S yang membentuk saldo awal (piutang, pendapatan diterima di muka, uang muka, prabayar), lalu kas September ditutup & saldo awal dikunci. */
async function lockedOpening() {
  setDay("2026-09-20");
  const a = await invoice("2026-09-05", 4_000_000, "2026-09-20", "2026-10-30"); // sebagian ditangguhkan di S
  await pay(a.id, 1_000_000, "2026-09-10"); // sisa piutang 3 jt
  const b = await invoice("2026-09-08", 2_000_000, "2026-11-02", "2026-11-20"); // program sesudah S, belum dibayar
  const later = await invoice("2026-09-12", 1_500_000, "2026-09-12", "2026-09-12");
  await createEntryWithPrepaid(fx.finance, {
    requestKey: randomUUID(), entryDate: "2026-09-15", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 6_000_000, description: "Sewa 6 bulan",
    payee: "PT Gedung", reference: "SW-09", proofFileId: await proof(fx.finance), prepaid: { coverageStart: "2026-09-15", coverageEnd: "2027-03-14" },
  });
  setDay("2026-10-02");
  await closeMonth(9);
  const w = await getAccrualOpeningWizard(fx.finance);
  await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual uji B-08", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: false } });
  return { a, b, later };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-09-01");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

import { createCreditNote, issueCreditNote, submitCreditNote } from "@/server/services/credit-notes";
import { runAccrualStatement } from "@/server/services/accrual-ledger";

/** `db:reconcile` sebagai proses nyata; keluaran = stdout + stderr (peringatan dicetak lewat console.warn). */
const reconcile = () => {
  const r = spawnSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8" });
  return { code: r.status ?? 99, text: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

/** Invoice berpajak Oktober + nota kredit + pelunasan; PPN pembayaran disetel lewat SQL agar selisih = `residual`. */
async function settledWithResidual(residual: number) {
  setDay("2026-10-05");
  const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2026-10-05", paymentTermDays: 30,
    lines: [{ productId: fx.productId, description: "Diklat berpajak", quantity: 1, unit: "Pax", unitPrice: 1_000_000, discount: 0, taxConfigId: fx.ppnId, programStart: "2026-10-06", programEnd: "2026-10-08" }],
  }))).id);
  setDay("2026-10-10");
  const d = await createCreditNote(fx.staff, { invoiceId: inv.id, creditNoteDate: "2026-10-10", amount: 111_000, reason: "Peserta berkurang satu orang", requestKey: randomUUID() });
  await submitCreditNote(fx.staff, d.id);
  const nk = await issueCreditNote(fx.finance, d.id);
  setDay("2026-10-20");
  const total = Number((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).totalAmount);
  const p = await pay(inv.id, total - nk.amount, "2026-10-20");
  const tax = Number((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).taxAmount);
  const vat = tax - nk.vatAmount - residual;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
    await tx.$executeRawUnsafe(`UPDATE payments SET "vatAmount" = ${vat} WHERE id = '${p.id}'`);
    await tx.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`);
  });
  return inv;
}

describe("R6-A5 selisih PPN setelah nota kredit", () => {
  it("selisih Rp1 → INFO pembulatan (#91): reconcile bersih, tanpa PERINGATAN tutup buku, laporan berlabel pembulatan", async () => {
    await lockedOpening();
    const inv = await settledWithResidual(1);
    setDay("2026-11-02");
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    expect(list.checks.find((x) => x.id === "accrual-vat-residual")).toMatchObject({ severity: "SOFT", ok: true });
    const br = await runAccrualStatement(fx.finance, "profit-bridge", { from: "2026-10-01", to: "2026-10-31", compare: "none" });
    expect(br.rows.find((r) => String(r.item).includes("selisih pembulatan PPN nota kredit"))).toMatchObject({ amount: 1 });
    expect(br.rows.some((r) => String(r.item).includes("di luar pembulatan"))).toBe(false);
    const rec = reconcile();
    expect(rec.code, rec.text).toBe(0);
    expect(rec.text).toMatch(/ℹ INFO \(keputusan #91\): 1 invoice lunas dengan selisih pembulatan PPN/);
    expect(rec.text).not.toMatch(/selisih di luar pembulatan/);
    expect(rec.text).toContain(`${inv.number}=1`);
  });

  it("selisih Rp2 → GALAT reconcile (kode keluar ≠ 0), PERINGATAN tutup buku wajib diakui, baris laporan tanpa label pembulatan", async () => {
    await lockedOpening();
    const inv = await settledWithResidual(2);
    setDay("2026-11-02");
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    const c5 = list.checks.find((x) => x.id === "accrual-vat-residual")!;
    expect([c5.severity, c5.ok]).toEqual(["SOFT", false]);
    expect(c5.detail).toContain(`${inv.number}: Rp 2`);
    const e = await err(closePeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(list.checks).filter((x) => x !== "accrual-vat-residual"), note: "tanpa akui selisih PPN" }));
    expect(e?.code).toBe("VALIDATION");
    const br = await runAccrualStatement(fx.finance, "profit-bridge", { from: "2026-10-01", to: "2026-10-31", compare: "none" });
    expect(br.rows.find((r) => String(r.item).includes("Selisih PPN di luar pembulatan"))).toMatchObject({ amount: 2 });
    expect(br.rows.some((r) => String(r.item).includes("selisih pembulatan PPN nota kredit"))).toBe(false);
    const rec = reconcile();
    expect(rec.code, rec.text).toBe(1);
    expect(rec.text).toMatch(/PPN: selisih di luar pembulatan setelah nota kredit/);
    expect(rec.text).toContain(inv.number!);
  });

  it("P6-2: selisih > Rp1 pada invoice yang punya pembayaran SEBELUM tanggal mulai buku akrual tetap GALAT (keterangan menyebut PPN pembayaran lama)", async () => {
    setDay("2026-09-05");
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: "2026-09-05", paymentTermDays: 60,
      lines: [{ productId: fx.productId, description: "Diklat berpajak", quantity: 1, unit: "Pax", unitPrice: 1_000_000, discount: 0, taxConfigId: fx.ppnId, programStart: "2026-09-06", programEnd: "2026-09-08" }],
    }))).id);
    setDay("2026-09-10");
    const p = await pay(inv.id, 555_000, "2026-09-10");
    setDay("2026-10-10");
    const total = Number((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).totalAmount);
    const d = await createCreditNote(fx.staff, { invoiceId: inv.id, creditNoteDate: "2026-10-10", amount: total - 555_000, reason: "Sisa tagihan dihapus (uji)", requestKey: randomUUID() });
    await submitCreditNote(fx.staff, d.id);
    await issueCreditNote(fx.finance, d.id);
    await prisma.$transaction(async (tx) => { // PPN pembayaran lama 2 rupiah lebih kecil dari seharusnya
      await tx.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`UPDATE payments SET "vatAmount" = "vatAmount" - 2 WHERE id = '${p.id}'`);
      await tx.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`);
    });
    const rec = reconcile();
    expect(rec.code, rec.text).toBe(1); // galat (bukan 2 = skrip gagal berjalan)
    expect(rec.text).toMatch(/PPN: selisih di luar pembulatan setelah nota kredit/);
    expect(rec.text).toContain(`${inv.number}: pajak − Σ PPN pembayaran − Σ PPN nota kredit = 2 (invoice punya pembayaran sebelum tanggal mulai buku akrual`);
    expect(rec.text).not.toMatch(/⚠ PERINGATAN: invoice lunas .*selisih PPN setelah nota kredit/);
  });
});
