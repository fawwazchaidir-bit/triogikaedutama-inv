<!--roles:STAFF,FINANCE-->
# Bab 26 — Tagihan Pemasok (Utang Usaha)

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ tambah pemasok & ubah kontaknya, catat tagihan (menunggu persetujuan), tarik pengajuan sendiri, bayar tagihan, tautkan entri pengeluaran milik sendiri yang masih menunggu persetujuan, lihat daftar & laporan utang · Menyetujui, menolak, dan membatalkan tagihan, mengubah nama/NPWP pemasok yang sudah punya tagihan disetujui, serta mengarsipkan pemasok: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ catat tagihan (langsung berlaku) + **setujui, tolak, batalkan** tagihan, ubah nama/NPWP pemasok, arsipkan pemasok, bayar tagihan & tautkan entri pengeluaran yang memenuhi syarat
<!--/role-->

Mulai **1 Januari 2027** (buku akrual), tagihan dari pemasok (honor, sewa, vendor, dan sejenisnya) dicatat **saat tagihan diterima**, bukan saat dibayar. Dengan begitu beban dan **utang usaha** sudah tampak di laporan akrual walaupun uangnya belum keluar.

| Kejadian | Buku kas (internal) | Buku akrual (resmi) |
|---|---|---|
| Tagihan disetujui | Tidak berubah | Beban (per baris) + PPN masukan (1-1410) dicatat, utang usaha (2-1100) bertambah — pada **tanggal tagihan** |
| Tagihan dibayar (entri kas keluar tertaut) | Seperti pengeluaran biasa: beban bertambah, kas berkurang | Utang usaha (2-1100) berkurang, kas berkurang — beban **tidak** dihitung dua kali |
| Pembayaran dibalik | Seperti pembalikan pengeluaran biasa | Tagihan terbuka lagi sejak tanggal pembalikan |

> Halaman ini baru dapat dipakai setelah tanggal mulai buku akrual diisi. Bila belum, halaman menampilkan *"Buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi). Tagihan pemasok belum dapat dicatat."*

## 26.1 Membuka halaman Tagihan Pemasok

Tagihan pemasok tidak punya menu sendiri. Buka dengan salah satu cara:

- Menu **Pengeluaran** → tombol **Tagihan pemasok** (kanan atas).
- Menu **Jurnal** basis akrual → tautan **Tagihan Pemasok** pada pemberitahuan di atas tabel.

### Alur singkat

```
Staf Administrasi Keuangan catat ──► Menunggu persetujuan ──► (Finance Manager) Setujui ──► Disetujui (utang usaha) ──► Bayar ──► Lunas
                                     ├─► (Finance Manager) Tolak (alasan wajib) ──► Ditolak
                                     └─► (pencatat) Tarik pengajuan ──► Dibatalkan
Finance Manager catat ───────────────────────────────────────────────► Disetujui (langsung berlaku)
Disetujui, belum ada pembayaran ──► (Finance Manager) Batalkan tagihan ──► Dibatalkan
```

### Daftar tagihan

Kolom: **No.** (nomor dari sistem, mis. `TP-000001`), **Pemasok** (dengan nomor tagihan dari pemasok dan keterangan), **Tgl tagihan**, **Jatuh tempo**, **Total**, **Sisa**, dan **Status**. Bila ada pembayaran yang masih menunggu persetujuan, di bawah sisa tertulis *"menunggu Rp…"*. Tagihan bertanggal sebelum 1 Januari 2027 diberi tanda **Pembuka** (bagian saldo awal utang usaha).

| Status | Artinya |
|---|---|
| Menunggu persetujuan | Dicatat Staf Administrasi Keuangan, belum diputuskan Finance Manager |
| Belum dibayar | Disetujui, belum ada pembayaran berlaku |
| Dibayar sebagian | Disetujui, sebagian sudah dibayar |
| Lunas | Sisa utang Rp0 |
| Lewat jatuh tempo | Disetujui, belum lunas, jatuh tempo sudah lewat |
| Ditolak | Ditolak Finance Manager (alasan tampil di halaman tagihan) |
| Dibatalkan | Ditarik pencatat sebelum diputuskan, atau dibatalkan Finance Manager setelah disetujui |

