<!--roles:STAFF,FINANCE,ADMIN-->
# Bab 28 — Saldo Awal Akrual & Tutup Buku Akrual

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ **lihat** halaman Saldo Awal Akrual (hanya-baca), ✔ **lihat daftar periksa** tutup buku (hanya-baca), ✔ menyusun daftar Gelombang 0 (G0) · Mengimpor, mengunci, membuka kunci saldo awal, menutup bulan, membekukan buku akrual, dan membuka kembali: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ isi inventarisasi program, **impor CSV** G0-1/G0-3/G0-4/G0-5, **kunci** dan **buka kunci** saldo awal akrual, **tutup bulan** (buku kas + buku akrual), **Bekukan buku akrual**, **buka kembali** periode
<!--/role-->
<!--role:ADMIN-->
> **Peran:** Administrator ✔ semua hak Finance Manager di bab ini (termasuk **buka kunci** saldo awal akrual). Menurut pembagian tugas, penutupan buku dikerjakan **Finance Manager**; Administrator terutama membantu saat ada pesan "hubungi Administrator", foto yang berubah, atau kunci saldo awal yang perlu dibuka.
<!--/role-->

Buku akrual dimulai **1 Januari 2027**. Agar buku itu punya titik awal yang benar, ada dua pekerjaan:

1. **Sekali saja:** menyusun dan **mengunci saldo awal akrual** per 1 Januari 2027 (halaman **Saldo Awal Akrual**).
2. **Setiap bulan mulai Januari 2027:** **tutup buku** seperti biasa di halaman **Tutup Buku** — setelah saldo awal akrual dikunci, penutupan ini sekaligus **membekukan buku akrual** bulan itu.

Buku kas tidak berubah oleh kedua pekerjaan ini. Buku kas tetap berjalan sebagai laporan manajemen internal; buku akrual menjadi dasar laporan resmi.

## 28.1 Urutan besar pekerjaan

| Urutan | Pekerjaan | Siapa | Tenggat |
|---|---|---|---|
| 1 | Menyusun daftar Gelombang 0: G0-1 (program 2026 yang masih/akan berlangsung ≥ 1 Jan 2027), G0-3 (tagihan pemasok belum dibayar per 31 Des 2026 ≥ Rp500.000), G0-4 (beban terutang tanpa tagihan ≥ Rp500.000), G0-5 (pembayaran di muka 2026 ≥ Rp500.000 yang manfaatnya melewati 1 Jan 2027) | Staf menyusun; Finance Manager memeriksa dan menandatangani | G0-1: 31 Des 2026 · G0-3/4/5: 5 Jan 2027 |
| 2 | **Tutup buku kas Desember 2026** (G0-8) — prasyarat mengunci saldo awal akrual | Finance Manager | 10 Jan 2027 |
| 3 | Mengisi/mengimpor daftar G0 ke halaman Saldo Awal Akrual, memeriksa ringkasan | Finance Manager | setelah daftar ditandatangani |
| 4 | **Kunci saldo awal akrual** | Finance Manager | setelah semua syarat ✓ |
| 5 | Tutup buku Januari 2027 dan bulan-bulan berikutnya (kas + akrual, satu tombol) | Finance Manager | setiap awal bulan |

Halaman Saldo Awal Akrual sudah dapat dibuka sebagai **pratinjau** sebelum Desember 2026 ditutup, termasuk impor CSV. Tombol kunci baru aktif setelah semua syarat terpenuhi.

> Bulan Januari 2027 dst. **boleh ditutup buku kasnya lebih dulu** walau saldo awal akrual belum dikunci. Buku akrual bulan itu lalu **dibekukan menyusul** dengan tombol **Bekukan buku akrual**, yang baru muncul **setelah** saldo awal akrual dikunci (lihat {{ref:28.9}}).

## 28.2 Membuka halaman Saldo Awal Akrual

Halaman ini tidak ada di menu samping. Bukalah lewat menu **Tutup Buku** → tautan **Saldo Awal Akrual** pada kotak keterangan **Buku akrual** di bagian atas halaman. Tautan ini tampil **selama saldo awal akrual belum dikunci**.

<!--role:FINANCE,ADMIN-->
Anda juga dapat membukanya dari halaman **Jurnal Penyesuaian Akrual** → tautan **Saldo Awal Akrual** pada kotak keterangan di bagian atas. Tautan ini tetap ada setelah saldo awal dikunci.
<!--/role-->

