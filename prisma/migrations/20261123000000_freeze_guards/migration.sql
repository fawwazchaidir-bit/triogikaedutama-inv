-- Pagar pembekuan untuk pengaitan akun pembayaran (Tahap 2) dan keputusan klasifikasi pembalikan.
-- Keduanya MENGUBAH angka sebuah tanggal (saldo akun, akun penampung 1-1450, pendapatan). Maka keduanya harus:
--   (a) memegang kunci BERSAMA yang sama dengan penutupan buku (kunci penasihat 'books_lock'; closePeriod memegangnya EKSKLUSIF) dan kunci BARIS rekening koran akun itu
--       (FOR SHARE; finalisasi / buka kembali rekonsiliasi memakai FOR UPDATE) — sehingga tidak ada celah di sela penutupan/finalisasi; lalu
--   (b) menolak bila tanggalnya sudah dibekukan: periode tertutup (tanggal <= booksLockedThrough) atau rekonsiliasi FINAL pada akun itu yang akhir periodenya >= tanggal.
-- Pagar ini bekerja juga untuk SQL langsung dan menjadi penentu akhir bila dua pengguna bersamaan.

CREATE FUNCTION trg_freeze_guard(account uuid, d date, what text) RETURNS void AS $$
DECLARE lock_date date; st RECORD;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('books_lock'));
  SELECT "booksLockedThrough" INTO lock_date FROM "company_settings" WHERE "id" = 1;
  IF lock_date IS NOT NULL AND d <= lock_date THEN
    RAISE EXCEPTION 'Buku sudah ditutup sampai %: % bertanggal % ditolak (angka periode itu sudah dibekukan)', lock_date, what, d USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM "bank_statements" WHERE "cashAccountId" = account FOR SHARE;
  SELECT "periodStart", "periodEnd" INTO st FROM "bank_statements"
   WHERE "cashAccountId" = account AND "status"::text = 'FINALIZED' AND "periodEnd" >= d ORDER BY "periodEnd" DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Rekonsiliasi FINAL % s.d. % pada akun ini memuat tanggal % (%): angka buku yang sudah difinalkan tidak boleh bergeser', st."periodStart", st."periodEnd", d, what USING ERRCODE = 'check_violation';
  END IF;
END;
$$ LANGUAGE plpgsql;

