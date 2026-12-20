-- ═══════════ Buku akrual WP-05 — nota kredit (docs/RENCANA-AKRUAL.md §8 WP-05; K-5) ═══════════
-- Migrasi ADITIF: enum baru, tabel baru, trigger baru. Tabel invoices/payments dan trigger lamanya TIDAK diubah.
-- Satu-satunya pagar baru pada tabel lama: constraint trigger `payments_credit_notes` (diperiksa saat COMMIT) yang mewajibkan nota kredit
-- dibuat/dibatalkan DALAM TRANSAKSI refund / pembalikan refund yang sama (refund bertanggal ≥ tanggal mulai buku akrual dan ≥ tanggal invoice),
-- serta menolak pembayaran yang membuat pembayaran bersih + nota kredit terbit > total invoice.
-- Keputusan pimpinan 7 Des 2026: (1) pembatalan nota kredit = jurnal balik bertanggal pembatalan; (2) refund bertanggal sebelum tanggal invoice
-- tidak membuat nota kredit (pengembalian uang muka); (3) nota kredit tanpa refund ≤ sisa tagihan setelah nota kredit; (4) backfill idempoten.

-- CreateEnum
CREATE TYPE "CreditNoteStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'ISSUED', 'CANCELLED');

-- CreateTable
CREATE TABLE "credit_notes" (
    "id" UUID NOT NULL,
    "number" TEXT,
    "numberScope" TEXT,
    "numberSeq" INTEGER,
    "invoiceId" UUID NOT NULL,
    "creditNoteDate" DATE NOT NULL,
    "amount" BIGINT NOT NULL,
    "vatAmount" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "CreditNoteStatus" NOT NULL DEFAULT 'DRAFT',
    "refundPaymentId" UUID,
    "cancelPaymentId" UUID,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "submittedAt" TIMESTAMP(3),
    "submittedById" UUID,
    "returnedAt" TIMESTAMP(3),
    "returnedById" UUID,
    "returnReason" TEXT,
    "issuedAt" TIMESTAMP(3),
    "issuedById" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" UUID,
    "cancelReason" TEXT,
    "cancelDate" DATE,
    "requestKey" UUID,
    "requestHash" TEXT,

    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_note_number_sequences" (
    "scopeKey" TEXT NOT NULL,
    "nextValue" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "credit_note_number_sequences_pkey" PRIMARY KEY ("scopeKey")
);

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_number_key" ON "credit_notes"("number");

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_refundPaymentId_key" ON "credit_notes"("refundPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_cancelPaymentId_key" ON "credit_notes"("cancelPaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "credit_notes_requestKey_key" ON "credit_notes"("requestKey");

-- CreateIndex
CREATE INDEX "credit_notes_invoiceId_idx" ON "credit_notes"("invoiceId");

-- CreateIndex
CREATE INDEX "credit_notes_status_creditNoteDate_idx" ON "credit_notes"("status", "creditNoteDate");

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_refundPaymentId_fkey" FOREIGN KEY ("refundPaymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_cancelPaymentId_fkey" FOREIGN KEY ("cancelPaymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_returnedById_fkey" FOREIGN KEY ("returnedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Bentuk data (CHECK) ───
ALTER TABLE "credit_notes"
  ADD CONSTRAINT "credit_notes_amounts" CHECK ("amount" > 0 AND "vatAmount" >= 0 AND "vatAmount" <= "amount"),
  ADD CONSTRAINT "credit_notes_reason" CHECK (length(btrim("reason")) > 0),
  -- Nomor ada tepat bila sudah terbit.
  ADD CONSTRAINT "credit_notes_number_by_status" CHECK (
    ("status" IN ('DRAFT', 'SUBMITTED') AND "number" IS NULL AND "numberScope" IS NULL AND "numberSeq" IS NULL AND "issuedAt" IS NULL AND "issuedById" IS NULL)
    OR ("status" IN ('ISSUED', 'CANCELLED') AND "number" IS NOT NULL AND "numberScope" IS NOT NULL AND "numberSeq" >= 1 AND "issuedAt" IS NOT NULL AND "issuedById" IS NOT NULL)
  ),
  ADD CONSTRAINT "credit_notes_cancel_shape" CHECK (
    ("status" <> 'CANCELLED' AND "cancelledAt" IS NULL AND "cancelledById" IS NULL AND "cancelReason" IS NULL AND "cancelDate" IS NULL AND "cancelPaymentId" IS NULL)
    OR ("status" = 'CANCELLED' AND "cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL AND "cancelDate" IS NOT NULL
        AND "cancelReason" IS NOT NULL AND length(btrim("cancelReason")) > 0
        AND ("cancelPaymentId" IS NULL OR "refundPaymentId" IS NOT NULL))
  ),
  -- Nota kredit hasil refund tidak pernah menjadi draft/diajukan.
  ADD CONSTRAINT "credit_notes_refund_issued" CHECK ("refundPaymentId" IS NULL OR "status" IN ('ISSUED', 'CANCELLED'));

