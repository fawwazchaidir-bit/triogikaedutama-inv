<!--roles:STAFF,FINANCE-->
# Bab 25 — Nota Kredit

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ buat draft, ubah, ajukan, tarik kembali, dan hapus draft **milik sendiri**, lihat daftar & PDF · Menerbitkan, mengembalikan, dan membatalkan: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ semua fitur Staf (untuk nota kredit siapa pun) + **terbitkan**, **kembalikan**, **batalkan** nota kredit terbit · Refund (yang membuat nota kredit otomatis) juga wewenang Anda
<!--/role-->

Nota kredit adalah dokumen resmi yang **mengurangi tagihan** sebuah invoice yang sudah terbit. Nota kredit termasuk fitur **buku akrual**, jadi tanggalnya harus **mulai 1 Januari 2027**. Invoice bertanggal 2026 yang masih terbit tetap dapat diberi nota kredit, asalkan tanggal nota kreditnya 1 Januari 2027 atau sesudahnya.

Bila kartu **Nota kredit** menampilkan pesan *"Buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi)…"*, nota kredit belum dapat dibuat. Sampaikan ke Administrator.

## 25.1 Kapan memakai nota kredit, kapan refund

| Keadaan | Yang dipakai | Siapa |
|---|---|---|
| Tagihan dikurangi dan **tidak ada uang yang keluar**. Contoh: potongan harga karena 2 peserta batal hadir, sementara pelanggan belum membayar bagian itu | **Nota kredit** (dibuat manual dari halaman invoice) | Staf Administrasi Keuangan atau Finance Manager membuat, Finance Manager menerbitkan |
| Uang yang **sudah dibayar** pelanggan **dikembalikan** lewat bank atau kas | **Refund** pada pembayaran asalnya. Nota kredit **dibuat otomatis** | Finance Manager |

Aturan mudahnya: **uang keluar = refund**, **tagihan dikurangi tanpa uang keluar = nota kredit**. Jangan membuat nota kredit manual untuk uang yang sudah ditransfer balik ke pelanggan, karena refund sudah membuatkan nota kreditnya.

Nota kredit **tidak mengubah** pembayaran yang sudah tercatat, angka *Sisa tagihan*, maupun status pembayaran invoice. Yang berubah adalah angka baru **Sisa setelah nota kredit**, yaitu jumlah yang masih perlu dibayar pelanggan (lihat {{ref:25.8}}).

## 25.2 Alur hidup nota kredit

| Status | Artinya | Yang dapat dilakukan |
|---|---|---|
| **Draft** | Belum bernomor. PPN yang tampil masih **pratinjau** | **Ubah**, **Ajukan**, **Hapus**. Finance Manager juga dapat langsung **Terbitkan** |
| **Menunggu persetujuan** | Sudah diajukan, menunggu Finance Manager. Isinya terkunci | Pembuat: **Tarik kembali** (menjadi Draft lagi). Finance Manager: **Terbitkan** atau **Kembalikan** (menjadi Draft lagi, dengan catatan) |
| **Terbit** | Bernomor resmi (contoh: NK/2027/0001). Tagihan invoice sudah berkurang | Tidak dapat diubah. Nota kredit manual hanya dapat **dibatalkan** oleh Finance Manager |
| **Dibatalkan** | Dibatalkan beserta alasan. Catatannya tetap tersimpan dan nomornya tidak dipakai ulang | Tidak ada |

Urutan biasanya: **Draft → Menunggu persetujuan → Terbit**. Draft yang tidak jadi dipakai cukup dihapus.

Di daftar dan kartu nota kredit, tiap baris diberi tanda sumbernya: **Manual** (dibuat dari halaman invoice) atau **Dari refund** (dibuat otomatis oleh refund).

## 25.3 Membuat dan mengajukan nota kredit

