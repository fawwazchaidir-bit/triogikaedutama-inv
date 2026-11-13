-- Notifikasi desktop (Web Push): perangkat yang diizinkan, pilihan kategori per pengguna, dan antrean kirim (outbox) yang dibuat atomik bersama aksi bisnis.
-- Hanya tabel baru; tidak ada tabel/trigger yang ada diubah. Endpoint push dibatasi HTTPS (pagar terakhir; layanan memeriksa daftar host yang diizinkan).
CREATE TABLE "push_subscriptions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSuccessAt" TIMESTAMP(3),
    "lastFailureAt" TIMESTAMP(3),
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "push_subscriptions_endpoint_https" CHECK ("endpoint" LIKE 'https://%' AND length("endpoint") <= 2048),
    CONSTRAINT "push_subscriptions_keys_len" CHECK (length("p256dh") BETWEEN 20 AND 200 AND length("auth") BETWEEN 8 AND 100)
);
CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "push_subscriptions"("endpoint");
CREATE INDEX "push_subscriptions_userId_idx" ON "push_subscriptions"("userId");
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "notification_preferences" (
    "userId" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("userId", "category")
);
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "notification_outbox" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "tag" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "outcome" TEXT,
    CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "notification_outbox_url_local" CHECK ("url" LIKE '/%' AND "url" NOT LIKE '//%'),
    CONSTRAINT "notification_outbox_outcome" CHECK ("outcome" IS NULL OR "outcome" IN ('SENT', 'NO_DEVICE', 'FAILED'))
);
CREATE UNIQUE INDEX "notification_outbox_userId_dedupeKey_key" ON "notification_outbox"("userId", "dedupeKey");
CREATE INDEX "notification_outbox_sentAt_availableAt_idx" ON "notification_outbox"("sentAt", "availableAt");
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
