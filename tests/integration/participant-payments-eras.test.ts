import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";

/**
 * Sela uji (sama dengan participant-payments.test.ts) untuk kegagalan DI TENGAH transaksi, ditambah dua sela untuk era akrual:
 *  • `skipPayable`: melewati pra-cek "sisa setelah nota kredit" di jalur web agar trigger `payments_credit_notes` (pagar terakhir) yang menolak saat COMMIT.
 */
const hooks = vi.hoisted(() => ({
  afterDraft: null as null | (() => Promise<void>),
  draftFailure: null as null | Error,
  skipPayable: false,
}));
vi.mock("@/server/services/invoices", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/server/services/invoices")>();
  return {
    ...m,
    createDraftTx: async (...a: Parameters<typeof m.createDraftTx>) => {
      if (hooks.draftFailure) throw hooks.draftFailure;
      const r = await m.createDraftTx(...a);
      await hooks.afterDraft?.();
      return r;
    },
  };
});
vi.mock("@/server/services/payments", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/server/services/payments")>();
  return {
    ...m,
    assertPayableAfterCredit: (...a: Parameters<typeof m.assertPayableAfterCredit>) =>
      hooks.skipPayable ? Promise.resolve({ balance: Number(a[1].balanceAmount), credited: 0, payable: Number.MAX_SAFE_INTEGER }) : m.assertPayableAfterCredit(...a),
  };
});

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { lockBooksThrough } from "../helpers/lock";
import type { MachineCreds } from "../helpers/machine";
import {
  CROSS_END, CROSS_MONTH_END, CROSS_START, D, GO_LIVE, OPENING, PROG_BEFORE_END, PROG_END, PROG_MONTH_END, PROG_START, TODAY, addDays, extIdOf, makeCallers, merge, next, orderOf, payloadAhead as payload, type Json,
} from "../helpers/participant-payload";
import { ERAS, setAccrualStart } from "../helpers/accrual-era";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { updateProduct } from "@/server/services/products";
import { recordPayment, refundPayment } from "@/server/services/payments";
import { cancelInvoice } from "@/server/services/invoices";
import { getAccrualStartDate } from "@/server/services/accrual-settings";
import { cancelCreditNote, createCreditNote, issueCreditNote } from "@/server/services/credit-notes";
import { reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { getAccrualOpeningWizard } from "@/server/services/accrual-opening";
import { loadAccrualGl, type AccrualGl } from "@/server/services/accrual-ledger";
import { checkRunningAccrualBook } from "@/server/services/accrual-integrity";
import { translateKnownError } from "@/server/services/participant-payments";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import { naturalBalance } from "@/lib/accounting/ledger";
import { AppError } from "@/server/errors";

/**
 * TAHAP FA1 — integrasi web utama di DUA ERA pembukuan (kontrak v1.1; keputusan CEO #115, #116, #107).
 *  • `describe.each(ERAS)`: inti alur (DP, penuh, dedupe, kiriman ulang, BOOKS_CLOSED, buka ulang + Proses ulang, status, PDF) pada era kas (S kosong dan S = besok)
 *    DAN era akrual (S = D(45)) dengan hasil IDENTIK kecuali kolom periode/rencana pengakuan.
 *  • matriks tabel keputusan periode program (§6) baris demi baris; PRICE_MISMATCH tidak pernah muncul untuk galat periode; produk WEB-<id> tetap tersimpan;
 *  • oracle buku akrual (`checkRunningAccrualBook`, `checkAccrualInvariants`) + HITUNG TANGAN (keputusan #70/#71);
 *  • nota kredit (SETTLED_BY_CREDIT_NOTE / OVERPAYMENT atas sisa setelah nota kredit, DTO credited/payable/settledByCreditNote, refunded), terjemahan trigger;
 *  • butir tutup periode (WI-9; WAJIB menurut #123, R7-E3 — dahulu PERINGATAN).
 * Era disetel lewat UPDATE company_settings (tanpa memutar jam sistem); semua tanggal RELATIF terhadap hari ini kecuali jadwal program (Feb–Mar 2027, seperti kontrak).
 */
const S_AKRUAL = D(45);
let fx: Fixtures;
let midtransAcct: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post, getStatus, getPdf } = makeCallers(() => creds);

type Obj = Record<string, unknown>;
interface InvoiceData { id: string; number: string | null; status: string; documentType: string; paymentStatus: string; issuedAt: string; dueDate: string; total: number; paid: number; balance: number; credited: number; payable: number; settledByCreditNote: boolean }
interface ResultData { invoice: InvoiceData; payment: { id: string; externalId: string; amount: number; paidAt: string }; customer: { id: string; name: string; email: string | null }; created: { invoice: boolean; payment: boolean; customer: boolean; product: boolean } }
const dataOf = (r: { body: { data?: unknown } }) => r.body.data as ResultData;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;

const counts = async () => ({
  customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }),
  products: await prisma.product.count({ where: { code: { startsWith: "WEB-" } } }),
  invoices: await prisma.invoice.count(),
  items: await prisma.invoiceItem.count(),
  payments: await prisma.payment.count(),
  plans: await prisma.revenueRecognitionPlan.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
const eventsOf = (extId: string) => prisma.integrationEvent.findMany({ where: { externalId: extId } });
const audit = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const orderRow = (orderId: string) =>
  prisma.invoice.findUniqueOrThrow({
    where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderId } },
    include: { items: { orderBy: { lineNo: "asc" }, include: { recognitionPlans: { orderBy: { seq: "asc" } } } }, payments: { orderBy: { createdAt: "asc" } } },
  });
/** Periode/pengakuan baris pertama + rencana pengakuannya (satu-satunya kolom yang boleh berbeda antar era). */
async function periodOf(orderId: string) {
  const it = (await orderRow(orderId)).items[0]!;
  return {
    programStart: it.programStart ? isoDay(it.programStart) : null, programEnd: it.programEnd ? isoDay(it.programEnd) : null, recognition: it.recognition,
    plans: it.recognitionPlans.map((p) => ({ seq: p.seq, recognition: p.recognition, programStart: p.programStart ? isoDay(p.programStart) : null, programEnd: p.programEnd ? isoDay(p.programEnd) : null, effectiveFrom: isoDay(p.effectiveFrom) })),
  };
}
const recordedAudit = async () => (await audit("integration.participant-payment.recorded")).map((a) => a.after as Obj);

async function setupWorld(): Promise<void> {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  midtransAcct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, midtransAcct);
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: midtransAcct, goLiveDate: GO_LIVE,
  });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
  hooks.afterDraft = null; hooks.draftFailure = null; hooks.skipPayable = false;
}
afterEach(() => { vi.restoreAllMocks(); });

/** Jadwal program pada payload (undefined = tidak dikirim sama sekali). */
const sched = (start: string | null | undefined, end: string | null | undefined, over: Json = {}, orderId?: string): Json =>
  payload(merge({ registration: { program: { scheduleStart: start, scheduleEnd: end } } }, over), orderId);

/** Tandai produk WEB-17 "diakui saat terbit" seperti yang dilakukan Finance Manager (keputusan akuntansi, izin revenue:reschedule). */
async function markAtIssue(code = "WEB-17"): Promise<void> {
  const p = await prisma.product.findUniqueOrThrow({ where: { code } });
  await updateProduct(fx.finance, p.id, {
    code: p.code, name: p.name, category: p.category, descriptionTemplate: p.descriptionTemplate, unit: p.unit, defaultPrice: Number(p.defaultPrice),
    taxConfigId: null, isActive: p.isActive, revenueRecognition: "AT_ISSUE",
  });
}

// ───────────────────────────── oracle buku akrual ─────────────────────────────

