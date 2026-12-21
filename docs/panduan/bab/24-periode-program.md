<!--roles:STAFF,FINANCE-->
# Bab 24 — Periode Program & Jadwal Pengakuan Pendapatan

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ mengisi periode pelaksanaan di invoice, **Terapkan ke semua baris**, melihat kartu **Jadwal pengakuan pendapatan** · Mengubah jadwal invoice terbit, menandai produk "diakui saat terbit", dan lonceng "program berakhir": **Finance Manager** (dan Administrator)
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ semua fitur Staf + **Ubah jadwal** program pada invoice terbit, menandai produk "diakui saat terbit", menerima lonceng **"program berakhir"** (bersama Administrator)
<!--/role-->

Mulai **1 Januari 2027** perusahaan memakai **buku akrual** sebagai laporan resmi. Aturannya: pendapatan program pelatihan **diakui saat program dilaksanakan**, bukan saat invoice terbit dan bukan saat uang diterima. Karena itu setiap baris invoice perlu tahu **kapan programnya berlangsung**. Itulah **periode pelaksanaan**.

Secara singkat:

- Saat invoice terbit, nilai baris (sebelum PPN) dicatat dulu sebagai **Pendapatan Diterima di Muka (2-1300)**, artinya tagihan sudah ada tetapi programnya belum dijalankan. Pengecualiannya: bagian program yang sudah berjalan pada tanggal invoice, dan produk "diakui saat terbit" (lihat 24.3), langsung diakui saat terbit.
- Selama program berjalan, nilai itu dipindahkan sedikit demi sedikit menjadi pendapatan (**4-1100 Pendapatan Jasa Pelatihan & Sertifikasi**). Nilainya dihitung **per hari** selama periode dan **dibukukan setiap akhir bulan** (serta pada hari terakhir program).
- Buku kas tidak berubah sama sekali karena periode program hanya dipakai buku akrual. Periode juga **tidak tercetak** di PDF invoice.

## 24.1 Mengisi periode pelaksanaan di form invoice

Di form invoice (lihat {{ref:5.3}}), di bawah setiap baris rincian transaksi ada kotak **Periode pelaksanaan** dengan kolom **Mulai** dan **Selesai**.

| Tanggal invoice | Periode pelaksanaan |
|---|---|
| **1 Januari 2027 atau sesudahnya** | **Wajib** (bertanda `*`). Pendapatan diakui per hari selama periode ini. |
| Sebelum 1 Januari 2027 | **Opsional**. Isi bila programnya berlangsung mulai 1 Januari 2027. |
| Baris dengan produk bertanda **"diakui saat terbit"** | Boleh dikosongkan (lihat 24.3). |

Yang menentukan wajib atau tidaknya adalah **tanggal invoice**, bukan hari Anda membuatnya. Invoice bertanggal Januari 2027 yang dibuat pada Desember 2026 sudah wajib berperiode.

**Langkah:**

1. Isi baris rincian transaksi seperti biasa (produk, jumlah, harga, pajak).
2. Pada kotak **Periode pelaksanaan** baris itu, isi **Mulai** (hari pertama program) dan **Selesai** (hari terakhir program).
3. Periksa keterangan di sebelah kanan. Sistem menampilkan **jumlah hari** program (mis. *"90 hari"*) sebagai pengecekan cepat.
4. Ulangi untuk baris lain, atau pakai **Terapkan ke semua baris** (24.2).
5. Klik **Simpan draft**, atau **Simpan & ajukan verifikasi** seperti biasa.

**Aturan isian:**

- Isi **keduanya** (Mulai dan Selesai) atau kosongkan keduanya.
- **Selesai** tidak boleh sebelum **Mulai**. Untuk program satu hari, isi Mulai = Selesai.
- Rentang paling panjang **366 hari**.
- **Mulai boleh sebelum tanggal invoice**, misalnya bila invoice dibuat setelah pelatihan dimulai. Bagian program yang sudah lewat diakui sekaligus pada tanggal invoice (lihat contoh di 24.5). Bila programnya sudah selesai seluruhnya pada tanggal invoice, seluruh nilai baris diakui pada tanggal invoice.
- Saat **Simpan draft**, periode boleh belum diisi (asal tidak hanya terisi satu tanggal). Kelengkapannya diperiksa saat invoice **diajukan** dan saat **diterbitkan**.