Di bagian atas halaman ada kotak status:

| Kotak status | Artinya |
|---|---|
| **Pratinjau** — angka dihitung ulang setiap kali halaman dibuka | Saldo awal belum dikunci. Kotak menyebut berapa syarat di bagian 9 yang belum terpenuhi, atau bahwa semua syarat sudah terpenuhi (bunyi persisnya di bawah tabel). |
| Saldo awal akrual **terkunci** sejak … oleh … Hash foto … **cocok dengan hitung ulang hari ini.** (hijau) | Sudah dikunci dan angkanya tidak berubah. |
| … **TIDAK cocok dengan hitung ulang hari ini** — periksa audit log dan hubungi Administrator. (merah) | Angka penentu saldo awal berubah setelah dikunci. Periksa audit log dan hubungi Administrator. |

<!--role:FINANCE,ADMIN-->
Bunyi kotak **Pratinjau** untuk Anda: *"Tombol kunci aktif setelah … syarat di bagian 9 terpenuhi."*, atau *"Semua syarat terpenuhi; saldo awal dapat dikunci."*
<!--/role-->

<!--role:STAFF-->
Bunyi kotak **Pratinjau** untuk Anda: *"… syarat di bagian 9 belum terpenuhi."*, atau *"Semua syarat di bagian 9 terpenuhi."* Penguncian dilakukan Finance Manager/Administrator.
<!--/role-->

<!--role:STAFF-->
Anda melihat kotak tambahan *"Anda melihat wizard ini hanya-baca. Persiapan dan penguncian dilakukan Finance Manager/Administrator."* Tidak ada tombol impor, isi periode, atau kunci untuk Anda.
<!--/role-->

## 28.3 Bagian-bagian halaman

Halaman terdiri dari sembilan bagian bernomor:

| No. | Bagian | Isi | Cara terisi |
|---|---|---|---|
| 1 | **Pindahan buku kas per 31/12/2026** | Saldo akun neraca buku kas dipindahkan apa adanya; seluruh laba rugi buku kas sampai 31 Des 2026 masuk 3-2100 Laba Ditahan | Otomatis |
| 2 | **Piutang usaha per invoice** | Piutang = total invoice − pembayaran sebelum 1 Jan 2027, untuk invoice terbit sebelum tanggal itu yang tidak batal sebelumnya. Saldo 1-1300 buku kas diganti saldo per invoice ini. Ditampilkan juga PPN keluaran belum dibayar (2-1210) | Otomatis; klik **Rincian … invoice** untuk daftar lengkap |
| 3 | **Inventarisasi periode program** | Baris invoice sebelum 1 Jan 2027 yang programnya berlangsung pada/setelah tanggal itu, dan invoice 2027 yang terbit tanpa periode. Totalnya menjadi **Pendapatan diterima di muka** (2-1300) | Diisi per baris atau diimpor (G0-1) |
| 4 | **Uang muka pelanggan** | Pembayaran sebelum 1 Jan 2027 atas invoice bertanggal 2027 (2-1310) | Otomatis |
| 5 | **Tagihan pemasok pembuka (utang usaha)** | Tagihan bertanggal sebelum 1 Jan 2027 yang belum lunas per 31 Des 2026. Saldo 2-1100 buku kas diganti sisa tagihan ini | Impor G0-3 atau dicatat di **Tagihan Pemasok** |
| 6 | **Beban masih harus dibayar pembuka** | Jurnal pembuka (Dr 3-2100 / Cr 2-1400), dibalik otomatis pada 1 Jan 2027 | Impor G0-4 |
| 7 | **Beban dibayar di muka pembuka** | Sisa pembayaran di muka 2026 yang belum dibebankan (1-1500) | Impor G0-5 (dicocokkan ke pengeluaran 2026 yang sudah disetujui) |
| 8 | **Ringkasan: neraca kas vs saldo awal akrual** | Perbandingan per akun, selisih ekuitas (3-2100) per pos, dan total aset/liabilitas/ekuitas. Label **Seimbang** atau **Tidak seimbang** | Otomatis |
| 9 | **Syarat mengunci saldo awal** | Daftar syarat ✓/✗ (lihat {{ref:28.6}}) dan **Riwayat kunci** | Otomatis |

