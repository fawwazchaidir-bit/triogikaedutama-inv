<!--roles:STAFF,FINANCE,ADMIN-->
# Bab 23 — Buku Akrual & Cara Membaca Dua Laporan

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ **lihat & ekspor** laporan basis akrual dan basis kas, ✔ baca halaman **Jurnal** pada kedua buku · Dashboard dan tindak lanjut "Data perlu ditinjau": **Finance Manager / Administrator**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ lihat & ekspor kedua basis, ✔ Dashboard (ringkasan buku akrual), ✔ menindaklanjuti temuan bersama Administrator (Staf Administrasi Keuangan: hanya lihat & ekspor)
<!--/role-->
<!--role:ADMIN-->
> **Peran:** Administrator ✔ lihat & ekspor kedua basis, ✔ Dashboard (ringkasan buku akrual), ✔ memeriksa data di server bila muncul "Data perlu ditinjau"
<!--/role-->

Mulai **1 Januari 2027** perusahaan memakai dua buku sekaligus. Keduanya dihitung dari **data yang sama** (invoice, pembayaran, nota kredit, pengeluaran, tagihan pemasok, kas & bank, jurnal); yang berbeda hanya **kapan** pendapatan dan beban diakui.

| | **Buku akrual** | **Buku kas** |
|---|---|---|
| Sifat | **Laporan resmi** (SAK EMKM) — untuk bank, mitra, dan tender | **Laporan manajemen internal** |
| Label di layar | "Laporan Keuangan — Basis Akrual (SAK EMKM). Belum dilengkapi Catatan atas Laporan Keuangan." | "Laporan Manajemen — Basis Kas (internal)." |
| Pendapatan diakui | Saat **program dilaksanakan**: dibagi rata per hari kalender selama periode pelaksanaan pada baris invoice, dibukukan tiap akhir bulan / akhir program. Baris yang bukan program diakui saat invoice terbit | Saat **uang diterima** |
| PPN keluaran | Saat **invoice terbit** | Saat uang diterima |
| Beban | Tagihan pemasok: pada tanggal tagihan (setelah disetujui). Beban dibayar di muka: bertahap per bulan selama masa manfaatnya. Pengeluaran lain: saat dibayar | Saat dibayar |
| Tersedia untuk tanggal | **Mulai 1 Januari 2027** | Semua tanggal |

Buku akrual **tidak diisi terpisah**: Anda tidak perlu mencatat apa pun dua kali. Pekerjaan harian tetap sama; buku akrual memakai beberapa isian tambahan (periode pelaksanaan program pada invoice, nota kredit, tagihan pemasok, dan jadwal manfaat pada pengeluaran).

## 23.1 Memilih basis: Akrual (resmi) atau Kas (internal)

Di halaman **Laporan Keuangan** ada pengalih **Basis** dengan dua tombol: **Akrual (resmi)** dan **Kas (internal)**. Di halaman **Jurnal** pengalih yang sama berlabel **Buku**. Pengalih ini hanya tampil setelah buku akrual diaktifkan.

1. Buka **Laporan Keuangan** (atau **Jurnal**).
2. Saat halaman dibuka, bila tanggal akhirnya (bawaan: hari ini) **pada/sesudah 1 Januari 2027**, sistem otomatis membuka **Akrual (resmi)**. Untuk tanggal sebelumnya, bawaannya **Kas (internal)**.
3. Untuk membandingkan, klik **Kas (internal)** — jenis laporan dan tanggal tetap sama (kecuali tab yang hanya ada di buku akrual: tampilan pindah ke **Laba Rugi**). Basis yang Anda pilih tetap terbawa saat Anda mengganti tab atau tanggal.
4. Tombol **CSV**, **Excel**, dan **PDF** mengekspor basis yang sedang Anda lihat; label basis ikut tercetak di berkas.

Hal yang perlu diingat:

