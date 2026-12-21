import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { GO_LIVE, OPENING, PROG_END, PROG_START, extIdOf, makeCallers, next, orderOf, payloadAhead as payload, type Json } from "../helpers/participant-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { setAccrualStart } from "../helpers/accrual-era";
import { EXCEPTION_REASON_IDS } from "@/lib/integration/exception-reasons";

/**
 * R7-C7(c) (audit P7-6): jadwal (atau isi pendaftaran) yang BERBEDA pada kiriman berikutnya untuk pesanan yang sama tidak lagi diabaikan diam-diam.
 *   • kiriman ulang `externalId` yang sama + isi pembayaran identik + jadwal/pendaftaran berbeda → 422 REGISTRATION_MISMATCH (bukan 200);
 *   • event berikutnya (externalId baru) untuk pesanan yang sama + jadwal berbeda → 422 REGISTRATION_MISMATCH;
 *   • `externalId` sama + isi identik penuh = 200 tanpa duplikat (perilaku v1.1 tetap); perbedaan nama/judul/telepon/instansi/kode promo tetap ditoleransi.
 * Alasan REGISTRATION_MISMATCH SUDAH ada di katalog (18 alasan): tidak ada alasan baru. Seluruhnya lewat route bertanda tangan.
 */
let fx: Fixtures;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post } = makeCallers(() => creds);

