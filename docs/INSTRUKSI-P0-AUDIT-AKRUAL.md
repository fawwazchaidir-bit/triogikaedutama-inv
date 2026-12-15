# Instruksi Pengerjaan P0 — Perbaikan Hasil Audit Buku Akrual

> **Status:** siap dikerjakan. Keputusan pimpinan K-9 … K-14 sudah final (8 Desember 2026, [`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §1b,
> [`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md) #76–#81).
> **Dasar:** [`AUDIT-BUKU-AKRUAL-2026-12-08.md`](AUDIT-BUKU-AKRUAL-2026-12-08.md). Kode temuan (A-01, B-04, …) merujuk ke laporan itu.
> **Tenggat:** kode P0 selesai **Selasa 15 Desember 2026** → staging + UAT 16–17 Des → merge ≤ **18 Des** → deploy produksi ≤ **22 Des** (K-10).
> **Estimasi:** ±6 hari developer. Bila waktu tidak cukup, kerjakan menurut urutan §2. Paket bertanda **GERBANG** wajib selesai sebelum merge.

---

## 1. Aturan main (tidak boleh dilanggar)

Semua aturan [`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §2 tetap berlaku, ditambah K-12. Ringkasnya:

1. **Buku kas tidak bergeser satu rupiah pun.** `deriveLines`, `loadGl`, `statements.ts`, `payment-cash.ts`, dan `buildCashFlow` tidak diubah. Test emas kas (`tests/integration/cash-golden.test.ts`) harus lulus tanpa memperbarui baseline.
2. **Migrasi aditif.** Trigger baru pada tabel lama hanya boleh **menolak**, hanya untuk tanggal ≥ `S` atau data akrual, harus beruji, dan harus ditambahkan ke daftar pengecualian di RENCANA §2 (K-12).
3. **Test yang ada lulus tanpa diubah.** Bila sebuah assertion lama memang harus berubah karena keputusan K-9 … K-14, tulis alasannya di pesan commit **dan** tambahkan ke daftar pengecualian §2.4 di RENCANA.
4. **Ikuti standar repo:** fungsi murni di `src/lib/accounting/`, logika bisnis di `src/server/services/`, izin lewat `assertCan`, perubahan data + audit log dalam satu transaksi, pagar di trigger **dan** service, serta pola uji 3 lapis (hitung tangan · adversarial/SQL langsung · fuzz dengan oracle independen).
5. **Next.js 16:** patuhi `AGENTS.md` dan baca dokumentasi di `node_modules/next/dist/docs/` sebelum menyentuh route atau halaman.
6. **Sebelum selesai:** jalankan typecheck, lint, seluruh test unit dan integrasi, E2E akrual (`accrual-*`, `credit-notes`, `prepaid`, `vendor-bills`), dan `npm run db:reconcile`. Laporkan hasilnya apa adanya.

---

## 2. Daftar paket & urutan

| Urutan | Paket | Temuan / keputusan | Sifat | Estimasi |
|---|---|---|---|---|
| 1 | **P0-1** Pembalikan jurnal kas pra-`S` = koreksi saldo awal | A-01 · K-9 | **GERBANG** | 1,5 hari |
| 2 | **P0-2** Mesin tidak `throw` atas data bisnis + 2 aturan ke trigger | B-04 | **GERBANG** | 2 hari |
| 3 | **P0-3** Tutup celah pintas `fms.credit_note_backfill` | B-03 | **GERBANG** | 0,5 hari |
| 4 | **P0-4** `db:reconcile` menjalankan invarian buku berjalan | B-05 | **GERBANG** | 0,5 hari |
| 5 | **P0-5** Lonceng nota kredit menunggu persetujuan | B-12 | wajib | 0,5 hari |
| 6 | **P0-6** PPN inklusif — cabang menurut hasil pemeriksaan FM | B-10 · K-13 | wajib (cabang A) | 0,5 hari |
| 7 | **P0-7** Pesan galat: pembayaran setelah nota kredit & wizard saldo awal | K-11 · C-06 | wajib | 0,25 hari |
| 8 | **P0-8** Runbook deploy, lembar ringkas per peran, sinkron dokumen | A-02 · K-10 · K-14 | wajib (paralel) | 1 hari |

P0-8 dapat dikerjakan paralel oleh orang lain (non-developer boleh menyusun lembar ringkas, developer meninjau).

---

## 3. Rincian paket

### P0-1 · Pembalikan jurnal kas pra-`S` = koreksi saldo awal (K-9) — GERBANG

**Masalah (A-01, terbukti lewat reproduksi):** pembalik jurnal manual kas atas jurnal bertanggal < `S` boleh menyentuh 1-1300/2-1100 (`cashJournalAccountBlock` mengecualikan pembalik), lalu R10 menyalinnya apa adanya ke buku akrual. Akibatnya reset saldo awal rusak, I-3/I-6 gagal, dan tutup buku terblokir tanpa jalan koreksi. Reproduksi: laporan audit, lampiran A.

**Aturan (K-9):** untuk jurnal MANUAL berjenis `REVERSAL` yang bertanggal ≥ `S` dan membalik jurnal bertanggal < `S`, buku akrual mengalihkan kaki-kaki berikut ke **3-2100 Saldo Laba**:

- kaki **1-1300** dan **2-1100**;
- **seluruh** kaki akun berjenis **PENDAPATAN** dan **BEBAN**.

Kaki akun neraca lainnya tetap di akunnya. Debit/kredit dan nominal tidak berubah, hanya akunnya, sehingga jurnal tetap seimbang. **Buku kas tidak berubah.**

**Lingkup:**

1. **Masukan mesin** (`src/lib/accounting/accrual/types.ts`): tambahkan field `preStartReversalIds: readonly string[]` ke `AccrualInput`, berisi ID jurnal manual pembalik yang memenuhi aturan di atas. **Jangan** mengubah `GlManualJournal` di `ledger.ts`.
2. **Pemuat** (`src/server/services/accrual-ledger.ts`, `loadAccrualGlTx`): isi field itu dari `journal_entries` dengan syarat `entryType = 'REVERSAL'`, `journalDate >= S`, dan jurnal yang dibalik (`reversesJournalId`) bertanggal `< S`. Ambil dalam snapshot `REPEATABLE READ` yang sama.
3. **Mesin** (`src/lib/accounting/accrual/derive.ts`, R10):
   - Setelah `rest = cashLines.filter(...)`, petakan baris `source === "MANUAL" && preStartReversalIds.includes(sourceId)` sesuai aturan di atas.
   - Beri memo baris yang dialihkan: `"Koreksi saldo awal (pembalik jurnal sebelum <S>)"`.
   - Simpan himpunan ID dalam `Set` agar pencarian O(1).
4. **Jembatan laba** (`src/lib/accounting/accrual/bridge.ts`):
   - Tambahkan baris `prior-period` dengan label "Koreksi periode lalu (pembalik jurnal sebelum tanggal mulai buku akrual)".
   - Isinya: selisih laba kas − akrual yang berasal dari jurnal-jurnal itu, dihitung dari kaki laba rugi jurnal tersebut di **buku kas**, bukan dari ember 3-2100.
   - "Selisih tidak terjelaskan" harus tetap 0.
5. **Wizard saldo awal** (`src/server/services/accrual-opening.ts` dan halaman `/accruals/opening`): pada bagian "jurnal manual kas < `S` yang menyentuh 1-1300/2-1100", tambahkan teks SOP K-9: *"Koreksi atas jurnal ini sebaiknya diselesaikan sebelum tutup buku Desember 2026. Pembalikan sesudah 1 Januari 2027 dicatat sebagai koreksi saldo awal di buku akrual."*
6. **`db:reconcile`**: tambahkan butir yang memeriksa bahwa setiap jurnal pembalik yang memenuhi syarat tidak menyisakan kaki 1-1300, 2-1100, atau laba rugi di buku akrual (cukup lewat mesin, memakai pemeriksaan P0-4).
7. **Dokumentasi:** tambahkan baris "R10a" di ARCHITECTURE §10m (tabel aturan jurnal) dan di RENCANA §5.2.

**Test & kriteria selesai:**

- **Unit (hitung tangan),** di `tests/unit/accrual-round1-recording.test.ts` atau file baru:
  - skenario lampiran A → 1-1300 = 1.000.000, laba rugi Jan 2027 = 0, ~~3-2100 bertambah 500.000~~ → Db 500.000 & Kr 500.000, bersih 0 (koreksi: laporan audit P0 §3; keputusan #83), I-1…I-6 lulus;
  - varian untuk 2-1100;
  - varian dengan kaki aset tetap (1-2100) yang tetap di akunnya;
  - pembalik atas jurnal ≥ `S` **tidak** dialihkan.
- **Fuzz:** perluas `tests/unit/accrual-engine-fuzz.test.ts` dengan jurnal manual pra-`S` acak (1-1300/2-1100/laba rugi) dan pembaliknya ≥ `S`. I-1…I-6 harus lulus dan selisih jembatan laba tidak terjelaskan = 0. Model bayangan dihitung independen.
- **Integrasi** (buku nyata): jurnal 2026 pada 1-1300 → kunci saldo awal → `reverseJournal` bertanggal Jan 2027 → laporan neraca akrual cocok (pemeriksaan silang I-3 ✓), daftar periksa tutup buku Januari lulus WAJIB, buku kas (neraca saldo) sama persis dengan sebelum perubahan.
- Test emas kas lulus tanpa memperbarui baseline.
- **Uji mutasi:** matikan pengalihan di mesin → test unit dan integrasi di atas harus gagal.

### P0-2 · Mesin tidak `throw` atas data bisnis + dua aturan ke trigger — GERBANG

**Masalah (B-04):** dua aturan hanya ada di service:

- nominal jadwal prabayar baru ≥ bagian yang sudah diamortisasi (`prepaid.ts` `checkChangeAmount`);
- kapasitas tautan bayar tagihan pada setiap tanggal (`vendor-bills.ts` `linkCapacity`).

Bila dilanggar, mesin melempar `Error` (`accrual/prepaid.ts`: "lebih kecil daripada bagian yang sudah diamortisasi"). Akibatnya `loadAccrualGl` gagal, sehingga **semua laporan akrual, tutup buku, dan `db:reconcile` ikut gagal**.

**Lingkup:**

1. **Diagnostik umum di mesin** (`accrual/types.ts`):
   - Perluas `AccrualDiagnostic` menjadi bentuk umum: `{ code, severity: "ERROR" | "WARNING", source, sourceId, label, message }`.
   - Pertahankan field invoice lama sebagai opsional agar `PLAN_MISSING`/`PLAN_INVALID` tetap jalan.
   - Kode baru: `PREPAID_BELOW_AMORTIZED`, `BILL_OVERPAID_ON_DATE`, dan untuk setiap `throw new Error(...)` lain di `src/lib/accounting/accrual/*` yang dipicu **data bisnis**, kode yang sesuai. Inventaris dulu dengan `grep -n "throw new Error" src/lib/accounting/accrual/`.
   - Galat **pemrograman** (akun sistem tidak ada, argumen fungsi tidak sah) boleh tetap `throw`.
2. **Perilaku mesin saat diagnostik `ERROR`:**
   - Buku tetap tersusun dengan perlakuan aman yang terdokumentasi di komentar. Prabayar: sisa dibatasi 0 dan selisihnya dibebankan pada tanggal perubahan. Tagihan: kelebihan tautan tidak mengurangi 2-1100 di bawah 0, sisanya diperlakukan sebagai beban.
   - Diagnostik masuk `result.diagnostics`.
3. **Konsumen:**
   - **Daftar periksa tutup buku** (`accrual-periods.ts`): butir WAJIB baru `accrual-diagnostics`, gagal bila ada diagnostik `ERROR` bertanggal ≤ akhir bulan. Rinciannya menyebut sumber, nomor, dan pesan.
   - **Laporan akrual** (`/statements` basis akrual dan ekspor CSV/Excel/PDF): spanduk "Data perlu ditinjau: N masalah" bila ada diagnostik `ERROR`.
   - **`db:reconcile`:** cetak setiap diagnostik `ERROR` sebagai galat.
4. **Trigger** (migrasi baru, aditif):
   - `prepaid_schedules`: tolak `seq > 1` bila nominal baru < bagian yang sudah diamortisasi sebelum `effectiveFrom`. Implementasikan fungsi SQL `prepaid_amortized_before(cash_entry_id, tanggal)` yang meniru rumus segmen §5.1 (⌊sisa × hari / sisa hari⌋, segmen terakhir mengambil sisa, potong akhir bulan dan `S−1`).
   - `vendor_bill_payments`: tolak sisipan bila Σ tautan yang berlaku pada **tanggal mana pun ≥ tanggal entri** melebihi total tagihan, dengan logika yang sama seperti `linkCapacity`. Termasuk tautan yang entrinya dibalik kemudian, pada rentang [tanggal entri, tanggal pembalikan).
   - Petakan pesan trigger baru di `src/server/http.ts` menjadi `422` dengan kunci kolom yang sama seperti galat service (`prepaidAmount`, `amount`).

**Test & kriteria selesai:**

- **Unit:**
  - setiap kode diagnostik baru terpicu dari masukan yang melanggar;
  - mesin **tidak** melempar;
  - I-1 dan I-2 tetap lulus pada buku berdiagnostik.
- **Fuzz oracle:** `prepaid_amortized_before` (SQL) = hasil mesin untuk ≥ 200 jadwal acak. Jalankan di test integrasi terhadap DB nyata.
- **Integrasi (SQL langsung):**
  - sisipan jadwal prabayar dan tautan tagihan yang melanggar → ditolak trigger, galat terpetakan (bukan 500);
  - dengan trigger dimatikan (`session_replication_role = replica`), sisipkan baris pelanggar → laporan akrual tetap tampil dengan spanduk, tutup buku gagal pada `accrual-diagnostics`, dan `db:reconcile` keluar dengan galat.
- **Uji mutasi:** kembalikan `throw` di mesin → test "laporan tetap tampil" harus gagal.

### P0-3 · Tutup celah pintas `fms.credit_note_backfill` — GERBANG

**Masalah (B-03):** siapa pun yang bisa menjalankan SQL dapat menyetel `set_config('fms.credit_note_backfill','on',true)`. Setelah itu nota kredit dapat diterbitkan atau dibatalkan pada bulan yang buku kasnya sudah ditutup (migrasi `20261209000000_credit_note_fixes`, blok `IF NOT backfill THEN … booksLockedThrough`).

**Aturan:** pintas kunci buku hanya berlaku bila **semua** syarat berikut terpenuhi. Nota kredit manual **tidak pernah** dapat memakai pintas ini.

- **Terbit:** `NEW."refundPaymentId" IS NOT NULL`, dan `creditNoteDate` = tanggal pembayaran refund itu, dan baris pembayaran refund itu sudah ada sebelum transaksi ini (bukan disisipkan bersamaan untuk bulan tertutup).
- **Batal:** `NEW."cancelPaymentId" IS NOT NULL` dan `cancelDate` = tanggal pembayaran pembalik refund itu.
- Flag sesi tetap diperlukan. Ia tidak lagi cukup sendirian.

**Lingkup:** migrasi baru yang mengganti fungsi trigger nota kredit (aditif: `CREATE OR REPLACE FUNCTION` untuk fungsi milik modul akrual — bukan trigger lama). Fungsi `backfill_refund_credit_notes()` tetap bekerja.

**Test & kriteria selesai:**

- **Integrasi (SQL langsung):** dengan flag `on`, nota kredit **manual** bertanggal di bulan tertutup → ditolak. Nota kredit refund dengan tanggal ≠ tanggal refund → ditolak.
- `backfill_refund_credit_notes()` tetap berhasil atas refund lama pada bulan tertutup. Gunakan skenario yang ada di `creditnote-round2.test.ts`.
- **Uji mutasi:** kembalikan kondisi lama → test penolakan nota kredit manual harus gagal.

### P0-4 · `db:reconcile` menjalankan invarian buku berjalan — GERBANG

**Masalah (B-05):** RENCANA §6 dan ARCHITECTURE §10m menyatakan `db:reconcile` memeriksa invarian. Kenyataannya ia hanya memverifikasi hash kunci saldo awal dan foto periode.

**Lingkup** (`scripts/reconcile.ts`, butir baru "12. Invarian buku akrual berjalan"):

1. Bila `accrualStartDate` terisi dan hari ini ≥ `S`, muat buku akrual **sekali** sampai hari ini.
2. Jalankan `checkAccrualInvariants(input, result, dates)` dengan `dates` = setiap akhir bulan dari `S` sampai bulan berjalan, ditambah hari ini.
3. Laporkan I-1, I-2, I-3, I-6 sebagai **galat**, dan I-4, I-5 sebagai **peringatan**.
4. Gabungkan dengan diagnostik P0-2.

**Test & kriteria selesai:**

- Pola test reconcile yang ada: buku bersih → butir 12 bersih; buku dirusak (trigger dimatikan, baris pelanggar disisipkan) → butir 12 melaporkan invarian yang tepat dan proses keluar dengan kode ≠ 0.
- Waktu jalan reconcile pada fixture test emas tidak naik lebih dari 2×. Laporkan angkanya.

### P0-5 · Lonceng nota kredit menunggu persetujuan

**Masalah (B-12):** nota kredit `SUBMITTED` adalah butir WAJIB tutup buku, tetapi penyetuju tidak diberi tahu. Tagihan pemasok sudah punya lonceng `bill-pending`.

**Lingkup** (`src/server/services/notifications.ts`): butir `creditnote-submitted`, dengan pola yang sama persis seperti `bill-pending`:

- hanya untuk pemegang `creditnote:approve`;
- nota kredit yang diajukan oleh pengguna itu sendiri tidak dihitung;
- label "nota kredit menunggu persetujuan";
- `href` ke `/credit-notes?status=SUBMITTED`;
- tone `amber`.

Notifikasi **push** `creditnote.submitted` tetap di WP-11.

**Test:**

- **Integrasi:** staf mengajukan → lonceng FM bertambah 1, lonceng staf tidak.
- FM yang mengajukan nota kreditnya sendiri tidak melihat nota itu di lonceng.
- Setelah nota kredit terbit atau dikembalikan, hitungan lonceng turun.
- Tambahkan ke `role-matrix.test.ts` bila pola di sana mencakup lonceng.

### P0-6 · PPN inklusif (K-13)

**Langkah 0 (~~Finance Manager, paling lambat Sabtu 12 Des 2026~~ → Administrator menjalankan `npm run db:audit-ppn-inklusif` pada produksi paling lambat 16 Des 2026 pagi; Finance Manager membaca & mencatat — keputusan #84; tenggat awal terlewat):** periksa apakah ada invoice 2026 yang memakai konfigurasi pajak bermetode `INCLUSIVE`. Developer menyiapkan kueri hanya-baca: invoice terbit yang snapshot pajaknya bermetode `INCLUSIVE`, ditambah daftar `tax_configurations` aktif bermetode itu. Hasilnya ditulis di catatan rilis.

- **Cabang A — tidak dipakai (dikerjakan di P0):**
  - Service `submitInvoice`/`issueInvoice` menolak invoice bertanggal ≥ `S` yang memakai pajak `INCLUSIVE`, dengan galat per kolom: *"Pajak 'harga sudah termasuk PPN' tidak dapat dipakai mulai 1 Januari 2027 (keputusan #80). Gunakan pajak eksklusif."*
  - Tambahkan trigger penolak pada transisi ke `SUBMITTED`/`ISSUED` (masuk daftar pengecualian K-12 di RENCANA §2).
  - Form invoice menyembunyikan atau menonaktifkan pilihan pajak inklusif untuk tanggal ≥ `S`.
  - **Test:** service + SQL langsung; invoice < `S` tidak terpengaruh; test lama tetap lulus.
- **Cabang B — dipakai:** **tidak** dikerjakan di P0. Masuk P1 dengan tenggat keras **sebelum tutup buku Januari 2027**: R1/R4/R5 memisahkan `includedTaxAmount` ke 2-1210, DPP = total − PPN eksklusif − PPN inklusif. Laporkan ke CEO bahwa rekap PPN inklusif buku kas 2026 perlu ditinjau konsultan pajak.

### P0-7 · Pesan galat (K-11, C-06)

1. **`payments.ts`, galat `SETTLED_BY_CREDIT_NOTE` dan batas "melebihi sisa setelah nota kredit":** sebutkan sisa tagihan setelah nota kredit dan langkah SOP K-11, misalnya: *"Sisa tagihan setelah nota kredit Rp… . Bila pelanggan sudah mentransfer lebih: nota kredit keliru → minta Finance Manager membatalkannya; nota kredit benar → kelebihan dikembalikan ke pelanggan."* Kode `reason` tidak berubah.
2. **`REFUND_REVERSAL_OVER_CREDIT`:** pesan menyebut nota kredit yang menghalangi (nomor) dan sisa ruang.
3. **`accrual-opening.ts`:** ganti *"…belum diisi di Pengaturan → Keuangan"* menjadi *"Buku akrual belum diaktifkan (tanggal mulai diisi migrasi). Hubungi Administrator."*
4. **Test:** perbarui hanya assertion pesan pada test **akrual** yang terdampak. Test lama tidak boleh berubah; bila ada, catat sebagai pengecualian.

### P0-8 · Runbook deploy, lembar ringkas, sinkron dokumen (paralel)

1. **`docs/DEPLOYMENT.md`, bagian baru "Rilis buku akrual (Desember 2026)":**
   - urutan 13 migrasi akrual + migrasi P0;
   - backfill nota kredit yang berjalan otomatis di migrasi `20261209000000` (apa yang dicetak, cara membaca `NOTICE` refund yang dilewati);
   - backup sebelum migrasi;
   - `npm run db:reconcile` pasca-deploy (harus bersih);
   - smoke test;
   - rencana rollback (restore backup; migrasi tidak dapat dibalik otomatis);
   - catatan bahwa aturan baru aktif otomatis 1 Jan 2027 00.00 WIB karena `accrualStartDate`, dan `APP_TIMEZONE` wajib `Asia/Jakarta`.
2. **`scripts/smoke.mjs`:** tambahkan pemanggilan `GET /api/finance/statements/balance-sheet?basis=accrual` dengan sesi uji bila tersedia. Bila smoke tidak punya sesi, cukup pastikan route merespons 401/403, bukan 500.
3. **Lembar ringkas 1 halaman per peran,** di `docs/panduan/ringkas-akrual-{staf,finance-manager,administrator}.md`:
   - **Staf:** mengisi periode pelaksanaan program di invoice, tombol "Terapkan ke semua baris", galat yang mungkin muncul, mengajukan nota kredit, mencatat tagihan pemasok, pertanyaan "manfaat > 1 bulan?" di pengeluaran.
   - **Finance Manager:** menyetujui nota kredit dan tagihan, SOP K-11, tutup buku gabungan kas + akrual, wizard saldo awal dan syarat kuncinya, SOP K-9 (koreksi jurnal 2026 sebelum 10 Jan), tenggat G0-1 … G0-8.
   - **Administrator:** runbook deploy, `db:reconcile`, buka kunci saldo awal.
4. **Sinkron dokumen (keputusan K-14 dan temuan C-19 yang murah):**
   - `README.md`: tambahkan `accrual:backfill-credit-notes` ke tabel Perintah.
   - `docs/API.md`: tambahkan `GET/POST /api/invoices/:id/schedule`, field `programStart`/`programEnd`/`recognition` baris invoice, `revenueRecognition` produk, 8 sumber jurnal akrual, dan izin `?linkable=1` = `expense:record`. Hapus kalimat "tidak ada penyesuaian nilai invoice (credit note)".
   - `ARCHITECTURE.md` §10m, baris "Hak akses" WP-06: redaksi K-14 (Staf membaca, tidak mencatat).
   - Tandai status WP-03 … WP-07 "selesai" di RENCANA §8.

---

## 4. Definisi selesai P0

- [ ] P0-1 … P0-4 (GERBANG) selesai dengan test 3 lapis + uji mutasi sesuai rincian.
- [ ] P0-5 … P0-8 selesai, atau yang tertunda dicatat eksplisit di catatan rilis beserta alasannya.
- [ ] Typecheck, lint (0 error), unit, integrasi, E2E akrual, dan `next build` lulus. Test emas kas lulus tanpa memperbarui baseline. Test lama tidak diubah (kecuali yang tercatat di pengecualian §2.4).
- [ ] `npm run db:reconcile` bersih pada DB test dan pada salinan data produksi di staging.
- [ ] ARCHITECTURE §10m dan RENCANA diperbarui untuk setiap perubahan perilaku (R10a, diagnostik, trigger baru di daftar K-12).
- [ ] Laporan audit: tandai temuan yang ditutup (kolom status) di `AUDIT-BUKU-AKRUAL-2026-12-08.md` §5.

---

## 5. Gerbang rilis (K-10)

| Tanggal | Langkah | Penanggung jawab | Bukti |
|---|---|---|---|
| ~~≤ 12 Des~~ **≤ 16 Des pagi** | Pemeriksaan PPN inklusif (P0-6 langkah 0) — ~~Finance Manager~~ **Administrator menjalankan `npm run db:audit-ppn-inklusif` pada produksi; Finance Manager membaca & mencatat** (keputusan #84; tenggat 12 Des terlewat, dicatat apa adanya) | ~~Finance Manager~~ Administrator + Finance Manager | catatan hasil kueri |
| 15 Des | Kode P0 selesai, semua test hijau | Developer | ringkasan hasil test |
| 16 Des | Deploy ke staging dengan **salinan data produksi** (backup terbaru, dipulihkan); migrasi + backfill; `db:reconcile` bersih | Administrator | log migrasi & reconcile |
| 16–17 Des | **UAT ringkas** di staging, minimal skenario: (1) invoice baru bertanggal Jan 2027 dengan periode program → ajukan → terbit → panel jadwal pengakuan; (2) refund ≥ `S` → nota kredit otomatis; (3) nota kredit manual → lonceng FM → terbit; (4) tagihan pemasok staf → setujui FM → bayar; (5) pengeluaran ≥ Rp500.000 berjadwal prabayar; (6) wizard saldo awal dalam mode pratinjau; (7) laporan neraca & laba rugi basis akrual tampil; pemeriksaan silang ✓. Untuk skenario bertanggal 2027, gunakan staging dengan jam sistem dimajukan atau `accrualStartDate` staging dimundurkan (**hanya di staging**) | Finance Manager + Staf | daftar periksa UAT ditandatangani **Finance Manager** dan **Administrator** |
| ≤ 18 Des | Merge ke `main` (PR dengan ringkasan P0 + tautan laporan audit) | Developer | PR merged |
| ≤ 22 Des | Deploy produksi menurut runbook; `db:reconcile` bersih; smoke test lulus | Administrator | log |
| ≤ 22 Des | **Persetujuan go-live** | **CEO** | persetujuan tertulis |
| 23 Des – 5 Jan | Pembekuan perubahan (hanya hotfix, dengan persetujuan FM + Admin) | semua | — |
| ≤ 30 Des | Briefing 30 menit per peran memakai lembar ringkas | Finance Manager | daftar hadir |

---

## 6. Di luar P0 (untuk perencanaan)

**P1 — sebelum tutup buku Januari 2027 (≤ 31 Jan):**

- **K-14 pemasok:** snapshot nama & NPWP pemasok di `vendor_bills` saat disetujui. Ubah nama/NPWP pemasok yang sudah punya tagihan disetujui hanya dengan `bill:approve`. Tambah baris test di `role-matrix`.
- **K-13 cabang B** (bila PPN inklusif dipakai).
- **Temuan audit B-06 … B-09, B-11, B-13, B-16 … B-18:**
  - satu implementasi pemeriksaan silang;
  - I-7 sebagai pemeriksa invarian dan pemecahan ember 3-2100;
  - verifikasi ulang hash saldo awal saat tutup buku;
  - benchmark dan optimasi pemuat (target: tutup buku < 10 detik pada volume 3 tahun);
  - dasar PPN saldo awal yang seragam;
  - "sisa setelah nota kredit" di daftar, lonceng, dan dashboard;
  - pemetaan galat trigger (bukan 500);
  - zona waktu tanggal batal invoice;
  - tooling coverage + job CI yang menjalankan suite lama dengan `accrualStartDate` aktif.
- **Temuan audit P0 bagian C** ([`INSTRUKSI-PERBAIKAN-AUDIT-P0.md`](INSTRUKSI-PERBAIKAN-AUDIT-P0.md) §4):
  - P-05 daftar pembalik pra-S di `db:reconcile` lewat SQL terpisah (independen dari pemuat);
  - P-06 kriteria pajak inklusif service = trigger (konfigurasi + snapshot baris);
  - P-08 ≥ 5 kasus SQL hitung tangan `prepaid_amortized_calc`; dokumentasi sifat konservatif setelah pembalikan entri;
  - P-09 test P0-3 lebih tajam + dua test negatif jalur pembatalan + uji mutasi;
  - P-10 `DEPLOYMENT.md`: SQL ad-hoc produksi tanpa role pemilik tabel;
  - P-11 `scripts/mutation/` (patch per uji mutasi + daftar test yang wajib gagal);
  - P-12 teks SOP K-9 "pada atau sesudah 1 Januari 2027" + assertion;
  - P-13 rapikan konstanta `K11_SOP` (JSDoc `vatForNewPayment`).

**P2 — bersama WP-11/WP-12 (Feb–Mar 2027):** temuan RENDAH C-01 … C-19, push `creditnote.submitted` & `bill.pending`, panduan lengkap bab 23–28, dan UAT paralel Januari bersama akuntan eksternal.

---

## 7. Template perintah untuk sesi pengerjaan

```
Baca docs/INSTRUKSI-P0-AUDIT-AKRUAL.md (seluruhnya), docs/AUDIT-BUKU-AKRUAL-2026-12-08.md (temuan yang dirujuk),
docs/RENCANA-AKRUAL.md §1b, §2, §5, §6, dan docs/ARCHITECTURE.md §10m. Kerjakan paket P0 sesuai urutan §2, satu commit per paket
(awali pesan commit dengan "P0-n:"). Jangan mengubah deriveLines/loadGl atau perilaku buku kas. Jalankan seluruh test (unit,
integration, test emas kas, E2E akrual), next build, dan npm run db:reconcile sebelum selesai. Laporkan hasil test apa adanya,
lalu commit & push. Bila menemukan hal yang bertentangan dengan dokumen ini atau keputusan K-1…K-14, berhenti dan tanyakan —
jangan mengarang aturan keuangan.
```
