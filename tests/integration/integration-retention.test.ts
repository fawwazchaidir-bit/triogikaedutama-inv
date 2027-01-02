import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { extIdOf, makeCallers, merge, orderOf, payload, type Json } from "../helpers/participant-payload";
import { settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { AppError } from "@/server/errors";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { listIntegrationExceptions, reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { recordIntegrationException } from "@/server/services/integration-events";
import { participantPaymentSchema } from "@/server/services/participant-payments";
import {
  RETENTION_AUDIT_ACTION, RETENTION_BATCH_SIZE, RETENTION_EVENTS_DAYS, RETENTION_IDEMPOTENCY_DAYS, RETENTION_PLACEHOLDER, RETENTION_STALE_HOURS,
  getLastRetentionRun, runIntegrationRetention,
} from "@/server/services/integration-retention";

/**
 * R7-E7 (keputusan CEO #120, usulan W-4 opsi A): PEKERJA RETENSI HARIAN data pribadi integrasi.
 *   (a) integration_events.requestBody: nama, email, telepon, instansi dikaburkan untuk baris RESOLVED/DISMISSED yang ditutup LEBIH DARI 90 hari; non-pribadi dipertahankan; OPEN tidak disentuh.
 *   (b) api_idempotency.responseBody dikosongkan (NULL) untuk jawaban tersimpan LEBIH DARI 7 hari; baris dan requestHash tetap.
 * Idempoten, diaudit (satu baris ringkasan per run), tidak menyentuh buku. Waktu acuan `now` DIBERIKAN (bukan jam basis data), jadi semua batas dapat dihitung tangan.
 *
 * HITUNG TANGAN (NOW = 2027-03-15T02:00:00Z; "ago(d)" = NOW − d hari). Pengecualian: E1 RESOLVED ditutup 91 hari lalu · E2 DISMISSED 100 hari · E3 DISMISSED TEPAT 90 hari · E4 RESOLVED 89 hari ·
 *   E5 OPEN 200 hari · E6 RESOLVED 120 hari yang SUDAH dikaburkan · E7 RESOLVED 90 hari + 1 detik.
 *   Dikaburkan: E1, E2, E7 = 3 (E3 tepat 90 hari, E4 89 hari, E5 OPEN, E6 sudah) — run kedua = 0.
 * Idempotensi: I1 DONE 8 hari · I2 DONE TEPAT 7 hari · I3 DONE 1 hari · I4 IN_PROGRESS 10 hari (berjawaban sintetis) · I5 DONE 20 hari yang sudah NULL. Dikosongkan: I1 saja = 1.
 */
const NOW = new Date("2027-03-15T02:00:00.000Z");
const DAY = 86_400_000;
const ago = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY - extraMs);
const PH = RETENTION_PLACEHOLDER;

let w: SettlementWorld;

type PersonKey = { name: string; email: string; phone: string; institution: string };
const person = (n: number): PersonKey => ({ name: `Peserta Retensi ${n}`, email: `retensi${n}@example.com`, phone: `0811000${String(n).padStart(4, "0")}`, institution: `PT Retensi ${n}` });
const payloadFor = (n: number): Json => payload({ registration: { participant: person(n) } });

interface EvOpts { status: "OPEN" | "RESOLVED" | "DISMISSED"; closedAt?: Date | null; updatedAt?: Date; body?: unknown; lastSeenAt?: Date }
async function mkEvent(n: number, o: EvOpts) {
  const p = payloadFor(n);
  return prisma.integrationEvent.create({
    data: {
      clientId: w.creds.id, externalId: extIdOf(p), orderId: orderOf(p), status: o.status, reason: "BOOKS_CLOSED", message: "Buku sudah ditutup sampai 2027-01-31: pembayaran pada tanggal itu tidak dapat dicatat.",
      requestBody: (o.body ?? p) as Prisma.InputJsonValue, firstSeenAt: o.lastSeenAt ?? o.closedAt ?? undefined, lastSeenAt: o.lastSeenAt ?? o.closedAt ?? undefined,
      resolvedAt: o.status === "OPEN" ? null : (o.closedAt === undefined ? ago(1) : o.closedAt), resolvedById: o.status === "DISMISSED" ? w.fx.finance.userId : null,
      resolution: o.status === "DISMISSED" ? "DISMISSED" : o.status === "RESOLVED" ? "PROCESSED" : null, resolutionNote: o.status === "DISMISSED" ? "Dicatat manual oleh Finance" : null,
      ...(o.updatedAt ? { updatedAt: o.updatedAt } : {}),
    },
  });
}

const body = (n: number) => ({ data: { invoice: { id: `inv-${n}`, number: `0${n}`, total: 3_250_000 }, customer: { id: `c-${n}`, name: person(n).name, email: person(n).email }, created: { invoice: true, payment: true, customer: true, product: false } } });
async function mkIdem(key: string, createdAt: Date, o: { state?: "DONE" | "IN_PROGRESS"; withBody?: boolean; n?: number } = {}) {
  const state = o.state ?? "DONE";
  return prisma.apiIdempotency.create({
    data: {
      clientId: w.creds.id, key, requestHash: `hash-${key}`, state, responseStatus: state === "DONE" ? 201 : null, createdAt, completedAt: state === "DONE" ? createdAt : null,
      responseBody: o.withBody === false ? Prisma.DbNull : (body(o.n ?? 1) as Prisma.InputJsonValue),
    },
  });
}

const sql = <T = Record<string, unknown>>(q: string) => prisma.$queryRawUnsafe<T[]>(q);
const audits = () => prisma.auditLog.findMany({ where: { action: RETENTION_AUDIT_ACTION }, orderBy: { id: "asc" } });
const md5 = async (table: string) => (await sql<{ h: string }>(`SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${table} x`))[0]!.h;

/** Sidik jari tabel BUKU + neraca saldo: pekerja retensi tidak boleh menggeser satu pun. */
async function bookFingerprint() {
  const tables = ["payments", "invoices", "invoice_items", "customers", "products", "cash_accounts", "cash_entries", "cash_transfers", "journal_entries", "journal_lines", "coa_accounts", "bank_statements", "bank_matches", "api_clients", "integration_settlement_matches", "integration_clearing_accounts", "accounting_periods"];
  const out: Record<string, string> = {};
  for (const t of tables) out[t] = await md5(t);
  out.trialBalance = JSON.stringify(await getTrialBalance(w.fx.finance));
  return out;
}

/** Seluruh skenario hitung tangan; mengembalikan externalId tiap baris. */
async function seedScenario() {
  const e1 = await mkEvent(1, { status: "RESOLVED", closedAt: ago(91) });
  const e2 = await mkEvent(2, { status: "DISMISSED", closedAt: ago(100) });
  const e3 = await mkEvent(3, { status: "DISMISSED", closedAt: ago(90) });
  const e4 = await mkEvent(4, { status: "RESOLVED", closedAt: ago(89) });
  const e5 = await mkEvent(5, { status: "OPEN", lastSeenAt: ago(200) });
  const already = merge(payloadFor(6), { registration: { participant: { name: PH, email: PH, phone: PH, institution: PH } } });
  const e6 = await mkEvent(6, { status: "RESOLVED", closedAt: ago(120), body: { ...already, _retensi: { pribadi: "dikaburkan", pada: "2027-01-01T00:00:00.000Z", keputusan: "#120" } } });
  const e7 = await mkEvent(7, { status: "RESOLVED", closedAt: ago(90, 1000) });
  await mkIdem("kunci-8-hari", ago(8), { n: 1 });
  await mkIdem("kunci-7-hari-tepat", ago(7), { n: 2 });
  await mkIdem("kunci-1-hari", ago(1), { n: 3 });
  await mkIdem("kunci-berjalan-10-hari", ago(10), { state: "IN_PROGRESS", n: 4 });
  await mkIdem("kunci-sudah-null-20-hari", ago(20), { withBody: false });
  return { e1, e2, e3, e4, e5, e6, e7 };
}

const PERSONAL = (n: number) => Object.values(person(n));
const bodyText = async (id: string) => (await sql<{ t: string }>(`SELECT "requestBody"::text AS t FROM integration_events WHERE "id" = '${id}'`))[0]!.t;
const path = async (id: string, p: string) => (await sql<{ v: string | null }>(`SELECT "requestBody" #>> '${p}' AS v FROM integration_events WHERE "id" = '${id}'`))[0]!.v;

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("konstanta keputusan #120", () => {
  it("90 hari untuk pengecualian, 7 hari untuk jawaban idempotensi, penanda tetap [dikaburkan] (bukan email sah)", () => {
    expect([RETENTION_EVENTS_DAYS, RETENTION_IDEMPOTENCY_DAYS, RETENTION_PLACEHOLDER, RETENTION_STALE_HOURS]).toEqual([90, 7, "[dikaburkan]", 36]);
    expect(RETENTION_BATCH_SIZE).toBeGreaterThan(0);
  });
});

describe("(a) integration_events.requestBody — hitung tangan + SQL langsung", () => {
  it("tepat 3 dikaburkan (E1, E2, E7); E3 tepat 90 hari, E4 89 hari, E5 OPEN 200 hari, E6 sudah dikaburkan tidak disentuh; bagian non-pribadi utuh", async () => {
    const ev = await seedScenario();
    const before = Object.fromEntries(await Promise.all(Object.entries(ev).map(async ([k, v]) => [k, await prisma.integrationEvent.findUniqueOrThrow({ where: { id: v.id } })])));
    const r = await runIntegrationRetention({ now: NOW });
    expect(r).toMatchObject({ dryRun: false, eventsObscured: 3, idempotencyCleared: 1, retentionDays: 90, idempotencyDays: 7 });
    expect(r.eventsCutoff).toBe(ago(90).toISOString());
    expect(r.idempotencyCutoff).toBe(ago(7).toISOString());

    // SQL langsung: yang dikaburkan tidak lagi memuat SATU PUN nilai pribadi di mana pun dalam badan; non-pribadi utuh.
    for (const [k, n] of [["e1", 1], ["e2", 2], ["e7", 7]] as const) {
      const id = ev[k].id;
      const txt = await bodyText(id);
      for (const v of PERSONAL(n)) expect(txt, `${k} masih memuat ${v}`).not.toContain(v);
      expect(await path(id, "{registration,participant,name}"), k).toBe(PH);
      expect(await path(id, "{registration,participant,email}"), k).toBe(PH);
      expect(await path(id, "{registration,participant,phone}"), k).toBe(PH);
      expect(await path(id, "{registration,participant,institution}"), k).toBe(PH);
      expect(await path(id, "{_retensi,keputusan}"), k).toBe("#120");
      expect(await path(id, "{_retensi,pada}"), k).toBe(NOW.toISOString());
      const orig = before[k]!.requestBody as { registration: Record<string, unknown>; payment: Record<string, unknown> };
      expect(await path(id, "{registration,orderId}"), k).toBe(orig.registration.orderId);
      expect(await path(id, "{payment,paidAt}"), k).toBe(orig.payment.paidAt);
      expect(await path(id, "{payment,amount}"), k).toBe("1000000");
      expect(await path(id, "{payment,grossAmount}"), k).toBe("1004440");
      expect(await path(id, "{payment,externalId}"), k).toBe(orig.payment.externalId);
      expect(await path(id, "{payment,midtrans,transactionId}"), k).not.toBeNull();
      expect(await path(id, "{registration,program,title}"), k).toBe("Training of Trainers BNSP");
      expect(await path(id, "{registration,program,scheduleStart}"), k).toBe("2027-02-15");
      expect(await path(id, "{registration,pricing,totalBill}"), k).toBe("3250000");
      expect(await path(id, "{registration,pricing,promoCode}"), k).toBe("ALUMNI25");
      // kolom lain tidak berubah (status, alasan, pesan, waktu tutup, pelaku, catatan, attempts)
      const after = await prisma.integrationEvent.findUniqueOrThrow({ where: { id } });
      expect({ ...after, requestBody: null }).toEqual({ ...before[k]!, requestBody: null });
    }
    // Tidak dikaburkan: badan identik byte per byte dengan sebelum run (E6: termasuk penandanya yang lama).
    for (const k of ["e3", "e4", "e5", "e6"] as const) {
      const after = await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev[k].id } });
      expect(after, k).toEqual(before[k]);
    }
    expect(await path(ev.e3.id, "{registration,participant,name}")).toBe(person(3).name); // tepat 90 hari: belum
    expect(await path(ev.e5.id, "{registration,participant,email}")).toBe(person(5).email); // OPEN seberapa pun tuanya
    expect(await path(ev.e6.id, "{_retensi,pada}")).toBe("2027-01-01T00:00:00.000Z"); // yang sudah dikaburkan tidak ditandai ulang
    const marked = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM integration_events WHERE ("requestBody" -> '_retensi') IS NOT NULL`);
    expect(marked[0]!.n).toBe(4); // E1, E2, E7 + E6 lama
  });

  it("satu baris audit ringkasan per run: jumlah, batas waktu, pelaku bukan pengguna manusia; run ulang = 0 baris dan tidak mengubah apa pun selain baris audit baru", async () => {
    await seedScenario();
    await runIntegrationRetention({ now: NOW });
    const [a1] = await audits();
    expect(a1).toMatchObject({ actorId: null, actorEmail: "cli:integration-retention", actorRole: null, action: "integration.retention.run", entityType: "IntegrationRetention", entityId: null });
    expect(a1!.after).toMatchObject({ dryRun: false, eventsObscured: 3, idempotencyCleared: 1, retentionDays: 90, idempotencyDays: 7, eventsCutoff: ago(90).toISOString(), idempotencyCutoff: ago(7).toISOString(), now: NOW.toISOString() });
    expect(a1!.summary).toContain("3 pengecualian dikaburkan");
    expect(a1!.summary).toContain("1 jawaban idempotensi dikosongkan");
    // tanpa data pribadi di audit
    expect(JSON.stringify({ s: a1!.summary, a: a1!.after })).not.toMatch(/Retensi \d|example\.com/);

    const fp = { ev: await md5("integration_events"), idem: await md5("api_idempotency") };
    const r2 = await runIntegrationRetention({ now: NOW });
    expect(r2).toMatchObject({ eventsObscured: 0, idempotencyCleared: 0, batches: 0 });
    expect({ ev: await md5("integration_events"), idem: await md5("api_idempotency") }).toEqual(fp); // idempoten: tidak ada satu byte pun berubah
    const all = await audits();
    expect(all).toHaveLength(2);
    expect(all[1]!.after).toMatchObject({ eventsObscured: 0, idempotencyCleared: 0, batches: 0 });
  });

  it("DRY-RUN hanya melaporkan: jumlah yang AKAN berubah benar, tidak ada baris yang berubah, tidak ada audit", async () => {
    await seedScenario();
    const fp = { ev: await md5("integration_events"), idem: await md5("api_idempotency"), audit: await prisma.auditLog.count() };
    const r = await runIntegrationRetention({ now: NOW, dryRun: true });
    expect(r).toMatchObject({ dryRun: true, eventsObscured: 3, idempotencyCleared: 1, batches: 0, auditId: null });
    expect({ ev: await md5("integration_events"), idem: await md5("api_idempotency"), audit: await prisma.auditLog.count() }).toEqual(fp);
    expect(await audits()).toHaveLength(0);
    // dry-run lalu run sungguhan menghasilkan angka yang sama
    expect(await runIntegrationRetention({ now: NOW })).toMatchObject({ eventsObscured: 3, idempotencyCleared: 1 });
  });

  it("batas: 90 hari + 1 ms dikaburkan, tepat 90 hari tidak; waktu penutupan = resolvedAt (bukan updatedAt); basis data menjamin baris ditutup selalu punya resolvedAt", async () => {
    const a = await mkEvent(11, { status: "RESOLVED", closedAt: ago(90, 1) });
    const b = await mkEvent(12, { status: "RESOLVED", closedAt: ago(90) });
    const c = await mkEvent(13, { status: "RESOLVED", closedAt: ago(1), updatedAt: ago(300) });  // resolvedAt baru menang atas updatedAt lama
    const d = await mkEvent(14, { status: "DISMISSED", closedAt: ago(300), updatedAt: ago(1) });  // resolvedAt lama menang atas updatedAt baru
    expect((await runIntegrationRetention({ now: NOW })).eventsObscured).toBe(2);
    const st = async (id: string) => (await path(id, "{_retensi,keputusan}")) !== null;
    expect([await st(a.id), await st(b.id), await st(c.id), await st(d.id)]).toEqual([true, false, false, true]);
    // updatedAt tidak disentuh pekerja (UPDATE murni pada requestBody)
    expect((await prisma.integrationEvent.findUniqueOrThrow({ where: { id: d.id } })).updatedAt).toEqual(ago(1));
    await expect(mkEvent(15, { status: "DISMISSED", closedAt: null })).rejects.toThrow(/integration_events_status_shape/);
  });

  it("retentionDays dapat diatur (30 hari): batas ikut bergeser; nilai tak sah ditolak sebelum menulis apa pun", async () => {
    const a = await mkEvent(21, { status: "RESOLVED", closedAt: ago(31) });
    const b = await mkEvent(22, { status: "RESOLVED", closedAt: ago(30) });
    expect((await runIntegrationRetention({ now: NOW, retentionDays: 30 })).eventsObscured).toBe(1);
    expect([(await path(a.id, "{_retensi,keputusan}")), (await path(b.id, "{_retensi,keputusan}"))]).toEqual(["#120", null]);
    for (const bad of [{ retentionDays: 0 }, { retentionDays: 1.5 }, { retentionDays: Number.NaN }, { idempotencyDays: 0 }, { idempotencyDays: -3 }, { batchSize: 0 }, { batchSize: 10_000 }, { now: new Date("tidak sah") }]) {
      await expect(runIntegrationRetention({ now: NOW, ...bad }), JSON.stringify(bad)).rejects.toBeInstanceOf(RangeError);
    }
    expect(await audits()).toHaveLength(1); // hanya run sah di atas
  });

  it("badan aneh (bukan objek / tanpa peserta) tidak membuat pekerja gagal dan tetap ditandai; tidak ada nilai pribadi yang tersisa", async () => {
    const x = await mkEvent(31, { status: "RESOLVED", closedAt: ago(100), body: { registration: { orderId: "o-1" }, payment: { amount: 5 } } });
    const y = await mkEvent(32, { status: "DISMISSED", closedAt: ago(100), body: [1, 2, 3] as unknown as Prisma.InputJsonValue });
    expect((await runIntegrationRetention({ now: NOW })).eventsObscured).toBe(2);
    expect(await path(x.id, "{registration,orderId}")).toBe("o-1");
    expect(await path(x.id, "{payment,amount}")).toBe("5");
    expect(await path(x.id, "{_retensi,keputusan}")).toBe("#120");
    expect(await path(y.id, "{_retensi,keputusan}")).toBe("#120");
    expect(await bodyText(y.id)).not.toContain("[1");
    expect((await runIntegrationRetention({ now: NOW })).eventsObscured).toBe(0);
  });

  it("batch: 5 baris layak dengan batchSize 2 = 3 batch (2+2+1); 4 baris = 2 batch; hasil akhir sama dengan satu batch besar", async () => {
    for (let i = 1; i <= 5; i++) await mkEvent(40 + i, { status: i % 2 ? "RESOLVED" : "DISMISSED", closedAt: ago(95 + i) });
    const r = await runIntegrationRetention({ now: NOW, batchSize: 2 });
    expect([r.eventsObscured, r.batches]).toEqual([5, 3]);
    expect((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM integration_events WHERE ("requestBody" -> '_retensi') IS NOT NULL`))[0]!.n).toBe(5);
    await resetDb();
    w = await settlementWorld();
    for (let i = 1; i <= 4; i++) await mkEvent(50 + i, { status: "RESOLVED", closedAt: ago(95 + i) });
    for (let i = 1; i <= 3; i++) await mkIdem(`batch-idem-${i}`, ago(8 + i), { n: i });
    const r2 = await runIntegrationRetention({ now: NOW, batchSize: 2 });
    expect([r2.eventsObscured, r2.idempotencyCleared, r2.batches]).toEqual([4, 3, 4]); // 2+2 (peristiwa), 2+1 (idempotensi)
  });
});

