# Laporan Audit — Pengembangan Buku Basis Akrual (WP-00 … WP-10)

| | |
|---|---|
| **Tanggal audit** | 8 Desember 2026 |
| **Branch / commit** | `claude/wonderful-archimedes-hj018u` @ `1a1903d` |
| **Pembanding** | `main` @ `192348a` (belum memuat satu pun pekerjaan akrual) |
| **Cakupan** | 40 commit, 145 file kode/skema/skrip (+12.774 / −328 baris), 42 file test (+7.227 baris, di luar fixture), 13 migrasi, 152 route API |
| **Acuan** | `docs/RENCANA-AKRUAL.md` (spesifikasi & keputusan pimpinan K-1…K-8 + keputusan per WP), `docs/ARCHITECTURE.md` §10m |
| **Sifat** | **Hanya audit.** Tidak ada kode, skema, atau test yang diubah. Satu-satunya file baru adalah laporan ini. |

---

## 1. Ringkasan eksekutif

**Kesimpulan:** fondasi buku akrual **kuat dan disiplin** — buku kas terbukti tidak bergeser, seluruh test lulus, dan sebagian besar aturan jurnal R0–R10 sesuai spesifikasi. Namun ada **2 temuan TINGGI** yang harus ditutup sebelum buku akrual dipakai sebagai **laporan resmi** (K-2: bank, mitra, tender), dan sekitar **18 ketidaksesuaian SEDANG** antar modul yang perlu dirapikan sebelum tutup buku Januari 2027.

| Indikator | Hasil |
|---|---|
| Buku kas tidak bergeser (aturan §2.1) | ✅ `deriveLines`, `loadGl`, `statements.ts`, `payment-cash.ts`, `buildCashFlow` tidak diubah; test emas kas lulus |
| Typecheck · lint · build produksi | ✅ · ✅ (0 error) · ✅ |
| Test unit · integrasi · E2E akrual | ✅ 349/349 · ✅ 992/992 · ✅ 17/17 |
| Temuan TINGGI | **2** (1 terbukti lewat reproduksi; 1 kesiapan rilis) |
| Temuan SEDANG / RENDAH | 18 / 19 |
| Keputusan pimpinan yang dibutuhkan | 6 (lihat §7) |

**Mengapa ini penting secara bisnis:** laporan basis akrual akan menjadi dokumen kredibilitas lembaga di depan bank dan panitia tender. Satu selisih piutang yang tidak dapat dikoreksi, atau tutup buku yang macet di bulan pertama, langsung menggerus kepercayaan itu. Sebaliknya, kalau temuan di bawah ditutup, sistem ini menjadi aset yang **berjalan sendiri** (laporan resmi diturunkan otomatis dari data harian) tanpa akuntan menyusun ulang tiap bulan.

**Tiga hal paling mendesak:**

1. **A-01** — pembalikan jurnal manual kas lama (sebelum 1 Jan 2027) pada akun Piutang/Utang Usaha merusak saldo awal akrual dan **memblokir tutup buku tanpa jalan koreksi**. Sudah direproduksi.
2. **A-02** — seluruh WP-00…WP-10 (±20 ribu baris) **belum di-merge ke `main`**, padahal 1 Januari 2027 tinggal 24 hari dan rencana §9 mensyaratkan WP-03 (periode program di invoice) live **sebelum** tanggal itu. Dokumen operasional (UAT, staging, deployment, panduan) belum menyebut buku akrual sama sekali.
3. **B-04** — dua aturan hanya dijaga di service, tidak di database; satu baris data yang melanggar membuat **seluruh buku akrual gagal dimuat** (laporan resmi, tutup buku, dan rekonsiliasi ikut mati).

---

## 2. Metode

1. **Pembacaan spesifikasi** `RENCANA-AKRUAL.md` (aturan main §2, mesin §5, invarian §6, hak akses §7, lingkup & keputusan per WP §8) dan `ARCHITECTURE.md` §10m sebagai "apa yang diklaim sudah dibangun".
2. **Tinjauan kode per lapis**, dibandingkan dengan spesifikasi **dan** antar modul:
   - mesin murni `src/lib/accounting/accrual/*`;
   - pagar database (trigger/CHECK di 13 migrasi) vs validasi service;
   - hak akses, route API, UI, notifikasi, dokumentasi;
   - pemuat buku akrual & konsumennya (laporan, tutup buku, saldo awal, `db:reconcile`, pajak).
3. **Verifikasi silang**: setiap temuan dari tinjauan paralel diperiksa ulang langsung di kode sebelum dimasukkan; temuan paling berat (A-01) **direproduksi** dengan mesin akrual murni (lampiran A).
4. **Eksekusi otomatis** di lingkungan bersih (PostgreSQL 16, Node 22): typecheck, lint, test unit, test integrasi (DB asli), build produksi, E2E akrual (Chromium).

Skala keparahan:

- **TINGGI** — dapat menghasilkan angka salah di laporan resmi, menghentikan proses tutup buku tanpa jalan keluar, atau mengancam jadwal go-live.
- **SEDANG** — ketidaksesuaian antar modul/spesifikasi yang kemungkinan besar menimbulkan bug, kebingungan pengguna, atau celah pagar.
- **RENDAH** — kerapian, dokumentasi, konsistensi penamaan; tidak mengubah angka.

---

## 3. Hasil verifikasi otomatis

| Pemeriksaan | Perintah | Hasil |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | ✅ lulus |
| Lint | `npx eslint .` | ✅ 0 error, 4 warning (di `scripts/docs/*`, tidak disentuh branch ini) |
| Unit | `vitest run --project unit` | ✅ 30 file, 349 test |
| Integrasi (PostgreSQL asli) | `vitest run --project integration` | ✅ 68 file, 992 test (747 detik) — termasuk test emas kas, baseline API tanpa `basis`, putaran 1–3 tiap WP |
| Build produksi | `npm run build` | ✅ |
| E2E akrual | 8 spesifikasi (`accrual-*`, `credit-notes`, `prepaid`, `vendor-bills`) | ✅ 17 test |
| Tidak dijalankan | 25 spesifikasi E2E lama; `npm run db:reconcile` terpisah (sudah dipanggil di dalam test integrasi) | — |

---

## 4. Kepatuhan terhadap Aturan Main (RENCANA §2)

