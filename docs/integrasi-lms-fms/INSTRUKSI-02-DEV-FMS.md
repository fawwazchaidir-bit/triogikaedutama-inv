# Instruksi 02: Developer FMS (`triogikaedutama-inv`)

> **Disusun:** 21 Des 2026 oleh sesi audit. Baca dulu `INSTRUKSI-00-KOORDINASI.md` (bagian 1, 2, 5, 6, 7, 8).
> **Dasar:** kontrak LMS-FMS v1 **versi final** (setelah Paket 0-A), `docs/RENCANA-AKRUAL.md` §2, `docs/INTEGRATION.md`, `docs/INTEGRASI-WEB-UTAMA.md` v1.1, `docs/BUSINESS-DECISIONS.md` #97 dan #98, `AGENTS.md`.
> **Peran Anda:** membangun penerima `lms-sales` dan menjaga jalur FMS yang lain tetap sehat. Pengirim ada di LMS (dokumen 01) dan web utama (dokumen 03).

---

> **Percepatan (22 Des):** mulai **besok** di branch (pembekuan hanya melarang merge dan deploy). Rencana, pengungkit P1 sampai P7, dan 18 fixture uji ada di `RENCANA-PERCEPATAN-INTEGRASI-LMS-FMS-2026-12-22.md` dan `kontrak-fixtures-lms-fms-v1.json`. Dua sesi paralel: sesi A `lms-sales` (dari `main`, tanpa menunggu PR #7), sesi B rekonsiliasi PR #7. Estimasi seri nomor `KW-LMS-` (konfigurasi kedua dan `scopeKey` bernamespace pada `allocateInvoiceNumber`) dan usulan basis branch dalam 1 hari.

## 1. Keadaan sekarang

- FMS `main` memuat PR #5 (buku akrual P0). **Belum terpasang di produksi**; deploy 6 Jan 2027 setelah gerbangnya tercatat (cek PPN inklusif produksi #84, UAT ditandatangani, pengesahan akuntan P0-1) (#97).
- **PR #6** (P1, P2, WP-11; 98 commit) terbuka, **merge dan deploy 6 sampai 20 Jan**, wajib live sebelum foto akrual Januari pertama dibekukan (#97). **PR #8** (perbaikan audit PR #6 bagian A) draft, tidak boleh di-merge sekarang. **PR #7** (jalur web → FMS, `participant-payments`, 99 berkas) terbuka dan belum dijadwalkan.
- Endpoint `lms-sales` belum ada. Scope yang ada: `participant-payments:write`, `reimbursements:write`.
- **Pembekuan perubahan 23 Des sampai 5 Jan**: tidak ada merge dan deploy ke FMS, hanya hotfix (#97).
- Sesuai #98: hanya CEO atau sesi audit yang mencatat keputusan; developer menulis usulan keputusan di dokumen terpisah; satu reviewer manusia sebelum merge (Finance Manager untuk alur dan angka, Administrator untuk deploy); **tidak menambah fitur ke PR yang sedang diaudit**.

## 2. Keputusan yang berlaku untuk FMS

- **K-U1:** dua jalur masuk, `participant-payments` (web) dan `lms-sales` (LMS), tidak boleh saling menggantikan. Go-live jalur web **mengikuti #104 dan #122 (K-U9)**: syarat, bukan tanggal.
- **K-U3:** Finance menutup buku Januari paling cepat 20 Feb 2027. FMS tetap menolak transaksi di bulan tertutup (`PERIOD_CLOSED`) dan menerima backfill selama periodenya terbuka.
- **K-U4:** satu garis "Pendapatan E-Learning" dengan kanal sebagai dimensi (F-8, setelah go-live).
- **Kontrak final:** idempotensi `lms-tx:<id>` (akhiran `:r<n>` diterima), kunci unik `lms_transaction_id`, seri `KW-LMS-YYYY-NNNNNN` dengan penghitung sendiri, tanpa PPN dan faktur pajak, Rp 5 juta diterima dan hanya ditandai.

## 3. Aturan main FMS

1. **Buku kas tidak bergeser satu rupiah:** `deriveLines`, `loadGl`, `statements.ts`, `payment-cash.ts`, `buildCashFlow` tidak diubah. Test emas kas lulus tanpa memperbarui baseline. Cara akun kliring tampil di buku kas harus memenuhi aturan ini.
2. Migrasi aditif. Trigger baru pada tabel lama hanya boleh **menolak**, hanya untuk tanggal ≥ `S` atau data akrual, beruji, dan dicatat sebagai **usulan keputusan** untuk daftar pengecualian RENCANA §2 (K-12).
3. Test lama lulus tanpa diubah. Pola tiga lapis (hitung tangan, adversarial/SQL langsung, fuzz dengan oracle independen) plus uji mutasi pada aturan uang.
4. Next.js 16: baca `node_modules/next/dist/docs/` sebelum menyentuh route. Perubahan data dan audit log dalam satu transaksi. Izin lewat `assertCan`.
5. **Scope `participant-payments:write` tidak dihapus** (dipakai PR #7).
6. Jangan menambah fitur ke PR #6, #7, atau #8. Pekerjaan ini di PR **baru**.
7. Tidak ada merge atau deploy 23 Des sampai 5 Jan. Pengembangan di branch boleh.
8. Rahasia hanya di `.env` dan pengelola rahasia; tak ada rahasia atau data pembeli di log.
9. **CI lokal (CI-1):** CI GitHub FMS juga merah (job pendek), dan itu tidak menghalangi selama CI lokal dijalankan dan dilaporkan (langkah yang sama dengan `.github/workflows`: typecheck, lint, test, `test-prod-config`, keluaran dilampirkan di PR, diulang setelah setiap commit yang mengubah kode).

## 4. Urutan kerja FMS dan basis branch

Urutan merge: PR #5 (6 Jan) → PR #6 (6–20 Jan) → PR #7 → `lms-sales`.

**Usulan keputusan pertama (tulis dalam 2 hari kerja, lalu tunggu jawaban sesi audit):** branch `lms-sales` ditumpuk di atas PR #7 (memakai pengguna sistem per kredensial, akun penerima, tanggal go-live, kotak pengecualian) atau mandiri dari `main`. Pertimbangkan konflik di `scopes.ts`, `integration-clients.ts`, `INTEGRATION.md`, `API.md`, dan migrasi yang menambah kolom sama. Jangan membuat dua migrasi untuk kolom yang sama.

**Urutan kerja dan pembagian sesi FMS untuk percepatan ada di `INSTRUKSI-04-FMS-PERCEPATAN-LMS-SALES.md` dan menggantikan paragraf percepatan di atas bila bertentangan.** Ringkas: `lms-sales` ditumpuk di atas PR #7 (bukan dari `main`, karena fungsi Tx, pengguna sistem, dan identitas pelanggan eksternal hanya ada di PR #7); PR #7 siap review 30 Des dan di-merge sekitar 13 Jan; go-live web mengikuti #122 (setelah tutup buku Januari) sehingga PR #7 tidak harus live sebelum 28 Jan.

## 5. Paket kerja

### F-1 sampai F-7. Penerima `lms-sales` (branch terpisah, **tidak merge sebelum gerbang G-D**)

| # | Isi | Batas |
|---|---|---|
| F-1 | Scope `lms-sales:write` bersama endpoint `POST /api/integration/v1/lms-sales` (pola `machineRoute`). | Pakai infrastruktur PR #7 bila sudah merged; jangan hapus scope lama. |
| F-2 | Validasi payload; kunci unik `lms_transaction_id`; awalan `Idempotency-Key` = `lms-tx:<id>` dan akhiran `:r<n>` diterima, tidak cocok → 400; kode `reason` 422 sesuai kontrak §3. Pelanggaran kunci unik **tidak pernah 500**: isi sama → 200 dengan `receipt_number` yang ada, isi beda → 409 `LMS_TRANSACTION_CONFLICT`. `payment_method` tak dikenal tidak ditolak. Nominal di atas Rp 5.000.000 diterima. | `order_id` diindeks, bukan kunci. FMS tidak menyimpan permintaan 422 (daftarnya di outbox LMS). |
| F-3 | Kwitansi lunas `KW-LMS-YYYY-NNNNNN` (penghitung sendiri), pelanggan dicocokkan (NPWP untuk perusahaan, email untuk individu), jurnal ke akun kliring dan Pendapatan Diterima di Muka, pengakuan harian: `programStart` = tanggal `access_start` WIB, `programEnd` = tanggal `access_end` WIB dikurangi 1 hari. | Tanpa PPN. Awalan seri dikonfirmasi finance (0-B) sebelum F-3. **Diputuskan (K-U7):** seri terpisah, konfigurasi kedua dan `scopeKey` bernamespace; laporkan estimasi dalam 1 hari, bila > 2 hari kembali ke pemilik. |
| F-4 | Master produk kode `EL-…`; produk tak dikenal → `PRODUCT_CODE_UNKNOWN`. | |
| F-5 | Daftar pengecualian harian: kwitansi di atas Rp 5.000.000 (perlu e-meterai), `payment_method` tak dikenal, hari dengan total tidak cocok dengan laporan Midtrans. | |
| F-6 | Laporan **Penjualan** bulanan (dasar pajak) di samping Pendapatan Diakui. Pantauan omzet kumulatif terhadap Rp 4,8 M dengan peringatan di 80% (Rp 3,84 M). Pengaturan status PKP dengan tanggal berlaku. | Faktur kode 08 belum dibangun. **Menyusul (K-U8):** F-6a laporan Penjualan ≤ 10 Feb; F-6b pantauan omzet 80% dan status PKP ≤ 28 Feb; bukan syarat go-live. |
| F-7 | Tiga lapis tes, uji mutasi, `db:reconcile` bersih, test emas kas identik. | |

**Kriteria selesai:**
- Tiap respons di kontrak §3 punya tes, termasuk replay 7 hari (`Idempotent-Replay`), `IDEMPOTENCY_KEY_REUSED`, 409 `IDEMPOTENCY_IN_PROGRESS`, 401 `TIMESTAMP_SKEW` dan `NONCE_REPLAYED`, 413.
- Satu contoh **hitung tangan** (kwitansi Rp 299.000, akses 365 hari, pengakuan per akhir bulan) cocok dengan mesin; invarian akrual yang berlaku (`db:reconcile` butir 12) bersih setelah tiap skenario.
- `PERIOD_CLOSED` untuk bulan tertutup; backfill Januari diterima selama periodenya terbuka.
- Dua sistem tidak saling menimpa: kwitansi LMS dan invoice web punya sumber (`externalSource`) dan seri berbeda; tidak ada jalur yang membuat pendapatan ganda untuk satu penjualan.
- Uji sambung dilakukan dengan klien LMS sungguhan di staging (G-E), bukan hanya tiruan.

### F-8. Pemetaan laporan e-learning (K-U4 dan K-U8: Maret, setelah go-live)

Usulan dulu, implementasi setelah disetujui: atribut lini produk di master produk (E-Learning, Sertifikasi BNSP, In-House, lainnya) dan kanal diturunkan dari sumber. Laporan menggabungkan `EL-*` dan `WEB-<id>` e-learning menjadi satu garis, dengan kanal sebagai dimensi. Tidak menahan go-live.

### Pertanyaan yang harus dijawab developer FMS (hasil audit web utama, A-7; jawab tertulis sebelum 20 Jan)

1. Bisakah produk `WEB-<id>` ditandai "Bukan program, diakui saat terbit" **sebelum** pembayaran pertamanya terbit (atau diberi bawaan per kategori), supaya program e-learning web yang lolos setelah 1 Feb tidak menjadi pengecualian `PROGRAM_PERIOD_REQUIRED`? Developer web tidak bisa memverifikasi ini dari sisinya.
2. Bagaimana aturan pasti `PROGRAM_PERIOD_REQUIRED` untuk pesanan tanpa jadwal pada era akrual (kontrak v1.1 §6 langkah 12)? Developer web hanya membaca dokumen sisi web.

### Pekerjaan yang bukan paket ini tetapi di jalur kritis

PR #5 → PR #6 → PR #7 mengikuti rencana dan gerbangnya sendiri. Bila PR #7 berubah (mis. rebase di atas PR #6), kabari sesi audit agar jadwal dokumen 00 diperbarui. Jalur web go-live **1 Feb 2027** membutuhkan PR #7 live di produksi dengan akun penerima dan kredensial siap (lihat dokumen 03).

## 6. Gerbang untuk FMS

- **G-D:** tiap kode respons kontrak punya tes; pelanggaran kunci unik tak pernah 500; test emas kas dan hash periode tertutup tak berubah; `db:reconcile` bersih; contoh hitung tangan cocok; uji mutasi menangkap pelanggaran tiap aturan uang; PR terpisah dari #6, #7, #8; reviewer Finance Manager dan Administrator tercatat; tidak ada trigger baru tanpa usulan keputusan.
- **G-E, G-F, G-G, G-W3, G-W4:** lihat dokumen 00 bagian 7.
- **Titik tinjau jadwal 20 Jan:** laporkan status PR #6 dan PR #7 ke sesi audit.

## 7. Berhenti dan tanya

Berhenti dan tulis usulan keputusan bila: kontrak bertentangan dengan mesin akrual; harus mengubah perilaku buku kas; PR #6, #7, atau #8 harus diubah agar pekerjaan jalan; muncul aturan pengakuan atau pajak yang belum diputuskan; hasil tes tidak bisa dijelaskan.

## 8. Prompt siap tempel

```text
Baca docs/RENCANA-AKRUAL.md §2, AGENTS.md, docs/INTEGRATION.md, docs/INTEGRASI-WEB-UTAMA.md, kontrak LMS-FMS v1
versi final, dan INSTRUKSI-02-DEV-FMS.md (serta INSTRUKSI-00-KOORDINASI.md bagian 2, 5, 6, 7, 8).
Kerjakan di branch dan PR baru yang terpisah dari PR #6, #7, #8; jangan merge dan jangan deploy selama
pembekuan 23 Des - 5 Jan. Buku kas tidak boleh bergeser, test lama tidak diubah, scope
participant-payments:write tidak dihapus. Keputusan baru ditulis sebagai usulan keputusan, bukan di
BUSINESS-DECISIONS.md. Mulai dengan usulan keputusan basis branch (bagian 4). Laporkan hasil tes apa adanya,
lalu berhenti bila ada hal yang bertentangan dengan dokumen.
```
