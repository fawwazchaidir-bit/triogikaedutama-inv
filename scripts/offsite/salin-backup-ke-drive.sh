#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# SALINAN BACKUP TERENKRIPSI KE GOOGLE DRIVE KANTOR (keputusan #141) — FMS dan HRIS.
# Dijalankan di HOST server produksi oleh cron (lihat docs/RUNBOOK-BACKUP-LUAR-SERVER.md), bukan di dalam kontainer.
#
#   sudo /opt/trilogika-offsite/scripts/offsite/salin-backup-ke-drive.sh            # jalankan sekarang
#   sudo /opt/trilogika-offsite/scripts/offsite/salin-backup-ke-drive.sh --coba     # tampilkan rencana, tanpa mengirim/menghapus
#
# Untuk setiap sumber (FMS, HRIS) di /etc/trilogika-offsite/offsite.env:
#   1. pastikan backup lokal terbaru berumur < BATAS_UMUR_JAM (backup harian benar-benar berjalan);
#   2. setiap arsip yang BELUM ada di Drive: enkripsi dengan `age` ke kunci PUBLIK penerima (server tidak dapat membuka hasilnya),
#      waktu berkas = waktu arsip asli, lalu kirim bersama berkas .sha256 arsip asli (hash isi tidak terenkripsi, untuk cek pemulihan);
#   3. `rclone check` membandingkan berkas terenkripsi di server dengan yang di Drive (ukuran + MD5) sebelum salinan sementara dihapus;
#   4. retensi: arsip di Drive yang lebih tua dari RETENSI_HARI dihapus (masuk Sampah Drive dulu), TETAPI SIMPAN_MIN (bawaan 7) salinan
#      terbaru per sumber selalu disimpan apa pun umurnya, dan retensi DILEWATI bila putaran sumber itu gagal atau tidak mengirim arsip
#      baru — backup harian yang berhenti tidak pernah membuat Drive kosong (audit T19-1);
#   5. status ditulis ke $STATUS_FILE (SUKSES/GAGAL + waktu) dan log; kode keluar ≠ 0 bila ada yang gagal.
# Tidak ada kunci privat, password, atau token di skrip/repo ini. Isi /etc/trilogika-offsite/ dibuat Administrator (runbook langkah 3–5).
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
umask 077

KONFIG="${OFFSITE_KONFIG:-/etc/trilogika-offsite/offsite.env}"
COBA=0; [ "${1:-}" = "--coba" ] && COBA=1
[ -f "$KONFIG" ] || { echo "Konfigurasi $KONFIG tidak ada (runbook langkah 5)." >&2; exit 2; }
# shellcheck source=/dev/null
. "$KONFIG"
: "${RCLONE_CONFIG:?isi RCLONE_CONFIG di $KONFIG}" "${REMOTE:?isi REMOTE di $KONFIG}" "${PENERIMA_AGE:?isi PENERIMA_AGE di $KONFIG}" "${SUMBER:?isi SUMBER di $KONFIG}"
RETENSI_HARI="${RETENSI_HARI:-30}"; BATAS_UMUR_JAM="${BATAS_UMUR_JAM:-26}"; SIMPAN_MIN="${SIMPAN_MIN:-7}"
STATUS_FILE="${STATUS_FILE:-/var/lib/trilogika-offsite/status}"; KERJA="${KERJA:-/var/lib/trilogika-offsite/kerja}"
HASH_TERKIRIM="${HASH_TERKIRIM:-$(dirname "$STATUS_FILE")/hash-terkirim.txt}"
export RCLONE_CONFIG
mkdir -p "$(dirname "$STATUS_FILE")" "$KERJA"
# shellcheck source=scripts/offsite/_notifikasi.sh
. "$(dirname "$0")/_notifikasi.sh"

# Audit T19-2: bila skrip berhenti di tengah (galat tak terduga di bawah `set -e`, sinyal), status TIDAK boleh tetap "SUKSES" lama.
SELESAI=0; BARIS="?"
trap 'BARIS=$LINENO' ERR
akhir() {
  local rc=$?
  if [ "$SELESAI" != 1 ] && [ "$COBA" = 0 ]; then
    printf 'GAGAL %s
  - skrip berhenti di tengah (kode %s, sekitar baris %s) — lihat log
' "$(date '+%F %T %Z')" "$rc" "$BARIS" > "$STATUS_FILE"
    log "=== GAGAL: skrip berhenti di tengah (kode ${rc}, sekitar baris ${BARIS})"
    kirim_notifikasi "GAGAL (berhenti di tengah)" "Skrip salin berhenti di tengah: kode ${rc}, sekitar baris ${BARIS}."
  fi
}
trap akhir EXIT
trap 'exit 130' INT TERM

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
GAGAL=()
catat_gagal() { log "GAGAL: $*"; GAGAL+=("$*"); }

exec 9>"$KERJA/.kunci"
flock -n 9 || { SELESAI=1; log "Proses lain masih berjalan — dilewati."; exit 0; }

