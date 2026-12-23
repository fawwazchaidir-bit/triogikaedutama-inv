-- ─────────────────────────────────────────────────────────────────────────────
-- PENYAMARAN DATA PRIBADI — KHUSUS DATABASE STAGING (salinan backup produksi), keputusan #140(c).
--
-- JANGAN PERNAH dijalankan di produksi. Jalankan lewat pembungkus:  bash scripts/staging/samarkan-data-pribadi.sh
-- (pembungkus memeriksa .env staging, meminta konfirmasi, lalu memanggil psql di kontainer `db` dengan -v konfirmasi=STAGING).
--
-- Yang disamarkan (nilai samaran diturunkan dari ID baris → sama setiap kali dijalankan = IDEMPOTEN):
--   • pelanggan: nama, nama ternormalisasi, kontak, alamat, telepon, email, NPWP, catatan internal; salinannya di invoice
--     (customerNameSnapshot, customerSnapshot) dan nama yang muncul di teks bebas (audit log, catatan, keterangan, mutasi bank, …);
--   • pemasok: nama, kontak, alamat, telepon, email, NPWP (+ salinan di tagihan pemasok); penerima (payee) entri kas;
--   • staf: nama & email pengguna (kecuali akun tim staging), email pelaku di audit log, nama penandatangan (pengaturan + salinan di invoice),
--     berkas tanda tangan (diganti gambar kosong) — audit T17-2;
--   • email & nomor telepon Indonesia di semua teks bebas; kata-kata nama pada keterangan mutasi rekening koran;
--   • isi berkas bukti bayar/pengeluaran (diganti PDF kosong; logo/cap/tanda tangan lembaga TIDAK diubah);
--   • akses produksi yang ikut tersalin: password & 2FA semua pengguna dimatikan, sesi/tantangan login/kode pemulihan/langganan
--     notifikasi/antrean notifikasi dihapus, kredensial integrasi produksi dinonaktifkan, cache idempotensi & nonce API dihapus.
--
-- Yang TIDAK PERNAH diubah: nominal, tanggal, nomor invoice/nota kredit/jurnal, kode & nama akun, status, relasi (ID), kota pelanggan,
-- kolom `snapshot`/`snapshotHash` foto tutup buku, foto akrual, dan saldo awal akrual (hash foto hanya memuat [kode akun, saldo] — lihat
-- src/server/services/period-hash.ts — sehingga tetap cocok). Diverifikasi oleh scripts/staging/verifikasi-penyamaran.sh.
--
-- Teknis: satu transaksi; trigger penjaga (append-only, kunci buku) dilewati dengan `SET LOCAL session_replication_role = replica`
-- (butuh superuser — di Docker Compose: pengguna `trilogika` di kontainer `db`). CHECK constraint tetap berlaku. Fungsi bantu dibuat di
-- skema sementara `pg_temp` (hilang saat sesi selesai) → skema database tidak berubah (`prisma migrate diff` tetap tanpa drift).
-- ─────────────────────────────────────────────────────────────────────────────
\set ON_ERROR_STOP on
\set QUIET on
-- Variabel wajib: psql -v konfirmasi=STAGING … (tanpa itu psql berhenti dengan galat sintaks di baris berikut).
SELECT set_config('fms.konfirmasi', :'konfirmasi', false);
DO $$ BEGIN
  IF current_setting('fms.konfirmasi') IS DISTINCT FROM 'STAGING' THEN
    RAISE EXCEPTION 'Penyamaran dibatalkan: jalankan dengan -v konfirmasi=STAGING (hanya di database staging).';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RAISE EXCEPTION 'Penyamaran butuh superuser (session_replication_role). Di Docker Compose jalankan lewat kontainer db sebagai trilogika.';
  END IF;
END $$;
\unset QUIET

BEGIN;
SET LOCAL session_replication_role = replica;
SET LOCAL statement_timeout = 0;
SET LOCAL client_min_messages = notice;

