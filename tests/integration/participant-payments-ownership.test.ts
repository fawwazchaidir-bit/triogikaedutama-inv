import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { MachineBody, MachineCreds } from "../helpers/machine";
import { GO_LIVE, OPENING, extIdOf, makeCallers, next, orderOf, payloadAhead as payload, type Json } from "../helpers/participant-payload";
import { createApiClient, revokeApiClient, rotateApiClientSecret, updateApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { reprocessIntegrationException } from "@/server/services/integration-exceptions";
import { setNextNumber } from "@/server/services/numbering";
import { randomUUID } from "node:crypto";

/**
 * R7-C5 (audit P7-3): pesanan web TERIKAT ke kredensial yang membuatnya. GET status/PDF dan event pembayaran lanjutan hanya oleh kredensial yang sama;
 * kredensial lain (bahkan yang berscope baca LENGKAP) menerima penolakan yang tidak membocorkan keberadaan pesanan. Pengikatnya diturunkan dari
 * `invoices.createdById` = `api_clients.systemUserId` (tanpa kolom/tabel baru); bagian "keandalan pengikat" membuktikan bahwa nilai itu tidak berubah dan tidak ambigu.
 * Seluruhnya lewat route bertanda tangan HMAC dan DB uji sungguhan.
 */
let fx: Fixtures;
let midtransAcct: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post, getStatus, getPdf } = makeCallers(() => creds);

type Cred = MachineCreds & { id: string; systemUserId: string | null };
async function makeCredential(name: string, over: Record<string, unknown> = {}): Promise<Cred> {
  const { client, secret } = await createApiClient(fx.admin, {
    name, scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: midtransAcct, goLiveDate: GO_LIVE, rateLimitPerMinute: 3000, ...over,
  });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  return { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
}

const counts = async () => ({
  customers: await prisma.customer.count(), invoices: await prisma.invoice.count(), payments: await prisma.payment.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
  paid: (await prisma.invoice.findMany({ select: { paidAmount: true }, orderBy: { id: "asc" } })).map((i) => i.paidAmount),
});
const eventsOf = (extId: string) => prisma.integrationEvent.findMany({ where: { externalId: extId } });
const stripRequestId = (b: MachineBody): MachineBody => {
  const e = b.error ? { ...b.error } : undefined;
  if (e) delete e.requestId;
  return { ...b, ...(e ? { error: e } : {}) };
};

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  midtransAcct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, midtransAcct);
  creds = await makeCredential("Web utama — kredensial A");
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("R7-C5: GET status & PDF hanya oleh kredensial pembuat pesanan", () => {
  it("pembuat 200; kredensial lain berscope baca LENGKAP → 404 INVOICE_NOT_FOUND, TAK TERBEDAKAN dari pesanan yang belum ada (status, kode, alasan, pesan); tidak ada data pesanan bocor", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const other = await makeCredential("Kredensial B");
    const readOnly = await makeCredential("Kredensial C (hanya baca)", { scopes: ["participant-payments:read"] });

    const own = await getStatus(orderOf(p));
    expect(own.status).toBe(200);
    expect((await getPdf(orderOf(p))).status).toBe(200);

    const missing = randomUUID();
    for (const c of [other, readOnly]) {
      const st = await getStatus(orderOf(p), c);
      const stMissing = await getStatus(missing, c);
      expect(st.status).toBe(404);
      expect(st.body.error).toMatchObject({ code: "NOT_FOUND", reason: "INVOICE_NOT_FOUND" });
      expect(stripRequestId(st.body), "jawaban status pesanan orang lain = jawaban pesanan yang tidak ada").toEqual(stripRequestId(stMissing.body));
      expect(st.res.headers.get("cache-control")).toBe(stMissing.res.headers.get("cache-control"));
      expect(JSON.stringify(st.body)).not.toMatch(/Budi|budi@example|3250000|3\.250\.000|invoice":|payments"/);

      const pdf = await getPdf(orderOf(p), c);
      const pdfMissing = await getPdf(missing, c);
      expect(pdf.status).toBe(404);
      expect(stripRequestId(pdf.body)).toEqual(stripRequestId(pdfMissing.body));
      expect(JSON.stringify(pdf.body)).not.toMatch(/contentBase64|sha256|KWITANSI|\.pdf/);
    }
    // Kredensial lain tidak mengubah apa pun pada pesanan A, dan A tetap dapat membacanya.
    expect((await getStatus(orderOf(p))).status).toBe(200);
    expect((await prisma.integrationEvent.count()), "pembacaan tidak membuat pengecualian").toBe(0);
  });

  it("kredensial BERSKOPE tidak cukup: tanpa scope baca tetap 403 FORBIDDEN (urutan pemeriksaan lapisan mesin tidak berubah); alamat pesanan huruf besar tetap dikenali pemiliknya", async () => {
    const p = payload();
    await post(p);
    const writeOnly = await makeCredential("Kredensial W (hanya tulis)", { scopes: ["participant-payments:write"] });
    expect((await getStatus(orderOf(p), writeOnly)).status).toBe(403);
    expect((await getStatus(orderOf(p).toUpperCase())).status).toBe(200);
    expect((await getPdf(orderOf(p).toUpperCase())).status).toBe(200);
  });
});

