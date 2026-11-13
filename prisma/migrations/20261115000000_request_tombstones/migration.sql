-- Jejak ID permintaan (anti-ganda) untuk entitas yang DIHAPUS: pengajuan entri kas yang dibatalkan pencatatnya dihapus dari cash_entries
-- (satu-satunya penghapusan yang diizinkan), sehingga ID permintaannya ikut hilang. Tanpa jejak, mengirim ulang dengan ID yang sama
-- (respons hilang, klik ganda, tab lain) akan membuat pengajuan BARU. Tabel ini menyimpan ID itu selamanya: kirim ulang dijawab "sudah dibatalkan".
-- AMAN untuk data lama: hanya MENAMBAH tabel dan satu trigger; tidak menyentuh baris yang ada. Kompatibel mundur.
CREATE TABLE "request_tombstones" (
    "requestKey" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "actorId" UUID NOT NULL,
    "requestHash" TEXT,
    "outcome" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "request_tombstones_pkey" PRIMARY KEY ("requestKey"),
    CONSTRAINT "request_tombstones_outcome" CHECK ("outcome" IN ('CANCELLED')),
    CONSTRAINT "request_tombstones_scope" CHECK ("scope" IN ('CASH_ENTRY'))
);
CREATE INDEX "request_tombstones_actorId_idx" ON "request_tombstones"("actorId");

-- Append-only: jejak tidak dapat diubah atau dihapus.
CREATE TRIGGER "request_tombstones_append_only" BEFORE UPDATE OR DELETE ON "request_tombstones"
  FOR EACH ROW EXECUTE FUNCTION trg_forbid_update_delete();

-- Pagar terakhir: ID permintaan yang pernah dibatalkan tidak dapat dipakai lagi untuk entri kas baru (walau service dilewati).
CREATE FUNCTION trg_cash_entries_request_key_tombstone() RETURNS trigger AS $$
BEGIN
  IF NEW."requestKey" IS NOT NULL AND EXISTS (SELECT 1 FROM "request_tombstones" WHERE "requestKey" = NEW."requestKey") THEN
    RAISE EXCEPTION 'ID permintaan ini sudah dipakai untuk pengajuan yang dibatalkan dan tidak dapat dipakai lagi' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "cash_entries_request_key_tombstone" BEFORE INSERT ON "cash_entries"
  FOR EACH ROW EXECUTE FUNCTION trg_cash_entries_request_key_tombstone();