const counts = async () => ({
  invoices: await prisma.invoice.count(), items: await prisma.invoiceItem.count(), payments: await prisma.payment.count(), plans: await prisma.revenueRecognitionPlan.count(),
  nextNumber: (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue,
});
const eventsOf = (extId: string) => prisma.integrationEvent.findMany({ where: { externalId: extId } });
const withProgram = (p: Json, program: Json): Json => ({ ...p, registration: { ...(p.registration as Json), program: { ...((p.registration as Json).program as Json), ...program } } });

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, acct);
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acct, goLiveDate: GO_LIVE, rateLimitPerMinute: 3000,
  });
  const row = await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } });
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: row.systemUserId };
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("R7-C7(c): kiriman ulang externalId yang sama", () => {
  it("isi identik penuh (kunci idempotensi baru) → 200 tanpa duplikat, created.* false, tidak ada baris baru (perilaku v1.1 tetap)", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const before = await counts();
    const again = await post(p, { idem: `wp:${extIdOf(p)}:r2` });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.data).toMatchObject({ created: { invoice: false, payment: false, customer: false, product: false } });
    expect(await counts()).toEqual(before);
    expect(await prisma.integrationEvent.count()).toBe(0);
  });

  it("perbedaan yang DITOLERANSI tidak mengubah hasil: nama, judul program, telepon, instansi, kode promo, waktu daftar → tetap 200", async () => {
    const p = payload();
    await post(p);
    const q = { ...p, registration: { ...(p.registration as Json), registeredAt: null, participant: { name: "Budi S.", email: "budi@example.com", phone: "0811", institution: "Lain" }, program: { ...((p.registration as Json).program as Json), title: "Judul Diubah" }, pricing: { ...((p.registration as Json).pricing as Json), promoCode: "LAIN" } } };
    const again = await post(q, { idem: `wp:${extIdOf(p)}:r2` });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
  });

  it.each([
    ["tanggal mulai", { scheduleStart: "2099-01-01" }, ["program.scheduleStart"]],
    ["tanggal selesai", { scheduleEnd: "2099-01-31" }, ["program.scheduleEnd"]],
    ["kedua tanggal", { scheduleStart: "2099-02-01", scheduleEnd: "2099-02-03" }, ["program.scheduleStart", "program.scheduleEnd"]],
    ["id jadwal", { scheduleId: 43 }, ["program.scheduleId"]],
    ["jadwal dihapus", { scheduleId: null, scheduleStart: null, scheduleEnd: null }, ["program.scheduleId", "program.scheduleStart", "program.scheduleEnd"]],
  ])("jadwal berbeda (%s) pada externalId yang sama → 422 REGISTRATION_MISMATCH + differences; pembayaran dan invoice TIDAK berubah; masuk kotak Pengecualian; kiriman identik menutupnya", async (_name, change, differences) => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const before = await counts();
    const itemBefore = await prisma.invoiceItem.findFirstOrThrow({});

    const bad = withProgram(p, change as Json);
    const r = await post(bad, { idem: `wp:${extIdOf(p)}:r2` });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "REGISTRATION_MISMATCH", differences });
    expect(Object.keys(r.body.error?.fieldErrors ?? {}).sort()).toEqual(differences.map((d) => `registration.${d}`).sort());
    expect(r.body.error?.message).toMatch(/Ubah jadwal/);
    expect(r.body.data).toBeUndefined();
    expect(await counts(), "tidak ada pembayaran/invoice/nomor baru").toEqual(before);
    expect(await prisma.invoiceItem.findFirstOrThrow({}), "baris invoice (jadwal/periode) tidak berubah").toEqual(itemBefore);

    const [ev, ...rest] = await eventsOf(extIdOf(p));
    expect(rest).toHaveLength(0);
    expect(ev).toMatchObject({ status: "OPEN", reason: "REGISTRATION_MISMATCH", clientId: creds.id, orderId: orderOf(p), attempts: 1 });

    // Kiriman identik dengan yang tersimpan (web memperbaiki datanya) → 200 dan menutup baris kotak.
    const ok = await post(p, { idem: `wp:${extIdOf(p)}:r3` });
    expect(ok.status).toBe(200);
    expect((await eventsOf(extIdOf(p)))[0]).toMatchObject({ status: "RESOLVED", resolution: "PROCESSED" });
  });

  it("harga/diskon/program/email berbeda pada externalId sama → REGISTRATION_MISMATCH juga (isi pendaftaran, bukan hanya jadwal)", async () => {
    const p = payload();
    await post(p);
    const reg = p.registration as Json;
    const cases: [string, Json, string[]][] = [
      ["harga", { ...p, registration: { ...reg, pricing: { programPrice: 3_600_000, discountAmount: 250_000, promoCode: "ALUMNI25", totalBill: 3_350_000 } } }, ["pricing.totalBill", "pricing.programPrice"]],
      ["email", { ...p, registration: { ...reg, participant: { ...(reg.participant as Json), email: "lain@example.com" } } }, ["participant.email"]],
      ["program", withProgram(p, { id: 18 }), ["program.id"]],
    ];
    for (const [name, body, differences] of cases) {
      const r = await post(body, { idem: `wp:${extIdOf(p)}:r-${name}` });
      expect(r.status, `${name}: ${JSON.stringify(r.body)}`).toBe(422);
      expect(r.body.error).toMatchObject({ reason: "REGISTRATION_MISMATCH", differences });
    }
    expect(await prisma.payment.count()).toBe(1);
  });

  it("prioritas: isi PEMBAYARAN berbeda (nominal) + jadwal berbeda pada externalId sama → EXTERNAL_ID_REUSED (alasan pembayaran lebih dulu); tidak ada yang berubah", async () => {
    const p = payload();
    await post(p);
    const bad = withProgram({ ...p, payment: { ...(p.payment as Json), amount: 900_000, grossAmount: 904_440 } }, { scheduleStart: "2099-01-01" });
    const r = await post(bad, { idem: `wp:${extIdOf(p)}:r2` });
    expect(r.status).toBe(422);
    expect(r.body.error?.reason).toBe("EXTERNAL_ID_REUSED");
    expect(await prisma.payment.count()).toBe(1);
  });
});

