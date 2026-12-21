-- P2 C-14: pemeriksaan HANYA-BACA sebelum deploy. Mesin buku akrual kini memberi diagnostik GALAT `PAYMENT_AFTER_CANCEL` untuk pembayaran /
-- refund / pembalik bertanggal ≥ tanggal mulai buku akrual (S) dan SETELAH tanggal batal invoicenya. Diagnostik GALAT memblokir tutup buku
-- (butir WAJIB "accrual-diagnostics"). Lewat aplikasi kasus ini tidak mungkin (pembayaran hanya untuk invoice terbit; invoice hanya dapat dibatalkan
-- bila dibayar 0) — hanya dari SQL langsung / restore. Daftar di bawah harus kosong; bila tidak, laporkan ke Finance Manager sebelum deploy.
--   psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-c14-bayar-setelah-batal.sql
-- R6-A2: tanggal batal = hari WIB dari "cancelledAt" (disimpan UTC tanpa zona → AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta', pola migrasi),
-- lalu tanggal batal EFEKTIF mesin = GREATEST(tanggal batal, tanggal invoice) (derive.ts effectiveCancelDate). Hanya SELECT.
\echo '== Pembayaran bertanggal >= S dan setelah tanggal batal invoicenya (harus kosong) =='
SELECT i."number" AS invoice,
       GREATEST((i."cancelledAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta')::date, i."invoiceDate") AS tanggal_batal_efektif,
       p."id" AS pembayaran, p."entryType" AS jenis, p."paymentDate" AS tanggal_bayar, p."amount" AS nilai
  FROM "payments" p
  JOIN "invoices" i ON i."id" = p."invoiceId"
  JOIN "company_settings" s ON s."id" = 1
 WHERE i."cancelledAt" IS NOT NULL
   AND s."accrualStartDate" IS NOT NULL
   AND p."paymentDate" >= s."accrualStartDate"
   AND p."paymentDate" > GREATEST((i."cancelledAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta')::date, i."invoiceDate")
 ORDER BY p."paymentDate";
