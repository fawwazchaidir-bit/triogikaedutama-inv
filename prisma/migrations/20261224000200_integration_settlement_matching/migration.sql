-- INTEGRASI WEB UTAMA → FMS: PENCOCOKAN SETTLEMENT MIDTRANS (R7-C2; keputusan CEO #113, #107(1), #117). Hanya MENAMBAH struktur; tidak ada INSERT/UPDATE data.
-- Pembayaran web berstatus "belum dicocokkan" sampai FMS melihatnya di laporan settlement Midtrans (CSV dari dashboard Midtrans, diimpor Alfina Nur Atika / cadangan Elva Aditya).
-- Seluruhnya di TABEL INTEGRASI BARU — tabel lama (payments, invoices, cash_accounts, ...) TIDAK disentuh (tanpa kolom/trigger baru) dan buku kas/akrual tidak bergeser:
-- pencocokan adalah BUKTI bahwa uang benar-benar ada di Midtrans, bukan pembukuan.
--  integration_settlement_matches : satu baris per pembayaran web (paymentId unik); dibuat SETELAH pembayaran di transaksi yang sama (status awal BELUM_DICOCOKKAN).
--  integration_settlement_batches : satu baris per impor CSV; fileSha256 UNIK → berkas yang sama tidak diproses dua kali.
--  integration_settlement_rows    : baris sah pada setiap impor + hasil pencocokannya (jejak bukti; append-only dijaga trigger pada tabel baru ini).

-- CreateEnum
CREATE TYPE "SettlementMatchStatus" AS ENUM ('BELUM_DICOCOKKAN', 'COCOK', 'SELISIH');

-- CreateEnum
CREATE TYPE "SettlementRowOutcome" AS ENUM ('COCOK', 'SELISIH', 'SUDAH_COCOK', 'TAK_DIKENAL', 'DUPLIKAT', 'AMBIGU');

-- CreateTable
CREATE TABLE "integration_settlement_matches" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "externalId" TEXT NOT NULL,
    "midtransOrderId" TEXT NOT NULL,
    "midtransTransactionId" TEXT NOT NULL,
    "expectedAmount" BIGINT NOT NULL,
    "paidAt" TIMESTAMP(3),
    "status" "SettlementMatchStatus" NOT NULL DEFAULT 'BELUM_DICOCOKKAN',
    "matchedAt" TIMESTAMP(3),
    "batchId" UUID,
    "reasonCode" TEXT,
    "reasonDetail" TEXT,
    "reportAmount" BIGINT,
    "settlementDate" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_settlement_matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_settlement_batches" (
    "id" UUID NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "errorCount" INTEGER NOT NULL,
    "matchedCount" INTEGER NOT NULL,
    "mismatchCount" INTEGER NOT NULL,
    "changedCount" INTEGER NOT NULL,
    "unknownCount" INTEGER NOT NULL,
    "alreadyMatchedCount" INTEGER NOT NULL,
    "duplicateCount" INTEGER NOT NULL,
    "ambiguousCount" INTEGER NOT NULL,
    "mapping" JSONB NOT NULL,
    "errors" JSONB NOT NULL,
    "importedById" UUID NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_settlement_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_settlement_rows" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "rowNo" INTEGER NOT NULL,
    "midtransOrderId" TEXT NOT NULL,
    "midtransTransactionId" TEXT,
    "grossAmount" BIGINT NOT NULL,
    "statusText" TEXT,
    "paymentType" TEXT,
    "fraudStatusText" TEXT,
    "settlementDate" DATE,
    "outcome" "SettlementRowOutcome" NOT NULL,
    "matchId" UUID,
    "detail" TEXT,

    CONSTRAINT "integration_settlement_rows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "integration_settlement_matches_paymentId_key" ON "integration_settlement_matches"("paymentId");

-- CreateIndex
CREATE INDEX "integration_settlement_matches_status_paidAt_idx" ON "integration_settlement_matches"("status", "paidAt");

-- CreateIndex
CREATE INDEX "integration_settlement_matches_midtransOrderId_idx" ON "integration_settlement_matches"("midtransOrderId");

-- CreateIndex
CREATE INDEX "integration_settlement_matches_midtransTransactionId_idx" ON "integration_settlement_matches"("midtransTransactionId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_settlement_batches_fileSha256_key" ON "integration_settlement_batches"("fileSha256");

-- CreateIndex
CREATE INDEX "integration_settlement_batches_importedAt_idx" ON "integration_settlement_batches"("importedAt");

-- CreateIndex
CREATE INDEX "integration_settlement_rows_midtransOrderId_idx" ON "integration_settlement_rows"("midtransOrderId");

-- CreateIndex
CREATE INDEX "integration_settlement_rows_matchId_idx" ON "integration_settlement_rows"("matchId");

-- CreateIndex
CREATE UNIQUE INDEX "integration_settlement_rows_batchId_rowNo_key" ON "integration_settlement_rows"("batchId", "rowNo");

-- AddForeignKey (semua RESTRICT: pembayaran/pengguna/berkas yang dirujuk tidak dapat dihapus; tidak ada penghapusan beruntun)
ALTER TABLE "integration_settlement_matches" ADD CONSTRAINT "integration_settlement_matches_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_settlement_matches" ADD CONSTRAINT "integration_settlement_matches_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "integration_settlement_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_settlement_batches" ADD CONSTRAINT "integration_settlement_batches_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_settlement_rows" ADD CONSTRAINT "integration_settlement_rows_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "integration_settlement_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_settlement_rows" ADD CONSTRAINT "integration_settlement_rows_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "integration_settlement_matches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Pagar bentuk data (dijaga DATABASE, bukan hanya layanan) ─────────────
-- Status ↔ kolom: BELUM_DICOCOKKAN tidak membawa bukti apa pun; COCOK membawa waktu & berkas pembuktinya dan tidak membawa alasan; SELISIH membawa berkas & alasan terstruktur.
ALTER TABLE "integration_settlement_matches" ADD CONSTRAINT "integration_settlement_matches_status_shape" CHECK (
  ("status" = 'BELUM_DICOCOKKAN' AND "matchedAt" IS NULL AND "batchId" IS NULL AND "reasonCode" IS NULL AND "reasonDetail" IS NULL AND "reportAmount" IS NULL AND "settlementDate" IS NULL)
  OR ("status" = 'COCOK' AND "matchedAt" IS NOT NULL AND "batchId" IS NOT NULL AND "reasonCode" IS NULL AND "reasonDetail" IS NULL)
  OR ("status" = 'SELISIH' AND "matchedAt" IS NULL AND "batchId" IS NOT NULL AND "reasonCode" IS NOT NULL AND length(btrim("reasonCode")) > 0));
ALTER TABLE "integration_settlement_matches" ADD CONSTRAINT "integration_settlement_matches_reason_known" CHECK (
  "reasonCode" IS NULL OR "reasonCode" IN ('NOMINAL_BERBEDA', 'REFUND_CHARGEBACK', 'STATUS_BUKAN_SETTLEMENT', 'STATUS_TIDAK_DIKENAL', 'TRANSAKSI_BERBEDA', 'FRAUD_BUKAN_ACCEPT'));
ALTER TABLE "integration_settlement_matches" ADD CONSTRAINT "integration_settlement_matches_shape" CHECK (
  "expectedAmount" >= 0 AND length(btrim("externalId")) > 0 AND length(btrim("midtransOrderId")) > 0 AND length(btrim("midtransTransactionId")) > 0);

ALTER TABLE "integration_settlement_batches" ADD CONSTRAINT "integration_settlement_batches_sha256_hex" CHECK ("fileSha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "integration_settlement_batches" ADD CONSTRAINT "integration_settlement_batches_counts" CHECK (
  length(btrim("fileName")) > 0 AND "rowCount" >= 0 AND "errorCount" >= 0 AND "matchedCount" >= 0 AND "mismatchCount" >= 0 AND "changedCount" >= 0
  AND "unknownCount" >= 0 AND "alreadyMatchedCount" >= 0 AND "duplicateCount" >= 0 AND "ambiguousCount" >= 0);

-- Baris yang menunjuk pembayaran (COCOK/SELISIH/SUDAH_COCOK) wajib bermatchId; TAK_DIKENAL/AMBIGU tidak boleh (tidak ada pembayaran yang pasti). DUPLIKAT bebas.
ALTER TABLE "integration_settlement_rows" ADD CONSTRAINT "integration_settlement_rows_outcome_match" CHECK (
  ("outcome" IN ('COCOK', 'SELISIH', 'SUDAH_COCOK') AND "matchId" IS NOT NULL)
  OR ("outcome" IN ('TAK_DIKENAL', 'AMBIGU') AND "matchId" IS NULL)
  OR "outcome" = 'DUPLIKAT');
ALTER TABLE "integration_settlement_rows" ADD CONSTRAINT "integration_settlement_rows_shape" CHECK ("rowNo" >= 1 AND length(btrim("midtransOrderId")) > 0);

-- ───────────── Jejak bukti tidak dapat diubah: berkas impor & barisnya append-only (tabel BARU; tabel lama tidak diberi trigger) ─────────────
-- Status pencocokan pembayaran (integration_settlement_matches) memang diperbarui oleh impor berikutnya; yang beku adalah catatan apa yang dilihat setiap impor.
CREATE FUNCTION trg_integration_settlement_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Catatan impor settlement Midtrans (%) tidak dapat diubah atau dihapus (append-only)', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "integration_settlement_batches_append_only" BEFORE UPDATE OR DELETE ON "integration_settlement_batches" FOR EACH ROW EXECUTE FUNCTION trg_integration_settlement_append_only();
CREATE TRIGGER "integration_settlement_rows_append_only" BEFORE UPDATE OR DELETE ON "integration_settlement_rows" FOR EACH ROW EXECUTE FUNCTION trg_integration_settlement_append_only();
