import "server-only";
import { createHash } from "node:crypto";

/**
 * Hash foto penutupan: neraca saldo per tanggal sebagai pasangan [kode akun, saldo bersih], urut kode. Dipakai foto periode kas (`periods.ts`),
 * kunci saldo awal akrual (WP-09, hash neraca saldo kas per S−1) dan foto buku akrual per bulan (WP-10). Nama akun tidak ikut di-hash.
 */
export const hashTb = (asOf: string, rows: { code: string; net: number }[]) =>
  createHash("sha256").update(JSON.stringify({ asOf, rows: [...rows].sort((a, b) => a.code.localeCompare(b.code)).map((r) => [r.code, r.net]) })).digest("hex");
