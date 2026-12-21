import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { resolveIntegrationException } from "@/server/services/integration-exceptions";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { todayIso } from "@/lib/format";

/**
 * WI-9 (keputusan CEO #116): pemeriksaan tutup periode memuat butir PERINGATAN (SOFT) "pengecualian integrasi OPEN bertanggal ≤ akhir bulan". Pengecualian yang
 * diselesaikan SESUDAH bulannya ditutup memaksa bulan itu dibuka kembali (dan membuka kembali bulan akrual yang beku itu mahal) — jadi Finance harus
 * mengakuinya satu per satu (dengan catatan, seperti peringatan tutup buku lainnya). Tanggal = tanggal bayar (WIB) dari payload tersimpan.
 * Baris kotak masuk dibuat langsung (isi payload minimal) agar tes ini tidak bergantung pada jalur pemrosesan pembayaran.
 */
const TODAY = todayIso("Asia/Jakarta");
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const D = (n: number) => addDays(TODAY, -n);
let fx: Fixtures;
let clientId: string;
const ID = "integration-exceptions";

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: addDays(TODAY, -120) });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = await prisma.cashAccount.create({ data: { name: "Midtrans", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${addDays(TODAY, -120)}T00:00:00.000Z`) } });
  await markClearing(fx.admin, acct.id);
  clientId = (await createApiClient(fx.admin, { name: "Web utama", scopes: ["participant-payments:write"], receivingCashAccountId: acct.id, goLiveDate: addDays(TODAY, -100) })).client.id;
});

const ym = (iso: string) => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });
const monthStart = (iso: string) => `${iso.slice(0, 8)}01`;
const checkOf = async (iso: string) => (await getPeriodChecklist(fx.finance, ym(iso))).checks.find((c) => c.id === ID)!;
/** Baris OPEN dengan `paidAt` pada tanggal WIB `paidDay` (siang hari WIB). */
async function openEvent(paidDay: string, over: Record<string, unknown> = {}) {
  const orderId = randomUUID();
  return prisma.integrationEvent.create({
    data: {
      clientId, externalId: `midtrans:${orderId}`, orderId, reason: "BOOKS_CLOSED", message: "uji", status: "OPEN",
      requestBody: { registration: { orderId }, payment: { externalId: `midtrans:${orderId}`, paidAt: `${paidDay}T12:00:00+07:00` } }, ...over,
    },
  });
}

describe("WI-9: butir PERINGATAN 'pengecualian integrasi OPEN bertanggal ≤ akhir bulan'", () => {
  it("bersih → ok (SOFT, bukan HARD); ada OPEN bertanggal bayar ≤ akhir bulan → gagal untuk bulan itu dan sesudahnya, tidak untuk bulan sebelumnya", async () => {
    expect(await checkOf(D(20))).toMatchObject({ id: ID, severity: "SOFT", ok: true, detail: "Bersih" });
    await openEvent(D(20));
    const here = await checkOf(D(20));
    expect(here).toMatchObject({ severity: "SOFT", ok: false });
    expect(here.detail).toMatch(/^1 pengecualian integrasi OPEN bertanggal bayar ≤ \d{4}-\d{2}-\d{2}/);
    expect(await checkOf(addDays(D(20), 40))).toMatchObject({ ok: false }); // bulan-bulan berikutnya memuatnya juga
    expect(await checkOf(addDays(monthStart(D(20)), -1))).toMatchObject({ ok: true }); // bulan sebelum tanggal bayar
    expect(await checkOf(D(20))).toMatchObject({ ok: false });
  });

  it("dihitung per baris: dua OPEN di bulan sama = 2; yang bertanggal bulan LEBIH BARU tidak ikut; RESOLVED/DISMISSED tidak dihitung", async () => {
    const base = monthStart(D(60)); // tanggal 5 dan 6 selalu satu bulan; yang ketiga bulan-bulan berikutnya
    const m = addDays(base, 5);
    const a = await openEvent(m);
    await openEvent(addDays(base, 6));
    await openEvent(addDays(base, 45));
    expect((await checkOf(m)).detail).toMatch(/^2 pengecualian/);
    await prisma.integrationEvent.update({ where: { id: a.id }, data: { status: "RESOLVED", resolution: "PROCESSED", resolvedAt: new Date() } });
    expect((await checkOf(m)).detail).toMatch(/^1 pengecualian/);
    const b = await prisma.integrationEvent.findFirstOrThrow({ where: { status: "OPEN" }, orderBy: { createdAt: "asc" } });
    await resolveIntegrationException(fx.finance, b.id, { reason: "Ditangani manual di luar FMS" });
    expect(await checkOf(m)).toMatchObject({ ok: true });
  });

  it("tanggal memakai paidAt WIB dari payload tersimpan (bukan waktu pengecualian dibuat); payload tanpa paidAt jatuh ke waktu pertama terlihat", async () => {
    // 23:30 WIB hari D(20) = 16:30 UTC hari yang sama; 00:10 WIB hari berikutnya = 17:10 UTC hari D(20) → tanggal WIB hari berikutnya
    const edge = `${addDays(monthStart(D(20)), 0)}`; // tanggal 1 bulan itu
    await openEvent(D(20), { requestBody: { payment: { paidAt: `${addDays(edge, -1)}T23:30:00+07:00` } } }); // 30/31 bulan sebelumnya WIB
    expect(await checkOf(addDays(edge, -1))).toMatchObject({ ok: false });
    await prisma.integrationEvent.deleteMany({});
    await openEvent(D(20), { requestBody: { payment: { paidAt: `${addDays(edge, -1)}T17:10:00Z` } } }); // = tanggal 1 pukul 00:10 WIB
    expect(await checkOf(addDays(edge, -1))).toMatchObject({ ok: true });
    expect(await checkOf(edge)).toMatchObject({ ok: false });
    await prisma.integrationEvent.deleteMany({});
    await openEvent(D(20), { requestBody: {}, firstSeenAt: new Date(`${D(20)}T05:00:00.000Z`) }); // tanpa paidAt → firstSeenAt
    expect(await checkOf(D(20))).toMatchObject({ ok: false });
  });

  it("bukan penghalang: bulan yang sudah berakhir dapat ditutup bila peringatan diakui satu per satu dengan catatan; tanpa pengakuan → ditolak", async () => {
    const closeDay = addDays(monthStart(D(60)), 0); // bulan yang sudah lama berakhir, setelah bulan mulai pembukuan
    await openEvent(addDays(closeDay, 3));
    // bulan-bulan sebelumnya harus ditutup berurutan: tutup dari bulan mulai pembukuan sampai bulan `closeDay`
    const first = ym(addDays(TODAY, -120));
    const last = ym(closeDay);
    let y = first.year, m = first.month;
    for (;;) {
      const list = await getPeriodChecklist(fx.finance, { year: y, month: m });
      expect(list.checks.filter((c) => c.severity === "HARD" && !c.ok), `${y}-${m}`).toEqual([]);
      const failingSoft = list.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id);
      if (y === last.year && m === last.month) {
        expect(failingSoft).toContain(ID);
        expect(list.closable).toBe(true);
        const refused = await closePeriod(fx.finance, { year: y, month: m, acknowledge: failingSoft.filter((x) => x !== ID), note: "Tutup tanpa mengakui pengecualian" }).then(() => null, (e: unknown) => e);
        expect(refused).not.toBeNull();
        await closePeriod(fx.finance, { year: y, month: m, acknowledge: failingSoft, note: "Pengecualian integrasi diakui, ditangani sesudah tutup" });
        expect((await prisma.accountingPeriod.findFirstOrThrow({ where: { year: y, month: m } })).status).toBe("CLOSED");
        break;
      }
      await closePeriod(fx.finance, { year: y, month: m, acknowledge: failingSoft, note: `Tutup ${y}-${m}` });
      m += 1; if (m > 12) { m = 1; y += 1; }
    }
  });
});
