# Instruksi Perbaikan — Hasil Audit PR #6

> **Dasar:** [`AUDIT-PR6-AKRUAL-2026-12-20.md`](AUDIT-PR6-AKRUAL-2026-12-20.md) (kode temuan A-xx, G-x) dan keputusan CEO 21 Des 2026: #88–#95 (dikonfirmasi), #96–#98 ([`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md), [`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §1d K-19 … K-21).
> **Jadwal (#97):**
> - Pembekuan perubahan 23 Des 2026 – 5 Jan 2027: perbaikan **boleh dikerjakan di branch, tidak di-merge.**
> - PR #5 deploy 6 Jan 2027.
> - PR #6 merge & deploy 6–20 Jan 2027, wajib sebelum foto akrual Januari pertama dibekukan.
>
> **Tenggat kode:** bagian A selesai **Senin 4 Januari 2027**. Bagian B menyusul paling lambat 15 Jan.
> **Estimasi:** bagian A ±3 hari developer, bagian B ±2 hari.

---

## 1. Aturan main (wajib)

1. Semua aturan [`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §2 tetap berlaku. Buku kas tidak bergeser satu rupiah; test emas kas lulus **tanpa** memperbarui baseline; migrasi hanya aditif.
2. **#98(a): developer tidak mencatat keputusan.** Jangan menulis ke `BUSINESS-DECISIONS.md` atau `RENCANA-AKRUAL.md` §1. Bila butuh keputusan:
   - tulis **"usulan keputusan"** di `docs/USULAN-KEPUTUSAN.md` (pertanyaan, opsi, rekomendasi, dampak);
   - **berhenti** dan tunggu CEO;
   - kerjakan bagian lain sambil menunggu.
3. **#98(c): tidak menambah fitur baru ke PR #6.** Yang boleh hanya perbaikan temuan audit dan dokumen di bawah ini. Fitur baru = branch & PR baru setelah PR #6 di-merge.
4. **#98(b): merge PR #6 hanya setelah review manusia:** Elva Aditya (Finance Manager) untuk alur & angka, Alfina Nur Atika (Administrator) untuk deploy. Siapkan ringkasan review sesuai §5.
5. Jangan menimpa teks laporan audit, instruksi, atau keputusan. Status ditambahkan di kolom/baris status; teks yang dikoreksi **dicoret** dan diberi rujukan.
6. Satu commit per paket. Awalan `R6-A<n>:` untuk bagian A, `R6-B<n>:` untuk bagian B.
7. Deskripsi atau komentar PR **tidak** boleh menyatakan persetujuan CEO selain merujuk nomor keputusan resmi.

---

## 2. Bagian A — wajib sebelum merge PR #6 (tenggat 4 Jan 2027)

| Paket | Temuan | Estimasi |
|---|---|---|
| R6-A1 | A-01 · invarian sub-buku PPN (I-8) | 1 hari |
| R6-A2 | A-02, A-07 · runbook pra-deploy lengkap & skrip C-14 benar | 0,5 hari |
| R6-A3 | A-03 · catatan rilis P1/P2/WP-11/WP-12 + kolom ekspor + #17 | 0,5 hari |
| R6-A4 | A-05 + catatan auditor #90/#93 · lengkapi daftar pengecualian §2 | 0,25 hari |
| R6-A5 | A-09 · residu PPN > Rp1 bukan INFO | 0,25 hari |
| R6-A6 | A-08 · urutan rilis terhadap pembekuan foto akrual | 0,1 hari |
| R6-A7 | G-3/G-4 · data gerbang rilis yang dapat diisi | 0,25 hari |

### R6-A1 · Invarian I-8: sub-buku PPN (A-01)

**Masalah:** salah posting PPN (2-1210 → 4-1100) lolos semua pemeriksaan (reproduksi: laporan audit lampiran A kasus d). I-7(a) setara dengan I-2.

**Lingkup:**

1. **`src/lib/accounting/accrual/invariants.ts`:** tambah `checkVatSubledger` (kode `I-8`). Fungsi ini membandingkan mutasi 2-1210 buku akrual dalam rentang per **sumber** dengan ekspektasi yang dihitung **dari data masukan**, bukan dari baris mesin:

   | Sumber | Ekspektasi |
   |---|---|
   | `INVOICE_ISSUE` | −Σ `tax` invoice terbit dalam rentang (≥ S) |
   | `CREDIT_NOTE` | +Σ `vat` nota kredit terbit dalam rentang; batal = cermin |
   | `INVOICE_CANCEL` | +Σ (`tax` − PPN nota kredit aktif − PPN yang diselesaikan di saldo awal menurut #89) untuk invoice batal dalam rentang |
   | `INVOICE_PAYMENT` / R3c | sesuai aturan R3/R3c yang berlaku (#89) |
   | `ACCRUAL_OPENING` | baris b1/b3 saldo awal |
   | Sumber lain | 0 (baris 2-1210 dari sumber lain = pelanggaran) |

   Selisih per sumber ≠ 0 → pelanggaran. Pengecualian: residu C-13 sampai Rp1 per invoice (#91), yang dilaporkan terpisah.
2. **Penggunaan:**
   - daftar periksa tutup buku: **PERINGATAN** `accrual-vat-subledger` (pola #88);
   - `db:reconcile` butir 12: **galat**;
   - pemeriksaan silang neraca akrual: satu baris "PPN keluaran 2-1210 vs sub-buku".
3. **Dokumentasi:** di komentar `invariants.ts` dan ARCHITECTURE §10m, nyatakan bahwa I-7(a) setara I-2, dan bahwa I-8 adalah pemeriksa PPN.

**Test & kriteria selesai:**

- **Unit:**
  - kelima perusakan di lampiran A laporan audit (a–e) harus memicu minimal satu invarian; kasus **(d) wajib memicu I-8**;
  - buku bersih → 0 pelanggaran.
- **Fuzz:** jalankan I-8 pada fuzz mesin yang ada (≥ 1.000 skenario) → 0 pelanggaran pada buku bersih. Satu perusakan acak PPN per skenario → I-8 terpicu di 100% kasus.
- **Integrasi:** buku nyata dirusak lewat SQL (trigger dimatikan) → tutup buku menampilkan peringatan I-8, `db:reconcile` keluar ≠ 0.
- **Uji mutasi:** tambahkan mutan "kaki PPN R1 ke 4-1100" ke `scripts/mutation/`; mutan harus mati karena **assertion** I-8.

### R6-A2 · Runbook pra-deploy lengkap (A-02, A-07)

1. **`docs/DEPLOYMENT.md` §7.4:** buat blok baru **"0. Pra-deploy — SEBELUM backup & migrasi"** berisi keempat skrip, berurutan:
   1. `pra-deploy-invoice-2027.sql`
   2. `pra-deploy-k14-pemasok.sql`
   3. `pra-deploy-c14-bayar-setelah-batal.sql`
   4. `pra-deploy-c18-kode-akun.sql` — **penghenti keras: bila ada baris, JANGAN deploy.**

   Tambahan:
   - Pindahkan langkah 3a/3b yang sekarang (terletak **setelah** migrasi) ke blok ini.
   - Tulis prasyaratnya: skrip K-14 dan C-14 membaca tabel buku akrual, jadi pada deploy gabungan PR #5 + PR #6 jalankan **setelah migrasi PR #5 dan sebelum migrasi PR #6**. Bila keduanya di-deploy bersamaan pada 6 Jan, rinci urutannya: migrasi PR #5 → skrip pra-deploy → migrasi PR #6.
   - Cantumkan hasil yang diharapkan dan tindakan bila tidak kosong.
2. **`scripts/sql/pra-deploy-c14-bayar-setelah-batal.sql`:**
   - ganti konversi tanggal menjadi `("cancelledAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta')::date` (pola migrasi);
   - bandingkan dengan `GREATEST(tanggal_batal, i."invoiceDate")` (tanggal batal efektif mesin);
   - pastikan tetap `SELECT` saja.

   **Test:** satu test integrasi menjalankan skrip pada data yang menurut mesin **tidak** melanggar C-14 (batal 23.30 WIB, bayar keesokan harinya, invoice dibatalkan sebelum tanggal invoice) → hasil kosong.

### R6-A3 · Catatan rilis & perubahan yang memutus kebiasaan (A-03)

1. **Buat `docs/CATATAN-RILIS-AKRUAL-PR6.md`** dengan isi:
   - daftar perubahan per gelombang (P1, P2, WP-11, WP-12);
   - **bagian khusus "Perubahan yang terasa bagi pengguna/integrasi":**
     - `requestKey` wajib di `POST /api/credit-notes` (422 tanpa itu);
     - aplikasi menolak start bila `APP_TIMEZONE` ≠ `Asia/Jakarta`;
     - Staf mendapat 403 saat mengubah nama/NPWP pemasok yang sudah punya tagihan disetujui;
     - halaman Jurnal berbawaan buku akrual (≥ S);
     - tile dashboard dan lonceng baru;
     - push `bill.pending` / `creditnote.submitted`;
   - 3 migrasi baru;
   - langkah pra-deploy (rujuk R6-A2);
   - kolom pengesahan akuntan (Alfina Nur Atika) dan konsultan pajak (Nur Sahbir Khan), dikosongkan untuk diisi.
2. **Ekspor Daftar Invoice** (`src/server/services/export-invoices.ts:32`): pindahkan kolom **"Nota Kredit"** dan **"Sisa setelah Nota Kredit"** ke **akhir** baris, supaya pembaca CSV berbasis posisi tidak bergeser. Perbarui test ekspor; urutan kolom lama harus identik dengan sebelum PR #5.
3. **Keputusan #17** (zona waktu): **jangan diubah sendiri** (#98a). Tulis usulan di `docs/USULAN-KEPUTUSAN.md`: *"#17 'Ubah APP_TIMEZONE' kini bertentangan dengan B-17 (aplikasi menolak selain Asia/Jakarta). Usulan: kolom 'Cara mengubah' #17 menjadi 'Tidak dapat diubah (B-17); aturan buku akrual di database memakai Asia/Jakarta.'"*

### R6-A4 · Lengkapi daftar pengecualian aturan main (A-05, catatan auditor #90/#93)

Catatan pengecualian di RENCANA §2.2/§2.4 adalah **dokumentasi teknis** yang diwajibkan keputusan #79 dan #90/#93, bukan keputusan baru. Developer boleh menambah baris dengan rujukan nomor keputusannya:

1. **§2.4:** tambahkan `tests/integration/role-matrix.test.ts` (perubahan PR #5: impor + kasus baru) dengan rujukan #90.
2. **§2.2:** tambahkan pelonggaran CHECK `request_tombstones_scope` (migrasi `20261217000100`, tabel lama) dengan rujukan #93.
3. **Perubahan C-18** (urutan hash `period-hash.ts`, dipakai foto buku kas): perubahan ini **belum punya nomor keputusan**. Jangan dicatat sebagai keputusan. Tulis usulan di `docs/USULAN-KEPUTUSAN.md` beserta bukti bahwa hash tersimpan tetap cocok (audit PR #6 §5), lalu tunggu CEO.
4. **Rujukan `finance.spec` `/journals`** yang saat ini menyebut #92: ganti rujukan menjadi #90 (pengecualian test), atau tulis usulan bila #90 tidak mencakupnya.
5. **Layanan:** `cash-entries.ts:197-202` dan `vendor-bills.ts:644-650` menyaring `request_tombstones` dengan `scope` yang sesuai, supaya tidak mencocokkan tombstone nota kredit.

   **Test:** kunci permintaan yang sama dipakai untuk nota kredit yang dihapus, lalu untuk entri kas → entri kas **tidak** ditolak sebagai "dibatalkan".

### R6-A5 · Residu PPN > Rp1 bukan INFO (A-09, catatan auditor #91)

- **`vat-residual.ts`, `db:reconcile`, laporan Rekonsiliasi Laba:** |residu| ≤ Rp1 per invoice tetap berlabel pembulatan (#91). |residu| > Rp1 menjadi:
  - **galat** di `db:reconcile`;
  - **PERINGATAN** di tutup buku;
  - baris "Selisih PPN di luar pembulatan" di laporan (tanpa label "≤ Rp1").
- **Test:** residu 1 → INFO; residu 2 → galat reconcile.

### R6-A6 · Urutan rilis terhadap foto akrual (A-08)

- **`DEPLOYMENT.md` §7 dan catatan rilis PR #6:** *"PR #6 wajib live sebelum **pembekuan foto akrual Januari 2027 pertama** (tutup buku Januari). B-11 (#89) mengubah keluaran mesin untuk sebagian invoice < 2027; foto yang dibekukan oleh versi PR #5 saja akan gagal diverifikasi setelah PR #6 dipasang."*
- **Pagar teknis:** `freezeAccrualMonth` dan `closePeriod` menolak membuat foto akrual bila versi mesin belum mencakup B-11. Bila ini terlalu rumit, cukup **peringatan di halaman Tutup Buku** sampai PR #6 live, dan pilih opsi itu di catatan rilis.

### R6-A7 · Data gerbang rilis yang dapat diisi (G-3, G-4)

Tujuan paket ini menyiapkan **tempat isian**, bukan mengisinya. Developer tidak boleh mengisi atas nama orang lain.

1. **`docs/CATATAN-RILIS-AKRUAL-P0.md` §2, baris Produksi:** tambahkan kolom *Dijalankan oleh / tanggal / hasil (A/B)* untuk cek PPN inklusif. Tenggat baru: **sebelum deploy 6 Jan 2027** (#97).
2. **§4, pengesahan akuntan P0-1:** isi nama pengesah **Alfina Nur Atika** (#96) di kolom nama; centang dan paraf tetap kosong.
3. **Buat `docs/GERBANG-RILIS-JANUARI-2027.md`:** satu tabel untuk PR #5 (6 Jan) dan PR #6 (6–20 Jan), dengan kolom *gerbang / penanggung jawab / tanggal / bukti (tautan log, commit, run CI) / paraf*. Gerbangnya:
   1. cek PPN produksi;
   2. skrip pra-deploy kosong;
   3. backup;
   4. `db:reconcile` bersih di staging (termasuk langkah butir 12 dengan S dimundurkan, **khusus staging**);
   5. latihan rollback;
   6. UAT ditandatangani FM (Elva Aditya) + Administrator (Alfina Nur Atika);
   7. pengesahan akuntan & konsultan pajak (≤ 15 Jan, #96);
   8. **CI GitHub hijau** (G-4);
   9. review manusia (#98b);
   10. persetujuan go-live CEO.
4. **CI GitHub (G-4):** begitu billing pulih, jalankan ulang workflow pada `main` dan PR #6, lalu lampirkan tautan run hijau di komentar PR. Bila billing belum pulih saat 6 Jan, **jangan** merujuk #86 (hanya untuk PR #5). Tulis usulan keputusan dan tunggu CEO.

---

## 3. Bagian B — sebelum tutup buku Januari (≤ 15 Jan 2027)

| Paket | Temuan | Lingkup & kriteria |
|---|---|---|
| R6-B1 | A-04 | `scripts/test-prod-config.sh`: ganti pengecualian **per file** untuk `invoice-flow`, `payment-refund`, `payment-refund-reversal`, `dp-money-account`, `period-round1/2/3` dengan penyesuaian per test (pola E2E `withProgramPeriod` dkk.) atau `skip` per test beralasan. Target: ≥ 90% dari ±151 test itu berjalan di mode S aktif. Tambah **mode ketiga**: S = 2027-01-01 dengan hari ini < S (keadaan nyata antara deploy dan 1 Jan), minimal untuk alur invoice, pembayaran, refund, jurnal manual. Laporkan jumlah test per mode. Status B-18(c) di laporan audit dibuka kembali sampai selesai. |
| R6-B2 | A-06 | Uji mutasi: (a) `scripts/mutation/run.ts` menganggap mutan mati **hanya** bila ada assertion gagal (bukan sekadar crash/timeout/DB mati); (b) tambah mutan **trigger SQL** (minimal: pagar beku akrual, kapasitas tautan tagihan, pintas nota kredit, snapshot K-14, PPN inklusif) dan mutan C-03, C-04, C-12, WP-11; (c) jalankan di head dan cantumkan hasil + commit di catatan rilis; (d) tambahkan job CI terjadwal/manual. |
| R6-B3 | A-10 | Indeks parsial `revenue_recognition_plans ("programEnd") WHERE recognition = 'PROGRAM'` (migrasi aditif); batasi rentang `programEndFrom/To` ≤ 92 hari (422 bila lebih); test rentang lebar tidak 500. |
| R6-B4 | A-11 | Samakan urutan kunci: ambil `books_lock` bersama **sebelum** mengunci baris invoice di `issueInvoice`, `rescheduleInvoice`, inventarisasi saldo awal, pembayaran, dan nota kredit; **atau** koreksi komentar migrasi C-02 dan dokumentasikan urutan aplikasi. Pilih salah satu dan jelaskan di commit. |
| R6-B5 | A-12 | `http.ts`: petakan `credit_notes_reason_min5` / `cancel_reason_min5` ke 422 dengan kolom `reason` / `cancelReason`. Test: baris lama yang melanggar (dibuat dengan trigger dimatikan) → ubah status → 422, bukan 500. |
| R6-B6 | A-13 | `dashboard-accrual.ts`: `assertCan`/`parseInput` masuk blok `try`. Tile WP-11: teks "sudah dikurangi …" hanya bila 4-1900 > 0; bila < 0 tampilkan "termasuk pemulihan nota kredit/pembatalan Rp…". Katalog notifikasi: jelaskan bahwa push nota kredit **tidak** dikirim ke pengaju, sedangkan lonceng menghitung ajuan sendiri (#87). |
| R6-B7 | A-14 | Satu angka cakupan dari run CI terakhir di PR, catatan rilis, dan `vitest.config.mts`; hapus angka lain. |
| R6-B8 | A-16 | Ekspektasi PPN R3c (`legVat`) diturunkan dari baris saldo awal b1 (PPN yang sudah dikeluarkan dari `vatUnpaid`), bukan menyalin predikat mesin `vatSettledInOpening`. Test: mutasi predikat mesin → pemeriksa gagal. |
| R6-B9 | A-15 | Kebersihan: commit WIP `24301b6` dan merge commit `c4f591c` **tidak** di-rewrite (riwayat bersama). Saat merge PR #6 gunakan **squash** per gelombang bila reviewer setuju, atau biarkan dan cantumkan di deskripsi PR. Deskripsi PR #6 diperbarui: daftar perubahan WP-12 (ditambahkan 20 Des) dan rujukan ke laporan audit + instruksi ini. |

---

## 4. Yang **tidak** dikerjakan developer

- Mencatat atau mengubah keputusan, termasuk #17 dan C-18 (#98a).
- Mengisi paraf, tanda tangan, atau hasil cek atas nama FM, Administrator, akuntan, konsultan pajak, atau CEO.
- Menjalankan apa pun terhadap database **produksi**. Cek PPN inklusif dan skrip pra-deploy dijalankan oleh Administrator.
- Fitur baru apa pun di PR #6 (#98c).
- Merge PR #6 sebelum semua gerbang di `GERBANG-RILIS-JANUARI-2027.md` terisi.

---

## 5. Definisi selesai

- [ ] R6-A1 … R6-A7 selesai, satu commit per paket, dengan test sesuai rincian.
- [ ] R6-B1 … R6-B9 selesai, atau yang tertunda dicatat di catatan rilis PR #6 beserta alasan.
- [ ] Typecheck, lint (0 error), `test:coverage` (ambang terpenuhi), build, E2E penuh, `test:prod-config`, `test:e2e:prod-config`, mode ketiga R6-B1, dan `test:mutation` di head: semua lulus. Test emas kas lulus tanpa memperbarui baseline.
- [ ] Laporan audit PR #6: kolom status per temuan diisi (teks asli tidak diubah).
- [ ] `docs/USULAN-KEPUTUSAN.md` berisi usulan #17, C-18, dan (bila perlu) CI; tidak ada perubahan di `BUSINESS-DECISIONS.md` oleh developer.
- [ ] **Ringkasan untuk reviewer manusia** (komentar PR, bahasa bisnis, ≤ 1 halaman): apa yang berubah bagi Staf, FM, Administrator; angka yang perlu dicek FM saat UAT; langkah deploy untuk Administrator.

---

## 6. Template perintah untuk sesi developer

```
Baca docs/INSTRUKSI-PERBAIKAN-PR6.md (seluruhnya), docs/AUDIT-PR6-AKRUAL-2026-12-20.md, docs/RENCANA-AKRUAL.md §1d & §2,
dan docs/BUSINESS-DECISIONS.md #96–#98. Kerjakan bagian A (R6-A1 … R6-A7) berurutan, lalu bagian B, satu commit per paket
(awalan "R6-A<n>:" / "R6-B<n>:"), di branch claude/wonderful-archimedes-hj018u TANPA merge (pembekuan 23 Des – 5 Jan).
JANGAN menulis ke docs/BUSINESS-DECISIONS.md atau RENCANA §1 — butuh keputusan → tulis di docs/USULAN-KEPUTUSAN.md lalu tanya.
Jangan menambah fitur baru. Jangan mengisi paraf/hasil atas nama orang lain dan jangan menyentuh database produksi.
Jangan mengubah deriveLines/loadGl atau perilaku buku kas. Jalankan seluruh test sesuai §5 sebelum selesai; laporkan hasilnya
apa adanya, lalu commit & push.
```
