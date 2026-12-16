-- P2 C-14: pemeriksaan HANYA-BACA sebelum deploy. Mesin buku akrual kini memberi diagnostik GALAT `PAYMENT_AFTER_CANCEL` untuk pembayaran /
-- refund / pembalik bertanggal ≥ tanggal mulai buku akrual (S) dan SETELAH tanggal batal invoicenya. Diagnostik GALAT memblokir tutup buku
-- (butir WAJIB "accrual-diagnostics"). Lewat aplikasi kasus ini tidak mungkin (pembayaran hanya untuk invoice terbit; invoice hanya dapat dibatalkan
-- bila dibayar 0) — hanya dari SQL langsung / restore. Daftar di bawah harus kosong; bila tidak, laporkan ke Finance Manager sebelum deploy.
--   psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-c14-bayar-setelah-batal.sql
\echo '== Pembayaran bertanggal >= S dan setelah tanggal batal invoicenya (harus kosong) =='
SELECT i."number" AS invoice, (i."cancelledAt" AT TIME ZONE 'Asia/Jakarta')::date AS tanggal_batal,
       p."id" AS pembayaran, p."entryType" AS jenis, p."paymentDate" AS tanggal_bayar, p."amount" AS nilai
  FROM "payments" p
  JOIN "invoices" i ON i."id" = p."invoiceId"
  JOIN "company_settings" s ON s."id" = 1
 WHERE i."cancelledAt" IS NOT NULL
   AND s."accrualStartDate" IS NOT NULL
   AND p."paymentDate" >= s."accrualStartDate"
   AND p."paymentDate" > (i."cancelledAt" AT TIME ZONE 'Asia/Jakarta')::date
 ORDER BY p."paymentDate";
