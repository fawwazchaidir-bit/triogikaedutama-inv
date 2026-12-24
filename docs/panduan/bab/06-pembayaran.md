<!--roles:STAFF,FINANCE-->
# Bab 6 — Pembayaran

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ catat pembayaran · Membalikkan dan refund: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ catat + **balikkan** + **refund** + pemeriksaan rekening/DP
<!--/role-->

Pembayaran hanya dapat dicatat untuk **invoice terbit** dengan sisa tagihan.

## 6.1 Mencatat pembayaran dari halaman invoice

1. Buka invoice terbit → **Catat pembayaran**.
2. Isi tanggal uang diterima, jumlah, metode, **akun penerima (wajib dipilih)**, referensi, dan (opsional) bukti.
3. **Simpan**.

{{fig:pay-dialog}}

Setelah dicatat, status pembayaran berubah otomatis dan uang masuk ke buku kas akun yang dipilih.

**Akun penerima tidak terpilih sendiri.** Kolom *Diterima di* dimulai kosong dan **Simpan** baru aktif setelah Anda memilih rekening yang benar-benar menerima uang. Tombol **Pakai saran** hanya mengisi bank (Transfer/QRIS/VA) atau kas (Tunai) bawaan. Bila ada pembayaran/DP lain yang sudah tercatat pada invoice itu, daftarnya tampil di dalam dialog agar tidak tercatat dua kali.

**Aturan tanggal dan saldo awal:** tanggal uang diterima boleh lebih awal dari tanggal invoice, tetapi **tidak boleh sebelum saldo awal rekening** (ditolak; pilih rekening/tanggal yang benar). Bila tanggalnya **sama dengan tanggal saldo awal**, centang konfirmasi bahwa saldo awal belum memuat transaksi hari itu — supaya tidak terhitung dua kali.