**Pesan yang mungkin muncul:**

| Pesan | Artinya / langkah |
|---|---|
| "Isi tanggal mulai program (atau kosongkan keduanya)" / "Isi tanggal selesai program (atau kosongkan keduanya)" | Hanya satu tanggal yang terisi. Lengkapi pasangannya atau kosongkan keduanya. |
| "Tanggal selesai tidak boleh sebelum tanggal mulai" | Perbaiki tanggalnya. |
| "Rentang program maksimal 366 hari" | Periksa tahun pada tanggal Selesai. |
| "Periode pelaksanaan program wajib diisi" (di bawah kolom Mulai) | Invoice bertanggal 1 Januari 2027 atau sesudahnya dan baris itu belum berperiode. Isi, lalu ajukan lagi. |
| "Periksa periode pelaksanaan program pada rincian transaksi." | Ada baris yang periodenya bermasalah. Lihat pesan merah di bawah kolom Mulai/Selesai. |
| "Periode pelaksanaan program wajib diisi sebelum invoice diajukan (baris …)." | Muncul bila draft diajukan lewat **Ajukan untuk verifikasi…** sementara periodenya belum lengkap. Buka **Edit draft**, isi periodenya, lalu ajukan lagi. |

<!--role:FINANCE-->
Saat **verifikasi**, periode setiap baris tampil di kolom **Periode pelaksanaan** pada halaman invoice. Baris tanpa periode tertulis *"belum diisi"*, dan baris produk "diakui saat terbit" tertulis *"Diakui saat terbit"*. Bila Anda menerbitkan invoice yang diajukan sementara periodenya belum lengkap, sistem menolak dengan pesan *"Periode pelaksanaan program baris … belum lengkap/berlaku untuk invoice bertanggal mulai … Kembalikan ke staf untuk dilengkapi sebelum diterbitkan."* Klik **Kembalikan ke staff** agar staf melengkapinya.
<!--/role-->

## 24.2 Terapkan ke semua baris

Satu program sering ditagih dalam beberapa baris (biaya pelatihan, transport, administrasi). Supaya tidak mengetik tanggal berulang-ulang:

1. Isi **Mulai** dan **Selesai** pada satu baris.
2. Klik **Terapkan ke semua baris** di kotak periode baris itu. Tombol ini muncul bila invoice punya lebih dari satu baris dan **Mulai** atau **Selesai** baris itu sudah diisi. Pastikan keduanya terisi sebelum menekannya — isian periode di baris lain akan ditimpa.
3. Periode yang sama tersalin ke **semua** baris dan menimpa isian sebelumnya.

> Bila ada baris yang programnya berbeda, atau baris produk "diakui saat terbit" yang tidak perlu berperiode, perbaiki atau kosongkan baris itu **setelah** menekan tombol. Produk "diakui saat terbit" yang tetap diberi periode akan diakui sepanjang periode tersebut, bukan sekaligus.

## 24.3 Produk "diakui saat terbit"

Tidak semua penjualan adalah program pelatihan. Untuk barang/jasa yang **bukan program** (mis. penjualan modul atau buku), produknya dapat ditandai **"Bukan program — diakui saat invoice terbit"** pada isian **Pengakuan pendapatan (buku akrual)** di halaman Produk (lihat Bab {{ref:4}}). Produk seperti ini tampil dengan label **Diakui saat terbit**.

- Pada baris dengan produk tersebut, kotak periode menampilkan *"Produk ini diakui saat invoice terbit — periode boleh dikosongkan."* Bila periodenya dikosongkan, pendapatannya diakui penuh pada tanggal invoice.
- Bila tanda produk diubah kembali menjadi program sebelum invoice diajukan/diterbitkan, baris itu harus diberi periode (*"Produk ini tidak lagi bertanda "diakui saat terbit": isi periode pelaksanaan program"*).

