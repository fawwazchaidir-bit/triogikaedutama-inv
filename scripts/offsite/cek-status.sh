#!/usr/bin/env bash
# Memeriksa status salinan backup luar server (audit T19-2). Dijalankan cron harian dan oleh Administrator saat cek rutin.
#   sudo /opt/trilogika-offsite/scripts/offsite/cek-status.sh        # kode keluar 0 = SUKSES & segar; 1 = GAGAL / basi / tidak ada
# GAGAL bila: berkas status tidak ada, isinya bukan SUKSES, atau TIDAK DIPERBARUI lebih dari BATAS_STATUS_JAM (bawaan 26) — artinya
# skrip salin tidak berjalan sama sekali (cron mati, server mati, konfigurasi rusak). Saat GAGAL, pemberitahuan dikirim bila dikonfigurasi.
set -uo pipefail
KONFIG="${OFFSITE_KONFIG:-/etc/trilogika-offsite/offsite.env}"
# shellcheck source=/dev/null
[ -f "$KONFIG" ] && . "$KONFIG"
STATUS_FILE="${STATUS_FILE:-/var/lib/trilogika-offsite/status}"; BATAS_STATUS_JAM="${BATAS_STATUS_JAM:-26}"
# shellcheck source=scripts/offsite/_notifikasi.sh
. "$(dirname "$0")/_notifikasi.sh"

masalah=""
if [ ! -f "$STATUS_FILE" ]; then
  masalah="Berkas status $STATUS_FILE tidak ada — skrip salin belum pernah selesai berjalan."
else
  umur=$(( ( $(date +%s) - $(stat -c %Y "$STATUS_FILE") ) / 3600 ))
  baris1="$(head -1 "$STATUS_FILE")"
  if [[ "$baris1" != SUKSES* ]]; then
    masalah="Status terakhir bukan SUKSES:
$(cat "$STATUS_FILE")"
  elif [ "$umur" -ge "$BATAS_STATUS_JAM" ]; then
    masalah="Status basi: tidak diperbarui selama ${umur} jam (batas ${BATAS_STATUS_JAM}) — skrip salin tidak berjalan (cron/server/konfigurasi).
Isi terakhir: ${baris1}"
  fi
fi

if [ -z "$masalah" ]; then
  echo "✔ SUKSES — $(head -1 "$STATUS_FILE") (${umur} jam lalu)"; exit 0
fi
echo "✘ GAGAL — $masalah"
kirim_notifikasi "GAGAL / basi" "$masalah"
exit 1
