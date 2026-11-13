-- (1) PEMBALIKAN REFUND yang salah catat: baris ledger baru REFUND_REVERSAL, cermin PERSIS satu refund (nominal, PPh, PPN berlawanan tanda), tepat satu kali
--     (indeks unik reversesPaymentId yang sudah ada), menunjuk refund yang dibalik (reversesPaymentId) DAN pembayaran asal (refundsPaymentId) sehingga total
--     refund per pembayaran (jumlah semua baris yang menunjuk pembayaran itu) otomatis turun dan pembayaran dapat di-refund lagi.
-- (2) REFUND KHUSUS PPh dipotong (bukti potong dibatalkan pelanggan, tanpa uang keluar): REFUND dengan amount = 0 dan withholdingAmount < 0.
-- AMAN untuk data lama: hanya MENAMBAH nilai enum dan memperluas aturan/pemicu; baris yang ada tidak disentuh. Kompatibel mundur.
ALTER TYPE "PaymentEntryType" ADD VALUE 'REFUND_REVERSAL';

-- Nilai enum yang baru ditambahkan tidak boleh dipakai dalam transaksi yang sama → dibandingkan sebagai teks.
ALTER TABLE "payments" DROP CONSTRAINT "payments_entry_shape";
ALTER TABLE "payments" ADD CONSTRAINT "payments_entry_shape" CHECK (
  ("entryType"::text = 'PAYMENT' AND "amount" > 0 AND "reversesPaymentId" IS NULL AND "refundsPaymentId" IS NULL
     AND "withholdingAmount" >= 0 AND "vatAmount" >= 0 AND "vatAmount" <= "amount" + "withholdingAmount")
  OR
  ("entryType"::text = 'REVERSAL' AND "amount" < 0 AND "reversesPaymentId" IS NOT NULL AND "refundsPaymentId" IS NULL
     AND "reason" IS NOT NULL AND length(btrim("reason")) > 0
     AND "withholdingAmount" <= 0 AND "vatAmount" <= 0 AND -"vatAmount" <= -"amount" - "withholdingAmount")
  OR
  -- REFUND: uang keluar (amount < 0, wajib berakun kas) ATAU khusus PPh (amount = 0, PPh < 0, tanpa uang keluar)
  ("entryType"::text = 'REFUND' AND "refundsPaymentId" IS NOT NULL AND "reversesPaymentId" IS NULL
     AND "reason" IS NOT NULL AND length(btrim("reason")) > 0
     AND "withholdingAmount" <= 0 AND "vatAmount" <= 0 AND -"vatAmount" <= -"amount" - "withholdingAmount"
     AND (("amount" < 0 AND "cashAccountId" IS NOT NULL) OR ("amount" = 0 AND "withholdingAmount" < 0)))
  OR
  -- PEMBALIKAN REFUND: cermin refund (uang kembali masuk dan/atau PPh dipulihkan); menunjuk refund yang dibalik DAN pembayaran asalnya
  ("entryType"::text = 'REFUND_REVERSAL' AND "reversesPaymentId" IS NOT NULL AND "refundsPaymentId" IS NOT NULL
     AND "reason" IS NOT NULL AND length(btrim("reason")) > 0
     AND "amount" >= 0 AND "withholdingAmount" >= 0 AND ("amount" > 0 OR "withholdingAmount" > 0)
     AND "vatAmount" >= 0 AND "vatAmount" <= "amount" + "withholdingAmount"
     AND ("amount" = 0 OR "cashAccountId" IS NOT NULL))
);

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
    -- Refund yang MASIH BERLAKU (belum dibalik) menghalangi pembalikan pembayaran; bila semua refund sudah dibalik (neto 0) pembayaran boleh dibalik.
    IF EXISTS (SELECT 1 FROM "payments" r WHERE r."refundsPaymentId" = NEW."reversesPaymentId" AND r."entryType"::text = 'REFUND'
               AND NOT EXISTS (SELECT 1 FROM "payments" v WHERE v."reversesPaymentId" = r."id")) THEN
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
    -- Jumlah semua baris yang menunjuk pembayaran ini (refund negatif + pembalikan refund positif) = refund NETO.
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
    IF NEW."amount" < 0 THEN
      SELECT "isActive" INTO acct_active FROM "cash_accounts" WHERE "id" = NEW."cashAccountId";
      IF NOT FOUND OR NOT acct_active THEN
        RAISE EXCEPTION 'Akun kas/bank refund tidak aktif' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSIF NEW."entryType"::text = 'REFUND_REVERSAL' THEN
    SELECT "invoiceId", "amount", "entryType", "cashAccountId", "withholdingAmount", "vatAmount", "refundsPaymentId" INTO orig FROM "payments" WHERE "id" = NEW."reversesPaymentId" FOR UPDATE;
    IF NOT FOUND OR orig."entryType"::text <> 'REFUND' THEN
      RAISE EXCEPTION 'Pembalikan refund harus merujuk refund (REFUND) yang ada';
    END IF;
    IF orig."invoiceId" <> NEW."invoiceId" THEN
      RAISE EXCEPTION 'Pembalikan refund harus berada pada invoice yang sama dengan refund asal';
    END IF;
    IF NEW."refundsPaymentId" IS DISTINCT FROM orig."refundsPaymentId" THEN
      RAISE EXCEPTION 'Pembalikan refund harus menunjuk pembayaran yang sama dengan refund asal';
    END IF;
    IF NEW."amount" <> -orig."amount" OR NEW."withholdingAmount" <> -orig."withholdingAmount" OR NEW."vatAmount" <> -orig."vatAmount" THEN
      RAISE EXCEPTION 'Nominal pembalikan refund (uang, PPh dipotong, PPN) harus sama persis dengan refund asal (berlawanan tanda)';
    END IF;
    IF NEW."cashAccountId" IS DISTINCT FROM orig."cashAccountId" THEN
      RAISE EXCEPTION 'Pembalikan refund harus memakai akun kas/bank yang sama dengan refund asal' USING ERRCODE = 'check_violation';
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
