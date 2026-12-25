-- PEMERIKSAAN TUTUP BUKU DESEMBER 2026 — VERSI KAS (skema produksi 192348a; tidak menyentuh tabel akrual).
-- HANYA MEMBACA: seluruh skrip berjalan dalam satu transaksi READ ONLY yang di-ROLLBACK di akhir; PostgreSQL menolak penulisan apa pun.
-- Tidak menampilkan nama pelanggan, karyawan, penerima, email, nomor rekening, maupun keterangan bebas. Nomor invoice, tanggal, dan nominal ditampilkan.
\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
\pset format unaligned
\pset fieldsep ' | '
\pset null '-'
SET statement_timeout = '60s';
SET lock_timeout = '3s';
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

\echo '=== 01. Identitas & waktu (transaksi_baca_saja harus on) ==='
SELECT current_setting('transaction_read_only') AS transaksi_baca_saja, to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI') AS waktu_wib,
       (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL) AS migrasi,
       (SELECT max(migration_name) FROM _prisma_migrations WHERE finished_at IS NOT NULL) AS migrasi_terakhir,
       (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS migrasi_gagal,
       (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'D') AS trigger_dimatikan;

\echo ''
\echo '=== 02. Pengaturan buku & pajak ==='
SELECT "booksLockedThrough" AS kunci_buku, "isPkp" AS pkp, "corporateTaxRegime"::text AS rezim_pph_badan, "corporateTaxRateBps" AS tarif_bps,
       (SELECT count(*) FROM tax_year_inputs WHERE "year" = 2026) AS input_pajak_2026 FROM company_settings WHERE "id" = 1;

\echo ''
\echo '=== 03. Akun kas/bank: saldo buku & saldo harian terendah ==='
WITH dilewati AS (
  SELECT r."id" FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN cash_accounts oa ON oa."id" = o."cashAccountId"
   WHERE r."entryType" = 'REVERSAL' AND o."cashAccountId" = r."cashAccountId" AND o."paymentDate" < oa."openingDate" AND r."paymentDate" >= oa."openingDate"
     AND (SELECT v."kind"::text FROM payment_reversal_reviews v WHERE v."reversalPaymentId" = r."id" ORDER BY v."seq" DESC LIMIT 1) = 'RECORDING_ERROR'),
mut AS (
  SELECT "cashAccountId" AS a, "paymentDate" AS d, "amount" AS n FROM payments WHERE "cashAccountId" IS NOT NULL AND "id" NOT IN (SELECT "id" FROM dilewati)
  UNION ALL SELECT "cashAccountId", "entryDate", CASE WHEN "direction" = 'IN' THEN "amount" ELSE -"amount" END FROM cash_entries WHERE "status" = 'APPROVED'
  UNION ALL SELECT "toAccountId", "transferDate", "amount" FROM cash_transfers
  UNION ALL SELECT "fromAccountId", "transferDate", -"amount" FROM cash_transfers),
harian AS (
  SELECT c."id" AS a, m.d, c."openingBalance" + sum(sum(m.n)) OVER (PARTITION BY c."id" ORDER BY m.d) AS saldo
    FROM mut m JOIN cash_accounts c ON c."id" = m.a AND m.d >= c."openingDate" GROUP BY c."id", c."openingBalance", m.d),
rendah AS (SELECT DISTINCT ON (a) a, d, saldo FROM harian ORDER BY a, saldo, d)
SELECT c."name" AS akun, c."kind"::text AS jenis, c."isActive" AS aktif, c."isDefault" AS bawaan, k."code" AS coa, c."openingDate" AS tgl_saldo_awal, c."openingBalance" AS saldo_awal,
       c."openingBalance" + coalesce((SELECT sum(n) FROM mut WHERE a = c."id" AND d >= c."openingDate" AND d <= '2026-11-30'), 0) AS saldo_30_nov,
       c."openingBalance" + coalesce((SELECT sum(n) FROM mut WHERE a = c."id" AND d >= c."openingDate" AND d <= '2026-12-31'), 0) AS saldo_sd_31_des,
       r.saldo AS saldo_harian_terendah, r.d AS tgl_terendah, (SELECT max(d) FROM mut WHERE a = c."id") AS mutasi_terakhir
  FROM cash_accounts c JOIN coa_accounts k ON k."id" = c."coaAccountId" LEFT JOIN rendah r ON r.a = c."id" ORDER BY c."kind", c."name";

\echo ''
\echo '=== 04. Status tutup buku per bulan (bulan harus ditutup berurutan) ==='
SELECT to_char(b.m, 'YYYY-MM') AS bulan, coalesce(p."status"::text, 'BELUM DITUTUP') AS status, (p."closedAt" + interval '7 hours')::date AS ditutup_wib, p."reopenedAt" IS NOT NULL AS pernah_dibuka_lagi,
       (SELECT string_agg(x->>'id', ',') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p."acknowledged") = 'array' THEN p."acknowledged" ELSE '[]'::jsonb END) x) AS peringatan_diakui,
       (SELECT count(*) FROM payments WHERE date_trunc('month', "paymentDate") = b.m) AS pembayaran,
       (SELECT count(*) FROM cash_entries WHERE "status" = 'APPROVED' AND date_trunc('month', "entryDate") = b.m) AS entri_kas,
       (SELECT count(*) FROM cash_transfers WHERE date_trunc('month', "transferDate") = b.m) AS transfer,
       (SELECT count(*) FROM journal_entries WHERE date_trunc('month', "journalDate") = b.m) AS jurnal
  FROM (SELECT generate_series(date_trunc('month', min("openingDate")::timestamp), timestamp '2026-12-01', interval '1 month') AS m FROM cash_accounts) b
  LEFT JOIN accounting_periods p ON p."year" = extract(year FROM b.m) AND p."month" = extract(month FROM b.m) ORDER BY b.m;

