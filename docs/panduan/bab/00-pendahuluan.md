# Tentang Panduan Ini

<!--role:STAFF-->
Panduan ini menjelaskan **setiap menu dan fitur yang tersedia bagi Staf Administrasi Keuangan** pada Trilogika Financial Management System (FMS), lengkap dengan tangkapan layar bernomor. Fokusnya pekerjaan harian Anda: menginput data, mengajukan, mencatat, dan mencocokkan.
<!--/role-->
<!--role:FINANCE-->
Panduan ini menjelaskan **setiap menu dan fitur yang tersedia bagi Finance Manager** pada Trilogika Financial Management System (FMS), lengkap dengan tangkapan layar bernomor. Fokusnya wewenang Anda: menyetujui dan menerbitkan, mengoreksi lewat pembalikan, memfinalisasi rekonsiliasi, menutup buku, dan memantau dashboard — sekaligus pekerjaan input yang diajukan Staf Administrasi Keuangan kepada Anda.
<!--/role-->
<!--role:ADMIN-->
Panduan ini menjelaskan **tugas Administrator** pada Trilogika Financial Management System (FMS), lengkap dengan tangkapan layar bernomor: mengelola pengguna dan peran, pengaturan perusahaan, rekening, penomoran, pajak, bagan akun dan saldo awal, integrasi, serta memantau audit log dan keamanan. Administrator juga memiliki **seluruh izin operasional** Finance Manager; bagian operasional diringkas pada Bab {{ref:22}} dan dirinci pada Panduan Finance Manager.
<!--/role-->

Sistem memiliki tiga peran. Tiap peran punya panduan sendiri:

| Peran | Nama di aplikasi | Gambaran tugas |
|---|---|---|
| **Staf Administrasi Keuangan** | Staf Administrasi Keuangan | Menginput data: pelanggan, invoice (lalu mengajukannya), pembayaran, pengeluaran dan penerimaan lain (diajukan), transfer kas, impor & pencocokan rekening koran. Melihat seluruh laporan, tanpa dapat mengubahnya. Tanpa dashboard. |
| **Finance Manager** | Finance Manager | Penyetuju dan pemegang otoritas koreksi: memverifikasi & menerbitkan invoice, menyetujui pengeluaran, membalikkan transaksi, jurnal manual, finalisasi rekonsiliasi, setoran pajak, tutup buku, dan melihat dashboard. |
| **Administrator** | Administrator | Pemilik sistem: mengelola pengguna, pengaturan, penomoran, pajak, bagan akun/akun kas/saldo awal, integrasi, dan melihat audit log. Memiliki seluruh izin. |

## Cara membaca panduan

- **Kotak peran** di awal tiap bab menunjukkan siapa yang dapat melakukan apa. Bila sebuah fitur bukan untuk peran Anda, tombolnya memang **tidak muncul** di layar Anda; itu normal, bukan galat.
- **Penanda angka merah** pada gambar (①, ②, …) menunjuk elemen yang dijelaskan pada daftar bernomor di bawah gambar.
- Data pada gambar adalah **data contoh** (pelanggan, nominal, dan nomor invoice fiktif).
- Setiap bab diakhiri **Tips & Kesalahan Umum**. Daftar lengkap pesan galat ada di Lampiran D.
- Nomor bab disusun **per panduan**: bagian yang khusus peran lain tidak dimuat di sini, sehingga nomornya dapat berbeda dari panduan peran lain.

## Prinsip kerja sistem (wajib dipahami)

1. **Draft → Diajukan → Diterbitkan.** Staf Administrasi Keuangan menyusun dan mengajukan; Finance Manager menerbitkan. Invoice terbit bernomor, bertanda tangan, dan **dibekukan**.
2. **Tidak ada hapus/ubah diam-diam.** Transaksi yang sudah berlaku (pembayaran, pengeluaran, transfer, jurnal) tidak dapat diedit atau dihapus. Koreksi dilakukan dengan **pembalikan** oleh Finance Manager; transaksi asli tetap tampil sehingga jejaknya utuh.
3. **Dua tahap untuk uang keluar.** Pengeluaran yang dicatat Staf Administrasi Keuangan berstatus *Menunggu persetujuan* dan **belum** memengaruhi saldo/laporan sampai Finance Manager menyetujui. Pencatat tidak dapat menyetujui entrinya sendiri.
4. **Basis kas.** Laporan keuangan mengakui pendapatan saat uang diterima dan beban saat dibayar. Nilai *invoice terbit* dan *pembayaran invoice* dilaporkan terpisah dan tidak boleh dijumlahkan. Pada laporan pembayaran dan dashboard, **riwayat pembayaran** (semua baris, termasuk pembalikan dan refund) dibedakan dari **uang yang dihitung sebagai kas** di buku.
5. **Buku dikunci per bulan.** Setelah bulan ditutup, transaksi bertanggal pada bulan itu ditolak. Koreksi dilakukan lewat pembalikan bertanggal hari ini.
6. **Semua tercatat.** Siapa melakukan apa dan kapan terekam di riwayat invoice dan audit log.

