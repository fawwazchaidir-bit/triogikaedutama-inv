<!--roles:STAFF,FINANCE-->
# Bab 8 — Kas & Bank

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ transfer, penerimaan lain (diajukan), buku kas, lihat pemeriksaan pembayaran · Membalikkan, klasifikasi, dan pemeriksaan/pengaitan: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ transfer, penerimaan/non-operasional langsung berlaku, **balikkan transfer**, **pembalikan perlu klasifikasi**, **pemeriksaan pembayaran lama**
<!--/role-->

Saldo = saldo awal (diinput Administrator) + seluruh mutasi **berlaku** sejak tanggal saldo awal.

## 8.1 Tampilan utama

<!--role:STAFF-->
{{fig:cash-overview-staff}}
<!--/role-->
<!--role:FINANCE-->
{{fig:cash-overview-fm}}
<!--/role-->

- Kartu akun menampilkan saldo dan saldo awal. Klik kartu untuk melihat buku kas akun itu.
- Pemberitahuan di atas halaman: **saldo negatif** (merah; periksa penerimaan yang belum dicatat atau salah input), **pembayaran invoice lama yang belum dialokasikan ke akun** (kuning; pembayaran baru wajib berakun sehingga peringatan ini hanya untuk data lama), dan **entri menunggu persetujuan** (biru; belum dihitung dalam saldo).

## 8.2 Transfer antar akun

