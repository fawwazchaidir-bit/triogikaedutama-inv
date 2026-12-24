# Runbook Staging → Produksi

Panduan langkah demi langkah menaikkan Financial Management System ke **staging** (server sungguhan, HTTPS, data uji/paralel), memverifikasinya,
menjalankan **uji paralel (UAT)**, lalu memutuskan **go-live**. Pelengkap [DEPLOYMENT.md](DEPLOYMENT.md) (referensi teknis) dan [UAT.md](UAT.md) (skenario uji).

> **Kejujuran status:** build produksi, mode *standalone* (isi image Docker), PDF/Excel pada build itu, skrip backup/restore/rekonsiliasi, dan `scripts/smoke.mjs`
> **telah dijalankan** di lingkungan pengembangan. **`docker build` / `docker compose up` belum pernah dijalankan** (tidak ada daemon Docker di sana) dan CI GitHub
> belum terlihat berjalan. Langkah 4 di bawah (build pertama di server) adalah pembuktian pertamanya — jalankan di staging, jangan langsung di produksi.
>
> **Pembaruan 23 Des 2026:** `docker compose build/up` dari nol, migrasi (database kosong dan salinan berskema lama), `db:reconcile`, smoke,
> penyamaran data pribadi, dan latihan rollback **telah dijalankan** di container uji — lihat [BUKTI-STAGING-2026-12-23.md](BUKTI-STAGING-2026-12-23.md)
> (dengan batasan jujurnya). Temuan: layanan `backup` dan `npm run db:restore` di image Docker gagal terhadap PostgreSQL 16 (USULAN U-6) —
> **diperbaiki di `main` oleh PR #18** (`cc7cecb`, keputusan #142; prosedur deploy produksi DEPLOYMENT.md §6a).
> Untuk server staging UAT buku akrual (#140) ikuti **[RUNBOOK-STAGING-UAT.md](RUNBOOK-STAGING-UAT.md)**.

## 0. Keputusan sebelum mulai

| Keputusan | Rekomendasi |
|---|---|
| Server | 1 VPS Ubuntu 22.04/24.04, ≥ 2 vCPU, 4 GB RAM, 40 GB SSD (PDF memakai memori saat dibuat). Lokasi Indonesia/Singapura. |
| Domain | Subdomain khusus, mis. `fms-staging.trilogikaedutama.id` (staging) dan kelak `fms.trilogikaedutama.id` (produksi). |
| Status data staging | **Anggap data staging dapat dibuang.** Saat go-live, buat database produksi **baru** dan input saldo awal pada tanggal cut-over (lihat §8). |
| Akses | Batasi ke IP kantor/VPN selama staging (contoh di `deploy/Caddyfile` / `deploy/nginx.conf`). Staging berisi data keuangan nyata bila UAT memakai transaksi sungguhan. |
| Pelaku | **Pemilik** (Anda, Administrator #1), **Administrator #2** (cadangan — wajib), **Finance Manager**, **Staf Administrasi Keuangan**, dan satu **penguji dari luar tim keuangan** (mencoba memecahkan). |

## 1. Persiapan server (sekali)

```bash
# Docker Engine + plugin compose (ikuti https://docs.docker.com/engine/install/ubuntu/), lalu:
sudo usermod -aG docker $USER && newgrp docker
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable     # port 3000 & 5432 TIDAK dibuka
timedatectl set-ntp true                                                    # jam akurat: TOTP & tanda tangan API bergantung padanya
sudo apt install -y caddy                                                   # atau nginx + certbot (deploy/nginx.conf)
```

DNS: arahkan A/AAAA domain ke IP server **sebelum** menyalakan proxy (sertifikat Let's Encrypt perlu itu).

## 2. Ambil kode

```bash
git clone <URL-repo> /opt/fms && cd /opt/fms
git checkout <tag-rilis>        # mis. v1.0.0-rc1; jangan men-deploy cabang kerja yang bergerak
```

## 3. Konfigurasi rahasia

```bash
cp .env.staging.example .env && chmod 600 .env
bash scripts/gen-secrets.sh      # cetak nilai acak → tempel ke .env; SIMPAN juga di pengelola rahasia (1Password/Bitwarden)
nano .env                        # isi APP_URL (https://…), ADMIN_EMAIL, MFA_REQUIRED_ROLES=ADMIN,FINANCE
```

Aturan emas: **`DATA_ENCRYPTION_KEY` yang hilang = seluruh rahasia 2FA tak terbaca.** Simpan salinannya **terpisah** dari backup database.
`INTEGRATION_MASTER_KEY` biarkan **kosong** selama integrasi website/Portal belum diuji di staging; isi (≥ 32 karakter, `openssl rand -hex 32`) hanya bila menguji integrasi web utama (§7.y dan [INTEGRASI-WEB-UTAMA.md](INTEGRASI-WEB-UTAMA.md) §11).
`APP_TIMEZONE` harus `Asia/Jakarta` (atau dikosongkan): **tidak dapat diubah** (keputusan #99, B-17) — aplikasi menolak menyala dengan zona lain karena trigger buku akrual di database memakai `Asia/Jakarta`. Bila `.env` staging berisi zona lain, perbaiki **sebelum** `docker compose up`; bila integrasi web utama dipakai, tanggal invoice/pembayaran FMS = tanggal `paidAt` di zona itu.

## 4. Build & jalankan

```bash
docker compose up -d --build      # db → migrate+seed (sekali) → app → backup harian
docker compose ps                 # migrate = Exited (0); db, app, backup = Up (healthy)
docker compose logs migrate | tail   # "Administrator dibuat: …" pada run pertama
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile && sudo nano /etc/caddy/Caddyfile   # ganti domain
sudo systemctl reload caddy
```

Bila `migrate` gagal: baca lognya (biasanya `ADMIN_PASSWORD` lemah/kosong pada run pertama, atau `POSTGRES_PASSWORD` berubah setelah volume dibuat — hapus volume **hanya** di staging: `docker compose down -v`).

## 5. Verifikasi otomatis (smoke test)

```bash
SMOKE_URL=https://fms-staging.trilogikaedutama.id node scripts/smoke.mjs
# lebih lengkap (menguji login, cookie Secure/HttpOnly/__Host-, logout) memakai akun uji:
SMOKE_URL=https://… SMOKE_EMAIL=admin@… SMOKE_PASSWORD='…' [SMOKE_TOTP_SECRET=…] node scripts/smoke.mjs
```

Harus berakhir **SMOKE TEST LULUS**. Yang diperiksa: kesehatan aplikasi+database, HTTPS & HSTS, header keamanan (CSP, nosniff, frame, referrer), halaman terlindungi
mengarahkan ke login, API menolak tanpa sesi (401), CSRF asal asing ditolak, login salah menjawab generik tanpa cookie, API integrasi tertutup, selisih jam server,
dan (bila akun diberikan) atribut cookie sesi + logout mencabut sesi. Peringatan `!` perlu dibaca; kegagalan `✘` = **hentikan**, perbaiki dulu.

## 6. Konfigurasi aplikasi (urutan penting)

1. Login Administrator → **ganti password sementara** (dipaksa) → peran wajib 2FA ⇒ diarahkan ke **Keamanan**: pindai QR, masukkan kode, **simpan 10 kode pemulihan di brankas** (bukan di komputer yang sama dengan ponsel).
2. Buat **Administrator #2** (Pengaturan → Pengguna) dan minta ia mengaktifkan 2FA; uji **Reset 2FA** satu kali (Admin #1 mereset Admin #2, lalu Admin #2 mengaktifkan lagi) agar prosedur pemulihan terbukti.
3. Buat **Finance Manager** dan **Staf Administrasi Keuangan**; Finance wajib 2FA. Ikuti [DEPLOYMENT.md §4](DEPLOYMENT.md) (identitas lembaga, penandatangan, cap, rekening, **penomoran** — periksa dulu bahwa 00434/00435 belum terpakai —, bagan akun, akun kas/bank + **saldo awal & tanggalnya**).
4. Pajak: lembaga **non-PKP → jangan menambahkan tarif PPN**. PPh dipotong pelanggan (mis. PPh 23) bila relevan — **tinjau dengan konsultan pajak**.
5. Jalankan `smoke.mjs` lagi dengan akun Finance (setelah 2FA aktif, sertakan `SMOKE_TOTP_SECRET`).
6. **Notifikasi desktop (opsional, disarankan):** `npm run push:keys` → isi `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` di `.env` → `docker compose up -d app`. Pastikan firewall server mengizinkan HTTPS **keluar** ke layanan push peramban (Chrome/Edge → `fcm.googleapis.com`, Firefox → `*.push.services.mozilla.com`, Edge/Windows → `*.notify.windows.com`, Safari → `*.push.apple.com`). Lalu tiap Finance Manager/Administrator: menu pengguna → **Notifikasi desktop** → *Aktifkan* → izinkan di peramban → *Kirim notifikasi uji* (lembar UAT bagian N). Tanpa kunci VAPID fitur mati total dan tidak mengganggu apa pun.

## 7. Backup & latihan pemulihan (WAJIB sebelum UAT dimulai)

Backup harian otomatis berjalan di kontainer `backup` → `./backups` (retensi 30 hari). **Salin ke luar server** (mis. `rclone`/`rsync` ke object storage atau komputer kantor terenkripsi) — jadwalkan di cron host:

```bash
30 3 * * *  rsync -a --delete-after /opt/fms/backups/ backup-user@host-lain:/backups/fms/ >> /var/log/fms-offsite.log 2>&1
```

Latihan pemulihan (ke database baru; **tidak menyentuh data berjalan**):

```bash
cd /opt/fms && set -a && . ./.env && set +a
docker compose exec db createdb -U trilogika trilogika_restore_check
LATEST=$(ls -t backups/trilogika_*.dump | head -1)
docker compose run --rm -v "$PWD/backups:/backups" \
  -e TARGET_URL="postgresql://trilogika:${POSTGRES_PASSWORD}@db:5432/trilogika_restore_check" \
  migrate npm run db:restore -- "/backups/$(basename $LATEST)"
docker compose run --rm -e DATABASE_URL="postgresql://trilogika:${POSTGRES_PASSWORD}@db:5432/trilogika_restore_check?schema=public" migrate npm run db:reconcile
docker compose exec db dropdb -U trilogika trilogika_restore_check
```

Lulus bila `db:reconcile` bersih. Pada data yang sudah berisi pembayaran lama, jalankan juga `docker compose run --rm migrate npm run db:audit-payments` (hanya-baca; memeriksa **semua** pembayaran dalam lima kelompok — tanpa akun, rekening mungkin salah, sebelum/tepat saldo awal, punya pembalikan/refund, mungkin sudah dicatat sebagai penerimaan lain — dengan hitungan jujur rekening terbukti vs belum terbukti dan status boleh/ditahan per akun tujuan), `… npm run db:audit-payments -- --invoice 01151` (pemeriksaan DP: rekening yang benar-benar menerima; apakah sudah termasuk saldo awal **masih harus dibuktikan Finance** — sebelum saldo awal = "perlu pemeriksaan"), `… npm run db:audit-payments -- --amount 8400` (cari sebuah nominal di pembayaran, refund, entri kas, transfer, mutasi bank, jurnal) dan `… npm run db:diagnose-reversals` (pembalikan atas pembayaran sebelum saldo awal **dan** pasangan pembayaran→pembalik beda hari, beserta saldo per tanggal vs mutasi bank). Simpan hasilnya sebagai bahan pemeriksaan Finance — **jangan** membalik/mencatat ulang pembayaran tersebut secara manual; pengaitan dan klasifikasi dilakukan Finance di aplikasi (Kas & Bank → Pemeriksaan pembayaran / Pembalikan perlu klasifikasi). Catat tanggal & hasilnya di [UAT.md](UAT.md). Rekonsiliasi harian: `docker compose run --rm migrate npm run db:reconcile` (jadwalkan di cron host; alarm bila ≠ 0).

### 7.x Menandai pembayaran uji coba sebagai "data uji — sudah diperiksa" (mis. invoice 00434)

Migrasi `20261125000000_payment_test_data_reviews` hanya membuat tabel jejak + pagar; **tidak menandai transaksi apa pun**. Urutan aman:

1. **Salinan dulu.** Pulihkan cadangan produksi ke database terpisah, jalankan `prisma migrate deploy` di sana, lalu `npm run db:audit-payments -- --invoice 00434` (hanya-baca). Keluaran harus memuat, untuk pembayaran 7 Nov: `akun pembalik: BELUM BERAKUN`, `invoice CANCELLED`, dan `data uji: MEMENUHI semua syarat server`. Bila ada syarat yang gagal, skrip menyebut penyebabnya (mis. pembalik ternyata sudah berakun) — **jangan** ditandai sebelum dijelaskan. Bagian "Data uji" di ringkasan harus `sudah ditinjau 0` sebelum Finance menandai.
2. **Produksi.** Jalankan migrasi, ulangi `db:audit-payments` (angka kelompok harus sama dengan sebelum migrasi).
3. **Finance Manager/Administrator** membuka **Kas & Bank → Pemeriksaan pembayaran**, mencari `00434`, klik **Tandai sebagai data uji — selesai diperiksa**, memeriksa isi dialog, mengisi alasan (contoh: *Transaksi uji coba awal. Tidak ada uang yang benar-benar diterima atau dikeluarkan. Pembayaran telah dibalik dan invoice dibatalkan dengan alasan contoh.*), mencentang pernyataan, lalu menyimpan.
4. **Verifikasi:** kartu *Tanpa akun* dan *Sebelum/tepat saldo awal* turun satu; transaksi tampil di **Sudah ditinjau (data uji)** dengan alasan/pengguna/waktu; `db:audit-payments` menunjukkan angka yang sama dengan halaman; `db:reconcile` tetap bersih (tidak ada angka pembukuan yang berubah). Keliru? **Buka kembali pemeriksaan** (alasan wajib) — keputusan lama tetap sebagai riwayat.

### 7.y Menyalakan buku akrual di staging untuk menguji integrasi web utama (kontrak v1.1)

Staging berada di **era kas** sampai 1 Januari 2027 (keputusan #68: `accrualStartDate` produksi = 2027-01-01). Aturan periode program pada integrasi web utama (`PROGRAM_PERIOD_REQUIRED`, pemetaan jadwal → periode baris, rencana pengakuan) hanya berlaku untuk invoice bertanggal ≥ `accrualStartDate`, jadi untuk mengujinya operator FMS menyalakan buku akrual dengan tanggal mulai di masa lampau. **Tidak ada layar maupun API untuk ini** — hanya SQL oleh operator yang memegang akses basis data staging (pola yang sama dipakai tes otomatis: `tests/helpers/accrual-era.ts`).

```sql
-- HANYA di staging, dan HANYA sebelum saldo awal akrual dikunci / sebelum ada periode akrual yang dibekukan.
-- Pilih tanggal <= tanggal bayar uji (paidAt) DAN <= tanggal go-live kredensial agar invoice uji berada di era akrual:
UPDATE company_settings SET "accrualStartDate" = DATE '2026-12-01' WHERE id = 1;

-- Kembali ke era kas (buku akrual belum aktif):
UPDATE company_settings SET "accrualStartDate" = NULL WHERE id = 1;
-- Atau kembali ke bawaan produksi (keputusan #68):
UPDATE company_settings SET "accrualStartDate" = DATE '2027-01-01' WHERE id = 1;
```

Syarat dan peringatan:

- **Jangan di produksi.** Produksi memakai 2027-01-01 dan tidak diubah lewat SQL. Trigger basis data menolak mengubah `accrualStartDate` bila saldo awal akrual sudah dikunci atau sudah ada foto penutupan akrual — staging yang dipakai UAT buku akrual (§8) sebaiknya memakai basis data uji terpisah.
- `APP_TIMEZONE` staging **harus `Asia/Jakarta`** (keputusan #99): `paidAt` uji dari web dihitung ke tanggal kalender WIB, dan trigger buku akrual memakai zona yang sama. Zona lain = aplikasi menolak menyala (`src/server/env.ts`, `src/instrumentation.ts`); jangan mencoba "menggeser" tanggal uji dengan zona waktu.
- Bagan akun harus memuat akun sistem buku akrual (1-1300, 2-1300, 2-1310, 4-1100, dst.); bila tidak, laporan akrual menjawab "Bagan akun belum siap" — terapkan bagan akun usulan (Pengaturan → Keuangan).
- Jangan mengunci saldo awal akrual atau menutup periode akrual di staging ini: itu mengunci `accrualStartDate` dan menutup jendela uji.
- Skenario uji era akrual dan hasil yang diharapkan: `docs/INTEGRASI-WEB-UTAMA.md` §17.6b dan §17.9. Hasil buku besar dapat dicocokkan dengan hitung tangan di §10.1 (saldo 1-1300, 2-1300, 4-1100, dan akun Midtrans pada **Laporan → Keuangan basis akrual**).
- **Jadwal go-live produksi (keputusan CEO #104, menggantikan ~~WI-2~~):** go-live **setelah tutup buku akrual Januari 2027 selesai dan PR #6 terpasang di produksi** (paling cepat Februari 2027). Akun kas Midtrans dibuat dengan **tanggal saldo awal ≥ 2027-01-01**, di luar pembekuan perubahan 23 Des 2026 – 5 Jan 2027 (#97). ~~Go-live ≥ 2027-01-01; akun dibuat sebelum Desember 2026 ditutup dengan tanggal saldo awal ≤ 2026-12-31.~~ Ini jadwal operasional, bukan batasan sistem (aturan "saldo awal akun < go-live" tetap ditegakkan sistem).
- Putuskan kebijakan pengakuan pendapatan per program (WI-1, keputusan CEO #115: pesanan tanpa jadwal ditolak ke Pengecualian sampai akuntan menandai produk `WEB-<id>` "diakui saat terbit") **sebelum** go-live — lihat kontrak §11. **Prosedur pesanan web pertama program tanpa jadwal (keputusan CEO #148, opsi A, tanpa kode):** pada era akrual pesanan **pertama** untuk program tanpa jadwal tertahan **sekali** di **Pengecualian integrasi** dengan alasan *Jadwal program tidak ada/tidak lengkap (era buku akrual)* (`PROGRAM_PERIOD_REQUIRED`); produk `WEB-<id>` tidak dapat dibuat lebih dulu (awalan `WEB-` dicadangkan) tetapi **tetap tersimpan** walau pesanannya ditolak. Administrator atau Finance Manager membuka **Produk**, mencari `WEB-<id>` program itu, **Edit** → **Pengakuan pendapatan (buku akrual)** = "Bukan program — diakui saat invoice terbit" → Simpan, lalu **Proses ulang** pada baris Pengecualian itu. **Cukup sekali per program**; pesanan berikutnya program itu langsung terbit. Uji di staging dengan kontrak §17.6b skenario 20–21 (setelah `accrualStartDate` dinyalakan, §17.9). Fitur "siapkan produk lebih awal" dapat diajukan setelah pembekuan (23 Des 2026 – 5 Jan 2027) bila prosedur ini memberatkan.
- **Status kartu `capture` (kontrak v1.2, keputusan CEO #113):** uji di staging bahwa pembayaran kartu berstatus `capture` hanya diterima bila `payment.midtrans.fraudStatus = "accept"` — `challenge`, `deny`, atau tanpa `fraudStatus` ditolak `422 FRAUD_NOT_ACCEPTED` dan muncul di **Pengecualian integrasi** (tombol Proses ulang akan menolak lagi; perbaikannya di web/Midtrans). `settlement` tanpa `fraudStatus` tetap diterima. Skenario 18a–18d di kontrak §17.6. Tim web harus mengisi `fraudStatus` dari `fraud_status` Midtrans (kontrak §9 butir 13) sebelum uji ujung ke ujung.
- **Akun penampung payment gateway (kontrak v1.2, keputusan CEO #108; R7-E2):** di staging, buat **lebih dulu akun bagan aset lancar BARU khusus Midtrans** (mis. `1-1210` "Midtrans (dalam penyelesaian)", jenis Aset, tanpa centang "dapat dipilih pada pencatatan kas manual"; **R7-F4:** bukan `1-1200 Bank` atau akun bagan rekening lain), lalu akun kas/bank **BARU khusus** "Midtrans (dalam penyelesaian)" yang memakai akun bagan itu (saldo awal 0, **belum ada transaksi**), lalu **Administrator** menetapkannya di **Pengaturan → Integrasi → Akun penampung payment gateway → Tetapkan akun penampung** sebelum memilihnya sebagai **Akun penerima pembayaran** kredensial. Sistem **menolak** rekening bank/kas biasa sebagai akun penerima (saat disimpan: `422`; saat pembayaran diproses: `409 ACCOUNT_NOT_CONFIGURED` → Pengecualian). Uji di staging: (1) pilih rekening bank biasa → ditolak; (1b) **R7-E2:** coba **tetapkan** rekening yang sudah berisi transaksi/saldo awal (mis. rekening bank staging) sebagai akun penampung → **ditolak `409`** dengan pesan "sudah dipakai: ada …" yang menyebut jenis jejaknya, tanpa penanda tersimpan; (1c) **R7-F4:** buat akun kas baru yang kosong tetapi pilih akun bagan `1-1200 Bank` (sama dengan rekening bank staging), lalu coba **tetapkan** → **ditolak `409`** (`CLEARING_ACCOUNT_SHARES_COA`; pesan "memakai akun bagan 1-1200 … bercampur" menyebut rekening yang berbagi), tanpa penanda tersimpan; nonaktifkan akun percobaan itu sesudahnya; (1d) **R7-G1 (arah balik):** sesudah akun Midtrans ditetapkan, coba **Tambah akun** kas/bank lain yang memakai **akun bagan Midtrans yang sama** (mis. `1-1210`) → **ditolak `422`** (pesan merah di bawah pilihan **Akun bagan akun**: "Dipakai akun penampung payment gateway … saldo akan bercampur (keputusan CEO #108). Buat akun bagan aset lancar BARU …"; tidak ada akun kas baru; hanya Administrator yang dapat mencobanya); (2) tetapkan akun Midtrans baru yang kosong **pada akun bagan baru khusus** → diterima dan dapat dipilih; (3) butir **Akun penerima = akun penampung** pada Kesiapan hijau; (4) kirim DP → saldo akun Midtrans bertambah, saldo bank biasa tidak. Skenario 18f di kontrak §17.6. Pencairan Midtrans ke BCA dicatat Finance sebagai **Transfer** (#108). Penanda tidak dapat dicabut selama kredensial aktif memakai akunnya.
- **Pagar penggunaan akun penampung (kontrak §8.5; paket R7-G3, keputusan CEO #145) — uji di staging setelah akun Midtrans ditetapkan sebagai akun penampung.** Dengan **Finance Manager** (atau Administrator) pada akun itu: (1) **Catat penerimaan lain** (uang masuk) kategori **4-2100** → tersimpan; kategori lain (mis. 4-2200) → ditolak `422`, pesan merah di bawah isian **Kategori** dan **Akun kas/bank** ("hanya kategori 4-2100 (uang masuk) atau 6-1800 (uang keluar) untuk selisih pencairan"); (2) **Catat pengeluaran** dari akun itu berkategori **6-1800** → tersimpan; kategori lain (mis. 6-1200) → ditolak; (3) **Pembayaran** manual pada invoice **asal website** (hasil uji web) → tersimpan; pada invoice **yang dibuat di sistem ini** → ditolak `422` (pesan di bawah **Diterima di**); (4) DP pada invoice lokal dengan **Diterima di** = akun penampung → **Ajukan untuk verifikasi** / **Setujui & terbitkan invoice** ditolak dengan pesan di dialog (tanpa galat kolom) yang menyebut **Edit draft** (staf) atau **Kembalikan ke staff** (Finance Manager); draft tetap draft; (5) **Transfer** Midtrans → BCA dan pembalikannya → tersimpan; (6) pembayaran baru dari web (mesin) tetap masuk 201; ~~refund dari akun itu dan pembalikan pembayaran tetap lolos;~~ **[Koreksi tahap 5, 24 Des 2026]** refund invoice **web** dari akun itu dan pembalikan pembayaran tetap lolos; refund invoice **lokal** yang dibayar keluar dari akun itu ditolak `422` (pesan merah di bawah *Dibayar dari*; keputusan CEO #155, melengkapi #145), sedangkan refund yang sama dari rekening bank lolos; refund khusus PPh (uang 0) tidak dipagari; (7) **Pengaturan → Keuangan → Akun kas & bank → Edit** akun Midtrans: ubah **Saldo awal** atau **Tanggal saldo awal** → ditolak `422` (teks di bawah isian itu); ubah **Nama** atau **Catatan** (formulir tetap mengirim saldo awal dan tanggal yang sama) → tersimpan; (8) **kontrol:** rekening bank biasa tidak terpengaruh (semua kategori, invoice lokal, dan ubah saldo awal tetap seperti dulu). Setelah **Cabut penanda** (alasan wajib; ditolak selama kredensial aktif memakai akun itu) akun kembali bebas. Pagar hanya di layanan: UI tidak difilter (penolakan muncul saat **Simpan**). Dites di `tests/integration/integration-clearing-fence.test.ts` dan `tests/unit/clearing-fence.test.ts`; panduan Bab 18, 20, 29, dan lampiran memuat pesannya.
- **Termin invoice web (kontrak v1.2, temuan audit P7-5):** jatuh tempo invoice otomatis = tanggal invoice + termin — kredensial tanpa termin memakai **Pengaturan → Perusahaan & dokumen → Ketentuan pembayaran default** (mis. 4 hari kalender); Administrator dapat mengisi **Termin pembayaran invoice** pada kredensial (0–365 hari kalender). Uji di staging: kirim DP lalu buka **Laporan → Daftar Piutang**: invoice **tidak** berstatus terlambat pada hari terbit sampai tepat hari jatuh tempo, dan baru terlambat 1 hari sesudahnya; DP pada Pengaturan bawaan 4 hari yang diterbitkan Senin jatuh tempo Jumat (kalender). Termin tidak mempengaruhi buku kas maupun akrual.
- **Pengaman PKP (kontrak v1.2, keputusan CEO #110):** profil pajak staging harus **non-PKP** (Pajak → Ubah profil pajak, hanya Administrator; PKP tidak dicentang). Bila tercentang, setiap pesanan web **baru** ditolak `422 TAX_PROFILE_MISMATCH` dan masuk **Pengecualian integrasi**; setelah dikoreksi, **Proses ulang** menerbitkannya. Skenario 18e di kontrak §17.6 menguji ini — kembalikan profil ke non-PKP setelah uji. Produksi wajib `isPkp = false` (catatan #110).
- **Pencocokan settlement harian (kontrak v1.2 §8.12; keputusan CEO #113, #107(1), #117) — uji di staging dengan berkas NYATA.** Pelaksana **Alfina Nur Atika** (Administrator), cadangan **Elva Aditya** (Finance Manager). Langkah: (1) buat satu-dua pembayaran uji dari sandbox Midtrans lewat web staging sehingga sampai ke FMS; (2) di dashboard Midtrans unduh **laporan settlement (CSV)** yang memuatnya — **jangan dibuka lalu disimpan ulang di spreadsheet**; (3) **Pencocokan settlement → Impor laporan settlement** → pilih berkas → **Pratinjau**: pastikan kolom **Order ID** dan **Nominal bruto** terdeteksi benar (kolom nominal bersih/biaya tidak dipakai), baris ditolak = 0 atau dapat dijelaskan; (4) **Impor ke FMS**: pembayaran uji berstatus **Cocok**; ubah satu nominal di salinan berkas → **Selisih** dengan alasan yang jelas; impor ulang berkas yang sama → **ditolak**; (5) uji **Elva** (Finance Manager) membuka halaman dan mengimpor; (6) bila judul/format tidak dikenali, kirim **hanya baris judul** ke tim teknis (alias kolom ditambahkan). **Format CSV di FMS masih asumsi** (§14c): lulus tidaknya langkah ini adalah **syarat go-live** — jangan dianggap teruji sebelum dilakukan dengan berkas nyata. Lonceng (**N pembayaran web belum dicocokkan lebih dari 2 hari**, **N selisih settlement belum ditinjau**) dan ringkasan notifikasi desktop harian (kategori **Pencocokan settlement Midtrans**, hanya bila VAPID terpasang) diterima Administrator **dan** Finance Manager, bukan Staf dan bukan pengguna sistem. **Catatan tinjauan (R7-E8, keputusan #121):** pada pembayaran uji yang Selisih atau Belum dicocokkan klik **Tinjau**, tulis alasan ≥ 5 karakter → badge **Ditinjau** muncul, status tidak berubah, dan butir lonceng turun tepat satu; impor laporan yang mengubah alasannya → **Belum ditinjau** lagi dan lonceng menyala lagi; Staf tidak melihat tombolnya. **Mengimpor ulang laporan lama tidak membersihkan lonceng.** **ID transaksi pada rincian lengket (R7-G2, T3-2):** pada pembayaran yang Selisih karena refund dan sudah ditinjau, impor berkas yang memuat refund dengan **ID transaksi berbeda** (status dan nominal sama) → baris ditulis ulang, rincian di halaman berakhir dengan `, ID transaksi "…"` yang baru, badge **Belum ditinjau**, lonceng menyala lagi; impor berkas yang memuat refund yang **sama** (ID sama; baris atau tanggal lain) → tidak ada yang berubah.
- **Bukti webhook server Midtrans (keputusan CEO #105; penanggung jawab sisi web = CEO, #106).** Sebelum go-live, **di staging dan disaksikan Administrator (Alfina Nur Atika)**: tunjukkan bahwa status bayar yang sampai ke FMS berasal dari **webhook server Midtrans**, bukan hanya callback browser. Uji: transaksi sandbox dengan **browser ditutup sebelum redirect** → pembayaran tetap sampai ke FMS; tunjukkan log webhook di server web, baris outbox web, dan invoice/pembayaran di FMS staging dengan `externalId` sama; uji juga kartu `capture` dengan `fraud_status` selain `accept` (harus berhenti di Pengecualian `FRAUD_NOT_ACCEPTED`). Hasil dicatat tertulis (tanggal, penguji, saksi); paraf diisi oleh yang bersangkutan sendiri.
- **Syarat go-live #107 (bila salah satu belum berjalan, integrasi tidak go-live):** (1) pencocokan harian berjalan (butir di atas); (2) **Finance Manager meninjau daftar invoice otomatis mingguan** — jadwal tetap, SOP di kontrak §8.12 butir 4; (3) **kotak Pengecualian integrasi bersih sebelum tutup buku** — sejak R7-E3 (#123) **ditegakkan sistem**: pengecualian `OPEN` bertanggal bayar ≤ akhir bulan memblokir tutup buku (selesaikan lewat Proses ulang atau Tandai selesai beralasan; tidak dapat diakui), dan pembayaran web SELISIH / belum dicocokkan > 2 hari yang belum diberi catatan tinjauan muncul sebagai peringatan (jangan diakui begitu saja; uji di staging: satu pengecualian `OPEN` menolak tutup buku, lolos setelah Tandai selesai); peninjau harian kotak Pengecualian = **Alfina Nur Atika**, cadangan **Elva Aditya** (#117). Panduan operasional: Bab 20 (Administrator) dan Bab 29 (Finance Manager).
- **Pra-deploy PR #7: produk berkode `WEB-<angka>` yang BUKAN buatan integrasi wajib KOSONG (audit ulang P7R-5, R7-E6).** Integrasi membuat dan memperbarui produk `WEB-<id program>` sendiri; bila di produksi sudah ada produk buatan manusia berkode `WEB-17`, pesanan web pertama untuk program 17 **mengambil alih**-nya (nama dan harga default ditimpa). Setelah PR #7 terpasang, kode `WEB-<angka>` juga terkunci dan awalan `WEB-` dicadangkan, jadi perbaiki **sebelum deploy**: jalankan skrip hanya-baca `psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-produk-web.sql` pada **produksi** (dan pada staging yang berisi salinan data produksi). Bagian 1 keluaran **harus kosong**; bila ada baris, Administrator mengganti kode produk itu (Produk → Ubah, mis. `WEB-17` → `PRG-17`; invoice lama tidak berubah) lalu menjalankan skrip lagi sampai kosong. Pembeda "buatan integrasi" = audit `product.create` oleh pengguna sistem integrasi (`actorEmail` `api:<keyId>`); keterbatasannya ada di kepala skrip. Skrip ini bagian dari checklist go-live (kontrak §11) dan catatan rilis §7 butir 0b; dites di `tests/integration/pra-deploy-produk-web-sql.test.ts`.
- **Pra-deploy PR #7: pekerja retensi data pribadi terpasang dan satu kali dijalankan (keputusan CEO #120, R7-E7) — WAJIB sebelum go-live.** Langkah di server (staging dahulu, lalu produksi): (1) `npm run -s db:integration-retention -- --dry-run` (hanya melaporkan, tanpa menulis; pada database baru hasilnya `0` dan `0`); (2) pasang **cron harian 02:30** (baris siap salin di [DEPLOYMENT.md](DEPLOYMENT.md) bagian 5b; bukan 01:30 backup dan 02:00 rekonsiliasi), dengan log `/var/log/trilogika-integration-retention.log`; (3) jalankan sekali tanpa `--dry-run` atau tunggu run pertama, lalu `npm run -s db:integration-retention -- --status` harus keluar **kode 0 (OK)** dan **Audit Log** (Aksi awalan `integration.retention`) memuat satu baris per run; (4) di staging yang sudah berisi pengecualian uji: setelah pengecualian ditutup lebih dari 90 hari (atau dengan menjalankan skrip pada salinan data), nama/email/telepon/instansi pada barisnya tampil `[dikaburkan]` sedangkan ID pesanan, nominal, dan program tetap, dan baris yang masih **Menunggu penanganan** tidak berubah. Pemeriksaan `--status` dipasang sebagai pemantauan (kode 3 = belum pernah / gagal / lebih tua dari 36 jam). Dites di `tests/integration/integration-retention.test.ts` (hitung tangan 90 hari / 7 hari, SQL langsung, idempoten, dry-run, audit, replay kunci kedaluwarsa, sidik buku identik).
- **Profil pajak produksi (#110):** sebelum go-live, `isPkp = false` di pengaturan perusahaan **produksi**; bukti konfirmasi konsultan pajak dilampirkan tertulis bersama pengesahan 15 Jan 2027 (#96).
- **Tidak ada tanggal go-live di dokumen ini.** Yang ada hanya **syarat** (kontrak §11): go-live setelah tutup buku akrual Januari 2027 selesai dan PR #6 terpasang di produksi (#104), seluruh checklist terpenuhi, dan merge PR #7 melalui #98. Tanggal ditetapkan CEO/Administrator kemudian dan diisi sebagai **Tanggal go-live** kredensial.

## 8. Uji paralel (UAT) — 2 sampai 4 minggu

Jalankan sistem baru **berdampingan** dengan proses lama (Word/Excel). Prinsip: **proses lama tetap dokumen resmi**, sistem baru dibuktikan angkanya sama.
Skenario uji, kriteria lulus, dan lembar rekonsiliasi mingguan ada di **[UAT.md](UAT.md)**. Ringkasnya:

| Minggu | Fokus |
|---|---|
| 0 | Smoke test, 2FA seluruh pengguna, latihan pemulihan, skenario P0 (UAT.md §A–§C) |
| 1 | Input transaksi nyata paralel; bandingkan PDF dengan Word; rekonsiliasi mingguan #1 |
| 2 | Pengeluaran, pembayaran sebagian/DP, rekonsiliasi bank, laporan; rekonsiliasi mingguan #2 |
| 3 | Tutup buku bulan uji, pajak, pembalikan/koreksi, serangan sederhana oleh penguji luar |
| 4 | Latihan insiden (ponsel hilang, restore), keputusan go/no-go |

## 9. Kriteria go-live (semua harus terpenuhi)

- [ ] Seluruh skenario **P0** di UAT.md lulus; temuan **P1** terselesaikan atau diterima tertulis oleh pemilik.
- [ ] **Dua minggu berturut-turut** rekonsiliasi mingguan tanpa selisih yang tak terjelaskan (invoice, pembayaran, saldo kas/bank, piutang).
- [ ] `db:reconcile` bersih setiap hari selama UAT; backup harian ada & **sudah tersalin keluar server**; **latihan restore berhasil** (§7).
- [ ] Semua Administrator & Finance Manager: **2FA aktif + kode pemulihan tersimpan**; ada ≥ 2 Administrator; prosedur Reset 2FA pernah dicoba.
- [ ] PDF invoice/kwitansi dicetak dan **disetujui pemilik** terhadap dokumen referensi; nomor invoice berikutnya dikonfirmasi.
- [ ] **Konsultan pajak** meninjau konfigurasi pajak & laporan pajak (aplikasi bukan SPT).
- [ ] `smoke.mjs` LULUS pada URL produksi; HTTPS+HSTS; port 3000/5432 tidak terbuka dari luar (`nmap` dari komputer lain).
- [ ] Rencana **cut-over** tertulis: tanggal, siapa input saldo awal, kapan proses lama dihentikan, siapa dihubungi saat masalah.
- [ ] **Integrasi web utama** (hanya bila diaktifkan; **terpisah** dari go-live FMS): seluruh checklist di [INTEGRASI-WEB-UTAMA.md §11](INTEGRASI-WEB-UTAMA.md) terpenuhi — termasuk bukti webhook server Midtrans (#105), UAT impor settlement dengan berkas nyata (#113), pencocokan harian + tinjauan mingguan + kotak Pengecualian bersih (#107), **pekerja retensi data pribadi harian terpasang dan sehat (#120; `db:integration-retention -- --status` = OK)**, dan profil pajak non-PKP (#110). Dokumen ini tidak menetapkan tanggalnya.

## 10. Cut-over ke produksi

1. Server/domain produksi disiapkan dengan langkah §1–§7 (rahasia **baru**, bukan salinan staging).
2. Database **baru**; seed Administrator; input **saldo awal akun kas/bank** (pada tanggal cut-over), saldo piutang berjalan sebagai invoice awal bila perlu, dan nomor invoice berikutnya.
3. Smoke test, 2FA seluruh pengguna, latihan restore singkat.
4. Hentikan proses lama pada tanggal yang disepakati; arsipkan berkasnya (read-only).
5. Dua minggu pertama: `db:reconcile` & pemeriksaan saldo bank tiap hari; pemilik meninjau Audit Log mingguan.

## 11. Operasional rutin & rollback

| Tindakan | Perintah |
|---|---|
| Lihat log | `docker compose logs -f app` (log berputar 10 MB × 5) |
| Upgrade | backup → `git fetch && git checkout <tag-baru>` → `docker compose up -d --build` (migrasi otomatis) → `smoke.mjs` → `db:reconcile` |
| Migrasi `20261113000000_bank_claim_hardening` | Menambah nilai enum `ARCHIVED` pada status rekening koran, 3 kolom nullable arsip (+ FK) pada `bank_statements`, memperbarui aturan nilai `bank_statements_values` (menambah cabang ARCHIVED; baris lama DRAFT/FINALIZED tetap memenuhinya), dua trigger baru (`trg_cash_entries_claim_unique`: satu entri aktif per baris mutasi; `trg_bank_matches_origin`: entri dari mutasi hanya ke baris asalnya) dan memperbarui `trg_bank_statements_insert`/`trg_bank_statements_guard` (arsip, finalisasi diblokir pengajuan menunggu, hapus diblokir entri terikat). Data lama tidak disentuh (diuji: migrasi penuh pada database kosong → `migrate status` "up to date", tanpa drift, 23/23 migrasi tercatat dengan checksum cocok berkas; salinan DB berisi data uji E2E dikembalikan ke skema lama lalu dimigrasi — 30 tabel, jumlah baris dan checksum isi identik sebelum/sesudah, skema identik dengan migrasi penuh; pengaman append-only, entri aktif kedua per baris, hapus draft ber-entri, finalisasi dengan pengajuan menunggu, dan pencocokan ke baris selain asal tetap/semua menolak pada DB hasil migrasi itu); kompatibel mundur untuk pembacaan. Urutan: backup → migrasi otomatis → aplikasi baru. Setelah deploy jalankan skenario E8–E16 di [UAT.md](UAT.md), termasuk dua pengguna bersamaan. |
| Migrasi `20261112000000_cash_entry_bank_line` | Menambah 1 kolom nullable `cash_entries.bankLineId` + 2 indeks (satu unik parsial: satu pengajuan menunggu per baris mutasi) dan memperbarui fungsi pengaman `trg_cash_entries_guard` (tautan baris tidak boleh berubah saat keputusan). Data lama tidak disentuh (diuji pada salinan DB berisi 18 entri: jumlah, total, dan checksum identik; pengaman append-only tetap menolak UPDATE). Kompatibel mundur. |
| Migrasi `20261111000000_payment_request_key` | Hanya **menambah** 3 kolom nullable + 1 indeks unik pada `payments`; pembayaran lama tidak disentuh (uji pada salinan DB: jumlah, total, dan checksum baris identik). Kompatibel mundur: aplikasi versi lama tetap berjalan pada skema ini. Urutan: backup → migrasi (otomatis oleh layanan `migrate`) → aplikasi baru. Setelah deploy: catat satu pembayaran uji, kirim ulang → harus tetap 1 pembayaran (uji manual di [UAT.md](UAT.md)) |
| Migrasi `20261114000000_transfer_tax_idempotency` | Hanya **menambah** 3 kolom nullable + 1 indeks unik pada `cash_transfers` dan pada `cash_entries` (ID permintaan anti-ganda transfer & setoran pajak) dan memperbarui `trg_cash_entries_guard` (kolom baru tidak boleh berubah saat keputusan). Data lama tidak disentuh; kompatibel mundur (aplikasi lama mengabaikan kolom baru). Setelah deploy: jalankan D7–D12 di [UAT.md](UAT.md). |
| Migrasi `20261115000000_request_tombstones` | Hanya **menambah** tabel append-only `request_tombstones` (jejak ID permintaan pengajuan entri kas yang dibatalkan) dan satu trigger pada `cash_entries` (menolak ID yang pernah dibatalkan). Data lama tidak disentuh; kompatibel mundur. Setelah deploy: jalankan D14–D19 di [UAT.md](UAT.md), terutama D16 (dibatalkan lalu dikirim ulang). |
| Migrasi `20261116000000_cash_entry_correction_id` | Menambah 1 kolom nullable `cash_entries.correctionId` (penanda pasangan pembalik+pengganti hasil Koreksi) dan memperbarui `trg_cash_entries_guard` (kolom itu tidak boleh berubah). Data lama tidak disentuh; kompatibel mundur. Diuji: migrasi penuh pada database kosong → `migrate status` "up to date", tanpa drift (27/27 migrasi). Setelah deploy: jalankan E11 (b), E12, E17, E22 di [UAT.md](UAT.md). |
| Migrasi `20261117000000_payment_refund` | Menambah nilai enum `REFUND` pada `PaymentEntryType`, kolom nullable `payments.refundsPaymentId` (+ FK `RESTRICT` + indeks), membangun ulang CHECK `payments_entry_shape` (cabang REFUND; PAYMENT/REVERSAL lama tetap memenuhinya) dan mengganti `trg_payments_reversal_check` (cabang REFUND: asal harus PAYMENT pada invoice yang sama, belum dibalik, cap kumulatif uang/PPh/PPN; pembalikan ditolak bila sudah di-refund). Pembayaran lama tidak disentuh; kompatibel mundur untuk pembacaan. Karena `ADD VALUE` enum tidak dapat dipakai dalam transaksi yang sama, CHECK membandingkan `entryType::text`. Diuji (bersama 20261116): database kosong → `migrate deploy` + `migrate status` + `migrate diff` tanpa drift, katalog memuat enum/CHECK/FK/indeks/trigger baru; **salinan DB berisi data** (16 invoice, 13 pembayaran, 16 entri kas, 4 transfer) dikembalikan ke skema lama lalu dimigrasi — 31 tabel: jumlah baris dan checksum isi kolom lama **identik** sebelum/sesudah, skema identik dengan migrasi penuh dan dengan `schema.prisma`; pada DB hasil migrasi itu refund bernilai positif, tanpa pembayaran asal, melebihi sisa, pembalikan setelah refund, serta UPDATE/DELETE refund semuanya ditolak, refund sah diterima, dan seluruh baris PAYMENT/REVERSAL lama tetap memenuhi aturan baru. Setelah deploy: jalankan R1–R12 di [UAT.md](UAT.md). |
| Migrasi `20261118000000_refund_reversal_withholding_only` | Menambah nilai enum `REFUND_REVERSAL` (pembalikan refund yang salah catat), membangun ulang CHECK `payments_entry_shape` (REFUND boleh bernilai uang 0 bila PPh dibatalkan; cabang baru REFUND_REVERSAL) dan mengganti `trg_payments_reversal_check` (cermin persis refund, pembayaran boleh dibalik bila semua refund-nya sudah dibalik, akun kas aktif hanya diperiksa bila ada uang). Baris lama tidak disentuh; kompatibel mundur untuk pembacaan. Diuji: database kosong → `migrate deploy` (28/28) + `migrate status` + `migrate diff` tanpa drift, lalu tes refund (50 tes) dijalankan terhadap DB itu; **salinan DB berisi data** (13 pembayaran, 16 invoice, 16 entri kas, 4 transfer) dikembalikan ke skema sebelum 20261116 lalu dimigrasi tiga langkah — 31 tabel: jumlah baris dan checksum isi kolom lama **identik**, skema identik dengan migrasi penuh dan `schema.prisma`; pada DB hasil migrasi itu refund sah, pembalikan refund cermin, pembalikan refund tak-cermin, pembalikan kedua, pembalikan pembayaran saat refund berlaku, refund uang 0 + PPh 0, serta UPDATE/DELETE semuanya berperilaku sesuai aturan. Setelah deploy: jalankan R13–R15 di [UAT.md](UAT.md). |
| Verifikasi migrasi (wajib sebelum UAT & setiap upgrade) | Pada database kosong terpisah: `prisma migrate deploy` → `prisma migrate status` ("Database schema is up to date") → `prisma migrate diff --from-url <db> --to-schema-datamodel prisma/schema.prisma --exit-code` (tanpa drift) → kueri katalog memastikan trigger/fungsi/indeks/batasan ada → jalankan `npm test` dan E2E terhadap database itu. **Jangan menyunting berkas migrasi yang sudah pernah diterapkan** (checksum di `_prisma_migrations` tidak cocok lagi); buat migrasi baru. Penyesuaian manual (`ALTER`) pada database uji tidak dianggap bukti: bangun ulang dari migrasi. |
| Retensi data pribadi integrasi (#120) | Harian lewat cron (DEPLOYMENT.md bagian 5b). Cek: `npm run -s db:integration-retention -- --status` (0 = OK; 3 = belum pernah/gagal/> 36 jam). Percobaan: `-- --dry-run` (hanya melaporkan). Log: `/var/log/trilogika-integration-retention.log`. Jejak: Audit Log, Aksi awalan `integration.retention` |
| **Rollback** | Migrasi bersifat maju: `docker compose down` → pulihkan backup sebelum upgrade (`CONFIRM_RESTORE=yes … db:restore`) → `git checkout <tag-lama>` → `docker compose up -d --build` |
| Pengguna terkunci 2FA | Administrator lain: Pengaturan → Pengguna → **Reset 2FA** |
| **Satu-satunya** Administrator terkunci | Darurat lewat server: `docker compose exec db psql -U trilogika trilogika_invoice -c "UPDATE users SET \"twoFactorEnabled\"=false, \"twoFactorSecretEnc\"=NULL, \"twoFactorEnabledAt\"=NULL, \"twoFactorLastStep\"=NULL WHERE email='…'; DELETE FROM two_factor_recovery_codes WHERE \"userId\"=(SELECT id FROM users WHERE email='…');"` — catat di buku insiden. Hindari dengan memiliki Admin #2. |
| Dugaan kebocoran | Cabut sesi (nonaktifkan lalu aktifkan pengguna), ganti password, Reset 2FA, periksa Audit Log; bila rahasia server bocor: ganti `POSTGRES_PASSWORD` (dan ubah di database), jangan ganti `DATA_ENCRYPTION_KEY` tanpa mereset 2FA seluruh pengguna |

## 12. Yang BELUM terbukti (jujur)

- `docker compose up -d --build` pertama di server (lihat catatan di atas) — kemungkinan masalah: izin folder `./backups`, nama proyek/volume, versi plugin compose. *(23 Des: terbukti di container uji, belum di VPS; layanan `backup` gagal — U-6, diperbaiki PR #18 / #142.)*
- Perilaku di balik proxy sungguhan (IP asli, HSTS, redirect) — diverifikasi oleh `smoke.mjs` dan §9, bukan oleh tes otomatis.
- Beban nyata: dirancang untuk puluhan pengguna; belum diuji beban.
- Kecocokan tata letak PDF di mesin cetak/PDF-viewer Anda — nilai oleh pemilik.
