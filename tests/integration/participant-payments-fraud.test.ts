import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { lockBooksThrough } from "../helpers/lock";
import type { MachineCreds } from "../helpers/machine";
import { D, GO_LIVE, OPENING, extIdOf, makeCallers, merge, next, orderOf, payloadAhead as payload, type Json } from "../helpers/participant-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { getIntegrationException, listIntegrationExceptions, reprocessIntegrationException, resolveIntegrationException } from "@/server/services/integration-exceptions";
import { assertFraudAccepted, participantPaymentSchema } from "@/server/services/participant-payments";
import { EXCEPTION_REASONS, EXCEPTION_REASON_IDS } from "@/lib/integration/exception-reasons";
import { AppError } from "@/server/errors";

/**
 * R7-C1 (keputusan CEO #113; kontrak v1.2 §5.1, §6 langkah 2, §7): FMS tidak memercayai website begitu saja. Status kartu `capture` hanya diterima bila
 * `payment.midtrans.fraudStatus = "accept"`; selain itu `422 FRAUD_NOT_ACCEPTED` yang MASUK kotak Pengecualian (bukan penolakan senyap, bukan galat bentuk 400).
 * `settlement` tidak berubah. Seluruhnya lewat route bertanda tangan, lalu dibuktikan di DB (SQL langsung), kotak Pengecualian, dan Proses ulang.
 */
let fx: Fixtures;
let midtransAcct: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post } = makeCallers(() => creds);

const counts = async () => ({
  customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }),
  products: await prisma.product.count({ where: { code: { startsWith: "WEB-" } } }),
  invoices: await prisma.invoice.count(),
  items: await prisma.invoiceItem.count(),
  payments: await prisma.payment.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
const eventsOf = (extId: string) => prisma.integrationEvent.findMany({ where: { externalId: extId } });
const rejectedAudits = () => prisma.auditLog.findMany({ where: { action: "integration.participant-payment.rejected" }, orderBy: { createdAt: "asc" } });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;

/** Payload kartu: status transaksi `capture` dengan fraudStatus yang diberikan (`undefined` = field tidak dikirim sama sekali). */
const card = (fraudStatus: unknown, over: Json = {}, orderId?: string): Json =>
  payload(merge({ payment: { method: "credit_card", midtrans: { transactionStatus: "capture", fraudStatus } } }, over), orderId);

beforeEach(async () => {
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
});
afterEach(() => { vi.restoreAllMocks(); });

/** Penolakan FRAUD_NOT_ACCEPTED yang benar: 422, bukan galat bentuk, tidak ada yang tersimpan, satu baris kotak Pengecualian OPEN, satu audit penolakan. */
async function expectFraudRejected(p: Json, want: { attempts?: number } = {}) {
  const before = await counts();
  const auditsBefore = (await rejectedAudits()).length;
  const r = await post(p);
  expect(r.status, JSON.stringify(r.body)).toBe(422);
  expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "FRAUD_NOT_ACCEPTED" });
  expect(r.body.error?.fieldErrors).toEqual({ "payment.midtrans.fraudStatus": "Harus accept untuk status capture" });
  expect(await counts(), "rollback total: tak ada pelanggan, produk, invoice, nomor, atau pembayaran").toEqual(before);
  const [ev, ...rest] = await eventsOf(extIdOf(p));
  expect(rest).toHaveLength(0);
  expect(ev).toMatchObject({ status: "OPEN", reason: "FRAUD_NOT_ACCEPTED", attempts: want.attempts ?? 1, orderId: orderOf(p), clientId: creds.id, invoiceId: null });
  const audits = await rejectedAudits();
  expect(audits.length).toBe(auditsBefore + 1);
  expect((audits.at(-1)!.after as Json).reason).toBe("FRAUD_NOT_ACCEPTED");
  return { r, ev: ev! };
}

