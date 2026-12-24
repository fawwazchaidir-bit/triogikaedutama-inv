import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

/**
 * Sela uji: `afterPrecheck` dijalankan di dalam transaksi pemrosesan web SETELAH pra-cek lolos (buku masih terbuka) dan SEBELUM invoice dibuat/dikunci
 * (titik `peekNextInvoiceNumber`) — tempat tutup buku sungguhan (`closePeriod`) dapat berlomba dengan pemrosesan.
 * Penyesuaian R7-B1 (penggabungan dengan main, R6-B4/A-11): `lockInvoice` kini mengambil kunci bersama 'books_lock' LEBIH DULU daripada baris invoice, jadi
 * sejak transaksi web memegang kunci invoice (penerbitan) tutup buku (kunci eksklusif) menunggu transaksi itu selesai. Sela lama (sebelum nomor dialokasikan,
 * sesudah kunci invoice) menjalankan `closePeriod` DI DALAM transaksi web yang sedang memegang kunci bersama itu = menunggu dirinya sendiri (test habis waktu).
 * Sela dipindah ke sebelum kunci invoice: tutup buku yang menang di sela ini ditolak pemeriksaan buku saat penerbitan → 409 BOOKS_CLOSED, rollback total.
 */
const hooks = vi.hoisted(() => ({ afterPrecheck: null as null | (() => Promise<void>) }));
vi.mock("@/server/services/numbering", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/server/services/numbering")>();
  return {
    ...m,
    peekNextInvoiceNumber: async (...a: Parameters<typeof m.peekNextInvoiceNumber>) => {
      const h = hooks.afterPrecheck;
      hooks.afterPrecheck = null;
      await h?.();
      return m.peekNextInvoiceNumber(...a);
    },
  };
});

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { extIdOf, makeCallers, orderOf, payload } from "../helpers/participant-payload";
import { setAccrualStart } from "../helpers/accrual-era";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { closePeriod, getPeriodChecklist, reopenPeriod } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening } from "@/server/services/accrual-opening";
import { freezeAccrualPeriod, verifyAccrualSnapshots } from "@/server/services/accrual-periods";
import { getAccrualLockedThrough } from "@/server/services/accrual-period-lock";
import { getBooksLock } from "@/server/services/books-lock";
import { reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { checkRunningAccrualBook } from "@/server/services/accrual-integrity";
import { translateKnownError } from "@/server/services/participant-payments";
import { AppError } from "@/server/errors";

/**
 * TUTUP BUKU AKRUAL vs PEMBAYARAN WEB (kontrak v1.1 §6 langkah 8 dan "Penerjemahan galat trigger akrual"). Pola `accrual-period-round1.test.ts`: jam `Date`
 * dibekukan (8 Des 2026), S sintetis = 1 Okt 2026, saldo awal akrual dikunci lalu Oktober ditutup (kas + akrual); pembayaran web bertanggal 10 Nov 2026.
 *  • BALAPAN: November ditutup (kas + akrual, tutup buku SUNGGUHAN) tepat di sela pemrosesan → 409 BOOKS_CLOSED (bukan 500), rollback total, kotak masuk;
 *    setelah dibuka kembali, Proses ulang berhasil dan buku akrual bersih.
 *  • Pesan trigger NYATA dari database (buku akrual beku, saldo awal terkunci) diterjemahkan ke BOOKS_CLOSED.
 *  • INVARIAN: kunci akrual ≤ kunci kas di setiap langkah tutup/buka.
 */
const S = "2026-10-01";
const PAID = "2026-11-10T14:03:22+07:00";
let fx: Fixtures;
let creds: MachineCreds & { id: string; systemUserId: string | null };
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const { post } = makeCallers(() => creds);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const ackAll = (checks: { id: string; ok: boolean; severity: string }[]) => checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id);

async function close(month: number, note = `Tutup bulan ${month} (uji balapan)`) {
  const list = await getPeriodChecklist(fx.finance, { year: 2026, month });
  const hard = list.checks.filter((x) => x.severity === "HARD" && !x.ok);
  expect(hard, JSON.stringify(hard)).toEqual([]);
  return closePeriod(fx.finance, { year: 2026, month, acknowledge: ackAll(list.checks), note });
}
async function lockOpening() {
  const w = await getAccrualOpeningWizard(fx.finance);
  await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual Oktober sesuai G0", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });
}
const counts = async () => ({
  customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }),
  products: await prisma.product.count({ where: { code: { startsWith: "WEB-" } } }),
  invoices: await prisma.invoice.count(),
  payments: await prisma.payment.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