## Peta menu

<!--role:STAFF-->
| Menu | Yang dapat Anda lakukan | Bab |
|---|---|---|
| Dashboard | — (tidak tersedia untuk peran ini) | — |
| Invoice | Buat, ubah draft milik sendiri, ajukan, tarik kembali, duplikasi, hapus draft, pratinjau & unduh PDF | {{ref:5}} |
| Pembayaran | Catat pembayaran invoice terbit; lihat daftar | {{ref:6}} |
| Pelanggan | Lihat, tambah, ubah, arsipkan | {{ref:3}} |
| Produk & Layanan | Lihat, tambah, ubah | {{ref:4}} |
| Pengeluaran | Ajukan, batalkan pengajuan sendiri | {{ref:7}} |
| Kas & Bank | Transfer antar akun, penerimaan lain (diajukan), buku kas per akun; lihat Pemeriksaan pembayaran (hanya baca) | {{ref:8}} |
| Jurnal | Lihat | {{ref:9}} |
| Rekonsiliasi | Impor rekening koran, cocokkan, catat dari mutasi (diajukan), hapus draft | {{ref:10}} |
| Laporan | Lihat & ekspor | {{ref:11}} |
| Laporan Keuangan | Lihat & ekspor | {{ref:12}} |
| Pajak | Lihat; isi nomor bukti potong | {{ref:13}} |
| Tutup Buku | Lihat | {{ref:14}} |
| Pengaturan | Lihat (sebagian tab) | {{ref:15}} |
| Audit Log | — (tidak tersedia) | — |
<!--/role-->
<!--role:FINANCE-->
| Menu | Yang dapat Anda lakukan | Bab |
|---|---|---|
| Dashboard | Lihat ringkasan, periode, grafik | {{ref:2}} |
| Invoice | Seluruh fitur Staf + **verifikasi & terbitkan**, kembalikan ke staf, batalkan invoice terbit | {{ref:5}} |
| Pembayaran | Catat + **balikkan**, refund | {{ref:6}} |
| Pelanggan | Lihat, tambah, ubah, arsipkan | {{ref:3}} |
| Produk & Layanan | Lihat, tambah, ubah | {{ref:4}} |
| Pengeluaran | Catat (langsung berlaku) + **setujui, tolak, balikkan** | {{ref:7}} |
| Kas & Bank | Transfer, penerimaan/non-operasional langsung berlaku, balikkan transfer, **pembalikan perlu klasifikasi**, **pemeriksaan pembayaran lama** | {{ref:8}} |
| Jurnal | **Jurnal manual**, balikkan | {{ref:9}} |
| Rekonsiliasi | Seluruh fitur Staf + **finalisasi, buka kembali, koreksi** | {{ref:10}} |
| Laporan | Lihat & ekspor | {{ref:11}} |
| Laporan Keuangan | Lihat & ekspor | {{ref:12}} |
| Pajak | Lihat; **setoran pajak**, masukan tahun | {{ref:13}} |
| Tutup Buku | **Tutup bulan, buka kembali** | {{ref:14}} |
| Pengaturan | Lihat | {{ref:15}} |
| Audit Log | — (Administrator) | — |
<!--/role-->
<!--role:ADMIN-->
| Menu | Yang dapat Anda lakukan | Bab |
|---|---|---|
| Pengaturan → Pengguna | Tambah pengguna, tetapkan peran, reset password, reset 2FA, nonaktifkan | {{ref:16}} |
| Pengaturan → Perusahaan & dokumen, Rekening bank, Penomoran invoice | Identitas lembaga, logo/cap/tanda tangan, rekening tujuan, format nomor | {{ref:17}} |
| Pengaturan → Keuangan | Bagan akun, akun kas/bank, saldo awal | {{ref:18}} |
| Pengaturan → Pajak | Profil pajak (rezim, tarif) dan saklar status PKP | {{ref:19}} |
| Pengaturan → Integrasi | Kredensial mesin-ke-mesin (website, Portal) | {{ref:20}} |
| Audit Log | Seluruh aktivitas: siapa, apa, kapan, sebelum/sesudah | {{ref:21}} |
| Dashboard, Invoice, Pembayaran, Pengeluaran, Kas & Bank, Jurnal, Rekonsiliasi, Laporan, Pajak, Tutup Buku | Seluruh izin operasional Finance Manager | {{ref:22}} |
<!--/role-->

Di luar menu samping, **menu pengguna** (nama lembaga di kanan atas) berisi *Password*, *Notifikasi desktop* (pop-up di layar komputer untuk pekerjaan yang menunggu Anda — Bab {{ref:1.5}}), *Keamanan (2FA)*, dan *Keluar*.

> Rincian lengkap hak akses ada di **Lampiran C**.
