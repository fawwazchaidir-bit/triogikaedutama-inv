# Lembar UAT Buku Akrual — uji paralel Januari 2027

Pelengkap [UAT.md](UAT.md). Format tabel, buku temuan §K, dan keputusan go/no-go sama dengan lembar itu. Dasar: [RENCANA-AKRUAL.md](RENCANA-AKRUAL.md) WP-12 dan K-10.
Buku akrual mulai **1 Januari 2027** (K-1). Laporan resmi ke bank, mitra, dan tender = **basis akrual** (K-2).

**Tujuan.** Akuntan menghitung **sendiri** (di luar sistem) laba rugi bulan Januari 2027 dan neraca per 31 Januari 2027 basis akrual dari data nyata.
Hasilnya dicocokkan dengan sistem **baris per baris**. **Kriteria go-live: selisih 0** (RENCANA WP-12), di setiap baris. Selisih sekecil apa pun
(termasuk Rp1) dicatat di buku temuan [UAT.md §K](UAT.md) dan diselesaikan sebelum lembar tanda tangan (§N di bawah) diisi.

**Kapan.** Mulai setelah tiga hal selesai:
1. Tutup buku kas **Desember 2026** selesai (paling lambat 10 Jan 2027, G0-8).
2. **Saldo awal akrual dikunci**.
3. Seluruh transaksi Januari 2027 tercatat: invoice, pembayaran, nota kredit, tagihan pemasok, pengeluaran, dan jurnal penyesuaian.

Pencocokan pertama dilakukan **sebelum** Januari ditutup, agar koreksi masih bisa dicatat. Januari baru dapat ditutup setelah bulannya berakhir.
Pencocokan diulang **sesudah** Januari ditutup dan buku akrualnya dibekukan (§I).

**Pelaku.**
- *Finance* = Finance Manager
- *Admin* = Administrator
- *Staf* = Staf Administrasi Keuangan
- *Akuntan* = akuntan eksternal (K-10)
- *Pemilik* = CEO/pemilik yang memutuskan go-live

**Prioritas.** **P0** = wajib lulus untuk go-live. **P1** = harus lulus atau diterima tertulis oleh pemilik. Skenario P1 di dalam bagian P0
ditandai **(P1)**.

**Cara mengisi.**
- Isi kolom *Hasil* dengan ✔ (lulus) atau ✘ (gagal + nomor temuan), beserta tanggal dan paraf penguji.
- Satu skenario dikerjakan oleh satu pelaku. Pengecualian: skenario yang menyebut dua pelaku dikerjakan berdua.
- Simpan **bukti** untuk setiap baris, terutama yang gagal: ekspor laporan, tangkapan layar, atau nomor invoice/nota kredit/tagihan.

**Tempat angka di sistem.** Semua laporan ada di menu **Laporan Keuangan**. Pada pengalih **Basis**, pilih **Akrual (resmi)**, lalu buka tab yang dibutuhkan:
- *Laba Rugi*
- *Neraca*
- *Neraca Saldo*
- *Buku Besar*
- *Rekonsiliasi Laba Kas ↔ Akrual*
- *Pendapatan Diterima di Muka*
- *Uang Muka Pelanggan*
- *Utang Usaha & Umur Utang*
- *Beban Dibayar di Muka*

Setiap laporan akrual memuat penafian *"Laporan Keuangan — Basis Akrual (SAK EMKM). Belum dilengkapi Catatan atas Laporan Keuangan."*
Basis **Kas (internal)** tetap tersedia sebagai pembanding.

---

## 0. Lembar kerja akuntan (disiapkan sebelum pencocokan)

Akuntan menyusun lembar kerja dari **dokumen sumber**, **bukan** dari laporan sistem. Dokumen sumber meliputi salinan invoice, rekening koran, tagihan pemasok, kontrak sewa, dan daftar G0 bertanda tangan.
Ekspor sistem hanya boleh dipakai sebagai daftar periksa kelengkapan (jumlah dokumen), bukan sebagai sumber angka.

| Lembar | Isi | Sumber data nyata |
|---|---|---|
| **W1** Saldo awal 31 Des 2026 / 1 Jan 2027 | Neraca saldo kas per 31 Des 2026, lalu penyesuaian akrual pembuka: piutang per invoice, PPN belum dibayar, pendapatan diterima di muka (program 2026 yang berlangsung ≥ 1 Jan 2027), uang muka pelanggan, utang usaha pembuka, beban masih harus dibayar pembuka, dan beban dibayar di muka pembuka. Hasilnya: neraca akrual per 1 Jan 2027 dan selisih ekuitas ke 3-2100 Saldo Laba per pos | Foto tutup buku Desember 2026; daftar G0-1, G0-3, G0-4, G0-5 bertanda tangan Finance; daftar invoice 2026 yang belum lunas |
| **W2** Invoice & periode program | Setiap baris invoice yang pendapatannya menyentuh Januari 2027: no. invoice, baris, tanggal invoice, nilai sebelum PPN per baris (termasuk bagian transport & administrasi, setelah diskon), PPN, periode pelaksanaan (mulai–selesai), jumlah hari program, hari di Januari, pendapatan diakui Januari, sisa ditangguhkan per 31 Jan | Invoice terbit 2026 (inventarisasi G0-1) dan Januari 2027 (register G0-2 / isian periode di invoice) |
| **W3** Nota kredit | Nota kredit terbit Januari: nomor, invoice rujukan, tanggal, nilai termasuk PPN, PPN, bagian yang mengurangi pendapatan diterima di muka, dan bagian yang masuk 4-1900 Pengurang Pendapatan | Dokumen nota kredit; daftar refund Januari (G0-7) |
| **W4** Pembayaran & piutang | Pembayaran/DP/refund Januari per invoice (uang + PPh dipotong), sisa piutang per invoice per 31 Jan, dan uang muka pelanggan (uang diterima sebelum tanggal invoice) | Rekening koran Januari; bukti potong PPh |
| **W5** Tagihan pemasok & utang | Tagihan Januari ≥ Rp500.000 menurut tanggal tagihan (bukan tanggal bayar), tagihan pembuka, pembayaran Januari, sisa per 31 Jan, umur utang, PPN masukan | Tagihan pemasok asli; register G0-3 / G0-6; rekening koran |
| **W6** Beban dibayar di muka | Jadwal per pembayaran: nominal, awal–akhir manfaat, beban Januari, sisa per 31 Jan | Kontrak sewa/lisensi/asuransi; daftar G0-5; pengeluaran Januari ≥ Rp500.000 yang manfaatnya > 1 bulan |
| **W7** Jurnal penyesuaian | Beban masih harus dibayar pembuka (dan pembaliknya 1 Jan), beban masih harus dibayar Januari (gaji, honor, utilitas), pendapatan masih harus diterima (program terlaksana yang belum diinvoice), dan penyesuaian lain | Daftar G0-4; slip gaji/honor; tagihan utilitas |
| **W8** Kas & bank | Saldo setiap rekening & kas per 31 Jan (harus sama di kedua buku) | Rekening koran; hitung fisik kas |