/** Kunci akrual TIDAK PERNAH melewati kunci kas (foto akrual hanya untuk bulan yang kasnya ditutup; buka kembali kas menonaktifkan foto). */
async function expectAccrualLockWithinCashLock() {
  const accrual = await getAccrualLockedThrough();
  const cash = await getBooksLock();
  if (accrual !== null) expect(cash, `kunci kas harus ada bila kunci akrual ${accrual}`).not.toBeNull();
  if (accrual !== null && cash !== null) expect(accrual <= cash, `akrual ${accrual} ≤ kas ${cash}`).toBe(true);
  return { accrual, cash };
}
const ids = {} as { sept: string; octItem: string };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-12-08");
  await resetDb();
  hooks.afterPrecheck = null;
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await setAccrualStart(S);
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date("2026-09-01T00:00:00.000Z") },
  });
  await markClearing(fx.admin, acct.id);
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acct.id, goLiveDate: "2026-10-15",
  });
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: (await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } })).systemUserId };
  // invoice manual era kas (Sept, tanpa periode) dan invoice akrual (Okt, berperiode) sebagai bahan uji pagar; keduanya terbit SEBELUM bulannya ditutup
  // `programStart/End: null` eksplisit: invoice < S tanpa periode (era kas) — tanpa ini helper mode konfigurasi produksi (TEST_ACCRUAL_START=2026-01-01 < 10 Sep) mengisinya
  // dan rencana seq 1 sudah ada, padahal test pagar di bawah menyisipkan seq 1 sendiri (pola yang sama dengan p2-c02-c04-db-guards).
  const sept = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2026-09-10", paymentTermDays: 30,
    lines: [{ productId: fx.productId, description: "Biaya Diklat & Uji Kompetensi\nBidang Food Production\n(Skema Demi Chef)", quantity: 7, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: null, programStart: null, programEnd: null }],
  }))).id);
  ids.sept = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: sept.id } })).id;
  const oct = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2026-10-05", paymentTermDays: 30,
    lines: [{ productId: fx.productId, description: "Diklat Oktober", quantity: 1, unit: "Pax", unitPrice: 3_000_000, discount: 0, taxConfigId: null, programStart: "2026-10-16", programEnd: "2026-11-14" }],
  }))).id);
  ids.octItem = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: oct.id } })).id;
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

/** September ditutup (kas), saldo awal akrual dikunci, Oktober ditutup (kas + akrual): kunci kas = kunci akrual = 31 Okt. */
async function closeThroughOctober() {
  await close(9);
  await lockOpening();
  await close(10);
  expect(await expectAccrualLockWithinCashLock()).toEqual({ accrual: "2026-10-31", cash: "2026-10-31" });
}

describe("balapan tutup buku (kas + akrual SUNGGUHAN) di sela pemrosesan pembayaran web", () => {
  it("November ditutup tepat sesudah pra-cek lolos → 409 BOOKS_CLOSED (bukan 500), rollback total, masuk kotak; dibuka kembali + Proses ulang berhasil", async () => {
    await closeThroughOctober();
    const p = payload({ registration: { registeredAt: "2026-11-10T13:58:41+07:00" }, payment: { paidAt: PAID } });
    expect(p).toBeTruthy();
    hooks.afterPrecheck = async () => { await close(11, "November ditutup di sela pemrosesan web"); };
    const before = await counts();
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "BOOKS_CLOSED" });
    // R7-B1: penolakan kini datang dari pemeriksaan buku layanan penerbitan (tanggal dalam kata-kata), bukan dari trigger (tanggal ISO) — kode dan alasan sama.
    expect(r.body.error?.message).toMatch(/^Buku sudah ditutup sampai 30 November 2026/);
    expect(await counts()).toEqual(before); // tak ada pelanggan, produk, invoice, pembayaran, ataupun nomor terpakai
    expect(await expectAccrualLockWithinCashLock()).toEqual({ accrual: "2026-11-30", cash: "2026-11-30" });
    const [ev] = await prisma.integrationEvent.findMany({ where: { externalId: extIdOf(p) } });
    expect(ev).toMatchObject({ status: "OPEN", reason: "BOOKS_CLOSED", attempts: 1 });

    // Finance membuka kembali November (foto akrual November dibatalkan otomatis) lalu Proses ulang
    await reopenPeriod(fx.finance, { year: 2026, month: 11, reason: "Pembayaran web tertahan di kotak pengecualian" });
    expect(await expectAccrualLockWithinCashLock()).toEqual({ accrual: "2026-10-31", cash: "2026-10-31" });
    const out = await reprocessIntegrationException(fx.finance, ev!.id, {});
    expect(out).toMatchObject({ alreadyRecorded: false });
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderOf(p) } } });
    expect(inv).toMatchObject({ status: "ISSUED", paidAmount: 1_000_000n });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev!.id } })).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED" });
    const c = await checkRunningAccrualBook("2026-12-08");
    expect(c).not.toBeNull();
    expect(c!.errors).toEqual([]);
    expect(c!.diagnostics).toEqual([]);
  });

  it("pembayaran web bertanggal di bulan yang SUDAH beku (pra-cek) → BOOKS_CLOSED lebih dulu; bulan terbuka sesudahnya diterima", async () => {
    await closeThroughOctober();
    const closed = payload({ payment: { paidAt: "2026-10-20T14:00:00+07:00" } });
    const r = await post(closed);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ reason: "BOOKS_CLOSED" });
    expect(r.body.error?.message).toMatch(/Buku sudah ditutup sampai 2026-10-31/);
    expect((await post(payload({ payment: { paidAt: PAID } }))).status).toBe(201);
  });
});

