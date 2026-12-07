-- ═══════════ Buku akrual WP-06 — jurnal penyesuaian akrual (docs/RENCANA-AKRUAL.md §8 WP-06; R6 di §5.2) ═══════════
-- Migrasi ADITIF: enum baru, tabel baru, trigger baru. Tabel journal_entries/journal_lines dan trigger lamanya TIDAK diubah.
-- Keputusan pimpinan 7 Des 2026:
--   (1) jenis OPENING mengikuti §5.3: disimpan Dr beban / Cr 2-1400 bertanggal S, dibalik otomatis pada S (mesin: Dr 3-2100 / Cr 2-1400 sebagai bagian
--       saldo awal, lalu Dr 2-1400 / Cr beban pada S);
--   (2) baris jurnal hanya boleh memakai AKUN PENYESUAIAN: akun pendapatan/beban (kecuali 4-1900), 1-1310, dan 2-1400;
--   (3) pembalikan manual atas jurnal yang dibalik otomatis hanya boleh sebelum tanggal 1 bulan berikutnya (sebelum pembalik otomatis berlaku).
-- Dua pagar baru pada tabel lama (pola yang sama dengan pagar jurnal manual kas, tanpa mengubah trigger lama):
--   • akun bagan yang sudah dipakai jurnal/templat akrual tidak boleh diubah kode/jenis/seksinya;
--   • akun bagan yang sudah dipakai jurnal akrual tidak boleh dipetakan ke akun kas/bank.

-- CreateEnum
CREATE TYPE "AccrualJournalKind" AS ENUM ('ACCRUED_EXPENSE', 'ACCRUED_REVENUE', 'OPENING', 'OTHER');

-- CreateEnum
CREATE TYPE "AccrualTemplateKind" AS ENUM ('ACCRUED_EXPENSE', 'ACCRUED_REVENUE');

