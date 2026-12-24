# Deployment, Backup & Pemulihan

Dua jalur resmi: **A. Server Linux (Node + systemd + Nginx)** atau **B. Docker Compose**. Keduanya membutuhkan **PostgreSQL ≥ 14**,
**HTTPS** (wajib; cookie sesi menjadi `Secure` + HSTS aktif otomatis saat `APP_URL` berawalan `https://`), dan disk untuk backup.

> Menaikkan ke server nyata? Ikuti **[STAGING.md](STAGING.md)** (runbook langkah demi langkah) dan uji dengan **[UAT.md](UAT.md)**; dokumen ini adalah referensi teknisnya.
> Catatan kejujuran: `npm run build` + `next start`, mode *standalone* (isi image Docker, termasuk PDF/Excel/aset di dalamnya), pembuatan PDF, engine Prisma, skrip
> backup/restore/rekonsiliasi, dan `scripts/smoke.mjs` **telah dijalankan dan diverifikasi** di lingkungan pengembangan. `docker build`/`docker compose up` serta workflow CI
> **belum dieksekusi** di sana (tidak ada daemon Docker / runner GitHub) — jalankan sekali di staging sebelum dipakai produksi.

## 1. Variabel environment

| Variabel | Wajib | Keterangan |
|---|:--:|---|
| `DATABASE_URL` | ✔ | `postgresql://user:pass@host:5432/db?schema=public` |
| `APP_URL` | ✔ | URL publik, mis. `https://invoice.trilogikaedutama.id`. Menentukan cookie `Secure`/`__Host-` dan HSTS. |
| `APP_TIMEZONE` | | Default `Asia/Jakarta`. **Jangan diubah**: trigger buku akrual meng-hard-code `Asia/Jakarta` (bagian 7.1). |
| `TRUST_PROXY` | | `true` **hanya** bila di belakang reverse proxy tepercaya yang menimpa `X-Forwarded-For/Host`. Default `false`. |
| `LOGIN_MAX_ATTEMPTS` `LOGIN_WINDOW_MINUTES` `LOGIN_LOCKOUT_MINUTES` | | Default 5 / 15 / 15 |
| `SESSION_IDLE_HOURS` `SESSION_ABSOLUTE_DAYS` | | Default 8 / 7 |
| `MAX_UPLOAD_MB` | | Default 3 |
| `ADMIN_EMAIL` `ADMIN_NAME` `ADMIN_PASSWORD` | seed | Administrator pertama (`npm run db:seed`). Password ≥ 12 karakter; **tidak ada default**. Hapus dari environment setelah seed. |
| `DATA_ENCRYPTION_KEY` | untuk 2FA | Mengenkripsi rahasia TOTP di database: `openssl rand -hex 32` (≥ 32 karakter). **Jangan diganti** setelah ada pengguna ber-2FA (rahasia lama tak terbaca → semua harus direset); simpan di pengelola rahasia, terpisah dari backup database. Kosong = 2FA tidak dapat diaktifkan. |
| `MFA_REQUIRED_ROLES` | | Peran yang **wajib** 2FA, mis. `ADMIN,FINANCE` (rekomendasi produksi). Pengguna peran itu dipaksa mengaktifkan 2FA saat masuk dan tidak dapat mematikannya. Mengisi ini tanpa `DATA_ENCRYPTION_KEY` membuat aplikasi menolak start (mencegah terkunci). |
| `INTEGRATION_MASTER_KEY` | opsional | Aktifkan integrasi website/Portal: `openssl rand -hex 32` (≥ 32 karakter). **Jangan diganti** setelah kredensial dibuat; simpan di pengelola rahasia, terpisah dari backup database. Lihat `docs/INTEGRATION.md`. |
| `VAPID_PUBLIC_KEY` `VAPID_PRIVATE_KEY` `VAPID_SUBJECT` | opsional | Aktifkan **notifikasi desktop** (Web Push). Buat pasangan kunci sekali dengan `npm run push:keys` (private key = rahasia). Kosong = fitur nonaktif total. Syarat: HTTPS, dan server dapat membuka koneksi **keluar** HTTPS ke layanan push peramban (`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com`). Mengganti pasangan kunci ⇒ semua perangkat terdaftar harus mengaktifkan ulang. |
| `PUSH_ALLOWED_HOSTS` `PUSH_DIGEST_HOUR` | | Host layanan push tambahan (koma) — bawaan hanya layanan resmi; jam mulai ringkasan jatuh tempo harian (default 8, zona `APP_TIMEZONE`, hari kerja). |
| `TEST_DATABASE_URL` | test | Database **terpisah** untuk test/E2E (isinya dikosongkan test). Jangan arahkan ke produksi. |

Simpan secret di environment/secret manager (mis. `/etc/trilogika/invoice.env` dengan mode `640`), **jangan** di repository.

## 2. Jalur A — Server Linux

```bash
# 1) Prasyarat (Ubuntu 22.04/24.04). Node.js 22: https://nodejs.org (atau NodeSource/nvm)
sudo apt install -y postgresql nginx

# 2) Database
sudo -u postgres psql
#   CREATE ROLE trilogika LOGIN PASSWORD 'GANTI_DENGAN_PASSWORD_KUAT';
#   CREATE DATABASE trilogika_invoice OWNER trilogika;

# 3) Aplikasi
sudo useradd -r -m -d /opt/trilogika-invoice trilogika
sudo -u trilogika git clone <URL-repo> /opt/trilogika-invoice
cd /opt/trilogika-invoice
sudo install -d -m 750 -o root -g trilogika /etc/trilogika
sudoedit /etc/trilogika/invoice.env      # isi variabel pada bagian 1
sudo -u trilogika npm ci
set -a; . /etc/trilogika/invoice.env; set +a
sudo -E -u trilogika npm run build
sudo -E -u trilogika npm run db:migrate  # prisma migrate deploy
sudo -E -u trilogika npm run db:seed     # satu kali (butuh ADMIN_EMAIL & ADMIN_PASSWORD di environment)
```

**systemd** (`/etc/systemd/system/trilogika-invoice.service`):