| Aturan | Status | Catatan |
|---|---|---|
| 2.1 Buku kas tidak bergeser | ✅ Patuh | File inti buku kas tidak berubah; `finance-ledger.ts` hanya `getJournalBook` (parameter `basis`). Test emas kas lulus byte per byte. |
| 2.2 Migrasi aditif; trigger lama hanya diperketat di WP-01 | ⚠️ **Menyimpang** | Trigger baru dipasang pada tabel lama di WP-03/05/06/07/09/10 — lihat **B-02**. |
| 2.3 Tabel `invoices`, `payments`, `cash_entries`, `journal_entries`, `accounting_periods` tidak diubah | ⚠️ Sebagian | Kolom tidak diubah (✅). Tetapi perilaku tabel berubah lewat trigger baru (mis. pembayaran ditolak setelah nota kredit — **B-01**) dan spesifikasi WP-10 sendiri berbunyi "`accounting_periods` tidak disentuh". |
| 2.4 Test lama lulus **tanpa diubah** | ⚠️ Pengecualian kecil | 2 assertion lama diubah: daftar izin di `finance-misc.test.ts` (konsekuensi wajar izin baru §7) dan kode akun uji 1-1500 → 1-1600 di `ledger-round2-adversarial.test.ts` (1-1500 kini dicadangkan). Wajar, tetapi belum dicatat sebagai pengecualian resmi. Selain itu fixture integrasi & E2E lama **mematikan** `accrualStartDate` — lihat **B-18**. Pengecualian B-18 (16 Des 2026): 8 spesifikasi E2E lama mendapat penyesuaian yang HANYA aktif bila `E2E_ACCRUAL_START` diisi (periode program, jawaban prabayar, `basis=cash`); di mode biasa masukan identik. |
| 2.5 Pagar di DB selain di service | ⚠️ Sebagian | Beberapa aturan hanya di service — **B-04**, **C-04**. |
| 2.6 API lama kompatibel | ✅ Patuh | Dibuktikan baseline `report-accrual-round2-nobasis` (JSON/CSV/Excel/PDF identik). |

---

## 5. Temuan

### 5.1 TINGGI

#### A-01 · Pembalik jurnal manual kas pra-S pada 1-1300/2-1100 merusak saldo awal akrual dan memblokir tutup buku

- **Modul yang tidak selaras:** jurnal manual kas (`journals.ts`) ↔ pagar akun (`accrual/accounts.ts`) ↔ mesin R0/R10 (`accrual/opening.ts`, `accrual/derive.ts`) ↔ tutup buku (I-3 WAJIB).
- **Bukti:**
  - `accrual/accounts.ts` `cashJournalAccountBlock`: *"Pembalik jurnal lama tidak diperiksa"* — pembalik (REVERSAL) atas jurnal lama boleh menyentuh 1-1300/2-1100 walau bertanggal ≥ S.
  - `accrual/derive.ts` (R10): `cashLines.filter((l) => l.date >= S && l.source !== "INVOICE_PAYMENT")` — semua baris jurnal manual ≥ S disalin apa adanya ke buku akrual.
  - Padahal R0 (`opening.ts`) sudah **me-reset** 1-1300 ke Σ piutang per invoice dan 2-1100 ke Σ tagihan pembuka, sehingga efek jurnal lama sudah dinetralkan ke 3-2100.
  - `tests/integration/accrual-foundation.test.ts` justru menegaskan pembalik seperti ini **diizinkan**; tidak ada test atas dampaknya ke buku akrual.
- **Reproduksi (lampiran A):** jurnal 15 Mar 2026 Dr 1-1300 / Cr 4-2100 Rp500.000, invoice Rp1.000.000 belum dibayar, lalu jurnal itu dibalik 10 Jan 2027:

  | | 1-1300 akrual per 31 Jan 2027 | Pendapatan lain Jan 2027 | Invarian |
  |---|---|---|---|
  | Tanpa pembalik | 1.000.000 (= sub-buku) | 0 | lulus |
  | Dengan pembalik | **500.000** (sub-buku 1.000.000) | **−500.000** | **I-3 gagal** |

- **Dampak:** neraca & laba rugi resmi salah; karena I-3 WAJIB, **tutup buku Januari 2027 terblokir**. Tidak ada jalan koreksi di aplikasi: jurnal manual kas baru dan jurnal penyesuaian akrual ke 1-1300/2-1100 sama-sama ditolak, dan pembalik tidak dapat dibalik lagi. Kasus ini realistis: wizard WP-09 justru menampilkan daftar jurnal manual 1-1300/2-1100 pra-S untuk dikonfirmasi — jurnal-jurnal itulah yang paling mungkin "dikoreksi" lewat pembalikan setelah tahun baru.
- **Rekomendasi:**
  1. **Segera (pengaman):** setelah saldo awal akrual dikunci, tolak pembalikan jurnal manual kas bertanggal < S yang menyentuh 1-1300/2-1100 (service **dan** trigger), dengan pesan yang mengarahkan ke prosedur koreksi.
  2. **Permanen (perlu keputusan akuntan):** di R10, perlakukan kaki 1-1300/2-1100 dari jurnal MANUAL ≥ S sebagai koreksi saldo awal (lawan 3-2100, analog R3c), dan putuskan apakah kaki laba-ruginya juga diarahkan ke 3-2100 (koreksi periode lalu) agar laba rugi 2027 tidak tercemar.
  3. Tambahkan test integrasi skenario di atas (sebelum & sesudah kunci saldo awal) + baris di `db:reconcile`.
