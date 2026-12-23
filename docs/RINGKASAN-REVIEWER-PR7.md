# Ringkasan Reviewer — PR #7 Integrasi Web Utama → FMS (tahap 2)

> Untuk **Elva Aditya** (Finance Manager: alur dan angka) dan **Alfina Nur Atika** (Administrator: deploy dan pencocokan settlement), aturan #98b. Dasar: keputusan **#104–#117** dan **#119–#123** (tahap 2); rincian: [`CATATAN-RILIS-INTEGRASI-WEB.md`](CATATAN-RILIS-INTEGRASI-WEB.md) (bagian 8a), kontrak [`INTEGRASI-WEB-UTAMA.md`](INTEGRASI-WEB-UTAMA.md) v1.2.
> **Belum di-merge, belum go-live.** Go-live = syarat, bukan tanggal: setelah tutup buku Januari 2027 dan PR #6 di produksi, paling cepat Februari 2027 (#104, #122). **Hasil uji tahap 2 belum diisi** dan CI GitHub belum berjalan.

**Intinya.** Peserta yang membayar lewat website otomatis dibuatkan pelanggan, invoice, dan pembayaran di FMS (#107), masuk ke akun **"Midtrans (dalam penyelesaian)"** (#108). Pembayaran baru **terbukti** setelah cocok dengan laporan settlement Midtrans (#113).

**Baru di tahap 2 (audit ulang 22 Des 2026):**
1. **Tutup buku diblokir** bila kotak Pengecualian belum bersih (#123).
2. **Catatan tinjauan** atas selisih atau belum-dicocokkan settlement (#121).
3. **Laporan lama tidak membatalkan refund**: pembayaran yang direfund tetap Selisih walau laporan lama diimpor ulang; status kosong = Selisih.
4. **Akun penampung = akun baru khusus Midtrans yang masih kosong**; rekening yang sudah dipakai ditolak.
5. **Data pribadi peserta dikaburkan otomatis** oleh pekerja harian setelah pengecualian ditutup > 90 hari (#120).
6. **Pemeriksaan produk `WEB-`** sebelum go-live: produk manual berkode `WEB-<angka>` harus nol.

## Untuk Elva — alur dan angka

- **SOP berubah (kotak Pengecualian)**: yang ditolak masuk **Pengecualian integrasi**; tekan **Proses ulang** atau **Tandai selesai** (alasan wajib). Sebelum tutup buku kotak **harus kosong**: sistem **menolak** tutup buku bila ada pengecualian terbuka bertanggal ≤ akhir bulan; tidak ada tombol "akui".
- **SOP berubah (settlement)**: selisih atau belum-dicocokkan > 2 hari ditelusuri dulu, lalu klik **Tinjau** dan tulis hasilnya (≥ 5 huruf). Lonceng turun, dan **menyala lagi** bila laporan berikutnya mengubah alasannya. Tinjauan **bukan** menutup selisih; yang belum ditinjau jadi peringatan tutup buku, jangan diakui begitu saja.
- **Mingguan**: tinjau invoice otomatis pekan lalu (Pelanggan → Sumber = Web), catat di catatan kerja. Anda **cadangan** Alfina (#117).

**Hitung tangan (era akrual).** Harga 3.500.000 − diskon 250.000 = **3.250.000**. DP **1.000.000** dibayar 10 Jan 2027 (Midtrans menagih 1.004.440; biaya layanan **tidak dibukukan**, #109). Program 15–19 Feb 2027.

| Saldo | Piutang 1-1300 | Diterima di muka 2-1300 | Pendapatan 4-1100 | Akun Midtrans |
|---|---:|---:|---:|---:|
| 10 Jan – 18 Feb | 2.250.000 | 3.250.000 | 0 | 1.000.000 |
| 19 Feb | 2.250.000 | 0 | 3.250.000 | 1.000.000 |

Laba **kas** 10 Jan = 1.000.000; laba **akrual** 10 Jan = **0** (diakui saat program berjalan; laporan resmi = akrual). Pelunasan sisa dicatat Finance manual (fase 2).

## Untuk Alfina — deploy dan pencocokan settlement

- **Urutan**: kueri produk `WEB-` (skrip hanya-baca, harus kosong) → backup → migrasi (5, aditif; `db:reconcile` bersih) → **pekerja retensi** (cron harian 02:30; satu `--dry-run`; `--status` OK) → akun kas Midtrans **baru** (saldo awal 0, ≥ 1 Jan 2027) → **langsung tetapkan sebagai penampung** → profil non-PKP → kredensial (**go-live kosong dulu**) → UAT → go-live diisi **terakhir**. `APP_TIMEZONE` = `Asia/Jakarta`.
- **Pencocokan harian (#113)**: unduh CSV (**jangan simpan ulang di spreadsheet**) → Pratinjau → Impor. Rentang boleh tumpang tindih. Contoh di atas **Cocok** bila laporan memuat nominal **bruto 1.004.440**. **Mengimpor ulang laporan lama bukan cara membersihkan lonceng**; pakai **Tinjau**.
- **Syarat go-live untuk Anda**: UAT **berkas NYATA** (format CSV masih **asumsi**; periksa baris status kosong dan pembayaran yang direfund); **bukti webhook server Midtrans** di staging (CEO/tim web, #105, #106); pekerja retensi sehat; peninjau harian Pengecualian (cadangan Elva).

## Diperiksa dan ditandatangani sendiri (developer tidak mengisi)

| Pemeriksa | Butir | Ya / Tidak | Tanggal | Paraf |
|---|---|---|---|---|
| Elva | Hitung tangan di atas cocok dengan layar (invoice, pembayaran, buku besar akrual, kas vs akrual) | | | |
| Elva | Proses ulang dan Tandai selesai berjalan; **tutup buku ditolak saat ada pengecualian terbuka**, lolos setelah bersih | | | |
| Elva | **Tinjau** settlement: lonceng turun, menyala lagi saat alasan berubah; SOP mingguan dapat dijalankan | | | |
| Alfina | Migrasi (5) pada salinan data produksi; `db:reconcile` bersih; **akun penampung menolak rekening berjejak dan akun yang berbagi akun bagan dengan akun kas/bank lain (R7-F4)**; kueri `WEB-` kosong | | | |
| Alfina | **Pekerja retensi**: `--dry-run` dibaca, `--status` OK, satu baris Audit Log per hari | | | |
| Alfina | Impor berkas nyata: kolom terbaca, Cocok/Selisih, status kosong, berkas ganda ditolak; webhook server disaksikan | | | |

**W-3/W-4/W-5 sudah dijawab CEO (#119-#121)**; go-live tetap #104 (#122); kotak Pengecualian wajib bersih (#123).