```ini
[Unit]
Description=Trilogika Financial Management System
After=network.target postgresql.service

[Service]
User=trilogika
WorkingDirectory=/opt/trilogika-invoice
EnvironmentFile=/etc/trilogika/invoice.env
ExecStart=/opt/trilogika-invoice/node_modules/.bin/next start -H 127.0.0.1 -p 3000
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

**Nginx + TLS** (certbot): proxy harus **menimpa** header klien (bukan menambahkan), lalu set `TRUST_PROXY=true`.

```nginx
server {
  listen 443 ssl http2;
  server_name invoice.trilogikaedutama.id;
  # ssl_certificate ... (diisi certbot)
  client_max_body_size 4m;                       # unggahan maks 3 MB + overhead multipart
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;   # menimpa; jangan pakai $proxy_add_x_forwarded_for
    proxy_read_timeout 60s;
  }
}
server { listen 80; server_name invoice.trilogikaedutama.id; return 301 https://$host$request_uri; }
```

## 3. Jalur B — Docker Compose

```bash
cp .env.staging.example .env && chmod 600 .env     # isi APP_URL, ADMIN_EMAIL, dst.
bash scripts/gen-secrets.sh                        # nilai acak untuk POSTGRES_PASSWORD, DATA_ENCRYPTION_KEY, ADMIN_PASSWORD
docker compose up -d --build                       # db -> migrate+seed (idempoten) -> app (127.0.0.1:3000) + backup harian ke ./backups
SMOKE_URL=https://domain-anda node scripts/smoke.mjs
# opsional: SMOKE_EMAIL/SMOKE_PASSWORD (cek sesi + laporan akrual), SMOKE_SLOW_MS=10000 (ambang PERINGATAN waktu respons laporan akrual)
```

Pasang reverse proxy HTTPS di depan `127.0.0.1:3000`: contoh siap pakai `deploy/Caddyfile` (sertifikat otomatis) atau `deploy/nginx.conf` (+ certbot).
Rekonsiliasi dari image alat: `docker compose run --rm migrate npm run db:reconcile`. Hapus `ADMIN_PASSWORD` dari `.env` setelah akun dibuat. Layanan `backup` menyimpan dump
ke `./backups` — **salin keluar server** (lihat STAGING.md §7). Database sengaja tidak memiliki `ports` (tidak dapat dijangkau dari luar compose).

## 4. Checklist hari pertama (setelah login Administrator)

1. Ganti password sementara (dipaksa saat login pertama).
2. **Pengaturan → Perusahaan & dokumen**: periksa identitas, NPWP, penandatangan; unggah logo/cap/tanda tangan; pilih format Rupiah.
3. **Pengaturan → Rekening bank**: verifikasi rekening.
4. **Pengaturan → Pajak**: tambahkan konfigurasi pajak **sesuai ketentuan lembaga** (kosong = semua bebas pajak).
5. **Pengaturan → Penomoran invoice**: konfirmasi nomor berikutnya (**periksa dulu apakah 00434/00435 sudah terpakai**).
6. **Produk & Layanan**: lengkapi katalog. **Pelanggan**: tambahkan pelanggan aktif.
6b. **Pengaturan → Keuangan**: tinjau **bagan akun usulan** bersama akuntan; tambahkan **akun kas & bank beserta saldo awal dan tanggalnya** (sebelum pembayaran invoice pertama dicatat agar masuk saldo). Pembayaran sebelum akun ada ditandai "belum dialokasikan" (dibukukan ke akun penampung 1-1450). Setelah itu, di **Jurnal**, input **jurnal saldo awal** untuk aset tetap/utang/modal (bertanggal tepat pada tanggal mulai pembukuan = saldo awal akun kas tertua) dan — setelah laporan bulanan final — gunakan **Tutup buku**. Pastikan bagan akun sudah diterapkan (`npm run db:seed` idempoten) sebelum membuka Laporan Keuangan.
7. **Pengaturan → Pengguna**: buat akun **Finance Manager** (penyetuju) & **Staf Administrasi Keuangan** (penginput) — password sementara, wajib diganti. Periksa **Pengaturan → Perusahaan & dokumen → Jabatan penandatangan = "Finance Manager"** dan unggah tanda tangan & cap (hanya tercetak pada invoice yang sudah disetujui).
8. Uji alur penuh: login Staff → buat & **ajukan** invoice uji → login Finance Manager → **setujui & terbitkan** → unduh PDF (landscape) → bandingkan dengan dokumen Word → batalkan (alasan: uji) bila tidak dipakai. Pastikan PDF sebelum disetujui berwatermark DRAFT.
9. Jadwalkan backup & rekonsiliasi (bagian 5) dan **lakukan satu kali latihan pemulihan**. Bila integrasi web utama akan dipakai, jadwalkan juga **retensi data pribadi integrasi (bagian 5b; wajib sebelum go-live integrasi)**.

## 5. Backup & pemulihan

Backup memakai `pg_dump` format custom (terkompresi), diverifikasi dapat dibaca, diberi checksum, dengan retensi default 30 hari (`BACKUP_KEEP_DAYS`).

```bash
# Sekali jalan
BACKUP_DIR=/var/backups/trilogika npm run db:backup

# Jadwal (crontab -e): backup harian 01:30, rekonsiliasi integritas harian 02:00
30 1 * * *  cd /opt/trilogika-invoice && set -a && . /etc/trilogika/invoice.env && set +a && BACKUP_DIR=/var/backups/trilogika npm run -s db:backup    >> /var/log/trilogika-backup.log 2>&1
0  2 * * *  cd /opt/trilogika-invoice && set -a && . /etc/trilogika/invoice.env && set +a && npm run -s db:reconcile                                       >> /var/log/trilogika-reconcile.log 2>&1
```

- **Salin arsip ke luar server** (object storage terenkripsi / disk terpisah). Backup memuat data pelanggan, rekening, dan bukti bayar → perlakukan sebagai data
  sensitif (skrip memakai `umask 077`; enkripsi saat disimpan/dikirim adalah tanggung jawab infrastruktur).
- `db:reconcile` keluar dengan kode ≠ 0 bila ada ketidakcocokan (cache pembayaran vs ledger, identitas total, nomor, pembalikan, **integritas kas**: tanggal entri vs saldo awal, pembalikan entri/transfer, arah entri, akun default; **buku besar**: jurnal manual seimbang & ≥ 2 baris, pembalikan persis berlawanan, tanggal ≥ mulai pembukuan, tidak menyentuh akun kas/cadangan, akun sistem 3-2100/4-1100/1-1450 ada; **pajak**: PPN per pembayaran ≤ PPN invoice, PPh dipotong ≤ nilai sebelum PPN, pembalikan = cermin; **rekonsiliasi bank**: mutasi = selisih saldo, pencocokan sesuai transaksi buku, saldo menyambung; **tutup buku**: periode berurutan tanpa celah, kunci buku = akhir periode tertutup terakhir, total aset pada foto = hitung ulang SQL — alarm bila ada yang mengubah angka periode tertutup); mencetak saldo kas/bank hasil hitung ulang SQL dan **peringatan** (saldo negatif, akun nonaktif bersaldo, pengeluaran menunggu > 14 hari) tanpa menggagalkan — pasang notifikasi pada kegagalan.
- **Latihan pemulihan (disarankan tiap kuartal)** — ke database baru, tanpa menyentuh produksi:

```bash
createdb trilogika_restore_check
TARGET_URL=postgresql://USER:PASS@HOST:5432/trilogika_restore_check \
  npm run db:restore -- /var/backups/trilogika/trilogika_YYYYmmdd_HHMMSS.dump
DATABASE_URL=postgresql://USER:PASS@HOST:5432/trilogika_restore_check npm run db:reconcile
```

- **Pemulihan sebenarnya** (bencana): hentikan aplikasi → pastikan ada backup terbaru dari kondisi saat ini → jalankan
  `CONFIRM_RESTORE=yes TARGET_URL=... npm run db:restore -- <arsip>` → `db:reconcile` → nyalakan aplikasi. Skrip menolak menimpa database berisi data tanpa
  `CONFIRM_RESTORE=yes`, memeriksa checksum, dan memulihkan dalam satu transaksi. Trigger & constraint integritas ikut terpulihkan.
- **Latihan yang sudah dijalankan** di lingkungan pengembangan: backup → restore ke database baru → jumlah baris identik (invoice, item, pembayaran, audit, pengguna, pelanggan),
  rekonsiliasi bersih, 4 trigger inti utuh; manipulasi data yang disengaja terdeteksi `db:reconcile` (exit 1).

### 5b. Retensi data pribadi integrasi (harian; WAJIB berjalan sebelum go-live integrasi web utama — keputusan CEO #120, paket R7-E7)

Hanya bila integrasi web utama dipakai (`INTEGRATION_MASTER_KEY` terpasang). Pekerja `db:integration-retention` dijalankan **sekali sehari oleh cron** (tidak bergantung lalu lintas) dan hanya menyentuh dua tabel integrasi — tidak pernah buku, jurnal, pembayaran, invoice, atau pelanggan, dan tanpa perubahan skema:

1. `integration_events.requestBody` — **nama, email, telepon, instansi** peserta diganti `[dikaburkan]` pada baris pengecualian yang **sudah ditutup** (Diproses/Ditandai selesai) **lebih dari 90 hari**; ID pesanan, tanggal bayar, nominal, dan program tetap. Baris **Menunggu penanganan** tidak pernah disentuh, seberapa pun tuanya.
2. `api_idempotency.responseBody` — jawaban tersimpan yang memuat nama dan email pelanggan **dikosongkan setelah 7 hari**. Barisnya tetap ada (kunci yang sama dengan isi berbeda tetap ditolak).

Idempoten (menjalankannya dua kali = 0 baris pada kali kedua), dikerjakan per batch (500 baris) agar tidak mengunci lama, dan setiap run mencatat **satu baris Audit Log** `integration.retention.run` (pelaku `cli:integration-retention`; jumlah baris dan batas waktu). Jam 02:30 dipilih agar tidak bertabrakan dengan backup 01:30 dan rekonsiliasi 02:00.

```bash
# Sekali coba sebelum dijadwalkan: HANYA melaporkan berapa baris yang akan berubah (tanpa menulis apa pun, tanpa baris audit)
npm run -s db:integration-retention -- --dry-run

# Jadwal (crontab -e): retensi integrasi harian 02:30 (sesudah backup 01:30 dan rekonsiliasi 02:00)
30 2 * * *  cd /opt/trilogika-invoice && set -a && . /etc/trilogika/invoice.env && set +a && npm run -s db:integration-retention >> /var/log/trilogika-integration-retention.log 2>&1
# Server dengan docker compose: dari host, lewat image alat
30 2 * * *  cd /opt/trilogika-invoice && docker compose run --rm migrate npm run -s db:integration-retention >> /var/log/trilogika-integration-retention.log 2>&1
```

- **Memeriksa log:** `tail -n 5 /var/log/trilogika-integration-retention.log` — tiap run satu baris, mis. `[2027-02-02T19:30:01.234Z] retensi integrasi: dikaburkan 0 pengecualian (ditutup sebelum …, > 90 hari), dikosongkan 12 jawaban idempotensi (dibuat sebelum …, > 7 hari); batch 1; audit #482.` Keluaran hanya angka dan batas waktu, tidak pernah data peserta. Kode keluar ≠ 0 = gagal (galat dicetak; batch yang sudah selesai tetap berlaku dan run berikutnya melanjutkan) — **pasang notifikasi pada kegagalan**, sama seperti `db:reconcile`.
- **Pemeriksaan kesehatan (murah):** `npm run -s db:integration-retention -- --status` mencetak kapan run terakhir (dari Audit Log) dan keluar **0 = OK**; **3 = belum pernah berjalan, run terakhir gagal, atau lebih tua dari 36 jam** (cron harian terlewat). Cocok dipasang sebagai pemeriksaan monitoring. Administrator tanpa akses server dapat melihatnya di **Audit Log** (isi **Aksi (awalan)** dengan `integration.retention`): harus ada satu baris per hari.
- **Kunci idempotensi yang jawabannya sudah dikosongkan** diperlakukan **kedaluwarsa** oleh API: web yang mengirim ulang pembayaran dengan kunci dan isi yang sama sesudah 7 hari dijawab `200` (pembayaran sudah tercatat; tidak ada yang ganda — kunci alami `externalId` tetap menjaga), bukan `500` dan bukan jawaban kosong. Isi berbeda dengan kunci yang sama tetap `422 IDEMPOTENCY_KEY_REUSED`. Tidak ada kode atau bidang baru di kabel.
- **Baris yang sudah dikaburkan tidak dapat diproses ulang** (hanya baris Menunggu penanganan yang dapat diproses ulang; layar Pengecualian menampilkan `[dikaburkan]` sebagai nama/email). Pengaburan **tidak dapat dibatalkan** dari aplikasi. Penolakan baru atas pembayaran yang sama membuka kembali barisnya dengan isi baru yang utuh; jam 90 hari mulai dari penutupan berikutnya.
- **Di luar cakupan #120:** `audit_logs`, catatan penyelesaian yang diketik Finance, tabel pelanggan/invoice (data buku), dan **backup** (arsip lama masih memuat data peserta sampai umurnya melewati `BACKUP_KEEP_DAYS`, bagian 5).
- **WAJIB sebelum go-live:** pekerja ini adalah syarat go-live integrasi (kontrak [INTEGRASI-WEB-UTAMA.md](INTEGRASI-WEB-UTAMA.md) §11 dan §8.13; [STAGING.md](STAGING.md) §7.y). Jangan mengisi **Tanggal go-live** kredensial sebelum `--status` menunjukkan OK di server produksi.

## 6. Upgrade & rollback

1. Backup (`db:backup`). 2. Pemeriksaan §6a (tambalan lokal produksi), lalu `git pull` → `npm ci` → `npm run build`. 3. `npm run db:migrate` (hanya menjalankan migrasi baru). 4. Restart service. 5. Cek `GET /api/health` dan `db:reconcile`. Rilis buku akrual Desember 2026: ikuti **bagian 7**.

### 6a. Tambalan lokal di server produksi & pemeriksaan sebelum deploy (U-6)

Per 23 Des 2026 server produksi (`/opt/trilogika-invoice`, Docker Compose) menjalankan `Dockerfile` yang **diubah di tempat** (klien PostgreSQL 16
dari PGDG, agar `pg_dump` cocok dengan `postgres:16`; `git status` = ` M Dockerfile`, `?? Dockerfile.before-pg16`). Tanpa tambalan itu layanan
`backup` gagal setiap hari tanpa tanda (kontainer tetap "Up"). Hotfix U-6 memasukkan isi yang sama ke repo.

**Dilarang di server produksi** tanpa menjalankan pemeriksaan di bawah lebih dulu: `git reset --hard`, `git stash`, `git checkout -- .`,
`git clean`, menghapus lalu meng-clone ulang folder aplikasi. Semua itu menghapus tambalan lokal (dan berkas lain yang belum di-commit) diam-diam.

**Sebelum setiap deploy** (Administrator; hanya-baca sampai butir 3):

```bash
cd /opt/trilogika-invoice && git fetch origin
git status --short                                  # catat di catatan rilis; yang diharapkan hanya " M Dockerfile" (+ "?? Dockerfile.before-pg16")
TARGET=<SHA atau tag yang akan di-deploy>
git diff --quiet HEAD "$TARGET" -- Dockerfile && echo "Dockerfile TIDAK berubah di target" || echo "Dockerfile BERUBAH di target"
```

1. **Dockerfile tidak berubah di target** (mis. `7a7d490` dan `main` sebelum hotfix U-6): `git checkout "$TARGET"` mempertahankan tambalan lokal. Lanjut deploy.
2. **Dockerfile berubah di target** (target sudah memuat hotfix U-6): `git checkout` akan **ditolak** ("Your local changes … would be overwritten")
   selama tambalan lokal ada — walau isinya sama. Bandingkan dulu:
   ```bash
   git show "$TARGET":Dockerfile | diff - Dockerfile && echo "SAMA PERSIS dengan tambalan lokal"
   ```
   - **SAMA PERSIS:** tambalan kini berasal dari repo, jadi aman dilepas: `git checkout -- Dockerfile && git checkout "$TARGET"`. Setelah deploy
     `git status --short` tidak lagi memuat ` M Dockerfile`; `Dockerfile.before-pg16` boleh dipindah ke arsip.
   - **BERBEDA:** **berhenti**, simpan keluaran `diff`, laporkan ke developer/sesi audit. Jangan memaksa checkout.
3. **Sesudah deploy:** `docker compose exec backup pg_dump --version` → `16.x`; keesokan harinya `docker compose logs --tail 5 backup` → `[backup] OK`.
   Tanpa keduanya, gerbang backup belum terpenuhi.

**Checksum arsip:** sejak hotfix U-6 berkas `.sha256` memuat nama berkas saja (jalur relatif), sehingga `cd backups && sha256sum -c <arsip>.sha256`
dapat dijalankan dari host. Berkas lama memuat `/backups/<arsip>` (jalur di dalam kontainer) — dari host bandingkan nilainya saja
(`sha256sum <arsip>` vs isi berkas `.sha256`); `npm run db:restore` menerima kedua format.

**Aturan migrasi:** jangan mengedit migrasi yang sudah diterapkan; setiap perubahan skema = migrasi baru (`npm run db:migrate:dev`). Rollback = pulihkan backup sebelum upgrade (migrasi bersifat maju).

## 7. Rilis buku akrual (Desember 2026)

Runbook rilis buku akrual (WP-01 … WP-10) beserta paket P0 hasil audit — [INSTRUKSI-P0-AUDIT-AKRUAL.md](INSTRUKSI-P0-AUDIT-AKRUAL.md) §3 P0-8 dan §5
(gerbang rilis K-10). Rancangan: [RENCANA-AKRUAL.md](RENCANA-AKRUAL.md); detail teknis: [ARCHITECTURE.md](ARCHITECTURE.md) §10m. Jalankan **lengkap di
staging dengan salinan data produksi** sebelum produksi; langkah teknis tetap mengikuti bagian 6 (upgrade).

### 7.1 Kapan aturan buku akrual berlaku

> Aturan buku akrual pada invoice (periode program wajib, pajak inklusif ditolak) berlaku untuk **invoice bertanggal ≥ 1 Januari 2027**, **segera setelah deploy** — termasuk invoice bertanggal Januari yang dibuat pada Desember. Aturan yang bergantung pada tanggal transaksi lain (jurnal kas ke 1-1300/2-1100, nota kredit otomatis dari refund, dst.) berlaku untuk transaksi bertanggal ≥ 1 Januari 2027.

- Migrasi `20261206000000_accrual_foundation` mengisi `company_settings.accrualStartDate = 2027-01-01` (hanya bila masih kosong). Sejak tanggal itu
  (= `S`) aturan buku akrual **berlaku tanpa langkah tambahan** untuk data **bertanggal** ≥ `S` — yang pada invoice berarti sejak hari deploy (invoice bertanggal ke depan), antara lain: periode pelaksanaan program **wajib** pada setiap baris invoice bertanggal ≥ `S`;
  jurnal manual kas ke **1-1300 Piutang Usaha / 2-1100 Utang Usaha** bertanggal ≥ `S` ditolak; pajak **INCLUSIVE** ("harga sudah termasuk PPN") ditolak
  untuk invoice ≥ `S` (P0-6, K-13 cabang A); refund ≥ `S` wajib bernota kredit; tutup buku bulan ≥ `S` memuat syarat WAJIB akrual (termasuk
  `accrual-diagnostics`). Data sebelum `S` dan buku kas tidak bergeser.
- **`APP_TIMEZONE` WAJIB `Asia/Jakarta`.** Trigger akrual meng-hard-code `AT TIME ZONE 'Asia/Jakarta'` (mis. tanggal batal invoice di
  `20261213000000_accrual_opening` dan `20261214000100_accrual_period_close_hardening`), sedangkan mesin memakai `APP_TIMEZONE` (audit B-17). Zona lain
  dapat menaruh pembatalan menjelang tengah malam di bulan yang berbeda. Periksa environment produksi **sebelum** deploy.
- Migrasi `20261206000000` **gagal dengan pesan jelas** bila kode akun khusus akrual (1-1310, 1-1500, 2-1300, 2-1310, 2-1400, 4-1900) sudah dipakai akun
  buatan Administrator. Pemetaan ulang adalah keputusan Finance Manager/akuntan; pulihkan backup (7.6) atau ubah kode akun itu, lalu tandai migrasi yang gagal sebagai dibatalkan — `npx prisma migrate resolve --rolled-back 20261206000000_accrual_foundation` — baru jalankan ulang `npm run db:migrate` (tanpa langkah itu `migrate deploy` menolak dengan P3009).

### 7.2 Urutan migrasi

`npm run db:migrate` (= `prisma migrate deploy`) menjalankan semuanya berurutan dalam satu kali jalan. Semua migrasi **aditif** (tabel/kolom/enum/trigger
baru, `CREATE OR REPLACE` fungsi milik modul akrual, dan — hanya di `20261206000000` — pengetatan fungsi trigger jurnal manual kas `trg_journal_lines_check`, diizinkan RENCANA §2 khusus WP-01); data lama tidak diubah selain mengisi kolom baru, `accrualStartDate`, dan backfill nota kredit.
Laporan audit menyebut "13 migrasi akrual"; daftar aktual adalah **12 migrasi akrual + 4 migrasi P0**:

| # | Migrasi | Isi singkat |
|--:|---|---|
| 1 | `20261206000000_accrual_foundation` | WP-01: kolom `accrualStartDate` (diisi 2027-01-01), akun bagan khusus akrual, pengetatan jurnal manual kas (akun akrual selalu ditolak; 1-1300/2-1100 ditolak ≥ `S`) |
| 2 | `20261207000000_revenue_recognition_plans` | WP-03: periode program per baris invoice, bendera produk, tabel append-only rencana pengakuan + trigger (periode wajib ≥ `S`) |
| 3 | `20261208000000_credit_notes` | WP-05: tabel & penomoran nota kredit, trigger; constraint trigger `payments_credit_notes` (refund ≥ `S` dan nota kreditnya dalam satu transaksi) |
| 4 | `20261209000000_credit_note_fixes` | WP-05 perbaikan: PPN kumulatif presisi, batas juga untuk `REFUND_REVERSAL`, backfill melewati refund "dibayar ulang"; **menjalankan backfill nota kredit** (7.3) |
| 5 | `20261210000000_accrual_journals` | WP-06: jurnal penyesuaian akrual + templat; pembekuan akun bagan yang sudah dipakai jurnal akrual |
| 6 | `20261210000100_accrual_template_lock` | WP-06: trigger templat mengambil kunci bersama (menutup balapan perubahan jenis akun) |
| 7 | `20261211000000_vendor_bills` | WP-07: tagihan pemasok & tautan pembayaran (empat tabel baru), pembekuan akun yang dipakai tagihan |
| 8 | `20261212000000_prepaid_schedules` | WP-08: jadwal beban dibayar di muka (1-1500); entri tidak boleh sekaligus tertaut tagihan dan berjadwal |
| 9 | `20261213000000_accrual_opening` | WP-09: tabel `accrual_openings` (kunci saldo awal akrual), pembekuan data pra-`S` setelah kunci |
| 10 | `20261213000100_accrual_journal_lines_same_tx` | WP-09: baris jurnal akrual hanya dapat disisipkan pada transaksi pembuat kepalanya |
| 11 | `20261214000000_accrual_period_close` | WP-10: foto buku akrual per bulan, `accrual_locked_through()`, `accrual_freeze_guard()` |
| 12 | `20261214000100_accrual_period_close_hardening` | WP-10: pembatalan invoice terbit dijaga pembekuan akrual; tutup bulan ≥ `S` setelah kunci saldo awal wajib berfoto akrual |
| 13 | `20261215000000_p0_prepaid_bill_link_guards` | P0-2: aturan "amortisasi ≤ nominal" (`prepaid_schedules_zz_amortized_check`) dan kapasitas tautan tagihan (`vendor_bill_payments_zzz_capacity`) dipindah ke trigger — hanya menolak |
| 14 | `20261215000100_p0_credit_note_backfill_gate` | P0-3: pintas kunci buku `fms.credit_note_backfill` hanya untuk nota kredit REFUND bertanggal sama dengan refund/pembaliknya yang sudah ada |
| 15 | `20261215000200_p0_inclusive_tax_block` | P0-6: trigger penolak pajak INCLUSIVE pada transisi ke SUBMITTED/ISSUED untuk invoice ≥ `S` (K-13 cabang A) |
| 16 | `20261215000300_p0_credit_note_backfill_subxact` | P0-3 lanjutan (review): syarat "refund sudah ada sebelum transaksi" memakai `age(xmin) > 0` sehingga refund yang disisipkan di SAVEPOINT transaksi yang sama juga ditolak |
| 17 | `20261216000000_vendor_bill_vendor_snapshot` | **PR #6** P1 K-14: salinan nama/NPWP pemasok pada tagihan yang disetujui (diisi dengan data terkini — skrip pra-deploy 0.2 (2)) |
| 18 | `20261217000000_p2_db_guards` | **PR #6** P2 C-02/C-04: trigger rencana pengakuan (seq 1 = tanggal invoice, kunci buku bersama), alasan nota kredit ≥ 5 karakter |
| 19 | `20261217000100_p2_c03_creditnote_tombstone` | **PR #6** P2 C-03: cakupan tombstone `CREDIT_NOTE` (pelonggaran CHECK `request_tombstones_scope`, #93) |
| 20 | `20261222000000_r6b3_program_end_index` | **PR #6** R6-B3: indeks parsial `revenue_recognition_plans ("programEnd") WHERE recognition = 'PROGRAM'` (lonceng & saringan program berakhir) — tanpa perubahan data |

### 7.3 Backfill nota kredit (otomatis di migrasi `20261209000000`)

- **Apa yang dilakukan:** baris terakhir migrasi menjalankan `SELECT backfill_refund_credit_notes();` — untuk setiap refund bertanggal ≥ `S` dan ≥ tanggal
  invoice yang belum punya nota kredit, dibuat nota kredit TERBIT (cermin refund: nominal, PPh, PPN; nomor `NK/<tahun>/nnnn`); bila refund itu sudah dibalik,
  nota kreditnya langsung dibatalkan pada tanggal pembalikan. Idempoten. Karena `S` = 2027-01-01, pada data Desember 2026 umumnya **0** nota kredit dibuat.
- **Yang dicetak:** untuk refund yang dilewati, PostgreSQL mengirim
  `NOTICE: backfill nota kredit: refund <id> dilewati (dibayar bersih + nota kredit akan melebihi total/pajak invoice — dibayar ulang setelah refund)`.
- **Cara membaca:** refund itu adalah data lama "dibayar ulang setelah refund" / pengembalian kelebihan bayar — cerminnya akan membuat pembayaran bersih +
  nota kredit > total (atau Σ PPN nota kredit > pajak) invoice. Refund itu **sengaja dilewati tanpa nota kredit** (pendapatan tidak berkurang) agar backfill
  tidak gagal seluruhnya. Ini **bukan galat migrasi**: catat `<id>` di catatan rilis dan tinjau bersama akuntan. Tampilan `NOTICE` bergantung pada alat
  yang menjalankan migrasi (`prisma migrate deploy` mungkin tidak menampilkannya). Refund yang dilewati dan **belum dibalik** muncul sebagai
  `⚠ PERINGATAN: refund … tanpa nota kredit …` di `npm run db:reconcile` (7.4); refund yang dilewati dan sudah dibalik tidak berdampak dan tidak dilaporkan.
- **Menjalankan ulang** (mis. setelah memperbaiki data, atau di staging): `npm run accrual:backfill-credit-notes` (`scripts/backfill-credit-notes.ts`;
  memanggil fungsi yang sama dalam satu transaksi, mencatat audit `creditnote.backfill` bila ada yang dibuat, mencetak jumlah nota kredit yang dibuat).

### 7.4 Langkah rilis

#### 0. Pra-deploy — SEBELUM backup & migrasi (R6-A2)

Semua pemeriksaan di blok ini **hanya-baca** (`SELECT`) dan dijalankan **Administrator** (bukan developer) pada salinan data produksi di staging, lalu
pada produksi. `psql` tidak menerima parameter `?schema=` milik Prisma: pakai `psql "<DATABASE_URL tanpa ?schema=…>" -f <skrip>`. Catat keluaran
setiap langkah di catatan rilis dan di [GERBANG-RILIS-JANUARI-2027.md](GERBANG-RILIS-JANUARI-2027.md) (gerbang 2).

**0.0 Ambil paket skrip pra-deploy (P6-1).** Skrip-skrip di blok ini (`audit-ppn-inklusif.sql`, `pra-deploy-*.sql`) **tidak
ada** di kode yang sedang terpasang di produksi, dan K-14/C-14/C-18 juga tidak ada di commit PR #5 (`7a7d490`). Karena itu, sebelum langkah apa pun,
ambil skrip dari commit rilis PR #6 ke folder terpisah — tanpa mengubah checkout yang sedang dipakai:

```bash
git fetch origin                                   # di folder aplikasi; tidak mengubah checkout
mkdir -p /tmp/fms-pra-deploy && git archive <SHA_RILIS_PR6> scripts/sql | tar -x -C /tmp/fms-pra-deploy
ls /tmp/fms-pra-deploy/scripts/sql                 # harus berisi audit-ppn-inklusif.sql dan 4 berkas pra-deploy-*.sql
```

Semua perintah `psql … -f` di blok 0 memakai salinan ini: `-f /tmp/fms-pra-deploy/scripts/sql/<berkas>`. Sumber paket per jalur (catat SHA-nya di
gerbang 1–2 lembar gerbang):
- **deploy gabungan PR #5 + PR #6:** `<SHA_RILIS_PR6>` = commit PR #6 yang akan di-deploy (setelah review #98b) — berisi kelima skrip;
- **PR #5 di-deploy sendiri** (PR #6 belum siap): pakai `7a7d490` (commit merge PR #5) sebagai pengganti `<SHA_RILIS_PR6>` — berisi
  `audit-ppn-inklusif.sql` dan `pra-deploy-invoice-2027.sql` (skrip K-14/C-14/C-18 milik PR #6 dijalankan nanti, sebelum migrasi PR #6).

**Prasyarat skema.** Skrip 0.2 (1)–(3) membaca tabel/kolom buku akrual dari migrasi **PR #5** (`invoice_items.recognition`, `vendor_bills`,
`company_settings.accrualStartDate`). Jadi skrip ini dijalankan **setelah migrasi PR #5 dan sebelum migrasi PR #6**
(`20261216000000_vendor_bill_vendor_snapshot`, `20261217000000_p2_db_guards`, `20261217000100_p2_c03_creditnote_tombstone`,
`20261222000000_r6b3_program_end_index`).

- **PR #5 sudah terpasang lebih dulu:** jalankan blok 0 seluruhnya sebelum langkah 2 (backup) rilis PR #6.
- **Deploy gabungan PR #5 + PR #6 pada 6 Jan 2027 (#97)** — aplikasi tetap **mati** (jendela pemeliharaan) dari awal sampai akhir:
  1. 0.0 (ambil paket skrip) → 0.1 (PPN inklusif, `psql` dari paket — skema lama sudah cukup) → langkah 1 (environment) → langkah 2 (**backup** — titik rollback);
  2. **migrasi PR #5:** checkout commit merge PR #5 di `main` (`7a7d490`) → `npm ci` → `npm run db:migrate` (16 migrasi s.d.
     `20261215000300_p0_credit_note_backfill_subxact`; simpan log + `NOTICE` backfill, 7.3) — **jangan** nyalakan aplikasi;
  3. **skrip pra-deploy 0.2 (1)–(4) dari paket `/tmp/fms-pra-deploy`** (bukan dari checkout `7a7d490`, yang belum memuat K-14/C-14/C-18) — bila ada penghenti (lihat tabel), hentikan rilis PR #6: `npm run build` (masih di commit PR #5) lalu nyalakan aplikasi versi PR #5 saja
     atau pulihkan backup sesuai 7.6, lalu laporkan;
  4. **migrasi PR #6:** checkout commit rilis PR #6 → `npm ci` → `npm run build` → `npm run db:migrate` (~~3~~ 4 migrasi, R6-B3) → nyalakan aplikasi →
     lanjut langkah 4 (reconcile) dst.

