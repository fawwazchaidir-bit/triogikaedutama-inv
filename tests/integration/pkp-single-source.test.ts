import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { getPkpStatus, isPkpForIntegration, pkpStatusAt, recordPkpStatusChange, seedPkpBaseline } from "@/server/services/pkp-status";
import { getTaxProfile, getVatSummary, updateTaxProfile } from "@/server/services/finance-tax";
import { TODAY } from "../helpers/participant-payload";

/**
 * PKP-2 (keputusan CEO #137): satu fungsi baca `pkpStatusAt(db, date)` dengan kunci baca; `isPkpForIntegration` = saklar saja (acuan tanggal bayar, #138).
 * Hitung tangan: garis dasar "bukan PKP" berlaku D(40); PKP berlaku D(10); koreksi "bukan PKP" berlaku D(10) (seq lebih besar, tanggal sama) lalu PKP lagi D(3).
 */
let fx: Fixtures;
const at = (d: string) => prisma.$transaction((tx) => pkpStatusAt(tx, d));
const change = (isPkp: boolean, effectiveDate: string, reason = "Perubahan status PKP uji") => recordPkpStatusChange(fx.admin, { isPkp, effectiveDate, reason });

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: D(40) });
});

describe("PKP-2: pkpStatusAt — satu sumber, menurut tanggal", () => {
  it("tanggal berlaku ≤ D terbesar, seq terbesar bila tanggal sama; sebelum garis dasar = bukan PKP", async () => {
    expect(await seedPkpBaseline()).toBe(1); // bukan PKP sejak D(40)
    await change(true, D(10));
    await change(false, D(10), "Koreksi: salah catat tanggal");
    await change(true, D(3));
    expect(await at(D(41))).toBe(false); // sebelum garis dasar
    expect(await at(D(40))).toBe(false);
    expect(await at(D(11))).toBe(false);
    expect(await at(D(10))).toBe(false); // seq 3 (koreksi) mengalahkan seq 2 pada tanggal sama
    expect(await at(D(4))).toBe(false);
    expect(await at(D(3))).toBe(true);
    expect(await at(D(0))).toBe(true);
  });

  it("profil pajak lama TIDAK dibaca begitu riwayat berisi: profil PKP + garis dasar bukan PKP → bukan PKP; profil bukan PKP + saklar PKP → PKP", async () => {
    await seedPkpBaseline();
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    expect(await at(D(0))).toBe(false);
    expect(await at(D(41))).toBe(false); // sebelum garis dasar: tetap tidak membaca profil
    expect(await prisma.$transaction((tx) => isPkpForIntegration(tx, D(0)))).toEqual({ pkp: false, source: "switch" });
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: false } });
    await change(true, D(5));
    expect(await at(D(0))).toBe(true);
    expect(await prisma.$transaction((tx) => isPkpForIntegration(tx, D(0)))).toEqual({ pkp: true, source: "switch" });
  });

  it("riwayat kosong (garis dasar belum dapat dibuat) → garis dasar tersirat = profil pajak lama, sama dengan yang akan ditulis pkp_seed_baseline", async () => {
    expect(await prisma.pkpStatusChange.count()).toBe(0);
    expect(await prisma.$transaction((tx) => isPkpForIntegration(tx, D(0)))).toEqual({ pkp: false, source: "implicit-baseline" });
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    expect(await at(D(0))).toBe(true);
    await seedPkpBaseline();
    expect(await at(D(0))).toBe(true);
    expect(await prisma.$transaction((tx) => isPkpForIntegration(tx, D(0)))).toEqual({ pkp: true, source: "switch" });
  });

  it("kunci baca: selama transaksi pembaca belum selesai, pencatatan perubahan saklar MENUNGGU (tidak ada perubahan yang menyelip di sela baca dan commit)", async () => {
    await seedPkpBaseline();
    const order: string[] = [];
    const reader = prisma.$transaction(async (tx) => {
      expect(await pkpStatusAt(tx, D(1))).toBe(false);
      order.push("baca");
      await new Promise((r) => setTimeout(r, 1_200));
      order.push("commit-pembaca");
    }, { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 200));
    const writer = change(true, D(1)).then(() => order.push("perubahan-tercatat"));
    await Promise.all([reader, writer]);
    expect(order).toEqual(["baca", "commit-pembaca", "perubahan-tercatat"]);
    expect(await at(D(1))).toBe(true);
  });
});