/** Buku akrual berjalan bersih: tanpa galat invarian I-1…I-6, tanpa diagnostik ERROR, tanpa kebocoran R10a. */
async function expectAccrualBookClean() {
  const c = await checkRunningAccrualBook();
  expect(c, "buku akrual aktif (S ≤ hari ini)").not.toBeNull();
  expect(c!.errors).toEqual([]);
  expect(c!.diagnostics).toEqual([]);
  expect(c!.r10aLeaks).toEqual([]);
}
const codeOf = (gl: AccrualGl, id: string) => gl.coa.find((a) => a.id === id)!.code;
/** Saldo normal akun `code` sampai tanggal `d` (inklusif) dari buku besar akrual. */
function bal(gl: AccrualGl, code: string, d: string): number {
  const a = gl.coa.find((x) => x.code === code)!;
  let dr = 0, cr = 0;
  for (const l of gl.lines) if (l.accountId === a.id && l.date <= d) { dr += l.debit; cr += l.credit; }
  return naturalBalance(a.type, dr, cr);
}
/** Mutasi (kode → debit − kredit) sebuah sumber pada tanggal tertentu. */
function movement(gl: AccrualGl, source: string, date: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of gl.result.lines) {
    if (l.source !== source || l.date !== date) continue;
    out[codeOf(gl, l.accountId)] = (out[codeOf(gl, l.accountId)] ?? 0) + l.debit - l.credit;
  }
  return out;
}
const FAR = addDays(TODAY, 400);

// ═══════════════════════════ INTI ALUR DI DUA ERA ═══════════════════════════

describe.each(ERAS)("inti alur identik di $name", (era) => {
  const mapped = era.start !== null;
  beforeEach(async () => {
    await setupWorld();
    await setAccrualStart(era.start);
    // era benar-benar menyala: tanpa ini, tes "dua era" bisa lulus diam-diam di era yang sama (UPDATE tak berlaku)
    expect(await getAccrualStartDate(), `accrualStartDate harus ${era.start}`).toBe(era.start);
    expect(await prisma.revenueRecognitionPlan.count()).toBe(0);
  });

  it("DP: 201 dengan DTO yang SAMA di semua era; hanya kolom periode/rencana (dan audit programPeriod) yang berbeda menurut era", async () => {
    const p = payload();
    const r = await post(p, { idem: `wp:${extIdOf(p)}` });
    expect(r.status).toBe(201);
    const d = dataOf(r);
    expect(d.invoice).toMatchObject({
      status: "ISSUED", number: "00434", documentType: "INVOICE", paymentStatus: "PARTIAL", issuedAt: D(2), dueDate: addDays(D(2), 4), total: 3_250_000, paid: 1_000_000, balance: 2_250_000,
      credited: 0, payable: 2_250_000, settledByCreditNote: false,
    });
    expect(d.created).toEqual({ invoice: true, payment: true, customer: true, product: true });
    expect(d.payment).toMatchObject({ externalId: extIdOf(p), amount: 1_000_000, paidAt: `${D(2)}T14:03:22+07:00` });
    // satu-satunya selisih antar era: periode baris & rencana pengakuan
    expect(await periodOf(orderOf(p))).toEqual(mapped
      ? { programStart: PROG_START, programEnd: PROG_END, recognition: "PROGRAM", plans: [{ seq: 1, recognition: "PROGRAM", programStart: PROG_START, programEnd: PROG_END, effectiveFrom: D(2) }] }
      : { programStart: null, programEnd: null, recognition: "PROGRAM", plans: [] });
    expect((await recordedAudit())[0]).toMatchObject({ orderId: orderOf(p), invoiceId: d.invoice.id, programPeriod: mapped ? "web" : "none" });
    // buku kas tidak berubah oleh era: Dr akun penerima / Cr 4-1100 sebesar nominal
    const tb = await getTrialBalance(fx.finance, { to: TODAY });
    expect(tb.rows.find((x) => x.code === "1-1210")).toMatchObject({ debit: 1_000_000 });
    expect(tb.rows.find((x) => x.code === "4-1100")).toMatchObject({ credit: 1_000_000 });
  });

  it("penuh: KWITANSI lunas, payable 0, settledByCreditNote false; DP kedua memakai invoice yang sama; jadwal event kedua yang BERBEDA ditolak REGISTRATION_MISMATCH (R7-C7(c)) tanpa mengubah invoice, jadwal yang sama diterima", async () => {
    const full = payload({ payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } });
    const r = await post(full);
    expect(r.status).toBe(201);
    expect(dataOf(r).invoice).toMatchObject({ documentType: "KWITANSI", paymentStatus: "PAID", paid: 3_250_000, balance: 0, credited: 0, payable: 0, settledByCreditNote: false });

    const p = payload();
    const first = dataOf(await post(p));
    // [R7-C7(c)] event berikutnya membawa jadwal LAIN (bahkan rusak): TIDAK dievaluasi sebagai periode (bukan PROGRAM_PERIOD_*) dan tidak mengubah invoice — kini ditolak
    // sebagai REGISTRATION_MISMATCH (dulu diabaikan diam-diam); invoice dan pembayaran tidak berubah.
    const before = await periodOf(orderOf(p));
    const diff = next(p, { registration: { program: { scheduleStart: "2027-05-30", scheduleEnd: "2027-05-01" } }, payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    const rejected = await post(diff);
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(422);
    expect(rejected.body.error).toMatchObject({ reason: "REGISTRATION_MISMATCH", differences: ["program.scheduleStart", "program.scheduleEnd"] });
    expect(await periodOf(orderOf(p))).toEqual(before);
    expect((await dataOf(await post(p, { idem: `wp:${extIdOf(p)}:r2` })).invoice).paid, "pembayaran ditolak tidak mengubah ledger").toBe(1_000_000);
    // jadwal yang sama → diterima
    const second = next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    const r2 = await post(second);
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(dataOf(r2).invoice).toMatchObject({ id: first.invoice.id, paid: 1_500_000, balance: 1_750_000, payable: 1_750_000 });
    expect(dataOf(r2).created).toEqual({ invoice: false, payment: true, customer: false, product: false });
    expect(await periodOf(orderOf(p))).toEqual(before);
    expect((await recordedAudit()).at(-1)).toMatchObject({ programPeriod: mapped ? "web" : "none" }); // sumber dibaca dari baris tersimpan
  });

  it("dedupe: kunci SAMA → jawaban tersimpan (201 + Idempotent-Replay); kunci BARU + externalId sama → 200 created semua false; tanpa baris ganda", async () => {
    const p = payload();
    const a = await post(p, { idem: `wp:${extIdOf(p)}` });
    expect(a.status).toBe(201);
    const replay = await post(p, { idem: `wp:${extIdOf(p)}` });
    expect(replay.status).toBe(201);
    expect(replay.res.headers.get("idempotent-replay")).toBe("true");
    expect(replay.body).toEqual(a.body);
    const before = await counts();
    const again = await post(p, { idem: `wp:${extIdOf(p)}:r2` });
    expect(again.status).toBe(200);
    expect(dataOf(again).created).toEqual({ invoice: false, payment: false, customer: false, product: false });
    expect(dataOf(again).invoice).toEqual(dataOf(a).invoice);
    expect(await counts()).toEqual(before);
  });

  it("BOOKS_CLOSED lalu buka ulang + Proses ulang: ditolak tanpa sisa, masuk kotak; setelah dibuka, Proses ulang mencatat dan menutup pengecualian; hasil sama di semua era", async () => {
    const p = payload();
    await lockBooksThrough(D(2));
    const before = await counts();
    const r = await post(p);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "BOOKS_CLOSED" });
    expect(await counts()).toEqual(before);
    const [ev] = await eventsOf(extIdOf(p));
    expect(ev).toMatchObject({ status: "OPEN", reason: "BOOKS_CLOSED", attempts: 1 });

    await lockBooksThrough(null);
    const out = await reprocessIntegrationException(fx.finance, ev!.id, {});
    expect(out).toMatchObject({ invoiceNumber: "00434", alreadyRecorded: false });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev!.id } })).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: fx.finance.userId });
    const inv = await orderRow(orderOf(p));
    expect(inv).toMatchObject({ status: "ISSUED", totalAmount: 3_250_000n, paidAmount: 1_000_000n, balanceAmount: 2_250_000n });
    expect((await periodOf(orderOf(p))).plans).toHaveLength(mapped ? 1 : 0);
  });

  it("GET status mengikuti DTO POST (dengan bidang kredit-sadar dan refunded 0) dan GET PDF: INVOICE untuk DP dengan paidAsOf dari ledger", async () => {
    const p = payload();
    const created = dataOf(await post(p));
    const s = await getStatus(orderOf(p));
    expect(s.status).toBe(200);
    const sd = s.body.data as { invoice: InvoiceData; payments: Obj[] };
    expect(sd.invoice).toEqual(created.invoice);
    expect(sd.payments).toEqual([{ id: created.payment.id, externalId: extIdOf(p), amount: 1_000_000, paymentDate: D(2), paidAt: `${D(2)}T14:03:22+07:00`, reversed: false, refunded: 0 }]);
    const pdf = await getPdf(orderOf(p));
    expect(pdf.status).toBe(200);
    const pd = pdf.body.data as { filename: string; documentType: string; paymentStatus: string; paidAsOf: number; sha256: string; contentBase64: string };
    expect(pd).toMatchObject({ filename: "Invoice_00434_Budi_Santoso.pdf", documentType: "INVOICE", paymentStatus: "PARTIAL", paidAsOf: 1_000_000 });
    const buf = Buffer.from(pd.contentBase64, "base64");
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pd.sha256).toBe(createHash("sha256").update(buf).digest("hex"));
  });

  it("oracle buku akrual: era akrual → bersih (I-1…I-6, tanpa diagnostik ERROR); era kas → buku akrual belum berjalan (null), buku kas tetap seimbang", async () => {
    await post(payload());
    await post(payload({ registration: { participant: { email: "siti@example.com", name: "Siti" }, program: { id: 18, title: "Kelas Lain" } }, payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } }));
    if (era.accrual) await expectAccrualBookClean();
    else expect(await checkRunningAccrualBook()).toBeNull();
    const tb = await getTrialBalance(fx.finance, { to: TODAY });
    expect(tb.totalDebit).toBe(tb.totalCredit);
  });
});