-- CreateTable
CREATE TABLE "accrual_journals" (
    "id" UUID NOT NULL,
    "numberSeq" SERIAL NOT NULL,
    "kind" "AccrualJournalKind" NOT NULL,
    "entryType" "LedgerEntryType" NOT NULL DEFAULT 'ENTRY',
    "reversesId" UUID,
    "journalDate" DATE NOT NULL,
    "autoReverse" BOOLEAN NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "reason" TEXT,
    "templateId" UUID,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestKey" UUID,
    "requestHash" TEXT,
    "duplicateOverrideReason" TEXT,

    CONSTRAINT "accrual_journals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accrual_journal_lines" (
    "id" UUID NOT NULL,
    "journalId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "accountId" UUID NOT NULL,
    "debit" BIGINT NOT NULL DEFAULT 0,
    "credit" BIGINT NOT NULL DEFAULT 0,
    "memo" TEXT,

    CONSTRAINT "accrual_journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accrual_templates" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "AccrualTemplateKind" NOT NULL,
    "accountId" UUID NOT NULL,
    "estimatedAmount" BIGINT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "accrual_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "accrual_journals_numberSeq_key" ON "accrual_journals"("numberSeq");

-- CreateIndex
CREATE UNIQUE INDEX "accrual_journals_reversesId_key" ON "accrual_journals"("reversesId");

-- CreateIndex
CREATE UNIQUE INDEX "accrual_journals_requestKey_key" ON "accrual_journals"("requestKey");

-- CreateIndex
CREATE INDEX "accrual_journals_journalDate_idx" ON "accrual_journals"("journalDate");

-- CreateIndex
CREATE INDEX "accrual_journals_templateId_idx" ON "accrual_journals"("templateId");

-- CreateIndex
CREATE INDEX "accrual_journal_lines_accountId_idx" ON "accrual_journal_lines"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "accrual_journal_lines_journalId_lineNo_key" ON "accrual_journal_lines"("journalId", "lineNo");

-- AddForeignKey
ALTER TABLE "accrual_journals" ADD CONSTRAINT "accrual_journals_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accrual_journals" ADD CONSTRAINT "accrual_journals_reversesId_fkey" FOREIGN KEY ("reversesId") REFERENCES "accrual_journals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accrual_journals" ADD CONSTRAINT "accrual_journals_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "accrual_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accrual_journal_lines" ADD CONSTRAINT "accrual_journal_lines_journalId_fkey" FOREIGN KEY ("journalId") REFERENCES "accrual_journals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accrual_journal_lines" ADD CONSTRAINT "accrual_journal_lines_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "coa_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accrual_templates" ADD CONSTRAINT "accrual_templates_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "coa_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accrual_templates" ADD CONSTRAINT "accrual_templates_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─────────────────────────── Bentuk baris & kepala ───────────────────────────
ALTER TABLE "accrual_journal_lines"
  ADD CONSTRAINT "accrual_journal_lines_nonneg" CHECK ("debit" >= 0 AND "credit" >= 0),
  ADD CONSTRAINT "accrual_journal_lines_one_side" CHECK (("debit" > 0) <> ("credit" > 0)),
  ADD CONSTRAINT "accrual_journal_lines_lineno_pos" CHECK ("lineNo" >= 1);

ALTER TABLE "accrual_journals"
  ADD CONSTRAINT "accrual_journals_desc_nonblank" CHECK (length(btrim("description")) > 0),
  ADD CONSTRAINT "accrual_journals_shape" CHECK (
    ("entryType" = 'ENTRY' AND "reversesId" IS NULL AND "reason" IS NULL)
    OR ("entryType" = 'REVERSAL' AND "reversesId" IS NOT NULL AND "reason" IS NOT NULL AND length(btrim("reason")) >= 5
        AND "autoReverse" = false AND "templateId" IS NULL)
  ),
  ADD CONSTRAINT "accrual_journals_opening_autoreverse" CHECK ("kind" <> 'OPENING' OR "entryType" <> 'ENTRY' OR "autoReverse" = true),
  ADD CONSTRAINT "accrual_journals_request_shape" CHECK (
    ("requestKey" IS NULL) = ("requestHash" IS NULL)
    AND ("duplicateOverrideReason" IS NULL OR length(btrim("duplicateOverrideReason")) >= 5)
    AND ("requestKey" IS NULL OR "entryType" = 'ENTRY')
  );

ALTER TABLE "accrual_templates"
  ADD CONSTRAINT "accrual_templates_name_nonblank" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "accrual_templates_amount_pos" CHECK ("estimatedAmount" > 0),
  ADD CONSTRAINT "accrual_templates_version_pos" CHECK ("version" >= 1);
CREATE UNIQUE INDEX "accrual_templates_name_ci_key" ON "accrual_templates" (lower(btrim("name")));

-- ─────────────────────────── Templat ───────────────────────────
-- Akun templat: beban (ACCRUED_EXPENSE) atau pendapatan selain 4-1900 (ACCRUED_REVENUE), aktif saat dipilih. Jenis & pembuat tidak dapat diubah; tidak dihapus.
CREATE FUNCTION trg_accrual_templates_check() RETURNS trigger AS $$
DECLARE acct RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Templat jurnal akrual tidak boleh dihapus (nonaktifkan saja)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."kind" <> OLD."kind" OR NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt") THEN
    RAISE EXCEPTION 'Jenis dan pembuat templat jurnal akrual tidak dapat diubah' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' OR NEW."accountId" <> OLD."accountId" THEN
    SELECT "code", "type", "isActive" INTO acct FROM "coa_accounts" WHERE "id" = NEW."accountId";
    IF NOT acct."isActive" THEN RAISE EXCEPTION 'Akun templat tidak aktif' USING ERRCODE = 'check_violation'; END IF;
    IF NEW."kind" = 'ACCRUED_EXPENSE' AND acct."type" <> 'BEBAN' THEN
      RAISE EXCEPTION 'Templat beban akrual harus memakai akun beban (akun % bukan beban)', acct."code" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."kind" = 'ACCRUED_REVENUE' AND (acct."type" <> 'PENDAPATAN' OR acct."code" = '4-1900') THEN
      RAISE EXCEPTION 'Templat pendapatan akrual harus memakai akun pendapatan selain 4-1900 (akun %)', acct."code" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accrual_templates_check" BEFORE INSERT OR UPDATE OR DELETE ON "accrual_templates"
  FOR EACH ROW EXECUTE FUNCTION trg_accrual_templates_check();

-- ─────────────────────────── Kepala jurnal ───────────────────────────
-- Buku akrual harus aktif (S terisi). ENTRY: OPENING tepat pada S (dibalik otomatis); jenis lain ≥ S; templat (bila ada) sejenis.
-- REVERSAL: merujuk ENTRY yang ada (sekali saja — indeks unik), jenis sama; OPENING dibalik pada S; lainnya ≥ tanggal asal, dan bila asal dibalik
-- otomatis: sebelum tanggal 1 bulan berikutnya (setelah itu pembalik otomatis sudah menetralkannya — keputusan 7 Des 2026).
CREATE FUNCTION trg_accrual_journals_check() RETURNS trigger AS $$
DECLARE s date; orig RECORD; tkind text;
BEGIN
  SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
  IF s IS NULL THEN
    RAISE EXCEPTION 'Buku akrual belum diaktifkan: jurnal penyesuaian akrual belum dapat dicatat' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."entryType" = 'ENTRY' THEN
    IF NEW."kind" = 'OPENING' THEN
      IF NEW."journalDate" <> s THEN
        RAISE EXCEPTION 'Jurnal akrual pembuka harus bertanggal tepat pada tanggal mulai buku akrual (%)', s USING ERRCODE = 'check_violation';
      END IF;
    ELSIF NEW."journalDate" < s THEN
      RAISE EXCEPTION 'Tanggal jurnal akrual (%) mendahului tanggal mulai buku akrual (%)', NEW."journalDate", s USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."templateId" IS NOT NULL THEN
      SELECT "kind"::text INTO tkind FROM "accrual_templates" WHERE "id" = NEW."templateId";
      IF tkind IS DISTINCT FROM NEW."kind"::text THEN
        RAISE EXCEPTION 'Templat tidak sejenis dengan jurnal akrual' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSE
    SELECT "entryType", "kind", "journalDate", "autoReverse" INTO orig FROM "accrual_journals" WHERE "id" = NEW."reversesId";
    IF NOT FOUND OR orig."entryType" <> 'ENTRY' THEN
      RAISE EXCEPTION 'Pembalikan harus merujuk jurnal akrual ENTRY yang ada' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."kind" <> orig."kind" THEN
      RAISE EXCEPTION 'Jenis jurnal pembalik harus sama dengan jurnal asal' USING ERRCODE = 'check_violation';
    END IF;
    IF orig."kind" = 'OPENING' THEN
      IF NEW."journalDate" <> s THEN
        RAISE EXCEPTION 'Pembalikan jurnal akrual pembuka harus bertanggal tanggal mulai buku akrual (%)', s USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      IF NEW."journalDate" < orig."journalDate" THEN
        RAISE EXCEPTION 'Pembalikan (%) tidak boleh mendahului jurnal asal (%)', NEW."journalDate", orig."journalDate" USING ERRCODE = 'check_violation';
      END IF;
      IF orig."autoReverse" AND NEW."journalDate" >= (date_trunc('month', orig."journalDate") + interval '1 month')::date THEN
        RAISE EXCEPTION 'Jurnal akrual ini sudah dibalik otomatis pada %: pembalikan manual tidak diperlukan', (date_trunc('month', orig."journalDate") + interval '1 month')::date
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accrual_journals_check" BEFORE INSERT ON "accrual_journals"
  FOR EACH ROW EXECUTE FUNCTION trg_accrual_journals_check();
CREATE TRIGGER "accrual_journals_books_lock" BEFORE INSERT ON "accrual_journals"
  FOR EACH ROW EXECUTE FUNCTION trg_books_lock_check('journalDate');
CREATE TRIGGER "accrual_journals_append_only" BEFORE UPDATE OR DELETE ON "accrual_journals"
  FOR EACH ROW EXECUTE FUNCTION trg_forbid_update_delete();
CREATE TRIGGER "accrual_journal_lines_append_only" BEFORE UPDATE OR DELETE ON "accrual_journal_lines"
  FOR EACH ROW EXECUTE FUNCTION trg_forbid_update_delete();

-- ─────────────────────────── Baris jurnal ───────────────────────────
-- Akun kas/bank SELALU ditolak (kunci bersama pemetaan kas, sama dengan jurnal manual kas). Baris ENTRY: akun aktif dan AKUN PENYESUAIAN saja
-- (pendapatan/beban selain 4-1900, 1-1310, 2-1400); OPENING: debit hanya akun beban, kredit hanya 2-1400. Baris REVERSAL dicek sebagai cermin saat COMMIT.
CREATE FUNCTION trg_accrual_journal_lines_check() RETURNS trigger AS $$
DECLARE acct RECORD; hdr RECORD;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('coa_cash_mapping'));
  SELECT "code", "type", "isActive" INTO acct FROM "coa_accounts" WHERE "id" = NEW."accountId";
  SELECT "kind", "entryType" INTO hdr FROM "accrual_journals" WHERE "id" = NEW."journalId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Jurnal akrual tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF EXISTS (SELECT 1 FROM "cash_accounts" WHERE "coaAccountId" = NEW."accountId") THEN
    RAISE EXCEPTION 'Akun kas/bank tidak boleh dipakai pada jurnal penyesuaian akrual (saldo kas hanya bergerak lewat modul kas)' USING ERRCODE = 'check_violation';
  END IF;
  IF hdr."entryType" = 'ENTRY' THEN
    IF NOT acct."isActive" THEN RAISE EXCEPTION 'Akun jurnal akrual tidak aktif' USING ERRCODE = 'check_violation'; END IF;
    IF NOT ((acct."type" IN ('PENDAPATAN', 'BEBAN') AND acct."code" <> '4-1900') OR acct."code" IN ('1-1310', '2-1400')) THEN
      RAISE EXCEPTION 'Akun % tidak boleh dipakai pada jurnal penyesuaian akrual (hanya akun pendapatan/beban, 1-1310, 2-1400)', acct."code" USING ERRCODE = 'check_violation';
    END IF;
    IF hdr."kind" = 'OPENING' AND NOT ((NEW."debit" > 0 AND acct."type" = 'BEBAN') OR (NEW."credit" > 0 AND acct."code" = '2-1400')) THEN
      RAISE EXCEPTION 'Jurnal akrual pembuka hanya boleh: debit akun beban, kredit 2-1400 (akun %)', acct."code" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accrual_journal_lines_check" BEFORE INSERT ON "accrual_journal_lines"
  FOR EACH ROW EXECUTE FUNCTION trg_accrual_journal_lines_check();

-- Saat COMMIT: ≥ 2 baris, Σ debit = Σ kredit; ACCRUED_EXPENSE wajib memuat kredit 2-1400, ACCRUED_REVENUE wajib memuat debit 1-1310, OPENING wajib
-- memuat kredit 2-1400; pembalik harus PERSIS kebalikan jurnal asal (per akun).
CREATE FUNCTION trg_accrual_journal_balanced() RETURNS trigger AS $$
DECLARE d numeric; c numeric; n int; hdr RECORD;
BEGIN
  SELECT COALESCE(SUM("debit"), 0), COALESCE(SUM("credit"), 0), COUNT(*) INTO d, c, n FROM "accrual_journal_lines" WHERE "journalId" = NEW."journalId";
  IF n < 2 THEN
    RAISE EXCEPTION 'Jurnal akrual harus memiliki minimal dua baris' USING ERRCODE = 'check_violation';
  END IF;
  IF d <> c THEN
    RAISE EXCEPTION 'Jurnal akrual tidak seimbang: debit % ≠ kredit %', d, c USING ERRCODE = 'check_violation';
  END IF;
  SELECT "kind", "entryType", "reversesId" INTO hdr FROM "accrual_journals" WHERE "id" = NEW."journalId";
  IF hdr."entryType" = 'REVERSAL' THEN
    IF EXISTS (
      SELECT 1
        FROM (SELECT "accountId", SUM("debit") AS d, SUM("credit") AS c FROM "accrual_journal_lines" WHERE "journalId" = NEW."journalId" GROUP BY "accountId") r
        FULL JOIN (SELECT "accountId", SUM("debit") AS d, SUM("credit") AS c FROM "accrual_journal_lines" WHERE "journalId" = hdr."reversesId" GROUP BY "accountId") o
          ON r."accountId" = o."accountId"
       WHERE COALESCE(r.d, 0) <> COALESCE(o.c, 0) OR COALESCE(r.c, 0) <> COALESCE(o.d, 0)
    ) THEN
      RAISE EXCEPTION 'Jurnal akrual pembalik harus persis kebalikan jurnal asal (debit ↔ kredit per akun)' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF hdr."kind" IN ('ACCRUED_EXPENSE', 'OPENING') AND NOT EXISTS (
    SELECT 1 FROM "accrual_journal_lines" l JOIN "coa_accounts" a ON a."id" = l."accountId"
     WHERE l."journalId" = NEW."journalId" AND a."code" = '2-1400' AND l."credit" > 0
  ) THEN
    RAISE EXCEPTION 'Jurnal beban masih harus dibayar wajib memuat kredit 2-1400' USING ERRCODE = 'check_violation';
  ELSIF hdr."kind" = 'ACCRUED_REVENUE' AND NOT EXISTS (
    SELECT 1 FROM "accrual_journal_lines" l JOIN "coa_accounts" a ON a."id" = l."accountId"
     WHERE l."journalId" = NEW."journalId" AND a."code" = '1-1310' AND l."debit" > 0
  ) THEN
    RAISE EXCEPTION 'Jurnal pendapatan masih harus diterima wajib memuat debit 1-1310' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "accrual_journal_lines_balanced" AFTER INSERT ON "accrual_journal_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_accrual_journal_balanced();

CREATE FUNCTION trg_accrual_journal_has_lines() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "accrual_journal_lines" WHERE "journalId" = NEW."id") THEN
    RAISE EXCEPTION 'Jurnal akrual harus memiliki baris' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "accrual_journals_has_lines" AFTER INSERT ON "accrual_journals"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_accrual_journal_has_lines();

