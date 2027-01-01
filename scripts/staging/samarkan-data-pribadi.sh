#!/usr/bin/env bash
# Menjalankan penyamaran data pribadi (samarkan-data-pribadi.sql) pada database STAGING. Idempoten: aman dijalankan ulang.
#   cd /opt/fms-staging && bash scripts/staging/samarkan-data-pribadi.sh
# Biasanya dipanggil oleh verifikasi-penyamaran.sh (yang juga membuktikan angka tidak berubah). Jalankan langsung hanya untuk mengulang.
source "$(dirname "$0")/_umum.sh"
pastikan_staging
tanya_lanjut "Data pribadi di database STAGING akan disamarkan (permanen untuk salinan ini)."
psql_db -v konfirmasi=STAGING < "$(dirname "$0")/samarkan-data-pribadi.sql"
