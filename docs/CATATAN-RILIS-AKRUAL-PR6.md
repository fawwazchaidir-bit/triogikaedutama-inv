# Catatan Rilis — Buku Akrual PR #6 (P1, P2, WP-11, WP-12)

> **Dasar:** [`AUDIT-PR6-AKRUAL-2026-12-20.md`](AUDIT-PR6-AKRUAL-2026-12-20.md), [`INSTRUKSI-PERBAIKAN-PR6.md`](INSTRUKSI-PERBAIKAN-PR6.md),
> keputusan #88–#98 ([`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md)). Rilis sebelumnya (PR #5): [`CATATAN-RILIS-AKRUAL-P0.md`](CATATAN-RILIS-AKRUAL-P0.md).
> Runbook: [`DEPLOYMENT.md`](DEPLOYMENT.md) §7.4 · gerbang: [`GERBANG-RILIS-JANUARI-2027.md`](GERBANG-RILIS-JANUARI-2027.md).
> **Jadwal (#97):** PR #5 deploy 6 Jan 2027; PR #6 merge & deploy 6–20 Jan 2027, setelah review manusia (#98b) dan semua gerbang terisi.
> Pembekuan perubahan 23 Des 2026 – 5 Jan 2027: perbaikan audit dikerjakan di branch tanpa merge.

## 1. Urutan rilis terhadap foto akrual Januari (R6-A6, temuan A-08)

**PR #6 wajib live sebelum pembekuan foto akrual Januari 2027 pertama (tutup buku Januari).** B-11 (#89) mengubah keluaran mesin untuk sebagian
invoice < 2027; foto yang dibekukan oleh versi PR #5 saja akan gagal diverifikasi setelah PR #6 dipasang.

~~Pagar yang dipilih: **peringatan di halaman Tutup Buku** sampai PR #6 live (lihat §6), bukan penolakan teknis di `freezeAccrualMonth`/`closePeriod`
— kode PR #5 yang terpasang lebih dulu tidak dapat mengetahui versi berikutnya, sehingga pagar teknis hanya mungkin di PR #5 itu sendiri.~~
(dikoreksi R6-A6: nama fungsi yang benar `freezeAccrualPeriod`; peringatan di halaman Tutup Buku yang ditulis di PR #6 baru tampil setelah PR #6
live, sehingga tidak berguna sebagai pagar.)

**Pagar yang dipakai: prosedural dan berbasis kalender**, karena pagar teknis hanya mungkin di kode PR #5 sendiri (kode PR #5 tidak mengetahui versi
berikutnya; mengubah PR #5 butuh keputusan CEO, #98):
- Foto akrual Januari 2027 dibuat saat **bulan Januari ditutup** (tutup buku bulan ≥ `S` setelah saldo awal akrual dikunci wajib berfoto akrual —
  `closePeriod` di `periods.ts`, `freezeAccrualPeriod` di `accrual-periods.ts`). Bulan Januari **paling cepat ditutup 1 Februari 2027 WIB** (`periodHasEnded`:
  hari terakhir bulan harus sudah lewat), dan foto mensyaratkan buku kas bulan itu sudah tertutup.
- Jadwal #97 (PR #6 live 6–20 Jan 2027) berada **sebelum** tanggal itu. Bila deploy PR #6 tergeser melewati 31 Jan 2027, Finance Manager
  **menunda tutup buku Januari** sampai PR #6 live — dicatat sebagai gerbang 11 di [`GERBANG-RILIS-JANUARI-2027.md`](GERBANG-RILIS-JANUARI-2027.md).
- Bila foto Januari terlanjur dibekukan oleh versi PR #5: `db:reconcile` butir 11 melaporkan foto tidak cocok dengan hitung ulang setelah PR #6
  dipasang. Penanganannya (buka kembali periode dan bekukan ulang) memerlukan persetujuan Finance Manager + Administrator.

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
| Ekspor **Daftar Invoice** (halaman Invoice) dan laporan **Daftar Invoice** (modul Laporan, CSV/Excel): kolom baru **Nota Kredit** dan **Sisa setelah Nota Kredit** ditambahkan **di akhir baris** (urutan kolom lama tidak bergeser). Catatan: laporan **Piutang**/jatuh tempo memuat kolom nota kredit sejak PR #5 ~~(tidak diubah)~~ — sejak P6-8 juga **di akhir baris** (sesudah "Umur Piutang"), sehingga urutan kolom lama sama dengan sebelum PR #5 **pada deploy gabungan**. Pada jalur PR #5 sendiri (`7a7d490`), kolom bergeser 6 Jan lalu kembali saat PR #6 — ~~usulan **U-5** menunggu CEO~~ **U-5 opsi A disetujui CEO 22 Des 2026** (paket PR #5 tidak diubah; pengguna ekspor diberi tahu, lihat `CATATAN-RILIS-AKRUAL-P0.md` §4) | Pengguna ekspor | P1 B-13, R6-A3 |
| Daftar periksa tutup buku: PERINGATAN baru **I-8 sub-buku PPN keluaran** (`accrual-vat-subledger`) dan **selisih PPN setelah nota kredit > Rp1** (`accrual-vat-residual`); neraca akrual: baris pemeriksaan silang **PPN keluaran 2-1210**; Rekonsiliasi Laba: baris **Selisih PPN di luar pembulatan**; `db:reconcile`: I-8 = galat, selisih > Rp1 = galat ~~(peringatan bila invoice punya pembayaran sebelum buku akrual)~~ (P6-2: selalu galat; keterangan menyebut PPN pembayaran lama) | FM, Administrator | R6-A1, R6-A5 |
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

**Perbaikan audit PR #6 (R6-A1 … R6-A7, R6-B1 … R6-B9):** status Bagian A di §3a; ~~Bagian B menyusul (≤ 15 Jan 2027)~~ Bagian B di §3b (21 Des 2026). Instruksi:
[`INSTRUKSI-PERBAIKAN-PR6.md`](INSTRUKSI-PERBAIKAN-PR6.md).

## 3a. Status perbaikan audit Bagian A (R6-A1 … R6-A7) dan penyimpangan dari teks instruksi

| Paket | Status | Penyimpangan / tafsiran (dicatat terbuka) |
|---|---|---|
| R6-A1 | Selesai | (1) "Sumber lain = 0" ditafsirkan: baris 2-1210 dari entri kas / jurnal manual / transfer / saldo awal kas = **cermin buku kas** (setoran PPN sah); sumber akrual lain = 0. Bagian saldo awal juga memuat `opening:transfer` (pindahan saldo 2-1210 buku kas). Toleransi 0 (residu C-13 berasal dari PPN pembayaran buku kas, tidak dari baris akrual). (2) Test integrasi "buku dirusak lewat SQL" diganti perusakan **keluaran mesin** (`vi.mock`): data rusak lewat SQL dibaca mesin dan ekspektasi sekaligus sehingga tidak dapat memicu I-8; I-8 menangkap salah posting mesin. Jalur galat → kode keluar `db:reconcile` dibuktikan test lama `accrual-reconcile-running`. (3) I-8 menjumlah per sumber — salah atribusi antar-dokumen dalam sumber yang sama tidak terdeteksi (batas rancangan). Rincian: ARCHITECTURE §10m |
| R6-A2 | Selesai | Contoh test instruksi "batal 23.30 WIB, bayar keesokan harinya → kosong" bertentangan dengan mesin (tanggal batal WIB = hari itu, bayar keesokan harinya = melanggar). Test memakai kasus itu sebagai **melanggar**, dan kasus kosong "batal 00.30 WIB, bayar hari itu" |
| R6-A3 | Selesai | Usulan U-1 (#17) menunggu CEO |
| R6-A4 | Selesai | Jejak cakupan lain → `REQUEST_KEY_MISMATCH` (ditolak, bukan diterima) karena kunci primer jejak tunggal per ID. Usulan U-2 (C-18) menunggu CEO |
| R6-A5 | Selesai | Selisih ≤ Rp1 berlaku untuk kedua tanda, mengikuti teks instruksi. ~~Selisih > Rp1 pada invoice yang punya pembayaran sebelum tanggal mulai buku akrual = **peringatan** reconcile (kemungkinan PPN pembayaran lama), bukan galat rilis~~ (dikoreksi P6-2, audit 21 Des: selisih > Rp1 **selalu galat**; pada invoice berpembayaran sebelum S keterangannya menyebut kemungkinan PPN pembayaran lama. Penurunan menjadi peringatan diajukan sebagai **usulan U-3**, menunggu CEO) |
| R6-A6 | Selesai | Pagar **prosedural & kalender** (opsi peringatan di halaman Tutup Buku tidak berguna karena baru tampil setelah PR #6 live); §1 |
| R6-A7 | Selesai | Kolom isian saja; tidak diisi developer |

Perbaikan lanjutan atas audit 21 Des ([`AUDIT-PR6-PR7-PR8-2026-12-21.md`](AUDIT-PR6-PR7-PR8-2026-12-21.md) temuan P6-1 … P6-6): runbook mengambil
skrip pra-deploy dari commit rilis PR #6 (blok 0.0); selisih PPN > Rp1 selalu galat (usulan U-3); panduan & lembar UAT mengikuti I-8; test smoke
akrual dipisah ke spesifikasi baru; test I-8 memeriksa kode keluar `db:reconcile`; redaksi gerbang 2. Status: lampiran D laporan audit itu.

## 3b. Status perbaikan audit Bagian B (R6-B1 … R6-B9)

| Paket | Status | Catatan / penyimpangan (dicatat terbuka) | Commit |
|---|---|---|---|
| R6-B1 | Selesai | 7 file lama ikut mode S aktif dengan penyesuaian berbatas mode (U-4: perluasan #90(b), **disetujui CEO, nomor keputusan dicatat sesi audit**); 2 test di-skip beralasan (bayar ulang sesudah refund ≥ S ditolak K-11/#72). Dari ±151 test itu: **151 berjalan, 2 skip** (sebelumnya 29 gagal bila diikutkan). Mode ketiga **prestart** (S = 2027-01-01, hari ini < S) + `r6-b1-prestart.test.ts` (11 test, semua mode). Jumlah per mode di bawah | `9c10c03`, `3a807e8` |
| R6-B2 | Selesai | Runner: mati hanya karena assertion (AssertionError / galat baku matcher `expect`); crash/timeout/invalid terpisah; mutan SQL (9) diterapkan ke DB test lalu dipulihkan; pemulihan sesudah kill keras. **57/57 mati karena assertion, head `d8e673e`** (laporan `scripts/mutation/out/report.json`). Job `.github/workflows/mutation.yml` (mingguan/manual/PR) | `ed80006`, `3a807e8`, `d8e673e` |
| R6-B3 | Selesai | Indeks parsial + saringan ≤ 92 hari → 422; tanggal yang tidak ada di kalender → 422 (temuan review) | `955e67d`, `3a807e8` |
| R6-B4 | Selesai | Opsi "samakan urutan": `lockInvoice` mengambil `books_lock` bersama sebelum baris invoice (semua pemanggil lewat helper itu) | `c3a32d7` |
| R6-B5 | Selesai | `credit_notes_reason_min5` / `credit_notes_cancel_reason_min5` → 422 per kolom | `d7a86f5`, `850dae6` |
| R6-B6 | Selesai | Dashboard: izin & masukan di dalam `try`; teks tile 4-1900 bertanda; katalog notifikasi menjelaskan #87 | `0a46015` |
| R6-B7 | Selesai | Satu angka cakupan (run CI di bawah): **statements 99,93% · cabang 99,49% (1.174/1.180) · fungsi 100% · baris 100%** — sama di PR #6, catatan ini, `vitest.config.mts`, ARCHITECTURE 10m-2 | `30d0cfe` |
| R6-B8 | Selesai | Ekspektasi kaki PPN R3c dari baris saldo awal b1 (+ fakta akun dibuka ≤ S, batal < S). ~~Dibatasi `vatSettled` b1~~ (dikoreksi review: angka neto setelah refund < S memberi I-7 palsu pada rantai refund → pembalikan refund → pembalik salah catat; batas dihapus, test rantai). Mutan predikat mesin → pemeriksa gagal | `518ce9a`, `3a807e8` |
| R6-B9 | Selesai | Riwayat tidak di-rewrite (`24301b6`, `c4f591c`); deskripsi PR #6 diperbarui (WP-12, rujukan audit & instruksi, catatan squash) | — |

**Verifikasi (CI lokal penuh, replika `ci.yml` pada DB kosong, head `3a807e8`; GitHub Actions tidak berjalan karena billing):**

| Langkah | Hasil |
|---|---|
| lint · typecheck | ok (4 warning lama) |
| Unit + integrasi + cakupan (mode biasa) | 156 file / **1.617 test** lulus; cakupan seperti R6-B7 |
| Konfigurasi produksi — S aktif (`test:prod-config`) | **96 file / 1.059 test** (1.057 lulus, 2 skip beralasan) — sebelumnya 81 file / 876 |
| Konfigurasi produksi — prestart (`test:prod-config:prestart`) | **97 file / 1.060 test** lulus |
| Build · E2E · E2E konfigurasi produksi | ok · **140** · **119** lulus |
| Uji mutasi (head `d8e673e`, hanya `run.ts` + dokumen sesudah `3a807e8`) | **57/57** mati karena assertion |
| `db:reconcile` (DB pengembangan) | bersih |

Review adversarial read-only atas diff Bagian B: 5 temuan terkonfirmasi, semua diperbaiki di `3a807e8`.

## 4. Migrasi baru (~~3~~ 4, semua aditif)

| Migrasi | Isi |
|---|---|
| `20261216000000_vendor_bill_vendor_snapshot` | K-14: salinan nama/NPWP pemasok pada tagihan yang disetujui (diisi dengan data pemasok terkini) |
| `20261217000000_p2_db_guards` | C-02/C-04: trigger rencana pengakuan (kunci buku bersama, seq 1 = tanggal invoice); CHECK alasan nota kredit ≥ 5 karakter |
| `20261217000100_p2_c03_creditnote_tombstone` | C-03: cakupan tombstone `CREDIT_NOTE` (pelonggaran CHECK `request_tombstones_scope`, #93) |
| `20261222000000_r6b3_program_end_index` | R6-B3: indeks parsial tanggal selesai program (baris PROGRAM) untuk lonceng & saringan "program berakhir"; saringan dibatasi ≤ 92 hari (422) |

## 5. Langkah pra-deploy

Ikuti [`DEPLOYMENT.md`](DEPLOYMENT.md) §7.4 blok **0. Pra-deploy** (R6-A2): cek PPN inklusif, lalu empat skrip `scripts/sql/pra-deploy-*.sql`
**setelah migrasi PR #5 dan sebelum migrasi PR #6** (C-18 = penghenti keras). Deploy gabungan 6 Jan: urutan dua tahap di blok itu.

## 6. Status pagar urutan rilis (R6-A6)

| Pagar | Status |
|---|---|
| ~~Peringatan di halaman Tutup Buku sampai PR #6 live~~ (dikoreksi R6-A6, lihat §1) | — |
| Prosedural & kalender: PR #6 live sebelum tutup buku Januari (paling cepat 1 Feb 2027); FM menunda tutup buku Januari bila PR #6 belum live | Dicatat di DEPLOYMENT §7.4a & §7.5 dan catatan ini; gerbang **11** di lembar gerbang (PR #6) |

## 7. Pengesahan (#96) — diisi oleh pengesah, bukan developer

| Peran | Nama | Yang disahkan | Tanggal | Paraf |
|---|---|---|---|---|
| Akuntan | Alfina Nur Atika | Angka P0-1 (#83), #89 | | |
| Konsultan pajak | Nur Sahbir Khan | #89, #91, kebijakan PPN inklusif (#85) | | |

Tenggat pengesahan tertulis: **15 Jan 2027** (#96).
