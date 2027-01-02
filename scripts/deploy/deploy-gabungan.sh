#!/usr/bin/env bash
# DEPLOY GABUNGAN PR #5 + PR #6 di server PRODUKSI (Docker Compose), keputusan #97 / usulan U-8. Panduan: docs/DEPLOY-GABUNGAN-6-JAN-2027.md.
# Menjalankan urutan dua tahap DEPLOYMENT.md §7.4 blok 0, satu langkah per perintah. Setiap langkah menolak berjalan bila langkah
# sebelumnya belum lulus, berhenti pada kesalahan pertama, dan menyimpan keluarannya di folder catatan (hanya di server; dapat memuat data pelanggan).
#
#   cd /opt/trilogika-invoice && sudo bash /opt/fms-alat-deploy/scripts/deploy/deploy-gabungan.sh <langkah>
#
#   1-periksa   hanya membaca; aplikasi tetap menyala (boleh diulang sejak H-1)
#   2-bangun    pindah ke kode rilis dan membangun image; aplikasi LAMA tetap menyala
#   3-backup    MULAI JENDELA PEMELIHARAAN: aplikasi dihentikan, backup titik rollback
#   4-tahap1    16 migrasi PR #5, lalu empat skrip pra-deploy (hanya baca)
#   5-tahap2    4 migrasi PR #6 + seed, lalu rekonsiliasi
#   6-nyalakan  aplikasi versi baru menyala + smoke test
#   rollback    kembali ke kode & data sebelum deploy (pulihkan backup langkah 3)
set -euo pipefail

RILIS="${RILIS:-07084f5}"; PR5="${PR5:-7a7d490}"; LAMA="${LAMA:-192348a}"
CATATAN="${CATATAN:-/srv/fms-deploy}"; DB=trilogika_invoice
MIG_LAMA=35; MIG_PR5=51; MIG_RILIS=55
umask 077

