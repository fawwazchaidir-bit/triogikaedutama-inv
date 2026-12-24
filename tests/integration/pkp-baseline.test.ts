import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { recordPkpStatusChange, seedPkpBaseline } from "@/server/services/pkp-status";
import type { AppError } from "@/server/errors";

/**
 * PKP-1 (keputusan CEO #137): garis dasar saklar PKP dari profil pajak lama — fungsi SQL `pkp_seed_baseline` (migrasi `20261227000000_pkp_baseline`), idempoten, hanya
 * mengisi tabel baru `pkp_status_changes` (company_settings tidak diubah). Tanggal berlaku = saldo awal akun kas/bank paling awal, atau 2026-01-01.
 */
let fx: Fixtures;
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
const rows = () => prisma.pkpStatusChange.findMany({ orderBy: { seq: "asc" } });
const iso = (d: Date) => d.toISOString().slice(0, 10);

beforeEach(async () => { await resetDb(); });

describe("PKP-1: garis dasar dari profil pajak lama", () => {
  it("database kosong (tanpa pengaturan perusahaan / tanpa Administrator) → tidak membuat apa-apa", async () => {
    expect(await seedPkpBaseline()).toBe(0);
    expect(await rows()).toEqual([]);
  });

  it("profil NON-PKP tanpa akun kas → satu baris 'Bukan PKP' berlaku 2026-01-01, pelaku Administrator pertama; dijalankan dua kali tidak menggandakan", async () => {
    fx = await seedFixtures();
    expect(await seedPkpBaseline()).toBe(1);
    expect(await seedPkpBaseline()).toBe(0);
    const r = await rows();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ seq: 1, isPkp: false, reason: "Garis dasar dari profil pajak lama (#137)", createdById: fx.admin.userId });
    expect(iso(r[0]!.effectiveDate)).toBe("2026-01-01");
  });

  it("profil PKP + akun kas/bank → 'PKP' berlaku sejak saldo awal akun paling awal; company_settings tidak berubah", async () => {
    fx = await seedFixtures({ finance: true, openingDate: "2025-07-01" });
    await prisma.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    const before = await prisma.companySettings.findUniqueOrThrow({ where: { id: 1 } });
    expect(await seedPkpBaseline()).toBe(1);
    const r = await rows();
    expect(r.map((x) => [x.seq, x.isPkp, iso(x.effectiveDate)])).toEqual([[1, true, "2025-07-01"]]);
    expect(await prisma.companySettings.findUniqueOrThrow({ where: { id: 1 } })).toEqual(before);
  });

  it("riwayat sudah berisi → tidak menimpa (mis. Administrator sudah mencatat lewat saklar)", async () => {
    fx = await seedFixtures();
    await recordPkpStatusChange(fx.admin, { isPkp: true, effectiveDate: "2027-03-01", reason: "Pengukuhan PKP KPP" });
    expect(await seedPkpBaseline()).toBe(0);
    expect((await rows()).map((x) => x.reason)).toEqual(["Pengukuhan PKP KPP"]);
  });

  it("pengguna sistem / non-Administrator tidak pernah dipilih sebagai pelaku: tanpa Administrator manusia → tidak membuat apa-apa", async () => {
    fx = await seedFixtures();
    await prisma.$executeRaw`UPDATE users SET role = 'FINANCE' WHERE role = 'ADMIN'`;
    await prisma.user.create({ data: { email: "sys@test.local", name: "Sistem", role: "ADMIN", isSystem: true, passwordHash: "x" } });
    expect(await seedPkpBaseline()).toBe(0);
    expect(await rows()).toEqual([]);
  });

  it("T15-11: entri pertama 'Bukan PKP' boleh (garis dasar); sesudah ada riwayat, status yang sama ditolak 409 PKP_STATUS_UNCHANGED", async () => {
    fx = await seedFixtures();
    await recordPkpStatusChange(fx.admin, { isPkp: false, effectiveDate: "2026-01-01", reason: "Garis dasar manual" });
    expect(await err(recordPkpStatusChange(fx.admin, { isPkp: false, effectiveDate: "2027-01-01", reason: "Masih bukan PKP" }))).toMatchObject({ status: 409, extra: { reason: "PKP_STATUS_UNCHANGED" } });
    await seedPkpBaseline();
    expect(await rows()).toHaveLength(1);
  });

  it("SQL langsung: dua pemanggilan bersamaan tetap menghasilkan satu baris (kunci tabel di dalam fungsi)", async () => {
    fx = await seedFixtures();
    // Ketiga pemanggilan berlomba atas kunci tabel; SIAPA pun yang menang (termasuk SQL mentah, yang hasilnya berbentuk baris, bukan angka), tepat SATU yang menyisipkan.
    // Hasil SQL mentah dinormalkan ke angka lebih dulu — kalau tidak, panggilan mentah yang menang membuat dua panggilan pertama sama-sama 0 dan tes ini gagal acak.
    const raw = prisma.$queryRaw<{ pkp_seed_baseline: number }[]>`SELECT pkp_seed_baseline()`.then((x) => Number(x[0]!.pkp_seed_baseline));
    const r = await Promise.all([seedPkpBaseline(), seedPkpBaseline(), raw]);
    expect(r.filter((x) => x === 1)).toHaveLength(1);
    expect(r.filter((x) => x === 0)).toHaveLength(2);
    expect(await rows()).toHaveLength(1);
  });
});