describe("(b) api_idempotency.responseBody — hitung tangan + SQL langsung", () => {
  it("3 baris (8 hari, 7 hari tepat, 1 hari): hanya yang LEWAT batas dikosongkan; baris tidak dihapus; requestHash/state/status tidak berubah; berjalan & sudah-NULL tidak disentuh", async () => {
    await seedScenario();
    const before = await sql<{ key: string; requestHash: string; state: string; responseStatus: number | null; createdAt: Date; completedAt: Date | null; hasBody: boolean }>(
      `SELECT "key", "requestHash", "state", "responseStatus", "createdAt", "completedAt", ("responseBody" IS NOT NULL) AS "hasBody" FROM api_idempotency ORDER BY "key"`);
    expect(before.map((r) => [r.key, r.hasBody])).toEqual([["kunci-1-hari", true], ["kunci-7-hari-tepat", true], ["kunci-8-hari", true], ["kunci-berjalan-10-hari", true], ["kunci-sudah-null-20-hari", false]]);
    const r = await runIntegrationRetention({ now: NOW });
    expect(r.idempotencyCleared).toBe(1);
    const after = await sql<typeof before[number]>(`SELECT "key", "requestHash", "state", "responseStatus", "createdAt", "completedAt", ("responseBody" IS NOT NULL) AS "hasBody" FROM api_idempotency ORDER BY "key"`);
    expect(after).toHaveLength(5); // tidak ada baris yang dihapus
    expect(after.map((a) => [a.key, a.hasBody])).toEqual([["kunci-1-hari", true], ["kunci-7-hari-tepat", true], ["kunci-8-hari", false], ["kunci-berjalan-10-hari", true], ["kunci-sudah-null-20-hari", false]]);
    // selain jawabannya, tiap kolom identik (requestHash tidak berubah → kunci yang sama dengan isi berbeda tetap ditolak)
    const sansBody = ({ hasBody: _h, ...rest }: typeof before[number]) => rest;
    expect(after.map(sansBody)).toEqual(before.map(sansBody));
    // yang dipertahankan masih memuat jawaban aslinya persis
    const kept = await sql<{ e: string }>(`SELECT "responseBody" #>> '{data,customer,email}' AS e FROM api_idempotency WHERE "key" = 'kunci-7-hari-tepat'`);
    expect(kept[0]!.e).toBe(person(2).email);
    // yang dikosongkan: tidak ada nilai pribadi tersisa di baris itu sama sekali
    const gone = await sql<{ t: string }>(`SELECT a::text AS t FROM api_idempotency a WHERE "key" = 'kunci-8-hari'`);
    for (const v of [person(1).name, person(1).email]) expect(gone[0]!.t).not.toContain(v);
  });

  it("idempotencyDays dapat diatur; run ulang = 0", async () => {
    await mkIdem("a-3-hari", ago(3)); await mkIdem("a-2-hari", ago(2));
    expect((await runIntegrationRetention({ now: NOW, idempotencyDays: 2 })).idempotencyCleared).toBe(1);
    expect((await runIntegrationRetention({ now: NOW, idempotencyDays: 2 })).idempotencyCleared).toBe(0);
  });
});