Memindahkan dana antar kas/bank (mis. isi kas kecil). Total kas tidak berubah dan laba rugi tidak terpengaruh. Transfer **langsung berlaku** tanpa persetujuan. Transfer dari atau ke akun Midtrans ("Midtrans (dalam penyelesaian)", akun penampung payment gateway) **tidak dibatasi**: pencairan Midtrans ke rekening bank dicatat di sini, begitu pula pembalikannya. Uang antar-rekening **tidak** dicatat sebagai entri kas pada akun Midtrans (ditolak; keputusan CEO #145).

{{fig:cash-transfer}}

### Perlindungan dari transfer ganda

Seperti pembayaran invoice, transfer dilindungi dari pencatatan ganda (klik ganda, koneksi terputus, atau dua orang/dua tab memasukkan transfer yang sama):

- **Kirim ulang aman.** Setiap dialog membawa **ID permintaan**. Bila koneksi terputus saat menyimpan, klik **Simpan transfer** lagi (atau **Periksa status** lebih dulu): server mengembalikan transfer yang sudah tersimpan, bukan mencatat lagi. Bila halaman dimuat ulang, buka kembali dialog: isian dipulihkan dan Anda dapat memeriksa statusnya.
- **Peringatan transfer serupa.** Transfer **aktif** dengan akun asal, akun tujuan, dan nominal yang sama — dan referensi yang sama, atau tanggal yang sama bila referensi kosong — ditahan, lalu transfer sebelumnya ditampilkan (nominal, akun, tanggal, pencatat, jam). Bila ternyata transaksi yang sama, tutup dialog. Bila memang terpisah (mis. dua isi ulang kas kecil pada hari yang sama), pilih **Tetap catat sebagai transfer terpisah** dan isi **alasan** (tercatat di audit log).
- Transfer yang **sudah dibalik** tidak dihitung, sehingga transfer pengganti dapat dicatat tanpa peringatan.

{{fig:cash-transfer-dup}}

## 8.3 Penerimaan lain

Untuk uang masuk yang **bukan** pembayaran invoice (bunga, jasa giro, hibah).

<!--role:STAFF-->
- Kategori terbatas pada akun pendapatan; arah otomatis *Masuk*; entri **menunggu persetujuan** Finance Manager dan belum dihitung dalam saldo sampai disetujui.
<!--/role-->
<!--role:FINANCE-->
- Anda dapat memilih kategori non-operasional (modal, prive, pinjaman, aset); entri **langsung berlaku**. Penerimaan yang diajukan Staf Administrasi Keuangan terbatas pada akun pendapatan dan menunggu persetujuan Anda.
<!--/role-->
- **Akun Midtrans:** pada akun penampung payment gateway ("Midtrans (dalam penyelesaian)") penerimaan manual hanya boleh berkategori **4-2100 Pendapatan Lain-lain** — selisih pencairan yang **lebih** (keputusan CEO #109 dan #145). Kategori lain ditolak saat **Simpan** dengan pesan merah di bawah *Kategori* dan *Akun kas/bank*; pilih rekening bank atau kas yang sebenarnya menerima uang.
- Perlindungan dari entri ganda (kirim ulang aman, pengajuan yang dibatalkan tidak hidup lagi, peringatan entri serupa) sama dengan pengeluaran — lihat bagian {{ref:7.4b}}.
- Penerimaan lain juga **dibandingkan dengan DP dan pembayaran invoice** (rekening, nominal uang, dan tanggal ±7 hari sama): bila serupa, penyimpanan ditahan dan catatan yang sudah ada ditampilkan; lanjutkan hanya dengan konfirmasi dan alasan (lihat Bab {{ref:6}}, perlindungan pembayaran ganda).

<!--role:STAFF-->
{{fig:cash-receipt-staff}}

{{fig:cash-after-staff}}
<!--/role-->
<!--role:FINANCE-->
### Finance Manager menyetujui penerimaan lain

Penerimaan yang diajukan Staf Administrasi Keuangan tampil di menu **Pengeluaran** (status Menunggu persetujuan) dan disetujui seperti pengeluaran.

{{fig:cash-receipt-pending-fm}}
<!--/role-->

<!--role:FINANCE-->
## 8.4 Penerimaan dan non-operasional langsung berlaku (Finance Manager)

Pada dialog **Catat penerimaan / non-operasional**, kategori mencakup pendapatan lain, modal, prive, pinjaman, dan aset; arah (Masuk/Keluar) dapat dipilih untuk kategori non-pendapatan.

{{fig:cash-other-fm}}
<!--/role-->

## 8.5 Buku kas per akun

Setiap mutasi (pembayaran invoice, pengeluaran, penerimaan, transfer) tampil dengan saldo berjalan.

{{fig:cash-ledger}}

<!--role:STAFF-->
## 8.6 Pemeriksaan pembayaran dan pembalikan (hanya lihat)

Halaman **Kas & Bank → Pemeriksaan pembayaran** dan **Pembalikan perlu klasifikasi** dapat Anda **lihat** tetapi tidak dapat Anda ubah: pengaitan akun untuk pembayaran lama, konfirmasi dengan bukti, dan klasifikasi pembalikan adalah wewenang **Finance Manager**. Bila Anda menemukan pembayaran yang rekeningnya diragukan, sebut nomor invoicenya kepada Finance Manager.

Dua hal yang perlu Anda ingat: pembayaran bertanggal **sebelum saldo awal** rekening ditandai *"sebelum saldo awal — perlu pemeriksaan"* (jangan dibalik atau dicatat ulang sendiri), dan pembayaran baru **wajib** memilih akun penerima.
<!--/role-->
<!--role:FINANCE-->
## 8.6 Membalikkan transfer (Finance Manager)

{{fig:cash-transfer-reverse}}

{{fig:cash-transfer-reversed}}

## 8.7 Pembalikan perlu klasifikasi (Finance Manager)

Bila ada **pembalikan atas pembayaran yang bertanggal sebelum saldo awal akun**, muncul pemberitahuan kuning di Kas & Bank (juga di lonceng dan pada pemeriksaan Tutup Buku). Buku tidak pernah menghitung pembayaran aslinya, tetapi pembaliknya dihitung — saldo bisa kurang bila itu sebenarnya **salah catat**. Buka halaman **Pembalikan perlu klasifikasi**:

{{fig:cash-reversals}}

- Setiap pembalikan menampilkan pembayaran asli, pembalik, pembayaran pengganti, bukti bank (apakah pembalik sudah tercocok dengan mutasi), dan **dampak angka** bila dinyatakan salah catat. Sistem hanya memberi **saran**; tidak ada yang diputuskan otomatis.
- **Salah catat** → pembalik dilewati bersama aslinya (saldo akun, buku besar, laba rugi, arus kas, dan rekonsiliasi menjadi benar).
- **Uang nyata** (mis. dana dikembalikan lewat bank) → tetap dihitung. Pembalik yang sudah tercocok dengan mutasi bank **tidak dapat** dinyatakan salah catat.
- Alasan wajib. Keputusan tercatat di audit log dan riwayatnya tidak dihapus. Mengubah keputusan yang mengubah angka **dikunci** bila periode sudah ditutup atau rekonsiliasi FINAL memuat tanggal pembalik.
- Sebelum diputuskan, angka tetap seperti sebelumnya.

## 8.8 Pemeriksaan pembayaran lama (Finance Manager)

Halaman **Kas & Bank → Pemeriksaan pembayaran** memeriksa **semua** pembayaran invoice — bukan hanya yang belum berakun — dalam lima kelompok:

{{fig:cash-checks}}

1. **Tanpa akun** — uang tercatat di akun penampung (1-1450): masuk pendapatan tetapi belum masuk saldo rekening mana pun.
2. **Rekening mungkin salah** — sudah berakun, tetapi ada petunjuk keliru (mis. metode *Tunai* pada akun Bank, mutasi bank bernominal sama justru di akun lain).
3. **Sebelum atau tepat pada saldo awal** akun — pembayaran sebelum saldo awal ditandai **"sebelum saldo awal — perlu pemeriksaan"**: buku kas akun itu tidak menghitungnya, tetapi belum terbukti uangnya sudah termasuk saldo awal. Jangan dibalik atau dicatat ulang otomatis; buktikan dulu dari rekening koran.
4. **Punya pembalikan atau refund** — informasi, tidak perlu tindakan sendiri. Kartu ini menghitung pembayaran yang berbendera; refund diringkas **neto** (refund yang sudah dibatalkan tidak dihitung).
5. **Mungkin sudah dicatat sebagai penerimaan lain** — nominal sama ±7 hari.

Setiap baris juga menyebut **bukti rekening**: *tercocok mutasi bank*, *dikonfirmasi Finance*, atau *belum terbukti*. Tidak ada petunjuk keliru **bukan** berarti rekeningnya terbukti benar.

**Mengaitkan pembayaran tanpa akun** — klik **Alokasikan…**, pilih rekening yang benar-benar menerima uang, baca **dampak** (saldo akun, akun penampung, pendapatan tidak berubah), isi alasan dan bukti (mis. mutasi bank), lalu Simpan. Sistem memeriksa ulang saat menyimpan. Pengaitan **hanya mengisi akun yang kosong** (juga pada pembaliknya) dan tercatat di jejak audit.

**Tertahan tidak bisa dipaksa.** Bila akun tujuan saldo awalnya sesudah tanggal pembayaran, periode sudah ditutup, rekonsiliasi **FINAL** sudah memuat tanggal itu, atau akun nonaktif, pengaitan **ditahan** dan tidak ada tombol timpa — selesaikan lewat jalur resminya (buka kembali periode/rekonsiliasi, atau koreksi saldo awal yang terbukti keliru). Pembayaran yang **tepat pada tanggal saldo awal** perlu centang konfirmasi; yang **mirip penerimaan lain** perlu alasan bahwa itu bukan ganda.

**Sudah berakun?** Akun tidak dipindah. Klik **Konfirmasi…** (rekening benar / sudah termasuk saldo awal / saldo awal belum memuatnya / bukan ganda) dengan alasan dan bukti — ini **tidak mengubah angka**. **Konfirmasi rekening benar** tersedia untuk semua pembayaran berakun yang belum terbukti (bukan hanya yang berpetunjuk keliru). Kalimat "sudah termasuk saldo awal" baru muncul setelah Anda mengonfirmasinya. Bila memang keliru, koreksi lewat pembalikan lalu catat ulang seperti biasa.

**Pemeriksaan DP (kasus invoice 01151)** — di halaman invoice klik **Periksa rekening & DP**. Terlihat akun yang tercatat menerima DP, hubungannya dengan saldo awal akun itu, dan mutasi bank bernominal sama di akun mana pun. **DP bertanggal sebelum saldo awal akunnya ditandai "sebelum saldo awal — perlu pemeriksaan".** Buku kas akun itu tidak menghitungnya, tetapi rekening yang benar-benar menerima dan apakah nilainya sudah masuk saldo awal belum terbukti: cocokkan dengan rekening koran.

Setelah Anda memastikan, tekan **Konfirmasi sudah termasuk saldo awal** — barulah tampil "DIKONFIRMASI Finance". DP **tidak otomatis dibalik atau dicatat ulang**. DP yang belum berakun tetap dihitung lewat akun penampung 1-1450 (pendapatan) tetapi belum di saldo rekening mana pun.

{{fig:cash-checks-dp}}

**Pembayaran uji coba yang tidak pernah memindahkan uang (mis. invoice 00434 – CONTOH)** — pembayaran yang dibayar, **dibalik pada hari yang sama**, lalu invoicenya **dibatalkan** ("CONTOH SAJA") tidak punya rekening karena memang tidak ada rekening yang menerima uang. Jangan dialokasikan ke rekening sembarang. Bila pemilik sudah memastikan itu hanya data uji, klik **Tandai sebagai data uji — selesai diperiksa**:

{{fig:cash-checks-testdata}}

1. Dialog menampilkan nomor dan status invoice, tanggal dan nominal pembayaran asli, tanggal dan nominal pembaliknya, serta status akun **keduanya**. Bacalah daftar syarat: **server** membaca ulang dari data — invoice dibatalkan; pembayaran punya pembalik langsung; pembayaran dan pembalik saling meniadakan (uang, PPh, PPN); tanggalnya sama; **pembayaran dan pembaliknya** sama-sama tanpa akun; tidak ada refund aktif; tidak ada pencocokan mutasi bank. Bila satu syarat saja tidak terpenuhi, tombol tidak muncul (atau penyimpanan ditolak) dengan alasan yang jelas — **kondisi netral saja tidak otomatis membuktikan data uji**.
2. Isi **alasan** (minimal 10 karakter), mis. *Transaksi uji coba awal. Tidak ada uang yang benar-benar diterima atau dikeluarkan. Pembayaran telah dibalik dan invoice dibatalkan dengan alasan contoh.*, lalu centang **"Saya memastikan transaksi ini hanya data uji dan tidak ada uang yang benar-benar berpindah."** dan simpan.

Penandaan **hanya menutup pemeriksaan**: tidak ada pembayaran, refund, jurnal, atau pembalikan baru; tidak ada akun yang diisi; saldo bank, akun penampung 1-1450, pendapatan, PPN, PPh, status dan PDF invoice, rekonsiliasi final, serta periode tutup buku **tidak berubah**. Setelah tersimpan, hitungan **Tanpa akun** dan **Sebelum/tepat saldo awal** berkurang untuk transaksi itu saja; penanda lain yang masih terbuka (mis. *Mungkin ganda*) **tetap perlu tindakan**. Barisnya tetap bertanda *Tanpa akun* dan *Ada pembalikan* — fakta tidak disembunyikan.

{{fig:cash-checks-reviewed}}

- **Sudah ditinjau (data uji)** menampilkan semua yang sudah ditandai beserta alasan, pengguna, dan waktunya. Pilihan **Semua** juga menampilkan yang sudah ditinjau; **Hanya yang perlu tindakan** menyembunyikannya.
- **Keliru?** Klik **Buka kembali pemeriksaan** dan isi alasan. Keputusan lama tetap menjadi riwayat dan pembukaan kembali tercatat di audit log; pemeriksaan kembali terbuka.
- Bila keadaan transaksi **berubah** sehingga syaratnya tidak lagi terpenuhi, penandaan **tidak berlaku lagi**: transaksi kembali tampil perlu perhatian dan sistem memberi peringatan merah. Hanya Finance Manager dan Administrator yang dapat menandai atau membuka kembali; Staf hanya melihat.
<!--/role-->

## Tips & Kesalahan Umum

- Transfer salah akun → minta Finance Manager membalikkan, lalu catat ulang. Transfer yang **sudah cocok dengan mutasi bank** tidak dapat dibalik langsung: Lepas pencocokannya di Rekonsiliasi dulu (atau buka kembali rekonsiliasi terakhir bila sudah final). Lihat Bab {{ref:10}}.
- Saldo negatif hampir selalu berarti ada penerimaan yang belum dicatat.
- Jangan mencatat penerimaan invoice di sini; catat sebagai **pembayaran** pada invoice (Bab 6).
- Pembayaran lama tanpa akun atau rekening yang diragukan → jangan dibalik/dicatat ulang manual; periksa lewat **Pemeriksaan pembayaran** (8.8).
