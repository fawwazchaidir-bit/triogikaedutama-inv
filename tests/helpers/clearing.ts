import type { Actor } from "@/server/actor";
import { designateClearingAccount } from "@/server/services/integration-clearing-accounts";

/**
 * Tetapkan akun kas/bank sebagai AKUN PENAMPUNG payment gateway (keputusan CEO #108) lewat layanan sungguhan (Administrator + audit).
 * Wajib untuk tes yang memakai akun itu sebagai akun penerima kredensial integrasi: akun bank/kas biasa ditolak saat kredensial disimpan dan saat pembayaran diproses.
 */
export async function markClearing(admin: Actor, cashAccountId: string): Promise<void> {
  await designateClearingAccount(admin, { cashAccountId });
}
