-- R7-E6 (audit ulang PR #7, P7R-5): pemeriksaan HANYA-BACA sebelum deploy PR #7 dan SEBELUM go-live integrasi web utama.
-- Integrasi membuat dan memperbarui produk `WEB-<id program>` sendiri (satu produk per program web). Bila di produksi SUDAH ada produk buatan manusia berkode
-- `WEB-<angka>` (mis. `WEB-17`) dan pesanan web pertama untuk program 17 masuk, integrasi MENGAMBIL ALIH produk itu: nama dan harga default ditimpa data web, dan invoice
-- web memakainya. Setelah PR #7 terpasang, aplikasi juga MENGUNCI kode produk `WEB-<angka>` (tidak dapat diganti manusia) dan melarang awalan `WEB-` untuk produk baru,
-- jadi produk lama yang bentrok paling mudah diperbaiki SEBELUM deploy (menu Produk → Ubah → ganti kode, mis. `WEB-17` → `PRG-17`; invoice lama tidak berubah karena
-- menyimpan salinan kode dan nama produk). Daftar nomor 1 di bawah HARUS KOSONG sebelum go-live; bila tidak, ganti kode produk yang terdaftar dahulu.
--   psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-produk-web.sql
-- Cara menyatakan "buatan integrasi": setiap produk yang dibuat integrasi diaudit `product.create` dengan pelaku pengguna sistem kredensial (`audit_logs.actorEmail` berbentuk
-- `api:<keyId>`; bentuk itu bukan alamat email, jadi tidak mungkin dipakai pengguna manusia). Produk berkode `WEB-<angka>` TANPA jejak itu dianggap bukan buatan integrasi.
-- KETERBATASAN: (1) sebelum PR #7 terpasang integrasi belum pernah membuat produk apa pun, jadi SEMUA produk `WEB-<angka>` yang ada pasti bukan buatan integrasi (hasil = daftar
-- lengkap); (2) produk yang masuk lewat SQL langsung/pemulihan tanpa baris audit tampil di daftar — itu disengaja (tidak dapat dibuktikan buatan integrasi); (3) baris audit yang
-- dihapus/diubah di luar aplikasi dapat membuat produk integrasi tampil di daftar: periksa kolom `dibuat` dan `baris_invoice` sebelum mengganti kodenya; (4) pola yang dicari persis
-- `WEB-` + angka (huruf besar, seperti yang disimpan aplikasi); kode berawalan `WEB-` lain (mis. `WEB-ABC`) tidak diambil alih integrasi dan tidak dicantumkan.
-- Seluruhnya SELECT dalam transaksi READ ONLY (tidak ada perubahan data).
\echo '== 1. Produk berkode WEB-<angka> yang BUKAN buatan integrasi (harus KOSONG sebelum go-live) =='
BEGIN TRANSACTION READ ONLY;
SELECT p."code" AS kode, p."name" AS nama, p."defaultPrice" AS harga_default, p."isActive" AS aktif, p."createdAt" AS dibuat,
       (SELECT count(*) FROM "invoice_items" it WHERE it."productId" = p."id") AS baris_invoice
  FROM "products" p
 WHERE p."code" ~ '^WEB-[0-9]+$'
   AND NOT EXISTS (
     SELECT 1 FROM "audit_logs" a
      WHERE a."action" = 'product.create' AND a."entityType" = 'Product' AND a."entityId" = p."id"::text AND a."actorEmail" LIKE 'api:%')
 ORDER BY p."code";
\echo '== 2. Ringkasan (informasi): produk WEB-<angka> menurut asalnya =='
SELECT count(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM "audit_logs" a
          WHERE a."action" = 'product.create' AND a."entityType" = 'Product' AND a."entityId" = p."id"::text AND a."actorEmail" LIKE 'api:%')) AS buatan_integrasi,
       count(*) FILTER (WHERE NOT EXISTS (
         SELECT 1 FROM "audit_logs" a
          WHERE a."action" = 'product.create' AND a."entityType" = 'Product' AND a."entityId" = p."id"::text AND a."actorEmail" LIKE 'api:%')) AS bukan_buatan_integrasi
  FROM "products" p
 WHERE p."code" ~ '^WEB-[0-9]+$';
ROLLBACK;
