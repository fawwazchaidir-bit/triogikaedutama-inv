-- GARIS DASAR SAKLAR PKP DARI PROFIL PAJAK LAMA (PKP-1; keputusan CEO #137). Hanya tabel BARU (`pkp_status_changes`) yang diisi; `company_settings` TIDAK diubah.
-- Bila riwayat saklar masih kosong: satu baris garis dasar `isPkp = company_settings.isPkp`, tanggal berlaku = tanggal saldo awal perusahaan (saldo awal akun kas/bank
-- paling awal), atau 2026-01-01 bila belum ada akun; alasan "Garis dasar dari profil pajak lama (#137)"; pelaku = Administrator pertama (trigger menolak pengguna sistem).
-- Idempoten: tidak melakukan apa-apa bila riwayat sudah berisi, pengaturan perusahaan belum ada, atau belum ada Administrator (dijalankan ulang oleh seed sesudah
-- Administrator pertama dibuat). Fungsi yang sama dipanggil `seedPkpBaseline` (src/server/services/pkp-status.ts).

CREATE FUNCTION pkp_seed_baseline() RETURNS integer AS $$
DECLARE s RECORD; admin_id UUID; eff DATE;
BEGIN
  LOCK TABLE "pkp_status_changes" IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM "pkp_status_changes") THEN RETURN 0; END IF;
  SELECT "isPkp" INTO s FROM "company_settings" WHERE "id" = 1;
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT "id" INTO admin_id FROM "users" WHERE "role" = 'ADMIN' AND "isSystem" IS NOT TRUE ORDER BY "createdAt", "id" LIMIT 1;
  IF admin_id IS NULL THEN RETURN 0; END IF;
  SELECT coalesce(min("openingDate"), DATE '2026-01-01') INTO eff FROM "cash_accounts";
  INSERT INTO "pkp_status_changes" ("seq", "isPkp", "effectiveDate", "reason", "createdById")
    VALUES (1, s."isPkp", eff, 'Garis dasar dari profil pajak lama (#137)', admin_id);
  RETURN 1;
END;
$$ LANGUAGE plpgsql;

SELECT pkp_seed_baseline();
