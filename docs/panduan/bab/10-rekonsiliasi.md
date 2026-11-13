<!--roles:STAFF,FINANCE-->
# Bab 10 — Rekonsiliasi Bank

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ impor, cocokkan, catat dari mutasi (diajukan), hapus/arsipkan draft · Finalisasi, buka kembali, dan Koreksi: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ impor, cocokkan, catat dari mutasi (langsung berlaku) + **finalisasi**, **buka kembali**, dan **Koreksi**
<!--/role-->

Rekonsiliasi mencocokkan **rekening koran bank** dengan **buku**. Targetnya: **Selisih = 0**.

```
Saldo akhir bank + transaksi buku yang masih beredar = Saldo bank disesuaikan  ═  Saldo buku
```

## 10.1 Alur kerja

1. Unduh CSV mutasi dari internet banking.
2. **Impor** rekening koran (Staf Administrasi Keuangan).
3. **Pencocokan otomatis**, lalu cocokkan sisanya secara **manual**.
4. Mutasi yang hanya ada di bank (biaya admin, bunga): **Catat dari mutasi**.
5. Selisih 0 → **Finalisasi** (Finance Manager).

## 10.2 Halaman awal

{{fig:rec-list-empty}}

## 10.3 Mengimpor rekening koran

Siapkan: periode (awal periode harus bersambung dengan periode sebelumnya), **saldo awal** dan **saldo akhir menurut rekening koran**, dan berkas CSV.

{{fig:rec-import-form}}

Klik **Pratinjau**. Sistem mendeteksi kolom, format tanggal, dan format angka. Ubah bila keliru lalu **Terapkan pemetaan**. Tombol **Impor** hanya aktif jika berkas tanpa error dan **saldo awal + mutasi = saldo akhir**.

{{fig:rec-import-preview}}

**Memetakan kolom:** kolom *Jumlah (bertanda)* dipakai bila bank memberi satu kolom positif/negatif; bila bank memisahkan *Debit (keluar)* dan *Kredit (masuk)*, pilih keduanya. Format angka Indonesia `1.234.567,00`; format Inggris `1,234,567.00`.

## 10.4 Ruang kerja rekonsiliasi

{{fig:rec-workspace}}

### Pencocokan otomatis

Menyamakan nominal yang persis sama dengan transaksi buku dalam jendela tanggal (± 0–14 hari; bawaan 5).

{{fig:rec-automatch}}

### Pencocokan manual

Untuk baris yang tidak cocok otomatis (mis. tanggal bergeser jauh atau satu setoran untuk beberapa transaksi). Pilih transaksi yang **totalnya persis sama** dengan sisa baris mutasi.

{{fig:rec-match-dialog}}

Tombol **Lepas** membatalkan pencocokan sebuah baris selama masih draft.

### Catat dari mutasi

Untuk mutasi yang belum ada di buku (biaya admin, bunga bank).

<!--role:STAFF-->
- Entri tercatat **menunggu persetujuan** Finance Manager; setelah disetujui, baris **otomatis dicocokkan** (tanpa langkah manual).
<!--/role-->
<!--role:FINANCE-->
- Entri yang Anda buat **langsung berlaku** dan otomatis dicocokkan. Entri yang diajukan Staf Administrasi Keuangan menunggu persetujuan Anda; setelah disetujui, baris otomatis dicocokkan.
<!--/role-->
- Uang keluar di atas Rp 1.000.000 wajib melampirkan bukti.

<!--role:STAFF-->
{{fig:rec-entry-staff}}
<!--/role-->
<!--role:FINANCE-->
{{fig:rec-entry-fm}}
<!--/role-->

### Peringatan transaksi serupa

Sebelum membuat entri baru, sistem mencari transaksi buku yang **belum dicocokkan** dengan **nominal sama** dan **tanggal berdekatan (± 7 hari)** pada akun yang sama. Bila ada, entri **belum dibuat**; kandidat ditampilkan lengkap (tanggal, nominal, akun, referensi, siapa yang mencatat).

- **Cocokkan baris ini ke transaksi tersebut** — jalur yang benar bila biaya itu memang sudah tercatat. Tidak ada entri ganda di buku.
- **Lihat di Kas & Bank** — membuka daftar transaksi di tab baru untuk memeriksa lebih dulu.
- **Tetap catat sebagai transaksi berbeda** — hanya bila memang transaksi terpisah (mis. biaya admin bulan berbeda, nominal kebetulan sama). **Alasan wajib** dan tercatat di Audit Log.

