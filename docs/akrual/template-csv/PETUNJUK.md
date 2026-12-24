# Petunjuk Pengisian Template CSV — Persiapan Buku Akrual 1 Januari 2027

Template ini dipakai tim keuangan untuk **mengumpulkan data sebelum fitur akrual selesai dibangun**. Semua file nanti
**diimpor otomatis** lewat wizard *Saldo Awal Akrual* (lihat `docs/RENCANA-AKRUAL.md` §10 dan WP-09). Format kolom **jangan diubah**.

## Pilih salah satu: Excel (disarankan) atau CSV

FMS **hanya menerima file CSV** dengan judul kolom persis seperti template.

**`Template-Persiapan-Akrual-2027.xlsx` (disarankan)**

- **Staf** mengisi lembar **G0-1 s.d. G0-6**.
  - Kode akun dipilih dari dropdown dan nama akun muncul otomatis.
  - Tanggal, nominal, dan NPWP divalidasi saat diketik.
  - Kolom wajib berlatar krem.
- **Finance Manager** mengunggah lewat lembar biru **`CSV G0-1` … `CSV G0-5`**. Lembar ini terisi otomatis, terkunci, dan kolomnya sudah persis format FMS.
  1. Buka lembar biru yang sesuai.
  2. Excel: *File → Save As → CSV UTF-8 (Comma delimited)*. Google Sheets: *File → Download → CSV (current sheet)*.
  3. Unggah di FMS: *Akrual → Saldo Awal → Impor*.
  4. Tutup file CSV tanpa menyimpan ulang, buka kembali `.xlsx` untuk lembar berikutnya.
- Lembar **tanpa data jangan diunggah**, karena FMS menolak CSV kosong.
- Baris kosong di lembar biru diabaikan FMS. Pemisah titik koma maupun koma diterima.

**File CSV (di bawah)** dipakai bila tidak memakai Excel/Google Sheets. Isi dan aturannya sama, tetapi format diisi sendiri dengan teliti.

## Daftar file

| File | Kode | Isi | Tenggat | Disusun | Diperiksa |
|---|---|---|---|---|---|
| `G0-1_inventarisasi-program-2026.csv` | G0-1 | Invoice **2026** yang programnya **masih/akan berlangsung** pada atau setelah 1 Jan 2027 | **31 Des 2026** | Staf Adm. Keuangan | Finance Manager |
| `G0-2_register-periode-program-2027.csv` | G0-2 | Periode program untuk **setiap** invoice yang terbit mulai 1 Jan 2027 (sampai kolom periode program tersedia di FMS) | berjalan, diisi saat invoice terbit | Staf Adm. Keuangan | Finance Manager |
| `G0-3_tagihan-pemasok-belum-dibayar-31des2026.csv` | G0-3 | Tagihan pemasok **belum dibayar per 31 Des 2026**, ≥ Rp500.000 | **5 Jan 2027** | Staf Adm. Keuangan | Finance Manager |
| `G0-4_beban-terutang-31des2026.csv` | G0-4 | Beban Desember 2026 yang **belum ditagih & belum dibayar** (gaji Desember dibayar Januari, honor, listrik), ≥ Rp500.000 | **5 Jan 2027** | Finance Manager | Finance Manager |
| `G0-5_pembayaran-di-muka-2026.csv` | G0-5 | Pembayaran tahun 2026 yang **manfaatnya melewati 1 Jan 2027** (sewa, lisensi, asuransi, langganan), ≥ Rp500.000 | **5 Jan 2027** | Staf Adm. Keuangan | Finance Manager |
| `G0-6_register-tagihan-pemasok-2027.csv` | G0-6 | Setiap tagihan pemasok yang **diterima** mulai 1 Jan 2027, ≥ Rp500.000 (sampai modul Tagihan Pemasok tersedia di FMS) | berjalan, diisi saat tagihan diterima | Staf Adm. Keuangan | Finance Manager |
| `REFERENSI_kode-akun.csv` | — | Daftar kode akun yang boleh dipakai di kolom `kode_akun` | — | — | — |

Tugas lain dari Gelombang 0 yang **tidak** memakai CSV:
- **G0-7 Refund 2027:** tulis alasan lengkap di kolom alasan refund di FMS.
- **G0-8:** **tutup buku kas Desember 2026 paling lambat 10 Jan 2027**.

## Aturan umum (berlaku untuk semua file)