Di halaman tagihan (klik nomornya) tampil juga tanda **Tagihan pembuka (saldo awal)** dan **Di bawah materialitas** (total di bawah Rp500.000) bila berlaku.

Penyaring di atas daftar (klik **Terapkan** setelah memilih):

- **Cari** — nama pemasok, nomor tagihan pemasok, atau nomor `TP-…`.
- **Tampilan** — *Semua*, *Belum lunas*, *Lewat jatuh tempo*.
- **Status** — *Semua*, *Menunggu persetujuan*, *Disetujui*, *Ditolak*, *Dibatalkan*.

Di atas daftar juga tampil pemberitahuan bila ada tagihan **lewat jatuh tempo** (jumlah dan total sisanya, tautan **Lihat**).

<!--role:FINANCE-->
Bila ada tagihan yang **menunggu persetujuan Anda**, tampil pula pemberitahuan dengan tautan **Tinjau**.
<!--/role-->

## 26.2 Data pemasok

Klik **Pemasok** di halaman Tagihan Pemasok untuk membuka daftar pemasok. Kolomnya: **Nama**, **NPWP**, **Kontak**, **Tagihan belum lunas** (jumlah dan nilainya; klik untuk melihat tagihannya), dan **Aksi**.

### Menambah pemasok

1. Klik **Pemasok baru** (di daftar pemasok, atau langsung dari formulir **Catat tagihan**).
2. Isi **Nama pemasok** (wajib, mis. *CV Sumber Rejeki*), lalu bila ada: **NPWP**, **Nama kontak**, **Telepon**, **Email**, **Alamat**, **Catatan internal**.
3. **Simpan**.

Pencegahan pemasok ganda:

- **Nama yang sama tidak dapat dicatat dua kali.** Bila pemasok itu ternyata sudah diarsipkan, pesan meminta pemasok itu diaktifkan kembali.
<!--role:STAFF-->
  Mengaktifkan kembali pemasok adalah wewenang Finance Manager — minta Finance Manager mengaktifkannya.
<!--/role-->
<!--role:FINANCE-->
  Aktifkan kembali lewat tombol **Aktifkan** di daftar pemasok.
<!--/role-->
- Bila ada pemasok lain dengan **NPWP atau email yang sama**, sistem menampilkan daftarnya. Periksa dulu; bila memang pemasok berbeda, klik **Tetap simpan (pemasok berbeda)**.

### Mengubah data pemasok

Klik **Ubah** pada baris pemasok.

<!--role:STAFF-->
Bila pemasok **sudah memiliki tagihan yang disetujui**, kolom **nama dan NPWP terkunci** untuk Anda; tertulis *"Pemasok ini sudah memiliki tagihan disetujui: nama & NPWP hanya dapat diubah Finance Manager/Administrator. Kontak, alamat, dan catatan tetap dapat Anda ubah."* Bila nama/NPWP memang perlu dikoreksi, sampaikan kepada Finance Manager.
<!--/role-->
<!--role:FINANCE-->
Anda dapat mengubah semua kolom, termasuk nama dan NPWP. Bila pemasok sudah memiliki tagihan disetujui, perhatikan pemberitahuan: *"Tagihan yang sudah disetujui tetap memakai nama & NPWP saat disetujui; perubahan berlaku untuk tagihan berikutnya."* Staf Administrasi Keuangan hanya dapat mengubah kontak, alamat, dan catatan untuk pemasok seperti ini.

### Mengarsipkan pemasok

