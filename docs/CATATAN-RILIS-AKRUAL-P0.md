# Catatan Rilis — Buku Akrual + Perbaikan P0 Audit (Desember 2026)

> **Dasar:** [`INSTRUKSI-P0-AUDIT-AKRUAL.md`](INSTRUKSI-P0-AUDIT-AKRUAL.md), [`AUDIT-BUKU-AKRUAL-2026-12-08.md`](AUDIT-BUKU-AKRUAL-2026-12-08.md),
> keputusan K-9 … K-14 ([`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §1b). Runbook: [`DEPLOYMENT.md`](DEPLOYMENT.md) bagian "Rilis buku akrual (Desember 2026)".
> **Status kode:** P0-1 … P0-8 selesai 15 Desember 2026 (branch `claude/wonderful-archimedes-hj018u`, satu commit per paket, awalan `P0-n:`).

## 1. Isi rilis P0

| Paket | Temuan / keputusan | Yang berubah | Migrasi |
|---|---|---|---|
| P0-1 | A-01 · K-9 | Pembalik jurnal manual kas bertanggal ≥ S atas jurnal < S → di buku akrual kaki 1-1300, 2-1100, dan seluruh kaki laba rugi dialihkan ke 3-2100 (koreksi saldo awal, aturan R10a). Jembatan laba: baris "Koreksi periode lalu". Wizard saldo awal: teks SOP K-9. Buku kas tidak berubah. | — |
| P0-2 | B-04 | Mesin akrual tidak lagi menjatuhkan laporan atas data bisnis yang tidak sah: menjadi **diagnostik** (perlakuan aman terdokumentasi). Tutup buku: butir WAJIB baru `accrual-diagnostics`. Laporan akrual: spanduk "Data perlu ditinjau: N masalah" (layar + CSV/Excel/PDF). Trigger baru: nominal jadwal prabayar ≥ bagian yang sudah dibebankan; tautan bayar tagihan ≤ total pada setiap tanggal. | `20261215000000_p0_prepaid_bill_link_guards` |
| P0-3 | B-03 | Flag sesi `fms.credit_note_backfill` saja tidak lagi cukup untuk menerbitkan/membatalkan nota kredit di bulan tertutup; hanya nota kredit refund yang sah (tanggal = refund, refund sudah ada sebelumnya). | `20261215000100_p0_credit_note_backfill_gate`, `20261215000300_p0_credit_note_backfill_subxact` |
| P0-4 | B-05 | `db:reconcile` butir 12: buku akrual berjalan diperiksa invarian I-1…I-6 per akhir bulan S … bulan berjalan + hari ini. | — |
| P0-5 | B-12 | Lonceng "nota kredit menunggu persetujuan" untuk penyetuju. | — |
| P0-6 | B-10 · K-13 (cabang A) | Pajak "harga sudah termasuk PPN" (INCLUSIVE) ditolak untuk invoice bertanggal ≥ 1 Jan 2027 (service + trigger + form). | `20261215000200_p0_inclusive_tax_block` |
| P0-7 | K-11 · C-06 | Pesan galat pembayaran setelah nota kredit menyebut sisa & langkah SOP K-11; pembalikan refund menyebut nota kredit penghalang; wizard saldo awal "Hubungi Administrator". | — |
| P0-8 | A-02 · K-10 · K-14 | Runbook deploy, smoke test basis akrual, lembar ringkas per peran, sinkron dokumen, status temuan audit. | — |

## 2. P0-6 langkah 0 — pemeriksaan PPN inklusif (K-13)

Pemeriksaan hanya-baca: **`npm run db:audit-ppn-inklusif`** (mencetak keputusan cabang A/B; kode keluar 0 = A, 3 = B) atau `scripts/sql/audit-ppn-inklusif.sql`.
Tindakan: **Administrator menjalankan `npm run db:audit-ppn-inklusif` pada produksi paling lambat 16 Des 2026 pagi; Finance Manager membaca dan mencatat hasilnya.** Tenggat awal 12 Des 2026 **terlewat** (dicatat apa adanya). (Keputusan #84.)
Cabang B → laporkan ke CEO hari itu juga. Konfigurasi pajak INCLUSIVE yang masih aktif → nonaktifkan di Pengaturan → Pajak.

| Database | Invoice terbit berpajak INCLUSIVE | Konfigurasi pajak INCLUSIVE | Dijalankan |
|---|---|---|---|
| `trilogika_dev` (pengembangan) | 0 | 0 | 15 Des 2026, developer |
| `trilogika_upgrade` (salinan uji upgrade) | 0 | 0 | 15 Des 2026, developer |
| **Produksi** | _diisi Finance Manager_ | _diisi Finance Manager_ | ~~**wajib sebelum deploy produksi**~~ (tenggat diganti, #97) → **wajib sebelum deploy 6 Jan 2027** |

**Produksi — isian pelaksanaan (R6-A7, G-3; diisi Administrator/Finance Manager, bukan developer):**

| Dijalankan oleh | Tanggal | Hasil (cabang A / B) | Jumlah invoice terbit INCLUSIVE | Konfigurasi INCLUSIVE aktif | Dicatat oleh (FM) | Paraf |
|---|---|---|---|---|---|---|
| | | | | | | |

Hasil pada DB pengembangan/uji konsisten dengan **cabang A** (dikerjakan di P0). Pemeriksaan resmi atas data produksi tetap tanggung jawab Finance
Manager (tenggat K-13: 12 Des 2026) — bila ternyata ada invoice 2026 berpajak INCLUSIVE, laporkan ke CEO: cabang B (P1, sebelum tutup buku Januari 2027).

## 3. Pengecualian aturan main yang dicatat

- **§2.4 (test lama diubah) — keputusan #82 (15 Des 2026); persetujuan teknis oleh reviewer PR #5** — dua assertion integrasi yang menegaskan buku akrual *gagal disusun* pada data rusak lewat SQL diubah ke perilaku
  P0-2 (buku tersusun + diagnostik): `report-accrual-round1.test.ts` dan `accrual-period-round1.test.ts`. Rincian di RENCANA §2. Assertion `toThrow`
  mesin di test unit lama **tidak** diubah (mode bawaan mesin tetap melempar dengan pesan yang sama; produksi memakai mode diagnostik).
- **K-12 (trigger baru pada tabel lama)** — `invoices_zz_inclusive_tax` (P0-6) ditambahkan ke daftar pengecualian RENCANA §2. Trigger P0-2/P0-3 berada
  pada tabel modul akrual (bukan tabel lama).

## 4. Catatan untuk pimpinan / akuntan

1. **P0-1, angka 3-2100 pada skenario lampiran A — keputusan #83: perilaku K-9 dipertahankan; menunggu pengesahan akuntan.**
   Kalimat instruksi "3-2100 bertambah 500.000" diralat menjadi "Db 500.000 & Kr 500.000, bersih 0". Alasannya — saldo awal akrual (R0) sudah
   menetralkan jurnal keliru 2026, sehingga pembaliknya di 2027 harus berdampak nol:

   | | Tanpa jurnal keliru | Dengan jurnal keliru 2026 (Dr 1-1300 / Kr 4-2100 500.000) |
   |---|---|---|
   | Laba 2026 yang masuk 3-2100 | 0 | +500.000 |
   | Reset 1-1300 ke sub-buku invoice (Rp1.000.000) lawan 3-2100 | +1.000.000 | +500.000 (dari 500.000 ke 1.000.000) |
   | **3-2100 per 1 Jan 2027** | **+1.000.000** | **+1.000.000** |
   | Pembalik 10 Jan 2027 di buku akrual (K-9) | — | Db 3-2100 500.000 (ex 4-2100) & Kr 3-2100 500.000 (ex 1-1300) = **0** |

   Menaikkan 3-2100 sebesar 500.000 justru menghitung koreksi dua kali. Hasil akhir yang dibuktikan test: 1-1300 = 1.000.000 (= sub-buku), laba
   Januari 2027 = 0, I-1…I-6 lulus (`tests/unit/accrual-prestart-reversal.test.ts`, `tests/integration/accrual-prestart-reversal.test.ts`).

   **Pengesahan akuntan (diisi saat UAT 16–17 Des 2026):**  ☐ setuju  ☐ tidak setuju — catatan: ______________________
   Nama: ~~______________________~~ **Alfina Nur Atika** (pengesah akuntan, #96)  Tanggal: ____________  Paraf: ________

2. **Migrasi akrual = 12** (laporan audit menyebut 13) + 4 migrasi P0 = 16 migrasi untuk rilis ini.
3. ~~Aturan buku akrual aktif **otomatis** 1 Januari 2027 00.00 WIB~~ (redaksi keliru; koreksi: laporan audit P0, P-04) → Aturan buku akrual pada invoice (periode program wajib, pajak inklusif ditolak) berlaku untuk **invoice bertanggal ≥ 1 Januari 2027**, **segera setelah deploy** — termasuk invoice bertanggal Januari yang dibuat pada Desember. Aturan yang bergantung pada tanggal transaksi lain (jurnal kas ke 1-1300/2-1100, nota kredit otomatis dari refund, dst.) berlaku untuk transaksi bertanggal ≥ 1 Januari 2027. `accrualStartDate` diisi migrasi; `APP_TIMEZONE` wajib `Asia/Jakarta`. Daftar invoice terdampak sebelum deploy: `scripts/sql/pra-deploy-invoice-2027.sql`.

4. **Pengguna ekspor laporan Piutang / Invoice Jatuh Tempo (CSV/Excel) — U-5 opsi A, disetujui CEO 22 Des 2026.** Rilis ini (paket `7a7d490`)
   menambahkan kolom **Nota Kredit** dan **Sisa setelah Nota Kredit** sesudah kolom *Sisa Tagihan*, sehingga *Hari Terlambat* dan *Umur Piutang*
   bergeser ke kolom 10–11. Saat PR #6 di-deploy (6–20 Jan 2027), kedua kolom baru pindah ke **akhir** baris dan *Hari Terlambat*/*Umur Piutang*
   kembali ke kolom 8–9 (urutan sebelum rilis ini). Lembar atau makro Excel yang membaca posisi kolom perlu disesuaikan pada kedua tanggal itu;
   pada deploy gabungan 6 Jan urutan kolom lama tidak berubah sama sekali. Angka laporan tidak berubah. Administrator menyampaikan ini kepada FM
   sebelum deploy.

## 5. Hasil verifikasi (developer, 15 Des 2026)

| Pemeriksaan | Hasil |
|---|---|
| Typecheck (`tsc --noEmit`) | bersih |
| Lint | 0 galat (4 peringatan lama di `scripts`/`docs`) |
| `next build` | berhasil |
| Unit + integrasi (`vitest run`, berurutan) | **107 file / 1.385 test lulus** (sebelum perbaikan review: 107 / 1.381) |
| Test emas kas (`cash-golden`) | lulus tanpa memperbarui baseline |
| E2E (`accrual-*`, `credit-notes`, `prepaid`, `vendor-bills`, `invoice-flow`, `smoke`) | 24 lulus |
| Uji mutasi | P0-1 (pengalihan R10a dimatikan → 7 test gagal), P0-2 (pemuat mode ketat; clamp prabayar → throw), P0-3 (fungsi lama; fungsi tanpa perbaikan SAVEPOINT), P0-4 (pelaporan invarian dimatikan), P0-6 (trigger dimatikan; pemeriksaan service dilewati) — semua tertangkap |
| Oracle fuzz | SQL `prepaid_amortized_calc` = mesin untuk 300 jadwal acak; R10a 300 skenario dengan oracle pemetaan ulang |
| `db:reconcile` | bersih pada DB uji, dev, dan upgrade (upgrade: 2 peringatan lama yang sudah ada sebelum rilis — pembayaran belum dialokasikan & pembayaran sebelum saldo awal akun) |
| Waktu `db:reconcile` (fixture test emas) | sebelum 1,08–1,27 dtk; sesudah 1,13–1,32 dtk; butir 12 ±70 ms untuk 11,5 bulan buku akrual (< 2×) |
| Review adversarial kode P0 | 4 temuan nyata diperbaiki (celah SAVEPOINT P0-3, urutan pesan mode ketat, diagnostik di wizard saldo awal, pesan panel jadwal) |

### 5a. Inventaris `throw` mesin akrual setelah PA-1 (audit P0, P-01)

`grep -n "throw new Error" src/lib/accounting/accrual/` per 15 Des 2026. Kategori: **(a)** kesalahan konfigurasi/pemrograman (boleh `throw`);
**(b)** data bisnis yang sudah disaring sebelumnya dalam mode diagnostik (penyaringnya disebut).

| Lokasi | Pesan | Kategori |
|---|---|---|
| `adjustments.ts:74`, `bills.ts:66`, `prepaid.ts:72`, `types.ts:182` | sink bawaan mode ketat (`throw new Error(issue.message)`) | (b) — mode diagnostik memakai `issueSink(true, …)`: dicatat, tidak dilempar |
| `allocation.ts:15` | Alokasi memerlukan minimal satu baris | (b) — `derive.ts` memeriksa invoice tanpa baris lebih dulu → `INVOICE_INVALID` |
| `allocation.ts:16, 39, 43` | nilai negatif / DPP negatif / diskon tambahan di luar rentang | (b) — `dppPerLine` dipanggil di dalam `try` `derive.ts` → `INVOICE_INVALID` |
| `allocation.ts:54` | DPP nota kredit negatif | (b) — `noteProblem` (`derive.ts`) menolak `amount < vat` → `CREDIT_NOTE_INVALID` |
| `derive.ts:64`, `opening.ts:71, 155, 162` | akun sistem / PPN masukan / beban dibayar di muka tidak ada di bagan akun | (a) konfigurasi bagan akun (pemuat memeriksa akun sistem lebih dulu → 409) |
| `derive.ts:130` | Jurnal akrual tidak seimbang | (b) — `invalidAccrualJournal` (Σ debit = Σ kredit, PA-1) menyaring jurnal penyesuaian; jurnal lain seimbang menurut konstruksi (a) |
| `derive.ts:145` | Invoice tanpa baris | (b) — dilempar di dalam `try` lalu dicatat `INVOICE_INVALID` |
| `derive.ts:245, 300, 301` | nota kredit batal sebelum terbit / setelah invoice batal | (b) — `noteProblem` (`derive.ts`) → `CREDIT_NOTE_INVALID` |
| `derive.ts:375` | entri tertaut tagihan sekaligus berjadwal | (b) — hanya cabang mode ketat; mode diagnostik menyaring → `PREPAID_AND_BILL_LINKED` |
| `recognition.ts:39, 107` | segmen / urutan segmen pengakuan tidak valid | (a) asersi internal urutan mesin |

**P-11 (P1):** uji mutasi kini dapat diulang: `npm run test:mutation` (`scripts/mutation/mutants.json` + `run.ts`; garis dasar target harus lulus, setiap mutan harus membuat targetnya gagal, berkas selalu dipulihkan). Hasil 16 Des 2026: 7/7 mutan mati (P0-1 R10a, PA-1, B-06, B-08, P-05, K-14, B-17).

Uji mutasi PA-1 (pemeriksaan keseimbangan di `invalidAccrualJournal` dimatikan) → **gagal**: `accrual-diagnostics.test.ts` (unit) "Dr 5-1100 100 / Cr 2-1400 90 …" dan "fuzz 600 jurnal acak …", serta (integrasi) "laporan tetap tampil dengan spanduk, tutup buku gagal pada accrual-diagnostics, db:reconcile keluar 1".

Belum dilakukan di sini (gerbang K-10): `db:reconcile` pada **salinan data produksi** di staging, UAT, persetujuan CEO.

## 6. Yang tertunda / di luar P0

Sesuai INSTRUKSI-P0 §6: P1 (≤ 31 Jan 2027) — K-14 snapshot pemasok, B-06 … B-09, B-11, B-13, B-16 … B-18, dan K-13 cabang B bila PPN inklusif
ternyata dipakai; P2 — temuan rendah C-01 … C-19 (kecuali C-06 dan sebagian C-19 yang sudah ditutup), push `creditnote.submitted`/`bill.pending`,
panduan lengkap bab 23–28, UAT paralel Januari. Gerbang rilis K-10 (staging dengan salinan produksi, UAT, merge, deploy, persetujuan CEO) berjalan
menurut INSTRUKSI-P0 §5.
