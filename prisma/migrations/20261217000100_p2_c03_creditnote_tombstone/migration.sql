-- P2 C-03 (keputusan #93): draft nota kredit yang DIHAPUS meninggalkan jejak ID permintaan (request_tombstones, scope 'CREDIT_NOTE') sehingga
-- kirim ulang dengan ID yang sama dijawab "sudah dibatalkan", bukan membuat draft baru — sama seperti pengajuan entri kas.
-- Aditif: CHECK scope hanya DILONGGARKAN (nilai lama tetap sah); trigger baru pada credit_notes. Tabel tetap append-only.
ALTER TABLE "request_tombstones" DROP CONSTRAINT "request_tombstones_scope";
ALTER TABLE "request_tombstones" ADD CONSTRAINT "request_tombstones_scope" CHECK ("scope" IN ('CASH_ENTRY', 'CREDIT_NOTE'));

-- Pagar terakhir: ID permintaan yang pernah dibatalkan tidak dapat dipakai lagi untuk nota kredit baru (walau service dilewati).
CREATE FUNCTION trg_credit_notes_request_key_tombstone() RETURNS trigger AS $$
BEGIN
  IF NEW."requestKey" IS NOT NULL AND EXISTS (SELECT 1 FROM "request_tombstones" WHERE "requestKey" = NEW."requestKey") THEN
    RAISE EXCEPTION 'ID permintaan ini sudah dipakai untuk pengajuan yang dibatalkan dan tidak dapat dipakai lagi' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "credit_notes_request_key_tombstone" BEFORE INSERT ON "credit_notes"
  FOR EACH ROW EXECUTE FUNCTION trg_credit_notes_request_key_tombstone();