Klik **Arsipkan** pada baris pemasok, lalu konfirmasi **Arsipkan**. Pemasok yang diarsipkan tidak dapat dipilih untuk tagihan baru; tagihan yang sudah ada tidak berubah. Klik **Aktifkan** untuk memakainya lagi. Daftar pemasok menampilkan pemasok aktif; pilih penyaring **Status** *Diarsipkan* atau *Semua* untuk melihat yang diarsipkan.
<!--/role-->

> **Nama & NPWP disalin ke tagihan saat disetujui.** Seperti invoice, tagihan yang sudah disetujui tetap menampilkan nama dan NPWP pemasok pada saat disetujui — juga di laporan utang usaha. Tagihan yang belum disetujui memakai data pemasok terbaru.

## 26.3 Mencatat tagihan

1. Di halaman Tagihan Pemasok klik **Catat tagihan**.
2. Pilih **Pemasok** (atau klik **Pemasok baru** di sebelahnya). Hanya pemasok aktif yang dapat dipilih.
3. Isi **No. tagihan pemasok** — nomor yang tertera pada tagihan dari pemasok (mis. *INV/2027/0012*).
4. Isi **Tanggal tagihan** — *tanggal tagihan diterima, bukan tanggal bayar*. Tidak boleh di masa depan.
5. Isi **Jatuh tempo** bila ada. Kosong = sama dengan tanggal tagihan. Tidak boleh sebelum tanggal tagihan.
6. Isi **Keterangan** (wajib, mis. *Sewa ruang pelatihan Januari 2027*).
7. Isi baris tagihan: pilih **Akun beban**, isi **Nominal (DPP)** — nilai sebelum PPN — dan bila perlu **Keterangan baris**. Klik **Tambah baris** bila tagihan berisi beberapa jenis beban (maksimal 20 baris).
8. Isi **PPN masukan** bila tagihan memuat PPN. Kosongkan bila tidak ada PPN. Sistem menampilkan *Subtotal + PPN = Total*.
9. Lampirkan **Bukti tagihan** (scan/foto PNG, JPEG, atau PDF). **Wajib** bila total di atas **Rp1.000.000**.
10. Klik **Simpan tagihan**.

<!--role:STAFF-->
Tagihan yang Anda catat berstatus **Menunggu persetujuan** sampai Finance Manager memutuskannya (keterangan di bagian atas formulir mengingatkan: *"Tagihan menunggu persetujuan Finance Manager."*).
<!--/role-->
<!--role:FINANCE-->
Tagihan yang Anda catat **langsung berlaku** (status *Disetujui*; di halaman tagihan, baris **Disetujui** bertuliskan *"(langsung berlaku)"*).
<!--/role-->

Hal yang perlu diperhatikan:

- **Baris tagihan hanya boleh memakai akun beban.** Akun kas/bank tidak dapat dipilih.
- **Tagihan di bawah Rp500.000** diberi peringatan *"Di bawah batas materialitas (Rp500.000); boleh dicatat langsung sebagai pengeluaran kas saat dibayar."* Ini hanya peringatan — tagihan tetap boleh disimpan.
- **Tanggal tagihan sebelum 1 Januari 2027** dicatat sebagai **tagihan pembuka** (bagian saldo awal utang usaha buku akrual). Tagihan pembuka hanya dapat dicatat selama saldo awal akrual belum dikunci.
- Bila buku akrual bulan itu **sudah ditutup**, tagihan bertanggal pada bulan itu ditolak dengan pesan *"Buku akrual sudah ditutup sampai …"*.

### Perlindungan dari tagihan ganda