**Akun Midtrans ("Midtrans (dalam penyelesaian)") hanya untuk pelunasan invoice asal website.** Akun ini adalah akun penampung payment gateway (keputusan CEO #108): uang peserta website masuk ke sana lewat sistem dan keluar lewat Transfer ke bank. Karena itu pembayaran yang Anda catat **manual** ke akun ini hanya boleh untuk **invoice asal website** (mis. pelunasan peserta yang belum otomatis). Pada invoice yang dibuat di sistem ini, memilih akun Midtrans di *Diterima di* membuat **Simpan** ditolak dengan pesan merah di bawah kolom itu: *"…" adalah akun penampung payment gateway: hanya invoice asal website yang boleh dicatat pembayarannya ke sini (keputusan CEO #145). Pilih rekening bank tempat uang benar-benar masuk.* Pilih rekening bank atau kas tempat uang itu benar-benar masuk. Hal yang sama berlaku bagi **DP** yang dibukukan saat invoice diajukan atau diterbitkan (ganti akun penerima DP pada draft lewat **Edit draft**). Selisih pencairan Midtrans bukan pembayaran invoice: dicatat sebagai entri kas (Bab {{ref:8.3}}). **Refund** (dicatat Finance Manager) yang dibayar **keluar** dari akun Midtrans juga hanya boleh untuk invoice asal website, mis. refund peserta web yang dipotong Midtrans; refund invoice yang dibuat di sistem ini dari akun Midtrans ditolak saat **Simpan** (keputusan CEO #155, melengkapi #145), jadi bayarkan dari akun asal pembayaran atau rekening yang benar-benar mengeluarkan uang.

{{fig:pay-recorded}}

### Bukti pembayaran: Lihat atau Unduh

Bukti yang dilampirkan tampil di daftar pembayaran sebagai dua tautan: **Lihat** (membuka bukti di tab baru tanpa mengunduh) dan **Unduh** (menyimpan berkasnya). Berkas bukti hanya dapat dibuka oleh pengguna yang berhak melihat pembayaran, dan setiap pembukaan tercatat di audit log.

Untuk melampirkan bukti, klik tombol **Choose file** (berborder) pada kolom *Bukti pembayaran*. Bila Anda membatalkan pemilihan berkas, formulir **tidak tertutup**; isian Anda tetap aman.

## 6.2 Pembayaran dengan PPh dipotong pelanggan

Bila pelanggan (mis. instansi) memotong PPh 23, uang yang masuk lebih kecil dari tagihan. Isi **nominal uang yang diterima** dan **PPh yang dipotong**; keduanya mengurangi sisa tagihan. Nomor bukti potong dapat diisi kemudian di menu Pajak (Bab {{ref:13}}).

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

<!--role:STAFF-->
## 6.6 Pembayaran salah? Laporkan ke Finance Manager

Pembayaran **tidak dapat diedit atau dihapus**. Hanya Finance Manager yang dapat membalikkannya (salah nominal, salah akun, uang tidak jadi masuk), dan hanya Finance Manager yang dapat mencatat **refund** bila uang dikembalikan ke pelanggan.

> Staf Administrasi Keuangan yang menemukan kesalahan pembayaran: laporkan ke Finance Manager dengan nomor invoice dan alasannya, lalu catat ulang pembayaran yang benar setelah dibalikkan.

Dua hal yang perlu Anda ketahui agar tidak salah langkah:

- **Pembayaran yang sudah dicocokkan dengan mutasi bank tidak dapat dibalik langsung.** Bila salah invoice atau salah catat, **Lepas** pencocokannya di Rekonsiliasi (Bab {{ref:10}}), lalu minta Finance Manager membalikkan.
- **Uang dikembalikan ke pelanggan?** Jangan catat sebagai pengeluaran biasa. Minta Finance Manager mencatat **Refund** pada pembayaran asalnya.
<!--/role-->
<!--role:FINANCE-->
## 6.6 Membalikkan pembayaran (Finance Manager)

Pembayaran **tidak dapat diedit atau dihapus**. Kesalahan (salah nominal, salah akun, uang tidak jadi masuk) dikoreksi dengan pembalikan.

{{fig:pay-reverse-dialog}}

{{fig:pay-reversed}}

### Membalikkan pembayaran yang bertanggal sebelum saldo awal akun

Pembayaran berakun yang tanggalnya **sebelum saldo awal akun** dilewati buku (diperlakukan sebagai bagian saldo awal; **belum tentu terbukti** — ditandai "perlu pemeriksaan"), sehingga buku tidak pernah menghitungnya. Karena pembaliknya bertanggal hari ini, membaliknya begitu saja membuat uang tampak **keluar tanpa pasangan** dan saldo akun kurang. Dialog Balikkan karena itu meminta Anda menyatakan sifatnya:

- **Salah catat** — uang tidak pernah bergerak pada akun ini (mis. salah tanggal). Pembalik ikut dilewati bersama pembayaran aslinya; saldo, laporan, dan rekonsiliasi tetap cocok dengan bank.
- **Uang memang sudah masuk lalu dikembalikan** ke pelanggan — itu bukan pembalikan: gunakan **Refund** ({{ref:6.7}}) dengan rekening dan tanggal pengembalian sebenarnya.

Pembalikan lama yang dibuat sebelum aturan ini tidak diubah otomatis; Finance Manager memeriksanya satu per satu di **Kas & Bank → Pembalikan perlu klasifikasi** (lihat Bab {{ref:8.7}}).

### Memeriksa rekening penerima dan DP (Finance Manager)

Di kartu **Pembayaran** pada halaman invoice, klik **Periksa rekening & DP** untuk melihat akun yang tercatat menerima tiap pembayaran/DP, hubungannya dengan saldo awal akun itu, dan mutasi bank bernominal sama di akun mana pun. **DP bertanggal sebelum saldo awal akunnya ditandai "sebelum saldo awal — perlu pemeriksaan"** (belum terbukti sudah termasuk saldo awal; tidak otomatis dibalik atau dicatat ulang sebagai uang masuk — bukti dan konfirmasi ada di Bab {{ref:8.8}}). Pembayaran lama yang belum berakun dikaitkan lewat Kas & Bank → Pemeriksaan pembayaran (Bab {{ref:8.8}}); tidak ada tombol untuk memaksakan yang tertahan.

> **Pembayaran yang sudah dicocokkan dengan mutasi bank tidak dapat dibalik langsung** (rekening koran draft maupun final): pembaliknya akan membuat saldo buku menyimpang dari bank. Bila salah invoice/salah catat, **Lepas** pencocokannya di Rekonsiliasi (atau Finance Manager membuka kembali rekonsiliasi terakhir bila sudah final), lalu balikkan dan catat ulang. Bila uang benar-benar dikembalikan ke pelanggan, jangan balikkan dan **jangan catat sebagai pengeluaran biasa**: gunakan **Refund** (bagian {{ref:6.7}}). Lihat Bab {{ref:10}}.

## 6.7 Refund: uang dikembalikan kepada pelanggan (Finance Manager)

Program dibatalkan atau peserta berkurang, lalu uang dikembalikan lewat bank atau kas? Catat sebagai **Refund** pada pembayaran asalnya — bukan sebagai pengeluaran biasa, dan bukan dengan membalikkan pembayaran.

**Mengapa bukan pengeluaran biasa?** Pengeluaran biasa hanya mengurangi saldo bank; **invoice tetap terbaca Lunas** dengan pembayaran aktif, dan pembatalan invoice ditolak karena sistem masih melihat pembayaran. **Mengapa bukan pembalikan?** Pembayaran yang sudah dicocokkan dengan mutasi bank tidak boleh dibalik (uang di bank memang pernah masuk), dan membalik sekaligus mencatat pengeluaran akan menghitung uang keluar **dua kali**.

Refund adalah **satu baris** di ledger pembayaran, bernilai negatif dan terhubung ke pembayaran asal. Akibatnya:

- uang keluar tercatat **sekali** (saldo kas/bank, laporan, dan rekonsiliasi memakai baris yang sama);
- **pembayaran asal dan pencocokannya dengan mutasi masuk tetap menjadi riwayat** — yang dicocokkan ke mutasi pengembalian adalah baris Refund-nya;
- **sisa tagihan muncul kembali** sebesar yang di-refund (kewajiban pelanggan masih ada sampai invoice dibatalkan), PPN keluaran dibalik proporsional, dan PPh dipotong ikut dibatalkan bila Anda mencantumkannya.

Langkah: buka invoice → tabel **Pembayaran** → **Refund** pada pembayarannya.

{{fig:pay-refund-dialog}}

1. **Jenis refund**: *penuh* (seluruh sisa pembayaran itu; nominal terkunci), *sebagian* (isi nominal; boleh berulang sampai habis), atau *batalkan PPh dipotong saja* (lihat bagian berikutnya).
2. **Tanggal refund**, **metode**, **dibayar dari** (**wajib dipilih** — rekening yang benar-benar mengeluarkan uang; saran: rekening pembayaran asal, tetapi tidak harus sama; **akun Midtrans hanya untuk refund invoice asal website** — lihat aturan di bawah; refund PPh saja tidak memerlukan akun), **referensi transfer refund** (membantu pencocokan), dan **alasan** (wajib).
3. **PPh dipotong yang ikut dibatalkan** (bila pembayaran asal dipotong PPh): isi bila bukti potong ikut batal, misalnya program dibatalkan penuh.
4. **Program dibatalkan — batalkan invoice sekaligus** (hanya muncul bila setelah refund tidak ada pembayaran tersisa): refund dan pembatalan invoice terjadi dalam **satu langkah**; bila salah satunya gagal, tidak ada yang tersimpan. Opsional membuat draft pengganti.

{{fig:pay-refund-done}}

Aturan penting:

- Refund tidak boleh melebihi pembayaran asal (kumulatif), tidak boleh bertanggal di masa depan atau sebelum tanggal pembayaran, dan buku pada tanggal itu harus terbuka.
- **Dibayar dari akun Midtrans?** Akun "Midtrans (dalam penyelesaian)" adalah akun penampung payment gateway (keputusan CEO #108). Refund yang dibayar keluar dari akun ini hanya boleh untuk **invoice asal website** — mis. refund peserta web yang dipotong Midtrans. Pada invoice yang dibuat di sistem ini, memilih akun Midtrans di *Dibayar dari* membuat **Simpan** ditolak dengan pesan merah di bawah kolom itu: *"…" adalah akun penampung payment gateway: refund invoice yang dibuat di sistem ini tidak boleh dibayar dari sini (keputusan CEO #155, melengkapi #145). Pilih akun asal pembayaran ("…") atau rekening lain yang benar-benar mengeluarkan uang.* (bila akun asal pembayaran tidak diketahui atau sama dengan akun Midtrans, pesan hanya meminta rekening kas/bank yang benar-benar mengeluarkan uang.) Ganti *Dibayar dari* dengan akun asal pembayaran atau rekening kas/bank lain yang benar-benar mengeluarkan uang; sebelum itu tidak ada refund yang tersimpan. Aturan ini hanya mengenai uang yang keluar dari akun Midtrans: **Batalkan PPh dipotong saja** (tanpa uang keluar), **Batalkan refund**, dan pembalikan pembayaran tidak dibatasi. Pembayaran invoice yang dibuat di sistem ini yang sudah telanjur tercatat di akun Midtrans tidak diubah; refund atas pembayaran itu tetap dibayar dari rekening bank atau kas lain.
- Selama ada refund yang masih berlaku, pembayaran asal **tidak dapat dibalikkan**; pembayaran yang **sudah dibalikkan tidak dapat di-refund**.
- Perlindungan ganda sama dengan pembayaran: klik dua kali atau kirim ulang tidak mencatat dua kali, dan refund serupa (nominal dan referensi sama) ditahan sampai Anda memberi alasan.
- Di Rekonsiliasi, baris uang keluar yang belum cocok menampilkan petunjuk agar refund pelanggan tidak dicatat sebagai pengeluaran biasa (Bab {{ref:10}}).

### Refund salah catat? Batalkan refund

Bila refund **salah catat** — uang ternyata belum dikembalikan, atau nominal/akun/PPh keliru — klik **Batalkan refund** pada baris refund itu (alasan wajib). Sistem menambah baris **Pembalikan refund** yang menjadi cermin persis refund tersebut (uang kembali masuk, PPN dan PPh dipulihkan), bertanggal **hari pembalikan**, tepat satu kali. Refund asli tetap terlihat berstatus *Sudah dibalik*. Setelah itu pembayaran dapat di-refund lagi dengan nilai yang benar; refund pengganti bernominal dan berreferensi sama **tidak** ditahan sebagai "serupa" karena yang lama sudah dibalik.

{{fig:pay-refund-reverse-dialog}}

Batalkan refund **ditolak** bila:

- refund sudah **dicocokkan ke mutasi bank** — lepaskan pencocokannya di Rekonsiliasi dulu (rekening koran final: Finance Manager membuka kembali rekonsiliasi terakhir). Bila pengembalian itu memang terjadi di bank, jangan dibatalkan;
- invoice sudah **dibatalkan** (mis. refund penuh + batalkan sekaligus) — terbitkan draft pengganti bila program ternyata berlanjut;
- pelanggan sudah **membayar ulang** setelah refund sehingga total dibayar akan melebihi tagihan;
- refund itu **sudah pernah dibalik**.

Pembayaran yang semua refund-nya sudah dibatalkan dapat dibalikkan seperti biasa (tombol *Balikkan* muncul lagi).

### Bukti potong PPh dibatalkan (tanpa uang keluar)

Bila pelanggan membatalkan bukti potong PPh yang tadinya dipotong — sering terjadi setelah uangnya sudah dikembalikan — pilih **Refund → Batalkan PPh dipotong saja**. Tidak ada uang yang keluar: tidak ada metode/akun/bukti, saldo kas/bank tidak berubah, dan baris ini **tidak** muncul di Rekonsiliasi maupun Buku Kas. Yang berubah: PPh dipotong yang dibatalkan kembali menjadi tagihan (sisa tagihan bertambah), kredit pajaknya berkurang, dan register PPh mencatat baris *Refund* bernilai negatif. Bila ini refund terakhir (pembayaran aktif jadi Rp0) invoice dapat dibatalkan sekaligus. Salah catat? Batalkan seperti refund biasa.

{{fig:pay-refund-pph-only}}

**Batasan yang diketahui (catat sebagai temuan UAT):** tidak ada penyesuaian nilai invoice (credit note) — alternatifnya refund, batalkan invoice, lalu terbitkan draft pengganti.
<!--/role-->

## 6.8 Perlindungan dari pembayaran ganda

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

### c. Uang yang sama lewat pintu lain (DP, pembayaran, penerimaan lain)

Uang yang sama dapat dicatat lewat **tiga pintu**: DP saat invoice diterbitkan, pembayaran invoice, dan **penerimaan lain** (menu Kas & Bank). Sistem membandingkan ketiganya pada **semua urutan**: bila rekening, nominal uang yang sama (setelah PPh dipotong), dan tanggal dalam ±7 hari sudah tercatat lewat pintu lain — walau masih *menunggu persetujuan* — penyimpanan **ditahan** dan sistem menampilkan catatan yang sudah ada (jenis, tanggal, nominal, pencatat). Dua orang yang menyimpan uang yang sama hampir bersamaan pun diperiksa bergantian: yang kedua selalu mendapat peringatan.

{{fig:pay-cross-warn}}

Bila memang dua penerimaan yang berbeda, klik **Tetap catat sebagai pembayaran terpisah** dan tulis **alasan** (minimal 5 karakter); alasan tersimpan pada catatan dan audit log. Pembayaran atau penerimaan yang sudah dibalik tidak dihitung.

## Tips & Kesalahan Umum

- Isi **tanggal uang diterima**, bukan tanggal Anda mengetik.
- Isi **referensi transfer**; itu memudahkan pencocokan rekening koran otomatis.
- Pastikan **akun penerima** benar — pilih sendiri sesuai bukti transfer; “Pakai saran” hanya membantu. Pembayaran bertanggal sebelum saldo awal rekening ditolak.
- PPh dipotong: jangan memasukkan nominal tagihan penuh sebagai uang diterima.
- Muncul peringatan “pembayaran serupa”? Periksa dulu; jangan langsung memilih “tetap catat”. Pembayaran ganda hanya bisa dikoreksi lewat pembalikan oleh Finance Manager.
<!--role:STAFF-->
- Uang dikembalikan ke pelanggan? Jangan catat sebagai pengeluaran biasa: minta Finance Manager mencatat **Refund** pada pembayaran asalnya.
<!--/role-->
<!--role:FINANCE-->
- Uang dikembalikan ke pelanggan? Gunakan **Refund** pada pembayaran itu (bagian {{ref:6.7}}), bukan pengeluaran biasa. Refund keliru? **Batalkan refund** lalu catat ulang.
- Jangan memilih akun Midtrans di *Dibayar dari* untuk refund invoice yang dibuat di sistem ini: ditolak (keputusan CEO #155). Pilih akun asal pembayaran atau rekening yang benar-benar mengeluarkan uang; akun Midtrans hanya untuk refund invoice asal website.
<!--/role-->
