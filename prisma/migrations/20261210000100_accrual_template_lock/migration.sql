-- WP-06 (perbaikan): trigger templat jurnal akrual mengambil kunci bersama coa_cash_mapping sebelum membaca jenis akun,
-- menutup balapan dengan perubahan jenis akun bersamaan. Hanya mengganti fungsi pada tabel baru WP-06; tabel & trigger lama tidak diubah.
CREATE OR REPLACE FUNCTION trg_accrual_templates_check() RETURNS trigger AS $$
DECLARE acct RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Templat jurnal akrual tidak boleh dihapus (nonaktifkan saja)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."kind" <> OLD."kind" OR NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt") THEN
    RAISE EXCEPTION 'Jenis dan pembuat templat jurnal akrual tidak dapat diubah' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' OR NEW."accountId" <> OLD."accountId" THEN
    -- Kunci bersama yang sama dengan baris jurnal: perubahan kode/jenis/seksi akun (trg_coa_guard, kunci eksklusif)
    -- menunggu atau ditunggu, sehingga pembekuan coa_zz_accrual_journal_freeze melihat templat ini.
    PERFORM pg_advisory_xact_lock_shared(hashtext('coa_cash_mapping'));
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
