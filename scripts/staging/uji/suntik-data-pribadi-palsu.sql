-- ─────────────────────────────────────────────────────────────────────────────
-- FIXTURE UJI (bukan untuk staging sungguhan): menyuntikkan data pribadi PALSU ke database uji berisi data volume (B-09)
-- agar penyamaran diuji terhadap nama, email, telepon, NPWP, alamat, dan salinannya di invoice/audit log/teks bebas —
-- termasuk baris yang dijaga trigger append-only (invoice terbit, audit log). Nominal/tanggal TIDAK disentuh.
--   psql "<url database uji>" -v ON_ERROR_STOP=1 -f scripts/staging/uji/suntik-data-pribadi-palsu.sql
-- Dipakai oleh docs/BUKTI-STAGING-2026-12-23.md §3. Semua nama/nomor di sini rekaan.
-- ─────────────────────────────────────────────────────────────────────────────
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL session_replication_role = replica;

-- Pelanggan: nama orang/lembaga rekaan + kontak lengkap. Nomor urut i dari urutan nama agar deterministik.
WITH n AS (SELECT id, row_number() OVER (ORDER BY name, id) AS i FROM customers)
UPDATE customers c SET
  name = CASE WHEN n.i % 3 = 0 THEN 'PT Sinar Rekaan ' || n.i WHEN n.i % 3 = 1 THEN 'Budi Rekaan Santoso ' || n.i ELSE 'SMK Negeri Rekaan ' || n.i END,
  "normalizedName" = 'rekaan ' || n.i,
  "contactName" = 'Siti Rekaan Aminah ' || n.i,
  "contactTitle" = 'Kepala Bagian',
  address = 'Jl. Rekaan No. ' || n.i || ', Sleman',
  phone = '0812-3456-' || lpad(n.i::text, 4, '0'),
  email = 'kontak' || n.i || '@rekaan-pelanggan.co.id',
  npwp = CASE WHEN n.i % 2 = 0 THEN '01.234.567.8-' || lpad(n.i::text, 3, '0') || '.000' END,
  "internalNote" = CASE WHEN n.i % 5 = 0 THEN 'Hubungi Pak Joko Rekaan di 081298765' || lpad(n.i::text, 3, '0') END
FROM n WHERE n.id = c.id;

-- Salinan di invoice (dibekukan saat terbit) + teks bebas yang menyebut nama/email/telepon.
UPDATE invoices i SET
  "customerNameSnapshot" = c.name,
  "customerSnapshot" = jsonb_build_object('address', c.address, 'city', c.city, 'npwp', c.npwp, 'contactName', c."contactName",
                                          'contactTitle', c."contactTitle", 'phone', c.phone, 'email', c.email),
  remark = 'Peserta a.n. ' || c."contactName" || ' (' || c.email || ')',
  "internalNote" = 'Konfirmasi via WA +62 812-3456-' || right(c.phone, 4)
FROM customers c WHERE c.id = i."customerId";

-- Audit log memuat nama & kontak di ringkasan dan before/after. Nama LAMA hasil generator ("Mitra Uji N") sengaja tetap di
-- after.customerName dan ringkasan = simulasi pelanggan yang berganti nama sesudah transaksi (nama historis hanya ada di audit log).
UPDATE audit_logs a SET
  summary = COALESCE(a.summary, '') || ' — pelanggan ' || i."customerNameSnapshot" || ' / ' || (i."customerSnapshot"->>'email'),
  after = COALESCE(a.after, '{}'::jsonb) || jsonb_build_object('contact',
          jsonb_build_object('phone', i."customerSnapshot"->>'phone', 'email', i."customerSnapshot"->>'email', 'nominalUji', 6281234567)),
  ip = '203.0.113.' || (a.id % 250), "userAgent" = 'Mozilla/5.0 (rekaan)'