merah() { printf '\033[31m%s\033[0m\n' "$*"; }
hijau() { printf '\033[32m%s\033[0m\n' "$*"; }
judul() { printf '\n\033[1m── %s\033[0m\n' "$*"; }
gagal() { merah "✘ $*"; merah "BERHENTI. Jangan lanjut ke langkah berikutnya; catat pesan di atas."; exit 1; }
tanya() { printf '%s\nKetik "ya" untuk melanjutkan: ' "$1"; local j=""; read -r j || true; [ "$j" = ya ] || gagal "Dibatalkan."; }
dc() { docker compose "$@" </dev/null; }
sql() { docker compose exec -T db psql -U trilogika -d "$DB" -v ON_ERROR_STOP=1 "$@"; }
baca() { docker compose exec -T -e PGOPTIONS='-c default_transaction_read_only=on' db psql -U trilogika -d "$DB" -v ON_ERROR_STOP=1 "$@"; }
jumlah_migrasi() { baca -Atc 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL' </dev/null; }
migrasi_gagal() { baca -Atc 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL' </dev/null; }
butuh() { [ -f "$CATATAN/lulus.$1" ] || gagal "Langkah $1 belum lulus."; }
belum() { [ ! -f "$CATATAN/lulus.$1" ] || gagal "Langkah $1 sudah pernah lulus; tidak boleh diulang."; }
lulus() { date '+%F %T %Z' > "$CATATAN/lulus.$1"; hijau "✔ LANGKAH $1 LULUS. $2"; }
hidup() { [ -n "$(dc ps -q --status running "$1")" ]; }
tunggu_sehat() { local i; for i in $(seq 1 60); do curl -fsS --max-time 5 http://127.0.0.1:3000/api/health >/dev/null 2>&1 && return 0; sleep 3; done; return 1; }
tunggu_db() { local i; for i in $(seq 1 40); do docker compose exec -T db pg_isready -q -U trilogika -d postgres </dev/null && return 0; sleep 2; done; return 1; }
sama_commit() { [ "$(git rev-parse HEAD)" = "$(git rev-parse "$1^{commit}")" ]; }

[ -f docker-compose.yml ] && [ -f .env ] || gagal "Jalankan dari folder aplikasi produksi (tempat docker-compose.yml dan .env)."
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0="$PWD"
PROYEK="$(dc config 2>/dev/null | sed -n 's/^name: //p' | head -1)"
[ -n "$PROYEK" ] || gagal "docker compose config tidak terbaca."
if [ "${UJI_STAGING:-}" != ya ] && { grep -q '^STAGING=' .env || [[ "$PROYEK" == *staging* ]]; }; then gagal "Ini server/folder STAGING. Skrip ini untuk produksi."; fi
APP_URL="$(grep -E '^APP_URL=' .env | head -1 | cut -d= -f2- | tr -d "\"'")"
mkdir -p "$CATATAN"
LANGKAH="${1:-}"
exec > >(tee -a "$CATATAN/log-${LANGKAH:-tanpa}-$(date +%Y%m%d_%H%M%S).txt") 2>&1
judul "Langkah ${LANGKAH:-?} — $(date '+%F %T %Z')"

case "$LANGKAH" in
1-periksa)
  belum 2-bangun
  judul "Kode"
  git fetch -q origin
  for c in "$RILIS" "$PR5" "$LAMA"; do git rev-parse -q --verify "$c^{commit}" >/dev/null || gagal "Commit $c tidak dikenal."; done
  sama_commit "$LAMA" || gagal "Kode terpasang $(git rev-parse --short HEAD), bukan $LAMA."
  LAIN="$(git status --porcelain --untracked-files=no | grep -v '^ M Dockerfile$' || true)"
  [ -z "$LAIN" ] || gagal "Ada berkas lain yang diubah di server: $LAIN"
  if [ -n "$(git status --porcelain -- Dockerfile)" ]; then
    git show "$RILIS:Dockerfile" | diff -q - Dockerfile >/dev/null || gagal "Tambalan Dockerfile BERBEDA dari rilis (DEPLOYMENT §6a butir 2)."
    hijau "✔ Tambalan Dockerfile sama persis dengan rilis."
  fi
  judul "Layanan & ruang disk"
  dc ps --format '{{.Service}}: {{.Status}}'
  for l in db app backup; do hidup "$l" || gagal "Layanan $l tidak berjalan."; done
  BEBAS=$(( $(df -Pk . | awk 'NR==2{print $4}') / 1048576 )); echo "Ruang kosong: $BEBAS GB"
  [ "$BEBAS" -ge "${MIN_GB:-12}" ] || gagal "Ruang disk kurang dari ${MIN_GB:-12} GB."
  judul "Database"
  N="$(jumlah_migrasi)"; [ "$N" = "$MIG_LAMA" ] && [ "$(migrasi_gagal)" = 0 ] || gagal "Migrasi terpasang $N, seharusnya $MIG_LAMA."
  echo "Migrasi terpasang: $N"
  judul "Paket skrip dari $RILIS dan migrasi PR #5 dari $PR5"
  rm -rf "$CATATAN/paket"; mkdir -p "$CATATAN/paket/rilis" "$CATATAN/paket/pr5"
  git archive "$RILIS" scripts/sql | tar -x -C "$CATATAN/paket/rilis"
  git archive "$PR5" prisma/migrations | tar -x -C "$CATATAN/paket/pr5"
  P=$(find "$CATATAN/paket/pr5/prisma/migrations" -name migration.sql | wc -l); [ "$P" = "$MIG_PR5" ] || gagal "Paket PR #5 berisi $P migrasi, seharusnya $MIG_PR5."
  judul "Cek PPN inklusif (hanya baca)"
  baca < "$CATATAN/paket/rilis/scripts/sql/audit-ppn-inklusif.sql"
  I="$(baca -Atc "SELECT count(DISTINCT i.id) FROM invoices i JOIN invoice_items it ON it.\"invoiceId\"=i.id WHERE i.number IS NOT NULL AND it.\"taxSnapshot\"->>'method'='INCLUSIVE'" </dev/null)"
  [ "$I" = 0 ] || gagal "Ada $I invoice terbit berpajak inklusif (cabang B); laporkan ke CEO."
  hijau "✔ Cabang A: 0 invoice terbit berpajak inklusif."
  judul "Rekonsiliasi kode lama (pembanding)"
  dc run --rm --no-deps -T migrate npm run -s db:reconcile | tail -15 || gagal "Rekonsiliasi SEBELUM deploy tidak bersih. Bereskan dulu."
  lulus 1-periksa "Aplikasi tidak disentuh."
  ;;
2-bangun)
  butuh 1-periksa; belum 3-backup
  if [ ! -f "$CATATAN/image-lama" ]; then
    sama_commit "$LAMA" || gagal "Kode terpasang bukan $LAMA."
    for l in app migrate backup; do docker image inspect "$PROYEK-$l" >/dev/null 2>&1 || gagal "Image $PROYEK-$l tidak ada."; docker tag "$PROYEK-$l" "$PROYEK-$l:sebelum-rilis"; done
    echo ok > "$CATATAN/image-lama"
  fi
  if ! sama_commit "$RILIS"; then
    if [ -n "$(git status --porcelain -- Dockerfile)" ]; then git show "$RILIS:Dockerfile" | diff -q - Dockerfile >/dev/null || gagal "Tambalan Dockerfile berbeda."; git checkout -q -- Dockerfile; fi
    git checkout -q "$RILIS"
  fi
  dc config -q || gagal "Konfigurasi docker compose tidak sah pada kode rilis."
  judul "Membangun image (beberapa menit; aplikasi lama tetap melayani)"
  dc build --quiet app migrate backup || gagal "Build gagal. Aplikasi lama masih menyala; jalankan 'rollback' untuk mengembalikan kode."
  dc run --rm --no-deps -T migrate pg_dump --version
  hidup app || gagal "Aplikasi lama mati."
  lulus 2-bangun "Aplikasi lama masih menyala. JANGAN menjalankan 'docker compose up' sendiri."
  ;;
