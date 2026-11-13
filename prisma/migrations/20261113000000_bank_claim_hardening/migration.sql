-- Rekonsiliasi: pengaman tingkat database untuk entri dari mutasi bank + arsip draft rekening koran.
-- AMAN untuk data lama: hanya menambah nilai enum, kolom nullable, dan trigger; tidak menyentuh baris yang ada.

-- 1) Arsip draft rekening koran (pengganti "hapus" bila sudah ada entri kas yang terikat ke barisnya)
ALTER TYPE "BankStatementStatus" ADD VALUE 'ARCHIVED';
ALTER TABLE "bank_statements" ADD COLUMN "archivedAt" TIMESTAMP(3), ADD COLUMN "archivedById" UUID, ADD COLUMN "archiveReason" TEXT;
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_archivedById_fkey" FOREIGN KEY ("archivedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Aturan nilai: ARCHIVED tidak pernah difinalisasi dan wajib punya jejak arsip. Dibandingkan sebagai teks karena nilai enum yang baru
-- ditambahkan tidak boleh dipakai dalam transaksi yang sama. Data lama (DRAFT/FINALIZED) tetap memenuhi aturan ini.
ALTER TABLE "bank_statements" DROP CONSTRAINT "bank_statements_values";
ALTER TABLE "bank_statements" ADD CONSTRAINT "bank_statements_values" CHECK (
  "periodEnd" >= "periodStart"
  AND abs("openingBalance") <= 1000000000000000 AND abs("closingBalance") <= 1000000000000000
  AND (
    ("status"::text = 'FINALIZED' AND "finalizedAt" IS NOT NULL AND "finalizedById" IS NOT NULL AND "archivedAt" IS NULL)
    OR ("status"::text = 'DRAFT' AND "finalizedAt" IS NULL AND "finalizedById" IS NULL AND "archivedAt" IS NULL)
    OR ("status"::text = 'ARCHIVED' AND "finalizedAt" IS NULL AND "finalizedById" IS NULL AND "archivedAt" IS NOT NULL AND "archivedById" IS NOT NULL
        AND "archiveReason" IS NOT NULL AND length(btrim("archiveReason")) >= 5)
  )
);

-- 2) Satu baris mutasi hanya boleh punya SATU entri kas AKTIF: menunggu persetujuan, atau berlaku dan BELUM dibalik.
--    Entri asli yang sudah dibalik tetap berstatus APPROVED (riwayat) namun tidak lagi menghitung. Kunci penasihat per baris
--    menserialkan penyisipan bersamaan; pemeriksaan membaca baris lain (hal yang tidak dapat dilakukan indeks parsial).
CREATE FUNCTION trg_cash_entries_claim_unique() RETURNS trigger AS $$
BEGIN
  IF NEW."bankLineId" IS NULL OR NEW."entryType" <> 'ENTRY' OR NEW."status" = 'REJECTED' THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bank-line-claim:' || NEW."bankLineId"::text, 0));
  IF EXISTS (
    SELECT 1 FROM "cash_entries" e
     WHERE e."bankLineId" = NEW."bankLineId" AND e."entryType" = 'ENTRY'
       AND (e."status" = 'PENDING' OR (e."status" = 'APPROVED' AND NOT EXISTS (SELECT 1 FROM "cash_entries" r WHERE r."reversesEntryId" = e."id")))
  ) THEN
    RAISE EXCEPTION 'Baris mutasi ini sudah punya entri kas yang aktif (menunggu persetujuan, atau berlaku dan belum dibalik)' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "cash_entries_zz_claim_unique" BEFORE INSERT ON "cash_entries" FOR EACH ROW EXECUTE FUNCTION trg_cash_entries_claim_unique();

