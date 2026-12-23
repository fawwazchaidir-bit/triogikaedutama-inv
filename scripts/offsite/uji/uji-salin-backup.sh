#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# UJI salin-backup-ke-drive.sh / cek-status.sh / pulihkan-dari-drive.sh dengan "Drive tiruan" (remote rclone jenis local) di folder sementara.
# Tidak menyentuh Google Drive, produksi, atau berkas sistem. Butuh: bash, rclone, age, age-keygen, sha256sum.
#   bash scripts/offsite/uji/uji-salin-backup.sh            # kode keluar 0 = semua lulus
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
U="$(mktemp -d)"; trap 'rm -rf "$U"' EXIT
LULUS=0; GAGAL=0
cek() { local pesan="$1"; shift; if "$@"; then echo "  ✔ $pesan"; LULUS=$((LULUS + 1)); else echo "  ✘ $pesan"; GAGAL=$((GAGAL + 1)); fi; }
jumlah_drive() { find "$U/drive/backup-server/$1" -name '*.age' 2>/dev/null | wc -l; }

mkdir -p "$U"/{etc,fms,hris,drive,kunci,var}
age-keygen -o "$U/kunci/ceo.txt" 2>/dev/null; age-keygen -o "$U/kunci/admin.txt" 2>/dev/null
grep -h '^# public key' "$U"/kunci/*.txt | awk '{print $4}' > "$U/etc/penerima-age.txt"
printf '[drive-backup]\ntype = local\n' > "$U/etc/rclone.conf"
tulis_konfig() {
  cat > "$U/etc/offsite.env" <<EOF
RCLONE_CONFIG=$U/etc/rclone.conf
REMOTE=drive-backup:$U/drive/backup-server
PENERIMA_AGE=$U/etc/penerima-age.txt
SUMBER="${1:-fms|$U/fms|trilogika_*.dump; hris|$U/hris|hris_*.dump.enc}"
RETENSI_HARI=30
SIMPAN_MIN=7
BATAS_UMUR_JAM=26
STATUS_FILE=$U/var/status
KERJA=$U/var/kerja
${2:-}
EOF
}
tulis_konfig
export OFFSITE_KONFIG="$U/etc/offsite.env"
SALIN="$DIR/salin-backup-ke-drive.sh"; CEK="$DIR/cek-status.sh"; PULIH="$DIR/pulihkan-dari-drive.sh"
arsip() { # arsip <folder> <nama> <umur> — arsip acak + .sha256 berjalur relatif, waktu berkas mundur
  head -c 50000 /dev/urandom > "$1/$2"; (cd "$1" && sha256sum "$2" > "$2.sha256"); touch -d "$3" "$1/$2" "$1/$2.sha256"; }
jalankan() { bash "$SALIN" > "$U/keluaran.txt" 2>&1; echo $?; }

echo "1. Kirim pertama: 12 arsip harian FMS + 2 HRIS"
for i in $(seq 1 12); do arsip "$U/fms" "trilogika_hari$(printf %02d "$i").dump" "$i days ago"; done
arsip "$U/fms" "trilogika_hari00.dump" "2 hours ago"
for i in 0 1; do arsip "$U/hris" "hris_hari$i.dump.enc" "$i days ago 1 hour ago"; done
RC=$(jalankan)
cek "kode keluar 0" [ "$RC" = 0 ]
cek "13 arsip FMS di Drive" [ "$(jumlah_drive fms)" = 13 ]
cek "status SUKSES" grep -q '^SUKSES' "$U/var/status"

echo "2. T19-1 — backup lokal BERHENTI 40 hari, Drive berisi 10 arsip berumur 40–49 hari"
rm -rf "$U/drive/backup-server/fms"/* "$U/fms"/*
mkdir -p "$U/drive/backup-server/fms"
for i in $(seq 40 49); do f="$U/drive/backup-server/fms/trilogika_lama$i.dump"; head -c 1000 /dev/urandom > "$f.age"; echo x > "$f.sha256"; touch -d "$i days ago" "$f.age" "$f.sha256"; done
arsip "$U/fms" "trilogika_lama40.dump" "40 days ago"
RC=$(jalankan)
cek "kode keluar 1 (backup lokal basi)" [ "$RC" = 1 ]
cek "status GAGAL menyebut backup berhenti" grep -q 'berumur' "$U/var/status"
cek "retensi dilewati" grep -q 'retensi DILEWATI' "$U/keluaran.txt"
cek "Drive tetap 10 arsip (≥ 7)" [ "$(jumlah_drive fms)" = 10 ]
for _ in 1 2 3; do jalankan >/dev/null; done
cek "setelah 3 putaran lagi Drive tetap 10 arsip" [ "$(jumlah_drive fms)" = 10 ]

echo "3. Backup pulih: 1 arsip baru → retensi berjalan, 7 terbaru disimpan"
arsip "$U/fms" "trilogika_baru.dump" "1 hour ago"
RC=$(jalankan)
cek "kode keluar 0" [ "$RC" = 0 ]
cek "Drive = 7 arsip (baru + 6 lama terbaru)" [ "$(jumlah_drive fms)" = 7 ]
cek "arsip baru ada" [ -f "$U/drive/backup-server/fms/trilogika_baru.dump.age" ]
cek "arsip lama terbaru (40 hari) disimpan" [ -f "$U/drive/backup-server/fms/trilogika_lama40.dump.age" ]
cek "arsip tertua (49 hari) dihapus + .sha256-nya" bash -c "[ ! -e '$U/drive/backup-server/fms/trilogika_lama49.dump.age' ] && [ ! -e '$U/drive/backup-server/fms/trilogika_lama49.dump.sha256' ]"

echo "4. Tanpa arsip baru → retensi dilewati"
RC=$(jalankan)
cek "retensi dilewati (tidak ada arsip baru)" grep -q 'retensi dilewati (tidak ada arsip baru' "$U/keluaran.txt"

if [ -f "$CEK" ]; then
  echo "5. T19-2 — status & pemberitahuan"
  cek "cek-status: SUKSES baru → kode 0" bash -c "bash '$CEK' >/dev/null"
  touch -d "30 hours ago" "$U/var/status"
  bash "$CEK" > "$U/cek.txt" 2>&1; RC=$?
  cek "cek-status: status > 26 jam → GAGAL (kode 1)" [ "$RC" = 1 ]
  cek "cek-status menyebut basi" grep -qi 'basi\|tidak diperbarui' "$U/cek.txt"
  # skrip berhenti di tengah: folder sumber dibuat tidak dapat dibaca → find gagal di tengah putaran
  tulis_konfig "fms|$U/fms|trilogika_*.dump" "NOTIFIKASI_PERINTAH=\"cat >> $U/var/notifikasi.txt\""
  printf 'SUKSES lama\n' > "$U/var/status"
  PATH_ASLI="$PATH"; mkdir -p "$U/bin"; printf '#!/bin/sh\nexit 3\n' > "$U/bin/sha256sum"; chmod +x "$U/bin/sha256sum"
  arsip "$U/fms" "trilogika_tanpasha.dump" "2 hours ago"; rm -f "$U/fms/trilogika_tanpasha.dump.sha256"
  PATH="$U/bin:$PATH_ASLI" bash "$SALIN" > "$U/keluaran.txt" 2>&1; RC=$?
  cek "berhenti di tengah → kode ≠ 0" [ "$RC" != 0 ]
  cek "berhenti di tengah → status GAGAL (trap)" grep -q '^GAGAL' "$U/var/status"
  cek "pemberitahuan terkirim saat GAGAL" grep -q 'GAGAL' "$U/var/notifikasi.txt"
  tulis_konfig "fms|$U/fms|trilogika_*.dump" "NOTIFIKASI_PERINTAH=\"cat >> $U/var/notifikasi.txt\""
  : > "$U/var/notifikasi.txt"; touch -d "30 hours ago" "$U/var/status"
  bash "$CEK" >/dev/null 2>&1
  cek "cek-status basi → pemberitahuan terkirim" grep -qi 'basi\|tidak diperbarui\|GAGAL' "$U/var/notifikasi.txt"
  # jalur email (sendmail tiruan) dan webhook (server HTTP lokal)
  printf '#!/bin/sh\ncat > "%s/var/surel.txt"\n' "$U" > "$U/bin/sendmail"; chmod +x "$U/bin/sendmail"; rm -f "$U/bin/sha256sum"
  python3 -c '
import http.server, sys
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0)); open(sys.argv[1], "wb").write(self.rfile.read(n))
        self.send_response(200); self.end_headers()
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", 18765), H).handle_request()' "$U/var/webhook.txt" &
  sleep 0.5
  tulis_konfig "fms|$U/fms|trilogika_*.dump" "NOTIFIKASI_EMAIL=\"alfina@contoh.invalid\"
NOTIFIKASI_WEBHOOK=\"http://127.0.0.1:18765/kait\""
  touch -d "30 hours ago" "$U/var/status"
  PATH="$U/bin:$PATH_ASLI" bash "$CEK" >/dev/null 2>&1; wait
  cek "email: To + Subject + isi GAGAL" bash -c "grep -q '^To: alfina@contoh.invalid' '$U/var/surel.txt' && grep -q '^Subject: \[Backup luar server\]' '$U/var/surel.txt' && grep -q 'basi' '$U/var/surel.txt'"
  cek "webhook menerima pesan" grep -q 'Backup luar server' "$U/var/webhook.txt"
  tulis_konfig
fi

echo "6. Validasi NAMA sumber"
tulis_konfig "|$U/fms|trilogika_*.dump"
RC=$(jalankan)
cek "nama kosong ditolak (tidak menyentuh akar Drive)" bash -c "[ '$RC' != 0 ] && grep -q 'NAMA' '$U/keluaran.txt'"
tulis_konfig "FMS Utama|$U/fms|trilogika_*.dump"
RC=$(jalankan)
cek "nama tidak sah ditolak" [ "$RC" != 0 ]
tulis_konfig

echo "7. Pemulihan"
OUT="$U/pulih"; bash "$PULIH" ambil fms trilogika_baru.dump "$OUT" "$U/kunci/admin.txt" > "$U/p.txt" 2>&1; RC=$?
cek "ambil + dekripsi (kunci Admin) + SHA-256 cocok" bash -c "[ '$RC' = 0 ] && grep -q 'cocok' '$U/p.txt'"
cek "isi identik dengan arsip asli" cmp -s "$OUT/trilogika_baru.dump" "$U/fms/trilogika_baru.dump"
bash "$PULIH" ambil fms tidak_ada.dump "$U/pulih2" "$U/kunci/ceo.txt" > "$U/p.txt" 2>&1; RC=$?
cek "nama arsip salah → pesan jelas" bash -c "[ '$RC' != 0 ] && grep -q 'tidak ditemukan' '$U/p.txt'"
age-keygen -o "$U/kunci/salah.txt" 2>/dev/null
bash "$PULIH" ambil fms trilogika_baru.dump "$U/pulih3" "$U/kunci/salah.txt" > "$U/p.txt" 2>&1; RC=$?
cek "kunci salah ditolak" [ "$RC" != 0 ]
cek "tidak ada sisa berkas setelah gagal" bash -c "[ -z \"\$(ls -A '$U/pulih3' 2>/dev/null)\" ]"

echo "8. Daftar hash di luar Drive"
HL="$U/var/hash-terkirim.txt"
cek "daftar hash terkirim tercatat di server" grep -q 'fms/trilogika_baru.dump.age' "$HL"
bash "$PULIH" ambil fms trilogika_baru.dump "$U/pulih4" "$U/kunci/ceo.txt" "$HL" > "$U/p.txt" 2>&1; RC=$?
cek "pemulihan dengan daftar hash: tercatat & cocok" bash -c "[ '$RC' = 0 ] && grep -q 'tercatat di daftar hash' '$U/p.txt'"
# pihak yang menguasai akun Drive menanam pasangan palsu (.age terenkripsi ke penerima yang sama + .sha256 cocok)
D="$U/drive/backup-server/fms"; head -c 40000 /dev/urandom > "$U/palsu.dump"
age -R "$U/etc/penerima-age.txt" -o "$D/trilogika_baru.dump.age" "$U/palsu.dump"; (cd "$U" && sha256sum palsu.dump | awk '{print $1"  trilogika_baru.dump"}') > "$D/trilogika_baru.dump.sha256"
bash "$PULIH" ambil fms trilogika_baru.dump "$U/pulih5" "$U/kunci/ceo.txt" > /dev/null 2>&1; RC_TANPA=$?
bash "$PULIH" ambil fms trilogika_baru.dump "$U/pulih6" "$U/kunci/ceo.txt" "$HL" > "$U/p.txt" 2>&1; RC=$?
cek "pasangan palsu LOLOS tanpa daftar hash (batas yang diketahui)" [ "$RC_TANPA" = 0 ]
cek "pasangan palsu DITOLAK dengan daftar hash" bash -c "[ '$RC' != 0 ] && grep -q 'TIDAK tercatat' '$U/p.txt'"
cek "tidak ada sisa berkas setelah ditolak" bash -c "[ -z \"\$(ls -A '$U/pulih6' 2>/dev/null)\" ]"

echo; echo "Hasil: $LULUS lulus, $GAGAL gagal"
[ "$GAGAL" = 0 ]