// ═══════════════════════════ MATRIKS PERIODE PROGRAM (tabel keputusan §6) ═══════════════════════════

describe("matriks periode program — era akrual (S = D(45)), baris demi baris", () => {
  beforeEach(async () => { await setupWorld(); await setAccrualStart(S_AKRUAL); });

  /** Kirim `p`, harapkan penolakan periode: reason benar, tidak pernah PRICE_MISMATCH, rollback total kecuali produk WEB-<id>, masuk kotak OPEN. */
  async function expectPeriodRejected(p: Json, reason: "PROGRAM_PERIOD_REQUIRED" | "PROGRAM_PERIOD_INVALID", field: string) {
    const before = await counts();
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ code: "VALIDATION", reason });
    expect(r.body.error?.reason).not.toBe("PRICE_MISMATCH");
    expect(Object.keys(r.body.error?.fieldErrors ?? {})).toEqual([field]);
    expect(await counts()).toEqual({ ...before, products: 1 }); // produk WEB-<id> TETAP tersimpan; tak ada pelanggan, invoice, pembayaran, rencana, nomor
    const ev = await eventsOf(extIdOf(p));
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ status: "OPEN", reason, attempts: 1, orderId: orderOf(p) });
    expect(((await prisma.auditLog.findMany({ where: { action: "integration.participant-payment.rejected" }, orderBy: { createdAt: "desc" }, take: 1 }))[0]!.after as Obj).reason).toBe(reason);
    return r;
  }

  it("jadwal sah (tgl 15–19, bulan ke-2 di depan) → dipetakan ke baris, rencana seq 1, audit programPeriod web", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    expect(await periodOf(orderOf(p))).toEqual({
      programStart: PROG_START, programEnd: PROG_END, recognition: "PROGRAM",
      plans: [{ seq: 1, recognition: "PROGRAM", programStart: PROG_START, programEnd: PROG_END, effectiveFrom: D(2) }],
    });
    expect((await recordedAudit())[0]).toMatchObject({ programPeriod: "web" });
    await expectAccrualBookClean();
  });

  it("tanpa jadwal + produk PROGRAM → 422 PROGRAM_PERIOD_REQUIRED (fieldErrors scheduleStart), masuk kotak, produk WEB-17 tetap tersimpan (audit product.create atas nama pengguna sistem), tidak menimpa apa pun", async () => {
    const p = sched(undefined, undefined);
    const r = await expectPeriodRejected(p, "PROGRAM_PERIOD_REQUIRED", "registration.program.scheduleStart");
    expect(r.body.error?.message).toMatch(/wajib berperiode pelaksanaan program/);
    const prod = await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } });
    expect(prod).toMatchObject({ revenueRecognition: "PROGRAM", defaultPrice: 3_500_000n, name: "Training of Trainers BNSP", isActive: true });
    const created = await audit("product.create");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ entityId: prod.id, actorId: creds.systemUserId });
  });

  it("satu sisi (hanya mulai / hanya selesai) → REQUIRED (bukan 'sehari'); kosong keduanya (null eksplisit) → REQUIRED", async () => {
    await expectPeriodRejected(sched(PROG_START, undefined), "PROGRAM_PERIOD_REQUIRED", "registration.program.scheduleStart");
    await expectPeriodRejected(sched(undefined, PROG_END), "PROGRAM_PERIOD_REQUIRED", "registration.program.scheduleStart");
    await expectPeriodRejected(sched(null, null), "PROGRAM_PERIOD_REQUIRED", "registration.program.scheduleStart");
  });

  it("terbalik (selesai < mulai) → PROGRAM_PERIOD_INVALID (fieldErrors scheduleEnd); bila produk kemudian ditandai AT_ISSUE, baris 3b mendahului 3c → Proses ulang berhasil sebagai AT_ISSUE", async () => {
    const p = sched(PROG_END, PROG_START);
    await expectPeriodRejected(p, "PROGRAM_PERIOD_INVALID", "registration.program.scheduleEnd");
    const [ev] = await eventsOf(extIdOf(p));
    await markAtIssue();
    const out = await reprocessIntegrationException(fx.finance, ev!.id, {});
    expect(out.alreadyRecorded).toBe(false);
    expect((await periodOf(orderOf(p))).recognition).toBe("AT_ISSUE");
  });

  it("PROGRAM_PERIOD_INVALID tanpa penandaan produk: Proses ulang ditolak lagi dengan alasan yang sama (bukan perbaikan di FMS); attempts 2", async () => {
    const p = sched(PROG_END, PROG_START);
    await expectPeriodRejected(p, "PROGRAM_PERIOD_INVALID", "registration.program.scheduleEnd");
    const [ev] = await eventsOf(extIdOf(p));
    const e = await err(reprocessIntegrationException(fx.finance, ev!.id, {}));
    expect(e.extra?.reason).toBe("PROGRAM_PERIOD_INVALID");
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev!.id } })).toMatchObject({ status: "OPEN", attempts: 2, reason: "PROGRAM_PERIOD_INVALID" });
  });

  it("366 hari inklusif diterima; 367 hari dianggap TIDAK ada jadwal (tidak dipotong) → REQUIRED", async () => {
    const ok = sched("2027-01-01", "2028-01-01"); // 366 hari
    expect((await post(ok)).status).toBe(201);
    expect(await periodOf(orderOf(ok))).toMatchObject({ programStart: "2027-01-01", programEnd: "2028-01-01" });
    await expectPeriodRejected(sched("2027-01-01", "2028-01-02"), "PROGRAM_PERIOD_REQUIRED", "registration.program.scheduleStart");
  });

  it("tanpa jadwal + produk bertanda AT_ISSUE → 201: baris AT_ISSUE tanpa periode, rencana AT_ISSUE seq 1, audit programPeriod AT_ISSUE; jadwal sah tetap MENANG atas bendera", async () => {
    expect((await post(sched(undefined, undefined, {}, undefined))).status).toBe(422); // membuat produk WEB-17 (PROGRAM)
    await markAtIssue();
    const p = sched(undefined, undefined);
    const r = await post(p);
    expect(r.status).toBe(201);
    expect(dataOf(r).created.product).toBe(false); // produk sudah ada (tersimpan sejak penolakan)
    expect(await periodOf(orderOf(p))).toEqual({
      programStart: null, programEnd: null, recognition: "AT_ISSUE",
      plans: [{ seq: 1, recognition: "AT_ISSUE", programStart: null, programEnd: null, effectiveFrom: D(2) }],
    });
    expect((await recordedAudit())[0]).toMatchObject({ programPeriod: "AT_ISSUE" });
    // jadwal sah pada produk AT_ISSUE → tetap dipetakan (PROGRAM)
    const q = payload();
    expect((await post(q)).status).toBe(201);
    expect(await periodOf(orderOf(q))).toMatchObject({ programStart: PROG_START, recognition: "PROGRAM" });
    expect((await recordedAudit()).at(-1)).toMatchObject({ programPeriod: "web" });
    await expectAccrualBookClean();
  });

  it("Proses ulang berhasil setelah produk ditandai AT_ISSUE (alur Finance): REQUIRED → tandai → Proses ulang → RESOLVED; bendera dibaca ulang saat Proses ulang", async () => {
    const p = sched(undefined, undefined);
    await expectPeriodRejected(p, "PROGRAM_PERIOD_REQUIRED", "registration.program.scheduleStart");
    const [ev] = await eventsOf(extIdOf(p));
    // sebelum ditandai, Proses ulang gagal lagi (alasan sama, attempts naik)
    expect((await err(reprocessIntegrationException(fx.finance, ev!.id, {}))).extra?.reason).toBe("PROGRAM_PERIOD_REQUIRED");
    await markAtIssue();
    const out = await reprocessIntegrationException(fx.finance, ev!.id, {});
    expect(out).toMatchObject({ invoiceNumber: "00434", alreadyRecorded: false });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev!.id } })).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", attempts: 2 });
    expect((await periodOf(orderOf(p))).recognition).toBe("AT_ISSUE");
    expect((await post(p, { idem: "wp:ulang-web" })).status).toBe(200); // kiriman ulang web kemudian: sudah tercatat
    await expectAccrualBookClean();
  });

  it("upsertWebProduct TIDAK menimpa revenueRecognition: nama & harga bawaan mengikuti web, bendera AT_ISSUE tetap", async () => {
    expect((await post(payload())).status).toBe(201);
    await markAtIssue();
    const q = payload({ registration: { program: { title: "Judul Baru Program", scheduleStart: "2027-03-01", scheduleEnd: "2027-03-05" }, pricing: { programPrice: 3_600_000, totalBill: 3_350_000 } } });
    expect((await post(q)).status).toBe(201);
    expect(await prisma.product.findUniqueOrThrow({ where: { code: "WEB-17" } })).toMatchObject({ name: "Judul Baru Program", defaultPrice: 3_600_000n, revenueRecognition: "AT_ISSUE" });
  });

  it("catch-up: jadwal mulai SEBELUM tanggal invoice dan jadwal yang sudah selesai (dibayar sesudah program) → dipetakan (PROGRAM), bukan ditolak", async () => {
    const part = sched(D(4), D(0)); // 5 hari: tiga hari pertama ≤ tanggal invoice D(2)
    expect((await post(part)).status).toBe(201);
    expect(await periodOf(orderOf(part))).toMatchObject({ programStart: D(4), programEnd: D(0), recognition: "PROGRAM" });
    const done = sched(D(10), D(5));
    expect((await post(done)).status).toBe(201);
    expect(await periodOf(orderOf(done))).toMatchObject({ programStart: D(10), programEnd: D(5), recognition: "PROGRAM" });
    await expectAccrualBookClean();
  });

  it("urutan pra-cek: periode program (murni) MENDAHULUI pemeriksaan nomor invoice berikutnya — tanpa jadwal + nomor bentrok → PROGRAM_PERIOD_REQUIRED; berjadwal + nomor bentrok → INVOICE_NUMBER_COLLISION", async () => {
    expect((await post(payload())).status).toBe(201); // 00434
    await prisma.invoiceNumberSequence.update({ where: { scopeKey: "ALL" }, data: { nextValue: 434 } }); // nomor berikutnya = 00434 yang sudah dipakai
    const noSchedule = sched(undefined, undefined);
    expect((await post(noSchedule)).body.error).toMatchObject({ code: "VALIDATION", reason: "PROGRAM_PERIOD_REQUIRED" });
    expect((await post(payload())).body.error).toMatchObject({ code: "CONFLICT", reason: "INVOICE_NUMBER_COLLISION" });
  });

  it("PRICE_MISMATCH TIDAK dipakai untuk galat periode: galat draft ber-fieldErrors periode → PROGRAM_PERIOD_INVALID; galat hitungan baris (lines.N) → tetap PRICE_MISMATCH", async () => {
    hooks.draftFailure = new AppError("VALIDATION", "Baris 1: Tanggal selesai tidak boleh sebelum tanggal mulai.", { "lines.0.programEnd": "Tanggal selesai tidak boleh sebelum tanggal mulai" });
    const a = await post(payload());
    expect(a.status).toBe(422);
    expect(a.body.error).toMatchObject({ reason: "PROGRAM_PERIOD_INVALID" });
    hooks.draftFailure = new AppError("VALIDATION", "Baris 1: Isi tanggal mulai program (atau kosongkan keduanya).", { "lines.0.programStart": "Isi tanggal mulai program (atau kosongkan keduanya)" });
    const c = await post(payload());
    expect(c.body.error).toMatchObject({ reason: "PROGRAM_PERIOD_INVALID" }); // sisi mulai juga galat periode, bukan harga
    hooks.draftFailure = new AppError("VALIDATION", "Baris 1: diskon melebihi harga.", { "lines.0": "diskon melebihi harga" });
    const b = await post(payload());
    expect(b.body.error).toMatchObject({ reason: "PRICE_MISMATCH" });
    hooks.draftFailure = null;
  });

  it("event kedua pada invoice AT_ISSUE: sumber periode di audit dibaca dari baris tersimpan ('AT_ISSUE'); jadwal yang muncul di event kedua = berbeda dari yang dilaporkan semula → REGISTRATION_MISMATCH (R7-C7(c)), bukan dievaluasi sebagai periode", async () => {
    expect((await post(sched(undefined, undefined))).status).toBe(422); // membuat produk WEB-17 (PROGRAM)
    await markAtIssue();
    const p = sched(undefined, undefined);
    expect((await post(p)).status).toBe(201);
    const withSchedule = next(p, { registration: { program: { scheduleStart: "2027-05-30", scheduleEnd: "2027-05-01" } }, payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    const bad = await post(withSchedule);
    expect(bad.status, JSON.stringify(bad.body)).toBe(422);
    expect(bad.body.error?.reason).toBe("REGISTRATION_MISMATCH");
    const second = next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    expect((await post(second)).status).toBe(201);
    expect((await recordedAudit()).map((a) => a.programPeriod)).toEqual(["AT_ISSUE", "AT_ISSUE"]);
    expect(await periodOf(orderOf(p))).toMatchObject({ programStart: null, recognition: "AT_ISSUE" });
  });

  it("sabuk pengaman penerbitan: bendera produk berubah DI SELA proses (AT_ISSUE → PROGRAM setelah draft) → penerbitan menolak tanpa reason → dijawab PROGRAM_PERIOD_REQUIRED (bukan 422 bisu), rollback total", async () => {
    expect((await post(payload())).status).toBe(201); // membuat produk WEB-17
    await markAtIssue();
    hooks.afterDraft = async () => { await prisma.product.update({ where: { code: "WEB-17" }, data: { revenueRecognition: "PROGRAM" } }); hooks.afterDraft = null; };
    const p = sched(undefined, undefined);
    const before = await counts();
    const r = await post(p);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "PROGRAM_PERIOD_REQUIRED" });
    expect(await counts()).toEqual(before);
    expect((await eventsOf(extIdOf(p)))[0]).toMatchObject({ status: "OPEN", reason: "PROGRAM_PERIOD_REQUIRED" });
  });
});

