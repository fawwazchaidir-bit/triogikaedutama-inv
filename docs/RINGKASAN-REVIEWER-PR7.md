# Ringkasan Reviewer — PR #7 Integrasi Web Utama → FMS

> Untuk **Elva Aditya** (Finance Manager: alur dan angka) dan **Alfina Nur Atika** (Administrator: deploy dan pencocokan settlement), aturan #98b. Dasar: keputusan **#104–#117**; rincian di [`CATATAN-RILIS-INTEGRASI-WEB.md`](CATATAN-RILIS-INTEGRASI-WEB.md) dan kontrak [`INTEGRASI-WEB-UTAMA.md`](INTEGRASI-WEB-UTAMA.md) v1.2.
> **Belum di-merge, belum go-live.** Go-live = syarat, bukan tanggal: setelah tutup buku Januari 2027 dan PR #6 di produksi, paling cepat Februari 2027 (#104).

**Intinya.** Peserta yang membayar lewat website otomatis dibuatkan pelanggan, invoice terbit, dan pembayaran di FMS, tanpa antre persetujuan (#107). Uang masuk ke akun **"Midtrans (dalam penyelesaian)"** (#108). FMS tidak percaya website begitu saja: kartu harus lolos fraud (#113), dan pembayaran baru **terbukti** setelah cocok dengan laporan settlement Midtrans.

## Untuk Elva — alur dan angka

- **Invoice web**: dibuat oleh "Integrasi: *nama kredensial*", satu baris, **tanpa PPN** (non-PKP, #110), jatuh tempo = tanggal terbit + termin.
- **Yang ditolak tidak hilang**: masuk menu **Pengecualian integrasi**; tekan **Proses ulang** (setelah penyebab diperbaiki) atau **Tandai selesai** (alasan wajib). Kotak harus **bersih sebelum tutup buku**: sistem **menolak** tutup buku bila masih ada pengecualian terbuka bertanggal ≤ akhir bulan (#123); selisih settlement yang belum ditinjau hanya muncul sebagai peringatan — jangan diakui begitu saja (#107).
- **Lonceng settlement**: "belum dicocokkan lebih dari 2 hari" dan "selisih belum ditinjau". Anda **cadangan** Alfina untuk impor harian (#117).
- **Mingguan**: tinjau invoice otomatis pekan lalu (Pencocokan settlement; Pelanggan → Sumber = Web); catat hasilnya sendiri, sistem tidak menyimpan tanda "sudah ditinjau".

**Hitung tangan (era akrual).** Harga 3.500.000 − diskon 250.000 = **3.250.000**. DP **1.000.000** dibayar 10 Jan 2027 (Midtrans menagih 1.004.440; biaya layanan **tidak dibukukan**, #109). Program 15–19 Feb 2027.

| Saldo | Piutang 1-1300 | Diterima di muka 2-1300 | Pendapatan 4-1100 | Akun Midtrans |
|---|---:|---:|---:|---:|
| 10 Jan – 18 Feb | 2.250.000 | 3.250.000 | 0 | 1.000.000 |
| 19 Feb | 2.250.000 | 0 | 3.250.000 | 1.000.000 |

Laba **kas** 10 Jan = 1.000.000; laba **akrual** 10 Jan = **0** (diakui saat program berjalan; laporan resmi = akrual). Uang tidak hilang. Pelunasan sisa dicatat Finance manual (pelunasan dari web = fase 2).

## Untuk Alfina — deploy dan pencocokan settlement

- **Urutan**: backup → migrasi (4, aditif; `db:reconcile` bersih) → akun kas Midtrans (saldo awal ≥ 1 Jan 2027) → **tetapkan sebagai akun penampung** (rekening bank biasa ditolak) → profil pajak non-PKP → kredensial (**go-live dikosongkan dulu**) → UAT → go-live diisi **terakhir**. `APP_TIMEZONE` = `Asia/Jakarta`.
- **Pencocokan harian (#113)**: unduh CSV laporan settlement di dashboard Midtrans (**jangan dibuka lalu disimpan ulang di spreadsheet**) → Pencocokan settlement → Pratinjau → Impor. Pada contoh di atas laporan harus memuat nominal **bruto 1.004.440** agar **Cocok**; nominal lain = **Selisih**. Berkas yang sama ditolak bila diimpor lagi.
- **Syarat go-live yang butuh Anda**: UAT dengan **berkas NYATA** Midtrans (format CSV di kode masih **asumsi**); menyaksikan **bukti webhook server Midtrans** di staging (disiapkan CEO/tim web, #105, #106); peninjau harian kotak Pengecualian (cadangan Elva).

## Diperiksa dan ditandatangani sendiri (developer tidak mengisi)

| Pemeriksa | Butir | Ya / Tidak | Tanggal | Paraf |
|---|---|---|---|---|
| Elva | Hitung tangan di atas cocok dengan layar (invoice, pembayaran, buku besar akrual, laporan kas vs akrual) | | | |
| Elva | Alur Pengecualian dapat dipahami; Proses ulang dan Tandai selesai berjalan; lonceng bersih saat selesai | | | |
| Elva | SOP mingguan dan "kotak bersih sebelum tutup buku" dapat dijalankan | | | |
| Alfina | Migrasi pada salinan data produksi; `db:reconcile` bersih; akun penampung menolak rekening bank | | | |
| Alfina | Impor berkas nyata: kolom terbaca benar, Cocok/Selisih, berkas ganda ditolak | | | |
| Alfina | Bukti webhook server disaksikan; `capture` + `challenge` berhenti di Pengecualian | | | |
| Keduanya | Usulan **W-3** (pengecualian aturan main), **W-4** (retensi data pribadi), dan **W-5** (lonceng settlement tidak dapat dibersihkan sesudah pembayaran dibalik/direfund) sudah dijawab CEO 22 Des 2026: **#119**, **#120**, **#121** (tanggal go-live tetap #104 = #122; kotak Pengecualian wajib bersih = #123) | | | |
