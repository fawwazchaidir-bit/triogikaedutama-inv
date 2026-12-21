import "server-only";
import type { Tx } from "../db";
import { Errors } from "../errors";

/**
 * Kunci baris invoice (SELECT … FOR UPDATE) selama transaksi berjalan.
 * Semua operasi yang mengubah invoice/pembayaran (edit draft, terbit, batal, catat/balikkan pembayaran)
 * memanggil ini lebih dulu → operasi pada invoice yang sama berjalan SATU PER SATU, sehingga
 * klik ganda, dua tab, atau dua pengguna tidak dapat menimbulkan penerbitan/pembayaran ganda.
 *
 * R6-B4 (audit PR #6 A-11): urutan kunci baku = kunci penasihat 'books_lock' (BERSAMA) → baris invoice → accrual_opening — sama dengan trigger
 * rencana pengakuan (C-02, migrasi 20261217000000) dan penutupan/pembekuan (yang memegang 'books_lock' EKSKLUSIF lalu membaca data). Karena
 * semua jalur aplikasi yang mengunci baris invoice (terbit, ubah jadwal, pembayaran/refund/pembalik, nota kredit, batal, inventaris saldo awal)
 * lewat fungsi ini, kunci bersama diambil di sini lebih dulu. Kunci bersama boleh diambil ulang dalam transaksi yang sama dan tidak bentrok
 * dengan kunci eksklusif yang dipegang transaksi itu sendiri.
 */
export async function lockInvoice(tx: Tx, id: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext('books_lock'))`;
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM invoices WHERE id = ${id}::uuid FOR UPDATE`;
  if (rows.length === 0) throw Errors.notFound("Invoice");
}