- **Arus Kas** selalu disusun dari buku kas. Pada basis akrual tampil keterangan *"Laporan arus kas selalu disusun dari buku kas (basis tidak berlaku)."*
- Buku akrual **tidak punya angka sebelum 1 Januari 2027**. Bila **Dari tanggal** Anda isi lebih awal, laporan dimulai dari 1 Januari 2027 dan keterangannya memuat *"Buku akrual dimulai 1 Januari 2027; angka sebelum tanggal itu tidak tersedia."* Bila tanggal akhirnya pun sebelum 1 Januari 2027, laporan akrual tidak dapat dibuat — pilih **Kas (internal)**.
- Di halaman **Jurnal** buku akrual: jurnal bertanggal **sebelum 1 Januari 2027** (jurnal manual, jurnal saldo awal, transaksi kas) hanya ada di buku **Kas (internal)**. Halaman menampilkan pemberitahuan beserta tautan ke sana.
- Jurnal buku akrual **diturunkan otomatis** dari transaksi sumbernya (saldo awal akrual, invoice terbit, pengakuan pendapatan, nota kredit, pembatalan invoice, tagihan pemasok, amortisasi beban dibayar di muka, pembayaran, dan seluruh jurnal kas lain). Jurnal ini **tidak dapat diubah langsung**; perbaikan selalu dilakukan pada transaksi sumbernya.
<!--role:FINANCE,ADMIN-->
- Pengecualian: **jurnal penyesuaian akrual** (beban/pendapatan masih harus dibayar/diterima) dicatat oleh Finance Manager/Administrator di halaman **Jurnal Penyesuaian Akrual**; tautannya ada pada pemberitahuan di halaman Jurnal.
<!--/role-->

## 23.2 Laporan yang sama di kedua basis

Pada basis akrual, kelima laporan biasa tetap ada. Laba Rugi, Neraca, Neraca Saldo, dan Buku Besar judulnya bertanda "(Basis Akrual)"; Arus Kas tetap dari buku kas:

| Laporan | Yang berbeda pada basis akrual |
|---|---|
| **Laba Rugi** | Pendapatan = program yang sudah dilaksanakan pada periode itu (sudah dikurangi nota kredit/pembatalan), bukan uang yang masuk |
| **Neraca** | Dapat memuat akun yang tidak ada di buku kas, misalnya Piutang Usaha (1-1300), Pendapatan Diterima di Muka (2-1300), Uang Muka Pelanggan (2-1310), Utang Usaha (2-1100), dan Beban Dibayar di Muka (1-1500); di bawahnya ada bagian **Pemeriksaan silang buku akrual** (lihat {{ref:23.5}}) |
| **Neraca Saldo** | Saldo seluruh akun buku akrual; status **Seimbang ✓** di bawah tabel |
| **Buku Besar** | Mutasi satu akun (pilih di kotak **Akun**) di buku akrual dengan saldo berjalan |
| **Arus Kas** | Tidak berbeda — selalu dari buku kas |

**Pembanding** (periode sebelumnya / tahun lalu) tetap tersedia untuk Laba Rugi dan Neraca basis akrual. Bila periode pembandingnya sebelum 1 Januari 2027, kolom pembanding ditandai tidak tersedia.

## 23.3 Laporan khusus buku akrual

Lima tab tambahan **hanya tampil saat basis Akrual (resmi) dipilih**. Laporan "per tanggal" memakai kotak **Per tanggal**; Rekonsiliasi Laba memakai **Dari tanggal** – **Sampai tanggal**.

| Tab | Isi | Dicocokkan dengan akun |
|---|---|---|
| **Rekonsiliasi Laba Kas ↔ Akrual** | Menjelaskan mengapa laba akrual berbeda dari laba kas pada periode yang sama (lihat {{ref:23.4}}) | — |
| **Pendapatan Diterima di Muka** | Per baris invoice: periode program, nilai (DPP), yang sudah diakui, nota kredit/batal, **sisa ditangguhkan**, serta tanggal & nilai **pengakuan berikutnya** | 2-1300 |
| **Uang Muka Pelanggan** | Uang yang sudah diterima atas invoice yang **tanggalnya masih setelah** tanggal laporan. Saat invoice terbit, uang muka otomatis menjadi pelunasan piutang | 2-1310 |
| **Utang Usaha & Umur Utang** | Tagihan pemasok yang disetujui dan masih bersisa: total, dibayar, sisa utang, hari terlambat, dan kelompok umur (belum jatuh tempo, 1–30, 31–60, 61–90, > 90 hari) | 2-1100 |
| **Beban Dibayar di Muka** | Pembayaran untuk manfaat lebih dari satu bulan: periode manfaat, nominal dijadwalkan, sudah dibebankan, **sisa dibayar di muka**, amortisasi berikutnya | 1-1500 |

