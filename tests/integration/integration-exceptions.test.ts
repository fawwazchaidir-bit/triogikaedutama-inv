import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

// Kunci VAPID sungguhan harus ada SEBELUM env() pertama dibaca (notifikasi pengecualian hanya diantrekan bila push aktif).
vi.hoisted(async () => {
  const webpush = (await import("web-push")).default;
  const k = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = k.publicKey;
  process.env.VAPID_PRIVATE_KEY = k.privateKey;
  process.env.VAPID_SUBJECT = "mailto:admin@test.local";
});

/** Sela uji: membuat `processParticipantPayment` (dipanggil "Proses ulang") gagal dengan galat non-bisnis (mis. database mati) tanpa menyentuh jalur mesin. */
const hooks = vi.hoisted(() => ({ failWith: null as null | Error }));
vi.mock("@/server/services/participant-payments", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/server/services/participant-payments")>();
  return {
    ...m,
    processParticipantPayment: (...a: Parameters<typeof m.processParticipantPayment>) => (hooks.failWith ? Promise.reject(hooks.failWith) : m.processParticipantPayment(...a)),
  };
});

/** Sesi pengguna untuk uji route manusia (requireApiUser dibaca dari modul auth/current). */
const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/auth/current", () => ({ requireApiUser: async () => session.user }));

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { lockBooksThrough } from "../helpers/lock";
import { machineCall, type MachineCreds, type MachineReqOpts } from "../helpers/machine";
import { POST } from "@/app/api/integration/v1/participant-payments/route";
import { GET as LIST_ROUTE } from "@/app/api/integration/exceptions/route";
import { POST as REPROCESS_ROUTE } from "@/app/api/integration/exceptions/[id]/reprocess/route";
import { POST as RESOLVE_ROUTE } from "@/app/api/integration/exceptions/[id]/resolve/route";
import { createApiClient, revokeApiClient, updateApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import {
  getIntegrationException, listIntegrationExceptions, reprocessIntegrationException, resolveIntegrationException,
} from "@/server/services/integration-exceptions";
import { participantPaymentSchema, processParticipantPayment } from "@/server/services/participant-payments";
import type { MachinePrincipal } from "@/server/integration/machine-route";
import { drainOutbox, __setPushSenderForTests, type PushSender } from "@/server/services/push";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * FASE 1 — kotak masuk pengecualian integrasi, SISI MANUSIA (keputusan D12–D13): daftar/detail, "Proses ulang", "Tandai selesai".
 * Pengecualian dibuat NYATA lewat route mesin bertanda tangan (penolakan bisnis atas pembayaran peserta), lalu ditangani sebagai Finance/Administrator.
 * Tanggal relatif terhadap hari ini (bukan contoh 2027 di dokumen).
 */
const TODAY = todayIso("Asia/Jakarta");
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const D = (n: number) => addDays(TODAY, -n);
const OPENING = D(60);
const GO_LIVE = D(30);

const BASE = "/api/integration/v1/participant-payments";
let fx: Fixtures;
let acctA: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };

const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
const RANDOM = "6f1c1f0e-5b1a-4e8e-8f58-0a3a6a2c9b11";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
function merge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = v === undefined ? undefined : merge(out[k], v);
  return out as T;
}

/** Payload sah: DP Rp1.000.000 dari total Rp3.250.000 (harga 3.500.000 − diskon 250.000), dibayar D(2) 14:03 WIB. */
function payload(over: Json = {}, orderId: string = randomUUID()): Json {
  const base: Json = {
    registration: {
      orderId, registeredAt: `${D(2)}T13:58:41+07:00`,
      participant: { name: "Budi Santoso", email: "budi@example.com", phone: "08123456789", institution: "PT Maju Jaya" },
      program: { id: 17, title: "Training of Trainers BNSP", scheduleId: 42, scheduleStart: "2027-02-15", scheduleEnd: "2027-02-19" },
      pricing: { programPrice: 3_500_000, discountAmount: 250_000, promoCode: "ALUMNI25", totalBill: 3_250_000 },
    },
    payment: {
      externalId: `midtrans:${orderId}`, kind: "dp", amount: 1_000_000, serviceFee: 4_440, grossAmount: 1_004_440, method: "bank_transfer",
      paidAt: `${D(2)}T14:03:22+07:00`, source: "midtrans", midtrans: { orderId, transactionId: `trx-${orderId.slice(0, 8)}`, transactionStatus: "settlement" },
    },
  };
  return merge(base, over);
}
const orderOf = (p: Json) => (p.registration as { orderId: string }).orderId;
const extIdOf = (p: Json) => (p.payment as { externalId: string }).externalId;

