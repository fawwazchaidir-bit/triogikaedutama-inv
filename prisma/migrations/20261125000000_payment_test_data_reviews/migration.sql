-- PENANDAAN "DATA UJI — SUDAH DIPERIKSA" untuk pembayaran lama (mis. invoice 00434): pembayaran TANPA akun yang sudah dibalik pada hari yang sama, saling meniadakan (uang, PPh, PPN),
-- invoice dibatalkan, tanpa refund aktif dan tanpa pencocokan mutasi bank. Penandaan HANYA menutup pemeriksaan: tidak mengubah baris pembayaran/pembalik, tidak mengisi akun,
-- tidak membuat pembayaran/refund/jurnal/pembalikan. Jejak APPEND-ONLY; pagar basis data memeriksa ulang SEMUA syarat kelayakan walau service dilewati.
-- Migrasi ini TIDAK menandai transaksi apa pun (tidak ada INSERT data): Finance menandainya lewat aplikasi setelah meninjau.
CREATE TYPE "TestDataReviewAction" AS ENUM ('MARK', 'REOPEN');

CREATE TABLE "payment_test_data_reviews" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "paymentId" UUID NOT NULL,
    "reversalId" UUID NOT NULL,
    "action" "TestDataReviewAction" NOT NULL,
    "reason" TEXT NOT NULL,
    "confirmed" BOOLEAN NOT NULL DEFAULT false,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "requestKey" UUID,
    "requestHash" TEXT,
    "decidedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_test_data_reviews_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_test_data_reviews_reason" CHECK (length(btrim("reason")) >= 10),
    CONSTRAINT "payment_test_data_reviews_mark_confirmed" CHECK ("action" <> 'MARK' OR "confirmed")
);
CREATE UNIQUE INDEX "payment_test_data_reviews_seq_key" ON "payment_test_data_reviews"("seq");
CREATE UNIQUE INDEX "payment_test_data_reviews_requestKey_key" ON "payment_test_data_reviews"("requestKey");
CREATE INDEX "payment_test_data_reviews_paymentId_idx" ON "payment_test_data_reviews"("paymentId");
ALTER TABLE "payment_test_data_reviews" ADD CONSTRAINT "payment_test_data_reviews_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_test_data_reviews" ADD CONSTRAINT "payment_test_data_reviews_reversalId_fkey" FOREIGN KEY ("reversalId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_test_data_reviews" ADD CONSTRAINT "payment_test_data_reviews_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER "payment_test_data_reviews_append_only" BEFORE UPDATE OR DELETE ON "payment_test_data_reviews"
  FOR EACH ROW EXECUTE FUNCTION trg_forbid_update_delete();

-- Pagar saat dimasukkan: struktur pasangan, urutan keputusan, dan (untuk MARK) SEMUA syarat kelayakan dibaca LANGSUNG dari baris pembayaran/pembalik/invoice — bukan dari tampilan.
CREATE FUNCTION trg_payment_test_data_reviews_check() RETURNS trigger AS $$
DECLARE p RECORD; r RECORD; inv_status TEXT; latest RECORD; n INT;
BEGIN
  -- serialkan keputusan per pembayaran: dua klik/permintaan serentak tidak dapat sama-sama melihat "belum ditandai"
  PERFORM pg_advisory_xact_lock(hashtextextended('payment_test_data_review:' || NEW."paymentId"::text, 0));

  SELECT "id", "invoiceId", "entryType", "paymentDate", "amount", "withholdingAmount", "vatAmount", "cashAccountId" INTO p FROM "payments" WHERE "id" = NEW."paymentId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Pembayaran tidak ditemukan' USING ERRCODE = 'check_violation'; END IF;
  IF p."entryType"::text <> 'PAYMENT' THEN
    RAISE EXCEPTION 'Penandaan data uji hanya untuk baris pembayaran (bukan pembalik atau refund)' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "id", "entryType", "reversesPaymentId", "paymentDate", "amount", "withholdingAmount", "vatAmount", "cashAccountId" INTO r FROM "payments" WHERE "id" = NEW."reversalId";
  IF NOT FOUND OR r."entryType"::text <> 'REVERSAL' OR r."reversesPaymentId" IS DISTINCT FROM p."id" THEN
    RAISE EXCEPTION 'Pembalik harus baris pembalikan yang menunjuk pembayaran ini secara langsung' USING ERRCODE = 'check_violation';
  END IF;

  SELECT "action", "reversalId" INTO latest FROM "payment_test_data_reviews" WHERE "paymentId" = NEW."paymentId" ORDER BY "seq" DESC LIMIT 1;

  IF NEW."action" = 'REOPEN' THEN
    IF NOT FOUND OR latest."action" <> 'MARK' THEN
      RAISE EXCEPTION 'Tidak ada penandaan data uji yang sedang berlaku untuk dibuka kembali' USING ERRCODE = 'check_violation';
    END IF;
    IF latest."reversalId" <> NEW."reversalId" THEN
      RAISE EXCEPTION 'Pembuka kembali harus menyebut pembalik yang sama dengan penandaannya' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- MARK
  IF FOUND AND latest."action" = 'MARK' THEN
    RAISE EXCEPTION 'Transaksi ini sudah ditandai sebagai data uji (buka kembali dulu bila perlu ditinjau ulang)' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "status"::text INTO inv_status FROM "invoices" WHERE "id" = p."invoiceId";
  IF inv_status IS DISTINCT FROM 'CANCELLED' THEN
    RAISE EXCEPTION 'Invoice belum dibatalkan: bukan data uji yang selesai' USING ERRCODE = 'check_violation';
  END IF;
  IF p."amount" <= 0 THEN RAISE EXCEPTION 'Nilai pembayaran bukan angka positif' USING ERRCODE = 'check_violation'; END IF;
  IF p."amount" + r."amount" <> 0 OR p."withholdingAmount" + r."withholdingAmount" <> 0 OR p."vatAmount" + r."vatAmount" <> 0 THEN
    RAISE EXCEPTION 'Pembayaran dan pembalik tidak saling meniadakan (uang, PPh, atau PPN)' USING ERRCODE = 'check_violation';
  END IF;
  IF p."paymentDate" <> r."paymentDate" THEN
    RAISE EXCEPTION 'Tanggal pembayaran dan pembalik berbeda' USING ERRCODE = 'check_violation';
  END IF;
  IF p."cashAccountId" IS NOT NULL OR r."cashAccountId" IS NOT NULL THEN
    RAISE EXCEPTION 'Pembayaran atau pembaliknya sudah berakun kas/bank: bukan data uji tanpa pergerakan uang' USING ERRCODE = 'check_violation';
  END IF;
  SELECT count(*) INTO n FROM "payments" f
   WHERE f."refundsPaymentId" = p."id" AND f."entryType"::text = 'REFUND'
     AND NOT EXISTS (SELECT 1 FROM "payments" fr WHERE fr."reversesPaymentId" = f."id" AND fr."entryType"::text = 'REFUND_REVERSAL');
  IF n > 0 THEN RAISE EXCEPTION 'Ada refund yang masih berlaku: bertentangan dengan klaim tidak ada uang berpindah' USING ERRCODE = 'check_violation'; END IF;
  SELECT count(*) INTO n FROM "bank_matches" m JOIN "bank_statements" s ON s."id" = m."statementId"
   WHERE m."sourceType"::text = 'PAYMENT' AND m."sourceId" IN (p."id", r."id") AND s."status"::text IN ('DRAFT', 'FINALIZED');
  IF n > 0 THEN RAISE EXCEPTION 'Ada pencocokan mutasi bank pada pembayaran atau pembaliknya: bertentangan dengan klaim tidak ada uang berpindah' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "payment_test_data_reviews_check" BEFORE INSERT ON "payment_test_data_reviews"
  FOR EACH ROW EXECUTE FUNCTION trg_payment_test_data_reviews_check();

-- Selama penandaan berlaku, pembayaran/pembaliknya tidak boleh DIALOKASIKAN ke akun (itu mengarang pergerakan uang pada transaksi yang dinyatakan data uji): buka kembali dulu.
CREATE FUNCTION trg_payment_account_checks_test_data_guard() RETURNS trigger AS $$
DECLARE pid UUID; latest TEXT;
BEGIN
  IF NEW."kind"::text <> 'ALLOCATE' THEN RETURN NEW; END IF;
  SELECT CASE WHEN "entryType"::text = 'REVERSAL' THEN "reversesPaymentId" ELSE "id" END INTO pid FROM "payments" WHERE "id" = NEW."paymentId";
  IF pid IS NULL THEN RETURN NEW; END IF;
  SELECT "action"::text INTO latest FROM "payment_test_data_reviews" WHERE "paymentId" = pid ORDER BY "seq" DESC LIMIT 1;
  IF latest = 'MARK' THEN
    RAISE EXCEPTION 'Transaksi ini ditandai sebagai data uji yang sudah diperiksa: buka kembali penandaannya sebelum mengalokasikan ke akun' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "payment_account_checks_test_data_guard" BEFORE INSERT ON "payment_account_checks"
  FOR EACH ROW EXECUTE FUNCTION trg_payment_account_checks_test_data_guard();