-- ── Fungsi bantu (sementara) ───────────────────────────────────────────────
-- 8 heksa huruf besar dari teks penentu (ID baris) — stabil antar-run.
CREATE FUNCTION pg_temp.hx(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$ SELECT upper(substr(md5(p), 1, 8)) $f$;

-- Bentuk badan usaha/instansi di depan nama dipertahankan (bukan data pribadi) agar penguji tetap mengenali jenis pelanggan.
CREATE FUNCTION pg_temp.awalan(nama text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT COALESCE((regexp_match(nama,
    '^\s*(PT|CV|UD|PD|Perum|Perumda|Yayasan|Koperasi|SMKN?|SMAN?|SMPN?|Universitas|Politeknik|Institut|Sekolah|Akademi|Dinas|Kantor|Badan|Lembaga|Kementerian|Pemerintah|Bank|Hotel|RSUD|RSU|RS|Rumah Sakit|Klinik|Puskesmas|LPK|BLK|LKP)\M\.?\s', 'i'))[1] || ' ', '')
$f$;

CREATE FUNCTION pg_temp.samaran(nama text, label text, id uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT pg_temp.awalan(COALESCE(nama, '')) || label || '-' || pg_temp.hx(label || ':' || id::text)
$f$;

-- NPWP/NIK palsu: jumlah digit sama, hanya angka, diturunkan dari ID (status "ber-NPWP / tidak" tetap).
CREATE FUNCTION pg_temp.npwp_palsu(asli text, id uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN asli IS NULL OR btrim(asli) = '' THEN asli ELSE
    substr(translate(md5('npwp:' || id::text) || md5('npwp2:' || id::text), 'abcdef', '135792'), 1,
           GREATEST(length(regexp_replace(asli, '\D', '', 'g')), 1)) END
$f$;

CREATE FUNCTION pg_temp.telp_palsu(asli text, id uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN asli IS NULL OR btrim(asli) = '' THEN asli
    ELSE '0800-' || lpad(((('x' || substr(md5('telp:' || id::text), 1, 8))::bit(32)::bigint) % 100000000)::text, 8, '0') END
$f$;

CREATE FUNCTION pg_temp.email_palsu(asli text, label text, id uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN asli IS NULL OR btrim(asli) = '' THEN asli ELSE lower(label) || '-' || lower(pg_temp.hx('email:' || id::text)) || '@contoh.invalid' END
$f$;

CREATE FUNCTION pg_temp.isi(asli text, ganti text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN asli IS NULL OR btrim(asli) = '' THEN asli ELSE ganti END
$f$;

-- Akun tim staging (dibuat dengan `npm run user:create` SESUDAH penyamaran) memakai domain cadangan `@staging.invalid` (RFC 2606: tidak
-- pernah ada di dunia nyata, jadi tidak mungkin ada di produksi) dan tidak disentuh saat skrip dijalankan ulang. Akun produksi apa pun —
-- termasuk yang kebetulan bernama `….staging@…` — selalu direset (saran audit).
CREATE FUNCTION pg_temp.akun_staging(email text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
  SELECT lower(email) LIKE '%@staging.invalid'
$f$;
CREATE FUNCTION pg_temp.email_staf(id uuid) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT 'pengguna-' || lower(pg_temp.hx('Pengguna:' || id::text)) || '@contoh.invalid'
$f$;

-- Email & telepon di teks bebas. Pengganti konstan yang juga cocok dengan pola → menjalankan ulang tidak mengubah apa pun.
CREATE FUNCTION pg_temp.kontak_teks(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT regexp_replace(
           regexp_replace(t, '[A-Za-z0-9._%+-]+@(?!contoh\.invalid\M)[A-Za-z0-9.-]+\.[A-Za-z]{2,}', 'email@contoh.invalid', 'g'),
           '(\+62|\m62|\m0)[ .-]?8[0-9]{1,2}[ .-]?[0-9]{3,4}[ .-]?[0-9]{3,5}\M', '0800-0000-0000', 'g')
$f$;

-- Versi JSON: kontak_teks pada setiap nilai string (rekursif); kunci, angka, boolean tidak berubah.
CREATE FUNCTION pg_temp.json_teks(j jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE r jsonb;
BEGIN
  CASE jsonb_typeof(j)
    -- UUID dan angka berbentuk teks ("6281234567", "1500000.00") tidak pernah disentuh (saran audit).
    WHEN 'string' THEN RETURN CASE WHEN j #>> '{}' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR j #>> '{}' ~ '^-?[0-9]+([.,][0-9]+)?$'
                              THEN j ELSE to_jsonb(pg_temp.kontak_teks(j #>> '{}')) END;
    WHEN 'array' THEN
      SELECT COALESCE(jsonb_agg(pg_temp.json_teks(e) ORDER BY o), '[]'::jsonb) INTO r FROM jsonb_array_elements(j) WITH ORDINALITY AS a(e, o);
      RETURN r;
    WHEN 'object' THEN
      SELECT COALESCE(jsonb_object_agg(k, pg_temp.json_teks(v)), '{}'::jsonb) INTO r FROM jsonb_each(j) AS e(k, v);
      RETURN r;
    ELSE RETURN j;
  END CASE;
END $f$;

-- Keterangan mutasi rekening koran memuat nama pengirim/penerima transfer. Kata alfabet ≥ 3 huruf yang bukan istilah perbankan
-- umum diganti "XXX" (angka, kode, dan istilah bank tetap → pencocokan nominal/tanggal/referensi di UAT tetap dapat dilakukan).
CREATE FUNCTION pg_temp.mutasi_bank(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE m text[]; w text; out text := '';
BEGIN
  IF t IS NULL THEN RETURN t; END IF;
  -- Token = (bukan-spasi)(spasi setelahnya); spasi asli dipertahankan apa adanya.
  FOR m IN SELECT regexp_matches(t, '(\S+)(\s*)', 'g') LOOP
    w := m[1];
    IF w ~ '^[A-Za-z]{3,}[.,:;]?$' AND upper(regexp_replace(w, '[.,:;]$', '')) NOT IN (
      'TRSF','TRF','TRANSFER','BANKING','EBANKING','MBANKING','IBANKING','KLIK','BCA','BNI','BRI','BSI','BTN','MANDIRI','CIMB','NIAGA','DANAMON',
      'PERMATA','SETORAN','SETOR','TUNAI','TARIK','TARIKAN','BIAYA','ADM','ADMIN','ADMINISTRASI','BUNGA','PAJAK','JASA','GIRO','KLIRING','FAST',
      'RTGS','SKN','LLG','QRIS','VIRTUAL','ACCOUNT','KREDIT','DEBET','DEBIT','SWITCHING','ATM','EDC','CASH','FEE','PPH','PPN','INV','INVOICE',
      'PEMBAYARAN','BAYAR','PELUNASAN','REFUND','KOREKSI','REVERSAL','SALDO','AWAL','AKHIR','DARI','KEPADA','UNTUK','KE','BERSIH','PEMINDAHAN',
      'BUKU','OVERBOOKING','INTERNET','MOBILE','FLAZZ','TOPUP','VIA','REF','TGL','DPP','PAJAKBUNGA','XXX')
    THEN out := out || 'XXX' || m[2]; ELSE out := out || w || m[2]; END IF;
  END LOOP;
  RETURN regexp_replace(t, '^(\s*).*$', '\1') || out;   -- spasi di awal (bila ada) juga dipertahankan
END $f$;

-- Tahan-skema: pernyataan untuk tabel yang belum ada di skema lama (sebelum migrasi buku akrual: vendors, vendor_bills, …) hanya
-- dijalankan bila tabelnya ada. Dipakai latihan rollback, yang memulihkan arsip PRA-migrasi lalu menyamarkannya sebelum aplikasi lama menyala.
CREATE FUNCTION pg_temp.bila_ada(tabel text[], q text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF (SELECT bool_and(to_regclass('public.' || t) IS NOT NULL) FROM unnest(tabel) t) THEN EXECUTE q; END IF;
END $f$;
CREATE FUNCTION pg_temp.hitung(tabel text, q text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE n bigint;
BEGIN
  IF to_regclass('public.' || tabel) IS NULL THEN RETURN 0; END IF;
  EXECUTE q INTO n; RETURN n;
END $f$;

-- ── 1. Peta nama asli → samaran (untuk teks bebas), dibangun SEBELUM kolom terstruktur diubah ─────────────
CREATE TEMP TABLE peta (lama text NOT NULL, baru text NOT NULL) ON COMMIT DROP;

INSERT INTO peta SELECT name, pg_temp.samaran(name, 'Pelanggan', id) FROM customers;
INSERT INTO peta SELECT i."customerNameSnapshot", pg_temp.samaran(c.name, 'Pelanggan', c.id) FROM invoices i JOIN customers c ON c.id = i."customerId";
INSERT INTO peta SELECT "contactName", 'Kontak-' || pg_temp.hx('Kontak:' || id::text) FROM customers WHERE "contactName" IS NOT NULL;
INSERT INTO peta SELECT i."customerSnapshot"->>'contactName', 'Kontak-' || pg_temp.hx('Kontak:' || i."customerId"::text)
  FROM invoices i WHERE jsonb_typeof(i."customerSnapshot") = 'object' AND i."customerSnapshot"->>'contactName' IS NOT NULL;
SELECT pg_temp.bila_ada(ARRAY['vendors'], $q$
INSERT INTO peta SELECT name, pg_temp.samaran(name, 'Pemasok', id) FROM vendors
$q$);
SELECT pg_temp.bila_ada(ARRAY['vendors','vendor_bills'], $q$
INSERT INTO peta SELECT b."vendorNameSnapshot", pg_temp.samaran(v.name, 'Pemasok', v.id) FROM vendor_bills b JOIN vendors v ON v.id = b."vendorId" WHERE b."vendorNameSnapshot" IS NOT NULL
$q$);
SELECT pg_temp.bila_ada(ARRAY['vendors'], $q$
INSERT INTO peta SELECT "contactName", 'Kontak-' || pg_temp.hx('KontakPemasok:' || id::text) FROM vendors WHERE "contactName" IS NOT NULL
$q$);
-- Staf (T17-2): nama & email pengguna produksi, nama penandatangan.
INSERT INTO peta SELECT name, 'Pengguna-' || pg_temp.hx('Pengguna:' || id::text) FROM users WHERE NOT pg_temp.akun_staging(email);
INSERT INTO peta SELECT email, pg_temp.email_staf(id) FROM users WHERE NOT pg_temp.akun_staging(email) AND email NOT LIKE '%@contoh.invalid';
INSERT INTO peta SELECT "signerName", 'Penandatangan-' || pg_temp.hx('Penandatangan:' || lower(btrim("signerName"))) FROM company_settings
  WHERE "signerName" IS NOT NULL AND btrim("signerName") <> '';
INSERT INTO peta SELECT DISTINCT i."companySnapshot"->>'signerName', 'Penandatangan-' || pg_temp.hx('Penandatangan:' || lower(btrim(i."companySnapshot"->>'signerName')))
  FROM invoices i WHERE jsonb_typeof(i."companySnapshot") = 'object' AND COALESCE(i."companySnapshot"->>'signerName', '') <> '';
INSERT INTO peta SELECT DISTINCT payee, 'Penerima-' || pg_temp.hx('Penerima:' || lower(btrim(payee))) FROM cash_entries
  WHERE payee IS NOT NULL AND payee !~ '^Penerima-[0-9A-F]{8}$';

-- Nama HISTORIS (pelanggan/pemasok yang berganti nama sesudah transaksi) hanya tersisa di audit log: panen dari before/after.
CREATE TEMP TABLE jejak ON COMMIT DROP AS
  SELECT a."entityType" AS et, a."entityId" AS eid, j.k, j.v
    FROM audit_logs a
    CROSS JOIN LATERAL (SELECT e.key AS k, e.value #>> '{}' AS v FROM jsonb_each(COALESCE(a.before, '{}'::jsonb)) e WHERE jsonb_typeof(e.value) = 'string'
                        UNION ALL
                        SELECT e.key, e.value #>> '{}' FROM jsonb_each(COALESCE(a.after, '{}'::jsonb)) e WHERE jsonb_typeof(e.value) = 'string') j
   WHERE a."entityId" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND j.k IN ('name', 'contactName', 'customerName', 'customerNameSnapshot', 'vendorName', 'vendorNameSnapshot', 'vendor', 'payee');
INSERT INTO peta SELECT j.v, pg_temp.samaran(c.name, 'Pelanggan', c.id) FROM jejak j JOIN customers c ON c.id = j.eid::uuid
  WHERE j.et = 'Customer' AND j.k = 'name';
INSERT INTO peta SELECT j.v, 'Kontak-' || pg_temp.hx('Kontak:' || j.eid) FROM jejak j WHERE j.et = 'Customer' AND j.k = 'contactName';
INSERT INTO peta SELECT j.v, pg_temp.samaran(c.name, 'Pelanggan', c.id) FROM jejak j JOIN invoices i ON i.id = j.eid::uuid JOIN customers c ON c.id = i."customerId"
  WHERE j.et = 'Invoice' AND j.k IN ('customerName', 'customerNameSnapshot');
SELECT pg_temp.bila_ada(ARRAY['vendors'], $q$
INSERT INTO peta SELECT j.v, pg_temp.samaran(v.name, 'Pemasok', v.id) FROM jejak j JOIN vendors v ON v.id = j.eid::uuid WHERE j.et = 'Vendor' AND j.k = 'name'
$q$);
INSERT INTO peta SELECT j.v, 'Kontak-' || pg_temp.hx('KontakPemasok:' || j.eid) FROM jejak j WHERE j.et = 'Vendor' AND j.k = 'contactName';
SELECT pg_temp.bila_ada(ARRAY['vendors','vendor_bills'], $q$
INSERT INTO peta SELECT j.v, pg_temp.samaran(v.name, 'Pemasok', v.id) FROM jejak j JOIN vendor_bills b ON b.id = j.eid::uuid JOIN vendors v ON v.id = b."vendorId"
  WHERE j.et = 'VendorBill' AND j.k IN ('vendorName', 'vendorNameSnapshot', 'vendor')
$q$);
INSERT INTO peta SELECT j.v, 'Penerima-' || pg_temp.hx('Penerima:' || lower(btrim(j.v))) FROM jejak j WHERE j.k = 'payee';

-- Buang entri yang tidak aman/berguna: terlalu pendek, angka saja, sudah samaran, atau termuat di samaran lain (mencegah ulang tanpa akhir).
DELETE FROM peta WHERE lama IS NULL OR length(btrim(lama)) < 4 OR lama ~ '^[0-9 .,/-]+$' OR lama = baru
   OR lama LIKE '%disamarkan%' OR lama LIKE '%@contoh.invalid' OR lama ~ '(Pelanggan|Pemasok|Kontak|Penerima|Pengguna|Penandatangan)-[0-9A-F]{8}$';
DELETE FROM peta p WHERE EXISTS (SELECT 1 FROM peta q WHERE strpos(q.baru, p.lama) > 0);
-- Satu nama lama → satu samaran (bila nama sama dipakai dua pelanggan, pakai samaran pertama secara stabil).
CREATE TEMP TABLE peta_u ON COMMIT DROP AS
  SELECT DISTINCT ON (lama) lama, baru, substr(to_json(lama)::text, 2, length(to_json(lama)::text) - 2) AS lama_json FROM peta ORDER BY lama, baru;
\echo '[penyamaran] peta nama:'
SELECT count(*) AS "nama di peta" FROM peta_u;

-- ── 2. Kolom terstruktur ──────────────────────────────────────────────────
UPDATE customers SET
  name           = pg_temp.samaran(name, 'Pelanggan', id),
  "normalizedName" = 'pelanggan ' || replace(id::text, '-', ''),   -- unik per pelanggan (identitas unik = normalizedName + cityKey)
  "contactName"  = pg_temp.isi("contactName", 'Kontak-' || pg_temp.hx('Kontak:' || id::text)),
  address        = pg_temp.isi(address, 'Alamat disamarkan (staging)'),
  phone          = pg_temp.telp_palsu(phone, id),
  email          = pg_temp.email_palsu(email, 'pelanggan', id),
  npwp           = pg_temp.npwp_palsu(npwp, id),
  "internalNote" = pg_temp.isi("internalNote", '[catatan disamarkan untuk staging]');

UPDATE invoices i SET
  "customerNameSnapshot" = c.name,
  "customerSnapshot" = CASE WHEN jsonb_typeof(i."customerSnapshot") = 'object' THEN (
      SELECT COALESCE(jsonb_object_agg(k, CASE
          WHEN jsonb_typeof(v) <> 'string' OR v #>> '{}' = '' THEN v
          WHEN k = 'contactName' THEN to_jsonb('Kontak-' || pg_temp.hx('Kontak:' || c.id::text))
          WHEN k = 'phone'       THEN to_jsonb(pg_temp.telp_palsu(v #>> '{}', c.id))
          WHEN k = 'email'       THEN to_jsonb(pg_temp.email_palsu(v #>> '{}', 'pelanggan', c.id))
          WHEN k = 'address'     THEN to_jsonb('Alamat disamarkan (staging)'::text)
          WHEN k = 'npwp'        THEN to_jsonb(pg_temp.npwp_palsu(v #>> '{}', c.id))
          WHEN k = 'name'        THEN to_jsonb(c.name)
          ELSE v END), '{}'::jsonb)
      FROM jsonb_each(i."customerSnapshot") AS e(k, v))
    ELSE i."customerSnapshot" END
FROM customers c WHERE c.id = i."customerId";

SELECT pg_temp.bila_ada(ARRAY['vendors'], $q$
UPDATE vendors SET
  name           = pg_temp.samaran(name, 'Pemasok', id),
  "normalizedName" = 'pemasok ' || replace(id::text, '-', ''),
  npwp           = pg_temp.npwp_palsu(npwp, id),
  "npwpKey"      = CASE WHEN "npwpKey" IS NULL THEN NULL ELSE pg_temp.npwp_palsu(npwp, id) END,
  "contactName"  = pg_temp.isi("contactName", 'Kontak-' || pg_temp.hx('KontakPemasok:' || id::text)),
  phone          = pg_temp.telp_palsu(phone, id),
  email          = pg_temp.email_palsu(email, 'pemasok', id),
  address        = pg_temp.isi(address, 'Alamat disamarkan (staging)'),
  "internalNote" = pg_temp.isi("internalNote", '[catatan disamarkan untuk staging]')
$q$);

SELECT pg_temp.bila_ada(ARRAY['vendors','vendor_bills'], $q$
UPDATE vendor_bills b SET
  "vendorNameSnapshot" = CASE WHEN b."vendorNameSnapshot" IS NULL THEN NULL ELSE v.name END,
  "vendorNpwpSnapshot" = CASE WHEN b."vendorNpwpSnapshot" IS NULL THEN NULL ELSE pg_temp.npwp_palsu(b."vendorNpwpSnapshot", v.id) END
FROM vendors v WHERE v.id = b."vendorId"
$q$);

UPDATE cash_entries SET payee = 'Penerima-' || pg_temp.hx('Penerima:' || lower(btrim(payee)))
 WHERE payee IS NOT NULL AND btrim(payee) <> '' AND payee !~ '^Penerima-[0-9A-F]{8}$';

-- Bukti bayar / bukti pengeluaran (foto transfer, kuitansi) → PDF kosong. Logo, cap, tanda tangan lembaga tetap.
UPDATE stored_files SET
  data = convert_to('%PDF-1.4' || chr(10) || '% Bukti disamarkan untuk staging' || chr(10) || '%%EOF', 'UTF8'),
  "originalName" = 'bukti-disamarkan.pdf', "mimeType" = 'application/pdf'
 WHERE kind IN ('PAYMENT_PROOF', 'EXPENSE_PROOF') AND "originalName" <> 'bukti-disamarkan.pdf';
-- Tanda tangan (T17-2): gambar PNG transparen 1×1 — PDF tetap dapat dibuat, coretan tangan asli tidak tersalin. Logo & cap lembaga tetap.
UPDATE stored_files SET
  data = decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'),
  "originalName" = 'tanda-tangan-disamarkan.png', "mimeType" = 'image/png'
 WHERE kind = 'SIGNATURE' AND "originalName" <> 'tanda-tangan-disamarkan.png';
UPDATE stored_files SET size = length(data), sha256 = encode(sha256(data), 'hex')
 WHERE kind IN ('PAYMENT_PROOF', 'EXPENSE_PROOF', 'SIGNATURE') AND (size <> length(data) OR sha256 <> encode(sha256(data), 'hex'));

-- ── 3. Akses & kanal keluar yang ikut tersalin dari produksi ───────────────
-- Password produksi tidak berlaku di staging; 2FA produksi dienkripsi DATA_ENCRYPTION_KEY produksi (tak terbaca di staging) → dimatikan.
-- Akun tim staging dibuat ulang dengan `npm run user:create` (email `nama@staging.invalid`) — lihat docs/RUNBOOK-STAGING-UAT.md.
UPDATE users SET "passwordHash" = '!dinonaktifkan-di-staging', "twoFactorEnabled" = false, "twoFactorSecretEnc" = NULL,
                 "twoFactorEnabledAt" = NULL, "twoFactorLastStep" = NULL
 WHERE "passwordHash" <> '!dinonaktifkan-di-staging' AND NOT pg_temp.akun_staging(email);
-- Identitas staf (T17-2). Peran, status aktif, dan ID tetap (jejak "siapa menyetujui" tetap terbaca sebagai Pengguna-XXXXXXXX).
UPDATE audit_logs a SET "actorEmail" = pg_temp.email_staf(u.id)
  FROM users u WHERE a."actorId" = u.id AND NOT pg_temp.akun_staging(u.email) AND a."actorEmail" IS DISTINCT FROM pg_temp.email_staf(u.id);
UPDATE audit_logs SET "actorEmail" = 'email@contoh.invalid'
 WHERE "actorId" IS NULL AND "actorEmail" LIKE '%@%' AND "actorEmail" NOT LIKE '%@contoh.invalid';
UPDATE users SET name = 'Pengguna-' || pg_temp.hx('Pengguna:' || id::text), email = pg_temp.email_staf(id)
 WHERE NOT pg_temp.akun_staging(email) AND (name, email) IS DISTINCT FROM ('Pengguna-' || pg_temp.hx('Pengguna:' || id::text), pg_temp.email_staf(id));
DELETE FROM sessions WHERE "userId" IN (SELECT id FROM users WHERE "passwordHash" = '!dinonaktifkan-di-staging');
DELETE FROM login_challenges WHERE "userId" IN (SELECT id FROM users WHERE "passwordHash" = '!dinonaktifkan-di-staging');
DELETE FROM two_factor_recovery_codes WHERE "userId" IN (SELECT id FROM users WHERE "passwordHash" = '!dinonaktifkan-di-staging');
DELETE FROM push_subscriptions WHERE "userId" IN (SELECT id FROM users WHERE "passwordHash" = '!dinonaktifkan-di-staging');
DELETE FROM notification_outbox WHERE "userId" IN (SELECT id FROM users WHERE "passwordHash" = '!dinonaktifkan-di-staging');
DELETE FROM rate_limit_buckets;
-- Kredensial integrasi produksi: staging memakai kredensial khusus staging (#140c).
UPDATE api_clients SET "isActive" = false, "revokedAt" = COALESCE("revokedAt", now()),
       "revokeReason" = 'Salinan produksi — dinonaktifkan di staging (#140c)', "lastUsedIp" = NULL
 WHERE "isActive" OR "lastUsedIp" IS NOT NULL;
DELETE FROM api_idempotency;
DELETE FROM api_nonces;
UPDATE audit_logs SET ip = NULL, "userAgent" = NULL WHERE ip IS NOT NULL OR "userAgent" IS NOT NULL;

-- ── 4. Teks bebas: nama dari peta, lalu email/telepon ─────────────────────
CREATE TEMP TABLE sasaran (tbl text, col text, is_json boolean) ON COMMIT DROP;
INSERT INTO sasaran VALUES
  ('audit_logs','summary',false), ('audit_logs','reason',false), ('audit_logs','before',true), ('audit_logs','after',true),
  ('invoices','remark',false), ('invoices','internalNote',false), ('invoices','paymentNote',false), ('invoices','reference',false),
  ('invoices','cancelReason',false), ('invoices','rejectionReason',false), ('invoices','dpReference',false), ('invoices','dpWithholdingRef',false),
  ('invoice_items','description',false), ('invoice_items','programText',false),
  ('payments','note',false), ('payments','reference',false), ('payments','reason',false), ('payments','withholdingRef',false), ('payments','duplicateOverrideReason',false),
  ('cash_entries','description',false), ('cash_entries','reference',false), ('cash_entries','reason',false), ('cash_entries','rejectionReason',false), ('cash_entries','duplicateOverrideReason',false),
  ('cash_transfers','description',false), ('cash_transfers','reference',false), ('cash_transfers','reason',false), ('cash_transfers','duplicateOverrideReason',false),
  ('journal_entries','description',false), ('journal_entries','reference',false), ('journal_entries','reason',false), ('journal_entries','duplicateOverrideReason',false),
  ('journal_lines','memo',false), ('accrual_journals','description',false), ('accrual_journals','reference',false), ('accrual_journals','reason',false),
  ('accrual_journal_lines','memo',false), ('credit_notes','reason',false), ('credit_notes','returnReason',false), ('credit_notes','cancelReason',false),
  ('vendor_bills','description',false), ('vendor_bills','rejectionReason',false), ('vendor_bills','cancelReason',false), ('vendor_bill_lines','description',false),
  ('bank_statement_lines','description',false), ('bank_statement_lines','reference',false), ('bank_statements','note',false),
  ('accounting_periods','note',false), ('accounting_periods','acknowledged',true), ('accounting_periods','reopenReason',false),
  ('accounting_period_accrual_snapshots','note',false), ('accounting_period_accrual_snapshots','acknowledged',true),
  ('payment_account_checks','reason',false), ('payment_account_checks','evidence',true), ('payment_reversal_reviews','reason',false),
  ('payment_test_data_reviews','reason',false), ('payment_test_data_reviews','evidence',true), ('prepaid_schedules','reason',false),
  ('bank_statements','label',false), ('bank_statements','reopenReason',false), ('bank_statements','archiveReason',false),
  ('tax_year_inputs','note',false), ('cash_accounts','notes',false), ('accrual_templates','name',false), ('accrual_templates','description',false),
  ('accrual_openings','statement',true), ('accrual_openings','reason',false), ('accrual_openings','reopenReason',false),
  ('company_settings','signerName',false), ('invoices','companySnapshot',true),
  ('revenue_recognition_plans','reason',false), ('request_tombstones','summary',false), ('notification_outbox','title',false), ('notification_outbox','body',false);
-- Tabel modul integrasi yang belum ada di `main` (PR #7/#15) ikut bila sudah terpasang: isi permintaan memuat nama/email/telepon pembeli (#120).
INSERT INTO sasaran SELECT 'integration_events', 'requestBody', true WHERE to_regclass('public.integration_events') IS NOT NULL
  AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'integration_events' AND column_name = 'requestBody');
-- Hanya kolom yang memang ada (aman terhadap versi skema).
DELETE FROM sasaran s WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = s.tbl AND c.column_name = s.col);

DO $$
DECLARE s record; n bigint; putaran int; total bigint := 0; expr text; cond text;
BEGIN
  FOR s IN SELECT * FROM sasaran ORDER BY tbl, col LOOP
    -- (a) nama dari peta: per baris ganti nama terpanjang yang termuat, ulangi sampai tidak ada lagi.
    IF s.is_json THEN
      expr := format('(replace(t.%1$I::text, p.lama_json, p.baru))::jsonb', s.col);
      cond := format('strpos(t.%1$I::text, p.lama_json) > 0', s.col);
    ELSE
      expr := format('replace(t.%1$I, p.lama, p.baru)', s.col);
      cond := format('strpos(t.%1$I, p.lama) > 0', s.col);
    END IF;
    putaran := 0;
    LOOP
      EXECUTE format('UPDATE %1$I u SET %2$I = x.nilai FROM (
                        SELECT DISTINCT ON (t.ctid) t.ctid AS tid, %3$s AS nilai FROM %1$I t JOIN peta_u p ON %4$s
                         WHERE t.%2$I IS NOT NULL ORDER BY t.ctid, length(p.lama) DESC) x
                      WHERE u.ctid = x.tid', s.tbl, s.col, expr, cond);
      GET DIAGNOSTICS n = ROW_COUNT;
      total := total + n;
      EXIT WHEN n = 0;
      putaran := putaran + 1;
      IF putaran > 60 THEN RAISE EXCEPTION 'Penyamaran %.% tidak konvergen (peta nama bermasalah)', s.tbl, s.col; END IF;
    END LOOP;
    -- (b) email & telepon.
    IF s.is_json THEN
      -- hanya nilai string JSON (angka nominal di JSON tidak pernah disentuh)
      EXECUTE format('UPDATE %1$I SET %2$I = pg_temp.json_teks(%2$I) WHERE %2$I IS NOT NULL AND pg_temp.json_teks(%2$I) IS DISTINCT FROM %2$I', s.tbl, s.col);
    ELSE
      EXECUTE format('UPDATE %1$I SET %2$I = pg_temp.kontak_teks(%2$I) WHERE %2$I IS NOT NULL AND pg_temp.kontak_teks(%2$I) <> %2$I', s.tbl, s.col);
    END IF;
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
  END LOOP;
  RAISE NOTICE '[penyamaran] teks bebas: % pembaruan baris', total;
END $$;

-- Catatan administratif (T17-2): nama orang yang tidak terdaftar sebagai pelanggan/pemasok/staf tidak dapat dikenali otomatis, dan isi
-- kolom-kolom ini tidak dibutuhkan untuk mencocokkan angka → DIGANTI SELURUHNYA (teks tetap; memenuhi CHECK panjang minimal).
SELECT pg_temp.bila_ada(ARRAY['bank_statements'], $q$
UPDATE bank_statements SET
  label = CASE WHEN label IS NULL THEN NULL ELSE 'Rekening koran ' || "periodStart" || ' s.d. ' || "periodEnd" END,
  note = pg_temp.isi(note, '[catatan disamarkan untuk staging]'),
  "reopenReason" = pg_temp.isi("reopenReason", '[alasan disamarkan untuk staging]'),
  "archiveReason" = pg_temp.isi("archiveReason", '[alasan disamarkan untuk staging]')
 WHERE (label, note, "reopenReason", "archiveReason") IS DISTINCT FROM (
  CASE WHEN label IS NULL THEN NULL ELSE 'Rekening koran ' || "periodStart" || ' s.d. ' || "periodEnd" END,
  pg_temp.isi(note, '[catatan disamarkan untuk staging]'), pg_temp.isi("reopenReason", '[alasan disamarkan untuk staging]'),
  pg_temp.isi("archiveReason", '[alasan disamarkan untuk staging]'))
$q$);
UPDATE tax_year_inputs SET note = '[catatan disamarkan untuk staging]' WHERE COALESCE(btrim(note), '') <> '' AND note <> '[catatan disamarkan untuk staging]';
UPDATE cash_accounts SET notes = '[catatan disamarkan untuk staging]' WHERE COALESCE(btrim(notes), '') <> '' AND notes <> '[catatan disamarkan untuk staging]';
SELECT pg_temp.bila_ada(ARRAY['accrual_templates'], $q$
UPDATE accrual_templates SET
  name = CASE kind::text WHEN 'ACCRUED_EXPENSE' THEN 'Beban masih harus dibayar' ELSE 'Pendapatan masih harus diterima' END || ' #' || pg_temp.hx('Templat:' || id::text),
  description = pg_temp.isi(description, '[keterangan disamarkan untuk staging]')
 WHERE name !~ ' #[0-9A-F]{8}$' OR description IS DISTINCT FROM pg_temp.isi(description, '[keterangan disamarkan untuk staging]')
$q$);
-- Saldo awal akrual: `snapshot`/`snapshotHash` TIDAK disentuh (di-hash). `statement` = pernyataan Finance Manager: nilai teks yang memuat spasi
-- (kalimat bebas) diganti; id, tanggal, angka, dan boolean tetap. Alasan buka/kunci diganti seluruhnya.
CREATE FUNCTION pg_temp.json_kalimat(j jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE r jsonb;
BEGIN
  CASE jsonb_typeof(j)
    WHEN 'string' THEN RETURN CASE WHEN j #>> '{}' ~ '\s' AND j #>> '{}' <> '[disamarkan]' THEN to_jsonb('[disamarkan]'::text) ELSE j END;
    WHEN 'array' THEN
      SELECT COALESCE(jsonb_agg(pg_temp.json_kalimat(e) ORDER BY o), '[]'::jsonb) INTO r FROM jsonb_array_elements(j) WITH ORDINALITY AS a(e, o); RETURN r;
    WHEN 'object' THEN
      SELECT COALESCE(jsonb_object_agg(k, pg_temp.json_kalimat(v)), '{}'::jsonb) INTO r FROM jsonb_each(j) AS e(k, v); RETURN r;
    ELSE RETURN j;
  END CASE;
END $f$;
SELECT pg_temp.bila_ada(ARRAY['accrual_openings'], $q$
UPDATE accrual_openings SET
  statement = pg_temp.json_kalimat(statement),
  reason = '[alasan disamarkan untuk staging]',
  "reopenReason" = pg_temp.isi("reopenReason", '[alasan disamarkan untuk staging]')
 WHERE statement IS DISTINCT FROM pg_temp.json_kalimat(statement) OR reason <> '[alasan disamarkan untuk staging]'
    OR "reopenReason" IS DISTINCT FROM pg_temp.isi("reopenReason", '[alasan disamarkan untuk staging]')
$q$);

-- Kata-kata nama pada keterangan mutasi rekening koran.
UPDATE bank_statement_lines SET description = pg_temp.mutasi_bank(description) WHERE description IS DISTINCT FROM pg_temp.mutasi_bank(description);

-- Kunci JSON berisi data pribadi di audit log & isi integrasi (nilai string apa pun pada kunci ini disamarkan).
CREATE FUNCTION pg_temp.json_pribadi(j jsonb, sembunyikan_name boolean) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE k text; v jsonb; r jsonb;
BEGIN
  IF j IS NULL THEN RETURN NULL; END IF;
  IF jsonb_typeof(j) = 'array' THEN
    SELECT COALESCE(jsonb_agg(pg_temp.json_pribadi(e, sembunyikan_name) ORDER BY o), '[]'::jsonb) INTO r FROM jsonb_array_elements(j) WITH ORDINALITY AS a(e, o);
    RETURN r;
  ELSIF jsonb_typeof(j) <> 'object' THEN RETURN j; END IF;
  r := '{}'::jsonb;
  FOR k, v IN SELECT * FROM jsonb_each(j) LOOP
    IF jsonb_typeof(v) = 'string' AND v #>> '{}' <> '' AND (
         k IN ('contactName','phone','email','address','npwp','npwpKey','payee','internalNote','nama','telepon','alamat','instansi','buyerName',
               'buyerEmail','buyerPhone','customerEmail','customerPhone','participantName','participantEmail','participantPhone','nik','vendorNpwp',
               'vendorNpwpSnapshot','customerNpwp')
         OR (sembunyikan_name AND k IN ('name','normalizedName','customerName','customerNameSnapshot','vendorName','vendorNameSnapshot','vendor','fullName')))
       AND v #>> '{}' NOT LIKE '%disamarkan%' AND v #>> '{}' !~ '(Pelanggan|Pemasok|Kontak|Penerima|Pengguna|Penandatangan)-[0-9A-F]{8}$' AND v #>> '{}' NOT LIKE '%@contoh.invalid'
       AND v #>> '{}' !~ '^0800-' THEN
      r := r || jsonb_build_object(k, '[disamarkan]');
    ELSE
      r := r || jsonb_build_object(k, pg_temp.json_pribadi(v, sembunyikan_name));
    END IF;
  END LOOP;
  RETURN r;
END $f$;

UPDATE audit_logs SET
  before = pg_temp.json_pribadi(before, "entityType" IN ('Customer','Vendor','Invoice','VendorBill','CreditNote')),
  after  = pg_temp.json_pribadi(after,  "entityType" IN ('Customer','Vendor','Invoice','VendorBill','CreditNote'))
 WHERE (before IS NOT NULL AND before IS DISTINCT FROM pg_temp.json_pribadi(before, "entityType" IN ('Customer','Vendor','Invoice','VendorBill','CreditNote')))
    OR (after  IS NOT NULL AND after  IS DISTINCT FROM pg_temp.json_pribadi(after,  "entityType" IN ('Customer','Vendor','Invoice','VendorBill','CreditNote')));

DO $$ BEGIN
  IF to_regclass('public.integration_events') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'integration_events' AND column_name = 'requestBody') THEN
    EXECUTE 'UPDATE integration_events SET "requestBody" = pg_temp.json_pribadi("requestBody", true)
              WHERE "requestBody" IS NOT NULL AND "requestBody" IS DISTINCT FROM pg_temp.json_pribadi("requestBody", true)';
  END IF;
END $$;

-- ── 5. Ringkasan ──────────────────────────────────────────────────────────
\echo '[penyamaran] ringkasan setelah penyamaran (harus 0 pada kolom "tersisa"):'
SELECT
  (SELECT count(*) FROM customers) AS pelanggan,
  (SELECT count(*) FROM customers WHERE name !~ 'Pelanggan-[0-9A-F]{8}$') AS "pelanggan tersisa",
  (SELECT count(*) FROM customers WHERE email IS NOT NULL AND email NOT LIKE '%@contoh.invalid') AS "email pelanggan tersisa",
  pg_temp.hitung('vendors', $q$SELECT count(*) FROM vendors WHERE name !~ 'Pemasok-[0-9A-F]{8}$'$q$) AS "pemasok tersisa",
  (SELECT count(*) FROM invoices i JOIN customers c ON c.id = i."customerId" WHERE i."customerNameSnapshot" <> c.name) AS "invoice tersisa",
  (SELECT count(*) FROM users WHERE "passwordHash" <> '!dinonaktifkan-di-staging' AND NOT pg_temp.akun_staging(email)) AS "akun produksi masih bisa login",
  (SELECT count(*) FROM users WHERE NOT pg_temp.akun_staging(email) AND email NOT LIKE '%@contoh.invalid') AS "staf tersisa";

COMMIT;
\echo '[penyamaran] SELESAI (transaksi di-commit). Lanjutkan: npm run db:reconcile dan scripts/staging/verifikasi-penyamaran.sh.'
