-- Entri kas dari mutasi bank: ikat entri ke baris rekening koran asalnya agar satu baris tidak dapat diajukan dua kali.
-- AMAN untuk data lama: kolom NULLABLE, tanpa FK (entri append-only), tanpa menyentuh baris yang ada. Kompatibel mundur (aplikasi lama mengabaikan kolom ini).
ALTER TABLE "cash_entries" ADD COLUMN "bankLineId" UUID;

CREATE INDEX "cash_entries_bankLineId_idx" ON "cash_entries"("bankLineId");

-- Satu baris mutasi hanya boleh punya SATU pengajuan yang masih menunggu persetujuan (pagar terakhir bila lapisan service terlewati).
CREATE UNIQUE INDEX "cash_entries_bankLineId_pending_key" ON "cash_entries"("bankLineId")
  WHERE "bankLineId" IS NOT NULL AND "status" = 'PENDING' AND "entryType" = 'ENTRY';

-- Keputusan persetujuan tidak boleh mengubah tautan baris (tambahkan "bankLineId" ke daftar kolom yang tidak boleh berubah).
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
     OR NEW."reason" IS DISTINCT FROM OLD."reason" OR NEW."bankLineId" IS DISTINCT FROM OLD."bankLineId" THEN
    RAISE EXCEPTION 'Isi entri kas tidak boleh diubah; hanya keputusan persetujuan yang dicatat' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