\echo ''
\echo '=== 05. Rekening koran yang sudah diimpor ==='
SELECT c."name" AS akun, s."periodStart" AS dari, s."periodEnd" AS sampai, s."status"::text AS status, s."openingBalance" AS saldo_awal, s."closingBalance" AS saldo_akhir,
       s."openingBalance" + coalesce(l.total, 0) - s."closingBalance" AS selisih_mutasi, coalesce(l.baris, 0) AS baris, coalesce(l.belum, 0) AS baris_belum_cocok, coalesce(l.nilai_belum, 0) AS nilai_belum_cocok
  FROM bank_statements s JOIN cash_accounts c ON c."id" = s."cashAccountId"
  LEFT JOIN LATERAL (
    SELECT sum(x."amount") AS total, count(*) AS baris, count(*) FILTER (WHERE x."amount" <> x.cocok) AS belum, sum(x."amount" - x.cocok) AS nilai_belum
      FROM (SELECT y."amount", coalesce((SELECT sum(m."amount") FROM bank_matches m WHERE m."lineId" = y."id"), 0) AS cocok FROM bank_statement_lines y WHERE y."statementId" = s."id") x) l ON true
 WHERE s."status" <> 'ARCHIVED' ORDER BY c."name", s."periodStart";

\echo ''
\echo '=== 06. Transaksi buku yang BELUM tercocok dengan mutasi bank, per akun & bulan ==='
WITH item AS (
  SELECT "cashAccountId" AS a, 'PAYMENT' AS t, "id" AS i, "paymentDate" AS d, "amount" AS n FROM payments WHERE "cashAccountId" IS NOT NULL AND "amount" <> 0
  UNION ALL SELECT "cashAccountId", 'CASH_ENTRY', "id", "entryDate", CASE WHEN "direction" = 'IN' THEN "amount" ELSE -"amount" END FROM cash_entries WHERE "status" = 'APPROVED'
  UNION ALL SELECT "toAccountId", 'TRANSFER', "id", "transferDate", "amount" FROM cash_transfers
  UNION ALL SELECT "fromAccountId", 'TRANSFER', "id", "transferDate", -"amount" FROM cash_transfers)
