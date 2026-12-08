-- ═══════════ Buku akrual WP-09 — saldo awal akrual: kunci, buka kembali, dan pembekuan data pra-S (docs/RENCANA-AKRUAL.md WP-09) ═══════════
-- Migrasi ADITIF: tabel baru `accrual_openings`, fungsi status kunci, trigger baru. Dua pagar proyek akrual yang SUDAH ADA disesuaikan sesuai keputusan
-- pimpinan 8 Des 2026 (bukan trigger buku kas):
--   (a) rencana pengakuan (WP-03): sebelum saldo awal dikunci, invoice bertanggal < S boleh dikoreksi mundur sejak tanggal invoice (keputusan 6) dan
--       invoice < S yang dibatalkan pada/setelah S boleh diinventarisasi (keputusan 7). Setelah kunci: rencana yang berlaku < S untuk invoice < S beku.
--   (b) jurnal akrual OPENING (WP-06): tidak lagi ikut kunci buku KAS (keputusan 3) — dibekukan oleh kunci saldo awal akrual.
-- Urutan kunci advisory: 'books_lock' (bila perlu) SELALU sebelum 'accrual_opening' → tidak ada deadlock antara tutup/buka periode dan kunci saldo awal.

-- CreateTable
CREATE TABLE "accrual_openings" (
    "id" UUID NOT NULL,
    "startDate" DATE NOT NULL,
    "snapshot" JSONB NOT NULL,
    "snapshotHash" TEXT NOT NULL,
    "statement" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "lockedById" UUID NOT NULL,
    "lockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopenedAt" TIMESTAMP(3),
    "reopenedById" UUID,
    "reopenReason" TEXT,

    CONSTRAINT "accrual_openings_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "accrual_openings" ADD CONSTRAINT "accrual_openings_lockedById_fkey" FOREIGN KEY ("lockedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "accrual_openings" ADD CONSTRAINT "accrual_openings_reopenedById_fkey" FOREIGN KEY ("reopenedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Paling banyak SATU kunci yang berlaku (belum dibuka kembali).
CREATE UNIQUE INDEX "accrual_openings_active_key" ON "accrual_openings" ((true)) WHERE "reopenedAt" IS NULL;

ALTER TABLE "accrual_openings" ADD CONSTRAINT "accrual_openings_values" CHECK (
  "snapshotHash" ~ '^[0-9a-f]{64}$' AND length(btrim("reason")) >= 5
  AND (("reopenedAt" IS NULL AND "reopenedById" IS NULL AND "reopenReason" IS NULL)
    OR ("reopenedAt" IS NOT NULL AND "reopenedById" IS NOT NULL AND "reopenReason" IS NOT NULL AND length(btrim("reopenReason")) >= 5))
);

-- ─── Status kunci (dipakai semua pagar di bawah dan oleh service) ───
CREATE FUNCTION accrual_opening_locked() RETURNS boolean AS $$
  SELECT EXISTS (SELECT 1 FROM "accrual_openings" WHERE "reopenedAt" IS NULL);
$$ LANGUAGE sql STABLE;

-- ─── Kunci: S terisi & sama, periode kas S−1 tertutup, tidak ada tagihan pembuka / entri kas < S berjadwal prabayar yang menunggu ───
-- (Pemeriksaan isi — hash foto Desember, pemeriksaan silang, konfirmasi jurnal manual — ada di service, dalam transaksi yang sama.)
CREATE FUNCTION trg_accrual_openings_guard() RETURNS trigger AS $$
DECLARE s date; locked_through date;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Saldo awal akrual yang dikunci tidak dapat dihapus (buka kembali saja)' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('books_lock'));
  PERFORM pg_advisory_xact_lock(hashtext('accrual_opening'));
  IF TG_OP = 'UPDATE' THEN
    IF OLD."reopenedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Kunci saldo awal akrual ini sudah dibuka kembali; kunci ulang membuat baris baru' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."reopenedAt" IS NULL OR NEW."id" <> OLD."id" OR NEW."startDate" <> OLD."startDate" OR NEW."snapshot" IS DISTINCT FROM OLD."snapshot"
       OR NEW."snapshotHash" <> OLD."snapshotHash" OR NEW."statement" IS DISTINCT FROM OLD."statement" OR NEW."reason" <> OLD."reason"
       OR NEW."lockedById" <> OLD."lockedById" OR NEW."lockedAt" <> OLD."lockedAt" THEN
      RAISE EXCEPTION 'Foto saldo awal akrual tidak dapat diubah (hanya dapat dibuka kembali)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT "accrualStartDate", "booksLockedThrough" INTO s, locked_through FROM "company_settings" WHERE "id" = 1;
  IF s IS NULL THEN
    RAISE EXCEPTION 'Buku akrual belum diaktifkan: saldo awal akrual tidak dapat dikunci' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."startDate" <> s THEN
    RAISE EXCEPTION 'Tanggal saldo awal akrual (%) harus sama dengan tanggal mulai buku akrual (%)', NEW."startDate", s USING ERRCODE = 'check_violation';
  END IF;
  IF locked_through IS NULL OR locked_through < s - 1 THEN
    RAISE EXCEPTION 'Periode kas sampai % belum ditutup: saldo awal akrual belum dapat dikunci', s - 1 USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "vendor_bills" WHERE "isOpening" AND "status" = 'PENDING') THEN
    RAISE EXCEPTION 'Masih ada tagihan pemasok pembuka yang menunggu persetujuan' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "cash_entries" e WHERE e."status" = 'PENDING' AND e."entryDate" < s
             AND EXISTS (SELECT 1 FROM "prepaid_schedules" p WHERE p."cashEntryId" = e."id")) THEN
    RAISE EXCEPTION 'Masih ada pengeluaran sebelum % berjadwal prabayar yang menunggu persetujuan', s USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accrual_openings_guard" BEFORE INSERT OR UPDATE OR DELETE ON "accrual_openings"
  FOR EACH ROW EXECUTE FUNCTION trg_accrual_openings_guard();

