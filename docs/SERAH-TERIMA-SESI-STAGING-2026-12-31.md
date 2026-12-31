# Serah Terima Sesi Staging, UAT, dan Backup (25–31 Desember 2026)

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

## 2. Pilihan CEO pada periode ini

| Pilihan | Status pencatatan |
|---|---|
| U-8 deploy gabungan PR #5 + PR #6 pada 6 Jan (opsi A); U-9, U-10, U-11 opsi A | Menunggu nomor keputusan dari sesi audit (#98a) |
| Staging tanpa pembatasan IP, dengan syarat password pintu | #156 (branch audit `claude/wonderful-archimedes-hj018u`) |
| Backup luar server dikunci **satu** kunci, dipegang CEO; Alfina tidak memegang kunci | Tercatat di runbook backup §1; belum bernomor |
| Drive bersama tersendiri untuk FMS-HRIS, terpisah dari backup mesin lain | Tercatat di runbook backup §2 |

## 3. Masih terbuka

| Penanggung jawab | Pekerjaan | Tenggat |
|---|---|---|
| Sesi audit | Tinjau `scripts/deploy/deploy-gabungan.sh` + panduannya (U-12), sebutkan SHA yang diterima. **Alat belum boleh dipakai di produksi sebelum itu** | 4 Jan |
| Sesi audit | Nomor keputusan U-8 s.d. U-11; catat #83 sesudah pernyataan akuntan diterima | 5 Jan |
| Alfina Nur Atika | Pernyataan tertulis #83 (gerbang 7); periksa bukti migrasi, backup, rekonsiliasi, rollback, lalu paraf | 5 Jan |
| Elva Aditya | Ulangi B3, C16, R4, NK4, PB2, LP4, LP6 lalu paraf; lengkapi transaksi Desember di produksi sebelum tutup buku | 5 Jan |
| CEO | Keputusan U-12; hubungi pemeriksa independen (U-11); GO / NO-GO | 5 Jan |
| Sesudah deploy | Uji pemulihan arsip HRIS; pemberitahuan otomatis bila backup gagal (runbook backup §8a) | — |

## 4. Jebakan yang sudah ditemukan

- **Dua server berbeda.** Staging berada di VPS yang juga dipakai staging Te-One; produksi FMS dan HRIS di VPS lain. Periksa server sebelum memberi perintah: `/opt/trilogika-invoice` ada = produksi, `/opt/fms-staging` ada = staging.
- **Caddy staging milik Te-One.** Deploy ulang Te-One dapat menghapus blok staging FMS. Jangan jalankan runbook staging langkah 3 dan 7 apa adanya, dan jangan `docker system prune`.
- **Buku akrual staging mulai 1 Okt 2026** (produksi: 1 Jan 2027), tetapi pembukuan kas staging mulai November. Untuk uji #83 dibuat akun bank `UJI #83` bersaldo Rp0 per 1 Sep 2026: **hanya di staging**, jangan dipakai transaksi lain, jangan ditiru di produksi.
- **Jangan tutup buku atau mengunci saldo awal akrual di staging** selama UAT.
- **Penyamaran ulang staging:** alat `07084f5` berakhir GAGAL karena alamat lembaga; pakai `90d40f5`.
- **age 1.4 ke atas** membuat kunci `age1pq1…` yang ditolak age 1.1.1 di server. Pakai `age-keygen -pq=false`.
- **Peran akun layanan di Drive harus Pengelola konten.** Kontributor tidak dapat membuang ke Sampah (retensi gagal); Pengelola dapat menghapus permanen.
- **Status backup** baru tertulis sesudah seluruh putaran selesai; "GAGAL — berkas status tidak ada" saat putaran pertama masih berjalan bukan kerusakan.

## 5. Belum diuji

- Urutan deploy dua tahap (35 → 51 → 55 migrasi) pada data produksi, dan tanggal sistem 6 Jan 2027. Di staging ke-55 migrasi diterapkan sekaligus.
- Login/2FA dengan `DATA_ENCRYPTION_KEY` atas hasil pulihan dari Drive.
- Pemulihan arsip HRIS.
- Pencocokan angka Januari (bagian B, M, N lembar UAT akrual): menunggu data Januari 2027.

## 6. Batasan yang berlaku

- `main` dibekukan; penggabungan menunggu sesi audit/CEO.
- Repo ini publik: jangan menulis alamat server, ID Drive, saldo, nama pelanggan, nomor invoice, password, atau kunci.
- Tidak ada transaksi uji di produksi (#140d).
- Paraf dan pernyataan diisi sendiri oleh yang bersangkutan; developer tidak mengisi atas nama orang lain (#98).
