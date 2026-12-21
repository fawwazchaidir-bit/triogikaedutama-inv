<!--roles:STAFF,FINANCE-->
# Bab 27 — Jurnal Penyesuaian Akrual & Beban Dibayar di Muka

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ menjawab pertanyaan prabayar dan mengisi jadwal pada pengeluaran milik Anda yang masih menunggu persetujuan, ✔ **membaca** jurnal penyesuaian akrual di halaman Jurnal, ✔ melihat jadwal prabayar dan laporan Beban Dibayar di Muka · Mencatat dan membalikkan jurnal penyesuaian akrual, mengubah jadwal pengeluaran yang sudah berlaku: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ semua fitur Staf + **mencatat** dan **membalikkan** jurnal penyesuaian akrual, mengelola **templat berulang**, mengisi/mengubah **jadwal prabayar** pada pengeluaran mana pun
<!--/role-->

Bab ini berlaku untuk **buku akrual**, yang dimulai **1 Januari 2027**. Semua yang dibahas di sini **hanya mengubah buku akrual** — buku kas (laporan internal) tetap sama persis seperti sebelumnya.

Ada dua hal yang dibahas:

| Hal | Kapan dipakai | Akun utama |
|---|---|---|
| **Jurnal penyesuaian akrual** | Beban sudah terjadi tetapi belum dibayar (gaji, honor instruktur/asesor, sewa, utilitas), atau program sudah terlaksana tetapi invoice belum terbit | **2-1400** Beban Masih Harus Dibayar · **1-1310** Pendapatan Masih Harus Diterima |
| **Beban dibayar di muka (prabayar)** | Uang sudah keluar, tetapi manfaatnya lebih dari 1 bulan (sewa setahun, asuransi, langganan tahunan) | **1-1500** Beban Dibayar di Muka |

**Batas materialitas: Rp500.000.** Beban di bawah Rp500.000 boleh langsung dicatat sebagai pengeluaran kas biasa. Sistem hanya memberi peringatan, tidak menolak.

## 27.1 Jurnal penyesuaian akrual — konsepnya

Pada basis akrual, beban dicatat pada bulan **terjadinya**, bukan saat dibayar. Contoh: gaji Januari baru dibayar 5 Februari. Supaya laba rugi Januari benar, Finance Manager mencatat jurnal penyesuaian bertanggal akhir Januari:

| Jenis | Jurnal | Contoh |
|---|---|---|
| **Beban masih harus dibayar** | Debit akun beban / Kredit **2-1400** | Gaji, honor instruktur/asesor, sewa, listrik yang belum dibayar per akhir bulan |
| **Pendapatan masih harus diterima** | Debit **1-1310** / Kredit akun pendapatan | Program sudah terlaksana bulan ini, invoice baru terbit bulan depan |
| **Penyesuaian akrual lain** | Hanya akun pendapatan/beban, 1-1310, 2-1400 | Koreksi lain; bawaannya **tidak** dibalik otomatis |
| **Beban masih harus dibayar pembuka (saldo awal)** | Debit akun beban / Kredit 2-1400, selalu bertanggal 1 Januari 2027 dan dibalik otomatis pada tanggal yang sama | Beban 2026 yang baru dibayar Januari 2027 (bagian dari saldo awal akrual) |

### Pembalikan otomatis awal bulan berikutnya

Jurnal beban/pendapatan masih harus dibayar/diterima **dibalik otomatis pada tanggal 1 bulan berikutnya** (debit ↔ kredit). Contoh: jurnal gaji 31 Januari → dibalik otomatis 1 Februari. Saat gaji dibayar 5 Februari dan dicatat sebagai pengeluaran biasa, pembalik tadi menetralkannya — jadi beban gaji hanya terhitung sekali, yaitu di Januari. Anda **tidak perlu** mencatat pembalik ini; sistem yang membuatnya.

Jurnal pembalik otomatis tampil di halaman Jurnal (basis **Akrual (resmi)**) dengan keterangan *"Pembalik otomatis …"*.

<!--role:STAFF-->
## 27.2 Melihat jurnal penyesuaian akrual

Anda **tidak dapat mencatat** jurnal penyesuaian akrual (hanya Finance Manager/Administrator), tetapi **boleh membacanya**:

1. Buka menu **Jurnal**.
2. Pastikan buku **Akrual (resmi)** terpilih.
3. Pada filter **Sumber**, pilih **Jurnal penyesuaian akrual**, lalu klik **Terapkan**.

Bila Anda tahu ada beban yang sudah terjadi tetapi belum dibayar pada akhir bulan (misalnya honor asesor yang tagihannya belum datang), sampaikan kepada Finance Manager agar dicatat sebelum bulan itu ditutup.
<!--/role-->

<!--role:FINANCE-->
## 27.2 Mencatat jurnal penyesuaian akrual

Halaman **Jurnal Penyesuaian Akrual** tidak ada di menu samping. Bukanya dari menu **Jurnal** (buku **Akrual (resmi)**) → tautan **Jurnal Penyesuaian Akrual** pada kotak informasi di atas daftar.

1. Klik **Catat jurnal akrual**.
2. Pilih **Jenis**. Petunjuk di bawah kolom menunjukkan bentuk jurnalnya (mis. *Dr beban / Cr 2-1400*).
3. Isi **Tanggal** (biasanya akhir bulan; tidak boleh sebelum 1 Januari 2027, tidak boleh di masa depan, dan tidak boleh jatuh pada bulan yang sudah ditutup) dan **Referensi** (opsional). Untuk jenis pembuka, tanggal terkunci pada 1 Januari 2027.
4. Bila ada, pilih **Templat berulang** (muncul untuk jenis beban/pendapatan masih harus dibayar/diterima bila ada templat aktif yang sejenis) — baris jurnal terisi otomatis dari templat.
5. Periksa kotak **Balik otomatis pada …** (bawaan tercentang untuk beban/pendapatan masih harus dibayar/diterima; tidak tercentang untuk penyesuaian akrual lain).
6. Isi **Keterangan** (mis. *Gaji Januari 2027 dibayar Februari*).
7. Isi baris: **Akun**, **Debit** atau **Kredit** (salah satu saja per baris), dan **Catatan** (opsional). Klik **Tambah baris** bila perlu. Jurnal minimal memakai dua akun berbeda. Hanya akun pendapatan/beban (kecuali 4-1900 Pengurang Pendapatan), 1-1310, dan 2-1400 yang dapat dipilih; akun lain (kas/bank, piutang, utang, pendapatan diterima di muka, dan sebagainya) tidak tersedia, karena akun-akun itu hanya berubah lewat transaksinya sendiri.
8. Tunggu tulisan **Seimbang ✓** di bawah tabel, lalu klik **Simpan jurnal**.

| Tampilan | Artinya |
|---|---|
| *"Di bawah batas materialitas; boleh dicatat sebagai pengeluaran kas saat dibayar."* | Total < Rp500.000. Boleh tetap disimpan. |
| **Templat ini sudah dicatat bulan ini** / **Beban pembuka akun ini sudah dicatat** / **Nomor referensi ini sudah dipakai** / **Jurnal dengan isi yang sama sudah tercatat** | Kemungkinan jurnal ganda. Periksa jurnal yang disebut. Bila memang berbeda, klik **Tetap catat sebagai jurnal terpisah**, isi **Alasan pencatatan terpisah** (minimal 5 karakter), lalu **Simpan sebagai jurnal terpisah**. Bila tidak, klik **Ubah isian**. |
| Galat koneksi + tombol **Periksa status** | Jurnal mungkin sudah tersimpan. Klik **Periksa status**, atau klik **Simpan jurnal** lagi — aman, tidak akan tercatat dua kali. |

Setelah disimpan, jurnal **tidak dapat diubah**; koreksi dilakukan lewat pembalikan ({{ref:27.4}}).

## 27.3 Templat bulanan & pengingat di daftar periksa

Beban rutin (gaji, honor instruktur/asesor, sewa, utilitas) sebaiknya dibuat **templat** agar tidak terlupa setiap bulan.

**Membuat templat**

1. Di kartu **Templat berulang**, klik **Templat baru**.
2. Pilih **Jenis** (Beban masih harus dibayar / Pendapatan masih harus diterima), isi **Nama** (mis. *Gaji karyawan*), pilih **Akun beban** atau **Akun pendapatan**, isi **Perkiraan nominal per bulan** dan **Keterangan**.
3. Klik **Simpan**. Templat dapat diubah dengan tombol **Ubah** (jenisnya tidak dapat diganti); hilangkan centang **Aktif** bila templat tidak dipakai lagi — templat lalu bertanda **Nonaktif**.

