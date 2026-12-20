import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db";
import { Errors } from "../errors";

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * Status kunci saldo awal akrual (WP-09) — dipisah dari `accrual-opening.ts` agar layanan pencatat (jurnal akrual, tagihan pemasok,
 * jadwal prabayar, jadwal program) dapat memeriksanya tanpa impor melingkar. Pagar akhirnya trigger `accrual_opening_frozen()`.
 */
export async function accrualOpeningLocked(db: Client = prisma): Promise<boolean> {
  const r = await db.$queryRaw<{ locked: boolean }[]>`SELECT accrual_opening_locked() AS locked`;
  return r[0]?.locked === true;
}

/** Tolak perubahan atas komponen saldo awal akrual (R0) setelah dikunci — pesan sama dengan trigger. */
export async function assertAccrualOpeningOpen(db: Client, what: string): Promise<void> {
  if (await accrualOpeningLocked(db)) throw Errors.conflict(`Saldo awal akrual sudah dikunci: ${what} tidak dapat diubah (buka kunci saldo awal akrual dulu).`);
}