-- Pesan seragam untuk semua pembekuan (dipetakan ke 409 di server/http.ts).
CREATE FUNCTION accrual_opening_frozen(what text) RETURNS void AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('accrual_opening'));
  IF accrual_opening_locked() THEN
    RAISE EXCEPTION 'Saldo awal akrual sudah dikunci: % tidak dapat diubah (buka kunci saldo awal akrual dulu)', what USING ERRCODE = 'check_violation';
  END IF;
END;
$$ LANGUAGE plpgsql;

-- ─── Tanggal mulai buku akrual beku selama saldo awal terkunci ───
CREATE FUNCTION trg_company_settings_accrual_start_freeze() RETURNS trigger AS $$
BEGIN
  IF NEW."accrualStartDate" IS DISTINCT FROM OLD."accrualStartDate" THEN
    PERFORM accrual_opening_frozen('tanggal mulai buku akrual');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "company_settings_accrual_start_freeze" BEFORE UPDATE ON "company_settings"
  FOR EACH ROW EXECUTE FUNCTION trg_company_settings_accrual_start_freeze();

-- ─── Periode kas sebelum S tidak dapat dibuka kembali selama saldo awal akrual terkunci (keputusan 1) ───
CREATE FUNCTION trg_accounting_periods_accrual_opening() RETURNS trigger AS $$
DECLARE s date;
BEGIN
  IF OLD."status" = 'CLOSED' AND NEW."status" = 'OPEN' THEN
    SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
    IF s IS NOT NULL AND make_date(NEW."year", NEW."month", 1) < s THEN
      PERFORM pg_advisory_xact_lock_shared(hashtext('accrual_opening'));
      IF accrual_opening_locked() THEN
        RAISE EXCEPTION 'Saldo awal akrual sudah dikunci: periode kas sebelum % tidak dapat dibuka kembali (buka kunci saldo awal akrual dulu)', s USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accounting_periods_zz_accrual_opening" BEFORE UPDATE ON "accounting_periods"
  FOR EACH ROW EXECUTE FUNCTION trg_accounting_periods_accrual_opening();

