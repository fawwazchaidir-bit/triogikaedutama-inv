-- ═══════════ Buku akrual WP-10 — tutup buku akrual: foto akrual per bulan + pembekuan tabel akrual-saja (docs/RENCANA-AKRUAL.md WP-10) ═══════════
-- Migrasi ADITIF: tabel baru `accounting_period_accrual_snapshots`, fungsi `accrual_locked_through()` dan `accrual_freeze_guard()`, trigger BARU.
-- Tabel `accounting_periods` tidak diubah (hanya trigger baru). Trigger lama tidak dilonggarkan; pagar kunci buku kas pada nota kredit & jurnal akrual tetap.
-- Keputusan pimpinan 8 Des 2026 (WP-10): (1) bulan ≥ S boleh ditutup buku kasnya sebelum saldo awal akrual dikunci — foto akrualnya dibuat menyusul lewat
-- aksi "Bekukan buku akrual bulan …" (berurutan, alasan wajib); (2) setelah saldo awal dikunci, tutup buku = satu tombol & satu transaksi: syarat WAJIB
-- kas dan akrual sama-sama harus terpenuhi, foto kas dan foto akrual dibuat bersamaan.
-- Urutan kunci advisory (sama dengan WP-09): 'books_lock' SELALU sebelum 'accrual_opening'.

