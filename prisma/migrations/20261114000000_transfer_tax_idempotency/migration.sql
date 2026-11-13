-- Anti-ganda untuk TRANSFER antar akun dan SETORAN PAJAK (entri kas): ID permintaan (idempotency) + alasan pengecualian transaksi serupa.
-- AMAN untuk data lama: semua kolom NULLABLE (transfer/entri lama tidak diubah); indeks unik hanya berlaku untuk nilai yang terisi
-- (PostgreSQL mengizinkan banyak NULL). Tabel append-only: migrasi hanya MENAMBAH kolom, tidak menyentuh baris.
-- Kompatibel mundur: versi aplikasi lama tetap berjalan terhadap skema ini (kolom baru diabaikan).
ALTER TABLE "cash_transfers" ADD COLUMN "requestKey" UUID,
ADD COLUMN "requestHash" TEXT,
ADD COLUMN "duplicateOverrideReason" TEXT;
CREATE UNIQUE INDEX "cash_transfers_requestKey_key" ON "cash_transfers"("requestKey");

ALTER TABLE "cash_entries" ADD COLUMN "requestKey" UUID,
ADD COLUMN "requestHash" TEXT,
ADD COLUMN "duplicateOverrideReason" TEXT;
CREATE UNIQUE INDEX "cash_entries_requestKey_key" ON "cash_entries"("requestKey");

-- Keputusan persetujuan tidak boleh mengubah ID permintaan/alasan pengecualian (tambahkan ke daftar kolom yang tidak boleh berubah).
CREATE OR REPLACE FUNCTION trg_cash_entries_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'PENDING' OR OLD."entryType" <> 'ENTRY' THEN
      RAISE EXCEPTION 'Entri kas yang sudah diproses bersifat append-only: DELETE dilarang (gunakan pembalikan)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" <> 'PENDING' THEN
    RAISE EXCEPTION 'Entri kas yang sudah diproses bersifat append-only: UPDATE dilarang (gunakan pembalikan)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."status" = 'PENDING' THEN
    RAISE EXCEPTION 'Entri kas menunggu persetujuan tidak dapat diubah isinya; hapus lalu catat ulang' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."entryType" <> OLD."entryType" OR NEW."reversesEntryId" IS DISTINCT FROM OLD."reversesEntryId"
     OR NEW."entryDate" <> OLD."entryDate" OR NEW."direction" <> OLD."direction" OR NEW."amount" <> OLD."amount"
     OR NEW."cashAccountId" <> OLD."cashAccountId" OR NEW."counterAccountId" <> OLD."counterAccountId"
     OR NEW."description" <> OLD."description" OR NEW."payee" IS DISTINCT FROM OLD."payee" OR NEW."reference" IS DISTINCT FROM OLD."reference"
     OR NEW."proofFileId" IS DISTINCT FROM OLD."proofFileId" OR NEW."createdById" <> OLD."createdById" OR NEW."createdAt" <> OLD."createdAt"
     OR NEW."reason" IS DISTINCT FROM OLD."reason" OR NEW."bankLineId" IS DISTINCT FROM OLD."bankLineId"
     OR NEW."requestKey" IS DISTINCT FROM OLD."requestKey" OR NEW."requestHash" IS DISTINCT FROM OLD."requestHash"
     OR NEW."duplicateOverrideReason" IS DISTINCT FROM OLD."duplicateOverrideReason" THEN
    RAISE EXCEPTION 'Isi entri kas tidak boleh diubah; hanya keputusan persetujuan yang dicatat' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
