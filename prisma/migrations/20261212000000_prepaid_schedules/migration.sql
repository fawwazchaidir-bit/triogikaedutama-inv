-- WP-08 — Beban dibayar di muka (docs/RENCANA-AKRUAL.md §5.1, §5.2 R9, §5.3, §7, §8 WP-08).
-- ADITIF: satu tabel baru + trigger pada tabel baru + dua trigger BARU pada tabel lama (vendor_bill_payments: eksklusif dengan jadwal;
-- coa_accounts: pembekuan akun lawan entri berjadwal). Tabel & trigger lama tidak diubah; buku kas tidak tersentuh (entri kas tetap Dr beban / Cr kas).
-- Keputusan pimpinan 7 Des 2026 (WP-08):
--   (1) entri < S boleh berjadwal (bagian saldo awal R0; dapat diubah sampai saldo awal dikunci WP-09); jadwal pertama wajib berakhir ≥ S.
--   (2) jadwal pertama: akhir manfaat SETELAH akhir bulan pembayaran; mulai boleh sebelum tanggal entri (catch-up pada tanggal entri); maks 1.096 hari.
--   (3) rumus harian §5.1, satu jurnal per entri per bulan, Dr akun beban entri / Cr 1-1500.
--   (4) perubahan = seq berikutnya (alasan ≥ 5 karakter), berlaku surut sejak tanggal entri sampai WP-10 (effectiveFrom ≥ tanggal entri);
--       "hentikan jadwal" = seq dengan akhir lebih awal (sisa dibebankan seketika).
--   (5) pembalikan entri menghentikan amortisasi; jadwal baru pada entri yang sudah dibalik ditolak.
--   (6) nominal jadwal ≤ nominal entri; entri tidak boleh sekaligus tertaut tagihan pemasok DAN berjadwal.
--   Kunci buku kas TIDAK berlaku untuk jadwal (sama dengan WP-07; pembekuan buku akrual menyusul WP-10).

-- CreateTable
CREATE TABLE "prepaid_schedules" (
    "id" UUID NOT NULL,
    "cashEntryId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "coverageStart" DATE NOT NULL,
    "coverageEnd" DATE NOT NULL,
    "amount" BIGINT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "reason" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prepaid_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "prepaid_schedules_cashEntryId_seq_key" ON "prepaid_schedules"("cashEntryId", "seq");

-- AddForeignKey
ALTER TABLE "prepaid_schedules" ADD CONSTRAINT "prepaid_schedules_cashEntryId_fkey" FOREIGN KEY ("cashEntryId") REFERENCES "cash_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "prepaid_schedules" ADD CONSTRAINT "prepaid_schedules_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────── Isi baris ───────────────────────────
ALTER TABLE "prepaid_schedules"
  ADD CONSTRAINT "prepaid_schedules_seq" CHECK ("seq" >= 1),
  ADD CONSTRAINT "prepaid_schedules_amount" CHECK ("amount" > 0),
  ADD CONSTRAINT "prepaid_schedules_period" CHECK ("coverageStart" <= "coverageEnd"),
  ADD CONSTRAINT "prepaid_schedules_max_days" CHECK ("coverageEnd" - "coverageStart" <= 1095),
  ADD CONSTRAINT "prepaid_schedules_reason" CHECK ("seq" = 1 OR ("reason" IS NOT NULL AND length(btrim("reason")) >= 5));

-- ─────────────────────────── Penambahan jadwal ───────────────────────────
-- Kunci: entri kas (FOR UPDATE) — sama dengan service, persetujuan, pembalikan, penarikan, dan tautan tagihan.
-- Syarat: buku akrual aktif (S terisi); entri ENTRY keluar, menunggu/disetujui, belum dibalik; akun lawan berjenis BEBAN; nominal ≤ nominal entri;
-- seq = terakhir + 1; entri tidak tertaut tagihan pemasok. seq 1: effectiveFrom = tanggal entri, akhir manfaat > akhir bulan entri dan ≥ S.
-- seq berikutnya: effectiveFrom ≥ tanggal entri (WP-10 menambah batas periode akrual tertutup).
CREATE FUNCTION trg_prepaid_schedules_insert_check() RETURNS trigger AS $$
DECLARE s date; e RECORD; acct RECORD; last_seq int;
BEGIN
  SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
  IF s IS NULL THEN
    RAISE EXCEPTION 'Jadwal prabayar belum dapat dicatat: buku akrual belum diaktifkan' USING ERRCODE = 'check_violation';
  END IF;
  SELECT "entryType", "direction", "status", "entryDate", "amount", "counterAccountId" INTO e FROM "cash_entries" WHERE "id" = NEW."cashEntryId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Jadwal prabayar: entri kas tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF e."entryType" <> 'ENTRY' OR e."direction" <> 'OUT' OR e."status" NOT IN ('PENDING', 'APPROVED')
     OR EXISTS (SELECT 1 FROM "cash_entries" r WHERE r."reversesEntryId" = NEW."cashEntryId") THEN
    RAISE EXCEPTION 'Jadwal prabayar: entri kas harus pengeluaran yang menunggu/disetujui dan belum dibalik' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('coa_cash_mapping'));
  SELECT "code", "type" INTO acct FROM "coa_accounts" WHERE "id" = e."counterAccountId";
  IF acct."type" <> 'BEBAN' THEN
    RAISE EXCEPTION 'Jadwal prabayar: akun lawan entri harus akun beban (akun %)', acct."code" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."amount" > e."amount" THEN
    RAISE EXCEPTION 'Jadwal prabayar: nominal jadwal (%) melebihi nominal entri (%)', NEW."amount", e."amount" USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "vendor_bill_payments" WHERE "cashEntryId" = NEW."cashEntryId") THEN
    RAISE EXCEPTION 'Jadwal prabayar: entri kas sudah tertaut tagihan pemasok' USING ERRCODE = 'check_violation';
  END IF;
  SELECT max("seq") INTO last_seq FROM "prepaid_schedules" WHERE "cashEntryId" = NEW."cashEntryId";
  IF NEW."seq" <> COALESCE(last_seq, 0) + 1 THEN
    RAISE EXCEPTION 'Jadwal prabayar: urutan harus %, bukan %', COALESCE(last_seq, 0) + 1, NEW."seq" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."seq" = 1 THEN
    IF NEW."effectiveFrom" <> e."entryDate" THEN
      RAISE EXCEPTION 'Jadwal prabayar pertama berlaku sejak tanggal entri (%)', e."entryDate" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."coverageEnd" <= (date_trunc('month', e."entryDate") + interval '1 month - 1 day')::date THEN
      RAISE EXCEPTION 'Jadwal prabayar: akhir periode manfaat harus setelah akhir bulan pembayaran (%)', (date_trunc('month', e."entryDate") + interval '1 month - 1 day')::date USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."coverageEnd" < s THEN
      RAISE EXCEPTION 'Jadwal prabayar: periode manfaat berakhir sebelum buku akrual dimulai (%)', s USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."effectiveFrom" < e."entryDate" THEN
    RAISE EXCEPTION 'Perubahan jadwal prabayar tidak boleh berlaku sebelum tanggal entri (%)', e."entryDate" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "prepaid_schedules_insert_check" BEFORE INSERT ON "prepaid_schedules"
  FOR EACH ROW EXECUTE FUNCTION trg_prepaid_schedules_insert_check();