-- CreateTable
CREATE TABLE "accounting_period_accrual_snapshots" (
    "id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "openingId" UUID NOT NULL,
    "snapshot" JSONB NOT NULL,
    "snapshotHash" TEXT NOT NULL,
    "acknowledged" JSONB NOT NULL,
    "note" TEXT NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supersededAt" TIMESTAMP(3),
    "supersededById" UUID,

    CONSTRAINT "accounting_period_accrual_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "accounting_period_accrual_snapshots_year_month_idx" ON "accounting_period_accrual_snapshots"("year", "month");

-- AddForeignKey
ALTER TABLE "accounting_period_accrual_snapshots" ADD CONSTRAINT "accounting_period_accrual_snapshots_openingId_fkey" FOREIGN KEY ("openingId") REFERENCES "accrual_openings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_period_accrual_snapshots" ADD CONSTRAINT "accounting_period_accrual_snapshots_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounting_period_accrual_snapshots" ADD CONSTRAINT "accounting_period_accrual_snapshots_supersededById_fkey" FOREIGN KEY ("supersededById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Paling banyak SATU foto aktif per bulan.
CREATE UNIQUE INDEX "accounting_period_accrual_snapshots_active_key" ON "accounting_period_accrual_snapshots" ("year", "month") WHERE "supersededAt" IS NULL;

ALTER TABLE "accounting_period_accrual_snapshots" ADD CONSTRAINT "accounting_period_accrual_snapshots_values" CHECK (
  "month" BETWEEN 1 AND 12 AND "year" BETWEEN 2000 AND 2200
  AND "source" IN ('CLOSE', 'FREEZE')
  AND "snapshotHash" ~ '^[0-9a-f]{64}$'
  AND length(btrim("note")) >= 5
  AND jsonb_typeof("acknowledged") = 'array'
  AND (("supersededAt" IS NULL AND "supersededById" IS NULL) OR ("supersededAt" IS NOT NULL AND "supersededById" IS NOT NULL))
);

-- ─── accrualLockedThrough: diturunkan dari foto aktif (satu sumber kebenaran, sejajar booksLockedThrough) ───
CREATE FUNCTION accrual_locked_through() RETURNS date AS $$
  SELECT MAX((make_date("year", "month", 1) + interval '1 month' - interval '1 day')::date)
    FROM "accounting_period_accrual_snapshots" WHERE "supersededAt" IS NULL;
$$ LANGUAGE sql STABLE;

-- ─── Pagar beku buku akrual (pola trg_freeze_guard): kunci BERSAMA 'books_lock' (tutup buku memegangnya EKSKLUSIF) lalu tolak tanggal ≤ kunci akrual ───
-- Pesan seragam (dipetakan ke 422 di server/http.ts, sejajar "Buku sudah ditutup sampai …").
CREATE FUNCTION accrual_freeze_guard(d date, what text) RETURNS void AS $$
DECLARE lock_date date;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('books_lock'));
  lock_date := accrual_locked_through();
  IF lock_date IS NOT NULL AND d <= lock_date THEN
    RAISE EXCEPTION 'Buku akrual sudah ditutup sampai %: % bertanggal % ditolak (angka periode akrual itu sudah dibekukan)', lock_date, what, d USING ERRCODE = 'check_violation';
  END IF;
END;
$$ LANGUAGE plpgsql;

-- ─── Foto akrual: append-only; INSERT hanya untuk bulan ≥ S yang periode kasnya CLOSED, saldo awal terkunci (kunci yang aktif), berurutan ───
CREATE FUNCTION trg_accrual_snapshots_guard() RETURNS trigger AS $$
DECLARE s date; this_month date; opening_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Foto buku akrual tidak dapat dihapus (buka kembali periodenya saja)' USING ERRCODE = 'restrict_violation';
  END IF;
  this_month := make_date(NEW."year", NEW."month", 1);
  IF TG_OP = 'UPDATE' THEN
    IF OLD."supersededAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Foto buku akrual ini sudah tidak berlaku; menutup ulang membuat foto baru' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."supersededAt" IS NULL OR NEW."id" <> OLD."id" OR NEW."year" <> OLD."year" OR NEW."month" <> OLD."month" OR NEW."source" <> OLD."source"
       OR NEW."openingId" <> OLD."openingId" OR NEW."snapshot" IS DISTINCT FROM OLD."snapshot" OR NEW."snapshotHash" <> OLD."snapshotHash"
       OR NEW."acknowledged" IS DISTINCT FROM OLD."acknowledged" OR NEW."note" <> OLD."note" OR NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt" THEN
      RAISE EXCEPTION 'Foto buku akrual tidak dapat diubah (hanya ditandai tidak berlaku saat periodenya dibuka kembali)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "accounting_periods" WHERE "year" = NEW."year" AND "month" = NEW."month" AND "status" = 'CLOSED') THEN
      RAISE EXCEPTION 'Foto buku akrual hanya tidak berlaku bila periode kasnya dibuka kembali' USING ERRCODE = 'restrict_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "accounting_period_accrual_snapshots" WHERE "supersededAt" IS NULL AND make_date("year", "month", 1) > this_month) THEN
      RAISE EXCEPTION 'Buka kembali buku akrual dimulai dari bulan terakhir yang dibekukan' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- INSERT
  IF NEW."supersededAt" IS NOT NULL THEN
    RAISE EXCEPTION 'Foto buku akrual baru harus berlaku' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('books_lock'));
  PERFORM pg_advisory_xact_lock_shared(hashtext('accrual_opening'));
  SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
  IF s IS NULL THEN
    RAISE EXCEPTION 'Buku akrual belum diaktifkan: buku akrual tidak dapat dibekukan' USING ERRCODE = 'check_violation';
  END IF;
  IF this_month < date_trunc('month', s)::date THEN
    RAISE EXCEPTION 'Buku akrual dimulai %: bulan % tidak dapat dibekukan', s, to_char(this_month, 'YYYY-MM') USING ERRCODE = 'check_violation';
  END IF;
  SELECT "id" INTO opening_id FROM "accrual_openings" WHERE "reopenedAt" IS NULL;
  IF opening_id IS NULL THEN
    RAISE EXCEPTION 'Saldo awal akrual belum dikunci: buku akrual belum dapat dibekukan' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."openingId" <> opening_id THEN
    RAISE EXCEPTION 'Foto buku akrual harus merujuk kunci saldo awal akrual yang berlaku' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "accounting_periods" WHERE "year" = NEW."year" AND "month" = NEW."month" AND "status" = 'CLOSED') THEN
    RAISE EXCEPTION 'Periode kas % belum ditutup: buku akrualnya belum dapat dibekukan', to_char(this_month, 'YYYY-MM') USING ERRCODE = 'check_violation';
  END IF;
  IF this_month > date_trunc('month', s)::date AND NOT EXISTS (
    SELECT 1 FROM "accounting_period_accrual_snapshots" WHERE "supersededAt" IS NULL AND make_date("year", "month", 1) = (this_month - interval '1 month')::date
  ) THEN
    RAISE EXCEPTION 'Buku akrual bulan sebelumnya belum dibekukan: bekukan berurutan' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accrual_snapshots_guard" BEFORE INSERT OR UPDATE OR DELETE ON "accounting_period_accrual_snapshots"
  FOR EACH ROW EXECUTE FUNCTION trg_accrual_snapshots_guard();

-- ─── Buka kembali periode kas → foto akrual bulan itu tidak berlaku (otomatis; juga untuk SQL langsung) ───
CREATE FUNCTION trg_accounting_periods_accrual_supersede() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'CLOSED' AND NEW."status" = 'OPEN' THEN
    UPDATE "accounting_period_accrual_snapshots" SET "supersededAt" = now(), "supersededById" = NEW."reopenedById"
     WHERE "year" = NEW."year" AND "month" = NEW."month" AND "supersededAt" IS NULL;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accounting_periods_zz_accrual_supersede" AFTER UPDATE ON "accounting_periods"
  FOR EACH ROW EXECUTE FUNCTION trg_accounting_periods_accrual_supersede();

