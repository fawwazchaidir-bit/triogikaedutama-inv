# Instruksi Pengerjaan — Buku Basis Akrual (berdampingan dengan Basis Kas)

> **Status (17 Desember 2026):** keputusan pimpinan **sudah final** (§1, §1b). WP-00 … WP-10 **selesai** di branch pengembangan; perbaikan audit
> P0 selesai 15 Des, P1 selesai 16 Des, P2 (C-01 … C-19, push B-12) dikerjakan 17 Des (keputusan #90–#93); WP-11 selesai 19 Des (#94, #95); WP-12 (panduan, UAT, smoke) selesai 20 Des. ~~Status 8 Des 2026:
> WP-00 … WP-10 selesai, belum di-merge.~~ Hasil audit: [`AUDIT-BUKU-AKRUAL-2026-12-08.md`](AUDIT-BUKU-AKRUAL-2026-12-08.md); perbaikan wajib sebelum rilis:
> [`INSTRUKSI-P0-AUDIT-AKRUAL.md`](INSTRUKSI-P0-AUDIT-AKRUAL.md). Setiap paket kerja (WP) dapat dikerjakan di sesi terpisah dengan perintah
> *"Baca `docs/RENCANA-AKRUAL.md` lalu kerjakan WP-xx"*.
>
> Disusun dari pembacaan seluruh repository FMS dan tiga repository terkait (HRIS, LMS, website).

---

## Daftar isi

1. Keputusan pimpinan (final) · 1b. Keputusan pimpinan hasil audit · 1c. Keputusan CEO atas audit P0 · 1d. Keputusan CEO atas audit PR #6 · 1e. Keputusan CEO 21 Des
2. Aturan main yang tidak boleh dilanggar
3. Arsitektur: dua buku, satu sumber data
4. Bagan akun tambahan
5. Spesifikasi mesin akrual (aturan jurnal R0–R10)
6. Invarian yang wajib dibuktikan test
7. Hak akses
8. Paket kerja WP-00 … WP-12 (urut prioritas)
9. Jadwal & urutan sesi
10. Gelombang 0 — SOP tim keuangan sebelum 1 Januari 2027 (non-developer)
11. Di luar cakupan / tahap lanjutan
12. Template perintah untuk sesi pengerjaan

---

## 1. Keputusan pimpinan (final, 6 Desember 2026)

| Kode | Keputusan | Konsekuensi teknis |
|---|---|---|
| **K-1** | Buku akrual **mulai 1 Januari 2027** | Konstanta pengaturan `accrualStartDate = 2027-01-01`. Buku akrual dibuka dengan **saldo awal akrual** per 1 Jan 2027 (WP-09). Laporan akrual untuk tanggal < 1 Jan 2027 tidak tersedia. |
| **K-2** | **Laporan resmi** ke bank, mitra, tender = **basis akrual** (SAK EMKM) | Laporan akrual berjudul "Laporan Keuangan — Basis Akrual". Laporan kas tetap ada, berlabel "Laporan Manajemen Basis Kas (internal)". Dokumen yang menyebut "basis kas, SAK EMKM" diperbarui. |
| **K-3** | Pendapatan pelatihan diakui **saat program dilaksanakan** | Setiap baris invoice wajib punya **periode pelaksanaan program** (tanggal mulai–selesai). Saat invoice terbit, nilainya masuk **Pendapatan Diterima di Muka**, lalu diakui **proporsional per hari kalender** selama pelaksanaan. |
| **K-4** | Transport & administrasi pada invoice = **pendapatan** | Ikut diakui bersama program. Dialokasikan pro-rata ke baris invoice. |
| **K-5** | Refund ditangani lewat **nota kredit** | Modul **Nota Kredit** baru. Mulai 1 Jan 2027 setiap refund otomatis membuat nota kredit dalam transaksi yang sama. Nota kredit juga bisa dibuat tanpa refund (pengurangan tagihan). |
| **K-6** | **PPN diakui saat invoice terbit** (buku akrual) | Jurnal terbit: Cr 2-1210 Utang PPN sebesar pajak invoice. Buku kas tetap mengakui PPN saat uang diterima. |
| **K-7** | Batas materialitas **Rp500.000** | Konstanta `ACCRUAL_MATERIALITY = 500_000`. Beban akrual, beban dibayar di muka, dan tagihan pemasok **di bawah** Rp500.000 boleh langsung dicatat sebagai pengeluaran kas biasa. Daftar periksa hanya menandai pos ≥ Rp500.000. Ini **bukan blokir keras**. |
| **K-8** | Hak akses **mengikuti pola yang berlaku sekarang** | Staf mencatat/mengajukan; Finance Manager menyetujui, mengoreksi, dan menutup buku; jurnal (termasuk jurnal penyesuaian akrual) hanya Finance Manager/Administrator. Rincian di §7. |

### 1b. Keputusan pimpinan hasil audit (final, 8 Desember 2026)

Diambil atas rekomendasi laporan audit [`AUDIT-BUKU-AKRUAL-2026-12-08.md`](AUDIT-BUKU-AKRUAL-2026-12-08.md) §7. Pelaksanaan: [`INSTRUKSI-P0-AUDIT-AKRUAL.md`](INSTRUKSI-P0-AUDIT-AKRUAL.md).

| Kode | Keputusan | Konsekuensi teknis |
|---|---|---|
| **K-9** | **Pembalikan jurnal manual kas atas jurnal bertanggal < `S`** (dicatat ≥ `S`) di buku akrual = **koreksi saldo awal**, bukan laba rugi tahun berjalan. Buku kas tidak berubah. SOP: koreksi jurnal Piutang/Utang Usaha tahun 2026 diselesaikan **sebelum tutup buku Desember 2026** (G0-8). | Mesin R10: pada jurnal pembalik (`reversesJournalId` → jurnal < `S`), kaki 1-1300, 2-1100, dan seluruh kaki akun PENDAPATAN/BEBAN dialihkan ke **3-2100**; kaki akun neraca lain tetap. Jembatan laba (I-7) menampilkan baris "Koreksi periode lalu". Temuan audit A-01. |
| **K-10** | **Rilis:** perbaikan P0 selesai 15 Des; staging + UAT 16–17 Des; **merge ke `main` ≤ 18 Des 2026**; **deploy produksi ≤ 22 Des 2026**; pembekuan perubahan 23 Des 2026 – 5 Jan 2027 (hanya hotfix). UAT ditandatangani **Finance Manager** (alur & angka) dan **Administrator** (migrasi, backup, `db:reconcile`); **go-live disetujui CEO**. Akuntan eksternal mencocokkan laporan akrual Januari 2027 saat UAT paralel (WP-12). | Gerbang rilis di INSTRUKSI-P0 §5. Temuan audit A-02. |
| **K-11** | **Pembayaran invoice ditolak bila melebihi sisa tagihan setelah nota kredit** (sah; kelanjutan aturan "kelebihan bayar ditolak"). SOP kelebihan transfer: nota kredit keliru → Finance Manager membatalkannya lalu pembayaran dicatat; nota kredit benar → kelebihan dikembalikan ke pelanggan (pencatatan dikonfirmasi akuntan). | Trigger `payments_credit_notes` dan galat `SETTLED_BY_CREDIT_NOTE` / `REFUND_REVERSAL_OVER_CREDIT` dipertahankan; pesan galat menampilkan sisa setelah nota kredit dan langkah SOP. Temuan audit B-01. |
| **K-12** | **Trigger baru pada tabel lama disahkan** sebagai pengecualian §2.2/§2.3 (daftar di §2), dengan syarat: hanya **menolak** (tidak mengubah data lama), hanya untuk tanggal ≥ `S` atau data akrual, dan setiap trigger punya test. Trigger baru berikutnya pada tabel lama boleh ditambahkan dengan catatan keputusan + test. | Aturan §2 direvisi. Temuan audit B-02. |
| **K-13** | **PPN inklusif:** Finance Manager memeriksa paling lambat **12 Des 2026** apakah ada invoice 2026 dengan pajak "harga sudah termasuk PPN". **Tidak dipakai** → pajak `INCLUSIVE` ditolak untuk invoice bertanggal ≥ `S`. **Dipakai** → mesin akrual wajib memisahkan PPN inklusif ke 2-1210 (R1/R4/R5) **sebelum tutup buku Januari 2027**; rekap PPN inklusif buku kas 2026 ditinjau konsultan pajak. | Cabang A di P0, cabang B di P1 (tenggat keras). Temuan audit B-10. |
| **K-14** | **Hak baca jurnal:** Staf **boleh membaca** jurnal manual dan jurnal penyesuaian akrual (Buku Jurnal), **tidak boleh mencatat**. **Pemasok:** Staf boleh menambah pemasok dan mengubah kontak; mengubah **nama/NPWP** pemasok yang sudah punya tagihan disetujui hanya Finance Manager/Administrator; nama & NPWP pemasok **disalin ke tagihan saat disetujui** (snapshot, seperti invoice). | §7 dan keputusan #38 direvisi (perilaku baca sudah sesuai). Snapshot & pembatasan pemasok dikerjakan di P1. Temuan audit B-14, B-15. |

### 1c. Keputusan CEO atas laporan audit P0 (final, 15 Desember 2026)

Diambil atas rekomendasi [`AUDIT-P0-AKRUAL-2026-12-15.md`](AUDIT-P0-AKRUAL-2026-12-15.md) §6 dan dikonfirmasi langsung oleh CEO di sesi audit. Rincian: [`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md) #82–#87.

| Kode | Keputusan | Konsekuensi teknis |
|---|---|---|
| **K-15** | Tiga persetujuan 15 Des 2026 disahkan: (a) pengecualian §2.4 untuk dua assertion test akrual P0-2 (#82); (b) ralat kriteria P0-1 — pembalik jurnal 2026 membuat 3-2100 Db & Kr sama besar, **bersih 0** (#83); (c) pemeriksaan PPN inklusif produksi dijalankan **Administrator ≤ 16 Des 2026 pagi**, hasil dicatat Finance Manager; tenggat 12 Des terlewat (#84). | Teks "menunggu konfirmasi CEO" diganti rujukan #82–#84. Pengesahan akuntan atas angka P0-1 tetap dilakukan saat UAT. Temuan audit G-02, G-03, G-04. |
| **K-16** | Bila hasil cek = cabang B, **blokir PPN inklusif untuk invoice ≥ 1 Jan 2027 tetap berlaku**; SOP: pajak eksklusif dengan DPP = harga ÷ 1,11 (selisih pembulatan ≤ Rp1 disesuaikan pada baris) (#85). | P0-6 dipertahankan; SOP di lembar Staf & FM dan pesan galat. Pemisahan PPN inklusif invoice 2026 di saldo awal tetap P1. |
| **K-17** | Merge PR #5 **boleh** tanpa CI GitHub bila billing belum pulih, berdasarkan run lokal developer + run audit; CI GitHub wajib dijalankan ulang segera setelah billing pulih dan hasilnya dilampirkan di PR (#86). | Temuan audit G-01. |
| **K-18** | Lonceng "nota kredit menunggu persetujuan" **ikut menghitung ajuan pengguna sendiri** (nota kredit tanpa maker ≠ checker) (#87). | P0-5 diubah; lonceng tagihan pemasok tetap mengecualikan milik sendiri. Temuan audit P-07. |

### 1d. Keputusan CEO atas audit PR #6 (final, 21 Desember 2026)

Dikonfirmasi langsung oleh CEO di sesi audit atas [`KEPUTUSAN-CEO-2026-12-20.md`](KEPUTUSAN-CEO-2026-12-20.md). Keputusan #88–#95 (dicatat sesi developer 15–19 Des) **dikonfirmasi seluruhnya**; #89 dan #91 menurut CEO sudah disahkan pemilik dan konsultan pajak.

| Kode | Keputusan | Konsekuensi teknis |
|---|---|---|
| **K-19** | Pengesah: akuntan **Alfina Nur Atika**, konsultan pajak **Nur Sahbir Khan**; pengesahan tertulis ≤ 15 Jan 2027 (#96). | Kolom pengesahan di catatan rilis & UAT Januari diisi nama ini. |
| **K-20** | Rilis direvisi (#97, menggantikan tanggal deploy K-10/#77): PR #5 deploy **6 Jan 2027** setelah gerbangnya tercatat; PR #6 merge & deploy **6–20 Jan 2027**, wajib sebelum foto akrual Januari pertama dibekukan; pembekuan 23 Des – 5 Jan tetap. | Cek PPN inklusif produksi wajib sebelum 6 Jan. |
| **K-21** | Aturan kerja (#98): hanya CEO/sesi audit mencatat keputusan; reviewer manusia wajib (FM **Elva Aditya**, Admin **Alfina Nur Atika**); tidak menambah fitur ke PR yang sedang diaudit. | Berlaku untuk PR #6 dan seterusnya. |

### 1e. Keputusan CEO 21 Desember 2026 (usulan U-1…U-3, merge PR #6)

| Kode | Keputusan | Konsekuensi teknis |
|---|---|---|
| **K-22** | `APP_TIMEZONE` tidak dapat diubah (#99, merevisi #17). | Tetap Asia/Jakarta; B-17 menolak start dengan zona lain. |
| **K-23** | Urutan hash foto = code unit disahkan (#100, C-18). | Skrip pra-deploy C-18 kosong + `db:reconcile` cocok setelah deploy. |
| **K-24** | Residu PPN > Rp1 setelah nota kredit selalu galat (#101). | Tanpa pelonggaran untuk invoice berpembayaran lama. |
| **K-25** | PR #6 di-merge 21 Des 2026, pengecualian #97 (jadwal merge) dan #98(b) (review sebelum merge) khusus PR ini (#102). | Deploy produksi tetap menurut #97 dan gerbangnya. |
| **K-26** | Test integrasi lama boleh disesuaikan berbatas mode akrual aktif: 7 berkas + `integration-env.ts`, 2 skip beralasan (#103, perluasan #90(b)). | Mode biasa: masukan & assertion identik. |

### 1f. Keputusan CEO 22 Desember 2026 (U-5, audit ulang PR #7)

| Kode | Keputusan | Konsekuensi teknis |
|---|---|---|
| **K-27** | Paket PR #5 tetap `7a7d490`; kolom nota kredit laporan Piutang di akhir sejak P6-8; pengguna ekspor diberi tahu (#118). | Deploy terpisah: kolom CSV bergeser dua kali (diumumkan). |
| **K-28** | Pengecualian §2 untuk integrasi website (PR #7) disahkan (#119): kolom baru di 5 tabel lama, 2 trigger "hanya menolak" atas data eksternal, indeks unik pelanggan parsial, 14 test lama (diperluas). | Daftar di §2; test bukti kesetaraan W-3 + test emas kas wajib lulus. |
| **K-29** | Integrasi tidak mengubah buku akrual; go-live tetap setelah tutup buku Januari 2027 (#122, #104). | Akun Midtrans bersaldo awal ≥ `S`. |
| **K-30** | Pengecualian integrasi OPEN ≤ akhir bulan memblokir tutup buku (#123). | Butir daftar periksa WAJIB, bukan SOFT. |

---

## 2. Aturan main yang tidak boleh dilanggar

Ini **syarat penerimaan setiap WP**. Pull request yang melanggar salah satunya ditolak.

1. **Buku kas tidak bergeser satu rupiah pun.**
   - `deriveLines` (`src/lib/accounting/ledger.ts`) dan `loadGl` (`src/server/services/finance-ledger.ts`) **tidak diubah**.
   - Begitu juga `statements.ts`, `payment-cash.ts`, dan `buildCashFlow`.
2. **Migrasi bersifat aditif**: hanya tabel baru, kolom baru (nullable atau berbawaan netral), dan akun bagan baru.
   - Tidak ada `ALTER` yang mengubah arti kolom lama.
   - Tidak ada trigger lama yang dilonggarkan.
   - Trigger lama boleh **diperketat**, khusus di WP-01.
   - **Pengecualian yang disahkan (K-12, 8 Des 2026)** — trigger baru pada tabel lama, hanya menolak, hanya untuk tanggal ≥ `S`/data akrual, masing-masing beruji:
     `invoices_recognition_plans` (K-3), `invoices_yy_accrual_period` (WP-10), `payments_credit_notes` (K-11),
     `cash_entries_zz_counter_accrual` (WP-01), `accounting_periods_zz_accrual_opening` (WP-09 #1), `accounting_periods_zz_accrual_supersede` dan
     `accounting_periods_zz_accrual_required` (WP-10), `company_settings_accrual_start_freeze` dan `company_settings_zz_accrual_snapshots` (WP-09/10),
     `coa_zz_accrual_journal_freeze`, `coa_zz_vendor_bill_freeze`, `coa_zz_prepaid_freeze`, `cash_accounts_zz_accrual_journal` (WP-06…08),
     `invoices_zz_inclusive_tax` (K-13 cabang A, P0-6: transisi ke SUBMITTED/ISSUED invoice ≥ `S` berpajak INCLUSIVE ditolak).
   - **Pelonggaran CHECK pada tabel lama (keputusan #93, audit PR #6 A-05; dicatat R6-A4):** migrasi `20261217000100_p2_c03_creditnote_tombstone`
     mengganti CHECK `request_tombstones_scope` dari `scope IN ('CASH_ENTRY')` menjadi `scope IN ('CASH_ENTRY', 'CREDIT_NOTE')` — nilai lama tetap sah,
     tabel tetap append-only. Layanan entri kas, bayar tagihan pemasok, dan nota kredit menyaring jejak menurut `scope` (jejak cakupan lain =
     `REQUEST_KEY_MISMATCH`, bukan `REQUEST_CANCELLED`; `tests/integration/r6-a4-tombstone-scope.test.ts`).
     Trigger baru berikutnya pada tabel lama: wajib catatan keputusan + test, dan ditambahkan ke daftar ini.
   - **Pengecualian integrasi website, PR #7 (keputusan #119, usulan W-3):** migrasi `20261223000000_integration_participant_payments` —
     kolom baru nullable/berbawaan netral di `invoices`, `payments`, `customers`, `users`, `api_clients` (+ `20261224000100` `api_clients.invoiceTermDays`);
     trigger `invoices_external_immutable` dan `customers_external_immutable` (hanya menolak, hanya atas baris bertanda asal eksternal);
     indeks unik `customers_normalizedName_cityKey_key` diganti indeks parsial `customers_identity_manual_key` (`WHERE "externalSource" IS NULL`).
     Pengecualian §2.4: 14 test lama (daftar di `USULAN-KEPUTUSAN.md` W-3 butir 4) — daftar menu/izin/kategori notifikasi diperluas, tidak ada assertion dilonggarkan.
   - Pengecualian §2.4 yang disahkan (keputusan #90, audit C-17): dua assertion test lama diubah — daftar izin di `tests/unit/finance-misc.test.ts` (izin baru §7) dan kode akun uji 1-1500 → 1-1600 di `tests/integration/ledger-round2-adversarial.test.ts` (1-1500 dicadangkan buku akrual).
   - Pengecualian §2.4 P0-2 (audit B-04, INSTRUKSI-P0 §3 P0-2 "mesin tidak `throw` atas data bisnis"): dua assertion test lama yang menegaskan buku akrual **gagal disusun** pada data rusak lewat SQL diubah menjadi "buku tersusun + diagnostik": `tests/integration/report-accrual-round1.test.ts` (pembayaran merujuk invoice tidak terbit: dulu 409 & kartu pajak galat → kini spanduk "Data perlu ditinjau") dan `tests/integration/accrual-period-round1.test.ts` (jadwal prabayar di bawah amortisasi: dulu `verifyAccrualSnapshots` melempar → kini diagnostik `PREPAID_BELOW_AMORTIZED` dilaporkan `db:reconcile`). Assertion `toThrow` mesin di test unit lama TIDAK diubah: mode bawaan mesin (ketat) tetap melempar dengan pesan yang sama; produksi memakai mode `diagnose`.
   - Pengecualian §2.4 B-11 cabang B (keputusan #89): model bayangan `tests/unit/accrual-engine-fuzz.test.ts` (R5 dan kaki PPN R3c) — model lama mengenkode residu 2-1210 yang dihapus #89.
   - Pengecualian §2.4 B-18 (keputusan #90): penyesuaian berbatas mode (`E2E_ACCRUAL_START` / `TEST_ACCRUAL_START`) di 8 spesifikasi E2E lama (`dashboard-selisih`, `dp-details`, `finance`, `invoice-flow`, `payment-dup`, `payment-refund`, `receipt-dup`, `test-data-review`) beserta `tests/e2e/global-setup.ts`, `tests/e2e/helpers.ts`, `tests/helpers/db.ts`; di mode biasa masukan & assertion identik. Perluasan 17 Des ~~(keputusan #92, C-11)~~ (rujukan dikoreksi, audit PR #6 A-05(d): **#90(b)** — penyesuaian berbatas mode; #92 hanya menetapkan bawaan halaman): `finance.spec` membuka `/journals` dengan basis kas di mode produksi.
   - Pengecualian §2.4 C-03 (keputusan #93): `tests/integration/accrual-opening.test.ts` — kode galat kirim ulang impor saldo awal `REQUEST_KEY_REUSED` → `REQUEST_KEY_MISMATCH`.
   - Pengecualian §2.4 matriks peran (keputusan #90, catatan auditor; audit PR #6 A-05(b), dicatat R6-A4): `tests/integration/role-matrix.test.ts` diubah di PR #5
     (WP-06 … WP-10) — impor layanan buku akrual dan baris/kasus baru untuk izin & halaman akrual; dua baris impor lama diperluas
     (`getJournalBook`, `getAccountLedger` ditambahkan di samping `getTrialBalance`, `runStatement`). Kasus lama tetap dengan assertion yang sama.
   - Perubahan urutan hash foto C-18 (`src/server/services/period-hash.ts`, dipakai juga foto buku kas): disahkan keputusan **#100** (usulan U-2, K-23).
3. **Data akrual-saja disimpan di tabel baru**: rencana pengakuan, nota kredit, tagihan pemasok, tautan pembayaran tagihan, jadwal prabayar, jurnal penyesuaian akrual, dan foto periode akrual. Tabel `invoices`, `payments`, `cash_entries`, `journal_entries`, dan `accounting_periods` beserta kolomnya **tidak diubah**. Satu-satunya pengecualian adalah kolom input baru pada `invoice_items` (WP-03).
4. **Semua pagar regresi berikut wajib lulus di CI:**
   - Seluruh test yang ada lulus **tanpa diubah**.
   - **Test emas kas** (dibuat di WP-01): fixture fuzz deterministik menghasilkan neraca saldo, buku besar, laba rugi, neraca, dan arus kas basis kas yang **identik byte per byte** dengan baseline sebelum WP-01.
   - Hash foto semua periode tertutup (`accounting_periods.snapshotHash`) tetap cocok.
   - `npm run db:reconcile` bersih.
5. **Ikuti standar repo**:
   - Patuhi `AGENTS.md`. Ini Next.js 16: baca dokumentasi di `node_modules/next/dist/docs/` sebelum menulis kode.
   - Fungsi murni di `src/lib/accounting/`, logika bisnis di `src/server/services/`, izin lewat `assertCan`.
   - Perubahan data + audit log dalam satu transaksi.
   - Tabel keputusan bersifat append-only dengan pola `seq` terbaru (contoh: `payment_reversal_reviews`).
   - Pagar di database (trigger) selain di service.
   - Pola pengujian 3 lapis: hitung-tangan, adversarial/SQL langsung, fuzz dengan oracle independen, ditambah uji mutasi.
6. **API lama tetap kompatibel**. `GET /api/finance/statements/:type` tanpa parameter `basis` tetap mengembalikan basis kas.

---

## 3. Arsitektur: dua buku, satu sumber data

FMS **tidak menyimpan jurnal kejadian kas**. Jurnal diturunkan dari tabel sumber setiap kali laporan dibuat (keputusan #35). Buku akrual mengikuti pola yang sama: **fungsi turunan kedua** di atas data yang sama ditambah tabel akrual baru.

```
                       ┌── deriveLines (TIDAK DIUBAH) ─────────────────────► BUKU KAS (internal)
 invoice, pembayaran,  │
 entri kas, transfer, ─┤
 jurnal manual         └── deriveAccrualLines (BARU, src/lib/accounting/accrual/*) ─► BUKU AKRUAL (resmi)
                              ▲
 TABEL BARU: rencana pengakuan, nota kredit, tagihan pemasok, tautan bayar tagihan,
             jadwal prabayar, jurnal penyesuaian akrual, saldo awal akrual, foto periode akrual
```

- Fungsi laporan yang sudah ada (`trialBalance`, `generalLedger`, `glIncome`, `balanceSheet`, `groupJournals`, `compare.ts`, `ReportPdf`, `ReportTable`) bekerja di atas `GlLine[]`. Semuanya **dipakai ulang tanpa diubah**.
- `GlSource` untuk buku akrual didefinisikan **di modul akrual** sebagai superset (`AccrualSource = GlSource | "ACCRUAL_OPENING" | "INVOICE_ISSUE" | "REVENUE_RECOGNITION" | "CREDIT_NOTE" | "INVOICE_CANCEL" | "BILL" | "PREPAID_AMORTIZATION" | "ACCRUAL_JOURNAL"`). Jangan mengubah tipe di `ledger.ts`. Bila tipe tidak kompatibel, buat adaptor di modul akrual.
- **Arus kas tetap satu**, karena arus kas memang basis kas. Laporan arus kas yang ada dipakai oleh kedua buku.

---

## 4. Bagan akun tambahan (WP-01)

Semua akun baru: `isSystem = true`, `manualEntry = false`, ditambahkan ke `coa-seed.ts` dan ke migrasi `INSERT … ON CONFLICT DO NOTHING`.

| Kode | Nama | Jenis | Arus kas | Dipakai oleh |
|---|---|---|---|---|
| 1-1310 | Pendapatan Masih Harus Diterima | ASET | OPERASI | jurnal penyesuaian akrual (program terlaksana, belum diinvoice) |
| 1-1500 | Beban Dibayar di Muka | ASET | OPERASI | jadwal prabayar |
| 2-1300 | Pendapatan Diterima di Muka | KEWAJIBAN | OPERASI | invoice terbit sebelum/selama program |
| 2-1310 | Uang Muka Pelanggan | KEWAJIBAN | OPERASI | uang diterima sebelum tanggal invoice |
| 2-1400 | Beban Masih Harus Dibayar | KEWAJIBAN | OPERASI | jurnal penyesuaian akrual (gaji, honor, utilitas) |
| 4-1900 | Pengurang Pendapatan (Nota Kredit & Pembatalan) | PENDAPATAN | OPERASI | nota kredit dan pembatalan atas pendapatan yang sudah diakui |

Akun yang sudah ada dan mulai dipakai otomatis oleh buku akrual: **1-1300** Piutang Usaha, **1-1410** PPN Masukan, **2-1100** Utang Usaha.

`4-1900` berkode 4-1xxx sehingga `glIncome` otomatis menampilkannya di kelompok pendapatan usaha dengan saldo debit sebagai pengurang. Itu memang yang diinginkan, jadi tidak perlu perubahan di `glIncome`.

**Pengetatan pagar buku kas (WP-01):**

- Akun 1-1310, 1-1500, 2-1300, 2-1310, 2-1400, dan 4-1900 **ditolak** sebagai baris jurnal manual kas dan sebagai akun lawan entri kas. Pagarnya di service **dan** trigger.
- Mulai `accrualStartDate`, akun **1-1300** dan **2-1100** juga ditolak pada jurnal manual kas, karena kini dikelola otomatis oleh sub-buku invoice dan tagihan.
- Jurnal lama tidak terpengaruh. Trigger hanya memeriksa INSERT baru.

---

## 5. Spesifikasi mesin akrual

Notasi: `S` = `accrualStartDate` (2027-01-01). Semua nominal dalam Rupiah bulat (`number` aman / `bigint` untuk alokasi). Pembagian memakai `allocateProRata` (metode sisa terbesar, `src/lib/finance/calculate.ts`) sehingga jumlah selalu persis.

### 5.1 Definisi bantu

- **DPP invoice** `D = totalAmount − taxAmount`. Nilai ini sudah termasuk transport & administrasi (K-4) dan sudah dikurangi semua diskon.
- **Porsi DPP per baris** `d_i = allocateProRata(D, bobot_i)` dengan `bobot_i` = nilai bersih baris setelah alokasi diskon tambahan. Bobot ini sama dengan yang dipakai `calculate.ts` langkah 4; ambil dari kolom `netAmount` dikurangi bagian diskon tambahan. Bila semua bobot 0, seluruh `D` jatuh ke baris pertama. Σ `d_i` = `D` persis.
- **Nilai terlunasi baris pembayaran** `s = amount + withholdingAmount` (bertanda).
- **Rencana pengakuan baris** (berlaku = `seq` terbaru di `revenue_recognition_plans`):
  - `PROGRAM`: `programStart..programEnd` inklusif, bobot per hari kalender.
  - `AT_ISSUE`: diakui penuh pada tanggal invoice (hanya untuk produk yang ditandai bukan program, §WP-03).
- **Segmen pengakuan**: periode program dipotong per akhir bulan kalender. Setiap segmen berakhir pada `min(akhir bulan, programEnd)`. Jurnal pengakuan bertanggal **akhir segmen**.
- **Nilai pengakuan segmen** = `sisaDitangguhkan × hariSegmen / sisaHariProgram`, dibulatkan ke bawah. Segmen terakhir mengambil seluruh sisa. Karena memakai *sisa*, nota kredit dan perubahan jadwal otomatis ikut terhitung.

### 5.2 Aturan jurnal

| # | Kejadian | Tanggal | Jurnal akrual |
|---|---|---|---|
| **R0** | **Saldo awal akrual** | `S` | Lihat §5.3 |
| **R1** | Invoice terbit (`invoiceDate ≥ S`) | `invoiceDate` | Dr **1-1300** `total` / Cr **2-1210** `taxAmount` / per baris: Cr **4-1100** porsi hari program `≤ invoiceDate` (*catch-up*; `AT_ISSUE` = seluruh `d_i`) + Cr **2-1300** sisanya |
| R1b | …ada uang masuk sebelum `invoiceDate` (lihat R3) | `invoiceDate` (setelah R1) | Dr **2-1310** Σ terlunasi sebelum tanggal invoice / Cr **1-1300** |
| **R2** | Pengakuan pendapatan per segmen | akhir segmen | Dr **2-1300** / Cr **4-1100** |
| **R3** | Pembayaran / DP (`PAYMENT`, tanggal ≥ S) | `paymentDate` | Sisi kas **sama persis** dengan buku kas (akun kas, 1-1450 bila tanpa akun, dilewati bila pra-saldo-awal; pakai `classifyPaymentForBook`). Dr kas `amount` + Dr **1-1400** `withholding` / Cr **1-1300** `s`. Bila `paymentDate < invoiceDate`: Cr **2-1310**. **Tidak ada kaki PPN.** |
| R3b | `REVERSAL` / `REFUND` / `REFUND_REVERSAL` | tanggal baris | Cermin R3 dengan tanda baris (refund: Dr **1-1300** / Cr kas, Cr 1-1400) |
| R3c | Pembalikan yang dilewati buku kas (`loadExcludedReversalIds`, kasus pembayaran pra-pembukuan) | tanggal baris | Sisi kas tetap dilewati. Dr **1-1300** / Cr **3-2100** (koreksi saldo awal). Wajib dites dengan skenario `case-01151-full-history`. **#89 (B-11 cabang B):** pembalik salah catat ≥ S atas pembayaran < S invoice < S (akun dibuka ≤ S) juga Cr **2-1210** sebesar PPN-nya (3-2100 = s − PPN). |
| **R4** | **Nota kredit** terbit | `creditNoteDate` | Dr **2-1210** `vat` + Dr **2-1300** (dibatasi sisa ditangguhkan invoice, dialokasikan pro-rata sisa per baris) + Dr **4-1900** sisanya / Cr **1-1300** `amount` |
| **R5** | Invoice dibatalkan (`cancelledAt` dikonversi ke tanggal Asia/Jakarta ≥ S) | tanggal batal | Cr **1-1300** saldo piutang akrual invoice itu / Dr **2-1210** sisa PPN invoice (pajak − Σ PPN nota kredit; **#89:** − Σ PPN baris dilewati buku kas yang selesai di saldo awal) / Dr **2-1300** sisa ditangguhkan / Dr **4-1900** penyeimbang |
| **R6** | Jurnal penyesuaian akrual disetujui | `journalDate` | Sebagaimana disimpan. Bila `autoReverse = true`: jurnal cermin otomatis tanggal 1 bulan berikutnya. |
| **R7** | Tagihan pemasok disetujui | `billDate` | Dr akun beban per baris + Dr **1-1410** PPN masukan / Cr **2-1100** total. Dibatalkan (hanya bila belum dibayar): cermin pada tanggal batal. |
| **R8** | Entri kas keluar yang ditautkan ke tagihan (`vendor_bill_payments`) | `entryDate` | Buku kas tetap: Dr beban / Cr kas. Buku akrual: **bagian yang ditautkan** Dr **2-1100** (menggantikan Dr beban); sisa yang tidak ditautkan tetap beban. Pembalikan entri = cermin. |
| **R9** | Entri kas keluar dengan jadwal prabayar | `entryDate`, lalu per segmen | Saat bayar: Dr **1-1500** (menggantikan Dr beban). Per segmen bulanan (rumus §5.1): Dr beban / Cr **1-1500**. |
| **R10** | Semua baris buku kas lain bertanggal ≥ S (entri kas tak tertaut, transfer, saldo awal akun kas baru, jurnal manual kas, setoran pajak) | sama | **Identik** dengan buku kas: ambil dari `deriveLines`, buang sumber `INVOICE_PAYMENT` (diganti R3), lalu ubah baris entri yang ditautkan (R8/R9) |
| **R10a** | Jurnal manual kas **pembalik** bertanggal ≥ S atas jurnal bertanggal < S (K-9) | sama | Kaki **1-1300**, **2-1100**, dan seluruh kaki akun **PENDAPATAN/BEBAN** dialihkan ke **3-2100** (koreksi saldo awal; R0 sudah menetralkan jurnal asalnya). Debit/kredit & nominal tetap; kaki neraca lain tetap di akunnya. Jembatan laba: baris "Koreksi periode lalu". |

### 5.3 Saldo awal akrual (R0, tanggal `S`)

Disusun dari dua bagian, semuanya bertanggal `S` dengan sumber `ACCRUAL_OPENING`.

**a. Pindahan buku kas per `S−1` (otomatis).**
- Ambil `trialBalance(deriveLines(input), coa, S−1)`.
- Setiap akun neraca → baris saldo awal sebesar saldonya.
- Total semua akun laba rugi → **3-2100**.
- Hasilnya pasti seimbang.

**b. Penyesuaian akrual.** Selisih terhadap 3-2100 ditampilkan di wizard WP-09.

| Pos | Sumber | Jurnal |
|---|---|---|
| Piutang | Invoice terbit dengan `invoiceDate < S`, tidak batal sebelum `S`. Piutang = `total − Σ s` atas seluruh baris pembayaran bertanggal `< S` (riwayat invoice, tanpa aturan buku). PPN belum dibayar = `tax − Σ vat` atas baris `< S`. | **Reset 1-1300** ke Σ piutang: Dr/Cr 1-1300 sebesar (Σ piutang − saldo 1-1300 buku kas), Cr 2-1210 Σ PPN belum dibayar, lawannya **3-2100** |
| Pendapatan diterima di muka | Baris invoice `invoiceDate < S` yang rencana programnya punya hari `≥ S`. Datanya diisi lewat **inventarisasi** (WP-09). | Dr 3-2100 / Cr **2-1300** sebesar porsi DPP untuk hari `≥ S` |
| Uang muka pelanggan | Baris pembayaran bertanggal `< S` pada invoice yang `invoiceDate ≥ S` | Dr 2-1210 (PPN yang sudah dibukukan kas) + Dr 3-2100 / Cr **2-1310** Σ `s` |
| Utang usaha | Tagihan pemasok bertanda `isOpening` (`billDate < S`), bagian belum dibayar per `S−1` | **Reset 2-1100** ke Σ sisa tagihan pembuka (+ Dr 1-1410 bila ada PPN), lawannya 3-2100 |
| Beban dibayar di muka | Jadwal prabayar pada entri kas bertanggal `< S` | Dr **1-1500** bagian yang belum teramortisasi per `S` / Cr 3-2100 |
| Beban masih harus dibayar | Jurnal penyesuaian akrual jenis `OPENING` yang dicatat Finance Manager (Dr 3-2100 / Cr 2-1400), `autoReverse` pada `S` | Pembalik pada `S` (Dr 2-1400 / Cr beban) menetralkan pembayaran kas Januari |

> **Catatan "reset":** bila jurnal manual kas sebelum `S` pernah memakai 1-1300/2-1100, saldonya diganti saldo sub-buku. Wizard **wajib** menampilkan daftar jurnal manual tersebut beserta selisihnya. Finance Manager harus mengonfirmasi sebelum saldo awal dikunci.

### 5.4 Struktur modul

```
src/lib/accounting/accrual/
  recognition.ts      — segmen & nilai pengakuan (murni)
  allocation.ts       — porsi DPP per baris, alokasi nota kredit (murni)
  opening.ts          — R0 (murni; input = buku kas S−1 + sub-buku)
  derive.ts           — deriveAccrualLines(input): AccrualLine[] (murni; memanggil deriveLines untuk R10)
  invariants.ts       — fungsi pemeriksa I-1…I-7 (dipakai test, daftar periksa tutup buku, db:reconcile)
  bridge.ts           — rekonsiliasi laba kas ↔ akrual (murni)
src/server/services/
  accrual-ledger.ts   — loadAccrualGl(upTo) + getXxx(actor, {basis})
  revenue-plans.ts, credit-notes.ts, vendor-bills.ts, prepaid.ts, accrual-journals.ts, accrual-opening.ts, accrual-periods.ts
```

---

## 6. Invarian yang wajib dibuktikan test

| # | Invarian | Dipakai di |
|---|---|---|
| I-1 | Pada setiap tanggal ≥ S, saldo **setiap akun kas/bank** di buku akrual = buku kas | test fuzz, daftar periksa tutup buku (WAJIB), `db:reconcile` |
| I-2 | Neraca saldo akrual seimbang; Aset = Liabilitas + Ekuitas | test, tutup buku (WAJIB) |
| I-3 | Saldo **1-1300** = Σ per invoice terbit ≤ d dan tidak batal ≤ d dari (`total − Σ s` baris ≤ d − Σ nota kredit ≤ d) | test, tutup buku (WAJIB), pemeriksaan silang di neraca dan syarat kunci saldo awal (B-06: satu pemeriksa `checkCrossInvariants` untuk ketiganya) |
| I-4 | Saldo **2-1310** = Σ `s` baris ≤ d pada invoice yang `invoiceDate > d` | test, tutup buku (PERINGATAN, #88), `db:reconcile` |
| I-5 | Untuk setiap baris invoice: diakui + sisa ditangguhkan + nota kredit ke 2-1300 + pembatalan = `d_i` (kekekalan) | test fuzz, tutup buku (PERINGATAN, #88), `db:reconcile` |
| I-6 | Saldo **2-1100** = Σ sisa tagihan pemasok disetujui; saldo **1-1500** = Σ sisa jadwal prabayar (per entri, tanpa baris liar, tidak negatif) | test, tutup buku (WAJIB), pemeriksaan silang di neraca & syarat kunci saldo awal (B-06) |
| I-7 | **Jembatan laba**: laba akrual − laba kas (rentang sama, ≥ S) = Δ1-1300 + Δ1-1310 + Δ1-1500 − Δ2-1300 − Δ2-1310 − Δ2-1100 − Δ2-1400 ± Δ2-1210/1-1400/1-1410 (selisih pengakuan PPN) ± koreksi R3c. Selisih yang tidak terjelaskan = 0. Ember 3-2100 juga memuat pembatalan tagihan pemasok pembuka (bills.ts); sejak B-07 ember 3-2100 dan pajak dirinci per sumber di laporan. Pemeriksa `checkProfitBridge` (B-07): selisih tak terjelaskan 0, tak ada akun neraca lain yang berbeda, R3c = Σ pembayaran yang tidak dibukukan buku kas, R10a = kaki pembalik di buku kas. | laporan Rekonsiliasi Laba (WP-04), test, benchmark B-09 (data volume), tutup buku (PERINGATAN `accrual-i7-bridge`, bulan itu, #88) |

Pola pengujian per WP mengikuti seri `ledger-round1..5`:
- `accrual-round1-recording`: skenario hitung tangan.
- `accrual-round2-adversarial`: SQL langsung, balapan, input aneh, kasus 01151 dan 00434.
- `accrual-round3-fuzz`: tiga pembanding — model bayangan di test, oracle SQL murni, dan mesin aplikasi.
- Uji mutasi: sengaja merusak mesin atau trigger dan memastikan test gagal.

---

## 7. Hak akses (K-8: pola sekarang)

Izin baru ditambahkan di `src/lib/permissions.ts`, diuji di `tests/integration/role-matrix.test.ts`.

| Aksi | Admin | Finance Manager | Staf Adm. Keuangan | Izin |
|---|:--:|:--:|:--:|---|
| Melihat laporan akrual, daftar tagihan, nota kredit, jadwal | ✔ | ✔ | ✔ hanya-baca | `finance:view` (yang ada) |
| Mengisi periode program pada draft invoice | ✔ | ✔ | ✔ (draft sendiri) | `invoice:create` (yang ada) |
| Mengubah jadwal program invoice terbit, inventarisasi 2026 | ✔ | ✔ | — | `revenue:reschedule` (baru) |
| Nota kredit tanpa refund: ajukan | ✔ | ✔ | ✔ | `creditnote:submit` (baru) |
| Nota kredit: setujui & terbitkan, batalkan | ✔ | ✔ | — | `creditnote:approve` (baru) |
| Refund (otomatis membuat nota kredit) | ✔ | ✔ | — | `payment:reverse` (yang ada) |
| Tagihan pemasok: catat | ✔ langsung berlaku | ✔ langsung berlaku | ✔ **menunggu persetujuan** | `bill:record` (baru) |
| Tagihan pemasok: setujui/tolak/batalkan | ✔ | ✔ | — | `bill:approve` (baru); maker ≠ checker |
| Menautkan pembayaran ke tagihan, jadwal prabayar | ✔ | ✔ | ✔ (ikut entri kas yang menunggu persetujuan) | `expense:record` (yang ada) |
| Jurnal penyesuaian akrual (catat, balikkan) | ✔ | ✔ | — mencatat; ✔ **membaca** di Buku Jurnal (K-14, sama seperti jurnal manual) | `journal:record` (yang ada); baca `finance:view` |
| Pemasok: tambah & ubah kontak | ✔ | ✔ | ✔ | `bill:record` |
| Pemasok: ubah nama/NPWP bila sudah punya tagihan disetujui (K-14) | ✔ | ✔ | — | `bill:approve` |
| Saldo awal akrual: siapkan & kunci | ✔ | ✔ | lihat | `accrual:open` (baru) |
| Tutup buku (sekaligus foto akrual) | ✔ | ✔ | lihat daftar periksa | `books:lock` (yang ada) |

---

## 8. Paket kerja (urut prioritas)

Format tiap WP: **Tujuan · Lingkup · Skema · Aturan · Test & kriteria selesai · Bergantung pada · Estimasi** (1 hari = 1 developer).

### WP-00 — Dokumentasi keputusan · 0,5 hari

- **Lingkup:**
  - Tambahkan keputusan #68–#75 (isi K-1…K-8 + konsekuensinya dari §1) ke `docs/BUSINESS-DECISIONS.md`.
  - Ubah keputusan #26 dan #35 menjadi: *"buku kas tetap; buku akrual resmi mulai 1 Jan 2027"*.
  - Tambahkan bagian `§10m Buku akrual` di `docs/ARCHITECTURE.md` (ringkas §3, §5, dan §6 dokumen ini).
  - Perbaiki README: frasa "basis kas, SAK EMKM" diganti pemisahan *buku kas internal* vs *laporan resmi basis akrual (SAK EMKM)*.
- **Selesai bila:** dokumen konsisten. Tidak ada perubahan kode.

### WP-01 — Fondasi: akun, konstanta, test emas kas · 2 hari

- **Lingkup:**
  1. Migrasi akun §4 + `coa-seed.ts`.
  2. Kolom `company_settings.accrualStartDate DATE NULL` (diisi 2027-01-01 lewat migrasi data; terkunci oleh trigger setelah saldo awal akrual dikunci di WP-09).
  3. `ACCRUAL_MATERIALITY = 500_000` di `src/lib/accounting/limits.ts`.
  4. Pengetatan pagar §4 (service `journals.ts`/`cash-entries.ts` + trigger, hanya untuk INSERT baru).
  5. **Test emas kas** (`tests/integration/cash-golden.test.ts`):
     - Fixture fuzz bersemi tetap (≥ 300 kejadian: invoice, DP, pembayaran, pembalikan, refund, entri kas, transfer, jurnal manual, pra-saldo-awal, tanpa akun).
     - Serialisasi kanonik dari neraca saldo, buku besar semua akun, laba rugi, neraca, dan arus kas basis kas.
     - Bandingkan dengan file baseline `tests/fixtures/cash-golden.json`.
     - Baseline dibuat **sebelum** perubahan lain di WP ini. Commit pertama WP-01 hanya berisi test + baseline.
- **Selesai bila:** seluruh suite lulus; test emas lulus; jurnal manual baru ke akun akrual ditolak (service + SQL langsung).
- **Bergantung pada:** —

### WP-02 — Mesin akrual murni (R0–R5, R10) · 5 hari  ⭐

- **Lingkup:**
  - `recognition.ts`, `allocation.ts`, `opening.ts`, `derive.ts`, dan `invariants.ts` (§5.4) untuk invoice, pembayaran, nota kredit, pembatalan, dan saldo awal.
  - Input R6–R9 disiapkan sebagai array kosong; diisi di WP-06–WP-08.
  - **Belum ada** IO, UI, maupun tabel.
- **Test:** unit hitung tangan untuk setiap baris R, termasuk:
  - program lintas bulan dan lintas tahun;
  - program 1 hari;
  - invoice terbit setelah program selesai (*catch-up*);
  - DP sebelum tanggal invoice;
  - PPh dipotong;
  - PPN inklusif dan eksklusif;
  - diskon tambahan, transport, dan administrasi;
  - nota kredit sebagian maupun penuh, sebelum maupun sesudah program berjalan;
  - batal setelah refund penuh;
  - pembayaran tanpa akun dan pra-saldo-awal;
  - R3c.
  - Ditambah fuzz murni untuk I-1…I-5.
- **Selesai bila:** semua invarian lulus pada 1.000 skenario acak bersemi; cakupan cabang `accrual/*` ≥ 95%.
- **Bergantung pada:** WP-01.

### WP-03 — Periode pelaksanaan program pada invoice · 4 hari  ⭐ (dibutuhkan paling awal oleh staf)

- **Skema:**
  - `invoice_items.programStart DATE NULL`, `invoice_items.programEnd DATE NULL`, `invoice_items.recognition` enum `PROGRAM | AT_ISSUE` (bawaan `PROGRAM`).
  - Hanya dapat diubah selagi induk `DRAFT`; trigger `invoice_items` yang ada sudah menjamin ini, verifikasi dengan test SQL.
  - `products.revenueRecognition` enum `PROGRAM | AT_ISSUE` (bawaan `PROGRAM`). Hanya produk berbendera `AT_ISSUE` yang boleh dipilih tanpa periode (mis. penjualan modul/buku). ~~Kelola produk = Admin, seperti sekarang.~~ Kelola produk = `product:manage` (Administrator, Finance Manager, Staf Administrasi Keuangan); mengisi/mengubah bendera selain bawaan `PROGRAM` butuh `revenue:reschedule` (Administrator/Finance Manager) — menyalin perilaku kode (`lib/permissions.ts`, API.md), audit C-19.
  - Tabel **append-only** `revenue_recognition_plans`: `id, invoiceItemId, seq, programStart, programEnd, recognition, effectiveFrom, reason, createdById, createdAt`. Unik `(invoiceItemId, seq)`; trigger menolak UPDATE/DELETE.
  - `issueInvoice` membuat `seq = 1` dari kolom draft **di dalam transaksi penerbitan yang sama**.
- **Aturan:**
  - `submitInvoice`/`issueInvoice`: untuk `invoiceDate ≥ accrualStartDate`, setiap baris `PROGRAM` **wajib** punya `programStart ≤ programEnd`. Rentang maksimal 366 hari. `programStart` boleh sebelum tanggal invoice.
  - Error memakai pola validasi field yang ada (`items.N.programStart`).
  - Invoice yang diterbitkan sebelum WP-03 live tetapi bertanggal ≥ S diisi lewat **inventarisasi** (WP-09).
  - Ubah jadwal setelah terbit (`revenue:reschedule`, alasan ≥ 5 karakter): `effectiveFrom` = hari setelah periode akrual tertutup terakhir; hanya mengatur sisa yang belum diakui. Trigger menolak `effectiveFrom ≤ accrualLockedThrough` (WP-10).
  - **PDF invoice tidak berubah.** Periode program hanya tampil di layar detail invoice.
- **UI:**
  - Kolom "Periode pelaksanaan" per baris di form invoice, dengan tombol "Terapkan ke semua baris".
  - Penyetuju melihatnya saat verifikasi.
  - Panel "Jadwal pengakuan pendapatan" di detail invoice: segmen, sudah diakui, sisa, dan riwayat perubahan jadwal.
- **Test:** validasi, alur ajukan→terbit, kegagalan atomik (nomor tidak hangus), SQL langsung ke `revenue_recognition_plans`, role matrix, E2E form.
- **Bergantung pada:** WP-01. Bisa paralel dengan WP-02.
- **Status:** selesai (lihat ARCHITECTURE §10m).

### WP-04 — Buku & laporan akrual · 5 hari  ⭐

- **Lingkup:**
  1. `loadAccrualGl(upTo)` memuat sumber, memanggil `deriveAccrualLines`, dan menolak `to < accrualStartDate` dengan pesan *"Buku akrual dimulai 1 Januari 2027"*.
  2. Parameter `basis=cash|accrual` (Zod; bawaan `cash`) pada `GET /api/finance/statements/:type` dan `/api/finance/ledger`, `journal-book`. Laporan `cashflow` mengabaikan `basis`.
  3. Halaman `/statements`: pengalih **Akrual (resmi) | Kas (internal)**. Untuk tanggal ≥ S bawaannya **Akrual**, sesuai K-2.
  4. Judul & penafian di layar, CSV, Excel, PDF:
     - akrual: *"Laporan Keuangan — Basis Akrual (SAK EMKM). Belum dilengkapi Catatan atas Laporan Keuangan."*
     - kas: *"Laporan Manajemen — Basis Kas (internal)."*
  5. Pembanding (`compare=previous|year`) untuk basis akrual; kolom pembanding sebelum S = "tidak tersedia".
  6. **Pemeriksaan silang** pada neraca akrual: kas (I-1) dan piutang (I-3).
  7. Laporan baru: **Rekonsiliasi Laba Kas ↔ Akrual** (I-7, `bridge.ts`), **Pendapatan Diterima di Muka** (per invoice/baris: nilai, diakui, sisa, jadwal), **Uang Muka Pelanggan**.
  8. Pajak (`/taxes`): tambahkan saldo 2-1210 menurut buku akrual di samping rekap PPN dua sisi yang ada. Rekap lama tidak diubah.
- **Test:** `report-accrual-round1..2` (layar = CSV = Excel = PDF; kolom pembanding identik dengan laporan biasa), API tanpa `basis` = respons lama byte per byte, role matrix.
- **Bergantung pada:** WP-02, WP-03.
- **Status:** selesai (lihat ARCHITECTURE §10m).

### WP-05 — Nota kredit · 5 hari

- **Skema:**
  - `credit_notes`: `id, number (unik, NULL saat draft), invoiceId, creditNoteDate, amount, vatAmount, reason, status (DRAFT|SUBMITTED|ISSUED|CANCELLED), refundPaymentId (unik, nullable), createdById, submittedAt/ById, issuedAt/ById, cancelledAt/ById, cancelReason, requestKey/requestHash`.
  - Penomoran: tabel urut tersendiri (pola `invoice_number_sequences`, format bawaan `NK/{YYYY}/{SEQ:4}`, dialokasikan di transaksi penerbitan).
  - Trigger: isi beku setelah `SUBMITTED`; `ISSUED` tak dapat dihapus; `CANCELLED` hanya dari `ISSUED` tanpa refund aktif.
- **Aturan:**
  - Σ nota kredit terbit ≤ `total` invoice.
  - `vatAmount` dihitung proporsional dari pajak invoice (pola kumulatif seperti `vatForPayment`; Σ PPN nota kredit ≤ pajak invoice).
  - Tanggal ≥ S dan periode terbuka.
  - **Refund ≥ S:** `refundPayment` membuat nota kredit `ISSUED` **di transaksi yang sama**:
    - `amount = −(amount + withholdingAmount)` dan `vat = −vatAmount` dari baris refund;
    - alasan = alasan refund;
    - nomor dialokasikan.
    - Refund yang dibalik (`REFUND_REVERSAL`) otomatis membatalkan nota kreditnya.
    - **Angka kas refund tidak berubah.**
  - Pembatalan invoice setelah nota kredit: R5 hanya membalik sisa.
  - **Invoice tidak diubah:** `paidAmount/balanceAmount/paymentStatus` tetap seperti sekarang. Tampilan menambahkan "Nota kredit" dan "Sisa setelah nota kredit"; invoice yang sisa setelah nota kreditnya = 0 berlencana **"Selesai (nota kredit)"** dan dikeluarkan dari daftar/ringkasan *jatuh tempo*. Daftar Piutang menambah kolom yang sama (kolom lama tetap).
- **PDF:** `CreditNotePdf.tsx`. Pakai ulang kepala, identitas, cap, dan tanda tangan dari `companySnapshot` invoice. Isi: nomor nota kredit, rujukan nomor invoice, nilai, PPN, alasan, terbilang. Draft diberi watermark DRAFT seperti invoice.
- **Test:** hitung tangan, refund penuh + batal, refund sebagian berulang, balapan klik ganda, SQL langsung, I-3/I-5, role matrix, PDF.
- **Bergantung pada:** WP-02, WP-04.
- **Status:** selesai (lihat ARCHITECTURE §10m).

### WP-06 — Jurnal penyesuaian akrual · 4 hari

- **Skema:** `accrual_journals` + `accrual_journal_lines`, **terpisah** dari `journal_entries` sehingga buku kas tidak tersentuh.
  - Kolom: `kind (ACCRUED_EXPENSE | ACCRUED_REVENUE | OPENING | OTHER)`, `journalDate`, `autoReverse` (bawaan true untuk `ACCRUED_*` & `OPENING`), `reversesId`, `description`, `reference`, `reason`, `requestKey/Hash`, `createdById`.
  - Trigger diadopsi dari `journal_guards`: append-only, seimbang saat COMMIT, pembalik persis sekali, tanggal ≥ S, periode akrual terbuka.
- **Akun yang dilarang:** akun kas/bank, 1-1300, 1-1450, 2-1100, 2-1300, 2-1310, 3-2200. Piutang, utang, dan pendapatan ditangguhkan hanya boleh diubah lewat sub-bukunya. 4-1100 **boleh**, untuk pendapatan masih harus diterima: Dr 1-1310 / Cr 4-1100.
- **Pembalik otomatis:** diturunkan di mesin (R6) pada tanggal 1 bulan berikutnya, bukan disimpan. Pembalikan manual (koreksi) disimpan sebagai baris pembalik.
- **Templat berulang:** `accrual_templates` (nama, akun, perkiraan nominal) untuk gaji, honor instruktur/asesor, sewa, dan utilitas. Daftar periksa tutup buku menanyakan templat yang belum dicatat bulan itu.
- **UI:** halaman `/accruals` (Finance Manager/Admin). Peringatan lunak bila nominal < `ACCRUAL_MATERIALITY`: *"di bawah batas materialitas; boleh dicatat sebagai pengeluaran kas saat dibayar"*.
- **Test:** pola `journal-idempotency` + `ledger-round2` + fuzz I-2/I-7.
- **Bergantung pada:** WP-02.
- **Status:** selesai (lihat ARCHITECTURE §10m).

### WP-07 — Tagihan pemasok & utang usaha · 6 hari

- **Skema:**
  - `vendors`: nama, NPWP, kontak; pencegahan duplikasi seperti pelanggan.
  - `vendor_bills`: `vendorId, billNumber (no. tagihan pemasok), billDate, dueDate, status (PENDING|APPROVED|REJECTED|CANCELLED), isOpening, proofFileId, total, vatAmount`.
  - `vendor_bill_lines`: `coaAccountId` beban/aset, `amount`, `description`.
  - `vendor_bill_payments` (append-only): `billId, cashEntryId, amount`.
- **Aturan:**
  - Bukti wajib > Rp1.000.000, mengikuti `PROOF_REQUIRED_ABOVE`.
  - Maker ≠ checker.
  - `isOpening` hanya untuk `billDate < S` dan hanya sebelum saldo awal akrual dikunci.
  - Tautan bayar: entri kas OUT `APPROVED`/`PENDING`, akun lawan ∈ akun baris tagihan, Σ tautan ≤ sisa tagihan, Σ tautan per entri ≤ nominal entri. Pembalikan entri membuat tautan tidak berlaku (diturunkan).
  - Tombol **"Bayar tagihan"** membuka form entri kas yang sudah terisi (akun lawan, nominal, keterangan) lalu membuat tautan **di transaksi yang sama**.
  - **Entri kas tetap mencatat akun beban sebagai lawan**, jadi buku kas tidak berubah.
- **Laporan:** Daftar Utang & umur utang (pola laporan piutang). Lonceng: tagihan menunggu persetujuan dan tagihan jatuh tempo.
- **Test:** hitung tangan, balapan tautan ganda, SQL langsung, I-6, role matrix, E2E.
- **Bergantung pada:** WP-02.
- **Status:** selesai (lihat ARCHITECTURE §10m).

### WP-08 — Beban dibayar di muka · 3 hari

- **Skema:** `prepaid_schedules` (append-only, `seq` terbaru): `cashEntryId, coverageStart, coverageEnd, amount (≤ nominal entri), reason, createdById`.
- **Aturan:**
  - Hanya untuk entri kas OUT ke akun BEBAN.
  - Segmen amortisasi bulanan (§5.1).
  - Jadwal tidak boleh mengubah amortisasi bertanggal dalam periode akrual tertutup.
  - Pada form pengeluaran: bila nominal ≥ `ACCRUAL_MATERIALITY`, tampilkan pertanyaan *"Apakah pembayaran ini untuk manfaat lebih dari 1 bulan?"* dan isian periode manfaat. Staf boleh mengisi; ikut disetujui bersama entri.
- **Test:** hitung tangan, pembalikan entri, I-6, fuzz.
- **Bergantung pada:** WP-02.
- **Keputusan pimpinan (7 Des 2026, saat WP-08 dikerjakan):**
  1. Entri bertanggal < `S` boleh dijadwalkan; sisa per `S−1` menjadi saldo awal Dr 1-1500 / Cr 3-2100. Jadwal pertama harus berakhir ≥ `S`. Masih dapat diubah sampai WP-09 mengunci saldo awal.
  2. Akhir manfaat jadwal pertama harus setelah akhir bulan pembayaran; awal manfaat boleh sebelum tanggal bayar (catch-up dibebankan pada tanggal bayar); periode maksimal 1.096 hari.
  3. Rumus harian §5.1; satu jurnal amortisasi per entri per bulan (Dr beban entri / Cr 1-1500).
  4. Jadwal baru (alasan ≥ 5 karakter) berlaku sejak max(tanggal entri, `accrualLockedThrough` + 1) (WP-10; sebelum ada bulan akrual beku = sejak tanggal entri, menggantikan jadwal seluruhnya); nominal baru tidak boleh kurang dari bagian yang sudah dibebankan sebelum tanggal itu; "hentikan" = akhir manfaat lebih awal. Staf hanya entri miliknya yang menunggu; FM/Admin entri mana pun. Penyetuju mengirim urutan jadwal yang dilihatnya (berbeda → 409).
  5. Pembalikan entri pada tanggal R: Cr 1-1500 sisa + Cr beban bagian yang sudah dibebankan; segmen yang memuat R tidak dibukukan. Koreksi rekonsiliasi bank atas entri berjadwal ditolak; jadwal baru pada entri yang dibalik ditolak.
  6. Nominal jadwal ≤ nominal entri. Tautan tagihan pemasok dan jadwal prabayar pada entri yang sama saling eksklusif.
  7. Pertanyaan di form muncul bila nominal ≥ Rp500.000 dan buku akrual aktif; di bawahnya lewat aksi baris "Jadwal prabayar" dengan peringatan lunak.
  8. Laporan "Beban Dibayar di Muka", pemeriksaan silang 1-1500 di neraca akrual, lencana "Prabayar", dan pemeriksaan `db:reconcile`.
- **Status:** selesai (lihat ARCHITECTURE §10m).

### WP-09 — Saldo awal akrual 1 Januari 2027 · 5 hari  ⭐

- **Status:** selesai (lihat ARCHITECTURE §10m).

- **Lingkup:** wizard `/accruals/opening` (`accrual:open`):
  1. **Pindahan buku kas per 31 Des 2026**, hanya-baca.
     - Syarat: **periode kas Desember 2026 sudah ditutup**.
     - Tanpa itu wizard hanya pratinjau dan tidak bisa dikunci.
  2. **Piutang per invoice** (otomatis) + daftar jurnal manual kas yang menyentuh 1-1300/2-1100 beserta selisih reset; masing-masing wajib dikonfirmasi.
  3. **Inventarisasi program**:
     - Mencakup (a) invoice `invoiceDate < S` yang programnya berlangsung ≥ S dan (b) invoice ≥ S yang terbit sebelum WP-03 live.
     - Daftar invoice dengan isian periode per baris.
     - **Impor CSV** sesuai format §10.
     - Hasilnya ditulis ke `revenue_recognition_plans`.
  4. **Uang muka pelanggan** (otomatis).
  5. **Tagihan pemasok pembuka** (`isOpening`) + impor CSV.
  6. **Beban masih harus dibayar pembuka** (jurnal `OPENING`) + impor CSV.
  7. **Prabayar pembuka** (jadwal pada entri kas 2026) + impor CSV.
  8. **Ringkasan**: neraca akrual per 1 Jan 2027 vs neraca kas per 31 Des 2026 dengan rincian selisih ekuitas per pos.
  9. **Kunci saldo awal akrual**: alasan + pernyataan. Tabel `accrual_openings` (append-only: foto + sha256 + pengguna + waktu). Setelah dikunci: `accrualStartDate` dan data `isOpening`/inventaris pra-S beku (trigger).
- **Buka kembali:** hanya bila belum ada periode akrual yang ditutup; alasan wajib; audit.
- **Test:** hitung tangan dengan data mirip produksi (salin skenario `case-01151-full-history`), adversarial (kunci tanpa Desember tertutup, ubah data pra-S setelah kunci), I-1/I-2/I-7.
- **Bergantung pada:** WP-02, WP-03, WP-04. Bagian 5–7 ditambahkan bila WP-06/07/08 sudah selesai; wizard tetap bisa dikunci tanpa bagian itu bila Finance Manager menyatakan "tidak ada".
- **Keputusan pimpinan (8 Des 2026, saat WP-09 dikerjakan):**
  1. Membuka kembali periode kas bulan `S−1` (Desember 2026) **ditolak** selama saldo awal akrual terkunci; buka kunci saldo awal akrual dulu (alasan + audit).
  2. Syarat kunci **ketat** (semua WAJIB): Desember 2026 tertutup **dan** neraca saldo kas per `S−1` sama persis dengan foto tutup buku Desember (hash); tidak ada tagihan pemasok pembuka atau entri kas < `S` berjadwal prabayar yang masih menunggu; pemeriksaan silang neraca akrual per `S` cocok (kas, piutang, utang usaha, prabayar); setiap jurnal manual kas < `S` yang menyentuh 1-1300/2-1100 dikonfirmasi satu per satu.
  3. Jurnal akrual `OPENING` (beban masih harus dibayar pembuka) tetap dapat dicatat/dibalik walau periode kas Januari 2027 sudah ditutup, **sampai** saldo awal akrual dikunci (buku kas tidak tersentuh). Setelah kunci: beku.
  4. Wizard dapat dibuka sebagai **pratinjau** sejak sekarang (Desember 2026), termasuk impor CSV; tombol kunci baru aktif setelah syarat terpenuhi.
  5. Baris invoice 2026 tanpa periode = program selesai di 2026. Tidak wajib diputuskan per baris: wizard menampilkan daftar periksa, Finance Manager menyatakan inventarisasi lengkap saat mengunci.
  6. Sebelum kunci, periode program invoice bertanggal < `S` **boleh dikoreksi mundur** sejak tanggal invoice (mengubah pendapatan diterima di muka per `S`). Setelah kunci, perubahan hanya berlaku ≥ `S`.
  7. Invoice bertanggal < `S` yang dibatalkan pada/setelah `S` tetap boleh diinventarisasi sebelum kunci.
  8. Impor G0-3: `nominal` = sisa belum dibayar per 31 Des 2026 (tanpa PPN); baris dengan pemasok + nomor tagihan sama digabung; pemasok baru dibuat setelah dikonfirmasi di pratinjau; bukti = satu daftar G0-3 bertanda tangan (PDF/gambar) yang diunggah FM untuk semua tagihan hasil impor itu.

### WP-10 — Tutup buku akrual · 4 hari

- **Skema:**
  - `accounting_period_accrual_snapshots` (append-only): `year, month, snapshot, snapshotHash, createdAt, createdById, supersededAt` (untuk buka kembali).
  - `accrualLockedThrough` diturunkan dari tabel ini, sejajar `booksLockedThrough`.
  - **Tabel `accounting_periods` tidak disentuh** (kolomnya). Trigger penolak/penanda pada tabel ini disahkan sebagai pengecualian K-12 (§2).
- **Aturan:**
  - Untuk bulan ≥ S setelah saldo awal akrual dikunci, `closePeriod` **juga** menyusun foto akrual dalam transaksi yang sama.
  - `reopenPeriod` menandai foto akrual bulan itu `superseded`.
  - **Aktivasi:** bulan ≥ S yang sudah ditutup sebelum WP-10 live dibuatkan foto akrualnya lewat aksi **"Bekukan buku akrual bulan …"**, berurutan, alasan wajib.
  - Pagar beku (pola `trg_freeze_guard`) untuk semua tabel akrual-saja: rencana pengakuan, nota kredit, tagihan, tautan bayar, prabayar, jurnal akrual. Tanggal ≤ `accrualLockedThrough` ditolak.
- **Daftar periksa tambahan:**
  - **WAJIB:** saldo awal akrual terkunci; I-1, I-2, I-3, I-6 cocok; foto akrual bulan lalu masih cocok (hash); tidak ada tagihan pemasok atau nota kredit `PENDING`/`SUBMITTED` bertanggal ≤ akhir bulan.
  - **PERINGATAN** (wajib diakui + catatan):
    - program dengan tanggal pelaksanaan di bulan itu: *"terlaksana sesuai jadwal? Bila tertunda, ubah jadwal sebelum menutup"*;
    - templat beban akrual belum dicatat;
    - *"tidak ada program terlaksana ≥ Rp500.000 yang belum diinvoice (atau sudah dicatat sebagai pendapatan masih harus diterima)"*;
    - tagihan jatuh tempo belum dibayar;
    - I-4 uang muka pelanggan, I-5 kekekalan pendapatan, I-7 jembatan laba bulan itu (keputusan #88, B-07).
  - WAJIB tambahan (B-08): saldo awal akrual dihitung ulang masih sama dengan hash saat dikunci.
- **Test:** `accrual-period-round1..3` (pola `period-round*`), balapan tutup vs pencatatan, uji mutasi.
- **Bergantung pada:** WP-04, WP-09. WP-05–WP-08 menambah pemeriksaan bila sudah ada.
- **Keputusan pimpinan (8 Des 2026, saat WP-10 dikerjakan):**
  1. **Kas boleh tutup dulu.** Bulan ≥ `S` boleh ditutup buku kasnya walau saldo awal akrual belum dikunci (butir "saldo awal akrual terkunci" menjadi PERINGATAN `accrual-opening` selama belum dikunci). Foto akrual bulan itu dibuat menyusul lewat **"Bekukan buku akrual bulan …"** (berurutan dari bulan `S`, alasan wajib, peringatan diakui). Selama ada bulan kas tertutup yang belum dibekukan, bulan berikutnya tidak dapat ditutup (WAJIB `accrual-previous`).
  2. **Satu tombol.** Setelah saldo awal dikunci, "Tutup bulan" = satu transaksi: syarat WAJIB kas **dan** akrual harus lolos, foto kas dan foto akrual dibuat bersamaan. Peringatan akrual yang diakui disimpan di foto akrual; peringatan kas tetap di periode kas.
- **Status:** selesai (8 Des 2026). Rincian teknis: `docs/ARCHITECTURE.md` bagian "Tutup buku akrual (WP-10)".

### Perbaikan hasil audit (8 Des 2026) — P0 / P1 / P2

- **P0 (gerbang rilis, sebelum merge ≤ 18 Des 2026):** [`docs/INSTRUKSI-P0-AUDIT-AKRUAL.md`](INSTRUKSI-P0-AUDIT-AKRUAL.md).
- **Status P0:** paket P0-1 … P0-8 dikerjakan 15 Des 2026 menurut [`INSTRUKSI-P0-AUDIT-AKRUAL.md`](INSTRUKSI-P0-AUDIT-AKRUAL.md); status penutupan per temuan ada di kolom/penanda "Status" laporan audit §5. Gerbang rilis K-10 (staging, UAT, merge, deploy) masih berjalan.
- **P1 (sebelum tutup buku Januari 2027) & P2 (bersama WP-11/WP-12):** daftar di laporan audit §8 dan INSTRUKSI-P0 §6.
- **Status P1:** B-06 … B-18 dan B-11 cabang B (#89) selesai 16 Des 2026. **Status P2:** C-01 … C-19 dan push nota kredit (B-12) dikerjakan 17 Des 2026
  (keputusan #90–#93); B-10 cabang B tetap menunggu hasil audit PPN inklusif produksi (K-13). Rincian per temuan: kolom "Status" laporan audit.

### WP-11 — Dashboard & lonceng · 2 hari

> **Status:** selesai 19 Des 2026 (keputusan #94 dashboard, #95 lonceng program berakhir; push `bill.pending` & `creditnote.submitted`). Rincian:
> ARCHITECTURE 10m-4. Tile akrual ditempatkan di section tersendiri tepat di bawah tile lama (tile lama tetap tiga, tidak diubah).

- Dashboard (≥ S):
  - tile **Pendapatan diakui (akrual)** di samping *Nilai invoice* dan *Penerimaan kas*;
  - tile **Pendapatan diterima di muka** (sisa);
  - grafik tren dengan garis ketiga *diakui*.
  - Angka dan tile lama **tidak diubah**.
- Lonceng: tagihan menunggu persetujuan, nota kredit menunggu persetujuan, program berakhir bulan ini, tagihan jatuh tempo.
- Notifikasi push (kategori baru di `notification-catalog.ts`): `bill.pending`, `creditnote.submitted`.

### WP-12 — Panduan, UAT, rilis · 3 hari

> **Status:** selesai 20 Des 2026 (sisi perangkat lunak & dokumen). Bab 23–28 di `docs/panduan/bab/` (PDF tiga peran dibangun ulang);
> lembar [UAT-AKRUAL-JANUARI-2027.md](UAT-AKRUAL-JANUARI-2027.md) (ditautkan dari `UAT.md`); smoke akrual di `scripts/smoke.mjs` (hanya-baca, DEPLOYMENT langkah 5).
> **UAT paralel Januari 2027 sendiri belum dijalankan** — dilaksanakan setelah tutup bulan Januari bersama akuntan eksternal; kriteria go-live selisih 0.

- Bab panduan baru di `docs/panduan/bab/`:
  - 23 Buku akrual & cara membaca dua laporan;
  - 24 Periode program & jadwal pengakuan;
  - 25 Nota kredit;
  - 26 Tagihan pemasok;
  - 27 Jurnal penyesuaian & prabayar;
  - 28 Saldo awal akrual & tutup buku akrual.
- Perbarui PDF panduan per peran.
- `docs/UAT.md`: skenario paralel bulan **Januari 2027**. Akuntan menghitung manual laba rugi & neraca akrual, lalu dicocokkan dengan sistem. Kriteria go-live: selisih 0.
- Smoke test pasca-deploy untuk laporan akrual.

---

## 9. Jadwal & urutan sesi

Hari ini **6 Desember 2026**. Karena buku akrual **diturunkan dari data**, perangkat lunaknya boleh selesai **setelah** 1 Januari 2027. Laporan Januari tetap bisa dihasilkan mundur, **asalkan datanya terkumpul** (§10). Satu-satunya fitur yang sebaiknya live secepatnya adalah WP-03, supaya staf langsung mengisi periode program di invoice dan tidak perlu register manual lama-lama.

| Gelombang | Sesi | Paket | Target selesai | Hasil bisnis |
|---|---|---|---|---|
| 0 | (tim keuangan) | SOP §10 | 31 Des 2026 | data pembuka & data Januari terkumpul |
| 1 | Sesi 1 | WP-00 + WP-01 | pertengahan Des 2026 | fondasi + pagar regresi |
| 1 | Sesi 2 | WP-03 | awal Jan 2027 | staf mengisi periode program di invoice |
| 1 | Sesi 3 | WP-02 | pertengahan Jan 2027 | mesin akrual teruji |
| 2 | Sesi 4 | WP-04 | akhir Jan 2027 | laba rugi & neraca akrual |
| 2 | Sesi 5 | WP-09 | pertengahan Feb 2027 (setelah Desember 2026 ditutup) | saldo awal akrual terkunci |
| 3 | Sesi 6 | WP-05 | akhir Feb 2027 | nota kredit |
| 3 | Sesi 7 | WP-06 + WP-08 | pertengahan Mar 2027 | jurnal penyesuaian & prabayar |
| 3 | Sesi 8 | WP-07 | akhir Mar 2027 | utang usaha |
| 4 | Sesi 9 | WP-10 + WP-11 | awal Apr 2027 | tutup buku akrual Jan–Mar |
| 4 | Sesi 10 | WP-12 + UAT | pertengahan Apr 2027 | **laporan akrual resmi Q1 2027** |

Total ±49 hari kerja developer. Standar pengujian repo ini (fuzz + oracle SQL + uji mutasi) menyumbang ±40% waktu dan **sengaja dipertahankan**.

---

## 10. Gelombang 0 — SOP tim keuangan (mulai sekarang, tanpa developer)

Semua daftar di bawah nanti **diimpor** lewat wizard WP-09. Pakai format CSV ini persis: UTF-8, pemisah `;`, tanggal `YYYY-MM-DD`, nominal tanpa titik/koma.

**Template siap pakai + petunjuk pengisian:** `docs/akrual/template-csv/` (mulai dari `PETUNJUK.md`). Pengertian kolom di petunjuk itu **mengikat** untuk importir WP-09 (mis. pada G0-3 `nominal`/`ppn_masukan` = bagian yang belum dibayar per 31 Des 2026; pada G0-6 = nilai penuh tagihan; **selama lembaga non-PKP (#110) `nominal` = nilai termasuk PPN dan `ppn_masukan` = 0** — aturan sementara sampai akuntan dan konsultan pajak mengesahkan perlakuan PPN masukan non-PKP, kembali ke DPP + PPN terpisah bila lembaga menjadi PKP (#129); satu tagihan multi-akun = beberapa baris dengan `pemasok` + `no_tagihan` sama; jadwal berubah = baris baru, yang terakhir berlaku). Importir wajib menerima BOM UTF-8 dan akhir baris CRLF. **Koreksi 22 Des 2026:** importir di `main` (`accrual-opening.ts`) hanya menerima CSV dengan judul kolom persis; workbook `Template-Persiapan-Akrual-2027.xlsx` (v2) karenanya menyediakan lembar ekspor `CSV G0-1`…`CSV G0-5` yang kolomnya persis format importir (diuji dengan `parseCsv` dari `main`). Tidak ada perubahan kode FMS yang diperlukan. Satu baris item invoice hanya sekali per impor (importir menolak duplikat). Bila daftar kode akun berubah, perbarui `REFERENSI_kode-akun.csv` dan lembar `REFERENSI` di workbook bersamaan.

| # | Tugas | Tenggat | Format CSV (kolom) |
|---|---|---|---|
| G0-1 | **Inventarisasi program**: semua invoice 2026 yang programnya **masih/akan berlangsung** pada atau setelah 1 Jan 2027 | 31 Des 2026 | `nomor_invoice;no_baris;tanggal_mulai;tanggal_selesai;catatan` |
| G0-2 | **Register periode program** untuk setiap invoice yang terbit mulai 1 Jan 2027, sampai WP-03 live | berjalan | sama dengan G0-1 |
| G0-3 | **Tagihan pemasok belum dibayar per 31 Des 2026** ≥ Rp500.000 (honor, sewa, vendor, dll.) | 5 Jan 2027 | `pemasok;npwp;no_tagihan;tanggal_tagihan;jatuh_tempo;kode_akun;nominal;ppn_masukan;keterangan` |
| G0-4 | **Beban terutang per 31 Des 2026** ≥ Rp500.000 tanpa tagihan (gaji Desember dibayar Januari, honor, utilitas) | 5 Jan 2027 | `kode_akun;nominal;keterangan` |
| G0-5 | **Pembayaran di muka** 2026 ≥ Rp500.000 yang manfaatnya melewati 1 Jan 2027 (sewa, lisensi, asuransi) | 5 Jan 2027 | `tanggal_bayar;nominal;kode_akun;manfaat_mulai;manfaat_selesai;keterangan` (dicocokkan ke entri kas) |
| G0-6 | **Register tagihan pemasok** Januari 2027 dst. ≥ Rp500.000 (tanggal terima tagihan, bukan tanggal bayar), sampai WP-07 live | berjalan | sama dengan G0-3 |
| G0-7 | **Refund** sejak 1 Jan 2027: catat alasan lengkap di kolom alasan refund. Nota kredit dibuat mundur otomatis oleh migrasi WP-05 | berjalan | — |
| G0-8 | **Tutup buku kas Desember 2026** paling lambat 10 Jan 2027. Ini prasyarat mengunci saldo awal akrual. | 10 Jan 2027 | — |

Penanggung jawab yang disarankan: Staf Administrasi Keuangan menyusun, Finance Manager memeriksa dan menandatangani daftar G0-1, G0-3, G0-4, dan G0-5.

---

## 11. Di luar cakupan / tahap lanjutan (setelah Q1 2027)

| Topik | Catatan |
|---|---|
| Register aset tetap & penyusutan otomatis | Sementara tetap lewat jurnal manual kas (berlaku di kedua buku) |
| Penyisihan & penghapusan piutang tak tertagih | Akun 1-1350 / 6-2100 ditambahkan saat dikerjakan |
| PPh 23/21 yang **kita** potong atas pembayaran ke pemasok | Belum ada di FMS; tagihan pemasok mencatat nilai bruto |
| Catatan atas Laporan Keuangan (CaLK) | Disusun bersama akuntan; laporan akrual tetap berpenafian "belum dilengkapi CaLK" |
| Estimasi PPh badan berbasis akrual | Modul pajak tetap seperti sekarang sampai konsultan pajak memutuskan dasar perhitungan |
| **Integrasi HRIS → FMS** | Payroll `APPROVED` dikirim lewat API mesin-ke-mesin yang ada (`/api/integration/v1`, HMAC) sebagai jurnal beban gaji akrual (gaji, BPJS pemberi kerja, utang PPh 21). HRIS belum mencatat tanggal bayar payroll; tanggal bayar diambil dari Kas & Bank FMS. |
| **Integrasi LMS → FMS** | Transaksi Midtrans `paid` (Laravel 11, `MidtransWebhookController`) dikirim sebagai pembayaran + pendapatan diterima di muka; diakui saat kelas selesai/periode akses. LMS belum punya refund. |
| **Integrasi website → FMS** | Pemesanan program dengan DP (`harga_dp`, `start_date`/`end_date`). **Prasyarat:** status bayar website saat ini hanya dari callback browser (tanpa webhook server Midtrans), sehingga bisa tidak sinkron dan harus dibenahi lebih dulu. |

---

## 12. Template perintah untuk sesi pengerjaan

Salin ke sesi baru (repo `triogikaedutama-inv`), ganti `WP-xx`:

```
Baca docs/RENCANA-AKRUAL.md (seluruhnya, terutama §2 Aturan main, §5 Spesifikasi, §6 Invarian, §7 Hak akses)
dan docs/ARCHITECTURE.md. Kerjakan WP-xx sesuai lingkup, skema, aturan, dan kriteria selesainya.
Jangan mengubah deriveLines/loadGl atau perilaku buku kas. Jalankan seluruh test (unit, integration, test emas kas,
E2E yang relevan) dan npm run db:reconcile sebelum selesai. Laporkan hasil test apa adanya, lalu commit & push.
Bila menemukan hal yang bertentangan dengan dokumen ini, berhenti dan tanyakan — jangan mengarang aturan keuangan.
```
