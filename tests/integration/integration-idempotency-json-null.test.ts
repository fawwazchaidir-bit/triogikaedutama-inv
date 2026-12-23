import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { extIdOf, makeCallers, merge, orderOf, payload, type Json } from "../helpers/participant-payload";
import { settlementWorld, type SettlementWorld } from "../helpers/settlement";

/**
 * R7-F8 (audit tahap 2, temuan T2-10): jawaban idempotensi `api_idempotency.responseBody` bernilai JSON-null (nilai JSON `null`, bukan SQL NULL) tidak boleh membuat kunci itu 409 selamanya.
 * Prisma membaca KEDUANYA sebagai `null`, jadi `machine-route.ts` melihat "DONE tanpa jawaban" — tetapi pengambilalihan atomiknya hanya mencocokkan SQL NULL (`Prisma.DbNull`), sehingga baris
 * JSON-null tidak pernah diambil alih dan setiap pengulangan dijawab 409 IDEMPOTENCY_IN_PROGRESS (teoretis: kode sendiri selalu menyimpan objek; tetapi baris dapat dibuat alat/migrasi lain).
 * Perbaikan: JSON-null diperlakukan sama dengan SQL NULL = "tidak ada jawaban tersimpan" (`Prisma.AnyNull`): diambil alih atomik lalu dijalankan lagi (kunci alami `externalId` menjaga agar tidak ganda).
 *
 * HITUNG TANGAN (satu pembayaran web: 1 invoice + 1 pembayaran; pengulangan tidak menambah apa pun):
 *   N1 JSON-null + isi sama → 200 (created semua false), baris kembali berjawaban OBJEK (jsonb_typeof 'object'), pembayaran tetap 1.
 *   N2 SQL NULL + isi sama → 200 (kontrol: perilaku E7 tidak berubah).
 *   N3 JSON-null + isi BEDA → 422 IDEMPOTENCY_KEY_REUSED, baris tetap JSON-null (tidak diambil alih), pembayaran tetap 1.
 *   N4 IN_PROGRESS segar dengan JSON-null → 409 IDEMPOTENCY_IN_PROGRESS (tidak diambil alih: hanya DONE yang bisa), jawaban tetap JSON-null.
 *   N5 tiga kiriman serentak atas JSON-null → hanya 200/409, paling sedikit satu 200, pembayaran tetap 1, baris DONE berjawaban objek.
 *   N6 jawaban objek biasa → diputar ulang apa adanya (201 lama, Idempotent-Replay: true): perbaikan tidak menyentuh jalur putar-ulang.
 */
let w: SettlementWorld;
const { post } = makeCallers(() => w.creds);
const sql = <T = Record<string, unknown>>(q: string) => prisma.$queryRawUnsafe<T[]>(q);
const typeOf = async (key: string) => (await sql<{ t: string | null }>(`SELECT jsonb_typeof("responseBody") AS t FROM api_idempotency WHERE "key" = '${key}'`))[0]!.t;
const isSqlNull = async (key: string) => (await sql<{ n: boolean }>(`SELECT ("responseBody" IS NULL) AS n FROM api_idempotency WHERE "key" = '${key}'`))[0]!.n;
const counts = async () => ({ payments: await prisma.payment.count({ where: { externalSource: "web-utama" } }), invoices: await prisma.invoice.count({ where: { externalSource: "web-utama" } }) });
const rowOf = (key: string) => prisma.apiIdempotency.findFirstOrThrow({ where: { key } });
const setBody = (key: string, body: typeof Prisma.JsonNull | typeof Prisma.DbNull) => prisma.apiIdempotency.updateMany({ where: { key }, data: { responseBody: body } });

