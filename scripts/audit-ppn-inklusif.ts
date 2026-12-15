/**
 * P0-6 langkah 0 (K-13): pemeriksaan HANYA-BACA pemakaian pajak "harga sudah termasuk PPN" (metode INCLUSIVE) — tidak mengubah apa pun.
 *   npm run db:audit-ppn-inklusif
 * Isi kueri sama dengan scripts/sql/audit-ppn-inklusif.sql (untuk yang memakai psql). Keluaran berakhir dengan KEPUTUSAN:
 *   cabang A (tidak ada invoice 2026 berpajak INCLUSIVE) → cukup P0-6; cabang B → laporkan ke CEO, P1 sebelum tutup buku Januari 2027.
 * Kode keluar: 0 = cabang A, 3 = cabang B (perlu tindakan), 2 = galat.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const rp = (v: bigint | number) => `Rp${Number(v).toLocaleString("id-ID")}`;

async function main() {
  const perYear = await prisma.$queryRaw<{ tahun: number; status: string; invoice: bigint; baris: bigint; kode: string | null }[]>`
    SELECT extract(year FROM i."invoiceDate")::int AS tahun, i."status"::text AS status, count(DISTINCT i."id") AS invoice, count(*) AS baris,
           string_agg(DISTINCT it."taxSnapshot"->>'code', ', ') AS kode
      FROM "invoices" i JOIN "invoice_items" it ON it."invoiceId" = i."id"
     WHERE i."number" IS NOT NULL AND it."taxSnapshot"->>'method' = 'INCLUSIVE'
     GROUP BY 1, 2 ORDER BY 1, 2`;
  const y2026 = await prisma.$queryRaw<{ number: string; invoiceDate: Date; customer: string; total: bigint; status: string }[]>`
    SELECT i."number", i."invoiceDate", i."customerNameSnapshot" AS customer, i."totalAmount" AS total, i."status"::text AS status
      FROM "invoices" i
     WHERE i."number" IS NOT NULL AND i."invoiceDate" >= '2026-01-01' AND i."invoiceDate" < '2027-01-01'
       AND EXISTS (SELECT 1 FROM "invoice_items" it WHERE it."invoiceId" = i."id" AND it."taxSnapshot"->>'method' = 'INCLUSIVE')
     ORDER BY i."invoiceDate", i."number"`;
  const configs = await prisma.$queryRaw<{ code: string; name: string; rateBps: number; isActive: boolean }[]>`
    SELECT "code", "name", "rateBps", "isActive" FROM "tax_configurations" WHERE "method"::text = 'INCLUSIVE' ORDER BY "isActive" DESC, "code"`;
  const drafts = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(DISTINCT i."id") AS n FROM "invoices" i JOIN "invoice_items" it ON it."invoiceId" = i."id" LEFT JOIN "tax_configurations" t ON t."id" = it."taxConfigId"
     WHERE i."status"::text IN ('DRAFT', 'SUBMITTED') AND (t."method"::text = 'INCLUSIVE' OR it."taxSnapshot"->>'method' = 'INCLUSIVE')`;

  console.log("1. Invoice terbit/batal berpajak INCLUSIVE per tahun:");
  if (!perYear.length) console.log("   (tidak ada)");
  for (const r of perYear) console.log(`   ${r.tahun} ${r.status}: ${r.invoice} invoice, ${r.baris} baris (pajak ${r.kode ?? "-"})`);
  console.log("2. Rincian invoice 2026:");
  if (!y2026.length) console.log("   (tidak ada)");
  for (const r of y2026) console.log(`   ${r.number}  ${r.invoiceDate.toISOString().slice(0, 10)}  ${r.customer}  ${rp(r.total)}  ${r.status}`);
  console.log("3. Konfigurasi pajak INCLUSIVE:");
  if (!configs.length) console.log("   (tidak ada)");
  for (const c of configs) console.log(`   ${c.code} — ${c.name} (${c.rateBps / 100}%) ${c.isActive ? "AKTIF" : "nonaktif"}`);
  console.log(`4. Draft/diajukan yang masih memakai pajak INCLUSIVE: ${drafts[0]?.n ?? 0n} invoice`);

  const branchB = y2026.length > 0;
  console.log("");
  if (branchB) {
    console.log(`KEPUTUSAN K-13: CABANG B — ${y2026.length} invoice 2026 memakai PPN inklusif. Laporkan ke CEO hari ini; P1 (pemisahan PPN inklusif ke 2-1210)`);
    console.log("  wajib selesai sebelum tutup buku Januari 2027; rekap PPN inklusif buku kas 2026 ditinjau konsultan pajak.");
    console.log("  Keputusan #85: blokir PPN inklusif (P0-6) tetap berlaku untuk invoice 2027; harga yang sudah termasuk PPN dicatat dengan pajak eksklusif, DPP = harga ÷ 1,11.");
  } else {
    console.log("KEPUTUSAN K-13: CABANG A — tidak ada invoice 2026 berpajak INCLUSIVE. P0-6 sudah cukup.");
  }
  if (configs.some((c) => c.isActive)) console.log("Saran: nonaktifkan konfigurasi pajak INCLUSIVE yang masih aktif (Pengaturan → Pajak) agar tidak dapat dipilih lagi.");
  console.log("Catat keluaran ini di docs/CATATAN-RILIS-AKRUAL-P0.md §2 (baris Produksi).");
  process.exitCode = branchB ? 3 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 2; }).finally(() => prisma.$disconnect());