1. Buka invoice yang berstatus **Diterbitkan** (lihat Bab {{ref:5}}). Gulir ke kartu **Nota kredit**.
2. Klik **Buat nota kredit**. Tombol ini hanya muncul bila invoice masih punya sisa tagihan setelah nota kredit.
3. Isi formulir:
   - **Tanggal nota kredit**: tanggal pengurangan tagihan disepakati.
   - **Nilai nota kredit (termasuk PPN)**: nilai potongan **sudah termasuk PPN**. Batas maksimalnya tertulis di bawah kolom.
   - **Alasan**: wajib, minimal 5 karakter. Contoh: *"Potongan harga karena 2 peserta batal hadir"*.
4. Klik **Simpan draft**. Nota kredit tersimpan sebagai **Draft** tanpa nomor.
5. Pada baris draft, klik **Ajukan** lalu konfirmasi dengan **Ajukan**. Status berubah menjadi **Menunggu persetujuan** dan isinya dikunci.

Selama masih **Draft**, Anda dapat:

- **Ubah**: mengganti tanggal, nilai, atau alasan, lalu **Simpan draft** lagi;
- **Hapus**: draft yang dihapus tidak meninggalkan nomor.

Selama **Menunggu persetujuan**, klik **Tarik kembali** bila ada yang perlu diperbaiki. Nota kredit kembali menjadi draft dan dapat diubah lagi.

<!--role:STAFF-->
Anda hanya dapat mengubah, mengajukan, menarik kembali, dan menghapus nota kredit **yang Anda buat sendiri**. Untuk nota kredit buatan orang lain, tombol **Ubah**, **Ajukan**, **Hapus**, dan **Tarik kembali** tidak ditampilkan.
<!--/role-->
<!--role:FINANCE-->
Sebagai Finance Manager, Anda dapat mengubah, mengajukan, menarik kembali, dan menghapus draft nota kredit milik siapa pun.
<!--/role-->

## 25.4 Batas nilai, tanggal, dan PPN

**Batas nilai.** Nilai nota kredit tidak boleh melebihi **sisa tagihan setelah nota kredit**, yaitu:

> total invoice − pembayaran yang tercatat (setelah dikurangi refund) − nota kredit lain yang sudah terbit

Contoh: invoice Rp11.100.000, sudah dibayar Rp5.550.000, dan belum ada nota kredit. Nota kredit paling besar Rp5.550.000. Bila sisanya sudah 0, tombol **Buat nota kredit** tidak muncul. Sebagai gantinya tampil keterangan bahwa pengembalian uang yang sudah dibayar dilakukan lewat **Refund**.

Batas ini diperiksa **setiap kali**: saat draft disimpan, saat diajukan, dan sekali lagi saat diterbitkan. Bila di antara waktu-waktu itu masuk pembayaran baru, penerbitan bisa ditolak karena nilainya sudah melebihi batas. Nilainya perlu diperkecil lebih dulu: nota kredit dikembalikan atau ditarik kembali menjadi draft, lalu diubah.

**Aturan tanggal.** Tanggal nota kredit:

- tidak boleh sebelum **1 Januari 2027** (tanggal mulai buku akrual);
- tidak boleh sebelum **tanggal invoice**;
- tidak boleh **di masa depan**.

Saat **diterbitkan**, bulan tanggal nota kredit juga **tidak boleh sudah ditutup buku**. Bila sudah ditutup, penerbitan ditolak. Nota kredit perlu dikembalikan menjadi draft untuk diganti tanggalnya, atau Finance Manager membuka kembali periodenya (Bab {{ref:14}}).

**PPN dihitung otomatis.** Anda cukup mengisi nilai termasuk PPN. Sistem menghitung porsi PPN secara proporsional terhadap PPN invoice, sama seperti saat pembayaran dicatat. Selama masih draft atau menunggu persetujuan, angka PPN di kartu **Nota kredit** bertanda **pratinjau**. Angka ini **dihitung ulang** saat nota kredit diterbitkan. Invoice tanpa PPN menghasilkan nota kredit tanpa PPN.

**Pesan galat yang sering muncul**