Bila ada baris invoice yang periode programnya belum diisi atau tidak valid, keterangan laporan memuat peringatan seperti *"Perhatian: N baris invoice belum berperiode program — sementara diakui penuh pada tanggal invoice."* Laporkan baris tersebut agar periodenya dilengkapi.

Catatan penting:

- Tagihan pemasok dicatat **bruto** (termasuk PPN masukan). Pembayaran yang entri kasnya masih **menunggu persetujuan** belum mengurangi utang.
- Jadwal beban dibayar di muka pada pengeluaran yang **masih menunggu persetujuan** belum dibukukan.
- Uang muka pelanggan termasuk PPh yang dipotong pelanggan.

## 23.4 Cara membaca Rekonsiliasi Laba Kas ↔ Akrual

Laporan ini menjawab pertanyaan: *"Laba bulan ini menurut laporan resmi berbeda dari laporan kas — dari mana selisihnya?"* Bacalah dari atas ke bawah:

1. **Laba (rugi) bersih menurut kedua buku** — baris *Laba (rugi) bersih — buku akrual* dan *Laba (rugi) bersih — buku kas*, lalu **Selisih laba akrual − laba kas**.
2. **Dijelaskan oleh mutasi akun akrual** — setiap baris menunjukkan bagian selisih yang berasal dari satu jenis pos, dengan kode akunnya di dalam kurung:

   | Baris | Artinya |
   |---|---|
   | Kenaikan (penurunan) piutang usaha | Pendapatan sudah diakui tetapi uangnya belum diterima (atau sebaliknya, piutang lama yang dilunasi) |
   | Penurunan (kenaikan) pendapatan diterima di muka | Invoice sudah terbit tetapi programnya belum/baru sebagian dilaksanakan |
   | Penurunan (kenaikan) uang muka pelanggan | Uang diterima sebelum tanggal invoice |
   | Kenaikan (penurunan) beban dibayar di muka | Beban dibayar sekarang, dibebankan bertahap |
   | Penurunan (kenaikan) utang usaha | Tagihan pemasok yang sudah dibebankan tetapi belum dibayar (atau sebaliknya) |
   | Kenaikan (penurunan) pendapatan masih harus diterima · Penurunan (kenaikan) beban masih harus dibayar | Jurnal penyesuaian akrual |
   | Selisih pengakuan PPN/PPh (saat faktur vs saat kas diterima) | PPN diakui saat invoice terbit di buku akrual, saat uang diterima di buku kas |
   | Koreksi saldo awal … / Koreksi periode lalu (pembalik jurnal sebelum tanggal mulai buku akrual) | Koreksi atas transaksi sebelum 1 Januari 2027 dicatat ke 3-2100 Saldo Laba, bukan laba tahun berjalan |

3. **Jumlah yang dijelaskan** — total baris-baris di atas; seharusnya sama dengan selisih laba di langkah 1.
4. Bagian **Rincian …** (bila ada) hanya **informasi** — memecah koreksi saldo awal dan selisih pengakuan pajak menurut sumbernya. Angkanya tidak dijumlah lagi.
5. Bagian **Akun neraca lain yang berbeda antara kedua buku (seharusnya tidak ada)** normalnya tidak muncul.
6. Baris terakhir **Selisih tidak terjelaskan (harus 0)** harus bertanda **✓ cocok**. Bila tertulis **TIDAK COCOK, hubungi Administrator**, jangan memakai laporan itu untuk pihak luar sebelum diperiksa.

Contoh sederhana (ilustrasi, invoice tanpa PPN): invoice Rp10.000.000 terbit pada Januari, program selesai dilaksanakan pada Januari, pelanggan belum membayar. Laba akrual Januari naik Rp10.000.000, laba kas tidak berubah. Selisih Rp10.000.000 itu muncul di baris *Kenaikan (penurunan) piutang usaha*. Bulan berikutnya, saat pelanggan membayar, laba kas naik dan baris piutang menunjukkan penurunan.

### Baris informasi selisih pembulatan PPN nota kredit