const post = (p: unknown, c: MachineCreds = creds, o: Partial<MachineReqOpts> = {}) => machineCall(POST, c, { path: BASE, json: p, ...o });
const eventOf = (extId: string, clientId?: string) => prisma.integrationEvent.findFirstOrThrow({ where: { externalId: extId, ...(clientId ? { clientId } : {}) } });
const counts = async () => ({
  customers: await prisma.customer.count({ where: { externalSource: "web-utama" } }),
  invoices: await prisma.invoice.count(),
  payments: await prisma.payment.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
const audit = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const outboxFor = (category: string) => prisma.notificationOutbox.findMany({ where: { category }, orderBy: { createdAt: "asc" } });

async function newAccount(code: string, name: string): Promise<string> {
  const coa = await prisma.coaAccount.create({ data: { code, name, type: "ASET", manualEntry: false } });
  const id = (await prisma.cashAccount.create({
    data: { name, kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, id); // akun penerima kredensial wajib akun penampung payment gateway (#108)
  return id;
}

async function useCredential(over: Record<string, unknown> = {}, name = "Web utama — pembayaran peserta"): Promise<typeof creds> {
  const { client, secret } = await createApiClient(fx.admin, {
    name, scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acctA, goLiveDate: GO_LIVE, ...over,
  });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  return { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
}

/** Kirim `p` sementara buku ditutup sampai `lock` → pengecualian BOOKS_CLOSED; buku TETAP tertutup (pemanggil membukanya untuk "memperbaiki"). */
async function rejectByLock(p: Json = payload(), c: MachineCreds = creds, lock = D(2)) {
  await lockBooksThrough(lock);
  const r = await post(p, c);
  expect(r.status).toBe(409);
  expect(r.body.error?.reason).toBe("BOOKS_CLOSED");
  return { p, ev: await eventOf(extIdOf(p), (c as { id?: string }).id) };
}

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  acctA = await newAccount("1-1210", "Midtrans (dalam penyelesaian)");
  creds = await useCredential();
  hooks.failWith = null;
});
afterEach(() => { vi.restoreAllMocks(); __setPushSenderForTests(null); });

// ───────────────────────────── Daftar & detail ─────────────────────────────

describe("daftar pengecualian: filter, kata kunci, paginasi, hitungan tab, dan isi DTO", () => {
  it("kosong → daftar kosong dan hitungan nol; DTO memuat nama/email/program/nominal/alasan/pesan/percobaan/waktu", async () => {
    expect(await listIntegrationExceptions(fx.finance, {})).toEqual({ items: [], total: 0, page: 1, pageSize: 25, pageCount: 1, counts: { OPEN: 0, RESOLVED: 0, DISMISSED: 0 } });

    const { p, ev } = await rejectByLock();
    const page = await listIntegrationExceptions(fx.finance, {});
    expect(page).toMatchObject({ total: 1, page: 1, pageCount: 1, counts: { OPEN: 1, RESOLVED: 0, DISMISSED: 0 } });
    const it0 = page.items[0]!;
    expect(it0).toMatchObject({
      id: ev.id, status: "OPEN", reason: "BOOKS_CLOSED", reasonLabel: "Buku periode sudah ditutup", fixableInFms: true,
      orderId: orderOf(p), externalId: extIdOf(p), clientId: creds.id, clientName: "Web utama — pembayaran peserta", clientRevoked: false,
      participantName: "Budi Santoso", participantEmail: "budi@example.com", programTitle: "Training of Trainers BNSP",
      kind: "dp", amount: 1_000_000, totalBill: 3_250_000, paidAt: `${D(2)}T14:03:22+07:00`,
      attempts: 1, resolvedAt: null, resolvedByName: null, resolution: null, resolutionNote: null, invoiceId: null, invoiceNumber: null, canReprocess: true,
    });
    expect(it0.message).toContain("Buku sudah ditutup");
    expect(it0.cause).toMatch(/periode/);
    expect(it0.fix).toMatch(/Tutup Buku/);
    expect(it0.firstSeenAt).toBe(ev.firstSeenAt.toISOString());
    expect(it0.lastSeenAt).toBe(ev.lastSeenAt.toISOString());
  });

  it("DTO tidak membawa data pribadi/keuangan berlebih: tanpa telepon, instansi, kode promo, biaya layanan, ID transaksi, atau badan permintaan mentah", async () => {
    await rejectByLock();
    const json = JSON.stringify(await listIntegrationExceptions(fx.admin, {}));
    for (const leak of ["08123456789", "PT Maju Jaya", "ALUMNI25", "trx-", "1004440", "serviceFee", "grossAmount", "transactionId", "requestBody", "phone", "institution", "promoCode"]) {
      expect(json, leak).not.toContain(leak);
    }
    const one = JSON.stringify(await getIntegrationException(fx.admin, (await prisma.integrationEvent.findFirstOrThrow()).id));
    for (const leak of ["08123456789", "PT Maju Jaya", "ALUMNI25", "trx-", "requestBody"]) expect(one, leak).not.toContain(leak);
  });

  it("filter status & hitungan per tab: OPEN / RESOLVED / DISMISSED; hitungan tidak ikut filter alasan/kata kunci", async () => {
    const a = await rejectByLock(payload());
    const b = await rejectByLock(payload());
    const c = await rejectByLock(payload());
    await resolveIntegrationException(fx.finance, b.ev.id, { reason: "Dicatat manual" });
    await lockBooksThrough(null);
    await reprocessIntegrationException(fx.finance, c.ev.id, {});

    const open = await listIntegrationExceptions(fx.finance, { status: "OPEN" });
    expect(open.items.map((i) => i.id)).toEqual([a.ev.id]);
    expect((await listIntegrationExceptions(fx.finance, { status: "DISMISSED" })).items.map((i) => i.id)).toEqual([b.ev.id]);
    expect((await listIntegrationExceptions(fx.finance, { status: "RESOLVED" })).items.map((i) => i.id)).toEqual([c.ev.id]);
    expect((await listIntegrationExceptions(fx.finance, {})).total).toBe(3);
    const filtered = await listIntegrationExceptions(fx.finance, { status: "OPEN", q: "tidak-ada-yang-cocok" });
    expect(filtered.total).toBe(0);
    expect(filtered.counts).toEqual({ OPEN: 1, RESOLVED: 1, DISMISSED: 1 });
  });

  it("filter alasan: hanya baris dengan alasan itu", async () => {
    const a = await rejectByLock(payload()); // BOOKS_CLOSED
    await lockBooksThrough(null);
    const mismatch = payload({ registration: { pricing: { totalBill: 999_999 } } });
    expect((await post(mismatch)).body.error?.reason).toBe("PRICE_MISMATCH");
    const byReason = async (reason: string) => (await listIntegrationExceptions(fx.finance, { reason })).items.map((i) => i.externalId);
    expect(await byReason("BOOKS_CLOSED")).toEqual([extIdOf(a.p)]);
    expect(await byReason("PRICE_MISMATCH")).toEqual([extIdOf(mismatch)]);
    expect(await byReason("OVERPAYMENT")).toEqual([]);
  });

  it("kata kunci: nama/email peserta, judul program, ID pesanan, dan ID pembayaran; tanpa membedakan huruf; karakter LIKE (%, _) tidak menjadi wildcard", async () => {
    const budi = await rejectByLock(payload());
    const siti = await rejectByLock(payload({ registration: { participant: { name: "Siti Rahma", email: "siti.rahma@kampus.ac.id" }, program: { id: 18, title: "Pelatihan Barista Dasar" } } }));
    const q = async (text: string) => (await listIntegrationExceptions(fx.finance, { q: text })).items.map((i) => i.id).sort();
    expect(await q("BUDI sant")).toEqual([budi.ev.id]);
    expect(await q("SITI.RAHMA@kampus")).toEqual([siti.ev.id]);
    expect(await q("barista")).toEqual([siti.ev.id]);
    expect(await q(orderOf(siti.p).slice(0, 8))).toEqual([siti.ev.id]);
    expect(await q(extIdOf(budi.p))).toEqual([budi.ev.id]);
    expect(await q("example.com")).toEqual([budi.ev.id]);
    expect(await q("%")).toEqual([]);
    expect(await q("_")).toEqual([]);
    expect(await q("B_di")).toEqual([]); // "_" bukan satu karakter bebas
    expect(await q("Training")).toEqual([budi.ev.id]);
  });

  it("paginasi: ukuran halaman, jumlah halaman, tanpa tumpang tindih; urutan = penolakan terakhir paling baru dulu", async () => {
    const evs = [];
    for (let i = 0; i < 5; i++) evs.push((await rejectByLock(payload())).ev);
    // waktu terakhir ditata eksplisit agar urutan tidak bergantung pada kecepatan tes
    for (const [i, ev] of evs.entries()) await prisma.integrationEvent.update({ where: { id: ev.id }, data: { lastSeenAt: new Date(Date.parse(`${D(1)}T10:00:00Z`) + i * 60_000) } });
    const p1 = await listIntegrationExceptions(fx.finance, { pageSize: 2, page: 1 });
    const p2 = await listIntegrationExceptions(fx.finance, { pageSize: 2, page: 2 });
    const p3 = await listIntegrationExceptions(fx.finance, { pageSize: 2, page: 3 });
    expect([p1.total, p1.pageCount, p1.pageSize, p2.page, p3.items.length]).toEqual([5, 3, 2, 2, 1]);
    expect([...p1.items, ...p2.items, ...p3.items].map((i) => i.id)).toEqual([...evs].reverse().map((e) => e.id));
    expect((await listIntegrationExceptions(fx.finance, { pageSize: 2, page: 9 })).items).toEqual([]);
  });

  it("parameter URL: kosong dianggap tidak diisi; tersebar sebagai string; nilai tidak sah → 422", async () => {
    await rejectByLock();
    const viaUrl = Object.fromEntries(new URLSearchParams("status=&reason=&q=&page=1&pageSize=10"));
    expect((await listIntegrationExceptions(fx.finance, viaUrl)).total).toBe(1);
    expect((await listIntegrationExceptions(fx.finance, Object.fromEntries(new URLSearchParams("status=OPEN&page=1")))).total).toBe(1);
    for (const bad of [{ status: "SEMUA" }, { page: "0" }, { page: "abc" }, { pageSize: "101" }, { q: "x".repeat(101) }]) {
      expect((await err(listIntegrationExceptions(fx.finance, bad))).status, JSON.stringify(bad)).toBe(422);
    }
  });

  it("detail: satu butir; id tak dikenal → 404; bukan uuid → 422", async () => {
    const { ev } = await rejectByLock();
    expect(await getIntegrationException(fx.finance, ev.id)).toMatchObject({ id: ev.id, reason: "BOOKS_CLOSED", status: "OPEN" });
    expect((await err(getIntegrationException(fx.finance, RANDOM))).status).toBe(404);
    expect((await err(getIntegrationException(fx.finance, "bukan-uuid"))).status).toBe(422);
  });

  it("alasan yang tidak dikenal katalog tetap tampil dengan keterangan cadangan (tidak pernah kosong)", async () => {
    const { ev } = await rejectByLock();
    await prisma.integrationEvent.update({ where: { id: ev.id }, data: { reason: "ALASAN_BARU" } });
    expect(await getIntegrationException(fx.finance, ev.id)).toMatchObject({ reason: "ALASAN_BARU", reasonLabel: "Ditolak (ALASAN_BARU)" });
    const dto = await getIntegrationException(fx.finance, ev.id);
    expect(dto.cause.length).toBeGreaterThan(10);
    expect(dto.fix.length).toBeGreaterThan(10);
  });

  it("badan tersimpan yang rusak tidak merusak daftar (pembaca toleran)", async () => {
    const { ev } = await rejectByLock();
    await prisma.integrationEvent.update({ where: { id: ev.id }, data: { requestBody: { aneh: true } } });
    expect((await listIntegrationExceptions(fx.finance, {})).items[0]).toMatchObject({ participantName: null, participantEmail: null, programTitle: null, amount: null, kind: null, paidAt: null, totalBill: null });
  });
});

// ───────────────────────────── Proses ulang: sukses ─────────────────────────────

describe("proses ulang berhasil setelah penyebabnya diperbaiki", () => {
  it("BUKU DITUTUP lalu dibuka → invoice terbit + pembayaran tercatat atas nama pengguna-sistem; baris RESOLVED/PROCESSED atas nama Finance; audit tindakan manusia", async () => {
    const { p, ev } = await rejectByLock();
    const before = await counts();
    expect(before).toMatchObject({ invoices: 0, payments: 0 });
    await lockBooksThrough(null); // penyebab diperbaiki
    const requestId = randomUUID();
    const out = await reprocessIntegrationException(fx.finance, ev.id, { requestId });

    expect(out.alreadyRecorded).toBe(false);
    expect(out.invoiceNumber).toBe("00434");
    expect(out.exception).toMatchObject({
      id: ev.id, status: "RESOLVED", resolution: "PROCESSED", resolvedByName: "Finance Uji", invoiceId: out.invoiceId, invoiceNumber: "00434", canReprocess: false, attempts: 1,
    });
    expect(out.exception.resolvedAt).not.toBeNull();
    const row = await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED", resolvedById: fx.finance.userId, invoiceId: out.invoiceId });

    const inv = await prisma.invoice.findUniqueOrThrow({ where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderOf(p) } } });
    expect(inv).toMatchObject({ id: out.invoiceId, status: "ISSUED", number: "00434", paidAmount: 1_000_000n, balanceAmount: 2_250_000n, createdById: creds.systemUserId });
    const pay = await prisma.payment.findFirstOrThrow({ where: { externalSource: "web-utama", externalRef: extIdOf(p) } });
    expect(pay).toMatchObject({ invoiceId: inv.id, amount: 1_000_000n, cashAccountId: acctA, recordedById: creds.systemUserId, entryType: "PAYMENT" });
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1, customers: 1 });

    // jejak manusia (atomik dengan pembayarannya) + jejak mesin via=reprocess dengan requestId yang sama
    const [human] = await audit("integration.exception.reprocess");
    expect(human).toMatchObject({ actorId: fx.finance.userId, entityType: "IntegrationEvent", entityId: ev.id });
    expect(human!.after).toMatchObject({ requestId, status: "RESOLVED", alreadyRecorded: false, invoiceId: out.invoiceId, invoiceNumber: "00434", externalId: extIdOf(p), orderId: orderOf(p), clientId: creds.id });
    expect(human!.before).toMatchObject({ status: "OPEN", reason: "BOOKS_CLOSED", attempts: 1 });
    expect((await audit("integration.participant-payment.recorded"))[0]!.after).toMatchObject({ via: "reprocess", requestId });
    expect(await audit("integration.exception.reprocess_failed")).toHaveLength(0);
  });

  it("Administrator juga dapat memproses ulang; resolvedById = Administrator", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    const out = await reprocessIntegrationException(fx.admin, ev.id, undefined);
    expect(out.exception).toMatchObject({ status: "RESOLVED", resolvedByName: "Admin Uji" });
    expect((await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).resolvedById).toBe(fx.admin.userId);
  });

  it("AKUN PENERIMA belum diatur → diatur oleh Administrator → proses ulang mencatat ke akun itu (konfigurasi TERKINI kredensial dipakai)", async () => {
    const bare = await useCredential({ receivingCashAccountId: null, goLiveDate: null }, "Tanpa pengaturan");
    const p = payload();
    expect((await post(p, bare)).body.error?.reason).toBe("ACCOUNT_NOT_CONFIGURED");
    const ev = await eventOf(extIdOf(p), bare.id);
    expect((await err(reprocessIntegrationException(fx.finance, ev.id, {})))).toMatchObject({ status: 409, extra: { reason: "ACCOUNT_NOT_CONFIGURED" } });
    expect(await prisma.payment.count()).toBe(0);

    const target = await newAccount("1-1211", "Midtrans cadangan");
    await updateApiClient(fx.admin, bare.id, { receivingCashAccountId: target, goLiveDate: GO_LIVE });
    const out = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(out.exception.status).toBe("RESOLVED");
    expect((await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(p) } })).cashAccountId).toBe(target);
  });

  it("penomoran invoice belum dikonfirmasi → dikonfirmasi → proses ulang berhasil", async () => {
    const p = payload();
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: null } });
    expect((await post(p)).body.error?.reason).toBe("NUMBERING_NOT_CONFIRMED");
    const ev = await eventOf(extIdOf(p));
    expect(await err(reprocessIntegrationException(fx.finance, ev.id, {}))).toMatchObject({ status: 409, extra: { reason: "NUMBERING_NOT_CONFIRMED" } });
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: new Date() } });
    const out = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(out.invoiceNumber).toBe("00434");
  });

  it("event berikutnya untuk pesanan yang sama (mis. pembayaran penuh setelah DP ditolak karena buku ditutup) memakai invoice yang sudah ada", async () => {
    const first = payload();
    expect((await post(first)).status).toBe(201);
    const second = payload({ payment: { kind: "dp", amount: 500_000, serviceFee: 0, grossAmount: 500_000, externalId: `midtrans:${randomUUID()}`, paidAt: `${D(1)}T09:00:00+07:00`, midtrans: { transactionId: `trx-${randomUUID().slice(0, 8)}` } } }, orderOf(first));
    await lockBooksThrough(D(1));
    expect((await post(second)).body.error?.reason).toBe("BOOKS_CLOSED");
    await lockBooksThrough(null);
    const ev = await eventOf(extIdOf(second));
    expect(ev.invoiceId).not.toBeNull(); // sudah menautkan invoice pesanan (invoice dari event pertama)
    const out = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(out.invoiceId).toBe(ev.invoiceId);
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: out.invoiceId } });
    expect(inv).toMatchObject({ paidAmount: 1_500_000n, balanceAmount: 1_750_000n });
    expect(await prisma.invoice.count()).toBe(1);
  });

  it("pembayaran ternyata SUDAH tercatat (baris masih OPEN) → alreadyRecorded, tidak dicatat dua kali, baris ditutup, audit tetap ditulis", async () => {
    const { p, ev } = await rejectByLock();
    await lockBooksThrough(null);
    const first = await reprocessIntegrationException(fx.finance, ev.id, {});
    await prisma.integrationEvent.update({ where: { id: ev.id }, data: { status: "OPEN", resolvedAt: null, resolvedById: null, resolution: null } }); // dibuka kembali (mis. penolakan baru web)
    const again = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(again).toMatchObject({ alreadyRecorded: true, invoiceId: first.invoiceId });
    expect(again.exception.status).toBe("RESOLVED");
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
    const humans = await audit("integration.exception.reprocess");
    expect(humans).toHaveLength(2);
    expect(humans[1]!.after).toMatchObject({ alreadyRecorded: true });
    expect(await prisma.payment.count({ where: { externalRef: extIdOf(p) } })).toBe(1);
  });

  it("dua Finance menekan Proses ulang bersamaan: pembayaran & invoice tetap satu; tidak ada galat 500", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    const settled = await Promise.allSettled([reprocessIntegrationException(fx.finance, ev.id, {}), reprocessIntegrationException(fx.admin, ev.id, {})]);
    const ok = settled.filter((s): s is PromiseFulfilledResult<Awaited<ReturnType<typeof reprocessIntegrationException>>> => s.status === "fulfilled");
    const failed = settled.filter((s): s is PromiseRejectedResult => s.status === "rejected");
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(ok.filter((s) => !s.value.alreadyRecorded)).toHaveLength(1); // tepat satu yang benar-benar mencatat
    for (const f of failed) expect(f.reason).toMatchObject({ status: 409, extra: { reason: "EXCEPTION_NOT_OPEN" } }); // keduluan: bukan 500
    expect(await counts()).toMatchObject({ invoices: 1, payments: 1 });
    expect((await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).status).toBe("RESOLVED");
  });

  it("proses ulang yang berhasil tidak mengirim notifikasi pengecualian baru", async () => {
    await prisma.pushSubscription.create({ data: { userId: fx.finance.userId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg", label: "Chrome" } });
    const { ev } = await rejectByLock();
    expect(await outboxFor("integration.exception")).toHaveLength(1); // penolakan asli
    await lockBooksThrough(null);
    await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(await outboxFor("integration.exception")).toHaveLength(1);
  });

  it("kait afterSuccess atomik dengan pemrosesan: bila gagal, tak ada pelanggan/invoice/nomor/pembayaran yang tersimpan dan baris tetap OPEN", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    const c = await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } });
    const principal: MachinePrincipal = { clientId: c.id, keyId: c.keyId, name: c.name, scopes: ["participant-payments:write"], ip: null, userAgent: null, requestId: randomUUID() };
    const before = await counts();
    const boom = new Error("kait gagal");
    const e = await processParticipantPayment(prisma, participantPaymentSchema.parse(ev.requestBody), {
      principal, via: "reprocess", resolvedById: fx.finance.userId, afterSuccess: async () => { throw boom; },
    }).then(() => null, (x: unknown) => x);
    expect(e).toBe(boom);
    expect(await counts()).toEqual(before);
    expect((await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).status).toBe("OPEN");
  });
});