0.1 **P0-6 langkah 0 — pemeriksaan PPN inklusif** (hanya-baca; salinan data produksi atau produksi): pada deploy dari versi lama (kode produksi belum memuat skrip ini) pakai `psql "<DATABASE_URL tanpa ?schema=…>" -f /tmp/fms-pra-deploy/scripts/sql/audit-ppn-inklusif.sql` (P6-1); `npm run db:audit-ppn-inklusif` (mencetak keputusan; kode keluar 0 = cabang A, 3 = cabang B) hanya bila kode PR #5 sudah terpasang
   (`psql` tidak menerima parameter `?schema=` milik Prisma). Catat hasil keempat bagiannya di catatan rilis. **Ada invoice 2026** di bagian 1/2 →
   K-13 cabang B (P1, tenggat sebelum tutup buku Januari 2027) dan laporkan ke CEO; draft di bagian 4 bertanggal ≥ `S` akan ditolak saat diajukan (422); yang sudah diajukan ditolak saat diterbitkan (409) — kembalikan ke staf untuk mengganti pajaknya.

0.2 **Empat skrip pra-deploy, berurutan** (`psql "<DATABASE_URL tanpa ?schema=…>" -f /tmp/fms-pra-deploy/scripts/sql/<berkas>`; diuji dari awal pada
database kosong berskema lama → migrasi PR #5 → keempat skrip → migrasi PR #6, P6-1):

| # | Skrip | Yang diperiksa | Hasil yang diharapkan | Bila tidak kosong |
|--:|---|---|---|---|
| 1 | `scripts/sql/pra-deploy-invoice-2027.sql` | Invoice DRAFT/DIAJUKAN bertanggal ≥ 1 Jan 2027 tanpa periode program / berpajak inklusif (PA-4); bagian 3: invoice TERBIT ≥ 1 Jan 2027 yang diterbitkan versi lama tanpa rencana pengakuan (diakui penuh pada tanggal invoice — FM menjadwalkan ulang sebelum tutup buku Januari) | Boleh ada baris (daftar tinjauan) | Finance Manager meninjau; setelah deploy invoice itu ditolak saat diajukan/diterbitkan sampai staf melengkapi periode (dan mengganti pajaknya). **Bukan** penghenti |
| 2 | `scripts/sql/pra-deploy-k14-pemasok.sql` | Nama/NPWP pemasok diubah SETELAH tagihannya disetujui (K-14, migrasi `20261216000000` mengisi salinan dengan data terkini) | Bagian pertama **kosong** | Laporkan ke Finance Manager **sebelum** migrasi PR #6 (rekonstruksi salinan dari `audit_logs.before` atau tetap data terkini). Sesudah deploy `db:reconcile` memeriksa "tagihan disetujui tanpa salinan" (harus 0) |
| 3 | `scripts/sql/pra-deploy-c14-bayar-setelah-batal.sql` | Pembayaran/refund/pembalik ≥ `S` bertanggal setelah tanggal batal **efektif** invoicenya (hari WIB, `GREATEST(tanggal batal, tanggal invoice)`) — diagnostik GALAT `PAYMENT_AFTER_CANCEL` memblokir tutup buku | **Kosong** | Laporkan ke Finance Manager sebelum deploy |
| 4 | `scripts/sql/pra-deploy-c18-kode-akun.sql` | Kode akun di luar format `d-dddd` (urutan hash foto C-18) | **Kosong** | **PENGHENTI KERAS: JANGAN deploy PR #6.** Laporkan ke Administrator; jangan menghitung ulang/menimpa hash |

1. **Periksa environment:** `APP_TIMEZONE` kosong atau `Asia/Jakarta` (7.1).
2. **Backup sebelum migrasi** (bagian 5) dan pastikan arsipnya terbaca & tersalin keluar server:
   `BACKUP_DIR=/var/backups/trilogika npm run db:backup`. Catat nama arsip di catatan rilis — inilah titik rollback.
3. **Pemeriksaan tambalan lokal produksi (§6a) dulu**, lalu `git pull` → `npm ci` → `npm run build` → **`npm run db:migrate`** (deploy gabungan PR #5 + PR #6: ikuti urutan dua tahap di blok 0); simpan log migrasi (termasuk `NOTICE` backfill, 7.3). Docker: `docker compose up -d --build`
   (layanan `migrate` menjalankan migrasi). Restart service.
3a. Skrip pra-deploy invoice 2027 (PA-4) dan salinan pemasok (K-14) **dipindah ke blok 0.2** (R6-A2) — dijalankan sebelum backup & migrasi
    PR #6, bukan sesudahnya.

4. **`npm run db:reconcile` harus bersih** (`✔ Rekonsiliasi bersih`, kode keluar 0). Tiga butir khusus akrual:
   - **10 — saldo awal akrual terkunci (WP-09):** kunci aktif cocok dengan `accrualStartDate`, periode kas `S−1` tertutup dengan hash yang sama, utang
     usaha pada foto = Σ sisa tagihan pembuka, foto = hitung ulang mesin. Sebelum wizard saldo awal dikunci tidak ada yang diperiksa.
   - **11 — foto buku akrual per bulan (WP-10):** foto aktif berurutan dari bulan `S`, setiap foto punya periode kas tertutup, isi = hash, dan = hitung ulang mesin.
   - **12 — buku akrual berjalan (P0-2/P0-4):** buku akrual disusun sampai hari ini; diagnostik ERROR mesin (data sumber tidak sah), invarian I-1/I-2/I-3/I-6
     per akhir bulan `S` … bulan berjalan + hari ini, I-8 sub-buku PPN keluaran 2-1210 per sumber `S` … hari ini (R6-A1), dan pembalik jurnal pra-`S`
     yang tidak dialihkan ke 3-2100 (R10a) = **galat**; I-4/I-5 = **peringatan**.
     Selama hari ini < `S` butir ini **dilewati** dan mencetak `12. Buku akrual berjalan: dilewati — hari ini (…) sebelum tanggal mulai buku akrual (…)`
     (PA-2) — artinya rekonsiliasi di staging ~~16 Des dan produksi 22 Des~~ sebelum 1 Jan 2027 **tidak** memeriksa buku akrual. Karena itu langkah 4a wajib di staging.
     (Jadwal #97: deploy produksi PR #5 **6 Jan 2027**, sesudah `S` = 1 Jan 2027 — butir 12 **berjalan** pada reconcile produksi dan wajib bersih.)

4a. **Hanya di STAGING (salinan data produksi) — periksa buku akrual atas data nyata sebelum 1 Jan 2027 (PA-2, audit P0 P-02):**
    `UPDATE company_settings SET "accrualStartDate" = date_trunc('month', current_date) - interval '2 month' WHERE id = 1;`
    (**hanya staging, jangan pernah di produksi**) → `npm run db:reconcile` → butir 12 harus tercetak (`Buku akrual berjalan per …`) dan bersih
    (0 diagnostik galat, 0 galat invarian). Catat hasilnya di catatan rilis. Ini satu-satunya cara menjalankan mesin akrual atas data nyata sebelum
    1 Jan 2027. Bila trigger pembekuan menolak perubahan tanggal mulai, lakukan langkah ini **sebelum** saldo awal akrual dikunci di staging.
    Staging dipakai ulang untuk UAT dengan tanggal mulai yang dimundurkan ini (INSTRUKSI-P0 §5).

   Baris `⚠ PERINGATAN` **tidak menggagalkan** rekonsiliasi. Pada data produksi peringatan lama dapat muncul (saldo 1-1450 belum dialokasikan, pembayaran
   sebelum saldo awal akun, selisih PPN pembulatan, pengeluaran menunggu > 14 hari, refund "dibayar ulang setelah refund" dari 7.3) — catat di catatan
   rilis, **bukan galat** rilis. Yang menghentikan rilis hanya `✘`/kode keluar ≠ 0.
5. **Smoke test:** `SMOKE_URL=https://domain-anda node scripts/smoke.mjs` (tambahkan `SMOKE_EMAIL`/`SMOKE_PASSWORD`[/`SMOKE_TOTP_SECRET`] untuk cek sesi).
   Selain cek keamanan yang sudah ada, smoke memanggil `GET /api/finance/statements/balance-sheet?basis=accrual`: tanpa sesi harus **401/403**, dengan sesi
   **200/409/422** (409 = buku akrual belum aktif, 422 = hari ini < `S`) — **tidak pernah 5xx**. Kode keluar 0 = lulus.
   **WP-12:** bila neraca akrual dengan sesi = 200, smoke juga membuka laba rugi, neraca, dan neraca saldo basis akrual (hanya GET, format JSON → tanpa
   entri audit ekspor). **GAGAL** bila: bukan 200/JSON (atau > 60 dtk), neraca saldo tidak seimbang, neraca tidak seimbang, atau ada pemeriksaan silang
   "TIDAK COCOK". **PERINGATAN** bila: spanduk "Data perlu ditinjau", waktu respons > `SMOKE_SLOW_MS` (bawaan 10 dtk), atau 409 selain "belum diaktifkan"
   (mis. bagan akun belum siap). **INFO** bila buku akrual belum diaktifkan / hari ini < `S` — wajar sebelum 1 Januari 2027.
6. Cek `GET /api/health`, lalu catatan rilis: arsip backup, log migrasi + daftar `NOTICE`, keluaran reconcile (termasuk peringatan), hasil smoke, hasil langkah 0.

### 7.4a Urutan rilis terhadap foto akrual Januari (R6-A6, audit PR #6 A-08)

**PR #6 wajib live sebelum pembekuan foto akrual Januari 2027 pertama (tutup buku Januari). B-11 (#89) mengubah keluaran mesin untuk sebagian
invoice < 2027; foto yang dibekukan oleh versi PR #5 saja akan gagal diverifikasi setelah PR #6 dipasang.**

Pagarnya prosedural (rincian: [CATATAN-RILIS-AKRUAL-PR6.md](CATATAN-RILIS-AKRUAL-PR6.md) §1): Januari paling cepat ditutup 1 Feb 2027 WIB, sedangkan
PR #6 dijadwalkan live 6–20 Jan (#97). Bila deploy PR #6 tergeser melewati 31 Jan, Finance Manager **menunda tutup buku Januari** sampai PR #6
live (gerbang 11, [GERBANG-RILIS-JANUARI-2027.md](GERBANG-RILIS-JANUARI-2027.md)).

### 7.5 Jadwal gerbang rilis (K-10)

Ringkasan [INSTRUKSI-P0-AUDIT-AKRUAL.md §5](INSTRUKSI-P0-AUDIT-AKRUAL.md) — tabel lengkap (penanggung jawab, bukti, skenario UAT) ada di sana:

| Tanggal | Langkah |
|---|---|
| ~~≤ 12 Des~~ ~~**≤ 16 Des pagi**~~ **sebelum deploy 6 Jan 2027** (#97) | Pemeriksaan PPN inklusif (langkah 0): Administrator menjalankan ~~`npm run db:audit-ppn-inklusif`~~ `psql … -f /tmp/fms-pra-deploy/scripts/sql/audit-ppn-inklusif.sql` (paket blok 0.0; skrip npm belum ada di kode produksi lama — P6-1) pada produksi; Finance Manager membaca & mencatat (keputusan #84; tenggat 12 Des terlewat) |
| 15 Des | Kode P0 selesai, semua test hijau |
| 16 Des | Deploy **staging dengan salinan data produksi** (backup terbaru dipulihkan); migrasi + backfill; `db:reconcile` bersih |
| 16–17 Des | UAT ringkas di staging; daftar periksa ditandatangani Finance Manager dan Administrator. Skenario 2027: majukan jam sistem atau mundurkan `accrualStartDate` **hanya di staging** |
| ~~≤ 18 Des~~ | Merge ke `main` (PR #5 sudah di-merge; PR #6 merge 6–20 Jan 2027, #97) |
| ~~≤ 22 Des~~ **6 Jan 2027** (#97) | Deploy produksi PR #5 menurut runbook ini (deploy gabungan dengan PR #6: urutan dua tahap §7.4 blok 0); reconcile bersih; smoke lulus; **persetujuan go-live CEO** |
| **6–20 Jan 2027** (#97) | Merge & deploy PR #6 setelah review manusia (#98b) dan semua gerbang [GERBANG-RILIS-JANUARI-2027.md](GERBANG-RILIS-JANUARI-2027.md); wajib sebelum tutup buku Januari (§7.4a) |
| 23 Des – 5 Jan | Pembekuan perubahan (hanya hotfix dengan persetujuan FM + Admin) |
| ≤ 30 Des | Briefing per peran memakai lembar ringkas |

### 7.6 Rollback

- Migrasi **tidak dapat dibalik otomatis** (tidak ada migrasi turun; trigger & data backfill ikut terpasang). Rollback = **pulihkan backup langkah 2** dan
  kembalikan kode ke rilis sebelumnya. Arsip pra-migrasi TIDAK dapat dipulihkan menimpa database yang sudah dimigrasi (`pg_restore --clean` tidak
  menghapus tabel akrual baru yang ber-FK ke tabel lama → restore gagal). Pulihkan ke database **baru yang kosong**: hentikan aplikasi →
  `createdb trilogika_rollback` → `TARGET_URL=postgresql://…/trilogika_rollback npm run db:restore -- <arsip langkah 2>` → arahkan `DATABASE_URL`
  aplikasi ke database itu (database lama disimpan untuk penyelidikan) → checkout tag/commit
  sebelumnya → `npm ci && npm run build` → `npm run db:reconcile` → nyalakan aplikasi (prosedur bagian 5).
- **Putuskan rollback** bila: migrasi gagal dan penyebabnya tidak dapat diperbaiki dalam jendela deploy (mis. bentrok kode akun 7.1); `db:reconcile`
  pasca-deploy menghasilkan **galat** (bukan peringatan) yang tidak ada sebelum deploy; smoke gagal (mis. 5xx pada neraca basis akrual) atau alur kas
  inti (invoice, pembayaran, kas) rusak. Peringatan lama dan `NOTICE` refund dilewati **bukan** alasan rollback.
- Rollback setelah transaksi baru tercatat akan **menghilangkan transaksi itu** — putuskan secepatnya (sebaiknya sebelum pengguna kembali bekerja) dan
  catat ulang transaksi yang hilang dari bukti sumber. Sebelum 1 Jan 2027 aturan akrual belum mengikat transaksi harian, sehingga deploy-ulang setelah
  perbaikan tetap mungkin selama masa pembekuan (dengan persetujuan FM + Admin).

### 7.7 SQL ad-hoc di produksi (P-10)

Semua aturan integritas buku (kunci buku, buku akrual, nota kredit, tagihan pemasok, jejak audit) dijaga trigger database. **Role pemilik tabel**
(role yang menjalankan migrasi; di Jalur B juga superuser `trilogika` di dalam kontainer `db`) dapat mematikan trigger (`ALTER TABLE … DISABLE TRIGGER`)
di transaksinya sendiri, sehingga pagar-pagar itu tidak melindungi apa pun terhadap SQL yang dijalankan dengan role tersebut. Karena itu:

* SQL ad-hoc di produksi — termasuk skrip hanya-baca `scripts/sql/*.sql` dan `npm run db:audit-*` — **jangan** dijalankan dengan role pemilik tabel.
  Gunakan role terpisah yang hanya memiliki hak `SELECT` (bukan pemilik tabel, bukan superuser).
* Di Jalur B, siapa pun yang dapat menjalankan `docker compose exec db psql` adalah superuser: akses ke host/docker produksi sama dengan akses pemilik.
* Pengecualian yang sudah terdokumentasi (mis. reset 2FA Administrator tunggal di `SECURITY.md`) tetap mengikuti prosedurnya masing-masing.
* Pembuatan role baca-saja dan pemegang kredensialnya adalah keputusan Administrator (belum diputuskan; lihat catatan rilis P1).

## 8. Monitoring

`GET /api/health` (database terjangkau) untuk load balancer/uptime monitor; log aplikasi ke stdout/journald (tidak memuat password/token); jejak tindakan di menu **Audit Log**;
alarm bila `db:reconcile` gagal atau backup terakhir lebih dari 26 jam.

## 9. Checklist keamanan sebelum go-live

- [ ] HTTPS aktif, `APP_URL` berawalan `https://`, `TRUST_PROXY=true` hanya bila proxy menimpa `X-Forwarded-*`.
- [ ] Password Administrator kuat; `ADMIN_PASSWORD` dihapus dari environment; tidak ada akun demo (`@trilogika.test`) di produksi (**jangan** menjalankan `db:seed:dev`).
- [ ] PostgreSQL tidak terbuka ke internet; user DB khusus aplikasi dengan password kuat.
- [ ] 2FA aktif: `DATA_ENCRYPTION_KEY` terisi, `MFA_REQUIRED_ROLES="ADMIN,FINANCE"`; **setiap** Administrator & Finance Manager sudah mengaktifkan dan **menyimpan kode pemulihan**; ada minimal dua Administrator (agar saling dapat mereset).
- [ ] Backup berjalan, tersalin keluar server, dan latihan restore sukses.
- [ ] Nomor invoice dikonfirmasi; konfigurasi pajak ditinjau konsultan pajak.
- [ ] `npm audit --omit=dev` ditinjau (lihat [SECURITY.md](SECURITY.md)).