-- ─────────────────────────── Pagar baru pada tabel lama (trigger BARU; trigger lama tidak diubah) ───────────────────────────
-- Akun yang sudah dipakai jurnal/templat akrual: kode, jenis, dan seksi dibekukan (aturan akun penyesuaian berlaku surut bila tidak).
-- Nama berawalan "zz": berjalan SETELAH coa_guard (yang sudah memegang kunci eksklusif pemetaan kas saat kode/jenis berubah).
CREATE FUNCTION trg_coa_accrual_journal_freeze() RETURNS trigger AS $$
BEGIN
  IF (NEW."code" <> OLD."code" OR NEW."type" <> OLD."type" OR NEW."section" <> OLD."section")
     AND (EXISTS (SELECT 1 FROM "accrual_journal_lines" WHERE "accountId" = OLD."id") OR EXISTS (SELECT 1 FROM "accrual_templates" WHERE "accountId" = OLD."id")) THEN
    RAISE EXCEPTION 'Akun % sudah dipakai jurnal/templat penyesuaian akrual: kode/jenis tidak boleh diubah', OLD."code" USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "coa_zz_accrual_journal_freeze" BEFORE UPDATE ON "coa_accounts"
  FOR EACH ROW EXECUTE FUNCTION trg_coa_accrual_journal_freeze();

-- Akun bagan yang sudah dipakai jurnal akrual tidak dapat dipetakan ke kas/bank (identitas I-1: saldo kas hanya dari modul kas).
-- cash_accounts_guard (berjalan lebih dulu) memegang kunci EKSKLUSIF pemetaan kas; baris jurnal akrual memegang kunci BERSAMA.
CREATE FUNCTION trg_cash_accounts_accrual_journal() RETURNS trigger AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW."coaAccountId" <> OLD."coaAccountId")
     AND EXISTS (SELECT 1 FROM "accrual_journal_lines" WHERE "accountId" = NEW."coaAccountId") THEN
    RAISE EXCEPTION 'Akun bagan akun ini sudah dipakai jurnal penyesuaian akrual dan tidak dapat dipetakan ke akun kas/bank' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "cash_accounts_zz_accrual_journal" BEFORE INSERT OR UPDATE ON "cash_accounts"
  FOR EACH ROW EXECUTE FUNCTION trg_cash_accounts_accrual_journal();