describe("kait afterSuccess pada jalur 'sudah tercatat' (200)", () => {
  it("bila kait gagal, penutupan baris dan audit duplikat ikut dibatalkan (atomik); bila berhasil, dipanggil dengan hasil 200", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    await reprocessIntegrationException(fx.finance, ev.id, {});
    await prisma.integrationEvent.update({ where: { id: ev.id }, data: { status: "OPEN", resolvedAt: null, resolvedById: null, resolution: null } });
    const c = await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } });
    const principal: MachinePrincipal = { clientId: c.id, keyId: c.keyId, name: c.name, scopes: ["participant-payments:write"], ip: null, userAgent: null, requestId: randomUUID() };
    const input = participantPaymentSchema.parse(ev.requestBody);
    const auditsBefore = (await audit("integration.participant-payment.duplicate")).length;

    const boom = new Error("kait gagal pada jalur 200");
    const e = await processParticipantPayment(prisma, input, { principal, via: "reprocess", resolvedById: fx.finance.userId, afterSuccess: async () => { throw boom; } }).then(() => null, (x: unknown) => x);
    expect(e).toBe(boom);
    expect((await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).status).toBe("OPEN"); // penutupan dibatalkan
    expect((await audit("integration.participant-payment.duplicate")).length).toBe(auditsBefore);

    const seen: number[] = [];
    const ok = await processParticipantPayment(prisma, input, { principal, via: "reprocess", resolvedById: fx.finance.userId, afterSuccess: async (_tx, r) => { seen.push(r.status); } });
    expect(ok.status).toBe(200);
    expect(seen).toEqual([200]);
    expect((await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).status).toBe("RESOLVED");
  });
});