describe("matriks periode program — invoice < S dan S kosong (era kas): tidak pernah menolak karena periode", () => {
  beforeEach(async () => { await setupWorld(); });

  it("S kosong: tanpa jadwal / satu sisi / terbalik / terlalu panjang → semua 201 tanpa periode dan tanpa rencana", async () => {
    await setAccrualStart(null);
    for (const [s, e] of [[undefined, undefined], [PROG_START, undefined], [PROG_END, PROG_START], ["2027-01-01", "2028-06-01"]] as const) {
      const p = sched(s, e);
      expect((await post(p)).status, `${s}..${e}`).toBe(201);
      expect(await periodOf(orderOf(p))).toEqual({ programStart: null, programEnd: null, recognition: "PROGRAM", plans: [] });
    }
    expect(await prisma.revenueRecognitionPlan.count()).toBe(0);
  });

  it("S kosong + produk 'diakui saat terbit': baris AT_ISSUE tanpa periode dan rencana AT_ISSUE seq 1 tetap dibuat (trigger penerbitan mensyaratkannya untuk setiap baris AT_ISSUE, apa pun S) — tanpa efek pada buku kas", async () => {
    await setAccrualStart(null);
    expect((await post(payload())).status).toBe(201); // membuat produk WEB-17 (PROGRAM)
    await markAtIssue();
    const p = sched(undefined, undefined);
    expect((await post(p)).status).toBe(201);
    expect(await periodOf(orderOf(p))).toEqual({
      programStart: null, programEnd: null, recognition: "AT_ISSUE",
      plans: [{ seq: 1, recognition: "AT_ISSUE", programStart: null, programEnd: null, effectiveFrom: D(2) }],
    });
    expect((await recordedAudit()).at(-1)).toMatchObject({ programPeriod: "AT_ISSUE" });
    expect(await checkRunningAccrualBook()).toBeNull(); // buku akrual belum berjalan
    const tb = await getTrialBalance(fx.finance, { to: TODAY });
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect(tb.rows.find((x) => x.code === "4-1100")).toMatchObject({ credit: 2_000_000 }); // dua DP Rp1.000.000 = pendapatan buku kas
  });

  it("tanggal invoice < S, program menyentuh S → rencana seq 1 dan MUNCUL di inventarisasi saldo awal (2-1300 awal = nilai yang belum diakui per S)", async () => {
    await setAccrualStart(addDays(TODAY, 1)); // S = besok; invoice D(2) < S
    const p = payload();
    expect((await post(p)).status).toBe(201);
    expect(await periodOf(orderOf(p))).toEqual({
      programStart: PROG_START, programEnd: PROG_END, recognition: "PROGRAM",
      plans: [{ seq: 1, recognition: "PROGRAM", programStart: PROG_START, programEnd: PROG_END, effectiveFrom: D(2) }],
    });
    const wiz = await getAccrualOpeningWizard(fx.finance);
    const line = wiz.inventory?.lines.find((l) => l.invoiceNumber === "00434");
    expect(line).toMatchObject({ group: "PRE", dpp: 3_250_000, deferredAtStart: 3_250_000, plan: { seq: 1, recognition: "PROGRAM", programStart: PROG_START, programEnd: PROG_END } });
    expect(wiz.inventory?.withoutPlan).toBe(0);
  });

  it("tanggal invoice < S, program TIDAK menyentuh S (selesai < S), jadwal tak lengkap, atau terbalik → tanpa periode dan tanpa rencana; tidak masuk inventarisasi", async () => {
    await setAccrualStart(addDays(TODAY, 1));
    for (const [s, e] of [[D(10), D(5)], [undefined, undefined], [PROG_START, undefined], [PROG_END, PROG_START], ["2027-01-01", "2028-06-01"]] as const) {
      const p = sched(s, e);
      expect((await post(p)).status, `${s}..${e}`).toBe(201);
      expect(await periodOf(orderOf(p))).toEqual({ programStart: null, programEnd: null, recognition: "PROGRAM", plans: [] });
    }
    expect((await getAccrualOpeningWizard(fx.finance)).inventory?.lines.filter((l) => l.plan !== null)).toEqual([]);
  });
});