FROM invoices i WHERE a."entityType" = 'Invoice' AND a."entityId" = i.id::text;
INSERT INTO audit_logs ("actorEmail", action, "entityType", "entityId", summary, before, after)
SELECT 'cli', 'customer.update', 'Customer', c.id::text, 'Pelanggan ' || c.name || ' diperbarui',
       jsonb_build_object('name', c.name, 'phone', c.phone), jsonb_build_object('name', c.name, 'email', c.email, 'address', c.address)
  FROM customers c;

-- Pemasok (bisa perorangan, mis. instruktur) + salinan di tagihan; penerima entri kas.
WITH n AS (SELECT id, row_number() OVER (ORDER BY name, id) AS i FROM vendors)
UPDATE vendors v SET name = 'Instruktur Rekaan Wibowo ' || n.i, "normalizedName" = 'instruktur rekaan ' || n.i, "contactName" = 'Wibowo Rekaan ' || n.i,
  phone = '0857-1111-' || lpad(n.i::text, 4, '0'), email = 'instruktur' || n.i || '@rekaan.id', npwp = '3404' || lpad(n.i::text, 12, '0'),
  "npwpKey" = '3404' || lpad(n.i::text, 12, '0'), address = 'Dusun Rekaan RT ' || n.i
FROM n WHERE n.id = v.id;
UPDATE vendor_bills b SET "vendorNameSnapshot" = v.name, "vendorNpwpSnapshot" = v.npwp, description = 'Honor ' || v.name
  FROM vendors v WHERE v.id = b."vendorId" AND b."approvedAt" IS NOT NULL;
UPDATE cash_entries SET payee = 'Ibu Rekaan Lestari', description = description || ' — dibayar ke Ibu Rekaan Lestari (lestari@rekaan.id)'
 WHERE id IN (SELECT id FROM cash_entries ORDER BY id LIMIT 40);

-- Rekening koran DRAFT dengan nama pengirim transfer di keterangan.
INSERT INTO bank_statements (id, "cashAccountId", "periodStart", "periodEnd", "openingBalance", "closingBalance", label, status, "createdById")
SELECT '00000000-0000-4000-8000-0000000b5001', a.id, '2024-03-01', '2024-03-31', 0, 0, 'Rekening koran uji penyamaran', 'DRAFT', (SELECT id FROM users ORDER BY email LIMIT 1)
  FROM cash_accounts a WHERE a.kind = 'BANK' ORDER BY a.name LIMIT 1;
INSERT INTO bank_statement_lines (id, "statementId", "lineNo", "txDate", description, reference, amount) VALUES
  ('00000000-0000-4000-8000-0000000b5101', '00000000-0000-4000-8000-0000000b5001', 1, '2024-03-05', 'TRSF E-BANKING CR 0503/FTSCY/WS95031 BUDI REKAAN SANTOSO', 'FT2403051', 7700000),
  ('00000000-0000-4000-8000-0000000b5102', '00000000-0000-4000-8000-0000000b5001', 2, '2024-03-06', 'BI-FAST CR DARI SITI REKAAN AMINAH 081234560001', NULL, 1500000),
  ('00000000-0000-4000-8000-0000000b5103', '00000000-0000-4000-8000-0000000b5001', 3, '2024-03-31', 'BIAYA ADM', NULL, -15000);

