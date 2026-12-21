# Catatan Rilis — Buku Akrual PR #6 (P1, P2, WP-11, WP-12)

> **Dasar:** [`AUDIT-PR6-AKRUAL-2026-12-20.md`](AUDIT-PR6-AKRUAL-2026-12-20.md), [`INSTRUKSI-PERBAIKAN-PR6.md`](INSTRUKSI-PERBAIKAN-PR6.md),
> keputusan #88–#98 ([`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md)). Rilis sebelumnya (PR #5): [`CATATAN-RILIS-AKRUAL-P0.md`](CATATAN-RILIS-AKRUAL-P0.md).
> Runbook: [`DEPLOYMENT.md`](DEPLOYMENT.md) §7.4 · gerbang: [`GERBANG-RILIS-JANUARI-2027.md`](GERBANG-RILIS-JANUARI-2027.md).
> **Jadwal (#97):** PR #5 deploy 6 Jan 2027; PR #6 merge & deploy 6–20 Jan 2027, setelah review manusia (#98b) dan semua gerbang terisi.
> Pembekuan perubahan 23 Des 2026 – 5 Jan 2027: perbaikan audit dikerjakan di branch tanpa merge.

## 1. Urutan rilis terhadap foto akrual Januari (R6-A6, temuan A-08)

**PR #6 wajib live sebelum pembekuan foto akrual Januari 2027 pertama (tutup buku Januari).** B-11 (#89) mengubah keluaran mesin untuk sebagian
invoice < 2027; foto yang dibekukan oleh versi PR #5 saja akan gagal diverifikasi setelah PR #6 dipasang.

Pagar yang dipilih: **peringatan di halaman Tutup Buku** sampai PR #6 live (lihat §6), bukan penolakan teknis di `freezeAccrualMonth`/`closePeriod`
— kode PR #5 yang terpasang lebih dulu tidak dapat mengetahui versi berikutnya, sehingga pagar teknis hanya mungkin di PR #5 itu sendiri.

## 2. Perubahan yang terasa bagi pengguna / integrasi

| Perubahan | Siapa yang merasakan | Rujukan |
|---|---|---|
| `POST /api/credit-notes` **wajib** `requestKey` (UUID); tanpa itu **422** "ID permintaan wajib dikirim (requestKey) …". Layar selalu mengirimnya; integrasi API (saat ini tidak ada) wajib menyesuaikan | Integrasi | P2 C-03, #93 |
| Aplikasi **menolak start** bila `APP_TIMEZONE` diisi selain `Asia/Jakarta` (kosong = Asia/Jakarta) | Administrator | P1 B-17 |
| Staf Administrasi Keuangan mendapat **403** saat mengubah **nama/NPWP** pemasok yang sudah punya tagihan disetujui (kontak, alamat, catatan tetap boleh) | Staf | P1 K-14, #81 |
| Halaman **Jurnal** terbuka dengan **buku akrual** sebagai bawaan untuk rentang ≥ 1 Jan 2027; buku kas tetap dapat dipilih | Semua | P2 C-11, #92 |
| Dashboard: tile **Pendapatan diakui (akrual)** & **Pendapatan diterima di muka**, garis tren ketiga | FM, Administrator | WP-11, #94 |
| Lonceng **"program berakhir"** (bulan terlama yang belum ditutup, baris ≥ Rp500.000) dan saringan daftar invoice "program berakhir" | FM, Administrator | WP-11, #95 |
| Notifikasi push baru: `bill.pending` (tagihan pemasok menunggu persetujuan), `creditnote.submitted` (nota kredit diajukan) | Penyetuju | WP-11, P2 B-12 |
| Daftar periksa tutup buku: I-4, I-5, I-7 sebagai **PERINGATAN**; hash saldo awal akrual dihitung ulang saat tutup buku/bekukan (WAJIB) | FM | P1 B-07/B-08, #88 |
| Laporan **Neraca Saldo basis akrual** menampilkan status "Seimbang" | Semua | B-18 |
| Ekspor **Daftar Invoice**: kolom baru **Nota Kredit** dan **Sisa setelah Nota Kredit** ditambahkan **di akhir baris** (urutan kolom lama tidak bergeser) | Pengguna ekspor | P1 B-13, R6-A3 |
| Alasan nota kredit (dan alasan pembatalannya) minimal 5 karakter, dijaga juga di database | FM | P2 C-04 |
| Panduan pengguna bab 23–28 (PDF tiga peran), lembar UAT Januari 2027, smoke test laporan akrual | Semua | WP-12 |

## 3. Daftar perubahan per gelombang

**P1 (audit buku akrual, 15–17 Des):**
B-09 benchmark & optimasi pemuat (hasil identik); B-06 satu pemeriksa silang neraca akrual/kunci saldo awal/tutup buku; B-07 jembatan laba per
sumber + I-7; B-08 hash saldo awal di tutup buku; B-16 pesan trigger tidak lagi 500; B-13 sisa setelah nota kredit (lonceng, dashboard, daftar,
ekspor); K-14 salinan nama/NPWP pemasok di tagihan; B-17 zona waktu wajib Asia/Jakarta; P-05 … P-13 (pemeriksa independen, test tajam, uji mutasi
dapat diulang); B-11 PPN pembayaran yang dilewati buku kas selesai di saldo awal (#89); B-18 mode konfigurasi produksi (test & E2E), mutan baru,
cakupan cabang.

**P2 (17 Des):** C-02/C-04 pagar DB rencana pengakuan & alasan nota kredit; C-03 idempotensi nota kredit (#93); C-05 badan route seragam;
C-07 kode akun sub-buku terpusat; C-08 jurnal per fase; C-09/C-10 materialitas & jatuh tempo di tutup buku; C-11 bawaan Jurnal akrual (#92);
C-12 pembatalan setelah tanggal laporan; C-13 label selisih PPN nota kredit (#91); C-14 diagnostik bayar setelah batal; C-15 matriks peran nota
kredit; C-16 daftar periksa hanya-baca untuk Staf; C-18 urutan kode akun pada hash foto; B-12 push nota kredit.

**WP-11 (19 Des):** dashboard buku akrual (#94), lonceng program berakhir (#95), push `bill.pending`.

**WP-12 (20 Des):** panduan bab 23–28 + PDF, lembar UAT Januari 2027, smoke test laporan akrual.

**Perbaikan audit PR #6 (R6-A1 … R6-A7, R6-B1 … R6-B9):** status per paket di [`INSTRUKSI-PERBAIKAN-PR6.md`](INSTRUKSI-PERBAIKAN-PR6.md) dan
laporan audit §7.

## 4. Migrasi baru (3, semua aditif)

| Migrasi | Isi |
|---|---|
| `20261216000000_vendor_bill_vendor_snapshot` | K-14: salinan nama/NPWP pemasok pada tagihan yang disetujui (diisi dengan data pemasok terkini) |
| `20261217000000_p2_db_guards` | C-02/C-04: trigger rencana pengakuan (kunci buku bersama, seq 1 = tanggal invoice); CHECK alasan nota kredit ≥ 5 karakter |
| `20261217000100_p2_c03_creditnote_tombstone` | C-03: cakupan tombstone `CREDIT_NOTE` (pelonggaran CHECK `request_tombstones_scope`, #93) |

## 5. Langkah pra-deploy

Ikuti [`DEPLOYMENT.md`](DEPLOYMENT.md) §7.4 blok **0. Pra-deploy** (R6-A2): cek PPN inklusif, lalu empat skrip `scripts/sql/pra-deploy-*.sql`
**setelah migrasi PR #5 dan sebelum migrasi PR #6** (C-18 = penghenti keras). Deploy gabungan 6 Jan: urutan dua tahap di blok itu.

## 6. Status pagar urutan rilis (R6-A6)

| Pagar | Status |
|---|---|
| Peringatan di halaman Tutup Buku sampai PR #6 live | Dicatat di runbook §7 dan catatan ini; Finance Manager **tidak** membekukan foto akrual Januari sebelum PR #6 live (gerbang 9–10 di lembar gerbang) |

## 7. Pengesahan (#96) — diisi oleh pengesah, bukan developer

| Peran | Nama | Yang disahkan | Tanggal | Paraf |
|---|---|---|---|---|
| Akuntan | Alfina Nur Atika | Angka P0-1 (#83), #89 | | |
| Konsultan pajak | Nur Sahbir Khan | #89, #91, kebijakan PPN inklusif (#85) | | |

Tenggat pengesahan tertulis: **15 Jan 2027** (#96).
