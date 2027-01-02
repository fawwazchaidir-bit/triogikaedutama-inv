-- SAKLAR STATUS PKP MANUAL (LMS-F7; keputusan CEO #129(a); kontrak LMS→FMS v2 F-7). Hanya MENAMBAH struktur; tidak ada INSERT/UPDATE data.
-- Administrator mencatat perubahan status PKP perusahaan BESERTA TANGGAL BERLAKU (alasan >= 5 karakter, pelaku manusia, waktu). Sistem TIDAK PERNAH mengubahnya otomatis
-- (indikator omzet terhadap Rp4,8 M hanya informasi, #129(b)). Status PKP pada tanggal D = baris dengan tanggal berlaku <= D yang terbesar (seri terbesar bila tanggal sama).
-- Selama status itu PKP, pengaman #110 berlaku untuk pesanan web dan LMS bertanggal >= tanggal berlaku (#129(c)): tidak diterbitkan, masuk kotak Pengecualian.
-- Tabel lama TIDAK diubah: `company_settings.isPkp` (profil pajak, dipakai perhitungan PPN invoice manual) tetap apa adanya; pengaman integrasi memeriksa KEDUANYA (gagal-aman).
--  pkp_status_changes : append-only (trigger menolak UPDATE/DELETE); `seq` naik 1, 2, 3 … tanpa lompatan.

-- CreateTable
CREATE TABLE "pkp_status_changes" (
    "seq" INTEGER NOT NULL,
    "isPkp" BOOLEAN NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pkp_status_changes_pkey" PRIMARY KEY ("seq")
);

-- CreateIndex
CREATE INDEX "pkp_status_changes_effectiveDate_seq_idx" ON "pkp_status_changes"("effectiveDate", "seq");

-- AddForeignKey (RESTRICT: pengguna pencatat tidak dapat dihapus)
ALTER TABLE "pkp_status_changes" ADD CONSTRAINT "pkp_status_changes_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Pagar bentuk data ─────────────
ALTER TABLE "pkp_status_changes" ADD CONSTRAINT "pkp_status_changes_reason_min5" CHECK (length(btrim("reason")) >= 5);
ALTER TABLE "pkp_status_changes" ADD CONSTRAINT "pkp_status_changes_reason_max" CHECK (length("reason") <= 400);
ALTER TABLE "pkp_status_changes" ADD CONSTRAINT "pkp_status_changes_seq_positive" CHECK ("seq" >= 1);

-- ───────────── Append-only ─────────────
CREATE FUNCTION trg_pkp_status_changes_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Riwayat status PKP tidak dapat diubah atau dihapus (append-only): catat perubahan baru bila perlu'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "pkp_status_changes_append_only" BEFORE UPDATE OR DELETE ON "pkp_status_changes"
  FOR EACH ROW EXECUTE FUNCTION trg_pkp_status_changes_append_only();

-- ───────────── Pagar saat dimasukkan (walau layanan dilewati) ─────────────
--  • `seq` = seri terakhir + 1 (tabel dikunci agar dua pencatatan bersamaan tidak memperoleh seri sama);
--  • pelaku manusia berperan Administrator (#129(a)), bukan pengguna sistem integrasi.
CREATE FUNCTION trg_pkp_status_changes_check() RETURNS trigger AS $$
DECLARE next_seq INT; u RECORD;
BEGIN
  LOCK TABLE "pkp_status_changes" IN SHARE ROW EXCLUSIVE MODE;
  SELECT coalesce(max("seq"), 0) + 1 INTO next_seq FROM "pkp_status_changes";
  IF NEW."seq" <> next_seq THEN
    RAISE EXCEPTION 'Urutan riwayat status PKP harus berurutan: seq berikutnya = %', next_seq USING ERRCODE = 'check_violation';
  END IF;
  SELECT "isSystem", "role"::text AS "role" INTO u FROM "users" WHERE "id" = NEW."createdById";
  IF u."isSystem" IS TRUE OR u."role" IS DISTINCT FROM 'ADMIN' THEN
    RAISE EXCEPTION 'Status PKP hanya dapat diubah Administrator (keputusan #129)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "pkp_status_changes_check" BEFORE INSERT ON "pkp_status_changes"
  FOR EACH ROW EXECUTE FUNCTION trg_pkp_status_changes_check();
