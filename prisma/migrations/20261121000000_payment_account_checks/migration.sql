-- TAHAP 2: pemeriksaan & pengaitan pembayaran lama (belum berakun, mungkin salah rekening, sebelum/tepat saldo awal, ada pembalikan/refund, mungkin sudah dicatat juga
-- sebagai penerimaan lain). Jejak append-only dengan alasan + cuplikan bukti. Satu-satunya perubahan baru yang diizinkan pada baris pembayaran: ISI-SEKALI akun kas/bank
-- (NULL → akun) pada PAYMENT/REVERSAL, dan HANYA bila baris jejak ALLOCATE yang sesuai sudah ada. Tidak ada jalur timpa: pagar basis data menolak alokasi ke tanggal
-- sebelum saldo awal akun tujuan, akun nonaktif, dan pembalik yang akunnya berbeda dari pembayaran asalnya. Data lama tidak disentuh.
CREATE TYPE "PaymentCheckKind" AS ENUM ('ALLOCATE', 'CONFIRM_ACCOUNT', 'CONFIRM_IN_OPENING', 'CONFIRM_OPENING_EXCLUDES', 'CONFIRM_NOT_DUPLICATE');

CREATE TABLE "payment_account_checks" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "paymentId" UUID NOT NULL,
    "kind" "PaymentCheckKind" NOT NULL,
    "accountId" UUID,
    "reason" TEXT NOT NULL,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "decidedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_account_checks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_account_checks_reason" CHECK (length(btrim("reason")) >= 5),
    CONSTRAINT "payment_account_checks_allocate_account" CHECK ("kind" <> 'ALLOCATE' OR "accountId" IS NOT NULL)
);
CREATE UNIQUE INDEX "payment_account_checks_seq_key" ON "payment_account_checks"("seq");
CREATE INDEX "payment_account_checks_paymentId_idx" ON "payment_account_checks"("paymentId");
ALTER TABLE "payment_account_checks" ADD CONSTRAINT "payment_account_checks_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_account_checks" ADD CONSTRAINT "payment_account_checks_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "cash_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_account_checks" ADD CONSTRAINT "payment_account_checks_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER "payment_account_checks_append_only" BEFORE UPDATE OR DELETE ON "payment_account_checks"
  FOR EACH ROW EXECUTE FUNCTION trg_forbid_update_delete();

-- Validasi jejak saat dimasukkan (pagar terakhir walau service dilewati).
CREATE FUNCTION trg_payment_account_checks_check() RETURNS trigger AS $$
DECLARE p RECORD; o RECORD; acct RECORD;
BEGIN
  SELECT "entryType", "cashAccountId", "paymentDate", "reversesPaymentId" INTO p FROM "payments" WHERE "id" = NEW."paymentId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Pembayaran tidak ditemukan' USING ERRCODE = 'check_violation'; END IF;
  IF NEW."kind" = 'ALLOCATE' THEN
    IF p."entryType"::text NOT IN ('PAYMENT', 'REVERSAL') THEN
      RAISE EXCEPTION 'Alokasi hanya untuk pembayaran atau pembaliknya (refund punya akunnya sendiri)' USING ERRCODE = 'check_violation';
    END IF;
    IF p."cashAccountId" IS NOT NULL THEN
      RAISE EXCEPTION 'Baris ini sudah berakun: alokasi hanya mengisi yang masih kosong (isi-sekali)' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "isActive", "openingDate" INTO acct FROM "cash_accounts" WHERE "id" = NEW."accountId";
    IF NOT FOUND OR NOT acct."isActive" THEN
      RAISE EXCEPTION 'Akun tujuan tidak ditemukan atau tidak aktif' USING ERRCODE = 'check_violation';
    END IF;
    IF p."paymentDate" < acct."openingDate" THEN
      RAISE EXCEPTION 'Tanggal baris ini mendahului saldo awal akun tujuan: ditahan, tidak ada jalur timpa' USING ERRCODE = 'check_violation';
    END IF;
    IF p."entryType"::text = 'REVERSAL' THEN
      SELECT "cashAccountId" INTO o FROM "payments" WHERE "id" = p."reversesPaymentId";
      IF o."cashAccountId" IS DISTINCT FROM NEW."accountId" THEN
        RAISE EXCEPTION 'Pembalik harus memakai akun yang sama dengan pembayaran asalnya (alokasikan yang asli lebih dulu)' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSE
    IF p."entryType"::text <> 'PAYMENT' THEN
      RAISE EXCEPTION 'Konfirmasi hanya untuk baris pembayaran' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."kind" <> 'CONFIRM_NOT_DUPLICATE' THEN
      IF p."cashAccountId" IS NULL THEN
        RAISE EXCEPTION 'Pembayaran belum berakun: alokasikan dulu' USING ERRCODE = 'check_violation';
      END IF;
      SELECT "openingDate" INTO acct FROM "cash_accounts" WHERE "id" = p."cashAccountId";
      IF NEW."kind" = 'CONFIRM_ACCOUNT' AND NEW."accountId" IS DISTINCT FROM p."cashAccountId" THEN
        RAISE EXCEPTION 'Konfirmasi rekening harus menyebut akun yang tercatat pada pembayaran' USING ERRCODE = 'check_violation';
      ELSIF NEW."kind" = 'CONFIRM_IN_OPENING' AND NOT (p."paymentDate" < acct."openingDate") THEN
        RAISE EXCEPTION 'Pembayaran tidak mendahului saldo awal akunnya' USING ERRCODE = 'check_violation';
      ELSIF NEW."kind" = 'CONFIRM_OPENING_EXCLUDES' AND p."paymentDate" <> acct."openingDate" THEN
        RAISE EXCEPTION 'Pembayaran tidak tepat pada tanggal saldo awal akunnya' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "payment_account_checks_check" BEFORE INSERT ON "payment_account_checks"
  FOR EACH ROW EXECUTE FUNCTION trg_payment_account_checks_check();

-- Pagar baris pembayaran: tetap append-only; pengecualian lama (nomor bukti potong isi-sekali) dipertahankan; BARU: akun kas/bank isi-sekali NULL → akun pada PAYMENT/REVERSAL,
-- tidak ada kolom lain yang berubah, dan baris jejak ALLOCATE yang menyebut akun yang sama WAJIB sudah ada.
CREATE OR REPLACE FUNCTION trg_payments_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD."entryType" = 'PAYMENT' AND OLD."withholdingAmount" > 0 AND OLD."withholdingRef" IS NULL
     AND NEW."withholdingRef" IS NOT NULL AND length(btrim(NEW."withholdingRef")) > 0
     AND (to_jsonb(NEW) - 'withholdingRef') = (to_jsonb(OLD) - 'withholdingRef') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND OLD."entryType"::text IN ('PAYMENT', 'REVERSAL')
     AND OLD."cashAccountId" IS NULL AND NEW."cashAccountId" IS NOT NULL
     AND (to_jsonb(NEW) - 'cashAccountId') = (to_jsonb(OLD) - 'cashAccountId')
     AND EXISTS (SELECT 1 FROM "payment_account_checks" c WHERE c."paymentId" = OLD."id" AND c."kind" = 'ALLOCATE' AND c."accountId" = NEW."cashAccountId") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% bersifat append-only: % dilarang (gunakan pembalikan/koreksi baru)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