1. **Buka & simpan dengan Excel atau Google Sheets**, lalu simpan kembali sebagai **CSV**. Di Excel pilih *CSV UTF-8 (Comma delimited)*.
   - **Pastikan pemisah kolom tetap titik koma `;`**. Excel berbahasa Indonesia memakai `;` secara bawaan.
   - Bila hasil simpanan memakai koma, ganti pengaturan pemisah daftar di Windows (*Region → Additional settings → List separator = ;*).
2. **Jangan mengubah, menghapus, atau mengurutkan ulang baris judul (baris pertama).**
3. **Tanggal** ditulis `YYYY-MM-DD`, contoh `2027-01-15`.
   - Supaya Excel tidak mengubahnya sendiri, format kolom tanggal sebagai **Text** sebelum mengisi.
4. **Nominal** ditulis Rupiah bulat **tanpa titik, koma, spasi, atau "Rp"**, contoh `12500000`. Isi `0` bila tidak ada; jangan dikosongkan.
5. **Satu baris = satu data.** Jangan menggabungkan sel, memberi warna sebagai penanda, atau menambah baris total.
6. **Kolom teks** (`catatan`, `keterangan`, `pemasok`) **tidak boleh mengandung titik koma `;`**. Ganti dengan koma atau garis miring.
7. **Batas materialitas Rp500.000:** pos di bawah Rp500.000 **tidak perlu** dicatat di G0-3 sampai G0-6.
   - Pos itu tetap dicatat sebagai pengeluaran kas biasa saat dibayar.
   - G0-1 dan G0-2 berlaku untuk **semua** invoice, berapa pun nilainya.
8. **Kode akun** harus diambil dari `REFERENSI_kode-akun.csv`, sesuai kolom `dipakai_di`. Bila tidak ada yang cocok, pakai `6-9000` dan jelaskan di `keterangan`.
9. Setelah diperiksa, Finance Manager menulis nama & tanggal pemeriksaan di bagian bawah lembar pendamping (bukan di file CSV). File CSV disimpan di folder bersama tim keuangan dengan nama file **tidak diubah**.

## Petunjuk per file

### G0-1 dan G0-2 — Periode pelaksanaan program

| Kolom | Wajib | Cara mengisi |
|---|:--:|---|
| `nomor_invoice` | ✔ | Persis seperti di FMS/PDF, contoh `00435` (dengan nol di depan → format kolom sebagai **Text**) |
| `no_baris` | ✔ | Urutan baris item di invoice (baris pertama = `1`). Invoice berisi beberapa program dengan jadwal berbeda → satu baris CSV per item |
| `tanggal_mulai` | ✔ | Hari pertama pelaksanaan program |
| `tanggal_selesai` | ✔ | Hari terakhir pelaksanaan. Program 1 hari → sama dengan `tanggal_mulai` |
| `catatan` | — | Mis. nama batch/angkatan, lokasi, atau "jadwal sementara, menunggu konfirmasi mitra" |

- **G0-1** hanya untuk invoice bertanggal **2026** yang program-nya **belum selesai per 31 Des 2026** (selesai pada atau setelah 1 Jan 2027, termasuk yang baru akan dimulai 2027). Invoice 2026 yang programnya sudah selesai di 2026 **tidak perlu** dicantumkan.
- **G0-2** untuk invoice bertanggal mulai 1 Jan 2027 yang **terbit sebelum FMS versi baru live** (rencana deploy 6 Jan 2027), termasuk yang programnya sudah berlangsung sebelum invoice terbit. Diimpor lewat jenis *Inventarisasi program* (sama dengan G0-1). Setelah FMS versi baru live, periode program **diisi langsung di form invoice**.
- **Satu baris item invoice hanya boleh muncul satu kali** (FMS menolak duplikat). **Jadwal berubah?** Perbaiki tanggal di baris yang sama dan tulis alasannya di `catatan` (minimal 5 huruf). Bila periode sudah pernah diimpor, impor ulang baris itu dengan alasan di `catatan`.
- Pendapatan akan diakui **merata per hari kalender** antara `tanggal_mulai` dan `tanggal_selesai`.

Contoh (jangan ikut disalin ke file):

