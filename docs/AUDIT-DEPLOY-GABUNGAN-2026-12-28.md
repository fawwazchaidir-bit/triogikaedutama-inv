# Audit alat deploy gabungan 6 Jan 2027 (usulan U-12), 28 Desember 2026

> **Objek:** commit `671550a` (branch `claude/focused-dirac-v7r264`): `scripts/deploy/deploy-gabungan.sh` dan `docs/DEPLOY-GABUNGAN-6-JAN-2027.md`.
> **Dasar:** #97, #102, U-8 (dicatat sebagai keputusan bernomor pada hari yang sama), DEPLOYMENT §6a, §7.4 blok 0, §7.6. Audit saja; tidak ada yang dijalankan di produksi.

## 1. Kesimpulan

**Dapat diterima. SHA alat `671550a`**, tanpa temuan wajib. Ada dua saran (§3) yang sebaiknya diterapkan sebelum 6 Jan. Bila diterapkan, selisihnya saya audit ulang dan SHA baru menggantikan `671550a`.

## 2. Yang diverifikasi auditor

| Butir | Hasil |
|---|---|
| Jumlah migrasi 35 / 51 / 55 | ✅ Cocok dengan `192348a` / `7a7d490` / `07084f5` (dihitung dari git) |
| Migrasi PR #5 tidak berubah antara `7a7d490` dan rilis | ✅ Selisih `7a7d490..07084f5` di `prisma/migrations` hanya 4 migrasi **baru**. Checksum 51 migrasi yang diterapkan di tahap 1 sama dengan yang dibaca rilis di tahap 2 |
| Folder migrasi PR #5 di-mount ke image rilis | ✅ Layanan `migrate` memakai target `tools` yang berjalan sebagai root, jadi folder catatan ber-umask 077 tetap terbaca. `prisma migrate deploy` hanya menerapkan isi folder |
| Rilis `07084f5` = `main` | ✅ Head `main` saat audit |
| Urutan dan pagar langkah | ✅ Tiap langkah mensyaratkan langkah sebelumnya lulus dan menolak diulang. Kode harus `07084f5` sejak langkah 3, aplikasi harus mati di langkah 4–5, dan skrip menolak server staging |
| Titik rollback | ✅ Backup dibuat setelah aplikasi berhenti, checksum dicek, lalu arsip **dipulihkan ke database sementara** sebagai bukti dapat dipakai. Ada konfirmasi salinan ke luar server |
| Penghenti tahap 1 | ✅ K-14, C-14, dan C-18 diperiksa dari baris kueri pertama tiap skrip (penghenti keras sesuai §7.4 blok 0.2). Daftar invoice 2027 hanya ditampilkan untuk Finance Manager |
| Cek PPN inklusif | ✅ Berhenti bila ada invoice terbit berpajak inklusif (cabang B) |
| Rekonsiliasi | ✅ Dijalankan sebelum deploy sebagai pembanding, dan sesudah tahap 2 **sebelum** aplikasi menyala |
| Rollback | ✅ Database hasil deploy diganti nama, tidak dihapus. Arsip dipulihkan dengan `--single-transaction`, image lama yang disimpan dipasang lagi tanpa build ulang, tambalan klien PG16 tetap terpasang, lalu rekonsiliasi dijalankan |
| Kerahasiaan | ✅ Log hanya di server (`/srv/fms-deploy`, umask 077). Panduan melarang menempel log di chat atau repo |

## 3. Saran (tidak memblokir)

