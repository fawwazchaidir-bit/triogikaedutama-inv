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
  # Nama proyek Compose efektif (COMPOSE_PROJECT_NAME / COMPOSE_FILE / nama folder ikut dihitung) wajib memuat "staging" — melindungi dari
  # salah folder atau variabel lingkungan yang menunjuk proyek produksi (`trilogika-invoice`) di server yang sama (saran audit).
  local proyek
  proyek="$(docker compose config 2>/dev/null | sed -n 's/^name: //p' | head -1)"
  case "$proyek" in
    *staging*) ;;
    "") gagal "Tidak dapat membaca konfigurasi docker compose di folder ini." ;;
    *) gagal "Proyek Docker Compose '$proyek' bukan proyek staging (nama harus memuat 'staging', mis. folder /opt/fms-staging). Periksa COMPOSE_PROJECT_NAME/COMPOSE_FILE." ;;
  esac
  POSTGRES_PASSWORD="$(grep -E '^POSTGRES_PASSWORD=' .env | head -1 | cut -d= -f2- | tr -d '"'"'" )"
  [ -n "$POSTGRES_PASSWORD" ] || gagal "POSTGRES_PASSWORD kosong di .env"
  export POSTGRES_PASSWORD
}

# Nama database aplikasi (sama dengan DATABASE_URL di docker-compose.yml). Dipakai SEMUA skrip staging (psql, dropdb, createdb, pg_restore).
DB_NAME="${DB_NAME:-trilogika_invoice}"
# psql di kontainer db (PostgreSQL 16, superuser trilogika). Argumen diteruskan; berkas SQL dikirim lewat stdin.
psql_db() { docker compose exec -T db psql -U trilogika -d "$DB_NAME" -v ON_ERROR_STOP=1 "$@"; }

# Rekonsiliasi memakai image alat (layanan migrate).
reconcile() { docker compose run --rm --no-deps migrate npm run -s db:reconcile; }

tanya_lanjut() {
  [ "${YAKIN:-}" = "ya" ] && return 0
  printf '%s Ketik "ya" untuk melanjutkan: ' "$1"
  local j; read -r j
  [ "$j" = "ya" ] || gagal "Dibatalkan."
}

# Periksa checksum arsip backup. Berkas .sha256 buatan scripts/backup.sh di kontainer `backup` mencatat jalur DI DALAM kontainer
# (mis. "/backups/trilogika_….dump"), sehingga `sha256sum -c` dari host gagal "No such file". Yang dibandingkan cukup nilai hash-nya.
cek_checksum() {
  local arsip="$1" harap nyata
  [ -f "$arsip.sha256" ] || { merah "! Berkas $arsip.sha256 tidak ada — checksum tidak dapat diperiksa (catat di lembar gerbang)."; return 0; }
  harap="$(awk '{print $1; exit}' "$arsip.sha256")"
  nyata="$(sha256sum "$arsip" | awk '{print $1}')"
  [ -n "$harap" ] && [ "$harap" = "$nyata" ] || gagal "Checksum arsip TIDAK cocok (harap ${harap:0:12}…, nyata ${nyata:0:12}…) — arsip rusak/terpotong saat disalin. Salin ulang."
  hijau "✔ Checksum arsip cocok (${nyata:0:12}…)."
}

