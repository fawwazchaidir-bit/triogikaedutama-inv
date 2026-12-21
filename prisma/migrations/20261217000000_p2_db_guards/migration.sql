-- P2 (audit 8 Des 2026) — pagar database aditif. Tidak mengubah tabel/trigger buku kas.
--  C-02: trg_revenue_recognition_plans_check mengambil books_lock bersama di awal (urutan kunci: books_lock → baris invoice → accrual_opening).
--        Badan fungsi = versi 20261213000000_accrual_opening (pengecualian WP-09 keputusan 6/7 tetap), ditambah kunci & cek C-04 di bawah.
--  C-04: (a) rencana pengakuan seq 1 wajib berlaku sejak tanggal invoice; (b) alasan nota kredit manual (bukan dari refund) ≥ 5 karakter
--        — sama dengan validasi service. Nota kredit dari refund mewarisi alasan refund (aturan buku kas, > 0 karakter) sehingga dikecualikan.
--        Tanggal "tidak di masa depan" tetap aturan service (+ peringatan db:reconcile): jam DB nyata, sedangkan test memakai jam palsu.

CREATE OR REPLACE FUNCTION trg_revenue_recognition_plans_check() RETURNS trigger AS $$
DECLARE inv RECORD; last_seq int; accrual_start date; cancel_day date;
BEGIN
  -- P2 C-02: urutan kunci baku — books_lock (bersama) SELALU sebelum baris invoice dan sebelum accrual_opening (accrual_opening_frozen).
  -- Jalur aplikasi sudah memegangnya; ini menutup jalur SQL langsung / pemanggil baru. Kunci bersama boleh diambil ulang dalam transaksi yang sama.
  PERFORM pg_advisory_xact_lock_shared(hashtext('books_lock'));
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
  -- P2 C-04: rencana pertama berlaku sejak tanggal invoice (aturan service createInitialPlans / inventaris saldo awal; kini juga di DB).
  IF NEW."seq" = 1 AND NEW."effectiveFrom" <> inv."invoiceDate" THEN
    RAISE EXCEPTION 'Rencana pengakuan pertama harus berlaku sejak tanggal invoice (%)', inv."invoiceDate" USING ERRCODE = 'check_violation';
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

ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_reason_min5"
  CHECK ("refundPaymentId" IS NOT NULL OR length(btrim("reason")) >= 5) NOT VALID;
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_cancel_reason_min5"
  CHECK ("refundPaymentId" IS NOT NULL OR "cancelReason" IS NULL OR length(btrim("cancelReason")) >= 5) NOT VALID;
-- Data lama yang sudah memenuhi → validasi penuh; bila ada yang melanggar, constraint tetap NOT VALID (baris baru tetap diperiksa) dan
-- db:reconcile melaporkannya.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "credit_notes" WHERE "refundPaymentId" IS NULL AND length(btrim("reason")) < 5) THEN
    ALTER TABLE "credit_notes" VALIDATE CONSTRAINT "credit_notes_reason_min5";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "credit_notes" WHERE "refundPaymentId" IS NULL AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) < 5) THEN
    ALTER TABLE "credit_notes" VALIDATE CONSTRAINT "credit_notes_cancel_reason_min5";
  END IF;
END $$;