```
nomor_invoice;no_baris;tanggal_mulai;tanggal_selesai;catatan
00512;1;2027-01-13;2027-01-17;Training of Trainers batch 3 - Bandung
00512;2;2027-01-18;2027-01-18;Uji kompetensi BNSP batch 3
00520;1;2026-12-28;2027-01-09;Pelatihan Pelayanan Prima PT X (lintas tahun)
```

### G0-3 dan G0-6 — Tagihan pemasok

| Kolom | Wajib | Cara mengisi |
|---|:--:|---|
| `pemasok` | ✔ | Nama pemasok/vendor/instruktur lepas, konsisten penulisannya (nama yang sama ditulis sama) |
| `npwp` | — | 15/16 digit tanpa titik & strip. Kosongkan bila tidak ada |
| `no_tagihan` | ✔ | Nomor invoice/nota dari pemasok. Bila tidak bernomor: `TANPA-NO-<tanggal>-<urut>`, contoh `TANPA-NO-20261220-1` |
| `tanggal_tagihan` | ✔ | Tanggal **tagihan diterima/diterbitkan pemasok** (bukan tanggal bayar) |
| `jatuh_tempo` | ✔ | Tanggal jatuh tempo. Bila tidak ada, sama dengan `tanggal_tagihan` |
| `kode_akun` | ✔ | **Akun beban** dari `REFERENSI_kode-akun.csv` (FMS menolak akun lain pada tagihan pemasok) |
| `nominal` | ✔ | Nilai tagihan **TERMASUK PPN** (lembaga non-PKP, lihat kotak di bawah). Lihat perbedaan G0-3/G0-6 di bawah |
| `ppn_masukan` | ✔ | **Selalu `0`** selama lembaga non-PKP. PPN yang tercantum di tagihan pemasok sudah ikut di `nominal` |
| `keterangan` | — | Mis. "Honor asesor ToT batch 2, 3 hari" |

