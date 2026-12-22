# Instruksi Perbaikan — PR #7 Integrasi Web Utama → FMS

> **Dasar:** [`AUDIT-PR6-PR7-PR8-2026-12-21.md`](AUDIT-PR6-PR7-PR8-2026-12-21.md) §4 (temuan P7-G1 … P7-G5, P7-1 … P7-7) dan lembar keputusan [`KEPUTUSAN-CEO-PR7-2026-12-21.md`](KEPUTUSAN-CEO-PR7-2026-12-21.md).
> **Branch kerja:** `claude/invoice-management-system-ypdl2e` (PR #7). Bekerja di branch ini; **tidak merge**. Dokumen instruksi, audit, dan keputusan ini berada di `main` setelah PR #6 masuk (sebelum itu di branch `claude/wonderful-archimedes-hj018u`).
>
> **Jadwal (keputusan #97, #98):**
> - Pembekuan 23 Des 2026 – 5 Jan 2027: boleh mengerjakan bagian A di branch, tanpa merge.
> - Bagian B (rebase) **baru dimulai setelah PR #6 masuk `main`**.
> - Bagian C: **CEO sudah menjawab 21 Des 2026 → keputusan #104–#117.** Semua paket C1–C8 dikerjakan (tidak ada butir yang ditolak).
> - Merge PR #7 hanya setelah audit ulang, CI GitHub hijau, review manusia (Elva Aditya & Alfina Nur Atika), serta staging & UAT sendiri.
>
> **Estimasi:** A ±1 hari · B ±1 hari · C ±2–3 hari · D ±1 hari.

---

## 1. Aturan main (wajib)

1. **#98(a):** developer **tidak mencatat keputusan.** Jangan menulis ke `docs/BUSINESS-DECISIONS.md` atau `docs/RENCANA-AKRUAL.md` §1. Isi keputusan PR #7 dipindah ke `docs/USULAN-KEPUTUSAN.md` (paket A1). Nomor resmi sudah diberikan sesi audit: **#104–#117**. Usulan baru (W-3, W-4) tetap ke `USULAN-KEPUTUSAN.md`.
2. **#98(c):** tidak menambah fitur baru di luar instruksi ini. Fase 2 integrasi (pelunasan, refund, void) = PR terpisah.
3. Aturan main [`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §2 tetap berlaku: buku kas tidak bergeser (test emas kas lulus **tanpa** memperbarui baseline); migrasi aditif; perubahan pada tabel lama dan test lama hanya dengan catatan pengecualian yang punya **nomor keputusan**.
4. Jangan menulis "disetujui pemilik" atau "disetujui CEO" tanpa nomor keputusan resmi. Teks yang dikoreksi **dicoret**, bukan ditimpa.
5. Satu commit per paket, awalan `R7-A<n>:`, `R7-B<n>:`, `R7-C<n>:`, `R7-D<n>:`.

---

## 2. Bagian A — tata kelola dokumen (boleh mulai sekarang, di branch)

### R7-A1 · Keluarkan "keputusan" PR #7 dari daftar keputusan resmi (P7-G1, P7-G2)

1. **Hapus** baris #88 dan #89 versi PR #7 dari `docs/BUSINESS-DECISIONS.md` di branch PR #7. Nomor #88/#89 di `main` milik buku akrual dan sudah dikonfirmasi CEO.
2. ~~Pindahkan isinya ke `docs/USULAN-KEPUTUSAN.md` sebagai usulan W-1/W-2.~~ **Diganti (CEO sudah menjawab):** tidak perlu usulan W-1/W-2. Isi resminya: **#104–#117** di `docs/BUSINESS-DECISIONS.md` (branch audit `claude/wonderful-archimedes-hj018u`; masuk `main` lewat PR dokumen audit).
3. Di `docs/INTEGRASI-WEB-UTAMA.md`:
   - ganti "Keputusan pemilik (sudah final)" dan "disetujui pemilik sesuai usulan" dengan rujukan ke nomor resmi (**#107–#116**), teks lama dicoret; sesuaikan isi bila berbeda dari keputusan (mis. syarat #107, pengaman PKP #110, fraud status & pencocokan #113, jadwal #104);
   - riwayat versi tetap ada, tetapi baris v1.0 tidak lagi menyebut "disetujui pemilik".
4. **Ganti semua rujukan "#88"/"#89" versi PR #7** menjadi nomor resmi (#107–#114 untuk fase 1; #104, #115, #116 untuk era akrual) di: `docs/API.md`, `docs/ARCHITECTURE.md`, `docs/INTEGRASI-WEB-UTAMA.md`, `docs/STAGING.md`, `src/server/services/periods.ts`, `tests/integration/participant-payments-eras.test.ts`, `tests/integration/period-integration-exceptions.test.ts`.
5. **Kriteria selesai:** `git grep -n "#88\|#89"` di branch PR #7 hanya menemukan rujukan ke keputusan buku akrual (I-4/I-5/I-7, PPN B-11), bukan ke integrasi.

### R7-A2 · Ganti label K-1…K-11 menjadi WI-1…WI-11 (P7-G3)

- Di kontrak, komentar kode, dan test (rujukan resmi: #104, #115, #116). Teks "label K-1…K-11 di bawah milik keputusan ini, bukan K-1…K-14 di RENCANA" dihapus karena sudah tidak perlu.
- **Kriteria:** `git grep -nE "\bK-([1-9]|1[01])\b"` di file integrasi tidak lagi menemukan label integrasi.

### R7-A3 · Daftarkan pengecualian aturan main sebagai usulan (P7-G5)

Tulis di `docs/USULAN-KEPUTUSAN.md` sebagai **W-3** (bukan di RENCANA §2, karena belum ada nomor keputusan):

- kolom baru di tabel lama `invoices` dan `payments` (§2.3);
- trigger baru di tabel lama `invoices_external_immutable` dan `customers_external_immutable` (K-12 mensyaratkan keputusan + test + hanya menolak);
- penggantian indeks unik `customers_normalizedName_cityKey_key` dengan indeks parsial;
- daftar test lama yang diubah (`tests/unit/finance-misc.test.ts`, `ui-helpers.test.ts`, `push.test.ts`, `e2e/rbac.spec.ts`, `finance.spec.ts`, `ui-theme-dashboard.spec.ts`) beserta isi perubahannya.

Untuk tiap butir, tulis bukti bahwa perilaku pada data lama tetap setara (nama test yang membuktikannya). Setelah CEO menjawab, sesi audit menambahkannya ke RENCANA §2.

---

## 3. Bagian B — rebase ke `main` setelah PR #6 masuk (P7-7)

Mulai **hanya setelah PR #6 di-merge** ke `main`.

### R7-B1 · Rebase dan selesaikan konflik

- Rebase (atau merge `main`) ke branch PR #7. Selesaikan 9 konflik:

  | File | Cara |
  |---|---|
  | `docs/BUSINESS-DECISIONS.md` | Ambil versi `main` seluruhnya. Isi PR #7 sudah dipindah di R7-A1 |
  | `docs/ARCHITECTURE.md` | Gabungkan baris kategori notifikasi (keduanya) |
  | `src/server/services/notifications.ts` | **Pertahankan kedua lonceng**: `program-ending` (PR #6, #95) dan `integration-exceptions` (PR #7) |
  | 6 file `docs/panduan/dist/*` (HTML/PDF) | Jangan diselesaikan manual. Ambil salah satu, lalu **bangun ulang** dengan `node scripts/docs/build-guide.mjs` |

- Pastikan urutan migrasi: migrasi PR #7 (`20261220000000_…`) berjalan **setelah** tiga migrasi PR #6 (`20261216…`, `20261217…`). Uji `prisma migrate deploy` pada database kosong **dan** pada salinan database berisi data PR #6.

### R7-B2 · Selaraskan dengan aturan baru PR #6

1. **`translateKnownError`** (`src/server/services/participant-payments.ts:228`): tambahkan pesan trigger baru PR #6, minimal:
   - C-04 "Rencana pengakuan pertama harus berlaku sejak tanggal invoice";
   - "Urutan rencana pengakuan …";
   - pembekuan bagan akun B-16.

   Semuanya harus menjadi alasan yang masuk **kotak Pengecualian**, bukan 5xx (web akan mengulang tanpa akhir).
2. Periksa `APP_TIMEZONE`: dokumen PR #7 (`STAGING.md`, contoh env) harus menyatakan `Asia/Jakarta` (keputusan #99).
3. **Uji invarian buku akrual atas pembayaran web:** jalankan I-1…I-8 (termasuk **I-8 sub-buku PPN**) dan `db:reconcile` pada skenario integrasi era akrual (DP, penuh, nota kredit, batal). Tambahkan minimal satu test integrasi yang menegaskan `db:reconcile` bersih setelah alur web lengkap.
4. **Kriteria:** seluruh suite `main` + PR #7 lulus: `npm test`/`test:coverage`, `test:prod-config`, E2E, `test:e2e:prod-config`, `next build`, dan test emas kas tanpa memperbarui baseline.

---

## 4. Bagian C — perbaikan teknis (menunggu jawaban CEO; kerjakan sesuai jawaban)

| Paket | Temuan | Bergantung pada jawaban | Lingkup & kriteria |
|---|---|---|---|
| **R7-C1** | P7-1 | 2g | **Status kartu:** skema menerima `transactionStatus: "capture"` hanya bila `fraudStatus = "accept"` (field baru wajib untuk `capture`; `settlement` tetap). Selain itu → 422 `FRAUD_NOT_ACCEPTED` ke kotak Pengecualian. Kontrak dinaikkan ke v1.2 (aditif). Test: `capture` + `challenge` ditolak; `capture` + `accept` diterima. |
| **R7-C2** | P7-1 | 2g, 5c | **Pencocokan settlement Midtrans:** (a) kolom status pencocokan pada pembayaran web: `BELUM_DICOCOKKAN` / `COCOK` / `SELISIH`; (b) impor CSV laporan settlement Midtrans (pola impor rekening koran yang ada) yang mencocokkan `transactionId`/`orderId` + nominal; (c) laporan harian "pembayaran web belum dicocokkan > 2 hari" + lonceng untuk Finance; (d) pemeriksaan pembayaran (`payment-checks`) **tidak** menganggap `EXTERNAL` terbukti sebelum `COCOK`. Tidak mengubah buku kas. Test hitung tangan + SQL langsung. CEO menyetujui 2g (#113) → **wajib**; pelaksana pencocokan: Alfina Nur Atika, cadangan Elva Aditya (#117) — lonceng/laporan harian dikirim ke keduanya. |
| **R7-C3** | P7-2 | 2d, 5a | **Pengaman PKP:** sebelum membuat invoice, baca `company_settings.isPkp`. Bila `true` → tolak ke kotak Pengecualian dengan alasan baru `TAX_PROFILE_MISMATCH` (katalog 16 → 17), tanpa membuat invoice. Test: PKP → ditolak; non-PKP → jalan seperti sekarang. |
| **R7-C4** | P7-4 | 2b | **Akun penerima = akun penampung:** tambahkan penanda pada akun kas, misalnya `isPaymentGatewayClearing` (kolom baru di `cash_accounts` = tabel lama → masukkan ke usulan W-3 dulu, **atau** simpan di tabel pengaturan kredensial integrasi agar tabel lama tidak disentuh, **pilihan yang disarankan**). `validateReceiving` (`integration-clients.ts:143`) menolak akun bank biasa. Test. |
| **R7-C5** | P7-3 | — | **Pesanan terikat ke kredensial:** simpan `apiClientId` pada invoice/pembayaran asal web (kolom baru di tabel integrasi, bukan di tabel lama, bila memungkinkan); GET status/PDF dan pembayaran lanjutan hanya oleh kredensial yang sama. Ubah test "TEMUAN" (`participant-payments-adversarial.test.ts`) menjadi penolakan. |
| **R7-C6** | P7-5 | — | **Termin invoice DP:** `paymentTermDays` diambil dari pengaturan kredensial (bawaan sama dengan pengaturan perusahaan), bukan 0, agar invoice DP tidak langsung terlambat. Test laporan umur piutang. |
| **R7-C7** | P7-6 | — | (a) `reprocessIntegrationException` (`integration-exceptions.ts:170`) memeriksa ulang **scope** kredensial; (b) awalan kode produk `WEB-` dicadangkan (staf tidak dapat membuat/mengubah kode berawalan itu; produk asal web diberi penanda sistem); (c) kiriman kedua dengan jadwal berbeda → `REGISTRATION_MISMATCH` (bukan diabaikan); (d) kebijakan retensi data pribadi `integration_events.requestBody` (misalnya dikaburkan setelah 90 hari) **diusulkan** di `USULAN-KEPUTUSAN.md` (W-4), dikerjakan setelah diputuskan. |
| **R7-C8** | 1a, 4b | 1a | Perbarui checklist go-live kontrak §11 dan `STAGING.md`: go-live setelah tutup buku akrual Januari 2027 & PR #6 di produksi (#104); syarat go-live #107 (pencocokan harian, tinjauan mingguan FM, kotak Pengecualian bersih) dan #113; akun Midtrans dibuat dengan saldo awal ≥ 1 Jan 2027 di luar masa pembekuan; langkah uji bukti webhook server Midtrans (1b). |

---

## 5. Bagian D — bukti & serah terima

- **D1.** Catatan rilis `docs/CATATAN-RILIS-INTEGRASI-WEB.md` berisi:
  - perubahan yang terasa bagi Finance (kotak Pengecualian, lonceng, pencocokan settlement), Administrator (kredensial, akun penampung), dan tim web (kontrak v1.2, alasan galat baru);
  - migrasi;
  - langkah pra-deploy;
  - kolom paraf kosong.
- **D2.** Hasil test lengkap (perintah + jumlah) di commit terakhir dan komentar PR. **CI GitHub hijau** wajib setelah billing pulih (#86 tidak berlaku untuk PR #7).
- **D3.** Ringkasan untuk reviewer manusia (≤ 1 halaman, bahasa bisnis) untuk Elva Aditya (alur & angka) dan Alfina Nur Atika (deploy & pencocokan settlement).
- **D4.** Kontrak `INTEGRASI-WEB-UTAMA.md` ditandai versi baru dan kolom "disetujui" mengacu ke nomor keputusan resmi setelah dicatat.

---

## 6. Yang **tidak** dikerjakan developer

- Mencatat keputusan atau menandai kontrak "disetujui".
- Merge PR #7, atau mengerjakan bagian B sebelum PR #6 masuk `main`.
- Fase 2 integrasi (pelunasan, refund, void, pembatalan).
- Apa pun terhadap database produksi atau kredensial produksi.
- Mengisi paraf atau tanda tangan atas nama orang lain.

---

## 7. Template perintah untuk sesi developer

```
Baca docs/INSTRUKSI-PERBAIKAN-PR7.md (seluruhnya), docs/AUDIT-PR6-PR7-PR8-2026-12-21.md §4, docs/KEPUTUSAN-CEO-PR7-2026-12-21.md
(jawaban CEO = docs/BUSINESS-DECISIONS.md #104–#117), dan docs/BUSINESS-DECISIONS.md #97–#103.
Kerjakan di branch claude/invoice-management-system-ypdl2e: bagian A sekarang; bagian B hanya setelah PR #6 ada di main; bagian C sesuai
#104–#117. Satu commit per paket (awalan "R7-…"). JANGAN menulis ke BUSINESS-DECISIONS.md atau RENCANA §1;
butuh keputusan → docs/USULAN-KEPUTUSAN.md lalu tanya. Jangan merge, jangan menambah fitur di luar instruksi, jangan menyentuh produksi.
Jangan mengubah deriveLines/loadGl atau perilaku buku kas. Jalankan seluruh test sebelum selesai, laporkan hasilnya apa adanya, lalu
commit & push.
```

---

## 8. Tahap 2: perbaikan hasil audit ulang 22 Des 2026

> **Dasar:** [`AUDIT-ULANG-PR7-2026-12-22.md`](AUDIT-ULANG-PR7-2026-12-22.md) (head `7b0ed45`) dan keputusan CEO **#119–#123** (22 Des 2026).
> **Branch:** `claude/invoice-management-system-ypdl2e`. Gabungkan `main` lebih dulu (berisi #118–#123). **Tidak merge.** Satu commit per paket, awalan `R7-E<n>:`.
> **Pembekuan 23 Des 2026 – 5 Jan 2027** hanya melarang merge ke `main`; pekerjaan di branch boleh jalan.
> **Estimasi:** ±3–4 hari.

### 8a. Wajib sebelum merge

| Paket | Dasar | Lingkup & kriteria selesai |
|---|---|---|
| **R7-E1** | P7R-1 (penting) | Keputusan COCOK/SELISIH per pembayaran dihitung dari **semua baris tersimpan** (`integration_settlement_rows`, semua batch) **ditambah** baris berkas baru, bukan hanya berkas baru. Minimal: REFUND_CHARGEBACK dan FRAUD_BUKAN_ACCEPT **lengket**, hanya baris yang **lebih baru** (tanggal settlement/transaksi lebih akhir) yang dapat mengubahnya, bukan ketiadaan baris. Test: impor 10 Jan (settlement) → 15 Jan (refund) → ulang 1–10 Jan ⇒ tetap SELISIH; urutan terbalik juga. Uji mutasi untuk aturan lengket. |
| **R7-E2** | P7R-2, #108 | `designateClearingAccount` **menolak** akun yang sudah punya transaksi apa pun (pembayaran, entri kas, transfer, saldo awal ≠ 0) atau impor rekening koran. Hanya akun baru yang khusus untuk payment gateway yang bisa ditandai. Pesan galat jelas. Test: rekening BCA berisi transaksi ⇒ ditolak; akun baru kosong ⇒ boleh. |
| **R7-E3** | #123 | Butir daftar periksa tutup buku `integration-exceptions` dari **SOFT → WAJIB** (memblokir). Tambah butir **SOFT** baru: pembayaran web SELISIH atau belum dicocokkan > 2 hari bertanggal ≤ akhir bulan yang belum diberi catatan tinjauan (#121). Perbarui kontrak (WI-9), panduan bab 29, catatan rilis. Test: tutup buku ditolak dengan 1 pengecualian OPEN; lolos setelah "Tandai selesai". |
| **R7-E4** | #119 | Status W-3 di `USULAN-KEPUTUSAN.md` → "dijawab CEO 22 Des 2026 → **#119**". Status W-4 → **#120**, W-5 → **#121**. Rujukan di kontrak, ARCHITECTURE, catatan rilis diganti nomor resmi. **Jangan** menulis ke `BUSINESS-DECISIONS.md` atau RENCANA §1–§2 (sudah dicatat sesi audit). |
| **R7-E5** | P7R-3 | Sel status kosong pada berkas yang punya kolom status ⇒ SELISIH `STATUS_TIDAK_DIKENAL` (bukan bukti). Test. |
| **R7-E6** | P7R-5 | Langkah pra-deploy (`STAGING.md` + catatan rilis §7): kueri produk berkode `WEB-<angka>` yang bukan buatan integrasi, **wajib kosong** sebelum go-live. Sertakan skrip SQL hanya-baca di `scripts/sql/`. |

### 8b. Wajib sebelum go-live (boleh dikerjakan di PR ini atau PR lanjutan; sebutkan pilihannya di catatan rilis)

| Paket | Dasar | Lingkup & kriteria selesai |
|---|---|---|
| **R7-E7** | #120 | Pekerja terjadwal harian: (a) mengaburkan nama, email, telepon, instansi di `integration_events.requestBody` untuk baris RESOLVED/DISMISSED yang ditutup > 90 hari (baris OPEN tidak disentuh); (b) menghapus `api_idempotency.responseBody` > 7 hari. Idempoten, diaudit (jumlah baris), tidak menyentuh buku. Test hitung-tangan + SQL langsung. Cara menjadwalkan di `DEPLOYMENT.md`. |
| **R7-E8** | #121 | Catatan tinjauan settlement: tabel integrasi baru append-only (status ditinjau, alasan ≥ 5 karakter, pelaku, waktu; pola `seq` terbaru), hanya FM/Admin (`integration:settlement`), dibuka kembali otomatis bila impor berikutnya mengubah alasan selisih. Lonceng, ringkasan harian, dan butir SOFT R7-E3 hanya menghitung yang belum ditinjau. Layar + panduan + test + mutan. **Tidak menyentuh tabel lama.** |

### 8c. Disarankan (tidak memblokir)

- **R7-E9** (P7R-6): termin kredensial minimal 1 hari (skema + CHECK migrasi baru), atau peringatan di layar bila 0.
- **R7-E10** (P7R-7): `recordIntegrationException` menyaring invoice menurut kredensial pemilik.
- **R7-E11**: pembayaran tanpa `paidAt` memakai tanggal tercatat untuk hitungan "> 2 hari"; tanggal laporan berzona dikonversi ke WIB.

### 8d. Serah terima

- Jalankan seluruh suite (lint, typecheck, `test:coverage`, build, `test:e2e`, `test:prod-config`, `test:prod-config:prestart`, `test:e2e:prod-config`) dan laporkan angkanya apa adanya di catatan rilis §9.
- Perbarui ringkasan reviewer (D3) untuk Elva & Alfina.
- Setelah push terakhir, **berhenti**: jangan push lagi selama audit berjalan.

### 8e. Template perintah tahap 2

```
Kamu developer PR #7 (integrasi website → FMS), branch claude/invoice-management-system-ypdl2e.
Baca: docs/INSTRUKSI-PERBAIKAN-PR7.md §8 (tahap 2), docs/AUDIT-ULANG-PR7-2026-12-22.md, dan
docs/BUSINESS-DECISIONS.md #118–#123. Gabungkan origin/main dulu.
Kerjakan R7-E1…E6 (wajib sebelum merge) dan R7-E7…E8 (wajib sebelum go-live) — satu commit per paket,
awalan "R7-E<n>:". R7-E9…E11 boleh bila waktu cukup.
JANGAN menulis ke BUSINESS-DECISIONS.md atau RENCANA-AKRUAL.md §1–§2; butuh keputusan baru → USULAN-KEPUTUSAN.md
lalu berhenti dan tanya. Jangan merge, jangan menambah fitur di luar instruksi, jangan menyentuh produksi,
jangan mengubah deriveLines/loadGl atau perilaku buku kas.
Sebelum selesai: jalankan seluruh suite, laporkan angka apa adanya, commit & push, lalu BERHENTI menunggu audit.
```

---

## 9. Tahap 3: perbaikan hasil audit tahap 2 (23 Des 2026)

> **Dasar:** [`AUDIT-ULANG-PR7-2026-12-22.md`](AUDIT-ULANG-PR7-2026-12-22.md) bagian "Audit tahap 2" (T2-1…T2-10) dan jawaban CEO atas W-7/W-8: **#134** (W-7 opsi A + R7-F5) dan **#135** (W-8 opsi A). Perbarui status W-7/W-8 di `USULAN-KEPUTUSAN.md` merujuk nomor itu. **Branch:** `claude/invoice-management-system-ypdl2e`. Satu commit per paket, awalan `R7-F<n>:`. Tidak merge. Estimasi ±1–2 hari.

| Paket | Temuan | Wajib sebelum merge? | Kriteria selesai |
|---|---|---|---|
| **R7-F1** | T2-1 | Ya | Peran kolom tanggal disimpan per batch; baris hanya menggantikan baris lengket bila peran tanggal sama (dan zona dinormalkan ke WIB). Test: kombinasi `settlement_time`/`transaction_time`, UTC vs WIB dekat tengah malam |
| **R7-F2** | T2-2 | Ya | Saat baris lengket digantikan, hasil = `base` bila `base` SELISIH. Test: refund 15 Jan + berkas (settlement 20 Jan + `pending` tanpa tanggal) ⇒ SELISIH |
| **R7-F3** | T2-3 | Ya | Perubahan baris dasar/nominal laporan pada SELISIH beralasan sama menulis ulang baris pencocokan (batch baru) sehingga tinjauan lama gugur. Test: selisih Rp2.500 ditinjau → selisih Rp5.000.000 ⇒ lonceng menyala lagi |
| **R7-F4** | T2-4 | Ya | Penetapan akun penampung ditolak bila akun kas lain memakai akun bagan yang sama. Panduan Admin: buat akun bagan aset lancar baru khusus Midtrans. Test |
| **R7-F5** | T2-5 | Ya | Status refund/chargeback diperiksa sebelum ID transaksi di `judgeRow`. Test: refund dengan ID transaksi berbeda tetap REFUND_CHARGEBACK lengket |
| R7-F6 | T2-7 | Disarankan | Pencatatan pengecualian bertanggal di bulan yang sedang ditutup ikut `books_lock` bersama, atau test yang membuktikan bulan tidak tertutup dengan pengecualian OPEN. Panduan bab 29: efek `BOOKS_CLOSED` pada tutup buku bulan berikutnya |
| R7-F7 | T2-8 | Disarankan | Pagar akun penampung: tolak entri kas manual, pembayaran invoice manual, dan ubah saldo awal ke akun penampung; transfer keluar tetap boleh. Bila menyentuh tabel lama → usulan dulu (#119) |
| R7-F8 | T2-6, T2-9, T2-10 | Disarankan | Sesuai uraian temuan |

Setelah selesai: seluruh suite lulus, CI GitHub (CI + Uji mutasi) hijau di head terakhir, mutan baru untuk F1–F5, catatan rilis & ringkasan reviewer diperbarui, lalu **berhenti** menunggu audit.

### Template perintah tahap 3

```
Kamu developer PR #7, branch claude/invoice-management-system-ypdl2e. Gabungkan origin/main dulu.
Baca docs/AUDIT-ULANG-PR7-2026-12-22.md bagian "Audit tahap 2" dan docs/INSTRUKSI-PERBAIKAN-PR7.md §9.
Kerjakan R7-F1…F5 (wajib) lalu R7-F6…F8 bila waktu cukup; satu commit per paket, awalan "R7-F<n>:", masing-masing dengan test dan mutan.
JANGAN menulis ke BUSINESS-DECISIONS.md atau RENCANA §1–§2; perubahan tabel/test lama → USULAN-KEPUTUSAN.md lalu berhenti dan tanya.
Jangan merge, jangan menambah fitur di luar instruksi, jangan menyentuh produksi.
Selesai: seluruh suite lulus, CI GitHub (CI + Uji mutasi) hijau, catatan rilis diperbarui, push, lalu BERHENTI menunggu audit.
```