- **Status:** ~~ditutup~~ **ditutup (kode, P0-1); menunggu pengesahan akuntan saat UAT 16–17 Des 2026** (koreksi: laporan audit P0, G-04) — keputusan K-9: R10a, pembalik jurnal manual kas pra-S = koreksi saldo awal, lawan 3-2100; angka 3-2100 bersih 0 (keputusan #83).

#### A-02 · Kesiapan rilis: seluruh WP belum di-merge, sementara tanggal mulai (S) tinggal 24 hari

- **Bukti:**
  - `main` = `192348a`; branch ini memuat 40 commit WP-00…WP-10 yang belum pernah masuk PR.
  - RENCANA §9: WP-03 (periode program) seharusnya live **lebih dulu** agar staf mengisi periode program di invoice sejak 1 Jan 2027; kini WP-03 terikat dengan 9 paket lain dalam satu rilis besar (±20 ribu baris).
  - `docs/UAT.md`, `docs/STAGING.md`, `docs/DEPLOYMENT.md`, `docs/panduan/*`, `scripts/smoke.mjs`: **0** penyebutan buku akrual. Panduan pengguna masih menyatakan "Sistem berbasis kas", padahal UI kini menampilkan laporan akrual sebagai bawaan untuk tanggal ≥ S.
  - Migrasi `20261209000000_credit_note_fixes` **menjalankan backfill data saat deploy** (`SELECT backfill_refund_credit_notes()`), tetapi runbook deployment belum menyebutnya.
  - `accrualStartDate` diisi 2027-01-01 oleh migrasi; artinya pada 1 Jan 2027 pukul 00.00 WIB aturan baru aktif **otomatis** (periode program wajib, jurnal kas ke 1-1300/2-1100 ditolak, dll.) tanpa langkah go-live yang disengaja.
- **Dampak:** bila rilis tertunda melewati 1 Jan 2027, tim keuangan bergantung penuh pada register manual G0-2/G0-6; bila rilis terburu-buru tanpa UAT & panduan, staf terkena aturan baru tanpa pelatihan.
- **Rekomendasi:**
  1. Tetapkan **tanggal merge & deploy** (disarankan ≤ 20 Des 2026) dengan gerbang: temuan TINGGI ditutup, UAT ringkas lulus di staging dengan data salinan produksi.
  2. Tambahkan ke `DEPLOYMENT.md`: urutan migrasi, backfill nota kredit, verifikasi `npm run db:reconcile` pasca-deploy, dan rencana rollback.
  3. Siapkan **lembar ringkas 1 halaman per peran** (Staf: periode program; FM: nota kredit, tagihan, tutup buku gabungan) sebelum 1 Jan — panduan lengkap WP-12 boleh menyusul.
  4. Pastikan SOP Gelombang 0 (G0-1…G0-8) berjalan sebagai rencana cadangan.
- **Status:** sebagian — runbook deploy, lembar ringkas per peran, dan catatan rilis dikerjakan di P0-8; gerbang rilis K-10 (staging, UAT, merge ≤ 18 Des, deploy ≤ 22 Des) masih berjalan.

### 5.2 SEDANG

| ID | Temuan | Modul yang tidak selaras | Bukti | Rekomendasi | Status |
|---|---|---|---|---|---|
| **B-01** | **Pembayaran kas kini dapat ditolak** setelah ada nota kredit (`SETTLED_BY_CREDIT_NOTE`, `REFUND_REVERSAL_OVER_CREDIT`) — perubahan perilaku modul kas yang tidak tercantum di K-1…K-8 maupun keputusan WP-05 (spesifikasi hanya menyebut "paid/balance/paymentStatus invoice tidak berubah"). | nota kredit ↔ pembayaran (modul kas) | trigger `payments_credit_notes` (migrasi `20261208…`, diperbarui `20261209…`); `payments.ts` | Secara akuntansi masuk akal, tetapi menyentuh tabel yang dilindungi §2.3. Catat sebagai keputusan pimpinan tertulis di RENCANA §1/WP-05, atau ubah menjadi peringatan dengan konfirmasi. | diputuskan K-11 (perilaku disahkan) + pesan galat SOP P0-7 |
| **B-02** | **Trigger baru pada tabel lama di luar WP-01** (§2.2): `accounting_periods` ×3, `invoices` ×2, `payments`, `cash_entries`, `company_settings`, `coa_accounts`, `cash_accounts`. Sebagian didukung keputusan (WP-09 #1, WP-10 #1, K-3); `invoices_yy_accrual_period` tidak punya dasar keputusan dan praktis redundan (kunci akrual selalu ≤ kunci kas, pembatalan selalu bertanggal hari ini). | migrasi ↔ aturan main §2 | `grep "CREATE .*TRIGGER" prisma/migrations/2026120[6-9]* 2026121*` | Tambahkan daftar **pengecualian resmi** di §2 (trigger, tabel, keputusan dasar). Hapus atau beri dasar `invoices_yy_accrual_period`. Revisi kalimat "`accounting_periods` tidak disentuh" di WP-10. | diputuskan K-12 — daftar pengecualian di RENCANA §2 |
| **B-03** | **Celah pintas kunci buku untuk nota kredit**: pengaturan sesi `fms.credit_note_backfill = on` melewati pemeriksaan kunci buku kas saat nota kredit diterbitkan/dibatalkan; siapa pun yang bisa menjalankan SQL dapat menyetelnya. Pada jendela "kas sudah tutup, akrual belum dibekukan" (keputusan WP-10 #1), hanya kunci kas yang melindungi bulan itu. | trigger nota kredit ↔ kunci buku kas ↔ tutup buku akrual | `20261209000000_credit_note_fixes`: `current_setting('fms.credit_note_backfill', true)`; `IF NOT backfill THEN … booksLockedThrough` | Ganti dengan mekanisme yang tidak bisa dipalsukan (fungsi `SECURITY DEFINER` + pemeriksaan peran, atau penanda yang hanya ditulis fungsi backfill) dan batasi hanya untuk baris yang terkait pembayaran refund. | ditutup (P0-3) |
| **B-04** | **Aturan hanya di service, dan mesin melempar error bila dilanggar**: (a) nominal jadwal prabayar baru ≥ bagian yang sudah diamortisasi; (b) kapasitas tautan pembayaran tagihan per tanggal. Satu baris yang lolos (SQL langsung, migrasi data, bug kelak) membuat `loadAccrualGl` gagal → **semua laporan akrual, tutup buku (WAJIB `accrual-ledger`), dan `db:reconcile` ikut gagal.** | service ↔ trigger ↔ mesin | `prepaid.ts` `checkChangeAmount` vs trigger `prepaid_schedules_insert_check`; `accrual/prepaid.ts`: `throw new Error(… lebih kecil daripada bagian yang sudah diamortisasi)`; `vendor-bills.ts` `linkCapacity` vs `trg_vendor_bill_payments_insert_check` | Pindahkan kedua aturan ke trigger. Untuk ketahanan: mesin sebaiknya menghasilkan **diagnostik** (ditampilkan di daftar periksa & reconcile) alih-alih `throw` yang menjatuhkan seluruh buku. | ditutup (P0-2) |
| **B-05** | **`db:reconcile` tidak menjalankan invarian I-1…I-6 atas buku berjalan**, padahal §6, §5.4, dan ARCHITECTURE §10m menyatakan demikian. Reconcile hanya memverifikasi hash kunci saldo awal & foto periode. Penyimpangan di bulan terbuka baru ketahuan saat tutup buku. | `scripts/reconcile.ts` ↔ `invariants.ts` ↔ dokumentasi | `reconcile.ts` hanya memanggil `verifyAccrualOpening` & `verifyAccrualSnapshots` | Tambahkan butir reconcile: muat buku akrual sampai hari ini, jalankan `checkAccrualInvariants` per akhir bulan terbuka. | ditutup (P0-4) |
| **B-06** | **Dua implementasi pemeriksaan silang yang berbeda.** `accrualCrossChecks` (baris pemeriksaan neraca akrual & syarat kunci saldo awal) memeriksa prabayar hanya total; `checkAccrualInvariants` (tutup buku) memeriksa per entri + baris 1-1500 liar + sisa negatif + keseimbangan per jurnal. Neraca bisa tampil "✓ cocok" dan saldo awal bisa dikunci, tetapi tutup buku bulan pertama gagal I-6. | `accrual-ledger.ts` ↔ `accrual-periods.ts` ↔ `accrual-opening.ts` | `accrualCrossChecks` vs `checkPrepaid`/`checkBalanced` di `invariants.ts` | Jadikan `accrualCrossChecks` pembungkus tipis atas `checkAccrualInvariants` — satu implementasi untuk tiga tempat. | ~~terbuka (P1)~~ selesai 15 Des 2026: `checkCrossInvariants` satu pemeriksa untuk neraca, kunci saldo awal, dan tutup buku (commit P1-B06) |
| **B-07** | **I-7 (jembatan laba) tidak punya pemeriksa invarian dan bersifat tautologis.** I-7 hanya ada di laporan; ember "PPN/PPh" dan "R3c (3-2100)" menyerap salah posting apa pun ke akun-akun itu, sehingga "selisih tidak terjelaskan" hampir pasti 0. Ember R3c juga menampung pembatalan tagihan pembuka dan pembayaran sebelum saldo awal akun kas. I-4/I-5 dihitung saat tutup buku lalu dibuang. | `bridge.ts` ↔ `invariants.ts` ↔ spesifikasi §6 | `InvariantCode` hanya "I-1"…"I-6"; header `invariants.ts` masih "I-1…I-5" | Pecah 3-2100 per sumber; hitung ekspektasi R3c secara independen dari data pembayaran; tambahkan `checkProfitBridge`. Tampilkan I-4/I-5/I-7 sebagai PERINGATAN di tutup buku (atau berhenti menghitungnya saat kunci eksklusif dipegang). | ~~terbuka (P1)~~ selesai 15 Des 2026: rincian 3-2100 & pajak per sumber, `checkProfitBridge` (I-7), dan I-4/I-5/I-7 sebagai PERINGATAN di tutup buku (keputusan #88). Tersisa untuk akuntan (bukan kode): ekspektasi 3-2100 pembatalan tagihan pembuka dan cek independen PPN — saat ini hanya dirinci |
| **B-08** | **Tutup buku tidak memverifikasi ulang hash kunci saldo awal.** Butir `accrual-opening` hanya memeriksa keberadaan kunci; foto akrual bulan pertama mencantumkan hash saldo awal yang **tersimpan**, bukan yang dihitung ulang. Perubahan saldo awal (perubahan kode mesin, data lewat jalur di luar pagar) dapat ikut "dibekukan". | `accrual-periods.ts` ↔ `accrual-opening.ts` | `computeAccrualChecks`; `openingHash: status.opening.snapshotHash` | Hitung ulang hash saldo awal dari buku yang sudah dimuat saat tutup buku, jadikan WAJIB. | ~~terbuka (P1)~~ selesai 15 Des 2026: butir WAJIB `accrual-opening-hash` di tutup buku & bekukan (commit P1-B08) |
| **B-09** | **Skalabilitas tutup buku & halaman.** `loadAccrualGl` memuat **semua** invoice yang pernah terbit + menurunkan ulang buku kas penuh setiap panggilan. `closePeriod` menurunkan buku kas 2× + buku akrual sambil memegang kunci **eksklusif** `books_lock` (timeout 90 dtk), sementara pencatatan lain ber-timeout 30 dtk. `/closing` dan `/taxes` menurunkan ulang buku akrual setiap kali dibuka; beberapa helper O(n²) (`expectedReceivable`, `deferredRevenueTable`, `checkPrepaid`). | pemuat ↔ tutup buku ↔ semua pencatat | `accrual-ledger.ts`, `periods.ts` (`prisma.$transaction(…, { timeout: 90_000 })`), `taxes/page.tsx` | Ukur dengan volume 3 tahun (benchmark di CI). Batasi query invoice (lewati invoice < S yang batal < S), oper buku kas yang sudah dimuat ke pemuat akrual, indeks per invoice/akun, kartu pajak dimuat lambat. | ~~terbuka (P1)~~ selesai 15 Des 2026: tutup buku 4,3 → 2,75 dtk pada volume 3 tahun (target < 10 dtk), benchmark `npm run bench:accrual` — lihat [BENCHMARK-AKRUAL-B09.md](BENCHMARK-AKRUAL-B09.md) |
| **B-10** | **PPN inklusif tidak pernah masuk 2-1210.** Mesin memakai `taxAmount` (PPN eksklusif saja); konfigurasi pajak `INCLUSIVE` didukung skema & kalkulator tetapi porsi pajaknya diakui sebagai pendapatan 4-1100. Bertentangan dengan K-6 untuk laporan resmi. (Perilaku ini warisan buku kas.) | `accrual/derive.ts` R1/R4/R5 ↔ `calculate.ts` (`includedTaxAmount`) ↔ K-6 | `accrual/types.ts`: *"Pajak yang DITAMBAHKAN ke total … PPN eksklusif"*; test `accrual-round1-recording` menegaskan "tanpa 2-1210" | Periksa apakah konfigurasi `INCLUSIVE` pernah dipakai di produksi. Bila tidak: nonaktifkan untuk invoice ≥ S. Bila ya: keputusan pimpinan + perluasan R1/R4/R5. | cabang A dikerjakan (P0-6, K-13); cabang B terbuka (P1, bila PPN inklusif dipakai) |
| **B-11** | **Dasar PPN saldo awal berbeda antar-bagian**: piutang (b1) memakai PPN menurut riwayat pembayaran, uang muka (b3) memakai PPN yang benar-benar dibukukan buku kas. Untuk invoice < S dengan baris pembayaran yang dilewati buku kas, pembatalan kelak menyisakan residu 2-1210. | `accrual/opening.ts` b1 ↔ b3 ↔ R5 | `vatSettled = Σ p.vat` vs `vatBookedByPayment` | Seragamkan ke PPN yang dibukukan buku kas; dokumentasikan. Kasus tepi, tetapi berdampak langsung ke rekap PPN resmi. | ~~terbuka (P1)~~ selesai 16 Des 2026 menurut keputusan CEO **cabang B (#89)**: PPN baris yang dilewati buku kas selesai di saldo awal; R5 dan R3c disesuaikan sehingga tanpa residu 2-1210 (rekomendasi "seragamkan ke PPN dibukukan" tidak dipakai). Dasar b3 (invoice ≥ S) tetap berbeda tanpa residu (P1-B11) |
| **B-12** | **Notifikasi tidak seimbang.** Tagihan pemasok sudah punya lonceng (`bill-pending`, `bill-overdue`), nota kredit tidak punya lonceng maupun push. Padahal nota kredit berstatus SUBMITTED adalah butir **WAJIB** tutup buku — penyetuju baru tahu saat akhir bulan. | `notifications.ts` ↔ `credit-notes.ts` ↔ `accrual-periods.ts` ↔ rencana WP-07/WP-11 | tidak ada `creditnote` di `notifications.ts` / `notification-catalog.ts` | Tambahkan lonceng `creditnote-submitted` sekarang (pola sama dengan `bill-pending`); tegaskan pembagian WP-07 vs WP-11 di RENCANA. | ~~ditutup (P0-5, lonceng `creditnote-submitted`); push menyusul (P2)~~ ditutup (P0-5 lonceng; push `creditnote.submitted` 17 Des 2026, P2 — `tests/integration/creditnote-push.test.ts`) |
| **B-13** | **Angka "sisa" jatuh tempo berbeda setelah nota kredit.** Lonceng, total jatuh tempo di dashboard, dan kolom "Sisa" daftar invoice masih memakai `balanceAmount` lama, sedangkan detail invoice menampilkan "Sisa setelah nota kredit". | `notifications.ts`, `dashboard.ts`, `invoices/page.tsx` ↔ `invoices/[id]/page.tsx` | `_sum: { balanceAmount }` | Tambahkan nilai "sisa setelah nota kredit" (kolom/rincian) tanpa menghapus angka lama, sesuai spesifikasi WP-05. | ~~terbuka (P1)~~ selesai 15 Des 2026: "setelah nota kredit" ditambahkan (angka lama tetap) di lonceng jatuh tempo, dashboard (KPI Piutang + field API), daftar invoice, riwayat invoice pelanggan, laporan & ekspor Daftar Invoice; pembayaran, detail, dan Daftar Piutang sudah konsisten sebelumnya (commit P1-B13) |
| **B-14** | **Staf dapat melihat jurnal penyesuaian akrual** lewat Buku Jurnal (`basis=accrual`, sumber `ACCRUAL_JOURNAL`), padahal §7 menyatakan Staf "tidak melihat, sama seperti jurnal manual". Jurnal manual kas pun ternyata terlihat oleh Staf (keputusan #38 juga tidak akurat). | `finance-ledger.ts` `getJournalBook` (`finance:view`) ↔ `/accruals` (`journal:record`) ↔ §7 | `role-matrix.test.ts` justru menegaskan Staf boleh membaca | Putuskan salah satu: ubah redaksi §7/#38/#75 menjadi "tidak dapat mencatat, dapat membaca di Buku Jurnal", **atau** saring sumber `MANUAL`/`ACCRUAL_JOURNAL` bagi pengguna tanpa `journal:record`. | ditutup — redaksi K-14 (P0-8) |
| **B-15** | **Identitas pemasok dapat diubah Staf dan tidak dibekukan di tagihan.** `updateVendor` hanya mensyaratkan `bill:record` (semua peran); `vendor_bills` tidak menyimpan salinan nama/NPWP, sehingga tagihan yang sudah disetujui, tagihan pembuka, dan laporan utang ikut berubah. Berbeda dengan invoice yang menyimpan snapshot pelanggan. Tidak ada baris "kelola pemasok" di §7. | `vendor-bills.ts` ↔ pola snapshot invoice ↔ §7 | `assertCan(actor, "bill:record")` di `updateVendor` | Tambahkan baris §7; batasi perubahan pemasok yang sudah punya tagihan disetujui ke `bill:approve` **atau** simpan snapshot nama/NPWP pada tagihan. | ~~terbuka (P1, K-14 pemasok)~~ selesai 15 Des 2026 (K-14/#81): salinan nama/NPWP pemasok di tagihan saat disetujui (trigger + CHECK, migrasi aditif + skrip pra-deploy), ubah nama/NPWP pemasok bertagihan disetujui hanya FM/Admin, baris §7 ada (commit P1-K14) |
| **B-16** | **Pesan trigger tanpa pemetaan → "Terjadi kesalahan pada server" (HTTP 500).** Contoh: mengubah kode/jenis akun yang dipakai tagihan atau jurnal akrual, memetakan akun tersebut ke kas/bank, kalah balapan urutan rencana pengakuan. | trigger ↔ `src/server/http.ts` ↔ `finance-coa.ts` / `cash-accounts.ts` | regex di `http.ts` peka huruf besar dan tidak mencakup pesan-pesan itu | Tambahkan pemeriksaan awal di service (409 dengan pesan jelas) dan lengkapi pemetaan pesan (tidak peka huruf besar). | ~~terbuka (P1)~~ selesai 15 Des 2026: pemeriksaan awal bagan akun (tagihan/jurnal/templat akrual → 409) + pemetaan pesan trigger akrual & bagan akun yang dapat dicapai (tidak peka huruf besar); pesan trigger buku kas lama yang hanya tercapai lewat SQL langsung tetap di luar lingkup (commit P1-B16) |
| **B-17** | **Zona waktu tanggal batal invoice**: mesin memakai `APP_TIMEZONE` (dapat dikonfigurasi), trigger meng-hard-code `Asia/Jakarta`; invoice satu-satunya sumber tanpa kolom `cancelDate`. Bila keduanya berbeda, pembatalan menjelang tengah malam dapat masuk ke bulan yang sudah dibekukan. | `accrual-ledger.ts` / `derive.ts` ↔ migrasi `20261213…`, `20261214000100…` | `const tz = env().APP_TIMEZONE` vs `AT TIME ZONE 'Asia/Jakarta'` | Tolak start aplikasi bila `APP_TIMEZONE ≠ Asia/Jakarta`, atau simpan tanggal batal sekali (tabel/kolom baru) dan pakai di kedua tempat. | ~~terbuka (P1)~~ selesai 16 Des 2026: APP_TIMEZONE wajib "Asia/Jakarta" (env + server menolak menyala) (P1-B17) |
| **B-18** | **Kriteria penerimaan pengujian belum terbukti / suite lama tidak menguji konfigurasi produksi.** (a) Tidak ada tooling coverage, sehingga kriteria WP-02 "cakupan cabang ≥ 95%" tidak dapat dibuktikan. (b) Uji mutasi hanya ada untuk pemeriksa invarian & jembatan laba, belum untuk mesin/trigger nota kredit, tagihan, prabayar. (c) `tests/e2e/global-setup.ts` dan fixture integrasi menyetel `accrualStartDate = null`, sehingga 25 spesifikasi E2E lama dan suite integrasi lama **tidak pernah** berjalan dengan konfigurasi produksi pasca-1 Jan 2027. | test ↔ spesifikasi §6/§8 ↔ produksi | `package.json` (tanpa `@vitest/coverage-*`); komentar di `global-setup.ts` | Tambah `@vitest/coverage-v8` + ambang di CI untuk `src/lib/accounting/accrual/**`; tambahkan satu job CI yang menjalankan suite lama dengan `accrualStartDate` aktif dan jam palsu ≥ S (minimal alur invoice, pembayaran, refund, jurnal manual). | ~~terbuka (P1)~~ ~~sebagian 15 Des 2026~~ **selesai 16 Des 2026**: (a) `@vitest/coverage-v8` + ambang di CI (stmt 99 / cabang 98 / fungsi 99 / baris 99) — cabang mesin akrual **99,7%** (1007/1010; 3 sisa = kode defensif tak terjangkau, ARCHITECTURE 10m-2); (b) 18 mutan baru mesin/layanan nota kredit, tagihan pemasok, prabayar — total 27 mutan, semua mati (`npm run test:mutation`); (c) job CI `test-prod-config` menjalankan suite integrasi lama (13 file dikecualikan beralasan) **dan E2E lama** (`npm run test:e2e:prod-config`, S = hari ini WIB; penyesuaian spesifikasi hanya aktif di mode ini — pengecualian §2.4). Temuan: kontras saklar basis tema gelap (diperbaiki) |

### 5.3 RENDAH

| ID | Temuan | Bukti | Rekomendasi | Status |
|---|---|---|---|---|
| C-01 | Status HTTP "data beku" tidak seragam: kunci akrual 422, saldo awal terkunci 409, dalam satu alur wizard keduanya muncul. | `accrual-period-lock.ts`, `accrual-opening-lock.ts`, `http.ts` | Seragamkan (preseden kunci kas = 422) atau dokumentasikan. | ~~terbuka (P2)~~ ditutup 17 Des 2026 (keputusan #93): status dipertahankan dan didokumentasikan — ARCHITECTURE 10m-3 |
| C-02 | Urutan kunci `revenue_recognition_plans` terbalik (trigger cek mengambil `accrual_opening` sebelum trigger beku mengambil `books_lock`) — risiko deadlock laten untuk jalur SQL/masa depan. | trigger `revenue_recognition_plans_check` vs `_yy_accrual_period` | Ambil `books_lock` bersama di awal fungsi cek. | ~~terbuka (P2)~~ ditutup 17 Des 2026: migrasi `20261217000000_p2_db_guards` (books_lock paling awal) + `tests/integration/p2-c02-c04-db-guards.test.ts` |
| C-03 | Idempotensi tidak seragam: kode `REQUEST_KEY_REUSED` (impor saldo awal) vs `REQUEST_KEY_MISMATCH` (lainnya); `requestKey` nota kredit opsional, tanpa kunci advisory/tombstone; sub-alasan `DUPLICATE_SUSPECTED` beragam. | `accrual-opening.ts`, `credit-notes.ts` | Satu kode galat, `requestKey` wajib di API nota kredit, satu skema normalisasi. | ~~terbuka (P2)~~ ditutup 17 Des 2026 (keputusan #93): `requestKey` wajib di API, kunci advisory, jejak `CREDIT_NOTE`, satu kode `REQUEST_KEY_MISMATCH` — `tests/integration/p2-c03-idempotency.test.ts` |
| C-04 | Aturan yang hanya di service: alasan nota kredit ≥ 5 karakter (DB > 0), tanggal tidak di masa depan (nota kredit, tagihan, jurnal akrual), `effectiveFrom` rencana seq 1 = tanggal invoice. | migrasi `20261208…`, `20261207…` | Tambahkan CHECK/kondisi trigger yang murah. | ~~terbuka (P2)~~ ditutup 17 Des 2026: seq 1 = tanggal invoice & alasan NK ≥ 5 di DB (migrasi `20261217000000_p2_db_guards`); tanggal masa depan tetap aturan service (jam DB nyata vs jam palsu test) |
| C-05 | Route `credit-notes/[id]/issue` mem-parse body sendiri (`req.text()` + `JSON.parse`), melanggar pola repo; `bills/[id]/withdraw` mewajibkan body padahal service menganggap opsional. | route terkait; `tests/unit/api-routes.test.ts` | Pakai `readOptionalJson`; perluas test struktural agar menangkap `req.text()`. | ~~terbuka (P2)~~ ditutup 17 Des 2026: `readOptionalJson` di kedua route + pagar struktural `tests/unit/p2-c05-route-body.test.ts` |
| C-06 | Wizard saldo awal mengarahkan ke "Pengaturan → Keuangan" untuk mengisi tanggal mulai — menu itu tidak ada (nilai hanya diisi migrasi). | `accrual-opening.ts` | Ubah pesan menjadi "hubungi Administrator". | ditutup (P0-7) |
| C-07 | Kode akun terduplikasi dan dependensi terbalik: `CODE_VAT_IN` diekspor dari `bridge.ts` (modul laporan) lalu dipakai mesin inti `derive.ts`; literal `"1-1500"`, `"1-1300"` di service; `eve = S` vs `prevDay(S)`. | `accrual/*.ts`, `prepaid.ts`, `accrual-opening.ts` | Pusatkan di `accrual/accounts.ts`. | ~~terbuka (P2)~~ ditutup 17 Des 2026: kode akun di `accrual/accounts.ts`; `derive.ts` tidak mengimpor `bridge.ts` — `tests/unit/p2-c07-account-codes.test.ts` |
| C-08 | `sourceId` bersama (`${invoice}@${hari}`, `${entri}@${tanggal}`) menggabungkan beberapa posting ke satu jurnal di Buku Jurnal (deskripsi hanya yang pertama). Total tidak terpengaruh. | `derive.ts`, `prepaid.ts`, `groupJournals` | Tambahkan fase ke `sourceId`. | ~~terbuka (P2)~~ ditutup 17 Des 2026: akhiran fase `sourceId` (posting pertama tetap `X@tanggal`) — uji properti `tests/unit/p2-c08-source-phase.test.ts` |
| C-09 | Materialitas tidak konsisten di daftar periksa: `accrual-bills-due` tidak disaring Rp500.000 (K-7); label meng-hard-code "Rp500.000". | `accrual-periods.ts` | Pakai `ACCRUAL_MATERIALITY` untuk saringan & label. | ~~terbuka (P2)~~ ditutup 17 Des 2026: saringan & label `ACCRUAL_MATERIALITY` — `tests/integration/p2-c09-c10-closing.test.ts` + mutan |
| C-10 | "Jatuh tempo" didefinisikan tiga cara: daftar periksa `≤ akhir bulan`, laporan umur utang `= d` belum jatuh tempo, lonceng `< hari ini`. | `accrual-periods.ts`, `accrual-ledger.ts`, `vendor-bills.ts` | Satu aturan (`<`). | ~~terbuka (P2)~~ ditutup 17 Des 2026: satu aturan `isPastDue` (dueDate < acuan) |
| C-11 | Basis bawaan berbeda: `/statements` = akrual untuk tanggal ≥ S, `/journals` = kas. | halaman terkait | Samakan (K-2: akrual resmi). | ~~terbuka (P2)~~ ditutup 17 Des 2026 (keputusan #92): `/journals` berbawaan akrual untuk rentang ≥ S + pemberitahuan jurnal sebelum S |
| C-12 | Pembatalan invoice terlihat melewati `upTo` (sumber lain disaring), sehingga laporan "per tanggal" tidak dapat direproduksi persis kemudian (kolom "Pengakuan berikutnya"). | `revenue-plans.ts` `toAccrualInvoice` | Sembunyikan pembatalan setelah `upTo`. | ~~terbuka (P2)~~ ditutup 17 Des 2026: `toAccrualInvoice(…, upTo)` — `tests/integration/p2-c12-cancel-upto.test.ts` |
| C-13 | Komentar `credit-note.ts` mengklaim PPN pembayaran + PPN nota kredit selalu tepat = pajak invoice; PPN pembayaran tidak memperhitungkan nota kredit → selisih rupiah 2-1210 antar-buku. | `credit-note.ts`, `payments.ts` | Koreksi komentar; putuskan apakah PPN pembayaran memperhitungkan nota kredit (menyentuh buku kas → perlu keputusan). | ~~terbuka (P2)~~ ditutup 17 Des 2026 (keputusan #91, opsi A): komentar dikoreksi; buku kas tidak diubah; selisih diberi label di Rekonsiliasi Laba + INFO `db:reconcile` |
| C-14 | Mesin tidak menolak pembayaran setelah tanggal batal invoice (nota kredit ditolak), bergantung pada service & I-3. | `derive.ts` | Lempar diagnostik seperti untuk nota kredit. | ~~terbuka (P2)~~ ditutup 17 Des 2026: diagnostik `PAYMENT_AFTER_CANCEL` (posting tetap) + skrip `scripts/sql/pra-deploy-c14-bayar-setelah-batal.sql` + mutan |
| C-15 | Matriks peran: `creditnote:submit/approve` belum diuji di `role-matrix.test.ts`; izin baca berbeda dari §7 (`invoice:view` untuk nota kredit, `finance:view ∨ bill:record` untuk tagihan); tautan PDF nota kredit draft memakai `invoice:pdf` padahal dokumen draft mensyaratkan `invoice:preview_draft`. | `credit-notes.ts`, `vendor-bills.ts`, `invoices/[id]/page.tsx` | Selaraskan spesifikasi ↔ kode, tambah baris test. | ~~terbuka (P2)~~ ditutup 17 Des 2026: `tests/integration/role-matrix-creditnote.test.ts`; tautan PDF NK draft = `invoice:preview_draft` |
| C-16 | §7: Staf "lihat daftar periksa" tutup buku, tetapi UI hanya menampilkannya di dialog yang mensyaratkan `books:lock` (API-nya sudah `finance:view`). | `closing/page.tsx` | Tampilkan daftar periksa hanya-baca untuk Staf. | ~~terbuka (P2)~~ ditutup 17 Des 2026: tombol "Lihat daftar periksa" hanya-baca — `tests/e2e/closing-staff-checklist.spec.ts` |
| C-17 | Pengecualian §2.4 (2 assertion test lama diubah) belum dicatat formal. | lihat §4 | Catat di RENCANA §2 sebagai pengecualian yang disetujui. | ~~terbuka (P2) — pengecualian §2.4 sudah tercatat di RENCANA §2; tunggu verifikasi~~ ditutup 17 Des 2026 (keputusan #90): RENCANA §2 memuat pengecualian #89, #90, #93 |
| C-18 | `hashTb` mengurutkan dengan `localeCompare` (bergantung locale) — hash dibuat di server Next dan diperiksa oleh skrip `tsx`. Warisan buku kas yang kini dipakai bersama. | `period-hash.ts` | Gunakan urutan code point. | ~~terbuka (P2)~~ ditutup 17 Des 2026: `byCode` (urutan code unit) di `hashTb` & foto saldo awal; hash tersimpan tetap cocok + skrip `scripts/sql/pra-deploy-c18-kode-akun.sql` |
| C-19 | Dokumentasi tidak sinkron: `API.md` belum memuat `GET/POST /api/invoices/:id/schedule`, field `programStart/programEnd/recognition`, `revenueRecognition`, 8 sumber jurnal akrual (tertulis 5), izin `?linkable=1`; masih menyatakan "tidak ada penyesuaian nilai invoice (credit note)". `README` belum memuat `accrual:backfill-credit-notes`. `RENCANA-AKRUAL.md` masih berbunyi "Belum ada kode yang diubah", status WP-03…WP-07 tidak ditandai selesai, "Kelola produk = Admin" sudah tidak berlaku. Komentar `schema.prisma` merujuk trigger `credit_notes_guard` yang tidak ada. | file terkait | Satu commit dokumentasi. | ~~sebagian (P0-8: README, API.md, ARCHITECTURE §10m, RENCANA §8)~~ ditutup 17 Des 2026: RENCANA (spanduk, status P1/P2, izin produk), komentar `schema.prisma`, ARCHITECTURE (push NK) |

---

## 6. Hal yang terverifikasi konsisten

- **Pemisahan dua buku** sesuai §3: `AccrualSource` adalah superset di modul akrual (tipe `ledger.ts` tidak diubah), adaptor `asGlLines` dipakai untuk fungsi laporan lama; arus kas tetap satu.
- **Satu mesin pembulatan** untuk pengakuan pendapatan (R1 catch-up, R2), amortisasi prabayar (R9), dan panel jadwal di detail invoice — semua lewat `LineRecognizer`/`segmentAmount` (⌊sisa × hari / sisa hari⌋, segmen terakhir mengambil sisa).
- **Alokasi DPP per baris** memakai `allocateProRata` yang sama dengan `calculateInvoice` langkah 4; Σ DPP baris = D persis.
- **Akun & tanda jurnal R1, R1b, R3, R3b, R3c, R4–R8** sesuai §5.2; akun pendapatan 4-1100 sama di kedua buku.
- **`accrualStartDate` kosong** berarti "buku akrual nonaktif" secara seragam di semua modul; tidak ada tanggal 2027-01-01 yang di-hard-code di luar konstanta bawaan.
- **Batas numerik service = database**: periode program 366 hari (CHECK `≤ 365` selisih), prabayar 1.096 hari, bukti wajib > Rp1.000.000, materialitas `< 500.000`.
- **Pagar beku WP-10** (`accrual_freeze_guard`) terpasang pada keenam tabel akrual-saja yang disebut spesifikasi.
- **Baris jurnal bertanggal setelah `upTo`** (jadwal pengakuan) selalu disaring oleh setiap konsumen; format hash foto akrual identik di titik pembuatan dan semua titik verifikasi.
- **Hak akses** `ROLE_PERMISSIONS` cocok dengan 12 baris matriks §7; semua route baru memakai pembungkus `route()` (sesi + CSRF); UI menyembunyikan aksi sesuai izin backend (termasuk maker ≠ checker tagihan).
- **Keputusan bisnis** #68–#75 di `BUSINESS-DECISIONS.md` memetakan satu-satu ke K-1…K-8; revisi #26/#35 dan README sesuai WP-00.

---

## 7. Keputusan yang dibutuhkan dari pimpinan / akuntan

> **Status (8 Des 2026): keenam keputusan sudah diambil** sesuai rekomendasi — dicatat sebagai **K-9 … K-14** di
> [`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §1b dan **#76 … #81** di [`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md).
> Pelaksanaan: [`INSTRUKSI-P0-AUDIT-AKRUAL.md`](INSTRUKSI-P0-AUDIT-AKRUAL.md).

| # | Pertanyaan | Terkait | Keputusan |
|---|---|---|---|
| 1 | Perlakuan akuntansi pembalikan jurnal kas lama (pra-2027) pada Piutang/Utang Usaha di buku akrual: seluruhnya koreksi saldo awal (3-2100), atau kaki laba-rugi tetap masuk laba rugi 2027? | A-01 | **K-9 / #76** — koreksi saldo awal (3-2100); SOP koreksi sebelum tutup buku Des 2026 |
| 2 | Tanggal merge & deploy, serta siapa yang menandatangani UAT ringkas sebelum 1 Jan 2027. | A-02 | **K-10 / #77** — merge ≤ 18 Des, deploy ≤ 22 Des; UAT: FM + Admin; go-live: CEO |
| 3 | Mengesahkan pembatasan pembayaran setelah nota kredit (perubahan perilaku modul kas). | B-01 | **K-11 / #78** — disahkan + SOP kelebihan transfer |
| 4 | Mengesahkan daftar trigger baru pada tabel lama sebagai pengecualian §2. | B-02 | **K-12 / #79** — disahkan; §2 direvisi |
| 5 | Apakah PPN inklusif dipakai? Bila ya, PPN inklusif wajib masuk Utang PPN di laporan resmi. | B-10 | **K-13 / #80** — FM cek ≤ 12 Des; tidak dipakai → diblokir, dipakai → diperbaiki sebelum tutup buku Jan |
| 6 | Hak baca jurnal (manual & penyesuaian akrual) untuk Staf, dan siapa yang boleh mengubah data pemasok. | B-14, B-15 | **K-14 / #81** — Staf boleh membaca jurnal; nama/NPWP pemasok dikunci & di-snapshot di tagihan |

---

## 8. Rencana perbaikan berprioritas

> Rincian P0 yang siap dikerjakan developer (urutan, lingkup, test, kriteria selesai, gerbang rilis): [`INSTRUKSI-P0-AUDIT-AKRUAL.md`](INSTRUKSI-P0-AUDIT-AKRUAL.md).

Urutan disusun agar **laporan resmi Q1 2027 aman** dengan usaha minimal; estimasi kasar dalam hari developer.

| Gelombang | Target | Paket | Estimasi |
|---|---|---|---|
| **P0 — sebelum merge/deploy** | ≤ 20 Des 2026 | A-01 pengaman (tolak pembalik setelah kunci saldo awal) + test · B-04 (pindah ke trigger + mesin tidak `throw`) · B-03 · B-05 · B-12 (lonceng nota kredit) · C-06 · catatan keputusan #3–#4 · runbook deploy & lembar ringkas per peran (A-02) | 4–5 hari |
| **P1 — sebelum tutup buku Januari 2027** | ≤ 31 Jan 2027 | A-01 permanen (setelah keputusan #1) · B-06 · B-07 · B-08 · B-09 (benchmark + optimasi pemuat) · B-11 · B-13 · B-16 · B-17 · B-18 (coverage, job CI konfigurasi produksi) · B-14/B-15 sesuai keputusan | 7–9 hari |
| **P2 — bersama WP-11/WP-12** | Feb–Mar 2027 | C-01 … C-19 (konsistensi, dokumentasi, matriks peran) · B-10 sesuai keputusan #5 | 3–4 hari |

**Pencegahan ke depan (aset yang bisa dipakai ulang):**

1. Jadikan tabel "Modul yang tidak selaras" di laporan ini **daftar periksa review PR** untuk setiap WP berikutnya (service ↔ trigger ↔ mesin ↔ reconcile ↔ UI ↔ dokumentasi).
2. Satu sumber kebenaran untuk pemeriksa invarian (`invariants.ts`) yang dipakai **semua** konsumen: neraca, kunci saldo awal, tutup buku, `db:reconcile`.
3. Prinsip "mesin tidak pernah `throw` atas data bisnis" — data tidak sah menjadi diagnostik yang tampil di daftar periksa dan reconcile, sehingga satu baris rusak tidak mematikan laporan resmi.

---

## Lampiran A — Reproduksi A-01

Skrip dijalankan di luar repo (scratchpad audit) dengan mesin akrual murni dan pembangun masukan test yang sudah ada:

```ts
import { deriveAccrual } from "src/lib/accounting/accrual/derive";
import { checkAccrualInvariants } from "src/lib/accounting/accrual/invariants";
import { base, invoice, atIssue, id, bal } from "tests/helpers/accrual";

const inv = invoice({ id: "i1", date: "2026-06-01", lines: [{ net: 1_000_000, plans: [atIssue()] }] });
const orig = { id: "j1", label: "JU-1", date: "2026-03-15", createdAt: "2026-03-15T01:00:00Z", description: "jurnal lama piutang",
  lines: [{ accountId: id("1-1300"), debit: 500_000, credit: 0, memo: null }, { accountId: id("4-2100"), debit: 0, credit: 500_000, memo: null }] };
const rev = { id: "j2", label: "JU-2", date: "2027-01-10", createdAt: "2027-01-10T01:00:00Z", description: "Pembalik JU-1",
  lines: [{ accountId: id("1-1300"), debit: 0, credit: 500_000, memo: null }, { accountId: id("4-2100"), debit: 500_000, credit: 0, memo: null }] };

for (const manual of [[orig], [orig, rev]]) {
  const input = base({ invoices: [inv], manual });
  const r = deriveAccrual(input);
  console.log(bal(r.lines, "1-1300", "2027-01-31"), checkAccrualInvariants(input, r, ["2027-01-31"]));
}
```

Keluaran:

```
[tanpa pembalik]            1-1300 = 1000000 (sub-buku 1000000); 4-2100 Jan-2027 = 0       | pelanggaran: tidak ada
[dengan pembalik 2027-01-10] 1-1300 = 500000  (sub-buku 1000000); 4-2100 Jan-2027 = -500000 | I-3: piutang 1-1300: buku 500000 ≠ sub-buku invoice 1000000
```

## Lampiran B — Lingkungan uji audit

PostgreSQL 16 (lokal, database uji terpisah untuk integrasi dan E2E), Node 22.23, Chromium pra-instal, `npm ci` dari `package-lock.json` branch ini, seluruh 13 migrasi akrual diterapkan dengan `prisma migrate deploy` tanpa galat.