// ═══════════════════════════ ORACLE + HITUNG TANGAN ═══════════════════════════

describe("HITUNG TANGAN buku akrual (keputusan #70/#71) — angka dihitung dari aturan, bukan disalin dari keluaran kode", () => {
  beforeEach(async () => { await setupWorld(); await setAccrualStart(S_AKRUAL); });
  const dates = () => [D(2), addDays(TODAY, 20), addDays(PROG_START, -20), PROG_BEFORE_END, PROG_END, PROG_MONTH_END, CROSS_START, CROSS_END, CROSS_MONTH_END].filter((d) => d >= S_AKRUAL).sort();
  const invariants = (gl: AccrualGl) => expect(checkAccrualInvariants(gl.input, gl.result, dates())).toEqual([]);

  it("contoh kontrak: 3.500.000 − 250.000 = 3.250.000, DP 1.000.000, program tgl 15–19 (5 hari dalam satu bulan; PROG_START..PROG_END)", async () => {
    // terbit pada D(2): Dr 1-1300 3.250.000 / Cr 2-1300 3.250.000 (porsi hari program ≤ tanggal invoice = 0 hari → Cr 4-1100 0)
    // bayar DP pada D(2): Dr akun Midtrans 1.000.000 / Cr 1-1300 1.000.000
    // tgl 19 (akhir segmen tunggal, 5 hari × 650.000): Dr 2-1300 3.250.000 / Cr 4-1100 3.250.000
    await post(payload());
    const gl = await loadAccrualGl(PROG_MONTH_END);
    expect(movement(gl, "INVOICE_ISSUE", D(2))).toEqual({ "1-1300": 3_250_000, "2-1300": -3_250_000 });
    expect(movement(gl, "INVOICE_PAYMENT", D(2))).toEqual({ "1-1210": 1_000_000, "1-1300": -1_000_000 });
    expect(movement(gl, "REVENUE_RECOGNITION", PROG_END)).toEqual({ "2-1300": 3_250_000, "4-1100": -3_250_000 });
    // saldo per D(2) … tgl 18
    for (const d of [D(2), addDays(PROG_START, -20), PROG_BEFORE_END]) {
      expect(bal(gl, "1-1300", d), `1-1300 @ ${d}`).toBe(2_250_000);
      expect(bal(gl, "2-1300", d), `2-1300 @ ${d}`).toBe(3_250_000);
      expect(bal(gl, "4-1100", d), `4-1100 @ ${d}`).toBe(0);
      expect(bal(gl, "1-1210", d), `Midtrans @ ${d}`).toBe(1_000_000);
    }
    // per tgl 19 … akhir bulan program
    for (const d of [PROG_END, PROG_MONTH_END]) {
      expect(bal(gl, "2-1300", d)).toBe(0);
      expect(bal(gl, "4-1100", d)).toBe(3_250_000);
      expect(bal(gl, "1-1300", d)).toBe(2_250_000);
    }
    invariants(gl);
    await expectAccrualBookClean();
    // buku KAS pada hari yang sama: laba kas = 1.000.000 (uang masuk) sedangkan laba akrual = 0 (WI-11)
    const tb = await getTrialBalance(fx.finance, { to: D(2) });
    expect(tb.rows.find((x) => x.code === "4-1100")).toMatchObject({ credit: 1_000_000 });
    expect(bal(gl, "4-1100", D(2))).toBe(0);
  });

  it("pembayaran penuh 3.250.000: terbit Dr 1-1300 / Cr 2-1300; bayar Dr Midtrans 3.250.000 / Cr 1-1300 (piutang 0); pendapatan tetap menunggu program", async () => {
    await post(payload({ payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } }));
    const gl = await loadAccrualGl(PROG_MONTH_END);
    expect(movement(gl, "INVOICE_PAYMENT", D(2))).toEqual({ "1-1210": 3_250_000, "1-1300": -3_250_000 });
    expect(bal(gl, "1-1300", D(2))).toBe(0);
    expect(bal(gl, "2-1300", PROG_BEFORE_END)).toBe(3_250_000);
    expect(bal(gl, "4-1100", PROG_BEFORE_END)).toBe(0);
    expect(bal(gl, "4-1100", PROG_END)).toBe(3_250_000);
    invariants(gl);
    await expectAccrualBookClean();
  });

  it("catch-up dibayar SETELAH program selesai (D(10)–D(5), invoice D(2)): seluruh hari program ≤ tanggal invoice → Cr 4-1100 penuh saat terbit, tanpa saldo 2-1300", async () => {
    await post(sched(D(10), D(5)));
    const gl = await loadAccrualGl(FAR);
    expect(movement(gl, "INVOICE_ISSUE", D(2))).toEqual({ "1-1300": 3_250_000, "4-1100": -3_250_000 });
    for (const d of [D(2), TODAY, FAR]) {
      expect(bal(gl, "2-1300", d)).toBe(0);
      expect(bal(gl, "4-1100", d)).toBe(3_250_000);
    }
    expect(bal(gl, "1-1300", D(2))).toBe(2_250_000); // 3.250.000 − DP 1.000.000
    invariants(gl);
    await expectAccrualBookClean();
  });

  it("catch-up sebagian (5 hari D(4)…D(0); tiga hari ≤ D(2)): 3.250.000 × 3/5 = 1.950.000 diakui saat terbit, sisa 1.300.000 di 2-1300 sampai program selesai", async () => {
    await post(sched(D(4), D(0)));
    const gl = await loadAccrualGl(FAR);
    expect(movement(gl, "INVOICE_ISSUE", D(2))).toEqual({ "1-1300": 3_250_000, "2-1300": -1_300_000, "4-1100": -1_950_000 });
    expect(bal(gl, "4-1100", D(2))).toBe(1_950_000);
    expect(bal(gl, "2-1300", D(2))).toBe(1_300_000);
    expect(bal(gl, "4-1100", FAR)).toBe(3_250_000);
    expect(bal(gl, "2-1300", FAR)).toBe(0);
    invariants(gl);
    await expectAccrualBookClean();
  });

  it("program lintas bulan (hari terakhir bulan + tgl 1–3 bulan berikutnya = 4 hari, di mana pun tanggalnya): hari ke-1 ⌊3.250.000 × 1 / 4⌋ = 812.500; akhir program sisa 2.437.500", async () => {
    await post(sched(CROSS_START, CROSS_END));
    const gl = await loadAccrualGl(CROSS_MONTH_END);
    expect(movement(gl, "REVENUE_RECOGNITION", CROSS_START)).toEqual({ "2-1300": 812_500, "4-1100": -812_500 });
    expect(movement(gl, "REVENUE_RECOGNITION", CROSS_END)).toEqual({ "2-1300": 2_437_500, "4-1100": -2_437_500 });
    expect(bal(gl, "4-1100", CROSS_START)).toBe(812_500);
    expect(bal(gl, "2-1300", CROSS_START)).toBe(2_437_500);
    expect(bal(gl, "4-1100", CROSS_END)).toBe(3_250_000);
    expect(bal(gl, "2-1300", CROSS_END)).toBe(0);
    invariants(gl);
    await expectAccrualBookClean();
  });

  it("produk 'diakui saat terbit' (baris 3b): terbit Dr 1-1300 3.250.000 / Cr 4-1100 3.250.000 sekaligus; tidak ada 2-1300", async () => {
    await post(sched(undefined, undefined)); // ditolak, tetapi produk tersimpan
    await markAtIssue();
    const p = sched(undefined, undefined);
    expect((await post(p)).status).toBe(201);
    const gl = await loadAccrualGl(FAR);
    expect(movement(gl, "INVOICE_ISSUE", D(2))).toEqual({ "1-1300": 3_250_000, "4-1100": -3_250_000 });
    expect(bal(gl, "2-1300", FAR)).toBe(0);
    expect(bal(gl, "1-1300", D(2))).toBe(2_250_000);
    invariants(gl);
    await expectAccrualBookClean();
  });
});

