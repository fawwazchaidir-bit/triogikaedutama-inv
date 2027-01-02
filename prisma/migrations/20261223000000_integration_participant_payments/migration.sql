-- INTEGRASI WEB UTAMA → FMS (fase 1: pembayaran peserta Midtrans → invoice otomatis). Hanya MENAMBAH struktur; baris lama tidak diubah dan tidak dipindahkan.
--  (1) users.isSystem: pengguna SISTEM non-login (satu per kredensial integrasi) sebagai pelaku invoice/pembayaran/audit hasil integrasi.
--  (2) Kolom asal eksternal (externalSource + externalRef; keduanya NULL atau keduanya terisi, unik berpasangan) pada customers, invoices, payments; payments.externalMeta (JSON informasi).
--      Setelah terisi, asal eksternal invoices & customers tidak boleh berubah (trigger kecil terpisah; fungsi pagar invoices yang besar TIDAK ditulis ulang).
--      payments sudah append-only (trg_payments_guard membandingkan seluruh baris), jadi kolom barunya otomatis tak berubah.
--  (3) Keunikan pelanggan nama+kota (customers_normalizedName_cityKey_key) diganti indeks unik PARSIAL yang hanya berlaku untuk pelanggan manual (externalSource IS NULL):
--      dua peserta web bernama sama (email berbeda) harus boleh ada. Semua pelanggan lama berasal manual (externalSource NULL), jadi aturan lama berlaku persis seperti sebelumnya.
--      Indeks parsial tidak dikenali Prisma (tidak ada @@unique di schema.prisma; didokumentasikan pada field cityKey) dan tidak dianggap drift.
--  (4) api_clients: pengguna sistem (systemUserId, unik), akun penerima pembayaran (receivingCashAccountId) dan tanggal go-live (goLiveDate); semua nullable.
--  (5) integration_events: kotak masuk pengecualian integrasi (penolakan bisnis yang perlu ditangani Finance), satu baris per (kredensial, externalId).
-- Migrasi ini TIDAK membuat pengguna sistem, pelanggan, invoice, atau pembayaran apa pun (tanpa INSERT data).

-- CreateEnum
CREATE TYPE "IntegrationEventStatus" AS ENUM ('OPEN', 'RESOLVED', 'DISMISSED');

-- ───────────── Kolom baru ─────────────
ALTER TABLE "users" ADD COLUMN "isSystem" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "customers" ADD COLUMN "externalRef" TEXT, ADD COLUMN "externalSource" TEXT;
ALTER TABLE "invoices" ADD COLUMN "externalRef" TEXT, ADD COLUMN "externalSource" TEXT;
ALTER TABLE "payments" ADD COLUMN "externalMeta" JSONB, ADD COLUMN "externalRef" TEXT, ADD COLUMN "externalSource" TEXT;

ALTER TABLE "api_clients" ADD COLUMN "goLiveDate" DATE, ADD COLUMN "receivingCashAccountId" UUID, ADD COLUMN "systemUserId" UUID;

-- ───────────── Keunikan pelanggan: dari "semua baris" menjadi "hanya pelanggan manual" ─────────────
DROP INDEX "customers_normalizedName_cityKey_key";
CREATE UNIQUE INDEX "customers_identity_manual_key" ON "customers"("normalizedName", "cityKey") WHERE "externalSource" IS NULL;

-- ───────────── Kunci alami eksternal (NULL tidak saling bentrok → baris biasa tidak terpengaruh) ─────────────
CREATE UNIQUE INDEX "customers_externalSource_externalRef_key" ON "customers"("externalSource", "externalRef");
CREATE UNIQUE INDEX "invoices_externalSource_externalRef_key" ON "invoices"("externalSource", "externalRef");
CREATE UNIQUE INDEX "payments_externalSource_externalRef_key" ON "payments"("externalSource", "externalRef");
CREATE UNIQUE INDEX "api_clients_systemUserId_key" ON "api_clients"("systemUserId");