<!--role:STAFF-->
Hanya **Finance Manager** atau **Administrator** yang dapat mengubah tanda ini. Isiannya tampil terkunci dengan keterangan *"Hanya Administrator atau Finance Manager yang dapat mengubah pengaturan ini."* Bila menurut Anda sebuah produk seharusnya "diakui saat terbit" (atau sebaliknya), sampaikan ke Finance Manager.
<!--/role-->
<!--role:FINANCE-->
Mengubah tanda ini adalah **keputusan pengakuan pendapatan**, bukan sekadar data produk. Gunakan hanya untuk barang/jasa yang benar-benar bukan program pelatihan.
<!--/role-->

## 24.4 Kartu "Jadwal pengakuan pendapatan" di halaman invoice

Setelah invoice **diterbitkan** (juga bila kemudian dibatalkan), halaman invoice menampilkan kartu **Jadwal pengakuan pendapatan**. Kartu ini hanya tampil bila buku akrual sudah diaktifkan (tanggal mulai buku akrual sudah diisi) dan tidak tercetak di invoice. Angkanya adalah posisi **per hari ini** ("Posisi per …").

| Kolom | Artinya |
|---|---|
| **Baris** | Nomor baris invoice |
| **Periode berlaku** | Periode program yang berlaku sekarang, atau *"Diakui saat terbit"*. Label **Diubah N×** berarti jadwalnya pernah diubah. |
| **Nilai (DPP)** | Nilai baris sebelum PPN (setelah diskon). Inilah yang diakui sebagai pendapatan. |
| **Sudah diakui** | Bagian yang sudah menjadi pendapatan sampai hari ini |
| **Sisa ditangguhkan** | Bagian yang belum diakui (masih di Pendapatan Diterima di Muka) |
| **Rincian** | Klik **Lihat** untuk membuka rincian baris, **Tutup** untuk menyembunyikannya |

Baris **Total** menjumlahkan semuanya. Bila ada nota kredit atau pembatalan, nilainya disebut di sana (*"Nota kredit/pembatalan …"*).

Rincian sebuah baris berisi dua daftar:

- **Segmen baris**: setiap pengakuan beserta tanggal dan nilainya, yaitu *Diakui saat terbit*, *Diakui* (akhir bulan atau hari terakhir program), *Nota kredit*, *Nota kredit dibatalkan (ditangguhkan kembali)*, dan *Pembatalan*. Segmen yang tanggalnya belum tiba diberi keterangan **(terjadwal)**.
- **Riwayat jadwal**: *"Saat terbit"* (jadwal pertama) dan setiap *"Perubahan ke-N, berlaku …"*, lengkap dengan waktu, nama pengubah, dan alasannya. Jadwal lama tidak pernah dihapus.

Pengakuan dibukukan **pada akhir bulan**. Jadi pada pertengahan bulan, bagian bulan berjalan masih tampil sebagai segmen **(terjadwal)** dan belum masuk "Sudah diakui".

**Peringatan yang mungkin tampil di kartu:**

| Peringatan | Artinya |
|---|---|
| "Baris … belum berperiode program — sementara diakui penuh pada tanggal invoice." | Invoice bertanggal 1 Januari 2027 atau sesudahnya terbit tanpa periode pada baris itu. Laporkan ke Finance Manager. |
| "Baris … belum berperiode program. Bila programnya berlangsung mulai 01/01/2027, isi lewat inventarisasi saldo awal akrual; tanpa itu dianggap sudah diakui seluruhnya sebelum buku akrual dimulai." | Invoice 2026 yang programnya mungkin masih berjalan di 2027. Periodenya diisi Finance Manager lewat inventarisasi saldo awal akrual. |
| "Invoice ini dibatalkan sebelum buku akrual dimulai (…) sehingga tidak masuk buku akrual." | Tidak perlu tindakan. |
| "Data perlu ditinjau: … Hubungi Administrator." | Data invoice tidak dapat dibukukan apa adanya. Ini bukan kesalahan Anda, cukup laporkan. |