{{fig:rec-similar-warning}}

### Perlindungan dari pengajuan ganda

Satu baris mutasi hanya boleh punya **satu** entri aktif — dijaga di aplikasi **dan** di database (dua pengguna yang menekan tombol bersamaan pun hanya menghasilkan satu entri):

- Setelah Staf Administrasi Keuangan mengajukan, baris menampilkan **Menunggu persetujuan** dan tombol *Catat dari mutasi* hilang. Pengajuan kedua (klik ganda, tab lain, atau rekan lain) ditolak dengan pesan siapa yang sudah mengajukan.
- **Baris dengan pengajuan menunggu dilewati** oleh pencocokan otomatis, tidak dapat dicocokkan manual dengan transaksi lain, dan **menghalangi finalisasi** — jadi biaya yang sama tidak bisa masuk buku dua kali lewat jalur lain. Selesaikan dulu: **setujui**, **tolak**, atau pencatatnya **membatalkan** pengajuan.
- Bila pengajuan **ditolak** atau **dibatalkan**, atau entri yang berlaku **dibalikkan**, baris bebas dan dapat diajukan lagi.
- **Persetujuan dan pencocokan satu paket:** bila saat disetujui baris tidak dapat dicocokkan (mis. sudah dicocokkan dengan transaksi lain atau rekening koran asalnya sudah final), persetujuan **dibatalkan** dan pengajuan **tetap menunggu**, dengan pesan: *“Pengajuan belum dapat disetujui karena … Periksa rekonsiliasi atau tolak pengajuan ini.”*
- Untuk Finance Manager, pembuatan entri dan pencocokan juga **sekaligus**: bila pencocokan gagal, entri ikut dibatalkan.
- Entri dari mutasi **hanya boleh dicocokkan ke baris asalnya**. Entri berlaku yang belum tertaut ke barisnya ditandai **masalah** dan **menghalangi finalisasi** sampai dicocokkan atau dibalikkan.

{{fig:rec-line-pending}}

{{fig:rec-auto-after-approve}}

<!--role:STAFF-->
### Salah kategori, salah cocok, atau uang dikembalikan?

Entri kas, pembayaran invoice, dan transfer yang **sudah dicocokkan dengan mutasi bank** mewakili uang yang nyata, sehingga **tidak dapat dibalik langsung**. Yang dapat Anda lakukan: pada rekening koran **draft**, klik **Lepas** untuk membatalkan pencocokan yang salah. Selebihnya — **Koreksi kategori**, membalikkan transaksi, membuka kembali rekonsiliasi final, dan mencatat **Refund** untuk pengembalian dana ke pelanggan — adalah wewenang **Finance Manager**; sebutkan baris mutasi dan alasannya.

Bila pada transaksi yang tercocok ada peringatan kuning di "Transaksi buku yang beredar", sampaikan kepada Finance Manager.
<!--/role-->
<!--role:FINANCE-->
### Salah kategori? Gunakan Koreksi (Finance Manager)

Bila entri dari mutasi sudah tercocok tetapi **kategorinya keliru**, jangan membalik entrinya langsung — pembalikan langsung atas entri yang tercocok **ditolak** (lihat “Item yang sudah cocok dengan bank tidak dibalik langsung” di bawah). Gunakan **Koreksi** pada baris mutasinya: dalam **satu transaksi** sistem (1) membalik entri aktif, (2) mencatat entri pengganti berkategori benar, dan (3) mencocokkan ulang baris ke seluruh riwayatnya. Riwayat, alasan, dan pelaku tercatat; selisih tetap 0. Bila satu langkah gagal, **semuanya dibatalkan**. Koreksi **dapat diulang** (mis. kategori yang dipilih ternyata masih keliru).

**Dua orang membuka tampilan yang sama?** Koreksi memeriksa bahwa entri yang Anda lihat masih entri aktif. Bila rekan Anda sudah mengoreksinya lebih dulu, Koreksi Anda **ditolak** dengan pesan *“Baris ini sudah berubah sejak Anda membukanya … Muat ulang halaman”* dan tidak ada yang berubah; muat ulang, lihat hasil Koreksi rekan, lalu putuskan lagi bila masih perlu. Dengan begitu satu keputusan tidak tertimpa keputusan lain secara diam-diam.

{{fig:rec-correct-dialog}}

**Tanggal koreksi.** Pembalik **dan** pengganti sama-sama bertanggal **hari koreksi** — bukan tanggal transaksi aslinya. Akibatnya:

- **Saldo kas pada setiap tanggal sebelum hari koreksi tidak berubah** (uang memang keluar pada tanggal aslinya), dan sejak hari koreksi saldo tetap benar.
- **Laporan periode lampau tidak ditulis ulang.** Perpindahan kategori tampak pada periode yang memuat hari koreksi; total beban tidak berubah, hanya kategorinya. Jadi laporan bulan yang sudah ditutup tetap sama.
- **Di Arus Kas (rincian per akun)** pasangan pembalik+pengganti **tidak** dihitung sebagai uang masuk/keluar tambahan: kolom “Entri masuk/keluar” tidak membengkak, dan keterangan di bawah tabel menyebut koreksi kategori. Buku Besar menandainya *“(koreksi kategori)”*, daftar Pengeluaran menampilkan lencana *Koreksi*.
- Buku yang sudah ditutup untuk **tanggal asli** tidak menghalangi Koreksi; yang diperiksa hanya apakah **hari koreksi** sudah ditutup (bila ya, semuanya dibatalkan tanpa jejak).

**Batasan yang diketahui (untuk UAT):**

- Koreksi hanya tersedia untuk rekening koran **DRAFT yang periodenya mencakup hari ini** (pembalik dan pengganti bertanggal hari ini harus berada pada periode yang sama). Untuk periode lain, tombol diganti keterangan *“Koreksi belum tersedia”*. **Jangan membalik entri itu secara manual** — catat sebagai temuan UAT untuk ditangani Finance Manager. Penanganan periode lampau dan rekening koran final (reklasifikasi non-kas) menyusul setelah UAT.
- **Uang benar-benar dikembalikan (refund)?** Jangan Koreksi. Pertahankan entri asli, catat refund sebagai **transaksi baru**, lalu cocokkan ke mutasi refund. Untuk **pengembalian dana kepada pelanggan atas pembayaran invoice**, gunakan **Refund** pada pembayarannya (Bab {{ref:6.7}}). Refund yang salah catat dibatalkan lewat **Batalkan refund** (setelah pencocokannya dilepas); refund khusus PPh (tanpa uang keluar) tidak muncul di rekonsiliasi.
- Koreksi hanya untuk baris yang seluruh pencocokannya adalah entri yang dibuat dari baris itu. Baris yang dicocokkan dengan pembayaran invoice tidak dapat dikoreksi di sini.

### Item yang sudah cocok dengan bank tidak dibalik langsung

Entri kas, **pembayaran invoice**, dan **transfer** yang sudah dicocokkan dengan mutasi bank mewakili pergerakan uang yang **nyata**. Membaliknya langsung membuat saldo buku menyimpang dari saldo bank — dan karena pembalik hanya tampil sebagai “transaksi beredar”, selisih rekonsiliasi tetap 0 sehingga kekeliruan itu tidak terlihat. Karena itu pembalikan langsung **ditolak**, baik pada rekening koran draft maupun final, dengan arahan sesuai tujuan:

| Tujuan Anda | Yang dilakukan |
|---|---|
| Salah kategori | **Koreksi** (rekening koran draft yang mencakup hari ini). Pada rekening koran final: belum tersedia — catat sebagai temuan |
| Uang benar-benar dikembalikan (refund) | **Pembayaran invoice:** tombol **Refund** pada pembayaran itu di halaman invoice (Bab {{ref:6.7}}) — baris Refund-nya yang dicocokkan ke mutasi pengembalian, pembayaran asal dan pencocokan masuknya tetap menjadi riwayat. **Entri kas / transfer:** catat sebagai **transaksi baru** yang dicocokkan ke mutasi pengembalian; yang asli tetap menjadi riwayat |
| Salah cocok / salah catat | Draft: **Lepas** pencocokan, lalu balikkan. Final: Finance Manager **Buka kembali** rekonsiliasi terakhir (alasan wajib), Lepas, baru balikkan |

**Jaring pengaman data lama.** Bila ada pembalik atas transaksi yang sudah tercocok (mis. dicatat sebelum aturan ini), rekonsiliasi menampilkan **peringatan kuning** dan menandai pembalik itu di “Transaksi buku yang beredar” (*Pembalik atas transaksi yang sudah cocok dengan bank — periksa*). Peringatan **tidak menghalangi finalisasi** (bisa jadi memang refund), tetapi perlu diperiksa.

