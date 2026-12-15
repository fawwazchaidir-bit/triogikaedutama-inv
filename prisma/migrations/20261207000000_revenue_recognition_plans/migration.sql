-- ═══════════ Buku akrual WP-03 — periode pelaksanaan program pada invoice (docs/RENCANA-AKRUAL.md §8 WP-03; K-3) ═══════════
-- Migrasi ADITIF: enum baru, kolom baru berbawaan netral (invoice_items, products), tabel append-only baru, trigger baru.
-- Tidak ada data lama yang diubah: baris invoice lama tetap tanpa periode (PROGRAM tanpa tanggal); invoice < accrualStartDate tidak wajib berperiode.

-- CreateEnum
CREATE TYPE "RevenueRecognition" AS ENUM ('PROGRAM', 'AT_ISSUE');

-- AlterTable: isian draft per baris. Perubahan hanya selagi invoice DRAFT — dijamin trigger lama `invoice_items_guard` (tidak diubah).
ALTER TABLE "invoice_items" ADD COLUMN     "programEnd" DATE,
ADD COLUMN     "programStart" DATE,
ADD COLUMN     "recognition" "RevenueRecognition" NOT NULL DEFAULT 'PROGRAM';

-- AlterTable: bendera produk (hanya Administrator/Finance Manager yang dapat mengubahnya — ditegakkan di service).
ALTER TABLE "products" ADD COLUMN     "revenueRecognition" "RevenueRecognition" NOT NULL DEFAULT 'PROGRAM';

-- CreateTable
CREATE TABLE "revenue_recognition_plans" (
    "id" UUID NOT NULL,
    "invoiceItemId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "programStart" DATE,
    "programEnd" DATE,
    "recognition" "RevenueRecognition" NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "reason" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "revenue_recognition_plans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "revenue_recognition_plans_invoiceItemId_seq_key" ON "revenue_recognition_plans"("invoiceItemId", "seq");

-- AddForeignKey
ALTER TABLE "revenue_recognition_plans" ADD CONSTRAINT "revenue_recognition_plans_invoiceItemId_fkey" FOREIGN KEY ("invoiceItemId") REFERENCES "invoice_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "revenue_recognition_plans" ADD CONSTRAINT "revenue_recognition_plans_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Bentuk data (CHECK) ───
-- Periode: kosong keduanya, atau terisi keduanya dengan mulai ≤ selesai dan rentang ≤ 366 hari (inklusif). AT_ISSUE tidak berperiode.
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_program_period" CHECK (
  ("programStart" IS NULL AND "programEnd" IS NULL)
  OR ("programStart" IS NOT NULL AND "programEnd" IS NOT NULL AND "programStart" <= "programEnd" AND "programEnd" - "programStart" <= 365 AND "recognition" = 'PROGRAM')
);

ALTER TABLE "revenue_recognition_plans"
  ADD CONSTRAINT "revenue_recognition_plans_shape" CHECK (
    ("recognition" = 'PROGRAM' AND "programStart" IS NOT NULL AND "programEnd" IS NOT NULL AND "programStart" <= "programEnd" AND "programEnd" - "programStart" <= 365)
    OR ("recognition" = 'AT_ISSUE' AND "programStart" IS NULL AND "programEnd" IS NULL)
  ),
  ADD CONSTRAINT "revenue_recognition_plans_seq" CHECK ("seq" >= 1),
  -- Ubah jadwal (seq > 1) wajib beralasan (≥ 5 karakter).
  ADD CONSTRAINT "revenue_recognition_plans_reason" CHECK ("seq" = 1 OR ("reason" IS NOT NULL AND length(btrim("reason")) >= 5));

-- ─── Append-only: rencana tidak pernah diubah/dihapus; perubahan jadwal = baris seq berikutnya ───
CREATE TRIGGER "revenue_recognition_plans_append_only" BEFORE UPDATE OR DELETE ON "revenue_recognition_plans"
  FOR EACH ROW EXECUTE FUNCTION trg_forbid_update_delete();