## 24.5 Contoh hitung pengakuan per akhir bulan

**Data:** invoice bertanggal **10 Januari 2027**, satu baris pelatihan senilai **Rp9.000.000** + PPN 11% Rp990.000 = total **Rp9.990.000**. Periode pelaksanaan **15 Januari – 14 April 2027** = **90 hari** (Januari 17 hari, Februari 28, Maret 31, April 14). Nilai per hari = Rp9.000.000 ÷ 90 = **Rp100.000**.

**Saat invoice terbit (10 Jan 2027):** seluruh Rp9.000.000 masuk **Pendapatan Diterima di Muka (2-1300)**, PPN Rp990.000 masuk **Utang PPN (PPN Keluaran) (2-1210)**, dan piutang tercatat Rp9.990.000. Belum ada pendapatan karena program belum dimulai.

**Setiap akhir bulan:** sistem memindahkan porsi hari bulan itu dari 2-1300 ke pendapatan **4-1100**.

| Tanggal pengakuan | Hari program | Diakui | Sudah diakui (kumulatif) | Sisa ditangguhkan |
|---|---|---|---|---|
| 31 Jan 2027 | 15–31 Jan (17 hari) | Rp1.700.000 | Rp1.700.000 | Rp7.300.000 |
| 28 Feb 2027 | 1–28 Feb (28 hari) | Rp2.800.000 | Rp4.500.000 | Rp4.500.000 |
| 31 Mar 2027 | 1–31 Mar (31 hari) | Rp3.100.000 | Rp7.600.000 | Rp1.400.000 |
| 14 Apr 2027 | 1–14 Apr (14 hari, hari terakhir program) | Rp1.400.000 | Rp9.000.000 | Rp0 |

Artinya, Laba Rugi basis akrual (lihat Bab {{ref:12}}) bulan Januari hanya memuat pendapatan Rp1.700.000 dari invoice ini, walaupun seluruh tagihan sudah terbit dan mungkin sudah dibayar lunas.

Catatan perhitungan:

- Bila hasil bagi tidak bulat, sistem membulatkan **ke bawah** ke rupiah penuh. Selisihnya ikut pada segmen **terakhir**, sehingga jumlah seluruh segmen selalu tepat sama dengan nilai baris.
- **Program yang dimulai sebelum tanggal invoice.** Bila invoice yang sama bertanggal **20 Januari 2027**, hari 15–20 Januari (6 hari) sudah lewat saat terbit. Karena itu **Rp600.000 diakui pada 20 Januari** (tanggal invoice), lalu sisa hari 21–31 Januari (11 hari) senilai Rp1.100.000 diakui pada 31 Januari. Total Januari tetap Rp1.700.000.
- **Nota kredit** atas invoice ini lebih dulu mengurangi sisa yang ditangguhkan, dan segmen berikutnya otomatis dihitung dari sisa yang baru. Bila nota kredit melebihi sisa yang ditangguhkan, kelebihannya mengurangi pendapatan yang sudah diakui. **Pembatalan** invoice menghentikan segmen yang belum dibukukan.

## 24.6 Program diundur atau diperpanjang: ubah jadwal

Periode pada invoice yang **sudah terbit** tidak dapat diedit lewat form invoice. Bila jadwal program berubah (diundur, dipercepat, diperpanjang), jadwal pengakuannya diubah lewat tombol **Ubah jadwal** di kartu Jadwal pengakuan pendapatan.

<!--role:STAFF-->
Tombol **Ubah jadwal** hanya tersedia untuk **Finance Manager** dan **Administrator**. Bila Anda tahu program sebuah invoice terbit diundur atau berubah tanggal, sampaikan ke Finance Manager **sebelum akhir bulan**, beserta nomor invoice, tanggal baru, dan alasannya (mis. surat/pesan dari klien). Jangan membuat invoice baru atau meminta pembatalan hanya karena jadwalnya bergeser.
<!--/role-->
<!--role:FINANCE-->
**Langkah:**