ALTER TABLE "credit_note_number_sequences" ADD CONSTRAINT "credit_note_number_sequences_next" CHECK ("nextValue" >= 1);

-- ─── Hapus: hanya draft ───
CREATE FUNCTION trg_credit_notes_delete_guard() RETURNS trigger AS $$
BEGIN
  IF OLD."status"::text <> 'DRAFT' THEN
    RAISE EXCEPTION 'Nota kredit % berstatus % dan tidak boleh dihapus (yang terbit hanya dapat dibatalkan)', COALESCE(OLD."number", 'draft'), OLD."status" USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "credit_notes_delete_guard" BEFORE DELETE ON "credit_notes" FOR EACH ROW EXECUTE FUNCTION trg_credit_notes_delete_guard();

-- ─── Status, isi beku, dan aturan nilai ───
-- Transisi sah: DRAFT→SUBMITTED, SUBMITTED→DRAFT (tarik/kembalikan), DRAFT/SUBMITTED→ISSUED, ISSUED→CANCELLED. CANCELLED final.
-- Isi (invoice, tanggal, nilai, alasan, refund, pembuat, kunci permintaan) beku sejak SUBMITTED; PPN hanya berubah saat terbit (dihitung ulang kumulatif).
-- Saat TERBIT (baru maupun transisi): invoice terbit, tanggal ≥ tanggal mulai buku akrual & ≥ tanggal invoice, buku belum ditutup,
--   Σ nota kredit terbit ≤ total invoice, Σ PPN ≤ pajak invoice; tanpa refund: ≤ sisa tagihan setelah nota kredit dan PPN = rumus kumulatif;
--   dengan refund: cermin persis baris REFUND (nilai, PPh, PPN, tanggal) pada invoice yang sama.
-- Saat BATAL: tanpa refund hanya bila invoice masih terbit; dengan refund hanya bila refund sudah dibalik (REFUND_REVERSAL), bertanggal = pembalikan itu.
-- Backfill (fungsi `backfill_refund_credit_notes`) melewati pemeriksaan kunci buku melalui pengaturan transaksi `fms.credit_note_backfill`.
CREATE FUNCTION trg_credit_notes_check() RETURNS trigger AS $$
DECLARE
  inv RECORD; accrual_start date; lock_date date; r RECORD; rev RECORD;
  other_amt bigint; other_vat bigint; paid_amt bigint; paid_vat bigint;
  after_amt bigint; target bigint; expected_vat bigint; cap bigint;
  old_status text; new_status text; becoming_issued boolean; becoming_cancelled boolean;
  backfill boolean := COALESCE(current_setting('fms.credit_note_backfill', true), '') = 'on';