describe("R7-C1: capture hanya diterima bila fraudStatus = accept (#113)", () => {
  it("capture + challenge → 422 FRAUD_NOT_ACCEPTED, masuk kotak Pengecualian dengan badan lengkap; tidak ada yang tersimpan", async () => {
    const p = card("challenge");
    const { r, ev } = await expectFraudRejected(p);
    expect(r.body.error?.message).toMatch(/capture dengan fraudStatus challenge/);
    const stored = ev.requestBody as { payment: { midtrans: { transactionStatus: string; fraudStatus: string } } };
    expect(stored.payment.midtrans).toMatchObject({ transactionStatus: "capture", fraudStatus: "challenge" }); // badan lengkap tersimpan untuk Proses ulang
    expect(ev.message).toMatch(/fraudStatus challenge/);
  });

  it("capture + deny → 422 FRAUD_NOT_ACCEPTED", async () => {
    const { r } = await expectFraudRejected(card("deny"));
    expect(r.body.error?.message).toMatch(/capture dengan fraudStatus deny/);
  });

  it("capture TANPA fraudStatus (field tidak ada) → 422 FRAUD_NOT_ACCEPTED, bukan diterima diam-diam dan bukan 400 validasi", async () => {
    const { r } = await expectFraudRejected(card(undefined));
    expect(r.body.error?.message).toMatch(/tanpa fraudStatus/);
  });

  it("capture dengan fraudStatus null (PHP/JSON mengirim null) diperlakukan sama dengan tidak dikirim → 422 FRAUD_NOT_ACCEPTED", async () => {
    await expectFraudRejected(card(null));
  });

  it("capture + accept → 201: invoice terbit dan pembayaran tercatat; fraudStatus tersimpan di externalMeta (SQL langsung)", async () => {
    const p = card("accept");
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1, customers: 1, products: 1 });
    expect(await eventsOf(extIdOf(p))).toHaveLength(0);
    const rows = await prisma.$queryRaw<{ ts: string; fs: string; method: string }[]>`
      SELECT "externalMeta" #>> '{midtrans,transactionStatus}' AS ts, "externalMeta" #>> '{midtrans,fraudStatus}' AS fs, "method"
        FROM payments WHERE "externalRef" = ${extIdOf(p)}`;
    expect(rows).toEqual([{ ts: "capture", fs: "accept", method: "Midtrans – Kartu Kredit" }]);
  });

  it("settlement TANPA fraudStatus tetap diterima seperti sebelumnya (kompatibel mundur untuk web v1.1); fraudStatus tidak disimpan bila tidak dikirim", async () => {
    const p = payload();
    expect((p.payment as { midtrans: Json }).midtrans).not.toHaveProperty("fraudStatus");
    const r = await post(p);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const [row] = await prisma.$queryRaw<{ has: boolean }[]>`SELECT jsonb_exists("externalMeta" #> '{midtrans}', 'fraudStatus') AS has FROM payments WHERE "externalRef" = ${extIdOf(p)}`;
    expect(row!.has).toBe(false);
  });

  it("settlement + accept diterima dan fraudStatus disimpan; settlement dengan fraudStatus lain tidak mengubah hasil (hanya informasi, sesuai #113: yang dikunci hanya capture)", async () => {
    for (const fs of ["accept", "challenge", "deny"]) {
      const p = payload({ payment: { midtrans: { fraudStatus: fs } } });
      const r = await post(p);
      expect(r.status, `settlement + ${fs}: ${JSON.stringify(r.body)}`).toBe(201);
      const [row] = await prisma.$queryRaw<{ fs: string }[]>`SELECT "externalMeta" #>> '{midtrans,fraudStatus}' AS fs FROM payments WHERE "externalRef" = ${extIdOf(p)}`;
      expect(row!.fs).toBe(fs);
    }
  });

  it("nilai fraudStatus di luar accept/challenge/deny = galat BENTUK (422 per field, tanpa reason, TIDAK masuk kotak) — termasuk huruf besar dan bukan teks", async () => {
    for (const bad of ["ACCEPT", "approved", "", 1, true, {}]) {
      const p = card(bad);
      const before = await counts();
      const r = await post(p);
      expect(r.status, JSON.stringify(bad)).toBe(422);
      expect(r.body.error?.code).toBe("VALIDATION");
      expect(r.body.error?.reason).toBeUndefined();
      expect(r.body.error?.fieldErrors).toHaveProperty(["payment.midtrans.fraudStatus"]);
      expect(await counts()).toEqual(before);
      expect(await eventsOf(extIdOf(p))).toHaveLength(0);
    }
  });

  it("capture + challenge pada pembayaran BERIKUTNYA untuk pesanan yang sudah punya invoice juga ditolak FRAUD_NOT_ACCEPTED; invoice dan pembayaran pertama tidak berubah", async () => {
    const first = payload();
    expect((await post(first)).status).toBe(201);
    const before = await counts();
    const second = next(first, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000, method: "credit_card", midtrans: { transactionStatus: "capture", fraudStatus: "challenge" } } });
    const r = await post(second);
    expect(r.status).toBe(422);
    expect(r.body.error).toMatchObject({ reason: "FRAUD_NOT_ACCEPTED" });
    expect(await counts()).toEqual(before);
    expect(await prisma.invoice.findFirstOrThrow()).toMatchObject({ paidAmount: 1_000_000n });
    const [ev] = await eventsOf(extIdOf(second));
    expect(ev).toMatchObject({ status: "OPEN", reason: "FRAUD_NOT_ACCEPTED" });
    expect(ev!.invoiceId).not.toBeNull(); // invoice pesanan sudah ada → tautan di kotak
  });

  it("urutan pemeriksaan: fraud didahulukan atas harga, jenis, buku tertutup, dan konfigurasi — tetapi bila fraud lolos, pemeriksaan lain tetap berlaku", async () => {
    // capture+challenge sekaligus harga tak cocok → FRAUD (bukan PRICE_MISMATCH)
    const priceToo = card("challenge", { registration: { pricing: { totalBill: 3_000_000 } } });
    expect((await post(priceToo)).body.error?.reason).toBe("FRAUD_NOT_ACCEPTED");
    // capture+challenge dengan jenis belum didukung → FRAUD (bukan KIND_NOT_SUPPORTED)
    const kindToo = card("challenge", { payment: { kind: "pelunasan" } });
    expect((await post(kindToo)).body.error?.reason).toBe("FRAUD_NOT_ACCEPTED");
    // buku tertutup + capture tanpa fraud → FRAUD
    await lockBooksThrough(D(2));
    expect((await post(card(undefined))).body.error?.reason).toBe("FRAUD_NOT_ACCEPTED");
    // fraud lolos (accept) → pemeriksaan berikutnya yang menolak, bukan fraud
    const closed = await post(card("accept"));
    expect(closed.status).toBe(409);
    expect(closed.body.error?.reason).toBe("BOOKS_CLOSED");
    await lockBooksThrough(null);
    const mismatch = await post(card("accept", { registration: { pricing: { totalBill: 3_000_000 } } }));
    expect(mismatch.body.error?.reason).toBe("PRICE_MISMATCH");
  });
});