describe("replay kunci kedaluwarsa (jawaban sudah dibersihkan) aman", () => {
  const creds = () => w.creds;
  const { post } = makeCallers(() => creds());
  const clearRow = async (key: string) => {
    await prisma.apiIdempotency.updateMany({ where: { key }, data: { createdAt: new Date(Date.now() - 8 * DAY) } });
    const r = await runIntegrationRetention({ now: new Date() });
    expect(r.idempotencyCleared).toBeGreaterThanOrEqual(1);
  };
  const rowOf = (key: string) => prisma.apiIdempotency.findFirstOrThrow({ where: { key } });
  const counts = async () => ({ payments: await prisma.payment.count({ where: { externalSource: "web-utama" } }), invoices: await prisma.invoice.count({ where: { externalSource: "web-utama" } }) });

  it("kunci sama + isi sama sesudah dibersihkan: tidak 500, tidak memutar null, tidak ada pembayaran ganda; dijalankan lewat dedupe externalId (200, created semua false) lalu jawaban baru tersimpan", async () => {
    const p = payload();
    const first = await post(p, { idem: "wp:retensi-1" });
    expect(first.status).toBe(201);
    expect((await rowOf("wp:retensi-1")).responseBody).not.toBeNull();
    const base = await counts();
    expect(base).toEqual({ payments: 1, invoices: 1 });
    await clearRow("wp:retensi-1");
    const cleared = await rowOf("wp:retensi-1");
    expect([cleared.state, cleared.responseBody, cleared.responseStatus]).toEqual(["DONE", null, 201]);
    // jawaban lama tak tersisa di basis data
    expect(JSON.stringify(cleared)).not.toContain("budi@example.com");

    const replay = await post(p, { idem: "wp:retensi-1" });
    expect(replay.status).toBe(200);                                       // bukan 201 lama, bukan 500
    expect(replay.res.headers.get("idempotent-replay")).toBeNull();         // bukan putar ulang jawaban beku (tidak ada)
    expect(replay.body).not.toBeNull();
    expect(replay.body.data).toMatchObject({ created: { invoice: false, payment: false, customer: false, product: false }, payment: { externalId: extIdOf(p) } });
    expect(await counts()).toEqual(base);                                   // tidak ganda
    const after = await rowOf("wp:retensi-1");
    expect(after.state).toBe("DONE");
    expect(after.responseBody).not.toBeNull();                              // jawaban baru tersimpan lagi
    expect(after.requestHash).toBe(cleared.requestHash);                    // sidik permintaan tetap
    expect(after.createdAt.getTime()).toBeGreaterThan(Date.now() - 60_000); // jam 7 hari mulai ulang (bukan basi: run retensi berikut tidak menghapusnya lagi)
    expect((await runIntegrationRetention({ now: new Date() })).idempotencyCleared).toBe(0);
    // pengulangan berikutnya memutar jawaban baru itu apa adanya
    const again = await post(p, { idem: "wp:retensi-1" });
    expect([again.status, again.res.headers.get("idempotent-replay")]).toEqual([200, "true"]);
    expect(await counts()).toEqual(base);
  });

  it("kunci sama + isi BERBEDA sesudah dibersihkan: tetap 422 IDEMPOTENCY_KEY_REUSED (requestHash dipertahankan); tidak ada efek samping", async () => {
    const p = payload();
    expect((await post(p, { idem: "wp:retensi-2" })).status).toBe(201);
    await clearRow("wp:retensi-2");
    const base = await counts();
    const other = payload(merge(p as Json, { payment: { amount: 2_000_000, grossAmount: 2_004_440 } }) as Json, orderOf(p));
    const r = await post(other, { idem: "wp:retensi-2" });
    expect([r.status, r.body.error?.code]).toEqual([422, "IDEMPOTENCY_KEY_REUSED"]);
    expect(await counts()).toEqual(base);
    expect((await rowOf("wp:retensi-2")).responseBody).toBeNull(); // masih kosong: tidak diambil alih
  });

  it("penolakan bisnis (4xx) yang jawabannya dibersihkan: kunci yang sama menjalankan ulang dan menolak lagi dengan alasan yang sama (bukan null)", async () => {
    const bad = payload({ registration: { pricing: { totalBill: 9_999_999 } } });
    const first = await post(bad, { idem: "wp:retensi-3" });
    expect([first.status, first.body.error?.reason]).toEqual([422, "PRICE_MISMATCH"]);
    await clearRow("wp:retensi-3");
    const r = await post(bad, { idem: "wp:retensi-3" });
    expect([r.status, r.body.error?.reason, r.res.headers.get("idempotent-replay")]).toEqual([422, "PRICE_MISMATCH", null]);
    expect(await counts()).toEqual({ payments: 0, invoices: 0 });
    expect((await rowOf("wp:retensi-3")).responseBody).not.toBeNull();
  });

  it("dua kiriman SERENTAK dengan kunci kedaluwarsa: tidak ada 500, tidak ada pembayaran ganda", async () => {
    const p = payload();
    expect((await post(p, { idem: "wp:retensi-4" })).status).toBe(201);
    await clearRow("wp:retensi-4");
    const rs = await Promise.all([post(p, { idem: "wp:retensi-4" }), post(p, { idem: "wp:retensi-4" }), post(p, { idem: "wp:retensi-4" })]);
    expect(rs.map((r) => r.status).every((s) => s === 200 || s === 409), JSON.stringify(rs.map((r) => r.status))).toBe(true);
    expect(rs.some((r) => r.status === 200)).toBe(true);
    expect(await counts()).toEqual({ payments: 1, invoices: 1 });
    expect((await rowOf("wp:retensi-4")).state).toBe("DONE");
  });
});

