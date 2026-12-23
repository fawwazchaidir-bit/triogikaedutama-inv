# Usulan keputusan: penerima `lms-sales`

> **Untuk:** CEO (pemutus) dan sesi audit. **Dibuat:** 23 Des 2026 (WIB), branch `lms-sales` di atas PR #7 (awalnya `cda17f4`, kini memuat kepala `2dd5d23`).
> **Status:** USULAN, kecuali **S1 (awalan `KW-LMS-`) yang sudah dijawab CEO pada 23 Des 2026**. Belum dicatat di `docs/BUSINESS-DECISIONS.md` (#98a). Kode di branch memakai kolom **"Dipakai sekarang"** agar 18 fixture bisa hijau pada 5 Jan. Tidak ada yang di-merge atau di-deploy; semua pilihan masih bisa dibalik.
> **Dasar:** INSTRUKSI-04, kontrak LMS-FMS v1 (`main` LMS), `kontrak-fixtures-lms-fms-v1.json` (18 kasus), keputusan #104-#133. Catatan: #124-#133 ada di branch `claude/wonderful-archimedes-hj018u` (belum di `main`) dan INSTRUKSI-04 hanya merujuk sampai #123.

## A. Yang butuh jawaban Anda

| # | Pertanyaan | Usul saya | Bila salah pilih |
|---|---|---|---|
| S1 | ~~Awalan nomor: `KW-LMS-` (kontrak, fixture) atau `LMS-` (#128, #133)?~~ **DIJAWAB CEO, 23 Des 2026: `KW-LMS-` dikunci.** | Sudah dipakai di kode. Untuk sesi audit: catat di `BUSINESS-DECISIONS.md` dan selaraskan contoh `LMS-2027-000123` pada #128 (juga rujukan di #133). | Sesudah ada nomor terbit, awalan tidak bisa diganti. |
| U4 | Penjualan yang ditolak 422 ikut masuk kotak **Pengecualian** FMS (#133) atau cukup di outbox LMS (kontrak, INSTRUKSI-04)? | **Masuk kotak**, sebagai paket susulan sesudah 5 Jan dan sebelum go-live (perkiraan 1-2 hari, menyentuh 4-5 berkas bersama). | Tanpa ini, tutup buku tidak melihat penjualan LMS yang tertolak (#123). Sementara: Finance memastikan antrean `perlu_ditinjau` LMS kosong sebelum menutup bulan. |
| S7 | Penjualan LMS Januari 2027 sebelum go-live: siapa mencatat, kapan? | Finance mencatat manual **sebelum** tutup buku akrual Januari. | Go-live dilakukan sesudah Januari ditutup (#125), jadi kiriman susulan Januari ditolak `PERIOD_CLOSED`. |

## B. U1-U5

| # | Usulan | Dipakai sekarang |
|---|---|---|
| **U1** Basis branch | Ditumpuk di kepala PR #7. Alternatif dari `main` tidak bisa: `createDraftTx`, `issueInvoiceTx`, `insertPaymentRowTx`, dan kolom asal eksternal hanya ada di PR #7. Pada 23 Des sesi B sudah menggabungkan `main` dan perbaikan CI ke PR #7 (`2dd5d23`); `lms-sales` sudah mengikutinya. | Ya. |
| **U2** Seri `KW-LMS-{YYYY}-{SEQ:6}` | Konstanta di kode, penghitung di tabel yang sama dengan awalan cakupan `LMS:` (mis. `LMS:2027`), tanpa migrasi. Dua berkas bersama mendapat parameter opsional: `numbering.ts` (awalan cakupan) dan `invoices.ts` (`issueInvoiceTx` menerima seri). Bawaan tidak berubah. Syarat "nomor awal sudah dikonfirmasi Administrator" tetap berlaku. **Estimasi ≤ 1 hari.** | Ya. |
| **U3** Kode `reason` tambahan | 422: `PRODUCT_NOT_PROGRAM`, `NUMBER_COLLISION`, `NUMBERING_NOT_CONFIRMED`, `ACCOUNT_NOT_CONFIGURED`, `TAX_PROFILE_MISMATCH` (#110, #129), `PAID_AT_IN_FUTURE`, `ACCOUNT_OPENING_DATE` (penjualan bertanggal sama dengan atau sebelum saldo awal akun penampung), `CLIENT_INACTIVE`. Satu-satunya 409 dari FMS untuk aturan bisnis: `LMS_TRANSACTION_CONFLICT` (alasan di S6). | Ya. Perlu dicatat di bagian 10 kontrak oleh kedua sisi. |
| **U4** Penyimpanan 422 | Lihat tabel A. | Tidak disimpan; hanya audit log mesin tanpa data pembeli. |
| **U5** Akun penampung | Satu akun Midtrans untuk web dan LMS (#130). Kredensial LMS menunjuk akun yang sama. Tidak ada fitur baru. | Ya. |

## C. Selisih lain yang ditemukan

| # | Selisih | Dipakai sekarang |
|---|---|---|
| S2 | Di atas Rp 5.000.000: kontrak dan C17 **menerima** lalu menandai; draf kontrak v2 menulis tolak `AMOUNT_OVER_LIMIT`; #126 menyebut "batas Rp5.000.000" tanpa arah. | Diterima, ditandai "perlu e-meterai". |
| S3 | #113 (fraud status): payload LMS tidak membawa `transaction_status` atau `fraud_status`. | FMS menerima (LMS hanya mengirim transaksi lunas). Penangkalnya pencocokan settlement harian terhadap laporan Midtrans. |
| S4 | "Kode `EL-` dicadangkan seperti `WEB-`" (#126, #133) berarti manusia **tidak boleh** membuatnya, padahal #131 meminta Finance membuatnya di menu Produk. | Produk `EL-` dibuat manusia; integrasi tidak pernah membuat atau mengubah produk. Tidak ada pencadangan kode. |
| S5 | Pelunasan manual (`midtrans_transaction_id` = null): tidak ada baris settlement untuk dicocokkan, dan uang bisa saja masuk langsung ke bank. | Dicatat ke akun penampung, ditandai "pastikan dana". Bila uang ternyata di bank, Finance mencatat Transfer dari akun penampung. |
| S6 | Pengirim LMS (`FmsClient::interpret`) mengenali konflik dari `error.code`, bukan `error.reason`, dan **mengulang otomatis** 409 lain. FMS memutar ulang jawaban 4xx selama 7 hari, jadi 409 konfigurasi akan berputar tanpa hasil. | `error.code` dan `error.reason` keduanya `LMS_TRANSACTION_CONFLICT`. Penolakan bisnis lain dikirim 422 agar LMS menandainya `perlu_ditinjau`. |
| S8 | Pencocokan pelanggan: kontrak hanya menyebut NPWP atau email. | Perusahaan ber-NPWP: cocokkan NPWP (termasuk pelanggan manual). Tanpa NPWP: per pasangan nama perusahaan + email pembeli, agar dua perusahaan bernama sama tidak tergabung. Individu: per email, memakai ulang pelanggan web dengan email yang sama (#111). |
| S9 | Halaman `/lms-exceptions` (pengecualian harian) belum ada di menu: tambah menu berarti mengubah `src/lib/permissions.ts`, di luar batas "berkas bersama hanya ekspor kecil dan `scopes.ts`". | Halaman ada, dibuka lewat alamatnya. **Usul: izinkan satu baris menu**, agar Finance tidak bergantung pada bookmark. |

## D. Berkas bersama yang disentuh

`src/lib/integration/scopes.ts` (satu scope), `src/server/services/numbering.ts` (awalan cakupan opsional), `src/server/services/invoices.ts` (parameter seri opsional pada `issueInvoiceTx`),
`scripts/mutation/mutants.json` (tambahan 16 mutan `LMS-…`), `docs/INTEGRATION.md` dan `docs/API.md` (bagian `lms-sales`). Buku kas (`deriveLines`, `loadGl`, `statements.ts`,
`payment-cash.ts`, `buildCashFlow`) tidak disentuh; tidak ada migrasi; tidak ada tes lama yang diubah.