1. Buka invoice terbit, lalu pada kartu **Jadwal pengakuan pendapatan** klik **Ubah jadwal**.
2. Dialog **Ubah jadwal program** menampilkan setiap baris program beserta periodenya sekarang. Baca keterangan di atasnya: *"Perubahan berlaku mulai … dan hanya mengatur pendapatan yang BELUM diakui; jadwal lama tetap tersimpan di riwayat."*
3. Ubah **Mulai** dan/atau **Selesai** pada baris yang berubah. Baris yang tanggalnya tidak diubah dilewati. Aturan isiannya sama dengan 24.1 (maksimal 366 hari).
4. Isi **Alasan perubahan** (wajib, minimal 5 karakter; mis. *"program diundur atas permintaan klien"*). Satu alasan berlaku untuk semua baris yang diubah.
5. Klik **Simpan jadwal baru**. Tombol ini baru aktif bila ada tanggal yang diubah dan alasan sudah diisi. Setelah tersimpan muncul pesan *"Jadwal program diperbarui."*, riwayat jadwal bertambah, dan riwayat invoice mencatat *"Jadwal program diubah"*.

**Berlaku sejak kapan?**

- Perubahan berlaku sejak **hari setelah bulan buku akrual terakhir yang sudah ditutup**. Contoh: bila buku akrual Januari 2027 sudah ditutup, perubahan berlaku mulai **1 Februari 2027**. Pengakuan di bulan yang sudah ditutup **tidak pernah berubah**.
- Selama belum ada bulan buku akrual yang ditutup, perubahan berlaku sejak awal buku akrual (1 Januari 2027). Untuk invoice bertanggal 1 Januari 2027 atau sesudahnya, jadwalnya dihitung ulang seluruhnya seolah-olah periode baru itulah yang berlaku sejak terbit.
- Sisa yang belum diakui disebar per hari atas hari-hari periode baru mulai tanggal berlakunya. Bila periode baru **sudah berakhir** sebelum tanggal berlaku, seluruh sisa diakui sekaligus pada tanggal berlaku.

**Contoh** (lanjutan 24.5): Januari sudah ditutup dengan Rp1.700.000 diakui, sisa Rp7.300.000. Klien memperpanjang program sampai **26 Juni 2027**. Anda mengubah Selesai menjadi 26 Juni 2027, sehingga perubahan berlaku 1 Februari. Sisa Rp7.300.000 disebar atas 146 hari (1 Feb – 26 Jun) = Rp50.000 per hari: Februari Rp1.400.000, Maret Rp1.550.000, April Rp1.500.000, Mei Rp1.550.000, Juni (26 hari) Rp1.300.000. Angka Januari tetap Rp1.700.000.

**Yang tidak dapat diubah di sini:**

| Keadaan | Yang ditampilkan / dilakukan |
|---|---|
| Invoice masih draft/diajukan | Belum ada kartu jadwal. Ubah periodenya lewat **Edit draft** (bila sudah diajukan, kembalikan dulu ke staf). |
| Invoice dibatalkan | Kartu tetap tampil, tetapi tombol **Ubah jadwal** tidak ada. |
| Baris "diakui saat terbit" | Tidak ikut dalam dialog karena sudah diakui penuh saat terbit. |
| Baris invoice 2026 yang belum berperiode | Diisi lewat inventarisasi periode program pada wizard saldo awal akrual, bukan di sini. |

> Waktu terbaik mengubah jadwal adalah **sebelum menutup buku** bulan itu. Daftar periksa tutup buku akrual memuat butir peringatan **"Program terlaksana di bulan ini sesuai jadwal"**, yang menyebut baris program bernilai ≥ Rp500.000 yang berjadwal di bulan tersebut: *"terlaksana sesuai jadwal? Bila tertunda, ubah jadwal sebelum menutup."* Tentang tutup buku, lihat Bab {{ref:14}} dan {{ref:28.9}}.
<!--/role-->

