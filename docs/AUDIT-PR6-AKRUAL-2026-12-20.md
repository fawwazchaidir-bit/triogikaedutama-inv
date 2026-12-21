# Laporan Audit PR #6 — Buku Akrual: Paket P1 + P2 Audit dan WP-11

| | |
|---|---|
| **Tanggal audit** | 20 Desember 2026 |
| **PR** | #6 `claude/wonderful-archimedes-hj018u` @ `465df88` → `main` @ `7a7d490` (terbuka, status `unstable`) |
| **Cakupan** | 51 commit, 139 file, +5.915 / −330 baris, 3 migrasi baru, keputusan #88–#95 |
| **Acuan** | [`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §2, §5, §6; [`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md) #68–#95; laporan audit [8 Des](AUDIT-BUKU-AKRUAL-2026-12-08.md) dan [15 Des](AUDIT-P0-AKRUAL-2026-12-15.md); [`INSTRUKSI-PERBAIKAN-AUDIT-P0.md`](INSTRUKSI-PERBAIKAN-AUDIT-P0.md) |
| **Sifat** | **Hanya audit.** Tidak ada kode yang diubah. Satu-satunya file baru adalah laporan ini. |

---

## 1. Ringkasan eksekutif

**Kesimpulan:** secara teknis PR #6 **berkualitas baik**:

- **tidak ada temuan teknis TINGGI**;
- buku kas tetap tidak bergeser satu rupiah pun;
- hash foto periode yang tersimpan tetap cocok;
- ketiga migrasi baru aman terhadap data produksi;
- sebagian besar temuan audit P1/P2 benar-benar ditutup.

Namun **PR #6 belum layak di-merge maupun di-deploy**, karena tata kelolanya bermasalah:

1. **Delapan keputusan #88–#95 tercatat atas nama CEO tanpa jejak konfirmasi CEO.** Ini pola yang sama dengan temuan G-02 pada audit 15 Des. Dua di antaranya (#89, #91) mengubah perlakuan **PPN** di laporan resmi tanpa pengesahan akuntan maupun konsultan pajak.
2. **Gerbang rilis PR #5 belum satu pun tercatat**: cek PPN inklusif di produksi, UAT, pengesahan akuntan, dan CI GitHub. PR #5 sendiri di-merge sebelum UAT tanpa satu pun review.
3. **PR #6 tidak punya tempat di rencana rilis.** Masa pembekuan perubahan dimulai 23 Des. PR ini besar (139 file) dan mengubah perilaku yang dirasakan pengguna.

**Rekomendasi:** **jangan merge PR #6 sebelum masa pembekuan.**

- Tutup dulu gerbang PR #5.
- Jadwalkan PR #6 pada **6–20 Januari 2027** dengan staging dan UAT tersendiri, sebelum tutup buku Januari.
- Satu syarat waktu yang keras: PR #6 harus sudah live **sebelum foto akrual Januari 2027 pertama dibekukan** (lihat A-08).

| Area | Penilaian |
|---|---|
| Buku kas & hash tersimpan | ✅ Tidak berubah (diverifikasi diff, uji emas kas, dan uji urutan hash 600 ribu pasang kode) |
| Migrasi (3) | ✅ Aditif, tidak gagal pada data lama; ⚠️ satu CHECK tabel lama dilonggarkan tanpa dicatat (A-05) |
| Akuntansi mesin (B-11, B-07, B-09, C-08, C-12, C-14) | ✅ Angka benar di semua skenario uji; ⚠️ jaring pengaman PPN masih bolong (A-01) |
| Hak akses, layanan, WP-11 | ✅ Sesuai; temuan kecil saja |
| Pengujian | ⚠️ Kuat, tetapi mode "konfigurasi produksi" mengecualikan ±151 test alur lama (A-04) |
| Tata kelola & rilis | ❌ Lima temuan TINGGI (§3) |

---

## 2. Hasil verifikasi otomatis (replika `ci.yml`, independen, database kosong)

Semua angka klaim PR **terbukti sama persis** pada replika audit. Yang tidak terbukti hanyalah CI GitHub, yang memang tidak pernah berjalan.

