-- P2 C-18: pemeriksaan HANYA-BACA sebelum deploy. Hash foto penutupan (kas & akrual) dan foto saldo awal kini mengurutkan kode akun menurut
-- code unit, bukan localeCompare. Untuk kode berformat d-dddd hasilnya identik, sehingga hash yang tersimpan tetap cocok. Daftar di bawah HARUS
-- kosong; bila tidak, JANGAN deploy — laporkan ke Administrator (jangan menghitung ulang/menimpa hash). Sesudahnya jalankan `npm run db:reconcile`
-- dan pastikan semua foto kas, saldo awal, dan foto akrual "cocok".
--   psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-c18-kode-akun.sql
\echo '== Kode akun di luar format d-dddd (harus kosong) =='
SELECT "code", "name" FROM "coa_accounts" WHERE "code" !~ '^[0-9]-[0-9]{4}$' ORDER BY "code";
