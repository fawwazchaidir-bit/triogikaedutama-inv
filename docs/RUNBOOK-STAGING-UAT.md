# Runbook Server Staging untuk UAT Buku Akrual (keputusan #140)

**Untuk:** Alfina Nur Atika (Administrator) — ditulis untuk dijalankan tanpa latar belakang developer. Salin-tempel perintah persis seperti tertulis.
**Tujuan:** server staging terpisah dari produksi, berisi **salinan data produksi yang data pribadinya disamarkan**, menjalankan kode `main`,
**tidak dibuka ke publik**, siap untuk UAT buku akrual bersama Elva Aditya mulai **30–31 Desember 2026**.
**Dasar:** keputusan #140 (staging, review bersamaan UAT), #97 (jadwal & pembekuan), #99 (zona waktu), #110 (non-PKP), #120 (data pribadi);
[DEPLOYMENT.md](DEPLOYMENT.md) §7.4 (runbook rilis) & §7.6 (rollback); [GERBANG-RILIS-JANUARI-2027.md](GERBANG-RILIS-JANUARI-2027.md) gerbang 4–5.
**Bukti bahwa langkah-langkah ini berjalan:** [BUKTI-STAGING-2026-12-23.md](BUKTI-STAGING-2026-12-23.md) (diuji developer di container, 23 Des 2026).
Daftar periksa serah-terima ke UAT: [STAGING-SIAP-UAT.md](STAGING-SIAP-UAT.md).