**Jurnal manual yang menyentuh piutang/utang usaha.** Bila ada jurnal manual kas 2026 yang menyentuh 1-1300 atau 2-1100, bagian 2 menampilkan peringatan kuning beserta daftarnya. Saldonya diganti saldo sub-buku, dan Finance Manager mengonfirmasi satu per satu saat mengunci. Koreksi atas jurnal seperti ini sebaiknya diselesaikan **sebelum tutup buku Desember 2026**; pembalikan pada atau sesudah 1 Januari 2027 dicatat buku akrual sebagai **koreksi saldo awal** (3-2100), bukan laba rugi 2027.

## 28.4 Inventarisasi periode program 2026

Invoice 2026 dulu tidak wajib punya periode program. Untuk buku akrual, program yang **masih atau akan berlangsung pada/setelah 1 Januari 2027** perlu diberi periode, agar bagian programnya yang belum terlaksana menjadi **Pendapatan diterima di muka**.

Aturan pokok:

- Baris invoice 2026 **tanpa periode** dianggap programnya **sudah selesai di 2026** (sudah diakui di buku kas). Tidak perlu diputuskan satu per satu — Finance Manager menyatakan inventarisasi lengkap saat mengunci.
- Invoice 2026 yang **dibatalkan pada/setelah 1 Jan 2027** tetap boleh diinventarisasi.
- Invoice 2027 yang terbit **tanpa periode** juga muncul di daftar ini dan dapat diisi di sini.

Saringan di atas tabel:

| Saringan | Menampilkan |
|---|---|
| **Tanpa periode** (bawaan) | Baris yang belum punya periode |
| **Ditangguhkan per tanggal mulai** | Baris yang menghasilkan pendapatan diterima di muka per 1 Jan 2027 |
| **Semua** | Seluruh baris dalam inventarisasi |

<!--role:FINANCE,ADMIN-->
**Mengisi satu baris:**

1. Pada baris yang dimaksud klik **Isi periode** (atau **Koreksi** bila sudah ada periode).
2. Isi **Mulai program** dan **Selesai program**.
3. Untuk koreksi, isi **Alasan koreksi** (minimal 5 karakter; tercatat di audit log).
4. Klik **Simpan**.

Sebelum saldo awal dikunci, periode invoice 2026 **boleh dikoreksi** dan koreksinya berlaku sejak tanggal invoice (mengubah pendapatan diterima di muka per 1 Jan 2027). Setelah dikunci, periode invoice 2026 tidak dapat diubah lagi di sini; perubahan hanya dapat berlaku mulai 1 Jan 2027 lewat **Ubah jadwal** di halaman invoice. Baris invoice 2027 yang belum berperiode tetap dapat diisi di sini setelah dikunci.

Untuk banyak baris sekaligus, gunakan **Impor G0-1** (lihat {{ref:28.5}}). Tabel menampilkan paling banyak 300 baris.
<!--/role-->
<!--role:STAFF-->
Anda tidak mengisi periode di halaman ini. Tugas Anda menyusun **daftar G0-1** (nomor invoice, nomor baris, tanggal mulai, tanggal selesai) untuk diperiksa dan ditandatangani Finance Manager, lalu diimpor olehnya.
<!--/role-->

## 28.5 Impor CSV daftar Gelombang 0

Daftar G0 diimpor dengan berkas CSV. Format semua berkas: **UTF-8**, pemisah **titik koma (`;`)**, tanggal **`YYYY-MM-DD`**, nominal **tanpa titik/koma**. Baris pertama harus berisi kepala kolom **persis** seperti di tabel.

| Tombol | Bagian | Kepala kolom | Hasil |
|---|---|---|---|
| **Impor G0-1** | 3 | `nomor_invoice;no_baris;tanggal_mulai;tanggal_selesai;catatan` | Periode program per baris invoice |
| **Impor G0-3** | 5 | `pemasok;npwp;no_tagihan;tanggal_tagihan;jatuh_tempo;kode_akun;nominal;ppn_masukan;keterangan` | Tagihan pemasok pembuka. `nominal` = sisa belum dibayar per 31 Des 2026 (tanpa PPN). Baris dengan pemasok + nomor tagihan sama digabung menjadi satu tagihan |
| **Impor G0-4** | 6 | `kode_akun;nominal;keterangan` | Satu jurnal pembuka per baris (Dr akun beban / Cr 2-1400) |
| **Impor G0-5** | 7 | `tanggal_bayar;nominal;kode_akun;manfaat_mulai;manfaat_selesai;keterangan` | Jadwal beban dibayar di muka pada pengeluaran 2026 yang cocok |

<!--role:FINANCE,ADMIN-->
**Langkah impor:**