3-backup)
  butuh 2-bangun; belum 4-tahap1; sama_commit "$RILIS" || gagal "Kode bukan $RILIS."
  tanya "Aplikasi akan DIHENTIKAN. Pastikan semua orang sudah keluar."
  dc stop app backup
  rm -f "$CATATAN/arsip"
  dc run --rm --no-deps -T backup npm run -s db:backup || gagal "Backup gagal. Nyalakan lagi aplikasi lama: jalankan 'rollback'."
  ARSIP="$(ls -t backups/trilogika_*.dump | head -1)"
  [ -n "$(find "$ARSIP" -mmin -30)" ] || gagal "Arsip baru tidak ditemukan."
  (cd backups && sha256sum -c "$(basename "$ARSIP").sha256") || gagal "Checksum arsip tidak cocok."
  docker compose exec -T db pg_restore --list < "$ARSIP" | grep -c 'TABLE DATA' || gagal "Arsip tidak terbaca."
  # Bukti sesungguhnya bahwa titik rollback dapat dipakai: pulihkan ke database sementara.
  dc exec -T db dropdb -U trilogika --if-exists trilogika_uji_arsip; dc exec -T db createdb -U trilogika trilogika_uji_arsip
  docker compose exec -T db pg_restore -U trilogika -d trilogika_uji_arsip --no-owner --no-privileges --exit-on-error --single-transaction < "$ARSIP" || gagal "Arsip tidak dapat dipulihkan."
  dc exec -T db dropdb -U trilogika trilogika_uji_arsip
  echo "$ARSIP" > "$CATATAN/arsip"
  hijau "✔ Arsip terbukti dapat dipulihkan: $(basename "$ARSIP")"
  tanya "Salin $PWD/$ARSIP dan .sha256-nya ke LUAR server sekarang. Sudah tersalin?"
  lulus 3-backup "Titik rollback siap."
  ;;
4-tahap1)
  butuh 3-backup; belum 5-tahap2; sama_commit "$RILIS" || gagal "Kode bukan $RILIS."
  ! hidup app || gagal "Aplikasi masih menyala."
  judul "Migrasi PR #5"
  dc run --rm --no-deps -T -v "$CATATAN/paket/pr5/prisma/migrations:/app/prisma/migrations:ro" migrate npm run -s db:migrate || gagal "Migrasi PR #5 gagal → rollback."
  N="$(jumlah_migrasi)"; [ "$N" = "$MIG_PR5" ] && [ "$(migrasi_gagal)" = 0 ] || gagal "Migrasi terpasang $N, seharusnya $MIG_PR5 → rollback."
  hijau "✔ Migrasi terpasang: $N"
  judul "Empat skrip pra-deploy (hanya baca)"
  S="$CATATAN/paket/rilis/scripts/sql"; TAHAN=0
  baca < "$S/pra-deploy-invoice-2027.sql"
  echo "↑ Daftar tinjauan Finance Manager. Boleh berisi; bukan penghenti."
  # Baris hasil kueri PERTAMA tiap skrip penghenti (mode -At: tanpa judul kolom; baris '==' milik \echo dibuang).
  for f in k14-pemasok c14-bayar-setelah-batal c18-kode-akun; do
    baca < "$S/pra-deploy-$f.sql"
    K="$(sed '/^SELECT count/,$d' "$S/pra-deploy-$f.sql" | baca -qAt)" || gagal "Skrip $f tidak dapat dijalankan."
    B="$(printf '%s\n' "$K" | grep -vcE '^==|^$' || true)"
    if [ "$B" = 0 ]; then hijau "✔ $f: kosong"; else merah "✘ $f: $B baris (harus kosong)"; TAHAN=1; fi
  done
  [ "$TAHAN" = 0 ] || gagal "Ada penghenti (DEPLOYMENT §7.4 blok 0.2). Laporkan, lalu putuskan rollback."
  lulus 4-tahap1 "Aplikasi masih mati; lanjut langkah 5."
  ;;