- **Nomor tagihan yang sama dari pemasok yang sama ditolak** (huruf besar-kecil, spasi, dan tanda baca diabaikan), selama tagihan sebelumnya masih menunggu atau sudah disetujui. Pesan menyebut nomor `TP-…` dan tanggal tagihan yang sudah ada. Tagihan yang ditolak atau dibatalkan tidak dihitung, sehingga nomornya dapat dicatat ulang.
- **Tagihan serupa.** Bila ada tagihan dari pemasok yang sama dengan **total sama** dan tanggal tagihan berselisih **paling lama 7 hari**, muncul peringatan **Tagihan serupa sudah tercatat** beserta rinciannya. Bila ternyata tagihan yang sama, klik **Ubah isian** atau tutup formulir. Bila memang tagihan berbeda, klik **Tetap catat sebagai tagihan terpisah**, isi **Alasan pencatatan terpisah** (minimal 5 karakter), lalu klik **Simpan sebagai tagihan terpisah**.
- **Kirim ulang aman.** Bila koneksi terputus saat menyimpan, muncul *"Tagihan mungkin sudah tersimpan. Klik Simpan lagi (aman) atau"* dengan tombol **Periksa status**. Menyimpan ulang tidak membuat tagihan dobel.

<!--role:FINANCE-->
## 26.4 Menyetujui, menolak, atau membatalkan (Finance Manager)

Tagihan yang menunggu dapat dibuka lewat lonceng (*tagihan pemasok menunggu persetujuan*), pemberitahuan **Tinjau** di halaman Tagihan Pemasok, atau penyaring **Status: Menunggu persetujuan**.

### Menyetujui

1. Buka tagihan. Periksa pemasok, nomor dan tanggal tagihan, jatuh tempo, akun beban per baris, PPN masukan, total, dan **Bukti tagihan** (klik **Lihat** untuk membukanya di tab baru, atau **Unduh**).
2. Klik **Setujui** → konfirmasi **Setujui**.

Setelah disetujui, tagihan menjadi utang usaha di buku akrual pada tanggal tagihan dan dapat dibayar. Nama dan NPWP pemasok disalin ke tagihan pada saat ini. Bila buku akrual bulan tanggal tagihan sudah ditutup, persetujuan ditolak — tolak tagihannya lalu minta dicatat ulang dengan tanggal baru.

### Menolak

Klik **Tolak**, isi **Alasan** (minimal 5 karakter), lalu konfirmasi **Tolak**. Pencatat akan melihat alasan penolakan di halaman tagihan.

> **Maker ≠ checker.** Tagihan yang Anda catat sendiri langsung berlaku, sehingga tidak perlu (dan tidak dapat) Anda setujui atau tolak. Tagihan yang dicatat Staf Administrasi Keuangan diputuskan oleh Finance Manager atau Administrator.

### Membatalkan tagihan yang sudah disetujui

Klik **Batalkan tagihan**, isi **Alasan** (minimal 5 karakter), lalu konfirmasi **Batalkan tagihan**. Utang usaha dan beban tagihan dibalik pada **tanggal hari ini** di buku akrual; tagihan aslinya tetap tercatat dengan status *Dibatalkan*.

Tombol ini hanya tampil bila **belum ada pembayaran tertaut** yang berlaku atau menunggu persetujuan. Bila sudah ada pembayaran, balikkan atau tolak dulu entri kas pembayarannya, lalu batalkan tagihan.
<!--/role-->

<!--role:STAFF-->
## 26.4 Setelah tagihan diajukan

- **Disetujui** — tagihan menjadi utang usaha dan dapat dibayar (bagian 26.5). Di halaman tagihan tercatat siapa yang menyetujui dan kapan.
- **Ditolak** — alasan penolakan tampil di halaman tagihan. Perbaiki lalu catat tagihan baru; nomor tagihan pemasok yang sama dapat dipakai lagi.
- **Tarik pengajuan** — selama tagihan Anda masih *Menunggu persetujuan*, Anda boleh menariknya (tombol **Tarik pengajuan** → **Tarik**). Tagihan menjadi *Dibatalkan* dan nomor tagihan pemasok dapat dicatat ulang. Pakai ini bila ada salah isi.
- Anda **tidak dapat** menyetujui, menolak, atau membatalkan tagihan yang sudah disetujui. Bila tagihan yang sudah disetujui ternyata keliru, sampaikan kepada Finance Manager.
<!--/role-->