**Mencatat dari templat**

1. Pilih bulan pada kotak bulan di kartu **Templat berulang**, lalu klik **Tampilkan**.
2. Templat aktif bertanda **Belum dicatat** (kuning) atau **Sudah dicatat** (hijau) untuk bulan itu.
3. Klik **Catat** pada templat yang belum dicatat. Formulir terisi: tanggal akhir bulan (paling lambat hari ini), keterangan (nama templat + bulan), akun, dan perkiraan nominal. **Sesuaikan nominal dengan angka sebenarnya**, lalu **Simpan jurnal**.

**Pengingat saat tutup buku.** Daftar periksa akrual di halaman **Tutup Buku** memuat butir **"Templat beban akrual bulan ini sudah dicatat"**. Bila ada templat yang belum dicatat, namanya disebut dan butir itu berstatus **peringatan** — Anda boleh melanjutkan penutupan setelah mencentang **Saya sudah meninjau dan menerima ini** (mis. bulan itu memang tidak ada honor). Daftar periksa juga memuat pernyataan **"Tidak ada program terlaksana ≥ Rp500.000 yang belum diinvoice"** yang selalu perlu Anda akui; bila ada program seperti itu, catat dulu jurnal *Pendapatan masih harus diterima*. Butir-butir ini muncul setelah saldo awal akrual dikunci; lihat {{ref:14.2}} dan {{ref:28.9}}.

## 27.4 Membalikkan jurnal penyesuaian akrual

Gunakan bila jurnal keliru (nominal, akun, atau bulan salah).

1. Pada jurnal di daftar, klik **Balikkan**.
2. Isi **Alasan pembalikan**, lalu klik **Balikkan jurnal**.
3. Sistem membuat jurnal pembalik bertanggal **hari ini** (untuk jenis pembuka: bertanggal 1 Januari 2027) dan **membatalkan pembalik otomatisnya**. Jurnal asli tetap tercatat, bertanda **Dibalik manual (…)**; jurnal pembaliknya bertanda **Pembalikan**.
4. Catat ulang jurnal yang benar.

Tombol **Balikkan** tidak muncul bila:
- jurnal itu sudah pernah dibalikkan, atau jurnal itu sendiri adalah jurnal pembalik;
- jurnal itu sudah **dibalik otomatis** (hari ini sudah tanggal 1 bulan berikutnya atau sesudahnya) — pembalik otomatis sudah menetralkannya; bila nominalnya salah, catat jurnal koreksi;
- tanggal pembaliknya (hari ini; untuk jenis pembuka 1 Januari 2027) jatuh pada bulan yang **sudah ditutup** di Tutup Buku.

Jurnal jenis **pembuka** hanya dapat dicatat atau dibalikkan selama saldo awal akrual **belum dikunci** ({{ref:28}}); setelah terkunci, tombol **Balikkan** masih tampil tetapi tindakannya ditolak.
<!--/role-->

## 27.5 Beban dibayar di muka — pertanyaan pada pengeluaran

Setelah buku akrual diaktifkan, formulir **Catat pengeluaran** (lihat {{ref:7.3}}) menampilkan pertanyaan wajib bila **Nominal ≥ Rp500.000**:

> **Apakah pembayaran ini untuk manfaat lebih dari 1 bulan?** \*

| Jawaban | Yang terjadi |
|---|---|
| **Tidak** | Dicatat sebagai beban biasa, seperti sebelumnya. |
| **Ya (mis. sewa, asuransi, langganan tahunan)** | Muncul isian periode manfaat. Di buku akrual, pembayaran dicatat dulu sebagai **1-1500 Beban Dibayar di Muka**, lalu dibebankan bertahap per bulan. |

Bila Anda menjawab **Ya**, isi:

| Kolom | Keterangan |
|---|---|
| **Awal manfaat** | Tanggal mulai manfaat (mis. awal masa sewa). Boleh sebelum tanggal bayar; bagian yang sudah lewat langsung dibebankan pada tanggal bayar. |
| **Akhir manfaat** | Tanggal akhir manfaat. Harus **setelah akhir bulan pembayaran**; periode maksimal **1.096 hari (3 tahun)**. |
| **Nominal dijadwalkan** | Kosongkan = seluruh nominal pengeluaran. Isi bila hanya sebagian yang prabayar (tidak boleh melebihi nominal pengeluaran). |

Catatan:
- Jadwal **ikut disetujui** bersama pengeluaran. Selama pengeluaran masih menunggu persetujuan, jadwal belum dibukukan.
- Pengeluaran berjadwal bertanda **Prabayar** di daftar pengeluaran, beserta periode manfaatnya.
- Jadwal hanya untuk pengeluaran ke **akun beban**, dan tidak dapat dipakai pada pengeluaran yang sudah ditautkan ke tagihan pemasok.
- Bila manfaat berakhir paling lambat akhir bulan pembayaran, sistem menolak dengan pesan *"… bukan beban dibayar di muka; catat sebagai beban biasa …"* — jawab **Tidak**.
- Pertanyaan ini juga dapat muncul untuk pembayaran bulan Desember 2026. Jawab **Ya** bila manfaatnya melewati 1 Januari 2027 (mis. sewa Desember 2026 – November 2027).
- Pengeluaran di bawah Rp500.000 tidak ditanya. Bila tetap perlu dijadwalkan, pakai tombol **Jadwal prabayar** pada baris pengeluaran ({{ref:27.7}}); sistem memberi peringatan bahwa nominalnya di bawah batas materialitas, tetapi tetap boleh dijadwalkan.

## 27.6 Amortisasi per bulan

Nominal prabayar dibebankan **per hari kalender** selama periode manfaat, dipotong **per akhir bulan**. Setiap bulan dibuat satu jurnal per pengeluaran: Debit akun beban pengeluaran itu / Kredit **1-1500**, bertanggal akhir bulan (atau tanggal akhir manfaat untuk bulan terakhir). Bulan terakhir mengambil seluruh sisa, sehingga totalnya selalu tepat.

Contoh: sewa ruang kelas Rp12.000.000 dibayar 10 Januari 2027 untuk manfaat 1 Januari – 31 Desember 2027. Bagian 1–10 Januari langsung dibebankan pada tanggal bayar; bagian 11–31 Januari dibebankan 31 Januari; sesudahnya setiap akhir bulan dibebankan kira-kira Rp1 juta (bulan dengan hari lebih banyak sedikit lebih besar, Februari lebih kecil) sampai 31 Desember 2027.

Semua ini otomatis — tidak ada jurnal yang perlu dicatat manual.

## 27.7 Melihat & mengubah jadwal

Klik **Jadwal prabayar** pada baris pengeluaran. Dialog **Jadwal beban dibayar di muka** menampilkan:
- **Riwayat jadwal** — setiap versi jadwal (periode manfaat, nominal, alasan, pembuat);
- **Rencana amortisasi (jadwal berlaku)** — tanggal, jenis mutasi, nilai, sisa dibayar di muka, dan status **Dibukukan** / **Terjadwal**.

<!--role:STAFF-->
Anda dapat **mengisi atau mengubah** jadwal hanya pada pengeluaran **milik Anda yang masih menunggu persetujuan** (tombol **Simpan jadwal** / **Simpan perubahan**). Jadwal pada pengeluaran lain yang sudah berjadwal hanya dapat Anda **lihat**. Perubahan jadwal pengeluaran yang sudah disetujui dilakukan oleh Finance Manager — sampaikan bila periode manfaat berubah (mis. sewa dihentikan lebih awal).
<!--/role-->
<!--role:FINANCE-->
Anda dapat mengisi atau mengubah jadwal pada pengeluaran mana pun (yang menunggu maupun sudah berlaku), kecuali jadwal pertama pada pengeluaran yang tanggalnya jatuh di bulan yang buku akrualnya sudah dibekukan. Pada pengeluaran yang sudah berlaku, jadwal baru langsung berlaku di buku akrual. Pengisian pertama memakai tombol **Simpan jadwal**.

**Mengubah jadwal**

