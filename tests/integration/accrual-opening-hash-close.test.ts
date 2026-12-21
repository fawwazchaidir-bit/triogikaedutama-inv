import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { AppError } from "@/server/errors";
import { createDraft, issueInvoice, cancelInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { createEntryWithPrepaid } from "@/server/services/prepaid";
import { approveVendorBill, createVendor, createVendorBill } from "@/server/services/vendor-bills";
import { rescheduleInvoice } from "@/server/services/revenue-plans";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening, recomputeOpeningHash, verifyAccrualOpening } from "@/server/services/accrual-opening";
import { freezeAccrualPeriod, getAccrualFreezeChecklist } from "@/server/services/accrual-periods";
import { loadAccrualGl } from "@/server/services/accrual-ledger";

/**
 * B-08 (P1): tutup buku (dan aksi Bekukan) menghitung ULANG hash saldo awal akrual dan menjadikannya WAJIB — bukan hanya memeriksa kunci ada.
 *   • data normal sesudah S (pembayaran, pembatalan, ubah jadwal, tagihan) tidak pernah memicu blokir palsu; hash dari buku per akhir bulan = per S;
 *   • saldo awal yang berubah diam-diam (perusakan SQL di luar pagar) menghalangi tutup buku & bekukan dengan pesan yang dapat dibaca.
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
const hashCheck = (checks: { id: string; ok: boolean; severity: string; detail: string }[]) => checks.find((x) => x.id === "accrual-opening-hash");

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

describe("B-08 hash saldo awal dihitung ulang saat tutup buku", () => {
  it("data normal sesudah S (bayar, batal, ubah jadwal, tagihan) → butir WAJIB cocok tiap bulan; hash per akhir bulan = per S = tersimpan", async () => {
    const { a, b, later } = await lockedOpening();
    const stored = (await prisma.accrualOpening.findFirstOrThrow({ where: { reopenedAt: null } })).snapshotHash;
    setDay("2026-10-06");
    await pay(a.id, 3_000_000, "2026-10-06"); // pelunasan sesudah S
    await rescheduleInvoice(fx.finance, b.id, { reason: "Jadwal diundur peserta", lines: [{ itemId: (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: b.id } })).id, programStart: "2026-11-10", programEnd: "2026-12-05" }] });
    await cancelInvoice(fx.finance, later.id, { reason: "Peserta batal ikut" }); // invoice pra-S dibatalkan sesudah S
    const v = await createVendor(fx.finance, { name: "CV Mitra" });
    await approveVendorBill(fx.finance, (await createVendorBill(fx.staff, { vendorId: v.id, billNumber: "TG-10", billDate: "2026-10-06", description: "Honor", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 800_000 }], proofFileId: await proof(fx.staff) })).id);
    for (const d of ["2026-10-01", "2026-10-31", "2026-11-30"]) expect(recomputeOpeningHash(await loadAccrualGl(d)), d).toBe(stored);
    setDay("2026-11-02");
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    expect(hashCheck(list.checks)).toMatchObject({ ok: true, severity: "HARD", detail: expect.stringMatching(/^Dihitung ulang: cocok/) });
    // B-07 (keputusan #88): I-4, I-5, I-7 tampil sebagai PERINGATAN dan cocok pada data sah (R3c/pelunasan sesudah S, batal, ubah jadwal, tagihan)
    for (const id of ["accrual-i4-advances", "accrual-i5-deferred", "accrual-i7-bridge"]) expect(list.checks.find((x) => x.id === id), id).toMatchObject({ severity: "SOFT", ok: true });
    expect(list.checks.find((x) => x.id === "accrual-i7-bridge")!.detail).toMatch(/^Selisih laba .* terjelaskan seluruhnya; koreksi saldo awal 3-2100 /);
    await close(10);
    setDay("2026-12-02");
    await close(11);
    const snap = await prisma.accountingPeriodAccrualSnapshot.findFirstOrThrow({ where: { year: 2026, month: 11, supersededAt: null } });
    expect((snap.snapshot as { openingHash: string }).openingHash).toBe(stored);
    expect((await verifyAccrualOpening())?.ok).toBe(true);
  });

  it("saldo awal berubah diam-diam (perusakan SQL data pra-S) → tutup buku & bekukan ditolak dengan pesan B-08", async () => {
    const { a } = await lockedOpening();
    // Perusakan di luar pagar: periode program baris invoice pra-S (melewati S) diubah langsung → pendapatan ditangguhkan per S berubah
    // (trigger pengguna dimatikan sesaat dalam transaksi yang sama).
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE revenue_recognition_plans DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`UPDATE revenue_recognition_plans SET "programEnd" = DATE '2026-11-30' WHERE "invoiceItemId" IN (SELECT id FROM invoice_items WHERE "invoiceId" = '${a.id}')`);
      await tx.$executeRawUnsafe(`ALTER TABLE revenue_recognition_plans ENABLE TRIGGER USER`);
    });
    setDay("2026-11-02");
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    const hc = hashCheck(list.checks)!;
    expect([hc.ok, hc.severity]).toEqual([false, "HARD"]);
    expect(hc.detail).toMatch(/Saldo awal akrual per 1 Oktober 2026 berubah sejak dikunci \(hash [0-9a-f]{12}… ≠ [0-9a-f]{12}…\) — periksa audit log/);
    expect(list.closable).toBe(false);
    const e = await err(closePeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(list.checks), note: "Coba tutup" }));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.message).toMatch(/Saldo awal akrual masih sama dengan saat dikunci/);
    expect(await prisma.accountingPeriod.findFirst({ where: { year: 2026, month: 10, status: "CLOSED" } })).toBeNull();
    expect((await verifyAccrualOpening())?.ok).toBe(false);
  });

  it("hash tersimpan diubah (bukan datanya) → bekukan juga ditolak; daftar periksa Bekukan menampilkan butir yang sama", async () => {
    await lockedOpening();
    setDay("2026-11-02");
    await close(10); // kas & akrual Oktober beku normal
    // Simulasikan buku kas Oktober tertutup sebelum WP-10 (foto akrual dihapus), lalu rusak hash tersimpan kunci saldo awal.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE accounting_period_accrual_snapshots DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`DELETE FROM accounting_period_accrual_snapshots WHERE year = 2026 AND month = 10`);
      await tx.$executeRawUnsafe(`ALTER TABLE accounting_period_accrual_snapshots ENABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`ALTER TABLE accrual_openings DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`UPDATE accrual_openings SET "snapshotHash" = repeat('a', 64) WHERE "reopenedAt" IS NULL`);
      await tx.$executeRawUnsafe(`ALTER TABLE accrual_openings ENABLE TRIGGER USER`);
    });
    const fl = await getAccrualFreezeChecklist(fx.finance, { year: 2026, month: 10 });
    expect(hashCheck(fl.checks)).toMatchObject({ ok: false, severity: "HARD" });
    expect(fl.freezable).toBe(false);
    const e = await err(freezeAccrualPeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(fl.checks), reason: "Bekukan Oktober" }));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.message).toMatch(/Saldo awal akrual masih sama dengan saat dikunci/);
  });
});
