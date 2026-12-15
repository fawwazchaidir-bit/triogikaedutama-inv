#!/usr/bin/env bash
# B-09 (P1): benchmark buku akrual pada volume 3 tahun. Memakai database KHUSUS benchmark (dibuat bila belum ada), tidak pernah DATABASE_URL produksi.
#   npm run bench:accrual                       # skala penuh (data dibangun sekali, lalu dipakai ulang)
#   BENCH_SCALE=0.1 BENCH_MONTHS=15 npm run bench:accrual   # cepat (uji alat)
#   BENCH_RESEED=1 npm run bench:accrual        # bangun ulang data
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi
base="${TEST_DATABASE_URL:?TEST_DATABASE_URL belum diatur}"
export BENCH_DATABASE_URL="${BENCH_DATABASE_URL:-$(printf '%s' "$base" | sed -E 's#/([A-Za-z0-9_]+)(\?|$)#/trilogika_bench\2#')}"
case "$BENCH_DATABASE_URL" in *bench*) ;; *) echo "BENCH_DATABASE_URL harus menunjuk database benchmark (nama memuat 'bench')" >&2; exit 2;; esac
admin="${BENCH_DATABASE_URL%%\?*}"; admin="${admin%/*}/postgres"
name="$(printf '%s' "${BENCH_DATABASE_URL%%\?*}" | sed -E 's#.*/##')"
psql "$admin" -tAc "SELECT 1 FROM pg_database WHERE datname='$name'" | grep -q 1 || psql "$admin" -c "CREATE DATABASE \"$name\"" >/dev/null
DATABASE_URL="$BENCH_DATABASE_URL" npx prisma migrate deploy >/dev/null
exec npx vitest run -c vitest.bench.config.mts "$@"
