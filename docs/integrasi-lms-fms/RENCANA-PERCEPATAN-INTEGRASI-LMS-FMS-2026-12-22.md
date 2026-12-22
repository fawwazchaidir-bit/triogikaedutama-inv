# Rencana Percepatan Integrasi LMS → FMS (22 Des 2026)

> **Disusun:** sesi audit integrasi. **Menggantikan** jadwal jalur LMS di `INSTRUKSI-00-KOORDINASI.md` bagian 6 (go-live web mengikuti #104/#122, K-U9).
> **Dasar:** kontrak final (branch `claude/kontrak-lms-fms-v1-disetujui`), kode FMS `main` dan PR #7, kode LMS PR #48, keputusan FMS #97, #98, #102, #104 sampai #117.
> **Pelengkap:** `kontrak-fixtures-lms-fms-v1.json` (18 kasus uji bersama).

---

## 1. Intinya

Sekarang jalur LMS → FMS punya pengirim (LMS, sudah merged) tetapi **belum punya penerima** (FMS, belum dimulai). Itu satu-satunya hal yang menahan semua tahap sesudahnya. Dengan tujuh pengungkit di bawah:

| | Jadwal lama | **Jadwal dipercepat** |
|---|---|---|
| Penerima FMS selesai di branch | tidak ada tanggal | **5 Jan** |
| Uji sambung staging (I-1) | 20–27 Jan | **6–12 Jan** |
| Mode bayangan | 27 Jan – 3 Feb | **13–26 Jan** (2 minggu penuh) |
| Go-live LMS ke produksi | 3–13 Feb | **26–27 Jan** |
| Verifikasi G-G (angka cocok) | sebelum 20 Feb | **sebelum 5 Feb** |

Maju sekitar **1,5 minggu**, dengan mode bayangan yang lebih panjang (bukan lebih pendek). Syarat utamanya satu: **penerima FMS dimulai besok pagi**. Pembekuan 23 Des – 5 Jan hanya melarang merge dan deploy ke `main`; pengembangan di branch boleh dan itu 14 hari kerja kalender yang sekarang terbuang.

Go-live LMS dijadwalkan **jauh sebelum** go-live web (yang menunggu tutup buku Januari, K-U9): orang yang sama (Administrator, akuntan, Finance Manager) menjalankan pencocokan harian dan tinjauan untuk keduanya.

## 2. Tujuh pengungkit

### P1. Mulai penerima FMS besok, di branch
Branch `lms-sales` dari `main` FMS terbaru (PR #6 sudah merged). Pembekuan tidak berlaku untuk branch. Buka PR sebagai **draft** begitu ada yang bisa dilihat, supaya audit dan review manusia mulai sebelum 6 Jan.

### P2. ~~Lepaskan dari PR #7~~ **DIKOREKSI 23 Des: tumpuk di atas PR #7** (lihat `INSTRUKSI-04-FMS-PERCEPATAN-LMS-SALES.md` bagian 2)
PR #7 sekarang konflik (tertinggal 106 commit). Jangan membuat jalur LMS menunggunya. `participant-payments.ts` di PR #7 menjadi **cetak biru** pola, bukan dependensi: upsert pelanggan → buat draft invoice dengan periode (`programStart` dan `programEnd`) → terbitkan (`issueInvoiceTx`) → catat pembayaran lewat fungsi yang sama dengan pencatatan manual → idempotensi dan terjemahan galat. Salin helper kecil yang dibutuhkan, tempatkan di berkas **baru**, dan ubah satu baris di `scopes.ts`. Konflik dengan PR #7 jadi sepele.

Satu kehati-hatian: PR #7 menambah kolom `receivingCashAccountId`, `goLiveDate`, `systemUserId` di `api_clients`. Bila `lms-sales` membutuhkan kolom yang sama, pakai **nama dan tipe yang sama persis** dengan migrasi idempoten (`ADD COLUMN IF NOT EXISTS`), dan minta PR #7 melakukan hal yang sama, supaya urutan merge bebas. Alternatif: developer FMS mengekstrak infrastruktur itu menjadi PR kecil. **Dua sesi developer FMS berjalan paralel:** sesi A mengerjakan `lms-sales`, sesi B merekonsiliasi PR #7.

### P3. Seri nomor terpisah (**DIPUTUSKAN 22 Des: opsi A, K-U7**)
FMS hari ini punya **satu** konfigurasi nomor (`invoiceNumberFormat`, `invoiceNumberPrefix`, reset, start) dan satu tabel penghitung per `scopeKey`; `allocateInvoiceNumber` menerima konfigurasi sebagai parameter. Kontrak meminta seri `KW-LMS-YYYY-NNNNNN` dengan penghitung sendiri.

| Opsi | Isi | Biaya |
|---|---|---|
| **A (rekomendasi)** | Seri terpisah: konfigurasi kedua dan `scopeKey` bernamespace, dilewatkan ke `allocateInvoiceNumber` saat menerbitkan kwitansi LMS | ±1–2 hari FMS termasuk tes (nomor tidak boleh bertabrakan atau berlubang) |
| B | Pakai seri invoice yang sama seperti jalur web di v1 | Hemat 1–2 hari, tetapi melanggar awalan `KW-LMS-` yang sudah Anda setujui dan mencampur ribuan kwitansi Rp 299 ribu dengan nomor invoice B2B |

Developer FMS memberi estimasi dalam 1 hari. Bila lebih dari 2 hari, kembali ke Anda untuk memilih B.

### P4. Staging dijalankan dari branch, bukan dari `main`
`docs/STAGING.md` men-deploy dari tag atau branch. Jadi uji sambung dan mode bayangan cukup menunggu **branch** siap, tidak menunggu merge ke `main` atau deploy produksi. Ini yang memajukan I-1 dari 20 Jan ke 6 Jan. Konsekuensinya: **provisioning staging FMS harus dimulai sekarang** (non-kode, boleh selama pembekuan). Dokumen staging sendiri mencatat `docker compose up` belum pernah dibuktikan, jadi lead time-nya tidak pasti. Kebutuhan: server, domain internal, `INTEGRATION_MASTER_KEY`, kredensial HMAC khusus LMS (scope `lms-sales:write`, IP allowlist), akun kliring staging, NTP. Di sisi LMS: lingkungan dengan Midtrans sandbox yang bisa menembak URL staging.

### P5. Fixture bersama menggantikan tafsir
`kontrak-fixtures-lms-fms-v1.json` berisi 18 kasus (satu kursus, bundle dengan sisa pembulatan positif dan negatif, perusahaan, dua jenis perpanjangan termasuk tahun kabisat, replay, `:r<n>`, konflik, kunci tidak cocok, produk tak dikenal, selisih nominal, periode tidak sah, sebelum 1 Jan, bulan tertutup, di atas Rp 5 juta, metode tak dikenal). **LMS** membuat "FMS tiruan" dari fixture itu dan membuktikan pembangun payload menghasilkan body yang sama. **FMS** menjadikan tiap kasus satu tes integrasi. Selisih tafsir ketemu di minggu pertama, bukan saat uji sambung.

### P6. Pangkas ruang lingkup go-live (**DISETUJUI 22 Des, K-U8**)
Yang **harus** ada di go-live: penerima inti, seri nomor, jurnal kliring dan pengakuan harian, pengecualian harian (e-meterai, metode tak dikenal, selisih harian vs Midtrans), tindakan admin LMS (lepas, tutup, coba lagi, kirim ulang `:r<n>`), backfill. Yang **boleh menyusul** tanpa melanggar keputusan:

| Item | Menyusul sampai | Alasan aman |
|---|---|---|
| F-6a laporan **Penjualan** bulanan | **10 Feb** | Baru dibutuhkan untuk pelaporan Januari; konfirmasi ke konsultan pajak apakah dasar pajak bulanan memang Penjualan |
| F-6b pantauan omzet 80% dan status PKP | 28 Feb | Omzet tahunan 2027 masih jauh dari Rp 3,84 M di awal tahun |
| F-8 pemetaan lini produk | Maret | Sudah diputuskan "setelah go-live" (K-U4) |
| L-7e email ringkasan finance | 31 Mar | Halaman Outbox tetap menampilkan hitungan; finance memantau harian |
| L-7f pembersihan data 90 hari | 31 Mar | Baris pertama baru berumur 90 hari sekitar Mei |

### P7. Paralelkan dengan gerbang kecil dan laporan 5 baris
Dua tim bekerja bersamaan, bertemu di fixture. Tiap hari kerja, developer LMS dan FMS menulis laporan lima baris (selesai kemarin, rencana hari ini, hambatan, tes hijau atau merah, butuh keputusan siapa). Sesi audit membacanya dan memperbarui persentase tiap dua hari.

## 3. Rencana bertahap

| Tahap | Tanggal | LMS | FMS | Selesai bila (gerbang) |
|---|---|---|---|---|
| **M0 Kick-off** | 22–23 Des | 0-A: kontrak final ke `main`; terima instruksi 01 | 0-A: kontrak final ke `docs/`; usulan basis dan estimasi seri nomor (1 hari); mulai provisioning staging | Kontrak identik di dua repo; keputusan P3 dan P6 |
| **M1 Inti penerima** | 23–30 Des | L-A (rilis Paket E 3a bersama PR #48, flag mati, isi 365 hari dan kode `EL-`); L-7a, L-7b; FMS tiruan dari fixture | F-1, F-2, F-4: endpoint, validasi, idempotensi, pelanggan, master produk, kwitansi lunas dengan periode | Fixture C01 sampai C04 dan C07 sampai C16 hijau di FMS lokal; bukti L-A |
| **M2 Lengkap di branch** | 31 Des – 5 Jan | L-7c, L-7d (tanda setelah kirim, backfill); PR L-7 dibuka | Seri `KW-LMS-`, jurnal kliring dan pengakuan harian dengan contoh hitung tangan, F-5, F-7 (tiga lapis, mutasi, `db:reconcile`, test emas kas); PR draft dibuka | **Seluruh 18 fixture hijau**; G-C (LMS); pra-audit G-D |
| **M3 Uji sambung** | 6–12 Jan | `FMS_SYNC_SEND_TARGETS=staging`, flag nyala | Staging menjalankan `main` + branch; review manusia (Finance Manager untuk alur dan angka, Administrator untuk deploy) dan audit G-D; PR #5 deploy 6 Jan (#97) | **G-E:** 15 skenario lulus melawan FMS staging nyata |
| **M4 Mode bayangan** | 13–26 Jan | LMS produksi mengirim ke staging; backfill uji | Finance membandingkan total harian dengan laporan Midtrans; PR #6 live ≤ 20 Jan (#97); **merge `lms-sales` ke `main` 21–22 Jan**, deploy produksi 22–25 Jan | **G-F:** selisih nol atau terjelaskan satu per satu; data staging dihapus |
| **M5 Go-live LMS** | 26–27 Jan | Kredensial produksi, backfill sejak 1 Jan, kirim ke produksi, kuras outbox | Akun kliring produksi, kredensial, go-live | Pembelian sungguhan pertama sampai kwitansi di FMS |
| **M6 Stabil** | 28 Jan – 10 Feb | Pantau harian | F-6a selesai 10 Feb; pencocokan harian berjalan | **G-G:** jumlah dan nominal LMS = outbox = kwitansi FMS, sebelum 5 Feb |

Libur 25 Des dan 1 Jan serta cuti akhir tahun mengurangi kapasitas. Itu menggeser M1 dan M2 beberapa hari, tetapi M3 sampai M5 punya cadangan karena mode bayangan dua minggu bisa dipendekkan menjadi satu minggu **hanya dengan keputusan Anda**, tidak otomatis.

## 4. Tugas 24 jam pertama

**Anda**
- ~~Putuskan P3 dan P6~~ **Selesai 22 Des:** P3 opsi A (K-U7), P6 disetujui (K-U8).
- Tunjuk **satu penanggung jawab harian** untuk jalur ini (penerima laporan lima baris).
- Bilang "commit" bila dokumen instruksi, kontrak final, dan fixture boleh saya taruh di `docs/` repo LMS dan FMS. Tanpa itu developer LMS dan FMS tidak memegangnya.

**Finance**
- Jawab tiga konfirmasi kontrak: pelunasan manual ditandai "perlu ditinjau", saluran pemberitahuan baris yang perlu ditinjau, awalan `KW-LMS-`.
- **Daftar kelas aktif → kode `EL-[program]-[level]`.** Ini ditunggu LMS (kolom kode produk) dan FMS (master produk), dan tidak bisa dimulai tanpa daftar itu.
- Tetapkan tanggal tutup buku Januari secara tertulis (≥ 20 Feb, K-U3). Jawab akun Midtrans LMS dan web sama atau beda.

**Administrator FMS**
- Mulai provisioning staging dan kredensial HMAC khusus LMS (staging dan produksi terpisah).

**Developer FMS (sesi A, `lms-sales`)**
- Baca kontrak final dan fixture. Buat branch dari `main`. Tulis estimasi seri nomor dan usulan basis dalam 1 hari. Mulai F-1, F-2, F-4.

**Developer FMS (sesi B, PR #7)**
- Mulai merekonsiliasi PR #7 dengan `main` di branch (tanpa merge). Target siap review 20 Jan.

**Developer LMS**
- Selesaikan 0-A. Jadwalkan rilis Paket E 3a bersama PR #48 untuk **28–30 Des** (flag mati). Mulai L-7a dan L-7b. Bangun FMS tiruan dari fixture.

**Sesi audit (saya)**
- Merawat fixture, menulis matriks kontrak → tes, mereview PR draft saat muncul, dan melaporkan persentase tiap dua hari.

## 5. Risiko utama

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Developer FMS yang sama mengerjakan `lms-sales` dan PR #7 | `lms-sales` bergantung pada PR #7 | Dua sesi paralel; PR #7 siap review 30 Des; cadangan PR-I bila terlambat (dokumen 04) |
| Staging FMS tidak siap 6 Jan (belum pernah terbukti jalan) | I-1 mundur | Mulai provisioning sekarang; ada cadangan menjalankan I-1 terhadap FMS lokal dengan HMAC nyata |
| Seri nomor ternyata lebih besar dari 2 hari | M2 mundur | Keputusan P3 dalam 1 hari; opsi B sebagai jalan keluar yang disadari |
| Antrean review: PR #5 deploy 6 Jan, PR #6 hingga 20 Jan, PR #7, `lms-sales` | Review Finance Manager dan Administrator jadi leher botol | PR draft lebih awal; audit sesi audit lebih dulu menyaring temuan |
| Rilis produksi LMS (Paket E 3a) mundur dari 30 Des | A5: penjualan sejak 1 Jan tanpa masa akses, ditolak `ACCESS_PERIOD_INVALID` | Rilis bersama PR #48; bila terlambat, `fms:outbox-backfill` (L-7d) wajib siap |
| Dokumen belum dipegang developer | Tidak ada yang mulai | Keputusan "commit" hari ini |

## 6. Yang tidak berubah
Keputusan finance 1–8, K-U1 sampai K-U9, kontrak final, aturan main (kode uang LMS D3 tidak disunting, buku kas FMS tidak bergeser, test lama tidak diubah), dan syarat go-live web (#105, #107, #113; go-live mengikuti #104/#122). Percepatan ini tidak melewati satu gerbang pun; ia hanya mengerjakan tahap yang tadinya menunggu secara paralel.
