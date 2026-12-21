# Lembar Keputusan CEO — PR #7 Integrasi Web Utama → FMS (21 Desember 2026)

> **Untuk:** Fawwaz Chaidir, S.Psi. (CEO)
> **Dasar:** [`AUDIT-PR6-PR7-PR8-2026-12-21.md`](AUDIT-PR6-PR7-PR8-2026-12-21.md) §4; kontrak integrasi `docs/INTEGRASI-WEB-UTAMA.md` (di branch PR #7).
> **Mengapa perlu:** PR #7 berisi "keputusan pemilik" yang dicatat sesi developer (#88 dan #89 versi PR #7, kontrak v1.0/v1.1, sembilan pertanyaan terbuka). Bapak belum pernah mengonfirmasinya di daftar keputusan resmi. Nomornya juga bentrok dengan #88/#89 yang sudah Bapak konfirmasi untuk buku akrual. Jawaban Bapak di lembar ini dicatat sesi audit sebagai **#104 dst.**
> **Cara menjawab:** balas per nomor, misalnya *"1a setuju, 2d tolak — …"*. Butir yang Bapak tidak tahu jawabannya boleh dikosongkan.
> **Tidak mendesak:** PR #7 baru dikerjakan lagi setelah PR #6 terpasang (6–20 Jan 2027). Jawaban paling lambat **8 Januari 2027** sudah cukup.


> **✅ DIJAWAB CEO 21 Des 2026, dicatat sebagai #104–#117** (`BUSINESS-DECISIONS.md`):
> 1a ya, dimajukan → target per rekomendasi (setelah tutup buku Januari 2027 & PR #6 terpasang), #104 · 1b setuju → #105 · 1c **CEO** → #106 ·
> 2a setuju bersyarat → #107 · 2b → #108 · 2c → #109 · 2d setuju + pengaman → #110 · 2e → #111 · 2f → #112 · 2g → #113 ·
> 3.1–3.9 setuju → #114 (3.6 juga #109) · 4a → #115 · 4b ikuti 1a → #104 · 4c → #116 · 4d ikuti 2a → #107 ·
> 5a **non-PKP** (dikonfirmasi konsultan pajak, menurut CEO) → #110 · 5b **Alfina Nur Atika** → #107 · 5c **Alfina Nur Atika** → #113 · cadangan 5b/5c **Elva Aditya** → #117.

---

## Bagian 1 — Cakupan & jadwal

| No | Yang perlu diputuskan | Artinya | Rekomendasi auditor | Jawaban |
|---|---|---|---|---|
| **1a** | **Majukan integrasi web → FMS** dari jadwal RENCANA §11 ("setelah Q1 2027")? | Peserta yang membayar lewat website otomatis dibuatkan invoice dan pembayarannya di FMS, tanpa input manual staf | **Ya, dimajukan**, dengan target go-live **setelah tutup buku Januari 2027 selesai dan PR #6 terpasang** (paling cepat Februari 2027). Jangan bersamaan dengan bulan pertama buku akrual. | ☐ ya, target ____ ☐ tetap setelah Q1 |
| **1b** | **Bukti prasyarat:** website sudah memakai **webhook server Midtrans** (bukan hanya callback browser) | Kontrak mengklaim "sudah ada" tetapi belum dibuktikan. Tanpa itu, status bayar di website bisa keliru | **Wajib dibuktikan** di staging oleh tim web, disaksikan Administrator (Alfina Nur Atika), sebelum go-live | ☐ setuju |
| **1c** | **Siapa penanggung jawab sisi website** (tim/nama)? | Perbaikan di website dan uji bersama butuh pemilik yang jelas | — | Nama: ______ |

## Bagian 2 — Enam "keputusan pemilik" integrasi (#88 versi PR #7)

| No | Keputusan yang diajukan | Artinya secara bisnis | Rekomendasi auditor | Jawaban |
|---|---|---|---|---|
| **2a** | **Invoice terbit otomatis tanpa persetujuan Finance Manager.** Diterbitkan oleh "pengguna sistem" berperan Finance Manager; pengamannya kotak **Pengecualian integrasi** | Pengecualian dari aturan Staf-ajukan / FM-setujui (#23, #75). Cepat dan tanpa antre, tetapi tidak ada orang yang memeriksa sebelum terbit | ✅ **Setuju dengan tiga syarat:** (1) pencocokan **harian** pembayaran web dengan laporan settlement Midtrans (lihat 2g); (2) FM meninjau daftar invoice otomatis mingguan; (3) kotak Pengecualian wajib bersih sebelum tutup buku | ☐ setuju bersyarat ☐ setuju tanpa syarat ☐ tolak (FM tetap menyetujui) |
| **2b** | Dibuat akun kas **"Midtrans (dalam penyelesaian)"**. Pencairan Midtrans ke BCA dicatat Finance sebagai **Transfer** | Uang dari peserta "parkir" di akun Midtrans sampai cair ke bank; rekonsiliasi bank tetap cocok | ✅ **Setuju**, plus sistem **mewajibkan** akun penerima = akun penampung itu (bukan rekening bank) | ☐ setuju |
| **2c** | **Biaya layanan Midtrans tidak dicatat per transaksi.** Selisih saat pencairan dibereskan Finance (lebih → 4-2100, kurang → 6-1800) | Pencatatan lebih sederhana; biaya Midtrans muncul sebagai beban saat pencairan, bukan per peserta | ✅ **Setuju** | ☐ setuju |
| **2d** | **Tanpa PPN** pada invoice web (asumsi lembaga **non-PKP**) | Bila lembaga PKP atau kelak menjadi PKP, semua invoice otomatis kurang PPN dan laporan pajak salah | ✅ **Setuju bila lembaga memang non-PKP**, **dengan pengaman**: bila pengaturan perusahaan berstatus PKP, pesanan **tidak** diterbitkan dan masuk kotak Pengecualian. Mohon Bapak pastikan status PKP di 5a | ☐ setuju + pengaman ☐ tolak |
| **2e** | **Satu pelanggan per peserta**, dikenali dari **email** | Peserta yang mendaftar berkali-kali tercatat sebagai satu pelanggan | ✅ **Setuju** | ☐ setuju |
| **2f** | **Hanya pesanan online berbayar setelah tanggal go-live** yang dibuatkan invoice. Gratis, manual, dan data lama tidak | Data lama tidak ikut masuk; tidak ada invoice ganda dengan input manual | ✅ **Setuju** | ☐ setuju |
| **2g** | *(Usulan auditor, belum ada di PR #7)* FMS **tidak memercayai website begitu saja**: status kartu `capture` wajib `fraud_status = accept`; sebelum go-live ada **pencocokan harian** dengan laporan settlement Midtrans; pembayaran web berstatus "belum dicocokkan" sampai cocok | Mencegah pendapatan fiktif bila kredensial website bocor atau website salah kirim | ✅ **Setuju** (wajib sebelum go-live) | ☐ setuju ☐ tolak |

## Bagian 3 — Sembilan pertanyaan terbuka kontrak (§14)

Kontrak menyatakan kesembilannya "disetujui pemilik sesuai usulan", tetapi belum ada catatan resminya. Rekomendasi auditor: **setujui semuanya sesuai usulan**, kecuali Bapak ingin mengubah salah satunya.

| No | Pertanyaan | Usulan | Jawaban |
|---|---|---|---|
| 3.1 | Satuan baris invoice | "Peserta" | ☐ setuju |
| 3.2 | Satu pengguna sistem (tidak bisa login) per kredensial integrasi | Setuju | ☐ setuju |
| 3.3 | Email peserta kosong/tidak sah | Tidak dikirim ke FMS; ditandai "perlu tindakan admin" di website | ☐ setuju |
| 3.4 | Rekening yang tampil di invoice DP | Rekening BCA lembaga | ☐ setuju |
| 3.5 | Pengirim & isi email ke peserta | Templat disetujui pemilik (dikirim website) | ☐ setuju |
| 3.6 | Selisih pembulatan saat pencairan | Lebih → 4-2100 Pendapatan Lain-lain; kurang → 6-1800 Administrasi & Biaya Bank | ☐ setuju |
| 3.7 | Nama program berubah setelah invoice terbit | Invoice lama tidak berubah | ☐ setuju |
| 3.8 | Kegagalan permanen lalu diperbaiki | Website mengirim ulang dengan kunci baru; anti-ganda tetap terjaga | ☐ setuju |
| 3.9 | Pesanan dengan promo/referral | Hanya potongan harga yang dicatat; kode promo sebagai informasi | ☐ setuju |

## Bagian 4 — Aturan integrasi di era buku akrual (#89 versi PR #7)

Label "K-1…K-11" di PR #7 akan diganti **WI-1…WI-11** agar tidak tertukar dengan kode keputusan buku akrual.

| No | Butir | Usulan | Rekomendasi auditor | Jawaban |
|---|---|---|---|---|
| **4a** | WI-1: pesanan web **tanpa jadwal program yang sah** (invoice ≥ 1 Jan 2027) | **Ditolak ke kotak Pengecualian**. FMS tidak menebak tanggal; akuntan memutuskan per produk (bisa ditandai "diakui saat terbit") | ✅ **Setuju**. Pengakuan pendapatan adalah kebijakan akuntansi, bukan tebakan sistem | ☐ setuju |
| **4b** | WI-2: tanggal go-live & pembuatan akun Midtrans | Usulan PR #7: go-live ≥ 1 Jan 2027, akun dibuat sebelum Desember ditutup | ❌ **Diganti oleh 1a.** Go-live setelah tutup buku Januari; akun Midtrans dibuat dengan tanggal saldo awal ≥ 1 Jan 2027, **di luar** masa pembekuan 23 Des – 5 Jan | ☐ ikuti 1a |
| **4c** | WI-3 … WI-9, WI-11: ketetapan teknis (rentang > 366 hari = tanpa jadwal; jadwal satu sisi = tidak lengkap; tanpa layar isi periode; bidang nota kredit di API; PDF tidak diubah; ubah jadwal manual oleh Finance; peringatan tutup buku bila ada pengecualian terbuka; penjelasan ke Finance bahwa laba kas ≠ laba akrual) | Sesuai usulan | ✅ **Setuju** | ☐ setuju |
| **4d** | WI-10: terbit otomatis oleh pengguna sistem = pengecualian maker ≠ checker | Sama dengan 2a | Ikuti jawaban **2a** | ☐ ikuti 2a |

## Bagian 5 — Fakta yang perlu Bapak pastikan

| No | Pertanyaan | Jawaban |
|---|---|---|
| **5a** | Apakah Trilogika Edutama **PKP** (Pengusaha Kena Pajak)? | ☐ PKP ☐ non-PKP ☐ perlu cek konsultan pajak |
| **5b** | Siapa di Finance yang meninjau **kotak Pengecualian integrasi** harian? | Nama: ______ |
| **5c** | Siapa yang melakukan **pencocokan harian** dengan settlement Midtrans (2g)? | Nama: ______ |

---

**Setelah Bapak menjawab:**

1. Sesi audit mencatat jawaban sebagai keputusan **#104 dst.** dengan keterangan "dikonfirmasi langsung oleh CEO".
2. Developer menjalankan [`INSTRUKSI-PERBAIKAN-PR7.md`](INSTRUKSI-PERBAIKAN-PR7.md) sesuai jawaban itu.
3. PR #7 diaudit ulang sebelum merge.
