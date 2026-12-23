# Ringkasan Reviewer — PR #7 Integrasi Web Utama → FMS (tahap 2 dan tahap 3)

> Untuk **Elva Aditya** (Finance Manager: alur dan angka) dan **Alfina Nur Atika** (Administrator: deploy dan pencocokan settlement), aturan #98b. Dasar: keputusan **#104–#117**, **#119–#123** (tahap 2), dan **#134–#135** (tahap 3; dicatat di branch audit, valid saat branch audit masuk `main`); rincian: [`CATATAN-RILIS-INTEGRASI-WEB.md`](CATATAN-RILIS-INTEGRASI-WEB.md) (bagian 8a dan 8b), kontrak [`INTEGRASI-WEB-UTAMA.md`](INTEGRASI-WEB-UTAMA.md) v1.2.
> **Belum di-merge, belum go-live.** Go-live = syarat, bukan tanggal: setelah tutup buku Januari 2027 dan PR #6 di produksi, paling cepat Februari 2027 (#104, #122). **Hasil uji tahap 2 dan tahap 3 belum diisi** dan CI GitHub belum berjalan.

**Intinya.** Peserta yang membayar lewat website otomatis dibuatkan pelanggan, invoice, dan pembayaran di FMS (#107), masuk ke akun **"Midtrans (dalam penyelesaian)"** (#108). Pembayaran baru **terbukti** setelah cocok dengan laporan settlement Midtrans (#113).

**Baru di tahap 2 (audit ulang 22 Des 2026):**
1. **Tutup buku diblokir** bila kotak Pengecualian belum bersih (#123).
2. **Catatan tinjauan** atas selisih atau belum-dicocokkan settlement (#121).
3. **Laporan lama tidak membatalkan refund**: pembayaran yang direfund tetap Selisih walau laporan lama diimpor ulang; status kosong = Selisih.
4. **Akun penampung = akun baru khusus Midtrans yang masih kosong**; rekening yang sudah dipakai ditolak.
5. **Data pribadi peserta dikaburkan otomatis** oleh pekerja harian setelah pengecualian ditutup > 90 hari (#120).
6. **Pemeriksaan produk `WEB-`** sebelum go-live: produk manual berkode `WEB-<angka>` harus nol.

**Baru di tahap 3 (audit tahap 2, 23 Des 2026; paket R7-F1 … R7-F8):**
1. **Refund tidak hilang karena dua laporan berkolom tanggal berbeda** (tanggal *settlement* vs tanggal *transaksi* tidak dibandingkan; bila ragu tetap **Selisih**). Tanggal menurut **WIB**; teks tanpa zona dianggap WIB (asumsi, diperiksa saat UAT). Berkas baru yang memuat baris bermasalah lain juga tidak lagi membuat pembayaran "Cocok" hanya karena refund lama tergantikan. Kabar refund ber-ID transaksi lain tetap dianggap refund (#134).
2. **Selisih yang berubah membuka kembali tinjauan**: selisih yang sudah ditinjau lalu berubah nominal atau rinciannya menyalakan lonceng lagi; mengimpor ulang bukti yang sama tidak mengubah apa pun.
3. **Akun Midtrans wajib punya akun bagan sendiri** (langkah baru Alfina di bawah), supaya saldonya tidak tercampur dengan saldo bank di buku besar dan neraca.
4. **Penolakan "bulan sudah ditutup" menjadi pengecualian terbuka** yang menahan tutup buku bulan berikutnya sampai ditandai selesai; alasan tinjauan yang hanya berisi karakter "kosong" ditolak.
5. **Menunggu CEO, belum dikerjakan:** **W-9** (pagar agar akun Midtrans tidak menerima catatan kas atau pembayaran invoice manual; bertabrakan dengan prosedur selisih pencairan dan pelunasan manual) dan **W-10** (baris bermasalah yang lebih baru dari refund menahan Selisih). Sampai dijawab, yang lazim ke akun Midtrans hanya selisih pencairan, pelunasan online yang dicatat manual pada invoice web, dan transfer pencairan ke BCA (panduan Bab 29).

## Untuk Elva — alur dan angka

- **SOP kotak Pengecualian**: yang ditolak masuk **Pengecualian integrasi**; tekan **Proses ulang** atau **Tandai selesai** (alasan wajib). Sebelum tutup buku kotak **harus kosong**: sistem **menolak** tutup buku bila ada pengecualian terbuka bertanggal ≤ akhir bulan; tidak ada tombol "akui". Penolakan karena bulan sudah ditutup ikut dihitung (tahap 3).
- **SOP settlement**: selisih atau belum-dicocokkan > 2 hari ditelusuri dulu, lalu klik **Tinjau** dan tulis hasilnya (≥ 5 huruf terlihat). Lonceng turun, dan **menyala lagi** bila laporan berikutnya mengubah alasan, nominal, atau rincian selisihnya. Tinjauan **bukan** menutup selisih; yang belum ditinjau jadi peringatan tutup buku, jangan diakui begitu saja.
- **Mingguan**: tinjau invoice otomatis pekan lalu (Pelanggan → Sumber = Web), catat di catatan kerja. Anda **cadangan** Alfina (#117).

**Hitung tangan (era akrual).** Harga 3.500.000 − diskon 250.000 = **3.250.000**. DP **1.000.000** dibayar 10 Jan 2027 (Midtrans menagih 1.004.440; biaya layanan **tidak dibukukan**, #109). Program 15–19 Feb 2027.

| Saldo | Piutang 1-1300 | Diterima di muka 2-1300 | Pendapatan 4-1100 | Akun Midtrans |
|---|---:|---:|---:|---:|
| 10 Jan – 18 Feb | 2.250.000 | 3.250.000 | 0 | 1.000.000 |
| 19 Feb | 2.250.000 | 0 | 3.250.000 | 1.000.000 |

Laba **kas** 10 Jan = 1.000.000; laba **akrual** 10 Jan = **0** (diakui saat program berjalan; laporan resmi = akrual). Pelunasan sisa dicatat Finance manual (fase 2).

**Hitung tangan tahap 3 (lonceng "selisih belum ditinjau", bila tidak ada selisih lain).** (a) DP di atas Cocok pada laporan settlement 11 Jan; laporan berkolom *tanggal transaksi* lalu memuat refund 10 Jan → **Selisih, lonceng 1**, apa pun urutan impornya; Elva menelusuri dan menulis catatan → **0**. (b) Selisih **Rp2.500** ditinjau "selisih biaya" → **0**; laporan berikutnya menunjukkan selisih **Rp5.000.000** → **1** lagi, halaman memuat rincian baru, tutup buku menampilkan peringatan sampai ditinjau ulang.

## Untuk Alfina — deploy dan pencocokan settlement

- **Urutan**: kueri produk `WEB-` (skrip hanya-baca, harus kosong) → backup → migrasi (5, aditif; `db:reconcile` bersih; tahap 3 **tanpa migrasi baru**) → **pekerja retensi** (cron harian 02:30; satu `--dry-run`; `--status` OK) → **akun bagan aset lancar BARU khusus Midtrans (langkah baru)** → akun kas Midtrans **baru** yang memakainya (saldo awal 0, ≥ 1 Jan 2027) → **langsung tetapkan sebagai penampung** → profil non-PKP → kredensial (**go-live kosong dulu**) → UAT → go-live diisi **terakhir**. `APP_TIMEZONE` = `Asia/Jakarta`.
- **Langkah baru, akun bagan khusus**: Pengaturan → Keuangan → Bagan akun → Tambah akun: jenis **Aset**, kode belum terpakai (mis. `1-1210`), nama "Midtrans (dalam penyelesaian)", **tanpa** centang "dapat dipilih pada pencatatan kas manual". **Jangan** memakai `1-1100 Kas`, `1-1200 Bank`, atau akun bagan rekening lain: penetapan akun penampung **ditolak** bila akun kas/bank lain (aktif atau tidak) memakai akun bagan yang sama. Setelah itu jangan membuat akun kas/bank lain pada akun bagan itu (belum dicegah sistem).
- **Pencocokan harian (#113)**: unduh CSV (**jangan simpan ulang di spreadsheet**) → Pratinjau → Impor. Rentang boleh tumpang tindih. Contoh di atas **Cocok** bila laporan memuat nominal **bruto 1.004.440**. **Mengimpor ulang laporan lama bukan cara membersihkan lonceng**; pakai **Tinjau**.
- **Syarat go-live untuk Anda**: UAT **berkas NYATA** (format CSV masih **asumsi**; periksa baris status kosong, pembayaran yang direfund, **kolom tanggal tiap jenis laporan dan zonanya**); **bukti webhook server Midtrans** di staging (CEO/tim web, #105, #106); pekerja retensi sehat; peninjau harian Pengecualian (cadangan Elva).

## Diperiksa dan ditandatangani sendiri (developer tidak mengisi)

| Pemeriksa | Butir | Ya / Tidak | Tanggal | Paraf |
|---|---|---|---|---|
| Elva | Hitung tangan di atas cocok dengan layar (invoice, pembayaran, buku besar akrual, kas vs akrual) | | | |
| Elva | Proses ulang dan Tandai selesai berjalan; **tutup buku ditolak saat ada pengecualian terbuka**, lolos setelah bersih | | | |
| Elva | **Tinjau** settlement: lonceng turun, menyala lagi saat alasan atau nominal berubah; SOP mingguan dapat dijalankan; **hitung tangan tahap 3 cocok** | | | |
| Alfina | Migrasi (5) pada salinan data produksi; `db:reconcile` bersih; **akun penampung menolak rekening berjejak dan akun yang berbagi akun bagan dengan akun kas/bank lain (R7-F4)**; kueri `WEB-` kosong | | | |
| Alfina | **Pekerja retensi**: `--dry-run` dibaca, `--status` OK, satu baris Audit Log per hari | | | |
| Alfina | Impor berkas nyata: kolom terbaca, Cocok/Selisih, status kosong, berkas ganda ditolak; **kolom tanggal dan zona dicatat**; webhook server disaksikan | | | |

**W-3/W-4/W-5 sudah dijawab CEO (#119-#121)**; go-live tetap #104 (#122); kotak Pengecualian wajib bersih (#123). **W-7/W-8 sudah dijawab CEO (#134-#135)**; **W-9 dan W-10 menunggu CEO** (bukan "disetujui").