describe("badan yang dikaburkan tidak pernah dikirim ulang; baris yang dibuka kembali mendapat badan baru yang utuh", () => {
  it("Proses ulang atas RESOLVED/DISMISSED ditolak 409 EXCEPTION_NOT_OPEN; badan kabur tidak lolos skema pembayaran; baris OPEN tetap lolos skema", async () => {
    const ev = await seedScenario();
    await runIntegrationRetention({ now: NOW });
    for (const k of ["e1", "e2", "e7"] as const) {
      const err = await reprocessIntegrationException(w.fx.finance, ev[k].id, {}).then(() => null, (e: unknown) => e);
      expect(err, k).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(409);
      expect((err as AppError).extra).toMatchObject({ reason: "EXCEPTION_NOT_OPEN" });
      const row = await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev[k].id } });
      expect(participantPaymentSchema.safeParse(row.requestBody).success, `${k}: badan kabur tidak boleh sah`).toBe(false);
      expect(row.attempts).toBe(1);
    }
    expect(participantPaymentSchema.safeParse((await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.e5.id } })).requestBody).success).toBe(true);
    expect(await prisma.payment.count({ where: { externalSource: "web-utama" } })).toBe(0); // tidak ada yang diproses
  });

  it("daftar & detail Finance tetap terbaca: nama/email tampil sebagai [dikaburkan], nominal/program/ID pesanan tetap", async () => {
    const ev = await seedScenario();
    await runIntegrationRetention({ now: NOW });
    const list = await listIntegrationExceptions(w.fx.finance, { status: "RESOLVED", pageSize: 100 });
    const e1 = list.items.find((i) => i.id === ev.e1.id)!;
    expect(e1).toMatchObject({ participantName: PH, participantEmail: PH, programTitle: "Training of Trainers BNSP", totalBill: 3_250_000, amount: 1_000_000, kind: "dp", status: "RESOLVED", orderId: ev.e1.orderId, canReprocess: false });
    const e4 = list.items.find((i) => i.id === ev.e4.id)!; // 89 hari: belum dikaburkan
    expect(e4).toMatchObject({ participantName: person(4).name, participantEmail: person(4).email });
  });

  it("penolakan baru atas ID yang sama membuka kembali baris kabur dengan badan BARU yang utuh (tanpa penanda); jam 90 hari mulai dari penutupan berikutnya", async () => {
    const e = await mkEvent(61, { status: "RESOLVED", closedAt: ago(100) });
    await runIntegrationRetention({ now: NOW });
    expect(await path(e.id, "{registration,participant,name}")).toBe(PH);
    const fresh = merge(payloadFor(61), { payment: { externalId: e.externalId } }) as Json;
    (fresh.registration as Json).orderId = e.orderId;
    const rec = await recordIntegrationException(prisma, { clientId: w.creds.id, requestId: null, externalId: e.externalId, orderId: e.orderId, requestBody: fresh, error: new AppError("CONFLICT", "Buku ditutup", undefined, { reason: "BOOKS_CLOSED" }), notify: false });
    expect(rec).not.toBeNull();
    const reopened = await prisma.integrationEvent.findUniqueOrThrow({ where: { id: e.id } });
    expect([reopened.status, reopened.resolvedAt]).toEqual(["OPEN", null]);
    expect(await path(e.id, "{registration,participant,name}")).toBe(person(61).name);
    expect(await path(e.id, "{_retensi,keputusan}")).toBeNull();
    // OPEN lagi: run berikutnya tidak menyentuhnya
    expect((await runIntegrationRetention({ now: NOW })).eventsObscured).toBe(0);
    expect(await path(e.id, "{registration,participant,email}")).toBe(person(61).email);
    // ditutup lagi 10 hari lalu: belum; 91 hari lalu: dikaburkan lagi
    await prisma.integrationEvent.update({ where: { id: e.id }, data: { status: "RESOLVED", resolvedAt: ago(10), resolution: "PROCESSED" } });
    expect((await runIntegrationRetention({ now: NOW })).eventsObscured).toBe(0);
    await prisma.integrationEvent.update({ where: { id: e.id }, data: { resolvedAt: ago(91) } });
    expect((await runIntegrationRetention({ now: NOW })).eventsObscured).toBe(1);
    expect(await path(e.id, "{registration,participant,email}")).toBe(PH);
  });
});

