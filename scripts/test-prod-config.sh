#!/usr/bin/env bash
# B-18 (P1) + R6-B1: suite integrasi lama dijalankan dengan KONFIGURASI PRODUKSI. Dua mode:
#   --mode=active   (bawaan) tanggal mulai buku akrual S = TEST_ACCRUAL_START (bawaan 2026-01-01) — semua transaksi uji bertanggal ≥ S.
#   --mode=prestart S = 2027-01-01 dan "hari ini" < S (jam Date uji disematkan lewat TEST_FAKE_TODAY, tests/helpers/integration-env.ts) —
#                   keadaan sesudah deploy tetapi sebelum S berlaku. Semua tanggal uji lama < S, jadi perilakunya harus identik dengan mode biasa.
# Fixture (tests/helpers/db.ts) mengisi accrualStartDate dan periode program baris invoice ≥ S; penyesuaian berbatas mode di 7 file lama
# disahkan U-4 (perluasan #90(b), R6-B1).
#
# File yang DIKECUALIKAN di bawah memang berperilaku lain sesudah S menurut keputusan tertulis (bukan cacat). Setiap file yang ditambah ke daftar ini
# wajib disertai alasan dan rujukan keputusan; daftar diperiksa ulang tiap rilis (docs/ARCHITECTURE.md, "Pengujian konfigurasi produksi").
set -euo pipefail
cd "$(dirname "$0")/.."
MODE=active
pass=()
for a in "$@"; do
  case "$a" in
    --mode=*) MODE="${a#--mode=}" ;;
    *) pass+=("$a") ;;
  esac
done
EXCLUDE=(
  # Test buku akrual yang mengatur S sendiri / memeriksa keadaan S kosong.
  tests/integration/accrual-round1-program-period.test.ts
  tests/integration/accrual-foundation.test.ts
  tests/integration/accrual-opening.test.ts
  # K-5 (#72): skenario refund dicatat SEBELUM buku akrual aktif lalu di-backfill — S diatur sendiri oleh test.
  tests/integration/creditnote-backfill-gate.test.ts
  tests/integration/p09-creditnote-cancel-gate.test.ts
)
case "$MODE" in
  active)
    export TEST_ACCRUAL_START="${TEST_ACCRUAL_START:-2026-01-01}"
    unset TEST_FAKE_TODAY
    # Fixture fuzz bersemi tetap: sesudah S sebagian operasi acak ditolak aturan buku akrual (K-9/K-10 jurnal piutang/utang), sehingga himpunan
    # transaksi berbeda dari baseline. Perhitungan buku kas sendiri tetap dijaga job biasa dan mode prestart (golden test identik byte per byte).
    EXCLUDE+=(tests/integration/cash-golden.test.ts)
    ;;
  prestart)
    export TEST_ACCRUAL_START=2027-01-01
    today="$(TZ=Asia/Jakarta date +%F)"
    if [[ "$today" < "$TEST_ACCRUAL_START" ]]; then
      unset TEST_FAKE_TODAY   # jam nyata sudah < S: tidak ada yang dipalsukan
    else
      export TEST_FAKE_TODAY=2026-12-28
      # Jam aplikasi digeser mundur sedangkan now() basis data tetap nyata: test outbox membandingkan keduanya (availableAt / sewa).
      EXCLUDE+=(tests/integration/push-notifications.test.ts)
    fi
    ;;
  *) echo "mode tidak dikenal: $MODE (active|prestart)" >&2; exit 2 ;;
esac
mkdir -p tests/.artifacts
out="tests/.artifacts/prod-config-$MODE.json"
args=()
for f in "${EXCLUDE[@]}"; do args+=(--exclude "$f"); done
echo "test:prod-config mode=$MODE S=$TEST_ACCRUAL_START hari-ini=${TEST_FAKE_TODAY:-(jam nyata)}"
status=0
rm -f "$out"   # ringkasan hanya dari run ini (bukan laporan basi run sebelumnya)
npx vitest run --project integration "${args[@]}" --reporter=default --reporter=json --outputFile="$out" ${pass[@]+"${pass[@]}"} || status=$?
if [[ -f "$out" ]]; then
  node -e 'const r=require(process.argv[1]);const files=r.testResults.length;console.log(`ringkasan mode ${process.argv[2]}: ${files} file / ${r.numTotalTests} test / ${r.numPassedTests} lulus / ${r.numFailedTests} gagal / ${r.numPendingTests+r.numTodoTests} dilewati`)' "$PWD/$out" "$MODE"
fi
exit "$status"