- **S-1, disarankan kuat:** langkah 5 hanya **menampilkan** `accrualStartDate` dan `isPkp`. Ubah menjadi pemeriksaan yang berhenti bila `accrualStartDate` ≠ `2027-01-01` atau `isPkp` = true (#110). Migrasi memang mengisi 2027-01-01, tetapi staging sempat memakai tanggal mulai yang dimundurkan untuk UAT, jadi pemeriksaan mesin lebih aman daripada mengandalkan mata manusia pada hari deploy.
- **S-2:** di akhir `rollback`, `mv … "$CATATAN/sebelum-rollback-"*/` akan gagal diam-diam bila sudah ada dua folder `sebelum-rollback-…` (rollback kedua). Akibatnya berkas `lulus.*` tertinggal dan deploy ulang tertolak. Simpan nama folder di variabel dan pindahkan ke folder itu saja.

## 4. Di luar cakupan alat (sudah tercatat di panduan)

Belum diuji dengan data produksi dan tanggal sistem 6 Jan 2027. Syarat GO masih berlaku: paraf UAT Elva dan Alfina, pengesahan #83 (U-10 menunggu CEO), backup luar server, dan pemberitahuan ke pengguna. U-9, U-10, dan U-11 masih menunggu jawaban CEO.

## 5. Keputusan CEO (28 Des 2026)

- **#158:** alat dipakai di `671550a` apa adanya; S-1 dan S-2 tidak diterapkan. Pelaksana wajib membaca baris `Tanggal mulai buku akrual | PKP` di langkah 5 dan **tidak** lanjut ke langkah 6 bila nilainya bukan `2027-01-01 | f`. Bila rollback pernah dijalankan dua kali, periksa dulu bahwa `/srv/fms-deploy` tidak lagi memuat berkas `lulus.*` sebelum mengulang dari langkah 1.
- **#159:** deploy dimajukan ke **5 Jan 2027**. Langkah `1-periksa` (hanya baca) boleh dijalankan sejak 4 Jan.

## 6. Status gerbang per 31 Des 2026 (laporan CEO, `17eed40`)

- Alat deploy tidak berubah dari `671550a` sampai `17eed40`; SHA yang diterima tetap **`671550a`** (#158).
- **#83 terpenuhi:** pernyataan tertulis Alfina Nur Atika (disampaikan CEO 31 Des 2026) atas uji ulang skenario P0-1 di staging 30 Des. Dicatat pada baris #83 `BUSINESS-DECISIONS.md`.
- UAT inti 64/64 terisi (#160). I2 (backup luar server) aktif; uji pemulihan FMS dari Drive lulus. Pemulihan HRIS serta login/2FA atas hasil pulihan belum diuji (tidak menahan deploy).

## 7. Deploy malam 31 Des 2026 (#164): konfirmasi CEO sebelum mulai

- Pelaksana di server, penyalin arsip ke luar server, dan pemegang kunci backup: **CEO**.
- Paraf UAT inti Elva Aditya dan Alfina Nur Atika: **sudah ada di lembar fisik**, dikonfirmasi manual oleh CEO; unggahan menyusul.

## 8. Hasil deploy produksi 31 Des 2026 (dilaporkan CEO, pelaksana CEO)

| Langkah | Hasil |
|---|---|
| 1-periksa | LULUS. Rekonsiliasi kode lama bersih (51 invoice, 80 baris pembayaran). Saldo pembanding tiga rekening dicatat pelaksana (nominal tidak ditulis di repo) |
| 2-bangun | LULUS. Image rilis dengan klien `pg_dump` 16.16 |
| 3-backup | LULUS. Arsip `trilogika_20261231_140549.dump` terbukti dapat dipulihkan; disalin ke luar server (konfirmasi CEO) |
| 4-tahap1 | LULUS. Migrasi PR #5; K-14, C-14, C-18 kosong |
| 5-tahap2 | LULUS. 55/55 migrasi; `2027-01-01 \| f`; rekonsiliasi bersih; saldo kas/bank **identik** dengan langkah 1. Dua peringatan data lama (tidak menahan): 2 pembayaran belum dialokasikan ke akun kas/bank (penampung 1-1450 = 0), dan 8 pembayaran berakun bertanggal sebelum saldo awal akunnya. Ditindaklanjuti Finance lewat halaman Pemeriksaan pembayaran sebelum tutup buku Januari |
| 6-nyalakan | LULUS. Smoke test 20 lulus, 0 gagal, 0 peringatan, 2 info |

**Rilis buku akrual (PR #5 + PR #6, kode `07084f5`) aktif di produksi sejak malam 31 Des 2026** (#164). Buku akrual mulai berjalan 1 Jan 2027. Tindak lanjut:
- Pagi 1 Jan: log backup memuat `[backup] OK`, dan pengiriman Drive sukses (`cek-status.sh`).
- Rekonsiliasi harian bersih (#160), termasuk butir 12 (buku akrual berjalan), yang mulai dihitung 1 Jan.
- Hari kerja pertama: daftar invoice 2027 dari langkah 4, dua peringatan di atas, dan pengumuman ke tim.
- Unggah lembar paraf UAT inti.
- Arsip titik rollback dan database `trilogika_gagal_*` (bila ada) jangan dihapus sampai tutup buku Januari.
