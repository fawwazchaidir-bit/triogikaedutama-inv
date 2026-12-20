-- WP-10 (cek ulang adversarial): migrasi ADITIF — trigger baru pada `invoices` dan penggantian fungsi trigger WP-10; tabel `accounting_periods` tidak diubah.
-- 1. Pembatalan invoice terbit dibukukan buku akrual (R5) pada max(tanggal batal WIB, tanggal invoice). Jalur ini tidak dijaga kunci buku kas, sehingga
--    pembatalan bertanggal di bulan akrual beku (SQL langsung, atau balapan tengah malam dengan tutup buku) ditolak lewat `accrual_freeze_guard`
--    (kunci bersama 'books_lock' → menunggu tutup buku/pembekuan yang sedang berjalan). Pembatalan lewat aplikasi bertanggal hari ini: tidak berubah.
-- 2. Setelah saldo awal akrual dikunci, menutup bulan ≥ S SELALU wajib disertai foto akrualnya (sebelumnya dikecualikan bila bulan sebelumnya belum
--    dibekukan; service sudah menolak penutupan itu lewat syarat WAJIB `accrual-previous`, kini database juga).

CREATE FUNCTION trg_invoices_accrual_period() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'ISSUED' AND NEW."status" = 'CANCELLED' THEN
    -- `cancelledAt` = timestamp UTC tanpa zona; now() dijadikan timestamp UTC juga (COALESCE campuran akan memaksa timestamptz dan menggeser tanggal).
    PERFORM accrual_freeze_guard(
      GREATEST((COALESCE(NEW."cancelledAt", now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta')::date, NEW."invoiceDate"),
      'pembatalan invoice');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "invoices_yy_accrual_period" BEFORE UPDATE ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION trg_invoices_accrual_period();

CREATE OR REPLACE FUNCTION trg_accounting_periods_accrual_required() RETURNS trigger AS $$
DECLARE s date; this_month date;
BEGIN
  IF NEW."status" <> 'CLOSED' OR (TG_OP = 'UPDATE' AND OLD."status" = 'CLOSED') THEN RETURN NULL; END IF;
  SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
  this_month := make_date(NEW."year", NEW."month", 1);
  IF s IS NULL OR this_month < date_trunc('month', s)::date OR NOT accrual_opening_locked() THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM "accounting_period_accrual_snapshots" WHERE "year" = NEW."year" AND "month" = NEW."month" AND "supersededAt" IS NULL) THEN
    RAISE EXCEPTION 'Saldo awal akrual sudah dikunci: menutup % wajib disertai foto buku akrual (bekukan dulu buku akrual bulan sebelumnya bila belum)', to_char(this_month, 'YYYY-MM') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
