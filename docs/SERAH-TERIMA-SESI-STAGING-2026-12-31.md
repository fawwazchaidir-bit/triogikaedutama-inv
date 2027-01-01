# Serah Terima Sesi Staging, UAT, dan Backup (25–31 Desember 2026)

> **Pembaruan status, 1 Januari 2027** (menggantikan status di bawah; riwayat tidak ditulis ulang). Sumber: branch audit `claude/wonderful-archimedes-hj018u`.
>
> - **Deploy produksi buku akrual sudah dilaksanakan** malam 31 Des 2026 (#164, merevisi tanggal 5 Jan pada #159), kode `07084f5`, alat `671550a`. Enam langkah LULUS, 55 migrasi, saldo kas/bank identik sebelum dan sesudah, smoke 20 lulus / 0 gagal / 0 peringatan. Hasil: `AUDIT-DEPLOY-GABUNGAN-2026-12-28.md` §8. **Jangan menjalankan deploy ini lagi.**
> - **#83 disahkan** Alfina Nur Atika 31 Des 2026 (baris #83 `BUSINESS-DECISIONS.md`); gerbang terpenuhi.
> - **Paraf UAT inti** Elva Aditya dan Alfina Nur Atika ada di lembar fisik (dikonfirmasi CEO); unggahannya menyusul.
> - **Tindak lanjut sesudah deploy:**
>   - Sebelum tutup buku Januari, lewat halaman Pemeriksaan pembayaran: 2 pembayaran belum dialokasikan ke akun kas/bank, dan 8 pembayaran berakun bertanggal sebelum saldo awal akunnya (peringatan rekonsiliasi langkah 5, tidak menahan deploy).
>   - Finance Manager meninjau daftar invoice 2027 dari langkah 4.
>   - Uji pemulihan arsip HRIS, dan login/2FA atas hasil pulihan FMS.

Untuk sesi lain (developer maupun audit): **baca ini dulu** supaya pekerjaan yang sudah selesai tidak diulang. Rincian bukti ada di dokumen yang dirujuk.
Semua uji di server dijalankan CEO dan dilaporkan ke sesi ini; sesi ini tidak punya akses ke server mana pun.

**Branch:** `claude/focused-dirac-v7r264` (di atas `main` = `07084f5`). Tidak ada perubahan kode aplikasi, skema, atau migrasi: hanya dokumen dan `scripts/deploy/deploy-gabungan.sh`.

## 1. Sudah selesai, jangan diulang

| Pekerjaan | Hasil | Rincian |
|---|---|---|
| Staging FMS (salinan produksi tersamar) | Berjalan; 33 baris bukti "Terbukti" | [HASIL-STAGING-UAT.md](HASIL-STAGING-UAT.md) |
| Latihan rollback di staging | Lulus, 8 menit 22 detik | idem, C4–C5 |
| UAT inti | 64 dari 64 ✔, dijalankan CEO 28–31 Des. **Belum diparaf** Finance Manager dan Administrator | [UAT-INTI-DEPLOY-6-JAN-2027.md](UAT-INTI-DEPLOY-6-JAN-2027.md) |
| Cek PPN produksi | 0 invoice terbit berpajak INCLUSIVE; 2 konfigurasi INCLUSIVE dinonaktifkan CEO di produksi | HASIL-STAGING-UAT, catatan 28 Des |
| Uji #83 di staging | Semua langkah sesuai (30 Des), pernyataan akuntan belum ada | idem, catatan 30 Des |
| Backup produksi FMS + HRIS ke Google Drive | Aktif, terenkripsi, tiap 6 jam (skrip `07084f5`) | [RUNBOOK-BACKUP-LUAR-SERVER.md](RUNBOOK-BACKUP-LUAR-SERVER.md) |
| Uji pemulihan FMS dari Google Drive | Lulus (31 Des); database sementara dan berkas terbuka sudah dihapus | HASIL-STAGING-UAT, catatan 31 Des |
| Alat deploy gabungan versi Docker | Ditulis, diuji di container dengan data contoh | [DEPLOY-GABUNGAN-6-JAN-2027.md](DEPLOY-GABUNGAN-6-JAN-2027.md) |

## 2. Keputusan pada periode ini

Dicatat sesi audit di `BUSINESS-DECISIONS.md` branch `claude/wonderful-archimedes-hj018u` (belum di `main`).

| Keputusan | Isi |
|---|---|
| **#159** | **Deploy produksi 5 Januari 2027**, bukan 6 Jan. Nama berkas panduan dan UAT inti masih "6-JAN"; yang berlaku tanggal 5 |
| #157 (U-8) | Deploy gabungan PR #5 + PR #6, kode `07084f5` |
| #158 (U-12) | Alat deploy diterima di SHA **`671550a`** apa adanya. Pelaksana memeriksa sendiri di langkah 5 (lihat §4) |
| #160 (U-9) | UAT inti 64 skenario cukup sebelum deploy; sisanya sebelum tutup buku Januari |
| #161 (U-10) | Pengesahan #83 paling lambat **4 Jan**; pengesahan lain dan konfirmasi non-PKP paling lambat 15 Jan |
| #162 (U-11) | Akuntan luar memeriksa pencocokan Januari 2027, satu kali; tidak menahan deploy |
| #156 | Staging tanpa pembatasan IP, dengan syarat password pintu |
| #163 | Backup luar server dikunci satu kunci, dipegang CEO |

Drive bersama tersendiri untuk FMS-HRIS (terpisah dari backup mesin lain) tercatat di runbook backup §2.

## 3. Masih terbuka

| Penanggung jawab | Pekerjaan | Tenggat |
|---|---|---|
| Alfina Nur Atika | Pernyataan tertulis #83 (gerbang 7) dengan teks §5 `INSTRUKSI-PENGESAHAN-83-P0-1.md` (branch audit), termasuk nomor jurnal uji dan pembaliknya; dikirim ke sesi audit untuk dicatat | **4 Jan** |
| CEO | `db:reconcile` staging **sesudah** uji #83 harus bersih (kriteria lulus sesi audit; hasilnya belum dilaporkan) | 4 Jan |
| Alfina Nur Atika | Periksa bukti migrasi, backup, rekonsiliasi, rollback, lalu paraf | 4 Jan |
| Elva Aditya | Ulangi B3, C16, R4, NK4, PB2, LP4, LP6 lalu paraf; lengkapi transaksi Desember di produksi sebelum tutup buku | 4 Jan |
| CEO | GO / NO-GO; tunjuk akuntan luar (#162, tidak menahan deploy) | 4 Jan |
| CEO (pelaksana) | Deploy dengan alat `671550a` | **5 Jan** |
| Sesudah deploy | Pengesahan #85, #89, #91, non-PKP (#110), #150 | 15 Jan |
| Sesudah deploy | Uji pemulihan arsip HRIS; pemberitahuan otomatis bila backup gagal (runbook backup §8a) | — |

## 4. Jebakan yang sudah ditemukan

- **Deploy langkah 5 (#158):** skrip hanya **menampilkan** `Tanggal mulai buku akrual | PKP: 2027-01-01|f`, tidak menghentikan bila berbeda, dan tetap menulis "LULUS". Bila nilainya bukan `2027-01-01` dan `f`, jangan jalankan langkah 6.
- **Rollback dua kali (#158, S-2):** sebelum mengulang dari langkah 1, pastikan `/srv/fms-deploy` tidak lagi memuat berkas `lulus.*`.
- **Dua server berbeda.** Staging berada di VPS yang juga dipakai staging Te-One; produksi FMS dan HRIS di VPS lain. Periksa server sebelum memberi perintah: `/opt/trilogika-invoice` ada = produksi, `/opt/fms-staging` ada = staging.
- **Caddy staging milik Te-One.** Deploy ulang Te-One dapat menghapus blok staging FMS. Jangan jalankan runbook staging langkah 3 dan 7 apa adanya, dan jangan `docker system prune`.
- **Buku akrual staging mulai 1 Okt 2026** (produksi: 1 Jan 2027), tetapi pembukuan kas staging mulai November. Untuk uji #83 dibuat akun bank `UJI #83` bersaldo Rp0 per 1 Sep 2026: **hanya di staging**, jangan dipakai transaksi lain, jangan ditiru di produksi.
- **Jangan tutup buku atau mengunci saldo awal akrual di staging** selama UAT.
- **Penyamaran ulang staging:** alat `07084f5` berakhir GAGAL karena alamat lembaga; pakai `90d40f5`.
- **age 1.4 ke atas** membuat kunci `age1pq1…` yang ditolak age 1.1.1 di server. Pakai `age-keygen -pq=false`.
- **Peran akun layanan di Drive harus Pengelola konten.** Kontributor tidak dapat membuang ke Sampah (retensi gagal); Pengelola dapat menghapus permanen.
- **Status backup** baru tertulis sesudah seluruh putaran selesai; "GAGAL — berkas status tidak ada" saat putaran pertama masih berjalan bukan kerusakan.

## 5. Belum diuji

- Urutan deploy dua tahap (35 → 51 → 55 migrasi) pada data produksi, dan tanggal sistem Januari 2027. Di staging ke-55 migrasi diterapkan sekaligus.
- Login/2FA dengan `DATA_ENCRYPTION_KEY` atas hasil pulihan dari Drive.
- Pemulihan arsip HRIS.
- Pencocokan angka Januari (bagian B, M, N lembar UAT akrual): menunggu data Januari 2027.

## 6. Batasan yang berlaku

- `main` dibekukan; penggabungan menunggu sesi audit/CEO.
- Repo ini publik: jangan menulis alamat server, ID Drive, saldo, nama pelanggan, nomor invoice, password, atau kunci.
- Tidak ada transaksi uji di produksi (#140d).
- Paraf dan pernyataan diisi sendiri oleh yang bersangkutan; developer tidak mengisi atas nama orang lain (#98).
