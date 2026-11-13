<!--roles:ADMIN-->
# Bab 22 — Operasional bagi Administrator dan Pemeriksaan Data

> **Peran:** Administrator memiliki **seluruh izin operasional** Finance Manager. Bab ini meringkasnya dan menjelaskan alat pemeriksaan data di server.

## 22.1 Yang dapat Anda lakukan di luar administrasi

Administrator dapat membuka semua menu dan melakukan semua aksi Finance Manager. Cara kerja rinci tiap modul ada di **Panduan Finance Manager** (dan Panduan Staf Administrasi Keuangan untuk sisi input); ringkasannya:

| Modul | Yang tersedia | Rujukan di Panduan Finance Manager |
|---|---|---|
| Dashboard | Ringkasan penagihan, periode, grafik | bab Dashboard Keuangan |
| Invoice | Buat, ajukan, **verifikasi & terbitkan**, kembalikan, batalkan, duplikasi, PDF | bab Invoice |
| Pembayaran | Catat, **balikkan**, **refund**, periksa rekening & DP | bab Pembayaran |
| Pengeluaran | Catat (langsung berlaku), **setujui/tolak/balikkan** | bab Pengeluaran |
| Kas & Bank | Transfer, penerimaan/non-operasional, pembalikan perlu klasifikasi, pemeriksaan pembayaran lama | bab Kas & Bank |
| Jurnal | Jurnal manual dan pembaliknya | bab Jurnal |
| Rekonsiliasi | Impor, cocokkan, **finalisasi**, buka kembali, Koreksi | bab Rekonsiliasi Bank |
| Laporan & Laporan Keuangan | Lihat dan ekspor | bab Laporan Operasional, Laporan Keuangan |
| Pajak | Rekap, register PPh, setoran, masukan tahun, **profil pajak** (Bab {{ref:19}}) | bab Pajak |
| Tutup Buku | Tutup bulan, buka kembali | bab Tutup Buku |

## 22.2 Pemisahan tugas

Walau Anda mampu melakukan semuanya, **kendali internal** bergantung pada pemisahan peran:

- Sistem melarang **pencatat menyetujui entrinya sendiri**. Bila Anda mencatat pengeluaran atau penerimaan yang memerlukan persetujuan, mintalah Finance Manager menyetujuinya.
- Hindari mengerjakan **seluruh** siklus (mencatat → menyetujui → menutup buku) sendirian; itu menghilangkan lapisan pemeriksaan yang dirancang sistem.
- Gunakan akun Administrator untuk **administrasi**, dan biarkan pekerjaan harian dilakukan akun Staf Administrasi Keuangan dan Finance Manager.

## 22.3 Alat pemeriksaan data di server (hanya-baca)

Tim teknis atau Administrator dengan akses server dapat menjalankan tiga alat berikut. Ketiganya **hanya membaca**: tidak ada data yang diubah. Hasilnya diserahkan kepada Finance Manager untuk diputuskan lewat aplikasi (dengan alasan dan jejak audit).

| Perintah | Fungsi |
|---|---|
| `npm run db:reconcile` | Pemeriksaan harian invarian pembukuan: saldo/status pembayaran = ledger, pembalikan dan refund valid, jurnal manual seimbang, jejak pengaitan akun utuh, rekonsiliasi bank final konsisten, kunci buku = periode tertutup terakhir, dan foto periode tertutup = hitung ulang. Keluar dengan kode ≠ 0 bila ada temuan; jadwalkan di cron server dan beri alarm |
| `npm run db:audit-payments` | Memeriksa **semua** pembayaran dalam lima kelompok (tanpa akun, rekening mungkin salah, sebelum/tepat saldo awal, punya pembalikan/refund, mungkin sudah dicatat sebagai penerimaan lain) dengan hitungan jujur rekening **terbukti** vs **belum terbukti**. Opsi `--invoice <nomor>` memeriksa DP sebuah invoice; `--amount <nominal>` mencari sebuah nominal di pembayaran, refund, entri kas, transfer, mutasi bank, dan jurnal |
| `npm run db:diagnose-reversals` | Membandingkan **saldo buku per tanggal** dengan mutasi bank (CSV) untuk satu akun, menandai tanggal awal penyimpangan, serta pembalikan atas pembayaran sebelum saldo awal dan pasangan pembayaran→pembalik pada hari berbeda sebagai **kandidat** penyebab |

Jalankan alat ini pada **salinan data** untuk analisis, dan jangan membalik atau mencatat ulang pembayaran secara manual berdasarkan hasilnya: pengaitan akun, konfirmasi, dan klasifikasi dilakukan Finance Manager di aplikasi (Kas & Bank → Pemeriksaan pembayaran / Pembalikan perlu klasifikasi).

## 22.4 Cadangan dan pemulihan

Cadangan basis data dan pemulihannya dijalankan dengan skrip `backup.sh` dan `restore.sh` di server; runbook lengkap dan daftar periksa sebelum produksi (≥ 2 Administrator, 2FA aktif dengan kode pemulihan tersimpan, uji pemulihan) ada di `docs/STAGING.md`. Simpan kunci enkripsi dan kunci induk integrasi **terpisah** dari cadangan basis data.

## Tips & Kesalahan Umum

- Jadwalkan `db:reconcile` harian dan tindak lanjuti setiap hasil tidak nol.
- Jangan memperbaiki angka lewat SQL langsung; semua koreksi lewat aplikasi agar tercatat di audit log.
- Uji pemulihan cadangan secara berkala; cadangan yang tidak pernah diuji belum tentu dapat dipulihkan.