// ───────────────────────────── Proses ulang: gagal ─────────────────────────────

describe("proses ulang yang gagal: tetap OPEN, percobaan naik, pesan baru, galat asli dilempar ulang", () => {
  it("penyebab belum diperbaiki → galat bisnis asli (409 BOOKS_CLOSED); attempts 2, lastSeenAt & pesan diperbarui; tidak ada yang tersimpan; tanpa notifikasi baru", async () => {
    await prisma.pushSubscription.create({ data: { userId: fx.admin.userId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg", label: "Chrome" } });
    const { ev } = await rejectByLock(payload(), creds, D(2));
    await lockBooksThrough(D(1)); // alasan sama, pesan berbeda (tanggal kunci)
    const before = await counts();
    const requestId = randomUUID();
    const e = await err(reprocessIntegrationException(fx.finance, ev.id, { requestId }));
    expect(e).toBeInstanceOf(AppError);
    expect(e).toMatchObject({ status: 409, code: "CONFLICT", extra: { reason: "BOOKS_CLOSED" } });
    expect(e.message).toContain(D(1));

    const row = await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } });
    expect(row).toMatchObject({ status: "OPEN", attempts: 2, reason: "BOOKS_CLOSED", message: e.message, lastRequestId: requestId, resolvedAt: null, resolvedById: null, resolution: null });
    // Mode prestart (TEST_FAKE_TODAY): jam aplikasi dipalsukan sedangkan DEFAULT now() di basis data tetap nyata, jadi lastSeenAt awal (basis data) dan
    // yang diperbarui (aplikasi) berasal dari dua jam berbeda dan urutannya tidak bermakna. Di semua mode lain assertion ini berlaku penuh.
    if (!process.env.TEST_FAKE_TODAY) expect(row.lastSeenAt.getTime()).toBeGreaterThanOrEqual(ev.lastSeenAt.getTime());
    expect(row.message).not.toBe(ev.message);
    expect(row.firstSeenAt.getTime()).toBe(ev.firstSeenAt.getTime());
    expect(await counts()).toEqual(before); // rollback total: tidak ada pelanggan/invoice/nomor/pembayaran
    expect(await outboxFor("integration.exception")).toHaveLength(1); // hanya penolakan asli; proses ulang yang gagal lagi tidak membunyikan notifikasi baru

    const [failed] = await audit("integration.exception.reprocess_failed");
    expect(failed).toMatchObject({ actorId: fx.finance.userId, entityId: ev.id });
    expect(failed!.after).toMatchObject({ requestId, reason: "BOOKS_CLOSED", attempts: 2, externalId: ev.externalId });
    expect(await audit("integration.exception.reprocess")).toHaveLength(0);

    // percobaan ke-3 menaikkan lagi
    await err(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect((await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).attempts).toBe(3);
  });

  it("alasan berubah antar percobaan: baris memuat alasan & pesan TERBARU (di luar daftar pun tampil: BEFORE_GO_LIVE); setelah diperbaiki → sukses", async () => {
    const { p, ev } = await rejectByLock();
    await lockBooksThrough(null);
    await prisma.apiClient.update({ where: { id: creds.id }, data: { goLiveDate: new Date(`${D(1)}T00:00:00Z`) } }); // go-live digeser melewati tanggal pembayaran
    const e = await err(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect(e).toMatchObject({ status: 422, extra: { reason: "BEFORE_GO_LIVE" } });
    const dto = await getIntegrationException(fx.finance, ev.id);
    expect(dto).toMatchObject({ status: "OPEN", reason: "BEFORE_GO_LIVE", reasonLabel: "Pembayaran sebelum tanggal go-live", attempts: 2, message: e.message, canReprocess: true });

    await prisma.apiClient.update({ where: { id: creds.id }, data: { goLiveDate: new Date(`${GO_LIVE}T00:00:00Z`) } });
    const out = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(out.exception).toMatchObject({ status: "RESOLVED", attempts: 2 });
    expect(await prisma.payment.count({ where: { externalRef: extIdOf(p) } })).toBe(1);
  });

  it("isi yang sama ditolak lagi (PRICE_MISMATCH): perbaikan ada di web — Proses ulang gagal dengan alasan yang sama, bukan diam-diam berhasil", async () => {
    const bad = payload({ registration: { pricing: { totalBill: 999_999 } } });
    expect((await post(bad)).body.error?.reason).toBe("PRICE_MISMATCH");
    const ev = await eventOf(extIdOf(bad));
    expect((await getIntegrationException(fx.finance, ev.id)).fixableInFms).toBe(false);
    expect(await err(reprocessIntegrationException(fx.finance, ev.id, {}))).toMatchObject({ status: 422, extra: { reason: "PRICE_MISMATCH" } });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 2 });
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0 });
  });

  it("galat NON-bisnis (bukan AppError) dilempar apa adanya dan TIDAK menaikkan percobaan", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    const boom = new Error("koneksi database putus");
    hooks.failWith = boom;
    expect(await err(reprocessIntegrationException(fx.finance, ev.id, {}))).toBe(boom);
    hooks.failWith = null;
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 1 });
    expect(await audit("integration.exception.reprocess_failed")).toHaveLength(0);
  });

  it("badan tersimpan tidak lagi sah / tidak cocok dengan catatannya → 422 STORED_PAYLOAD_INVALID, tidak diproses, percobaan tidak naik", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    await prisma.integrationEvent.update({ where: { id: ev.id }, data: { requestBody: { rusak: true } } });
    expect(await err(reprocessIntegrationException(fx.finance, ev.id, {}))).toMatchObject({ status: 422, extra: { reason: "STORED_PAYLOAD_INVALID" } });
    // badan sah tetapi untuk pembayaran lain (ID tidak cocok dengan baris)
    const other = payload();
    await prisma.integrationEvent.update({ where: { id: ev.id }, data: { requestBody: JSON.parse(JSON.stringify(other)) } });
    expect(await err(reprocessIntegrationException(fx.finance, ev.id, {}))).toMatchObject({ status: 422, extra: { reason: "STORED_PAYLOAD_INVALID" } });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 1 });
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0 });
  });

  it("requestId tidak sah → 422; id tidak ditemukan → 404", async () => {
    const { ev } = await rejectByLock();
    expect((await err(reprocessIntegrationException(fx.finance, ev.id, { requestId: "bukan-uuid" }))).status).toBe(422);
    expect((await err(reprocessIntegrationException(fx.finance, RANDOM, {}))).status).toBe(404);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ attempts: 1 });
  });
});