> **Aturan emas staging**
> 1. Staging **tidak pernah** terhubung ke database produksi. Satu-satunya yang dibawa dari produksi adalah **berkas backup** (disalin, dibaca saja).
> 2. **Tidak ada yang login** ke staging sebelum skrip penyamaran **LULUS** (langkah 10).
> 3. Semua rahasia staging **baru** (bukan salinan produksi) dan disimpan di pengelola rahasia, bukan di chat/email.
> 4. Pembekuan 23 Des – 5 Jan **tidak** melarang deploy ke staging (#140e), tetapi **tidak ada** merge ke `main` dan **tidak ada** perubahan di produksi.
> 5. Ragu? Berhenti, catat keluaran layar, kirim ke developer/sesi audit. Jangan "mencoba-coba" perintah lain.

## Jadwal target (keputusan CEO) dan siapa yang bertindak

Kolom **Tindakan manusia** = tidak dapat dilakukan developer/AI; harus orang yang disebut.

| Tanggal | Langkah runbook | Pelaku | Tindakan manusia | Selesai bila |
|---|---|---|---|---|
| **27–28 Des** | 1 Sewa VPS + domain | **CEO** | **Ya — pembelian VPS & DNS (butuh kartu/akun penyedia)** | IP server & subdomain `fms-staging…` dikirim ke Alfina |
| 27–28 Des | 2–6 Server, Docker, kode, `.env`, uji database kosong | Alfina | Ya — akses SSH, membuat rahasia | Langkah 6 menunjukkan `SMOKE TEST LULUS` |
| 27–28 Des | 7 Reverse proxy terbatas (IP + password pintu) | Alfina | Ya — mengumpulkan IP tim | Dari IP lain: "akses ditolak" |
| **28–29 Des** | 8 Ambil backup produksi terbaru | **Alfina** | **Ya — akses ke berkas backup produksi** (hanya baca) | Berkas `.dump` + `.sha256` ada di server staging |
| 28–29 Des | 9–10 Pulihkan + migrasi + **penyamaran terverifikasi** | Alfina | — (skrip) | `verifikasi-penyamaran.sh` → **LULUS** |
| **29 Des** | 11 Kredensial: akun tim staging + 2FA + password pintu | Alfina | Ya — membagikan kredensial lewat pengelola rahasia | Elva & Alfina bisa login, 2FA aktif |
| **29–30 Des** | 12 Langkah 4a + `db:reconcile` (gerbang 4) + smoke | Alfina | Ya — mencatat di lembar gerbang | `✔ Rekonsiliasi bersih`, butir 12 tercetak |
| 29–30 Des | 13 Latihan rollback + maju kembali (gerbang 5) | Alfina | Ya — mencatat di lembar gerbang | `LATIHAN ROLLBACK LULUS`, lalu staging kembali ke `main` |
| **30–31 Des** | 14 Serah terima: [STAGING-SIAP-UAT.md](STAGING-SIAP-UAT.md) diparaf | Elva · Alfina | Ya — paraf | UAT dimulai |

Bila langkah 1 terlambat, seluruh jadwal bergeser sama banyak; laporkan ke CEO pada hari yang sama.

---

## 1. Sewa VPS dan siapkan subdomain (CEO)

**Spesifikasi minimum** (diukur dari build di container uji, lihat BUKTI §2):

| Komponen | Minimum | Disarankan | Alasan |
|---|---|---|---|
| CPU | 2 vCPU | 4 vCPU | build aplikasi ±2 menit di 4 vCPU |
| RAM | 4 GB (+ swap 4 GB, langkah 3) | 8 GB | build Next.js + PostgreSQL + aplikasi |
| Disk | **80 GB SSD** | 100 GB | image ±5 GB + cache build ±9 GB + salinan backup + database |
| Sistem operasi | **Ubuntu 24.04 LTS** (64-bit) | — | runbook ditulis untuk ini |
| Lokasi | Jakarta / Singapura | — | latensi |
| Lainnya | IP publik statis, akses SSH dengan kunci | snapshot/backup VPS dari penyedia | — |

Penyedia lokal maupun global boleh (pilih yang sudah dipakai lembaga bila ada). **Jangan** memakai server produksi untuk staging.

**Subdomain:** buat catatan DNS **A** `fms-staging.trilogikaedutama.id` → IP VPS (di pengelola DNS domain). Kirim ke Alfina: IP server,
nama pengguna SSH, dan cara masuk (kunci SSH) **lewat pengelola rahasia**.

## 2. Masuk ke server

Dari laptop (Windows: PowerShell/Terminal; macOS: Terminal):

```bash
ssh <pengguna>@<IP-server>
```

Semua perintah berikut diketik **di server** (setelah `ssh`), kecuali disebut lain.

## 3. Pasang Docker, firewall, jam, swap (sekali)

```bash
# 3a. Docker Engine + plugin compose (repositori resmi Docker untuk Ubuntu)
sudo apt-get update && sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update && sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker $USER && newgrp docker
docker compose version            # harus mencetak "Docker Compose version v2…" atau lebih baru

# 3b. Firewall: hanya SSH + HTTPS. Port 3000 (aplikasi) dan 5432 (database) TIDAK dibuka.
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw --force enable

# 3c. Jam akurat (TOTP & tanda tangan API bergantung padanya)
sudo timedatectl set-ntp true && timedatectl | grep -i synchronized      # "System clock synchronized: yes"

# 3d. Swap 4 GB (mencegah build gagal karena memori)
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# 3e. Caddy (reverse proxy HTTPS; sertifikat otomatis)
sudo apt-get install -y caddy
```

## 4. Ambil kode `main` dan paket alat staging

Aplikasi staging menjalankan **`main` apa adanya**. Skrip khusus staging (penyamaran, pemulihan, latihan rollback) belum masuk `main`
(pembekuan) — diambil dari branch PR staging ke **folder terpisah**, sama seperti paket pra-deploy di DEPLOYMENT §7.4 blok 0.0.

```bash
sudo mkdir -p /opt/fms-staging && sudo chown $USER /opt/fms-staging
git clone https://github.com/fawwazchaidir-bit/triogikaedutama-inv.git /opt/fms-staging
cd /opt/fms-staging && git checkout main && git log -1 --oneline        # catat SHA ini di lembar STAGING-SIAP-UAT (baris 3)

# Paket alat staging dari commit yang SUDAH diaudit (SHA diberikan sesi audit / tercantum di PR staging):
mkdir -p /opt/fms-alat-staging
git fetch origin claude/staging-setup
git archive <SHA_ALAT_STAGING> scripts/staging .env.staging.example deploy/Caddyfile.staging | tar -x -C /opt/fms-alat-staging
ls /opt/fms-alat-staging/scripts/staging       # harus ada: pulihkan-backup-produksi.sh, verifikasi-penyamaran.sh, latihan-rollback.sh, …
```

Mulai sekarang perintah dijalankan dari **`/opt/fms-staging`**, dan skrip staging dipanggil dengan jalur lengkap `/opt/fms-alat-staging/scripts/staging/…`.
Agar ringkas, buat singkatan (berlaku sampai logout; ulangi setiap kali masuk):

```bash
cd /opt/fms-staging && ALAT=/opt/fms-alat-staging/scripts/staging
```

## 5. Isi konfigurasi `.env` staging

```bash
cp /opt/fms-alat-staging/.env.staging.example .env && chmod 600 .env
bash scripts/gen-secrets.sh            # mencetak POSTGRES_PASSWORD, DATA_ENCRYPTION_KEY, ADMIN_PASSWORD acak
nano .env                              # tempel ketiga nilai itu menggantikan "GANTI_…"; simpan: Ctrl+O, Enter, Ctrl+X
```

Periksa isi `.env` (wajib semua benar):

| Baris | Nilai di staging | Dasar |
|---|---|---|
| `STAGING` | `ya` (penanda — skrip staging menolak berjalan tanpanya) | — |
| `APP_URL` | `https://fms-staging.trilogikaedutama.id` (harus memuat kata `staging`) | — |
| `APP_TIMEZONE` | `Asia/Jakarta` (Docker Compose memaksanya; jangan diubah) | #99 |
| `POSTGRES_PASSWORD`, `DATA_ENCRYPTION_KEY`, `ADMIN_PASSWORD` | hasil `gen-secrets.sh` **di server ini** — **bukan** nilai produksi | #140c |
| `MFA_REQUIRED_ROLES` | `ADMIN,FINANCE` | — |
| `VAPID_*` | **kosong** (notifikasi desktop mati) | #140c |
| `INTEGRATION_MASTER_KEY` | **kosong** sampai UAT integrasi; bila diisi: nilai baru khusus staging | #140c |
| Nilai berspasi | diberi tanda kutip, mis. `ADMIN_NAME="Administrator Staging"` | — |

Simpan salinan `.env` (atau minimal tiga rahasia di atas) di pengelola rahasia, folder **FMS STAGING**.
Tentang **email ke pelanggan** dan **Midtrans**: kode `main` saat ini **tidak** mengirim email ke pelanggan dan **tidak** memanggil Midtrans (verifikasi
pembayaran ada di website). Untuk UAT integrasi nanti, website versi staging wajib memakai kunci **Midtrans sandbox** dan kredensial integrasi yang
dibuat di FMS staging. **`isPkp = false`** (#110) dibawa dari data produksi dan diperiksa di langkah 10.

## 6. Build pertama dan uji pada database kosong

Membuktikan server, Docker, dan kode berjalan sebelum data produksi dibawa masuk.

```bash
docker compose build                            # ±3–10 menit pertama kali
docker compose up -d db app                     # db → migrate (+ seed Administrator dari .env) → app
docker compose ps                               # db & app "Up (healthy)"; migrate "Exited (0)"
docker compose logs migrate | tail -12          # "All migrations have been successfully applied." + "Administrator dibuat: …"
curl -s http://127.0.0.1:3000/api/health; echo  # {"status":"ok"}
docker run --rm --network host -e SMOKE_URL=http://127.0.0.1:3000 fms-staging-migrate node scripts/smoke.mjs | tail -3   # SMOKE TEST LULUS
docker compose run --rm --no-deps migrate npm run -s db:reconcile | tail -2                                    # ✔ Rekonsiliasi bersih
```

(`fms-staging-migrate` = nama image alat; diturunkan dari nama folder `/opt/fms-staging`. Smoke dijalankan dengan jaringan host agar
`127.0.0.1:3000` adalah aplikasi — smoke hanya menerima HTTP untuk localhost.)

Lalu hapus `ADMIN_PASSWORD` dari `.env` (`nano .env`). Nyalakan backup harian staging (layanan `backup` bawaan compose):

```bash
docker compose up -d backup && sleep 20 && docker compose logs --tail 3 backup     # "[backup] OK — …, sha256 tersimpan."
docker compose exec backup pg_dump --version                                      # PostgreSQL 16.x (hotfix U-6, PR #18, #142)
```

Sejak `main` memuat hotfix U-6 (`cc7cecb`, keputusan #142) image alat memakai klien PostgreSQL 16, sehingga layanan `backup` dan
`npm run db:restore` bekerja terhadap `postgres:16` dan berkas `.sha256` memakai nama berkas saja. (Diuji 23 Des di stack staging uji:
`[backup] OK`, `sha256sum -c` dari host `OK`.) Skrip staging tetap memulihkan lewat kontainer `db` agar tidak bergantung pada image.

## 7. Batasi akses: hanya tim (IP + password pintu)

1. Kumpulkan **IP publik** setiap lokasi tim (kantor, rumah Elva, rumah Alfina): buka https://ifconfig.me dari jaringan itu. Tambahkan juga
   **IP server staging sendiri** (dari langkah 1).
2. Buat password pintu bersama, lalu hash-nya:
   ```bash
   caddy hash-password --plaintext 'PASSWORD-PINTU-YANG-PANJANG'      # salin keluarannya ($2a$14$…)
   ```
3. Pasang konfigurasi:
   ```bash
   sudo cp /opt/fms-alat-staging/deploy/Caddyfile.staging /etc/caddy/Caddyfile
   sudo nano /etc/caddy/Caddyfile     # ganti: domain, daftar IP (baris @luar_tim & @perlu_password), hash password (baris "tim $2a$14$…")
   sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
   ```
4. Uji: dari jaringan tim → peramban meminta password pintu (pengguna `tim`), lalu muncul halaman login FMS. Dari jaringan lain (mis. data
   seluler ponsel) → **"Staging FMS — akses ditolak"**. Dari server: `SMOKE_URL=https://fms-staging.trilogikaedutama.id` smoke test (langkah 12) lulus.
5. Password pintu **belum** dibagikan ke siapa pun sampai langkah 11.

IP tim berubah (mis. internet rumah)? Ulangi butir 1 dan 3 — jangan menghapus pembatasan IP.

## 8. Ambil backup produksi terbaru (Alfina — hanya menyalin berkas)

Backup produksi dibuat oleh `scripts/backup.sh` (berkas `trilogika_YYYYmmdd_HHMMSS.dump` + `.sha256`). Salin **berkas terbaru** dari tempat
penyimpanan backup produksi (folder backup di server produksi atau salinan luar-servernya) ke server staging — **tanpa** menjalankan apa pun di
produksi selain membaca/menyalin berkas:

```bash
# di server staging:
sudo mkdir -p /srv/backup-produksi && sudo chown $USER /srv/backup-produksi && chmod 700 /srv/backup-produksi
# contoh menyalin dari lokasi backup (sesuaikan dengan tempat backup produksi Anda disimpan):
scp <pengguna>@<lokasi-backup>:/<folder-backup>/trilogika_YYYYmmdd_HHMMSS.dump* /srv/backup-produksi/
ls -la /srv/backup-produksi/                     # .dump dan .dump.sha256
```

**Catatan hasil cek produksi 23 Des 2026** (USULAN U-6, pembaruan): backup harian produksi sehat (`/opt/trilogika-invoice/backups`, ±10.24 WIB) karena
`Dockerfile` di server ditambal lokal; isi tambalan yang sama kini ada di `main` (PR #18, #142). Di server produksi **jangan pernah** menjalankan
`git reset --hard`, `git stash`, atau `git checkout -- .`, dan deploy berikutnya mengikuti [DEPLOYMENT.md](DEPLOYMENT.md) §6a. Berkas `.sha256` produksi
yang dibuat sebelum hotfix terpasang mencatat jalur `/backups/…` (di dalam kontainer): `sha256sum -c` dari host gagal "No such file" walau arsip utuh;
skrip staging membandingkan nilai hash-nya saja. Salinan backup ke luar server: PR #19 (#141).

Backup berisi data pribadi asli: berkas di `/srv/backup-produksi` hanya untuk pemulihan, jangan disalin ke laptop/drive bersama.

## 9. Pulihkan backup ke database staging + migrasi

```bash
cd /opt/fms-staging && ALAT=/opt/fms-alat-staging/scripts/staging
bash $ALAT/pulihkan-backup-produksi.sh /srv/backup-produksi/trilogika_YYYYmmdd_HHMMSS.dump
```

Skrip: memeriksa checksum → memastikan arsip terbaca → menanyakan konfirmasi (ketik `ya`) → menghentikan aplikasi → **menghapus database staging**
dan memulihkan arsip → membangun image dari kode yang sedang di-checkout → `prisma migrate deploy` (pada data produksi lama ini menerapkan **20
migrasi buku akrual + PR #6**) + seed idempoten → ringkasan isi. **Aplikasi tidak dinyalakan.**

Simpan log migrasi (`pemulihan-migrasi-*.log`, di folder `/opt/fms-staging`) — termasuk bila ada `NOTICE` backfill nota kredit (DEPLOYMENT §7.3).
Migrasi gagal? **Berhenti**, kirim log ke developer (DEPLOYMENT §7.1 menjelaskan kasus bentrok kode akun).

## 10. Samarkan data pribadi + buktikan angka tidak berubah (WAJIB sebelum siapa pun login)

```bash
bash $ALAT/verifikasi-penyamaran.sh
```

Yang dilakukan (± detik sampai beberapa menit):

1. **Sebelum:** sidik jari seluruh angka (semua tabel, semua kolom selain kolom pribadi), `db:reconcile`, dan hash **setiap** foto tutup buku dihitung ulang.
2. **Penyamaran** (satu transaksi): nama/kontak/alamat/telepon/email/NPWP pelanggan & pemasok dan salinannya di invoice, tagihan, audit log, catatan,
   keterangan mutasi bank; **nama & email staf** (riwayat tampil sebagai `Pengguna-XXXXXXXX`), nama penandatangan, berkas tanda tangan; catatan
   administratif (rekening koran, pajak tahunan, akun kas, templat & saldo awal akrual) diganti seluruhnya; bukti bayar diganti PDF kosong; password & 2FA salinan produksi dimatikan; sesi, langganan notifikasi, dan kredensial
   integrasi produksi dinonaktifkan. **Tidak menyentuh** nominal, tanggal, nomor invoice, akun, status, foto/hash tutup buku.
3. **Sesudah:** sidik jari angka **identik**, `db:reconcile` bersih, hash foto identik & cocok, **0** nilai pribadi asli tersisa, penyamaran kedua tidak
   mengubah apa pun (idempoten).

Harus berakhir **`LULUS`**. Folder `laporan-penyamaran-…/` (tanpa data pribadi) = bukti; lampirkan di lembar STAGING-SIAP-UAT. Bila **GAGAL**:
jangan nyalakan aplikasi; kirim folder laporan ke developer. Bila `db:reconcile` **sebelum** penyamaran sudah tidak bersih, itu temuan data produksi
(bukan akibat penyamaran) — catat dan laporkan.

Pemeriksaan tambahan (baca saja):

```bash
docker compose exec -T db psql -U trilogika -d trilogika_invoice -c 'SELECT "isPkp", "accrualStartDate" FROM company_settings'
# isPkp harus f (false) — #110. Bila t: BERHENTI dan laporkan ke CEO/Finance (data produksi tidak sesuai keputusan).
```

## 11. Kredensial tim (29 Des)

Akun produksi yang ikut tersalin **tidak bisa login** (password & 2FA dimatikan). Buat akun khusus staging — alamat email **wajib** berbentuk
`nama@staging.invalid` — domain cadangan yang tidak mungkin ada di produksi; skrip penyamaran tidak menyentuh akun berdomain ini bila dijalankan ulang, sedangkan semua akun dari produksi selalu direset. Email ini hanya nama login (FMS tidak mengirim email):

```bash
cd /opt/fms-staging
# password sementara (≥ 12 karakter, TIDAK memuat nama/email pengguna — aplikasi menolaknya) dibuat di pengelola rahasia;
# baris diawali spasi agar password tidak tersimpan di riwayat shell
 docker compose run --rm --no-deps -e NEW_USER_PASSWORD='…' migrate npm run -s user:create -- --email alfina@staging.invalid --name "Alfina Nur Atika (staging)" --role ADMIN
 docker compose run --rm --no-deps -e NEW_USER_PASSWORD='…' migrate npm run -s user:create -- --email elva@staging.invalid --name "Elva Aditya (staging)" --role FINANCE
 docker compose run --rm --no-deps -e NEW_USER_PASSWORD='…' migrate npm run -s user:create -- --email staf@staging.invalid --name "Staf Keuangan (staging)" --role STAFF
docker compose up -d db app
```

Bagikan ke masing-masing lewat pengelola rahasia: URL staging, password pintu (langkah 7), email & password sementara. Saat login pertama: ganti
password (dipaksa) → aktifkan 2FA (Admin & Finance wajib) → simpan kode pemulihan **staging** (terpisah dari kode produksi). Akun admin dari langkah 6
(database kosong) sudah hilang bersama database lama — normal.

## 12. Gerbang 4: langkah 4a + `db:reconcile` + smoke (29–30 Des)

Sebelum 1 Jan 2027 butir 12 (buku akrual berjalan) dilewati karena hari ini < tanggal mulai. **Khusus staging** tanggal mulai dimundurkan agar mesin
akrual memeriksa data nyata (DEPLOYMENT §7.4 langkah 4a). **Jangan pernah di produksi.**

```bash
docker compose exec -T db psql -U trilogika -d trilogika_invoice -c "UPDATE company_settings SET \"accrualStartDate\" = date_trunc('month', current_date) - interval '2 month' WHERE id = 1 RETURNING \"accrualStartDate\";"
docker compose run --rm --no-deps migrate npm run -s accrual:backfill-credit-notes      # nota kredit untuk refund sejak tanggal mulai yang baru
docker compose run --rm --no-deps migrate npm run -s db:reconcile 2>&1 | tee reconcile-gerbang4-$(date +%F).txt | tail -20
docker run --rm --network host -e SMOKE_URL=https://fms-staging.trilogikaedutama.id fms-staging-migrate node scripts/smoke.mjs | tail -3
```

**Mengapa backfill nota kredit:** migrasi hanya membuat nota kredit untuk refund bertanggal ≥ 1 Jan 2027. Setelah tanggal mulai dimundurkan, refund
2026 ikut wajib bernota kredit; tanpa langkah ini `db:reconcile` berakhir `✘ … refund ≥ tanggal mulai buku akrual tanpa nota kredit` (terjadi di
staging 25 Des 2026: 7 refund). Tidak berlaku di produksi karena tanggal mulainya tetap 1 Jan 2027. `2>&1` wajib: daftar masalah dicetak ke stderr.

Lulus bila: `12. Buku akrual berjalan per …` tercetak dengan `0 diagnostik galat, 0 galat invarian`, diakhiri `✔ Rekonsiliasi bersih`, dan smoke
`SMOKE TEST LULUS` (peringatan `!` dibaca, tidak menggagalkan). Baris `⚠ PERINGATAN` **tidak** menggagalkan (DEPLOYMENT §7.4 langkah 4) — salin ke catatan.
Isi **gerbang 4** di [GERBANG-RILIS-JANUARI-2027.md](GERBANG-RILIS-JANUARI-2027.md): tanggal, nama berkas `reconcile-gerbang4-….txt`, paraf.
Bila trigger menolak perubahan tanggal mulai (saldo awal akrual sudah dikunci di data produksi), hentikan dan laporkan — jangan memaksa.

Skrip pra-deploy DEPLOYMENT §7.4 blok 0 (PPN inklusif, K-14, C-14, C-18) **boleh** dilatih di staging dengan paket yang sama (catat hasilnya sebagai
latihan); hasil yang mengikat untuk gerbang 1–2 tetap yang dijalankan pada produksi saat jendela deploy.

## 13. Gerbang 5: latihan rollback lalu maju kembali (29–30 Des)

Melatih DEPLOYMENT §7.6: pulihkan **arsip pra-migrasi** (= berkas backup produksi dari langkah 8) ke database **baru**, kembali ke **kode produksi
lama**, nyalakan, reconcile. Database hasil migrasi **disimpan** (diganti nama), tidak dihapus.

```bash
cd /opt/fms-staging && git fetch origin
bash $ALAT/latihan-rollback.sh /srv/backup-produksi/trilogika_YYYYmmdd_HHMMSS.dump <commit-produksi-sekarang>
```

`<commit-produksi-sekarang>` = commit yang sedang berjalan di produksi (lihat di server produksi: `git -C <folder aplikasi> log -1 --oneline`, baca
saja; per 23 Des: `192348a`). Sebelum aplikasi lama dinyalakan, skrip **menyamarkan data dan mematikan semua password/2FA produksi** (langkah
2a skrip) dan menolak melanjutkan bila masih ada akun yang dapat login — staging tidak pernah melayani data produksi mentah, juga selama latihan.
Latihan tetap dilakukan Alfina sendiri, terpisah dari sesi UAT (database UAT diganti). Harus berakhir **`LATIHAN ROLLBACK LULUS dalam … menit`** → catat durasi & log di **gerbang 5**.

**Maju kembali ke `main` (wajib sebelum UAT):**

```bash
git checkout main
docker compose stop app
bash $ALAT/pulihkan-backup-produksi.sh /srv/backup-produksi/trilogika_YYYYmmdd_HHMMSS.dump
bash $ALAT/verifikasi-penyamaran.sh                      # harus LULUS lagi
# ulangi langkah 11 (akun tim — database dibuat ulang) dan langkah 12 (4a + reconcile)
docker compose exec -T db psql -U trilogika -d postgres -c "DROP DATABASE trilogika_gagal_<stempel>;"   # setelah tidak diperlukan
```

Lakukan langkah 13 **sebelum** langkah 11 bila memungkinkan, agar akun tim cukup dibuat sekali.

## 14. Serah terima ke UAT

Isi [STAGING-SIAP-UAT.md](STAGING-SIAP-UAT.md) bersama Elva; UAT berjalan menurut [UAT.md](UAT.md) dan [UAT-AKRUAL-JANUARI-2027.md](UAT-AKRUAL-JANUARI-2027.md).
Review manusia (#140a) dicatat bersamaan dengan UAT.

## 15. Perawatan selama UAT

| Kebutuhan | Perintah (dari `/opt/fms-staging`) |
|---|---|
| Backup harian staging | layanan `backup` (langkah 6) → `./backups`, retensi `BACKUP_KEEP_DAYS`; cek: `docker compose logs --tail 3 backup` |
| Rekonsiliasi harian (cron) | `0 3 * * * cd /opt/fms-staging && docker compose run --rm --no-deps migrate npm run -s db:reconcile >> /srv/backup-staging/reconcile.log 2>&1` |
| Lihat log aplikasi | `docker compose logs -f app` (Ctrl+C untuk keluar) |
| Kode `main` diperbarui (deploy ke staging) | `git fetch origin && git checkout <SHA-baru> && docker compose build && docker compose up -d db app` → reconcile → smoke. Catat SHA. |
| Mengulang dari data bersih | langkah 9 → 10 → 11 → 12 |
| Mematikan staging setelah go-live | `docker compose down -v` (menghapus database staging) + hapus `/srv/backup-produksi` + matikan VPS. Data tersamar tetap dianggap rahasia. |

## 16. Bila ada masalah

| Gejala | Arti & tindakan |
|---|---|
| Skrip: `APP_URL … tidak memuat kata 'staging'` / `Penanda STAGING=ya tidak ada` | Pagar pengaman: Anda tidak di folder staging atau `.env` belum lengkap (langkah 5). |
| `pg_dump: server version mismatch` di log `backup` | Image dibangun dari kode sebelum hotfix U-6 (`main` < `cc7cecb`). `git log -1` harus ≥ `cc7cecb`, lalu `docker compose build && docker compose up -d backup`. |
| `pg_restore: unsupported version … in file header` | Arsip dibuat PostgreSQL yang lebih baru dari 16. Berhenti, laporkan (versi PostgreSQL produksi). |
| `Checksum arsip TIDAK cocok` | Berkas terpotong saat disalin. Salin ulang (langkah 8). |
| `sha256sum -c` manual: `/backups/…: No such file` | Normal untuk backup produksi (jalur di dalam kontainer). Bandingkan nilainya: `sha256sum <berkas>.dump` vs isi `<berkas>.dump.sha256`. |
| Setelah `git checkout` versi lain, migrasi tidak berubah | Image lama masih dipakai. `docker compose build` dulu (skrip pemulihan & rollback sudah melakukannya). |
| `.env: line N: …: command not found` | Nilai berspasi tanpa tanda kutip di `.env`. Beri tanda kutip. |
| Build berhenti/`Killed` | Memori kurang: pastikan swap aktif (langkah 3d) atau naikkan RAM VPS. |
| Halaman staging bisa dibuka dari luar jaringan tim | **Hentikan aplikasi** (`docker compose stop app`), perbaiki langkah 7, baru nyalakan lagi. |