**Dua pengguna sekaligus.** Bila satu orang mencocokkan transaksi pada saat orang lain membaliknya, keduanya diproses **bergantian** (satu antrean per transaksi) dan hasilnya selalu urutan yang sah: bila pencocokan lebih dulu, pembalikan **ditolak** (transaksi tidak pernah dibalik setelah tercocok); bila pembalikan lebih dulu, pencocokan tetap sah (mutasi bank memang ada) dan pembaliknya yang belum tercocok ditandai peringatan kuning untuk diperiksa. Pencocokan otomatis **mengutamakan transaksi yang masih berlaku** (mis. transaksi pengganti); transaksi yang sudah dibalik hanya dipakai bila tidak ada kandidat berlaku untuk baris itu (uangnya memang bergerak di bank), dan pembaliknya yang belum tercocok ditandai peringatan.

**Refund pelanggan dari mutasi uang keluar.** Pada mutasi uang keluar yang belum cocok, dialog **Catat dari mutasi** menampilkan petunjuk: bila ini pengembalian dana ke pelanggan, jangan dicatat sebagai pengeluaran biasa — buka invoicenya, pilih **Refund**, lalu cocokkan baris ini ke refund tersebut (refund tampil sebagai transaksi buku bernilai negatif berlabel *“Refund pembayaran invoice …”*).
<!--/role-->

### Setoran gabungan

Satu mutasi masuk dapat dicocokkan dengan **beberapa pembayaran invoice** sekaligus, asalkan **totalnya persis sama** dengan sisa baris. Gunakan **Cocokkan**, centang pembayaran-pembayarannya. Total yang tidak sama ditolak (tidak ada pencocokan sebagian); bila mutasinya sama sekali belum ada di buku, gunakan **Catat dari mutasi** sebagai **satu** entri.

<!--role:STAFF-->
## 10.5 Finalisasi (oleh Finance Manager)

Setelah **Selisih = 0** dan tidak ada pengajuan yang menunggu, siapkan draft sampai siap dan beri tahu Finance Manager. **Finalisasi** (membekukan rekening koran) dan **Buka kembali** (alasan wajib; hanya rekening koran terakhir) adalah wewenang Finance Manager. Rekening koran yang sudah final tampil hanya-baca bagi Anda.
<!--/role-->
<!--role:FINANCE-->
## 10.5 Finalisasi (Finance Manager)

Setelah selisih 0, tombol **Finalisasi** aktif.

{{fig:rec-ready}}

{{fig:rec-finalize-dialog}}

{{fig:rec-final}}

### Membuka kembali

Hanya rekening koran **terakhir** yang final pada akun tersebut. Alasan wajib dan tercatat di audit.

{{fig:rec-reopen-dialog}}

{{fig:rec-list-after}}
<!--/role-->

## 10.6 Mengarsipkan draft (salah impor)

Draft yang sudah memiliki entri kas terikat **tidak dapat dihapus** — menghapusnya akan memutus jejak entri itu dari mutasinya dan memancing pencatatan ulang (biaya ganda). Gantinya: **Arsipkan draft** (alasan wajib).

- Syarat: tidak ada pengajuan yang masih **menunggu** persetujuan (selesaikan dulu).
- Yang terjadi: rekening koran berstatus **Diarsipkan** (hanya-baca, riwayat tetap ada), semua pencocokannya **dilepas**, dan **entri kas tidak disentuh** (tidak dibalik). Entri itu kembali tampil sebagai transaksi buku yang belum dicocokkan.
- **Impor ulang** periode yang sama sekarang diperbolehkan. Pada rekening koran baru, jalankan **Pencocokan otomatis**: entri lama dicocokkan ke baris yang sama; mencatat ulang akan ditahan peringatan transaksi serupa.
<!--role:STAFF-->
- Rekening koran yang **sudah final** tidak diarsipkan; minta Finance Manager **membuka kembali** (alasan wajib).
<!--/role-->
<!--role:FINANCE-->
- Rekening koran yang **sudah final** tidak diarsipkan; gunakan **Buka kembali** (alasan wajib).
<!--/role-->

{{fig:rec-archive-dialog}}

## Tips & Kesalahan Umum

- Selisih tidak nol? Periksa: pembayaran/pengeluaran belum dicatat di buku, nominal salah, atau pencocokan keliru.
- “Transaksi buku yang beredar” normal untuk setoran atau cek dalam perjalanan; ia akan cocok di periode berikutnya.
- Salah impor? Bila belum ada entri yang terikat ke barisnya, **Hapus draft** lalu impor ulang. Bila sudah ada, **Hapus draft** diganti **Arsipkan draft** (lihat bagian {{ref:10.6}}).
- Impor per bulan secara rutin; jangan menumpuk berbulan-bulan.