BEGIN
  new_status := NEW."status"::text;
  old_status := CASE WHEN TG_OP = 'UPDATE' THEN OLD."status"::text ELSE NULL END;

  IF TG_OP = 'INSERT' THEN
    IF NOT (new_status = 'DRAFT' OR (new_status = 'ISSUED' AND NEW."refundPaymentId" IS NOT NULL)) THEN
      RAISE EXCEPTION 'Nota kredit baru harus berstatus DRAFT (kecuali yang dibuat otomatis oleh refund)' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF old_status <> new_status AND NOT (
         (old_status = 'DRAFT' AND new_status IN ('SUBMITTED', 'ISSUED'))
      OR (old_status = 'SUBMITTED' AND new_status IN ('DRAFT', 'ISSUED'))
      OR (old_status = 'ISSUED' AND new_status = 'CANCELLED')) THEN
      RAISE EXCEPTION 'Nota kredit %: perubahan status % → % tidak diizinkan', COALESCE(OLD."number", 'draft'), old_status, new_status USING ERRCODE = 'restrict_violation';
    END IF;
    IF old_status <> 'DRAFT' AND (
         NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId" OR NEW."creditNoteDate" IS DISTINCT FROM OLD."creditNoteDate"
      OR NEW."amount" IS DISTINCT FROM OLD."amount" OR NEW."reason" IS DISTINCT FROM OLD."reason"
      OR NEW."refundPaymentId" IS DISTINCT FROM OLD."refundPaymentId" OR NEW."createdById" IS DISTINCT FROM OLD."createdById"
      OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR NEW."requestKey" IS DISTINCT FROM OLD."requestKey"
      OR NEW."requestHash" IS DISTINCT FROM OLD."requestHash") THEN
      RAISE EXCEPTION 'Nota kredit % sudah diajukan/terbit: isi tidak boleh diubah', COALESCE(OLD."number", 'draft') USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW."refundPaymentId" IS DISTINCT FROM OLD."refundPaymentId" THEN
      RAISE EXCEPTION 'Nota kredit: rujukan refund tidak boleh diubah' USING ERRCODE = 'restrict_violation';
    END IF;
    IF old_status IN ('ISSUED', 'CANCELLED') AND (
         NEW."vatAmount" IS DISTINCT FROM OLD."vatAmount" OR NEW."number" IS DISTINCT FROM OLD."number"
      OR NEW."numberScope" IS DISTINCT FROM OLD."numberScope" OR NEW."numberSeq" IS DISTINCT FROM OLD."numberSeq"
      OR NEW."issuedAt" IS DISTINCT FROM OLD."issuedAt" OR NEW."issuedById" IS DISTINCT FROM OLD."issuedById"
      OR NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" OR NEW."submittedById" IS DISTINCT FROM OLD."submittedById"
      OR NEW."returnedAt" IS DISTINCT FROM OLD."returnedAt" OR NEW."returnedById" IS DISTINCT FROM OLD."returnedById"
      OR NEW."returnReason" IS DISTINCT FROM OLD."returnReason") THEN
      RAISE EXCEPTION 'Nota kredit % sudah terbit: nomor/nilai/riwayat tidak boleh diubah', OLD."number" USING ERRCODE = 'restrict_violation';
    END IF;
    IF old_status = 'CANCELLED' AND (
         NEW."cancelledAt" IS DISTINCT FROM OLD."cancelledAt" OR NEW."cancelledById" IS DISTINCT FROM OLD."cancelledById"
      OR NEW."cancelReason" IS DISTINCT FROM OLD."cancelReason" OR NEW."cancelDate" IS DISTINCT FROM OLD."cancelDate"
      OR NEW."cancelPaymentId" IS DISTINCT FROM OLD."cancelPaymentId") THEN
      RAISE EXCEPTION 'Nota kredit % sudah dibatalkan dan tidak dapat diubah', OLD."number" USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  becoming_issued := new_status = 'ISSUED' AND (TG_OP = 'INSERT' OR old_status <> 'ISSUED');
  becoming_cancelled := TG_OP = 'UPDATE' AND new_status = 'CANCELLED' AND old_status = 'ISSUED';

  -- Isi yang masih dapat berubah (draft) atau baru terbit: invoice, tanggal mulai buku akrual, tanggal invoice.
  IF TG_OP = 'INSERT' OR becoming_issued OR old_status = 'DRAFT' THEN
    SELECT i."status"::text AS status, i."invoiceDate", i."totalAmount", i."taxAmount", i."number" INTO inv
      FROM "invoices" i WHERE i."id" = NEW."invoiceId" FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Nota kredit: invoice tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
    IF NEW."refundPaymentId" IS NULL AND inv.status <> 'ISSUED' THEN
      RAISE EXCEPTION 'Nota kredit hanya untuk invoice terbit (invoice % berstatus %)', COALESCE(inv."number", 'draft'), inv.status USING ERRCODE = 'check_violation';
    END IF;
    SELECT "accrualStartDate" INTO accrual_start FROM "company_settings" WHERE "id" = 1;
    IF accrual_start IS NULL THEN
      RAISE EXCEPTION 'Nota kredit belum dapat dibuat: buku akrual belum diaktifkan' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."creditNoteDate" < accrual_start THEN
      RAISE EXCEPTION 'Nota kredit tidak boleh bertanggal sebelum buku akrual dimulai (%)', accrual_start USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."creditNoteDate" < inv."invoiceDate" THEN
      RAISE EXCEPTION 'Nota kredit tidak boleh bertanggal sebelum tanggal invoice (%)', inv."invoiceDate" USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF becoming_issued THEN
    IF NOT backfill THEN
      PERFORM pg_advisory_xact_lock_shared(hashtext('books_lock'));
      SELECT "booksLockedThrough" INTO lock_date FROM "company_settings" WHERE "id" = 1;
      IF lock_date IS NOT NULL AND NEW."creditNoteDate" <= lock_date THEN
        RAISE EXCEPTION 'Buku sudah ditutup sampai %: nota kredit bertanggal % tidak dapat diterbitkan', lock_date, NEW."creditNoteDate" USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    SELECT COALESCE(sum("amount"), 0), COALESCE(sum("vatAmount"), 0) INTO other_amt, other_vat
      FROM "credit_notes" WHERE "invoiceId" = NEW."invoiceId" AND "status" = 'ISSUED' AND "id" <> NEW."id";
    IF other_amt + NEW."amount" > inv."totalAmount" THEN
      RAISE EXCEPTION 'Nota kredit: jumlah nota kredit terbit (%) melebihi total invoice (%)', other_amt + NEW."amount", inv."totalAmount" USING ERRCODE = 'check_violation';
    END IF;
    IF other_vat + NEW."vatAmount" > inv."taxAmount" THEN
      RAISE EXCEPTION 'Nota kredit: jumlah PPN nota kredit (%) melebihi pajak invoice (%)', other_vat + NEW."vatAmount", inv."taxAmount" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."refundPaymentId" IS NULL THEN
      SELECT COALESCE(sum("amount" + "withholdingAmount"), 0), COALESCE(sum("vatAmount"), 0) INTO paid_amt, paid_vat
        FROM "payments" WHERE "invoiceId" = NEW."invoiceId";
      IF paid_amt + other_amt + NEW."amount" > inv."totalAmount" THEN
        RAISE EXCEPTION 'Nota kredit melebihi sisa tagihan setelah nota kredit (%)', inv."totalAmount" - paid_amt - other_amt USING ERRCODE = 'check_violation';
      END IF;
      -- PPN kumulatif proporsional (sama dengan vatForPayment, src/lib/accounting/tax.ts): pembayaran bersih + nota kredit = "terlunasi".
      IF inv."taxAmount" <= 0 OR inv."totalAmount" <= 0 THEN
        expected_vat := 0;
      ELSE
        after_amt := paid_amt + other_amt + NEW."amount";
        target := CASE WHEN after_amt >= inv."totalAmount" THEN inv."taxAmount" ELSE (after_amt * inv."taxAmount") / inv."totalAmount" END;
        expected_vat := target - (paid_vat + other_vat);
        cap := LEAST(NEW."amount", inv."taxAmount" - (paid_vat + other_vat));
        IF expected_vat > cap THEN expected_vat := cap; END IF;
        IF expected_vat < 0 THEN expected_vat := 0; END IF;
      END IF;
      IF NEW."vatAmount" <> expected_vat THEN
        RAISE EXCEPTION 'Nota kredit: PPN % tidak sesuai perhitungan kumulatif (%)', NEW."vatAmount", expected_vat USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      SELECT p."entryType"::text AS kind, p."invoiceId", p."amount", p."withholdingAmount", p."vatAmount", p."paymentDate" INTO r
        FROM "payments" p WHERE p."id" = NEW."refundPaymentId";
      IF NOT FOUND OR r.kind <> 'REFUND' OR r."invoiceId" <> NEW."invoiceId" THEN
        RAISE EXCEPTION 'Nota kredit: rujukan refund tidak valid' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW."amount" <> -(r."amount" + r."withholdingAmount") OR NEW."vatAmount" <> -r."vatAmount" OR NEW."creditNoteDate" <> r."paymentDate" THEN
        RAISE EXCEPTION 'Nota kredit refund harus sama persis dengan refund-nya (nilai, PPN, tanggal)' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;

  IF becoming_cancelled THEN
    IF NEW."cancelDate" < NEW."creditNoteDate" THEN
      RAISE EXCEPTION 'Nota kredit: tanggal pembatalan tidak boleh sebelum tanggal nota kredit' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."refundPaymentId" IS NULL THEN
      IF NEW."cancelPaymentId" IS NOT NULL THEN
        RAISE EXCEPTION 'Nota kredit tanpa refund tidak dapat dibatalkan oleh pembalikan pembayaran' USING ERRCODE = 'check_violation';
      END IF;
      SELECT i."status"::text AS status, i."number" INTO inv FROM "invoices" i WHERE i."id" = NEW."invoiceId" FOR UPDATE;
      IF inv.status <> 'ISSUED' THEN
        RAISE EXCEPTION 'Nota kredit tidak dapat dibatalkan: invoice % sudah dibatalkan', inv."number" USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      SELECT p."id", p."paymentDate" INTO rev FROM "payments" p
       WHERE p."reversesPaymentId" = NEW."refundPaymentId" AND p."entryType"::text = 'REFUND_REVERSAL';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Nota kredit dari refund hanya batal bersama pembalikan refund-nya (refund masih aktif)' USING ERRCODE = 'check_violation';
      END IF;
      IF NEW."cancelPaymentId" IS DISTINCT FROM rev."id" OR NEW."cancelDate" <> rev."paymentDate" THEN
        RAISE EXCEPTION 'Nota kredit refund: pembatalan harus merujuk pembalikan refund-nya dan bertanggal sama' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    IF NOT backfill THEN
      PERFORM pg_advisory_xact_lock_shared(hashtext('books_lock'));
      SELECT "booksLockedThrough" INTO lock_date FROM "company_settings" WHERE "id" = 1;
      IF lock_date IS NOT NULL AND NEW."cancelDate" <= lock_date THEN
        RAISE EXCEPTION 'Buku sudah ditutup sampai %: pembatalan nota kredit bertanggal % ditolak', lock_date, NEW."cancelDate" USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "credit_notes_check" BEFORE INSERT OR UPDATE ON "credit_notes" FOR EACH ROW EXECUTE FUNCTION trg_credit_notes_check();

