/**
 * RETENSI DATA PRIBADI INTEGRASI — jalankan HARIAN lewat cron (R7-E7, keputusan CEO #120). WAJIB terpasang sebelum go-live integrasi.
 *   npm run db:integration-retention              → jalankan (mengubah data) lalu catat satu baris audit ringkasan
 *   npm run db:integration-retention -- --dry-run → HANYA MELAPORKAN berapa baris yang akan berubah (tidak menulis apa pun, tidak ada audit)
 *   npm run db:integration-retention -- --status  → pemeriksaan kesehatan: kapan run terakhir (dari audit log); kode keluar 3 bila belum pernah atau lebih tua dari 36 jam
 *
 * Yang dilakukan (hanya tabel integrasi; tidak menyentuh buku/jurnal/pembayaran/invoice; tanpa perubahan skema):
 *   (a) integration_events.requestBody — nama, email, telepon, instansi peserta diganti "[dikaburkan]" untuk baris RESOLVED/DISMISSED yang ditutup LEBIH DARI 90 hari
 *       (orderId, tanggal bayar, nominal, program tetap; baris OPEN tidak pernah disentuh);
 *   (b) api_idempotency.responseBody — dikosongkan (NULL) untuk jawaban tersimpan LEBIH DARI 7 hari (baris dan kunci tetap).
 * Idempoten (run kedua = 0 baris), per batch (transaksi singkat), aman dijalankan bersamaan. Kode keluar: 0 sukses; 1 gagal (galat dicetak); 2 argumen salah; 3 (--status) belum berjalan / terlambat.
 * Keluaran hanya JUMLAH baris dan batas waktu — tidak pernah memuat data pribadi.
 */
import "dotenv/config";
import { prisma } from "../src/server/db";
import { RETENTION_STALE_HOURS, getLastRetentionRun, runIntegrationRetention } from "../src/server/services/integration-retention";

const stamp = () => new Date().toISOString();

/** Diekspor agar dapat dipanggil di proses yang sama; mengembalikan kode keluar. */
export async function main(argv: string[], now: Date = new Date()): Promise<number> {
  const known = new Set(["--dry-run", "--status"]);
  const unknown = argv.filter((a) => !known.has(a));
  if (unknown.length > 0 || (argv.includes("--dry-run") && argv.includes("--status"))) {
    console.error(`Argumen tidak dikenal atau bertentangan: ${argv.join(" ")}\nPemakaian: db:integration-retention [-- --dry-run | --status]`);
    return 2;
  }
  if (argv.includes("--status")) {
    const last = await getLastRetentionRun(now);
    if (!last) { console.log(`[${stamp()}] retensi integrasi: BELUM PERNAH berjalan (tidak ada baris audit integration.retention.run). Pasang jadwal harian (docs/DEPLOYMENT.md §5b).`); return 3; }
    const state = last.failed ? "run terakhir GAGAL di tengah jalan" : last.stale ? `TERLAMBAT (> ${RETENTION_STALE_HOURS} jam; cron harian terlewat?)` : "OK";
    console.log(`[${stamp()}] retensi integrasi: ${state}; run terakhir ${last.at.toISOString()} (${last.ageHours.toFixed(1)} jam lalu): ${last.eventsObscured ?? "?"} pengecualian dikaburkan, ${last.idempotencyCleared ?? "?"} jawaban idempotensi dikosongkan.`);
    return last.stale || last.failed ? 3 : 0;
  }
  const dryRun = argv.includes("--dry-run");
  const r = await runIntegrationRetention({ now, dryRun });
  console.log(
    `[${stamp()}] retensi integrasi${dryRun ? " (DRY-RUN, tidak ada yang diubah)" : ""}: ${dryRun ? "AKAN dikaburkan" : "dikaburkan"} ${r.eventsObscured} pengecualian ` +
      `(ditutup sebelum ${r.eventsCutoff}, > ${r.retentionDays} hari), ${dryRun ? "AKAN dikosongkan" : "dikosongkan"} ${r.idempotencyCleared} jawaban idempotensi ` +
      `(dibuat sebelum ${r.idempotencyCutoff}, > ${r.idempotencyDays} hari)${dryRun ? "" : `; batch ${r.batches}; audit #${r.auditId}`}.`,
  );
  return 0;
}

// Dijalankan langsung (bukan diimpor test): tsx menyetel argv[1] ke berkas ini.
if (process.argv[1] && /integration-retention\.[cm]?[jt]s$/.test(process.argv[1])) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((e) => { console.error(`[${stamp()}] retensi integrasi GAGAL:`, e instanceof Error ? e.message : e); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
}