-- ─── Setelah saldo awal dikunci dan buku akrual bulan sebelumnya dibekukan: menutup bulan ≥ S WAJIB disertai foto akrualnya (dicek saat COMMIT) ───
-- (Saldo awal belum dikunci → kas boleh ditutup tanpa foto; foto menyusul lewat "Bekukan buku akrual bulan …" — keputusan 1.)
CREATE FUNCTION trg_accounting_periods_accrual_required() RETURNS trigger AS $$
DECLARE s date; this_month date;
BEGIN
  IF NEW."status" <> 'CLOSED' OR (TG_OP = 'UPDATE' AND OLD."status" = 'CLOSED') THEN RETURN NULL; END IF;
  SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
  this_month := make_date(NEW."year", NEW."month", 1);
  IF s IS NULL OR this_month < date_trunc('month', s)::date OR NOT accrual_opening_locked() THEN RETURN NULL; END IF;
  IF this_month > date_trunc('month', s)::date AND NOT EXISTS (
    SELECT 1 FROM "accounting_period_accrual_snapshots" WHERE "supersededAt" IS NULL AND make_date("year", "month", 1) = (this_month - interval '1 month')::date
  ) THEN RETURN NULL; END IF; -- aktivasi bulan sebelumnya belum dijalankan: service menolak penutupan ini lebih dulu
  IF NOT EXISTS (SELECT 1 FROM "accounting_period_accrual_snapshots" WHERE "year" = NEW."year" AND "month" = NEW."month" AND "supersededAt" IS NULL) THEN
    RAISE EXCEPTION 'Saldo awal akrual sudah dikunci: menutup % wajib disertai foto buku akrual', to_char(this_month, 'YYYY-MM') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "accounting_periods_zz_accrual_required" AFTER INSERT OR UPDATE ON "accounting_periods"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_accounting_periods_accrual_required();

-- ─── Saldo awal akrual: buka kembali hanya bila belum ada bulan akrual yang dibekukan (WP-09 "Buka kembali"); S beku selama ada foto aktif ───
CREATE FUNCTION trg_accrual_openings_period_snapshots() RETURNS trigger AS $$
DECLARE lock_date date;
BEGIN
  IF OLD."reopenedAt" IS NULL AND NEW."reopenedAt" IS NOT NULL THEN
    lock_date := accrual_locked_through();
    IF lock_date IS NOT NULL THEN
      RAISE EXCEPTION 'Saldo awal akrual tidak dapat dibuka kembali: buku akrual sudah ditutup sampai % (buka kembali periode itu dulu)', lock_date USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accrual_openings_zz_period_snapshots" BEFORE UPDATE ON "accrual_openings"
  FOR EACH ROW EXECUTE FUNCTION trg_accrual_openings_period_snapshots();

CREATE FUNCTION trg_company_settings_accrual_snapshots() RETURNS trigger AS $$
BEGIN
  IF NEW."accrualStartDate" IS DISTINCT FROM OLD."accrualStartDate" AND accrual_locked_through() IS NOT NULL THEN
    RAISE EXCEPTION 'Saldo awal akrual sudah dikunci: tanggal mulai buku akrual tidak dapat diubah (buku akrual sudah ditutup sampai %)', accrual_locked_through() USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "company_settings_zz_accrual_snapshots" BEFORE UPDATE ON "company_settings"
  FOR EACH ROW EXECUTE FUNCTION trg_company_settings_accrual_snapshots();

-- ═══════════ Pagar beku tabel akrual-saja: tanggal yang MENENTUKAN angka buku akrual ≤ accrualLockedThrough ditolak ═══════════

-- Rencana pengakuan: seq 1 berlaku sejak tanggal invoice (mesin), perubahan sejak max(effectiveFrom, tanggal invoice).
CREATE FUNCTION trg_revenue_plans_accrual_period() RETURNS trigger AS $$
DECLARE inv_date date; anchor date;
BEGIN
  SELECT i."invoiceDate" INTO inv_date FROM "invoice_items" it JOIN "invoices" i ON i."id" = it."invoiceId" WHERE it."id" = NEW."invoiceItemId";
  IF inv_date IS NULL THEN RETURN NEW; END IF; -- ditolak trigger pemeriksa rencana
  anchor := CASE WHEN NEW."seq" = 1 THEN inv_date ELSE GREATEST(NEW."effectiveFrom", inv_date) END;
  PERFORM accrual_freeze_guard(anchor, 'jadwal pengakuan pendapatan yang berlaku');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "revenue_recognition_plans_yy_accrual_period" BEFORE INSERT ON "revenue_recognition_plans"
  FOR EACH ROW EXECUTE FUNCTION trg_revenue_plans_accrual_period();

