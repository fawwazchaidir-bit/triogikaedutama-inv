-- Pembayaran anti-ganda: ID permintaan (idempotency) + alasan pengecualian pembayaran serupa.
-- AMAN untuk data lama: semua kolom NULLABLE (pembayaran lama tidak diubah/dibuat ulang); ID unik hanya berlaku untuk nilai yang terisi
-- (PostgreSQL mengizinkan banyak NULL pada indeks unik). Tabel `payments` append-only: migrasi ini hanya MENAMBAH kolom, tidak menyentuh baris.
-- Kompatibel mundur: versi aplikasi lama tetap berjalan terhadap skema ini (kolom baru diabaikan).
ALTER TABLE "payments" ADD COLUMN "requestKey" UUID,
ADD COLUMN "requestHash" TEXT,
ADD COLUMN "duplicateOverrideReason" TEXT;

CREATE UNIQUE INDEX "payments_requestKey_key" ON "payments"("requestKey");