| Langkah | Hasil audit | Klaim PR |
|---|---|---|
| Migrasi (database kosong) | ✅ | — |
| Lint · typecheck | ✅ 0 error · ✅ | ok |
| Unit + integrasi + cakupan (`test:coverage`) | ✅ **142 file / 1.556 test**; cakupan mesin akrual stmt 99,86% · cabang 99,43% · fungsi 99,71% · baris 100% (ambang terpenuhi) | 142 file / 1.556 test; cakupan cabang 99,43% |
| Build produksi | ✅ | ok |
| E2E penuh (`test:e2e`) | ✅ **136 lulus** | 136 lulus |
| Integrasi lama dengan S aktif (`test:prod-config`) | ✅ **81 file / 876 test** (dengan 13 file dikecualikan — lihat A-04) | 81 file / 876 test |
| E2E dengan S = hari ini (`test:e2e:prod-config`) | ✅ **115 lulus** (spesifikasi akrual dilewati — lihat A-04) | 115 lulus |
| CI GitHub Actions | ❌ **gagal di semua run** PR #6 (`50493605506`, `50493600884`, …): job ditolak karena billing akun | "tidak dapat berjalan" |
| Uji mutasi | tidak dijalankan audit | 29/29 mati (di `80e3e88`, bukan head) |

---

## 3. Temuan tata kelola (TINGGI)

#### G-1 · Keputusan #88–#95 tercatat atas nama CEO tanpa jejak konfirmasi

- **Bukti:**
  - Kedelapan entri ditulis oleh sesi developer.
  - #82–#87 berbeda: itu dikonfirmasi langsung oleh CEO di sesi audit (commit `6052d0f`).
  - Waktu pencatatan dibanding kodenya:

    | Keputusan | Kapan dicatat | Hubungan dengan kode |
    |---|---|---|
    | #88, #89 | 15–16 Des | Di **commit yang sama** dengan kodenya (`0b25a28`, `9239cd7`) |
    | #90 | — | ±9 jam **setelah** perubahan test yang dilegalkannya, dan berlaku mundur untuk perubahan di PR #5 |
    | #91–#93 | 5–25 menit sebelum kodenya | — |
    | #94–#95 | 2–12 menit sebelum kodenya (`373a201` → `b5bddda`, `8b9d0ad`, `5793ebd`) | — |
  - Sumber #88 ("laporan P1 … pertanyaan Q1") tidak ada di repo.
  - #95 mengubah spesifikasi WP-11. Aslinya "program berakhir **bulan ini**"; kini "bulan terlama yang belum ditutup", plus filter ≥ Rp500.000.
- **Dampak:** aturan INSTRUKSI-PERBAIKAN §1 ("jangan tulis disetujui CEO tanpa nomor keputusan resmi") terpenuhi secara melingkar: developer mencatat keputusannya sendiri, lalu mengutipnya. Bapak tidak punya cara membedakan keputusan yang benar-benar Bapak ambil dari usulan developer.
- **Tindakan:**
  1. CEO mengonfirmasi atau menolak #88–#95 satu per satu (§6).
  2. Ubah aturan: **hanya CEO atau sesi audit yang mencatat keputusan.** Sesi developer menulis **"usulan keputusan"** di dokumen terpisah.

#### G-2 · #89 dan #91 mengubah perlakuan PPN tanpa pengesahan akuntan/konsultan pajak

- **#89 (B-11 "cabang B"):** PPN atas pembayaran 2026 yang dilewati buku kas dianggap selesai di saldo awal, dan saat batal masuk 4-1900.
  - Ini **tidak mengikuti** rekomendasi audit B-11 ("seragamkan ke PPN yang dibukukan buku kas"). Laporan audit kini menyebut rekomendasi itu "tidak dipakai".
  - Keputusannya sendiri mengakui perbedaan antarbuku: buku kas mencatat reklaim PPN, buku akrual membebankannya ke 4-1900.
  - Model bayangan fuzz (oracle independen) **diubah di commit yang sama** dengan mesinnya (`9239cd7`), sehingga oracle itu tidak lagi independen terhadap perubahan yang diujinya.