// ───────────────────────────── Kredensial dicabut ─────────────────────────────

describe("kredensial dicabut", () => {
  it("proses ulang ditolak 409 CLIENT_REVOKED; tidak ada yang berubah; DTO menandai canReprocess=false; Tandai selesai tetap bisa", async () => {
    const { p, ev } = await rejectByLock();
    await lockBooksThrough(null);
    await revokeApiClient(fx.admin, creds.id, { reason: "Kunci bocor, diganti baru" });
    const before = await counts();
    const e = await err(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect(e).toMatchObject({ status: 409, code: "CONFLICT", extra: { reason: "CLIENT_REVOKED" } });
    expect(e.message).toContain("dicabut");
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 1 });
    expect(await audit("integration.exception.reprocess_failed")).toHaveLength(0);

    const dto = (await listIntegrationExceptions(fx.finance, { status: "OPEN" })).items[0]!;
    expect(dto).toMatchObject({ clientRevoked: true, canReprocess: false });

    const done = await resolveIntegrationException(fx.finance, ev.id, { reason: "Kredensial dicabut; dicatat manual" });
    expect(done).toMatchObject({ status: "DISMISSED", resolution: "DISMISSED" });
    expect(await prisma.payment.count({ where: { externalRef: extIdOf(p) } })).toBe(0);
  });

  it("hanya baris milik kredensial yang dicabut yang terkunci; baris kredensial lain tetap dapat diproses ulang", async () => {
    const acctB = await newAccount("1-1212", "Midtrans B");
    const credB = await useCredential({ receivingCashAccountId: acctB }, "Web B");
    const a = await rejectByLock(payload(), creds);
    const b = await rejectByLock(payload(), credB);
    await lockBooksThrough(null);
    await revokeApiClient(fx.admin, creds.id, { reason: "Dicabut untuk uji" });
    const list = (await listIntegrationExceptions(fx.finance, {})).items;
    expect(list.find((i) => i.id === a.ev.id)).toMatchObject({ clientRevoked: true, canReprocess: false });
    expect(list.find((i) => i.id === b.ev.id)).toMatchObject({ clientRevoked: false, canReprocess: true });
    expect((await err(reprocessIntegrationException(fx.finance, a.ev.id, {}))).extra).toMatchObject({ reason: "CLIENT_REVOKED" });
    expect((await reprocessIntegrationException(fx.finance, b.ev.id, {})).exception.status).toBe("RESOLVED");
  });
});

// ───────────────────────────── Hak kredensial diperiksa ulang saat Proses ulang (R7-C7(a)) ─────────────────────────────

