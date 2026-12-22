# Instruksi 00: Koordinasi Integrasi LMS, FMS, dan Web Utama

> **Disusun:** 21 Des 2026 oleh sesi audit integrasi. **Menggantikan** berkas gabungan `INSTRUKSI-DEV-INTEGRASI-LMS-FMS.md`.
> **Dibaca oleh:** pemilik, finance, dan sesi audit. Developer membaca dokumen ini bagian 1, 6, 7, 8, lalu dokumen khusus sisinya.
> **Peran:** developer mengimplementasi dan melapor. Sesi audit memeriksa di tiap gerbang dan menulis laporan audit. Keputusan hanya dicatat oleh CEO atau sesi audit (FMS #98a). Developer yang menemukan hal yang butuh keputusan menulis **usulan keputusan** di dokumen terpisah, lalu berhenti dan menunggu.
> **Bukan bagian dokumen ini:** kode apa pun.

---

## 1. Pembagian dokumen

| Dokumen | Untuk | Isi |
|---|---|---|
| `INSTRUKSI-00-KOORDINASI.md` | Pemilik, finance, audit | Keputusan, temuan, jadwal, gerbang, format laporan |
| `INSTRUKSI-01-DEV-LMS.md` | Developer LMS (`new-lms.trilogikaedutama`) | Paket L-A, L-7, L-8, penyambungan |
| `INSTRUKSI-02-DEV-FMS.md` | Developer FMS (`triogikaedutama-inv`) | Urutan PR, paket F-1 sampai F-8 |
| `INSTRUKSI-03-DEV-WEB-UTAMA.md` | Developer web utama (`web-trilogika-utama`) | Paket W-1 sampai W-5 |

Tiga arus ke FMS, tiap arus punya pemilik teknisnya sendiri:

| Arus | Pengirim | Endpoint FMS | Isi |
|---|---|---|---|
| LMS → FMS | LMS (checkout LMS, Midtrans) | `POST /api/integration/v1/lms-sales` | Kwitansi lunas e-learning, `KW-LMS-YYYY-NNNNNN` |
| Web → FMS | Web utama (Midtrans web, DP dan penuh) | `POST /api/integration/v1/participant-payments` | Invoice (DP) atau kwitansi (lunas) program, termasuk BNSP |
| Web → LMS | Web utama (admin klik Enroll) | `POST {LMS}/enroll` | Pendaftaran peserta ke kursus, **tanpa nominal**, tidak masuk feed FMS |

## 2. Keputusan pemilik yang berlaku

Dikonfirmasi langsung pemilik di sesi audit, 21 Des 2026. Teks untuk dicatat ada di Lampiran A.

| # | Keputusan |
|---|---|
| **K-U1** | Dua jalur disetujui; kontrak butir 8 diubah menjadi "web utama lewat jalur `participant-payments`, tidak lewat `lms-sales`". E-learning murni diarahkan ke checkout LMS (satu pintu); program BNSP tetap di web. Go-live web **mengikuti FMS #104/#122 (K-U9)**, bukan tanggal tetap; pesanan web sebelum go-live tetap diproses manual seperti sekarang. Developer web menilai cara pengalihan setelah volume penjualan dicek. |
| **K-U2** | Payload outbox LMS: nama, email, dan NPWP pembeli dikosongkan 90 hari setelah baris `terkirim` atau `ditutup`, otomatis. Konfirmasi masa simpan dokumen keuangan ke konsultan pajak. |
| **K-U3** | Tutup buku Januari 2027 paling cepat **20 Feb 2027** (pengecualian satu kali). Mode bayangan tidak dipendekkan. Finance mengonfirmasi tanggalnya. |
| **K-U4** | Laporan: satu garis "Pendapatan E-Learning" dengan kanal (LMS atau Web) sebagai dimensi terpisah. Dikerjakan setelah go-live. |
| **K-U5** | ~~Go-live web tetap 1 Feb 2027~~ **Digantikan K-U9 (23 Des).** |
| **K-U7** | **Seri kwitansi LMS terpisah** (`KW-LMS-YYYY-NNNNNN`, penghitung sendiri); estimasi FMS 1 hari, bila > 2 hari kembali ke pemilik. |
| **K-U9** | **Go-live web mengikuti FMS #104 dan #122:** setelah tutup buku akrual Januari 2027 selesai dan PR #6 terpasang di produksi, dan hanya bila syarat #105, #107, #113 terpenuhi. **Syarat, bukan tanggal**; perkiraan awal Maret 2027. PR #7 boleh di-merge lebih awal (inert sampai kredensial dan tanggal go-live diisi). |
| **K-U8** | **Pemangkasan ruang lingkup go-live LMS:** F-6a (laporan Penjualan) menyusul ≤ 10 Feb, F-6b (omzet 80%, PKP) ≤ 28 Feb, F-8 Maret, L-7e (email finance) dan L-7f (pembersihan 90 hari) ≤ 31 Mar. |
| **K-U6** | ~~Tanpa aturan mundur otomatis~~ **Digantikan K-U9.** Prinsip tetap: tidak ada tanggal cadangan; syarat #105, #107, #113 mengikat. |

### 2b. Keputusan pemilik lanjutan (21 Des 2026, setelah audit web utama)

Teks lengkap untuk dicatat ada di `CATATAN-KEPUTUSAN-PEMILIK-2026-12-21.md`. Ringkas:
- **Temuan review PR #66:** K-W1 email tersamar di Activity Log; **K-W2 retensi payload web 90 hari setelah status akhir (menggantikan D8 365 hari)**; K-W3 susulan tidak diemail; K-W4 peringatan "tidak bisa dibatalkan"; **K-W5 batas 3 galat program per baris, selesai sebelum staging**; K-W6 rapikan jejak saat mati (prioritas rendah).
- **Pengalihan e-learning:** metode "tutup dan arahkan" tanpa 301 (W2-2); penjualan e-learning web dihentikan paling awal 26 Jan (cadangan 28 Jan), batas akhir mengikuti go-live web (K-U9) **hanya bila LMS menyatakan tertulis siap paling lambat 4 Jan** (W2-3); pengakuan e-learning web = jaring pengaman sementara (W2-1); promo dan referral menunggu Q-G1 dan jawaban LMS (W2-4); Pendaftar Manual ditutup untuk program bertanda (W2-5); jadwal Self-Paced di program BNSP ditutup setelah Q-F (W2-6).
- **CI-1:** CI GitHub merah tidak menghalangi selama CI lokal dijalankan dan dilaporkan; berlaku di tiga repo.

## 3. Temuan audit dan statusnya

| # | Temuan | Status |
|---|---|---|
| T-1 | Kontrak final (244 baris) hanya ada di branch `claude/kontrak-lms-fms-v1-disetujui` LMS (commit `3ea83cf`, `c833f87`, dibuat sesudah PR #45 merged). `main` LMS memegang versi 197 baris. Repo FMS memegang draf lama dari 20 Des. | **Terbuka**, Paket 0-A |
| T-2 | LMS PR #48 (merged 21 Des) baru memenuhi sebagian kontrak final: tidak ada tombol lepas, tutup, coba lagi, status `ditutup`, kirim ulang `:r<n>`, perintah backfill, email ringkasan finance. | **Terbuka**, L-7 |
| T-3 | PR #48 tertulis "merge setelah Paket E 3a live", tetapi sudah merged. Per 20 Des produksi LMS masih `412bcce`. | **Terbuka**, L-A |
| T-4 | Kontrak butir 8 ("web utama tetap proses sekarang") tidak sesuai kenyataan: FMS PR #7 dan branch web `claude/fms-integration-ypdl2e` membangun jalur web → FMS. | **Diputuskan** (K-U1); teks kontrak diubah di 0-A |
| T-5 | Teks F-1 kontrak menyebut scope `participant-payments:write` "tanpa endpoint, boleh dihapus". Scope itu dipakai FMS PR #7. | **Terbuka**, 0-A. Jangan dihapus |
| T-6 | Jadwal kontrak §7 bentrok dengan FMS #97 (deploy PR #5 pada 6 Jan, PR #6 pada 6 sampai 20 Jan, pembekuan 23 Des sampai 5 Jan). Cek PPN inklusif produksi (#84) juga belum dijalankan. | **Terbuka**, jadwal bagian 6 |
| T-7 | Akun kas penampung Midtrans: "Midtrans (dalam penyelesaian)" untuk jalur web (#108) dan akun kliring "Saldo Midtrans" untuk jalur LMS. **Keputusan FMS #104 (21 Des): tanggal saldo awal ≥ 1 Jan 2027, dibuat di luar pembekuan 23 Des – 5 Jan.** Usulan awal dokumen ini (saldo awal ≤ 31 Des 2026) **dibatalkan** oleh #104. Satu atau dua akun bergantung pada akun Midtrans LMS dan web sama atau beda. | **Terbuka**, Paket 0-B |
| T-8 | Baris `gagal` tanpa pemulihan; payload beku memuat data pembeli tanpa kebijakan retensi. | `gagal`: L-7. Retensi: **diputuskan** (K-U2), L-7 |
| T-9 | GitHub Actions LMS mati karena penagihan akun; tidak ada CI otomatis. | **Diputuskan** (CI-1): CI lokal dijalankan dan dilaporkan; berlaku juga di FMS dan web |
| T-10 | Sisi web: PR #66 dibuka 21 Des (W-1 selesai). D1 dijawab K-U1; D8 diputuskan 90 hari (K-W2). D2 sampai D7 dan D9 sampai D15 belum disetujui (D3 dan D7 menahan email, D15 menahan staging). | **PR dibuka**; D-web sisanya terbuka |
| T-11 | CI GitHub merah di tiga repo (web PR #66 dan `main`, LMS `main`, FMS `main` dan PR #6; job 2 sampai 23 detik, pola Actions diblokir penagihan). Bukti tes hanya klaim developer. | **Diterima pemilik** dengan syarat CI lokal (CI-1, bagian 8) |
| T-12 | Query volume di instruksi 03 versi pertama salah (lima kesalahan). Diganti `W2-query-volume.sql`. | **Selesai** |
| T-13 | Usulan W-2 menyebut pengakuan e-learning web "saat terbit, sama dengan jalur LMS": keliru, jalur LMS mengakui selama masa akses. | **Diputuskan** (W2-1): jaring pengaman sementara |
| T-14 | Tanggal go-live web bertabrakan (K-U1/K-U5: 1 Feb; FMS #104 dan #122: setelah tutup buku Januari selesai; K-U3: tutup buku Januari ≥ 20 Feb). | **Diputuskan** (K-U9, 23 Des): ikuti #122; go-live adalah syarat, bukan tanggal |
| T-15 | PR #66 (web) di-merge pemilik 22 Des 00:36 UTC dengan head `1f46933`: perbaikan K-W1, K-W2, K-W4, K-W5 belum masuk. FMS PR #7 berstatus konflik (`dirty`, tertinggal 106 commit dari `main`) sejak PR #6 di-merge. | **Terbuka**: perbaikan web di PR baru; FMS merekonsiliasi PR #7 |

## 4. Paket 0 (sampai 22 Des)

| Paket | Pelaksana | Isi | Selesai bila |
|---|---|---|---|
| **0-A** | Developer LMS dan FMS | Gabungkan kontrak final ke `main` LMS lewat PR baru. Ubah teks kontrak: §1 butir 8 dan §2 (K-U1), §6 F-1 (T-5), §7 jadwal dan batas keras (bagian 6 dokumen ini, K-U3), bagian retensi (K-U2). Salin berkas yang sama persis ke `docs/` FMS, tulis hash commit sumber di kepala berkas, hapus draf lama (`claude/jolly-brown-k2zgu0`). | Berkas identik (hash sama) di dua repo, tanpa penanda `[USULAN]` |
| **0-B** | Administrator dan Finance Manager FMS | Buat akun kas "Saldo Midtrans" (data, bukan kode, boleh selama pembekuan), saldo awal 0, bertanggal **≥ 1 Jan 2027** (#104), dibuat di luar pembekuan 23 Des – 5 Jan. Konfirmasi tertulis: pelunasan manual → `perlu_ditinjau`, saluran pemberitahuan baris `perlu_ditinjau`, awalan `KW-LMS-`, akun Midtrans LMS dan web sama atau beda, **tanggal tutup buku Januari ≥ 20 Feb 2027** (K-U3). | Jawaban tertulis ke sesi audit |
| **0-C** | Sesi audit dan CEO | Catat K-U1 sampai K-U4 di `BUSINESS-DECISIONS.md` FMS (Lampiran A), nomor mengikuti urutan terakhir. | Tercatat |

## 5. Jalur kritis

FMS adalah jalur kritis: PR #5 (deploy 6 Jan) → PR #6 (merge dan deploy 6 sampai 20 Jan) → PR #7 (jalur web) → `lms-sales`. Web utama tidak bisa go-live sebelum PR #7 live di FMS. LMS tidak bisa masuk mode bayangan sebelum `lms-sales` ada di FMS staging. Selama FMS belum siap, outbox LMS menampung semua penjualan sejak 1 Jan, dan web utama tetap manual.

## 6. Jadwal (usulan; tenggat keras = tutup buku Januari ≥ 20 Feb)

> **Jalur LMS → FMS dipercepat** (22 Des): jadwal tahap M0 sampai M6 di `RENCANA-PERCEPATAN-INTEGRASI-LMS-FMS-2026-12-22.md` menggantikan baris jalur LMS di tabel ini (uji sambung 6–12 Jan, mode bayangan 13–26 Jan, go-live LMS 26–27 Jan). Jalur web tidak berubah.

| Tanggal | LMS | FMS | Web utama | Gerbang |
|---|---|---|---|---|
| 21–22 Des | 0-A | 0-A, 0-B | W-1: buka PR | G-A |
| sampai 30 Des | L-A (3a live, 365 hari, kode produk, deploy outbox, flag mati) | Akun kliring (data) | W-1 diaudit; W-2 kajian volume dan usulan | G-B, G-W1 |
| 23 Des – 5 Jan | L-7 (L-8 setelah konfirmasi aturan) | F-1 sampai F-7 di branch, **tidak merge** | W-2 usulan, W-3 persiapan, jawaban D-web | G-C |
| 6 Jan | | Deploy PR #5 (#97) | | |
| 6 – 20 Jan | Uji dengan FMS tiruan; siapkan staging | Merge dan deploy PR #6 (#97); **PR #7 direview dan di-merge sekitar 13 Jan** (dasar `lms-sales`) | W-2 implementasi di PR terpisah bila disetujui | **Titik tinjau jadwal 20 Jan** |
| 20 – 27 Jan | I-1 uji sambung (staging menjalankan branch `lms-sales` sejak 6 Jan) | `lms-sales` di-merge 21–22 Jan, deploy produksi 22–25 Jan | Uji staging kontrak §17 | G-D, G-W3 |
| 27 Jan – 3 Feb | I-2 mode bayangan | | Menunggu syarat go-live (#104, #122) | G-E, G-F |
| 3 – 13 Feb | I-3 backfill, produksi, kuras outbox | Finance cek total harian | Pantau 14 hari | G-G |
| sebelum 20 Feb | Selesai | Selesai | Selesai | Tutup buku Januari tidak lebih awal dari 20 Feb |
| setelah tutup buku Januari selesai | | | **Go-live web** bila semua syarat 6b terpenuhi (perkiraan awal Maret) | G-W4 |

**Titik tinjau 20 Jan:** bila PR #6 belum merged, sesi audit dan pemilik menyusun ulang jadwal. Go-live web tidak digeser diam-diam oleh developer.
**Go-live web mengikuti syarat, bukan tanggal (K-U9, #104, #122):** go-live web terjadi setelah tutup buku akrual Januari 2027 selesai dan PR #6 terpasang di produksi, dan hanya bila syarat 6b terpenuhi. Tidak ada tanggal yang dijanjikan; perkiraan awal: awal Maret 2027 (tutup buku Januari paling cepat 20 Feb, K-U3). Tidak ada tanggal cadangan. Developer tidak menetapkan tanggal sendiri; pemilik menetapkannya setelah syarat terbukti. Pesanan web tetap manual sampai go-live.

### 6b. Syarat go-live web (#104, #122, K-U9)

Go-live web terjadi **setelah** tutup buku akrual Januari selesai (#104, #122). Semua syarat di bawah harus **terbukti** sebelum pemilik menetapkan tanggal go-live (G-W3 lalu G-W4). Bila salah satu belum berjalan, #107 menyatakan integrasi **tidak go-live**.

| # | Syarat | Pemilik | Bukti |
|---|---|---|---|
| 1 | PR #5 live di produksi FMS (6 Jan) dan PR #6 live (6–20 Jan); cek PPN inklusif produksi (#84) sudah dijalankan | Administrator, Finance Manager | Catatan deploy dan hasil `db:audit-ppn-inklusif` |
| 2 | **PR #7 direkonsiliasi dengan `main`** (konflik, tertinggal 9 commit), direview manusia, diaudit ulang, di-merge (rencana sekitar **13 Jan**, karena menjadi dasar `lms-sales`) dan di-deploy; tidak harus menunggu tutup buku Januari karena fiturnya inert sampai kredensial dan tanggal go-live diisi | Developer FMS | G-D untuk jalur web; replika CI |
| 3 | Rekonsiliasi PR #7 **dimulai sekarang di branch** (pembekuan hanya melarang merge dan deploy); target siap review **30 Des** | Developer FMS | Branch bebas konflik, tes hijau lokal |
| 4 | Akun "Midtrans (dalam penyelesaian)" dibuat (saldo awal 0, tanggal ≥ 1 Jan 2027, #104/#108) setelah pembekuan; kredensial integrasi dan IP allowlist terpasang; tanggal go-live diisi **saat go-live** | Administrator | Pengaturan Integrasi, checklist kesiapan FMS |
| 5 | **#105:** bukti di staging bahwa status bayar berasal dari **webhook server Midtrans**, disaksikan Administrator | CEO (penanggung jawab sisi web, #106) | Catatan uji bertanda |
| 6 | **#113:** pencocokan harian pembayaran web dengan laporan settlement Midtrans siap berjalan; **#107:** Finance Manager meninjau mingguan, peninjau harian kotak Pengecualian ditetapkan (pelaksana dan cadangan #117) | Administrator, Finance Manager | SOP dan jadwal tertulis |
| 7 | Sisi web: perbaikan K-W5 dan K-W1, K-W2, K-W4 di PR baru; PHP 8.1 diperiksa; versi MySQL/MariaDB dijawab (D15) sebelum `migrate` produksi | Developer web | CI lokal, jawaban hosting |
| 8 | W-2: LMS menyatakan siap tertulis (4 Jan); guard e-learning aktif **paling lambat 3 hari sebelum go-live web** (rencana paling awal 26 Jan boleh dipertahankan karena manfaat satu pintu tidak bergantung pada go-live) | Developer web, developer LMS | G-W2 |

**Beban kerja:** go-live web sesudah tutup buku Januari menghindari tumpang tindih dengan UAT paralel buku akrual (pengesahan tertulis akuntan paling lambat 15 Jan, #96) dan tutup buku Januari. Pencocokan harian dan tinjauan kotak Pengecualian (#107, #113) baru mulai setelah go-live.

**Titik tinjau:** 20 Jan (status PR #6 dan PR #7) dan saat tanggal tutup buku Januari ditetapkan Finance (menentukan perkiraan go-live web). Tidak ada tanggal cadangan.

## 7. Gerbang audit

Sesi audit menulis `docs/AUDIT-INTEGRASI-LMS-FMS-<tanggal>.md` di tiap gerbang. Developer **tidak melanjutkan** ke paket berikutnya sebelum gerbang berstatus lulus atau lulus bersyarat.

| Gerbang | Yang diperiksa |
|---|---|
| **G-A** Kontrak | Berkas identik (hash) di LMS `main` dan FMS `docs/`; tanpa `[USULAN]`; §1 butir 8, §6 F-1, §7, retensi sudah diperbarui; konfirmasi 0-B terjawab. |
| **G-B** Prasyarat produksi | Bukti L-A butir 1–4; tidak ada kursus aktif tanpa kode produk atau durasi; `FMS_SYNC_ENABLED` mati di produksi; akun kliring ada dan tanggal saldo awalnya sah. |
| **G-C** LMS L-7 | Lihat dokumen 01. `Transaction.php`, `TransactionCode.php`, jalur `apply*` byte-identik dengan `main`; test D3 tak berubah; matriks butir kontrak → tes; suite penuh dilaporkan apa adanya; migrasi aditif; tanpa data pembeli di log; mati = nol permintaan keluar. |
| **G-D** FMS `lms-sales` | Lihat dokumen 02. Tiap kode respons kontrak punya tes; pelanggaran kunci unik tidak pernah 500; test emas kas dan hash periode tertutup tak berubah; `db:reconcile` bersih; contoh hitung tangan cocok; uji mutasi; PR terpisah dari #6, #7, #8; reviewer Finance Manager dan Administrator tercatat. |
| **G-E** Uji sambung LMS | 15 skenario (dokumen 01 bagian 5) lulus melawan FMS staging sungguhan. |
| **G-F** Mode bayangan | Total harian LMS = kwitansi FMS staging = laporan Midtrans, selisih nol atau terjelaskan satu per satu; semua baris `perlu_ditinjau` punya penyelesaian; data staging dihapus. |
| **G-G** Go-live LMS | Per target: jumlah transaksi lunas LMS (≥ 1 Jan, nominal > 0) = jumlah baris outbox = `terkirim` + `perlu_ditinjau` + `ditutup`; Σ `gross_amount` LMS = Σ kwitansi FMS + Σ baris `perlu_ditinjau` dan `ditutup` yang dijelaskan; saldo akun kliring cocok dengan dana Midtrans yang belum settle; backfill selesai sebelum tutup buku. |
| **G-W1** Web PR | PR dibuka dari branch yang ada; fitur mati bawaan terbukti (nol baris `fms_outbox`, tak ada menu atau kolom baru); semua test lama hijau; migrasi aditif; tanpa data pribadi di log. **Bukti tes = CI lokal** (bagian 8); K-W5 selesai; jawaban versi MySQL/MariaDB (row format) tersedia sebelum `migrate` produksi; PHP 8.1 diperiksa sebelum staging (G-W3). |
| **G-W2** Kajian satu pintu | Hasil query volume, opsi pengalihan, dampak SEO dan pesanan berjalan, dalam bentuk usulan keputusan. |
| **G-W3** Uji staging web | Skenario kontrak FMS §17 yang tercantum di dokumen 03 lulus melawan FMS staging; jawaban D15 (hosting) tersedia; kredensial FMS dan akun penerima siap. Bukti **#105**: status bayar berasal dari webhook server Midtrans di staging, disaksikan Administrator (penanggung jawab sisi web: CEO, #106). Pencocokan harian settlement (#113) dan tinjauan #107 (FM mingguan, peninjau harian kotak Pengecualian) sudah siap berjalan. |
| **G-W4** Go-live web | `FMS_GO_LIVE_DATE` = go-live kredensial FMS = tanggal yang ditetapkan pemilik setelah syarat 6b terbukti, diisi paling akhir; email tetap mati sampai teks disetujui; pembayaran sungguhan pertama terpantau sampai invoice terbit di FMS dan kotak "perlu tindakan" kosong. |

## 8. Format laporan developer dan kondisi berhenti

**Tiap paket dilaporkan dengan:** (1) ringkasan satu paragraf dan daftar commit; (2) matriks butir kontrak → tes (nomor butir, nama tes, hasil); (3) hasil tes **apa adanya**: perintah, jumlah lulus dan gagal, penjelasan tiap kegagalan (pra-ada di `main` atau baru); (4) deviasi dari kontrak, tiap deviasi = usulan keputusan di dokumen terpisah; (5) hal yang **tidak** terverifikasi; (6) langkah deploy dan rollback.

**Bukti tes tanpa CI GitHub (CI-1, diputuskan pemilik 21 Des):** CI GitHub yang merah tidak menghalangi, **selama CI lokal dijalankan dan dilaporkan.** "CI lokal" = menjalankan langkah yang sama dengan berkas `.github/workflows/*.yml` repo itu (siapkan `.env` dari `.env.example`, pasang dependensi, jalankan seluruh tes, dan pemeriksaan gaya kode atau typecheck bila ada di workflow), dengan keluaran dilampirkan di PR. Dijalankan ulang setelah **setiap** commit yang mengubah kode. Hasil dilaporkan apa adanya, termasuk kegagalan lama yang sama dengan baseline `main`. Sesi audit memeriksa laporan itu dan dapat meminta reproduksi sampel.

**Berhenti dan tulis usulan keputusan bila:** kontrak dan kode saling bertentangan; harus menyunting kode uang LMS (D3) atau buku kas FMS; FMS PR #6, #7, atau #8 harus diubah agar pekerjaan jalan; muncul aturan pengakuan atau pajak yang belum diputuskan; hasil tes tidak bisa dijelaskan.

## 9. Yang masih menunggu

**Finance (0-B):** pelunasan manual, saluran pemberitahuan `perlu_ditinjau`, awalan `KW-LMS-`, akun Midtrans sama atau beda, tanggal tutup buku Januari.
**Konsultan pajak:** masa simpan dokumen keuangan (K-U2); faktur kode 08 untuk pembeli perorangan setelah PKP (pemicu: peringatan omzet 80%).
**Developer FMS:** konfirmasi kunci kirim ulang `lms-tx:<id>:r<n>` dan penanganan kunci unik (200/409, bukan 500).
**Pemilik, sisi web (D1 sampai D15 di dokumen web):** D1: go-live mengikuti #104/#122 (K-U9); tanggal ditetapkan saat syarat terbukti. D3 dan D7 (teks dan penyalaan email) menahan `FMS_EMAIL_ENABLED`. D15 (pertanyaan hosting) menahan uji staging. **D8 sudah diputuskan** (K-W2): payload web dikosongkan 90 hari setelah status akhir, sama dengan LMS. D2, D4 sampai D6, D9 sampai D14 belum disetujui dan tidak menahan apa pun; sesi audit dapat membahasnya terpisah.
**Pemilik, LMS:** tiga aturan akses web utama 2 tahun (dokumen 01, L-8).

---

## Lampiran A: teks keputusan untuk dicatat (oleh CEO atau sesi audit)

- **K-U1 Dua jalur integrasi dan satu pintu e-learning.** Web utama masuk FMS lewat `participant-payments`; LMS lewat `lms-sales`; kontrak LMS-FMS butir 8 diubah. E-learning murni diarahkan ke checkout LMS; program BNSP tetap di web. Go-live web 1 Feb 2027; pesanan web Januari 2027 tetap manual. Cara pengalihan dinilai developer web setelah volume dicek. *Keputusan CEO, dikonfirmasi di sesi audit, 21 Des 2026.*
- **K-U2 Retensi payload outbox LMS.** Nama, email, dan NPWP dikosongkan 90 hari setelah `terkirim` atau `ditutup`, otomatis; masa simpan dokumen keuangan dikonfirmasi ke konsultan pajak.
- **K-U3 Tutup buku Januari 2027.** Paling cepat 20 Feb 2027, pengecualian satu kali; mode bayangan tidak dipendekkan; finance mengonfirmasi.
- **K-U4 Pemetaan laporan e-learning.** Satu garis "Pendapatan E-Learning" dengan kanal sebagai dimensi; dikerjakan setelah go-live.
| T-16 | **Koreksi atas rencana percepatan (P2):** `lms-sales` tidak bisa dibuat dari `main` secara mandiri. `createDraftTx`, `issueInvoiceTx`, `insertPaymentRowTx`, pengguna sistem, kolom `api_clients`, dan identitas pelanggan eksternal hanya ada di PR #7. | **Diputuskan**: `lms-sales` ditumpuk di atas PR #7; dokumen 04 |
