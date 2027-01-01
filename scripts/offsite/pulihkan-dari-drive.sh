#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# MENGAMBIL & MEMBUKA salinan backup dari Google Drive kantor (keputusan #141) — untuk UJI PEMULIHAN bulanan atau bencana.
# Dijalankan di server STAGING (atau komputer pemulihan), BUKAN di produksi: kunci PRIVAT dibawa sementara ke mesin ini lalu dihapus.
#
#   bash pulihkan-dari-drive.sh daftar fms                                  # daftar arsip FMS di Drive
# Daftar hash (opsional) = salinan /var/lib/trilogika-offsite/hash-terkirim.txt dari server produksi (disimpan di LUAR Drive): bila
# diberikan, SHA-256 berkas .age yang diunduh harus tercatat di sana — melindungi dari pasangan .age/.sha256 palsu yang ditanam di Drive.
#   bash pulihkan-dari-drive.sh ambil fms [nama-arsip|terbaru] <folder-keluar> <berkas-kunci-privat> [daftar-hash-terkirim.txt]
#
# "ambil": unduh <arsip>.age + .sha256 → dekripsi dengan kunci privat age → cocokkan SHA-256 isi dengan berkas .sha256 → arsip siap
# dipulihkan (FMS: scripts/staging/pulihkan-backup-produksi.sh; HRIS: arsip .dump.enc masih terenkripsi passphrase HRIS — dipulihkan
# dengan prosedur HRIS). rclone memakai RCLONE_CONFIG (bawaan /etc/trilogika-offsite/rclone.conf) dan REMOTE dari offsite.env bila ada.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail
umask 077
KONFIG="${OFFSITE_KONFIG:-/etc/trilogika-offsite/offsite.env}"
# shellcheck source=/dev/null
[ -f "$KONFIG" ] && . "$KONFIG"
: "${REMOTE:?isi REMOTE (mis. drive-backup:) di $KONFIG atau sebagai variabel}"
export RCLONE_CONFIG="${RCLONE_CONFIG:-/etc/trilogika-offsite/rclone.conf}"

PERINTAH="${1:-}"; NAMA="${2:-}"
[ -n "$PERINTAH" ] && [ -n "$NAMA" ] || { sed -n '6p;9p' "$0"; exit 2; }
[[ "$NAMA" =~ ^[a-z0-9-]+$ ]] || { echo "Nama sumber '$NAMA' tidak sah (contoh: fms, hris)." >&2; exit 2; }
TUJUAN="${REMOTE%/}/${NAMA}"

case "$PERINTAH" in
  daftar)
    rclone lsl --include '*.age' "$TUJUAN" | sort -k2,3 ;;
  ambil)
    ARSIP="${3:-terbaru}"; KELUAR="${4:?folder keluar wajib}"; KUNCI="${5:?berkas kunci privat age wajib}"
    [ -f "$KUNCI" ] || { echo "Berkas kunci privat $KUNCI tidak ada." >&2; exit 2; }
    if [ "$ARSIP" = "terbaru" ]; then
      # terbaru menurut waktu arsip asli (dipertahankan saat dikirim), bukan urutan nama
      ARSIP="$(rclone lsl --include '*.age' "$TUJUAN" | sort -k2,3 | tail -1 | awk '{print $NF}')"; ARSIP="${ARSIP%.age}"
      [ -n "$ARSIP" ] || { echo "Tidak ada arsip di $TUJUAN" >&2; exit 1; }
    fi
    ARSIP="${ARSIP%.age}"; DAFTAR_HASH="${6:-${DAFTAR_HASH:-}}"
    if ! grep -qxF "$ARSIP.age" < <(rclone lsf --files-only "$TUJUAN" 2>/dev/null); then
      echo "✘ Arsip '$ARSIP' tidak ditemukan di $TUJUAN. Lihat nama yang tersedia: bash $0 daftar $NAMA" >&2; exit 1
    fi
    mkdir -p "$KELUAR"
    # Bila gagal di langkah mana pun: hapus semua berkas yang dibuat langkah ini (arsip terbuka berisi data pribadi asli).
    BERHASIL=0
    trap '[ "$BERHASIL" = 1 ] || rm -f "$KELUAR/$ARSIP" "$KELUAR/$ARSIP.age" "$KELUAR/$ARSIP.sha256"' EXIT
    echo "[ambil] $TUJUAN/$ARSIP.age → $KELUAR/"
    rclone copy "$TUJUAN" "$KELUAR" --include "$ARSIP.age" --include "$ARSIP.sha256"
    if [ -n "$DAFTAR_HASH" ]; then
      [ -f "$DAFTAR_HASH" ] || { echo "✘ Daftar hash $DAFTAR_HASH tidak ada." >&2; exit 1; }
      H_AGE="$(sha256sum "$KELUAR/$ARSIP.age" | awk '{print $1}')"
      if grep -q "^${H_AGE}  ${NAMA}/${ARSIP}.age\$" "$DAFTAR_HASH"; then echo "✔ Berkas .age tercatat di daftar hash luar Drive (${H_AGE:0:12}…)"
      else echo "✘ SHA-256 berkas .age (${H_AGE:0:12}…) TIDAK tercatat di $DAFTAR_HASH — arsip di Drive mungkin diganti. Jangan dipakai; laporkan." >&2; exit 1; fi
    fi
    age -d -i "$KUNCI" -o "$KELUAR/$ARSIP" "$KELUAR/$ARSIP.age" || { echo "✘ Dekripsi gagal: kunci privat bukan penerima arsip ini, atau arsip rusak/terpotong. Coba kunci pemegang lain / arsip hari lain." >&2; exit 1; }
    HARAP="$(awk '{print $1; exit}' "$KELUAR/$ARSIP.sha256" 2>/dev/null || true)"
    NYATA="$(sha256sum "$KELUAR/$ARSIP" | awk '{print $1}')"
    if [ -n "$HARAP" ] && [ "$HARAP" = "$NYATA" ]; then echo "✔ SHA-256 isi cocok (${NYATA:0:12}…): $KELUAR/$ARSIP"
    else echo "✘ SHA-256 TIDAK cocok (harap ${HARAP:-?}, nyata $NYATA)" >&2; exit 1; fi
    rm -f "$KELUAR/$ARSIP.age"; BERHASIL=1
    # Arsip pemulihan berisi data pribadi asli: hapus setelah dipakai.
    echo "Lanjut (FMS): bash scripts/staging/pulihkan-backup-produksi.sh $KELUAR/$ARSIP  — lalu hapus $KELUAR dan kunci privat dari mesin ini." ;;
  *) sed -n '6p;9p' "$0"; exit 2 ;;
esac