describe("R7-C7(c): event berikutnya (externalId baru) untuk pesanan yang sama", () => {
  it("jadwal sama → 201 (DP kedua dicatat); jadwal berbeda → 422 REGISTRATION_MISMATCH, tidak ada pembayaran baru, baris kotak OPEN; jadwal dikembalikan → 201", async () => {
    const p = payload();
    expect((await post(p)).status).toBe(201);
    const ok = await post(next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } }));
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const before = await counts();

    const changed = withProgram(next(p, { payment: { amount: 400_000, serviceFee: 0, grossAmount: 400_000 } }), { scheduleStart: "2099-03-01", scheduleEnd: "2099-03-05" });
    const r = await post(changed);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ code: "VALIDATION", reason: "REGISTRATION_MISMATCH", differences: ["program.scheduleStart", "program.scheduleEnd"] });
    expect(await counts()).toEqual(before);
    expect(await eventsOf(extIdOf(changed))).toMatchObject([{ status: "OPEN", reason: "REGISTRATION_MISMATCH" }]);

    const fixed = next(p, { payment: { amount: 400_000, serviceFee: 0, grossAmount: 400_000 } });
    const good = await post(fixed);
    expect(good.status, JSON.stringify(good.body)).toBe(201);
    expect(await prisma.payment.count()).toBe(3);
  });

  it("perbedaan yang ditoleransi (nama, judul, telepon, instansi, kode promo) tetap 201; jadwal yang dikirim PERSIS sama dengan yang tersimpan tidak pernah ditolak", async () => {
    const p = payload();
    await post(p);
    const q = next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } });
    const reg = q.registration as Json;
    const q2 = { ...q, registration: { ...reg, participant: { name: "Budi Lain", email: "budi@example.com", phone: null, institution: null }, program: { ...(reg.program as Json), title: "Judul Baru" } } };
    const r = await post(q2);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((reg.program as Json).scheduleStart).toBe(PROG_START);
    expect((reg.program as Json).scheduleEnd).toBe(PROG_END);
  });

  it("pesanan yang dicatat TANPA jadwal: event berikutnya yang membawa jadwal ditolak (jadwal muncul = berbeda dari yang dilaporkan semula); tanpa jadwal lagi → 201", async () => {
    // Test ini menguji ERA KAS (tanpa jadwal sah). Pada job konfigurasi produksi (S = TEST_ACCRUAL_START < tanggal uji) pesanan tanpa jadwal ditolak PROGRAM_PERIOD_REQUIRED
    // (WI-1 / #115, dicakup participant-payments-eras); S dikosongkan eksplisit agar test ini sama di semua mode CI (pola R7-B2 di participant-payments.test.ts).
    await setAccrualStart(null);
    const p = withProgram(payload(), { scheduleId: null, scheduleStart: null, scheduleEnd: null });
    expect((await post(p)).status).toBe(201); // era kas: tanpa jadwal tidak ditolak karena periode
    const withSchedule = withProgram(next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } }), { scheduleStart: PROG_START, scheduleEnd: PROG_END });
    const bad = await post(withSchedule);
    expect(bad.status, JSON.stringify(bad.body)).toBe(422);
    expect(bad.body.error).toMatchObject({ reason: "REGISTRATION_MISMATCH", differences: ["program.scheduleStart", "program.scheduleEnd"] });
    expect((await post(next(p, { payment: { amount: 500_000, serviceFee: 0, grossAmount: 500_000 } }))).status).toBe(201);
  });
});

describe("R7-C7(c): katalog alasan tidak bertambah", () => {
  it("tetap 18 alasan, REGISTRATION_MISMATCH sudah ada; satu-satunya alasan baru PR #7 adalah FRAUD_NOT_ACCEPTED dan TAX_PROFILE_MISMATCH", () => {
    expect(EXCEPTION_REASON_IDS).toHaveLength(18);
    expect(EXCEPTION_REASON_IDS).toContain("REGISTRATION_MISMATCH");
    expect(EXCEPTION_REASON_IDS).toEqual(expect.arrayContaining(["FRAUD_NOT_ACCEPTED", "TAX_PROFILE_MISMATCH"]));
  });
});