<!--role:FINANCE-->
## 24.7 Lonceng "program berakhir" & saringan daftar invoice

Lonceng ini adalah **pengingat tutup buku** untuk buku akrual. Penerimanya **Finance Manager** dan **Administrator**. Staf Administrasi Keuangan tidak menerimanya.

**Isi lonceng:** *"program berakhir <bulan tahun>: pastikan terlaksana sesuai jadwal sebelum tutup buku"*, dengan jumlah baris dan total nilainya. Yang dihitung adalah baris yang memenuhi semua syarat berikut:

- baris invoice **terbit** (invoice batal tidak dihitung) yang jadwal **terbarunya** berupa program,
- dengan **tanggal selesai** di **bulan paling lama yang belum ditutup buku akrualnya** (sebelum ada bulan yang ditutup: Januari 2027),
- dan nilai baris sebelum PPN **≥ Rp500.000** (batas materialitas). Invoice 2026 yang sudah berjadwal ikut dihitung.

Lonceng belum muncul bila buku akrual belum diaktifkan, bila bulan tersebut belum dimulai, atau bila tidak ada baris yang memenuhi syarat. Setelah bulan itu ditutup, lonceng otomatis pindah ke bulan berikutnya.

**Langkah:**

1. Klik butir lonceng. Daftar **Invoice** terbuka dengan saringan aktif, dan pemberitahuan biru di atas tabel menjelaskan: *"Disaring: invoice terbit dengan program (jadwal terbaru) yang berakhir … – …, nilai baris ≥ Rp 500.000 (keputusan #95). Pastikan terlaksana sesuai jadwal; bila tertunda, ubah jadwal di halaman invoice."*
2. Periksa setiap invoice: apakah programnya **benar-benar selesai** sesuai jadwal? Saringan lain (pelanggan, status, dan sebagainya) tetap dapat dipakai bersamaan.
3. Bila program tertunda atau berubah, buka invoice tersebut dan klik **Ubah jadwal** (24.6) sebelum menutup buku.
4. Setelah selesai memeriksa, klik **Hapus saringan** pada pemberitahuan itu untuk kembali ke daftar biasa.

> Bila daftar diekspor (**CSV** atau **Excel**) saat saringan ini aktif, keterangan *"program berakhir …"* ikut dicantumkan di bagian atas berkas ekspor.
<!--/role-->

## Tips & Kesalahan Umum

- **Isi periode sesuai jadwal pelaksanaan sebenarnya**, bukan tanggal invoice atau jatuh tempo. Periode yang salah membuat pendapatan bulanan di laporan resmi ikut salah.
- Untuk pelatihan satu hari, isi Mulai dan Selesai dengan tanggal yang sama.
- Periksa angka **"… hari"** di samping periode. Salah ketik tahun (mis. 2026 alih-alih 2027) mudah terlihat di sana.
- Setelah **Terapkan ke semua baris**, periksa kembali baris yang programnya berbeda atau baris produk "diakui saat terbit".
- Satu invoice untuk beberapa program dengan jadwal berbeda boleh saja. Isi periode masing-masing baris.
- Periode tidak muncul di PDF invoice dan tidak mengubah jatuh tempo, pembayaran, atau buku kas.
<!--role:STAFF-->
- Bila jadwal program pada invoice terbit bergeser, beri tahu Finance Manager. Jangan membatalkan invoice hanya untuk mengganti tanggal program.
<!--/role-->
<!--role:FINANCE-->
- Tangani lonceng "program berakhir" dan butir peringatan program di daftar periksa **sebelum** menutup buku. Setelah bulan ditutup, pengakuan bulan itu tidak lagi berubah karena perubahan jadwal.
- Alasan perubahan jadwal tersimpan selamanya di riwayat jadwal dan riwayat invoice. Tulis dengan jelas siapa yang meminta dan apa yang berubah.
<!--/role-->
