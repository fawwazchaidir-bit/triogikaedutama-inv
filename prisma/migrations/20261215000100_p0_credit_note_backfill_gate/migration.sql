-- P0-3 (audit B-03): tutup celah pintas `fms.credit_note_backfill`. Sebelumnya flag sesi itu SAJA cukup untuk menerbitkan/membatalkan nota kredit
-- APA PUN pada bulan yang buku kasnya sudah ditutup. Kini pintas kunci buku hanya berlaku untuk nota kredit REFUND yang tanggalnya sama dengan
-- refund-nya (atau pembalikan refund-nya untuk pembatalan) dan baris pembayaran itu sudah ada sebelum transaksi berjalan. Nota kredit manual tidak
-- pernah memakai pintas. Flag sesi tetap diperlukan (diset oleh backfill_refund_credit_notes()).
-- Aditif: CREATE OR REPLACE fungsi trigger milik modul akrual (credit_notes, WP-05); tabel & trigger tidak diubah. Isi fungsi lain = 20261209000000.

CREATE OR REPLACE FUNCTION trg_credit_notes_check() RETURNS trigger AS $$
DECLARE
  inv RECORD; accrual_start date; lock_date date; r RECORD; rev RECORD;
  other_amt bigint; other_vat bigint; paid_amt bigint; paid_vat bigint;
  after_amt bigint; target bigint; expected_vat bigint; cap bigint;
  old_status text; new_status text; becoming_issued boolean; becoming_cancelled boolean;
  backfill boolean := COALESCE(current_setting('fms.credit_note_backfill', true), '') = 'on';
  -- P0-3 (audit B-03): flag sesi saja tidak lagi cukup untuk melewati kunci buku kas (siapa pun yang dapat menjalankan SQL dapat menyetelnya).
  bypass_issue boolean := false; bypass_cancel boolean := false;
  my_xid text := (pg_current_xact_id()::text::numeric % 4294967296)::text;
BEGIN
  -- Pintas kunci buku hanya untuk nota kredit REFUND (nota kredit manual tidak pernah), dan hanya bila:
  --   terbit: tanggal nota = tanggal refund-nya, dan baris refund itu SUDAH ADA sebelum transaksi ini (xmin ≠ transaksi berjalan — refund tidak
  --           dapat disisipkan bersamaan untuk bulan tertutup);
  --   batal : merujuk pembalikan refund-nya (REFUND_REVERSAL atas refund itu) bertanggal sama dengan tanggal batal, yang juga sudah ada sebelumnya.
  IF backfill AND NEW."refundPaymentId" IS NOT NULL THEN
    bypass_issue := EXISTS (SELECT 1 FROM "payments" p WHERE p."id" = NEW."refundPaymentId" AND p."entryType"::text = 'REFUND'
                              AND p."paymentDate" = NEW."creditNoteDate" AND p.xmin::text <> my_xid);
    bypass_cancel := NEW."cancelPaymentId" IS NOT NULL AND EXISTS (
      SELECT 1 FROM "payments" p WHERE p."id" = NEW."cancelPaymentId" AND p."entryType"::text = 'REFUND_REVERSAL'
         AND p."reversesPaymentId" = NEW."refundPaymentId" AND p."paymentDate" = NEW."cancelDate" AND p.xmin::text <> my_xid);
  END IF;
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
    IF NOT bypass_issue THEN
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
        target := CASE WHEN after_amt >= inv."totalAmount" THEN inv."taxAmount" ELSE div(after_amt::numeric * inv."taxAmount", inv."totalAmount")::bigint END;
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
    IF NOT bypass_cancel THEN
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
