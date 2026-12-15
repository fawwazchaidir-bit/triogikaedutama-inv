# Instruksi Perbaikan — Hasil Audit P0 Buku Akrual

> **Dasar:** [`AUDIT-P0-AKRUAL-2026-12-15.md`](AUDIT-P0-AKRUAL-2026-12-15.md). Kode temuan (P-xx, G-xx) merujuk ke laporan itu.
> **Tujuan:** menutup sisa syarat merge PR #5 agar target **merge ≤ 18 Desember 2026** dan **deploy ≤ 22 Desember 2026** (K-10) tetap tercapai.
> **Tenggat:** bagian A selesai **Rabu 16 Desember 2026 siang** (sebelum staging). Bagian B menunggu keputusan CEO; bagian C ikut paket P1.
> **Estimasi:** bagian A ±1 hari developer. Bagian B ±0,25 hari setelah keputusan.

---

## 1. Aturan main (tetap berlaku)

- Semua aturan di [`INSTRUKSI-P0-AUDIT-AKRUAL.md`](INSTRUKSI-P0-AUDIT-AKRUAL.md) §1 dan [`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §2 berlaku.
- Buku kas tidak bergeser; test emas kas lulus tanpa memperbarui baseline.
- Test lama (pra-akrual dan akrual) tidak diubah kecuali tercatat sebagai pengecualian §2.4.
- **Jangan menulis "disetujui CEO" di dokumen, commit, atau komentar PR** kecuali keputusannya sudah tercatat di `BUSINESS-DECISIONS.md` atau di-commit oleh CEO sendiri. Bila sebuah perubahan butuh persetujuan, tulis **"diajukan, menunggu persetujuan CEO"**.
- **Dokumen keputusan dan instruksi tidak ditimpa.** Teks yang dikoreksi dicoret (`~~teks lama~~`) dan diberi rujukan ke dokumen yang mengoreksinya.
- Satu commit per paket, awalan `PA-n:` untuk bagian A, `PB-n:` untuk bagian B.

---

## 2. Bagian A — wajib sebelum merge

| Paket | Temuan | Estimasi |
|---|---|---|
| PA-1 | P-01 · jurnal akrual tidak seimbang / akun terlarang → diagnostik | 0,5 hari |
| PA-2 | P-02 · `db:reconcile` butir 12 tidak boleh diam + langkah staging | 0,25 hari |
| PA-3 | P-03 · prosedur rollback di lembar Administrator | 0,1 hari |
| PA-4 | P-04 · redaksi "aktif otomatis 1 Jan" + daftar invoice terdampak | 0,25 hari |
| PA-5 | G-03, G-04 · rapikan dokumen K-13 dan status A-01 | 0,1 hari |

### PA-1 · Jurnal akrual tidak sah tidak boleh menjatuhkan mesin (P-01)

**Masalah:** `src/lib/accounting/accrual/derive.ts:130` masih `throw new Error("Jurnal akrual tidak seimbang …")` dalam mode diagnostik. Selain itu, `invalidAccrualJournal` (`adjustments.ts:107`) belum memeriksa keseimbangan maupun akun yang dipakai.

**Lingkup:**

1. **`invalidAccrualJournal`:** tambahkan dua pemeriksaan. Keduanya menghasilkan diagnostik `ACCRUAL_JOURNAL_INVALID`, lalu jurnal (beserta pembaliknya) dilewati, sama seperti pemeriksaan yang sudah ada.
   - **Keseimbangan:** Σ debit ≠ Σ kredit → pesan `"Jurnal akrual tidak seimbang: debit Rp… ≠ kredit Rp…"`.
   - **Akun:** setiap baris dicek dengan aturan yang sama seperti service, memakai ulang `accrualJournalAccountBlock` dan `accrualJournalShapeError` dari `adjustments.ts`, tanpa menyalin logikanya. Termasuk akun kas/bank (dikenali dari `accounts` di masukan), 1-1300, 1-1450, 2-1100, 2-1300, 2-1310, 3-2200, dan 4-1900.
2. **`derive.ts:130`:** biarkan `throw` di sana sebagai pagar mode ketat (bawaan). Pastikan baris itu **tidak terjangkau dalam mode diagnostik** karena jurnal yang tidak seimbang sudah disaring di langkah 1.
3. **Inventaris ulang:** jalankan `grep -n "throw new Error" src/lib/accounting/accrual/`. Untuk setiap `throw` yang tersisa, tulis di catatan rilis §5 satu baris:
   - **(a)** kesalahan konfigurasi/pemrograman (boleh `throw`), atau
   - **(b)** data bisnis yang sudah disaring sebelumnya — sebutkan fungsi penyaringnya.

   Tidak boleh ada kategori lain.

**Test & kriteria selesai:**

- **Unit** (`tests/unit/accrual-diagnostics.test.ts`, bagian "setiap kode diagnostik terpicu"):
  - jurnal Dr 5-1100 100 / Cr 2-1400 90 → diagnostik `ACCRUAL_JOURNAL_INVALID`, mesin tidak melempar, I-1/I-2 lulus;
  - jurnal dengan baris pada akun bank → diagnostik, I-1 lulus (jurnalnya dilewati);
  - jurnal dengan baris 1-1300 → diagnostik, I-3 lulus.
- **Fuzz:** perluas fuzz diagnostik dengan jurnal akrual acak tak seimbang dan berakun terlarang (≥ 500 kasus). Dalam mode diagnostik mesin **tidak pernah** melempar, dan I-1/I-2 selalu lulus.
- **Integrasi:** dengan trigger keseimbangan dimatikan (`session_replication_role = replica`), sisipkan jurnal akrual tidak seimbang. Laporan akrual harus tampil dengan spanduk, tutup buku gagal pada `accrual-diagnostics`, dan `db:reconcile` keluar dengan galat (bukan crash).
- **Uji mutasi:** hapus pemeriksaan keseimbangan di `invalidAccrualJournal` → test integrasi di atas harus gagal. Catat nama test yang gagal di catatan rilis.

### PA-2 · `db:reconcile` butir 12 tidak boleh diam (P-02)

**Lingkup:**

1. **`scripts/reconcile.ts`:** bila `checkRunningAccrualBook` mengembalikan `null`, cetak satu baris:
   - `12. Buku akrual berjalan: dilewati — tanggal mulai buku akrual belum diisi` (S kosong), atau
   - `12. Buku akrual berjalan: dilewati — hari ini (<tanggal>) sebelum tanggal mulai buku akrual (<S>)`.

   Kode keluar tidak berubah (0).
2. **`docs/DEPLOYMENT.md` §7.4 (langkah staging):** tambahkan langkah wajib berikut.
   > Pada database **staging** (salinan produksi): `UPDATE company_settings SET "accrualStartDate" = date_trunc('month', current_date) - interval '2 month' WHERE id = 1;` (**hanya staging, jangan pernah di produksi**) → `npm run db:reconcile` → butir 12 harus tercetak dan bersih (0 galat invarian, 0 diagnostik galat). Catat hasilnya di catatan rilis.

   Jelaskan bahwa ini satu-satunya cara memeriksa buku akrual atas data nyata sebelum 1 Jan 2027. Bila trigger pembekuan menolak perubahan, lakukan langkah ini **sebelum** saldo awal akrual dikunci di staging.
3. **`docs/panduan/ringkas-akrual-administrator.md` bagian 2:** tambahkan contoh keluaran "dilewati" sebagai keluaran normal sampai 31 Des 2026.

**Test:**

- `tests/integration/accrual-reconcile-running.test.ts`: S kosong dan hari ini < S → baris "dilewati" tercetak, kode keluar 0.
- Tambahkan kasus I-4/I-5 yang hanya **peringatan** → kode keluar 0 (menutup P-13).

### PA-3 · Prosedur rollback di lembar Administrator (P-03)

**Lingkup:** ganti baris rollback di `docs/panduan/ringkas-akrual-administrator.md` dengan langkah dari `DEPLOYMENT.md` §7.6, persis berurutan:

1. hentikan aplikasi;
2. `createdb trilogika_rollback`;
3. `TARGET_URL=postgresql://…/trilogika_rollback npm run db:restore -- <arsip sebelum migrasi>` (**tanpa** `CONFIRM_RESTORE`);
4. arahkan `DATABASE_URL` ke `trilogika_rollback` (database lama disimpan untuk penyelidikan);
5. checkout tag/commit rilis sebelumnya → `npm ci && npm run build`;
6. `npm run db:reconcile`;
7. nyalakan aplikasi.

Tambahkan peringatan tebal: **"Jangan memulihkan arsip pra-migrasi dengan menimpa database yang sudah dimigrasi — restore akan gagal."**

**Kriteria selesai:** latihan rollback dijalankan sekali di **staging** (16–17 Des). Waktu yang dibutuhkan dan hasil `db:reconcile`-nya dicatat di catatan rilis.

### PA-4 · Aturan berlaku untuk invoice bertanggal 2027 sejak deploy (P-04)

**Lingkup:**

1. **Redaksi.** Ganti setiap pernyataan "aktif otomatis 1 Januari 2027 00.00 WIB" dengan:
   > Aturan buku akrual pada invoice (periode program wajib, pajak inklusif ditolak) berlaku untuk **invoice bertanggal ≥ 1 Januari 2027**, **segera setelah deploy** — termasuk invoice bertanggal Januari yang dibuat pada Desember. Aturan yang bergantung pada tanggal transaksi lain (jurnal kas ke 1-1300/2-1100, nota kredit otomatis dari refund, dst.) berlaku untuk transaksi bertanggal ≥ 1 Januari 2027.

   Lokasinya:
   - `DEPLOYMENT.md` §7.1 (judul dan isi);
   - `ringkas-akrual-administrator.md` butir 6;
   - `CATATAN-RILIS-AKRUAL-P0.md` §4 butir 3.
2. **Lembar Staf dan Finance Manager:** tambahkan satu baris di bagian atas:
   > Mulai hari deploy (≤ 22 Des), invoice yang **bertanggal** Januari 2027 atau sesudahnya wajib diisi periode pelaksanaan program dan tidak boleh memakai pajak "harga sudah termasuk PPN".
3. **Langkah pra-deploy** (`DEPLOYMENT.md` §7.4): kueri hanya-baca untuk daftar invoice berstatus `DRAFT`/`SUBMITTED` bertanggal ≥ 2027-01-01, beserta baris tanpa periode program dan pajaknya. Simpan sebagai `scripts/sql/pra-deploy-invoice-2027.sql`, isinya SELECT saja. Finance Manager meninjau daftar itu sebelum deploy, dan staf melengkapi periodenya setelah deploy.

**Kriteria selesai:** `grep -rn "otomatis.*1 Januari\|otomatis \*\*1 Jan" docs/` tidak lagi menemukan redaksi lama, dan skrip SQL hanya berisi `SELECT`.

### PA-5 · Rapikan dokumen K-13 dan status A-01 (G-03, G-04)

**Lingkup:**

1. **`scripts/audit-ppn-inklusif.ts:48`:** hapus kalimat *"Cabang A (P0-6) tetap berlaku untuk 2027."* Ganti dengan *"Kebijakan PPN inklusif untuk 2027 pada cabang B menunggu keputusan CEO (laporan audit P0 §6 butir 2)."* Bila bagian B (PB-1) sudah diputuskan, tulis sesuai keputusannya.
2. **Pemilik dan tenggat pemeriksaan K-13:** samakan menjadi satu rumusan di `CATATAN-RILIS-AKRUAL-P0.md` §2, `DEPLOYMENT.md` §7.5, dan `INSTRUKSI-P0-AUDIT-AKRUAL.md` §5:
   > **Administrator menjalankan `npm run db:audit-ppn-inklusif` pada produksi paling lambat 16 Des 2026 pagi; Finance Manager membaca dan mencatat hasilnya.** Tenggat awal 12 Des 2026 **terlewat** (dicatat apa adanya).

   Bila CEO belum mengonfirmasi perubahan pemilik ini (laporan audit P0, G-02), tambahkan "(diajukan, menunggu persetujuan CEO)".
3. **`CATATAN-RILIS-AKRUAL-P0.md`:** ubah setiap "disetujui CEO 15 Des 2026" menjadi **"diajukan 15 Des 2026, menunggu konfirmasi CEO (laporan audit P0, G-02)"**. Bila CEO sudah mengonfirmasi di sesi lain, ganti dengan rujukan ke nomor keputusan di `BUSINESS-DECISIONS.md` setelah dicatat.
4. **`AUDIT-BUKU-AKRUAL-2026-12-08.md`, status A-01:** ubah menjadi **"ditutup (kode, P0-1); menunggu pengesahan akuntan saat UAT 16–17 Des 2026"**.
5. **`INSTRUKSI-P0-AUDIT-AKRUAL.md`, kriteria P0-1:** tampilkan kalimat lama dalam coretan, lalu kalimat yang benar dengan rujukan:
   `~~3-2100 bertambah 500.000~~ → Db 500.000 & Kr 500.000, bersih 0 (koreksi: laporan audit P0 §3)`.
6. **Komentar PR #5:** tambahkan satu komentar yang meralat klaim "CEO sudah menyetujui pengecualian ini" menjadi "diajukan, menunggu konfirmasi CEO". Akhiri komentar dengan footer standar Claude Code.

**Kriteria selesai:** `grep -rn "disetujui CEO" docs/ scripts/` hanya menemukan teks yang merujuk ke nomor keputusan resmi.

---

## 3. Bagian B — setelah keputusan CEO

Kerjakan **hanya setelah** keputusan tercatat di `BUSINESS-DECISIONS.md` (#82 dst.). Rekomendasi auditor ada di laporan audit P0 §6.

| Paket | Keputusan yang ditunggu | Bila disetujui sesuai rekomendasi |
|---|---|---|
| PB-1 | §6 butir 2 — kebijakan PPN inklusif 2027 bila cabang B | Blokir P0-6 tetap berlaku. Tambahkan SOP di lembar Staf & FM: *"Harga sudah termasuk PPN → pakai pajak eksklusif dengan DPP = harga ÷ 1,11; sesuaikan selisih pembulatan (maksimal Rp1) pada baris."* Pesan galat P0-6 menyebut SOP ini. Cabang B mesin (pemisahan PPN inklusif invoice 2026 di saldo awal) masuk P1. |
| PB-2 | §6 butir 4 — lonceng menghitung ajuan FM sendiri | `countSubmittedCreditNotes(prisma, actor.userId)` di `notifications.ts:50` tidak lagi mengecualikan ajuan sendiri. Ubah test `creditnote-bell.test.ts`: FM yang mengajukan sendiri **melihat** nota itu di lonceng. Perbarui lembar FM (hapus "ajuan Anda sendiri tidak dihitung"). |
| PB-3 | §6 butir 1 — tiga persetujuan 15 Des | Catat sebagai keputusan #82–#84 di `BUSINESS-DECISIONS.md` (dilakukan CEO atau atas instruksi tertulisnya), lalu ganti teks "menunggu konfirmasi" dari PA-5 dengan rujukan nomornya. |
| PB-4 | §6 butir 3 — merge tanpa CI GitHub | Tidak ada kode. Bila billing sudah beres: jalankan ulang workflow CI di PR #5 dan lampirkan tautan run hijau di komentar PR. |

---

## 4. Bagian C — ikut paket P1 (≤ 31 Januari 2027)

Masukkan ke daftar P1 di `INSTRUKSI-P0-AUDIT-AKRUAL.md` §6:

| Temuan | Pekerjaan |
|---|---|
| P-05 | `db:reconcile` mengambil daftar jurnal pembalik pra-S lewat SQL terpisah (`entryType = 'REVERSAL'`, `journalDate ≥ S`, jurnal asli `< S`) dan membandingkannya dengan `preStartReversalIds` dari pemuat. |
| P-06 | Samakan kriteria pajak inklusif service (konfigurasi + snapshot baris) dengan trigger; dokumentasikan bahwa INSERT langsung invoice ISSUED di luar cakupan. |
| P-08 | ≥ 5 kasus SQL hitung tangan untuk `prepaid_amortized_calc` (tanpa melewati mesin TS); dokumentasikan bahwa trigger konservatif setelah pembalikan entri. |
| P-09 | Test P0-3 "tanggal berbeda" hanya menerima pesan kunci buku; dua test negatif jalur **pembatalan** nota kredit (manual & refund dengan pembalik di transaksi yang sama) + uji mutasi. |
| P-10 | `DEPLOYMENT.md`: SQL ad-hoc di produksi tidak memakai role pemilik tabel. |
| P-11 | Commit `scripts/mutation/` berisi patch kecil per uji mutasi + perintah menjalankannya + daftar test yang wajib gagal. |
| P-12 | Teks SOP K-9: "pada atau sesudah 1 Januari 2027"; satu assertion unit/E2E atas `data-testid="k9-sop"`. |
| P-13 | Pindahkan konstanta `K11_SOP` agar tidak memisahkan JSDoc `vatForNewPayment`. |

---

## 5. Definisi selesai (syarat merge PR #5)

- [ ] PA-1 … PA-5 selesai dengan test sesuai rincian; uji mutasi PA-1 tercatat.
- [ ] Typecheck, lint (0 error), unit, integrasi, E2E akrual, dan `next build` lulus; test emas kas lulus tanpa memperbarui baseline.
- [ ] **CI GitHub hijau di PR #5**, atau persetujuan tertulis CEO untuk merge berdasarkan run lokal (PB-4).
- [ ] Pemeriksaan PPN inklusif produksi sudah dijalankan dan hasilnya dicatat (PA-5 butir 2).
- [ ] Staging: langkah PA-2 (butir 12 tercetak & bersih), latihan rollback PA-3, UAT ditandatangani FM + Administrator, pengesahan akuntan P0-1.
- [ ] Keputusan §6 laporan audit P0 tercatat; bagian B yang relevan dikerjakan.
- [ ] `AUDIT-P0-AKRUAL-2026-12-15.md`: kolom status ditambahkan per temuan (P-xx, G-xx). Teks temuan asli tidak diubah.

---

## 6. Template perintah untuk sesi developer

```
Baca docs/INSTRUKSI-PERBAIKAN-AUDIT-P0.md (seluruhnya) dan docs/AUDIT-P0-AKRUAL-2026-12-15.md, lalu docs/INSTRUKSI-P0-AUDIT-AKRUAL.md §1
dan docs/RENCANA-AKRUAL.md §1b & §2. Kerjakan bagian A (PA-1 … PA-5) berurutan, satu commit per paket dengan awalan "PA-n:". Bagian B hanya
untuk keputusan yang sudah tercatat di docs/BUSINESS-DECISIONS.md. Jangan menulis "disetujui CEO" tanpa nomor keputusan resmi, dan jangan menimpa
teks keputusan/instruksi (coret, beri rujukan). Jangan mengubah deriveLines/loadGl atau perilaku buku kas. Jalankan seluruh test (unit, integrasi,
test emas kas, E2E akrual), next build, dan npm run db:reconcile sebelum selesai; laporkan hasilnya apa adanya, lalu commit & push. Bila menemukan
hal yang bertentangan dengan dokumen ini atau keputusan K-1…K-14, berhenti dan tanyakan.
```