**Aturan hitung yang dipakai sistem.** Akuntan memakai aturan yang sama agar hasilnya dapat dicocokkan sampai rupiah terakhir:

1. **Pendapatan program** diakui **saat program dilaksanakan**, proporsional **per hari kalender** (K-3). Periode dipotong per akhir bulan.
   - Pengakuan bulan Januari = *sisa ditangguhkan × hari program di Januari ÷ sisa hari program*, **dibulatkan ke bawah**.
   - Bulan terakhir program mengambil seluruh sisa.
2. **Transport & administrasi** pada invoice adalah pendapatan dan diakui bersama program (K-4). Produk bertanda **"Diakui saat terbit"** diakui penuh pada tanggal invoice.
3. Invoice yang terbit **setelah** program dimulai: porsi hari sampai tanggal invoice diakui sekaligus pada tanggal invoice; sisanya ditangguhkan.
4. **PPN diakui saat invoice terbit** (K-6): Utang PPN (2-1210) bertambah sebesar pajak invoice pada tanggal terbit, bukan saat uang diterima.
5. **Nota kredit** mengurangi Piutang (1-1300) dan Utang PPN (2-1210). Bagian sebelum PPN lebih dulu mengurangi sisa Pendapatan Diterima di Muka
   (2-1300) invoice itu; sisanya dicatat di **4-1900 Pengurang Pendapatan**.
6. **Tagihan pemasok** dibebankan pada **tanggal tagihan**. Pembayarannya mengurangi Utang Usaha (2-1100), bukan menambah beban.
7. **Beban dibayar di muka** dibebankan bertahap per hari selama masa manfaat, dengan pembulatan yang sama dengan butir 1. Porsi manfaat yang sudah lewat
   pada tanggal bayar langsung menjadi beban.
8. Batas materialitas **Rp500.000** (K-7): pos di bawahnya boleh dicatat sebagai pengeluaran kas biasa. Ini bukan kesalahan.

---

## A. Persiapan — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| AP1 | Finance | Buka **Tutup Buku**; periksa status Desember 2026 | Desember 2026 **sudah ditutup** (foto + hash tercatat) | |
| AP2 | Finance | Buka **Saldo Awal Akrual** (alamat `/accruals/opening`, atau tautan "Saldo Awal Akrual" di halaman Jurnal Penyesuaian Akrual — setelah terkunci, tautan di Tutup Buku tidak tampil lagi) | Pemberitahuan "Saldo awal akrual **terkunci** … cocok dengan hitung ulang hari ini"; pembukaan buku akrual per 1 Januari 2027 | |
| AP3 | Admin | Backup database sebelum UAT (`npm run db:backup`), salin keluar server; jalankan `npm run db:reconcile` | Berkas backup + `.sha256` ada; reconcile berakhir "✔ Rekonsiliasi bersih: tidak ada ketidakcocokan." | |
| AP4 | Finance | Pastikan semua transaksi Januari sudah diputuskan: tidak ada pengeluaran atau tagihan pemasok Januari berstatus **Menunggu persetujuan**, dan tidak ada nota kredit Januari berstatus **Menunggu persetujuan** | Daftar tunggu kosong untuk tanggal ≤ 31 Jan. Bila masih ada, putuskan dulu | |
| AP5 | Akuntan | Serahkan lembar kerja W1–W8 lengkap (tanggal penyusunan, paraf) kepada Finance | Lembar kerja tersedia sebelum pencocokan dan disusun dari dokumen sumber | |