Bila pelanggan mendapat **nota kredit** lalu melunasi sisanya dengan transfer, PPN pada pembayaran terakhir di buku kas bisa kurang **paling banyak Rp1 per invoice** dibanding buku akrual. Akibatnya saldo **2-1210 Utang PPN** di kedua buku dapat berbeda Rp1. Ini **disengaja** (keputusan #91: buku kas tidak diubah).

Pada periode ketika invoice seperti itu lunas, Rekonsiliasi Laba menampilkan baris yang diawali **"Informasi: selisih pembulatan PPN nota kredit pada invoice yang lunas di periode ini"** beserta jumlah dan nomor invoicenya (paling banyak lima nomor ditampilkan, sisanya "…"). Baris ini hanya informasi dan **tidak perlu dikoreksi**.

## 23.5 Status "Seimbang" dan pemeriksaan silang

Setiap laporan akrual memeriksa dirinya sendiri. Yang harus Anda lihat:

| Laporan | Tanda normal | Tanda bermasalah |
|---|---|---|
| **Neraca Saldo** (kedua basis) | **Seimbang ✓** di bawah tabel (total debit = total kredit) | **TIDAK SEIMBANG — hubungi Administrator** |
| **Neraca** basis akrual — bagian *Pemeriksaan silang buku akrual* | Selisih kas, piutang, utang usaha, beban dibayar di muka, dan **PPN keluaran** masing-masing **(harus 0) ✓ cocok** | **(harus 0) — TIDAK COCOK, hubungi Administrator** |
| **Pendapatan Diterima di Muka**, **Uang Muka Pelanggan**, **Utang Usaha & Umur Utang**, **Beban Dibayar di Muka** — bagian *Pemeriksaan silang* di bawah tabel | **Selisih (harus 0) ✓ cocok** antara jumlah per baris dan saldo akunnya | **Selisih (harus 0) — TIDAK COCOK, hubungi Administrator** |
| **Rekonsiliasi Laba** | **Selisih tidak terjelaskan (harus 0) ✓ cocok**. Baris *Informasi: selisih pembulatan PPN nota kredit* (≤ Rp1 per invoice, keputusan #91) boleh muncul | **TIDAK COCOK, hubungi Administrator**; baris **Selisih PPN di luar pembulatan … — hubungi Administrator** (selisih PPN setelah nota kredit > Rp1 per invoice) |

Pemeriksaan silang pada Neraca akrual membandingkan: saldo kas & bank buku akrual vs buku kas, piutang usaha (1-1300) vs sub-buku invoice, utang usaha (2-1100) vs sub-buku tagihan pemasok, beban dibayar di muka (1-1500) vs jadwal prabayar, dan **PPN keluaran (2-1210) vs sub-buku PPN per sumber** (invoice terbit, nota kredit, pembatalan, saldo awal, setoran PPN). Baris PPN ini menangkap PPN yang terposting ke akun yang salah (mis. ke pendapatan). Kas di kedua buku **selalu sama** — buku akrual hanya menggeser waktu pengakuan, tidak mengubah uang.

## 23.6 Spanduk "Data perlu ditinjau"

Bila ada data sumber yang tidak dapat dibukukan apa adanya di buku akrual, laporan basis akrual menampilkan spanduk merah:

> *"Data perlu ditinjau: N masalah — … Angka laporan memakai perlakuan aman sementara; hubungi Administrator."*

Artinya:

- Laporan **tetap tampil**, tetapi angka yang terdampak memakai perlakuan sementara — **jangan kirim laporan itu ke pihak luar** sebelum masalahnya diselesaikan.
- Berkas ekspor (CSV/Excel/PDF) ikut diberi awalan **"PERHATIAN — Data perlu ditinjau: N masalah."** pada keterangan laporan.
- Buku akrual untuk bulan yang memuat masalah ini **tidak dapat ditutup** di halaman Tutup Buku sampai datanya diperbaiki.

<!--role:FINANCE,ADMIN-->
Peringatan yang sama juga dapat muncul di bagian *Ringkasan buku akrual* pada Dashboard.
<!--/role-->

<!--role:STAFF-->
**Yang Anda lakukan:** spanduk ini **bukan kesalahan Anda**. Catat nama laporan, tanggalnya, dan isi spanduk, lalu laporkan ke Finance Manager atau Administrator. Jangan mencatat ulang atau mengubah transaksi untuk "menghilangkan" spanduk.
<!--/role-->
<!--role:FINANCE-->
**Yang Anda lakukan:** hubungi Administrator dan teruskan isi spanduk. Jangan memaksa tutup buku. Setelah Administrator menemukan transaksi sumbernya, perbaiki datanya bersama-sama lewat aplikasi, lalu buka ulang laporan — spanduk hilang dengan sendirinya bila datanya sudah sah.
<!--/role-->
<!--role:ADMIN-->
**Yang Anda lakukan:** jalankan pemeriksaan data di server (`npm run db:reconcile`) dan lihat temuan pemeriksaan butir 12 (buku akrual berjalan). Temuan *"buku akrual berjalan: data tidak sah (…)"* menunjuk ID transaksi sumbernya. Teruskan ID itu kepada Finance Manager dan perbaiki datanya bersama lewat aplikasi. Baris yang diawali **⚠ PERINGATAN** tidak menggagalkan pemeriksaan, tetapi tetap ditinjau bersama Finance Manager.
<!--/role-->

<!--role:FINANCE,ADMIN-->
## 23.7 Ringkasan buku akrual di Dashboard

Setelah buku akrual aktif, Dashboard menampilkan bagian **Ringkasan buku akrual** tepat di bawah tile ringkasan keuangan yang lama (tile lama tidak berubah). Bagian ini dimuat sesaat setelah tile lama tampil.

| Tile | Isi | Klik membuka |
|---|---|---|
| **Pendapatan Diakui (Akrual)** | Pendapatan usaha buku akrual pada rentang dashboard (paling lambat sampai hari ini), **tanpa PPN** dan sudah dikurangi nota kredit/pembatalan — **sama dengan Laba Rugi basis akrual** | Laba Rugi basis akrual untuk rentang yang sama |
| **Pendapatan Diterima di Muka** | Sisa program yang belum terlaksana per tanggal akhir rentang (paling lambat hari ini) — **sama dengan saldo 2-1300 di Neraca** | Laporan Pendapatan Diterima di Muka |

Grafik tren mendapat **garis ketiga putus-putus "Pendapatan Diakui (akrual)"**: pendapatan yang diakui buku akrual per bulan. Bulan sebelum 1 Januari 2027 dan bulan yang belum berjalan tidak bergaris. Nilainya bisa negatif bila nota kredit/pembatalan lebih besar dari pengakuan bulan itu.

Pesan yang mungkin muncul sebagai pengganti tile:

| Pesan | Artinya |
|---|---|
| "Buku akrual dimulai … ; angka basis akrual sebelum tanggal itu tidak tersedia." | Rentang dashboard seluruhnya sebelum 1 Januari 2027 |
| "Belum ada data buku akrual untuk rentang ini." | Rentang yang dipilih belum berjalan |
| "Angka buku akrual tidak tersedia saat filter pelanggan atau nomor invoice aktif …" | Buku akrual disusun untuk seluruh perusahaan; hapus filter pelanggan/nomor invoice untuk melihatnya |
| "Ringkasan buku akrual tidak dapat dimuat: …" | Gangguan saat menghitung; bagian lain dashboard tetap benar. Laporkan bila berulang |
<!--/role-->

## Tips & Kesalahan Umum

- Untuk pihak luar (bank, mitra, tender), selalu kirim laporan **Akrual (resmi)**. Laporan **Kas (internal)** hanya untuk keperluan manajemen.
- Laba akrual dan laba kas **memang berbeda**; itu bukan kesalahan. Gunakan **Rekonsiliasi Laba Kas ↔ Akrual** untuk menjelaskannya — yang penting baris terakhir **✓ cocok**.
- Pendapatan akrual bergantung pada **periode pelaksanaan program** di baris invoice. Periode yang kosong atau keliru membuat pendapatan diakui di bulan yang salah.
- Tab laporan khusus akrual tidak terlihat? Pastikan tombol **Akrual (resmi)** yang aktif. Untuk tanggal sebelum 1 Januari 2027 laporan akrual memang tidak tersedia.
- Mencari jurnal tahun 2026 di halaman Jurnal? Klik **Kas (internal)**.
- Melihat **TIDAK SEIMBANG**, **TIDAK COCOK**, atau spanduk **Data perlu ditinjau**? Jangan diperbaiki sendiri dengan jurnal; hubungi Administrator.