-- Sesi, langganan push, 2FA, dan kredensial integrasi "produksi".
UPDATE users SET "twoFactorEnabled" = true, "twoFactorSecretEnc" = 'v1:rekaan:terenkripsi-kunci-produksi', "twoFactorEnabledAt" = now();
INSERT INTO sessions (id, "userId", "tokenHash", ip, "userAgent", "expiresAt", "lastSeenAt")
SELECT gen_random_uuid(), id, md5(random()::text), '203.0.113.9', 'Mozilla/5.0', now() + interval '1 day', now() FROM users;
INSERT INTO push_subscriptions (id, "userId", endpoint, p256dh, auth, label)
SELECT gen_random_uuid(), id, 'https://fcm.googleapis.com/fcm/send/rekaan-' || id, 'BRekaanKunciPublikPalsu0123456789', 'rekaan-auth-palsu', 'Laptop kantor' FROM users;
-- ── T17-2: identitas staf & teks bebas tambahan ──
WITH n AS (SELECT id, row_number() OVER (ORDER BY email) AS i FROM users)
UPDATE users u SET name = 'Staf Rekaan Wulandari ' || n.i, email = 'staf' || n.i || '.rekaan@trilogika-rekaan.co.id' FROM n WHERE n.id = u.id;
UPDATE audit_logs a SET "actorEmail" = u.email FROM users u WHERE a."actorId" = u.id;
UPDATE audit_logs SET summary = summary || ' (disetujui Staf Rekaan Wulandari 2)' WHERE id IN (SELECT id FROM audit_logs ORDER BY id LIMIT 30);
UPDATE bank_statements SET label = 'Rekening koran Mandiri a.n. Budi Rekaan Bendahara', note = 'Dicocokkan Staf Rekaan Wulandari 1, telp 0813-2222-3333';
UPDATE cash_accounts SET notes = 'Dipegang Ibu Sari Rekaan Kasir (0813-4444-5555, sari@rekaan.id)';
INSERT INTO tax_year_inputs (year, note, "updatedById", "updatedAt")
SELECT 2025, 'Dihitung konsultan Bapak Rekaan Pajak (pajak@rekaan.id)', id, now() FROM users ORDER BY email LIMIT 1;
INSERT INTO accrual_templates (id, name, kind, "accountId", "estimatedAmount", description, "createdById", "updatedAt")
SELECT '00000000-0000-4000-8000-0000000a7001', 'Honor bulanan Bu Lestari Rekaan', 'ACCRUED_EXPENSE', c.id, 1500000, 'Dibayar ke Lestari Rekaan, lestari@rekaan.id',
       (SELECT id FROM users ORDER BY email LIMIT 1), now()
  FROM coa_accounts c WHERE c.code = '5-1100';
UPDATE accrual_openings SET reason = reason || ' — disetujui Staf Rekaan Wulandari 2',
       statement = statement || jsonb_build_object('catatan', 'Diperiksa Staf Rekaan Wulandari 2 (staf2.rekaan@trilogika-rekaan.co.id)');
UPDATE company_settings SET "signerName" = 'Elva Rekaan Manajer, S.E.';
UPDATE invoices SET "companySnapshot" = "companySnapshot" || jsonb_build_object('signerName', 'Elva Rekaan Manajer, S.E.') WHERE "companySnapshot" IS NOT NULL;
INSERT INTO stored_files (id, kind, "originalName", "mimeType", size, sha256, data, "uploadedById")
SELECT '00000000-0000-4000-8000-0000000f5001', 'SIGNATURE', 'ttd-elva-rekaan.png', 'image/png', 31,
       encode(sha256(convert_to('coretan tanda tangan Elva Rekaan', 'UTF8')), 'hex'), convert_to('coretan tanda tangan Elva Rekaan', 'UTF8'),
       (SELECT id FROM users ORDER BY email LIMIT 1);
-- ── Saran audit: akun produksi yang kebetulan bernama *.staging@ tetap direset; UUID & angka-teks di JSON audit tidak boleh berubah ──
INSERT INTO users (id, email, name, "passwordHash", role, "updatedAt")
VALUES ('00000000-0000-4000-8000-0000000a5001', 'rina.staging@trilogikaedutama.id', 'Rina Rekaan Staging', 'scrypt$16384$8$1$cmVrYWFu$cmVrYWFu', 'STAFF', now());
UPDATE audit_logs SET after = COALESCE(after, '{}'::jsonb) || jsonb_build_object('refTeks', '6281234567', 'uuidTeks', '08123456-7890-4abc-8def-0123456789ab', 'nominalTeks', '1500000.00')
 WHERE id = (SELECT min(id) FROM audit_logs);
COMMIT;