## B. Saldo awal akrual 1 Januari 2027 — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| SA1 | Akuntan + Finance | Bandingkan **W1** (neraca akrual per 1 Jan 2027, per akun) dengan bagian **8. Ringkasan: neraca kas vs saldo awal akrual** di Saldo Awal Akrual, kolom *Saldo awal akrual* | Setiap akun sama persis (selisih 0); tanda **"Seimbang"** tampil pada ringkasan saldo awal akrual | |
| SA2 | Akuntan + Finance | Bandingkan rincian selisih ekuitas per pos di W1 dengan **"Selisih ekuitas (3-2100) per pos"** di bagian 8 | Setiap pos sama: piutang usaha & PPN belum dibayar, pendapatan diterima di muka, uang muka pelanggan, utang usaha (tagihan pemasok pembuka), beban dibayar di muka, beban masih harus dibayar pembuka. **Jumlah penyesuaian ekuitas** sama | |
| SA3 | Akuntan | Piutang per invoice per 31 Des 2026 (W1/W4) vs bagian **2. Piutang usaha per invoice** | Jumlah invoice, piutang, dan PPN belum dibayar per invoice sama | |
| SA4 | Akuntan | Pendapatan diterima di muka per 1 Jan 2027 (W2, invoice 2026 yang programnya berlangsung ≥ 1 Jan) vs bagian **3. Inventarisasi periode program**, saringan **"Ditangguhkan per tanggal mulai"** | Setiap baris invoice dan kolom *Ditangguhkan* sama. Saringan **"Tanpa periode"** kosong. Tidak ada program 2026 yang terlewat (bandingkan dengan daftar G0-1 bertanda tangan) | |
| SA5 | Akuntan | Utang usaha, beban masih harus dibayar, dan beban dibayar di muka pembuka (W5/W6/W7) vs bagian 5, 6, dan 7 Saldo Awal Akrual | Nominal per tagihan/jurnal/jadwal sama dengan daftar G0-3, G0-4, G0-5 | |
| SA6 | Finance | Pada Neraca basis **Akrual** per 1 Jan 2027, baca bagian **Pemeriksaan silang buku akrual** | Selisih kas, selisih piutang, selisih utang usaha, selisih beban dibayar di muka, dan **selisih PPN keluaran** (I-8) masing-masing "(harus 0) ✓ cocok" | |
| SA7 | Finance | Coba catat atau ubah transaksi bertanggal Desember 2026 (mis. pengeluaran 31 Des) | Ditolak (periode Desember sudah ditutup); saldo awal tidak berubah | |
| SA8 | Finance | Coba **Buka kembali** Desember 2026 di Tutup Buku | Ditolak dengan pesan bahwa saldo awal akrual sudah dikunci, sehingga periode sebelum 1 Jan 2027 tidak dapat dibuka kembali (buka kunci saldo awal akrual dulu) | |
| SA9 | Akuntan | **(P1)** Bila ada pembalikan (dicatat ≥ 1 Jan 2027) atas jurnal manual 2026 yang menyentuh Piutang/Utang Usaha (K-9): periksa tab Rekonsiliasi Laba Kas ↔ Akrual Januari | Pembalikan tidak masuk laba rugi Januari. Tampil di baris **"Koreksi periode lalu (pembalik jurnal sebelum tanggal mulai buku akrual)"** (3-2100). Untuk pembalikan piutang–pendapatan, 3-2100 menerima debit & kredit sama besar, bersih 0 (#83). Akuntan mengesahkan angkanya | |

## C. Pengakuan pendapatan per program — P0

Dari data nyata, pilih **minimal satu invoice** untuk setiap kasus di bawah, bila kasus itu ada di bulan Januari. Hitung di W2, lalu cocokkan dengan dua tempat:
- tab **Pendapatan Diterima di Muka**, per baris: *Nilai (DPP)*, *Diakui*, *Nota kredit/batal*, *Sisa ditangguhkan*, *Pengakuan berikutnya*, *Nilai berikutnya*;
- panel **Jadwal pengakuan pendapatan** di halaman detail invoice.

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| PD1 | Akuntan | Program **seluruhnya di Januari** (invoice Januari) | Seluruh nilai sebelum PPN diakui di Januari; baris itu tidak lagi muncul di tab Pendapatan Diterima di Muka per 31 Jan (sisa 0) | |
| PD2 | Akuntan | Program **lintas bulan** (mis. 20 Jan – 10 Feb, invoice terbit sebelum program mulai) | Diakui Januari = nilai × hari Januari ÷ jumlah hari program, dibulatkan ke bawah. Sisanya tampil sebagai *Pengakuan berikutnya* 10 Feb | |
| PD3 | Akuntan | **Invoice 2026** yang programnya berlangsung di Januari (dari saldo awal) | Pengakuan Januari dihitung dari sisa ditangguhkan per 1 Jan; sama dengan W2 | |
| PD4 | Akuntan | Invoice terbit **setelah** program dimulai | Porsi sampai tanggal invoice diakui sekaligus pada tanggal invoice; sisanya diakui per akhir bulan | |
| PD5 | Akuntan | Program **1 hari** dan produk **"Diakui saat terbit"** | Diakui penuh pada hari program / tanggal invoice | |
| PD6 | Akuntan | Invoice dengan **diskon tambahan, transport, dan administrasi** | *Nilai (DPP)* per baris sudah termasuk bagian transport/administrasi dan sudah dikurangi diskon tambahan; jumlah per invoice = total invoice − PPN | |
| PD7 | Akuntan | Pelanggan membayar/DP **sebelum tanggal invoice** | Tab **Uang Muka Pelanggan** menampilkan uang itu selama tanggal laporan masih sebelum tanggal invoice; sama dengan W4 | |
| PD8 | Finance | Program **tertunda**: di detail invoice klik **Ubah jadwal**, isi periode baru dan *Alasan perubahan*, lalu **Simpan jadwal baru** | Hanya pendapatan yang belum diakui yang dijadwalkan ulang; pengakuan bulan yang sudah ditutup tidak berubah; tercatat di **Riwayat jadwal** | |
| PD9 | Akuntan | Total tab Pendapatan Diterima di Muka per 31 Jan vs W2 | Total *Sisa ditangguhkan* sama. Di **Pemeriksaan silang** di bawah tabel, terhadap saldo 2-1300: "Selisih (harus 0) ✓ cocok" | |
| PD10 | Akuntan | Total pendapatan diakui Januari (W2, ditambah pendapatan masih harus diterima dari W7) vs **Laba Rugi** Akrual, baris akun pendapatan usaha (4-1100 Pendapatan Jasa Pelatihan & Sertifikasi dan akun pendapatan usaha lain bila ada) | Sama persis per akun | |
| PD11 | Staf | **(P1)** Buat draft invoice bertanggal Januari 2027 dengan pajak "harga sudah termasuk PPN", lalu **Ajukan** | Ditolak dengan pesan "Pajak 'harga sudah termasuk PPN' tidak dapat dipakai mulai 1 Januari 2027 …". Ikuti SOP #85: pajak eksklusif, DPP = harga ÷ 1,11 | |

## D. Nota kredit — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| NK1 | Akuntan | Setiap nota kredit terbit Januari (W3) vs halaman **Nota kredit** (tombol di halaman Invoice) | Jumlah, nomor, tanggal, nilai, dan PPN sama. Tidak ada nota kredit Januari berstatus **Menunggu persetujuan** atau **Draft** | |
| NK2 | Akuntan | Nota kredit atas program yang **belum** berjalan | Seluruh bagian sebelum PPN mengurangi Pendapatan Diterima di Muka invoice itu; 4-1900 tidak bertambah | |
| NK3 | Akuntan | Nota kredit atas program yang **sebagian sudah diakui** | Bagian yang melebihi sisa ditangguhkan masuk 4-1900 Pengurang Pendapatan; pengakuan bulan berikutnya ikut turun | |
| NK4 | Akuntan | **Refund** Januari (dicatat Finance) | Refund bertanggal ≥ tanggal invoice otomatis membuat nota kredit berstatus **Terbit**, dengan nilai dan PPN yang mencerminkan refund. Refund sebelum tanggal invoice (pengembalian uang muka) tidak membuat nota kredit. Uang keluar di buku kas tetap tercatat sekali | |
| NK5 | Akuntan | Utang PPN: pajak invoice terbit Januari − PPN nota kredit Januari (W2/W3) vs mutasi 2-1210 di **Buku Besar** Akrual Januari (pisahkan setoran PPN dan pembatalan invoice bila ada) | Sama. Bila ada beda ≤ Rp1 per invoice antara buku kas dan buku akrual pada invoice yang dilunasi setelah nota kredit, beda itu **berlabel** di Rekonsiliasi Laba sebagai "Informasi: selisih pembulatan PPN nota kredit …" (#91). Beda ini bukan selisih antara akuntan dan sistem | |
| NK6 | Finance | Pada invoice yang punya nota kredit, lihat **Sisa setelah nota kredit**; coba catat pembayaran melebihi sisa itu | Ditolak dengan pesan yang menyebut sisa setelah nota kredit (K-11); ikuti SOP K-11 | |
| NK7 | Akuntan | Laba Rugi Akrual Januari baris 4-1900 Pengurang Pendapatan (Nota Kredit & Pembatalan) vs W3 | Sama; tampil sebagai pengurang di kelompok Pendapatan usaha | |

## E. Tagihan pemasok & utang usaha — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| TP1 | Akuntan | Setiap tagihan pemasok ≥ Rp500.000 Januari (W5) vs halaman **Tagihan Pemasok** (tombol **Tagihan pemasok** di halaman Pengeluaran) | Semua tercatat dan disetujui (saring Status = "Disetujui": semua tagihan Januari muncul; di detail, baris "Disetujui" berisi nama penyetuju). *Tanggal tagihan* = tanggal tagihan pemasok (bukan tanggal bayar). Nominal & PPN masukan sama | |
| TP2 | Akuntan | Beban dari tagihan Januari per akun (W5) vs Laba Rugi Akrual | Beban masuk Januari menurut tanggal tagihan, walau dibayar Februari | |
| TP3 | Akuntan | Tagihan **pembuka** (G0-3) yang dibayar Januari lewat **Bayar tagihan** | Di buku akrual, pembayaran mengurangi Utang Usaha (2-1100) dan **tidak** menambah beban Januari. Di buku kas, beban tetap dicatat saat bayar | |
| TP4 | Akuntan | Sisa utang per pemasok & umur utang per 31 Jan (W5) vs tab **Utang Usaha & Umur Utang** | Kolom *Sisa utang* dan *Umur utang* per tagihan sama. Di **Pemeriksaan silang**, terhadap saldo 2-1100: "Selisih (harus 0) ✓ cocok" | |
| TP5 | Akuntan | PPN masukan tagihan Januari (W5) vs mutasi Januari akun 1-1410 PPN Masukan di **Buku Besar** Akrual | Sama (selisihnya hanya PPN masukan dari entri kas biasa, bila ada, dan harus dapat dijelaskan) | |
| TP6 | Staf, lalu Finance | Staf mencatat tagihan pemasok; Finance membukanya dan klik **Setujui**. Bandingkan dengan tagihan yang dicatat Finance sendiri | Tagihan Staf berstatus **Menunggu persetujuan** sampai disetujui Finance. Tagihan yang dicatat Finance langsung disetujui (baris "Disetujui" bertanda "(langsung berlaku)"). Tagihan hanya dapat disetujui oleh orang selain pencatatnya | |
| TP7 | Akuntan | **(P1)** Tagihan < Rp500.000 yang dicatat sebagai pengeluaran kas biasa | Diterima (batas materialitas K-7); dicatat di W5 sebagai "di bawah materialitas" | |

## F. Beban dibayar di muka — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| PB1 | Akuntan | Jadwal prabayar **pembuka** (G0-5): beban Januari per jadwal (W6) vs tab **Beban Dibayar di Muka** | Beban Januari dan *Sisa dibayar di muka* per 31 Jan sama untuk setiap entri | |
| PB2 | Staf + Finance | Staf mencatat pengeluaran Januari ≥ Rp500.000 yang manfaatnya > 1 bulan (mis. sewa setahun). Pada **"Apakah pembayaran ini untuk manfaat lebih dari 1 bulan?"** pilih **Ya**, lalu isi **Awal manfaat** dan **Akhir manfaat**. Finance menyetujui | Buku akrual: dicatat sebagai beban dibayar di muka (1-1500) dan dibebankan per bulan. Buku kas: beban penuh saat bayar. Beban Januari = W6 | |
| PB3 | Akuntan | Total sisa per 31 Jan (W6) vs saldo 1-1500 | Sama; di **Pemeriksaan silang**: "Selisih (harus 0) ✓ cocok" | |

## G. Jurnal penyesuaian akrual — P0

Jurnal penyesuaian dicatat di halaman **Jurnal Penyesuaian Akrual**, khusus Finance/Admin. Halaman ini dibuka lewat tautan di halaman Jurnal basis Akrual.
Klik tombol **Catat jurnal akrual**, pilih jenis jurnal, lalu klik **Simpan jurnal**.

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| JP1 | Akuntan | Jenis **Beban masih harus dibayar pembuka (saldo awal)** (G0-4) dan pembalik otomatisnya per 1 Jan. Contoh: gaji/honor Desember yang dibayar Januari | Pembalik 1 Jan menetralkan pembayaran Januari: beban Desember **tidak** muncul lagi di laba rugi Januari. Saldo 2-1400 untuk pos itu kembali 0 | |
| JP2 | Finance | Catat jenis **Beban masih harus dibayar** untuk beban Januari yang dibayar Februari (mis. gaji/honor/utilitas Januari) | Jurnal bertanggal ≤ 31 Jan; pembalik otomatis bertanggal 1 Februari 2027; beban masuk laba rugi Januari; saldo 2-1400 per 31 Jan = W7 | |
| JP3 | Finance | Catat jenis **Pendapatan masih harus diterima** untuk program ≥ Rp500.000 yang terlaksana di Januari tetapi belum diinvoice | Dr 1-1310 / Cr akun pendapatan (mis. 4-1100); pembalik otomatis 1 Februari 2027; saldo 1-1310 per 31 Jan = W7 | |
| JP4 | Finance | Klik **Simpan jurnal** dua kali cepat | Hanya satu jurnal tersimpan. Bila koneksi terputus saat menyimpan, muncul tombol **Periksa status** untuk memastikan jurnal sudah tersimpan | |
| JP5 | Finance | Coba memakai akun kas/bank, Piutang Usaha 1-1300, Pendapatan Diterima di Muka 2-1300, atau 4-1900 pada jurnal penyesuaian | Ditolak. Yang boleh dipakai hanya akun pendapatan/beban, 1-1310, dan 2-1400 | |
| JP6 | Akuntan | Seluruh jurnal penyesuaian Januari (W7) vs Jurnal basis Akrual dan Neraca Saldo Akrual per 31 Jan | Sama per jurnal dan per akun | |
| JP7 | Finance | **(P1)** Templat jurnal akrual berulang yang belum dicatat untuk Januari | Muncul sebagai butir peringatan **"Templat beban akrual bulan ini sudah dicatat"** di daftar periksa tutup buku Januari | |

## H. Laporan akrual Januari & Rekonsiliasi Laba — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| LP1 | Akuntan + Finance | **Laba Rugi** Akrual 1–31 Jan 2027 vs hitungan akuntan, **per baris** (isi lembar §M.1) | Setiap baris selisih 0 | |
| LP2 | Akuntan + Finance | **Neraca** Akrual per 31 Jan 2027 vs hitungan akuntan, **per akun** (isi lembar §M.2) | Setiap akun selisih 0; baris **"Selisih (aset − liabilitas − ekuitas); harus 0"** bernilai 0 | |
| LP3 | Finance | **Neraca Saldo** Akrual per 31 Jan 2027 | Total debit = total kredit; tampil **"Seimbang ✓"** | |
| LP4 | Finance | **Pemeriksaan silang buku akrual** di bawah Neraca Akrual per 31 Jan | Selisih kas, piutang, utang usaha, beban dibayar di muka, dan **PPN keluaran** (baris "PPN keluaran (2-1210) menurut buku besar" = "menurut sub-buku per sumber (I-8)") semuanya "(harus 0) ✓ cocok" | |
| LP5 | Akuntan | Saldo setiap rekening & kas per 31 Jan (W8) vs Neraca Akrual **dan** Neraca Kas | Ketiganya sama (buku akrual tidak mengubah kas) | |
| LP6 | Finance | Tab **Rekonsiliasi Laba Kas ↔ Akrual** 1–31 Jan | Baris **"Selisih tidak terjelaskan (harus 0) ✓ cocok"**. Tidak ada bagian "Akun neraca lain yang berbeda antara kedua buku (seharusnya tidak ada)". Tidak ada baris **"Selisih PPN di luar pembulatan …"** (baris "Informasi: selisih pembulatan PPN nota kredit" ≤ Rp1 per invoice boleh ada — catat) | |
| LP7 | Akuntan | Pada LP6, cocokkan setiap baris penjelas dengan selisih saldo awal–akhir di W1 vs §M.2 | Setiap baris sama; *Laba (rugi) bersih — buku kas* = Laba Rugi basis **Kas (internal)** Januari; *Laba (rugi) bersih — buku akrual* = LP1 | |
| LP8 | Finance | Ekspor **CSV**, **Excel**, dan **PDF** untuk Laba Rugi, Neraca, dan Rekonsiliasi Laba Kas ↔ Akrual basis akrual | Angka identik dengan layar; penafian basis akrual tercantum di setiap berkas | |
| LP9 | Finance | Basis **Kas (internal)** Januari: Laba Rugi dan Neraca; lalu tab Arus Kas | Laba Rugi & Neraca tetap tersedia dengan label "Laporan Manajemen — Basis Kas (internal)." dan angkanya tidak bergeser karena buku akrual. Arus Kas menampilkan "Laporan arus kas selalu disusun dari buku kas (basis tidak berlaku)." | |
| LP10 | Finance | Halaman **Pajak**: "Utang PPN — buku akrual (2-1210)" per 31 Jan | Sama dengan saldo 2-1210 di Neraca Akrual dan hitungan akuntan | |
| LP11 | Finance | **(P1)** Pembanding **"Periode sebelumnya"** pada Laba Rugi Akrual Januari | Kolom pembanding berisi "tidak tersedia" (buku akrual dimulai 1 Januari 2027) | |

Baris penjelas untuk LP7:
- Kenaikan (penurunan) piutang usaha
- Kenaikan (penurunan) pendapatan masih harus diterima
- Kenaikan (penurunan) beban dibayar di muka
- Penurunan (kenaikan) pendapatan diterima di muka
- Penurunan (kenaikan) uang muka pelanggan
- Penurunan (kenaikan) utang usaha
- Penurunan (kenaikan) beban masih harus dibayar
- Selisih pengakuan PPN/PPh (saat faktur vs saat kas diterima)

## I. Tutup buku Januari & pembekuan akrual — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| TB1 | Finance | **Tutup Buku** → baris Januari 2027 → **Tutup bulan**: baca daftar periksa (kelompok *Buku kas* dan *Buku akrual*) | Semua butir wajib lolos, termasuk:<br>• "Saldo awal akrual sudah dikunci"<br>• "Pemeriksaan silang buku akrual cocok …"<br>• "Data sumber buku akrual sah …"<br>• "Saldo awal akrual masih sama dengan saat dikunci"<br>• "Tidak ada tagihan pemasok menunggu / nota kredit diajukan bertanggal ≤ akhir bulan" | |
| TB2 | Finance | Tinjau setiap butir **peringatan** dan centang "Saya sudah meninjau dan menerima ini"; isi **Catatan penutupan** | Tombol **Tutup Januari 2027** baru aktif setelah semua peringatan dicentang dan catatan diisi (minimal 5 karakter). Peringatan yang diakui tersimpan | |
| TB3 | Finance | Tutup Januari | **Satu tombol** menutup buku kas sekaligus membekukan buku akrual Januari; foto kas dan foto akrual tercatat | |
| TB4 | Finance | **(P1)** Hanya bila buku kas Januari terlanjur ditutup **sebelum** saldo awal akrual dikunci: klik **Bekukan buku akrual** dan isi *Alasan* | Buku akrual Januari dibekukan. Februari tidak dapat dibekukan sebelum Januari dibekukan ("Buku akrual bulan sebelumnya sudah dibekukan") | |
| TB5 | Finance | Setelah ditutup: coba buat nota kredit, tagihan pemasok, dan jurnal penyesuaian bertanggal Januari. Lalu buka **Ubah jadwal** pada program yang berjalan di Januari | Nota kredit, tagihan pemasok, dan jurnal penyesuaian ditolak (periode tertutup). Dialog **Ubah jadwal** menyebut perubahan berlaku mulai 1 Februari 2027; pengakuan Januari tidak berubah | |
| TB6 | Akuntan + Finance | Ulangi LP1–LP7 **setelah** Januari ditutup | Angka identik dengan sebelum ditutup | |
| TB7 | Finance | **(P1)** **Buka kembali** Januari (alasan), lalu tutup lagi tanpa perubahan transaksi | Tercatat di Audit Log; foto akrual lama tidak berlaku lagi dan diganti foto baru; angka laporan tetap sama | |

Butir peringatan buku akrual yang dapat muncul di TB2:
- "Program terlaksana di bulan ini sesuai jadwal"
- "Templat beban akrual bulan ini sudah dicatat"
- "Tidak ada program terlaksana ≥ Rp500.000 yang belum diinvoice" (selalu muncul sebagai pernyataan Finance Manager)
- "Tidak ada tagihan pemasok ≥ Rp500.000 lewat jatuh tempo yang belum dibayar"
- "Uang muka pelanggan cocok dengan sub-buku pembayaran (I-4)"
- "Kekekalan pendapatan per baris invoice (I-5) …"
- "Rekonsiliasi laba kas ↔ akrual bulan ini terjelaskan (I-7)"
- "PPN keluaran 2-1210 cocok dengan sub-buku per sumber (I-8)" — **harus ✓ cocok** pada UAT; bila muncul sebagai peringatan, catat sebagai temuan §K dan hubungi Administrator (jangan sekadar diakui)
- "Selisih PPN setelah nota kredit pada invoice yang lunas bulan ini tidak melebihi pembulatan Rp 1" — **harus ✓** pada UAT; bila muncul, catat sebagai temuan
- peringatan buku kas yang biasa

## J. Pemeriksaan integritas — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| RC1 | Admin | `npm run db:reconcile` **sebelum** Januari ditutup | "✔ Rekonsiliasi bersih: tidak ada ketidakcocokan." (kode keluar 0); baris "Buku akrual berjalan per …" menyebut **0 galat invarian** (termasuk I-8 sub-buku PPN). Baris "ℹ INFO (keputusan #91)" tentang selisih pembulatan PPN setelah nota kredit (≤ Rp1) boleh muncul; catat bila ada. Galat "PPN: selisih di luar pembulatan setelah nota kredit (> Rp1 …)" = gagal (temuan §K) | |
| RC2 | Admin | `npm run db:reconcile` **setelah** Januari ditutup, dan setiap hari selama UAT | Bersih setiap hari | |
| RC3 | Admin | Smoke test pasca-deploy `node scripts/smoke.mjs` pada URL staging/produksi, dengan `SMOKE_EMAIL`/`SMOKE_PASSWORD` akun Finance (+ `SMOKE_TOTP_SECRET` bila akun ber-2FA) | "SMOKE TEST LULUS" **dan** "Buku akrual aktif" = PASS; semua "Laporan akrual: …", "Neraca saldo akrual …", "Neraca akrual …" = PASS; tanpa PERINGATAN "Login akun uji" atau "Data perlu ditinjau" | |
| RC4 | Admin | Latihan restore backup terbaru ke database baru → `db:reconcile` → buka Laba Rugi & Neraca Akrual Januari | Bersih; angka sama dengan produksi | |

## K. Dashboard & lonceng — P1

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| DB1 | Finance | Dashboard rentang 1–31 Jan 2027: tile **Pendapatan Diakui (Akrual)** | Sama dengan "Jumlah pendapatan usaha" Laba Rugi Akrual Januari (sudah dikurangi nota kredit/pembatalan) | |
| DB2 | Finance | Tile **Pendapatan Diterima di Muka** | Sama dengan saldo 2-1300 Neraca Akrual per tanggal akhir rentang (paling lambat hari ini) | |
| DB3 | Finance | Klik kedua tile | Membuka Laba Rugi basis akrual / tab Pendapatan Diterima di Muka dengan tanggal yang sama | |
| DB4 | Finance | Aktifkan filter pelanggan atau nomor invoice | Tampil "Angka buku akrual tidak tersedia saat filter pelanggan atau nomor invoice aktif …" (tanpa angka); grafik tanpa garis ketiga | |
| DB5 | Finance | Bandingkan tile lama (nilai invoice, pembayaran, dst.) sebelum dan sesudah buku akrual aktif | Tile lama tidak berubah. Garis tren ketiga (pendapatan diakui basis akrual) = angka DB1 per bulan | |
| DB6 | Finance | Lonceng: "tagihan pemasok menunggu persetujuan", "nota kredit menunggu persetujuan", "tagihan pemasok jatuh tempo belum dibayar", "program berakhir … : pastikan terlaksana sesuai jadwal sebelum tutup buku" | Angka sama dengan daftar tujuannya. Klik "program berakhir …" membuka daftar Invoice tersaring bulan itu. Setelah buku akrual Januari ditutup, pengingat program berakhir berpindah ke Februari | |

## L. Peran & hak akses — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| PR1 | Staf | Buka **Laporan Keuangan** basis Akrual (semua tab) | Dapat **melihat** dan mengekspor; angkanya sama dengan yang dilihat Finance | |
| PR2 | Staf | Buka **Saldo Awal Akrual** (ketik alamat `/accruals/opening`) | Pemberitahuan "Anda melihat wizard ini hanya-baca …"; tidak ada tombol kunci/buka kunci/impor; tindakan lewat API ditolak (403) | |
| PR3 | Staf | Buka **Tutup Buku** | Hanya ada tombol **Lihat daftar periksa** / **Lihat daftar periksa akrual** (hanya-baca); tidak ada **Tutup bulan**, **Bekukan buku akrual**, atau **Buka kembali**; API ditolak | |
| PR4 | Staf | Buka **Jurnal** basis Akrual; lalu coba buka alamat Jurnal Penyesuaian Akrual (`/accruals`) | Jurnal akrual dapat **dibaca** (K-14). Halaman Jurnal Penyesuaian Akrual tidak ditemukan (404). Pencatatan jurnal lewat API ditolak | |
| PR5 | Staf | Ajukan nota kredit; catat tagihan pemasok | Nota kredit berstatus **Menunggu persetujuan** (tidak dapat diterbitkan sendiri). Tagihan berstatus **Menunggu persetujuan**. Tidak ada tombol **Terbitkan** / **Setujui**; API ditolak | |
| PR6 | Staf | Cari tombol **Ubah jadwal** pada invoice terbit, dan tombol **Refund** pada pembayaran | Tidak ada; API ditolak (403) | |
| PR7 | Admin | Ulangi TB1–TB3 dan LP1–LP6 dengan akun Administrator | Dapat melakukan semua seperti Finance; tercatat di Audit Log atas namanya | |

---

## M. Lembar pencocokan per baris (diisi Akuntan, diparaf Finance)

- Kolom **Akuntan** = hasil lembar kerja W1–W8.
- Kolom **Sistem** = angka di layar (atau ekspor) basis Akrual (resmi).
- **Selisih harus 0 di setiap baris.**
- Tambah baris sesuai akun yang bersaldo.
- Lampirkan ekspor PDF laporan sistem yang dipakai.

### M.1 Laba Rugi basis akrual, 1–31 Januari 2027

| Akun / baris | Akuntan | Sistem | Selisih | Penjelasan | Paraf |
|---|---:|---:|---:|---|---|
| 4-1100 Pendapatan Jasa Pelatihan & Sertifikasi | | | | | |
| 4-1900 Pengurang Pendapatan (Nota Kredit & Pembatalan) | | | | | |
| Pendapatan usaha lain (per akun) | | | | | |
| **Jumlah pendapatan usaha** | | | | | |
| Beban langsung program (per akun) | | | | | |
| **Jumlah beban langsung program** | | | | | |
| **Laba kotor program** | | | | | |
| Beban operasional (per akun; termasuk dari tagihan pemasok, amortisasi beban dibayar di muka, jurnal penyesuaian) | | | | | |
| **Jumlah beban operasional** | | | | | |
| **Laba (rugi) usaha** | | | | | |
| Pendapatan lain-lain (per akun) | | | | | |
| **Jumlah pendapatan lain-lain** | | | | | |
| **Laba (rugi) bersih sebelum pajak penghasilan** | | | | | |

### M.2 Neraca basis akrual per 31 Januari 2027

| Akun | Akuntan | Sistem | Selisih | Penjelasan | Paraf |
|---|---:|---:|---:|---|---|
| Kas & bank (satu baris per rekening/kas) | | | | | |
| 1-1300 Piutang Usaha | | | | | |
| 1-1310 Pendapatan Masih Harus Diterima | | | | | |
| 1-1400 Uang Muka Pajak (PPh dipotong pelanggan) | | | | | |
| 1-1410 PPN Masukan (dapat dikreditkan) | | | | | |
| 1-1450 Penerimaan Invoice Belum Dialokasikan ke Kas/Bank | | | | | |
| 1-1500 Beban Dibayar di Muka | | | | | |
| Aset lain (per akun) | | | | | |
| **Jumlah aset** | | | | | |
| 2-1100 Utang Usaha | | | | | |
| 2-1200 Utang Pajak Lainnya (PPh 21/23/4(2) yang dipotong) | | | | | |
| 2-1210 Utang PPN (PPN Keluaran) | | | | | |
| 2-1300 Pendapatan Diterima di Muka | | | | | |
| 2-1310 Uang Muka Pelanggan | | | | | |
| 2-1400 Beban Masih Harus Dibayar | | | | | |
| Liabilitas lain (per akun) | | | | | |
| **Jumlah liabilitas** | | | | | |
| Modal & ekuitas lain (per akun, termasuk 3-2100 Saldo Laba hasil saldo awal akrual) | | | | | |
| Saldo laba tahun-tahun sebelumnya (hasil usaha) | | | | | |
| Laba (rugi) tahun berjalan (= M.1) | | | | | |
| **Jumlah ekuitas** | | | | | |
| **Jumlah liabilitas dan ekuitas** | | | | | |
| Selisih (aset − liabilitas − ekuitas); harus 0 | 0 | | | | |

### M.3 Sub-buku per 31 Januari 2027

| Pemeriksaan | Akuntan | Sistem (laporan rincian) | Saldo akun di Neraca | Selisih | Paraf |
|---|---:|---:|---:|---:|---|
| Piutang per invoice (W4) vs 1-1300 | | | | | |
| Pendapatan diterima di muka per baris (W2) vs 2-1300 | | | | | |
| Uang muka pelanggan (W4) vs 2-1310 | | | | | |
| Utang usaha per tagihan (W5) vs 2-1100 | | | | | |
| Beban dibayar di muka per jadwal (W6) vs 1-1500 | | | | | |
| Rekonsiliasi Laba: selisih tidak terjelaskan | 0 | | — | | |
| `db:reconcile` | bersih | bersih / ✘ | — | | |

---

## N. Kriteria go-live & tanda tangan

Go-live laporan akrual resmi disetujui hanya bila **semua** syarat di bawah terpenuhi:

- [ ] Seluruh skenario **P0** di lembar ini ✔; skenario **P1** ✔ atau diterima tertulis oleh pemilik.
- [ ] Lembar M.1, M.2, dan M.3: **selisih 0 di setiap baris**, sebelum **dan** sesudah Januari ditutup.
- [ ] Rekonsiliasi Laba Januari: **selisih tidak terjelaskan 0**.
- [ ] Januari 2027 ditutup dan buku akrualnya dibekukan; `db:reconcile` bersih setiap hari selama UAT.
- [ ] Semua temuan tercatat di [UAT.md §K](UAT.md) dan berstatus ditutup.

| Peran (K-10) | Yang disahkan | Nama | Tanggal | Tanda tangan |
|---|---|---|---|---|
| Akuntan eksternal | Hitungan manual laba rugi & neraca akrual Januari 2027 cocok dengan sistem (M.1–M.3); angka pembalik jurnal 2026 (SA9) | | | |
| Finance Manager | Alur & angka (B–I, K, L) | | | |
| Administrator | Backup & latihan restore, `db:reconcile`, smoke test (A, J) | | | |
| Pemilik / CEO | Keputusan go-live laporan akrual resmi | | | |

**Keputusan go/no-go** (pemilik): ☐ GO  ☐ NO-GO  ☐ GO bersyarat: ______ · Tanggal: ______ · Tanda tangan: ______
