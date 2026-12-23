#!/usr/bin/env bash
# Penyamaran + BUKTI bahwa angka buku tidak berubah. Dijalankan di server STAGING setelah pulihkan-backup-produksi.sh dan SEBELUM tim login.
#   cd /opt/fms-staging && bash scripts/staging/verifikasi-penyamaran.sh
#
# Urutan:
#   1. sidik jari "angka" (semua kolom kecuali yang disamarkan) + db:reconcile SEBELUM;
#   2. daftar nilai pribadi asli (nama/kontak/email/telepon) disimpan SEMENTARA di memori server (/dev/shm, izin 600);
#   3. penyamaran;
#   4. sidik jari "angka" SESUDAH = SEBELUM (nominal, tanggal, nomor, status, relasi, foto & hash tutup buku identik);
#   5. db:reconcile + hash setiap foto (periksa-hash-foto.ts) SESUDAH harus bersih/cocok dan baris saldo kas/bank + jumlah foto akrual cocok sama dengan SEBELUM
#      (reconcile menghitung ulang hash foto periode kas, saldo awal akrual, dan foto akrual per bulan);
#   6. tidak satu pun nilai pribadi asli tersisa di database (cari di seluruh dump data);
#   7. penyamaran ke-2 tidak mengubah apa pun (sidik jari semua kolom sama) = idempoten;
#   8. daftar nilai asli dihapus.
# Kode keluar 0 = LULUS. Simpan folder laporan (tanpa data pribadi) sebagai bukti di lembar "staging siap UAT".
source "$(dirname "$0")/_umum.sh"
pastikan_staging
DIR="$(cd "$(dirname "$0")" && pwd)"
LAP="laporan-penyamaran-$(date +%Y%m%d_%H%M%S)"; mkdir -p "$LAP"
RAHASIA="$(mktemp -p /dev/shm fms-nilai-asli.XXXXXX 2>/dev/null || mktemp)"; chmod 600 "$RAHASIA"
trap 'shred -u "$RAHASIA" 2>/dev/null || rm -f "$RAHASIA"' EXIT
LULUS=1
hash_foto() { docker compose run --rm --no-deps -v "$DIR:/alat:ro" migrate npx tsx --conditions=react-server /alat/periksa-hash-foto.ts 2>&1 | grep -vE '^ ?Container|^$'; }
# cek "pesan" perintah… — mencatat ✔/✘ tanpa menghentikan skrip (set -e tidak berlaku di dalam if).
cek() { local pesan="$1"; shift; if "$@"; then hijau "✔ $pesan"; else merah "✘ $pesan"; LULUS=0; fi; }
sama() { diff "$1" "$2" > "$3"; }

judul "1. Sebelum penyamaran"
psql_db -v mode=angka < "$DIR/sidik-jari-angka.sql" > "$LAP/sidik-angka-sebelum.txt"
set +e; reconcile > "$LAP/reconcile-sebelum.txt" 2>&1; RC_SEBELUM=$?; set -e
tail -4 "$LAP/reconcile-sebelum.txt"
set +e; hash_foto > "$LAP/hash-foto-sebelum.txt"; RC_HASH_SEBELUM=$?; set -e
tail -1 "$LAP/hash-foto-sebelum.txt"
[ "$RC_SEBELUM" = 0 ] || merah "! db:reconcile SEBELUM penyamaran sudah tidak bersih (kode $RC_SEBELUM) — itu temuan data produksi, bukan akibat penyamaran. Catat & laporkan."

judul "2. Kumpulkan nilai pribadi asli (sementara, di memori)"
psql_db -At > "$RAHASIA" <<'SQL'
SELECT DISTINCT v FROM (
  SELECT unnest(ARRAY[name, "contactName", phone, email, address, npwp]) AS v FROM customers
  UNION ALL SELECT unnest(ARRAY[name, "contactName", phone, email, address, npwp]) FROM vendors
  UNION ALL SELECT "customerNameSnapshot" FROM invoices
  UNION ALL SELECT unnest(ARRAY["customerSnapshot"->>'contactName', "customerSnapshot"->>'phone', "customerSnapshot"->>'email', "customerSnapshot"->>'address']) FROM invoices
  UNION ALL SELECT payee FROM cash_entries
  UNION ALL SELECT "vendorNameSnapshot" FROM vendor_bills
  UNION ALL SELECT e.value #>> '{}' FROM audit_logs a, jsonb_each(COALESCE(a.before, '{}'::jsonb) || COALESCE(a.after, '{}'::jsonb)) e
   WHERE jsonb_typeof(e.value) = 'string' AND (e.key IN ('contactName','customerName','customerNameSnapshot','vendorName','vendorNameSnapshot','payee','phone','email','address')
         OR (e.key IN ('name','vendor') AND a."entityType" IN ('Customer','Vendor','VendorBill')))
) x WHERE v IS NOT NULL AND length(btrim(v)) >= 6 AND v !~ '^[0-9 .,/-]+$'
  AND v !~ '(Pelanggan|Pemasok|Kontak|Penerima)-[0-9A-F]{8}$' AND v NOT LIKE '%@contoh.invalid' AND v NOT LIKE '%disamarkan%' AND v !~ '^0800-';
