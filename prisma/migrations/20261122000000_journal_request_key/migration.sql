-- Jurnal manual anti-ganda: ID permintaan (kirim ulang aman) + alasan jurnal serupa tetap dicatat.
-- Kolom hanya terisi saat INSERT (jurnal append-only: UPDATE/DELETE dilarang oleh trigger yang sudah ada).
ALTER TABLE "journal_entries" ADD COLUMN "requestKey" UUID,
ADD COLUMN "requestHash" TEXT,
ADD COLUMN "duplicateOverrideReason" TEXT;

CREATE UNIQUE INDEX "journal_entries_requestKey_key" ON "journal_entries"("requestKey");

-- ID dan sidik jari selalu berpasangan; alasan konfirmasi minimal 5 karakter; pembalik tidak membawa ID permintaan (pembalikan diatur kunci unik reversesJournalId).
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_request_shape" CHECK (
  (("requestKey" IS NULL) = ("requestHash" IS NULL))
  AND ("duplicateOverrideReason" IS NULL OR length(btrim("duplicateOverrideReason")) >= 5)
  AND ("requestKey" IS NULL OR "entryType"::text = 'ENTRY')
);
