# Runbook Salinan Backup Terenkripsi ke Google Drive Kantor (FMS + HRIS)

**Dasar:** keputusan #141 (tujuan salinan luar server = Google Drive kantor); temuan USULAN U-6 (C): per 23 Des 2026 backup FMS dan HRIS hanya ada
di VPS produksi yang sama — VPS rusak/diretas = data dan semua backup hilang bersamaan.
**Untuk:** Alfina Nur Atika (Administrator) — pemasangan & cek rutin; CEO — memegang kunci dan Google Workspace. Bahasa non-developer; salin-tempel perintah persis.
**Skrip:** `scripts/offsite/salin-backup-ke-drive.sh` (harian, di server produksi), `scripts/offsite/pulihkan-dari-drive.sh` (uji pemulihan),
`scripts/offsite/cek-status.sh` (cek status + pemberitahuan), `scripts/offsite/offsite.env.example`. **Status:** diuji di container developer dengan Drive tiruan (lihat §12); belum pernah tersambung ke Drive sungguhan.

## Cara kerjanya (1 menit)

```
 server produksi                                   Google Drive kantor (Shared Drive "Backup Server")
 ───────────────                                   ──────────────────────────────────────────────────
 backup harian FMS  (/opt/trilogika-invoice/backups) ┐
 backup harian HRIS (/var/backups/trilogika-hris)    ├─ age: kunci-PUBLIK ─► *.age (hanya dapat dibuka kunci PRIVAT) ─► backup-server/fms/…
                                                     ┘   (tiap 6 jam, hanya arsip baru)                                 backup-server/hris/…
                                                         retensi 30 hari di Drive · status: SUKSES/GAGAL
```

- **Server hanya menyimpan kunci PUBLIK.** Ia dapat mengunci (mengenkripsi) tetapi **tidak dapat membuka** salinan. Kunci PRIVAT dipegang **CEO dan
  Administrator** di luar server. Bila akun Google bocor atau server diretas, salinan di Drive tetap tidak terbaca.
- **Akses Drive** lewat **akun layanan khusus** yang hanya menjadi anggota satu Shared Drive backup — bukan akun kerja siapa pun.
- Skrip juga **mengawasi backup harian lokal**: bila backup FMS/HRIS terbaru berumur > 26 jam, status = **GAGAL** (backup harian berhenti).

## Siapa memegang apa

| Rahasia | Disimpan di | Dipegang | Bila hilang |
|---|---|---|---|
| Kunci PRIVAT age "CEO" (`AGE-SECRET-KEY-1…`) | pengelola rahasia CEO + cetakan di brankas | CEO | masih ada kunci Admin |
| Kunci PRIVAT age "Admin" | pengelola rahasia Administrator + cetakan di tempat terpisah | Alfina | masih ada kunci CEO |
| Kunci akun layanan Google (`drive-sa.json`) | server produksi `/etc/trilogika-offsite/` (izin 600) | — | buat kunci baru di Google Cloud, cabut yang lama |
| Kunci PUBLIK age (`age1…`) | server produksi `/etc/trilogika-offsite/penerima-age.txt` | — | bukan rahasia; salin dari kunci privat |
| **Passphrase backup HRIS** (`/etc/trilogika-hris/…`) | **wajib** juga di pengelola rahasia CEO & Admin | CEO · Alfina | salinan HRIS di Drive **tidak dapat dipulihkan** |
| **`DATA_ENCRYPTION_KEY` FMS** (`.env` produksi) | **wajib** juga di pengelola rahasia CEO & Admin | CEO · Alfina | setelah pemulihan, 2FA semua pengguna harus direset |

> Kedua kunci privat **jangan pernah** disimpan di server produksi, di Google Drive yang sama, di repository, atau dikirim lewat chat/email.
> Kehilangan **kedua** kunci privat = semua salinan di Drive tidak dapat dibuka selamanya.

---

## 1. Buat dua pasang kunci age (CEO dan Alfina, masing-masing di laptop sendiri)

Pasang `age`: Windows `winget install FiloSottile.age` · macOS `brew install age` · Ubuntu `sudo apt install age`. Lalu:

```bash
age-keygen -pq=false -o kunci-backup-ceo.txt          # Alfina: kunci-backup-admin.txt
```