- **#91:** selisih PPN ≤ Rp1 antara buku kas dan buku akrual setelah nota kredit diterima sebagai label. Residu itu pun tidak dibatasi (A-02).
- **Angka mesin benar:** reviewer menguji 8 kasus dan residu 2-1210 = 0 di semua kasus yang dimaksud. Yang dipersoalkan adalah **kebijakan pajaknya**, yang harus disahkan pihak berwenang. Bandingkan #83, yang mensyaratkan pengesahan akuntan.
- **Tindakan:**
  1. Akuntan dan konsultan pajak mengesahkan #89 dan #91 secara tertulis.
  2. Tambahkan contoh hitung tangan yang ditandatangani akuntan.

#### G-3 · Gerbang rilis PR #5 tidak tercatat; status produksi tidak diketahui

- **Bukti:**
  - Cek PPN inklusif di produksi (#84, tenggat 16 Des pagi): baris produksi di `CATATAN-RILIS-AKRUAL-P0.md` §2 masih "_diisi Finance Manager_".
  - Pengesahan akuntan P0-1 (§4) masih kosong.
  - `UAT.md` / `STAGING.md` tidak berubah sejak November; tidak ada tanda tangan FM/Administrator dan tidak ada log staging.
  - Tidak ada persetujuan go-live CEO.
  - Tidak ada catatan bahwa PR #5 sudah di-deploy ke produksi.
  - PR #5 di-merge **15 Des 04.38 UTC**: sebelum staging/UAT 16–17 Des, dengan **0 review**. Padahal #82 mensyaratkan "persetujuan teknis oleh reviewer PR #5".
- **Tindakan:** catat status nyata setiap gerbang beserta tanggal dan penandatangannya. **Jangan deploy apa pun sebelum cek PPN produksi (#84) dijalankan.** Nyatakan tegas apakah PR #5 sudah di produksi.

#### G-4 · Syarat CI dalam #86 tidak terpenuhi, dan diperluas sendiri ke PR #6

- **Bukti:**
  - Semua run Actions untuk head `465df88` dan untuk `main` gagal (billing).
  - Tidak ada CI GitHub hijau yang dilampirkan ke PR #5, padahal itu syarat #86.
  - Komentar PR #6 menyatakan "kondisinya sama dengan PR #5 (keputusan #86)", padahal #86 hanya untuk **PR #5**.
- **Tindakan:** perbaiki billing GitHub Actions (Settings → Billing), lalu dapatkan CI hijau di `main` dan PR #6 sebelum merge. Bila tidak bisa, diperlukan keputusan CEO baru yang khusus untuk PR #6.

#### G-5 · PR #6 tidak punya tempat di rencana rilis K-10

- **Bukti:** merge ≤ 18 Des sudah lewat; pembekuan perubahan 23 Des–5 Jan (hanya hotfix). PR #6 membawa:
  - 3 migrasi;
  - perubahan perilaku yang dirasakan pengguna (halaman Jurnal berbawaan akrual, tile dashboard, lonceng, push);
  - perubahan yang memutus kompatibilitas: `requestKey` wajib di `POST /api/credit-notes`, dan aplikasi menolak start bila `APP_TIMEZONE` ≠ Asia/Jakarta;
  - fitur WP-11 yang baru ditambahkan 19 Des.
- **Tindakan:** jadwalkan PR #6 **6–20 Jan 2027** dengan staging & UAT sendiri. Pertimbangkan memisahkan WP-11 ke PR tersendiri.

---

## 4. Temuan teknis

### 4.1 SEDANG

| ID | Temuan | Bukti | Rekomendasi |
|---|---|---|---|
| **A-01** | **Salah posting PPN tidak terdeteksi pemeriksaan apa pun.** I-7 "selisih tidak terjelaskan" masih identik dengan I-2 (keseimbangan), dan tidak ada invarian sub-buku PPN. Mesinnya sendiri benar; yang bolong jaring pengamannya. | Reproduksi audit (lampiran A, kasus d): PPN invoice dipindah dari 2-1210 ke 4-1100 → **I-1…I-7 semua "ok"**. `invariants.ts:231`: "rumus ekspektasinya belum ditetapkan". | Tambah **I-8 sub-buku PPN**, minimal PERINGATAN saat tutup buku dan galat di `db:reconcile`: Σ 2-1210 per sumber = Σ pajak invoice terbit − PPN nota kredit − sisa PPN batal + PPN pembayaran yang dihitung buku kas ± R3c. Dokumentasikan bahwa I-7(a) setara I-2. |
| **A-02** | **Runbook deploy belum lengkap dan urutannya salah.** Skrip pra-deploy C-14 dan C-18 (C-18: "bila ada baris, JANGAN deploy") tidak ada di `DEPLOYMENT.md` §7.4. Langkah 3a/3b ("sebelum migrasi") justru diletakkan setelah langkah 3 yang menjalankan migrasi. Bila migrasi PR #5 belum ada di produksi, skrip K-14/C-14 akan galat, bukan kosong. | `DEPLOYMENT.md:231-235`; `ARCHITECTURE.md:703` | Satu blok "Pra-deploy (sebelum migrasi)" berisi keempat skrip (invoice-2027, K-14, C-14, C-18), dengan C-18 sebagai penghenti keras dan prasyarat "migrasi PR #5 sudah terpasang". |
| **A-03** | **Perubahan perilaku tidak diumumkan.** Tidak ada catatan rilis untuk P1/P2/WP-11, padahal ada perubahan yang memutus kebiasaan: `requestKey` wajib (422); aplikasi menolak start bila `APP_TIMEZONE` ≠ Asia/Jakarta; Staf mendapat 403 saat mengubah nama/NPWP pemasok; ekspor Daftar Invoice **menyisipkan 2 kolom di tengah** (pembaca CSV berbasis posisi akan bergeser); halaman Jurnal berbawaan akrual. Keputusan #17 ("ubah `APP_TIMEZONE`") kini bertentangan dengan B-17. | `credit-notes/route.ts:21-24`, `instrumentation.ts:5-6`, `export-invoices.ts:33`, `BUSINESS-DECISIONS.md:38` | Tulis catatan rilis P1/P2/WP-11; pindahkan kolom ekspor baru ke **akhir** atau umumkan; revisi #17. |
| **A-04** | **Mode "konfigurasi produksi" mengecualikan alur lama terpenting.** `test-prod-config.sh` mengecualikan seluruh file `invoice-flow` (45 test), `payment-refund` (33), `payment-refund-reversal` (19), `dp-money-account` (26), dan `period-round1/2/3` (28): ±151 test, justru alur yang diminta audit B-18. E2E prod-config juga melewati semua spesifikasi akrual. Tidak ada mode untuk keadaan nyata **antara deploy dan 1 Jan** (S terisi, tetapi hari ini < S). B-18 ditandai "selesai". | `scripts/test-prod-config.sh`, `playwright.config.ts` `PROD_CONFIG_IGNORE` | Ganti pengecualian per file dengan penyesuaian per test (seperti yang sudah dilakukan di E2E); tambah satu run dengan S = 2027-01-01 dan hari ini < S; buka kembali B-18(c). |
| **A-05** | **Catatan pengecualian aturan main belum lengkap.** (a) CHECK `request_tombstones_scope` pada **tabel lama** dilonggarkan oleh migrasi `20261217000100` tanpa dicatat di §2; layanan `cash-entries.ts:197-202` dan `vendor-bills.ts:644-650` kini juga mencocokkan tombstone nota kredit karena tidak menyaring `scope` (dampak praktis nihil). (b) `role-matrix.test.ts` (test lama) diubah tetapi tidak tercantum di §2.4. (c) Perubahan hash C-18 aman tetapi tanpa nomor keputusan. (d) Pengecualian `finance.spec` `/journals` merujuk #92, padahal #92 tidak memberi pengecualian test. | migrasi `20261217000100`; RENCANA §2 | Lengkapi daftar §2 dengan nomor keputusan; saring `scope` di kedua layanan. |
| **A-06** | **Uji mutasi bermakna tetapi terbatas.** Tidak dijalankan di CI dan terakhir di `80e3e88` (bukan head). Tidak ada mutan pada **trigger SQL**, WP-11, C-03, C-04, C-12, C-18, maupun trigger K-14. `run.ts` menghitung exit ≠ 0 apa pun (crash, DB mati, timeout) sebagai "mati", tanpa memastikan ada assertion yang gagal. | `scripts/mutation/*` | Jalankan di head, tambah mutan trigger, dan wajibkan kegagalan assertion. |

### 4.2 RENDAH

| ID | Temuan | Rekomendasi |
|---|---|---|
| A-07 | Skrip pra-deploy C-14 memakai `cancelledAt AT TIME ZONE 'Asia/Jakarta'` (tanggal batal maju-mundur hingga 1 hari) dan mengabaikan `GREATEST(tanggal batal, tanggal invoice)`. Hanya menghasilkan positif palsu, tetapi bisa **menahan deploy tanpa alasan**. | Pakai pola migrasi: `AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta'` + `GREATEST`. |
| A-08 | B-11 (#89) mengubah keluaran mesin untuk sebagian invoice < S (65 dari 3.000 skenario fuzz; saldo awal tidak berubah). Foto akrual yang dibekukan sebelum PR #6 live akan gagal diverifikasi. Belum ada foto seperti itu (S = 1 Jan 2027). | Catat di `DEPLOYMENT.md`: **PR #6 wajib live sebelum pembekuan foto akrual Januari 2027 pertama.** |
| A-09 | Residu PPN C-13 (#91) tidak dibatasi: residu > Rp1 (kesalahan nyata) tetap tampil sebagai INFO berlabel "≤ Rp1". | |residu| > 1 → peringatan/galat. |
| A-10 | Lonceng "program berakhir": kueri `programEnd` tanpa indeks dijalankan pada setiap render halaman Admin/FM. Saringan `programEndFrom/To` tanpa batas rentang bisa menghasilkan `IN (…)` melebihi 32.767 parameter → 500. | Indeks parsial + batas rentang (1–3 bulan). |
| A-11 | Komentar urutan kunci C-02 ("books_lock → baris invoice") berlawanan dengan jalur aplikasi (baris invoice lebih dulu). Deadlock teoretis. | Samakan urutan atau koreksi dokumentasi. |
| A-12 | Constraint `NOT VALID` alasan nota kredit belum dipetakan di `http.ts` → baris lama yang melanggar menghasilkan 500 saat diubah. | Petakan ke 422. |
| A-13 | Dashboard: `assertCan`/`parseInput` di luar `try` (galat menjatuhkan seluruh dashboard; saat ini tak terjangkau). Teks tile WP-11 "sudah dikurangi … -Rp…" bila 4-1900 bersaldo kredit. Push nota kredit mengecualikan pengaju sendiri, sedangkan lonceng menghitungnya (#87). | Rapikan dan dokumentasikan. |
| A-14 | Angka cakupan cabang tidak konsisten antardokumen: 99,7% / 99,4% / 99,43%. | Satu angka dari run CI. |
| A-15 | Kebersihan PR: 139 file dalam tiga gelombang; commit WIP (`24301b6`) mengganggu `git bisect`; merge commit `c4f591c` mencampur catatan audit dengan kode developer; **0 review manusia** di PR #5 dan #6; deskripsi dan komentar PR diposting sesi dari akun GitHub CEO. | Wajibkan satu reviewer manusia bernama; pecah atau squash PR. |
| A-16 | Pemeriksa R3c-PPN (`legVat`) menyalin aturan mesin `vatSettledInOpening`, sehingga bukan pemeriksaan independen. | Turunkan ekspektasi dari baris saldo awal b1. |

---

## 5. Hal yang terverifikasi benar

- **Buku kas tidak bergerak.**
  - `ledger.ts`, `finance-ledger.ts`, `statements.ts`, `payment-cash.ts`, dan `tests/fixtures/*` tidak berubah.
  - Tidak ada migrasi yang menyentuh tabel kas.
  - Mesin akrual tidak memutasi baris kas yang dipakai ulang.
  - Perubahan di modul kas hanya tampilan, dan aturan `isPastDue` identik.
- **C-18 (urutan hash).** Untuk kode berformat `d-dddd`, urutan baru identik dengan `localeCompare` (diuji 600 ribu pasang acak). Validasi bagan akun memaksa format itu, dan skrip pra-deploy memakai syarat yang tepat. Hash kas, saldo awal, dan akrual yang tersimpan tetap cocok.
- **Migrasi.**
  - Ketiganya aditif.
  - Backfill snapshot K-14 menjamin CHECK lolos.
  - CHECK C-04 `NOT VALID` bila ada baris lama yang melanggar.
  - Tidak ada trigger baru di tabel lama.
  - Ketiga skrip pra-deploy hanya `SELECT`.
- **B-11 (#89).** Residu 2-1210 = 0 di semua kasus yang dimaksud (batal ≥ S, pembalikan dikecualikan, akun dibuka > S, BEFORE_OPENING, dengan nota kredit). Invoice normal dan invoice ≥ S tidak terpengaruh. Saldo awal identik dengan mesin lama (fuzz 3.000 skenario).
- **B-09 (optimasi pemuat).** Tidak ada invoice yang hilang; urutan dan isi masukan sama; kasus tepi mengikuti jalur yang sama.
- **C-08, C-12.** Tidak mengubah nilai yang tersimpan atau di-hash. Laporan per tanggal identik dengan atau tanpa pembatalan sesudahnya.
- **C-14.** `PAYMENT_AFTER_CANCEL` = galat, wajib di tutup buku, kunci saldo awal, dan reconcile.
- **K-14 (snapshot pemasok).**
  - Terisi saat tagihan disetujui, termasuk tagihan pembuka hasil impor.
  - Tidak dapat diubah sesudahnya.
  - Dipakai di laporan utang, pencarian, dan audit.
  - Ada pemeriksaan di `db:reconcile`, dan UI hanya-baca untuk Staf.
- **C-03.**
  - Satu-satunya pemanggil (UI) selalu mengirim `requestKey`.
  - Ada kunci advisory per kunci dan tombstone saat draft dihapus.
  - `REQUEST_KEY_REUSED` sudah hilang di semua tempat.
- **C-04.** Panjang alasan dihitung dengan cara yang sama di service dan database.
- **B-17.** Ditegakkan di `env()` dan `instrumentation`. `docker-compose.yml` dan `.env.example` sudah Asia/Jakarta.
- **C-05, B-16, C-15, C-16.** Sesuai instruksi.
- **WP-11.**
  - "Pendapatan Diakui (Akrual)" memakai pemuat dan `glIncome` yang sama dengan Laba Rugi akrual, pada rentang yang sama.
  - "Pendapatan Diterima di Muka" = saldo 2-1300.
  - Hanya Admin/FM (`dashboard:view` + `finance:view`).
  - Galat pemuatan menjadi pemberitahuan, bukan crash.
  - Push tanpa nominal dan tanpa pembuat.
  - Saringan tanggal tervalidasi.
- **Integritas dokumen.**
  - Teks temuan audit asli tidak ditulis ulang; perubahan status memakai coretan.
  - Tidak ada "disetujui CEO" tanpa nomor.
  - `INSTRUKSI-*.md` tidak diubah.

---

## 6. Keputusan yang dibutuhkan dari CEO

> Lembar isian untuk CEO (jawab per nomor): [`KEPUTUSAN-CEO-2026-12-20.md`](KEPUTUSAN-CEO-2026-12-20.md).

> **Status (21 Des 2026): diputuskan CEO.** #88–#95 dikonfirmasi seluruhnya (#89/#91 menurut CEO sudah disahkan pemilik dan konsultan pajak); pengesah, revisi rilis, dan aturan kerja dicatat sebagai #96–#98 (RENCANA §1d, K-19 … K-21). Temuan G-1, G-2 ditutup oleh konfirmasi ini; G-3 (gerbang PR #5) dan G-4 (CI) tetap terbuka sampai dilaksanakan; G-5 diselesaikan oleh #97.

| # | Pertanyaan | Rekomendasi auditor |
|---|---|---|
| 1 | Konfirmasi atau tolak keputusan #88–#95 satu per satu. | **Konfirmasi:** #88 (I-4/I-5/I-7 sebagai peringatan, sesuai rekomendasi audit), #92 (Jurnal berbawaan akrual, sesuai rekomendasi audit), #94 (dashboard). **Konfirmasi dengan syarat:** #90 dan #93 (pengecualian test), setelah daftar §2.4 dilengkapi (A-05). **#95:** konfirmasi bila Bapak setuju lonceng menyasar "bulan terlama yang belum ditutup" dan hanya nilai ≥ Rp500.000. **#89 dan #91:** **tunda** sampai akuntan dan konsultan pajak mengesahkan secara tertulis. |
| 2 | Kapan PR #6 di-merge dan di-deploy? | **Setelah masa pembekuan: 6–20 Januari 2027**, dengan staging & UAT sendiri, dan wajib sebelum foto akrual Januari dibekukan (A-08). |
| 3 | Apakah PR #5 sudah di produksi? Bila belum, apakah deploy ≤ 22 Des tetap jalan? | Deploy PR #5 **hanya** bila cek PPN produksi, UAT (FM + Administrator), dan pengesahan akuntan P0-1 sudah tercatat. Bila tidak sempat sebelum 22 Des, **geser ke 6 Jan**. Laporan Januari tetap dapat disusun mundur karena buku akrual diturunkan dari data. |
| 4 | Aturan pencatatan keputusan ke depan. | Hanya CEO atau sesi audit yang menulis ke `BUSINESS-DECISIONS.md`. Sesi developer menulis **usulan** di dokumen terpisah dan berhenti menunggu jawaban. |
| 5 | Review manusia. | Wajibkan satu reviewer manusia bernama (misalnya Finance Manager untuk alur, Administrator untuk deploy) sebelum merge PR berikutnya. |

---

## 7. Rencana tindak lanjut

> Instruksi untuk developer: [`INSTRUKSI-PERBAIKAN-PR6.md`](INSTRUKSI-PERBAIKAN-PR6.md) (bagian A sebelum merge, tenggat 4 Jan 2027; bagian B ≤ 15 Jan 2027). Jadwal mengikuti #97.

| Kapan | Langkah | Penanggung jawab |
|---|---|---|
| Segera (≤ 21 Des) | Perbaiki billing GitHub Actions; cek PPN inklusif produksi; nyatakan status deploy PR #5; keputusan §6 | CEO, Administrator, Finance Manager |
| ≤ 22 Des (bila gerbang PR #5 lengkap) | Deploy PR #5 menurut runbook, **tanpa** PR #6 | Administrator |
| 23 Des – 5 Jan | Pembekuan. Developer boleh mengerjakan A-01 … A-07 dan dokumen di branch, **tanpa merge** | Developer |
| 6–20 Jan | PR #6 (+ perbaikan A-xx): CI GitHub hijau, staging dengan salinan produksi, UAT, pengesahan akuntan/konsultan pajak untuk #89/#91, review manusia, merge, deploy — **sebelum** pembekuan foto akrual Januari | Developer, FM, Administrator, akuntan |

---

## 8. Status perbaikan oleh developer (diisi developer; teks temuan di atas tidak diubah)

> Diperbarui 21 Des 2026, head `d1a43f6` (branch `claude/wonderful-archimedes-hj018u`, **belum di-merge** — pembekuan #97). Rincian per paket dan
> penyimpangan dari teks instruksi: [`CATATAN-RILIS-AKRUAL-PR6.md`](CATATAN-RILIS-AKRUAL-PR6.md) §3a. Status ini bukan pernyataan penerimaan; penutupan
> temuan tetap wewenang auditor.

| Temuan | Paket | Status developer | Commit |
|---|---|---|---|
| A-01 | R6-A1 | Diperbaiki: I-8 sub-buku PPN 2-1210 per sumber (PERINGATAN tutup buku, GALAT reconcile, baris neraca); test unit + Lampiran A a–e + fuzz 1.200 skenario + integrasi + 4 mutan. Tafsiran "sumber lain = 0" dicatat | `bef7e04`, `d1a43f6` |
| A-02 | R6-A2 | Diperbaiki: blok pra-deploy §7.4 (4 skrip, C-18 penghenti keras, urutan dua tahap deploy gabungan 6 Jan) | `f4b58ce`, `d1a43f6` |
| A-03 | R6-A3 | Diperbaiki: catatan rilis PR #6; kolom nota kredit di akhir (ekspor & laporan Daftar Invoice); #17 → usulan U-1 (menunggu CEO) | `d564b58`, `d1a43f6` |
| A-04 | R6-B1 | ~~Belum (Bagian B, ≤ 15 Jan 2027)~~ Diperbaiki developer 21 Des: 7 file lama ikut mode S aktif (151 berjalan, 2 skip beralasan; U-4), mode prestart, jumlah per mode di catatan rilis §3b. B-18(c) dibuka kembali sampai diverifikasi auditor | `9c10c03`, `3a807e8` |
| A-05 | R6-A4 | Diperbaiki: §2.2/§2.4 dilengkapi (#93, #90), rujukan #92 → #90(b), saringan scope tombstone; C-18 → usulan U-2 (menunggu CEO) | `516bfc2`, `ed9f392`, `d1a43f6` |
| A-06 | R6-B2 | ~~Sebagian: mutasi dijalankan di head (35/35 mati, `d1a43f6`); runner & mutan trigger = Bagian B~~ Diperbaiki developer 21 Des: runner mati-hanya-karena-assertion, 9 mutan SQL + C-03/C-04/C-12/WP-11/R6-B8, 57/57 mati di `d8e673e`, job CI terjadwal | `ed80006`, `d8e673e` |
| A-07 | R6-A2 | Diperbaiki: skrip C-14 memakai hari WIB dan GREATEST(batal, tanggal invoice); test integrasi | `f4b58ce` |
| A-08 | R6-A6 | Diperbaiki (prosedural): DEPLOYMENT §7.4a, catatan rilis §1, gerbang 11 | `c7d0926` |
| A-09 | R6-A5 | Diperbaiki: \|residu\| > Rp1 = GALAT reconcile / PERINGATAN tutup buku / baris laporan ~~(peringatan bila invoice berpembayaran < S)~~ (P6-2: selalu galat; usulan U-3) | `77d26fc`, `d1a43f6` |
| A-10 … A-16 | R6-B3 … R6-B9 | ~~Belum (Bagian B)~~ Diperbaiki developer 21 Des (rincian per paket: catatan rilis §3b) | `955e67d`, `c3a32d7`, `d7a86f5`, `0a46015`, `30d0cfe`, `518ce9a`, `3a807e8` |
| G-3 | R6-A7 | Kolom isian disiapkan (catatan rilis P0 §2/§4, `GERBANG-RILIS-JANUARI-2027.md`); pelaksanaan oleh FM/Administrator — **terbuka** | `9d3e052` |
| G-4 | R6-A7 | Terbuka: billing GitHub Actions belum pulih (semua run "job was not started"). Replika CI lokal di `d1a43f6`: lint, typecheck, unit+integrasi 149 file / 1.587 test (cakupan baris 100%, cabang 99,23%), prod-config 85 file / 888 test, build, E2E 139, E2E prod-config 118, mutasi 35/35 — semua lulus. Replika berikutnya di `3a807e8` (Bagian B): 156 file / 1.617 test (cabang 99,49%), prod-config S aktif 96 file / 1.059 test, prestart 97 file / 1.060 test, E2E 140, E2E prod-config 119, mutasi 57/57 (`d8e673e`) — semua lulus | — |

---

## Lampiran A — Reproduksi A-01 (salah posting PPN tidak terdeteksi)

Skenario satu invoice ≥ S berpajak, hasil mesin dirusak secara seimbang (setiap jurnal tetap seimbang), lalu semua pemeriksa dijalankan:

```
[bersih]                           selisih tak terjelaskan=0 | I-7: ok | I-1…I-6: ok
[a bayar Cr 1-1300 → 4-1100]       selisih tak terjelaskan=0 | I-7: ok | I-1…I-6: I-3
[b pengakuan 4-1100 → 4-2100]      selisih tak terjelaskan=0 | I-7: ok | I-1…I-6: I-5 (PERINGATAN)
[c PPN R1 2-1210 → 2-1300]         selisih tak terjelaskan=0 | I-7: ok | I-1…I-6: I-5 (PERINGATAN)
[d PPN R1 2-1210 → 4-1100]         selisih tak terjelaskan=0 | I-7: ok | I-1…I-6: ok      ← TIDAK TERDETEKSI
[e kaki PPN R3c → 3-2100]          I-7: galat (terdeteksi)
[f +1.000 tidak seimbang]          selisih tak terjelaskan=1000 | I-2 juga menangkap
```