SELECT c."name" AS akun, to_char(item.d, 'YYYY-MM') AS bulan, count(*) AS transaksi, count(*) FILTER (WHERE NOT x.ok) AS belum_cocok,
       coalesce(sum(n) FILTER (WHERE NOT x.ok AND n > 0), 0) AS masuk_belum_cocok, coalesce(sum(n) FILTER (WHERE NOT x.ok AND n < 0), 0) AS keluar_belum_cocok
  FROM item JOIN cash_accounts c ON c."id" = item.a AND item.d >= c."openingDate" AND c."kind"::text = 'BANK'
  CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM bank_matches m WHERE m."cashAccountId" = item.a AND m."sourceType"::text = item.t AND m."sourceId" = item.i) AS ok) x
 GROUP BY 1, 2 ORDER BY 1, 2;

\echo ''
\echo '=== 07. [PENGHALANG] Entri kas menunggu persetujuan ==='
SELECT left(e."id"::text, 8) AS id, e."entryDate" AS tanggal, e."direction"::text AS arah, e."amount" AS nominal, c."name" AS akun, k."code" || ' ' || k."name" AS kategori,
       (now() AT TIME ZONE 'UTC')::date - e."createdAt"::date AS hari_menunggu, e."proofFileId" IS NOT NULL AS ada_bukti
  FROM cash_entries e JOIN cash_accounts c ON c."id" = e."cashAccountId" JOIN coa_accounts k ON k."id" = e."counterAccountId" WHERE e."status" = 'PENDING' ORDER BY e."entryDate";

\echo ''
\echo '=== 08. Pembayaran tanpa akun kas/bank (penampung 1-1450) ==='
SELECT i."number" AS invoice, i."status"::text AS status_invoice, p."entryType"::text AS jenis, p."paymentDate" AS tanggal, p."amount" AS nominal, sum(p."amount") OVER () AS saldo_1_1450,
       (SELECT v."action"::text FROM payment_test_data_reviews v WHERE v."paymentId" = coalesce(p."reversesPaymentId", p."id") ORDER BY v."seq" DESC LIMIT 1) AS tanda_data_uji
  FROM payments p JOIN invoices i ON i."id" = p."invoiceId" WHERE p."cashAccountId" IS NULL ORDER BY p."paymentDate", i."number";

\echo ''
\echo '=== 09. Pembayaran sebelum / tepat pada tanggal saldo awal akunnya ==='
SELECT i."number" AS invoice, p."entryType"::text AS jenis, p."paymentDate" AS tanggal, c."name" AS akun, c."openingDate" AS tgl_saldo_awal, p."amount" AS nominal,
       CASE WHEN p."paymentDate" < c."openingDate" THEN 'DILEWATI BUKU' ELSE 'TEPAT TGL SALDO AWAL' END AS perlakuan,
       coalesce((SELECT string_agg(DISTINCT k."kind"::text, ',') FROM payment_account_checks k WHERE k."paymentId" = p."id"), 'BELUM DIPERIKSA') AS pemeriksaan
  FROM payments p JOIN cash_accounts c ON c."id" = p."cashAccountId" JOIN invoices i ON i."id" = p."invoiceId" WHERE p."paymentDate" <= c."openingDate" ORDER BY p."paymentDate", i."number";

\echo ''
\echo '=== 10. Pembalikan yang belum diklasifikasikan Finance ==='
SELECT i."number" AS invoice, o."paymentDate" AS tgl_asal, r."paymentDate" AS tgl_pembalik, r."amount" AS nominal, a."name" AS akun
  FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN cash_accounts a ON a."id" = o."cashAccountId" JOIN invoices i ON i."id" = r."invoiceId"
 WHERE r."entryType" = 'REVERSAL' AND o."cashAccountId" = r."cashAccountId" AND o."paymentDate" < a."openingDate" AND r."paymentDate" >= a."openingDate"
   AND NOT EXISTS (SELECT 1 FROM payment_reversal_reviews v WHERE v."reversalPaymentId" = r."id");