`-pq=false` **wajib** untuk age 1.4 ke atas: bawaannya membuat kunci pasca-kuantum (`age1pq1…`, ±1.959 karakter) yang **ditolak** age 1.1.1 di server
Ubuntu 24.04. Kunci yang benar tepat 62 karakter dan tidak diawali `age1pq1`. (Pada age 1.2 ke bawah opsi ini tidak ada; hilangkan.)

Berkas itu berisi tiga baris: tanggal, `# public key: age1…`, dan `AGE-SECRET-KEY-1…`.
1. Simpan **seluruh isi berkas** di pengelola rahasia (catatan aman "Kunci backup server — age") dan cetak sekali untuk brankas.
2. Kirim ke Alfina **hanya baris `age1…`** (kunci publik — boleh lewat chat).
3. Hapus berkas dari laptop setelah tersimpan (`del`/`rm`), kosongkan Recycle Bin.

> **Pemasangan 31 Des 2026, pilihan CEO:** penerima hanya **satu kunci (CEO)**, tanpa kunci Alfina. Akibatnya: kunci itu satu-satunya pembuka salinan,
> sehingga wajib tersimpan di minimal dua tempat terpisah (pengelola password + cetakan tersegel di brankas); uji pemulihan bulanan (§9) dijalankan
> bersama CEO. Kunci kedua dapat ditambahkan kapan saja di `penerima-age.txt`, tetapi hanya berlaku untuk arsip yang dikirim sesudahnya.

## 2. Siapkan Google Drive (CEO / pengelola Google Workspace kantor)

**Syarat:** akun Google **Workspace** kantor (Shared Drive tidak ada di Gmail pribadi — lihat catatan di akhir langkah ini).

1. **Shared Drive:** Google Drive → *Drive bersama* → *Baru* → nama **`Backup Server (otomatis)`**. Anggota: CEO dan Alfina sebagai *Pengelola*.
   Salin **ID Shared Drive** dari alamat peramban (`https://drive.google.com/drive/folders/<ID>`).
2. **Akun layanan:** https://console.cloud.google.com → buat project `backup-server-trilogika` → *APIs & Services* → aktifkan **Google Drive API** →
   *IAM & Admin → Service Accounts* → *Create* (nama `backup-fms-hris`) → tanpa peran project → buka akun itu → *Keys* → *Add key* → *JSON*.
   Berkas JSON terunduh = **kunci akses**; kirim langsung ke server lewat `scp` (langkah 3), lalu hapus dari laptop.