-- Rencana hanya untuk baris invoice TERBIT; seq berurutan tanpa lubang (seq = rencana terakhir + 1); ubah jadwal tidak boleh berlaku sebelum buku akrual dimulai.
CREATE FUNCTION trg_revenue_recognition_plans_check() RETURNS trigger AS $$
DECLARE inv RECORD; last_seq int; accrual_start date;
BEGIN
  SELECT i."id", i."status" INTO inv FROM "invoice_items" it JOIN "invoices" i ON i."id" = it."invoiceId" WHERE it."id" = NEW."invoiceItemId" FOR UPDATE OF i;
  IF NOT FOUND THEN RAISE EXCEPTION 'Baris invoice tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF inv."status" <> 'ISSUED' THEN
    RAISE EXCEPTION 'Rencana pengakuan pendapatan hanya untuk invoice terbit (status %)', inv."status" USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT max("seq") INTO last_seq FROM "revenue_recognition_plans" WHERE "invoiceItemId" = NEW."invoiceItemId";
  IF NEW."seq" <> COALESCE(last_seq, 0) + 1 THEN
    RAISE EXCEPTION 'Urutan rencana pengakuan harus %, bukan %', COALESCE(last_seq, 0) + 1, NEW."seq" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."seq" > 1 THEN
    SELECT "accrualStartDate" INTO accrual_start FROM "company_settings" WHERE "id" = 1;
    IF accrual_start IS NULL THEN
      RAISE EXCEPTION 'Buku akrual belum diaktifkan: jadwal program tidak dapat diubah' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."effectiveFrom" < accrual_start THEN
      RAISE EXCEPTION 'Perubahan jadwal tidak boleh berlaku sebelum buku akrual dimulai (%)', accrual_start USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "revenue_recognition_plans_check" BEFORE INSERT ON "revenue_recognition_plans"
  FOR EACH ROW EXECUTE FUNCTION trg_revenue_recognition_plans_check();

-- ─── Penerbitan: rencana seq 1 dibuat dalam TRANSAKSI PENERBITAN yang sama (diperiksa saat COMMIT) ───
-- Untuk setiap baris invoice yang baru berstatus ISSUED:
--   • baris berperiode atau AT_ISSUE → wajib ada seq 1 yang sama persis dengan isian draft;
--   • invoice bertanggal ≥ accrualStartDate → baris PROGRAM wajib berperiode (K-3).
-- Hanya transisi KE ISSUED yang diperiksa: invoice lama tidak terpengaruh.
CREATE FUNCTION trg_invoices_recognition_plans() RETURNS trigger AS $$
DECLARE accrual_start date; bad text; cur RECORD;
BEGIN
  SELECT "status", "invoiceDate" INTO cur FROM "invoices" WHERE "id" = NEW."id"; -- keadaan saat COMMIT
  IF cur."status" IS DISTINCT FROM 'ISSUED' THEN RETURN NULL; END IF;
  SELECT "accrualStartDate" INTO accrual_start FROM "company_settings" WHERE "id" = 1;
  IF accrual_start IS NOT NULL AND cur."invoiceDate" >= accrual_start THEN
    SELECT string_agg(it."lineNo"::text, ', ' ORDER BY it."lineNo") INTO bad FROM "invoice_items" it
     WHERE it."invoiceId" = NEW."id" AND it."recognition" = 'PROGRAM' AND it."programStart" IS NULL;
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'Periode pelaksanaan program wajib diisi untuk invoice bertanggal mulai % (baris %)', accrual_start, bad USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  SELECT string_agg(it."lineNo"::text, ', ' ORDER BY it."lineNo") INTO bad FROM "invoice_items" it
    LEFT JOIN "revenue_recognition_plans" p ON p."invoiceItemId" = it."id" AND p."seq" = 1
   WHERE it."invoiceId" = NEW."id" AND (it."recognition" = 'AT_ISSUE' OR it."programStart" IS NOT NULL)
     AND (p."id" IS NULL OR p."recognition" <> it."recognition" OR p."programStart" IS DISTINCT FROM it."programStart" OR p."programEnd" IS DISTINCT FROM it."programEnd");
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Rencana pengakuan pendapatan (seq 1) tidak dibuat/tidak sama dengan periode baris % saat invoice diterbitkan', bad USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "invoices_recognition_plans" AFTER UPDATE OF "status" ON "invoices"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD."status" IS DISTINCT FROM NEW."status" AND NEW."status" = 'ISSUED')
  EXECUTE FUNCTION trg_invoices_recognition_plans();