> **PPN masukan — aturan sementara (lembaga NON-PKP, keputusan #110).** Lembaga non-PKP **tidak dapat mengkreditkan** PPN masukan, jadi PPN yang dibayar ke pemasok adalah bagian dari **beban**. Karena itu, selama non-PKP:
> - `nominal` = nilai tagihan **termasuk PPN**;
> - `ppn_masukan` = **0** (berlaku untuk G0-3 dan G0-6, termasuk saat mengetik di menu Tagihan Pemasok FMS).
>
> Contoh: tagihan DPP Rp8.000.000 + PPN Rp880.000 → `nominal` = `8880000`, `ppn_masukan` = `0`.
>
> Aturan ini **sementara**, sampai akuntan (Alfina Nur Atika) dan konsultan pajak (Nur Sahbir Khan) mengesahkan perlakuan PPN masukan untuk lembaga non-PKP. Bila lembaga kelak menjadi PKP (saklar #129), aturan kembali ke **DPP di `nominal` + PPN terpisah di `ppn_masukan`**.

- **Pembelian aset secara kredit** (peralatan, kendaraan) yang belum dibayar **tidak** dimasukkan ke G0-3/G0-6, karena tagihan pemasok di FMS hanya untuk akun beban. Laporkan terpisah ke Finance Manager untuk dicatat lewat jurnal.
- **Satu tagihan berisi beberapa jenis beban** (mis. sewa ruang + konsumsi): tulis **satu baris per jenis beban** dengan `pemasok` dan `no_tagihan` yang sama. PPN tiap jenis beban ikut dijumlahkan ke `nominal` baris itu.
- **G0-3 (pembuka, per 31 Des 2026):** `nominal` dan `ppn_masukan` = **bagian yang BELUM dibayar per 31 Des 2026**. Tagihan yang sudah lunas tidak dicantumkan. Tagihan yang dibayar sebagian dicantumkan sisanya saja, dan sebut "dibayar sebagian" di `keterangan`.
- **G0-6 (2027):** register sementara untuk tagihan yang diterima **1 Jan 2027 s.d. FMS versi baru live**. G0-6 **tidak diimpor**: setelah live, setiap baris diketik di menu *Tagihan Pemasok* FMS, lalu tagihan berikutnya dicatat langsung di FMS. `nominal` dan `ppn_masukan` = **nilai penuh tagihan**, walaupun langsung dibayar di bulan yang sama. Pembayarannya tetap dicatat seperti biasa di FMS (Pengeluaran). Tulis no. tagihan di kolom referensi pengeluaran FMS supaya nanti bisa ditautkan.

Contoh:

```
pemasok;npwp;no_tagihan;tanggal_tagihan;jatuh_tempo;kode_akun;nominal;ppn_masukan;keterangan
Hotel Sentosa;0123456789012000;INV/HS/2026/1187;2026-12-18;2027-01-17;5-1300;8880000;0;Sewa ruang ToT batch 2 (termasuk PPN 880000)
Hotel Sentosa;0123456789012000;INV/HS/2026/1187;2026-12-18;2027-01-17;5-1400;4995000;0;Konsumsi ToT batch 2 (termasuk PPN 495000)
Budi Santoso;;TANPA-NO-20261222-1;2026-12-22;2027-01-05;5-1100;3000000;0;Honor asesor ToT batch 2 (3 hari)
```

### G0-4 — Beban terutang per 31 Desember 2026

Beban yang **sudah terjadi di tahun 2026** tetapi **belum ada tagihan resmi dan belum dibayar** per 31 Des 2026.

| Kolom | Wajib | Cara mengisi |
|---|:--:|---|
| `kode_akun` | ✔ | Akun beban dari `REFERENSI_kode-akun.csv` |
| `nominal` | ✔ | Perkiraan terbaik nilai beban Desember yang akan dibayar 2027 |
| `keterangan` | ✔ | Apa bebannya dan kapan perkiraan dibayar, mis. "Gaji Desember 2026, dibayar 2 Jan 2027" |

- **Jangan** mencantumkan beban yang sudah ada tagihannya: itu masuk G0-3.
- Saat dibayar di Januari, catat pengeluaran seperti biasa di FMS. Sistem akrual otomatis menetralkannya sehingga beban tetap jatuh di Desember.

Contoh:

```
kode_akun;nominal;keterangan
6-1100;42000000;Gaji & tunjangan Desember 2026, dibayar 2 Jan 2027
6-1300;1350000;Listrik & internet kantor Desember 2026, tagihan PLN/ISP terbit Jan 2027
```

### G0-5 — Pembayaran di muka 2026

Pengeluaran yang **sudah dibayar di 2026** untuk manfaat yang **berlanjut ke 2027** (minimal sebagian).

| Kolom | Wajib | Cara mengisi |
|---|:--:|---|
| `tanggal_bayar` | ✔ | Tanggal pengeluaran **persis seperti tercatat di FMS** (dipakai untuk mencocokkan entri kas) |
| `nominal` | ✔ | Nominal **persis seperti tercatat di FMS** |
| `kode_akun` | ✔ | Akun beban yang dipakai pada pengeluaran itu di FMS |
| `manfaat_mulai` | ✔ | Awal periode manfaat, mis. awal masa sewa |
| `manfaat_selesai` | ✔ | Akhir periode manfaat, harus ≥ 2027-01-01 |
| `keterangan` | ✔ | Mis. "Sewa kantor Jul 2026–Jun 2027" + nomor referensi pengeluaran di FMS bila ada |

- Beban akan dibagi **merata per hari** selama periode manfaat. Bagian 2027 menjadi *Beban Dibayar di Muka* di neraca awal.

Contoh:

```
tanggal_bayar;nominal;kode_akun;manfaat_mulai;manfaat_selesai;keterangan
2026-07-01;60000000;6-1200;2026-07-01;2027-06-30;Sewa kantor 12 bulan, ref EK-2026-0712
2026-11-15;9600000;6-1900;2026-11-15;2027-11-14;Lisensi software akuntansi 1 tahun
```

## Pemeriksaan sebelum diserahkan (Finance Manager)

- [ ] Baris judul tidak berubah; pemisah `;`; tanggal `YYYY-MM-DD`; nominal tanpa titik/koma.
- [ ] G0-1: dicocokkan dengan daftar invoice 2026 di FMS. Semua program yang berjalan/akan berjalan 2027 tercantum.
- [ ] G0-3: dicocokkan dengan arsip tagihan fisik/email. Tidak ada tagihan yang sudah lunas.
- [ ] G0-3/G0-6: `nominal` sudah **termasuk PPN** dan kolom `ppn_masukan` semuanya **0** (lembaga non-PKP).
- [ ] G0-4: gaji/honor Desember sesuai rekap HRIS & daftar honor.
- [ ] G0-5: setiap baris punya pasangan pengeluaran di FMS (tanggal & nominal sama persis).
- [ ] Kode akun semuanya ada di `REFERENSI_kode-akun.csv`.
