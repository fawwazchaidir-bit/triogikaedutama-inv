-- K-14 (keputusan #81): pemeriksaan HANYA-BACA sebelum menerapkan migrasi 20261216000000_vendor_bill_vendor_snapshot.
-- Migrasi mengisi salinan nama/NPWP pemasok pada tagihan yang SUDAH disetujui dengan data pemasok TERKINI. Bila nama/NPWP pemasok pernah diubah
-- SETELAH tagihannya disetujui, salinan itu tidak sama dengan nama/NPWP saat persetujuan. Daftar di bawah harus kosong; bila tidak, laporkan ke
-- Finance Manager sebelum deploy (keputusan: salinan direkonstruksi dari audit_logs.before, atau tetap memakai data terkini).
--   psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-k14-pemasok.sql
\echo '== Perubahan nama/NPWP pemasok setelah tagihannya disetujui (harus kosong) =='
SELECT v."name" AS pemasok_kini, a."createdAt" AS diubah_pada, a."before"->>'name' AS nama_sebelum, a."before"->>'npwp' AS npwp_sebelum,
       min(b."approvedAt") AS tagihan_disetujui_pertama
  FROM "audit_logs" a
  JOIN "vendors" v ON v."id"::text = a."entityId"
  JOIN "vendor_bills" b ON b."vendorId" = v."id" AND b."approvedAt" IS NOT NULL
 WHERE a."action" = 'vendor.update' AND (a."before" ? 'name' OR a."before" ? 'npwp')
 GROUP BY v."id", v."name", a."id", a."createdAt", a."before"
HAVING a."createdAt" > min(b."approvedAt")
 ORDER BY a."createdAt";
\echo '== Ringkasan: tagihan yang akan mendapat salinan =='
SELECT count(*) AS tagihan_disetujui, count(DISTINCT "vendorId") AS pemasok FROM "vendor_bills" WHERE "approvedAt" IS NOT NULL;
