# Instruksi 04: Kerja FMS untuk Percepatan Penerima `lms-sales` (23 Des 2026)

> **Untuk:** developer FMS (`triogikaedutama-inv`), dua sesi paralel. **Menambah** `INSTRUKSI-02-DEV-FMS.md`; bila bertentangan, dokumen ini yang berlaku untuk urutan dan rancangan `lms-sales`.
> **Dasar:** kontrak final LMS → FMS (di `main` LMS, 305 baris), `kontrak-fixtures-lms-fms-v1.json` (18 kasus), FMS `main` (`305f8e6`) dan PR #7 (`cda17f4`), keputusan FMS #97, #98, #102, #104 sampai #123, serta K-U7 (seri `KW-LMS-` terpisah), K-U8 (pemangkasan), K-U9 (go-live web mengikuti #122).
> **Peran:** developer menulis kode dan melapor. Sesi audit memeriksa di tiap gerbang. Keputusan baru ditulis sebagai **usulan keputusan** di dokumen terpisah, lalu berhenti dan menunggu jawaban (#98a).

---

## 1. Sasaran dan tanggal

| Tanggal | Sesi A (`lms-sales`) | Sesi B (PR #7 dan dukungan) |
|---|---|---|
| **24 Des** | Usulan keputusan U1 sampai U5 (bagian 3). Branch dari kepala PR #7, kerangka rute, tes fixture. | Mulai menyelesaikan konflik PR #7 dengan `main`. |
| **26 Des** | Fixture C07–C15 hijau (idempotensi, validasi, produk, periode). | PR #7 bebas konflik; PR #11 (perbaikan CI) digabung ke PR #7. |
| **30 Des** | Fixture C01–C06 dan C16–C18 hijau (kwitansi, pelanggan, pembayaran). | **PR #7 siap review** (bukan draft), CI lokal hijau. |
| **2 Jan** | Seri `KW-LMS-` selesai dengan tes konkurensi. | Dukungan staging bersama Administrator. |
| **5 Jan** | **18 fixture hijau**, tes tiga lapis, mutasi, `db:reconcile`; PR dibuka. | Siap menerima temuan audit. |
| **6–12 Jan** | Staging menjalankan branch `lms-sales`; uji sambung I-1 dengan LMS; review dan audit G-D. | PR #7 direview manusia dan diaudit (G-D jalur web). |
| **13 Jan** | | **PR #7 di-merge** (setelah #98 terpenuhi). |
| **21–22 Jan** | **`lms-sales` di-merge** (sesudah PR #6 live ≤ 20 Jan). | |
| **22–25 Jan** | Deploy produksi, kredensial produksi. | |
| **26–27 Jan** | Go-live LMS. | |

Pembekuan 23 Des – 5 Jan hanya melarang merge dan deploy ke `main`. Semua pekerjaan di atas sampai 5 Jan dilakukan di branch.

## 2. Koreksi atas rencana percepatan: tumpuk di atas PR #7

Rencana percepatan (P2) menyarankan `lms-sales` dibuat dari `main` dan tidak menunggu PR #7. **Pembacaan kode menunjukkan itu tidak bisa dipertahankan:**

- `createDraftTx`, `issueInvoiceTx`, dan `insertPaymentRowTx` **tidak ada di `main`**. Ketiganya adalah hasil refaktor PR #7. Tanpa ketiganya, penerbitan invoice dan pencatatan pembayaran secara atomik tidak bisa dibuat.
- Tabel `customers` di `main` memiliki unik `(normalizedName, cityKey)`. Pelanggan per pembeli akan bertabrakan pada nama yang sama. PR #7 mengganti ini dengan indeks parsial dan kolom asal eksternal (disahkan #119).
- Kolom `api_clients.receivingCashAccountId`, `goLiveDate`, `systemUserId`, pengguna sistem, kunci alami `externalSource` dan `externalRef`, serta pencocokan settlement (#113) semuanya milik PR #7.

**Keputusan:** `lms-sales` ditumpuk di atas branch PR #7 (`claude/invoice-management-system-ypdl2e`). Seluruh kode `lms-sales` ada di berkas **baru**; perubahan pada berkas bersama dibatasi pada hal yang disebut bagian 4. Karena #122 menetapkan go-live web sebagai **syarat** dan bukan tanggal, PR #7 boleh di-merge lebih awal dari go-live web: sebelum kredensial dan tanggal go-live diisi, ia tidak melakukan apa pun.

**Cadangan:** bila PR #7 belum siap review pada **30 Des**, sesi B mengekstrak "PR-I" (hanya refaktor `createDraftTx`, `issueInvoiceTx`, `insertPaymentRowTx`, pengguna sistem, dan kolom `api_clients`) dalam 3 hari kerja, dan `lms-sales` pindah ke atas PR-I.

## 3. Usulan keputusan yang wajib ditulis sebesar-besarnya dalam 1 hari (sesi A)

| # | Isi | Arahan awal (boleh Anda ubah dengan alasan) |
|---|---|---|
| U1 | Basis branch | Tumpuk di PR #7 (bagian 2). Konfirmasi atau ajukan alternatif. |
| U2 | **Seri `KW-LMS-`** (K-U7): estimasi hari kerja | Konfigurasi seri kedua sebagai konstanta kode, `scopeKey` bernamespace (mis. awalan khusus) pada `allocateInvoiceNumber(tx, cfg, date)`; `issueInvoiceTx` menerima parameter seri opsional (bawaan tidak berubah). Lapor angka hari. Bila > 2 hari, kembali ke pemilik. |
| U3 | Kode `reason` tambahan | Usulan: `PRODUCT_NOT_PROGRAM` (produk `EL-` bertanda bukan "program") dan `NUMBER_COLLISION` bila nomor berikutnya sudah dipakai. Dicatat sebagai perubahan kontrak kecil, disetujui kedua sisi. |
| U4 | Penyimpanan 422 | Tetap sesuai kontrak: FMS **tidak** menyimpan permintaan yang ditolak 422 (daftarnya di outbox LMS). Usulan alternatif boleh diajukan. |
| U5 | Akun penampung per kredensial | Kredensial LMS punya `receivingCashAccountId` sendiri; bila akun Midtrans LMS dan web sama, dua kredensial menunjuk akun yang sama. Tidak perlu fitur baru. |

## 4. Rancangan teknis (arahan)

**4.1 Rute dan autentikasi.** `src/app/api/integration/v1/lms-sales/route.ts` memakai `machineRoute({ scope: "lms-sales:write" }, handler)`, mengikuti `ping/route.ts`. `machineRoute` sudah menangani tanda tangan FMS1-HMAC, jam, IP, batas laju, nonce, scope, ukuran badan (413), dan idempotensi (`Idempotency-Key` 8–128 karakter `[A-Za-z0-9_.:-]`, jawaban 4xx bisnis diputar ulang, isi berbeda dengan kunci sama ditolak). Tambahkan **satu baris** di `src/lib/integration/scopes.ts`. Jangan hapus `participant-payments:write`.

**4.2 Pemeriksaan di handler** (urutan menentukan reason yang muncul): awalan kunci = `lms-tx:<lms_transaction_id>` dan akhiran `:r<n>` diterima, tidak cocok → 400; skema payload (zod); `paid_at` sebelum 1 Jan 2027 00.00 WIB → `BEFORE_START_DATE`; Σ `net_amount` = `gross_amount` → `AMOUNT_MISMATCH`; periode tiap item: `access_end` > `access_start` dan tidak lebih dari 366 hari kalender inklusif dengan `programEnd` = tanggal `access_end` − 1 hari → `ACCESS_PERIOD_INVALID`; bulan tertutup → `PERIOD_CLOSED` (petakan galat trigger seperti `translateKnownError` di PR #7, jangan 500). Nominal di atas Rp 5.000.000 **diterima**.

**4.3 Alur transaksi.** Satu transaksi basis data, mengikuti pola `processInTx` di `participant-payments.ts`: kunci advisory per `lms_transaction_id`; kredensial aktif dan pengguna sistem; **dedupe kunci alami** (`externalSource = "lms-sales"`, `externalRef = String(lms_transaction_id)`): ada dan isi sama → 200 dengan `receipt_number` yang ada, ada dan isi beda → 409 `LMS_TRANSACTION_CONFLICT`, **pelanggaran kunci unik tidak pernah menjadi 500**; `assertNonPkp`; pra-cek akun penampung; produk dicari berdasarkan **kode** (`EL-…`), tidak dibuat otomatis, tidak ada atau tidak aktif → `PRODUCT_CODE_UNKNOWN`, pengakuan bukan program → usulan `PRODUCT_NOT_PROGRAM`; pelanggan (perusahaan dicocokkan lewat NPWP, perusahaan tanpa NPWP diterima, individu per email seperti #111); draf invoice satu baris per item (jumlah 1, harga satuan = `list_price`, diskon = `discount`, `programStart` dan `programEnd`); terbitkan dengan seri `KW-LMS-`; catat pembayaran lewat `insertPaymentRowTx` ke akun penampung bertanggal WIB `paid_at`; buat baris pencocokan settlement (`createSettlementMatchTx`, #113) dengan `order_id` dan `midtrans_transaction_id`; audit; kembalikan 201 dengan `receipt_number`. `order_id`, metode bayar (apa adanya, tidak dikenal tidak ditolak), voucher, dan harga daftar disimpan di `payments.externalMeta`.

**4.4 Seri nomor `KW-LMS-YYYY-NNNNNN` (K-U7).** FMS hanya punya satu konfigurasi nomor (`invoiceNumberFormat/Prefix/Reset/Start`) dan satu tabel penghitung per `scopeKey` (`invoice_number_sequences`). Seri kedua: konstanta konfigurasi di kode dengan format **`KW-LMS-{YYYY}-{SEQ:6}`** dan reset **`YEARLY`** (token yang didukung `src/lib/finance/invoice-number.ts`: `{PREFIX}`, `{YYYY}`, `{YY}`, `{MM}`, `{SEQ:n}` dengan n 1–12; wajib tepat satu `{SEQ}`; teks tetap boleh huruf, angka, spasi, dan `/ - . _`; panjang maksimal 40; hasilnya `KW-LMS-2027-000123`), `scopeKey` bernamespace supaya tidak bertabrakan dengan seri invoice, dan pra-cek tabrakan seperti `peekNextInvoiceNumber`. `peekNextInvoiceNumber` dan `advisoryLock` juga baru ada di PR #7, jadi seri ini otomatis memakainya. **Tes wajib:** dua penerbitan bersamaan tidak menghasilkan nomor ganda atau lubang; seri invoice biasa **tidak berubah satu nomor pun**; `invoices.number` tetap unik. Periksa apakah penomoran harus "dikonfirmasi" Administrator sebelum invoice pertama dan putuskan perlakuannya untuk seri ini.

**4.5 Penjualan, pengakuan, buku.** Tanpa PPN dan tanpa faktur pajak. Pengakuan harian dari `access_start` sampai `access_end` lewat mesin akrual yang ada (K-3). **Buku kas tidak bergeser:** `deriveLines`, `loadGl`, `statements.ts`, `payment-cash.ts`, `buildCashFlow` tidak disentuh; test emas kas tanpa pembaruan baseline.

**4.6 Pengecualian harian (F-5), secukupnya untuk go-live.** Tandai kwitansi di atas Rp 5.000.000 ("perlu e-meterai") dan metode bayar tak dikenal, dan pakai pencocokan settlement PR #7 untuk "selisih harian vs Midtrans". Laporan Penjualan dan pantauan omzet menyusul (K-U8).

**4.7 Dokumentasi dan master produk.** Tambahkan bagian `lms-sales` di `docs/INTEGRATION.md` dan `docs/API.md`. Produk `EL-…` dibuat Administrator di menu Produk (dua produk dulu: `EL-PTOT-L4` dan `EL-CHEF-L<n>`), jadi sertakan langkahnya di panduan.

## 5. Paket kerja sesi A

| Paket | Isi | Selesai bila |
|---|---|---|
| **A0** | Usulan U1–U5, kerangka rute, scope, skema payload, harness tes yang memuat `kontrak-fixtures-lms-fms-v1.json`. | Semua 18 kasus terbaca; rute menjawab `ping`-setara |
| **A1** | Idempotensi, dedupe, validasi, produk, periode. | C07 sampai C15 hijau |
| **A2** | Pelanggan, draf, terbit, pembayaran, pencocokan settlement. | C01 sampai C06 dan C16 sampai C18 hijau |
| **A3** | Seri `KW-LMS-`. | Tes konkurensi dan "seri invoice tak berubah" hijau |
| **A4** | Pengecualian harian, audit, dokumentasi, panduan produk. | Dokumen dan daftar pengecualian sesuai 4.6 |
| **A5** | Tiga lapis tes (hitung tangan, adversarial/SQL, fuzz dengan oracle), uji mutasi, `db:reconcile`, test emas kas, CI lokal. | G-D siap; PR dibuka |

**Contoh hitung tangan wajib:** C01 (Rp 299.000, 12 Jan 2027 sampai 11 Jan 2028, 365 hari): nilai terbit masuk Pendapatan Diterima di Muka, pembayaran masuk akun penampung, pengakuan Januari 2027 untuk 20 hari dari 365 (dibulatkan menurut aturan mesin), dan invarian akrual bersih setelah skenario.

## 6. Paket kerja sesi B

| Paket | Isi | Selesai bila |
|---|---|---|
| **B1** | Selesaikan konflik PR #7 dengan `main` (9 commit di belakang); gabungkan PR #11. **Tanpa fitur baru** (#98c). | PR #7 bebas konflik, CI lokal hijau (26 Des) |
| **B2** | PR #7 ditandai siap review. Tulis ringkasan perubahan sejak audit ulang. | 30 Des |
| **B3** | Bantu sesi A: ekspor tambahan yang dibutuhkan `lms-sales` ditambahkan sebagai commit kecil di PR #7 atau diterima dari sesi A, dicatat. | Tidak ada konflik berkas |
| **B4** | Dukung Administrator menyiapkan **staging** (`docs/STAGING.md`): tahap `docker compose up` belum pernah terbukti; kredensial HMAC khusus LMS, akun penampung, `INTEGRATION_MASTER_KEY`, NTP. | Staging menjalankan branch `lms-sales` paling lambat 6 Jan |
| **B5** | Jawab dua pertanyaan dari audit web: produk `WEB-<id>` dapat ditandai "diakui saat terbit" sebelum pembayaran pertama? Aturan pasti `PROGRAM_PERIOD_REQUIRED`? | Jawaban tertulis sebelum 20 Jan |

## 7. Aturan keras

1. Pembekuan 23 Des – 5 Jan: **tanpa merge dan deploy** ke `main`; branch boleh.
2. Jangan menambah fitur ke PR yang sedang diaudit (#98c). `lms-sales` ada di PR terpisah.
3. Buku kas tidak bergeser; test lama lulus tanpa diubah; trigger baru hanya menolak, hanya untuk tanggal ≥ `S` atau data akrual, beruji, dan dicatat sebagai usulan keputusan (K-12).
4. Scope `participant-payments:write` tidak dihapus.
5. Bukti tes: CI GitHub FMS sekarang jalan; tetap lampirkan hasil replika CI lokal. Lapor hasil **apa adanya**.
6. Review manusia (Finance Manager untuk alur dan angka, Administrator untuk deploy) sebelum merge (#98b).
7. Data pembeli tidak masuk log. Rahasia hanya di `.env`.

## 8. Laporan dan gerbang

**Laporan lima baris tiap hari kerja** ke penanggung jawab harian (CEO): selesai kemarin, rencana hari ini, hambatan, tes hijau atau merah (fixture mana), butuh keputusan siapa.

**Gerbang G-D `lms-sales`:** tiap respons kontrak punya tes; pelanggaran kunci unik tidak pernah 500; test emas kas dan hash periode tertutup tak berubah; `db:reconcile` bersih; contoh hitung tangan cocok; uji mutasi menangkap pelanggaran tiap aturan uang; seri invoice biasa tak berubah; PR terpisah dari PR #7 dan lainnya; reviewer tercatat. **Gerbang G-D jalur web (PR #7):** sesuai audit ulang dan #123.

## 9. Berhenti dan tanya

Berhenti dan tulis usulan keputusan bila: kontrak bertentangan dengan mesin akrual; rancangan seri nomor lebih dari 2 hari; PR #7 harus diubah selain ekspor kecil; muncul aturan pengakuan atau pajak yang belum diputuskan; atau tes tak bisa dijelaskan.

## 10. Prompt siap tempel

**Sesi A:**
```text
Baca INSTRUKSI-04-FMS-PERCEPATAN-LMS-SALES.md, kontrak final LMS-FMS (main LMS), kontrak-fixtures-lms-fms-v1.json,
docs/RENCANA-AKRUAL.md §2, AGENTS.md, docs/INTEGRATION.md, dan participant-payments.ts di PR #7.
Buat branch lms-sales yang ditumpuk di kepala PR #7 (claude/invoice-management-system-ypdl2e). Mulai dengan usulan
keputusan U1-U5 (1 hari), lalu paket A0 sampai A5. Seluruh kode lms-sales di berkas baru; perubahan berkas bersama hanya
ekspor kecil dan scopes.ts. Jangan merge atau deploy selama pembekuan 23 Des - 5 Jan. Buku kas tidak boleh bergeser,
test lama tidak diubah. Target: 18 fixture hijau pada 5 Jan. Laporkan hasil tes apa adanya, laporan lima baris tiap hari kerja.
```

**Sesi B:**
```text
Baca INSTRUKSI-04-FMS-PERCEPATAN-LMS-SALES.md bagian 1, 2, 6, 7 dan keputusan #104-#123. Kerjakan B1 sampai B5:
selesaikan konflik PR #7 dengan main dan gabungkan PR #11 (tanpa fitur baru) agar PR #7 siap review pada 30 Des;
dukung staging bersama Administrator; jawab dua pertanyaan B5. Jangan merge atau deploy selama pembekuan.
Laporan lima baris tiap hari kerja.
```