describe("R7-C1: idempotensi, replay, dan penutupan otomatis (kotak Pengecualian)", () => {
  it("kiriman ulang yang sama (kunci idempotensi BARU) → tetap 422, satu baris kotak, percobaan 2; kunci SAMA memutar jawaban lama tanpa menambah percobaan", async () => {
    const p = card("challenge");
    await expectFraudRejected(p);
    const again = await post(p, { idem: "kunci-baru-1" });
    expect(again.status).toBe(422);
    expect(again.body.error?.reason).toBe("FRAUD_NOT_ACCEPTED");
    const events = await eventsOf(extIdOf(p));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: "OPEN", attempts: 2 });
    // kunci SAMA: jawaban beku diputar ulang, pemrosesan tidak dijalankan lagi
    const replay = await post(p, { idem: "kunci-baru-1" });
    expect(replay.status).toBe(422);
    expect(replay.res.headers.get("idempotent-replay")).toBe("true");
    expect((await eventsOf(extIdOf(p)))[0]!.attempts).toBe(2);
  });

  it("jalur nyata Midtrans: challenge ditolak → Midtrans menyetujui → web mengirim ULANG dengan settlement (externalId sama, kunci baru) → 201 dan baris kotak menutup sendiri", async () => {
    const challenge = card("challenge");
    const { ev } = await expectFraudRejected(challenge);
    const settled = payload({}, orderOf(challenge)); // settlement; orderId, externalId (midtrans:<orderId>) dan transactionId turunan orderId = sama dengan kiriman challenge
    expect(extIdOf(settled)).toBe(extIdOf(challenge));
    const r = await post(settled, { idem: "wp:ulang:r1" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const closed = await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(closed).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: null });
    expect(closed.invoiceId).not.toBeNull();
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
  });

  it("capture + challenge ditolak → kiriman ulang capture + accept (externalId sama) → 201 dan baris kotak menutup sendiri", async () => {
    const challenge = card("challenge");
    const { ev } = await expectFraudRejected(challenge);
    const accepted = card("accept", {}, orderOf(challenge));
    expect(extIdOf(accepted)).toBe(extIdOf(challenge));
    const r = await post(accepted, { idem: "wp:ulang:r2" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED" });
  });

  it("pembayaran yang SUDAH tercatat (capture + accept), lalu kiriman ulang berisi sama → 200 (dedupe); kiriman yang isinya challenge untuk externalId yang sama → 422 dan TIDAK mengubah pembayaran tercatat", async () => {
    const ok = card("accept");
    expect((await post(ok)).status).toBe(201);
    const dup = await post(ok, { idem: "wp:dup:r1" });
    expect(dup.status).toBe(200);
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
    // status yang bertentangan dengan yang sudah diterima (tidak mungkin pada Midtrans normal): ditandai ke Finance, pembayaran lama dibiarkan apa adanya
    const contradict = card("challenge", {}, orderOf(ok));
    expect(extIdOf(contradict)).toBe(extIdOf(ok));
    const r = await post(contradict, { idem: "wp:dup:r2" });
    expect(r.status).toBe(422);
    expect(r.body.error?.reason).toBe("FRAUD_NOT_ACCEPTED");
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
    expect((await prisma.payment.findFirstOrThrow()).amount).toBe(1_000_000n);
  });
});