-- Nota kredit: terbit (tanggal nota) dan batal (tanggal batal). Backfill nota kredit refund lama TIDAK dikecualikan.
CREATE FUNCTION trg_credit_notes_accrual_period() RETURNS trigger AS $$
BEGIN
  IF NEW."status" = 'ISSUED' AND (TG_OP = 'INSERT' OR OLD."status" <> 'ISSUED') THEN
    PERFORM accrual_freeze_guard(NEW."creditNoteDate", 'nota kredit');
  ELSIF TG_OP = 'UPDATE' AND NEW."status" = 'CANCELLED' AND OLD."status" = 'ISSUED' THEN
    PERFORM accrual_freeze_guard(NEW."cancelDate", 'pembatalan nota kredit');
  ELSIF TG_OP = 'INSERT' AND NEW."status" = 'CANCELLED' THEN
    PERFORM accrual_freeze_guard(LEAST(NEW."creditNoteDate", NEW."cancelDate"), 'nota kredit');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "credit_notes_yy_accrual_period" BEFORE INSERT OR UPDATE ON "credit_notes"
  FOR EACH ROW EXECUTE FUNCTION trg_credit_notes_accrual_period();

-- Tagihan pemasok: dicatat (semua status), disetujui (tanggal tagihan), dibatalkan setelah disetujui (tanggal batal). Tolak/tarik yang menunggu tetap boleh.
CREATE FUNCTION trg_vendor_bills_accrual_period() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM accrual_freeze_guard(NEW."billDate", 'tagihan pemasok');
  ELSIF OLD."status" = 'PENDING' AND NEW."status" = 'APPROVED' THEN
    PERFORM accrual_freeze_guard(NEW."billDate", 'persetujuan tagihan pemasok');
  ELSIF OLD."status" = 'APPROVED' AND NEW."status" = 'CANCELLED' THEN
    PERFORM accrual_freeze_guard(NEW."cancelDate", 'pembatalan tagihan pemasok');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bills_yy_accrual_period" BEFORE INSERT OR UPDATE ON "vendor_bills"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bills_accrual_period();

-- Tautan pembayaran: efeknya pada tanggal entri kas yang ditautkan.
CREATE FUNCTION trg_vendor_bill_payments_accrual_period() RETURNS trigger AS $$
DECLARE d date;
BEGIN
  SELECT "entryDate" INTO d FROM "cash_entries" WHERE "id" = NEW."cashEntryId";
  IF d IS NOT NULL THEN PERFORM accrual_freeze_guard(d, 'tautan pembayaran tagihan pemasok (tanggal entri kas)'); END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bill_payments_yy_accrual_period" BEFORE INSERT ON "vendor_bill_payments"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bill_payments_accrual_period();

-- Jadwal prabayar: seq 1 berlaku sejak tanggal entri, perubahan sejak max(effectiveFrom, tanggal entri).
CREATE FUNCTION trg_prepaid_schedules_accrual_period() RETURNS trigger AS $$
DECLARE d date;
BEGIN
  SELECT "entryDate" INTO d FROM "cash_entries" WHERE "id" = NEW."cashEntryId";
  IF d IS NULL THEN RETURN NEW; END IF;
  PERFORM accrual_freeze_guard(CASE WHEN NEW."seq" = 1 THEN d ELSE GREATEST(NEW."effectiveFrom", d) END, 'jadwal prabayar yang berlaku');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "prepaid_schedules_yy_accrual_period" BEFORE INSERT ON "prepaid_schedules"
  FOR EACH ROW EXECUTE FUNCTION trg_prepaid_schedules_accrual_period();

-- Jurnal penyesuaian akrual (selain OPENING, yang dibekukan kunci saldo awal): tanggal jurnal.
CREATE FUNCTION trg_accrual_journals_accrual_period() RETURNS trigger AS $$
BEGIN
  IF NEW."kind" <> 'OPENING' THEN PERFORM accrual_freeze_guard(NEW."journalDate", 'jurnal penyesuaian akrual'); END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accrual_journals_yy_accrual_period" BEFORE INSERT ON "accrual_journals"
  FOR EACH ROW EXECUTE FUNCTION trg_accrual_journals_accrual_period();
