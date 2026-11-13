-- Pembalikan pembayaran yang pembayaran ASLINYA bertanggal sebelum saldo awal akunnya.
-- Masalah (terbukti pada invoice 01151): buku melewati baris bertanggal sebelum saldo awal (dianggap sudah termasuk saldo awal), tetapi pembalikannya —
-- yang bertanggal hari koreksi — tetap dihitung. Hasilnya uang keluar tanpa pasangan: saldo akun, buku besar, laba rugi, arus kas, dan rekonsiliasi kurang.
-- Tidak ada aturan umum ("semua pembalikan setelah saldo awal diabaikan"): sebuah pembalikan bisa saja berkaitan dengan uang yang benar-benar keluar.
-- Karena itu keputusan dicatat PER PEMBALIKAN oleh Finance (salah catat vs uang nyata), append-only dengan alasan; riwayat transaksi tidak diubah/dihapus.
-- AMAN untuk data lama: hanya MENAMBAH tipe, tabel, dan trigger; tidak menyentuh baris yang ada. Tanpa keputusan, perilaku tetap seperti sebelumnya (dihitung) tetapi ditandai.
CREATE TYPE "ReversalKind" AS ENUM ('RECORDING_ERROR', 'MONEY_MOVED');

CREATE TABLE "payment_reversal_reviews" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "reversalPaymentId" UUID NOT NULL,
    "kind" "ReversalKind" NOT NULL,
    "reason" TEXT NOT NULL,
    "decidedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_reversal_reviews_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_reversal_reviews_reason" CHECK (length(btrim("reason")) >= 5)
);
CREATE UNIQUE INDEX "payment_reversal_reviews_seq_key" ON "payment_reversal_reviews"("seq");
CREATE INDEX "payment_reversal_reviews_reversalPaymentId_idx" ON "payment_reversal_reviews"("reversalPaymentId");
ALTER TABLE "payment_reversal_reviews" ADD CONSTRAINT "payment_reversal_reviews_reversalPaymentId_fkey" FOREIGN KEY ("reversalPaymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_reversal_reviews" ADD CONSTRAINT "payment_reversal_reviews_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only: keputusan tidak dapat diubah atau dihapus (mengubah keputusan = baris baru; yang berlaku adalah baris terbaru).
CREATE TRIGGER "payment_reversal_reviews_append_only" BEFORE UPDATE OR DELETE ON "payment_reversal_reviews"
  FOR EACH ROW EXECUTE FUNCTION trg_forbid_update_delete();

-- Pagar basis data: keputusan hanya sah untuk baris PEMBALIKAN (REVERSAL) yang pembayaran asalnya berakun, bertanggal SEBELUM saldo awal akun itu, dan yang
-- pembaliknya sendiri bertanggal pada/sesudah saldo awal (selain itu tidak ada yang perlu diputuskan: keduanya dihitung, atau keduanya dilewati).
CREATE FUNCTION trg_payment_reversal_reviews_check() RETURNS trigger AS $$
DECLARE rev RECORD; orig RECORD; acct RECORD;
BEGIN
  SELECT "entryType", "reversesPaymentId", "cashAccountId", "paymentDate" INTO rev FROM "payments" WHERE "id" = NEW."reversalPaymentId";
  IF NOT FOUND OR rev."entryType"::text <> 'REVERSAL' OR rev."reversesPaymentId" IS NULL THEN
    RAISE EXCEPTION 'Keputusan hanya untuk baris pembalikan pembayaran (REVERSAL)' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "cashAccountId", "paymentDate" INTO orig FROM "payments" WHERE "id" = rev."reversesPaymentId";
  IF orig."cashAccountId" IS NULL OR orig."cashAccountId" IS DISTINCT FROM rev."cashAccountId" THEN
    RAISE EXCEPTION 'Pembayaran asal harus berakun kas/bank yang sama dengan pembaliknya' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "openingDate" INTO acct FROM "cash_accounts" WHERE "id" = orig."cashAccountId";
  IF NOT (orig."paymentDate" < acct."openingDate") THEN
    RAISE EXCEPTION 'Pembayaran asal tidak mendahului saldo awal akun: buku menghitungnya, pembaliknya tidak perlu diklasifikasikan' USING ERRCODE = 'check_violation';
  END IF;
  IF rev."paymentDate" < acct."openingDate" THEN
    RAISE EXCEPTION 'Pembalikan bertanggal sebelum saldo awal akun: sudah tidak masuk buku, tidak perlu diklasifikasikan' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "payment_reversal_reviews_check" BEFORE INSERT ON "payment_reversal_reviews"
  FOR EACH ROW EXECUTE FUNCTION trg_payment_reversal_reviews_check();
