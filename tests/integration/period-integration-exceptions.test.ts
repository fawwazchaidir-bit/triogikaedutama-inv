import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import type { MachineCreds } from "../helpers/machine";
import { makeCallers, payloadAhead as payload } from "../helpers/participant-payload";
import { reprocessIntegrationException, resolveIntegrationException } from "@/server/services/integration-exceptions";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * WI-9 (keputusan CEO #116), DIPERJELAS #123 (R7-E3; menegaskan #107(3)): pemeriksaan tutup periode memuat butir WAJIB (HARD) "pengecualian integrasi OPEN bertanggal ≤ akhir bulan" —
 * kotak Pengecualian harus bersih sebelum tutup buku. Butir ini sebelumnya PERINGATAN (SOFT) yang dapat diakui (K-9 lama); tes K-9 lama DIBALIK di sini: kini severity HARD, tidak dapat
 * diakui, dan menolak penutupan. Alasannya: pengecualian yang diselesaikan SESUDAH bulannya ditutup memaksa bulan itu dibuka kembali (membuka kembali bulan akrual yang beku itu mahal).
 * Finance tetap dapat menyelesaikannya lewat Proses ulang (berhasil) atau Tandai selesai (alasan ≥ 5 karakter). Tanggal = tanggal bayar (WIB) dari payload tersimpan; pengecualian
 * bertanggal SESUDAH akhir bulan tidak memblokir bulan itu. Tanpa pengecualian OPEN (integrasi tidak dipakai) butir ini lolos.
 * Baris kotak masuk dibuat langsung (isi payload minimal) agar sebagian besar tes tidak bergantung pada jalur pemrosesan pembayaran; satu tes memakai alur NYATA (route bertanda tangan → Proses ulang).
 */
const TODAY = todayIso("Asia/Jakarta");
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const D = (n: number) => addDays(TODAY, -n);
let fx: Fixtures;
let clientId: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post } = makeCallers(() => creds);
const ID = "integration-exceptions";

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: addDays(TODAY, -120) });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = await prisma.cashAccount.create({ data: { name: "Midtrans", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${addDays(TODAY, -120)}T00:00:00.000Z`) } });
  await markClearing(fx.admin, acct.id);
  const { client, secret } = await createApiClient(fx.admin, { name: "Web utama", scopes: ["participant-payments:write"], receivingCashAccountId: acct.id, goLiveDate: addDays(TODAY, -100) });
  clientId = client.id;
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: (await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } })).systemUserId };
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
/** Tutup berurutan dari bulan mulai pembukuan sampai SEBELUM bulan `target`; setiap butir peringatan diakui (catatan wajib). Butir WAJIB harus bersih di semua bulan itu. */
async function closeUpTo(target: { year: number; month: number }) {
  const first = ym(addDays(TODAY, -120));
  let y = first.year, m = first.month;
  while (!(y === target.year && m === target.month)) {
    const list = await getPeriodChecklist(fx.finance, { year: y, month: m });
    expect(list.checks.filter((c) => c.severity === "HARD" && !c.ok), `${y}-${m}`).toEqual([]);
    await closePeriod(fx.finance, { year: y, month: m, acknowledge: list.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id), note: `Tutup ${y}-${m}` });
    m += 1; if (m > 12) { m = 1; y += 1; }
  }
}
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const periodRow = (y: number, m: number) => prisma.accountingPeriod.findFirst({ where: { year: y, month: m } });
const closeAudits = () => prisma.auditLog.count({ where: { action: "period.close" } });

describe("WI-9 + #123: butir WAJIB 'pengecualian integrasi OPEN bertanggal ≤ akhir bulan'", () => {
  it("bersih → ok (HARD, bukan lagi SOFT); ada OPEN bertanggal bayar ≤ akhir bulan → gagal untuk bulan itu dan sesudahnya, tidak untuk bulan sebelumnya", async () => {
    expect(await checkOf(D(20))).toMatchObject({ id: ID, severity: "HARD", ok: true, detail: "Bersih" });
    await openEvent(D(20));
    const here = await checkOf(D(20));
    expect(here).toMatchObject({ severity: "HARD", ok: false });
    expect(here.detail).toMatch(/^1 pengecualian integrasi OPEN bertanggal bayar ≤ \d{4}-\d{2}-\d{2}/);
    expect(here.detail).toMatch(/Proses ulang/);
    expect(here.detail).toMatch(/Tandai selesai/);
    expect(await checkOf(addDays(D(20), 40))).toMatchObject({ severity: "HARD", ok: false }); // bulan-bulan berikutnya memuatnya juga
    expect(await checkOf(addDays(monthStart(D(20)), -1))).toMatchObject({ ok: true }); // bulan sebelum tanggal bayar
    expect(await checkOf(D(20))).toMatchObject({ ok: false });
  });

  it("butir ini MENGHALANGI daftar periksa: closable = false dan hanya butir ini yang gagal di antara butir WAJIB (bulan yang sudah berakhir dan berurutan)", async () => {
    const first = ym(addDays(TODAY, -120));
    await openEvent(addDays(monthStart(addDays(TODAY, -120)), 2)); // bulan pertama pembukuan (sudah lama berakhir, tanpa bulan sebelumnya)
    const list = await getPeriodChecklist(fx.finance, first);
    expect(list.checks.filter((c) => c.severity === "HARD" && !c.ok).map((c) => c.id)).toEqual([ID]);
    expect(list.closable).toBe(false);
    await prisma.integrationEvent.deleteMany({});
    expect((await getPeriodChecklist(fx.finance, first)).closable).toBe(true);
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
    const b = await prisma.integrationEvent.findFirstOrThrow({ where: { status: "OPEN", requestBody: { path: ["payment", "paidAt"], string_contains: addDays(base, 6) } } });
    await resolveIntegrationException(fx.finance, b.id, { reason: "Ditangani manual di luar FMS" });
    expect(await checkOf(m)).toMatchObject({ ok: true }); // sisa satu OPEN bertanggal bulan LEBIH BARU: tidak memblokir bulan ini
    expect((await checkOf(addDays(base, 45))).detail).toMatch(/^1 pengecualian/);
  });

  it("tanggal memakai paidAt WIB dari payload tersimpan (bukan waktu pengecualian dibuat); payload tanpa paidAt jatuh ke waktu pertama terlihat; batas akhir bulan INKLUSIF", async () => {
    // 23:30 WIB hari D(20) = 16:30 UTC hari yang sama; 00:10 WIB hari berikutnya = 17:10 UTC hari D(20) → tanggal WIB hari berikutnya
    const edge = `${addDays(monthStart(D(20)), 0)}`; // tanggal 1 bulan itu
    await openEvent(D(20), { requestBody: { payment: { paidAt: `${addDays(edge, -1)}T23:30:00+07:00` } } }); // 30/31 bulan sebelumnya WIB = TEPAT akhir bulan
    expect(await checkOf(addDays(edge, -1))).toMatchObject({ ok: false });
    await prisma.integrationEvent.deleteMany({});
    await openEvent(D(20), { requestBody: { payment: { paidAt: `${addDays(edge, -1)}T17:10:00Z` } } }); // = tanggal 1 pukul 00:10 WIB
    expect(await checkOf(addDays(edge, -1))).toMatchObject({ ok: true });
    expect(await checkOf(edge)).toMatchObject({ ok: false });
    await prisma.integrationEvent.deleteMany({});
    await openEvent(D(20), { requestBody: {}, firstSeenAt: new Date(`${D(20)}T05:00:00.000Z`) }); // tanpa paidAt → firstSeenAt
    expect(await checkOf(D(20))).toMatchObject({ ok: false });
  });

  it("penghalang SUNGGUHAN: bulan yang sudah berakhir DITOLAK ditutup selama ada OPEN, walau semua butir peringatan diakui (butir ini tidak dapat diakui); LOLOS setelah 'Tandai selesai' beralasan", async () => {
    const closeDay = monthStart(D(60)); // bulan yang sudah lama berakhir, setelah bulan mulai pembukuan
    const target = ym(closeDay);
    const blocking = await openEvent(addDays(closeDay, 3));
    await openEvent(addDays(closeDay, 45)); // bertanggal bulan LEBIH BARU: tidak ikut memblokir bulan target
    await closeUpTo(target);

    const list = await getPeriodChecklist(fx.finance, target);
    expect(list.checks.filter((c) => c.severity === "HARD" && !c.ok).map((c) => c.id)).toEqual([ID]);
    expect(list.closable).toBe(false);
    const allSoft = list.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id);
    const auditsBefore = await closeAudits();
    // Diakui pun tetap ditolak (id HARD tidak dapat diakui): pesan menyebut jumlah dan cara menyelesaikan.
    const refused = await err(closePeriod(fx.finance, { year: target.year, month: target.month, acknowledge: [...allSoft, ID], note: "Mencoba menutup dengan pengecualian OPEN" }));
    expect(refused).toBeInstanceOf(AppError);
    expect(refused).toMatchObject({ status: 409 });
    expect(refused!.message).toMatch(/Belum dapat ditutup: Tidak ada pengecualian integrasi menunggu penanganan bertanggal ≤ akhir bulan \(1 pengecualian integrasi OPEN bertanggal bayar ≤ \d{4}-\d{2}-\d{2}/);
    expect(refused!.message).toMatch(/Proses ulang/);
    expect(refused!.message).toMatch(/Tandai selesai/);
    expect((await periodRow(target.year, target.month))?.status ?? "OPEN").not.toBe("CLOSED");
    expect(await closeAudits()).toBe(auditsBefore);

    await resolveIntegrationException(fx.finance, blocking.id, { reason: "Ditangani manual di luar FMS" });
    const after = await getPeriodChecklist(fx.finance, target);
    expect(after.checks.find((c) => c.id === ID)).toMatchObject({ ok: true, severity: "HARD", detail: "Bersih" });
    expect(after.closable).toBe(true);
    await closePeriod(fx.finance, { year: target.year, month: target.month, acknowledge: after.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id), note: "Kotak Pengecualian bersih, ditutup" });
    expect((await periodRow(target.year, target.month))!.status).toBe("CLOSED");
    expect(await closeAudits()).toBe(auditsBefore + 1);
    // Butir wajib tidak pernah masuk daftar peringatan yang diakui (hanya SOFT yang diakui).
    const ack = ((await periodRow(target.year, target.month))!.acknowledged as { id: string }[]).map((a) => a.id);
    expect(ack).not.toContain(ID);
  });

  it("pengecualian ditangani lewat Proses ulang yang BERHASIL juga melepas penghalang: pembayaran web NYATA ditolak (PKP) → tutup ditolak; profil dikoreksi + Proses ulang → baris RESOLVED, bulan dapat ditutup", async () => {
    const day = addDays(monthStart(D(60)), 3);
    const target = ym(day);
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    const r = await post(payload({ registration: { registeredAt: `${day}T09:00:00+07:00` }, payment: { paidAt: `${day}T10:00:00+07:00` } }));
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ reason: "TAX_PROFILE_MISMATCH" });
    const ev = await prisma.integrationEvent.findFirstOrThrow({ where: { status: "OPEN" } });
    expect(await checkOf(day)).toMatchObject({ severity: "HARD", ok: false });
    await closeUpTo(target);
    const refused = await err(closePeriod(fx.finance, { year: target.year, month: target.month, acknowledge: [], note: "Mencoba menutup" }));
    expect(refused).toMatchObject({ status: 409 });
    expect(refused!.message).toMatch(/1 pengecualian integrasi OPEN/);

    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: false } });
    const out = await reprocessIntegrationException(fx.finance, ev.id, {});
    expect(out.alreadyRecorded).toBe(false);
    expect((await prisma.integrationEvent.findUniqueOrThrow({ where: { id: ev.id } })).status).toBe("RESOLVED");
    const list = await getPeriodChecklist(fx.finance, target);
    expect(list.checks.find((c) => c.id === ID)).toMatchObject({ ok: true, severity: "HARD" });
    expect(list.checks.filter((c) => c.severity === "HARD" && !c.ok)).toEqual([]);
    expect(list.closable).toBe(true);
    await closePeriod(fx.finance, { year: target.year, month: target.month, acknowledge: list.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id), note: "Diproses ulang, kotak bersih" });
    expect((await periodRow(target.year, target.month))!.status).toBe("CLOSED");
  });
});