3. Tambahkan **alamat email akun layanan** (`backup-fms-hris@…iam.gserviceaccount.com`) sebagai anggota Shared Drive dengan peran
   **Pengelola konten** (*Content manager*). Jangan tambahkan ke folder/drive lain.
   **Peran ini sengaja bukan *Pengelola*:** menurut tabel peran Shared Drive Google, *Pengelola konten* dapat menambah/mengubah dan memindahkan
   berkas ke Sampah, sedangkan **menghapus permanen** dari Sampah dan mengubah keanggotaan hanya untuk *Pengelola*. Jadi bila kunci akun layanan
   bocor, berkas yang "dihapus" penyerang masih dapat dipulihkan dari Sampah oleh CEO/Alfina (Sampah Shared Drive dikosongkan otomatis setelah
   30 hari — CEO/Alfina memeriksa Sampah bila ada keanehan). Perilaku ini **dibuktikan** saat pemasangan (langkah 4, uji hapus permanen).
   **Pemasangan 30–31 Des 2026 (CEO):** dibuat Drive bersama **tersendiri** untuk FMS dan HRIS, karena Drive bersama yang sudah ada memuat backup mesin lain
   (keanggotaan berlaku untuk seluruh isi drive). Pembuatan kunci JSON ditolak kebijakan `iam.disableServiceAccountKeyCreation`; dibuka lewat pengecualian
   sementara di project backup saja (*Override parent's policy*, Enforcement Off), lalu dikembalikan ke *Inherit parent's policy* dan peran
   Organization Policy Administrator dicabut. Ulangi cara yang sama bila kunci perlu diganti (§11).
4. Kapasitas: ±10 MB (FMS) + ±160 MB (HRIS) per hari × 30 hari ≈ **5 GB** dari kuota Workspace.

*Tanpa Workspace (Gmail biasa):* buat akun Google khusus `backup.server.trilogika@gmail.com` (password & 2FA di pengelola rahasia CEO), folder
`Backup Server`, dan otorisasi rclone lewat `rclone authorize "drive"` di laptop. Kurang ideal (akun itu memiliki seluruh Drive-nya sendiri);
hubungi developer untuk variasi konfigurasinya.

## 3. Pasang alat di server produksi (Alfina)

Semua langkah ini **tidak menyentuh aplikasi FMS atau HRIS** (tidak ada `docker compose`, tidak mengubah `/opt/trilogika-invoice` atau `/opt/trilogika-hris`).

```bash
sudo apt-get update && sudo apt-get install -y rclone age
rclone version | head -1; age --version         # rclone v1.60+ ; age v1.1+
sudo install -d -m 700 /etc/trilogika-offsite /var/lib/trilogika-offsite
# dari laptop (bukan di server): kirim kunci akun layanan
#   scp backup-fms-hris-xxxx.json root@<IP-produksi>:/etc/trilogika-offsite/drive-sa.json
sudo chmod 600 /etc/trilogika-offsite/drive-sa.json
```

Ambil skrip dari commit yang **sudah diaudit** ke folder terpisah (checkout aplikasi produksi tidak diubah):

```bash
sudo mkdir -p /opt/trilogika-offsite && cd /opt/trilogika-invoice && sudo git fetch origin
sudo sh -c 'git -C /opt/trilogika-invoice archive <SHA_DIAUDIT> scripts/offsite | tar -x -C /opt/trilogika-offsite'
ls /opt/trilogika-offsite/scripts/offsite        # salin-backup-ke-drive.sh, pulihkan-dari-drive.sh, offsite.env.example
```

## 4. Konfigurasi rclone (Alfina)

```bash
sudo tee /etc/trilogika-offsite/rclone.conf >/dev/null <<'EOF'
[drive-backup]
type = drive
scope = drive
service_account_file = /etc/trilogika-offsite/drive-sa.json
team_drive = ISI_ID_SHARED_DRIVE
EOF
sudo nano /etc/trilogika-offsite/rclone.conf       # ganti ISI_ID_SHARED_DRIVE dengan ID dari langkah 2.1
sudo chmod 600 /etc/trilogika-offsite/rclone.conf
sudo rclone --config /etc/trilogika-offsite/rclone.conf mkdir drive-backup:backup-server
sudo rclone --config /etc/trilogika-offsite/rclone.conf lsd drive-backup:      # harus tampil: backup-server
```

Galat `403`/`notFound` = akun layanan belum menjadi anggota Shared Drive atau ID salah (langkah 2.3).

**Uji: akun layanan TIDAK dapat menghapus permanen** (wajib sekali saat pemasangan; catat hasilnya):
```bash
C="sudo rclone --config /etc/trilogika-offsite/rclone.conf"
echo uji | $C rcat drive-backup:backup-server/uji-hapus.txt
$C deletefile --drive-use-trash=false drive-backup:backup-server/uji-hapus.txt && echo "✘ BISA hapus permanen — peran terlalu tinggi, turunkan ke Pengelola konten" || echo "✔ hapus permanen ditolak"
$C deletefile drive-backup:backup-server/uji-hapus.txt      # pindah ke Sampah (boleh)
```
Bila hasilnya ✘, perbaiki peran (langkah 2.3) sebelum melanjutkan.

## 5. Konfigurasi skrip & kunci publik (Alfina)

```bash
sudo cp /opt/trilogika-offsite/scripts/offsite/offsite.env.example /etc/trilogika-offsite/offsite.env
sudo chmod 600 /etc/trilogika-offsite/offsite.env
sudo nano /etc/trilogika-offsite/offsite.env        # periksa folder SUMBER: FMS /opt/trilogika-invoice/backups, HRIS /var/backups/trilogika-hris
printf '%s\n' 'age1…KUNCI-PUBLIK-CEO…' 'age1…KUNCI-PUBLIK-ADMIN…' | sudo tee /etc/trilogika-offsite/penerima-age.txt
```

Hanya baris `age1…`. Skrip **menolak berjalan** bila berkas ini memuat kunci privat (`AGE-SECRET-KEY`).

## 6. Jalankan pertama kali

```bash
S=/opt/trilogika-offsite/scripts/offsite/salin-backup-ke-drive.sh
sudo $S --coba          # rencana saja: arsip mana yang akan dienkripsi & dikirim; tidak mengirim/menghapus apa pun
sudo $S                 # kirim sungguhan (pertama kali: semua arsip ≤ 30 hari, ±beberapa menit)
cat /var/lib/trilogika-offsite/status                # SUKSES <tanggal>
```

Buka Shared Drive di peramban: `backup-server/fms/` dan `backup-server/hris/` berisi `….dump.age` + `….sha256` bertanggal sesuai backup asli.

## 7. Jadwalkan (setiap 6 jam)

Backup FMS berjalan tiap 24 jam sejak kontainernya terakhir dinyalakan (jamnya bisa bergeser); HRIS pukul 01.30. Skrip dijalankan 4× sehari
dan hanya mengirim arsip yang belum ada, jadi murah:

```bash
sudo tee /etc/cron.d/trilogika-offsite >/dev/null <<'EOF'
15 */6 * * * root /opt/trilogika-offsite/scripts/offsite/salin-backup-ke-drive.sh >> /var/log/trilogika-offsite.log 2>&1
5 8 * * *    root /opt/trilogika-offsite/scripts/offsite/cek-status.sh >> /var/log/trilogika-offsite.log 2>&1
EOF
printf '/var/log/trilogika-offsite.log {\n  weekly\n  rotate 8\n  compress\n  missingok\n  notifempty\n}\n' | sudo tee /etc/logrotate.d/trilogika-offsite
```

## 8. Cek rutin (Alfina: setiap hari kerja, 1 menit)

```bash
sudo /opt/trilogika-offsite/scripts/offsite/cek-status.sh   # "✔ SUKSES — … (N jam lalu)"; "✘ GAGAL — …" = tindak lanjuti
sudo tail -20 /var/log/trilogika-offsite.log               # rincian putaran terakhir
```

`cek-status.sh` menyatakan **GAGAL** juga bila status **tidak diperbarui > 26 jam** (skrip salin tidak berjalan sama sekali: cron mati, server
mati, konfigurasi rusak). Bila skrip salin berhenti di tengah, `trap` menulis `GAGAL … skrip berhenti di tengah` — status tidak pernah tertinggal
"SUKSES" lama.

### 8a. Nyalakan pemberitahuan (disarankan; bawaan nonaktif)

Pemberitahuan dikirim saat putaran salin **GAGAL** atau `cek-status.sh` (pukul 08.05) menemukan status **GAGAL/basi**. Isi salah satu di
`/etc/trilogika-offsite/offsite.env` (`sudo nano …`):

- **Email** — pasang pengirim SMTP ringan lalu isi alamat penerima:
  ```bash
  sudo apt-get install -y msmtp-mta
  sudo tee /etc/msmtprc >/dev/null <<'EOF'
  account default
  host smtp.gmail.com
  port 587
  tls on
  auth on
  user notifikasi.server@trilogikaedutama.id
  passwordeval cat /etc/trilogika-offsite/smtp-sandi
  from notifikasi.server@trilogikaedutama.id
  EOF
  sudo chmod 600 /etc/msmtprc
  # sandi aplikasi akun pengirim (Google: Akun → Keamanan → Sandi aplikasi) — tempel ke berkas berizin 600, bukan ke chat:
  sudo nano /etc/trilogika-offsite/smtp-sandi && sudo chmod 600 /etc/trilogika-offsite/smtp-sandi
  ```
  lalu di `offsite.env`: `NOTIFIKASI_EMAIL="alfina@trilogikaedutama.id, ceo@trilogikaedutama.id"`.
- **Webhook** (mis. ruang Google Chat kantor: *Apps & integrations → Webhooks*): `NOTIFIKASI_WEBHOOK="https://chat.googleapis.com/…"`. URL webhook = rahasia.

Uji: `sudo touch -d '30 hours ago' /var/lib/trilogika-offsite/status && sudo /opt/trilogika-offsite/scripts/offsite/cek-status.sh` → pesan
"GAGAL / basi" harus diterima; lalu jalankan skrip salin sekali agar status kembali SUKSES.

### 8b. Daftar hash di luar Drive (disarankan, bulanan)

Setiap berkas `.age` yang terkirim dicatat SHA-256-nya di server: `/var/lib/trilogika-offsite/hash-terkirim.txt`. Daftar ini **tidak** berada di
Drive, sehingga pihak yang menguasai akun Drive tidak dapat sekaligus memalsukannya. Saat uji pemulihan bulanan (langkah 9) Alfina menyalin berkas
itu ke staging dan ke pengelola rahasia/brankas digital CEO (bukan Drive yang sama). Pemulihan dengan daftar ini menolak arsip yang diganti di
Drive. Penguatan berikutnya (belum dipasang): tanda tangan digital (mis. `minisign`) atas setiap arsip dengan kunci yang hanya ada di server.

Mingguan (CEO, dari peramban): Shared Drive → `backup-server/fms` dan `/hris` → berkas terbaru bertanggal **kemarin/hari ini**.
Tanpa langkah 8a tidak ada peringatan otomatis — status harus dibaca. Bila `GAGAL`, baris di bawahnya menyebut penyebab:

| Pesan | Arti / tindakan |
|---|---|
| `backup lokal terbaru … berumur N jam` | **Backup harian** FMS/HRIS berhenti — lebih gawat daripada salinan. FMS: `docker logs --tail 20 trilogika-invoice-backup-1`; jangan mengubah apa pun, laporkan ke developer/CEO hari itu. |
| `tidak dapat membuka/membuat folder tujuan` / `pengiriman … gagal` | Internet/Drive/akun layanan. Coba `sudo rclone --config /etc/trilogika-offsite/rclone.conf lsd drive-backup:`. Kunci akun layanan dicabut/kedaluwarsa → langkah 2.2. |
| `memuat KUNCI PRIVAT` | Ada kunci privat di server — hapus segera baris `AGE-SECRET-KEY` dari `penerima-age.txt`; anggap kunci itu bocor: buat pasangan baru (langkah 1). |
| `alat 'age'/'rclone' tidak terpasang` | Langkah 3. |
| `skrip berhenti di tengah (kode …, sekitar baris …)` | Galat tak terduga; baca log di sekitar waktu itu, jalankan ulang manual. Berulang → kirim log ke developer. |
| `Status basi: tidak diperbarui selama N jam` | Skrip salin tidak berjalan: `ls /etc/cron.d/trilogika-offsite`, `systemctl status cron`, jalankan manual (langkah 6). |

## 9. UJI PEMULIHAN bulanan (Alfina; minggu pertama setiap bulan, ±30 menit) — di server STAGING, bukan produksi

Membuktikan salinan di Drive benar-benar dapat dibuka dan berisi buku yang utuh.

1. Dari peramban, unduh dari Shared Drive `backup-server/fms/` arsip **terbaru**: `trilogika_….dump.age` **dan** `trilogika_….dump.sha256`.
   Salin keduanya ke server staging: `scp trilogika_* <pengguna>@<IP-staging>:/srv/uji-pulih/`.
2. Di server staging, buka arsip dengan kunci privat Admin (ditempel sementara ke memori, bukan disk):
   ```bash
   cd /srv/uji-pulih && nano /dev/shm/kunci.txt                     # tempel isi kunci privat Admin, simpan
   A=$(ls trilogika_*.dump.age | head -1); A=${A%.age}
   age -d -i /dev/shm/kunci.txt -o "$A" "$A.age" && shred -u /dev/shm/kunci.txt
   [ "$(sha256sum "$A" | cut -d' ' -f1)" = "$(cut -d' ' -f1 "$A.sha256")" ] && echo "✔ SHA-256 cocok" || echo "✘ TIDAK cocok"
   ```
3. Pulihkan ke database staging dan periksa buku (runbook staging, [RUNBOOK-STAGING-UAT.md](RUNBOOK-STAGING-UAT.md) langkah 9–10):
   ```bash
   cd /opt/fms-staging && ALAT=/opt/fms-alat-staging/scripts/staging
   bash $ALAT/pulihkan-backup-produksi.sh /srv/uji-pulih/$A
   bash $ALAT/verifikasi-penyamaran.sh            # LULUS = salinan utuh, reconcile bersih, data pribadi disamarkan
   rm -f /srv/uji-pulih/*                          # arsip berisi data pribadi asli
   ```
   (Bila UAT sedang berjalan di staging, jalankan uji ini sesudah sesi UAT hari itu — database staging diganti; ulangi pembuatan akun tim.)
4. HRIS: cukup langkah 2 untuk satu arsip `hris_….dump.enc.age` (hasilnya `….dump.enc`, masih terenkripsi passphrase HRIS); pemulihan
   database HRIS mengikuti prosedur HRIS dan membutuhkan passphrase HRIS dari pengelola rahasia.
5. Catat di tabel bawah. **Gagal = laporkan ke CEO hari itu** (salinan luar server tidak dapat diandalkan sampai diperbaiki).

Langkah 2 + pemeriksaan daftar hash (8b), bila staging diberi akses baca ke Shared Drive:
`bash scripts/offsite/pulihkan-dari-drive.sh ambil fms terbaru /srv/uji-pulih /dev/shm/kunci.txt /srv/uji-pulih/hash-terkirim.txt` — menolak arsip
yang SHA-256-nya tidak tercatat, nama arsip yang tidak ada, kunci salah, dan menghapus sisa berkas bila gagal. Tanpa akses rclone (unduh lewat
peramban), cocokkan manual: `sha256sum trilogika_….dump.age` harus ada di `hash-terkirim.txt`.

| Bulan | Arsip FMS (tanggal) | SHA-256 | `verifikasi-penyamaran` | Arsip HRIS dibuka | Oleh | Paraf |
|---|---|---|---|---|---|---|
| Jan 2027 | | | | | | |
| Feb 2027 | | | | | | |
| Mar 2027 | | | | | | |

## 10. HRIS — tindakan Administrator (di luar kode FMS)

Skrip ini hanya **membaca** folder backup HRIS dan menyalin arsipnya; sistem HRIS tidak diubah. Dua tindakan untuk admin HRIS:

1. **Jadwal backup HRIS kemungkinan ganda** (ditemukan 23 Des): log `/var/log/trilogika-hris-backup.log` menunjukkan dua proses mulai pada detik yang
   sama ke nama berkas yang sama. Periksa (hanya-baca):
   ```bash
   sudo crontab -l | grep -i hris
   cat /etc/cron.d/trilogika-hris-backup
   ```
   Bila keduanya menjalankan `hris-backup.sh`, **hapus salah satu** (cukup satu jadwal), lalu pastikan keesokan harinya log hanya berisi satu "mulai".
   Dua proses yang menulis berkas yang sama dapat menghasilkan backup rusak walau log "OK".
2. **Passphrase backup HRIS** (berkas yang dirujuk `BACKUP_PASSPHRASE_FILE` di `hris-backup.sh`) wajib tersimpan juga di pengelola rahasia CEO &
   Administrator. Tanpa itu, salinan HRIS di Drive tidak dapat dipulihkan.

## 11. Mengganti kunci / akses

| Kejadian | Tindakan |
|---|---|
| Laptop/pengelola rahasia pemegang kunci bocor | Langkah 1 untuk pasangan baru → ganti baris di `penerima-age.txt`. Salinan lama tetap terbuka oleh kunci lama: hapus arsip lama di Drive setelah 30 hari arsip baru terkumpul. |
| Alfina/CEO berganti | Pemegang baru membuat kunci (langkah 1); ganti baris publiknya; kunci lama dimusnahkan. |
| Kunci akun layanan bocor | Google Cloud → Service Accounts → *Keys* → hapus kunci itu → buat kunci baru → ganti `drive-sa.json`. |

## 12. Hasil uji developer (23 Des 2026, container; Drive tiruan = remote rclone `local`)

| Uji | Hasil |
|---|---|
| `--coba` | rencana tercetak, Drive tetap kosong |
| Kirim pertama | arsip ≤ 30 hari terenkripsi + `.sha256` terkirim, waktu berkas = waktu arsip asli; arsip 40 hari tidak dikirim; arsip < 5 menit ditunda; `rclone check` 0 perbedaan |
| Jalankan ulang | "tidak ada arsip baru" (idempoten) |
| Retensi | arsip 40 hari di Drive terhapus; arsip lokal tidak disentuh |
| Backup lokal basi (30 jam) | `GAGAL … berumur 30 jam`, kode keluar 1, status GAGAL |
| Kunci privat di server | ditolak (kode keluar 2) |
| Dua proses bersamaan | proses kedua "dilewati" (`flock`) |
| Pemulihan | dekripsi dengan kunci CEO **dan** kunci Admin; SHA-256 cocok; `cmp` identik dengan arsip asli; `pg_restore` ke database baru → `db:reconcile` bersih (136 invoice, 167 pembayaran) |
| Kontrol negatif | kunci yang bukan penerima → dekripsi ditolak; 1 byte arsip di Drive diubah → dekripsi ditolak |
| `shellcheck -S warning` | bersih |

**Belum diuji:** koneksi ke Google Drive sungguhan (akun layanan + Shared Drive) — diuji Alfina di langkah 4 & 6. rclone di container = 1.60.1
(sama dengan paket Ubuntu 24.04).
