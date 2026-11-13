-- Tahap 1 (akun wajib + DP di draft + catatan pembayaran):
--  (1) kolom baru pada invoices: rincian DP yang DITERIMA (tanggal, akun, metode, referensi, bukti, PPh, konfirmasi tanggal saldo awal) dan "Catatan pembayaran"
--      yang dicetak. Semua nullable/berdefault: invoice lama tidak berubah dan PDF-nya tidak berubah.
--  (2) pembayaran BARU wajib berakun kas/bank aktif dan tidak bertanggal sebelum saldo awal akun (dijaga trigger; baris lama tanpa akun tidak disentuh).
--  (3) kolom baru dibekukan setelah diajukan/terbit oleh trigger invoices (isi yang disetujui = yang diajukan).
ALTER TABLE "invoices"
  ADD COLUMN "dpReceivedDate" DATE,
  ADD COLUMN "dpCashAccountId" UUID,
  ADD COLUMN "dpMethod" TEXT,
  ADD COLUMN "dpReference" TEXT,
  ADD COLUMN "dpProofFileId" UUID,
  ADD COLUMN "dpWithholdingAmount" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "dpWithholdingRef" TEXT,
  ADD COLUMN "dpOpeningConfirmed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "paymentNote" TEXT;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_dpCashAccountId_fkey" FOREIGN KEY ("dpCashAccountId") REFERENCES "cash_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_dpProofFileId_fkey" FOREIGN KEY ("dpProofFileId") REFERENCES "stored_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_dp_withholding" CHECK ("dpWithholdingAmount" >= 0 AND "dpWithholdingAmount" <= "downPaymentAmount" AND ("dpWithholdingRef" IS NULL OR "dpWithholdingAmount" > 0));

