-- P0-6 (K-13 cabang A, audit B-10): pajak bermetode INCLUSIVE ("harga sudah termasuk PPN") tidak dapat dipakai pada invoice bertanggal ≥ tanggal
-- mulai buku akrual — porsi PPN inklusif tidak dipisahkan ke 2-1210 oleh mesin akrual (K-6). Pengecualian K-12 (trigger BARU pada tabel lama
-- `invoices`): hanya MENOLAK transisi ke SUBMITTED/ISSUED, hanya untuk tanggal ≥ S, beruji; invoice < S dan data lama tidak terpengaruh.
CREATE FUNCTION trg_invoices_inclusive_tax() RETURNS trigger AS $$
DECLARE s date; bad text;
BEGIN
  IF NEW."status"::text NOT IN ('SUBMITTED', 'ISSUED') OR OLD."status"::text = NEW."status"::text THEN RETURN NEW; END IF;
  SELECT "accrualStartDate" INTO s FROM "company_settings" WHERE "id" = 1;
  IF s IS NULL OR NEW."invoiceDate" < s THEN RETURN NEW; END IF;
  SELECT string_agg(it."lineNo"::text, ', ' ORDER BY it."lineNo") INTO bad
    FROM "invoice_items" it LEFT JOIN "tax_configurations" t ON t."id" = it."taxConfigId"
   WHERE it."invoiceId" = NEW."id" AND (t."method"::text = 'INCLUSIVE' OR it."taxSnapshot"->>'method' = 'INCLUSIVE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'Pajak ''harga sudah termasuk PPN'' tidak dapat dipakai pada invoice bertanggal mulai % (keputusan #80; baris %). Gunakan pajak eksklusif.', s, bad
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "invoices_zz_inclusive_tax" BEFORE UPDATE OF "status" ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION trg_invoices_inclusive_tax();