-- 3) Entri yang dibuat dari baris mutasi hanya boleh dicocokkan ke baris ASALNYA — kecuali rekening koran asalnya sudah DIARSIPKAN
--    (impor ulang) atau barisnya sudah tidak ada.
CREATE FUNCTION trg_bank_matches_origin() RETURNS trigger AS $$
DECLARE e RECORD;
BEGIN
  IF NEW."sourceType" <> 'CASH_ENTRY' THEN RETURN NEW; END IF;
  SELECT "bankLineId" INTO e FROM "cash_entries" WHERE "id" = NEW."sourceId";
  IF NOT FOUND OR e."bankLineId" IS NULL OR e."bankLineId" = NEW."lineId" THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM "bank_statement_lines" l JOIN "bank_statements" s ON s."id" = l."statementId" WHERE l."id" = e."bankLineId" AND s."status" <> 'ARCHIVED') THEN
    RAISE EXCEPTION 'Entri kas ini dibuat dari baris mutasi lain dan hanya dapat dicocokkan ke baris asalnya' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "bank_matches_zz_origin" BEFORE INSERT ON "bank_matches" FOR EACH ROW EXECUTE FUNCTION trg_bank_matches_origin();

-- 4) Rekening koran baru: periode yang bertabrakan/bersambung mengabaikan yang DIARSIPKAN (agar dapat diimpor ulang).
CREATE OR REPLACE FUNCTION trg_bank_statements_insert() RETURNS trigger AS $$
DECLARE acct RECORD; prev RECORD;
BEGIN
  SELECT "openingDate", "isActive" INTO acct FROM "cash_accounts" WHERE "id" = NEW."cashAccountId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Akun kas/bank tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF NEW."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Rekening koran baru harus berstatus DRAFT' USING ERRCODE = 'check_violation'; END IF;
  IF NEW."periodStart" < acct."openingDate" THEN
    RAISE EXCEPTION 'Periode (%) mendahului tanggal saldo awal akun (%)', NEW."periodStart", acct."openingDate" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."periodEnd" > CURRENT_DATE + 1 THEN RAISE EXCEPTION 'Periode rekening koran tidak boleh di masa depan' USING ERRCODE = 'check_violation'; END IF;
  IF EXISTS (SELECT 1 FROM "bank_statements" WHERE "cashAccountId" = NEW."cashAccountId" AND "status" <> 'ARCHIVED' AND "periodStart" <= NEW."periodEnd" AND "periodEnd" >= NEW."periodStart") THEN
    RAISE EXCEPTION 'Periode tumpang tindih dengan rekening koran lain pada akun ini' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "closingBalance" INTO prev FROM "bank_statements" WHERE "cashAccountId" = NEW."cashAccountId" AND "status" <> 'ARCHIVED' AND "periodEnd" = NEW."periodStart" - 1;
  IF FOUND AND prev."closingBalance" <> NEW."openingBalance" THEN
    RAISE EXCEPTION 'Saldo awal (%) harus sama dengan saldo akhir rekening koran sebelumnya (%)', NEW."openingBalance", prev."closingBalance" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 5) Pengaman rekening koran: ARCHIVED bersifat final; DRAFT -> ARCHIVED hanya bila alasan terisi, pencocokan sudah dilepas, dan tidak ada