\echo ''
\echo '=== 11. PPh dipotong pelanggan: bukti potong belum ada nomornya ==='
SELECT i."number" AS invoice, p."paymentDate" AS tanggal, p."withholdingAmount" AS pph_dipotong, EXISTS (SELECT 1 FROM payments r WHERE r."reversesPaymentId" = p."id") AS sudah_dibalik
  FROM payments p JOIN invoices i ON i."id" = p."invoiceId" WHERE p."entryType" = 'PAYMENT' AND p."withholdingAmount" > 0 AND nullif(btrim(p."withholdingRef"), '') IS NULL ORDER BY p."paymentDate";

\echo ''
\echo '=== 12. Invoice DRAFT/DIAJUKAN bertanggal s.d. 31 Des 2026 ==='
SELECT left("id"::text, 8) AS id, "status"::text AS status, "invoiceDate" AS tanggal, "totalAmount" AS total, "downPaymentAmount" AS dp_diterima, "dpReceivedDate" AS tgl_dp, "taxAmount" AS pajak
  FROM invoices WHERE "status" IN ('DRAFT', 'SUBMITTED') AND "invoiceDate" <= '2026-12-31' ORDER BY "invoiceDate";

\echo ''
\echo '=== 13a. Tagihan belum lunas menurut umur (acuan 31 Des 2026) ==='
SELECT CASE WHEN "dueDate" >= '2026-12-31' THEN '1. belum jatuh tempo' WHEN "dueDate" >= '2026-12-01' THEN '2. lewat 1-30 hari' WHEN "dueDate" >= '2026-11-01' THEN '3. lewat 31-60 hari'
            WHEN "dueDate" >= '2026-10-02' THEN '4. lewat 61-90 hari' ELSE '5. lewat > 90 hari' END AS umur, count(*) AS invoice, sum("balanceAmount") AS sisa_tagihan
  FROM invoices WHERE "status" = 'ISSUED' AND "balanceAmount" > 0 AND "invoiceDate" <= '2026-12-31' GROUP BY 1 ORDER BY 1;
\echo '--- 13b. 40 sisa tagihan terbesar'
SELECT "number" AS invoice, "invoiceDate" AS tanggal, "dueDate" AS jatuh_tempo, "totalAmount" AS total, "paidAmount" AS dibayar, "balanceAmount" AS sisa
  FROM invoices WHERE "status" = 'ISSUED' AND "balanceAmount" > 0 AND "invoiceDate" <= '2026-12-31' ORDER BY "balanceAmount" DESC, "number" LIMIT 40;

\echo ''
\echo '=== 14. Pajak pada invoice terbit (lembaga non-PKP: seharusnya kosong) ==='
SELECT i."number" AS invoice, i."invoiceDate" AS tanggal, i."totalAmount" AS total, i."taxAmount" AS pajak,
       (SELECT string_agg(DISTINCT it."taxSnapshot"->>'method', ',') FROM invoice_items it WHERE it."invoiceId" = i."id") AS metode, (SELECT coalesce(sum(p."vatAmount"), 0) FROM payments p WHERE p."invoiceId" = i."id") AS ppn_masuk_buku
  FROM invoices i WHERE i."status" = 'ISSUED' AND (i."taxAmount" <> 0 OR EXISTS (SELECT 1 FROM invoice_items it WHERE it."invoiceId" = i."id" AND it."taxSnapshot"->>'method' = 'INCLUSIVE')) ORDER BY i."invoiceDate", i."number" LIMIT 60;