const monthStartOf = (iso: string, back: number) => { const d = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 - back, 1)); return d.toISOString().slice(0, 10); };
const lastDayOf = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);

describe("PKP-3: semua pembaca beralih ke saklar", () => {
  it("getTaxProfile.isPkp = saklar hari ini (bukan company_settings.isPkp); regime & tarif tetap dari pengaturan perusahaan", async () => {
    await seedPkpBaseline();
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true, corporateTaxRegime: "GENERAL", corporateTaxRateBps: 2200 } });
    expect(await getTaxProfile(fx.staff)).toEqual({ isPkp: false, regime: "GENERAL", rateBps: 2200 });
    await change(true, D(0));
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: false } });
    expect(await getTaxProfile(fx.finance)).toEqual({ isPkp: true, regime: "GENERAL", rateBps: 2200 });
    expect((await getPkpStatus(fx.finance)).inForce).toBe(true);
  });

  it("rekap PPN: status PKP PER BULAN menurut saklar pada tanggal akhir bulan itu (hitung tangan: PKP berlaku tanggal terakhir bulan lalu)", async () => {
    const m2 = monthStartOf(TODAY, 2), m1 = monthStartOf(TODAY, 1);
    await recordPkpStatusChange(fx.admin, { isPkp: false, effectiveDate: m2, reason: "Garis dasar bukan PKP" });
    await change(true, lastDayOf(m1.slice(0, 7)), "Pengukuhan PKP akhir bulan");
    const v = await getVatSummary(fx.finance, { from: m2, to: TODAY });
    expect(v.rows.map((r) => [r.month, r.isPkp])).toEqual([[m2.slice(0, 7), false], [m1.slice(0, 7), true], [TODAY.slice(0, 7), true]]);
    expect(v.isPkp).toBe(true);
    // Hari sebelum tanggal berlaku: bulan lalu dipotong pada hari sebelumnya → bukan PKP (rentang berakhir sebelum tanggal berlaku).
    const before = await getVatSummary(fx.finance, { from: m2, to: addDaysIso(lastDayOf(m1.slice(0, 7)), -1) });
    expect(before.rows.map((r) => r.isPkp)).toEqual([false, false]);
    expect(before.isPkp).toBe(false);
  });
});

describe("PKP-4 (#149): profil pajak tidak lagi mengubah status PKP", () => {
  it("isPkp pada isian → 422 PKP_VIA_SWITCH_ONLY (true maupun false), tanpa audit, company_settings tidak berubah; rezim/tarif tanpa isPkp tetap tersimpan", async () => {
    await seedPkpBaseline();
    const before = await prisma.companySettings.findUniqueOrThrow({ where: { id: 1 } });
    for (const isPkp of [true, false]) {
      const e = await updateTaxProfile(fx.admin, { isPkp, regime: "GENERAL", rateBps: 2200 }).then(() => null, (x: unknown) => x);
      expect(e, String(isPkp)).toMatchObject({ status: 422, extra: { reason: "PKP_VIA_SWITCH_ONLY" } });
    }
    expect(await prisma.auditLog.count({ where: { action: "tax.profile" } })).toBe(0);
    expect(await prisma.companySettings.findUniqueOrThrow({ where: { id: 1 } })).toEqual(before);
    expect(await updateTaxProfile(fx.admin, { regime: "GENERAL", rateBps: 2200 })).toEqual({ isPkp: false, regime: "GENERAL", rateBps: 2200 });
    const after = await prisma.companySettings.findUniqueOrThrow({ where: { id: 1 } });
    expect([after.isPkp, after.corporateTaxRegime, after.corporateTaxRateBps]).toEqual([before.isPkp, "GENERAL", 2200]);
  });

  it("SQL langsung: kolom company_settings.isPkp yang diubah di luar layanan tidak memengaruhi status apa pun begitu garis dasar ada", async () => {
    await seedPkpBaseline();
    await prisma.$executeRaw`UPDATE company_settings SET "isPkp" = true WHERE id = 1`;
    expect((await getTaxProfile(fx.finance)).isPkp).toBe(false);
    expect((await getPkpStatus(fx.finance)).inForce).toBe(false);
  });
});

function addDaysIso(iso: string, n: number) { return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10); }
