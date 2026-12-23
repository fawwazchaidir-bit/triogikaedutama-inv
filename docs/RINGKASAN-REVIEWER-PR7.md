# Ringkasan Reviewer — PR #7 Integrasi Web Utama → FMS (tahap 2, tahap 3, dan tahap 4)

> Untuk **Elva Aditya** (Finance Manager: alur dan angka) dan **Alfina Nur Atika** (Administrator: deploy dan pencocokan settlement), aturan #98b. Dasar: keputusan **#104–#117**, **#119–#123** (tahap 2), dan **#134–#135** (tahap 3; dicatat di branch audit, valid saat branch audit masuk `main`); tahap 4 (audit tahap 3, temuan T3-1 dan saran T3-2) **tanpa keputusan baru**; rincian: [`CATATAN-RILIS-INTEGRASI-WEB.md`](CATATAN-RILIS-INTEGRASI-WEB.md) (bagian 8a, 8b, dan 8c), kontrak [`INTEGRASI-WEB-UTAMA.md`](INTEGRASI-WEB-UTAMA.md) v1.2.
> **Belum di-merge, belum go-live.** Go-live = syarat, bukan tanggal: setelah tutup buku Januari 2027 dan PR #6 di produksi, paling cepat Februari 2027 (#104, #122). **Hasil uji tahap 2, tahap 3, dan tahap 4 belum diisi** dan CI GitHub belum berjalan.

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

**Baru di tahap 4 (audit tahap 3, 23 Des 2026; paket R7-G1 dan R7-G2; tanpa keputusan baru):**
1. **Akun bagan khusus kini dua arah (R7-G1).** Sesudah akun Midtrans ditetapkan sebagai akun penampung, sistem **menolak** (`422`) membuat akun kas/bank **lain** pada akun bagan yang sama; pesannya menyebut akun penampungnya dan jalan keluarnya (buat akun bagan aset lancar baru). Ini **hanya untuk akun penampung**: akun bagan yang dipakai akun kas biasa tetap boleh seperti dulu.
2. **Refund atau fraud transaksi lain tidak lagi dianggap "keadaan sama" (R7-G2).** Rincian refund/fraud di halaman Pencocokan settlement kini berakhir dengan **ID transaksi** baris laporan. Bila laporan berikutnya memuat refund **transaksi lain** dengan status dan nominal yang sama, selisih ditulis ulang, tinjauan lama gugur, dan lonceng menyala lagi; impor ulang bukti yang sama (ID sama) tidak mengubah apa pun.
3. **Menunggu CEO, belum dikerjakan:** **W-9** (pagar akun penampung penuh) tetap menunggu. **R7-G1 bukan penggantinya**: akun penampung masih dapat menerima entri kas manual, pembayaran invoice manual, dan perubahan saldo awal. **W-10** juga belum dijawab.
4. Bentuk kabel v1.2 dan katalog 18 alasan tidak berubah; tanpa migrasi (tetap 60). Satu tes lama milik PR #7 diubah (assertion pengganti sama ketatnya; rincian di catatan rilis bagian 8c); tidak ada tes milik `main` yang berubah.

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

**Hitung tangan tahap 4 (refund transaksi lain; lonceng "selisih belum ditinjau", bila tidak ada selisih lain).** DP di atas Cocok pada laporan 10 Jan. Laporan 15 Jan memuat refund transaksi **X** (ID `…-rf1`) → **Selisih, lonceng 1**; Elva menelusuri dan menulis catatan → **0**. Laporan 20 Jan memuat refund transaksi **Y** (ID `…-rf2`; status dan nominal **sama**) → baris ditulis ulang, rincian di halaman memuat ID `…-rf2`, tinjauan atas X gugur, **lonceng 1** lagi (dulu tetap 0). Elva meninjau Y → **0**. Laporan lain yang memuat refund Y yang **sama** (baris atau tanggal berbeda) dan laporan lama 10 Jan → **tetap 0** (tidak ada yang berubah).

## Untuk Alfina — deploy dan pencocokan settlement

