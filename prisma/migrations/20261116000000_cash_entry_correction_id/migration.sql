-- Penanda KOREKSI pada pasangan entri (pembalik + pengganti) yang dibuat aksi Koreksi di rekonsiliasi: keduanya memakai correctionId yang sama.
-- Laporan arus kas memakai penanda ini agar pasangan itu tidak terbaca sebagai "entri masuk/keluar" (tidak ada uang yang bergerak);
-- saldo dan laporan per kategori tetap menghitungnya. AMAN untuk data lama: kolom NULLABLE, tanpa FK, tidak menyentuh baris yang ada.
ALTER TABLE "cash_entries" ADD COLUMN "correctionId" UUID;

-- Penanda tidak boleh berubah saat keputusan persetujuan (tambahkan ke daftar kolom yang tidak boleh berubah).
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
     OR NEW."duplicateOverrideReason" IS DISTINCT FROM OLD."duplicateOverrideReason"
     OR NEW."correctionId" IS DISTINCT FROM OLD."correctionId" THEN
    RAISE EXCEPTION 'Isi entri kas tidak boleh diubah; hanya keputusan persetujuan yang dicatat' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