1. Isi **Awal manfaat**, **Akhir manfaat**, dan **Nominal dijadwalkan** yang baru.
2. Isi **Alasan perubahan** (minimal 5 karakter; tercatat di audit log).
3. Klik **Simpan perubahan**.

Aturan perubahan:
- **Menghentikan jadwal** = isi **Akhir manfaat** yang lebih awal (mis. sewa diputus).
- Jadwal baru berlaku sejak tanggal bayar dan amortisasi bulan-bulan sebelumnya dihitung ulang — **kecuali** bulan yang buku akrualnya sudah dibekukan di Tutup Buku: angka bulan itu tidak berubah, jadwal baru berlaku mulai hari sesudahnya. Dalam keadaan itu nominal baru tidak boleh kurang dari bagian yang sudah dibebankan sampai bulan beku tersebut.
- Bila muncul pesan *"Jadwal prabayar entri ini sudah diubah orang lain sejak Anda membukanya…"*, dialog memuat ulang data; periksa jadwal terbaru lalu ulangi.
- Bila pengeluaran berjadwal **dibalikkan**, amortisasi berhenti dan sisa dibayar di muka dikembalikan otomatis; pengeluaran yang sudah dibalik tidak dapat diberi jadwal baru.
- Pengeluaran **tahun 2026** yang diberi jadwal prabayar (manfaatnya melewati 1 Januari 2027) masuk ke saldo awal akrual, bagian **Beban dibayar di muka pembuka** di halaman **Saldo Awal Akrual**. Setelah saldo awal akrual dikunci, jadwal pengeluaran sebelum 1 Januari 2027 tidak dapat diubah lagi.
<!--/role-->

## 27.8 Laporan Beban Dibayar di Muka

1. Buka **Laporan Keuangan**, pilih basis **Akrual (resmi)**.
2. Klik tab **Beban Dibayar di Muka**, isi **Per tanggal**, lalu klik **Terapkan**. Laporan dapat diekspor seperti laporan lain.

| Kolom | Artinya |
|---|---|
| Tgl bayar · Penerima · Keterangan · Akun beban | Data pengeluaran |
| Periode manfaat | Periode jadwal yang berlaku |
| Nominal dijadwalkan | Nilai yang dijadwalkan |
| Sudah dibebankan | Bagian yang sudah menjadi beban per tanggal laporan |
| Sisa dibayar di muka | Bagian yang belum dibebankan |
| Amortisasi berikutnya · Nilai berikutnya | Tanggal dan nilai pembebanan berikutnya |

Di bawah tabel ada **Pemeriksaan silang**: jumlah sisa dibayar di muka per entri dibandingkan dengan saldo akun **1-1500** di buku akrual. Baris **Selisih (harus 0) ✓ cocok** berarti benar. Bila tertulis **TIDAK COCOK, hubungi Administrator**, jangan dikoreksi sendiri — laporkan.

Hanya pengeluaran yang **sudah disetujui** dan masih bersisa per tanggal laporan yang masuk laporan; jadwal pada pengeluaran yang masih menunggu belum dibukukan.

## Tips & Kesalahan Umum

<!--role:STAFF-->
- Jawab pertanyaan prabayar dengan jujur: sewa/asuransi/langganan setahun = **Ya**; belanja ATK, konsumsi, transport = **Tidak**.
- Ragu periode manfaatnya? Lihat kontrak/kuitansi; bila tidak jelas, tanyakan Finance Manager sebelum mengajukan.
- Buku kas tidak berubah apa pun jawaban Anda — yang berbeda hanya laporan basis akrual.
<!--/role-->
<!--role:FINANCE-->
- Catat jurnal penyesuaian **sebelum** menutup bulan; setelah bulan ditutup, tanggal di bulan itu ditolak.
- Selalu sesuaikan nominal templat dengan angka sebenarnya — perkiraan nominal hanya isian awal.
- Jangan mencatat pembalik manual untuk beban yang dibayar bulan berikutnya — pembalik otomatis sudah menanganinya.
- Beban yang sudah ada **tagihan pemasoknya** dicatat lewat Tagihan Pemasok, bukan jurnal penyesuaian (jangan dicatat dua kali).
- Pastikan pemeriksaan silang laporan Beban Dibayar di Muka **cocok** sebelum tutup buku.
<!--/role-->