describe("R7-C5: event pembayaran lanjutan hanya oleh kredensial pembuat pesanan", () => {
  it("B mengirim event kedua untuk pesanan A (isi identik, externalId baru) → 422 REGISTRATION_MISMATCH tanpa data pesanan; tidak ada pembayaran/invoice/nomor/pelanggan baru; baris kotak OPEN milik B; A tetap dapat melanjutkan (201)", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const other = await makeCredential("Kredensial B");
    const before = await counts();

    const second = next(p);
    const r = await post(second, {}, other);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "REGISTRATION_MISMATCH", differences: ["registration.orderId"] });
    expect(r.body.data).toBeUndefined();
    expect(JSON.stringify(r.body)).not.toMatch(/Budi|budi@example|WEB-17|invoiceId|"number"/);
    expect(await counts(), "tidak ada yang bertambah atau berubah").toEqual(before);

    const [ev, ...rest] = await eventsOf(extIdOf(second));
    expect(rest).toHaveLength(0);
    expect(ev).toMatchObject({ status: "OPEN", reason: "REGISTRATION_MISMATCH", clientId: other.id, orderId: orderOf(p) });
    expect(await prisma.integrationEvent.count({ where: { clientId: creds.id } }), "A tidak mendapat baris kotak").toBe(0);

    // A (pembuat) melanjutkan pesanan yang sama: diterima.
    const ok = await post(next(p));
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.data).toMatchObject({ created: { invoice: false, payment: true } });
    expect(await prisma.payment.count()).toBe(2);
  });

  it("B mengirim ulang externalId milik pembayaran A (isi PERSIS sama) → 422 EXTERNAL_ID_REUSED tanpa data pesanan (bukan 200 yang membocorkan nama/email/nomor invoice); A mengirim ulang → 200", async () => {
    const p = payload();
    const first = await post(p);
    expect(first.status).toBe(201);
    const other = await makeCredential("Kredensial B");
    const before = await counts();

    const r = await post(p, {}, other);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "EXTERNAL_ID_REUSED", differences: ["payment.externalId"] });
    expect(r.body.data).toBeUndefined();
    const invNumber = (first.body.data as { invoice: { number: string } }).invoice.number;
    expect(JSON.stringify(r.body)).not.toMatch(new RegExp(`Budi|budi@example|${invNumber}`));
    expect(await counts()).toEqual(before);
    expect(await prisma.payment.count()).toBe(1);

    const again = await post(p, { idem: `ulang-${randomUUID()}` });
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ created: { invoice: false, payment: false } });
    // Penolakan B tercatat di kotak untuk B (bukan A) sehingga Finance melihat percobaan itu.
    expect(await prisma.integrationEvent.count({ where: { clientId: other.id, externalId: extIdOf(p) } })).toBe(1);
    expect(await prisma.integrationEvent.count({ where: { clientId: creds.id } })).toBe(0);
  });

  it("pesanan BARU dengan program/peserta sama dari kredensial berbeda tidak saling mengganggu: tiap kredensial punya pesanannya sendiri dan hanya membaca miliknya", async () => {
    const other = await makeCredential("Kredensial B");
    const pa = payload();
    const pb = payload();
    expect((await post(pa)).status).toBe(201);
    expect((await post(pb, {}, other)).status).toBe(201);
    expect((await getStatus(orderOf(pa))).status).toBe(200);
    expect((await getStatus(orderOf(pb), other)).status).toBe(200);
    expect((await getStatus(orderOf(pb))).status).toBe(404);
    expect((await getStatus(orderOf(pa), other)).status).toBe(404);
    const invA = await prisma.invoice.findUniqueOrThrow({ where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderOf(pa) } } });
    const invB = await prisma.invoice.findUniqueOrThrow({ where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderOf(pb) } } });
    expect(invA.createdById).toBe(creds.systemUserId);
    expect(invB.createdById).toBe(other.systemUserId);
    expect(creds.systemUserId).not.toBe(other.systemUserId);
  });

  it("balapan: A dan B serentak mengirim externalId SAMA untuk pesanan berbeda → tepat satu 201; yang kalah 422 EXTERNAL_ID_REUSED (bukan 200 berisi data pihak lain, bukan 5xx); satu pembayaran, satu invoice", async () => {
    const other = await makeCredential("Kredensial B");
    for (let round = 0; round < 4; round++) {
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE "payments", "invoice_items", "invoices", "integration_events", "api_idempotency" RESTART IDENTITY CASCADE`);
      const pa = payload();
      const pb = payload({ payment: { externalId: extIdOf(pa) } }); // pesanan lain, ID pembayaran sama
      const [ra, rb] = await Promise.all([post(pa), post(pb, {}, other)]);
      const statuses = [ra.status, rb.status].sort();
      expect(statuses, `putaran ${round}: ${JSON.stringify([ra.body, rb.body])}`).toEqual([201, 422]);
      const loser = ra.status === 422 ? ra : rb;
      expect(loser.body.error?.reason).toBe("EXTERNAL_ID_REUSED");
      expect(loser.body.data).toBeUndefined();
      expect(await prisma.payment.count()).toBe(1);
      expect(await prisma.invoice.count()).toBe(1);
    }
  }, 60_000);
});

describe("R7-C5: pengikatan bertahan pada rotasi rahasia, ganti nama, ubah scope, dan tidak berpindah ke kredensial baru", () => {
  it("rotasi rahasia (tanpa dan dengan masa tenggang), ganti nama, dan ubah scope TIDAK mengubah pengguna sistem: pembuat tetap membaca & melanjutkan; rahasia lama tanpa tenggang → 401", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const systemUserId = creds.systemUserId;
    expect(systemUserId).toBeTruthy();

    // Rotasi dengan masa tenggang: rahasia lama dan baru sama-sama sah, dan keduanya mewakili kredensial yang sama.
    const r1 = await rotateApiClientSecret(fx.admin, creds.id, { graceMinutes: 30 });
    const fresh: MachineCreds = { keyId: creds.keyId, secret: r1.secret };
    expect(r1.secret).not.toBe(creds.secret);
    expect((await getStatus(orderOf(p), fresh)).status).toBe(200);
    expect((await getStatus(orderOf(p), creds)).status).toBe(200);
    expect((await post(next(p), {}, fresh)).status).toBe(201);

    // Ganti nama kredensial dan ubah scope: pengguna sistem mengikuti nama, id-nya sama.
    await updateApiClient(fx.admin, creds.id, { name: "Web utama — nama baru" });
    await updateApiClient(fx.admin, creds.id, { scopes: ["participant-payments:write", "participant-payments:read", "reimbursements:read"] });
    // Rotasi kedua tanpa masa tenggang: rahasia pertama tidak berlaku lagi.
    const r2 = await rotateApiClientSecret(fx.admin, creds.id, { graceMinutes: 0 });
    const latest: MachineCreds = { keyId: creds.keyId, secret: r2.secret };
    expect((await getStatus(orderOf(p), creds)).status).toBe(401);
    expect((await getStatus(orderOf(p), latest)).status).toBe(200);
    expect((await post(next(p), {}, latest)).status).toBe(201);

    const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: creds.id } });
    expect(row.systemUserId).toBe(systemUserId);
    expect(await prisma.user.count({ where: { isSystem: true } }), "tidak ada pengguna sistem baru karena rotasi/ganti nama").toBe(1);
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderOf(p) } } });
    expect(inv.createdById).toBe(systemUserId);
  });

  it("kredensial DICABUT lalu diganti kredensial BARU (bukan rotasi): yang lama 401; yang baru TIDAK mewarisi pesanan lama — GET 404, event lanjutan 422 REGISTRATION_MISMATCH; pesanan baru dari kredensial baru normal", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    await revokeApiClient(fx.admin, creds.id, { reason: "Penggantian kredensial (uji)" });
    expect((await getStatus(orderOf(p))).status).toBe(401);

    const replacement = await makeCredential("Kredensial pengganti");
    expect(replacement.systemUserId).not.toBe(creds.systemUserId);
    expect((await getStatus(orderOf(p), replacement)).status).toBe(404);
    expect((await getPdf(orderOf(p), replacement)).status).toBe(404);
    const cont = await post(next(p), {}, replacement);
    expect(cont.status).toBe(422);
    expect(cont.body.error?.reason).toBe("REGISTRATION_MISMATCH");
    expect(await prisma.payment.count()).toBe(1);

    const fresh = payload();
    expect((await post(fresh, {}, replacement)).status).toBe(201);
    expect((await getStatus(orderOf(fresh), replacement)).status).toBe(200);
  });
});

describe("R7-C5: keandalan pengikat (SQL langsung) — tidak dapat berubah, tidak ambigu", () => {
  it("invoice web terbit: createdById TIDAK dapat diubah (trigger trg_invoices_guard) — baik ke pengguna sistem lain maupun manusia; nilainya = systemUserId kredensial", async () => {
    const other = await makeCredential("Kredensial B");
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderOf(p) } } });
    expect(inv.createdById).toBe(creds.systemUserId);
    expect(inv.issuedById).toBe(creds.systemUserId);

    for (const target of [other.systemUserId!, fx.finance.userId]) {
      const e = await prisma.$executeRaw`UPDATE invoices SET "createdById" = ${target}::uuid WHERE id = ${inv.id}::uuid`.then(() => null, (x: unknown) => x as Error);
      expect(e, `UPDATE createdById ke ${target} harus ditolak`).not.toBeNull();
      expect(String(e?.message)).toMatch(/sudah terbit|tidak boleh diubah/);
    }
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).createdById).toBe(creds.systemUserId);
    // Pengikatan tetap utuh setelah upaya itu.
    expect((await getStatus(orderOf(p))).status).toBe(200);
    expect((await getStatus(orderOf(p), other)).status).toBe(404);
  });

  it("satu pengguna sistem ⇔ satu kredensial: api_clients.systemUserId unik (dua kredensial tidak dapat berbagi); pengguna sistem yang punya invoice tidak dapat dihapus (FK RESTRICT)", async () => {
    const other = await makeCredential("Kredensial B");
    const dup = await prisma.$executeRaw`UPDATE api_clients SET "systemUserId" = ${creds.systemUserId}::uuid WHERE id = ${other.id}::uuid`.then(() => null, (x: unknown) => x as Error);
    expect(dup, "dua kredensial tidak boleh berbagi pengguna sistem").not.toBeNull();
    expect(String(dup?.message)).toMatch(/unique|duplicate|systemUserId/i);

    const p = payload();
    expect((await post(p)).status).toBe(201);
    const del = await prisma.$executeRaw`DELETE FROM users WHERE id = ${creds.systemUserId}::uuid`.then(() => null, (x: unknown) => x as Error);
    expect(del, "pengguna sistem yang punya invoice tidak boleh terhapus").not.toBeNull();
    expect(String(del?.message)).toMatch(/foreign key|violates/i);

    // Pengguna sistem tidak dapat dipakai manusia: bukan login, dan email-nya berbentuk api:<keyId> (tidak mungkin bentrok dengan email manusia).
    const sys = await prisma.user.findUniqueOrThrow({ where: { id: creds.systemUserId! } });
    expect(sys).toMatchObject({ isSystem: true, email: `api:${creds.keyId}`, passwordHash: "!" });
  });
});

describe("R7-C5: Proses ulang tetap atas nama kredensial pengirim", () => {
  it("pesanan yang terbit lewat Proses ulang dibuat oleh pengguna sistem kredensial pengirim: pengirim membaca/melanjutkan; kredensial lain 404 / ditolak", async () => {
    const other = await makeCredential("Kredensial B");
    // Nomor invoice berikutnya bentrok → ditolak ke kotak; setelah diperbaiki, Proses ulang menerbitkannya.
    const seed = payload();
    expect((await post(seed)).status).toBe(201);
    const used = await prisma.invoice.findFirstOrThrow({ where: { externalRef: orderOf(seed) } });
    await prisma.invoiceNumberSequence.update({ where: { scopeKey: "ALL" }, data: { nextValue: used.numberSeq! } });
    const p = payload({ registration: { program: { id: 99, title: "Program 99" }, participant: { email: "lain@example.com", name: "Peserta Lain" } } });
    const rejected = await post(p);
    expect(rejected.status).toBe(409);
    expect(rejected.body.error?.reason).toBe("INVOICE_NUMBER_COLLISION");
    await setNextNumber(fx.admin, { nextNumber: 700, reason: "Melewati nomor yang sudah terpakai" });
    const [ev] = await eventsOf(extIdOf(p));
    const res = await reprocessIntegrationException(fx.finance, ev!.id, {});
    expect(res.invoiceId).toBeTruthy();

    const inv = await prisma.invoice.findUniqueOrThrow({ where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderOf(p) } } });
    expect(inv.createdById).toBe(creds.systemUserId);
    expect((await getStatus(orderOf(p))).status).toBe(200);
    expect((await getStatus(orderOf(p), other)).status).toBe(404);
    expect((await post(next(p), {}, other)).body.error?.reason).toBe("REGISTRATION_MISMATCH");
    expect((await post(next(p))).status).toBe(201);
  });
});

export type { Json };