describe("tidak menyentuh buku", () => {
  it("sidik md5 tabel buku/jurnal/pembayaran/invoice/pelanggan/kredensial dan neraca saldo identik sebelum dan sesudah run (dengan pembayaran web nyata)", async () => {
    const { post } = makeCallers(() => w.creds);
    for (let i = 0; i < 2; i++) expect((await post(payload(), { idem: `wp:buku-${i}` })).status).toBe(201);
    await seedScenario();
    await prisma.apiIdempotency.updateMany({ where: { key: { startsWith: "wp:buku-" } }, data: { createdAt: ago(30) } });
    const before = await bookFingerprint();
    const r = await runIntegrationRetention({ now: NOW });
    expect(r).toMatchObject({ eventsObscured: 3, idempotencyCleared: 3 }); // 1 dari skenario + 2 pembayaran web nyata
    expect(await bookFingerprint()).toEqual(before);
    expect(await prisma.payment.count()).toBe(2);
  });
});

describe("kegagalan di tengah jalan & pemeriksaan kesehatan", () => {
  it("galat saat menulis: dilempar ulang (skrip keluar ≠ 0) dan satu baris audit berisi galat tercatat; run berikutnya melanjutkan", async () => {
    await seedScenario();
    const broken = { $executeRaw: () => Promise.reject(new Error("koneksi putus (uji)")), auditLog: prisma.auditLog } as unknown as PrismaClient;
    await expect(runIntegrationRetention({ now: NOW }, broken)).rejects.toThrow("koneksi putus (uji)");
    const rows = await audits();
    expect(rows).toHaveLength(1); // kegagalan pun diaudit
    const a = rows[0]!;
    expect(a.after).toMatchObject({ error: "koneksi putus (uji)", eventsObscured: 0, idempotencyCleared: 0 });
    expect(a.summary).toContain("GAGAL");
    expect((await getLastRetentionRun(new Date()))).toMatchObject({ failed: true });
    expect(await runIntegrationRetention({ now: NOW })).toMatchObject({ eventsObscured: 3, idempotencyCleared: 1 });
    expect((await getLastRetentionRun(new Date()))).toMatchObject({ failed: false, eventsObscured: 3, idempotencyCleared: 1 });
  });

  it("getLastRetentionRun: null bila belum pernah; terbaru dipilih; TERLAMBAT hanya bila > 36 jam (tepat 36 jam belum)", async () => {
    expect(await getLastRetentionRun(new Date())).toBeNull();
    await runIntegrationRetention({ now: NOW, dryRun: true });
    expect(await getLastRetentionRun(new Date())).toBeNull(); // dry-run bukan "sudah berjalan"
    await runIntegrationRetention({ now: NOW });
    const last = (await getLastRetentionRun(new Date()))!;
    const at = (h: number) => new Date(last.at.getTime() + h * 3_600_000);
    expect(last).toMatchObject({ eventsObscured: 0, idempotencyCleared: 0, failed: false });
    expect([(await getLastRetentionRun(at(1)))!.stale, (await getLastRetentionRun(at(36)))!.stale, (await getLastRetentionRun(at(36.01)))!.stale]).toEqual([false, false, true]);
    expect((await getLastRetentionRun(at(30)))!.ageHours).toBeCloseTo(30, 5);
  });
});