SQL
echo "Nilai pribadi asli terkumpul: $(wc -l < "$RAHASIA") (tidak ditulis ke laporan)."

judul "3. Penyamaran"
YAKIN=ya psql_db -v konfirmasi=STAGING < "$DIR/samarkan-data-pribadi.sql" 2>&1 | tee "$LAP/penyamaran-1.txt"

judul "4. Angka tidak berubah"
psql_db -v mode=angka < "$DIR/sidik-jari-angka.sql" > "$LAP/sidik-angka-sesudah.txt"
cek "sidik jari angka identik ($(wc -l < "$LAP/sidik-angka-sesudah.txt") tabel)" sama "$LAP/sidik-angka-sebelum.txt" "$LAP/sidik-angka-sesudah.txt" "$LAP/sidik-angka-diff.txt"

judul "5. db:reconcile sesudah penyamaran"
set +e; reconcile > "$LAP/reconcile-sesudah.txt" 2>&1; RC_SESUDAH=$?; set -e
tail -4 "$LAP/reconcile-sesudah.txt"
cek "kode keluar reconcile sama (sebelum $RC_SEBELUM, sesudah $RC_SESUDAH)" [ "$RC_SESUDAH" = "$RC_SEBELUM" ]
cek "reconcile bersih sesudah penyamaran" [ "$RC_SESUDAH" = 0 ]
pola='^(Saldo kas/bank|Buku akrual dibekukan|Saldo awal akrual terkunci|12\. Buku akrual|Buku akrual berjalan|Diperiksa:)'
grep -E "$pola" "$LAP/reconcile-sebelum.txt" | sed -E "s/ \([0-9]+ ms\)//" > "$LAP/reconcile-ringkas-sebelum.txt" || true
grep -E "$pola" "$LAP/reconcile-sesudah.txt" | sed -E "s/ \([0-9]+ ms\)//" > "$LAP/reconcile-ringkas-sesudah.txt" || true
cek "saldo kas/bank, foto akrual & buku akrual berjalan identik sebelum/sesudah" sama "$LAP/reconcile-ringkas-sebelum.txt" "$LAP/reconcile-ringkas-sesudah.txt" "$LAP/reconcile-diff.txt"
sed 's/^/   /' "$LAP/reconcile-ringkas-sesudah.txt" | cut -c1-200

set +e; hash_foto > "$LAP/hash-foto-sesudah.txt"; RC_HASH=$?; set -e
tail -1 "$LAP/hash-foto-sesudah.txt"
cek "hash setiap foto tutup buku (kas & akrual) dihitung ulang mesin aplikasi: cocok" [ "$RC_HASH" = 0 ]
cek "hasil hash foto identik sebelum/sesudah (kode sebelum $RC_HASH_SEBELUM)" sama "$LAP/hash-foto-sebelum.txt" "$LAP/hash-foto-sesudah.txt" "$LAP/hash-foto-diff.txt"

judul "6. Tidak ada nilai pribadi asli yang tersisa"
if [ -s "$RAHASIA" ]; then
  SISA="$(docker compose exec -T db pg_dump -U trilogika --data-only --no-owner trilogika_invoice | grep -c -F -f "$RAHASIA" || true)"
else SISA=0; fi
cek "baris dump data yang masih memuat nilai pribadi asli: $SISA" [ "$SISA" = 0 ]
psql_db -At -c "SELECT 'email di luar @contoh.invalid (pelanggan+pemasok): ' || (SELECT count(*) FROM customers WHERE email IS NOT NULL AND email NOT LIKE '%@contoh.invalid') + (SELECT count(*) FROM vendors WHERE email IS NOT NULL AND email NOT LIKE '%@contoh.invalid')" | tee "$LAP/sisa-email.txt"
cek "semua email pelanggan/pemasok tidak dapat dikirimi (@contoh.invalid)" grep -q ': 0$' "$LAP/sisa-email.txt"

judul "7. Idempoten (penyamaran ke-2 tidak mengubah apa pun)"
psql_db -v mode=semua < "$DIR/sidik-jari-angka.sql" > "$LAP/sidik-semua-1.txt"
YAKIN=ya psql_db -v konfirmasi=STAGING < "$DIR/samarkan-data-pribadi.sql" > "$LAP/penyamaran-2.txt" 2>&1
psql_db -v mode=semua < "$DIR/sidik-jari-angka.sql" > "$LAP/sidik-semua-2.txt"
cek "sidik jari semua kolom identik setelah penyamaran ke-2" sama "$LAP/sidik-semua-1.txt" "$LAP/sidik-semua-2.txt" "$LAP/idempoten-diff.txt"

judul "HASIL"
if [ "$LULUS" = 1 ]; then hijau "LULUS — laporan di $LAP/ (tanpa data pribadi). Lanjut: buat akun tim staging, lalu nyalakan aplikasi."; exit 0
else merah "GAGAL — JANGAN nyalakan aplikasi untuk tim. Kirim folder $LAP/ ke developer."; exit 1; fi
