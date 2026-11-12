# Bab 6 — Pembayaran

> **Peran:** Pelaksana ✔ catat pembayaran · Finance Manager ✔ catat + **balikkan**

Pembayaran hanya dapat dicatat untuk **invoice terbit** dengan sisa tagihan.

## 6.1 Mencatat pembayaran dari halaman invoice

1. Buka invoice terbit → **Catat pembayaran**.
2. Isi tanggal uang diterima, jumlah, metode, akun penerima, referensi, dan (opsional) bukti.
3. **Simpan**.

{{fig:pay-dialog}}

Setelah dicatat, status pembayaran berubah otomatis dan uang masuk ke buku kas akun yang dipilih.

{{fig:pay-recorded}}

### Bukti pembayaran: Lihat atau Unduh

Bukti yang dilampirkan tampil di daftar pembayaran sebagai dua tautan: **Lihat** (membuka bukti di tab baru tanpa mengunduh) dan **Unduh** (menyimpan berkasnya). Berkas bukti hanya dapat dibuka oleh pengguna yang berhak melihat pembayaran, dan setiap pembukaan tercatat di audit log.

Untuk melampirkan bukti, klik tombol **Choose file** (berborder) pada kolom *Bukti pembayaran*. Bila Anda membatalkan pemilihan berkas, formulir **tidak tertutup**; isian Anda tetap aman.

## 6.2 Pembayaran dengan PPh dipotong pelanggan

Bila pelanggan (mis. instansi) memotong PPh 23, uang yang masuk lebih kecil dari tagihan. Isi **nominal uang yang diterima** dan **PPh yang dipotong**; keduanya mengurangi sisa tagihan. Nomor bukti potong dapat diisi kemudian di menu Pajak (Bab 13).

{{fig:pay-pph}}

## 6.3 Pembayaran melebihi sisa tagihan

{{fig:pay-over}}

## 6.4 Invoice lunas dan kwitansi

Sisa nol → status **Lunas**. PDF otomatis berjudul **KWITANSI** dengan tanda LUNAS dan tanggal pelunasan. Pada bagian *Status Pembayaran* di PDF, **Sisa Tagihan tertulis Rp 0**; nilai invoice dan Down Payment awal di bagian atas tetap tampil sebagai riwayat. Bila pembayaran kemudian dibalikkan, judul kembali menjadi INVOICE dan sisa dihitung ulang.

{{fig:pay-paid}}

{{fig:inv-pdf-kwitansi}}

## 6.5 Menu Pembayaran

Seluruh pembayaran dan pembalikan, berguna untuk mencocokkan dengan rekening koran.

{{fig:pay-list}}

Mencatat dari menu ini: klik **Catat pembayaran**, cari invoice, lalu isi formulir yang sama.

{{fig:pay-pick}}

## 6.6 Membalikkan pembayaran (Finance Manager)

Pembayaran **tidak dapat diedit atau dihapus**. Kesalahan (salah nominal, salah akun, uang tidak jadi masuk) dikoreksi dengan pembalikan.

{{fig:pay-reverse-dialog}}

{{fig:pay-reversed}}

> Pelaksana yang menemukan kesalahan pembayaran: laporkan ke Finance Manager dengan nomor invoice dan alasannya, lalu catat ulang pembayaran yang benar setelah dibalikkan.

> **Pembayaran yang sudah dicocokkan dengan mutasi bank tidak dapat dibalik langsung** (rekening koran draft maupun final): pembaliknya akan membuat saldo buku menyimpang dari bank. Bila salah invoice/salah catat, **Lepas** pencocokannya di Rekonsiliasi (atau Finance Manager membuka kembali rekonsiliasi terakhir bila sudah final), lalu balikkan dan catat ulang. Bila uang benar-benar dikembalikan ke pelanggan, jangan balikkan: catat pengembaliannya sebagai transaksi baru. Lihat Bab 10.

## 6.7 Perlindungan dari pembayaran ganda

Sistem melindungi dari pembayaran yang tercatat dua kali karena klik ganda, koneksi terputus, atau dua orang menginput bukti yang sama. Ada dua lapis perlindungan, keduanya dijalankan di server.

### a. Peringatan pembayaran serupa

Bila invoice yang sama sudah punya pembayaran **aktif** dengan nominal, PPh, dan metode yang sama, dan (referensi yang sama **atau** tanggal yang sama bila referensi kosong), penyimpanan **ditahan** dan sistem menampilkan pembayaran sebelumnya: nominal, metode, tanggal, siapa yang mencatat, dan pukul berapa.

{{fig:pay-dup-warn}}

Pilihan Anda:

- **Lihat pembayaran sebelumnya**: membuka invoice di tab baru untuk memeriksa. Bila ternyata transaksi yang sama, tutup dialog; **jangan** dicatat lagi.
- **Tetap catat sebagai pembayaran terpisah**: hanya bila memang berbeda (misalnya cicilan kedua bernominal sama). **Alasan wajib** (minimal 5 karakter) dan tercatat pada pembayaran serta audit log.

{{fig:pay-dup-confirm}}

Catatan: pembayaran yang **sudah dibalik** tidak dihitung, sehingga pembayaran pengganti dapat dicatat tanpa peringatan. Dua transfer berbeda (referensi berbeda) pada hari yang sama juga tidak ditandai serupa.

### b. Koneksi terputus saat menyimpan

Setiap kali dialog dibuka, aplikasi membuat **ID permintaan** unik. Bila Anda mengirim ulang pembayaran yang sama dengan ID itu, server **tidak mencatat lagi**, melainkan mengembalikan pembayaran yang sudah tersimpan. Karena itu, bila muncul pesan koneksi terputus, mengklik **Simpan pembayaran** sekali lagi aman.

{{fig:pay-netdrop}}

Bila halaman sempat dimuat ulang atau ditutup, buka kembali dialog pembayaran pada invoice yang sama. Aplikasi memulihkan isian dan menampilkan pemberitahuan. Klik **Periksa status** sebelum mengirim ulang.

{{fig:pay-recovery}}

{{fig:pay-recovery-saved}}

Aturan penting:

- Jika ID yang sama dipakai untuk **isi yang berbeda** (misalnya nominal diubah dari Rp3 juta menjadi Rp5 juta setelah pengiriman pertama terputus), sistem menolak dan meminta Anda memeriksa daftar pembayaran lebih dulu. Ini mencegah pembayaran diganti diam-diam.
- Bukti yang sama tidak terunggah berulang: berkas yang sama oleh pengguna yang sama dipakai kembali.
- Pemulihan hanya menyimpan data di perangkat Anda selama 24 jam dan hanya berlaku untuk pengiriman Anda sendiri.

## Tips & Kesalahan Umum

- Isi **tanggal uang diterima**, bukan tanggal Anda mengetik.
- Isi **referensi transfer**; itu memudahkan pencocokan rekening koran otomatis.
- Pastikan **akun penerima** benar. Pilihan “Otomatis” memakai bank default (Transfer/QRIS/VA) atau kas (Tunai).
- PPh dipotong: jangan memasukkan nominal tagihan penuh sebagai uang diterima.
- Muncul peringatan “pembayaran serupa”? Periksa dulu; jangan langsung memilih “tetap catat”. Pembayaran ganda hanya bisa dikoreksi lewat pembalikan oleh Finance Manager.