for alat in age rclone sha256sum find flock; do command -v "$alat" >/dev/null || { log "GAGAL: alat '$alat' tidak terpasang"; exit 2; }; done
[ -s "$PENERIMA_AGE" ] || { log "GAGAL: berkas kunci publik penerima $PENERIMA_AGE kosong/tidak ada"; exit 2; }
grep -q '^AGE-SECRET-KEY' "$PENERIMA_AGE" && { log "GAGAL: $PENERIMA_AGE memuat KUNCI PRIVAT. Server hanya boleh menyimpan kunci PUBLIK (age1…)."; exit 2; }

log "=== mulai (retensi ${RETENSI_HARI} hari, tujuan ${REMOTE}) $([ $COBA = 1 ] && echo '[COBA — tidak mengirim/menghapus]')"

# Retensi aman: hapus arsip (.age + .sha256) yang lebih tua dari RETENSI_HARI, kecuali SIMPAN_MIN arsip terbaru (menurut waktu arsip asli).
retensi() {
  local tujuan="$1" nama="$2" batas n=0 ukuran tgl jam berkas waktu dasar
  batas=$(( $(date +%s) - RETENSI_HARI * 86400 ))
  while read -r ukuran tgl jam berkas; do
    [ -n "$berkas" ] || continue
    n=$((n + 1))
    [ "$n" -le "$SIMPAN_MIN" ] && continue
    waktu="$(date -d "$tgl ${jam%%.*}" +%s 2>/dev/null || echo 0)"
    [ "$waktu" -gt 0 ] && [ "$waktu" -lt "$batas" ] || continue
    dasar="${berkas%.age}"
    if [ $COBA = 1 ]; then log "${nama}: [coba] akan dihapus (retensi): ${berkas}"; continue; fi
    rclone deletefile "${tujuan}/${berkas}" && log "${nama}: retensi — dihapus ${berkas} (${tgl})" || catat_gagal "${nama}: retensi gagal menghapus ${berkas}"
    rclone deletefile "${tujuan}/${dasar}.sha256" 2>/dev/null || true
  done < <(rclone lsl --include '*.age' "$tujuan" 2>/dev/null | sort -k2,3 -r)
  : "$ukuran"
}

