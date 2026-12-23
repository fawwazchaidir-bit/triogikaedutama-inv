/**
 * HANYA-BACA. Menghitung ulang hash SETIAP foto tutup buku dengan mesin aplikasi (fungsi yang sama dengan halaman Tutup Buku):
 * foto buku kas per periode tertutup (hashTb neraca saldo) dan foto buku akrual per bulan. Dipakai verifikasi-penyamaran.sh sebelum &
 * sesudah penyamaran (db:reconcile hanya membandingkan total aset untuk foto kas; skrip ini membandingkan hash-nya).
 *
 *   docker compose run --rm --no-deps -v "$PWD/<folder alat>/scripts/staging:/alat:ro" migrate \
 *     npx tsx --conditions=react-server /alat/periksa-hash-foto.ts
 *
 * Keluaran: satu baris per periode "YYYY-MM kas=cocok|TIDAK COCOK|- akrual=cocok|TIDAK COCOK|-"; kode keluar 1 bila ada yang TIDAK COCOK.
 */
import { listPeriods } from "@/server/services/periods";
import { prisma } from "@/server/db";

async function main() {
  // Pelaku sintetis untuk izin baca (finance:view). Tidak menulis apa pun; tidak membuat entri audit.
  const actor = { userId: "00000000-0000-4000-8000-000000000000", email: "verifikasi@staging", name: "Verifikasi staging", role: "ADMIN" as const };
  const list = await listPeriods(actor);
  let buruk = 0, kas = 0, akrual = 0;
  const label = (v: boolean | null | undefined) => (v === true ? "cocok" : v === false ? "TIDAK COCOK" : "-");
  for (const p of list.periods) {
    const k = p;
    if (k.state !== "CLOSED" && k.accrual?.verified == null) continue;
    if (k.verified === false || k.accrual?.verified === false) buruk++;
    if (k.verified === true) kas++;
    if (k.accrual?.verified === true) akrual++;
    console.log(`${k.year}-${String(k.month).padStart(2, "0")} kas=${label(k.verified)} akrual=${label(k.accrual?.verified)}`);
  }
  console.log(`Ringkasan: ${kas} foto kas cocok, ${akrual} foto akrual cocok, ${buruk} TIDAK COCOK.`);
  if (buruk) process.exitCode = 1;
}
main().catch((e) => { console.error(`Gagal: ${e instanceof Error ? e.message : e}`); process.exitCode = 1; }).finally(() => prisma.$disconnect());