// ═══════════════════════════ NOTA KREDIT, REFUND, STATUS ═══════════════════════════

describe("nota kredit: pembayaran web setelah nota kredit, DTO kredit-sadar, refund, terjemahan trigger", () => {
  beforeEach(async () => { await setupWorld(); await setAccrualStart(S_AKRUAL); });

  const creditNote = async (invoiceId: string, amount: number, date = TODAY) => {
    const cn = await createCreditNote(fx.finance, { invoiceId, creditNoteDate: date, amount, reason: "Penyesuaian harga uji", requestKey: randomUUID() });
    return issueCreditNote(fx.finance, cn.id);
  };
  const statusOf = async (orderId: string) => (await getStatus(orderId)).body.data as { invoice: InvoiceData; payments: { id: string; refunded: number; reversed: boolean }[] };

  it("nota kredit manual menghabiskan sisa → DTO: credited, payable 0, settledByCreditNote true (balance & paymentStatus TETAP); pembayaran web berikutnya → 409 SETTLED_BY_CREDIT_NOTE, masuk kotak, rollback", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    const cn = await creditNote(first.invoice.id, 2_250_000);
    const s = (await statusOf(orderOf(p))).invoice;
    expect(s).toMatchObject({ balance: 2_250_000, paymentStatus: "PARTIAL", documentType: "INVOICE", credited: 2_250_000, payable: 0, settledByCreditNote: true });

    const second = next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    const before = await counts();
    const r = await post(second);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "SETTLED_BY_CREDIT_NOTE" });
    expect(await counts()).toEqual(before);
    expect((await eventsOf(extIdOf(second)))[0]).toMatchObject({ status: "OPEN", reason: "SETTLED_BY_CREDIT_NOTE" });
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: first.invoice.id } })).toMatchObject({ paidAmount: 1_000_000n, balanceAmount: 2_250_000n });

    // perbaikan di FMS: nota kredit yang keliru dibatalkan → Proses ulang berhasil (fixableInFms = true)
    await cancelCreditNote(fx.finance, cn.id, { reason: "Nota kredit salah nominal" });
    const [ev] = await eventsOf(extIdOf(second));
    const out = await reprocessIntegrationException(fx.finance, ev!.id, {});
    expect(out.alreadyRecorded).toBe(false);
    expect((await statusOf(orderOf(p))).invoice).toMatchObject({ paid: 1_500_000, balance: 1_750_000, credited: 0, payable: 1_750_000, settledByCreditNote: false });
    await expectAccrualBookClean();
  });

  it("OVERPAYMENT memakai sisa SETELAH nota kredit (bukan cache balance): nominal < balance tetapi > payable ditolak 422 OVERPAYMENT; nominal < payable diterima dan DTO mengikuti", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    await creditNote(first.invoice.id, 1_000_000); // balance 2.250.000; payable 1.250.000
    expect((await statusOf(orderOf(p))).invoice).toMatchObject({ balance: 2_250_000, credited: 1_000_000, payable: 1_250_000, settledByCreditNote: false });

    const over = next(p, { payment: { amount: 2_000_000, serviceFee: 0, grossAmount: 2_000_000 } }); // < balance (2.250.000) tetapi > payable
    const before = await counts();
    const r = await post(over);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "OVERPAYMENT" });
    expect(r.body.error?.message).toMatch(/setelah nota kredit/);
    expect(r.body.error?.fieldErrors?.["payment.amount"]).toMatch(/1\.250\.000/);
    expect(await counts()).toEqual(before);

    const ok = next(p, { payment: { amount: 1_000_000, serviceFee: 0, grossAmount: 1_000_000 } });
    const r2 = await post(ok);
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(dataOf(r2).invoice).toMatchObject({ paid: 2_000_000, balance: 1_250_000, credited: 1_000_000, payable: 250_000, settledByCreditNote: false });
    // DP sebesar payable itu sendiri (250.000 = seluruh sisa) bukan 'dp': KIND_MISMATCH memakai payable
    const dpAll = next(p, { payment: { amount: 250_000, serviceFee: 0, grossAmount: 250_000 } });
    expect((await post(dpAll)).body.error).toMatchObject({ reason: "KIND_MISMATCH" });
    await expectAccrualBookClean();
  });

  it("refund + nota kredit lalu GET status: refunded pada baris pembayaran, paid 0, UNPAID, credited bertambah; nota kredit manual menyelesaikan sisa → settledByCreditNote true walau UNPAID", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    await refundPayment(fx.finance, first.payment.id, { amount: 1_000_000, cashAccountId: midtransAcct, refundDate: TODAY, method: "Transfer", reason: "Peserta mengundurkan diri", requestKey: randomUUID() }, { requireKey: true });
    let st = await statusOf(orderOf(p));
    expect(st.payments).toEqual([expect.objectContaining({ id: first.payment.id, amount: 1_000_000, reversed: false, refunded: 1_000_000 })]);
    expect(st.invoice).toMatchObject({ paid: 0, balance: 3_250_000, paymentStatus: "UNPAID", documentType: "INVOICE", credited: 1_000_000, payable: 2_250_000, settledByCreditNote: false });
    await creditNote(first.invoice.id, 2_250_000);
    st = await statusOf(orderOf(p));
    expect(st.invoice).toMatchObject({ paid: 0, balance: 3_250_000, paymentStatus: "UNPAID", credited: 3_250_000, payable: 0, settledByCreditNote: true });
    // web yang menghitung "belum dibayar" dari balance/paymentStatus salah; payable/settledByCreditNote yang benar → pembayaran baru ditolak
    expect((await post(next(p, { payment: { amount: 100_000, serviceFee: 0, grossAmount: 100_000 } }))).body.error).toMatchObject({ reason: "SETTLED_BY_CREDIT_NOTE" });
    await expectAccrualBookClean();
  });

  it("refund lalu invoice dibatalkan: DTO CANCELLED → balance 0, payable 0, settledByCreditNote FALSE walau nota kredit refund tetap tercatat; pembayaran baru → 409 INVOICE_CANCELLED", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    await refundPayment(fx.finance, first.payment.id, { amount: 1_000_000, cashAccountId: midtransAcct, refundDate: TODAY, method: "Transfer", reason: "Peserta mengundurkan diri", requestKey: randomUUID() }, { requireKey: true });
    await cancelInvoice(fx.finance, first.invoice.id, { reason: "Dibatalkan setelah refund penuh", createReplacement: false });
    expect((await statusOf(orderOf(p))).invoice).toMatchObject({ status: "CANCELLED", paid: 0, balance: 0, credited: 1_000_000, payable: 0, settledByCreditNote: false });
    const before = await counts();
    const r = await post(next(p, { payment: { amount: 100_000, serviceFee: 0, grossAmount: 100_000 } }));
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "INVOICE_CANCELLED" });
    expect(await counts()).toEqual(before);
    await expectAccrualBookClean();
  });

  it("SQL langsung menyisipkan pembayaran melebihi sisa → trigger payments_credit_notes menolak saat COMMIT dan teksnya diterjemahkan ke SETTLED_BY_CREDIT_NOTE (409)", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    await creditNote(first.invoice.id, 2_250_000);
    const e = await prisma.payment.create({
      data: { invoiceId: first.invoice.id, entryType: "PAYMENT", paymentDate: new Date(`${TODAY}T00:00:00.000Z`), amount: 100n, method: "Uji", cashAccountId: midtransAcct, recordedById: fx.finance.userId },
    }).then(() => null, (x: unknown) => x);
    expect(e, "trigger harus menolak").not.toBeNull();
    expect(String((e as Error).message)).toMatch(/Nota kredit: pembayaran melebihi sisa tagihan setelah nota kredit \(dibayar 1000100 \+ nota kredit 2250000 > total 3250000\)/);
    const t = translateKnownError(e);
    expect(t).toBeInstanceOf(AppError);
    expect(t).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "SETTLED_BY_CREDIT_NOTE" } });
  });

  it("balapan: pra-cek dilewati tetapi trigger COMMIT menolak → jawaban 409 SETTLED_BY_CREDIT_NOTE (BUKAN 500 yang diulang web tanpa akhir), rollback total, masuk kotak", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    await creditNote(first.invoice.id, 2_250_000);
    hooks.skipPayable = true;
    const second = next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    const before = await counts();
    const r = await post(second);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.error).toMatchObject({ code: "CONFLICT", reason: "SETTLED_BY_CREDIT_NOTE" });
    expect(await counts()).toEqual(before);
    expect((await eventsOf(extIdOf(second)))[0]).toMatchObject({ status: "OPEN", reason: "SETTLED_BY_CREDIT_NOTE" });
  });

  it("pencatatan MANUAL Finance tetap kredit-sadar dengan pesan yang sama (fungsi bersama): sisa habis → 409 SETTLED_BY_CREDIT_NOTE; melebihi → 422 'setelah nota kredit'", async () => {
    const p = payload();
    const first = dataOf(await post(p));
    await creditNote(first.invoice.id, 1_250_000); // payable 1.000.000
    const over = await err(recordPayment(fx.finance, { invoiceId: first.invoice.id, paymentDate: TODAY, amount: 1_000_001, method: "Transfer", cashAccountId: midtransAcct, requestKey: randomUUID() }));
    expect(over).toMatchObject({ code: "VALIDATION" });
    expect(over.message).toMatch(/melebihi sisa tagihan setelah nota kredit \(Rp 1\.000\.000\)/);
    await recordPayment(fx.finance, { invoiceId: first.invoice.id, paymentDate: TODAY, amount: 1_000_000, method: "Transfer", cashAccountId: midtransAcct, requestKey: randomUUID() });
    const settled = await err(recordPayment(fx.finance, { invoiceId: first.invoice.id, paymentDate: TODAY, amount: 1, method: "Transfer", cashAccountId: midtransAcct, requestKey: randomUUID() }));
    expect(settled).toMatchObject({ code: "CONFLICT", extra: { reason: "SETTLED_BY_CREDIT_NOTE" } });
    expect((await statusOf(orderOf(p))).payments).toHaveLength(2); // pembayaran manual Finance ikut tampil (externalId null)
  });
});