--    pengajuan menunggu; DELETE diblokir bila ada entri kas (menunggu / berlaku) yang terikat ke barisnya.
CREATE OR REPLACE FUNCTION trg_bank_statements_guard() RETURNS trigger AS $$
DECLARE sum_lines numeric; bad_lines int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Rekening koran yang sudah difinalisasi atau diarsipkan tidak dapat dihapus' USING ERRCODE = 'restrict_violation'; END IF;
    IF EXISTS (SELECT 1 FROM "cash_entries" e JOIN "bank_statement_lines" l ON l."id" = e."bankLineId" WHERE l."statementId" = OLD."id" AND e."entryType" = 'ENTRY' AND e."status" IN ('PENDING', 'APPROVED')) THEN
      RAISE EXCEPTION 'Masih ada entri kas (menunggu persetujuan atau berlaku) yang terikat ke baris rekening koran ini: draft tidak dapat dihapus (arsipkan)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."cashAccountId" <> OLD."cashAccountId" OR NEW."periodStart" <> OLD."periodStart" OR NEW."periodEnd" <> OLD."periodEnd"
     OR NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Akun dan periode rekening koran tidak dapat diubah' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" = 'ARCHIVED' THEN RAISE EXCEPTION 'Rekening koran yang diarsipkan tidak dapat diubah' USING ERRCODE = 'restrict_violation'; END IF;
  IF OLD."status" = 'FINALIZED' THEN
    -- Satu-satunya perubahan yang diizinkan: dibuka kembali (alasan wajib), hanya bila belum ada rekening koran berikutnya yang difinalisasi.
    IF NEW."status" = 'DRAFT' AND NEW."reopenReason" IS NOT NULL AND length(btrim(NEW."reopenReason")) >= 5
       AND NEW."openingBalance" = OLD."openingBalance" AND NEW."closingBalance" = OLD."closingBalance"
       AND NEW."label" IS NOT DISTINCT FROM OLD."label" AND NEW."note" IS NOT DISTINCT FROM OLD."note" THEN
      IF EXISTS (SELECT 1 FROM "bank_statements" WHERE "cashAccountId" = OLD."cashAccountId" AND "status" = 'FINALIZED' AND "periodStart" > OLD."periodEnd") THEN
        RAISE EXCEPTION 'Sudah ada rekening koran berikutnya yang difinalisasi: buka kembali yang terakhir lebih dulu' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Rekening koran yang sudah difinalisasi tidak dapat diubah' USING ERRCODE = 'restrict_violation';
  END IF;
  -- DRAFT
  IF NEW."status" = 'ARCHIVED' THEN
    IF NEW."archiveReason" IS NULL OR length(btrim(NEW."archiveReason")) < 5 OR NEW."archivedAt" IS NULL OR NEW."archivedById" IS NULL THEN
      RAISE EXCEPTION 'Mengarsipkan rekening koran wajib disertai alasan (min. 5 karakter), waktu, dan pelaku' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."openingBalance" <> OLD."openingBalance" OR NEW."closingBalance" <> OLD."closingBalance" OR NEW."label" IS DISTINCT FROM OLD."label" OR NEW."note" IS DISTINCT FROM OLD."note" THEN
      RAISE EXCEPTION 'Pengarsipan tidak boleh sekaligus mengubah isi rekening koran' USING ERRCODE = 'restrict_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "bank_matches" WHERE "statementId" = OLD."id") THEN
      RAISE EXCEPTION 'Lepaskan semua pencocokan sebelum mengarsipkan rekening koran' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "cash_entries" e JOIN "bank_statement_lines" l ON l."id" = e."bankLineId" WHERE l."statementId" = OLD."id" AND e."entryType" = 'ENTRY' AND e."status" = 'PENDING') THEN
      RAISE EXCEPTION 'Masih ada pengajuan yang menunggu persetujuan: selesaikan lebih dulu' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."status" = 'FINALIZED' THEN
    IF NEW."openingBalance" <> OLD."openingBalance" OR NEW."closingBalance" <> OLD."closingBalance" OR NEW."label" IS DISTINCT FROM OLD."label" OR NEW."note" IS DISTINCT FROM OLD."note" THEN
      RAISE EXCEPTION 'Finalisasi tidak boleh sekaligus mengubah isi rekening koran' USING ERRCODE = 'restrict_violation';
    END IF;
    SELECT COALESCE(SUM("amount"), 0) INTO sum_lines FROM "bank_statement_lines" WHERE "statementId" = OLD."id";
    IF sum_lines <> NEW."closingBalance" - NEW."openingBalance" THEN
      RAISE EXCEPTION 'Mutasi (%) tidak sama dengan selisih saldo akhir − saldo awal (%)', sum_lines, NEW."closingBalance" - NEW."openingBalance" USING ERRCODE = 'check_violation';
    END IF;
    SELECT COUNT(*) INTO bad_lines FROM "bank_statement_lines" l
     WHERE l."statementId" = OLD."id" AND l."amount" <> COALESCE((SELECT SUM(m."amount") FROM "bank_matches" m WHERE m."lineId" = l."id"), 0);
    IF bad_lines > 0 THEN
      RAISE EXCEPTION '% baris mutasi belum dicocokkan penuh dengan transaksi buku', bad_lines USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "cash_entries" e JOIN "bank_statement_lines" l ON l."id" = e."bankLineId" WHERE l."statementId" = OLD."id" AND e."entryType" = 'ENTRY' AND e."status" = 'PENDING') THEN
      RAISE EXCEPTION 'Masih ada pengajuan dari mutasi yang menunggu persetujuan: selesaikan sebelum finalisasi' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
