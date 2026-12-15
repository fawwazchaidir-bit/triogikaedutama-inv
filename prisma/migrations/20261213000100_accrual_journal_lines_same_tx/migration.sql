-- ═══════════ WP-09 (cek ulang) — baris jurnal akrual hanya bersama kepalanya ═══════════
-- Migrasi ADITIF. Sebelumnya baris seimbang dapat DITAMBAHKAN lewat SQL langsung ke jurnal akrual lama, mis. jurnal OPENING setelah saldo awal
-- akrual dikunci atau jurnal bertanggal ≤ kunci buku — pagar beku hanya memeriksa INSERT kepala. Pola yang sama dengan baris tagihan pemasok (WP-07):
-- baris hanya boleh disisipkan pada transaksi yang membuat kepalanya (kepala append-only → xmin = transaksi pembuatnya).
CREATE FUNCTION trg_accrual_journal_lines_same_tx() RETURNS trigger AS $$
DECLARE same_tx boolean;
BEGIN
  SELECT (xmin::text = (pg_current_xact_id()::text::bigint % 4294967296)::text) INTO same_tx FROM "accrual_journals" WHERE "id" = NEW."journalId";
  IF same_tx IS NULL THEN RAISE EXCEPTION 'Jurnal akrual tidak ditemukan' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF NOT same_tx THEN
    RAISE EXCEPTION 'Baris jurnal akrual hanya dapat ditambahkan bersama jurnalnya' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "accrual_journal_lines_same_tx" BEFORE INSERT ON "accrual_journal_lines"
  FOR EACH ROW EXECUTE FUNCTION trg_accrual_journal_lines_same_tx();
