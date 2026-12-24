-- INTEGRASI WEB UTAMA → FMS: TERMIN PEMBAYARAN INVOICE WEB (temuan audit P7-5). Hanya MENAMBAH satu kolom pada api_clients (tabel milik integrasi, bukan tabel lama);
-- tidak ada INSERT/UPDATE data. Sebelumnya invoice dari web selalu berjangka 0 hari: invoice DP langsung jatuh tempo pada hari terbit dan esoknya tampil terlambat
-- di piutang dan digest. "invoiceTermDays" = termin (hari kalender) untuk invoice yang dibuat otomatis oleh kredensial ini; NULL = ikut bawaan Pengaturan
-- perusahaan (company_settings.defaultPaymentTermDays + defaultDueDateBasis) PADA SAAT invoice dibuat. Baris yang sudah ada tetap NULL.
ALTER TABLE "api_clients" ADD COLUMN "invoiceTermDays" INTEGER;

-- Rentang sama dengan formulir invoice (0–365 hari); NULL diizinkan.
ALTER TABLE "api_clients" ADD CONSTRAINT "api_clients_invoiceTermDays_range" CHECK ("invoiceTermDays" IS NULL OR ("invoiceTermDays" >= 0 AND "invoiceTermDays" <= 365));
