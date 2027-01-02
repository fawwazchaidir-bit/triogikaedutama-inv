import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, type Fixtures } from "../helpers/db";
import { GO_LIVE } from "../helpers/participant-payload";
import { settlementWorld } from "../helpers/settlement";
import { keyOf, lmsSale, makeLmsCaller, LMS_PATH } from "../helpers/lms-payload";
import { machineCall, type MachineCreds } from "../helpers/machine";
import { POST } from "@/app/api/integration/v1/lms-sales/route";
import { createApiClient } from "@/server/services/integration-clients";
import { createProduct } from "@/server/services/products";
import { getIntegrationException, reprocessIntegrationException, resolveIntegrationException } from "@/server/services/integration-exceptions";
import { RETENTION_PLACEHOLDER, runIntegrationRetention } from "@/server/services/integration-retention";
import type { AppError } from "@/server/errors";
import { listLmsInfoEvents } from "@/server/services/lms-sales";
import { lockBooksThrough } from "../helpers/lock";
import { PAID_DATE } from "../helpers/lms-payload";

/**
 * LMS-R2 (audit PR #15 T15-2, #136 L-6): penolakan SEBELUM skema lolos — bentuk data (422 VALIDATION / JSON rusak) dan kunci idempotensi dipakai ulang dengan isi beda
 * (422 IDEMPOTENCY_KEY_REUSED) — atas kiriman yang lolos autentikasi lengkap dicatat ke kotak Pengecualian sumber LMS dengan badan mentah (retensi #120), tanpa Proses ulang.
 * [LMS-R8, T15-12] 413 tidak dicatat ke kotak (terjadi sebelum autentikasi lengkap; dapat diulang).
 */
let fx: Fixtures;
let lms: MachineCreds & { id: string };
let post: ReturnType<typeof makeLmsCaller>;
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
const ev = (externalId: string) => prisma.integrationEvent.findUnique({ where: { clientId_externalId: { clientId: lms.id, externalId } } });

beforeEach(async () => {
  await resetDb();
  const w = await settlementWorld();
  fx = w.fx;
  const acct = (await prisma.cashAccount.findFirstOrThrow({ where: { name: "Midtrans (dalam penyelesaian)" } })).id;
  const { client, secret } = await createApiClient(fx.admin, { name: "LMS — penjualan checkout", scopes: ["lms-sales:write"], receivingCashAccountId: acct, goLiveDate: GO_LIVE });
  lms = { keyId: client.keyId, secret, id: client.id };
  post = makeLmsCaller(() => lms);
  await createProduct(fx.finance, { code: "EL-PTOT-L4", name: "Kursus", category: null, descriptionTemplate: "{name}", unit: "Akses", defaultPrice: 1, taxConfigId: null, isActive: true });
});

describe("LMS-R2: penolakan bentuk data → kotak Pengecualian", () => {
  it("email pembeli tidak lolos validasi → 422 VALIDATION; baris OPEN PAYLOAD_INVALID (lms-tx:<id>#bentuk) berisi badan, tanpa Proses ulang; Tandai selesai berhasil", async () => {
    const p = lmsSale({ buyer: { name: "Budi", email: "budi@contoh" } });
    const r = await post(p);
    expect([r.status, r.body.error?.code]).toEqual([422, "VALIDATION"]);
    const row = await ev(`${keyOf(p)}#bentuk`);
    expect(row).toMatchObject({ status: "OPEN", reason: "PAYLOAD_INVALID", orderId: p.order_id });
    expect(row!.requestBody).toMatchObject({ _lms: true, order_id: p.order_id, buyer: { email: "budi@contoh" } });
    const dto = await getIntegrationException(fx.finance, row!.id);
    expect(dto).toMatchObject({ canReprocess: false, reasonLabel: "Kiriman LMS tidak terbaca (bentuk data)", participantName: "Budi", fixableInFms: false });
    expect(await err(reprocessIntegrationException(fx.finance, row!.id, {}))).toMatchObject({ status: 409, extra: { reason: "NOT_REPROCESSABLE" } });
    expect((await resolveIntegrationException(fx.finance, row!.id, { reason: "Dicatat manual oleh Finance" })).status).toBe("DISMISSED");
  });

  it("JSON rusak → baris PAYLOAD_INVALID dengan potongan teks (_rawText), kunci baris lms-tx:<id>#bentuk dari header", async () => {
    const r = await machineCall(POST, lms, { path: LMS_PATH, rawBody: '{"lms_transaction_id": 77, "buyer": {', idem: "lms-tx:77" });
    expect(r.status).toBe(400);
    const row = await ev("lms-tx:77#bentuk");
    expect(row).toMatchObject({ status: "OPEN", reason: "PAYLOAD_INVALID", orderId: "(tidak terbaca)" });
    expect(row!.requestBody).toEqual({ _lms: true, _rawText: '{"lms_transaction_id": 77, "buyer": {' });
  });

  it("kunci idempotensi tidak berbentuk lms-tx → kunci baris lms-raw:<sha>#bentuk", async () => {
    await machineCall(POST, lms, { path: LMS_PATH, rawBody: "bukan json", idem: "kunci-aneh-123" });
    const rows = await prisma.integrationEvent.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.externalId).toMatch(/^lms-raw:[0-9a-f]{16}#bentuk$/);
  });
});

