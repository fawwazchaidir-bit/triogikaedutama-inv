# Instruksi pengesahan #83 (angka 3-2100 pada skenario P0-1)

> **Untuk:** Alfina Nur Atika, sebagai akuntan pengesah (#96). Pelaksana di FMS: Finance Manager (Elva Aditya), karena jurnal manual hanya dapat dicatat dan dibalik oleh Finance Manager.
> **Tenggat:** paling lambat **4 Jan 2027** (#161; deploy produksi 5 Jan, #159). Pengesahan ini satu-satunya yang menahan deploy.
> **Tempat:** **server STAGING saja.** Jangan dijalankan di produksi. Waktu: sekitar 30–45 menit.
> **Dasar:** keputusan #83 (K-9, aturan R10a), `AUDIT-P0-AKRUAL-2026-12-15.md` §3 dan lampiran A, `CATATAN-RILIS-AKRUAL-P0.md` §4 butir 1.

## 1. Yang disahkan

Bila jurnal tahun lalu (bertanggal **sebelum** tanggal mulai buku akrual, *S*) dibalik pada tanggal **≥ S**, buku akrual tidak mencatat pembalik itu sebagai pendapatan atau piutang periode berjalan. **Kedua kakinya dialihkan ke 3-2100** sebagai koreksi saldo awal, sehingga:

- 3-2100 menerima **Debit X dan Kredit X, bersih 0**;
- laba rugi akrual periode berjalan **tidak** berubah;
- piutang 1-1300 di buku akrual tetap **sama dengan sub-buku invoice**;
- jembatan laba (kas → akrual) menampilkan baris **"Koreksi periode lalu"** sebesar X, dengan selisih **tak terjelaskan = 0**.

Alasannya: saldo awal akrual sudah menetralkan jurnal keliru itu (lewat reset 1-1300 ke sub-buku invoice, lawan 3-2100), jadi pembaliknya harus berdampak nol. Contoh angka resmi: `CATATAN-RILIS-AKRUAL-P0.md` §4 butir 1.

## 2. Persiapan

1. Login ke FMS **staging** (bukan produksi) sebagai Finance Manager.
2. Catat tanggal mulai buku akrual staging (*S*). Di staging, *S* sengaja dimundurkan ke awal bulan, dua bulan lalu (runbook staging langkah gerbang 4). Untuk Desember 2026, nilainya **1 Okt 2026**. Bila ragu, minta Administrator menjalankan perintah cek `accrualStartDate` di runbook.
3. Catat angka **sebelum** uji, lalu screenshot:
   - saldo akun **3-2100** di neraca buku akrual;
   - saldo **1-1300** di buku akrual dan total **sub-buku piutang** (laporan umur piutang / invoice belum lunas);
   - laba rugi akrual bulan berjalan.

## 3. Langkah uji (skenario lampiran A)

| # | Langkah | Catatan |
|---|---|---|
| 1 | Menu **Jurnal → Jurnal manual**. Catat jurnal **Debit 1-1300 Piutang Usaha Rp500.000 / Kredit 4-2100 Pendapatan Rp500.000**, tanggal **satu hari sebelum S** (mis. 30 Sep 2026). Keterangan: "UJI P0-1 #83, jurnal keliru tahun lalu" | Ini meniru jurnal keliru tahun lalu. Bila ditolak karena periode tertutup, pakai jurnal manual lama yang sudah ada dengan tanggal < S, dan catat nomornya |
| 2 | Pada jurnal itu klik **Balikkan**, dengan alasan "UJI P0-1 #83". Pembalik bertanggal **hari ini** (≥ S) | Inilah "pembalik jurnal sebelum S" |
| 3 | Buka buku akrual: buku besar **3-2100** periode berjalan | Harus ada baris pembalik dengan memo **"Koreksi saldo awal (pembalik jurnal sebelum S)"**: **Debit 500.000** (dari 4-2100) dan **Kredit 500.000** (dari 1-1300) |
| 4 | Bandingkan dengan angka sebelum uji | Lihat kriteria lulus di §4 |
| 5 | Buka **jembatan laba** (kas → akrual) bulan berjalan | Ada baris **"Koreksi periode lalu"** sebesar 500.000; **tak terjelaskan = 0** |

## 4. Kriteria lulus (semua harus terpenuhi)

| Pemeriksaan | Harus |
|---|---|
| Mutasi 3-2100 dari pembalik | Debit 500.000 dan Kredit 500.000, **bersih 0** |
| Saldo 3-2100 sesudah vs sebelum | **Sama** |
| 1-1300 buku akrual | **Sama dengan sub-buku piutang** (tidak berubah) |
| Laba rugi akrual bulan berjalan | **Tidak berubah** karena uji ini (tidak ada pendapatan −500.000) |
| Jembatan laba | "Koreksi periode lalu" = 500.000; **tak terjelaskan = 0** |
| Rekonsiliasi | Administrator menjalankan `db:reconcile` di staging sesudah uji: **bersih** |

Buku **kas** memang mencatat pembalik itu di bulan berjalan. Itu benar dan bukan kegagalan: buku kas tidak diubah oleh buku akrual.

**Bila ada satu saja yang tidak terpenuhi:** jangan mengesahkan. Kirim screenshot ke CEO dan sesi audit. Deploy 5 Jan ditahan sampai ada penjelasan.

## 5. Pengesahan (diisi Alfina)

> Saya, **Alfina Nur Atika**, akuntan pengesah buku akrual (#96), telah menguji skenario P0-1 di server staging pada tanggal **____ / ____ / 20____** (jurnal uji no. **__________**, pembalik no. **__________**).
> Angka 3-2100 pada skenario P0-1 **bersih 0** (Debit 500.000, Kredit 500.000). 1-1300 sama dengan sub-buku piutang, laba rugi akrual tidak berubah, dan jembatan laba tidak memiliki selisih tak terjelaskan. Perlakuan ini **sesuai keputusan #83 dan benar secara akuntansi**.
>
> Tanda tangan / paraf: ____________________

Lampirkan screenshot sebelum/sesudah. Kirim foto lembar ini (atau teks yang sama lewat pesan tertulis dari Alfina) ke CEO. CEO meneruskannya ke sesi audit untuk dicatat sebagai gerbang #83 terpenuhi.

**Sesudah uji:** jurnal uji di staging boleh dibiarkan, karena staging bukan data resmi. Jangan dicatat di produksi.
