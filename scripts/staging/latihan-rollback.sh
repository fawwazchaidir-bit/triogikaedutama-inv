#!/usr/bin/env bash
# LATIHAN ROLLBACK di STAGING (gerbang 5 PR #5 / PR #6; DEPLOYMENT.md §7.6), versi Docker Compose:
#   1. aplikasi dihentikan; database hasil migrasi DIGANTI NAMA (disimpan untuk penyelidikan, seperti §7.6) — tidak dihapus;
#   2. arsip PRA-MIGRASI dipulihkan ke database `trilogika_invoice` yang BARU dan kosong (pg_restore 16 di kontainer db);
#   2a. data pribadi DISAMARKAN dan password/2FA/sesi produksi dimatikan SEBELUM aplikasi menyala (audit T17-1) — aplikasi staging tidak
#       pernah melayani data produksi mentah atau menerima password produksi, juga selama latihan rollback;
#   3. kode dikembalikan ke commit/tag lama, image dibangun ulang, layanan dinyalakan (migrate lama = tanpa migrasi baru);
#   4. db:reconcile (kode lama) + /api/health. Lulus = rollback terbukti dapat dilakukan; catat waktunya di lembar gerbang.
#
#   cd /opt/fms-staging && bash scripts/staging/latihan-rollback.sh <arsip-pra-migrasi.dump> <commit-atau-tag-lama>
#   contoh: bash scripts/staging/latihan-rollback.sh /srv/backup-produksi/trilogika_20261228_013000.dump 192348a
#
# Sesudahnya kembali maju ke `main`: git checkout main → bash scripts/staging/pulihkan-backup-produksi.sh <arsip> → verifikasi-penyamaran.sh
# (runbook langkah 12). Skrip ini menyalin dirinya ke folder sementara dulu karena `git checkout` versi lama menghapus folder scripts/staging.
set -euo pipefail
if [ -z "${FMS_ROLLBACK_SALINAN:-}" ]; then
  TMPD="$(mktemp -d)"; cp -R "$(cd "$(dirname "$0")" && pwd)/." "$TMPD/"
  FMS_ROLLBACK_SALINAN="$TMPD" exec bash "$TMPD/latihan-rollback.sh" "$@"
fi
# Salinan sementara skrip dihapus saat selesai (berhasil maupun gagal) — saran audit.
case "$FMS_ROLLBACK_SALINAN" in /tmp/*|"${TMPDIR:-/tmp}"/*) trap 'rm -rf "$FMS_ROLLBACK_SALINAN"' EXIT ;; esac
source "$(dirname "$0")/_umum.sh"
pastikan_staging

ARSIP="${1:-}"; LAMA="${2:-}"
[ -n "$ARSIP" ] && [ -f "$ARSIP" ] && [ -n "$LAMA" ] || gagal "Gunakan: bash scripts/staging/latihan-rollback.sh <arsip-pra-migrasi.dump> <commit-atau-tag-lama>"
git rev-parse --verify -q "$LAMA^{commit}" >/dev/null || gagal "Commit/tag '$LAMA' tidak dikenal (git fetch origin dulu)."
[ -z "$(git status --porcelain --untracked-files=no)" ] || gagal "Ada perubahan berkas yang belum di-commit di folder aplikasi — rollback dibatalkan."
SEKARANG="$(git rev-parse --short HEAD)"; MULAI=$(date +%s); STEMPEL="$(date +%Y%m%d_%H%M%S)"
LOG="latihan-rollback-$STEMPEL.log"
exec > >(tee -a "$LOG") 2>&1

judul "0. Rencana"
echo "Kode sekarang: $SEKARANG → rollback ke: $(git rev-parse --short "$LAMA")  ·  arsip pra-migrasi: $(basename "$ARSIP")"
tanya_lanjut "Aplikasi staging akan dihentikan dan database sekarang diganti nama menjadi trilogika_gagal_$STEMPEL."
cek_checksum "$ARSIP"

judul "1. Hentikan aplikasi; simpan database hasil migrasi"
docker compose stop app backup
docker compose exec -T db psql -U trilogika -d postgres -v ON_ERROR_STOP=1 -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$DB_NAME' AND pid <> pg_backend_pid();" >/dev/null
docker compose exec -T db psql -U trilogika -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$DB_NAME\" RENAME TO trilogika_gagal_$STEMPEL;"

judul "2. Pulihkan arsip pra-migrasi ke database BARU"
docker compose exec -T db createdb -U trilogika "$DB_NAME"
docker compose exec -T db pg_restore -U trilogika -d "$DB_NAME" --no-owner --no-privileges --exit-on-error --single-transaction < "$ARSIP"
hijau "✔ Arsip dipulihkan."

judul "2a. Samarkan data pribadi & matikan akses produksi SEBELUM aplikasi menyala (T17-1)"
psql_db -v konfirmasi=STAGING < "$(dirname "$0")/samarkan-data-pribadi.sql" > "$LOG.penyamaran" 2>&1 || { tail -20 "$LOG.penyamaran"; gagal "Penyamaran gagal — aplikasi TIDAK dinyalakan."; }
grep -A3 'ringkasan setelah penyamaran' "$LOG.penyamaran" | tail -2
BISA="$(psql_db -At -c "SELECT count(*) FROM users WHERE \"passwordHash\" <> '!dinonaktifkan-di-staging' AND lower(email) NOT LIKE '%@staging.invalid'")"
[ "$BISA" = 0 ] || gagal "Masih ada $BISA akun yang dapat login dengan password produksi — aplikasi TIDAK dinyalakan."
hijau "✔ Data disamarkan; 0 akun produksi dapat login."

judul "3. Kode lama ($LAMA): build & nyalakan"
git checkout -q "$LAMA"
docker compose up -d --build db app 2>&1 | grep -vE '^#[0-9]+ ' | tail -8
for _ in $(seq 1 60); do curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1 && break; sleep 3; done

judul "4. Periksa"
docker compose ps --format '{{.Service}}: {{.Status}}'
curl -fsS http://127.0.0.1:3000/api/health && echo
docker compose run --rm --no-deps migrate npx prisma migrate status | tail -2
set +e; reconcile | tail -6; RC=${PIPESTATUS[0]}; set -e
DURASI=$(( $(date +%s) - MULAI ))
if [ "$RC" = 0 ]; then
  hijau "✔ LATIHAN ROLLBACK LULUS dalam $((DURASI / 60)) menit $((DURASI % 60)) detik. Aplikasi berjalan pada $(git rev-parse --short HEAD); database hasil migrasi disimpan sebagai trilogika_gagal_$STEMPEL."
  echo "Catat di lembar gerbang (gerbang 5): tanggal, durasi, nama arsip, log $LOG. Kembali maju: runbook langkah 12."
else
  merah "✘ db:reconcile pada kode lama tidak bersih (kode $RC). Kirim $LOG ke developer."; exit 1
fi
