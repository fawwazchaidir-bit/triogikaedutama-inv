/**
 * BUAT BARIS PENCOCOKAN SETTLEMENT UNTUK PEMBAYARAN WEB YANG BELUM PUNYA (R7-C2, keputusan #113).
 *   npm run db:settlement-backfill            → HANYA MELAPORKAN (tidak menulis apa pun)
 *   npm run db:settlement-backfill -- --apply → membuat baris berstatus BELUM_DICOCOKKAN
 *
 * Pembayaran web yang dicatat SETELAH fitur ini mendapat barisnya otomatis (di transaksi yang sama dengan pembayarannya); skrip ini hanya untuk pembayaran yang dicatat
 * sebelumnya (mis. basis data uji/staging). Hanya MENAMBAH baris di tabel integrasi `integration_settlement_matches` (tidak menyentuh payments/invoices/buku kas), dilewati bila
 * baris sudah ada (aman diulang), dan impor laporan settlement juga melakukannya otomatis. Pembayaran web yang `externalMeta`-nya tidak lengkap dilewati dan dilaporkan.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { backfillSettlementMatches } from "../src/server/services/integration-settlement";

const prisma = new PrismaClient();

async function main() {
  const apply = process.argv.includes("--apply");
  const missing = await prisma.payment.count({ where: { externalSource: "web-utama", entryType: "PAYMENT", settlementMatch: null } });
  const total = await prisma.payment.count({ where: { externalSource: "web-utama", entryType: "PAYMENT" } });
  console.log(`Pembayaran web: ${total}; belum punya baris pencocokan settlement: ${missing}.`);
  if (!apply) { console.log(missing > 0 ? "Hanya melaporkan. Jalankan dengan --apply untuk membuat barisnya." : "Tidak ada yang perlu dibuat."); return; }
  const r = await backfillSettlementMatches(prisma);
  console.log(`Dibuat: ${r.created} baris BELUM_DICOCOKKAN.${r.skipped.length > 0 ? ` DILEWATI (externalMeta tidak lengkap): ${r.skipped.join(", ")}` : ""}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
