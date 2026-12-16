#!/usr/bin/env bash
# B-18 (P1): suite integrasi lama dijalankan dengan KONFIGURASI PRODUKSI — tanggal mulai buku akrual aktif (TEST_ACCRUAL_START) sehingga semua
# transaksi uji bertanggal ≥ S (aturan buku akrual berlaku). Fixture (tests/helpers/db.ts) mengisi accrualStartDate dan periode program baris invoice.
#
# File yang DIKECUALIKAN di bawah memang berperilaku lain sesudah S menurut keputusan tertulis (bukan cacat). Setiap file yang ditambah ke daftar ini
# wajib disertai alasan dan rujukan keputusan; daftar diperiksa ulang tiap rilis (docs/ARCHITECTURE.md, "Pengujian konfigurasi produksi").
set -euo pipefail
cd "$(dirname "$0")/.."
export TEST_ACCRUAL_START="${TEST_ACCRUAL_START:-2026-01-01}"
EXCLUDE=(
  # WP-10 keputusan 1: sesudah S, peringatan "Saldo awal akrual sudah dikunci" wajib diakui saat tutup buku; test lama mengakui daftar tetap.
  tests/integration/period-round1-closing.test.ts
  tests/integration/period-round2-adversarial.test.ts
  tests/integration/period-round3-fuzz.test.ts
  # Test buku akrual yang mengatur S sendiri / memeriksa keadaan S kosong.
  tests/integration/accrual-round1-program-period.test.ts
  tests/integration/accrual-foundation.test.ts
  tests/integration/accrual-opening.test.ts
  # K-5 (#72) + K-11: refund ≥ S otomatis membuat nota kredit; pembayaran ulang melebihi sisa setelah nota kredit ditolak; SQL langsung refund
  # tanpa nota kredit ditolak trigger.
  tests/integration/payment-refund.test.ts
  tests/integration/payment-refund-reversal.test.ts
  tests/integration/dp-money-account.test.ts
  tests/integration/creditnote-backfill-gate.test.ts
  tests/integration/p09-creditnote-cancel-gate.test.ts  # skenario sama: refund dicatat SEBELUM buku akrual aktif lalu di-backfill
  # WP-03: SQL langsung yang mematikan trigger invoice lalu menerbitkan tanpa rencana pengakuan (trigger rencana tertunda tetap berlaku sesudah S).
  tests/integration/invoice-flow.test.ts
  # Fixture fuzz bersemi tetap: sesudah S sebagian operasi acak ditolak aturan buku akrual (K-9/K-10 jurnal piutang/utang), sehingga himpunan transaksi
  # berbeda dari baseline. Perhitungan buku kas sendiri tetap dijaga job biasa (golden test identik byte per byte).
  tests/integration/cash-golden.test.ts
)
args=()
for f in "${EXCLUDE[@]}"; do args+=(--exclude "$f"); done
exec npx vitest run --project integration "${args[@]}" "$@"