describe("R7-C7(a): Proses ulang memeriksa ulang hak kredensial (scope, aktif, akun penerima, go-live), bukan hanya saat event pertama", () => {
  /** Keadaan yang TIDAK boleh berubah oleh penolakan tanpa efek samping: baris kotak apa adanya, hitungan data, audit "gagal". */
  const snapshot = async (evId: string) => ({
    counts: await counts(), ev: await prisma.integrationEvent.findUniqueOrThrow({ where: { id: evId } }),
    failedAudits: (await audit("integration.exception.reprocess_failed")).length, humanAudits: (await audit("integration.exception.reprocess")).length,
  });

  it("scope participant-payments:write dicabut sesudah pengecualian tercatat → 409 CLIENT_SCOPE_MISSING (pesan Indonesia), TANPA efek samping; DTO canReprocess=false; scope dikembalikan → Proses ulang berhasil", async () => {
    const { p, ev } = await rejectByLock();
    await lockBooksThrough(null);
    await updateApiClient(fx.admin, creds.id, { scopes: ["participant-payments:read"] });
    const before = await snapshot(ev.id);

    const e = await err(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect(e).toMatchObject({ status: 409, code: "CONFLICT", extra: { reason: "CLIENT_SCOPE_MISSING" } });
    expect(e.message).toMatch(/tidak memiliki izin \(scope\) participant-payments:write/);
    expect(e.message).toMatch(/Tandai selesai/);
    expect(await snapshot(ev.id), "tidak ada percobaan + 1, pesan, alasan, audit gagal, invoice, pembayaran, atau nomor yang berubah").toEqual(before);

    const dto = (await listIntegrationExceptions(fx.finance, { status: "OPEN" })).items[0]!;
    expect(dto).toMatchObject({ clientRevoked: false, clientScopeMissing: true, canReprocess: false, reason: "BOOKS_CLOSED", attempts: 1 });
    // Scope dikembalikan → berhasil seperti biasa.
    await updateApiClient(fx.admin, creds.id, { scopes: ["participant-payments:write", "participant-payments:read"] });
    expect((await listIntegrationExceptions(fx.finance, { status: "OPEN" })).items[0]).toMatchObject({ clientScopeMissing: false, canReprocess: true });
    const ok = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(ok.exception).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED" });
    expect(await prisma.payment.count({ where: { externalRef: extIdOf(p) } })).toBe(1);
  });

  it("scope dicabut di SELA pembacaan baris dan pemrosesan (balapan): pagar di dalam transaksi menolak CLIENT_SCOPE_MISSING; tidak ada invoice/pembayaran/pelanggan/produk/nomor yang tersisa", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    const principal: MachinePrincipal = { clientId: creds.id, keyId: "x", name: "Web utama", scopes: ["participant-payments:write"], ip: null, userAgent: null, requestId: randomUUID() };
    await updateApiClient(fx.admin, creds.id, { scopes: ["participant-payments:read"] });
    const before = await counts();
    const input = participantPaymentSchema.parse(ev.requestBody);
    const e = await err(processParticipantPayment(prisma, input, { principal, via: "reprocess", resolvedById: fx.finance.userId }));
    expect(e).toMatchObject({ extra: { reason: "CLIENT_SCOPE_MISSING" } });
    expect(await counts()).toEqual(before);
    expect(await prisma.product.count({ where: { code: { startsWith: "WEB-" } } })).toBe(0);
    // Jalur mesin tidak terpengaruh pagar ini (lapisan mesin sendiri yang memeriksa scope): via "machine" tidak memeriksa scope di dalam transaksi.
    const ok = await processParticipantPayment(prisma, input, { principal });
    expect(ok.status).toBe(201);
  });

  it("go-live digeser melewati tanggal bayar sesudah pengecualian → Proses ulang ditolak BEFORE_GO_LIVE (diperiksa dari pengaturan kredensial SAAT ini), percobaan + 1, tanpa invoice; go-live dikembalikan → berhasil", async () => {
    const { p, ev } = await rejectByLock();
    await lockBooksThrough(null);
    await updateApiClient(fx.admin, creds.id, { goLiveDate: D(1) });
    const e = await err(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect(e.extra).toMatchObject({ reason: "BEFORE_GO_LIVE" });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 2, reason: "BEFORE_GO_LIVE" });
    expect(await prisma.invoice.count()).toBe(0);
    await updateApiClient(fx.admin, creds.id, { goLiveDate: GO_LIVE });
    expect((await reprocessIntegrationException(fx.finance, ev.id, {})).exception.status).toBe("RESOLVED");
    expect(await prisma.payment.count({ where: { externalRef: extIdOf(p) } })).toBe(1);
  });

  it("akun penerima dikosongkan, atau dialihkan ke rekening BUKAN akun penampung (#108), sesudah pengecualian → Proses ulang ditolak ACCOUNT_NOT_CONFIGURED tanpa invoice/pembayaran; akun penampung dipulihkan → berhasil", async () => {
    const { p, ev } = await rejectByLock();
    await lockBooksThrough(null);
    await updateApiClient(fx.admin, creds.id, { receivingCashAccountId: null });
    const none = await err(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect(none.extra).toMatchObject({ reason: "ACCOUNT_NOT_CONFIGURED" });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 2, reason: "ACCOUNT_NOT_CONFIGURED" });

    // Kredensial lama beralamat rekening biasa (mis. data sebelum aturan #108): disimulasikan langsung di DB karena layanan menolaknya saat disimpan.
    await prisma.apiClient.update({ where: { id: creds.id }, data: { receivingCashAccountId: fx.bankAcctId } });
    const plain = await err(reprocessIntegrationException(fx.finance, ev.id, {}));
    expect(plain.extra).toMatchObject({ reason: "ACCOUNT_NOT_CONFIGURED" });
    expect(plain.message).toMatch(/bukan akun penampung/);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 3 });
    expect(await prisma.invoice.count()).toBe(0);
    expect(await prisma.payment.count()).toBe(0);

    await prisma.apiClient.update({ where: { id: creds.id }, data: { receivingCashAccountId: acctA } });
    expect((await reprocessIntegrationException(fx.finance, ev.id, {})).exception.status).toBe("RESOLVED");
    expect(await prisma.payment.count({ where: { externalRef: extIdOf(p) } })).toBe(1);
  });

  it("kredensial dicabut DAN scope hilang → yang dilaporkan CLIENT_REVOKED (pemeriksaan dicabut lebih dulu); kredensial lain yang masih berscope tetap dapat memproses ulang barisnya", async () => {
    const acctB = await newAccount("1-1213", "Midtrans C");
    const credB = await useCredential({ receivingCashAccountId: acctB }, "Web C");
    const a = await rejectByLock(payload(), creds);
    const b = await rejectByLock(payload(), credB);
    await lockBooksThrough(null);
    await updateApiClient(fx.admin, creds.id, { scopes: [] });
    await revokeApiClient(fx.admin, creds.id, { reason: "Dicabut untuk uji" });
    expect((await err(reprocessIntegrationException(fx.finance, a.ev.id, {}))).extra).toMatchObject({ reason: "CLIENT_REVOKED" });
    expect((await reprocessIntegrationException(fx.finance, b.ev.id, {})).exception.status).toBe("RESOLVED");
  });
});

// ───────────────────────────── Tandai selesai ─────────────────────────────

describe("tandai selesai (abaikan)", () => {
  it("alasan wajib ≥ 5 karakter (setelah dipangkas); tanpa alasan tidak ada yang berubah", async () => {
    const { ev } = await rejectByLock();
    for (const raw of [{}, undefined, { reason: "" }, { reason: "    " }, { reason: "abcd" }, { reason: "  abcd  " }, { reason: 12345 }]) {
      const e = await err(resolveIntegrationException(fx.finance, ev.id, raw));
      expect(e, JSON.stringify(raw)).toMatchObject({ status: 422 });
    }
    expect((await err(resolveIntegrationException(fx.finance, ev.id, {}))).fieldErrors).toHaveProperty("reason");
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", resolvedAt: null, resolvedById: null, resolution: null, resolutionNote: null });
    expect(await audit("integration.exception.dismiss")).toHaveLength(0);
  });

  it("→ DISMISSED atas nama pelaku dengan catatan alasan (dipangkas); audit mencatat alasan, requestId, dan keadaan sebelum/sesudah; tidak membuat invoice/pembayaran", async () => {
    const { p, ev } = await rejectByLock();
    const requestId = randomUUID();
    const dto = await resolveIntegrationException(fx.finance, ev.id, { reason: "  Dicatat manual pada invoice 00450  ", requestId });
    expect(dto).toMatchObject({
      id: ev.id, status: "DISMISSED", resolution: "DISMISSED", resolvedByName: "Finance Uji", resolutionNote: "Dicatat manual pada invoice 00450", canReprocess: false, attempts: 1,
    });
    expect(dto.resolvedAt).not.toBeNull();
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "DISMISSED", resolvedById: fx.finance.userId, resolution: "DISMISSED", resolutionNote: "Dicatat manual pada invoice 00450" });
    const [a] = await audit("integration.exception.dismiss");
    expect(a).toMatchObject({ actorId: fx.finance.userId, entityType: "IntegrationEvent", entityId: ev.id, reason: "Dicatat manual pada invoice 00450" });
    expect(a!.before).toMatchObject({ status: "OPEN", reason: "BOOKS_CLOSED", attempts: 1 });
    expect(a!.after).toMatchObject({ status: "DISMISSED", requestId, externalId: extIdOf(p), orderId: orderOf(p), clientId: creds.id });
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0, customers: 0 });
    expect((await listIntegrationExceptions(fx.finance, {})).counts).toEqual({ OPEN: 0, RESOLVED: 0, DISMISSED: 1 });
  });

  it("baris yang sudah selesai/ditandai tidak dapat diputuskan lagi (409 EXCEPTION_NOT_OPEN), juga tidak dapat diproses ulang; id tak dikenal → 404", async () => {
    const { ev } = await rejectByLock();
    await resolveIntegrationException(fx.admin, ev.id, { reason: "Sudah dicatat manual" });
    expect(await err(resolveIntegrationException(fx.finance, ev.id, { reason: "Sekali lagi saja" }))).toMatchObject({ status: 409, extra: { reason: "EXCEPTION_NOT_OPEN" } });
    await lockBooksThrough(null);
    expect(await err(reprocessIntegrationException(fx.finance, ev.id, {}))).toMatchObject({ status: 409, extra: { reason: "EXCEPTION_NOT_OPEN" } });
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0 });
    expect(await audit("integration.exception.dismiss")).toHaveLength(1);
    expect((await err(resolveIntegrationException(fx.finance, RANDOM, { reason: "Tidak ada barisnya" }))).status).toBe(404);

    // yang sudah RESOLVED (diproses) pun tidak dapat ditandai selesai
    const { ev: ev2 } = await rejectByLock(payload());
    await lockBooksThrough(null);
    await reprocessIntegrationException(fx.finance, ev2.id, {});
    expect(await err(resolveIntegrationException(fx.finance, ev2.id, { reason: "Terlambat, sudah diproses" }))).toMatchObject({ status: 409, extra: { reason: "EXCEPTION_NOT_OPEN" } });
  });

  it("dua Finance menandai selesai bersamaan: tepat satu yang berhasil, satu audit, tanpa galat 500", async () => {
    const { ev } = await rejectByLock();
    const settled = await Promise.allSettled([
      resolveIntegrationException(fx.finance, ev.id, { reason: "Ditandai oleh Finance" }),
      resolveIntegrationException(fx.admin, ev.id, { reason: "Ditandai oleh Admin" }),
    ]);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
    const lost = settled.find((s): s is PromiseRejectedResult => s.status === "rejected")!;
    expect(lost.reason).toMatchObject({ status: 409, extra: { reason: "EXCEPTION_NOT_OPEN" } });
    expect(await audit("integration.exception.dismiss")).toHaveLength(1);
  });

  it("kiriman ulang web yang berhasil setelah ditandai selesai tidak mengubah baris (keputusan Finance dihormati); penolakan baru membuka kembali", async () => {
    const { p, ev } = await rejectByLock();
    await resolveIntegrationException(fx.finance, ev.id, { reason: "Ditangani manual dulu" });
    await lockBooksThrough(null);
    expect((await post(p, creds, { idem: "wp:setelah-dismiss:r2" })).status).toBe(201);
    expect((await eventOf(extIdOf(p))).status).toBe("DISMISSED");
    // penolakan baru atas ID yang sama membuka kembali
    await lockBooksThrough(D(2));
    const q = payload();
    await rejectByLock(q);
    const qEv = await eventOf(extIdOf(q));
    await resolveIntegrationException(fx.finance, qEv.id, { reason: "Ditandai lalu ditolak lagi" });
    const r = await post(q, creds, { idem: "wp:dismiss-lalu-tolak:r2" });
    expect(r.status).toBe(409);
    expect(await eventOf(extIdOf(q))).toMatchObject({ status: "OPEN", attempts: 2, resolution: null, resolvedById: null });
  });
});

