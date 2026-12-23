#!/usr/bin/env bash
# Memulihkan arsip backup PRODUKSI (hasil scripts/backup.sh: trilogika_YYYYmmdd_HHMMSS.dump [+ .sha256]) ke database STAGING,
# lalu menjalankan migrasi (`prisma migrate deploy` + seed idempoten). Aplikasi TIDAK dinyalakan: penyamaran data pribadi harus
# dijalankan dulu (samarkan-data-pribadi.sh) sebelum tim login.
#
#   cd /opt/fms-staging && bash scripts/staging/pulihkan-backup-produksi.sh /srv/backup-produksi/trilogika_20261228_013000.dump
#
# Database staging `trilogika_invoice` DIHAPUS dan dibuat ulang (staging = data yang boleh dibuang). Tidak menyentuh produksi apa pun:
# arsip dibaca dari disk server staging. pg_restore memakai PostgreSQL 16 di kontainer `db` (bukan image alat — lihat USULAN U-6:
# klien PostgreSQL di image alat versi 15 tidak dapat membaca arsip PostgreSQL 16).
source "$(dirname "$0")/_umum.sh"
pastikan_staging

ARSIP="${1:-}"
[ -n "$ARSIP" ] && [ -f "$ARSIP" ] || gagal "Gunakan: bash scripts/staging/pulihkan-backup-produksi.sh <arsip.dump>"

judul "1. Periksa arsip"
if [ -f "$ARSIP.sha256" ]; then
  (cd "$(dirname "$ARSIP")" && sha256sum -c "$(basename "$ARSIP").sha256") || gagal "Checksum arsip TIDAK cocok — arsip rusak/terpotong saat disalin. Salin ulang."
else
  merah "! Berkas $ARSIP.sha256 tidak ada — checksum tidak dapat diperiksa (lanjut, tapi catat di lembar gerbang)."
fi
docker compose up -d db >/dev/null
for _ in $(seq 1 30); do docker compose exec -T db pg_isready -U trilogika -d postgres >/dev/null 2>&1 && break; sleep 2; done
TABEL="$(docker compose exec -T db pg_restore --list < "$ARSIP" | grep -c 'TABLE DATA' || true)"
[ "$TABEL" -ge 10 ] || gagal "Arsip tidak dapat dibaca pg_restore 16 atau hanya berisi $TABEL tabel data. (Arsip dari PostgreSQL 17+? Laporkan ke developer.)"
docker compose exec -T db pg_restore --list < "$ARSIP" | sed -n '1,12p' | grep -E 'Archive created|dbname|Dumped from|Dumped by' || true
hijau "✔ Arsip terbaca: $TABEL tabel data."

judul "2. Hapus & buat ulang database staging"
tanya_lanjut "Database STAGING 'trilogika_invoice' akan DIHAPUS lalu diisi dari $(basename "$ARSIP")."
docker compose stop app backup >/dev/null 2>&1 || true
docker compose exec -T db dropdb -U trilogika --if-exists --force trilogika_invoice
docker compose exec -T db createdb -U trilogika trilogika_invoice

judul "3. Pulihkan (satu transaksi; trigger & constraint ikut terpulihkan)"
docker compose exec -T db pg_restore -U trilogika -d trilogika_invoice --no-owner --no-privileges --exit-on-error --single-transaction < "$ARSIP"
hijau "✔ Pemulihan selesai."

judul "4. Bangun image dari kode yang sedang di-checkout ($(git rev-parse --short HEAD 2>/dev/null || echo '?'))"
# Wajib: setelah `git checkout` versi lain, `docker compose run` TIDAK membangun ulang image sendiri (temuan gladi 23 Des).
docker compose build migrate app backup 2>&1 | grep -E 'Built|ERROR|error' || true

judul "5. Migrasi (prisma migrate deploy) + seed idempoten"
docker compose run --rm migrate 2>&1 | tee "pemulihan-migrasi-$(date +%Y%m%d_%H%M%S).log" | grep -vE '^\s+└─|migration.sql$' | tail -25
docker compose run --rm --no-deps migrate npx prisma migrate status | tail -3

judul "6. Ringkasan isi"
psql_db -At -c "SELECT 'invoice: ' || count(*) FROM invoices UNION ALL SELECT 'pembayaran: ' || count(*) FROM payments
  UNION ALL SELECT 'pelanggan: ' || count(*) FROM customers UNION ALL SELECT 'periode tertutup: ' || count(*) FROM accounting_periods WHERE status = 'CLOSED'
  UNION ALL SELECT 'tanggal mulai buku akrual: ' || COALESCE(\"accrualStartDate\"::text, '-') || ' · isPkp=' || \"isPkp\" FROM company_settings WHERE id = 1"
hijau "✔ Database staging berisi salinan produksi. LANGKAH BERIKUTNYA (wajib sebelum siapa pun login): bash scripts/staging/verifikasi-penyamaran.sh"