beforeEach(async () => { await resetDb(); w = await settlementWorld(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("jawaban idempotensi JSON-null (T2-10)", () => {
  it("N1: JSON-null + isi sama → 200 (bukan 409 selamanya), dijalankan lewat dedupe externalId, tidak ganda, jawaban baru berupa objek", async () => {
    const p = payload();
    expect((await post(p, { idem: "wp:json-null-1" })).status).toBe(201);
    const base = await counts();
    expect(base).toEqual({ payments: 1, invoices: 1 });
    await setBody("wp:json-null-1", Prisma.JsonNull);
    // prasyarat: nilainya benar-benar JSON null (bukan SQL NULL) dan Prisma membacanya sebagai null
    expect([await typeOf("wp:json-null-1"), await isSqlNull("wp:json-null-1")]).toEqual(["null", false]);
    expect((await rowOf("wp:json-null-1")).responseBody).toBeNull();

    const replay = await post(p, { idem: "wp:json-null-1" });
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.res.headers.get("idempotent-replay")).toBeNull();
    expect(replay.body.data).toMatchObject({ created: { invoice: false, payment: false, customer: false, product: false }, payment: { externalId: extIdOf(p) } });
    expect(await counts()).toEqual(base);
    const after = await rowOf("wp:json-null-1");
    expect([after.state, after.responseStatus, await typeOf("wp:json-null-1")]).toEqual(["DONE", 200, "object"]);
    // pengulangan berikutnya memutar jawaban baru itu apa adanya
    const again = await post(p, { idem: "wp:json-null-1" });
    expect([again.status, again.res.headers.get("idempotent-replay")]).toEqual([200, "true"]);
    expect(await counts()).toEqual(base);
  });

  it("N2 (kontrol): SQL NULL + isi sama tetap 200 seperti sebelumnya", async () => {
    const p = payload();
    expect((await post(p, { idem: "wp:json-null-2" })).status).toBe(201);
    await setBody("wp:json-null-2", Prisma.DbNull);
    expect([await typeOf("wp:json-null-2"), await isSqlNull("wp:json-null-2")]).toEqual([null, true]);
    const replay = await post(p, { idem: "wp:json-null-2" });
    expect(replay.status).toBe(200);
    expect(replay.body.data).toMatchObject({ created: { invoice: false, payment: false, customer: false, product: false } });
    expect(await counts()).toEqual({ payments: 1, invoices: 1 });
    expect(await typeOf("wp:json-null-2")).toBe("object");
  });

  it("N3: JSON-null + isi BERBEDA → tetap 422 IDEMPOTENCY_KEY_REUSED; baris tidak diambil alih; tidak ada efek samping", async () => {
    const p = payload();
    expect((await post(p, { idem: "wp:json-null-3" })).status).toBe(201);
    await setBody("wp:json-null-3", Prisma.JsonNull);
    const other = payload(merge(p as Json, { payment: { amount: 2_000_000, grossAmount: 2_004_440 } }) as Json, orderOf(p));
    const r = await post(other, { idem: "wp:json-null-3" });
    expect([r.status, r.body.error?.code]).toEqual([422, "IDEMPOTENCY_KEY_REUSED"]);
    expect(await counts()).toEqual({ payments: 1, invoices: 1 });
    expect(await typeOf("wp:json-null-3")).toBe("null");
  });

  it("N4: IN_PROGRESS segar berjawaban JSON-null tidak diambil alih (hanya DONE yang dapat) → 409 IDEMPOTENCY_IN_PROGRESS", async () => {
    const p = payload();
    expect((await post(p, { idem: "wp:json-null-4" })).status).toBe(201);
    await prisma.apiIdempotency.updateMany({ where: { key: "wp:json-null-4" }, data: { state: "IN_PROGRESS", responseStatus: null, completedAt: null, createdAt: new Date(), responseBody: Prisma.JsonNull } });
    const r = await post(p, { idem: "wp:json-null-4" });
    expect([r.status, r.body.error?.code, r.res.headers.get("retry-after")]).toEqual([409, "IDEMPOTENCY_IN_PROGRESS", "2"]);
    const row = await rowOf("wp:json-null-4");
    expect([row.state, row.responseStatus, await typeOf("wp:json-null-4")]).toEqual(["IN_PROGRESS", null, "null"]);
    expect(await counts()).toEqual({ payments: 1, invoices: 1 });
  });

  it("N5: tiga kiriman SERENTAK atas kunci JSON-null → hanya 200/409, paling sedikit satu 200, tidak ada pembayaran ganda", async () => {
    const p = payload();
    expect((await post(p, { idem: "wp:json-null-5" })).status).toBe(201);
    await setBody("wp:json-null-5", Prisma.JsonNull);
    const rs = await Promise.all([post(p, { idem: "wp:json-null-5" }), post(p, { idem: "wp:json-null-5" }), post(p, { idem: "wp:json-null-5" })]);
    const statuses = rs.map((r) => r.status);
    expect(statuses.every((s) => s === 200 || s === 409), JSON.stringify(statuses)).toBe(true);
    expect(statuses.includes(200)).toBe(true);
    expect(await counts()).toEqual({ payments: 1, invoices: 1 });
    const row = await rowOf("wp:json-null-5");
    expect([row.state, await typeOf("wp:json-null-5")]).toEqual(["DONE", "object"]);
  });

  it("N6 (kontrol): jawaban objek biasa diputar ulang apa adanya (201 lama, Idempotent-Replay: true)", async () => {
    const p = payload();
    const first = await post(p, { idem: "wp:json-null-6" });
    expect(first.status).toBe(201);
    const again = await post(p, { idem: "wp:json-null-6" });
    expect([again.status, again.res.headers.get("idempotent-replay")]).toEqual([201, "true"]);
    expect(again.body).toEqual(first.body);
    expect(await typeOf("wp:json-null-6")).toBe("object");
  });
});