# SUMBER: baris "nama|folder lokal|pola berkas arsip", dipisah titik koma. Contoh: "fms|/opt/trilogika-invoice/backups|trilogika_*.dump"
IFS=';' read -r -a DAFTAR <<< "$SUMBER"
for entri in "${DAFTAR[@]}"; do
  entri="$(echo "$entri" | xargs)"; [ -n "$entri" ] || continue
  IFS='|' read -r NAMA FOLDER POLA <<< "$entri"
  NAMA="$(echo "$NAMA" | xargs)"; FOLDER="$(echo "$FOLDER" | xargs)"; POLA="$(echo "$POLA" | xargs)"
  # NAMA menjadi nama subfolder di Drive; kosong/aneh dapat membuat retensi berjalan di akar folder backup → tolak.
  if ! [[ "$NAMA" =~ ^[a-z0-9-]+$ ]] || [ -z "$FOLDER" ] || [ -z "$POLA" ]; then
    catat_gagal "entri SUMBER '${entri}' tidak sah: NAMA harus huruf kecil/angka/tanda hubung (mis. fms, hris), folder & pola wajib diisi — dilewati"
    continue
  fi
  TUJUAN="${REMOTE%/}/${NAMA}"
  GAGAL_AWAL=${#GAGAL[@]}; TERKIRIM=0
  log "── ${NAMA}: ${FOLDER}/${POLA} → ${TUJUAN}"
  if [ ! -d "$FOLDER" ]; then catat_gagal "${NAMA}: folder ${FOLDER} tidak ada"; continue; fi

  # 1. Kesegaran backup lokal.
  TERBARU="$(find "$FOLDER" -maxdepth 1 -type f -name "$POLA" -printf '%T@ %p\n' | sort -nr | head -1 | cut -d' ' -f2-)"
  if [ -z "$TERBARU" ]; then catat_gagal "${NAMA}: tidak ada arsip ${POLA} di ${FOLDER}"; continue; fi
  UMUR_JAM=$(( ( $(date +%s) - $(stat -c %Y "$TERBARU") ) / 3600 ))
  if [ "$UMUR_JAM" -ge "$BATAS_UMUR_JAM" ]; then
    catat_gagal "${NAMA}: backup lokal terbaru $(basename "$TERBARU") berumur ${UMUR_JAM} jam (batas ${BATAS_UMUR_JAM}) — backup harian ${NAMA} kemungkinan berhenti"
  else
    log "${NAMA}: backup lokal terbaru $(basename "$TERBARU") (${UMUR_JAM} jam)"
  fi

  # 2. Arsip yang belum ada di Drive.
  if ! ADA="$(rclone lsf --files-only "$TUJUAN" 2>/dev/null)"; then
    ADA=""; [ $COBA = 1 ] || rclone mkdir "$TUJUAN" || { catat_gagal "${NAMA}: tidak dapat membuka/membuat folder tujuan ${TUJUAN}"; continue; }
  fi
  SEMENTARA="$KERJA/$NAMA"; rm -rf "$SEMENTARA"; mkdir -p "$SEMENTARA"
  BARU=0
  while IFS= read -r -d '' ARSIP; do
    B="$(basename "$ARSIP")"
    grep -qxF "$B.age" <<< "$ADA" && continue
    # Arsip yang masih ditulis (diubah < 5 menit lalu) ditunda ke putaran berikut.
    [ $(( $(date +%s) - $(stat -c %Y "$ARSIP") )) -lt 300 ] && { log "${NAMA}: ${B} masih baru ditulis — ditunda"; continue; }
    # Arsip berumur lebih dari masa retensi tidak dikirim (akan langsung terhapus oleh retensi).
    [ "$(find "$ARSIP" -mtime +"$RETENSI_HARI" | wc -l)" -gt 0 ] && continue
    if [ $COBA = 1 ]; then log "${NAMA}: [coba] akan mengenkripsi & mengirim ${B}"; BARU=$((BARU + 1)); continue; fi
    age -R "$PENERIMA_AGE" -o "$SEMENTARA/$B.age" "$ARSIP" && touch -r "$ARSIP" "$SEMENTARA/$B.age" \
      || { catat_gagal "${NAMA}: enkripsi ${B} gagal"; continue; }
    if [ -f "$ARSIP.sha256" ]; then cp -p "$ARSIP.sha256" "$SEMENTARA/$B.sha256"
    else sha256sum "$ARSIP" | awk -v n="$B" '{print $1"  "n}' > "$SEMENTARA/$B.sha256"; touch -r "$ARSIP" "$SEMENTARA/$B.sha256"; fi
    BARU=$((BARU + 1))
  done < <(find "$FOLDER" -maxdepth 1 -type f -name "$POLA" -print0 | sort -z)

  # 3. Kirim + periksa.
  if [ $COBA = 0 ] && [ -n "$(ls -A "$SEMENTARA")" ]; then
    if rclone copy "$SEMENTARA" "$TUJUAN" --immutable --retries 5 --low-level-retries 10 \
       && rclone check "$SEMENTARA" "$TUJUAN" --one-way; then
      log "${NAMA}: ${BARU} arsip baru terkirim & cocok di Drive"; TERKIRIM=$BARU
      # Catatan hash di LUAR Drive (server ini): SHA-256 setiap berkas .age terkirim — dipakai pulihkan-dari-drive.sh untuk mendeteksi
      # pasangan .age/.sha256 yang ditanam/diganti di Drive (audit, disarankan). Salin berkas ini ke CEO secara berkala (runbook 8b).
      ( cd "$SEMENTARA" && for f in *.age; do printf '%s  %s/%s\n' "$(sha256sum "$f" | cut -d' ' -f1)" "$NAMA" "$f"; done ) >> "$HASH_TERKIRIM"
    else
      catat_gagal "${NAMA}: pengiriman/pemeriksaan ke Drive gagal (salinan sementara disimpan di ${SEMENTARA} untuk diperiksa)"; continue
    fi
  elif [ "$BARU" = 0 ]; then
    log "${NAMA}: tidak ada arsip baru"
  fi
  [ $COBA = 1 ] || rm -rf "$SEMENTARA"

  # 4. Retensi di Drive — hanya bila putaran sumber ini berhasil DAN mengirim arsip baru; SIMPAN_MIN terbaru selalu disimpan.
  if [ ${#GAGAL[@]} -gt "$GAGAL_AWAL" ]; then
    log "${NAMA}: retensi DILEWATI (ada kegagalan pada putaran ini)"
  elif [ $COBA = 0 ] && [ "$TERKIRIM" = 0 ]; then
    log "${NAMA}: retensi dilewati (tidak ada arsip baru terkirim)"
  else
    retensi "$TUJUAN" "$NAMA"
  fi
  JUMLAH="$( { rclone lsf --files-only --include '*.age' "$TUJUAN" 2>/dev/null || true; } | wc -l)"
  log "${NAMA}: di Drive sekarang ${JUMLAH} arsip terenkripsi"
done

SELESAI=1
if [ ${#GAGAL[@]} -eq 0 ]; then
  [ $COBA = 1 ] || printf 'SUKSES %s\n' "$(date '+%F %T %Z')" > "$STATUS_FILE"
  log "=== SUKSES"
else
  [ $COBA = 1 ] || { printf 'GAGAL %s\n' "$(date '+%F %T %Z')"; printf '  - %s\n' "${GAGAL[@]}"; } > "$STATUS_FILE"
  log "=== GAGAL (${#GAGAL[@]} masalah) — lihat di atas"
  [ $COBA = 1 ] || kirim_notifikasi "GAGAL" "$(printf -- '- %s\n' "${GAGAL[@]}")"
  exit 1
fi
