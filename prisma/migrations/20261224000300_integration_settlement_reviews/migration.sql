-- INTEGRASI WEB UTAMA → FMS: CATATAN TINJAUAN PENCOCOKAN SETTLEMENT (R7-E8; keputusan CEO #121, usulan W-5 opsi C). Hanya MENAMBAH struktur; tidak ada INSERT/UPDATE data.
-- Pembayaran web yang SELISIH atau BELUM_DICOCOKKAN dapat diberi CATATAN TINJAUAN oleh Finance Manager / Administrator (izin integration:settlement): status "ditinjau", alasan
-- >= 5 karakter, pelaku manusia, waktu. Catatan hanya menutup lonceng, ringkasan harian, dan butir peringatan tutup buku; ia TIDAK mengubah status pencocokan, pembayaran, invoice, atau buku.
-- Seluruhnya di TABEL INTEGRASI BARU — tabel lama (payments, invoices, users, ...) TIDAK diberi kolom, indeks, maupun trigger baru (kunci asing dari tabel baru ke tabel lama
-- tidak mengubah tabel lama; pola yang sama dengan integration_settlement_matches).
--  integration_settlement_reviews : append-only (trigger menolak UPDATE/DELETE). `seq` naik per pembayaran (1, 2, 3 ... tanpa lompatan); catatan dengan seq terbesar = keadaan sekarang.
--  "Dibuka kembali" TIDAK ditulis: sebuah catatan berlaku hanya selama keadaan pencocokan pembayaran itu masih sama dengan yang ditinjau (`reasonAtReview` + `batchIdAtReview`);
--  impor berikutnya yang mengubah alasan selisih atau membalik keputusan otomatis membuatnya "belum ditinjau" lagi — dihitung, tanpa UPDATE (aturannya di lib/integration/settlement-review.ts).

-- CreateEnum
CREATE TYPE "SettlementReviewStatus" AS ENUM ('REVIEWED');

-- CreateTable
CREATE TABLE "integration_settlement_reviews" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "status" "SettlementReviewStatus" NOT NULL DEFAULT 'REVIEWED',
    "reason" TEXT NOT NULL,
    "reasonAtReview" TEXT NOT NULL,
    "batchIdAtReview" UUID,
    "reviewedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_settlement_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "integration_settlement_reviews_paymentId_seq_key" ON "integration_settlement_reviews"("paymentId", "seq");

-- AddForeignKey (semua RESTRICT: pembayaran/berkas/pengguna yang dirujuk tidak dapat dihapus; tidak ada penghapusan beruntun)
ALTER TABLE "integration_settlement_reviews" ADD CONSTRAINT "integration_settlement_reviews_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_settlement_reviews" ADD CONSTRAINT "integration_settlement_reviews_batchIdAtReview_fkey" FOREIGN KEY ("batchIdAtReview") REFERENCES "integration_settlement_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_settlement_reviews" ADD CONSTRAINT "integration_settlement_reviews_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Pagar bentuk data (dijaga DATABASE, bukan hanya layanan) ─────────────
-- Alasan tinjauan minimal 5 karakter (setelah spasi ujung dibuang; sama dengan validasi layanan) dan dibatasi panjangnya.
ALTER TABLE "integration_settlement_reviews" ADD CONSTRAINT "integration_settlement_reviews_reason_min5" CHECK (length(btrim("reason")) >= 5);
ALTER TABLE "integration_settlement_reviews" ADD CONSTRAINT "integration_settlement_reviews_reason_max" CHECK (length("reason") <= 400);
ALTER TABLE "integration_settlement_reviews" ADD CONSTRAINT "integration_settlement_reviews_seq_positive" CHECK ("seq" >= 1);
-- Keadaan yang ditinjau = BELUM_DICOCOKKAN atau salah satu kode alasan selisih (katalog yang sama dengan integration_settlement_matches_reason_known). COCOK tidak dapat ditinjau.
ALTER TABLE "integration_settlement_reviews" ADD CONSTRAINT "integration_settlement_reviews_state_known" CHECK (
  "reasonAtReview" IN ('BELUM_DICOCOKKAN', 'NOMINAL_BERBEDA', 'REFUND_CHARGEBACK', 'STATUS_BUKAN_SETTLEMENT', 'STATUS_TIDAK_DIKENAL', 'TRANSAKSI_BERBEDA', 'FRAUD_BUKAN_ACCEPT'));
-- BELUM_DICOCOKKAN tidak punya berkas penetapnya; selisih selalu punya (berkas impor yang menetapkan keadaan itu).
ALTER TABLE "integration_settlement_reviews" ADD CONSTRAINT "integration_settlement_reviews_state_shape" CHECK (
  ("reasonAtReview" = 'BELUM_DICOCOKKAN' AND "batchIdAtReview" IS NULL)
  OR ("reasonAtReview" <> 'BELUM_DICOCOKKAN' AND "batchIdAtReview" IS NOT NULL));

-- ───────────── Jejak tidak dapat diubah: append-only (tabel BARU; tabel lama tidak diberi trigger) ─────────────
CREATE FUNCTION trg_integration_settlement_reviews_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Catatan tinjauan settlement Midtrans tidak dapat diubah atau dihapus (append-only): tambahkan catatan baru bila perlu'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "integration_settlement_reviews_append_only" BEFORE UPDATE OR DELETE ON "integration_settlement_reviews"
  FOR EACH ROW EXECUTE FUNCTION trg_integration_settlement_reviews_append_only();

-- ───────────── Pagar saat dimasukkan: syarat tinjauan dibaca LANGSUNG dari baris pencocokan (bukan dari tampilan), walau layanan dilewati ─────────────
--  • pembayaran harus punya baris pencocokan (= pembayaran web; pembayaran non-web tidak punya);
--  • status BUKAN COCOK (yang cocok tidak ada yang perlu ditinjau);
--  • `reasonAtReview` dan `batchIdAtReview` = keadaan pencocokan SAAT INI (peninjau menilai keadaan yang benar-benar berlaku, bukan yang sudah diganti impor);
--  • `seq` = catatan terakhir pembayaran itu + 1 (urut, tanpa lompatan);
--  • pelaku bukan pengguna sistem integrasi (tinjauan adalah keputusan manusia).
-- Baris pencocokan dikunci FOR SHARE: impor yang mengubah keadaan itu menunggu sampai catatan ini selesai (atau sebaliknya), sehingga keadaan yang diperiksa = keadaan yang tersimpan.
CREATE FUNCTION trg_integration_settlement_reviews_check() RETURNS trigger AS $$
DECLARE m RECORD; cur TEXT; next_seq INT; sys BOOLEAN;
BEGIN
  SELECT "status"::text AS "status", "reasonCode", "batchId" INTO m FROM "integration_settlement_matches" WHERE "paymentId" = NEW."paymentId" FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tinjauan settlement hanya untuk pembayaran web yang punya baris pencocokan settlement' USING ERRCODE = 'check_violation';
  END IF;
  IF m."status" = 'COCOK' THEN
    RAISE EXCEPTION 'Pembayaran ini sudah COCOK dengan laporan settlement Midtrans: tidak ada yang perlu ditinjau' USING ERRCODE = 'check_violation';
  END IF;
  cur := CASE WHEN m."status" = 'BELUM_DICOCOKKAN' THEN 'BELUM_DICOCOKKAN' ELSE m."reasonCode" END;
  IF NEW."reasonAtReview" IS DISTINCT FROM cur OR NEW."batchIdAtReview" IS DISTINCT FROM m."batchId" THEN
    RAISE EXCEPTION 'Keadaan pencocokan pembayaran ini sudah berubah (kini %): tinjau keadaan yang berlaku', cur USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(max("seq"), 0) + 1 INTO next_seq FROM "integration_settlement_reviews" WHERE "paymentId" = NEW."paymentId";
  IF NEW."seq" <> next_seq THEN
    RAISE EXCEPTION 'Urutan catatan tinjauan harus berurutan: seq berikutnya untuk pembayaran ini = %', next_seq USING ERRCODE = 'check_violation';
  END IF;
  SELECT "isSystem" INTO sys FROM "users" WHERE "id" = NEW."reviewedById";
  IF sys IS TRUE THEN
    RAISE EXCEPTION 'Tinjauan settlement adalah keputusan manusia: pengguna sistem integrasi tidak dapat meninjau' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "integration_settlement_reviews_check" BEFORE INSERT ON "integration_settlement_reviews"
  FOR EACH ROW EXECUTE FUNCTION trg_integration_settlement_reviews_check();