\echo ''
\echo '=== 15a. Dugaan ganda: pembayaran aktif pada invoice sama, nominal sama, selisih <= 7 hari ==='
WITH p AS (SELECT x.* FROM payments x WHERE x."entryType" = 'PAYMENT' AND NOT EXISTS (SELECT 1 FROM payments r WHERE r."reversesPaymentId" = x."id"))
SELECT i."number" AS invoice, a."paymentDate" AS tgl_1, b."paymentDate" AS tgl_2, a."amount" AS nominal, b."duplicateOverrideReason" IS NOT NULL OR a."duplicateOverrideReason" IS NOT NULL AS sudah_dikonfirmasi
  FROM p a JOIN p b ON a."invoiceId" = b."invoiceId" AND a."amount" = b."amount" AND a."id" < b."id" AND abs(a."paymentDate" - b."paymentDate") <= 7 JOIN invoices i ON i."id" = a."invoiceId" ORDER BY 2;
\echo '--- 15b. Dugaan ganda: entri kas aktif, akun + kategori + nominal sama, selisih <= 3 hari (nominal >= 100.000)'
WITH e AS (SELECT x.* FROM cash_entries x WHERE x."entryType" = 'ENTRY' AND x."status" = 'APPROVED' AND x."amount" >= 100000 AND NOT EXISTS (SELECT 1 FROM cash_entries r WHERE r."reversesEntryId" = x."id"))
SELECT left(a."id"::text, 8) AS id_1, left(b."id"::text, 8) AS id_2, a."entryDate" AS tgl_1, b."entryDate" AS tgl_2, a."direction"::text AS arah, a."amount" AS nominal, c."name" AS akun, k."code" AS kategori,
       a."description" = b."description" AS keterangan_sama, a."duplicateOverrideReason" IS NOT NULL OR b."duplicateOverrideReason" IS NOT NULL AS sudah_dikonfirmasi
  FROM e a JOIN e b ON a."cashAccountId" = b."cashAccountId" AND a."counterAccountId" = b."counterAccountId" AND a."direction" = b."direction" AND a."amount" = b."amount" AND a."id" < b."id" AND abs(a."entryDate" - b."entryDate") <= 3
  JOIN cash_accounts c ON c."id" = a."cashAccountId" JOIN coa_accounts k ON k."id" = a."counterAccountId" ORDER BY 3 LIMIT 60;
\echo '--- 15c. Dugaan ganda: uang masuk lain bernominal sama dengan pembayaran invoice, selisih <= 7 hari'
SELECT left(e."id"::text, 8) AS id_entri, e."entryDate" AS tgl_entri, k."code" AS kategori, e."amount" AS nominal, i."number" AS invoice, p."paymentDate" AS tgl_bayar
  FROM cash_entries e JOIN payments p ON p."amount" = e."amount" AND p."entryType" = 'PAYMENT' AND abs(p."paymentDate" - e."entryDate") <= 7 JOIN invoices i ON i."id" = p."invoiceId" JOIN coa_accounts k ON k."id" = e."counterAccountId"
 WHERE e."direction" = 'IN' AND e."entryType" = 'ENTRY' AND e."status" = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM cash_entries r WHERE r."reversesEntryId" = e."id") AND NOT EXISTS (SELECT 1 FROM payments r WHERE r."reversesPaymentId" = p."id") ORDER BY 2 LIMIT 40;
\echo '--- 15d. Dugaan transfer antar akun yang dicatat sebagai beban/pendapatan (keluar & masuk sama, akun beda, selisih <= 2 hari)'
SELECT left(o."id"::text, 8) AS id_keluar, left(m."id"::text, 8) AS id_masuk, o."entryDate" AS tgl_keluar, m."entryDate" AS tgl_masuk, o."amount" AS nominal, ko."code" AS kategori_keluar, km."code" AS kategori_masuk
  FROM cash_entries o JOIN cash_entries m ON m."amount" = o."amount" AND m."cashAccountId" <> o."cashAccountId" AND abs(m."entryDate" - o."entryDate") <= 2 JOIN coa_accounts ko ON ko."id" = o."counterAccountId" JOIN coa_accounts km ON km."id" = m."counterAccountId"
 WHERE o."direction" = 'OUT' AND m."direction" = 'IN' AND o."entryType" = 'ENTRY' AND m."entryType" = 'ENTRY' AND o."status" = 'APPROVED' AND m."status" = 'APPROVED' ORDER BY 3 LIMIT 40;

