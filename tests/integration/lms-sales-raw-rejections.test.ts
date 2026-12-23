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

/**
 * LMS-R2 (audit PR #15 T15-2, #136 L-6): penolakan SEBELUM skema lolos — bentuk data (422 VALIDATION / JSON rusak), kunci idempotensi dipakai ulang dengan isi beda
 * (422 IDEMPOTENCY_KEY_REUSED), dan badan terlalu besar (413) — atas kiriman bertanda tangan SAH dicatat ke kotak Pengecualian sumber LMS dengan badan mentah (retensi #120),
 * tanpa Proses ulang. Kiriman bertanda tangan TIDAK sah tidak pernah menulis ke kotak.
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

describe("LMS-R2: penolakan lapisan mesin atas kiriman sah → kotak Pengecualian", () => {
  it("kunci sama + isi beda → 422 IDEMPOTENCY_KEY_REUSED; baris OPEN <kunci>#kunci-ganda; penjualan pertama tetap satu", async () => {
    const p = lmsSale();
    expect((await post(p)).status).toBe(201);
    const r = await post({ ...p, voucher_code: "LAIN" });
    expect([r.status, r.body.error?.code]).toEqual([422, "IDEMPOTENCY_KEY_REUSED"]);
    expect(await ev(`${keyOf(p)}#kunci-ganda`)).toMatchObject({ status: "OPEN", reason: "IDEMPOTENCY_KEY_REUSED" });
    expect(await prisma.invoice.count({ where: { externalSource: "lms-checkout" } })).toBe(1);
  });

  it("badan > 1 MB bertanda tangan sah → 413; baris OPEN PAYLOAD_TOO_LARGE berisi potongan 4.000 karakter. Tanda tangan salah → 413 tanpa baris", async () => {
    const p = { ...lmsSale(), pad: "x".repeat(1_100_000) };
    const r = await post(p);
    expect(r.status).toBe(413);
    const row = await ev(`${keyOf(p)}#terlalu-besar`);
    expect(row).toMatchObject({ status: "OPEN", reason: "PAYLOAD_TOO_LARGE" });
    expect(((row!.requestBody as { _rawText: string })._rawText).length).toBe(4_000);
    const q = { ...lmsSale(), pad: "y".repeat(1_100_000) };
    expect((await post(q, {}, { keyId: lms.keyId, secret: `${lms.secret}x` })).status).toBe(413);
    expect(await ev(`${keyOf(q)}#terlalu-besar`)).toBeNull();
  });

  it("retensi #120: baris mentah yang ditutup > 90 hari — pembeli dan potongan teks dikaburkan", async () => {
    await post(lmsSale({ buyer: { name: "Rahasia", email: "rahasia@contoh" } }));
    await machineCall(POST, lms, { path: LMS_PATH, rawBody: '{"buyer":{"email":"x@y.z"', idem: "lms-tx:88" });
    for (const row of await prisma.integrationEvent.findMany()) await resolveIntegrationException(fx.finance, row.id, { reason: "Dicatat manual" });
    await prisma.$executeRaw`UPDATE integration_events SET "resolvedAt" = now() - interval '91 days'`;
    expect((await runIntegrationRetention()).eventsObscured).toBe(2);
    const bodies = (await prisma.integrationEvent.findMany({ orderBy: { externalId: "asc" } })).map((r) => r.requestBody as Record<string, unknown>);
    const parsed = bodies.find((b) => b.buyer)!, raw = bodies.find((b) => b._rawText)!;
    expect(parsed.buyer).toEqual({ name: RETENTION_PLACEHOLDER, email: RETENTION_PLACEHOLDER });
    expect(raw._rawText).toBe(RETENTION_PLACEHOLDER);
  });
});
