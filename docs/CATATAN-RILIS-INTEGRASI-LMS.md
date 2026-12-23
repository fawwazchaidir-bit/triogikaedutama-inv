# Catatan Rilis — Penerima Penjualan Checkout LMS (`lms-sales`) dan Kesiapan PKP

> **Branch:** `claude/lms-sales-receiver`, ditumpuk di atas branch PR #7 `claude/invoice-management-system-ypdl2e`. **Belum di-merge ke mana pun.** PR draft diarahkan ke branch PR #7 (bukan `main`); PR #7 harus masuk `main` lebih dulu, setelah pembekuan 23 Des 2026 – 5 Jan 2027.
> **Dasar:** keputusan #104–#136 (`BUSINESS-DECISIONS.md` di branch audit `claude/wonderful-archimedes-hj018u`), terutama #125–#133 dan **#136** (jawaban CEO atas usulan L-1…L-9 di `USULAN-KEPUTUSAN.md`); kontrak LMS→FMS v2 §5 F-1…F-8; kontrak final LMS (`main` LMS @ `c6300d5`).
> **Kontrak:** `docs/INTEGRASI-WEB-UTAMA.md` **v1.3 §18**.

## 1. Paket

| Paket | Isi | Commit |
|---|---|---|
| LMS-F1 | `POST /api/integration/v1/lms-sales` (machineRoute, HMAC, Idempotency-Key `lms-tx:<id>[:r<n>]`), scope `lms-sales:write`, kesiapan kredensial LMS di Pengaturan → Integrasi; mekanisme seri nomor kedua (`KW-LMS-YYYY-NNNNNN`, penghitung `LMS:<tahun>`) | `0beb0e5`, LMS-F1 |
| LMS-F2 | Usulan L-1…L-9 → #136; lapisan penerjemah ke mesin PR #7 (bundle multi-item, masa akses per item, pelanggan pembeli per email, data perusahaan di catatan internal); Proses ulang/daftar Pengecualian mengenali badan LMS; tutup buku membaca `paid_at` LMS; retensi #120 untuk badan LMS | LMS-F2 (×3) |
| LMS-F3 | Kode produk `EL-` dicadangkan: hanya Administrator/Finance Manager membuat/mengubah; kode yang sudah dipakai invoice terkunci; integrasi tidak membuat produk | `da75d90` |
| LMS-F4 | Masa akses → periode program (tanggal WIB, akhir = `access_end` − 1 hari, ≤ 366 hari), skema kiriman | `51aecce` |
| LMS-F5 | Katalog alasan LMS terpisah + batas Rp5.000.000 (`AMOUNT_OVER_LIMIT`), `MANUAL_PAYMENT_NOT_SUPPORTED`, dsb. ke kotak Pengecualian | LMS-F5 |
| LMS-F6 | Pembayaran LMS dicocokkan pada impor settlement yang sama (#130); lonceng & ringkasan harian menyebut sumber LMS | LMS-F6 |
| LMS-F7 | Saklar status PKP manual bertanggal berlaku (tabel baru append-only `pkp_status_changes`, hanya Administrator), indikator omzet vs Rp4,8 M (peringatan 80%, informasi), laporan Penjualan bulanan; pengaman #110 web & LMS membaca saklar | `9c1de00` |
| LMS-F8 | Uji 3 lapis + mutan (di bawah) | LMS-F8 |

## 2. Perubahan yang terasa oleh pengguna

- **Finance/Administrator:** kotak **Pengecualian integrasi** kini juga berisi penjualan LMS (judul alasan khusus LMS; kolom peserta = pembeli, program = judul kursus). Untuk `PRODUCT_CODE_UNKNOWN`: buat produk `EL-…` lalu **Proses ulang**. Untuk `AMOUNT_OVER_LIMIT` dan `MANUAL_PAYMENT_NOT_SUPPORTED`: catat manual (yang terakhir ke akun **tempat uang diterima**, bukan akun penampung), lalu **Tandai selesai**.
- **Produk:** Staf tidak lagi dapat membuat/mengubah produk berawalan `EL-`.
- **Halaman Pengecualian integrasi:** bagian baru "Penjualan checkout LMS diterima dengan catatan" — penjualan yang sudah tercatat tetapi metode bayarnya belum dikenal FMS (fixture C18); informasi saja, tidak menghalangi tutup buku.
- **Pajak → tab baru "Penjualan & PKP":** status saklar PKP + riwayat, tombol "Catat perubahan status PKP" (Administrator), indikator omzet, tabel Penjualan bulanan vs Pendapatan diakui.
- **Lonceng/ringkasan settlement:** tambahan "(… dari checkout LMS)" hanya bila ada pembayaran LMS.
- **Penomoran:** "nomor terakhir terbit" di Pengaturan → Penomoran tidak menghitung seri KW-LMS-.

## 3. Aturan main RENCANA-AKRUAL §2

- **Buku kas tidak bergeser:** `deriveLines`, `loadGl`, `statements.ts`, `payment-cash.ts`, `buildCashFlow` tidak diubah. Penjualan LMS memakai `insertPaymentRowTx` yang sama dengan pembayaran manual.
- **Migrasi aditif:** satu tabel baru `pkp_status_changes` (trigger append-only + pemeriksa seq/Administrator pada tabel BARU). **Tidak ada kolom, indeks, atau trigger baru pada tabel lama.** Nilai `externalSource = 'lms-checkout'` memakai kolom PR #7 (#119) apa adanya.
- **Test lama tidak diubah** (tidak ada berkas test lama yang tersentuh). Katalog alasan web tetap 18 (test lama mengunci angka itu); alasan LMS di katalog terpisah. `countSettlementAttention` tidak berubah bentuk (rincian LMS di fungsi baru).
- **Berkas PR #7 yang tersentuh (perubahan kecil, tanpa perubahan perilaku web kecuali #129(c)):** `participant-payments.ts` (ekspor 5 fungsi; `assertNonPkp` membaca saklar PKP), `integration-events.ts` (parameter sumber opsional), `integration-exceptions.ts` (cabang LMS), `integration-retention.ts` (cabang LMS), `integration-clients.ts` (kesiapan), `notifications.ts`, `push.ts`, `periods.ts` (`paid_at` LMS), `numbering.ts`/`invoices.ts` (seri opsional), `products.ts`, `scopes.ts`. Berkas paket R7-F1…F5 (`integration-settlement.ts`, `settlement-match.ts`, `integration-clearing-accounts.ts`) **tidak** diubah.

## 4. Bukti uji

| Lapis | Berkas | Isi |
|---|---|---|
| Hitung tangan | `tests/integration/lms-sales.test.ts`, `tests/unit/lms-sales.test.ts`, `tests/unit/pkp.test.ts`, `tests/integration/lms-pkp-switch.test.ts`, `tests/integration/lms-el-product.test.ts` | Rp299.000 tunggal, bundle Rp90.000 (33.334/33.333/33.333), periode 365 hari, kode respons 201/200/409/400/422, alasan penolakan utama, impor settlement gabungan, Penjualan Jan 2026 = 15.000.000 |
| Adversarial / SQL langsung | `tests/integration/lms-sales-adversarial.test.ts`, bagian SQL di `lms-pkp-switch.test.ts` | Balapan kirim ulang & nomor, trigger kunci eksternal, isi jahat, retensi #120, tutup buku #123, invarian akrual I-1…I-6 + `db:reconcile` (proses terpisah) bersih, trigger append-only/seq/Administrator |
| Fuzz + oracle | `tests/integration/lms-sales-fuzz.test.ts` | 3 seed × 30 penjualan acak vs oracle yang ditulis ulang dari kontrak; uang di akun penampung = Σ gross yang diterima |
| Mutan | `scripts/mutation/mutants.json` `LMS-*` | 19 mutan (17 berkas + 2 SQL trigger), **semua mati** karena assertion (`npm run test:mutation -- LMS-`) |

| Fixture bersama LMS | `tests/integration/lms-sales-fixtures.test.ts` + `docs/integrasi-lms-fms/` | 18 kasus fixture kontrak final LMS (salinan apa adanya, SHA-256 di README) hijau dengan penyesuaian #136: C04 pelanggan per email, C17 → `422 AMOUNT_OVER_LIMIT`, C18 metode tak dikenal diterima + tampil "metode tidak dikenal", tambahan C18-M manual → `422 MANUAL_PAYMENT_NOT_SUPPORTED`; selisih di `docs/integrasi-lms-fms/SELISIH-FIXTURE-FMS.md` |

Test emas kas tidak diubah dan baseline tidak diperbarui. Hasil suite lengkap dan CI GitHub: lihat deskripsi PR. Catatan CI: test performa lama PR #7 `settlement-csv-review` sesekali melewati batas 2.000 ms di runner GitHub — dicatat sebagai usulan **L-10** (tidak dilonggarkan di sini).

## 4a. Perbaikan audit PR #15 (LMS-R1 … LMS-R7; keputusan #137, #138, #139)

| Butir | Temuan | Perbaikan |
|---|---|---|
| LMS-R1 | T15-1 | `BEFORE_START_DATE` masuk kotak Pengecualian (petunjuk: periksa tanggal go-live kredensial / catat manual); fixture C15 disesuaikan |
| LMS-R2 | T15-2 | Penolakan bentuk data (422 VALIDATION/JSON rusak), `IDEMPOTENCY_KEY_REUSED`, dan 413 atas kiriman bertanda tangan sah dicatat ke kotak Pengecualian sumber LMS (alasan `PAYLOAD_INVALID`, `IDEMPOTENCY_KEY_REUSED`, `PAYLOAD_TOO_LARGE`), badan mentah ikut retensi #120, tanpa Proses ulang. Kait opt-in `onRejected` di `machine-route.ts` (rute lain tidak berubah) |
| LMS-R3 | T15-3 | Pemeriksaan "sudah tercatat" (di bawah kunci) sebelum aturan penolakan; sidik isi memuat `payment_method` dan `midtrans_transaction_id` (beda → 409 `LMS_TRANSACTION_CONFLICT`) |
| LMS-R4 | T15-4 | Pengaman PKP membaca saklar dengan `LOCK pkp_status_changes IN SHARE MODE` (berlaku untuk web dan LMS); test balapan |
| LMS-R5 | T15-5, #139 | Laporan Penjualan & indikator omzet per tanggal kejadian: invoice pada tanggal invoice, pembatalan pada tanggal batal, nota kredit dan pembatalannya pada tanggalnya; label **estimasi manajemen** |
| LMS-R6 | #137 (sementara) | Spanduk ketidaksesuaian halaman Pajak juga memeriksa perubahan saklar bertanggal ke depan. Penurunan profil `isPkp` dari saklar = paket terpisah (belum dikerjakan) |
| LMS-R7 | T15-6…T15-11 | Test balapan diperketat (hanya 200/201); galat tanpa alasan → `PROCESSING_REJECTED`, `CLIENT_INACTIVE` masuk katalog; "manual" dikenali walau beda huruf/spasi/karakter tak terlihat/lebar penuh; lonceng membedakan LMS dari `payments.externalSource`; runbook penghitung `KW-LMS-` (§5 butir 7); saklar PKP: garis dasar "bukan PKP" pertama diterima, peringatan invoice integrasi tanpa PPN sejak PKP berlaku, tanggal bawaan formulir dari zona server, `?year=` kosong = tahun berjalan |

Keputusan #138 (acuan pengaman PKP = **tanggal bayar**) sudah sesuai perilaku kode; menunggu konfirmasi konsultan pajak. T15-11(e) (riwayat saklar dan laporan Penjualan dapat dibaca Staf lewat `finance:view`, sama dengan halaman Pajak yang ada) dibiarkan.

## 5. Sebelum go-live (#125: setelah tutup buku Januari 2027)

1. PR #7 masuk `main`; PR ini diaudit dan di-merge sesudahnya.
2. Administrator membuat kredensial **"LMS — penjualan checkout"** (scope `lms-sales:write`, akun penerima = akun penampung Midtrans yang sama dengan web #130, tanggal go-live = tanggal mulai backfill yang disetujui Finance), kredensial staging dan produksi terpisah.
3. Finance membuat produk `EL-[program]-[level]` dari daftar final L-3 (#131).
4. Mode bayangan 1–2 minggu (LMS produksi → FMS staging), bandingkan total harian dengan laporan Midtrans.
5. Tim LMS: tidak ada perubahan kode wajib; perhatikan selisih §18.7 (`AMOUNT_OVER_LIMIT`, `MANUAL_PAYMENT_NOT_SUPPORTED` → `perlu_ditinjau`).
6. Konsultasi pajak (#129) sebelum indikator omzet mencapai 80%; konfirmasi #138 (tanggal bayar) dan #139 (definisi omzet).
7. **Runbook penghitung seri `KW-LMS-` (T15-10).** Penghitung ada di `invoice_number_sequences` dengan `scopeKey = 'LMS:<tahun>'` (mis. `LMS:2027`); Administrator **tidak** dapat mengubahnya dari aplikasi (layar Penomoran hanya untuk seri invoice perusahaan). Bila muncul pengecualian `INVOICE_NUMBER_COLLISION` pada penjualan LMS: (a) periksa nomor terakhir `SELECT max(number) FROM invoices WHERE "numberScope" = 'LMS:2027'` dan `SELECT "nextValue" FROM invoice_number_sequences WHERE "scopeKey" = 'LMS:2027'`; (b) pengembang menaikkan `nextValue` ke nomor yang belum dipakai **dalam transaksi**, dengan persetujuan Finance Manager dan dicatat di audit operasional; (c) Finance klik Proses ulang. Nomor yang sudah terbit tidak pernah diubah.
