import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db";
import { Errors } from "../errors";
import { dateToIso } from "../json";
import { formatDateLong } from "@/lib/format";

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * ═══════════ KUNCI BUKU AKRUAL (WP-10) ═══════════
 * `accrualLockedThrough` = akhir bulan foto buku akrual AKTIF terakhir (`accrual_locked_through()`, diturunkan dari
 * `accounting_period_accrual_snapshots`). Selalu ≤ kunci buku kas (foto hanya untuk bulan yang kasnya ditutup; buka kembali kas menonaktifkan foto).
 * Dipisah dari `accrual-periods.ts` agar layanan pencatat (jadwal program, nota kredit, tagihan, prabayar, jurnal akrual) dapat memeriksanya
 * tanpa impor melingkar. Pagar akhirnya trigger `accrual_freeze_guard()` (pesan sama).
 */
export async function getAccrualLockedThrough(db: Client = prisma): Promise<string | null> {
  const r = await db.$queryRaw<{ d: Date | null }[]>`SELECT accrual_locked_through() AS d`;
  return r[0]?.d ? dateToIso(r[0].d) : null;
}

/** Hari setelah `iso` (YYYY-MM-DD). */
export const nextDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Kunci BERSAMA 'books_lock' (tutup buku & "Bekukan buku akrual" memegangnya eksklusif) lalu baca `accrualLockedThrough`: pembacaan stabil sampai
 * transaksi selesai, sehingga pencatatan tidak lolos di sela pembekuan yang sedang berjalan. Urutan kunci sama dengan trigger (`books_lock` dulu).
 */
export async function lockedAccrualThrough(tx: Client): Promise<string | null> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('books_lock'))`;
  return getAccrualLockedThrough(tx);
}

/** Hari pertama yang masih terbuka di buku akrual: max(`floor`, accrualLockedThrough + 1). Mengambil kunci bersama 'books_lock'. */
export async function accrualOpenFrom(tx: Client, floor: string): Promise<string> {
  const lock = await lockedAccrualThrough(tx);
  if (!lock) return floor;
  const next = nextDay(lock);
  return next > floor ? next : floor;
}

/** Tolak tanggal di dalam periode akrual yang sudah dibekukan. Dipanggil di dalam transaksi pencatatan; pagar akhirnya trigger database. */
export async function assertAccrualPeriodOpen(db: Client, date: string, what: string, field: string): Promise<void> {
  const lock = await lockedAccrualThrough(db);
  if (lock && date <= lock) {
    const message = `Buku akrual sudah ditutup sampai ${formatDateLong(lock)}: ${what} bertanggal ${formatDateLong(date)} tidak dapat dicatat. Gunakan tanggal setelah ${formatDateLong(lock)}, atau buka kembali periodenya di halaman Tutup Buku (Finance Manager/Admin).`;
    throw Errors.validation(message, { [field]: message });
  }
}
