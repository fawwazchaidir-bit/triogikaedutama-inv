import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pelanggaran I-7 tidak dapat dibuat dari data sah (mesin konsisten); disimulasikan dengan mengganti pemeriksanya saat `fail.i7` aktif.
const fail = vi.hoisted(() => ({ i7: false }));
vi.mock("@/lib/accounting/accrual/invariants", async (orig) => {
  const m = await orig<typeof import("@/lib/accounting/accrual/invariants")>();
  return { ...m, checkProfitBridge: (...a: Parameters<typeof m.checkProfitBridge>) => (fail.i7 ? [{ code: "I-7" as const, date: a[3], message: "jembatan laba uji: selisih tidak terjelaskan 1000" }] : m.checkProfitBridge(...a)) };
});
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
 * B-07 (keputusan #88): I-4, I-5, I-7 di daftar periksa tutup buku adalah PERINGATAN — tidak menghalangi, tetapi wajib diakui (dengan catatan) dan
 * tersimpan di foto akrual bulan itu.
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

async function close(month: number) {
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
  await close(9);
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

describe("B-07 I-7 sebagai PERINGATAN", () => {
  afterEach(() => { fail.i7 = false; });
  it("I-7 gagal → butir PERINGATAN; tutup buku tanpa pengakuan ditolak, dengan pengakuan berhasil & tersimpan di foto akrual", async () => {
    await lockedOpening();
    setDay("2026-11-02");
    fail.i7 = true;
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    const c7 = list.checks.find((x) => x.id === "accrual-i7-bridge")!;
    expect([c7.severity, c7.ok]).toEqual(["SOFT", false]);
    expect(c7.detail).toMatch(/^I-7: jembatan laba uji: selisih tidak terjelaskan 1000 — lihat laporan Rekonsiliasi Laba/);
    expect(list.closable).toBe(true); // PERINGATAN tidak menghalangi
    const withoutI7 = ackAll(list.checks).filter((x) => x !== "accrual-i7-bridge");
    const e = await err(closePeriod(fx.finance, { year: 2026, month: 10, acknowledge: withoutI7, note: "Tutup tanpa akui I-7" }));
    expect(e?.code).toBe("VALIDATION");
    expect(e?.message).toMatch(/Rekonsiliasi laba kas ↔ akrual bulan ini terjelaskan \(I-7\)/);
    await closePeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(list.checks), note: "I-7 diakui: ditinjau bersama akuntan" });
    const snap = await prisma.accountingPeriodAccrualSnapshot.findFirstOrThrow({ where: { year: 2026, month: 10, supersededAt: null } });
    expect((snap.acknowledged as { id: string }[]).map((a) => a.id)).toContain("accrual-i7-bridge");
  });
});