// ═══════════════════════════ URUTAN PRA-CEK & ERA CAMPURAN (tinjauan FA2) ═══════════════════════════

describe("urutan pra-cek (kontrak §6): setiap pemeriksaan SEBELUM 'periode program' menang atas PROGRAM_PERIOD_REQUIRED — dan tidak meninggalkan apa pun", () => {
  beforeEach(async () => { await setupWorld(); await setAccrualStart(S_AKRUAL); });

  /** Kirim `p`: ditolak dengan `reason` pemeriksaan yang lebih awal; tak ada yang tersisa (produk WEB-<id> pun tidak — itu hanya untuk penolakan periode). */
  async function expectEarlier(p: Json, status: number, reason: string) {
    const before = await counts();
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(status);
    expect(r.body.error?.reason).toBe(reason);
    expect(await counts()).toEqual(before);
    expect((await eventsOf(extIdOf(p)))[0]).toMatchObject({ status: "OPEN", reason });
  }

  it("jenis & nominal (KIND_MISMATCH, OVERPAYMENT) mendahului periode: pesanan TANPA jadwal tetap ditolak karena jenis/nominalnya", async () => {
    await expectEarlier(sched(undefined, undefined, { payment: { kind: "penuh", amount: 1_000_000, serviceFee: 0, grossAmount: 1_000_000 } }), 422, "KIND_MISMATCH");
    await expectEarlier(sched(undefined, undefined, { payment: { amount: 4_000_000, serviceFee: 0, grossAmount: 4_000_000 } }), 422, "OVERPAYMENT");
  });

  it("konfigurasi & pembukuan (BOOKS_CLOSED, NUMBERING_NOT_CONFIRMED, ACCOUNT_OPENING_DATE, ACCOUNT_NOT_CONFIGURED) mendahului periode; setelah semuanya dipulihkan barulah periode yang menolak", async () => {
    await lockBooksThrough(D(2));
    await expectEarlier(sched(undefined, undefined), 409, "BOOKS_CLOSED");
    await lockBooksThrough(null);
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: null } });
    await expectEarlier(sched(undefined, undefined), 409, "NUMBERING_NOT_CONFIRMED");
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: new Date() } });
    await prisma.cashAccount.update({ where: { id: midtransAcct }, data: { openingDate: new Date(`${D(2)}T00:00:00.000Z`) } });
    await expectEarlier(sched(undefined, undefined), 409, "ACCOUNT_OPENING_DATE");
    await prisma.cashAccount.update({ where: { id: midtransAcct }, data: { openingDate: new Date(`${OPENING}T00:00:00.000Z`) } });
    await prisma.apiClient.update({ where: { id: creds.id }, data: { receivingCashAccountId: null } });
    await expectEarlier(sched(undefined, undefined), 409, "ACCOUNT_NOT_CONFIGURED");
    await prisma.apiClient.update({ where: { id: creds.id }, data: { receivingCashAccountId: midtransAcct } });
    expect((await post(sched(undefined, undefined))).body.error).toMatchObject({ code: "VALIDATION", reason: "PROGRAM_PERIOD_REQUIRED" });
  });

  it("dedupe mendahului periode: externalId yang sudah tercatat TIDAK pernah dijawab PROGRAM_PERIOD_*; kiriman ulang identik → 200, tanpa jadwal → REGISTRATION_MISMATCH (R7-C7(c)); invoice & rencana tidak berubah", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const before = await periodOf(orderOf(p));
    const resend = merge(p, { registration: { program: { scheduleStart: null, scheduleEnd: null } } });
    const r = await post(resend, { idem: `wp:${extIdOf(p)}:r2` });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ reason: "REGISTRATION_MISMATCH", differences: ["program.scheduleStart", "program.scheduleEnd"] });
    const same = await post(p, { idem: `wp:${extIdOf(p)}:r3` });
    expect(same.status, JSON.stringify(same.body)).toBe(200);
    expect(dataOf(same).created).toEqual({ invoice: false, payment: false, customer: false, product: false });
    expect(await periodOf(orderOf(p))).toEqual(before);
  });
});

