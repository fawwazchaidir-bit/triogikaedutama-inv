-- K-14 (keputusan #81, temuan audit B-15): nama & NPWP pemasok DISALIN ke tagihan saat tagihan disetujui, sehingga tagihan yang sudah disetujui,
-- tagihan pembuka, dan laporan utang usaha tidak berubah diam-diam bila data pemasok diedit. Migrasi aditif.

ALTER TABLE "vendor_bills" ADD COLUMN "vendorNameSnapshot" TEXT, ADD COLUMN "vendorNpwpSnapshot" TEXT;

-- Isi salinan untuk tagihan yang SUDAH disetujui (approvedAt terisi: APPROVED, dibatalkan setelah disetujui, tagihan pembuka) dengan data pemasok
-- terkini. Skrip baca-saja scripts/sql/pra-deploy-k14-pemasok.sql memeriksa lebih dulu apakah ada nama/NPWP yang diubah setelah tagihan disetujui.
-- Hanya trigger guard yang dinonaktifkan (cabangnya menolak UPDATE berstatus tetap); pagar lain tidak terpicu karena status tidak berpindah.
ALTER TABLE "vendor_bills" DISABLE TRIGGER "vendor_bills_guard";
UPDATE "vendor_bills" b SET "vendorNameSnapshot" = v."name", "vendorNpwpSnapshot" = v."npwp"
  FROM "vendors" v WHERE v."id" = b."vendorId" AND b."approvedAt" IS NOT NULL;
ALTER TABLE "vendor_bills" ENABLE TRIGGER "vendor_bills_guard";

ALTER TABLE "vendor_bills" ADD CONSTRAINT "vendor_bills_vendor_snapshot_shape" CHECK (
  (("approvedAt" IS NULL) = ("vendorNameSnapshot" IS NULL))
  AND ("vendorNameSnapshot" IS NULL OR length(btrim("vendorNameSnapshot")) > 0)
  AND ("vendorNpwpSnapshot" IS NULL OR "approvedAt" IS NOT NULL)
);

-- Diisi saat persetujuan (INSERT langsung disetujui, atau UPDATE approvedAt NULL → terisi) dari baris pemasok yang dikunci FOR SHARE (perubahan nama/NPWP
-- yang sedang berjalan ditunggu). Nilai dari aplikasi selalu ditimpa; setelah terisi tidak dapat diubah. Nama "zzz" → berjalan setelah semua pagar lain.
CREATE OR REPLACE FUNCTION trg_vendor_bills_vendor_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_name TEXT; v_npwp TEXT;
BEGIN
  IF NEW."approvedAt" IS NOT NULL AND (TG_OP = 'INSERT' OR OLD."approvedAt" IS NULL) THEN
    SELECT "name", "npwp" INTO v_name, v_npwp FROM "vendors" WHERE "id" = NEW."vendorId" FOR SHARE;
    NEW."vendorNameSnapshot" := v_name;
    NEW."vendorNpwpSnapshot" := v_npwp;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."vendorNameSnapshot" IS NOT NULL OR NEW."vendorNpwpSnapshot" IS NOT NULL THEN
      RAISE EXCEPTION 'Tagihan pemasok: salinan nama/NPWP pemasok hanya diisi saat tagihan disetujui' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."vendorNameSnapshot" IS DISTINCT FROM OLD."vendorNameSnapshot" OR NEW."vendorNpwpSnapshot" IS DISTINCT FROM OLD."vendorNpwpSnapshot" THEN
    RAISE EXCEPTION 'Tagihan pemasok: salinan nama/NPWP pemasok tidak dapat diubah' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "vendor_bills_zzz_vendor_snapshot" BEFORE INSERT OR UPDATE ON "vendor_bills"
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_bills_vendor_snapshot();

COMMENT ON COLUMN "vendor_bills"."vendorNameSnapshot" IS 'K-14: nama pemasok saat tagihan disetujui (trigger vendor_bills_zzz_vendor_snapshot)';
COMMENT ON COLUMN "vendor_bills"."vendorNpwpSnapshot" IS 'K-14: NPWP pemasok saat tagihan disetujui (NULL bila pemasok tanpa NPWP)';