\echo ''
\echo '=== 16. Pembalikan yang jatuh di bulan berbeda dari transaksi asalnya ==='
SELECT 'pembayaran' AS jenis, i."number" AS rujukan, o."paymentDate" AS tgl_asal, r."paymentDate" AS tgl_pembalik, r."amount" AS nominal
  FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN invoices i ON i."id" = r."invoiceId" WHERE date_trunc('month', r."paymentDate") <> date_trunc('month', o."paymentDate")
UNION ALL SELECT 'entri kas', left(o."id"::text, 8), o."entryDate", r."entryDate", r."amount" FROM cash_entries r JOIN cash_entries o ON o."id" = r."reversesEntryId" WHERE date_trunc('month', r."entryDate") <> date_trunc('month', o."entryDate")
UNION ALL SELECT 'transfer', left(o."id"::text, 8), o."transferDate", r."transferDate", r."amount" FROM cash_transfers r JOIN cash_transfers o ON o."id" = r."reversesTransferId" WHERE date_trunc('month', r."transferDate") <> date_trunc('month', o."transferDate")
UNION ALL SELECT 'jurnal', 'JU-' || lpad(o."numberSeq"::text, 6, '0'), o."journalDate", r."journalDate", (SELECT sum("debit") FROM journal_lines WHERE "journalId" = r."id") FROM journal_entries r JOIN journal_entries o ON o."id" = r."reversesJournalId" WHERE date_trunc('month', r."journalDate") <> date_trunc('month', o."journalDate")
 ORDER BY 4;

\echo ''
\echo '=== 17a. Pengeluaran > Rp1.000.000 tanpa berkas bukti ==='
SELECT left(e."id"::text, 8) AS id, e."entryDate" AS tanggal, e."amount" AS nominal, c."name" AS akun, k."code" || ' ' || k."name" AS kategori
  FROM cash_entries e JOIN cash_accounts c ON c."id" = e."cashAccountId" JOIN coa_accounts k ON k."id" = e."counterAccountId"
 WHERE e."direction" = 'OUT' AND e."entryType" = 'ENTRY' AND e."status" = 'APPROVED' AND e."amount" > 1000000 AND e."proofFileId" IS NULL AND NOT EXISTS (SELECT 1 FROM cash_entries r WHERE r."reversesEntryId" = e."id") ORDER BY 2;
\echo '--- 17b. Kandidat salah kategori: >= Rp3.000.000 di ATK/pemeliharaan/bahan praktik/lain-lain (mungkin aset tetap atau kategori lain)'
SELECT left(e."id"::text, 8) AS id, e."entryDate" AS tanggal, e."amount" AS nominal, k."code" || ' ' || k."name" AS kategori
  FROM cash_entries e JOIN coa_accounts k ON k."id" = e."counterAccountId"
 WHERE e."direction" = 'OUT' AND e."entryType" = 'ENTRY' AND e."status" = 'APPROVED' AND e."amount" >= 3000000 AND k."code" IN ('5-1200', '6-1600', '6-1700', '6-9000') AND NOT EXISTS (SELECT 1 FROM cash_entries r WHERE r."reversesEntryId" = e."id") ORDER BY 2;

\echo ''
\echo '=== 18. Neraca saldo per bulan 2026 (positif = debit, negatif = kredit) ==='
WITH dilewati AS (
  SELECT r."id" FROM payments r JOIN payments o ON o."id" = r."reversesPaymentId" JOIN cash_accounts oa ON oa."id" = o."cashAccountId"
   WHERE r."entryType" = 'REVERSAL' AND o."cashAccountId" = r."cashAccountId" AND o."paymentDate" < oa."openingDate" AND r."paymentDate" >= oa."openingDate"
     AND (SELECT v."kind"::text FROM payment_reversal_reviews v WHERE v."reversalPaymentId" = r."id" ORDER BY v."seq" DESC LIMIT 1) = 'RECORDING_ERROR'),