-- ─── Refund ↔ nota kredit dalam SATU transaksi (diperiksa saat COMMIT) ───
-- REFUND bertanggal ≥ tanggal mulai buku akrual dan ≥ tanggal invoice wajib punya nota kredit; REFUND_REVERSAL wajib membatalkan nota kredit refund-nya;
-- PAYMENT tidak boleh membuat pembayaran bersih + nota kredit terbit > total invoice.
CREATE FUNCTION trg_payments_credit_notes() RETURNS trigger AS $$
DECLARE accrual_start date; inv_date date; p RECORD;
BEGIN
  SELECT "accrualStartDate" INTO accrual_start FROM "company_settings" WHERE "id" = 1;
  IF NEW."entryType"::text = 'REFUND' THEN
    IF accrual_start IS NULL OR NEW."paymentDate" < accrual_start THEN RETURN NULL; END IF;
    SELECT "invoiceDate" INTO inv_date FROM "invoices" WHERE "id" = NEW."invoiceId";
    IF NEW."paymentDate" < inv_date THEN RETURN NULL; END IF; -- pengembalian uang muka sebelum tanggal invoice: tanpa nota kredit
    IF NOT EXISTS (SELECT 1 FROM "credit_notes" c WHERE c."refundPaymentId" = NEW."id") THEN
      RAISE EXCEPTION 'Nota kredit wajib dibuat bersama refund bertanggal % (buku akrual dimulai %)', NEW."paymentDate", accrual_start USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."entryType"::text = 'REFUND_REVERSAL' THEN
    IF EXISTS (SELECT 1 FROM "credit_notes" c WHERE c."refundPaymentId" = NEW."reversesPaymentId"
                AND (c."status"::text <> 'CANCELLED' OR c."cancelPaymentId" IS DISTINCT FROM NEW."id")) THEN
      RAISE EXCEPTION 'Nota kredit refund ini wajib dibatalkan bersama pembalikan refund-nya' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."entryType"::text = 'PAYMENT' THEN
    -- Pembayaran baru tidak boleh membuat pembayaran bersih + nota kredit terbit melebihi total invoice (nota kredit sudah mengurangi tagihan).
    IF EXISTS (SELECT 1 FROM "credit_notes" c WHERE c."invoiceId" = NEW."invoiceId" AND c."status"::text = 'ISSUED') THEN
      SELECT i."totalAmount" AS total,
             (SELECT COALESCE(SUM(x."amount" + x."withholdingAmount"), 0) FROM "payments" x WHERE x."invoiceId" = NEW."invoiceId") AS paid,
             (SELECT COALESCE(SUM(c."amount"), 0) FROM "credit_notes" c WHERE c."invoiceId" = NEW."invoiceId" AND c."status"::text = 'ISSUED') AS credited
        INTO p FROM "invoices" i WHERE i."id" = NEW."invoiceId";
      IF p.paid + p.credited > p.total THEN
        RAISE EXCEPTION 'Nota kredit: pembayaran melebihi sisa tagihan setelah nota kredit (dibayar % + nota kredit % > total %)', p.paid, p.credited, p.total USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "payments_credit_notes" AFTER INSERT ON "payments"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."entryType"::text IN ('PAYMENT', 'REFUND', 'REFUND_REVERSAL'))
  EXECUTE FUNCTION trg_payments_credit_notes();