// ───────────────────────────── Izin ─────────────────────────────

describe("hak akses: semua operasi menegakkan izin SEBELUM pencarian apa pun", () => {
  it("Staf ditolak (403) pada daftar, detail, proses ulang, dan tandai selesai — termasuk dengan id tak dikenal, id bukan uuid, atau badan rusak (bukan 404/422 yang membocorkan)", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    for (const staff of [fx.staff, fx.staff2]) {
      for (const run of [
        () => listIntegrationExceptions(staff, {}),
        () => listIntegrationExceptions(staff, { status: "SEMUA" }),
        () => getIntegrationException(staff, ev.id),
        () => getIntegrationException(staff, RANDOM),
        () => getIntegrationException(staff, "bukan-uuid"),
        () => reprocessIntegrationException(staff, ev.id, {}),
        () => reprocessIntegrationException(staff, RANDOM, {}),
        () => reprocessIntegrationException(staff, "bukan-uuid", { requestId: "rusak" }),
        () => resolveIntegrationException(staff, ev.id, { reason: "Staf mencoba menandai selesai" }),
        () => resolveIntegrationException(staff, RANDOM, {}),
        () => resolveIntegrationException(staff, "bukan-uuid", undefined),
      ]) {
        expect(await err(run())).toMatchObject({ status: 403, code: "FORBIDDEN" });
      }
    }
    // tidak ada efek samping
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 1, resolvedById: null });
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0 });
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "integration.exception." } } })).toBe(0);
  });

  it("Finance Manager dan Administrator diizinkan atas semua operasi", async () => {
    const { ev } = await rejectByLock();
    for (const a of [fx.finance, fx.admin]) {
      expect((await listIntegrationExceptions(a, {})).total).toBe(1);
      expect((await getIntegrationException(a, ev.id)).id).toBe(ev.id);
    }
  });
});

// ───────────────────────────── Isolasi antar kredensial ─────────────────────────────

describe("tidak ada kebocoran lintas kredensial/klien", () => {
  it("Proses ulang memakai akun penerima, go-live, dan pengguna-sistem MILIK kredensial barisnya; baris kredensial lain tidak tersentuh", async () => {
    const acctB = await newAccount("1-1213", "Midtrans B");
    const credB = await useCredential({ receivingCashAccountId: acctB }, "Web B");
    expect(credB.systemUserId).not.toBe(creds.systemUserId);
    const a = await rejectByLock(payload(), creds);
    const b = await rejectByLock(payload(), credB);
    await lockBooksThrough(null);

    const list = await listIntegrationExceptions(fx.finance, {});
    expect(list.items.find((i) => i.id === a.ev.id)!.clientName).toBe("Web utama — pembayaran peserta");
    expect(list.items.find((i) => i.id === b.ev.id)!.clientName).toBe("Web B");

    await reprocessIntegrationException(fx.finance, a.ev.id, {});
    const payA = await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(a.p) } });
    expect(payA).toMatchObject({ cashAccountId: acctA, recordedById: creds.systemUserId });
    expect(await prisma.payment.count({ where: { cashAccountId: acctB } })).toBe(0);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: b.ev.id } })).toMatchObject({ status: "OPEN", attempts: 1, resolvedById: null, invoiceId: null });
    expect((await listIntegrationExceptions(fx.finance, { status: "OPEN" })).items.map((i) => i.id)).toEqual([b.ev.id]);

    await reprocessIntegrationException(fx.finance, b.ev.id, {});
    const payB = await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(b.p) } });
    expect(payB).toMatchObject({ cashAccountId: acctB, recordedById: credB.systemUserId });
    expect(await prisma.payment.count({ where: { cashAccountId: acctA } })).toBe(1);
    // pembayaran A tidak berubah oleh pemrosesan B
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: payA.id } })).toMatchObject({ cashAccountId: acctA, recordedById: creds.systemUserId });
  });

  it("pengaturan kredensial A diubah setelah penolakan: proses ulang memakai pengaturan TERKINI A, bukan milik kredensial lain", async () => {
    const acctB = await newAccount("1-1214", "Midtrans B");
    await useCredential({ receivingCashAccountId: acctB }, "Web B");
    const a = await rejectByLock(payload(), creds);
    await lockBooksThrough(null);
    const acctA2 = await newAccount("1-1215", "Midtrans A baru");
    await updateApiClient(fx.admin, creds.id, { receivingCashAccountId: acctA2 });
    await reprocessIntegrationException(fx.finance, a.ev.id, {});
    expect((await prisma.payment.findFirstOrThrow({ where: { externalRef: extIdOf(a.p) } })).cashAccountId).toBe(acctA2);
    expect(await prisma.payment.count({ where: { cashAccountId: acctB } })).toBe(0);
  });

  it("ID pembayaran yang sama dari dua kredensial = dua baris terpisah (unik per kredensial + ID); menandai selesai satu baris tidak menyentuh yang lain", async () => {
    const credB = await useCredential({}, "Web B");
    const p = payload();
    const a = await rejectByLock(p, creds);
    expect((await post(p, credB)).status).toBe(409);
    const b = await eventOf(extIdOf(p), credB.id);
    expect(b.id).not.toBe(a.ev.id);
    expect(await prisma.integrationEvent.count()).toBe(2);
    await resolveIntegrationException(fx.finance, a.ev.id, { reason: "Hanya baris kredensial pertama" });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({ status: "OPEN" });
    expect((await listIntegrationExceptions(fx.finance, {})).counts).toEqual({ OPEN: 1, RESOLVED: 0, DISMISSED: 1 });
  });
});

// ───────────────────────────── Notifikasi ─────────────────────────────

describe("notifikasi push pengecualian sampai ke perangkat lewat pengirim latar belakang", () => {
  it("penolakan baru → antrean untuk Finance & Administrator; terkirim dengan tautan ke daftar OPEN dan isi tanpa nama/nominal", async () => {
    const sent: { payload: Record<string, string> }[] = [];
    const sender: PushSender = async (_t, payload) => { sent.push({ payload: JSON.parse(payload) as Record<string, string> }); return { status: 201 }; };
    __setPushSenderForTests(sender);
    const KEY = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
    for (const u of [fx.admin, fx.finance, fx.staff]) await prisma.pushSubscription.create({ data: { userId: u.userId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, ...KEY, label: "Chrome" } });
    await rejectByLock();
    await drainOutbox();
    expect(sent).toHaveLength(2); // admin + finance; staf tidak
    for (const s of sent) {
      expect(s.payload.u).toBe("/integration-exceptions?status=OPEN");
      expect(`${s.payload.t} ${s.payload.b}`).not.toMatch(/Budi|3\.250|1\.000\.000|example\.com/);
    }
  });
});

