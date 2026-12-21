-- PA-4 (audit P0, P-04): daftar HANYA-BACA invoice DRAFT/DIAJUKAN bertanggal >= 1 Jan 2027 sebelum deploy rilis buku akrual.
-- Sejak deploy ~~(<= 22 Des 2026)~~ (jadwal #97: PR #5 deploy 6 Jan 2027), aturan buku akrual pada invoice berlaku untuk invoice BERTANGGAL >= 2027-01-01: periode pelaksanaan program wajib
-- (kecuali produk "diakui saat terbit") dan pajak "harga sudah termasuk PPN" (INCLUSIVE) ditolak. Invoice di bawah ini akan ditolak saat diajukan /
-- diterbitkan bila belum lengkap. Finance Manager meninjau daftar ini sebelum deploy; staf melengkapi periodenya setelah deploy.
--   psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-invoice-2027.sql
\echo '== 1. Invoice DRAFT/SUBMITTED bertanggal >= 2027-01-01 (ringkasan) =='
SELECT i."status"::text AS status, i."invoiceDate", i."customerNameSnapshot" AS pelanggan, i."totalAmount" AS total,
       count(it."id") AS baris,
       count(*) FILTER (WHERE it."recognition"::text = 'PROGRAM' AND (it."programStart" IS NULL OR it."programEnd" IS NULL)) AS baris_tanpa_periode,
       count(*) FILTER (WHERE t."method"::text = 'INCLUSIVE' OR it."taxSnapshot"->>'method' = 'INCLUSIVE') AS baris_pajak_inklusif
  FROM "invoices" i JOIN "invoice_items" it ON it."invoiceId" = i."id" LEFT JOIN "tax_configurations" t ON t."id" = it."taxConfigId"
 WHERE i."status"::text IN ('DRAFT', 'SUBMITTED') AND i."invoiceDate" >= '2027-01-01'
 GROUP BY i."id" ORDER BY i."status", i."invoiceDate";
\echo '== 2. Rincian baris yang perlu dilengkapi (tanpa periode program / pajak inklusif) =='
SELECT i."status"::text AS status, i."invoiceDate", i."customerNameSnapshot" AS pelanggan, it."lineNo" AS baris, it."description" AS uraian,
       it."recognition"::text AS pengakuan, it."programStart" AS mulai, it."programEnd" AS selesai,
       COALESCE(t."code", it."taxSnapshot"->>'code') AS pajak, COALESCE(t."method"::text, it."taxSnapshot"->>'method') AS metode_pajak
  FROM "invoices" i JOIN "invoice_items" it ON it."invoiceId" = i."id" LEFT JOIN "tax_configurations" t ON t."id" = it."taxConfigId"
 WHERE i."status"::text IN ('DRAFT', 'SUBMITTED') AND i."invoiceDate" >= '2027-01-01'
   AND ((it."recognition"::text = 'PROGRAM' AND (it."programStart" IS NULL OR it."programEnd" IS NULL))
        OR t."method"::text = 'INCLUSIVE' OR it."taxSnapshot"->>'method' = 'INCLUSIVE')
 ORDER BY i."status", i."invoiceDate", it."lineNo";
\echo '== 3. (R6-A, deploy sesudah 1 Jan 2027) Invoice TERBIT bertanggal >= 2027-01-01 dengan baris program TANPA rencana pengakuan =='
-- Invoice yang diterbitkan versi lama (sebelum PR #5 terpasang, mis. 1–5 Jan 2027) tidak punya periode program. Buku akrual mengakuinya penuh pada
-- tanggal invoice (diagnostik PERINGATAN PLAN_MISSING, spanduk "Data perlu ditinjau"). Finance Manager menjadwalkan ulang periodenya (Ubah jadwal
-- pengakuan di halaman invoice) SEBELUM tutup buku Januari. Hanya bermakna SETELAH migrasi PR #5 (tabel revenue_recognition_plans).
SELECT i."number" AS invoice, i."invoiceDate", i."customerNameSnapshot" AS pelanggan, it."lineNo" AS baris, it."description" AS uraian, it."netAmount" AS nilai_baris
  FROM "invoices" i JOIN "invoice_items" it ON it."invoiceId" = i."id"
 WHERE i."status"::text = 'ISSUED' AND i."invoiceDate" >= '2027-01-01' AND it."recognition"::text = 'PROGRAM'
   AND NOT EXISTS (SELECT 1 FROM "revenue_recognition_plans" rp WHERE rp."invoiceItemId" = it."id")
 ORDER BY i."invoiceDate", i."number", it."lineNo";