| Pesan (ringkas) | Artinya / langkah |
|---|---|
| "Nota kredit melebihi sisa tagihan setelah nota kredit (Rp…)" | Kecilkan nilainya sampai batas yang disebut. |
| "… tidak memiliki sisa tagihan setelah nota kredit …" | Tagihan sudah habis. Uang yang sudah dibayar dikembalikan lewat **Refund** oleh Finance Manager. |
| "Tanggal nota kredit tidak boleh di masa depan" / "… sebelum buku akrual dimulai" / "… sebelum tanggal invoice" | Perbaiki tanggalnya. |
| "Buku sudah ditutup sampai …: nota kredit bertanggal … tidak dapat diterbitkan" | Bulan itu sudah ditutup buku. Ganti tanggalnya, atau Finance Manager membuka kembali periodenya. |
| "Alasan nota kredit wajib diisi (minimal 5 karakter)" | Lengkapi alasannya. |
| "Nota kredit ini sudah diubah oleh pengguna lain. Muat ulang halaman." | Ada orang lain yang mengubahnya lebih dulu. Muat ulang halaman, lalu periksa isinya. |

<!--role:STAFF-->
## 25.5 Setelah diajukan: diterbitkan atau dikembalikan

Finance Manager memutuskan ajuan Anda dengan salah satu dari dua cara:

- **Terbitkan**: nota kredit mendapat nomor dan statusnya menjadi **Terbit**. Tagihan invoice langsung berkurang.
- **Kembalikan**: nota kredit kembali menjadi **Draft**. Catatan Finance Manager tampil di bawah alasan, dengan tulisan *"Dikembalikan [nama]: [catatan]"*. Perbaiki isinya dengan **Ubah**, lalu **Ajukan** lagi. Bila nota kredit tidak jadi dipakai, **Hapus** draftnya.

Hasil keputusan dapat Anda lihat di kartu **Nota kredit** pada invoice, atau di daftar nota kredit ({{ref:25.10}}).

Nota kredit yang **sudah terbit tidak dapat Anda ubah atau batalkan**. Bila ternyata keliru, laporkan ke Finance Manager.

Ajuan yang masih **menunggu persetujuan** dengan tanggal di suatu bulan akan **menghalangi tutup buku** bulan itu setelah saldo awal akrual dikunci ({{ref:28.9}}). Ajukan nota kredit sedini mungkin, dan jangan biarkan ajuan menggantung menjelang akhir bulan.
<!--/role-->
<!--role:FINANCE-->
## 25.5 Menyetujui: Terbitkan atau Kembalikan (Finance Manager)

1. Buka ajuan dari lonceng (**nota kredit menunggu persetujuan**) atau dari daftar **Nota kredit** dengan saringan *Menunggu persetujuan*. Lalu klik nomor invoicenya.
2. Pada kartu **Nota kredit**, periksa tanggal, nilai, PPN (pratinjau), dan alasan. Bila perlu, buka **PDF** draftnya.
3. Pilih salah satu:
   - **Terbitkan** → konfirmasi. Sistem lalu memeriksa ulang batas nilai dan tanggal, menghitung ulang PPN, dan memberikan nomor nota kredit. Muncul pesan *"Nota kredit NK/… diterbitkan."*
   - **Kembalikan** → isi **Catatan untuk pembuat** (wajib, minimal 5 karakter) → konfirmasi. Nota kredit kembali menjadi draft beserta catatan Anda.

Bila nota kredit sempat diubah setelah Anda membuka halaman, penerbitan ditolak dengan pesan *"Nota kredit ini sudah diubah sejak Anda membukanya…"*. Muat ulang halaman dan periksa nilainya sekali lagi. Ini mencegah Anda menerbitkan isi yang belum Anda tinjau. Klik ganda atau dua penyetuju yang menekan **Terbitkan** bersamaan tidak membuat nomor ganda.

Nota kredit **tidak mensyaratkan** pembuat dan penyetuju berbeda orang. Anda boleh menerbitkan nota kredit yang Anda buat sendiri, baik langsung dari Draft maupun setelah diajukan.

Ajuan yang masih **Menunggu persetujuan** dengan tanggal ≤ akhir bulan menjadi butir **WAJIB** saat tutup buku (setelah saldo awal akrual dikunci): *"Tidak ada tagihan pemasok menunggu / nota kredit diajukan bertanggal ≤ akhir bulan"* ({{ref:28.9}}). Putuskan semua ajuan sebelum menutup bulan.