-- Pasangan: keduanya NULL (data biasa) atau keduanya terisi dan tidak kosong (data eksternal). IS NOT NULL ditulis eksplisit: length(btrim(NULL)) > 0 bernilai NULL, dan CHECK meloloskan NULL.
ALTER TABLE "customers" ADD CONSTRAINT "customers_external_pair" CHECK (
  ("externalSource" IS NULL AND "externalRef" IS NULL)
  OR ("externalSource" IS NOT NULL AND "externalRef" IS NOT NULL AND length(btrim("externalSource")) > 0 AND length(btrim("externalRef")) > 0));
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_external_pair" CHECK (
  ("externalSource" IS NULL AND "externalRef" IS NULL)
  OR ("externalSource" IS NOT NULL AND "externalRef" IS NOT NULL AND length(btrim("externalSource")) > 0 AND length(btrim("externalRef")) > 0));
ALTER TABLE "payments" ADD CONSTRAINT "payments_external_pair" CHECK (
  ("externalSource" IS NULL AND "externalRef" IS NULL)
  OR ("externalSource" IS NOT NULL AND "externalRef" IS NOT NULL AND length(btrim("externalSource")) > 0 AND length(btrim("externalRef")) > 0));

-- ───────────── Asal eksternal tidak boleh diubah setelah terisi (invoices & customers) ─────────────
-- Pagar kecil dan terpisah. Mengisi baris yang masih NULL diizinkan (baris dibuat dulu, asalnya dicatat kemudian dalam transaksi yang sama);
-- mengubah ke nilai lain atau mengosongkannya DITOLAK.
CREATE FUNCTION trg_external_origin_immutable() RETURNS trigger AS $$
BEGIN
  IF (OLD."externalSource" IS NOT NULL OR OLD."externalRef" IS NOT NULL)
     AND (NEW."externalSource" IS DISTINCT FROM OLD."externalSource" OR NEW."externalRef" IS DISTINCT FROM OLD."externalRef") THEN
    RAISE EXCEPTION 'Asal eksternal (externalSource/externalRef) pada % tidak boleh diubah setelah terisi', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "invoices_external_immutable" BEFORE UPDATE ON "invoices" FOR EACH ROW EXECUTE FUNCTION trg_external_origin_immutable();
CREATE TRIGGER "customers_external_immutable" BEFORE UPDATE ON "customers" FOR EACH ROW EXECUTE FUNCTION trg_external_origin_immutable();

-- ───────────── Kotak masuk pengecualian integrasi ─────────────
CREATE TABLE "integration_events" (
    "id" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "externalId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "status" "IntegrationEventStatus" NOT NULL DEFAULT 'OPEN',
    "reason" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "requestBody" JSONB NOT NULL,
    "lastRequestId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" UUID,
    "resolution" TEXT,
    "resolutionNote" TEXT,
    "invoiceId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "integration_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "integration_events_attempts" CHECK ("attempts" >= 1),
    -- OPEN = belum ditutup; RESOLVED/DISMISSED = sudah ditutup dan waktunya tercatat.
    CONSTRAINT "integration_events_status_shape" CHECK (
      ("status" = 'OPEN' AND "resolvedAt" IS NULL) OR ("status" <> 'OPEN' AND "resolvedAt" IS NOT NULL)),
    -- Diabaikan secara manual: wajib ada pelaku dan alasan (>= 5 karakter).
    CONSTRAINT "integration_events_dismiss_reason" CHECK (
      "status" <> 'DISMISSED' OR ("resolvedById" IS NOT NULL AND length(btrim(COALESCE("resolutionNote", ''))) >= 5))
);
CREATE INDEX "integration_events_status_createdAt_idx" ON "integration_events"("status", "createdAt");
CREATE INDEX "integration_events_orderId_idx" ON "integration_events"("orderId");
CREATE UNIQUE INDEX "integration_events_clientId_externalId_key" ON "integration_events"("clientId", "externalId");

-- ───────────── Kunci asing (semua RESTRICT: tidak ada penghapusan beruntun ke data keuangan) ─────────────
ALTER TABLE "api_clients" ADD CONSTRAINT "api_clients_systemUserId_fkey" FOREIGN KEY ("systemUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "api_clients" ADD CONSTRAINT "api_clients_receivingCashAccountId_fkey" FOREIGN KEY ("receivingCashAccountId") REFERENCES "cash_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "api_clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