1. Klik tombol impor pada bagian yang sesuai.
2. Pilih **File CSV** (isinya muncul di kotak **Isi CSV**; boleh juga ditempel langsung).
3. Isian tambahan sesuai jenis:
   - **G0-1:** **Alasan koreksi bawaan (baris tanpa catatan)** — wajib bila ada baris yang mengoreksi periode yang sudah tercatat dan kolom `catatan`-nya kosong.
   - **G0-3:** unggah **Bukti: daftar G0-3 bertanda tangan (PDF/gambar)** — satu berkas untuk semua tagihan hasil impor. Bila pratinjau menampilkan **Pemasok baru yang akan dibuat**, periksa daftarnya lalu centang **Saya sudah memeriksa; buat pemasok baru ini**.
   - **G0-5:** bila satu baris cocok dengan lebih dari satu pengeluaran, pilih entri yang benar pada pilihan **— pilih entri kas —** di kolom **Hasil**.
4. Klik **Pratinjau**. Setiap baris diberi hasil; baris yang belum valid ditulis merah (mis. "Nomor invoice tidak ditemukan", "Tanggal harus YYYY-MM-DD", "Tidak ada pengeluaran disetujui dengan tanggal, nominal, dan akun ini").
5. Perbaiki berkas bila perlu, lalu **Pratinjau** lagi sampai tertulis **semua valid**.
6. Klik **Terapkan impor**.

Semua baris diterapkan **sekaligus atau tidak sama sekali**. Baris G0-1 yang periodenya sama dengan yang sudah tercatat dilewati ("Sama dengan periode tercatat (dilewati)").

Siapa yang dapat mengimpor: G0-1 oleh pemegang hak inventarisasi program (Finance Manager, Administrator); G0-3/G0-4/G0-5 oleh pemegang hak saldo awal akrual (Finance Manager, Administrator). Setelah saldo awal dikunci, tombol impor tidak tampil lagi.
<!--/role-->
<!--role:STAFF-->
Anda menyusun isi daftar dalam format di atas; Finance Manager yang memeriksa, menandatangani (G0-1, G0-3, G0-4, G0-5), dan mengimpornya.
<!--/role-->

## 28.6 Syarat mengunci saldo awal

Semua syarat di bagian 9 bersifat **WAJIB** — tombol kunci baru aktif bila semuanya ✓.

| Syarat | Bila belum terpenuhi |
|---|---|
| **Periode kas Desember 2026 sudah ditutup** | Tutup Desember 2026 di halaman Tutup Buku (G0-8) |
| **Neraca saldo kas per 31 Desember 2026 sama dengan foto tutup buku** | Angka buku kas berubah sejak periode ditutup — periksa audit log |
| **Tidak ada tagihan pemasok pembuka yang menunggu persetujuan** | Setujui atau tolak dulu |
| **Tidak ada pengeluaran sebelum 1 Januari 2027 berjadwal prabayar yang menunggu persetujuan** | Setujui atau tolak dulu |
| **Neraca saldo & neraca akrual seimbang** | Lihat selisih yang disebutkan |
| **Kas & bank buku akrual = buku kas** | Lihat selisih yang disebutkan |
| **Piutang usaha = sub-buku invoice** | Lihat selisih yang disebutkan |
| **Utang usaha = sub-buku tagihan pemasok** | Lihat selisih yang disebutkan |
| **Beban dibayar di muka = jadwal prabayar** | Lihat selisih yang disebutkan |
| **Data sumber buku akrual sah (tidak ada diagnostik galat mesin)** | Ada data yang tidak dapat dibukukan apa adanya — hubungi Administrator |

Selain itu, di dialog kunci Finance Manager membuat **pernyataan**:

- mengonfirmasi **setiap** jurnal manual kas 2026 yang menyentuh 1-1300/2-1100 (bila ada);
- menyatakan **inventarisasi periode program sudah lengkap**;
- menyatakan **"tidak ada"** untuk bagian 5, 6, atau 7 yang kosong (mis. *"Tidak ada tagihan pemasok belum dibayar per tanggal saldo awal."*).

<!--role:FINANCE,ADMIN-->
## 28.7 Mengunci saldo awal akrual