## 26.5 Membayar tagihan

Pembayaran tagihan adalah **entri kas keluar biasa** (sama seperti pengeluaran di Bab {{ref:7}}) yang **ditautkan** ke tagihan. Tombol pembayaran hanya tampil pada tagihan yang sudah disetujui dan masih punya sisa yang dapat dibayar. Ada dua cara.

### Cara 1 — Bayar tagihan (pembayaran baru)

Gunakan bila uangnya baru akan atau baru saja dibayarkan dan belum dicatat di FMS.

1. Buka tagihan → klik **Bayar tagihan**.
2. Formulir sudah terisi otomatis: **Tanggal bayar** (hari ini), **Dibayar dari**, **Kategori (akun beban tagihan)**, **Nominal** (sisa yang dapat dibayar), **Penerima** (nama pemasok), dan **Keterangan**. Ubah bila perlu.
3. Isi **No. bukti transfer / kuitansi** bila ada.
4. Lampirkan **Bukti pembayaran** (bukti transfer/kuitansi). **Wajib** bila nominal di atas Rp1.000.000.
5. Klik **Simpan pembayaran**.

<!--role:STAFF-->
Pembayaran yang Anda catat **menunggu persetujuan Finance Manager** (di halaman Pengeluaran). Selama menunggu, sisa tagihan **sudah dicadangkan** sehingga tidak dapat dibayar dua kali; di kartu **Pembayaran** halaman tagihan nilainya tampil di baris **Menunggu persetujuan**. Bila entri itu ditolak, cadangan dilepas dan pembayaran tampil sebagai *"Entri ditolak — tidak berlaku"*. Bila Anda membatalkan pengajuannya di halaman Pengeluaran, entri dan tautannya ikut terhapus.
<!--/role-->
<!--role:FINANCE-->
Pembayaran yang Anda catat **langsung berlaku**. Pembayaran yang dicatat Staf Administrasi Keuangan menunggu persetujuan Anda di halaman Pengeluaran (Bab {{ref:7.4}}); selama menunggu, sisa tagihan sudah dicadangkan.
<!--/role-->

Aturan pembayaran:

- **Tanggal bayar tidak boleh sebelum tanggal tagihan** (kecuali tagihan pembuka) dan tidak boleh di masa depan.
- **Nominal tidak boleh melebihi sisa tagihan** yang dapat dibayar per tanggal bayar.
- **Satu entri memakai satu akun beban.** Bila tagihan berisi beberapa akun beban, bagi menjadi beberapa pembayaran.
- **Bukti tagihan tidak dapat dipakai sebagai bukti pembayaran.** Lampirkan bukti transfer/kuitansi.
- Perlindungan entri ganda pengeluaran berlaku juga di sini. Bila muncul *"Entri serupa sudah tercatat"* atau *"Nomor bukti ini sudah tercatat"*, periksa dulu. Bila memang pembayaran terpisah, klik **Tetap catat sebagai entri terpisah**, isi **Alasan pencatatan terpisah** (minimal 5 karakter), lalu **Simpan sebagai entri terpisah**.
- Bila koneksi terputus, klik **Simpan pembayaran** lagi — ID permintaan yang sama dipakai sehingga tidak tercatat dua kali. Bila muncul pemberitahuan bahwa pengajuan sebelumnya mungkin sudah tercatat dengan isi lain, periksa daftar pembayaran tagihan itu; bila belum ada, klik **Mulai pengajuan baru**.

### Cara 2 — Tautkan entri yang sudah ada

Gunakan bila pengeluarannya **sudah dicatat** (di Pengeluaran atau Kas & Bank) sebelum tagihannya dicatat di FMS. Buku kas tidak berubah.

