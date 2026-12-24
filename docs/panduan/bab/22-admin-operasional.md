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
| `npm run db:audit-payments` | Memeriksa **semua** pembayaran dalam lima kelompok (tanpa akun, rekening mungkin salah, sebelum/tepat saldo awal, punya pembalikan/refund, mungkin sudah dicatat sebagai penerimaan lain) dengan hitungan jujur rekening **terbukti** vs **belum terbukti**. Ringkasan juga memuat **data uji** (penandaan Finance): yang sudah ditinjau, yang tidak berlaku lagi karena syaratnya berubah, yang dibuka kembali, dan yang memenuhi syarat tetapi belum ditandai — angkanya sama dengan halaman. Opsi `--invoice <nomor>` memeriksa DP sebuah invoice dan, untuk pembayaran tanpa akun yang sudah dibalik, mencetak kondisi **baris pembaliknya** (tanggal, nominal, akun) serta apakah semua syarat data uji terpenuhi; `--amount <nominal>` mencari sebuah nominal di pembayaran, refund, entri kas, transfer, mutasi bank, dan jurnal |
| `npm run db:diagnose-reversals` | Membandingkan **saldo buku per tanggal** dengan mutasi bank (CSV) untuk satu akun, menandai tanggal awal penyimpangan, serta pembalikan atas pembayaran sebelum saldo awal dan pasangan pembayaran→pembalik pada hari berbeda sebagai **kandidat** penyebab |

Jalankan alat ini pada **salinan data** untuk analisis, dan jangan membalik atau mencatat ulang pembayaran secara manual berdasarkan hasilnya: pengaitan akun, konfirmasi, penandaan **data uji**, dan klasifikasi dilakukan Finance Manager atau Administrator di aplikasi (Kas & Bank → Pemeriksaan pembayaran / Pembalikan perlu klasifikasi). Migrasi tidak menandai transaksi apa pun.

## 22.4 Cadangan dan pemulihan

Cadangan basis data dan pemulihannya dijalankan dengan skrip `backup.sh` dan `restore.sh` di server; runbook lengkap dan daftar periksa sebelum produksi (≥ 2 Administrator, 2FA aktif dengan kode pemulihan tersimpan, uji pemulihan) ada di `docs/STAGING.md`. Simpan kunci enkripsi dan kunci induk integrasi **terpisah** dari cadangan basis data.

## 22.5 Mengaktifkan notifikasi desktop di server

Notifikasi desktop (Bab {{ref:1.5}}) **nonaktif sampai Anda mengisi kunci VAPID** di environment server. Langkahnya:

1. Di server, jalankan `npm run push:keys`. Perintah mencetak `VAPID_PUBLIC_KEY` dan `VAPID_PRIVATE_KEY`.
2. Isi ketiganya di environment/`.env`: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (**rahasia** — simpan di pengelola rahasia, jangan di repository), dan `VAPID_SUBJECT` (`mailto:alamat@perusahaan` atau URL https). Mulai ulang aplikasi.
3. Pastikan server dapat membuka koneksi **keluar HTTPS** ke layanan push peramban (`fcm.googleapis.com` untuk Chrome/Edge, `*.push.services.mozilla.com` untuk Firefox, `*.notify.windows.com`, `*.push.apple.com`) — periksa firewall/proxy. Aplikasi juga **wajib HTTPS** (peramban tidak mengizinkan notifikasi pada HTTP biasa, kecuali `localhost`).
4. Minta Finance Manager dan Anda sendiri mengaktifkan di menu pengguna → **Notifikasi desktop** (Bab {{ref:1.5}}) lalu **Kirim notifikasi uji**.

Catatan penting:

- **Jangan mengganti pasangan kunci** tanpa alasan: semua perangkat terdaftar menjadi tidak berlaku dan tiap pengguna harus mengaktifkan ulang.
- Pengiriman bersifat *sebaik mungkin* lewat layanan Google/Mozilla/Microsoft/Apple. Isinya terenkripsi dan hanya memuat ringkasan (tanpa nominal/alasan).
- Tidak ada layar khusus status antrean: bila pengguna melaporkan tidak menerima pop-up, periksa (a) izin peramban, (b) halaman Notifikasi desktop pengguna itu — kolom *terkirim terakhir* dan jumlah kegagalan beruntun per perangkat, (c) akses keluar server ke layanan push.
- Perangkat yang izinnya dicabut atau yang sudah tidak berlaku dibersihkan otomatis.

## Tips & Kesalahan Umum

- Jadwalkan `db:reconcile` harian dan tindak lanjuti setiap hasil tidak nol.
- Bila integrasi website dipakai, jadwalkan juga `db:integration-retention` harian (Bab {{ref:20.8}}). Berbeda dengan ketiga alat di Bagian 22.3, alat ini **mengubah** data — mengaburkan data pribadi peserta pada pengecualian yang sudah lama ditutup (keputusan #120) — dan wajib berjalan sebelum go-live integrasi.
- Jangan memperbaiki angka lewat SQL langsung; semua koreksi lewat aplikasi agar tercatat di audit log.
- Uji pemulihan cadangan secara berkala; cadangan yang tidak pernah diuji belum tentu dapat dipulihkan.