-- Jejak pengaitan (ALLOCATE) mengubah angka tanggal barisnya → pagar pembekuan terhadap akun tujuan.
CREATE OR REPLACE FUNCTION trg_payment_account_checks_check() RETURNS trigger AS $$
DECLARE p RECORD; o RECORD; acct RECORD;
BEGIN
  SELECT "entryType", "cashAccountId", "paymentDate", "reversesPaymentId" INTO p FROM "payments" WHERE "id" = NEW."paymentId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Pembayaran tidak ditemukan' USING ERRCODE = 'check_violation'; END IF;
  IF NEW."kind" = 'ALLOCATE' THEN
    IF p."entryType"::text NOT IN ('PAYMENT', 'REVERSAL') THEN
      RAISE EXCEPTION 'Alokasi hanya untuk pembayaran atau pembaliknya (refund punya akunnya sendiri)' USING ERRCODE = 'check_violation';
    END IF;
    IF p."cashAccountId" IS NOT NULL THEN
      RAISE EXCEPTION 'Baris ini sudah berakun: alokasi hanya mengisi yang masih kosong (isi-sekali)' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "isActive", "openingDate" INTO acct FROM "cash_accounts" WHERE "id" = NEW."accountId";
    IF NOT FOUND OR NOT acct."isActive" THEN
      RAISE EXCEPTION 'Akun tujuan tidak ditemukan atau tidak aktif' USING ERRCODE = 'check_violation';
    END IF;
    IF p."paymentDate" < acct."openingDate" THEN
      RAISE EXCEPTION 'Tanggal baris ini mendahului saldo awal akun tujuan: ditahan, tidak ada jalur timpa' USING ERRCODE = 'check_violation';
    END IF;
    IF p."entryType"::text = 'REVERSAL' THEN
      SELECT "cashAccountId" INTO o FROM "payments" WHERE "id" = p."reversesPaymentId";
      IF o."cashAccountId" IS DISTINCT FROM NEW."accountId" THEN
        RAISE EXCEPTION 'Pembalik harus memakai akun yang sama dengan pembayaran asalnya (alokasikan yang asli lebih dulu)' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    PERFORM trg_freeze_guard(NEW."accountId", p."paymentDate", CASE WHEN p."entryType"::text = 'REVERSAL' THEN 'pembalikan' ELSE 'pembayaran' END);
  ELSE
    IF p."entryType"::text <> 'PAYMENT' THEN
      RAISE EXCEPTION 'Konfirmasi hanya untuk baris pembayaran' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."kind" <> 'CONFIRM_NOT_DUPLICATE' THEN
      IF p."cashAccountId" IS NULL THEN
        RAISE EXCEPTION 'Pembayaran belum berakun: alokasikan dulu' USING ERRCODE = 'check_violation';
      END IF;
      SELECT "openingDate" INTO acct FROM "cash_accounts" WHERE "id" = p."cashAccountId";
      IF NEW."kind" = 'CONFIRM_ACCOUNT' AND NEW."accountId" IS DISTINCT FROM p."cashAccountId" THEN
        RAISE EXCEPTION 'Konfirmasi rekening harus menyebut akun yang tercatat pada pembayaran' USING ERRCODE = 'check_violation';
      ELSIF NEW."kind" = 'CONFIRM_IN_OPENING' AND NOT (p."paymentDate" < acct."openingDate") THEN
        RAISE EXCEPTION 'Pembayaran tidak mendahului saldo awal akunnya' USING ERRCODE = 'check_violation';
      ELSIF NEW."kind" = 'CONFIRM_OPENING_EXCLUDES' AND p."paymentDate" <> acct."openingDate" THEN
        RAISE EXCEPTION 'Pembayaran tidak tepat pada tanggal saldo awal akunnya' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Keputusan klasifikasi yang MENGUBAH status dihitung/dilewati (RECORDING_ERROR <-> bukan) mengubah angka sejak tanggal pembalik → pagar pembekuan.
-- Keputusan yang tidak mengubah status (mis. UANG NYATA atas pembalik yang belum diputuskan: tetap dihitung) tidak dikunci.
CREATE OR REPLACE FUNCTION trg_payment_reversal_reviews_check() RETURNS trigger AS $$
DECLARE rev RECORD; orig RECORD; acct RECORD; prev text; same_tx boolean;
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
  SELECT "kind"::text INTO prev FROM "payment_reversal_reviews" WHERE "reversalPaymentId" = NEW."reversalPaymentId" ORDER BY "seq" DESC LIMIT 1;
  -- Pengecualian: keputusan yang dicatat SATU TRANSAKSI dengan pembaliknya (pembalikan baru atas pembayaran pra-saldo-awal) tidak menggeser angka beku apa pun — pembalik itu
  -- baru lahir dalam transaksi ini dan langsung netral bersama aslinya (pencatatannya sendiri sudah dijaga kunci buku). Dikenali dari xmin baris pembalik = transaksi berjalan.
  SELECT (xmin::text = (pg_current_xact_id()::text::bigint % 4294967296)::text) INTO same_tx FROM "payments" WHERE "id" = NEW."reversalPaymentId";
  IF NOT COALESCE(same_tx, false) AND (NEW."kind"::text = 'RECORDING_ERROR') IS DISTINCT FROM (COALESCE(prev, '') = 'RECORDING_ERROR') THEN
    PERFORM trg_freeze_guard(rev."cashAccountId", rev."paymentDate", 'pembalikan');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