// ───────────────────────────── Route manusia (/api/integration/exceptions/**) ─────────────────────────────

describe("route manusia: izin, CSRF, bentuk jawaban, dan galat bisnis diteruskan apa adanya", () => {
  const json = async (res: Response) => (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string; reason?: string; fieldErrors?: Record<string, string> } };
  const same = { "sec-fetch-site": "same-origin" };
  const listReq = (qs = "") => new Request(`http://app.test/api/integration/exceptions${qs}`);
  const postReq = (path: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json", ...same }) =>
    new Request(`http://app.test/api/integration/exceptions/${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const as = (a: unknown) => { session.user = a; };

  it("GET: Finance mendapat daftar (filter lewat query string); Staf 403 dengan badan galat standar", async () => {
    const { p, ev } = await rejectByLock();
    as(fx.finance);
    const ok = await LIST_ROUTE(listReq("?status=OPEN&q=budi&page=1&pageSize=10"));
    expect(ok.status).toBe(200);
    const body = await json(ok);
    expect(body.data).toMatchObject({ total: 1, page: 1, pageSize: 10, counts: { OPEN: 1, RESOLVED: 0, DISMISSED: 0 } });
    expect((body.data!.items as { id: string; externalId: string }[])[0]).toMatchObject({ id: ev.id, externalId: extIdOf(p) });
    expect((await json(await LIST_ROUTE(listReq("?status=SEMUA")))).error).toMatchObject({ code: "VALIDATION" });

    as(fx.staff);
    const denied = await LIST_ROUTE(listReq());
    expect(denied.status).toBe(403);
    expect((await json(denied)).error).toMatchObject({ code: "FORBIDDEN" });
  });

  it("POST reprocess: sukses → 200 dengan baris RESOLVED; gagal → galat bisnis asli (409 + reason) dan baris tetap OPEN", async () => {
    const { ev } = await rejectByLock();
    as(fx.finance);
    const fail = await REPROCESS_ROUTE(postReq(`${ev.id}/reprocess`, { requestId: randomUUID() }), ctx(ev.id));
    expect(fail.status).toBe(409);
    expect((await json(fail)).error).toMatchObject({ code: "CONFLICT", reason: "BOOKS_CLOSED" });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 2 });

    await lockBooksThrough(null);
    const ok = await REPROCESS_ROUTE(postReq(`${ev.id}/reprocess`, {}), ctx(ev.id));
    expect(ok.status).toBe(200);
    expect((await json(ok)).data).toMatchObject({ alreadyRecorded: false, invoiceNumber: "00434", exception: { id: ev.id, status: "RESOLVED", resolution: "PROCESSED" } });

    const again = await REPROCESS_ROUTE(postReq(`${ev.id}/reprocess`, {}), ctx(ev.id));
    expect(again.status).toBe(409);
    expect((await json(again)).error).toMatchObject({ reason: "EXCEPTION_NOT_OPEN" });
  });

  it("POST reprocess pada kredensial dicabut → 409 CLIENT_REVOKED", async () => {
    const { ev } = await rejectByLock();
    await revokeApiClient(fx.admin, creds.id, { reason: "Dicabut untuk uji route" });
    as(fx.admin);
    const r = await REPROCESS_ROUTE(postReq(`${ev.id}/reprocess`, {}), ctx(ev.id));
    expect(r.status).toBe(409);
    expect((await json(r)).error).toMatchObject({ code: "CONFLICT", reason: "CLIENT_REVOKED" });
  });

  it("R7-C7(a): POST reprocess pada kredensial yang scope tulisnya dicabut → 409 CLIENT_SCOPE_MISSING tanpa efek samping; Tandai selesai (route) tetap bisa", async () => {
    const { ev } = await rejectByLock();
    await updateApiClient(fx.admin, creds.id, { scopes: ["participant-payments:read"] });
    as(fx.finance);
    const fail = await REPROCESS_ROUTE(postReq(`${ev.id}/reprocess`, { requestId: randomUUID() }), ctx(ev.id));
    expect(fail.status).toBe(409);
    expect((await json(fail)).error).toMatchObject({ code: "CONFLICT", reason: "CLIENT_SCOPE_MISSING" });
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 1, reason: "BOOKS_CLOSED" });
    const done = await RESOLVE_ROUTE(postReq(`${ev.id}/resolve`, { reason: "Dicatat manual; kredensial dikurangi izinnya" }), ctx(ev.id));
    expect(done.status).toBe(200);
    expect((await json(done)).data).toMatchObject({ status: "DISMISSED", resolution: "DISMISSED", clientScopeMissing: true, canReprocess: false });
  });

  it("POST resolve: alasan pendek → 422 dengan fieldErrors.reason; alasan sah → 200 DISMISSED", async () => {
    const { ev } = await rejectByLock();
    as(fx.finance);
    const bad = await RESOLVE_ROUTE(postReq(`${ev.id}/resolve`, { reason: "abc" }), ctx(ev.id));
    expect(bad.status).toBe(422);
    expect((await json(bad)).error?.fieldErrors).toHaveProperty("reason");
    const ok = await RESOLVE_ROUTE(postReq(`${ev.id}/resolve`, { reason: "Ditangani manual oleh Finance" }), ctx(ev.id));
    expect(ok.status).toBe(200);
    expect((await json(ok)).data).toMatchObject({ id: ev.id, status: "DISMISSED", resolutionNote: "Ditangani manual oleh Finance", resolvedByName: "Finance Uji" });
  });

  it("Staf: POST → 403 pada id sah, tak dikenal, maupun bukan uuid (izin lebih dulu dari validasi); tidak ada yang berubah", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    as(fx.staff);
    for (const id of [ev.id, RANDOM, "bukan-uuid"]) {
      expect((await REPROCESS_ROUTE(postReq(`${id}/reprocess`, {}), ctx(id))).status, id).toBe(403);
      expect((await RESOLVE_ROUTE(postReq(`${id}/resolve`, { reason: "Staf mencoba menandai" }), ctx(id))).status, id).toBe(403);
    }
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 1 });
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0 });
  });

  it("Finance: id bukan uuid → 422; id tak dikenal → 404", async () => {
    as(fx.finance);
    expect((await REPROCESS_ROUTE(postReq("bukan-uuid/reprocess", {}), ctx("bukan-uuid"))).status).toBe(422);
    expect((await RESOLVE_ROUTE(postReq(`${RANDOM}/resolve`, { reason: "Tidak ada barisnya" }), ctx(RANDOM))).status).toBe(404);
  });

  it("CSRF & bentuk permintaan: tanpa Origin/Sec-Fetch-Site → 403; bukan JSON → 400; tidak ada yang berubah", async () => {
    const { ev } = await rejectByLock();
    await lockBooksThrough(null);
    as(fx.finance);
    expect((await REPROCESS_ROUTE(postReq(`${ev.id}/reprocess`, {}, { "content-type": "application/json" }), ctx(ev.id))).status).toBe(403);
    expect((await RESOLVE_ROUTE(postReq(`${ev.id}/resolve`, { reason: "Tanpa asal permintaan" }, { "content-type": "application/json" }), ctx(ev.id))).status).toBe(403);
    expect((await REPROCESS_ROUTE(postReq(`${ev.id}/reprocess`, {}, { "content-type": "text/plain", ...same }), ctx(ev.id))).status).toBe(400);
    expect(await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ status: "OPEN", attempts: 1 });
    expect(await counts()).toMatchObject({ invoices: 0, payments: 0 });
  });
});