1. Periksa bagian 8 (**Ringkasan**): saldo awal akrual berlabel **Seimbang**, dan selisih ekuitas per pos masuk akal.
2. Pastikan semua syarat di bagian 9 bertanda ✓.
3. Klik **Kunci saldo awal akrual** (kanan atas halaman).
4. Di dialog, centang konfirmasi tiap jurnal manual, centang pernyataan inventarisasi lengkap, dan centang pernyataan "tidak ada" yang muncul.
5. Isi **Pernyataan / catatan** (minimal 5 karakter; tersimpan bersama foto saldo awal dan audit log).
6. Klik **Kunci sekarang**.

Bila muncul *"Angka saldo awal akrual berubah sejak halaman dibuka. Muat ulang, periksa kembali, lalu kunci."*, berarti ada data yang berubah saat Anda memeriksa — muat ulang halaman dan ulangi.

**Setelah dikunci**, yang menjadi beku: tanggal mulai buku akrual, tagihan pemasok pembuka, jurnal beban masih harus dibayar pembuka, jadwal prabayar pada pengeluaran 2026, dan periode program invoice 2026. Periode kas Desember 2026 (dan sebelumnya) juga **tidak dapat dibuka kembali** selama saldo awal terkunci. Upaya mengubahnya ditolak dengan pesan yang diawali *"Saldo awal akrual sudah dikunci: …"* (misalnya *"… tidak dapat diubah (buka kunci saldo awal akrual dulu)"*).

## 28.8 Membuka kunci saldo awal akrual

Dipakai bila ternyata ada data pembuka yang keliru.

1. Pada halaman Saldo Awal Akrual klik **Buka kunci** (kanan atas halaman).
2. Isi **Alasan** (minimal 5 karakter; tampil di **Riwayat kunci**).
3. Klik **Buka kunci**.

Buka kunci **ditolak** bila buku akrual sudah dibekukan untuk bulan mana pun: *"Saldo awal akrual tidak dapat dibuka kembali: buku akrual sudah ditutup sampai … Buka kembali periode-periodenya dulu (mulai dari yang terakhir) di halaman Tutup Buku."* Dalam hal itu, buka kembali periode di halaman Tutup Buku satu per satu dari yang paling akhir ({{ref:28.11}}), baru buka kunci saldo awal.

Setelah koreksi selesai, **kunci ulang** — semua syarat diperiksa lagi. Riwayat kunci dan buka kunci tetap tampil di bagian 9 (**Riwayat kunci**).
<!--/role-->
<!--role:ADMIN-->
Setelah kunci dibuka dan dikunci ulang, jalankan pemeriksaan data di server (`npm run db:reconcile`, lihat {{ref:22.3}}) dan pastikan hasilnya bersih.
<!--/role-->

## 28.9 Tutup buku bulan Januari 2027 dan sesudahnya

Halaman **Tutup Buku** tetap dipakai seperti biasa. Mulai Januari 2027:

- Kotak **Buku akrual** di atas halaman menampilkan tanggal mulai buku akrual, sampai tanggal berapa buku akrual sudah **dibekukan**, dan status saldo awal akrual.
- Tabel periode mendapat kolom **Buku akrual**: **Buku akrual dibekukan** (dengan **Foto akrual cocok** atau **Foto akrual berubah!**, laba sebelum pajak akrual, dan keterangan "Bersama tutup buku" atau "Dibekukan menyusul"), atau **Belum dibekukan**.

**Setelah saldo awal akrual dikunci**, tombol **Tutup bulan** menutup buku kas **dan** membekukan buku akrual bulan itu sekaligus (satu tombol). Daftar periksanya dibagi dua kelompok: **Buku kas** dan **Buku akrual**.

**Sebelum saldo awal akrual dikunci**, bulan Januari 2027 dst. tetap dapat ditutup buku kasnya. Di daftar periksa, kelompok buku akrual hanya berisi butir peringatan **Saldo awal akrual sudah dikunci** (belum terpenuhi) yang harus dicentang. Buku akrual bulan itu dibekukan menyusul dengan tombol **Bekukan buku akrual** setelah saldo awal akrual dikunci.

### Arti tanda pada daftar periksa

| Tanda | Artinya | Yang dilakukan |
|---|---|---|
| ✔ hijau | Lolos | — |
| ✘ merah | **WAJIB** belum terpenuhi — menghalangi | Selesaikan dulu, lalu buka dialog lagi |
| ⚠ kuning, bertulisan *peringatan* | **PERINGATAN** — boleh dilanjutkan | Tinjau, lalu centang **Saya sudah meninjau dan menerima ini** |

### Butir buku akrual yang WAJIB