describe("LMS-R2/R8: penolakan lapisan mesin atas kiriman sah", () => {
  it("kunci sama + isi beda (transaksi BELUM tercatat) → 422 IDEMPOTENCY_KEY_REUSED; baris OPEN <kunci>#kunci-ganda", async () => {
    await lockBooksThrough(PAID_DATE);
    const p = lmsSale();
    expect((await post(p)).status).toBe(422); // PERIOD_CLOSED, jawaban 4xx tersimpan untuk kunci ini
    const r = await post({ ...p, voucher_code: "LAIN" });
    expect([r.status, r.body.error?.code]).toEqual([422, "IDEMPOTENCY_KEY_REUSED"]);
    expect(await ev(`${keyOf(p)}#kunci-ganda`)).toMatchObject({ status: "OPEN", reason: "IDEMPOTENCY_KEY_REUSED" });
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(0);
  });

  it("[LMS-R8, T15-14] kunci sama + isi beda atas penjualan yang SUDAH berkwitansi → 422, hanya informasi (tanpa baris kotak); penjualan pertama tetap satu", async () => {
    const p = lmsSale();
    expect((await post(p)).status).toBe(201);
    const r = await post({ ...p, voucher_code: "LAIN" });
    expect([r.status, r.body.error?.code]).toEqual([422, "IDEMPOTENCY_KEY_REUSED"]);
    expect(await prisma.integrationEvent.count()).toBe(0);
    expect(await prisma.notificationOutbox.count()).toBe(0);
    const info = await listLmsInfoEvents(fx.finance);
    expect(info.map((x) => [x.kind, x.lmsTransactionId])).toEqual([["RAW_REJECTION_ON_RECORDED", p.lms_transaction_id]]);
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(1);
  });

  it("[LMS-R8, T15-14] badan rusak untuk ID yang sudah berkwitansi (kunci lms-tx:<id>:r1 dan lms-raw dengan id di badan) → informasi, bukan kotak", async () => {
    const p = lmsSale();
    expect((await post(p)).status).toBe(201);
    expect((await post({ ...p, gross_amount: 0 }, { idem: keyOf(p, 1) })).status).toBe(422);
    expect((await machineCall(POST, lms, { path: LMS_PATH, rawBody: JSON.stringify({ lms_transaction_id: p.lms_transaction_id, buyer: 1 }), idem: "kunci-aneh-1" })).status).toBe(422);
    expect(await prisma.integrationEvent.count()).toBe(0);
    expect((await listLmsInfoEvents(fx.finance)).map((x) => x.kind)).toEqual(["RAW_REJECTION_ON_RECORDED", "RAW_REJECTION_ON_RECORDED"]);
  });

  it("[LMS-R8, T15-14] baris mentah OPEN (#bentuk, :r1#bentuk, #kunci-ganda, lms-raw dengan id di badan) ditutup otomatis (PROCESSED) saat penjualan lms-tx:<id> tercatat; baris transaksi lain tetap OPEN", async () => {
    await lockBooksThrough(PAID_DATE);
    const p = lmsSale(), other = lmsSale();
    const id = p.lms_transaction_id as number;
    expect((await post({ ...p, gross_amount: 0 })).status).toBe(422); // lms-tx:<id>#bentuk
    expect((await post({ ...p, gross_amount: 0 }, { idem: keyOf(p, 1) })).status).toBe(422); // lms-tx:<id>:r1#bentuk
    expect((await post(p, { idem: keyOf(p, 2) })).status).toBe(422); // PERIOD_CLOSED → lms-tx:<id> (bisnis)
    expect((await post({ ...p, voucher_code: "LAIN" }, { idem: keyOf(p, 2) })).status).toBe(422); // lms-tx:<id>:r2#kunci-ganda
    expect((await machineCall(POST, lms, { path: LMS_PATH, rawBody: JSON.stringify({ lms_transaction_id: id, buyer: 1 }), idem: "kunci-aneh-2" })).status).toBe(422); // lms-raw:<sha>#bentuk
    expect((await post({ ...other, gross_amount: 0 })).status).toBe(422); // transaksi lain
    expect(await prisma.integrationEvent.count({ where: { status: "OPEN" } })).toBe(6);
    await lockBooksThrough(null);
    expect((await post(p, { idem: keyOf(p, 3) })).status).toBe(201);
    const rows = await prisma.integrationEvent.findMany({ select: { externalId: true, status: true, resolution: true, invoiceId: true } });
    const open = rows.filter((r) => r.status === "OPEN").map((r) => r.externalId);
    expect(open).toEqual([`${keyOf(other)}#bentuk`]);
    const inv = await prisma.invoice.findFirstOrThrow({ where: { externalSource: "lms-checkout" } });
    for (const r of rows.filter((x) => x.status !== "OPEN")) expect(r, r.externalId).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", invoiceId: inv.id });
  });

  it("[LMS-R8, T15-12] badan > 1 MB → 413 TANPA baris kotak, juga saat permintaan bertanda tangan sah yang sama diulang dengan Idempotency-Key berbeda (tidak dapat membanjiri kotak)", async () => {
    const p = { ...lmsSale(), pad: "x".repeat(1_100_000) };
    const body = JSON.stringify(p);
    for (const idem of ["lms-tx:1", "lms-tx:2", "lms-tx:3", keyOf(p)]) {
      const r = await machineCall(POST, lms, { path: LMS_PATH, rawBody: body, idem, nonce: "nonce-replay-0123456789", now: Date.now() });
      expect(r.status).toBe(413);
    }
    expect(await prisma.integrationEvent.count()).toBe(0);
    expect(await prisma.notificationOutbox.count()).toBe(0);
  });

  it("retensi #120: baris mentah yang ditutup > 90 hari — pembeli dan potongan teks dikaburkan", async () => {
    await post(lmsSale({ buyer: { name: "Rahasia", email: "rahasia@contoh" } }));
    await machineCall(POST, lms, { path: LMS_PATH, rawBody: '{"buyer":{"email":"x@y.z"', idem: "lms-tx:88" });
    for (const row of await prisma.integrationEvent.findMany()) await resolveIntegrationException(fx.finance, row.id, { reason: "Dicatat manual" });
    // Waktu tutup dari jam aplikasi (bukan now() basis data): mode prestart (TEST_FAKE_TODAY) memalsukan Date saja, dan batas retensi dihitung dari Date.
    await prisma.$executeRaw`UPDATE integration_events SET "resolvedAt" = ${new Date(Date.now() - 91 * 86_400_000)}`;
    expect((await runIntegrationRetention()).eventsObscured).toBe(2);
    const bodies = (await prisma.integrationEvent.findMany({ orderBy: { externalId: "asc" } })).map((r) => r.requestBody as Record<string, unknown>);
    const parsed = bodies.find((b) => b.buyer)!, raw = bodies.find((b) => b._rawText)!;
    expect(parsed.buyer).toEqual({ name: RETENTION_PLACEHOLDER, email: RETENTION_PLACEHOLDER });
    expect(raw._rawText).toBe(RETENTION_PLACEHOLDER);
  });
});