describe("skrip db:integration-retention (proses nyata)", () => {
  const exec = (env: Record<string, string | undefined>, ...args: string[]) => {
    try {
      return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/integration-retention.ts", ...args], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, ...env }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
    } catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
  };
  const run = (...args: string[]) => exec({}, ...args);
  /**
   * Baris jauh dari batas (200 hari vs 1 hari). Waktu acuan = JAM NYATA (now() basis data), bukan jam aplikasi: proses anak `npx tsx` selalu memakai
   * jam nyata, sedangkan pada mode prestart (TEST_FAKE_TODAY) jam aplikasi tes digeser mundur dan selisihnya dengan jam nyata BERTAMBAH SATU HARI
   * tiap hari (jam palsu tetap 2026-12-28). Memakai Date.now() membuat baris "1 hari" melewati batas 7 hari milik proses anak begitu selisih ≥ 6 hari.
   */
  const farRows = async () => {
    const realNow = (await prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`)[0]!.now;
    const t = (d: number) => new Date(realNow.getTime() - d * DAY);
    await mkEvent(71, { status: "RESOLVED", closedAt: t(200) });
    await mkEvent(72, { status: "RESOLVED", closedAt: t(1) });
    await mkEvent(73, { status: "OPEN", lastSeenAt: t(300) });
    await mkIdem("skrip-lama", t(30), { n: 1 });
    await mkIdem("skrip-baru", t(1), { n: 2 });
  };

  it("--status sebelum pernah berjalan = kode 3; argumen asing / bertentangan = kode 2; --dry-run = kode 0 tanpa mengubah apa pun; run nyata = kode 0, mengubah, dan --status menjadi OK (0)", async () => {
    await farRows();
    const s0 = run("--status");
    expect([s0.code, s0.text]).toEqual([3, expect.stringContaining("BELUM PERNAH")]);
    expect(run("--ngawur").code).toBe(2);
    expect(run("--dry-run", "--status").code).toBe(2);
    const fp = { ev: await md5("integration_events"), idem: await md5("api_idempotency"), audit: await prisma.auditLog.count() };
    const dry = run("--dry-run");
    expect(dry.code, dry.text).toBe(0);
    expect(dry.text).toContain("DRY-RUN");
    expect(dry.text).toMatch(/AKAN dikaburkan 1 pengecualian/);
    expect(dry.text).toMatch(/AKAN dikosongkan 1 jawaban idempotensi/);
    expect({ ev: await md5("integration_events"), idem: await md5("api_idempotency"), audit: await prisma.auditLog.count() }).toEqual(fp);

    const real = run();
    expect(real.code, real.text).toBe(0);
    expect(real.text).toMatch(/dikaburkan 1 pengecualian/);
    expect(real.text).toMatch(/dikosongkan 1 jawaban idempotensi/);
    expect(real.text).not.toMatch(/Retensi \d|example\.com/); // keluaran hanya angka
    const marked = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM integration_events WHERE ("requestBody" -> '_retensi') IS NOT NULL`);
    expect(marked[0]!.n).toBe(1);
    expect(await audits()).toHaveLength(1);
    const again = run();
    expect(again.code).toBe(0);
    expect(again.text).toMatch(/dikaburkan 0 pengecualian.*dikosongkan 0 jawaban/);
    const s1 = run("--status");
    expect([s1.code, s1.text]).toEqual([0, expect.stringContaining("OK")]);
  }, 120_000);

  it("--status: run terakhir lebih tua dari 36 jam = kode 3 TERLAMBAT; run terakhir gagal = kode 3; basis data tak terjangkau = kode 1 (GAGAL) tanpa membocorkan apa pun", async () => {
    // Waktu dari jam BASIS DATA (UTC), bukan jam JS yang bisa digeser mode prod-config: proses anak memakai jam nyata yang sama dengan basis data.
    const mkAudit = (hoursAgo: number, after: Record<string, unknown>) => prisma.$executeRaw`
      INSERT INTO "audit_logs" ("createdAt", "actorEmail", "action", "entityType", "summary", "after")
      VALUES ((now() AT TIME ZONE 'UTC') - make_interval(hours => ${hoursAgo}::int), 'cli:integration-retention', ${RETENTION_AUDIT_ACTION}, 'IntegrationRetention', 'uji', ${JSON.stringify(after)}::jsonb)`;
    await mkAudit(50, { eventsObscured: 4, idempotencyCleared: 9 });
    const late = run("--status");
    expect([late.code, late.text]).toEqual([3, expect.stringContaining("TERLAMBAT")]);
    expect(late.text).toContain("4 pengecualian dikaburkan, 9 jawaban idempotensi dikosongkan");
    await mkAudit(1, { eventsObscured: 0, idempotencyCleared: 0, error: "koneksi putus" });
    const failed = run("--status");
    expect([failed.code, failed.text]).toEqual([3, expect.stringContaining("GAGAL")]);
    await mkAudit(1, { eventsObscured: 2, idempotencyCleared: 1 });
    expect(run("--status").code).toBe(0);
    const down = exec({ DATABASE_URL: "postgresql://trilogika:salah@127.0.0.1:1/tidak_ada" });
    expect([down.code, down.text]).toEqual([1, expect.stringContaining("GAGAL")]);
    expect(down.text).not.toContain("salah@"); // kata sandi koneksi tidak dicetak
  }, 120_000);
});