| Butir | Bila gagal |
|---|---|
| **Saldo awal akrual sudah dikunci** | (sebelum dikunci, butir ini hanya peringatan — lihat di atas) |
| **Buku akrual bulan sebelumnya sudah dibekukan** | Bekukan bulan sebelumnya dulu, berurutan dari bulan tertua |
| **Buku akrual dapat disusun** (hanya muncul bila gagal) | Hubungi Administrator |
| **Pemeriksaan silang buku akrual cocok (kas I-1, seimbang I-2, piutang I-3, utang usaha & prabayar I-6)** | Lihat keterangan selisihnya; hubungi Administrator bila tidak jelas |
| **Data sumber buku akrual sah (tidak ada diagnostik galat mesin)** | Ada data yang perlu diperbaiki — **hubungi Administrator**; jangan dipaksa |
| **Foto buku akrual bulan yang sudah dibekukan masih cocok** | Angka bulan lalu berubah — periksa audit log |
| **Saldo awal akrual masih sama dengan saat dikunci** | Periksa audit log |
| **Tidak ada tagihan pemasok menunggu / nota kredit diajukan bertanggal ≤ akhir bulan** | Setujui atau tolak tagihan/nota kredit itu dulu |

Butir buku kas yang WAJIB tetap sama seperti sebelumnya (bulan sudah berakhir, bulan sebelumnya sudah ditutup, foto periode yang sudah ditutup masih cocok, neraca saldo seimbang, neraca seimbang, saldo kas/bank cocok dengan modul kas, tidak ada pengeluaran menunggu persetujuan).

### Butir buku akrual yang berupa PERINGATAN