**Apa yang terjadi di pembukuan saat nota kredit terbit (buku akrual)**

| Akun | Pengaruh |
|---|---|
| 1-1300 Piutang Usaha | berkurang sebesar nilai nota kredit |
| 2-1210 Utang PPN | berkurang sebesar PPN nota kredit |
| 2-1300 Pendapatan Diterima di Muka | berkurang lebih dulu, sebesar bagian pendapatan program yang belum diakui |
| 4-1900 Pengurang Pendapatan | menampung sisanya, yaitu bagian pendapatan yang sudah diakui |

Nota kredit manual **tidak mengubah buku kas**, karena tidak ada uang yang bergerak.

Bila pelanggan mendapat nota kredit lalu melunasi sisanya dengan transfer, Utang PPN buku akrual dan buku kas dapat berbeda paling banyak **Rp1 per invoice** karena pembulatan. Selisih ini wajar dan diberi label tersendiri di laporan **Rekonsiliasi Laba Kas ↔ Akrual** (keputusan #91).

## 25.6 Membatalkan nota kredit terbit (Finance Manager)

Pakai pembatalan bila nota kredit manual yang sudah terbit ternyata **keliru**. Contohnya nilai salah, invoice salah, atau potongan tidak jadi diberikan.

1. Buka invoice → kartu **Nota kredit** → **Batalkan** pada baris nota kredit itu.
2. Isi **Alasan pembatalan** (wajib, minimal 5 karakter).
3. Klik **Batalkan nota kredit**.

Akibatnya:

- status menjadi **Dibatalkan**. Nota kredit aslinya **tetap tercatat**, nomornya tidak dipakai ulang, dan alasan pembatalan tampil di barisnya;
- buku akrual membuat **jurnal balik bertanggal hari pembatalan**. Jurnal pada tanggal terbit aslinya tidak diubah. Bagian yang kembali menjadi pendapatan ditangguhkan akan diakui pada sisa hari program, atau langsung bila programnya sudah selesai;
- **sisa tagihan setelah nota kredit naik kembali**, sehingga pelanggan dapat membayar lagi.

Batasan:

- Hanya nota kredit **Terbit** yang dapat dibatalkan. Draft cukup dihapus.
- Pembatalan bertanggal **hari ini**. Bila bulan berjalan sudah ditutup buku, pembatalan ditolak.
- Bila **invoice-nya sudah dibatalkan**, nota kreditnya tidak dapat dibatalkan.
- Nota kredit **Dari refund** tidak punya tombol **Batalkan** (lihat {{ref:25.7}}).

**SOP K-11: pelanggan mentransfer melebihi sisa setelah nota kredit.** Sistem menolak pembayaran yang melebihi sisa tagihan setelah nota kredit (lihat juga {{ref:6.3}}). Bila uangnya memang sudah masuk:

- **nota kredit keliru** → batalkan nota kreditnya, lalu catat pembayarannya;
- **nota kredit benar** → kelebihan transfer dikembalikan ke pelanggan (pencatatannya dikonfirmasi akuntan).
<!--/role-->

## 25.7 Nota kredit otomatis dari refund

Mulai 1 Januari 2027, setiap **refund** pembayaran invoice otomatis membuat nota kredit berstatus **Terbit** pada saat yang sama. Tanggal, PPN, dan alasannya diambil dari refund tersebut. Nilainya sama dengan uang yang dikembalikan ditambah PPh dipotong yang ikut dibatalkan. Di daftar, nota kredit ini bertanda **Dari refund**. Angka kas refund tidak berubah karena nota kredit ini.

Refund **tidak** membuat nota kredit bila tanggal refund sebelum 1 Januari 2027, atau sebelum tanggal invoice (pengembalian uang muka).

**Nota kredit dari refund tidak dapat dibatalkan langsung.** Nota kredit ini hanya ikut batal bila refund-nya dibatalkan karena **salah catat**.

<!--role:STAFF-->
Refund dan pembatalan refund dikerjakan oleh Finance Manager. Bila uang yang sudah dibayar perlu dikembalikan ke pelanggan, sampaikan ke Finance Manager. Jangan membuat nota kredit manual untuk itu.
<!--/role-->
<!--role:FINANCE-->
- Saat refund berhasil, muncul pesan *"Refund dicatat. Nota kredit NK/… terbit otomatis."* Cara mencatat refund: {{ref:6.7}}.
- Untuk refund yang salah catat, klik **Batalkan refund** pada baris refund. Pesan *"Refund dibatalkan (dibalikkan). Nota kredit NK/… ikut dibatalkan."* menandakan nota kreditnya ikut batal.
- Pembatalan refund **ditolak** bila pembayaran yang kembali dihitung ditambah nota kredit lain akan melebihi total invoice. Pesannya menyebut nota kredit yang menghalangi. Batalkan dulu nota kredit manual yang berlebih, lalu ulangi pembatalan refund.
<!--/role-->

## 25.8 Angka "setelah nota kredit" di layar

Begitu sebuah invoice punya nota kredit **terbit**, angka tambahan berikut muncul. Angka lama tidak diubah.

| Tempat | Yang tampil |
|---|---|
| Detail invoice, kotak ringkasan | **Sisa tagihan** (angka lama), **Nota kredit** (−Rp…), dan **Sisa setelah nota kredit** (dicetak tebal) |
| Daftar invoice dan halaman detail pelanggan | Di bawah sisa tagihan: *"setelah nota kredit Rp…"* |
| Status pembayaran | Lencana **Selesai (nota kredit)** bila sisa setelah nota kredit = 0. Artinya invoice tidak lagi ditagih walau uang yang masuk tidak sebesar total. Ini **bukan** "Lunas" |
| Daftar jatuh tempo, lonceng, ringkasan jatuh tempo | Invoice **Selesai (nota kredit)** tidak ikut dihitung. Invoice yang masih jatuh tempo menampilkan sisa *setelah nota kredit* |
| **Catat pembayaran** | Isian awal dan batas pembayaran = **sisa tagihan setelah nota kredit** |
| Laporan **Daftar Invoice**, **Daftar Piutang**, dan **Invoice Jatuh Tempo** (Bab {{ref:11}}) | Kolom tambahan **Nota Kredit** dan **Sisa setelah Nota Kredit** di **akhir** baris. Kolom lama tetap ada di posisi semula |

<!--role:FINANCE-->
Di **Dashboard** (Bab {{ref:2}}):

- tile **Piutang Belum Dibayar** menampilkan baris tambahan *"Setelah nota kredit Rp…"* bila angkanya berbeda;
- tile **Pendapatan Diakui (Akrual)** sudah **dikurangi** nota kredit dan pembatalan (akun 4-1900), sama dengan Laba Rugi basis akrual.
<!--/role-->

## 25.9 PDF nota kredit

Klik tautan **PDF** pada baris nota kredit di kartu **Nota kredit**. PDF dibuka di tab baru.

- Isinya: kop dan identitas perusahaan (sama dengan invoice), nomor nota kredit, rujukan nomor invoice, nilai, PPN, alasan, dan terbilang.
- **Draft** dan **Menunggu persetujuan**: berwatermark **DRAFT**, tanpa nomor, cap, dan tanda tangan. Jangan dikirim ke pelanggan.
- **Terbit**: lengkap dengan nomor, cap, dan tanda tangan. Inilah yang dikirim ke pelanggan.
- **Dibatalkan**: berwatermark **DIBATALKAN**.

## 25.10 Daftar nota kredit

Buka **Invoice** → tombol **Nota kredit** di bagian atas halaman. Daftar ini memuat semua nota kredit, baik manual maupun dari refund. Kolomnya: Nomor (beserta status), Tanggal (beserta tanggal batal bila ada), Invoice, Pelanggan, Sumber / alasan, Nilai, PPN, dan Dibuat oleh.

Saringan yang tersedia: **Nomor / invoice / pelanggan**, **Status**, **Dari tanggal**, dan **Sampai tanggal**. Klik nomor invoice untuk membuka invoicenya. Semua tindakan (ubah, ajukan, terbitkan, batalkan) dan tautan PDF ada di kartu **Nota kredit** pada halaman invoice itu.

<!--role:FINANCE-->
## 25.11 Lonceng dan notifikasi desktop

- **Lonceng**: butir **"nota kredit menunggu persetujuan"** membuka daftar nota kredit yang sudah tersaring *Menunggu persetujuan*. Hitungannya **termasuk ajuan Anda sendiri** (keputusan #87), karena nota kredit tidak mensyaratkan pembuat dan penyetuju berbeda orang, dan ajuan yang tertunda menghalangi tutup buku.
- **Notifikasi desktop** (pop-up, bila diaktifkan, lihat {{ref:1.5}}): jenis **"Nota kredit menunggu persetujuan"** dikirim ke Finance Manager dan Administrator saat ada ajuan, **kecuali** kepada orang yang mengajukannya. Isinya nomor invoice dan nama pengaju, tanpa nominal. Klik pop-up untuk membuka daftar ajuan. Jenis ini dapat dimatikan di bagian **Jenis notifikasi**.

Pop-up hanya pengingat. Antrean yang pasti tetap ada di lonceng.
<!--/role-->
<!--role:STAFF-->
## 25.11 Lonceng dan notifikasi desktop

Saat Anda mengajukan nota kredit, Finance Manager diberi tahu lewat lonceng dan notifikasi desktop (bila diaktifkan). Anda sendiri tidak mendapat lonceng atau pop-up untuk nota kredit. Pantau hasilnya di kartu **Nota kredit** pada invoice atau di daftar nota kredit ({{ref:25.10}}).
<!--/role-->

## 25.12 Klik ganda dan kirim ulang aman (ID permintaan)

Setiap kali formulir **Buat nota kredit** dibuka, layar menyiapkan **ID permintaan** secara otomatis. ID ini membuat penyimpanan aman diulang:

- **Klik ganda** pada **Simpan draft**, atau mengulang simpan setelah koneksi terputus, **tidak membuat draft ganda**. Sistem mengembalikan draft yang sama.
- Bila draft itu **sudah dihapus**, pengiriman ulang dengan ID yang sama **ditolak** dengan pesan *"Draft nota kredit ini sudah dihapus. Buat nota kredit baru bila masih diperlukan."* Sistem tidak diam-diam membuat draft baru. Bila memang masih perlu, tutup formulir lalu klik **Buat nota kredit** lagi.
- Pesan *"ID permintaan ini sudah dipakai untuk nota kredit lain…"* berarti pengiriman ulang isinya berbeda dari yang pertama. Muat ulang halaman, lalu periksa daftar nota kredit sebelum mencoba lagi, supaya tidak tercatat dua kali.

Sistem lain yang membuat nota kredit lewat integrasi **wajib** mengirim ID permintaan. Pengaturan integrasi adalah urusan Administrator.

## Tips & Kesalahan Umum

- **Uang sudah ditransfer balik ke pelanggan?** Itu refund, bukan nota kredit manual. Refund membuat nota kreditnya sendiri.
- **Isi nilai termasuk PPN.** Jangan menghitung PPN sendiri; sistem yang menghitungnya.
- **Nota kredit tidak mengubah "Sisa tagihan" lama.** Yang perlu ditagih ke pelanggan adalah **Sisa setelah nota kredit**.
- **Kirim ke pelanggan hanya PDF yang sudah terbit.** PDF draft berwatermark DRAFT dan tidak bernomor.
- **Jangan biarkan ajuan menggantung di akhir bulan.** Nota kredit yang masih menunggu persetujuan menghalangi tutup buku.
<!--role:STAFF-->
- **Nota kredit terbit keliru?** Jangan membuat nota kredit "penyeimbang". Laporkan ke Finance Manager untuk dibatalkan.
<!--/role-->
<!--role:FINANCE-->
- **Nota kredit terbit keliru?** **Batalkan** dengan alasan yang jelas, lalu buat yang benar. Jangan menambah nota kredit "penyeimbang".
- **Nota kredit dari refund keliru?** Batalkan refund-nya (hanya bila salah catat). Nota kreditnya ikut batal.
<!--/role-->