-- ─── Backfill idempoten (G0-7): nota kredit untuk refund ≥ tanggal mulai buku akrual yang belum punya ───
-- Dipanggil di sini, oleh skrip `npm run accrual:backfill-credit-notes`, dan WAJIB oleh wizard saldo awal (WP-09). Aman dijalankan berulang.
-- Nomor dialokasikan menurut urutan tanggal refund; refund yang sudah dibalik → nota kredit terbit lalu dibatalkan pada tanggal pembalikannya.
CREATE FUNCTION backfill_refund_credit_notes() RETURNS integer AS $$
DECLARE accrual_start date; r RECORD; rev RECORD; scope text; seq int; new_id uuid; n int := 0;
BEGIN
  SELECT "accrualStartDate" INTO accrual_start FROM "company_settings" WHERE "id" = 1;
  IF accrual_start IS NULL THEN RETURN 0; END IF;
  PERFORM set_config('fms.credit_note_backfill', 'on', true);
  FOR r IN
    SELECT p.* FROM "payments" p JOIN "invoices" i ON i."id" = p."invoiceId"
     WHERE p."entryType"::text = 'REFUND' AND p."paymentDate" >= accrual_start AND p."paymentDate" >= i."invoiceDate"
       AND NOT EXISTS (SELECT 1 FROM "credit_notes" c WHERE c."refundPaymentId" = p."id")
     ORDER BY p."paymentDate", p."createdAt", p."id"
  LOOP
    scope := to_char(r."paymentDate", 'YYYY');
    INSERT INTO "credit_note_number_sequences" ("scopeKey", "nextValue", "updatedAt") VALUES (scope, 1, now()) ON CONFLICT ("scopeKey") DO NOTHING;
    UPDATE "credit_note_number_sequences" SET "nextValue" = "nextValue" + 1, "updatedAt" = now() WHERE "scopeKey" = scope RETURNING "nextValue" - 1 INTO seq;
    new_id := gen_random_uuid();
    INSERT INTO "credit_notes" ("id", "number", "numberScope", "numberSeq", "invoiceId", "creditNoteDate", "amount", "vatAmount", "reason", "status",
                                "refundPaymentId", "createdById", "createdAt", "updatedAt", "issuedAt", "issuedById")
    VALUES (new_id, 'NK/' || scope || '/' || CASE WHEN seq < 10000 THEN lpad(seq::text, 4, '0') ELSE seq::text END, scope, seq, r."invoiceId", r."paymentDate",
            -(r."amount" + r."withholdingAmount"), -r."vatAmount", r."reason", 'ISSUED', r."id", r."recordedById", r."createdAt", now(), r."createdAt", r."recordedById");
    SELECT p.* INTO rev FROM "payments" p WHERE p."reversesPaymentId" = r."id" AND p."entryType"::text = 'REFUND_REVERSAL';
    IF FOUND THEN
      UPDATE "credit_notes" SET "status" = 'CANCELLED', "cancelledAt" = rev."createdAt", "cancelledById" = rev."recordedById",
             "cancelReason" = rev."reason", "cancelDate" = rev."paymentDate", "cancelPaymentId" = rev."id", "updatedAt" = now()
       WHERE "id" = new_id;
    END IF;
    n := n + 1;
  END LOOP;
  PERFORM set_config('fms.credit_note_backfill', 'off', true);
  RETURN n;
END;
$$ LANGUAGE plpgsql;

-- Backfill saat deploy dijalankan oleh migrasi 20261209000000_credit_note_fixes (fungsi yang melewati refund kelebihan bayar pada data lama).