bayar AS (
  SELECT p.*, c."coaAccountId" AS coa FROM payments p LEFT JOIN cash_accounts c ON c."id" = p."cashAccountId"
   WHERE p."id" NOT IN (SELECT "id" FROM dilewati) AND (p."cashAccountId" IS NULL OR p."paymentDate" >= c."openingDate")),
sis AS (SELECT max("id"::text) FILTER (WHERE "code" = '3-2100')::uuid AS ekuitas, max("id"::text) FILTER (WHERE "code" = '4-1100')::uuid AS pendapatan, max("id"::text) FILTER (WHERE "code" = '1-1450')::uuid AS penampung,
               max("id"::text) FILTER (WHERE "code" = '1-1400')::uuid AS pph, max("id"::text) FILTER (WHERE "code" = '2-1210')::uuid AS ppn FROM coa_accounts),
gl(coa, d, n) AS (
  SELECT "coaAccountId", "openingDate", "openingBalance" FROM cash_accounts
  UNION ALL SELECT sis.ekuitas, "openingDate", -"openingBalance" FROM cash_accounts, sis
  UNION ALL SELECT coalesce(coa, sis.penampung), "paymentDate", "amount" FROM bayar, sis
  UNION ALL SELECT sis.pph, "paymentDate", "withholdingAmount" FROM bayar, sis
  UNION ALL SELECT sis.ppn, "paymentDate", -"vatAmount" FROM bayar, sis
  UNION ALL SELECT sis.pendapatan, "paymentDate", -("amount" + "withholdingAmount" - "vatAmount") FROM bayar, sis
  UNION ALL SELECT c."coaAccountId", e."entryDate", CASE WHEN e."direction" = 'IN' THEN e."amount" ELSE -e."amount" END FROM cash_entries e JOIN cash_accounts c ON c."id" = e."cashAccountId" WHERE e."status" = 'APPROVED'
  UNION ALL SELECT e."counterAccountId", e."entryDate", CASE WHEN e."direction" = 'IN' THEN -e."amount" ELSE e."amount" END FROM cash_entries e WHERE e."status" = 'APPROVED'
  UNION ALL SELECT c."coaAccountId", t."transferDate", t."amount" FROM cash_transfers t JOIN cash_accounts c ON c."id" = t."toAccountId"
  UNION ALL SELECT c."coaAccountId", t."transferDate", -t."amount" FROM cash_transfers t JOIN cash_accounts c ON c."id" = t."fromAccountId"
  UNION ALL SELECT l."accountId", j."journalDate", l."debit" - l."credit" FROM journal_lines l JOIN journal_entries j ON j."id" = l."journalId")
SELECT coalesce(k."code", 'TOTAL (harus 0)') AS kode, CASE WHEN k."code" IS NOT NULL THEN max(k."name") END AS akun,
       sum(n) FILTER (WHERE d < '2026-07-01') AS sd_juni, sum(n) FILTER (WHERE d >= '2026-07-01' AND d < '2026-10-01') AS jul_sep, sum(n) FILTER (WHERE d >= '2026-10-01' AND d < '2026-11-01') AS okt,
       sum(n) FILTER (WHERE d >= '2026-11-01' AND d < '2026-12-01') AS nov, sum(n) FILTER (WHERE d >= '2026-12-01' AND d <= '2026-12-31') AS des, sum(n) FILTER (WHERE d <= '2026-12-31') AS saldo_sd_31_des, sum(n) FILTER (WHERE d > '2026-12-31') AS setelah_2026
  FROM gl JOIN coa_accounts k ON k."id" = gl.coa GROUP BY ROLLUP (k."code") HAVING k."code" IS NULL OR count(*) FILTER (WHERE n <> 0) > 0 ORDER BY k."code" NULLS LAST;