| Butir | Yang perlu ditinjau |
|---|---|
| **Program terlaksana di bulan ini sesuai jadwal** | Daftar baris program ≥ Rp500.000 yang berjadwal di bulan itu. Bila ada program yang tertunda, **ubah jadwalnya sebelum menutup** (tombol **Ubah jadwal** di halaman invoice) |
| **Templat beban akrual bulan ini sudah dicatat** | Templat yang belum dicatat bulan ini (halaman Jurnal Penyesuaian Akrual) |
| **Tidak ada program terlaksana ≥ Rp 500.000 yang belum diinvoice** | Selalu muncul: pernyataan Finance Manager bahwa tidak ada program terlaksana yang belum diinvoice (atau sudah dicatat lewat jurnal penyesuaian akrual) |
| **Tidak ada tagihan pemasok ≥ Rp 500.000 lewat jatuh tempo yang belum dibayar** | Tagihan yang lewat jatuh tempo dan masih bersisa |
| **Uang muka pelanggan cocok dengan sub-buku pembayaran (I-4)** | Pembayaran yang diterima sebelum tanggal invoice; hubungi Administrator bila tidak jelas |
| **Kekekalan pendapatan per baris invoice (I-5)** | Hubungi Administrator bila muncul |
| **Rekonsiliasi laba kas ↔ akrual bulan ini terjelaskan (I-7)** | Lihat laporan Rekonsiliasi Laba Kas ↔ Akrual |
| **PPN keluaran 2-1210 cocok dengan sub-buku per sumber (I-8)** | PPN di buku akrual tidak sama dengan yang seharusnya menurut invoice, nota kredit, dan pembayaran bulan itu (mis. PPN terposting ke pendapatan). **Hubungi Administrator** sebelum mengakui butir ini |
| **Selisih PPN setelah nota kredit pada invoice yang lunas bulan ini tidak melebihi pembulatan Rp 1** | Invoice yang Σ PPN pembayaran + Σ PPN nota kredit berbeda lebih dari Rp1 dari pajak invoice (bukan pembulatan, keputusan #91). **Hubungi Administrator**; bila invoice punya pembayaran sebelum 1 Jan 2027, periksa juga PPN pembayaran lama |

Peringatan buku kas (rekonsiliasi bank final, penerimaan belum dialokasikan, invoice draft/diajukan, dll.) tetap ada seperti sebelumnya.

<!--role:FINANCE,ADMIN-->
### Menutup bulan

1. Klik **Tutup bulan** pada bulan yang berhak ditutup.
2. Tunggu daftar periksa selesai dimuat ("Memeriksa pembukuan…").
3. Bila ada ✘, selesaikan dulu (muncul *"Ada syarat wajib yang belum terpenuhi. Selesaikan dulu, lalu buka dialog ini lagi."*).
4. Untuk setiap ⚠, tinjau isinya lalu centang **Saya sudah meninjau dan menerima ini**.
5. Isi **Catatan penutupan** (minimal 5 karakter), mis. ringkasan apa saja yang sudah ditinjau.
6. Klik **Tutup <bulan>**.

Peringatan akrual yang diakui tersimpan bersama foto buku akrual dan tampil di kolom **Buku akrual** sebagai **Diakui: …**.
<!--/role-->

<!--role:FINANCE,ADMIN-->
## 28.10 Bekukan buku akrual (bulan yang kasnya sudah ditutup)

Tombol **Bekukan buku akrual** muncul **setelah saldo awal akrual dikunci**, pada bulan ≥ Januari 2027 yang buku kasnya **sudah ditutup** tetapi buku akrualnya belum dibekukan (biasanya karena ditutup sebelum saldo awal dikunci).

1. Bekukan **berurutan** mulai Januari 2027 — tombol hanya muncul pada bulan tertua yang belum dibekukan.
2. Klik **Bekukan buku akrual** pada bulan itu.
3. Baca daftar periksa akrual; ✘ harus diselesaikan, ⚠ dicentang **Saya sudah meninjau dan menerima ini**.
4. Isi **Alasan** (minimal 5 karakter), mis. *"Januari ditutup sebelum saldo awal akrual dikunci; laporan akrual Januari direview"*.
5. Klik **Bekukan <bulan>**.

Buku kas bulan itu tidak berubah. Setelah saldo awal dikunci, selama masih ada bulan kas tertutup yang belum dibekukan buku akrualnya, **bulan berikutnya tidak dapat ditutup** (butir **Buku akrual bulan sebelumnya sudah dibekukan** gagal).

**Setelah dibekukan** (baik lewat Tutup bulan maupun Bekukan buku akrual), transaksi akrual bertanggal sampai akhir bulan itu ditolak: jadwal program, nota kredit, tagihan pemasok, jadwal prabayar, dan jurnal penyesuaian akrual. Perubahan jadwal berlaku mulai hari sesudah tanggal beku.

## 28.11 Membuka kembali periode

Seperti sebelumnya, hanya **periode terakhir yang ditutup** yang dapat dibuka kembali (tombol **Buka kembali**, alasan wajib minimal 5 karakter). Bila buku akrual bulan itu sudah dibekukan, dialog menyebutkan bahwa **buku akrual bulan ini ikut dibuka**: fotonya ditandai tidak berlaku dan dibuat ulang saat bulan itu ditutup lagi. Foto lama tetap tercatat di audit log.

Periode kas **Desember 2026 dan sebelumnya** tidak dapat dibuka kembali selama saldo awal akrual terkunci — buka kunci saldo awal dulu ({{ref:28.8}}).
<!--/role-->

<!--role:STAFF-->
## 28.10 Melihat daftar periksa (hanya-baca)

Anda tidak dapat menutup bulan atau membekukan buku akrual, tetapi Anda dapat **melihat daftar periksanya** untuk membantu menyelesaikan pekerjaan sebelum Finance Manager menutup bulan.

1. Buka menu **Tutup Buku**.
2. Pada bulan yang berhak ditutup klik **Lihat daftar periksa** (atau **Lihat daftar periksa akrual** pada bulan yang buku akrualnya menunggu dibekukan).
3. Dialog menampilkan butir ✔/✘/⚠ yang sama dengan yang dilihat Finance Manager (dikelompokkan **Buku kas** dan **Buku akrual** bila keduanya ada), tanpa kotak centang dan tanpa tombol aksi. Di bawahnya tertulis **Syarat wajib terpenuhi.** atau **Ada syarat wajib yang belum terpenuhi.**
4. Klik **Tutup dialog** bila selesai.

Butir yang biasanya dapat Anda bantu selesaikan: tagihan pemasok yang Anda catat masih menunggu persetujuan (sampaikan ke Finance Manager, atau **Tarik pengajuan** bila keliru), nota kredit yang Anda ajukan masih menunggu, pengeluaran menunggu persetujuan, invoice draft/diajukan yang belum terbit, dan rekonsiliasi bank yang belum siap.
<!--/role-->

## 28.12 Urutan kerja tutup buku bulanan (daftar praktis)

<!--role:STAFF-->
Sebelum Finance Manager menutup bulan, pastikan pekerjaan Anda bulan itu lengkap:

- [ ] Semua invoice bulan itu sudah **diajukan**, dengan **Periode pelaksanaan** terisi pada setiap baris program.
- [ ] Pembayaran pelanggan bulan itu sudah tercatat.
- [ ] Pengeluaran dan **tagihan pemasok** bulan itu sudah dicatat dan diajukan (tagihan ≥ Rp500.000 dicatat sebagai tagihan pemasok, dengan tanggal tagihan diterima).
- [ ] Pertanyaan *"Apakah pembayaran ini untuk manfaat lebih dari 1 bulan?"* pada pengeluaran ≥ Rp500.000 sudah dijawab dengan benar.
- [ ] Nota kredit yang perlu dibuat sudah **diajukan**.
- [ ] Rekonsiliasi bank sudah siap sampai draft.
- [ ] Buka **Lihat daftar periksa** dan sampaikan butir ✘ yang terkait pekerjaan Anda kepada Finance Manager.
<!--/role-->
<!--role:FINANCE,ADMIN-->
Lakukan pada awal bulan berikutnya, untuk **bulan terlama** yang belum ditutup:

- [ ] **Persetujuan tuntas:** tidak ada pengeluaran, tagihan pemasok, atau nota kredit bertanggal ≤ akhir bulan yang masih menunggu (cek lonceng notifikasi).
- [ ] **Invoice:** tidak ada invoice bulan itu yang masih draft/diajukan.
- [ ] **Rekonsiliasi bank** semua rekening aktif sudah **final** sampai akhir bulan.
- [ ] **Program bulan itu:** cek lonceng *"program berakhir …: pastikan terlaksana sesuai jadwal sebelum tutup buku"*. Program yang tertunda → **Ubah jadwal** di halaman invoice **sebelum** menutup.
- [ ] **Program terlaksana yang belum diinvoice** (≥ Rp500.000): terbitkan invoicenya, atau catat lewat jurnal penyesuaian akrual.
- [ ] **Beban akrual:** templat bulan itu (gaji, honor, sewa, utilitas) sudah dicatat di **Jurnal Penyesuaian Akrual**.
- [ ] **Tagihan jatuh tempo** sudah ditinjau (dibayar atau dijadwalkan).
- [ ] Buka **Laporan Keuangan** basis akrual bulan itu; pastikan tidak ada spanduk **"Data perlu ditinjau"**. Bila ada, hubungi Administrator.
- [ ] Klik **Tutup bulan**: selesaikan ✘, akui ⚠ satu per satu, tulis catatan, lalu **Tutup <bulan>**.
- [ ] Periksa kolom tabel: **Foto cocok** dan **Buku akrual dibekukan** · **Foto akrual cocok**.

Untuk Januari 2027 saja, tambahkan di depan daftar ini: saldo awal akrual **sudah dikunci** ({{ref:28.7}}). Bila belum, bulan Januari boleh ditutup buku kasnya dulu, lalu buku akrualnya dibekukan menyusul setelah saldo awal dikunci ({{ref:28.10}}).
<!--/role-->

## Tips & Kesalahan Umum

- Desember 2026 ditutup seperti bulan biasa (hanya buku kas). Tutuplah paling lambat **10 Januari 2027** — tanpa itu saldo awal akrual tidak dapat dikunci.
- Halaman Saldo Awal Akrual selalu menghitung ulang sampai dikunci; angka yang Anda lihat hari ini dapat berubah bila ada transaksi 2026 yang masih dicatat atau dikoreksi.
- Baris invoice 2026 tanpa periode dianggap programnya selesai di 2026. Pastikan program yang masih berjalan di 2027 sudah diberi periode **sebelum** mengunci.
- Butir **"Data sumber buku akrual sah"** yang gagal atau spanduk **"Data perlu ditinjau"** bukan kesalahan pengguna biasa — laporkan ke Administrator, jangan mencoba "memaksa" penutupan.
- Bulan ditutup dan dibekukan **berurutan**. Membuka kembali juga dimulai dari periode **terakhir**.
- Setelah bulan dibekukan, koreksi dilakukan dengan transaksi bertanggal di bulan yang masih terbuka (mis. nota kredit atau jurnal penyesuaian bertanggal hari ini), bukan dengan mengubah bulan yang sudah beku.
<!--role:ADMIN-->
- Bila halaman Tutup Buku menampilkan **Foto akrual berubah!** atau halaman Saldo Awal Akrual menyatakan hash **TIDAK cocok**, jalankan `npm run db:reconcile` dan periksa Audit Log sebelum ada yang membuka kunci atau periode.
<!--/role-->
