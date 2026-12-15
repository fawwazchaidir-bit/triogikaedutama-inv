-- WP-07 — Tagihan pemasok & utang usaha (docs/RENCANA-AKRUAL.md §5.2 R7/R8, §5.3, §7, §8 WP-07).
-- ADITIF: empat tabel baru + trigger pada tabel baru + satu trigger BARU pada coa_accounts (pembekuan akun yang dipakai tagihan).
-- Tabel & trigger lama tidak diubah; buku kas tidak tersentuh (entri kas tetap mencatat akun beban sebagai lawan).
-- Keputusan pimpinan 7 Des 2026: (1) kunci buku kas TIDAK berlaku untuk tagihan & tautan sampai WP-10 (pembekuan buku akrual);
-- (2) baris tagihan hanya akun BEBAN; (3) PPN tagihan pembuka pro-rata atas sisa (mesin); (4) staf boleh menarik tagihan PENDING miliknya;
-- tautan hanya ke tagihan APPROVED; tagihan non-pembuka hanya dibayar entri bertanggal ≥ tanggal tagihan.

-- CreateEnum
CREATE TYPE "VendorBillStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "vendors" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "npwp" TEXT,
    "npwpKey" TEXT,
    "contactName" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "internalNote" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" TIMESTAMP(3),
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_bills" (
    "id" UUID NOT NULL,
    "numberSeq" SERIAL NOT NULL,
    "vendorId" UUID NOT NULL,
    "billNumber" TEXT NOT NULL,
    "billNumberKey" TEXT NOT NULL,
    "billDate" DATE NOT NULL,
    "dueDate" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "status" "VendorBillStatus" NOT NULL,
    "isOpening" BOOLEAN NOT NULL,
    "proofFileId" UUID,
    "total" BIGINT NOT NULL,
    "vatAmount" BIGINT NOT NULL DEFAULT 0,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" UUID,
    "approvedAt" TIMESTAMP(3),
    "rejectedById" UUID,
    "rejectedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "cancelledById" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelDate" DATE,
    "cancelReason" TEXT,
    "requestKey" UUID,
    "requestHash" TEXT,
    "duplicateOverrideReason" TEXT,

    CONSTRAINT "vendor_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_bill_lines" (
    "id" UUID NOT NULL,
    "billId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "coaAccountId" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "description" TEXT,

    CONSTRAINT "vendor_bill_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_bill_payments" (
    "id" UUID NOT NULL,
    "billId" UUID NOT NULL,
    "cashEntryId" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_bill_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vendors_normalizedName_key" ON "vendors"("normalizedName");

-- CreateIndex
CREATE INDEX "vendors_name_idx" ON "vendors"("name");

-- CreateIndex
CREATE INDEX "vendors_npwpKey_idx" ON "vendors"("npwpKey");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_bills_numberSeq_key" ON "vendor_bills"("numberSeq");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_bills_requestKey_key" ON "vendor_bills"("requestKey");

-- CreateIndex
CREATE INDEX "vendor_bills_vendorId_idx" ON "vendor_bills"("vendorId");

-- CreateIndex
CREATE INDEX "vendor_bills_status_idx" ON "vendor_bills"("status");

-- CreateIndex
CREATE INDEX "vendor_bills_billDate_idx" ON "vendor_bills"("billDate");

-- CreateIndex
CREATE INDEX "vendor_bills_dueDate_idx" ON "vendor_bills"("dueDate");

-- CreateIndex
CREATE INDEX "vendor_bill_lines_coaAccountId_idx" ON "vendor_bill_lines"("coaAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_bill_lines_billId_lineNo_key" ON "vendor_bill_lines"("billId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_bill_payments_billId_cashEntryId_key" ON "vendor_bill_payments"("billId", "cashEntryId");

-- CreateIndex
CREATE INDEX "vendor_bill_payments_cashEntryId_idx" ON "vendor_bill_payments"("cashEntryId");

-- AddForeignKey
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bills" ADD CONSTRAINT "vendor_bills_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bills" ADD CONSTRAINT "vendor_bills_proofFileId_fkey" FOREIGN KEY ("proofFileId") REFERENCES "stored_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bills" ADD CONSTRAINT "vendor_bills_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bills" ADD CONSTRAINT "vendor_bills_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bills" ADD CONSTRAINT "vendor_bills_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bills" ADD CONSTRAINT "vendor_bills_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bill_lines" ADD CONSTRAINT "vendor_bill_lines_billId_fkey" FOREIGN KEY ("billId") REFERENCES "vendor_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bill_lines" ADD CONSTRAINT "vendor_bill_lines_coaAccountId_fkey" FOREIGN KEY ("coaAccountId") REFERENCES "coa_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bill_payments" ADD CONSTRAINT "vendor_bill_payments_billId_fkey" FOREIGN KEY ("billId") REFERENCES "vendor_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bill_payments" ADD CONSTRAINT "vendor_bill_payments_cashEntryId_fkey" FOREIGN KEY ("cashEntryId") REFERENCES "cash_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bill_payments" ADD CONSTRAINT "vendor_bill_payments_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─────────────────────────── CHECK ───────────────────────────
ALTER TABLE "vendors"
  ADD CONSTRAINT "vendors_name_nonblank" CHECK (length(btrim("name")) > 0),
  ADD CONSTRAINT "vendors_npwp_key_digits" CHECK ("npwpKey" IS NULL OR "npwpKey" ~ '^[0-9]+$');

ALTER TABLE "vendor_bills"
  ADD CONSTRAINT "vendor_bills_amounts" CHECK ("total" > 0 AND "vatAmount" >= 0 AND "vatAmount" < "total"),
  ADD CONSTRAINT "vendor_bills_text_nonblank" CHECK (length(btrim("billNumber")) > 0 AND length(btrim("billNumberKey")) > 0 AND length(btrim("description")) > 0),
  ADD CONSTRAINT "vendor_bills_due_after_bill" CHECK ("dueDate" >= "billDate"),
  ADD CONSTRAINT "vendor_bills_proof_required" CHECK ("total" <= 1000000 OR "proofFileId" IS NOT NULL),
  ADD CONSTRAINT "vendor_bills_cancel_date" CHECK ("cancelDate" IS NULL OR "cancelDate" >= "billDate"),
  ADD CONSTRAINT "vendor_bills_status_shape" CHECK (
    (("approvedById" IS NULL) = ("approvedAt" IS NULL))
    AND (("rejectedById" IS NULL) = ("rejectedAt" IS NULL))
    AND (("cancelledById" IS NULL) = ("cancelledAt" IS NULL))
    AND (("cancelledAt" IS NULL) = ("cancelDate" IS NULL))
    AND (("cancelledAt" IS NULL) = ("cancelReason" IS NULL))
    AND ("cancelReason" IS NULL OR length(btrim("cancelReason")) >= 5)
    AND (("rejectedAt" IS NULL) = ("rejectionReason" IS NULL))
    AND ("rejectionReason" IS NULL OR length(btrim("rejectionReason")) >= 5)
    AND CASE "status"
      WHEN 'PENDING'  THEN "approvedAt" IS NULL AND "rejectedAt" IS NULL AND "cancelledAt" IS NULL
      WHEN 'APPROVED' THEN "approvedAt" IS NOT NULL AND "rejectedAt" IS NULL AND "cancelledAt" IS NULL
      WHEN 'REJECTED' THEN "approvedAt" IS NULL AND "rejectedAt" IS NOT NULL AND "cancelledAt" IS NULL
      WHEN 'CANCELLED' THEN "rejectedAt" IS NULL AND "cancelledAt" IS NOT NULL
    END
  ),
  ADD CONSTRAINT "vendor_bills_request_shape" CHECK (
    ("requestKey" IS NULL) = ("requestHash" IS NULL)
    AND ("duplicateOverrideReason" IS NULL OR length(btrim("duplicateOverrideReason")) >= 5)
  );
-- Nomor tagihan pemasok unik per pemasok di antara tagihan yang masih hidup (ditolak/dibatalkan boleh dicatat ulang).
CREATE UNIQUE INDEX "vendor_bills_vendor_number_live_key" ON "vendor_bills" ("vendorId", "billNumberKey") WHERE "status" IN ('PENDING', 'APPROVED');

ALTER TABLE "vendor_bill_lines"
  ADD CONSTRAINT "vendor_bill_lines_amount_pos" CHECK ("amount" > 0),
  ADD CONSTRAINT "vendor_bill_lines_lineno_pos" CHECK ("lineNo" >= 1);

ALTER TABLE "vendor_bill_payments"
  ADD CONSTRAINT "vendor_bill_payments_amount_pos" CHECK ("amount" > 0);

-- ─────────────────────────── Pemasok ───────────────────────────
CREATE FUNCTION trg_vendors_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Pemasok tidak boleh dihapus (arsipkan saja)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'Pembuat pemasok tidak dapat diubah' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendors_guard" BEFORE UPDATE OR DELETE ON "vendors"
  FOR EACH ROW EXECUTE FUNCTION trg_vendors_guard();

-- ─────────────────────────── Kepala tagihan ───────────────────────────
-- INSERT: buku akrual aktif (S terisi); isOpening ⇔ billDate < S; status awal PENDING (staf) atau APPROVED oleh pembuatnya sendiri (Admin/FM);
-- pemasok aktif; bukti berjenis bukti pengeluaran. Kunci buku kas TIDAK diterapkan (keputusan 7 Des 2026; pembekuan buku akrual menyusul WP-10).
CREATE FUNCTION trg_vendor_bills_insert_check() RETURNS trigger AS $$
DECLARE s date; v RECORD; fkind text;
BEGIN
  SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
  IF s IS NULL THEN
    RAISE EXCEPTION 'Tagihan pemasok belum dapat dicatat: buku akrual belum diaktifkan' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."isOpening" <> (NEW."billDate" < s) THEN
    RAISE EXCEPTION 'Tagihan pemasok: tanda pembuka harus sesuai tanggal tagihan (pembuka ⇔ sebelum %)', s USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" = 'APPROVED' THEN
    IF NEW."approvedById" IS DISTINCT FROM NEW."createdById" THEN
      RAISE EXCEPTION 'Tagihan pemasok yang langsung berlaku harus disetujui oleh pencatatnya sendiri' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Tagihan pemasok baru harus berstatus menunggu atau disetujui' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "isActive" INTO v FROM "vendors" WHERE "id" = NEW."vendorId";
  IF NOT FOUND OR NOT v."isActive" THEN
    RAISE EXCEPTION 'Tagihan pemasok: pemasok tidak aktif' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."proofFileId" IS NOT NULL THEN
    SELECT "kind"::text INTO fkind FROM "stored_files" WHERE "id" = NEW."proofFileId";
    IF fkind IS DISTINCT FROM 'EXPENSE_PROOF' THEN
      RAISE EXCEPTION 'Tagihan pemasok: berkas bukti harus berupa bukti pengeluaran' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bills_insert_check" BEFORE INSERT ON "vendor_bills"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bills_insert_check();

-- UPDATE: isi dibekukan; hanya transisi status yang sah (maker ≠ checker untuk setujui/tolak; tarik = pembuatnya; batal setelah disetujui hanya
-- bila TIDAK ada pembayaran tertaut yang masih hidup: entri menunggu/disetujui yang belum dibalik). DELETE ditolak.
CREATE FUNCTION trg_vendor_bills_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Tagihan pemasok tidak boleh dihapus (batalkan saja)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW."numberSeq", NEW."vendorId", NEW."billNumber", NEW."billNumberKey", NEW."billDate", NEW."dueDate", NEW."description", NEW."isOpening",
      NEW."proofFileId", NEW."total", NEW."vatAmount", NEW."createdById", NEW."createdAt", NEW."requestKey", NEW."requestHash", NEW."duplicateOverrideReason")
     IS DISTINCT FROM
     (OLD."numberSeq", OLD."vendorId", OLD."billNumber", OLD."billNumberKey", OLD."billDate", OLD."dueDate", OLD."description", OLD."isOpening",
      OLD."proofFileId", OLD."total", OLD."vatAmount", OLD."createdById", OLD."createdAt", OLD."requestKey", OLD."requestHash", OLD."duplicateOverrideReason") THEN
    RAISE EXCEPTION 'Tagihan pemasok tidak dapat diubah isinya (tarik/batalkan lalu catat ulang)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD."status" = 'PENDING' AND NEW."status" = 'APPROVED' THEN
    IF NEW."approvedById" = NEW."createdById" THEN
      RAISE EXCEPTION 'Tagihan pemasok tidak dapat disetujui oleh pencatatnya sendiri' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD."status" = 'PENDING' AND NEW."status" IN ('REJECTED', 'CANCELLED') AND (NEW."approvedById" IS NOT NULL OR NEW."approvedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'Tagihan pemasok yang ditolak/ditarik tidak boleh membawa data persetujuan' USING ERRCODE = 'check_violation';
  ELSIF OLD."status" = 'PENDING' AND NEW."status" = 'REJECTED' THEN
    IF NEW."rejectedById" = NEW."createdById" THEN
      RAISE EXCEPTION 'Tagihan pemasok tidak dapat ditolak oleh pencatatnya sendiri (tarik saja)' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD."status" = 'PENDING' AND NEW."status" = 'CANCELLED' THEN
    IF NEW."cancelledById" <> NEW."createdById" THEN
      RAISE EXCEPTION 'Tagihan pemasok yang menunggu hanya dapat ditarik oleh pencatatnya' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD."status" = 'APPROVED' AND NEW."status" = 'CANCELLED' THEN
    IF (NEW."approvedById", NEW."approvedAt") IS DISTINCT FROM (OLD."approvedById", OLD."approvedAt") THEN
      RAISE EXCEPTION 'Tagihan pemasok: data persetujuan tidak dapat diubah' USING ERRCODE = 'restrict_violation';
    END IF;
    IF EXISTS (
      SELECT 1 FROM "vendor_bill_payments" p JOIN "cash_entries" e ON e."id" = p."cashEntryId"
       WHERE p."billId" = NEW."id" AND e."status" IN ('PENDING', 'APPROVED')
         AND NOT EXISTS (SELECT 1 FROM "cash_entries" r WHERE r."reversesEntryId" = e."id")
    ) THEN
      RAISE EXCEPTION 'Tagihan pemasok yang sudah (atau sedang) dibayar tidak dapat dibatalkan: balikkan dulu pembayarannya' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    RAISE EXCEPTION 'Tagihan pemasok: perubahan status % → % tidak diizinkan', OLD."status", NEW."status" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bills_guard" BEFORE UPDATE OR DELETE ON "vendor_bills"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bills_guard();

-- Saat COMMIT: tagihan memiliki ≥ 1 baris dan Σ baris + PPN = total.
CREATE FUNCTION vendor_bill_check_total(bill uuid) RETURNS void AS $$
DECLARE n int; sumlines numeric; b RECORD;
BEGIN
  SELECT "total", "vatAmount" INTO b FROM "vendor_bills" WHERE "id" = bill;
  SELECT COUNT(*), COALESCE(SUM("amount"), 0) INTO n, sumlines FROM "vendor_bill_lines" WHERE "billId" = bill;
  IF n < 1 THEN
    RAISE EXCEPTION 'Tagihan pemasok harus memiliki baris' USING ERRCODE = 'check_violation';
  END IF;
  IF sumlines + b."vatAmount" <> b."total" THEN
    RAISE EXCEPTION 'Tagihan pemasok: jumlah baris (%) + PPN (%) ≠ total (%)', sumlines, b."vatAmount", b."total" USING ERRCODE = 'check_violation';
  END IF;
END;
$$ LANGUAGE plpgsql;
CREATE FUNCTION trg_vendor_bill_lines_total() RETURNS trigger AS $$
BEGIN
  PERFORM vendor_bill_check_total(NEW."id");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "vendor_bills_lines_total" AFTER INSERT ON "vendor_bills"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_vendor_bill_lines_total();
-- Baris yang disisipkan pada transaksi lain yang KEBETULAN mengubah kepala tagihan (xmin sama) tetap diperiksa ulang saat COMMIT.
CREATE FUNCTION trg_vendor_bill_line_total_recheck() RETURNS trigger AS $$
BEGIN
  PERFORM vendor_bill_check_total(NEW."billId");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "vendor_bill_lines_total_recheck" AFTER INSERT ON "vendor_bill_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_vendor_bill_line_total_recheck();

-- ─────────────────────────── Baris tagihan ───────────────────────────
-- Hanya bersama kepalanya (transaksi yang sama) dan hanya akun BEBAN yang aktif & dapat dipakai entri kas (manualEntry, bukan akun kas/bank),
-- agar tagihan dapat dibayar lewat entri kas berakun lawan baris tagihan. Kunci bersama pemetaan kas (sama dengan baris jurnal).
CREATE FUNCTION trg_vendor_bill_lines_check() RETURNS trigger AS $$
DECLARE acct RECORD; same_tx boolean;
BEGIN
  SELECT (xmin::text = (pg_current_xact_id()::text::bigint % 4294967296)::text) INTO same_tx FROM "vendor_bills" WHERE "id" = NEW."billId";
  IF same_tx IS NULL THEN RAISE EXCEPTION 'Tagihan pemasok tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF NOT same_tx THEN
    RAISE EXCEPTION 'Baris tagihan pemasok hanya dapat ditambahkan bersama tagihannya' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('coa_cash_mapping'));
  SELECT "code", "type", "isActive", "manualEntry" INTO acct FROM "coa_accounts" WHERE "id" = NEW."coaAccountId";
  IF acct."type" <> 'BEBAN' THEN
    RAISE EXCEPTION 'Tagihan pemasok: baris hanya boleh memakai akun beban (akun %)', acct."code" USING ERRCODE = 'check_violation';
  END IF;
  IF NOT acct."isActive" OR NOT acct."manualEntry" THEN
    RAISE EXCEPTION 'Tagihan pemasok: akun % tidak aktif / tidak dapat dipakai entri kas', acct."code" USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "cash_accounts" WHERE "coaAccountId" = NEW."coaAccountId") THEN
    RAISE EXCEPTION 'Tagihan pemasok: akun kas/bank tidak boleh dipakai pada baris tagihan' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bill_lines_check" BEFORE INSERT ON "vendor_bill_lines"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bill_lines_check();
CREATE TRIGGER "vendor_bill_lines_append_only" BEFORE UPDATE OR DELETE ON "vendor_bill_lines"
  FOR EACH ROW EXECUTE FUNCTION trg_forbid_update_delete();

-- ─────────────────────────── Tautan pembayaran ───────────────────────────
-- Kunci: tagihan (FOR UPDATE) lalu entri (FOR UPDATE) — urutan yang sama dengan service; pembatalan tagihan & pembalikan entri mengunci barisnya sendiri.
-- Syarat: tagihan APPROVED; entri kas ENTRY keluar, menunggu/disetujui, belum dibalik; akun lawan entri ∈ akun baris tagihan; tagihan non-pembuka:
-- tanggal entri ≥ tanggal tagihan; Σ tautan hidup pada tagihan ≤ total (tautan pada entri menunggu ikut mencadangkan); Σ tautan pada entri ≤ nominalnya.
CREATE FUNCTION trg_vendor_bill_payments_insert_check() RETURNS trigger AS $$
DECLARE b RECORD; e RECORD; reserved numeric; on_entry numeric;
BEGIN
  SELECT "status", "billDate", "isOpening", "total" INTO b FROM "vendor_bills" WHERE "id" = NEW."billId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tautan pembayaran tagihan: tagihan tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF b."status" <> 'APPROVED' THEN
    RAISE EXCEPTION 'Tautan pembayaran tagihan: hanya tagihan yang sudah disetujui yang dapat dibayar' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "entryType", "direction", "status", "entryDate", "amount", "counterAccountId" INTO e FROM "cash_entries" WHERE "id" = NEW."cashEntryId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tautan pembayaran tagihan: entri kas tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF e."entryType" <> 'ENTRY' OR e."direction" <> 'OUT' OR e."status" NOT IN ('PENDING', 'APPROVED')
     OR EXISTS (SELECT 1 FROM "cash_entries" r WHERE r."reversesEntryId" = NEW."cashEntryId") THEN
    RAISE EXCEPTION 'Tautan pembayaran tagihan: entri kas harus pengeluaran yang menunggu/disetujui dan belum dibalik' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "vendor_bill_lines" WHERE "billId" = NEW."billId" AND "coaAccountId" = e."counterAccountId") THEN
    RAISE EXCEPTION 'Tautan pembayaran tagihan: akun lawan entri kas harus salah satu akun baris tagihan' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT b."isOpening" AND e."entryDate" < b."billDate" THEN
    RAISE EXCEPTION 'Tautan pembayaran tagihan: entri kas (%) bertanggal sebelum tagihan (%)', e."entryDate", b."billDate" USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(SUM(p."amount"), 0) INTO reserved
    FROM "vendor_bill_payments" p JOIN "cash_entries" x ON x."id" = p."cashEntryId"
   WHERE p."billId" = NEW."billId" AND x."status" IN ('PENDING', 'APPROVED')
     AND NOT EXISTS (SELECT 1 FROM "cash_entries" r WHERE r."reversesEntryId" = x."id");
  IF reserved + NEW."amount" > b."total" THEN
    RAISE EXCEPTION 'Tautan pembayaran tagihan: melebihi sisa tagihan (sisa %, dibayar %)', b."total" - reserved, NEW."amount" USING ERRCODE = 'check_violation';
  END IF;
  SELECT COALESCE(SUM("amount"), 0) INTO on_entry FROM "vendor_bill_payments" WHERE "cashEntryId" = NEW."cashEntryId";
  IF on_entry + NEW."amount" > e."amount" THEN
    RAISE EXCEPTION 'Tautan pembayaran tagihan: melebihi nominal entri kas (sudah tertaut %, nominal %)', on_entry, e."amount" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bill_payments_insert_check" BEFORE INSERT ON "vendor_bill_payments"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bill_payments_insert_check();

-- Append-only; satu-satunya penghapusan: ikut terhapus bersama entri kas MENUNGGU yang ditarik pembuatnya (ON DELETE CASCADE — entrinya sudah tiada).
CREATE FUNCTION trg_vendor_bill_payments_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "cash_entries" WHERE "id" = OLD."cashEntryId") THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Tautan pembayaran tagihan bersifat append-only (tidak dapat diubah/dihapus)' USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bill_payments_guard" BEFORE UPDATE OR DELETE ON "vendor_bill_payments"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bill_payments_guard();

-- ─────────────────────────── Pagar baru pada tabel lama (trigger BARU; trigger lama tidak diubah) ───────────────────────────
-- Akun yang sudah dipakai baris tagihan: kode, jenis, dan seksi dibekukan (aturan "hanya akun beban" & tautan akun lawan berlaku surut bila tidak).
CREATE FUNCTION trg_coa_vendor_bill_freeze() RETURNS trigger AS $$
BEGIN
  IF (NEW."code" <> OLD."code" OR NEW."type" <> OLD."type" OR NEW."section" <> OLD."section")
     AND EXISTS (SELECT 1 FROM "vendor_bill_lines" WHERE "coaAccountId" = OLD."id") THEN
    RAISE EXCEPTION 'Akun % sudah dipakai tagihan pemasok: kode/jenis tidak boleh diubah', OLD."code" USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "coa_zz_vendor_bill_freeze" BEFORE UPDATE ON "coa_accounts"
  FOR EACH ROW EXECUTE FUNCTION trg_coa_vendor_bill_freeze();