describe("R7-C1: kotak Pengecualian dan Proses ulang untuk FRAUD_NOT_ACCEPTED (fixableInFms = false)", () => {
  it("DTO daftar/detail: alasan, label, penyebab, cara memperbaiki dan fixableInFms=false; filter alasan menemukan barisnya", async () => {
    const p = card("challenge");
    const { ev } = await expectFraudRejected(p);
    const list = await listIntegrationExceptions(fx.finance, { status: "OPEN", reason: "FRAUD_NOT_ACCEPTED" });
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ id: ev.id, reason: "FRAUD_NOT_ACCEPTED", fixableInFms: false, canReprocess: true, kind: "dp", programTitle: "Training of Trainers BNSP" });
    expect(list.items[0]!.reasonLabel).toBe(EXCEPTION_REASONS.FRAUD_NOT_ACCEPTED.label);
    expect(list.items[0]!.cause).toMatch(/fraudStatus.*bukan accept/);
    expect(list.items[0]!.fix).toMatch(/dasbor Midtrans.*Tandai selesai/);
    expect((await listIntegrationExceptions(fx.finance, { status: "OPEN", reason: "OVERPAYMENT" })).total).toBe(0);
    expect(await getIntegrationException(fx.admin, ev.id)).toMatchObject({ reason: "FRAUD_NOT_ACCEPTED", fixableInFms: false });
  });

  it("Proses ulang atas isi yang sama ditolak lagi (percobaan + 1, tetap OPEN); tidak ada yang tersimpan — perbaikannya di web/Midtrans, bukan di FMS", async () => {
    const p = card("challenge");
    const { ev } = await expectFraudRejected(p);
    const before = await counts();
    const e = await err(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect(e).toBeInstanceOf(AppError);
    expect(e).toMatchObject({ status: 422, extra: { reason: "FRAUD_NOT_ACCEPTED" } });
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", reason: "FRAUD_NOT_ACCEPTED", attempts: 2 });
  });

  it("Tandai selesai (uang tidak jadi diterima) → DISMISSED dengan alasan; kiriman challenge berikutnya membuka kembali barisnya", async () => {
    const p = card("deny");
    const { ev } = await expectFraudRejected(p);
    const done = await resolveIntegrationException(fx.finance, ev.id, { reason: "Midtrans menolak transaksi (deny); tidak ada uang masuk." });
    expect(done).toMatchObject({ status: "DISMISSED", resolution: "DISMISSED" });
    expect((await post(p, { idem: "wp:deny:r1" })).status).toBe(422);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 2 });
  });

  it("katalog: FRAUD_NOT_ACCEPTED terdaftar di EXCEPTION_REASON_IDS (filter halaman) dengan penyebab dan cara memperbaiki", () => {
    expect(EXCEPTION_REASON_IDS).toContain("FRAUD_NOT_ACCEPTED");
    expect(EXCEPTION_REASONS.FRAUD_NOT_ACCEPTED.fixableInFms).toBe(false);
  });
});

describe("R7-C1: skema dan fungsi murni", () => {
  const body = (m: Json): unknown => payload({ payment: { midtrans: m } });
  it("skema: fraudStatus opsional/null/tiga nilai resmi lolos; nilai lain gagal bentuk; payload web v1.1 (tanpa field ini) tetap lolos", () => {
    for (const ok of [undefined, null, "accept", "challenge", "deny"]) expect(participantPaymentSchema.safeParse(body({ fraudStatus: ok })).success, String(ok)).toBe(true);
    for (const bad of ["Accept", "ok", 0, [], {}]) expect(participantPaymentSchema.safeParse(body({ fraudStatus: bad })).success, JSON.stringify(bad)).toBe(false);
    expect(participantPaymentSchema.safeParse(payload()).success).toBe(true);
  });

  it("assertFraudAccepted: tabel kebenaran (2 status × fraudStatus)", () => {
    const run = (transactionStatus: "settlement" | "capture", fraudStatus?: "accept" | "challenge" | "deny" | null) => { try { assertFraudAccepted({ transactionStatus, fraudStatus }); return "ok"; } catch (e) { return (e as AppError).extra?.reason; } };
    expect(run("settlement")).toBe("ok");
    expect(run("settlement", null)).toBe("ok");
    expect(run("settlement", "accept")).toBe("ok");
    expect(run("settlement", "challenge")).toBe("ok");
    expect(run("settlement", "deny")).toBe("ok");
    expect(run("capture", "accept")).toBe("ok");
    expect(run("capture", "challenge")).toBe("FRAUD_NOT_ACCEPTED");
    expect(run("capture", "deny")).toBe("FRAUD_NOT_ACCEPTED");
    expect(run("capture")).toBe("FRAUD_NOT_ACCEPTED");
    expect(run("capture", null)).toBe("FRAUD_NOT_ACCEPTED");
  });
});
