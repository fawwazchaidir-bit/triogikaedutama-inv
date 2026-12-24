import type { Actor } from "@/server/actor";
import { prisma } from "@/server/db";
import { designateClearingAccount } from "@/server/services/integration-clearing-accounts";

/**
 * Tetapkan akun kas/bank sebagai AKUN PENAMPUNG payment gateway (keputusan CEO #108) lewat layanan sungguhan (Administrator + audit).
 * Wajib untuk tes yang memakai akun itu sebagai akun penerima kredensial integrasi: akun bank/kas biasa ditolak saat kredensial disimpan dan saat pembayaran diproses.
 * R7-E2 (P7R-2): penandaan DITOLAK untuk akun yang sudah punya jejak (pembayaran, entri kas, transfer, saldo awal != 0, rekening koran, ...) — tandai akun BARU yang kosong
 * (`createFreshAccount`) SEBELUM ada transaksi, bukan akun fixture bersama (Bank Mandiri bersaldo awal Rp10.000.000, Kas Kecil Rp1.000.000).
 * R7-F4 (T2-4): penandaan juga DITOLAK bila akun kas lain memakai akun bagan yang sama — akun penampung memakai akun bagan baru khusus (`createClearingCoa`), bukan 1-1100/1-1200 fixture.
 */
export async function markClearing(admin: Actor, cashAccountId: string): Promise<void> {
  await designateClearingAccount(admin, { cashAccountId });
}

/**
 * Akun bagan aset lancar BARU khusus untuk akun penampung (R7-F4, T2-4): kode bebas berikutnya mulai 1-1210 (tidak bentrok dengan akun bagan yang dibuat sebuah tes secara langsung),
 * jenis Aset, bukan akun yang dapat dipilih pada entri kas manual — persis langkah Administrator di Pengaturan → Keuangan → Bagan akun. `designateClearingAccount` menolak akun
 * yang akun bagannya dipakai akun kas/bank lain (mis. 1-1200 milik Bank Mandiri), jadi akun penampung WAJIB memakai akun bagan seperti ini.
 */
export async function createClearingCoa(name = "Midtrans (dalam penyelesaian)"): Promise<string> {
  const used = new Set((await prisma.coaAccount.findMany({ where: { code: { startsWith: "1-12" } }, select: { code: true } })).map((c) => c.code));
  for (let n = 1210; n <= 1299; n++) {
    const code = `1-${n}`;
    if (!used.has(code)) return (await prisma.coaAccount.create({ data: { code, name, type: "ASET", manualEntry: false } })).id;
  }
  throw new Error("Kode akun bagan 1-1210…1-1299 sudah habis dipakai.");
}

/**
 * Akun kas/bank BARU yang kosong (saldo awal 0 kecuali diminta lain, tanpa transaksi) pada akun bagan BARU khusus (`createClearingCoa`) — satu-satunya jenis akun yang boleh ditandai
 * sebagai akun penampung (R7-E2: bersih dari jejak; R7-F4: akun bagan tidak dipakai akun kas lain). Butuh `seedFixtures({ finance: true })` (bagan akun terisi).
 */
export async function createFreshAccount(name: string, opts: { kind?: "KAS" | "BANK"; openingDate?: string; openingBalance?: bigint } = {}): Promise<string> {
  const a = await prisma.cashAccount.create({
    data: {
      name, kind: opts.kind ?? "BANK", coaAccountId: await createClearingCoa(name), openingBalance: opts.openingBalance ?? 0n,
      openingDate: new Date(`${opts.openingDate ?? "2026-01-01"}T00:00:00.000Z`),
    },
  });
  return a.id;
}