\echo ''
\echo '=== 19. Jurnal manual (termasuk saldo awal, penyusutan, PPh badan) ==='
SELECT 'JU-' || lpad(j."numberSeq"::text, 6, '0') AS jurnal, j."kind"::text AS jenis, j."entryType"::text AS tipe, j."journalDate" AS tanggal, (j."createdAt" + interval '7 hours')::date AS dicatat, sum(l."debit") AS total,
       string_agg(k."code" || CASE WHEN l."debit" > 0 THEN ' D' ELSE ' K' END, ', ' ORDER BY l."lineNo") AS akun, EXISTS (SELECT 1 FROM journal_entries r WHERE r."reversesJournalId" = j."id") AS sudah_dibalik
  FROM journal_entries j JOIN journal_lines l ON l."journalId" = j."id" JOIN coa_accounts k ON k."id" = l."accountId" GROUP BY j."id" ORDER BY j."numberSeq";

\echo ''
\echo '=== 20. Disiplin pencatatan per bulan transaksi ==='
SELECT to_char(x.d, 'YYYY-MM') AS bulan, x.sumber, count(*) AS baris, count(*) FILTER (WHERE x.c - x.d > 7) AS dicatat_telat_lebih_7_hari, max(x.c - x.d) AS telat_terlama_hari, count(*) FILTER (WHERE x.d > x.c) AS bertanggal_masa_depan, max(x.d) AS tanggal_terakhir
  FROM (SELECT 'pembayaran' AS sumber, "paymentDate" AS d, ("createdAt" + interval '7 hours')::date AS c FROM payments
        UNION ALL SELECT 'entri kas', "entryDate", ("createdAt" + interval '7 hours')::date FROM cash_entries WHERE "status" = 'APPROVED'
        UNION ALL SELECT 'transfer', "transferDate", ("createdAt" + interval '7 hours')::date FROM cash_transfers) x GROUP BY 1, 2 ORDER BY 1, 2;

\echo ''
\echo '=== 21. Kontrol: entri kas yang pencatat = penyetuju, per peran ==='
SELECT u."role"::text AS peran, count(*) AS entri, sum(e."amount") AS nominal, max(e."amount") AS terbesar FROM cash_entries e JOIN users u ON u."id" = e."approvedById"
 WHERE e."status" = 'APPROVED' AND e."entryType" = 'ENTRY' AND e."createdById" = e."approvedById" GROUP BY 1 ORDER BY 1;
\echo '--- 21b. Pengguna aktif per peran'
SELECT "role"::text AS peran, count(*) AS aktif, count(*) FILTER (WHERE "twoFactorEnabled") AS memakai_2fa FROM users WHERE "isActive" GROUP BY 1 ORDER BY 1;
\echo '--- 21c. Tindakan sensitif sejak 1 Nov 2026'
SELECT "action" AS tindakan, count(*) AS kali, max(("createdAt" + interval '7 hours')::date) AS terakhir FROM audit_logs
 WHERE "createdAt" >= '2026-10-31 17:00' AND ("action" ILIKE '%reopen%' OR "action" ILIKE '%reverse%' OR "action" ILIKE '%void%' OR "action" ILIKE '%cancel%' OR "action" ILIKE '%refund%' OR "action" ILIKE '%correct%' OR "action" ILIKE '%opening%' OR "action" ILIKE '%cash_account%' OR "action" ILIKE 'period.%') GROUP BY 1 ORDER BY 1;

\echo ''
\echo '=== 22. Nomor invoice: celah urutan ==='
SELECT "numberScope" AS seri, min("numberSeq") AS dari, max("numberSeq") AS sampai, count(*) AS terbit, max("numberSeq") - min("numberSeq") + 1 - count(*) AS nomor_hilang, count(*) FILTER (WHERE "status" = 'CANCELLED') AS dibatalkan
  FROM invoices WHERE "numberSeq" IS NOT NULL GROUP BY 1 ORDER BY 1;

ROLLBACK;
\echo ''
\echo '=== SELESAI - tidak ada data yang diubah ==='
