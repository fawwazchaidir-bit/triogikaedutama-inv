-- REFUND pembayaran invoice: uang benar-benar dikembalikan kepada pelanggan (penuh atau sebagian) — satu baris ledger pembayaran bernilai negatif
-- yang menunjuk pembayaran asal. Berbeda dengan REVERSAL (koreksi kesalahan, cermin PERSIS dan tepat satu kali), refund boleh sebagian dan berulang
-- sampai habis, dan SAH walau pembayaran asal sudah dicocokkan dengan bank (uang memang keluar): pencocokan pembayaran asal tetap menjadi riwayat,
-- refund dicocokkan ke mutasi pengembalian. Uang keluar tercatat SEKALI (di ledger pembayaran), bukan lagi sebagai pengeluaran biasa.
-- AMAN untuk data lama: hanya MENAMBAH nilai enum, kolom nullable, dan memperluas aturan/pemicu; baris yang ada tidak disentuh. Kompatibel mundur.
ALTER TYPE "PaymentEntryType" ADD VALUE 'REFUND';

ALTER TABLE "payments" ADD COLUMN "refundsPaymentId" UUID;
ALTER TABLE "payments" ADD CONSTRAINT "payments_refundsPaymentId_fkey" FOREIGN KEY ("refundsPaymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "payments_refundsPaymentId_idx" ON "payments"("refundsPaymentId");

-- Bentuk baris: PAYMENT/REVERSAL tetap seperti semula (tanpa refundsPaymentId); REFUND = negatif, menunjuk pembayaran asal, beralasan, beraku kas.
-- Dibandingkan sebagai teks karena nilai enum yang baru ditambahkan tidak boleh dipakai dalam transaksi yang sama.
ALTER TABLE "payments" DROP CONSTRAINT "payments_entry_shape";
ALTER TABLE "payments" ADD CONSTRAINT "payments_entry_shape" CHECK (
  ("entryType"::text = 'PAYMENT' AND "amount" > 0 AND "reversesPaymentId" IS NULL AND "refundsPaymentId" IS NULL
     AND "withholdingAmount" >= 0 AND "vatAmount" >= 0 AND "vatAmount" <= "amount" + "withholdingAmount")
  OR
  ("entryType"::text = 'REVERSAL' AND "amount" < 0 AND "reversesPaymentId" IS NOT NULL AND "refundsPaymentId" IS NULL
     AND "reason" IS NOT NULL AND length(btrim("reason")) > 0
     AND "withholdingAmount" <= 0 AND "vatAmount" <= 0 AND -"vatAmount" <= -"amount" - "withholdingAmount")
  OR
  ("entryType"::text = 'REFUND' AND "amount" < 0 AND "refundsPaymentId" IS NOT NULL AND "reversesPaymentId" IS NULL
     AND "reason" IS NOT NULL AND length(btrim("reason")) > 0 AND "cashAccountId" IS NOT NULL
     AND "withholdingAmount" <= 0 AND "vatAmount" <= 0 AND -"vatAmount" <= -"amount" - "withholdingAmount")
);

-- Pemicu: pembalikan = cermin persis (seperti semula) + tidak boleh bila sudah di-refund; refund = merujuk pembayaran, tidak melebihi sisa
-- (uang, PPh dipotong, PPN — kumulatif), tidak bila pembayaran sudah dibalik, tidak mendahului tanggal pembayaran asal, akun kas aktif.
CREATE OR REPLACE FUNCTION trg_payments_reversal_check() RETURNS trigger AS $$
DECLARE orig RECORD; acct_active boolean; prev RECORD;
BEGIN
  IF NEW."entryType"::text = 'REVERSAL' THEN
    SELECT "invoiceId", "amount", "entryType", "cashAccountId", "withholdingAmount", "vatAmount" INTO orig FROM "payments" WHERE "id" = NEW."reversesPaymentId" FOR UPDATE;
    IF NOT FOUND OR orig."entryType"::text <> 'PAYMENT' THEN
      RAISE EXCEPTION 'Pembalikan harus merujuk pembayaran (PAYMENT) yang ada';
    END IF;
    IF orig."invoiceId" <> NEW."invoiceId" THEN
      RAISE EXCEPTION 'Pembalikan harus berada pada invoice yang sama dengan pembayaran asal';
    END IF;
    IF NEW."amount" <> -orig."amount" OR NEW."withholdingAmount" <> -orig."withholdingAmount" OR NEW."vatAmount" <> -orig."vatAmount" THEN
      RAISE EXCEPTION 'Nominal pembalikan (uang, PPh dipotong, PPN) harus sama persis dengan pembayaran asal (berlawanan tanda)';
    END IF;
    IF NEW."cashAccountId" IS DISTINCT FROM orig."cashAccountId" THEN
      RAISE EXCEPTION 'Pembalikan harus memakai akun kas/bank yang sama dengan pembayaran asal' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "payments" WHERE "refundsPaymentId" = NEW."reversesPaymentId") THEN
      RAISE EXCEPTION 'Pembayaran ini sudah di-refund (sebagian/seluruhnya) dan tidak dapat dibalik' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."entryType"::text = 'REFUND' THEN
    SELECT "invoiceId", "amount", "entryType", "withholdingAmount", "vatAmount", "paymentDate" INTO orig FROM "payments" WHERE "id" = NEW."refundsPaymentId" FOR UPDATE;
    IF NOT FOUND OR orig."entryType"::text <> 'PAYMENT' THEN
      RAISE EXCEPTION 'Refund harus merujuk pembayaran (PAYMENT) yang ada';
    END IF;
    IF orig."invoiceId" <> NEW."invoiceId" THEN
      RAISE EXCEPTION 'Refund harus berada pada invoice yang sama dengan pembayaran asal';
    END IF;
    IF EXISTS (SELECT 1 FROM "payments" WHERE "reversesPaymentId" = NEW."refundsPaymentId") THEN
      RAISE EXCEPTION 'Pembayaran ini sudah dibalik dan tidak dapat di-refund' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."paymentDate" < orig."paymentDate" THEN
      RAISE EXCEPTION 'Tanggal refund tidak boleh mendahului tanggal pembayaran asal' USING ERRCODE = 'check_violation';
    END IF;
    SELECT COALESCE(SUM("amount"), 0) AS amt, COALESCE(SUM("withholdingAmount"), 0) AS wh, COALESCE(SUM("vatAmount"), 0) AS vat INTO prev FROM "payments" WHERE "refundsPaymentId" = NEW."refundsPaymentId";
    IF -(prev.amt + NEW."amount") > orig."amount" THEN
      RAISE EXCEPTION 'Total refund melebihi uang yang diterima pada pembayaran asal' USING ERRCODE = 'check_violation';
    END IF;
    IF -(prev.wh + NEW."withholdingAmount") > orig."withholdingAmount" THEN
      RAISE EXCEPTION 'Total PPh dipotong yang dibatalkan melebihi PPh dipotong pada pembayaran asal' USING ERRCODE = 'check_violation';
    END IF;
    IF -(prev.vat + NEW."vatAmount") > orig."vatAmount" THEN
      RAISE EXCEPTION 'Total PPN refund melebihi PPN pada pembayaran asal' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "isActive" INTO acct_active FROM "cash_accounts" WHERE "id" = NEW."cashAccountId";
    IF NOT FOUND OR NOT acct_active THEN
      RAISE EXCEPTION 'Akun kas/bank refund tidak aktif' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."cashAccountId" IS NOT NULL THEN
    SELECT "isActive" INTO acct_active FROM "cash_accounts" WHERE "id" = NEW."cashAccountId";
    IF NOT FOUND OR NOT acct_active THEN
      RAISE EXCEPTION 'Akun kas/bank penerima tidak aktif' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
