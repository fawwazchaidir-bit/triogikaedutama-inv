import type { Actor } from "@/server/actor";
import { prisma } from "@/server/db";
import { designateClearingAccount } from "@/server/services/integration-clearing-accounts";
import type { Fixtures } from "./db";

/**
 * Tetapkan akun kas/bank sebagai AKUN PENAMPUNG payment gateway (keputusan CEO #108) lewat layanan sungguhan (Administrator + audit).
 * Wajib untuk tes yang memakai akun itu sebagai akun penerima kredensial integrasi: akun bank/kas biasa ditolak saat kredensial disimpan dan saat pembayaran diproses.
 * R7-E2 (P7R-2): penandaan DITOLAK untuk akun yang sudah punya jejak (pembayaran, entri kas, transfer, saldo awal != 0, rekening koran, ...) — tandai akun BARU yang kosong
 * (`createFreshAccount`) SEBELUM ada transaksi, bukan akun fixture bersama (Bank Mandiri bersaldo awal Rp10.000.000, Kas Kecil Rp1.000.000).
 */
export async function markClearing(admin: Actor, cashAccountId: string): Promise<void> {
  await designateClearingAccount(admin, { cashAccountId });
}

/**
 * Akun kas/bank BARU yang kosong (saldo awal 0 kecuali diminta lain, tanpa transaksi) — satu-satunya jenis akun yang boleh ditandai sebagai akun penampung (R7-E2).
 * Memakai akun bagan akun fixture (1-1200 untuk BANK, 1-1100 untuk KAS); `fx` harus berasal dari `seedFixtures({ finance: true })`.
 */
export async function createFreshAccount(
  fx: Pick<Fixtures, "coa">, name: string, opts: { kind?: "KAS" | "BANK"; openingDate?: string; openingBalance?: bigint } = {},
): Promise<string> {
  const kind = opts.kind ?? "BANK";
  const a = await prisma.cashAccount.create({
    data: {
      name, kind, coaAccountId: fx.coa[kind === "KAS" ? "1-1100" : "1-1200"]!, openingBalance: opts.openingBalance ?? 0n,
      openingDate: new Date(`${opts.openingDate ?? "2026-01-01"}T00:00:00.000Z`),
    },
  });
  return a.id;
}
