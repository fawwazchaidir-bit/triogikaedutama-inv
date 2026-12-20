-- ═══════════ Buku akrual — fondasi (docs/RENCANA-AKRUAL.md WP-01; keputusan #68–#75) ═══════════
-- Migrasi ADITIF: kolom baru (nullable), akun bagan baru, dan pengetatan trigger lama untuk INSERT baru saja.
-- Buku kas tidak bergeser: tidak ada data lama yang diubah selain mengisi kolom baru.

-- 1. Tanggal mulai buku akrual (K-1). Kosong = buku akrual belum aktif. Dikunci trigger setelah saldo awal akrual dikunci (WP-09).
ALTER TABLE "company_settings" ADD COLUMN "accrualStartDate" DATE;
UPDATE "company_settings" SET "accrualStartDate" = DATE '2027-01-01' WHERE "accrualStartDate" IS NULL;

-- 2. Akun bagan khusus buku akrual (§4): akun sistem, tidak dapat dipilih pada entri kas. Idempoten.
INSERT INTO "coa_accounts" ("id", "code", "name", "type", "section", "manualEntry", "isSystem", "isActive", "updatedAt") VALUES
  (gen_random_uuid(), '1-1310', 'Pendapatan Masih Harus Diterima', 'ASET', 'OPERASI', false, true, true, now()),
  (gen_random_uuid(), '1-1500', 'Beban Dibayar di Muka', 'ASET', 'OPERASI', false, true, true, now()),
  (gen_random_uuid(), '2-1300', 'Pendapatan Diterima di Muka', 'KEWAJIBAN', 'OPERASI', false, true, true, now()),
  (gen_random_uuid(), '2-1310', 'Uang Muka Pelanggan', 'KEWAJIBAN', 'OPERASI', false, true, true, now()),
  (gen_random_uuid(), '2-1400', 'Beban Masih Harus Dibayar', 'KEWAJIBAN', 'OPERASI', false, true, true, now()),
  (gen_random_uuid(), '4-1900', 'Pengurang Pendapatan (Nota Kredit & Pembatalan)', 'PENDAPATAN', 'OPERASI', false, true, true, now())
ON CONFLICT ("code") DO NOTHING;

-- Bila kode di atas SUDAH dipakai akun buatan Administrator (ON CONFLICT melewatinya), buku akrual akan salah membaca akun itu.
-- Gagalkan migrasi dengan pesan jelas — keputusan pemetaan ulang ada di tangan Finance Manager/akuntan, bukan migrasi.
DO $$
DECLARE bad text;
BEGIN
  SELECT string_agg(c."code" || ' (' || c."name" || ')', ', ') INTO bad
    FROM "coa_accounts" c
    JOIN (VALUES ('1-1310', 'ASET'), ('1-1500', 'ASET'), ('2-1300', 'KEWAJIBAN'), ('2-1310', 'KEWAJIBAN'), ('2-1400', 'KEWAJIBAN'), ('4-1900', 'PENDAPATAN')) v(code, type)
      ON v.code = c."code"
   WHERE NOT c."isSystem" OR c."manualEntry" OR c."type"::text <> v.type;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Kode akun buku akrual sudah dipakai akun lain: %. Ubah kode akun tersebut (atau hubungi pengembang) sebelum menjalankan migrasi ini.', bad;
  END IF;
END $$;

-- 3. Pengetatan jurnal manual kas (§4): definisi lama (20261026103000_journal_hardening) dipertahankan utuh, ditambah:
--    a. akun khusus akrual SELALU ditolak;
--    b. 1-1300 Piutang Usaha & 2-1100 Utang Usaha ditolak pada jurnal bertanggal ≥ accrualStartDate (dikelola sub-buku invoice/tagihan).
--    Hanya INSERT jurnal ENTRY baru yang diperiksa: jurnal lama dan pembaliknya tidak terpengaruh (pola yang sama dengan akun cadangan).
CREATE OR REPLACE FUNCTION trg_journal_lines_check() RETURNS trigger AS $$
DECLARE acct RECORD; hdr RECORD; accrual_start date;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('coa_cash_mapping'));
  SELECT "code", "type", "isActive" INTO acct FROM "coa_accounts" WHERE "id" = NEW."accountId";
  SELECT "kind", "entryType", "journalDate" INTO hdr FROM "journal_entries" WHERE "id" = NEW."journalId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Jurnal tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF EXISTS (SELECT 1 FROM "cash_accounts" WHERE "coaAccountId" = NEW."accountId") THEN
    RAISE EXCEPTION 'Akun kas/bank tidak boleh dijurnal manual: gunakan modul kas (saldo kas diturunkan dari modul kas)' USING ERRCODE = 'check_violation';
  END IF;
  IF hdr."entryType" = 'ENTRY' THEN
    IF NOT acct."isActive" THEN RAISE EXCEPTION 'Akun jurnal tidak aktif' USING ERRCODE = 'check_violation'; END IF;
    IF acct."code" IN ('4-1100', '1-1450', '3-2200') THEN
      RAISE EXCEPTION 'Akun % dicadangkan (dicatat/dihitung otomatis) dan tidak boleh dijurnal manual', acct."code" USING ERRCODE = 'check_violation';
    END IF;
    IF acct."code" IN ('1-1310', '1-1500', '2-1300', '2-1310', '2-1400', '4-1900') THEN
      RAISE EXCEPTION 'Akun % khusus buku akrual (dikelola otomatis oleh sub-bukunya) dan tidak boleh dijurnal manual di buku kas', acct."code" USING ERRCODE = 'check_violation';
    END IF;
    IF acct."code" IN ('1-1300', '2-1100') THEN
      SELECT "accrualStartDate" INTO accrual_start FROM "company_settings" WHERE "id" = 1;
      IF accrual_start IS NOT NULL AND hdr."journalDate" >= accrual_start THEN
        RAISE EXCEPTION 'Akun % dikelola otomatis oleh sub-buku mulai % dan tidak boleh dijurnal manual', acct."code", accrual_start USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    IF hdr."kind" = 'OPENING' AND acct."type" IN ('PENDAPATAN', 'BEBAN') THEN
      RAISE EXCEPTION 'Jurnal saldo awal hanya boleh memuat akun neraca (aset, liabilitas, ekuitas)' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 4. Akun lawan entri kas tidak boleh akun khusus akrual (selain penanda manualEntry, yang dapat diubah lewat SQL langsung).
--    Hanya INSERT (isi entri kas tidak dapat diubah setelah dicatat — trg_cash_entries_guard).
CREATE FUNCTION trg_cash_entries_counter_accrual() RETURNS trigger AS $$
DECLARE c text;
BEGIN
  SELECT "code" INTO c FROM "coa_accounts" WHERE "id" = NEW."counterAccountId";
  IF c IN ('1-1310', '1-1500', '2-1300', '2-1310', '2-1400', '4-1900') THEN
    RAISE EXCEPTION 'Akun % khusus buku akrual dan tidak dapat dipakai sebagai akun lawan entri kas', c USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "cash_entries_zz_counter_accrual" BEFORE INSERT ON "cash_entries"
  FOR EACH ROW EXECUTE FUNCTION trg_cash_entries_counter_accrual();