1. Buka tagihan → klik **Tautkan entri yang sudah ada**.
2. Pilih entri kas keluar dari daftar. Yang tampil hanya entri dengan akun beban yang sama dengan salah satu baris tagihan, belum dibalik, belum ditautkan penuh, dan bertanggal tidak sebelum tanggal tagihan (kecuali tagihan pembuka).
3. Periksa **Nominal yang ditautkan** (maksimal tertulis di bawah kolom).
4. Klik **Tautkan**.

<!--role:STAFF-->
Anda hanya dapat menautkan **entri milik Anda yang masih menunggu persetujuan**. Untuk entri yang sudah berlaku atau dicatat orang lain, minta Finance Manager menautkannya.
<!--/role-->
<!--role:FINANCE-->
Anda dapat menautkan entri kas keluar mana pun yang menunggu persetujuan atau sudah berlaku (belum dibalik). Staf Administrasi Keuangan hanya dapat menautkan entri miliknya yang masih menunggu.
<!--/role-->

Catatan: satu entri dapat ditautkan sebagian (sisanya tetap beban biasa), tetapi jumlah tautan pada satu entri tidak boleh melebihi nominal entri. Entri yang memiliki jadwal beban dibayar di muka tidak dapat ditautkan ke tagihan.

### Kartu Pembayaran di halaman tagihan

Kartu **Pembayaran** menampilkan **Dibayar (berlaku)**, **Menunggu persetujuan**, dan **Sisa utang**, serta setiap pembayaran tertaut dengan statusnya:

| Tanda | Artinya |
|---|---|
| Berlaku | Entri kas sudah disetujui; mengurangi sisa utang |
| Entri menunggu persetujuan | Belum mengurangi sisa utang, tetapi sudah dicadangkan |
| Entri dibalik … — tidak berlaku / Entri ditolak — tidak berlaku | Tidak mengurangi utang; bila sebelumnya berlaku, tagihan terbuka lagi |

> **Membalik entri pembayaran membuat tagihan terbuka lagi.** Bila entri pembayaran salah kategori, balikkan entrinya lalu bayar ulang dari halaman tagihan.
<!--role:STAFF-->
> Membalik entri yang sudah berlaku adalah wewenang Finance Manager — minta Finance Manager membaliknya. Entri yang masih menunggu cukup dibatalkan pengajuannya di halaman Pengeluaran.
<!--/role-->

<!--role:FINANCE-->
Entri kas yang tertaut ke tagihan **tidak dapat dikoreksi** lewat Koreksi di Rekonsiliasi (Bab {{ref:10}}); sistem meminta Anda membalik entri lalu membayar ulang dari halaman tagihan.
<!--/role-->

## 26.6 Daftar utang usaha & umur utang

Laporan ini menunjukkan tagihan yang **disetujui dan belum lunas** per tanggal tertentu.

1. Buka **Laporan Keuangan** (Bab {{ref:12}}), pilih basis **Akrual (resmi)**, lalu laporan **Utang Usaha & Umur Utang**. Cara cepat: tautan **Utang Usaha & Umur Utang** di halaman Tagihan Pemasok.
2. Isi **Per tanggal**, lalu klik **Terapkan**.

| Kolom | Isi |
|---|---|
| No. tagihan | Nomor `TP-…` |
| Pemasok, No. dari pemasok | Nama pemasok (salinan saat disetujui) dan nomor tagihan pemasok |
| Tgl tagihan, Jatuh tempo, Keterangan | Data tagihan |
| Total tagihan, Dibayar, Sisa utang | Pembayaran dihitung dari entri kas tertaut yang **sudah disetujui** |
| Hari terlambat, Umur utang | Dihitung dari jatuh tempo: *Belum jatuh tempo*, *1–30 hari*, *31–60 hari*, *61–90 hari*, *> 90 hari* |