CREATE OR REPLACE FUNCTION trg_invoices_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'Invoice % berstatus % dan tidak boleh dihapus (batalkan/tarik kembali, jangan hapus)', COALESCE(OLD."number", '(draft)'), OLD."status"
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;

  -- ── DRAFT: bebas diedit ──
  IF OLD."status" = 'DRAFT' THEN
    IF NEW."status" = 'CANCELLED' THEN
      RAISE EXCEPTION 'Draft tidak dapat dibatalkan; hapus draft atau terbitkan terlebih dahulu'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- ── SUBMITTED: menunggu verifikasi ──
  IF OLD."status" = 'SUBMITTED' THEN
    IF NEW."status" = 'CANCELLED' THEN
      RAISE EXCEPTION 'Invoice yang sedang menunggu verifikasi tidak dapat dibatalkan; setujui atau kembalikan'
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."status" = 'DRAFT' THEN
      RETURN NEW; -- dikembalikan penyetuju / ditarik pengaju
    END IF;
    IF NEW."invoiceDate"          IS DISTINCT FROM OLD."invoiceDate"
    OR NEW."paymentMethod"        IS DISTINCT FROM OLD."paymentMethod"
    OR NEW."paymentTermDays"      IS DISTINCT FROM OLD."paymentTermDays"
    OR NEW."dueDateBasis"         IS DISTINCT FROM OLD."dueDateBasis"
    OR NEW."dueDate"              IS DISTINCT FROM OLD."dueDate"
    OR NEW."customerId"           IS DISTINCT FROM OLD."customerId"
    OR NEW."grossAmount"          IS DISTINCT FROM OLD."grossAmount"
    OR NEW."discountAmount"       IS DISTINCT FROM OLD."discountAmount"
    OR NEW."extraDiscountAmount"  IS DISTINCT FROM OLD."extraDiscountAmount"
    OR NEW."subtotalAmount"       IS DISTINCT FROM OLD."subtotalAmount"
    OR NEW."taxBaseAmount"        IS DISTINCT FROM OLD."taxBaseAmount"
    OR NEW."taxAmount"            IS DISTINCT FROM OLD."taxAmount"
    OR NEW."transportAmount"      IS DISTINCT FROM OLD."transportAmount"
    OR NEW."adminAmount"          IS DISTINCT FROM OLD."adminAmount"
    OR NEW."surchargeAmount"      IS DISTINCT FROM OLD."surchargeAmount"
    OR NEW."totalAmount"          IS DISTINCT FROM OLD."totalAmount"
    OR NEW."downPaymentAmount"    IS DISTINCT FROM OLD."downPaymentAmount"
    OR NEW."dpReceivedDate" IS DISTINCT FROM OLD."dpReceivedDate"
    OR NEW."dpCashAccountId" IS DISTINCT FROM OLD."dpCashAccountId"
    OR NEW."dpMethod" IS DISTINCT FROM OLD."dpMethod"
    OR NEW."dpReference" IS DISTINCT FROM OLD."dpReference"
    OR NEW."dpProofFileId" IS DISTINCT FROM OLD."dpProofFileId"
    OR NEW."dpWithholdingAmount" IS DISTINCT FROM OLD."dpWithholdingAmount"
    OR NEW."dpWithholdingRef" IS DISTINCT FROM OLD."dpWithholdingRef"
    OR NEW."dpOpeningConfirmed" IS DISTINCT FROM OLD."dpOpeningConfirmed"
    OR NEW."paymentNote" IS DISTINCT FROM OLD."paymentNote"
    OR NEW."createdById"          IS DISTINCT FROM OLD."createdById"
    OR NEW."submittedById"        IS DISTINCT FROM OLD."submittedById"
    OR NEW."submittedAt"          IS DISTINCT FROM OLD."submittedAt"
    THEN
      IF NEW."status" = 'ISSUED' THEN
        RAISE EXCEPTION 'Isi yang disetujui harus sama dengan yang diajukan; kembalikan ke staff bila ada perubahan'
          USING ERRCODE = 'restrict_violation';
      END IF;
      RAISE EXCEPTION 'Invoice sedang menunggu verifikasi: isi/nilai terkunci (tarik kembali ke draft terlebih dahulu)'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW; -- SUBMITTED→SUBMITTED (hanya catatan internal dsb.) atau SUBMITTED→ISSUED dengan nilai yang sama
  END IF;

  -- ── Mulai di sini invoice sudah ISSUED atau CANCELLED ──
  IF NEW."status" IN ('DRAFT', 'SUBMITTED') THEN
    RAISE EXCEPTION 'Invoice terbit tidak dapat dikembalikan menjadi draft' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" = 'CANCELLED' AND NEW."status" <> 'CANCELLED' THEN
    RAISE EXCEPTION 'Invoice batal tidak dapat diaktifkan kembali (buat invoice baru)' USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW."number"               IS DISTINCT FROM OLD."number"
  OR NEW."numberScope"          IS DISTINCT FROM OLD."numberScope"
  OR NEW."numberSeq"            IS DISTINCT FROM OLD."numberSeq"
  OR NEW."invoiceDate"          IS DISTINCT FROM OLD."invoiceDate"
  OR NEW."paymentMethod"        IS DISTINCT FROM OLD."paymentMethod"
  OR NEW."paymentTermDays"      IS DISTINCT FROM OLD."paymentTermDays"
  OR NEW."dueDateBasis"         IS DISTINCT FROM OLD."dueDateBasis"
  OR NEW."dueDate"              IS DISTINCT FROM OLD."dueDate"
  OR NEW."reference"            IS DISTINCT FROM OLD."reference"
  OR NEW."remark"               IS DISTINCT FROM OLD."remark"
  OR NEW."customerId"           IS DISTINCT FROM OLD."customerId"
  OR NEW."customerNameSnapshot" IS DISTINCT FROM OLD."customerNameSnapshot"
  OR NEW."customerSnapshot"     IS DISTINCT FROM OLD."customerSnapshot"
  OR NEW."bankAccountId"        IS DISTINCT FROM OLD."bankAccountId"
  OR NEW."bankLabel"            IS DISTINCT FROM OLD."bankLabel"
  OR NEW."bankAccountNumber"    IS DISTINCT FROM OLD."bankAccountNumber"
  OR NEW."bankAccountName"      IS DISTINCT FROM OLD."bankAccountName"
  OR NEW."grossAmount"          IS DISTINCT FROM OLD."grossAmount"
  OR NEW."discountAmount"       IS DISTINCT FROM OLD."discountAmount"
  OR NEW."extraDiscountAmount"  IS DISTINCT FROM OLD."extraDiscountAmount"
  OR NEW."subtotalAmount"       IS DISTINCT FROM OLD."subtotalAmount"
  OR NEW."taxBaseAmount"        IS DISTINCT FROM OLD."taxBaseAmount"
  OR NEW."taxAmount"            IS DISTINCT FROM OLD."taxAmount"
  OR NEW."transportAmount"      IS DISTINCT FROM OLD."transportAmount"
  OR NEW."adminAmount"          IS DISTINCT FROM OLD."adminAmount"
  OR NEW."surchargeAmount"      IS DISTINCT FROM OLD."surchargeAmount"
  OR NEW."totalAmount"          IS DISTINCT FROM OLD."totalAmount"
  OR NEW."downPaymentAmount"    IS DISTINCT FROM OLD."downPaymentAmount"
  OR NEW."dpReceivedDate" IS DISTINCT FROM OLD."dpReceivedDate"
  OR NEW."dpCashAccountId" IS DISTINCT FROM OLD."dpCashAccountId"
  OR NEW."dpMethod" IS DISTINCT FROM OLD."dpMethod"
  OR NEW."dpReference" IS DISTINCT FROM OLD."dpReference"
  OR NEW."dpProofFileId" IS DISTINCT FROM OLD."dpProofFileId"
  OR NEW."dpWithholdingAmount" IS DISTINCT FROM OLD."dpWithholdingAmount"
  OR NEW."dpWithholdingRef" IS DISTINCT FROM OLD."dpWithholdingRef"
  OR NEW."dpOpeningConfirmed" IS DISTINCT FROM OLD."dpOpeningConfirmed"
  OR NEW."paymentNote" IS DISTINCT FROM OLD."paymentNote"
  OR NEW."taxSnapshot"          IS DISTINCT FROM OLD."taxSnapshot"
  OR NEW."companySnapshot"      IS DISTINCT FROM OLD."companySnapshot"
  OR NEW."displaySnapshot"      IS DISTINCT FROM OLD."displaySnapshot"
  OR NEW."issuedAt"             IS DISTINCT FROM OLD."issuedAt"
  OR NEW."issuedById"           IS DISTINCT FROM OLD."issuedById"
  OR NEW."submittedAt"          IS DISTINCT FROM OLD."submittedAt"
  OR NEW."submittedById"        IS DISTINCT FROM OLD."submittedById"
  OR NEW."rejectedAt"           IS DISTINCT FROM OLD."rejectedAt"
  OR NEW."rejectedById"         IS DISTINCT FROM OLD."rejectedById"
  OR NEW."rejectionReason"      IS DISTINCT FROM OLD."rejectionReason"
  OR NEW."replacesInvoiceId"    IS DISTINCT FROM OLD."replacesInvoiceId"
  OR NEW."duplicatedFromId"     IS DISTINCT FROM OLD."duplicatedFromId"
  OR NEW."createdById"          IS DISTINCT FROM OLD."createdById"
  OR NEW."createdAt"            IS DISTINCT FROM OLD."createdAt"
  THEN
    RAISE EXCEPTION 'Invoice % sudah terbit: isi/nilai/snapshot tidak boleh diubah (gunakan pembatalan dan terbitkan ulang)', OLD."number"
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF OLD."status" = 'CANCELLED' AND (
       NEW."paidAmount" IS DISTINCT FROM OLD."paidAmount"
    OR NEW."balanceAmount" IS DISTINCT FROM OLD."balanceAmount"
    OR NEW."paymentStatus" IS DISTINCT FROM OLD."paymentStatus"
    OR NEW."cancelledAt" IS DISTINCT FROM OLD."cancelledAt"
    OR NEW."cancelledById" IS DISTINCT FROM OLD."cancelledById"
    OR NEW."cancelReason" IS DISTINCT FROM OLD."cancelReason"
  ) THEN
    RAISE EXCEPTION 'Invoice % sudah dibatalkan dan tidak boleh diubah lagi', OLD."number"
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_payments_reversal_check() RETURNS trigger AS $$
DECLARE orig RECORD; acct RECORD; prev RECORD;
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
      SELECT "isActive", "openingDate" INTO acct FROM "cash_accounts" WHERE "id" = NEW."cashAccountId";
      IF NOT FOUND OR NOT acct."isActive" THEN
        RAISE EXCEPTION 'Akun kas/bank refund tidak aktif' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW."paymentDate" < acct."openingDate" THEN
        RAISE EXCEPTION 'Tanggal refund mendahului saldo awal akun kas/bank' USING ERRCODE = 'check_violation';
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
  ELSIF NEW."entryType"::text = 'PAYMENT' THEN
    -- Pembayaran BARU wajib berakun kas/bank yang aktif dan tidak bertanggal sebelum saldo awal akun (pembayaran lama tanpa akun tidak disentuh:
    -- aturan ini hanya berlaku pada INSERT). Akun default hanyalah saran di layar; server tidak memilihkan diam-diam.
    IF NEW."cashAccountId" IS NULL THEN
      RAISE EXCEPTION 'Akun kas/bank penerima wajib diisi untuk pembayaran baru' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "isActive", "openingDate" INTO acct FROM "cash_accounts" WHERE "id" = NEW."cashAccountId";
    IF NOT FOUND OR NOT acct."isActive" THEN
      RAISE EXCEPTION 'Akun kas/bank penerima tidak aktif' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."paymentDate" < acct."openingDate" THEN
      RAISE EXCEPTION 'Tanggal pembayaran mendahului saldo awal akun kas/bank penerima' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
