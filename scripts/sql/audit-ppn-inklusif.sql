-- P0-6 langkah 0 (K-13): pemeriksaan HANYA-BACA pemakaian pajak "harga sudah termasuk PPN" (metode INCLUSIVE).
-- Jalankan oleh Administrator/Finance Manager pada data produksi (atau salinannya):
--   psql "$DATABASE_URL_TANPA_?schema" -f scripts/sql/audit-ppn-inklusif.sql
-- Hasilnya dicatat di catatan rilis. Ada baris di bagian 1 untuk tahun 2026 → K-13 cabang B (P1, sebelum tutup buku Januari 2027).
\echo '== 1. Invoice terbit/batal-setelah-terbit dengan baris berpajak INCLUSIVE (snapshot pajak baris), per tahun =='
SELECT extract(year FROM i."invoiceDate")::int AS tahun, i."status"::text AS status, count(DISTINCT i."id") AS invoice, count(*) AS baris,
       string_agg(DISTINCT it."taxSnapshot"->>'code', ', ') AS kode_pajak
  FROM "invoices" i JOIN "invoice_items" it ON it."invoiceId" = i."id"
 WHERE i."number" IS NOT NULL AND it."taxSnapshot"->>'method' = 'INCLUSIVE'
 GROUP BY 1, 2 ORDER BY 1, 2;
\echo '== 2. Rincian invoice 2026 (nomor, tanggal, pelanggan, total, kode pajak) =='
SELECT i."number", i."invoiceDate", i."customerNameSnapshot", i."totalAmount", i."status"::text AS status,
       string_agg(DISTINCT it."taxSnapshot"->>'code', ', ') AS kode_pajak
  FROM "invoices" i JOIN "invoice_items" it ON it."invoiceId" = i."id"
 WHERE i."number" IS NOT NULL AND it."taxSnapshot"->>'method' = 'INCLUSIVE' AND i."invoiceDate" >= '2026-01-01' AND i."invoiceDate" < '2027-01-01'
 GROUP BY i."id" ORDER BY i."invoiceDate", i."number";
\echo '== 3. Konfigurasi pajak bermetode INCLUSIVE (aktif & nonaktif) =='
SELECT "code", "name", "rateBps", "isActive" FROM "tax_configurations" WHERE "method"::text = 'INCLUSIVE' ORDER BY "isActive" DESC, "code";
\echo '== 4. Draft/diajukan yang masih memakai pajak INCLUSIVE (akan ditolak bila bertanggal >= tanggal mulai buku akrual) =='
SELECT i."status"::text AS status, i."invoiceDate", count(*) AS baris
  FROM "invoices" i JOIN "invoice_items" it ON it."invoiceId" = i."id" LEFT JOIN "tax_configurations" t ON t."id" = it."taxConfigId"
 WHERE i."status"::text IN ('DRAFT', 'SUBMITTED') AND (t."method"::text = 'INCLUSIVE' OR it."taxSnapshot"->>'method' = 'INCLUSIVE')
 GROUP BY 1, 2 ORDER BY 2;