Di bawah tabel tampil ringkasan **Umur utang & pemeriksaan silang**: jumlah sisa utang per kelompok umur, dan pemeriksaan bahwa total sisa utang **sama dengan saldo akun 2-1100 Utang Usaha** di buku akrual (baris *Selisih (harus 0)*). Bila tertulis *TIDAK COCOK*, hubungi Administrator.

Untuk melihat jurnal buku akrual dari tagihan, klik tautan **Jurnal tagihan (basis akrual)** di halaman Tagihan Pemasok.

## 26.7 Lonceng & notifikasi

Lonceng (Bab {{ref:1.3}}) menampilkan antrean tagihan pemasok:

<!--role:STAFF-->
| Butir lonceng | Muncul bila | Membuka |
|---|---|---|
| *tagihan pemasok jatuh tempo belum dibayar* | Ada tagihan disetujui yang lewat jatuh tempo dan belum lunas (dengan total sisanya) | Daftar tagihan *Lewat jatuh tempo* |
<!--/role-->
<!--role:FINANCE-->
| Butir lonceng | Muncul bila | Membuka |
|---|---|---|
| *tagihan pemasok menunggu persetujuan* | Ada tagihan yang menunggu keputusan. Tagihan yang Anda catat sendiri **tidak dihitung** (maker ≠ checker) | Daftar tagihan *Menunggu persetujuan* |
| *tagihan pemasok jatuh tempo belum dibayar* | Ada tagihan disetujui yang lewat jatuh tempo dan belum lunas (dengan total sisanya) | Daftar tagihan *Lewat jatuh tempo* |

**Notifikasi desktop.** Bila Anda mengaktifkan notifikasi desktop (Bab {{ref:1.5}}), kategori **Tagihan pemasok menunggu persetujuan** memunculkan pop-up saat Staf Administrasi Keuangan mencatat tagihan yang perlu Anda setujui atau tolak. Tagihan yang Anda catat sendiri tidak dikirim.

**Tutup buku.** Tagihan yang masih *Menunggu persetujuan* dan bertanggal sampai akhir bulan **menghalangi** tutup buku bulan itu (Bab {{ref:14}}); setujui atau tolak dulu. Tagihan senilai Rp500.000 ke atas yang lewat jatuh tempo dan belum dibayar hanya menjadi **peringatan** yang boleh diakui.
<!--/role-->

## Tips & Kesalahan Umum

- **Tanggal tagihan = tanggal tagihan diterima**, bukan tanggal bayar. Tanggal inilah yang menentukan bulan beban di laporan akrual.
- **Nominal baris = DPP (sebelum PPN).** PPN diisi terpisah di **PPN masukan**; total = jumlah baris + PPN.
- Tagihan di bawah Rp500.000 boleh tidak dicatat sebagai tagihan — cukup dicatat sebagai pengeluaran biasa saat dibayar.
- Sudah membayar sebelum tagihannya dicatat? Catat tagihannya, lalu pakai **Tautkan entri yang sudah ada** — **jangan** mencatat pembayaran kedua.
- Jangan memakai scan tagihan sebagai bukti pembayaran; lampirkan bukti transfer/kuitansi.
<!--role:STAFF-->
- Salah isi sebelum disetujui: **Tarik pengajuan**, lalu catat ulang. Setelah disetujui: minta Finance Manager membatalkannya (bila belum dibayar).
- Nama/NPWP pemasok terkunci? Artinya pemasok sudah punya tagihan disetujui — minta Finance Manager mengubahnya.
<!--/role-->
<!--role:FINANCE-->
- Tagihan disetujui yang salah: bila belum dibayar, **Batalkan tagihan** lalu minta dicatat ulang. Bila sudah dibayar, balikkan dulu entri pembayarannya.
- Putuskan semua tagihan yang menunggu sebelum menutup buku bulan itu.
<!--/role-->
- Buku kas tidak berubah karena tagihan; buku kas hanya bergerak saat tagihan dibayar.