describe("era campuran (hitung tangan): invoice era kas dibayar sesudah S, dan pembayaran bertanggal sebelum S pada invoice era akrual", () => {
  beforeEach(async () => { await setupWorld(); });
  const invariants = (gl: AccrualGl, S: string) =>
    expect(checkAccrualInvariants(gl.input, gl.result, [S, D(2), D(1), TODAY, PROG_BEFORE_END, PROG_END, PROG_MONTH_END].filter((d) => d >= S).sort())).toEqual([]);

  it("invoice D(5) < S = D(3) (program tgl 15–19 menyentuh S → rencana), DP 1.000.000 pada D(5), pembayaran ke-2 500.000 pada D(1) ≥ S", async () => {
    // Hitung tangan: invoice < S tidak dijurnal terbit (tanpa INVOICE_ISSUE); pada S saldo awal: piutang 1-1300 = 3.250.000 − DP 1.000.000 = 2.250.000,
    // pendapatan diterima di muka 2-1300 = 3.250.000 (program belum berjalan), kas Midtrans 1.000.000. Pembayaran ke-2 (≥ S): Dr Midtrans 500.000 / Cr 1-1300 500.000.
    // Pendapatan 4-1100 baru diakui tgl 19 bulan program (5 hari, satu segmen): 3.250.000. Buku KAS: pendapatan = uang masuk = 1.500.000.
    await setAccrualStart(D(3));
    const p = payload({ payment: { paidAt: `${D(5)}T14:03:22+07:00` } });
    expect((await post(p)).status).toBe(201);
    expect((await periodOf(orderOf(p))).plans).toHaveLength(1);
    const second = next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000, paidAt: `${D(1)}T10:00:00+07:00` } });
    const r = await post(second);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(dataOf(r).invoice).toMatchObject({ issuedAt: D(5), paid: 1_500_000, balance: 1_750_000, payable: 1_750_000, paymentStatus: "PARTIAL" });
    const gl = await loadAccrualGl(PROG_MONTH_END);
    expect(movement(gl, "INVOICE_ISSUE", D(5))).toEqual({});
    expect(bal(gl, "1-1300", D(3))).toBe(2_250_000);
    expect(bal(gl, "2-1300", D(3))).toBe(3_250_000);
    expect(bal(gl, "1-1210", D(3))).toBe(1_000_000);
    expect(movement(gl, "INVOICE_PAYMENT", D(1))).toEqual({ "1-1210": 500_000, "1-1300": -500_000 });
    expect(bal(gl, "1-1300", D(1))).toBe(1_750_000);
    expect(bal(gl, "1-1210", D(1))).toBe(1_500_000);
    expect(bal(gl, "4-1100", PROG_BEFORE_END)).toBe(0);
    expect(bal(gl, "2-1300", PROG_BEFORE_END)).toBe(3_250_000);
    expect(bal(gl, "4-1100", PROG_END)).toBe(3_250_000);
    expect(bal(gl, "2-1300", PROG_END)).toBe(0);
    invariants(gl, D(3));
    await expectAccrualBookClean();
    const tb = await getTrialBalance(fx.finance, { to: TODAY });
    expect(tb.rows.find((x) => x.code === "4-1100")).toMatchObject({ credit: 1_500_000 });
    expect(tb.rows.find((x) => x.code === "1-1210")).toMatchObject({ debit: 1_500_000 });
  });

  it("invoice D(2) ≥ S = D(3) dengan pembayaran ke-2 500.000 bertanggal D(4) < S (kiriman tidak berurutan): uang muka 2-1310 sampai tanggal invoice, lalu disilangkan ke piutang", async () => {
    // Hitung tangan: saldo awal pada S memuat uang muka 500.000 (Cr 2-1310) dan kas Midtrans 500.000. Terbit pada D(2): Dr 1-1300 3.250.000 / Cr 2-1300 3.250.000,
    // lalu uang muka mengurangi piutang: Dr 2-1310 500.000 / Cr 1-1300 500.000 (net 1-1300 +2.750.000). DP 1.000.000 pada D(2): Dr Midtrans / Cr 1-1300.
    // Piutang D(2) = 3.250.000 − 500.000 − 1.000.000 = 1.750.000; kas Midtrans = 1.500.000.
    await setAccrualStart(D(3));
    const p = payload({ payment: { paidAt: `${D(2)}T14:03:22+07:00` } });
    expect((await post(p)).status).toBe(201);
    const early = next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000, paidAt: `${D(4)}T10:00:00+07:00` } });
    const r = await post(early);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(dataOf(r).invoice).toMatchObject({ issuedAt: D(2), paid: 1_500_000, balance: 1_750_000 });
    expect((await periodOf(orderOf(p))).plans).toHaveLength(1);
    const gl = await loadAccrualGl(PROG_MONTH_END);
    expect(movement(gl, "INVOICE_ISSUE", D(2))).toEqual({ "1-1300": 2_750_000, "2-1300": -3_250_000, "2-1310": 500_000 });
    expect(movement(gl, "INVOICE_PAYMENT", D(2))).toEqual({ "1-1210": 1_000_000, "1-1300": -1_000_000 });
    expect(bal(gl, "2-1310", D(3))).toBe(500_000);
    expect(bal(gl, "2-1310", D(2))).toBe(0);
    expect(bal(gl, "1-1210", D(3))).toBe(500_000);
    expect(bal(gl, "1-1300", D(2))).toBe(1_750_000);
    expect(bal(gl, "1-1210", D(2))).toBe(1_500_000);
    expect(bal(gl, "4-1100", PROG_BEFORE_END)).toBe(0);
    expect(bal(gl, "4-1100", PROG_END)).toBe(3_250_000);
    invariants(gl, D(3));
    await expectAccrualBookClean();
  });
});

describe("semua alasan baru terdaftar di kotak: filter & penjelasan memakai katalog", () => {
  it("alasan hasil penolakan nyata muncul dengan penyebab & cara perbaikan di DTO kotak masuk", async () => {
    await setupWorld();
    await setAccrualStart(S_AKRUAL);
    expect((await post(sched(undefined, undefined))).status).toBe(422);
    const { listIntegrationExceptions } = await import("@/server/services/integration-exceptions");
    const list = await listIntegrationExceptions(fx.finance, { status: "OPEN", reason: "PROGRAM_PERIOD_REQUIRED" });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ reason: "PROGRAM_PERIOD_REQUIRED", fixableInFms: true });
    expect(list.items[0]!.fix).toMatch(/diakui saat terbit.*Proses ulang/);
  });
});
