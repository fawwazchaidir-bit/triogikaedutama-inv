#!/usr/bin/env bash
# Pemberitahuan sederhana untuk salinan backup luar server (di-source oleh salin-backup-ke-drive.sh dan cek-status.sh).
# NONAKTIF bila tidak ada variabel di bawah yang diisi di /etc/trilogika-offsite/offsite.env (bawaan). Satu atau lebih boleh diisi:
#   NOTIFIKASI_EMAIL="alfina@…, ceo@…"   → dikirim lewat `sendmail -t` (mis. paket msmtp-mta yang dikonfigurasi ke SMTP kantor)
#   NOTIFIKASI_WEBHOOK="https://…"       → POST teks polos (mis. webhook Google Chat / Slack / layanan WA gateway kantor)
#   NOTIFIKASI_PERINTAH="perintah …"     → perintah bebas yang menerima pesan lewat stdin (lanjutan)
# Isi pesan: judul + rincian (tanpa rahasia). Kegagalan mengirim pemberitahuan dicatat di log tetapi tidak mengubah kode keluar.

kirim_notifikasi() {
  local judul="$1" isi="$2" host
  host="$(hostname 2>/dev/null || echo server)"
  local pesan
  pesan="[Backup luar server] ${judul} — ${host}
Waktu: $(date '+%F %T %Z')
${isi}

Cek: cat ${STATUS_FILE:-/var/lib/trilogika-offsite/status} ; tail -40 /var/log/trilogika-offsite.log
Panduan: docs/RUNBOOK-BACKUP-LUAR-SERVER.md langkah 8"
  local terkirim=0
  if [ -n "${NOTIFIKASI_EMAIL:-}" ]; then
    if command -v sendmail >/dev/null; then
      printf 'To: %s\nSubject: [Backup luar server] %s — %s\nContent-Type: text/plain; charset=UTF-8\n\n%s\n' \
        "$NOTIFIKASI_EMAIL" "$judul" "$host" "$pesan" | sendmail -t && terkirim=1 || echo "$(date '+%F %T') pemberitahuan email gagal dikirim" >&2
    else echo "$(date '+%F %T') NOTIFIKASI_EMAIL diisi tetapi 'sendmail' tidak ada (pasang msmtp-mta)" >&2; fi
  fi
  if [ -n "${NOTIFIKASI_WEBHOOK:-}" ]; then
    printf '%s\n' "$pesan" | curl -fsS -m 20 -X POST -H 'Content-Type: text/plain; charset=utf-8' --data-binary @- "$NOTIFIKASI_WEBHOOK" >/dev/null \
      && terkirim=1 || echo "$(date '+%F %T') pemberitahuan webhook gagal dikirim" >&2
  fi
  if [ -n "${NOTIFIKASI_PERINTAH:-}" ]; then
    printf '%s\n' "$pesan" | sh -c "$NOTIFIKASI_PERINTAH" && terkirim=1 || echo "$(date '+%F %T') NOTIFIKASI_PERINTAH gagal" >&2
  fi
  [ "$terkirim" = 1 ] && echo "$(date '+%F %T') pemberitahuan dikirim: ${judul}"
  return 0
}