-- Append-only; satu-satunya penghapusan: ikut terhapus bersama entri kas MENUNGGU yang ditarik pembuatnya (ON DELETE CASCADE — entrinya sudah tiada).
CREATE FUNCTION trg_prepaid_schedules_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "cash_entries" WHERE "id" = OLD."cashEntryId") THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Jadwal prabayar bersifat append-only (tidak dapat diubah/dihapus); ubah jadwal = urutan berikutnya' USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "prepaid_schedules_guard" BEFORE UPDATE OR DELETE ON "prepaid_schedules"
  FOR EACH ROW EXECUTE FUNCTION trg_prepaid_schedules_guard();

-- ─────────────────────────── Pagar baru pada tabel lama (trigger BARU; trigger lama tidak diubah) ───────────────────────────
-- Tautan tagihan pada entri berjadwal ditolak. Nama "zz" → berjalan SETELAH vendor_bill_payments_insert_check yang sudah mengunci entri (FOR UPDATE),
-- sehingga jadwal yang dicatat serentak selalu terlihat.
CREATE FUNCTION trg_vendor_bill_payments_prepaid_check() RETURNS trigger AS $$
BEGIN
  PERFORM 1 FROM "cash_entries" WHERE "id" = NEW."cashEntryId" FOR UPDATE;
  IF EXISTS (SELECT 1 FROM "prepaid_schedules" WHERE "cashEntryId" = NEW."cashEntryId") THEN
    RAISE EXCEPTION 'Tautan pembayaran tagihan: entri kas sudah memiliki jadwal prabayar' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "vendor_bill_payments_zz_prepaid_check" BEFORE INSERT ON "vendor_bill_payments"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bill_payments_prepaid_check();

-- Akun lawan entri berjadwal: kode, jenis, dan seksi dibekukan (aturan "hanya akun beban" berlaku surut bila tidak).
CREATE FUNCTION trg_coa_prepaid_freeze() RETURNS trigger AS $$
BEGIN
  IF (NEW."code" <> OLD."code" OR NEW."type" <> OLD."type" OR NEW."section" <> OLD."section")
     AND EXISTS (SELECT 1 FROM "prepaid_schedules" p JOIN "cash_entries" e ON e."id" = p."cashEntryId" WHERE e."counterAccountId" = OLD."id") THEN
    RAISE EXCEPTION 'Akun % sudah dipakai entri berjadwal prabayar: kode/jenis tidak boleh diubah', OLD."code" USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "coa_zz_prepaid_freeze" BEFORE UPDATE ON "coa_accounts"
  FOR EACH ROW EXECUTE FUNCTION trg_coa_prepaid_freeze();