describe("pesan trigger NYATA dari database diterjemahkan (bukan sekadar string salinan)", () => {
  it("buku akrual beku: sisip rencana pengakuan berlaku pada tanggal ≤ kunci akrual → pesan 'Buku akrual sudah ditutup sampai …' → 409 BOOKS_CLOSED", async () => {
    await closeThroughOctober();
    const e = await prisma.revenueRecognitionPlan.create({
      data: { invoiceItemId: ids.octItem, seq: 2, recognition: "PROGRAM", programStart: new Date("2026-10-16T00:00:00Z"), programEnd: new Date("2026-11-14T00:00:00Z"), effectiveFrom: new Date("2026-10-20T00:00:00Z"), reason: "uji pagar akrual", createdById: fx.finance.userId },
    }).then(() => null, (x: unknown) => x);
    expect(e).not.toBeNull();
    expect(String((e as Error).message)).toMatch(/Buku akrual sudah ditutup sampai 2026-10-31: jadwal pengakuan pendapatan yang berlaku bertanggal 2026-10-20 ditolak \(angka periode akrual itu sudah dibekukan\)/);
    const t = translateKnownError(e);
    expect(t).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "BOOKS_CLOSED" } });
    expect(t!.message).toMatch(/^Buku akrual sudah ditutup sampai 2026-10-31:/);
  });

  it("saldo awal akrual terkunci: sisip rencana seq 1 untuk invoice < S berlaku sebelum S → pesan 'Saldo awal akrual sudah dikunci …' → 409 BOOKS_CLOSED", async () => {
    await closeThroughOctober();
    const e = await prisma.revenueRecognitionPlan.create({
      data: { invoiceItemId: ids.sept, seq: 1, recognition: "PROGRAM", programStart: new Date("2026-10-05T00:00:00Z"), programEnd: new Date("2026-10-20T00:00:00Z"), effectiveFrom: new Date("2026-09-10T00:00:00Z"), createdById: fx.finance.userId },
    }).then(() => null, (x: unknown) => x);
    expect(e).not.toBeNull();
    expect(e).toBeInstanceOf(Error);
    expect(String((e as Error).message)).toMatch(/Saldo awal akrual sudah dikunci: periode program invoice sebelum 2026-10-01 tidak dapat diubah \(buka kunci saldo awal akrual dulu\)/);
    expect(translateKnownError(e)).toMatchObject({ code: "CONFLICT", extra: { reason: "BOOKS_CLOSED" } });
    expect(e instanceof Prisma.PrismaClientKnownRequestError || e instanceof Prisma.PrismaClientUnknownRequestError).toBe(true);
  });
});

describe("invarian: kunci akrual selalu ≤ kunci kas", () => {
  it("di setiap langkah tutup / bekukan / buka kembali; foto akrual hanya untuk bulan yang kasnya ditutup", async () => {
    expect(await expectAccrualLockWithinCashLock()).toEqual({ accrual: null, cash: null });
    await close(9);
    expect(await expectAccrualLockWithinCashLock()).toEqual({ accrual: null, cash: "2026-09-30" }); // kas lebih dulu; akrual belum (saldo awal belum dikunci)
    await lockOpening();
    await close(10);
    expect(await expectAccrualLockWithinCashLock()).toEqual({ accrual: "2026-10-31", cash: "2026-10-31" });
    // November: kas BELUM ditutup → buku akrualnya tidak dapat dibekukan terpisah
    const refused = await err(freezeAccrualPeriod(fx.finance, { year: 2026, month: 11, acknowledge: [], reason: "Bekukan akrual November tanpa kas" }));
    expect(refused?.code).toBeTruthy();
    expect(await expectAccrualLockWithinCashLock()).toEqual({ accrual: "2026-10-31", cash: "2026-10-31" });
    await close(11);
    expect(await expectAccrualLockWithinCashLock()).toEqual({ accrual: "2026-11-30", cash: "2026-11-30" });
    // buka kembali kas November → foto akrual November tidak berlaku; kunci akrual turun bersama kunci kas
    await reopenPeriod(fx.finance, { year: 2026, month: 11, reason: "Koreksi sebelum laporan" });
    expect(await expectAccrualLockWithinCashLock()).toEqual({ accrual: "2026-10-31", cash: "2026-10-31" });
    await reopenPeriod(fx.finance, { year: 2026, month: 10, reason: "Koreksi Oktober" });
    const after = await expectAccrualLockWithinCashLock();
    expect(after.cash).toBe("2026-09-30");
    expect(after.accrual).toBeNull();
    expect(await verifyAccrualSnapshots()).toBeNull(); // tak ada foto akrual aktif tersisa
  });
});
