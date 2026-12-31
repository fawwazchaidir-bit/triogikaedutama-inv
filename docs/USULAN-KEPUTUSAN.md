# Usulan Keputusan (dari sesi developer)

> **Aturan (#98a):** sesi developer **tidak** mencatat keputusan di `BUSINESS-DECISIONS.md` atau `RENCANA-AKRUAL.md` §1. Usulan ditulis di sini,
> lalu developer berhenti dan menunggu jawaban CEO. Jawaban dicatat oleh CEO atau sesi audit. Kolom *Status* diperbarui setelah dijawab; teks usulan
> tidak diubah (koreksi dicoret dan diberi rujukan).

| No | Tanggal | Topik | Status |
|---|---|---|---|
| U-1 | 21 Des 2026 | #17 zona waktu bertentangan dengan B-17 | ~~Menunggu CEO~~ **Disetujui CEO 21 Des 2026: opsi A (#17: "Tidak dapat diubah (B-17)")** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) → **dicatat sebagai #99 oleh sesi audit, 21 Des 2026** |
| U-2 | 21 Des 2026 | Urutan kode akun pada hash foto (C-18) — pengesahan perubahan `period-hash.ts` | ~~Menunggu CEO~~ **Disetujui CEO 21 Des 2026: opsi A (sahkan urutan hash code unit C-18)** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) → **dicatat sebagai #100 oleh sesi audit, 21 Des 2026** |
| U-3 | 21 Des 2026 | Selisih PPN > Rp1 setelah nota kredit pada invoice berpembayaran lama: galat atau peringatan `db:reconcile` | ~~Menunggu CEO~~ **Dijawab CEO 21 Des 2026: opsi A (tetap GALAT)** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) → **dicatat sebagai #101 oleh sesi audit, 21 Des 2026** |
| U-4 | 21 Des 2026 | R6-B1: penyesuaian berbatas mode pada 7 berkas test integrasi lama + 2 skip beralasan (perluasan pengecualian §2.4 #90(b)) | **Disetujui CEO 21 Des 2026: opsi A** — dicatat sesi audit sebagai **#103** |
| U-5 | 21 Des 2026 | P6-8: kolom nota kredit laporan Piutang/Jatuh Tempo pada paket PR #5 (`7a7d490`) — kolom CSV bergeser dua kali bila PR #5 di-deploy terpisah | ~~Menunggu CEO~~ **Disetujui CEO 22 Des 2026: opsi A** — dicatat sesi audit sebagai **#118** |
| U-6 | 23 Des 2026 | Klien PostgreSQL 15 di image Docker vs server PostgreSQL 16: layanan `backup` gagal dan `npm run db:restore` (Docker) tidak dapat membaca arsip PostgreSQL 16 | **Menunggu CEO** — ~~cek status backup produksi~~ **dicek 23 Des: backup produksi sehat karena `Dockerfile` di server ditambal lokal (tidak ada di repo); lihat pembaruan di U-6** → **ditangani PR #18, merge `cc7cecb` (keputusan #142, 23 Des 2026); salinan luar server: PR #19 (#141)** |
| U-7 | 23 Des 2026 | Penyamaran data pribadi staging: sisa risiko nama di teks bebas yang tidak terhubung ke data pelanggan/pemasok | **Menunggu CEO** |
| U-8 | 28 Des 2026 | Deploy produksi 6 Jan 2027: gabungan PR #5 + PR #6 | **Dipilih CEO 28 Des 2026: opsi A (gabungan)** → **dicatat sesi audit sebagai #157; tanggal direvisi menjadi 5 Jan 2027 (#159)** |
| U-9 | 28 Des 2026 | Cakupan UAT sebelum 6 Jan dan syarat paralel dua minggu (UAT.md §J) | **Disetujui CEO 28 Des 2026: opsi A** → **dicatat sesi audit sebagai #160** |
| U-10 | 28 Des 2026 | Tenggat dan isi pengesahan akuntan & konsultan pajak pada deploy gabungan | **Disetujui CEO 28 Des 2026: opsi A** → **dicatat sesi audit sebagai #161 (#83 paling lambat 4 Jan 2027)** |
| U-11 | 28 Des 2026 | Pemeriksa independen untuk pencocokan akrual Januari | **Disetujui CEO 28 Des 2026: opsi A** → **dicatat sesi audit sebagai #162** |
| U-12 | 28 Des 2026 | Alat deploy gabungan versi Docker (`scripts/deploy/deploy-gabungan.sh`) | **Diterima audit dan dipilih CEO 28 Des 2026: `671550a` apa adanya** → **dicatat sesi audit sebagai #158** |

---

## U-1 · #17 "Ubah `APP_TIMEZONE`" bertentangan dengan B-17 (R6-A3, temuan A-03)

**Pertanyaan.** Keputusan #17 (zona waktu) menulis di kolom *Cara mengubah*: "Ubah `APP_TIMEZONE`". Sejak P1 B-17 (PR #6), aplikasi **menolak
start** bila `APP_TIMEZONE` diisi selain `Asia/Jakarta` (`src/server/env.ts`), karena trigger buku akrual di database meng-hard-code
`Asia/Jakarta` untuk tanggal batal invoice (migrasi `20261213000000`, `20261214000100`). Petunjuk #17 kini tidak dapat diikuti.

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Kolom *Cara mengubah* #17 menjadi: *"Tidak dapat diubah (B-17); aturan buku akrual di database memakai Asia/Jakarta."* | Dokumen keputusan sesuai perilaku aplikasi; tidak ada perubahan kode |
| B | Biarkan #17; B-17 dicabut | Trigger akrual harus dibuat mengikuti zona aplikasi (migrasi baru) — pekerjaan baru, tidak boleh masuk PR #6 (#98c) |

**Rekomendasi developer:** opsi A. Perusahaan hanya beroperasi di WIB; mengubah zona waktu setelah buku akrual berjalan akan menggeser tanggal batal
invoice di sekitar tengah malam ke bulan lain.

**Jawaban CEO:** "U-1 dan U-2 setuju" — disampaikan langsung oleh CEO di sesi developer, 21 Des 2026 → **opsi A (#17: "Tidak dapat diubah (B-17)")**. Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit.

---

## U-2 · Pengesahan perubahan urutan hash foto C-18 (R6-A4, temuan A-05(c))

**Pertanyaan.** P2 C-18 (PR #6) mengganti cara mengurutkan kode akun saat menghitung hash foto penutupan (buku kas & buku akrual) dan foto saldo
awal akrual: dari `localeCompare` (bergantung locale server) menjadi urutan *code unit* (`byCode` di `src/server/services/period-hash.ts`).
Fungsi ini juga dipakai foto **buku kas**, sehingga menyentuh aturan main RENCANA §2 butir 4 ("hash foto semua periode tertutup tetap cocok").
Perubahan ini belum punya nomor keputusan.

**Bukti hash tersimpan tetap cocok** (laporan audit PR #6 §5, "C-18 (urutan hash)"):
- untuk kode berformat `d-dddd`, urutan baru identik dengan `localeCompare` ~~(diuji 600 ribu pasang acak; `tests/unit/p2-c18-hash-order.test.ts`)~~ (koreksi: diuji **auditor** 600 ribu pasang acak — laporan audit §5; test repo `tests/unit/p2-c18-hash-order.test.ts` memakai sampel ±2.400 kode);
- validasi bagan akun memaksa format `d-dddd`, sehingga semua kode yang ada mengikuti format itu;
- skrip `scripts/sql/pra-deploy-c18-kode-akun.sql` menjadi **penghenti keras** bila ada kode di luar format itu (DEPLOYMENT §7.4 blok 0.2 (4));
- sesudah deploy, `npm run db:reconcile` memverifikasi semua foto kas, saldo awal, dan foto akrual.

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Sahkan C-18 sebagai keputusan baru: urutan hash = code unit; syarat: skrip pra-deploy C-18 kosong dan `db:reconcile` cocok setelah deploy | Hash tidak lagi bergantung locale server/Node; tidak ada hash tersimpan yang berubah |
| B | Tolak; kembalikan `localeCompare` | Hash tetap bergantung locale (risiko foto tidak cocok bila server/Node berganti locale); perubahan kode di PR #6 |

**Rekomendasi developer:** opsi A.

**Jawaban CEO:** "U-1 dan U-2 setuju" — disampaikan langsung oleh CEO di sesi developer, 21 Des 2026 → **opsi A (sahkan urutan hash code unit C-18)**. Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit.

---

## U-3 · Selisih PPN > Rp1 setelah nota kredit pada invoice yang punya pembayaran sebelum buku akrual (P6-2, temuan A-09)

**Pertanyaan.** R6-A5 menetapkan: selisih PPN setelah nota kredit > Rp1 per invoice = **GALAT** `db:reconcile` (menghentikan rilis/rollback).
Pada invoice yang punya **pembayaran sebelum tanggal mulai buku akrual**, selisih itu dapat berasal dari PPN pembayaran lama (pembulatan /
pencatatan buku kas sebelum 2027), bukan dari nota kredit. Contoh: refund ≥ 1 Jan 2027 menerbitkan nota kredit otomatis pada invoice lama, dan
selisih PPN lama ikut terhitung. Saat ini (setelah P6-2) kasus itu **tetap GALAT**, dengan keterangan "periksa juga PPN pembayaran lama".

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (berlaku sekarang)** | Selalu GALAT | `db:reconcile` gagal sampai selisih ditinjau & diperbaiki (data lama perlu koreksi oleh Administrator bersama akuntan); risiko rilis tertahan oleh data 2026 |
| B | PERINGATAN bila invoice punya pembayaran < tanggal mulai buku akrual **dan** selisih ≤ selisih PPN pembayaran lama yang sudah tercatat di peringatan "invoice lunas … pembayaran lama"; selain itu GALAT | Data lama tidak menahan rilis; perlu aturan hitung "selisih PPN pembayaran lama" yang disahkan konsultan pajak |
| C | PERINGATAN untuk semua invoice berpembayaran lama, tanpa batas nominal (yang sempat dipakai di `d1a43f6`, dicabut P6-2) | Paling longgar — selisih besar pun hanya peringatan (alasan temuan P6-2) |

**Rekomendasi developer:** A sampai ada data nyata. Jalankan `db:reconcile` di staging (salinan produksi, S dimundurkan) sebelum 6 Jan: bila
tidak ada kasus, A cukup; bila ada, putuskan B bersama konsultan pajak (Nur Sahbir Khan, #96).

**Jawaban CEO:** "U-3 tetap galat" — disampaikan langsung oleh CEO di sesi developer, 21 Des 2026 → **opsi A**. Kode sudah sesuai (P6-2, `69c17ea`); tidak ada perubahan kode. Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit.

---

## U-4 · R6-B1: perluasan pengecualian §2.4 (#90(b)) ke 7 berkas test integrasi lama (temuan A-04)

**Pertanyaan.** Agar ±151 test alur lama berjalan di mode "buku akrual aktif" (`TEST_ACCRUAL_START`, `npm run test:prod-config`), tujuh berkas
test integrasi LAMA — `invoice-flow`, `payment-refund`, `payment-refund-reversal`, `dp-money-account`, `period-round1-closing`,
`period-round2-adversarial`, `period-round3-fuzz` — perlu penyesuaian kecil yang **hanya aktif di mode itu** (di mode biasa masukan & assertion
identik), ditambah dua test yang di-skip di mode itu dengan alasan (bayar ulang setelah refund ≥ 1 Jan memang ditolak K-11/#72, dicakup test nota
kredit), serta jam palsu opsional (`TEST_FAKE_TODAY`) di `tests/helpers/integration-env.ts` untuk mode ketiga (S = 2027-01-01, hari ini < S).

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Perluas #90(b) ke 7 berkas + helper; 2 skip beralasan | ±149/151 test berjalan di mode S aktif (target audit ≥ 90%) |
| B | Tidak mengubah test lama | 7 berkas tetap dikecualikan; target A-04 tidak tercapai |

**Jawaban CEO:** "Opsi A: setuju" — disampaikan langsung oleh CEO di sesi developer, 21 Des 2026 → **opsi A**. Pencatatan sebagai keputusan
bernomor di `BUSINESS-DECISIONS.md` dan baris pengecualian di RENCANA §2 mengikuti nomor itu (CEO/sesi audit).

---

## U-5 · P6-8: urutan kolom laporan Piutang / Invoice Jatuh Tempo pada paket PR #5 (deploy 6 Jan)

**Latar.** Laporan **Daftar Piutang** dan **Invoice Jatuh Tempo** (modul Laporan; CSV/Excel) di produksi saat ini berkolom: Nomor, Pelanggan,
Tanggal, Jatuh Tempo, Total Invoice, Dibayar, Sisa Tagihan, Hari Terlambat, Umur Piutang. PR #5 (WP-05) menyisipkan **Nota Kredit** dan **Sisa
setelah Nota Kredit** **di tengah** (sesudah Sisa Tagihan). Perbaikan P6-8 (branch `claude/wonderful-archimedes-hj018u`, sesudah PR #6) memindahkan
kedua kolom itu ke **akhir** baris. Namun paket rilis PR #5 yang ditetapkan #97 adalah `7a7d490` (tanpa perbaikan ini).

**Akibat per jalur deploy (#97):**
- **Deploy gabungan 6 Jan** (PR #5 + PR #6 sekaligus, termasuk perbaikan P6-8): urutan kolom lama **tidak bergeser**; dua kolom baru di akhir.
- **PR #5 sendiri 6 Jan (`7a7d490`), PR #6 menyusul 6–20 Jan:** kolom bergeser **dua kali** — 6 Jan (kolom ke-8/9 menjadi Nota Kredit/Sisa
  setelah Nota Kredit) dan lagi saat PR #6 (kembali ke urutan lama + dua kolom di akhir). Lembar/makro Excel yang membaca posisi kolom
  perlu disesuaikan dua kali.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Paket PR #5 tetap `7a7d490`. Catatan rilis & pengumuman ke pengguna ekspor (FM/Admin) menyebut pergeseran pada jalur terpisah; pada jalur gabungan tidak ada pergeseran | Tanpa perubahan paket yang sudah diuji; pengguna ekspor diberi tahu |
| B | Paket PR #5 baru = `7a7d490` + satu commit pemindahan kolom (SHA baru di gerbang PR #5) | Kolom tidak pernah bergeser; paket PR #5 harus diuji ulang (CI lokal + gerbang 1–2 PR #5 diisi ulang) dan runbook/gerbang diperbarui SHA-nya |
| C | Tetapkan deploy **gabungan** 6 Jan sebagai satu-satunya jalur | Kolom tidak bergeser; menghapus jalur cadangan "PR #5 sendiri" di #97 |

**Rekomendasi developer:** A — risikonya kosmetik (urutan kolom ekspor, angka tidak berubah) dan pengguna ekspor sedikit; B/C mengubah paket atau
jadwal rilis yang sudah disahkan. Bila FM memakai makro/lembar yang membaca posisi kolom laporan Piutang, pilih B.

**Jawaban CEO:** "U-5 opsi A setuju" — disampaikan langsung oleh CEO di sesi developer, 22 Des 2026 → **opsi A** (paket PR #5 tetap
`7a7d490`; pengguna ekspor diberi tahu). Pemberitahuan ditambahkan di catatan rilis PR #5 (`CATATAN-RILIS-AKRUAL-P0.md` §4) dan PR #6. Pencatatan
sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit.

---

## U-6 · Klien PostgreSQL di image Docker (15) tidak cocok dengan server (16) — backup harian & `db:restore` gagal (temuan gladi staging 23 Des)

**Temuan (dibuktikan, [BUKTI-STAGING-2026-12-23.md](BUKTI-STAGING-2026-12-23.md) §2 langkah 4–5).** `Dockerfile` memasang `postgresql-client` dari
repositori Debian bookworm = **PostgreSQL 15**, sedangkan `docker-compose.yml` memakai `postgres:16-alpine`. Akibatnya pada Jalur B (Docker Compose):

- layanan `backup` gagal setiap hari: `pg_dump: error: aborting because of server version mismatch — server version: 16.x; pg_dump version: 15.x`
  (skrip mencetak `[backup] GAGAL — periksa log` lalu menunggu 24 jam; kontainer tetap "Up" sehingga tampak sehat);
- `npm run db:restore` dari image alat (perintah di STAGING.md §7 dan DEPLOYMENT.md §7.6 versi Docker) menolak arsip PostgreSQL 16:
  `pg_restore: error: unsupported version (1.15) in file header`.

Jalur A (server Linux + `apt install postgresql` Ubuntu 24.04 = PostgreSQL 16 untuk server maupun klien) tidak terdampak. **Developer tidak tahu
jalur mana yang dipakai produksi.** Bila produksi memakai Docker Compose bawaan repo, **backup otomatis produksi kemungkinan tidak pernah terbentuk**
— gerbang 3 (backup sebelum migrasi) dan rollback 7.6 bergantung padanya.

**Tindakan segera (tidak menunggu keputusan; hanya-baca):** Administrator memeriksa di produksi bahwa berkas backup harian benar-benar terbentuk
(tanggal berkas terbaru) dan, bila Docker Compose, `docker compose logs backup | tail`. Hasilnya dilaporkan ke CEO dan sesi audit.

**Di staging sudah diatasi tanpa mengubah kode:** backup/pemulihan staging memakai `pg_dump`/`pg_restore` 16 milik kontainer `db`
(`scripts/staging/*.sh`, runbook langkah 9, 13, 15); layanan `backup` tidak dinyalakan di staging.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | `Dockerfile` tahap `base` memasang `postgresql-client-16` dari repositori resmi PostgreSQL (apt.postgresql.org, PGDG) menggantikan `postgresql-client` Debian | Satu perubahan; `backup`, `db:restore`, dan semua skrip `psql` di image alat cocok dengan server 16. Mengubah berkas infrastruktur → audit kode + CI; di masa pembekuan hanya sebagai hotfix dengan persetujuan FM + Admin (#97), atau sesudah 5 Jan |
| B | Layanan `backup` di `docker-compose.yml` memakai image `postgres:16-bookworm` (memuat bash, pg_dump 16) dengan `scripts/backup.sh` di-mount; dokumentasi pemulihan Docker memakai kontainer `db` | `Dockerfile` tidak berubah; `npm run db:restore` di image alat tetap tidak dapat dipakai (dokumen diganti) |
| C | Turunkan database compose ke `postgres:15` | **Tidak disarankan:** volume PostgreSQL 16 yang sudah ada tidak dapat dibuka PostgreSQL 15 |

**Rekomendasi developer:** A, dijadwalkan bersama rilis berikut setelah pembekuan (atau hotfix bila pemeriksaan produksi menunjukkan backup
produksi memang gagal). Sampai itu, produksi Jalur B wajib membuat backup dengan `docker compose exec -T db pg_dump …` (runbook staging langkah 15
memberi contoh perintahnya) — keputusan CEO/Administrator.

**Jawaban CEO:** _(menunggu)_

**Pembaruan 23 Des 2026 — hasil pemeriksaan produksi (hanya-baca, dijalankan di server produksi atas arahan CEO):**

- Produksi = Jalur B, proyek Compose `trilogika-invoice` di `/opt/trilogika-invoice`, kode `192348a` (Merge PR #4). Server yang sama menjalankan HRIS.
- **Backup harian produksi SEHAT:** setiap hari ±10.24 WIB, terbaru `trilogika_20261223_032441.dump` (8,8 MB, 38 tabel data), retensi 30 hari berjalan.
  `pg_dump` di image produksi = **16.16 (pgdg12)**, database 16.15.
- Sebabnya: **`Dockerfile` di server sudah diubah di tempat** (`git status`: ` M Dockerfile`, `?? Dockerfile.before-pg16`; image dibangun 13 Nov 2026)
  — menambahkan repositori PGDG + `postgresql-client-16` + `PATH` ke `/usr/lib/postgresql/16/bin`, **persis opsi A di atas**. Perubahan itu **tidak
  pernah masuk repo**: produksi tidak sama dengan kode yang diaudit (selisih infrastruktur, bukan kode aplikasi).
- Temuan U-6 pada kode repo tetap berlaku (dibuktikan juga oleh adanya tambalan itu); dugaan "backup produksi kemungkinan gagal" **tidak terbukti** — dicoret dari
  status.
- **Risiko tambalan lokal:** `Dockerfile`/`docker-compose.yml` identik di `192348a`, `7a7d490`, dan `main` (`305f8e6`), sehingga `git pull`/`git checkout`
  pada deploy 6 Jan **mempertahankan** tambalan. Tambalan **hilang diam-diam** bila ada `git reset --hard`, `git stash`, `git checkout -- .`, clone baru, atau
  rilis berikut yang mengubah `Dockerfile` (konflik). Saat itu backup kembali gagal tanpa tanda (kontainer tetap "Up").
- **Temuan tambahan (B):** berkas `.sha256` buatan `scripts/backup.sh` mencatat jalur **di dalam kontainer** (`/backups/…`), sehingga `sha256sum -c` dari host
  gagal ("No such file") walau arsip utuh. `scripts/restore.sh` hanya lulus bila dijalankan di dalam kontainer yang me-mount `/backups`. Skrip staging sudah
  membandingkan nilai hash saja (PR #17).
- **Temuan tambahan (C), paling mendesak:** **tidak ada salinan backup FMS di luar server** (crontab root hanya `hris-backup.sh`; belum diperiksa apakah skrip
  itu juga menyalin FMS). VPS rusak = data dan semua backup hilang bersamaan. STAGING.md §7 mewajibkan salinan luar server.
  *Diperiksa 23 Des (hanya-baca):* `hris-backup.sh` hanya membackup database HRIS (terenkripsi) ke `/var/backups/trilogika-hris` di server yang sama —
  **tidak ada salinan luar server untuk FMS maupun HRIS**; alat salin yang terpasang hanya `rsync` (tanpa tujuan). Backup FMS **tidak terenkripsi**
  (backup HRIS terenkripsi). Di luar cakupan FMS: log HRIS menunjukkan dua proses backup berjalan pada detik yang sama ke nama berkas yang sama
  (kemungkinan terjadwal ganda: crontab root + `/etc/cron.d/trilogika-hris-backup`) — dilaporkan ke pemilik HRIS, tidak diubah.

**Usulan tambahan untuk CEO:** (1) A tetap direkomendasikan — memasukkan tambalan yang sama ke repo (sesudah pembekuan, audit + CI) agar produksi = repo;
sampai itu, **dilarang** `git reset --hard`/`stash`/clone ulang di `/opt/trilogika-invoice`, dan setiap deploy memeriksa `git status` (harus tetap ` M Dockerfile`) serta
log `backup` keesokan harinya; (2) jadwalkan salinan harian **terenkripsi** `/opt/trilogika-invoice/backups` (dan backup HRIS) ke penyimpanan luar server — pilihan tujuan:
object storage S3-kompatibel atau server/NAS kedua lewat `rsync`+SSH (keputusan Administrator/CEO soal tujuan penyimpanan & kunci enkripsi) — tidak menunggu pembekuan karena bukan perubahan aplikasi.

---

## U-7 · Penyamaran data pribadi staging: sisa risiko nama di teks bebas

**Latar.** Skrip `scripts/staging/samarkan-data-pribadi.sql` menyamarkan semua kolom data pribadi terstruktur (pelanggan, pemasok, kontak, email,
telepon, NPWP, alamat, penerima pembayaran) dan salinannya, lalu mengganti **setiap kemunculan nama-nama itu** (termasuk nama lama dari audit log)
di semua teks bebas, serta semua pola email & nomor telepon Indonesia. Keterangan mutasi rekening koran disamarkan per kata (kata selain istilah
perbankan → `XXX`). Bukti: 0 nilai pribadi asli tersisa di seluruh isi database ([BUKTI](BUKTI-STAGING-2026-12-23.md) §3).

**Sisa risiko.** Nama orang yang **tidak pernah** tercatat sebagai pelanggan/pemasok/kontak/penerima — mis. nama peserta yang diketik staf di
keterangan baris invoice ("Pelatihan barista a.n. Budi, Sari, Joko"), catatan, atau alasan — **tidak dapat dikenali otomatis** dan tetap terbaca di
staging. Menyamarkan seluruh teks bebas akan menghapus deskripsi program/keterangan yang dibutuhkan Elva untuk mencocokkan angka saat UAT.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Terima sisa risiko: staging hanya untuk tim inti (IP + password pintu + akun pribadi + 2FA), Alfina & Elva melakukan pemeriksaan acak teks bebas (STAGING-SIAP-UAT B6) dan melaporkan nama yang lolos untuk ditambahkan ke peta penyamaran | Deskripsi program tetap utuh untuk UAT; akses staging sama sempitnya dengan produksi |
| B | Ganti seluruh teks bebas (keterangan baris invoice, catatan, alasan, deskripsi entri kas, audit ringkasan) dengan teks generik | Tidak ada nama tersisa; UAT kehilangan konteks (program apa, untuk apa), pencocokan dengan dokumen produksi lebih sulit |

**Rekomendasi developer:** A.

**Jawaban CEO:** _(menunggu)_

---

## U-8 · Deploy produksi 6 Jan 2027: gabungan PR #5 + PR #6

**Latar.** #97/#102 menetapkan PR #5 pada 6 Jan dan PR #6 dalam 6–20 Jan. Keduanya sudah di `main`, dan staging menguji keduanya sekaligus (`07084f5`):
migrasi, penyamaran, rekonsiliasi, smoke, dan rollback ke `192348a` ([HASIL-STAGING-UAT.md](HASIL-STAGING-UAT.md)). Kode PR #5 saja (`7a7d490`) tidak diuji di staging.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Satu deploy 6 Jan berisi PR #5 + PR #6 (kode `07084f5` atau commit rilis yang diaudit) | Yang dipasang = yang diuji; satu jendela pemeliharaan. Gerbang tabel PR #6 juga harus terisi sebelum 6 Jan |
| B | PR #5 dulu, PR #6 menyusul ≤ 20 Jan | Perlu staging dan UAT terpisah untuk `7a7d490`; dua kali pemeliharaan |

**Yang belum tertutup bila A:** urutan dua tahap di DEPLOYMENT §7.4 blok 0 (migrasi PR #5 → skrip pra-deploy → migrasi PR #6) ditulis dengan perintah `npm`,
sedangkan produksi berjalan dengan Docker; di staging ke-55 migrasi diterapkan sekaligus. Urutan versi Docker perlu ditulis dan digladi sebelum 6 Jan. *(Ditulis dan diuji di container 28 Des: U-12.)*

**Jawaban CEO:** opsi A, 28 Des 2026 (disampaikan di sesi developer). Menunggu dicatat sesi audit.

---

## U-9 · Cakupan UAT sebelum 6 Jan dan syarat paralel dua minggu

**Latar.** UAT.md (165 skenario) dan UAT-AKRUAL (84) mewajibkan semua P0 lulus sebelum go-live, dan UAT.md §J mensyaratkan dua minggu paralel tanpa
selisih. Hari kerja yang tersisa sebelum 6 Jan ada lima. Sebagian besar UAT-AKRUAL membutuhkan data Januari 2027. Isi UAT.md tidak berubah sejak kode produksi `192348a`.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Sebelum 6 Jan cukup [UAT inti](UAT-INTI-DEPLOY-6-JAN-2027.md) (64 skenario) lulus tanpa temuan P0 terbuka. Sisanya dijalankan di staging sesudahnya, selesai sebelum tutup buku Januari. Syarat dua minggu §J tidak berlaku untuk rilis ini, diganti `db:reconcile` harian di produksi dan pemeriksaan saldo mingguan | Jadwal tetap; sisa risiko pada skenario P0 yang ditunda diterima secara tertulis |
| B | Semua P0 dan §J wajib sebelum deploy | Deploy mundur paling cepat pertengahan Januari |

**Jawaban CEO:** "Setuju opsi A semua" — disampaikan di sesi developer, 28 Des 2026 → **opsi A**. Menunggu dicatat sesi audit.

---

## U-10 · Tenggat dan isi pengesahan pada deploy gabungan

**Latar.** #97 mensyaratkan pengesahan akuntan P0-1 (#83) **sebelum** deploy PR #5, sedangkan #96 memberi tenggat 15 Jan untuk semua pengesahan.
Pada deploy gabungan, gerbang 7 tabel PR #6 (#89, #91) ikut jatuh pada 6 Jan. Lembar pengesahan juga belum memuat dua hal: konfirmasi tertulis non-PKP (#110) dan pendapat atas
PKP-5/PKP-6 (#150).

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | #83 disahkan ≤ 5 Jan. #85, #89, #91, konfirmasi non-PKP, dan pendapat #150 ≤ 15 Jan | Sesuai #96 dan #97; buku Januari baru dibekukan paling cepat 1 Feb, jadi koreksi masih mungkin |
| B | Semua pengesahan ≤ 5 Jan | Lebih ketat; bergantung pada ketersediaan konsultan pajak |

**Tambahan baris lembar pengesahan (konsultan pajak):** (1) "Trilogika Edutama berstatus non-PKP per 1 Jan 2027" (#110); (2) "Perlakuan invoice manual ber-PPN dan
PPN masukan selama non-PKP" (#150).

**Jawaban CEO:** "Setuju opsi A semua" — disampaikan di sesi developer, 28 Des 2026 → **opsi A**. Menunggu dicatat sesi audit.

---

## U-11 · Pemeriksa independen untuk pencocokan akrual Januari

**Latar.** #96 menunjuk Alfina Nur Atika sebagai akuntan pengesah, dan Alfina juga Administrator yang menjalankan deploy, backup, dan rekonsiliasi. UAT-AKRUAL
menulis pelaku *Akuntan* = akuntan eksternal (K-10) yang menghitung sendiri dari dokumen sumber. Laporan akrual dipakai untuk bank, mitra, dan tender (K-2).

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | #96 tetap; akuntan luar memeriksa lembar kerja W1–W8 dan pencocokan M.1–M.3 bulan Januari saja | Kredibilitas laporan lebih kuat; biaya satu kali. Tidak menahan deploy 6 Jan |
| B | Alfina mengesahkan sendiri | Tanpa biaya; pemisahan tugas lemah |

**Jawaban CEO:** "Setuju opsi A semua" — disampaikan di sesi developer, 28 Des 2026 → **opsi A**. Menunggu dicatat sesi audit.

---

## U-12 · Alat deploy gabungan versi Docker

**Latar.** Menutup catatan U-8. [DEPLOY-GABUNGAN-6-JAN-2027.md](DEPLOY-GABUNGAN-6-JAN-2027.md) dan `scripts/deploy/deploy-gabungan.sh` menjalankan urutan dua tahap §7.4 blok 0
di Docker Compose. Alat ini diambil dari branch kerja dengan `git archive` (seperti alat staging), sehingga `main` tetap beku.

**Beda dari §7.4:** migrasi PR #5 dijalankan dari image rilis dengan folder migrasi `7a7d490` (kode PR #5 tidak dibangun); rekonsiliasi dijalankan **sebelum** aplikasi
menyala; bila ada penghenti, jalurnya rollback penuh, bukan menyalakan PR #5 saja; rollback memakai image lama yang disimpan, tanpa build ulang.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Sesi audit meninjau skrip dan menerima SHA-nya sebelum 6 Jan | Satu perintah per langkah, berhenti sendiri bila gagal |
| B | Jalankan perintah §7.4 manual | Tidak ada versi Docker yang tertulis; risiko salah urut |

**Jawaban CEO:** opsi A, `671550a` apa adanya (28 Des 2026, disampaikan di sesi audit; #158). Saran S-1 dan S-2 tidak diterapkan.
