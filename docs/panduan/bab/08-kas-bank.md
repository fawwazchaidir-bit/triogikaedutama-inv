# Bab 8 — Kas & Bank

> **Peran:** Pelaksana ✔ transfer, penerimaan lain (diajukan) · Finance Manager ✔ + penerimaan/non-operasional langsung berlaku, balikkan transfer

Saldo = saldo awal (diinput Administrator) + seluruh mutasi **berlaku** sejak tanggal saldo awal.

## 8.1 Tampilan utama

{{fig:cash-overview-staff}}

- Kartu akun menampilkan saldo dan saldo awal. Klik kartu untuk melihat buku kas akun itu.
- Pemberitahuan di atas halaman: **saldo negatif** (merah; periksa penerimaan yang belum dicatat atau salah input), **pembayaran invoice lama yang belum dialokasikan ke akun** (kuning; pembayaran baru wajib berakun sehingga peringatan ini hanya untuk data lama), dan **entri menunggu persetujuan** (biru; belum dihitung dalam saldo).

## 8.2 Transfer antar akun

Memindahkan dana antar kas/bank (mis. isi kas kecil). Total kas tidak berubah dan laba rugi tidak terpengaruh. Transfer **langsung berlaku** tanpa persetujuan.

{{fig:cash-transfer}}

### Perlindungan dari transfer ganda

Seperti pembayaran invoice, transfer dilindungi dari pencatatan ganda (klik ganda, koneksi terputus, atau dua orang/dua tab memasukkan transfer yang sama):

- **Kirim ulang aman.** Setiap dialog membawa **ID permintaan**. Bila koneksi terputus saat menyimpan, klik **Simpan transfer** lagi (atau **Periksa status** lebih dulu): server mengembalikan transfer yang sudah tersimpan, bukan mencatat lagi. Bila halaman dimuat ulang, buka kembali dialog: isian dipulihkan dan Anda dapat memeriksa statusnya.
- **Peringatan transfer serupa.** Transfer **aktif** dengan akun asal, akun tujuan, dan nominal yang sama — dan referensi yang sama, atau tanggal yang sama bila referensi kosong — ditahan, lalu transfer sebelumnya ditampilkan (nominal, akun, tanggal, pencatat, jam). Bila ternyata transaksi yang sama, tutup dialog. Bila memang terpisah (mis. dua isi ulang kas kecil pada hari yang sama), pilih **Tetap catat sebagai transfer terpisah** dan isi **alasan** (tercatat di audit log).
- Transfer yang **sudah dibalik** tidak dihitung, sehingga transfer pengganti dapat dicatat tanpa peringatan.

{{fig:cash-transfer-dup}}

## 8.3 Penerimaan lain

Untuk uang masuk yang **bukan** pembayaran invoice (bunga, jasa giro, hibah).

- **Pelaksana:** kategori terbatas pada akun pendapatan; arah otomatis *Masuk*; entri **menunggu persetujuan**.
- Perlindungan dari entri ganda (kirim ulang aman, pengajuan yang dibatalkan tidak hidup lagi, peringatan entri serupa) sama dengan pengeluaran — lihat 7.4b.
- **Finance Manager:** dapat memilih kategori non-operasional (modal, prive, pinjaman, aset); entri **langsung berlaku**.

{{fig:cash-receipt-staff}}

{{fig:cash-after-staff}}

### Finance Manager menyetujui penerimaan lain

Penerimaan yang diajukan Pelaksana tampil di menu **Pengeluaran** (status Menunggu persetujuan) dan disetujui seperti pengeluaran.

{{fig:cash-receipt-pending-fm}}

## 8.4 Tampilan Finance Manager

{{fig:cash-overview-fm}}

{{fig:cash-other-fm}}

## 8.5 Buku kas per akun

Setiap mutasi (pembayaran invoice, pengeluaran, penerimaan, transfer) tampil dengan saldo berjalan.

{{fig:cash-ledger}}

## 8.6 Membalikkan transfer (Finance Manager)

{{fig:cash-transfer-reverse}}

{{fig:cash-transfer-reversed}}

## 8.7 Pembalikan perlu klasifikasi (Finance Manager)

Bila ada **pembalikan atas pembayaran yang bertanggal sebelum saldo awal akun**, muncul pemberitahuan kuning di Kas & Bank (juga di lonceng dan pada pemeriksaan Tutup Buku). Buku tidak pernah menghitung pembayaran aslinya, tetapi pembaliknya dihitung — saldo bisa kurang bila itu sebenarnya **salah catat**. Buka halaman **Pembalikan perlu klasifikasi**:

- Setiap pembalikan menampilkan pembayaran asli, pembalik, pembayaran pengganti, bukti bank (apakah pembalik sudah tercocok dengan mutasi), dan **dampak angka** bila dinyatakan salah catat. Sistem hanya memberi **saran**; tidak ada yang diputuskan otomatis.
- **Salah catat** → pembalik dilewati bersama aslinya (saldo akun, buku besar, laba rugi, arus kas, dan rekonsiliasi menjadi benar).
- **Uang nyata** (mis. dana dikembalikan lewat bank) → tetap dihitung. Pembalik yang sudah tercocok dengan mutasi bank **tidak dapat** dinyatakan salah catat.
- Alasan wajib. Keputusan tercatat di audit log dan riwayatnya tidak dihapus. Mengubah keputusan yang mengubah angka **dikunci** bila periode sudah ditutup atau rekonsiliasi FINAL memuat tanggal pembalik.
- Sebelum diputuskan, angka tetap seperti sebelumnya.

## 8.8 Pemeriksaan pembayaran lama (Finance Manager)

Halaman **Kas & Bank → Pemeriksaan pembayaran** memeriksa **semua** pembayaran invoice — bukan hanya yang belum berakun — dalam lima kelompok:

1. **Tanpa akun** — uang tercatat di akun penampung (1-1450): masuk pendapatan tetapi belum masuk saldo rekening mana pun.
2. **Rekening mungkin salah** — sudah berakun, tetapi ada petunjuk keliru (mis. metode *Tunai* pada akun Bank, mutasi bank bernominal sama justru di akun lain).
3. **Sebelum atau tepat pada saldo awal** akun — pembayaran sebelum saldo awal dianggap **sudah termasuk** saldo awal dan tidak dicatat ulang.
4. **Punya pembalikan atau refund** — informasi, tidak perlu tindakan sendiri.
5. **Mungkin sudah dicatat sebagai penerimaan lain** — nominal sama ±7 hari.

Setiap baris juga menyebut **bukti rekening**: *tercocok mutasi bank*, *dikonfirmasi Finance*, atau *belum terbukti*. Tidak ada petunjuk keliru **bukan** berarti rekeningnya terbukti benar.

**Mengaitkan pembayaran tanpa akun** — klik **Alokasikan…**, pilih rekening yang benar-benar menerima uang, baca **dampak** (saldo akun, akun penampung, pendapatan tidak berubah), isi alasan dan bukti (mis. mutasi bank), lalu Simpan. Sistem memeriksa ulang saat menyimpan. Pengaitan **hanya mengisi akun yang kosong** (juga pada pembaliknya) dan tercatat di jejak audit.

**Tertahan tidak bisa dipaksa.** Bila akun tujuan saldo awalnya sesudah tanggal pembayaran, periode sudah ditutup, rekonsiliasi **FINAL** sudah memuat tanggal itu, atau akun nonaktif, pengaitan **ditahan** dan tidak ada tombol timpa — selesaikan lewat jalur resminya (buka kembali periode/rekonsiliasi, atau koreksi saldo awal yang terbukti keliru). Pembayaran yang **tepat pada tanggal saldo awal** perlu centang konfirmasi; yang **mirip penerimaan lain** perlu alasan bahwa itu bukan ganda.

**Sudah berakun?** Akun tidak dipindah. Klik **Konfirmasi…** (rekening benar / sudah termasuk saldo awal / saldo awal belum memuatnya / bukan ganda) dengan alasan dan bukti — ini **tidak mengubah angka**. Bila memang keliru, koreksi lewat pembalikan lalu catat ulang seperti biasa.

**Pemeriksaan DP (kasus invoice 01151)** — di halaman invoice klik **Periksa rekening & DP**. Terlihat akun yang tercatat menerima DP, hubungannya dengan saldo awal akun itu, dan mutasi bank bernominal sama di akun mana pun. **DP bertanggal sebelum saldo awal akunnya dianggap sudah termasuk saldo awal dan tidak dicatat ulang sebagai uang masuk.**

## Tips & Kesalahan Umum

- Transfer salah akun → minta Finance Manager membalikkan, lalu catat ulang. Transfer yang **sudah cocok dengan mutasi bank** tidak dapat dibalik langsung: Lepas pencocokannya di Rekonsiliasi dulu (atau buka kembali rekonsiliasi terakhir bila sudah final). Lihat Bab 10.
- Saldo negatif hampir selalu berarti ada penerimaan yang belum dicatat.
- Jangan mencatat penerimaan invoice di sini; catat sebagai **pembayaran** pada invoice (Bab 6).
- Pembayaran lama tanpa akun atau rekening yang diragukan → jangan dibalik/dicatat ulang manual; periksa lewat **Pemeriksaan pembayaran** (8.8).
