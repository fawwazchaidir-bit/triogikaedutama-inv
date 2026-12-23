#!/usr/bin/env bash
# Fungsi bersama skrip staging (di-source; bukan untuk dijalankan langsung).
# Semua skrip staging dijalankan dari folder aplikasi di server staging (mis. /opt/fms-staging), tempat docker-compose.yml dan .env berada.
set -euo pipefail

merah()  { printf '\033[31m%s\033[0m\n' "$*" >&2; }
hijau()  { printf '\033[32m%s\033[0m\n' "$*"; }
judul()  { printf '\n\033[1m── %s\033[0m\n' "$*"; }
gagal()  { merah "✘ $*"; exit 1; }

# Pagar: hanya berjalan di server STAGING.
#  1) .env ada dan APP_URL memuat kata "staging";  2) penanda STAGING=ya di .env;  3) tidak ada variabel yang menunjuk produksi.
pastikan_staging() {
  [ -f docker-compose.yml ] || gagal "Jalankan dari folder aplikasi staging (tempat docker-compose.yml), mis. cd /opt/fms-staging"
  [ -f .env ] || gagal "Berkas .env tidak ada. Salin dari .env.staging.example (lihat docs/RUNBOOK-STAGING-UAT.md langkah 4)."
  local url penanda
  url="$(grep -E '^APP_URL=' .env | head -1 | cut -d= -f2- | tr -d '"'"'" )"
  penanda="$(grep -E '^STAGING=' .env | head -1 | cut -d= -f2- | tr -d '"'"'" )"
  case "$url" in *staging*) ;; *) gagal "APP_URL di .env ('$url') tidak memuat kata 'staging'. Skrip ini HANYA untuk server staging." ;; esac
  [ "$penanda" = "ya" ] || gagal "Penanda STAGING=ya tidak ada di .env. Skrip ini HANYA untuk server staging."
  POSTGRES_PASSWORD="$(grep -E '^POSTGRES_PASSWORD=' .env | head -1 | cut -d= -f2- | tr -d '"'"'" )"
  [ -n "$POSTGRES_PASSWORD" ] || gagal "POSTGRES_PASSWORD kosong di .env"
  export POSTGRES_PASSWORD
}

# psql di kontainer db (PostgreSQL 16, superuser trilogika). Argumen diteruskan; berkas SQL dikirim lewat stdin.
psql_db() { docker compose exec -T db psql -U trilogika -d "${DB_NAME:-trilogika_invoice}" -v ON_ERROR_STOP=1 "$@"; }

# Rekonsiliasi memakai image alat (layanan migrate).
reconcile() { docker compose run --rm --no-deps migrate npm run -s db:reconcile; }

tanya_lanjut() {
  [ "${YAKIN:-}" = "ya" ] && return 0
  printf '%s Ketik "ya" untuk melanjutkan: ' "$1"
  local j; read -r j
  [ "$j" = "ya" ] || gagal "Dibatalkan."
}
