import "server-only";
import { createHash } from "node:crypto";

/**
 * Hash foto penutupan: neraca saldo per tanggal sebagai pasangan [kode akun, saldo bersih], urut kode. Dipakai foto periode kas (`periods.ts`),
 * kunci saldo awal akrual (WP-09, hash neraca saldo kas per S−1) dan foto buku akrual per bulan (WP-10). Nama akun tidak ikut di-hash.
 */
export const hashTb = (asOf: string, rows: { code: string; net: number }[]) =>
  createHash("sha256").update(JSON.stringify({ asOf, rows: [...rows].sort((a, b) => byCode(a.code, b.code)).map((r) => [r.code, r.net]) })).digest("hex");

/**
 * P2 C-18: urutan kode akun untuk hash = urutan code unit (tanpa locale), sehingga hash yang dibuat server Next dan diperiksa skrip `tsx`
 * (db:reconcile) tidak bergantung ICU/locale. Untuk kode berformat d-dddd (semua bagan akun) urutannya identik dengan `localeCompare`,
 * sehingga hash foto yang sudah tersimpan tetap cocok (diperiksa `scripts/sql/pra-deploy-c18-kode-akun.sql` + db:reconcile).
 */
export const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
