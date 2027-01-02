-- #137/#150 (rancangan PKP-5, DITUNDA): pemeriksaan HANYA-BACA invoice manual ber-PPN pada lembaga non-PKP, sebelum pagar PPN keluaran diaktifkan.
-- Jalankan oleh Administrator/Finance Manager pada data produksi (atau salinannya); developer tidak menjalankannya di produksi:
--   psql "$DATABASE_URL_TANPA_?schema" -f scripts/sql/pra-deploy-pkp5-ppn-non-pkp.sql
-- Tafsiran: ISSUED/CANCELLED = riwayat, tidak disentuh PKP-5; DRAFT/SUBMITTED = akan tertahan bila PKP-5 diaktifkan saat status PKP (saklar) = bukan PKP.
-- Hasilnya dicatat di catatan rilis (docs/CATATAN-RILIS-PKP-SUMBER-TUNGGAL.md §4) bersama pendapat konsultan pajak.
BEGIN TRANSACTION READ ONLY;

\echo '== 1. Status PKP menurut saklar (riwayat; terbaru dulu) =='
SELECT "seq", "isPkp", "effectiveDate", "reason", "createdAt" FROM "pkp_status_changes" ORDER BY "seq" DESC;

\echo '== 2. Konfigurasi pajak bertarif > 0 =='
SELECT "code", "name", "rateBps", "method"::text AS metode, "isActive" FROM "tax_configurations" WHERE "rateBps" > 0 ORDER BY "code";

\echo '== 3. Invoice dengan baris berpajak (tarif > 0), per status =='
SELECT i."status"::text AS status, count(*) AS invoice, min(i."invoiceDate") AS tanggal_awal, max(i."invoiceDate") AS tanggal_akhir, sum(i."taxAmount") AS ppn
  FROM "invoices" i
 WHERE i."taxAmount" > 0
    OR EXISTS (SELECT 1 FROM "invoice_items" it JOIN "tax_configurations" t ON t."id" = it."taxConfigId" WHERE it."invoiceId" = i."id" AND t."rateBps" > 0)
 GROUP BY 1 ORDER BY 1;

\echo '== 4. Rincian DRAFT/SUBMITTED ber-PPN (akan tertahan bila PKP-5 aktif dan saklar = bukan PKP) =='
SELECT i."id", i."status"::text AS status, i."invoiceDate", i."customerNameSnapshot", i."totalAmount", i."taxAmount"
  FROM "invoices" i
 WHERE i."status" IN ('DRAFT', 'SUBMITTED')
   AND (i."taxAmount" > 0 OR EXISTS (SELECT 1 FROM "invoice_items" it JOIN "tax_configurations" t ON t."id" = it."taxConfigId" WHERE it."invoiceId" = i."id" AND t."rateBps" > 0))
 ORDER BY i."invoiceDate";

ROLLBACK;