- **Urutan**: kueri produk `WEB-` (skrip hanya-baca, harus kosong) → backup → migrasi (5, aditif; `db:reconcile` bersih; tahap 3 **tanpa migrasi baru**) → **pekerja retensi** (cron harian 02:30; satu `--dry-run`; `--status` OK) → **akun bagan aset lancar BARU khusus Midtrans (langkah baru)** → akun kas Midtrans **baru** yang memakainya (saldo awal 0, ≥ 1 Jan 2027) → **langsung tetapkan sebagai penampung** → profil non-PKP → kredensial (**go-live kosong dulu**) → UAT → go-live diisi **terakhir**. `APP_TIMEZONE` = `Asia/Jakarta`.
- **Langkah baru, akun bagan khusus**: Pengaturan → Keuangan → Bagan akun → Tambah akun: jenis **Aset**, kode belum terpakai (mis. `1-1210`), nama "Midtrans (dalam penyelesaian)", **tanpa** centang "dapat dipilih pada pencatatan kas manual". **Jangan** memakai `1-1100 Kas`, `1-1200 Bank`, atau akun bagan rekening lain: penetapan akun penampung **ditolak** bila akun kas/bank lain (aktif atau tidak) memakai akun bagan yang sama. ~~Setelah itu jangan membuat akun kas/bank lain pada akun bagan itu (belum dicegah sistem).~~ **[Tahap 4]** Sesudah akun Midtrans ditetapkan, sistem **menolak** (`422`) membuat akun kas/bank lain pada akun bagan itu. Pesan merah muncul di bawah pilihan **Akun bagan akun**: *Dipakai akun penampung payment gateway "Midtrans (dalam penyelesaian)": saldo akan bercampur (keputusan CEO #108). Buat akun bagan aset lancar BARU lalu pilih akun itu.* Jalan keluarnya: tambah akun bagan aset lancar baru lagi untuk akun kas itu. Penolakan ini hanya untuk akun penampung; ia **bukan** pagar akun penampung penuh (W-9).
- **Pencocokan harian (#113)**: unduh CSV (**jangan simpan ulang di spreadsheet**) → Pratinjau → Impor. Rentang boleh tumpang tindih. Contoh di atas **Cocok** bila laporan memuat nominal **bruto 1.004.440**. **Mengimpor ulang laporan lama bukan cara membersihkan lonceng**; pakai **Tinjau**.
- **Syarat go-live untuk Anda**: UAT **berkas NYATA** (format CSV masih **asumsi**; periksa baris status kosong, pembayaran yang direfund, **kolom tanggal tiap jenis laporan dan zonanya**); **bukti webhook server Midtrans** di staging (CEO/tim web, #105, #106); pekerja retensi sehat; peninjau harian Pengecualian (cadangan Elva).

## Diperiksa dan ditandatangani sendiri (developer tidak mengisi)

| Pemeriksa | Butir | Ya / Tidak | Tanggal | Paraf |
|---|---|---|---|---|
| Elva | Hitung tangan di atas cocok dengan layar (invoice, pembayaran, buku besar akrual, kas vs akrual) | | | |
| Elva | Proses ulang dan Tandai selesai berjalan; **tutup buku ditolak saat ada pengecualian terbuka**, lolos setelah bersih | | | |
| Elva | **Tinjau** settlement: lonceng turun, menyala lagi saat alasan atau nominal berubah; SOP mingguan dapat dijalankan; **hitung tangan tahap 3 cocok** | | | |
| Elva | **Refund transaksi lain** (ID berbeda, status dan nominal sama) menyalakan lonceng lagi dan rincian memuat ID barunya; bukti yang sama tidak mengubah apa pun; **hitung tangan tahap 4 cocok** (R7-G2) | | | |
| Alfina | Migrasi (5) pada salinan data produksi; `db:reconcile` bersih; **akun penampung menolak rekening berjejak dan akun yang berbagi akun bagan dengan akun kas/bank lain (R7-F4)**; kueri `WEB-` kosong | | | |
| Alfina | **Akun kas/bank baru pada akun bagan milik akun penampung ditolak** (`422`, pesan terbaca di bawah pilihan **Akun bagan akun**); akun bagan aset lancar baru berhasil (R7-G1) | | | |
| Alfina | **Pekerja retensi**: `--dry-run` dibaca, `--status` OK, satu baris Audit Log per hari | | | |
| Alfina | Impor berkas nyata: kolom terbaca, Cocok/Selisih, status kosong, berkas ganda ditolak; **kolom tanggal dan zona dicatat**; webhook server disaksikan | | | |

**W-3/W-4/W-5 sudah dijawab CEO (#119-#121)**; go-live tetap #104 (#122); kotak Pengecualian wajib bersih (#123). **W-7/W-8 sudah dijawab CEO (#134-#135)**; **W-9 dan W-10 menunggu CEO** (bukan "disetujui"); tahap 4 tidak mengajukan usulan baru dan R7-G1 bukan pengganti W-9.