-- ─── (a) Rencana pengakuan: pengecualian sebelum kunci + pembekuan setelah kunci (fungsi WP-03 diganti; trigger tetap) ───
CREATE OR REPLACE FUNCTION trg_revenue_recognition_plans_check() RETURNS trigger AS $$
DECLARE inv RECORD; last_seq int; accrual_start date; cancel_day date;
BEGIN
  SELECT i."id", i."status", i."invoiceDate", i."cancelledAt" INTO inv FROM "invoice_items" it JOIN "invoices" i ON i."id" = it."invoiceId" WHERE it."id" = NEW."invoiceItemId" FOR UPDATE OF i;
  IF NOT FOUND THEN RAISE EXCEPTION 'Baris invoice tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  SELECT "accrualStartDate" INTO accrual_start FROM "company_settings" WHERE "id" = 1;
  IF inv."status" <> 'ISSUED' THEN
    -- WP-09 keputusan 7: invoice < S yang dibatalkan pada/setelah S (tanggal batal WIB) boleh diinventarisasi.
    cancel_day := (inv."cancelledAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta')::date;
    IF NOT (inv."status" = 'CANCELLED' AND accrual_start IS NOT NULL AND inv."invoiceDate" < accrual_start AND cancel_day >= accrual_start) THEN
      RAISE EXCEPTION 'Rencana pengakuan pendapatan hanya untuk invoice terbit (status %)', inv."status" USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  SELECT max("seq") INTO last_seq FROM "revenue_recognition_plans" WHERE "invoiceItemId" = NEW."invoiceItemId";
  IF NEW."seq" <> COALESCE(last_seq, 0) + 1 THEN
    RAISE EXCEPTION 'Urutan rencana pengakuan harus %, bukan %', COALESCE(last_seq, 0) + 1, NEW."seq" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."seq" > 1 THEN
    IF accrual_start IS NULL THEN
      RAISE EXCEPTION 'Buku akrual belum diaktifkan: jadwal program tidak dapat diubah' USING ERRCODE = 'check_violation';
    END IF;
    -- WP-09 keputusan 6: koreksi mundur invoice < S hanya tepat sejak tanggal invoice (menggantikan seluruh jadwal).
    IF NEW."effectiveFrom" < accrual_start AND NOT (inv."invoiceDate" < accrual_start AND NEW."effectiveFrom" = inv."invoiceDate") THEN
      RAISE EXCEPTION 'Perubahan jadwal tidak boleh berlaku sebelum buku akrual dimulai (%)', accrual_start USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- Rencana yang berlaku sebelum S untuk invoice < S menentukan saldo awal akrual → beku setelah saldo awal dikunci.
  IF accrual_start IS NOT NULL AND inv."invoiceDate" < accrual_start AND NEW."effectiveFrom" < accrual_start THEN
    PERFORM accrual_opening_frozen('periode program invoice sebelum ' || accrual_start);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ─── (b) Jurnal akrual: OPENING tidak ikut kunci buku kas, tetapi beku setelah saldo awal dikunci; jenis lain tetap ikut kunci buku kas ───
DROP TRIGGER "accrual_journals_books_lock" ON "accrual_journals";
CREATE FUNCTION trg_accrual_journals_books_lock() RETURNS trigger AS $$
DECLARE lock_date date;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('books_lock'));
  IF NEW."kind" = 'OPENING' THEN
    PERFORM accrual_opening_frozen('jurnal akrual pembuka');
    RETURN NEW;
  END IF;
  SELECT "booksLockedThrough" INTO lock_date FROM "company_settings" WHERE "id" = 1;
  IF lock_date IS NOT NULL AND NEW."journalDate" <= lock_date THEN
    RAISE EXCEPTION 'Buku sudah ditutup sampai %: transaksi bertanggal % ditolak (koreksi lewat pembalikan bertanggal hari ini)', lock_date, NEW."journalDate" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accrual_journals_books_lock" BEFORE INSERT ON "accrual_journals"
  FOR EACH ROW EXECUTE FUNCTION trg_accrual_journals_books_lock();

-- ─── Tagihan pemasok pembuka: tidak ada tagihan pembuka baru dan tidak ada keputusan atas yang menunggu setelah kunci ───
-- (Membatalkan tagihan pembuka yang sudah disetujui tetap boleh: dibukukan pada tanggal batal ≥ S terhadap 3-2100, saldo awal tidak berubah.)
CREATE FUNCTION trg_vendor_bills_accrual_opening() RETURNS trigger AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW."isOpening") OR (TG_OP = 'UPDATE' AND OLD."isOpening" AND OLD."status" = 'PENDING') THEN
    PERFORM accrual_opening_frozen('tagihan pemasok pembuka');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bills_zz_accrual_opening" BEFORE INSERT OR UPDATE ON "vendor_bills"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bills_accrual_opening();

-- Tautan entri kas < S ke tagihan pembuka mengubah "sudah dibayar sebelum S" → beku. Tautan pembayaran ≥ S tetap boleh.
CREATE FUNCTION trg_vendor_bill_payments_accrual_opening() RETURNS trigger AS $$
DECLARE s date;
BEGIN
  SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
  IF s IS NOT NULL
     AND EXISTS (SELECT 1 FROM "vendor_bills" WHERE "id" = NEW."billId" AND "isOpening")
     AND EXISTS (SELECT 1 FROM "cash_entries" WHERE "id" = NEW."cashEntryId" AND "entryDate" < s) THEN
    PERFORM accrual_opening_frozen('tautan pembayaran sebelum ' || s || ' ke tagihan pemasok pembuka');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bill_payments_zz_accrual_opening" BEFORE INSERT ON "vendor_bill_payments"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bill_payments_accrual_opening();

-- Jadwal prabayar pada entri kas < S menentukan 1-1500 pembuka → beku.
CREATE FUNCTION trg_prepaid_schedules_accrual_opening() RETURNS trigger AS $$
DECLARE s date;
BEGIN
  SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
  IF s IS NOT NULL AND EXISTS (SELECT 1 FROM "cash_entries" WHERE "id" = NEW."cashEntryId" AND "entryDate" < s) THEN
    PERFORM accrual_opening_frozen('jadwal prabayar entri sebelum ' || s);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "prepaid_schedules_zz_accrual_opening" BEFORE INSERT ON "prepaid_schedules"
  FOR EACH ROW EXECUTE FUNCTION trg_prepaid_schedules_accrual_opening();
