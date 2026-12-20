/**
 * BACKFILL NOTA KREDIT REFUND (buku akrual WP-05, G0-7) — idempoten, aman dijalankan berulang.
 *   npm run accrual:backfill-credit-notes
 * Membuat nota kredit TERBIT untuk setiap refund bertanggal ≥ tanggal mulai buku akrual (dan ≥ tanggal invoice) yang belum punya; refund yang sudah dibalik →
 * nota kreditnya langsung dibatalkan pada tanggal pembalikannya. Logikanya di fungsi SQL `backfill_refund_credit_notes()` (migrasi 20261208000000), yang juga
 * dipanggil migrasi itu sendiri dan WAJIB dipanggil wizard saldo awal (WP-09) setelah tanggal mulai buku akrual diisi.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const n = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ n: number }[]>`SELECT backfill_refund_credit_notes() AS n`;
    const created = Number(rows[0]?.n ?? 0);
    if (created > 0) {
      await tx.auditLog.create({ data: { action: "creditnote.backfill", entityType: "CreditNote", summary: `${created} nota kredit refund dibuat oleh backfill (skrip)`, after: { created } } });
    }
    return created;
  });
  const s = await prisma.companySettings.findUnique({ where: { id: 1 }, select: { accrualStartDate: true } });
  if (!s?.accrualStartDate) console.log("Buku akrual belum diaktifkan (tanggal mulai kosong): tidak ada yang dibuat.");
  console.log(`✔ Backfill nota kredit refund selesai: ${n} nota kredit dibuat.`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