5-tahap2)
  butuh 4-tahap1; belum 6-nyalakan; sama_commit "$RILIS" || gagal "Kode bukan $RILIS."
  ! hidup app || gagal "Aplikasi masih menyala."
  judul "Migrasi PR #6 + seed"
  dc run --rm --no-deps -T migrate || gagal "Migrasi PR #6 gagal → rollback."
  N="$(jumlah_migrasi)"; [ "$N" = "$MIG_RILIS" ] && [ "$(migrasi_gagal)" = 0 ] || gagal "Migrasi terpasang $N, seharusnya $MIG_RILIS → rollback."
  hijau "✔ Migrasi terpasang: $N"
  echo "Tanggal mulai buku akrual | PKP: $(baca -Atc 'SELECT "accrualStartDate", "isPkp" FROM company_settings WHERE id=1' </dev/null)"
  judul "Rekonsiliasi"
  dc run --rm --no-deps -T migrate npm run -s db:reconcile || gagal "Rekonsiliasi tidak bersih → rollback."
  lulus 5-tahap2 "Aplikasi masih mati; lanjut langkah 6."
  ;;
6-nyalakan)
  butuh 5-tahap2; sama_commit "$RILIS" || gagal "Kode bukan $RILIS."
  dc up -d --no-build
  tunggu_sehat || gagal "Aplikasi tidak sehat dalam 3 menit → rollback."
  dc ps --format '{{.Service}}: {{.Status}}'
  judul "Smoke test $APP_URL"
  docker run --rm --network host -e SMOKE_URL="${SMOKE_URL:-$APP_URL}" "$PROYEK-migrate" node scripts/smoke.mjs </dev/null || gagal "Smoke test gagal → rollback."
  dc exec -T backup pg_dump --version
  lulus 6-nyalakan "Rilis menyala. Login, periksa satu invoice dan satu laporan, lalu umumkan ke tim."
  ;;
rollback)
  [ -f "$CATATAN/image-lama" ] || gagal "Belum ada yang diubah; tidak perlu rollback."
  tanya "ROLLBACK ke $LAMA. Transaksi yang dicatat sesudah aplikasi baru menyala akan HILANG dari aplikasi (tersimpan di database cadangan)."
  dc stop app backup
  if [ "$(jumlah_migrasi)" != "$MIG_LAMA" ] || [ "$(migrasi_gagal)" != 0 ]; then
    [ -s "$CATATAN/arsip" ] || gagal "Arsip titik rollback tidak tercatat."
    ARSIP="$(cat "$CATATAN/arsip")"; (cd backups && sha256sum -c "$(basename "$ARSIP").sha256") || gagal "Checksum arsip tidak cocok."
    CAD="trilogika_gagal_$(date +%Y%m%d_%H%M%S)"
    docker compose exec -T db psql -U trilogika -d postgres -v ON_ERROR_STOP=1 -c "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname='$DB' AND pid<>pg_backend_pid()" -c "ALTER DATABASE \"$DB\" RENAME TO $CAD" </dev/null
    dc exec -T db createdb -U trilogika "$DB"
    docker compose exec -T db pg_restore -U trilogika -d "$DB" --no-owner --no-privileges --exit-on-error --single-transaction < "$ARSIP" || gagal "Pemulihan gagal; database lama ada di $CAD."
    echo "Database hasil deploy disimpan sebagai $CAD (jangan dihapus)."
  else echo "Database belum dimigrasi; data tidak disentuh."; fi
  git checkout -q "$LAMA"; git show "$RILIS:Dockerfile" > Dockerfile   # tambalan pg16 tetap terpasang (§6a)
  for l in app migrate backup; do docker tag "$PROYEK-$l:sebelum-rilis" "$PROYEK-$l"; done
  dc up -d --no-build --force-recreate app backup migrate
  tunggu_sehat || gagal "Aplikasi lama tidak sehat dalam 3 menit."
  N="$(jumlah_migrasi)"; [ "$N" = "$MIG_LAMA" ] || gagal "Migrasi terpasang $N, seharusnya $MIG_LAMA."
  dc run --rm --no-deps -T migrate npm run -s db:reconcile || gagal "Rekonsiliasi sesudah rollback tidak bersih."
  mkdir -p "$CATATAN/sebelum-rollback-$(date +%Y%m%d_%H%M%S)"; mv "$CATATAN"/lulus.* "$CATATAN/image-lama" "$CATATAN/sebelum-rollback-"*/ 2>/dev/null || true
  hijau "✔ ROLLBACK SELESAI. Aplikasi versi lama menyala; deploy dapat diulang dari langkah 1."
  ;;
*) sed -n '8,14p' "$0" ;;
esac
