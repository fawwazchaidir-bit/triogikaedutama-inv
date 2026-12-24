-- ─────────────────────────────────────────────────────────────────────────────
-- SIDIK JARI isi database per tabel (hanya-baca): jumlah baris + md5 seluruh baris, urut kunci utama.
--   -v mode=angka  → kolom yang disamarkan oleh samarkan-data-pribadi.sql DIKECUALIKAN. Sebelum = sesudah penyamaran membuktikan
--                    nominal, tanggal, nomor, status, relasi, foto/hash tutup buku tidak berubah sedikit pun.
--   -v mode=semua  → semua kolom. Sama antara penyamaran ke-1 dan ke-2 membuktikan skrip idempoten.
-- Tabel yang sengaja dikosongkan/diubah seluruhnya oleh penyamaran (sesi, login, kode pemulihan, push, antrean notifikasi, cache API)
-- tidak ikut pada mode=angka. Keluaran: tabel|baris|md5 (satu baris per tabel), dibandingkan dengan `diff`.
-- ─────────────────────────────────────────────────────────────────────────────
\set ON_ERROR_STOP on
SELECT set_config('fms.mode', :'mode', false) \gset
CREATE TEMP TABLE kecuali (tbl text, col text);
INSERT INTO kecuali VALUES
  ('customers','name'),('customers','normalizedName'),('customers','contactName'),('customers','address'),('customers','phone'),('customers','email'),
  ('customers','npwp'),('customers','internalNote'),
  ('vendors','name'),('vendors','normalizedName'),('vendors','npwp'),('vendors','npwpKey'),('vendors','contactName'),('vendors','phone'),('vendors','email'),
  ('vendors','address'),('vendors','internalNote'),
  ('invoices','customerNameSnapshot'),('invoices','customerSnapshot'),('invoices','remark'),('invoices','internalNote'),('invoices','paymentNote'),
  ('invoices','reference'),('invoices','cancelReason'),('invoices','rejectionReason'),('invoices','dpReference'),('invoices','dpWithholdingRef'),
  ('invoice_items','description'),('invoice_items','programText'),
  ('payments','note'),('payments','reference'),('payments','reason'),('payments','withholdingRef'),('payments','duplicateOverrideReason'),
  ('cash_entries','payee'),('cash_entries','description'),('cash_entries','reference'),('cash_entries','reason'),('cash_entries','rejectionReason'),
  ('cash_entries','duplicateOverrideReason'),
  ('cash_transfers','description'),('cash_transfers','reference'),('cash_transfers','reason'),('cash_transfers','duplicateOverrideReason'),
  ('journal_entries','description'),('journal_entries','reference'),('journal_entries','reason'),('journal_entries','duplicateOverrideReason'),
  ('journal_lines','memo'),('accrual_journals','description'),('accrual_journals','reference'),('accrual_journals','reason'),('accrual_journal_lines','memo'),
  ('credit_notes','reason'),('credit_notes','returnReason'),('credit_notes','cancelReason'),
  ('vendor_bills','vendorNameSnapshot'),('vendor_bills','vendorNpwpSnapshot'),('vendor_bills','description'),('vendor_bills','rejectionReason'),
  ('vendor_bills','cancelReason'),('vendor_bill_lines','description'),
  ('bank_statement_lines','description'),('bank_statement_lines','reference'),('bank_statements','note'),
  ('accounting_periods','note'),('accounting_periods','acknowledged'),('accounting_periods','reopenReason'),
  ('accounting_period_accrual_snapshots','note'),('accounting_period_accrual_snapshots','acknowledged'),
  ('payment_account_checks','reason'),('payment_account_checks','evidence'),('payment_reversal_reviews','reason'),
  ('payment_test_data_reviews','reason'),('payment_test_data_reviews','evidence'),('prepaid_schedules','reason'),('revenue_recognition_plans','reason'),
  ('request_tombstones','summary'),
  ('stored_files','data'),('stored_files','originalName'),('stored_files','mimeType'),('stored_files','size'),('stored_files','sha256'),
  ('users','passwordHash'),('users','twoFactorEnabled'),('users','twoFactorSecretEnc'),('users','twoFactorEnabledAt'),('users','twoFactorLastStep'),
  ('api_clients','isActive'),('api_clients','revokedAt'),('api_clients','revokeReason'),('api_clients','lastUsedIp'),
  ('audit_logs','summary'),('audit_logs','reason'),('audit_logs','before'),('audit_logs','after'),('audit_logs','ip'),('audit_logs','userAgent'),
  ('users','name'),('users','email'),('audit_logs','actorEmail'),
  ('bank_statements','label'),('bank_statements','reopenReason'),('bank_statements','archiveReason'),('tax_year_inputs','note'),('cash_accounts','notes'),
  ('accrual_templates','name'),('accrual_templates','description'),('accrual_openings','statement'),('accrual_openings','reason'),('accrual_openings','reopenReason'),
  ('company_settings','signerName'),('invoices','companySnapshot'),
  ('integration_events','requestBody');
-- Tabel yang dikosongkan oleh penyamaran (mode=angka saja).
CREATE TEMP TABLE kecuali_tabel (tbl text);
INSERT INTO kecuali_tabel VALUES ('sessions'),('login_challenges'),('two_factor_recovery_codes'),('push_subscriptions'),('notification_outbox'),
  ('rate_limit_buckets'),('api_idempotency'),('api_nonces');

CREATE TEMP TABLE sidik (tbl text, baris bigint, md5 text);
DO $$
DECLARE t record; cols text[]; pk text; n bigint; h text; mode text := current_setting('fms.mode');
BEGIN
  IF mode NOT IN ('angka', 'semua') THEN RAISE EXCEPTION 'mode harus angka atau semua'; END IF;
  FOR t IN SELECT c.relname AS tbl FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
            WHERE s.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname LOOP
    CONTINUE WHEN mode = 'angka' AND t.tbl IN (SELECT tbl FROM kecuali_tabel);
    SELECT array_agg(a.attname ORDER BY a.attnum) INTO cols FROM pg_attribute a
     WHERE a.attrelid = ('public.' || quote_ident(t.tbl))::regclass AND a.attnum > 0 AND NOT a.attisdropped
       AND (mode = 'semua' OR NOT EXISTS (SELECT 1 FROM kecuali k WHERE k.tbl = t.tbl AND k.col = a.attname));
    SELECT string_agg(quote_ident(a.attname), ',' ORDER BY array_position(i.indkey::int2[], a.attnum)) INTO pk
      FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
     WHERE i.indrelid = ('public.' || quote_ident(t.tbl))::regclass AND i.indisprimary;
    EXECUTE format('SELECT count(*), md5(COALESCE(string_agg(r::text, E''\n'' ORDER BY %s), '''')) FROM (SELECT %s FROM public.%I) r',
                   COALESCE(pk, 'r::text'), (SELECT string_agg(quote_ident(x), ',') FROM unnest(cols) x), t.tbl) INTO n, h;
    INSERT INTO sidik VALUES (t.tbl, n, h);
  END LOOP;
END $$;
\pset tuples_only on
\pset format unaligned
SELECT tbl || '|' || baris || '|' || md5 FROM sidik ORDER BY tbl;
