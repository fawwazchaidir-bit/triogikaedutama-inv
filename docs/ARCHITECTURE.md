# Arsitektur & Keputusan Desain

Dokumen ini adalah hasil **Tahap 1 (audit & perencanaan)** dan referensi hidup untuk tim web development internal.

## 1. Kondisi repository saat audit

Repository `triogikaedutama` **kosong** (tanpa commit, framework, database, atau infrastruktur). Karena tidak ada teknologi
existing yang harus dipertahankan, fondasi dibangun dari nol mengikuti rekomendasi brief. Lingkungan pengembangan yang tersedia:
Node.js 22, PostgreSQL 16 (lokal), Chromium (untuk E2E), dan akses registry npm.

Dokumen referensi (`Invoice - Demi Chef Januari 2026 CV Bima Satria Jaya.pdf`) dianalisis: dibuat di Word 2019, font Times New Roman,
berisi logo, blok identitas, tabel bergaris putus-putus, Inword/Remark/Transfer Via, ringkasan biaya, cap + tanda tangan. Struktur &
terminologinya menjadi acuan template PDF (lihat §10).

## 2. Keputusan teknologi

| Lapisan | Pilihan | Alasan | Alternatif yang dipertimbangkan |
|---|---|---|---|
| Framework | **Next.js 16** (App Router) + React 19 + TypeScript strict | Satu codebase untuk UI, API, dan server-side logic; didukung luas; mudah dipelihara tim web | Express+Vite (dua proyek, lebih banyak boilerplate) |
| Database | **PostgreSQL** | Transaksi ACID, row lock, CHECK, trigger, tipe `BIGINT`/`DATE` — esensial untuk penomoran & imutabilitas | MySQL (trigger/CHECK lebih lemah), SQLite (tidak cocok multi-user) |
| ORM | **Prisma 6.19** | Skema deklaratif + migrasi terversi + tipe aman; `$queryRaw` untuk kunci baris & agregasi | Drizzle (bagus, tetapi Prisma lebih familiar untuk tim) |
| UI | Tailwind CSS 4 + komponen sendiri (`src/components/ui`) | Ringan, konsisten, tanpa dependensi komponen berat; `<dialog>` native untuk aksesibilitas | shadcn/MUI (dependensi lebih banyak) |
| PDF | **@react-pdf/renderer** | A4 presisi, flex layout, pemecahan halaman, `fixed` header tabel, tanpa Chromium di server produksi | Puppeteer (berat, butuh browser di server), pdfkit (layout manual) |
| Validasi | **Zod** (skema bersama client/server) | Satu definisi, dua sisi | Yup/Joi |
| Auth | Sesi cookie opaque di DB + **scrypt** (bawaan Node) | Sesi bisa dicabut; tanpa dependensi native; mudah diaudit | JWT stateless (sulit dicabut), Auth.js (berlebihan untuk 3 peran) |
| Test | Vitest + Playwright | Cepat; Playwright memakai build produksi | Jest/Cypress |

Versi yang dipakai sengaja **stabil dan teruji di sini** (Prisma 6.19, TypeScript 5.9) — bukan RC/major terbaru — demi kompatibilitas ekosistem.

## 3. Arsitektur lapisan

```
 Browser ──► Halaman (server component, SSR)  ┐
        └──► Form/aksi (client) ── fetch ──►  │  src/app/api/**/route.ts
                                              ▼
              route()/publicRoute()  → sesi → pemeriksaan Origin (CSRF) → parse body (batas ukuran) → error aman
                                              ▼
              SERVICE (src/server/services)  → assertCan(izin) → Zod → TRANSAKSI → audit (satu transaksi)
                                              ▼
              Prisma  ──►  PostgreSQL  (CHECK constraint + TRIGGER imutabilitas = pagar terakhir)

   src/lib/finance/*  (modul MURNI, tanpa IO)  ◄── dipakai SERVER (otoritatif) dan BROWSER (pratinjau langsung)
```

Aturan yang ditegakkan oleh struktur ini:

1. **Halaman & API tidak berisi logika bisnis** — hanya memanggil service. Service **selalu** memeriksa izin (`assertCan`), jadi izin
   berlaku sama untuk API, halaman server, seed, dan test.
2. **Nilai dari browser tidak dipercaya.** Browser hanya mengirim input mentah (kuantitas, harga, diskon…); server menghitung ulang
   seluruh nominal, jatuh tempo, pajak, dan nomor. Total yang dilihat pengguna dikirim kembali sebagai `expectedTotalAmount`; bila
   server menghitung angka berbeda (mis. tarif pajak berubah), penerbitan ditolak (`409`) agar tidak ada perubahan diam-diam.
3. **Setiap `route()` otomatis** memeriksa sesi, `Origin`/`Sec-Fetch-Site` (CSRF), dan menyamarkan error internal.
   Tes struktural (`tests/unit/api-routes.test.ts`) menggagalkan build bila ada endpoint yang melewati wrapper.
4. **Perubahan data + audit log dalam satu transaksi** — tidak ada perubahan tanpa jejak, atau sebaliknya.

## 4. Model data

```mermaid
erDiagram
  users ||--o{ sessions : memiliki
  users ||--o{ invoices : "membuat / menerbitkan / membatalkan"
  customers ||--o{ invoices : ditagih
  invoices ||--|{ invoice_items : memuat
  invoices ||--o{ payments : "ledger"
  payments ||--o| payments : "dibalik oleh (REVERSAL)"
  products ||--o{ invoice_items : "sumber baris"
  tax_configurations ||--o{ products : default
  tax_configurations ||--o{ invoice_items : dipakai
  bank_accounts ||--o{ invoices : tujuan
  stored_files ||--o{ payments : "bukti bayar"
  company_settings ||--|| company_settings : "singleton id=1"
  invoice_number_sequences }o--o{ invoices : "scope penomoran"
  users ||--o{ audit_logs : pelaku
```

| Tabel | Peran | Catatan desain |
|---|---|---|
| `users`, `sessions` | Akun & sesi | `sessions.tokenHash` = SHA-256 token; token mentah hanya di cookie |
| `rate_limit_buckets` | Batas login | Tabel (bukan memori) → berlaku lintas instance |
| `customers` | Master pelanggan | `normalizedName + cityKey` **unik** (pencegahan duplikasi); arsip = `isActive=false` |
| `products` | Produk/layanan | `descriptionTemplate` + placeholder; harga default **bukan** harga invoice |
| `tax_configurations` | Pajak | Tarif dalam basis point, faktor DPP `num/den`, metode `EXCLUSIVE/INCLUSIVE` |
| `company_settings` | Identitas lembaga & kebijakan | Singleton (CHECK `id=1`); tidak ada identitas yang ditanam di kode/PDF |
| `bank_accounts` | Rekening | Satu default (indeks unik parsial); invoice menyimpan snapshot rekening |
| `stored_files` | Logo/cap/tanda tangan/bukti bayar | **Imutabel** (trigger); mengganti logo = baris baru → invoice lama tetap memakai logo lamanya |
| `invoice_number_sequences` | Penghitung nomor per scope | Dialokasikan dengan `UPDATE … RETURNING` (row lock) |
| `invoices` | Dokumen tagihan | Draft tanpa nomor; kolom snapshot (`customerSnapshot`, `companySnapshot`, `taxSnapshot`, `displaySnapshot`, bank*) |
| `invoice_items` | Baris | Menyimpan deskripsi, kuantitas (3 desimal), harga, diskon, pajak **sebagai snapshot** |
| `payments` | **Ledger append-only** | `PAYMENT` (+) dan `REVERSAL` (−, menunjuk asal, unik → sekali dibalik); tidak ada UPDATE/DELETE |
| `audit_logs` | Jejak audit | Append-only (trigger); sebelum/sesudah JSON, pelaku, alasan, IP |

Tidak ada `payment_allocations`: satu pembayaran selalu milik satu invoice (kasus satu transfer untuk banyak invoice dicatat sebagai
beberapa baris dengan referensi yang sama). Tabel tambahan di luar daftar brief: `sessions`, `rate_limit_buckets`, `bank_accounts`,
`stored_files` — masing-masing dibutuhkan oleh fitur keamanan, multi-rekening, dan unggahan.

**Integritas di level database** (migrasi `*_integrity_guards`, diuji dengan SQL mentah):

- Invoice **ISSUED/CANCELLED**: semua kolom isi/nilai/snapshot/nomor tidak dapat diubah; hanya `paidAmount/balanceAmount/paymentStatus`,
  catatan internal, dan transisi `ISSUED→CANCELLED` yang diizinkan. Tidak dapat dihapus. Draft tidak dapat dibatalkan.
- Invoice **SUBMITTED** (menunggu verifikasi): isi & nilai (tanggal, metode/jangka waktu, pelanggan, seluruh nominal, DP, pembuat, pengaju) **terkunci** oleh trigger — SQL langsung pun ditolak. Transisi yang diizinkan hanya `SUBMITTED→DRAFT` (kembali/tarik) dan `SUBMITTED→ISSUED` dengan nilai **identik** dengan yang diajukan.
- `invoice_items` hanya dapat diubah selagi invoice induk `DRAFT`.
- `payments`, `audit_logs`, `stored_files`: `UPDATE`/`DELETE` ditolak. Pembalikan harus bernilai persis `−` pembayaran asal pada invoice yang sama.
- CHECK: `total = subtotal − diskon tambahan + pajak + transport + administrasi`; `balance = total − paid`; `0 ≤ paid ≤ total`;
  draft & menunggu verifikasi tidak bernomor, terbit wajib bernomor; invoice yang diajukan wajib mencatat pengaju & waktu; semua nominal ≥ 0.
- Semua relasi `ON DELETE RESTRICT` (tidak ada cascade ke data keuangan).

## 5. Aturan keuangan

**Satuan:** Rupiah bulat. Di database `BIGINT`; di kalkulasi `bigint`; ke aplikasi `number` aman (≤ Rp 999.999.999.999.999). Tidak ada floating-point.
Kuantitas mendukung hingga 3 desimal (disimpan `NUMERIC(14,3)`, dihitung sebagai milli-unit bilangan bulat).

**Urutan perhitungan** (`src/lib/finance/calculate.ts`, seluruhnya eksplisit & diuji):

1. `bruto baris = round_half_up(qty × harga)` → 2. `bersih baris = bruto − diskon baris` → 3. `Subtotal = Σ bersih baris` →
4. diskon tambahan dialokasikan **pro-rata** ke baris (metode sisa terbesar; Σ alokasi = diskon persis) →
5. pajak per konfigurasi pajak: `EXCLUSIVE`: `pajak = round(B × f × tarif)` (**dibulatkan sekali** dari nilai eksak); `INCLUSIVE`: `pajak = round(B × e/(1+e))` (tidak menambah total) →
6. `Total = Subtotal − diskon tambahan + pajak(EXCLUSIVE) + transport + administrasi` →
7. **DP/pembayaran tidak mengurangi Total**; hanya mengurangi **Sisa tagihan** = `Total − Σ ledger`.

Satu-satunya pembulatan: **half-up ke Rupiah penuh** (pada langkah 1 dan 5). `DPP` ditampilkan terpisah dari `Pajak`.

**DP tidak pernah dihitung dua kali:** DP yang diisi pada draft disimpan sebagai `downPaymentAmount` dan, **saat terbit**, otomatis dibuat satu
baris ledger `isDownPayment`. Sejak itu "uang diterima" hanya bersumber dari ledger.

**Rincian DP di draft & penerbitan atomik (migrasi `20261119000000`):** kolom `invoices.dpReceivedDate / dpCashAccountId / dpMethod / dpReference / dpProofFileId / dpWithholdingAmount / dpWithholdingRef / dpOpeningConfirmed` (+ `paymentNote`, teks cetak opsional) menyimpan data penerimaan DP; ikut **dibekukan** oleh `trg_invoices_guard` pada SUBMITTED/ISSUED. `submitInvoice` dan `issueInvoice` memanggil `assertDpDetails` (tanggal, akun, metode, dan bukti penerimaan wajib — referensi opsional; tidak di masa depan; periode terbuka; `requireMoneyAccount`). `issueInvoice` — di dalam **satu transaksi** yang sama dengan penomoran — memeriksa DP serupa (`findSimilarForDp`: entri kas masuk atau pembayaran, akun & nominal sama, ±7 hari) lalu membuat baris ledger DP dari rincian itu; kegagalan mana pun membatalkan seluruhnya (invoice tetap draft, nomor tidak terpakai).

**Pembalikan atas pembayaran pra-saldo-awal (migrasi `20261120000000`, `lib/accounting/reversal.ts`, `services/reversal-review.ts`):** buku melewati baris `PAYMENT` bertanggal sebelum `openingDate` akunnya, tetapi baris `REVERSAL`-nya bertanggal hari koreksi sehingga ikut dihitung. Tabel append-only `payment_reversal_reviews` (keputusan Finance per pembalikan: `RECORDING_ERROR` | `MONEY_MOVED`, alasan, pembuat; yang berlaku = `seq` terbaru; trigger menolak UPDATE/DELETE serta keputusan untuk baris yang bukan pembalikan atas pembayaran pra-saldo-awal). `loadExcludedReversalIds` adalah **satu-satunya** sumber himpunan pembalik yang dilewati (keputusan terbaru = salah catat **dan** masih sah menurut tanggal saldo awal saat ini — dihitung, tidak disimpan); dipakai `loadStmtData` (saldo akun, arus kas, laba rugi, periode), `loadGl` (buku besar, neraca, pajak), `loadAccountBook` (rekonsiliasi), dan buku kas akun. `reconcile.ts` memakai SQL murni yang independen untuk himpunan yang sama (`EXCLUDED_REV`). Tanpa keputusan: tetap dihitung (perilaku lama) dan ditandai. Refund tidak terpengaruh. Keputusan tidak mengubah status/jumlah dibayar invoice (ledger invoice tidak bergantung pada tanggal saldo awal).

**Pagar pembekuan untuk pengaitan & klasifikasi (migrasi `20261123000000_freeze_guards`, `books-lock.ts#shareLockFreeze`):** pengaitan akun (`payment_account_checks.kind = ALLOCATE`) dan keputusan klasifikasi yang **mengubah status** dihitung/dilewati menggeser angka sebuah tanggal. Service mengambil `shareLockFreeze` (kunci penasihat `books_lock` **bersama** → baris `bank_statements` akun itu **FOR SHARE**) sebelum kunci item bank dan sebelum membaca keadaan; `closePeriod` memegang `books_lock` eksklusif dan finalisasi/buka kembali memakai `FOR UPDATE` pada baris rekening koran — sehingga pada kedua urutan salah satunya menunggu dan yang kedua membaca keadaan terbaru (tolak bila dibekukan). `trg_freeze_guard(account, date, what)` mengulang pemeriksaan di basis data (periode tertutup `<= booksLockedThrough`; rekonsiliasi FINAL pada akun itu dengan `periodEnd >= date`) dengan urutan kunci yang sama, dipanggil dari trigger jejak ALLOCATE dan trigger keputusan klasifikasi. Pengecualian: keputusan yang dicatat satu transaksi dengan pembaliknya (xmin baris pembalik = transaksi berjalan) tidak menggeser angka beku apa pun. Tes: `tests/integration/freeze-race.test.ts` (dua urutan × pengaitan/klasifikasi × penutupan/finalisasi dengan transaksi penahan yang deterministik, plus pagar SQL langsung).

**Jurnal manual anti-ganda (migrasi `20261122000000`, `services/journals.ts`):** `journal_entries` mendapat `requestKey` (unik), `requestHash`, `duplicateOverrideReason` — hanya terisi saat INSERT (trigger append-only tetap menolak UPDATE/DELETE); CHECK `journal_entries_request_shape`: ID dan sidik jari berpasangan, alasan ≥ 5 karakter, pembalik tidak membawa ID. `createJournal(actor, raw, { requireKey: true })` (jalur API/UI): kunci penasihat `journal-key:<id>` → pencarian ID (replay / `REQUEST_KEY_MISMATCH`) → `createJournalTx(..., { dedupe: true })`, yang menjalankan semua validasi + `assertBooksOpen` LEBIH DULU, lalu kunci `journal-dup:<jenis>:<total>` (OPENING: satu kunci `*`) dan `findSimilarJournal` (isi baris sama ±7 hari; referensi sama + total sama; OPENING: akun yang sama; yang sudah dibalik dikecualikan), lalu INSERT. Pemulihan: `GET /api/finance/journals/request/:key`. Pemanggil internal tanpa `requireKey` (jurnal PPh badan, seed, tes) berperilaku seperti sebelumnya.

**Pengaman ganda lintas modul untuk uang masuk (`services/receipt-dup.ts`):** satu pencari bersama `findSimilarReceipts` (akun + nominal uang + ±7 hari; entri kas masuk aktif dan/atau pembayaran invoice yang belum dibalik, DP termasuk) dan satu kunci `lockReceiptDup(tx, akun, nominal)` (`pg_advisory_xact_lock` tingkat transaksi). Tiga pintu memakainya: `issueInvoice` (DP; membandingkan entri **dan** pembayaran, error `DP_SIMILAR_BOOK_ITEM`), `recordPayment` (membandingkan entri kas masuk, error `SIMILAR_CASH_ENTRY` + `similarReceipt`), dan `createEntry` jalur UI/API untuk arah IN (membandingkan pembayaran invoice setelah pembandingan sesama entri, error `SIMILAR_INVOICE_PAYMENT` + `similarPayment`). Kunci diambil SEBELUM membandingkan dan ditahan sampai commit, sehingga transaksi kedua (READ COMMITTED, pernyataan baru setelah kunci didapat) selalu melihat yang pertama. Semua error `409 DUPLICATE_SUSPECTED` bisa dilanjutkan dengan `confirmDuplicate` + `duplicateReason` (≥ 5 karakter), disimpan di `duplicateOverrideReason` baris dan audit log (`duplicateOverride.ofPaymentId/ofCashEntryId`). Pembayaran/entri yang dibalik tidak dihitung sehingga pencatatan ulang yang sah tidak ditahan.

**Pemeriksaan & pengaitan pembayaran lama — Tahap 2 (migrasi `20261121000000`, `services/payment-checks.ts`):** *Mesin* `loadPaymentChecks` (tanpa pengecekan izin; dipakai service dan skrip baca-saja `db:audit-payments`) menilai **semua** baris `PAYMENT` dalam lima kelompok — tanpa akun · rekening mungkin salah (metode↔jenis akun, mutasi bank bernominal sama di akun lain, akun berbeda pada invoice yang sama, akun nonaktif) · sebelum/tepat saldo awal akunnya · punya pembalikan/refund · mungkin sudah dicatat sebagai penerimaan lain — dan memilah rekening terisi menjadi *terbukti* (`bank_matches` atau konfirmasi) vs *belum terbukti*. Tabel **append-only** `payment_account_checks` (`ALLOCATE`, `CONFIRM_ACCOUNT`, `CONFIRM_IN_OPENING`, `CONFIRM_OPENING_EXCLUDES`, `CONFIRM_NOT_DUPLICATE`; alasan ≥ 5 karakter, cuplikan bukti `evidence` JSON, pembuat) memuat setiap keputusan. `trg_payments_guard` diperluas: selain `withholdingRef` (isi-sekali), kolom `cashAccountId` boleh berubah **hanya** NULL → akun pada baris `PAYMENT`/`REVERSAL`, tanpa kolom lain berubah, dan hanya bila baris jejak `ALLOCATE` untuk akun yang sama sudah ada; trigger `trg_payment_account_checks_check` menolak jejak `ALLOCATE` untuk pembayaran yang sudah berakun, akun nonaktif, atau tanggal yang mendahului saldo awal akun tujuan. `buildAllocationPreview` menghitung **penahan keras** (`BEFORE_OPENING`, `PERIOD_CLOSED`, `RECON_FINAL` — akhir periode ≥ tanggal pembayaran, juga bila periodenya mulai sesudahnya —, `ACCOUNT_INACTIVE`, `ALREADY_ALLOCATED`, `NOT_ALLOCATABLE`), **peringatan** (`AT_OPENING` → `confirmOpeningDate`, `POSSIBLE_DUPLICATE` → `notDuplicateReason`, `BANK_EVIDENCE`/`NO_BANK_EVIDENCE`, `METHOD_KIND`, `REFUND_OTHER_ACCOUNT`, `DRAFT_RECON`), dan **dampak** (saldo akun sebelum/sesudah, 1-1450, pendapatan tidak berubah, PPN) beserta *token* sidik jari bukti. `allocatePayment` membaca ulang semuanya **di dalam transaksi** (kunci invoice + kunci akun + kunci item bank), menolak dengan `409 ALLOCATION_HELD` bila ada penahan (tidak ada parameter timpa: kunci tak dikenal dibuang oleh Zod), `409 PREVIEW_STALE` bila token tidak cocok, lalu mengisi akun pada pembayaran **dan pembaliknya** serta menulis jejak + audit log `payment.allocate`. `confirmPaymentCheck` hanya menulis jejak (tidak mengubah angka) dan hanya bila bendera yang bersangkutan berlaku (`CHECK_NOT_APPLICABLE`) dan belum dikonfirmasi (`CHECK_ALREADY_CONFIRMED`). `checkInvoiceDp` = pemeriksaan DP baca-saja (akun penerima, hubungan dengan saldo awal, mutasi bank bernominal sama di akun mana pun, rincian di draft); **tidak pernah** mencatat uang masuk. `db:reconcile` menambah tiga invarian (akun baris ≠ jejak `ALLOCATE`; `ALLOCATE` bertanggal sebelum saldo awal akun; pembalik berakun ≠ akun aslinya).

**Akun wajib (`requireMoneyAccount`, `cash-accounts.ts`):** satu pintu untuk semua uang masuk/keluar baru (pembayaran, DP, refund uang) — akun harus dipilih, aktif, dan tanggal ≥ `openingDate`; tepat pada `openingDate` perlu `confirmOpeningDate` (`409 OPENING_DATE_CONFIRM_REQUIRED`). Trigger `trg_payments_reversal_check` mengulang aturan itu di basis data (PAYMENT wajib akun aktif & tanggal ≥ saldo awal; REFUND uang bertanggal ≥ saldo awal) sehingga SQL langsung pun ditolak. Pembalikan mengikuti akun transaksi yang dibalik; refund memakai akunnya sendiri.

**Definisi laporan** (dashboard & laporan): *Nilai invoice* = Σ total invoice `ISSUED` (menurut tanggal invoice); *Penerimaan kas* = Σ ledger (termasuk DP,
dikurangi pembalikan) menurut tanggal bayar; *Piutang* = Σ saldo invoice `ISSUED`. Draft & batal tidak pernah ikut. Laporan **bukan** laporan akuntansi.

**Overdue** tidak disimpan; diturunkan saat query: `ISSUED ∧ saldo > 0 ∧ jatuh tempo < hari ini (Asia/Jakarta)`. Tidak butuh cron dan tidak pernah basi.

## 6. Kebijakan nomor invoice

| Situasi | Kebijakan |
|---|---|
| Draft | **Tidak bernomor** (tampil "DRAFT"). Draft yang dibuang tidak meninggalkan lubang nomor. |
| Terbit | Nomor dialokasikan **di dalam transaksi penerbitan**: `UPDATE invoice_number_sequences … RETURNING` mengunci satu baris sehingga penerbit paralel diserialkan; `UNIQUE(invoices.number)` sebagai pagar terakhir. |
| Gagal di tengah | Seluruh transaksi di-rollback, termasuk penghitung → tidak ada nomor "hangus". |
| Batal | Invoice batal **tetap memegang nomornya** (status + alasan + pelaku); nomor tidak dipakai ulang. |
| Lompatan | Hanya bila Administrator menaikkan nomor berikutnya secara manual (alasan wajib, tercatat; tidak boleh mundur). |
| Aktivasi | Penerbitan **ditolak** sampai Administrator mengonfirmasi nomor awal dan menyatakan nomor itu belum pernah dipakai. |
| Format | Dapat dikonfigurasi: `{PREFIX} {YYYY} {YY} {MM} {SEQ:n}` (default `{SEQ:5}` → 00434). Reset: tidak pernah / tahunan / bulanan (menurut **tanggal invoice**). Contoh `INV/TE/{YYYY}/{SEQ:4}`. |

Diuji: 10 penerbitan paralel → 10 nomor berurutan; 4 permintaan terbit paralel pada invoice yang sama → tepat 1 berhasil dan 1 nomor terpakai.

## 7. Siklus hidup invoice & pembayaran

```
                    ┌──────────── kembalikan (alasan wajib) / tarik kembali oleh pengaju ────────────┐
                    ▼                                                                                │
 DRAFT ──(ajukan: validasi + hitung ulang + bekukan baris)──► SUBMITTED ──(setujui & terbitkan)──► ISSUED ──(batal, alasan wajib)──► CANCELLED
   │ edit (optimistic locking `version`), hapus draft          │ isi TERKUNCI,         │ nomor + snapshot + DP→ledger    │ pembayaran / pembalikan (ledger)
   └──(penyetuju menerbitkan draftnya sendiri: kunci → hitung ulang → nomor → snapshot → DP→ledger → audit)────────────►│
```

- **Alur kerja dua orang (pemisahan tugas):** *Staf Administrasi Keuangan* (sebelumnya "Staff Operasional") menginput data lengkap (termasuk harga, diskon, pajak) lalu **mengajukan**.
  *Finance Manager* (atau Administrator) melihat seluruh data, lalu **menyetujui & menerbitkan** atau **mengembalikan** ke staff dengan alasan wajib
  (staff memperbaiki lalu mengajukan ulang). Pengaju dapat **menarik kembali** selama belum diverifikasi.
- Selama **SUBMITTED**, isi terkunci (aplikasi + trigger DB) sehingga yang diperiksa = yang diterbitkan. Saat persetujuan, server **menghitung ulang** dari data
  tersimpan dan menolak bila hasilnya berbeda dari yang diajukan (mis. tarif pajak diubah di antaranya) → kembalikan ke staff untuk diajukan ulang.
- Penyetuju boleh menerbitkan draft **miliknya sendiri** langsung (tanpa pengajuan); semuanya tercatat di audit log (pengaju ≠ penyetuju terlihat jelas).
- Perubahan setelah terbit: **batalkan lalu terbitkan ulang** (opsi "buat draft pengganti" menautkan invoice baru ke yang batal).
- Invoice dengan pembayaran aktif **tidak dapat dibatalkan** sampai pembayarannya dibalikkan (jejak uang tetap utuh).
- Status pembayaran tersimpan: `UNPAID / PARTIALLY_PAID / PAID`; tampilan menambahkan **Overdue** yang diturunkan.
- Setiap operasi yang menyentuh satu invoice memanggil `lockInvoice` (`SELECT … FOR UPDATE`) → klik ganda, dua tab, atau dua pengguna tidak dapat menimbulkan persetujuan/pembayaran ganda.
- Invoice **SUBMITTED** bukan omzet: tidak masuk dashboard (selain tile "Menunggu verifikasi"), laporan, piutang, maupun pembayaran.

## 8. RBAC (least privilege) — ditegakkan di service

**Prinsip:** *Staf Administrasi Keuangan* = *Finance Manager* **dikurangi otoritas persetujuan, koreksi, finalisasi, jurnal, tutup buku, dan dashboard**, ditambah hak **mengajukan** invoice. Staf **mencatat** (pengeluaran, penerimaan lain, transfer, pembayaran, rekonsiliasi draft) dan **melihat** semua laporan; Finance Manager **memutuskan** (setujui, balikkan, finalisasi, tutup).
Hal yang hanya dapat dilakukan Finance Manager (dan Admin): **menyetujui & menerbitkan / mengembalikan** pengajuan (approval),
**membatalkan invoice terbit**, dan **membalikkan pembayaran** — operasi yang mengoreksi catatan keuangan yang sudah resmi.

| Izin | Admin (pemilik) | Finance Manager | Staf Administrasi Keuangan |
|---|:--:|:--:|:--:|
| Dashboard | ✔ | ✔ | — |
| Lihat seluruh invoice, detail lengkap, riwayat per invoice, unduh PDF invoice terbit | ✔ | ✔ | ✔ |
| Buat/edit/hapus **draft**, duplikasi | ✔ | ✔ | ✔ (edit/hapus/ajukan hanya draft **sendiri**) |
| Input lengkap: harga/pajak dari master, baris tanpa produk, diskon | ✔ | ✔ | ✔ |
| **Ajukan** untuk verifikasi / tarik kembali | ✔ | — (menerbitkan langsung) | ✔ (milik sendiri) |
| **Setujui & terbitkan** / kembalikan ke staff (**approval**) | ✔ | ✔ | — |
| **Batalkan invoice terbit** | ✔ | ✔ | — |
| Pembayaran: lihat · catat (+ bukti bayar) | ✔ | ✔ | ✔ |
| **Balikkan pembayaran** (koreksi) | ✔ | ✔ | — |
| Laporan (9 jenis) + ekspor CSV/XLSX | ✔ | ✔ | ✔ |
| Pelanggan: lihat/tambah · ubah/arsip | ✔ | ✔ | ✔ |
| Produk: lihat · kelola | ✔ | lihat · — | lihat · — |
| Pengaturan: lihat · ubah · penomoran · pajak · pengguna | ✔ semua | lihat saja | lihat saja |
| Audit log (lengkap) | ✔ | — | — |

Sumber kebenaran: `src/lib/permissions.ts` (dengan tes — termasuk tes yang memastikan selisih izin Finance Manager atas Staff persis `invoice:approve`, `invoice:cancel`, `payment:reverse`, dan `dashboard:view`,
ditambah `invoice:submit` milik staff). Label peran di UI: *Administrator*, *Finance Manager*, *Staf Administrasi Keuangan* (nilai internal enum tetap `ADMIN/FINANCE/STAFF`).
Karena Pembayaran dan Laporan memuat data seluruh invoice, Staff memang melihat semua invoice; yang tetap dibatasi hanyalah **menyunting/menghapus/mengajukan draft milik orang lain** (→ 404).

### Hak akses modul keuangan (buku kas)

| Izin | Admin | Finance Manager | Staf Administrasi Keuangan |
|---|:--:|:--:|:--:|
| Mencatat **pengeluaran** (kategori beban) | ✔ langsung berlaku | ✔ langsung berlaku | ✔ **menunggu persetujuan** |
| Mencatat **penerimaan lain** (akun pendapatan lain-lain, mis. bunga/jasa giro) | ✔ langsung berlaku | ✔ langsung berlaku | ✔ **menunggu persetujuan** |
| Investasi, pendanaan (modal/pinjaman), prive, uang keluar non-operasional | ✔ | ✔ | — |
| **Transfer** antar akun kas/bank | ✔ | ✔ | ✔ langsung berlaku |
| Menyetujui / menolak pengeluaran & penerimaan staf | ✔ | ✔ | — |
| Membalikkan entri kas / transfer / jurnal / pembayaran | ✔ | ✔ | — |
| Melihat Kas & Bank, pengeluaran, jurnal, **laporan keuangan (laba rugi, neraca, arus kas, neraca saldo, buku besar)**, pajak, periode tutup buku, ekspor CSV/Excel/PDF | ✔ | ✔ | ✔ **hanya-baca** |
| Jurnal manual (catat) | ✔ | ✔ | — |
| **Pajak**: catat setoran | ✔ | ✔ | — |
| Profil pajak (PKP, rezim & tarif PPh badan) | ✔ ubah | lihat | lihat |
| Mengisi no. bukti potong pada pembayaran (`payment:record`) | ✔ | ✔ | ✔ |
| **Rekonsiliasi bank**: impor rekening koran, cocokkan/lepas, catat dari mutasi, hapus draft (`bank:reconcile`) | ✔ | ✔ | ✔ |
| Rekonsiliasi bank: **finalisasi / buka kembali** (`bank:finalize`) | ✔ | ✔ | — |
| **Tutup buku** bulanan (tutup · buka kembali periode terakhir) | ✔ | ✔ | lihat daftar periksa saja |
| Bagan akun, akun kas/bank, **saldo awal** | ✔ kelola | lihat | lihat |
| Dashboard | ✔ | ✔ | — |

Izin baru: `cash:receipt` (penerimaan lain), `cash:transfer`, `bank:finalize`. `cash:record` tetap = semua entri non-pengeluaran + setoran pajak (Finance/Admin). Entri staf diberi status `PENDING` oleh service karena staf tidak memegang `expense:approve`
(aturan yang sama dengan pengeluaran, sehingga "Persetujuan tetap di Finance"). Pada **Catat dari mutasi** (rekonsiliasi), entri milik staf menunggu persetujuan lebih dulu dan barisnya dicocokkan setelah disetujui; kategori yang ditawarkan dibatasi beban (keluar) dan pendapatan lain (masuk).
Tes `tests/integration/role-matrix.test.ts` memeriksa 30+ aksi × 3 peran dalam satu tabel.

Pencatat tidak dapat menyetujui entrinya sendiri (maker-checker, ditegakkan di service).

## 9. Audit trail

Dicatat (dengan pelaku, peran, IP, waktu, sebelum/sesudah, alasan): login/logout/gagal, pembuatan & perubahan draft, pengajuan, penarikan, pengembalian (dengan alasan), persetujuan & penerbitan, pembatalan,
duplikasi, penghapusan draft, pembayaran & pembalikan, perubahan master data (pelanggan, produk, pajak, rekening, pengaturan, penomoran),
manajemen pengguna & password, unggah file, **unduhan PDF** (termasuk draft berwatermark), ekspor laporan. Tabel append-only di level database.

## 10. PDF

`src/server/pdf/` — template (`InvoicePdf.tsx`) murni presentasi; `document-data.ts` menyusun data **hanya dari snapshot tersimpan**
(invoice terbit/batal) atau data tersimpan + master saat ini (draft & menunggu verifikasi). Teks/nominal tidak pernah berasal dari input browser.
Font Times (bawaan PDF) = padanan Times New Roman referensi. Hyphenation dimatikan agar istilah tidak terpotong. Baris terakhir tabel
dipertahankan bersama blok total (`minPresenceAhead`) agar total tidak terpisah dari konteksnya.

**Format A4 landscape** (revisi): header tiga kolom simetris — identitas lembaga (kiri) · judul **INVOICE** (tepat di tengah halaman) · blok
*Number / Inv. Date / Payment Term / Due Date* (menempel di tepi kanan, nilai rata kanan sejajar kolom *Nett Amount*). Bagian bawah memakai tiga kolom:
Inword/Remark/Transfer Via · *Sincerely, Finance Manager* + tanda tangan/cap · ringkasan biaya.

**Product Description vs Remark:** *Product Description* adalah teks **dinamis** per transaksi (template produk sebagai awal; staff dapat menambah nama peserta,
periode, dll; maks 3.000 karakter, boleh mengalir ke halaman berikut). *Remark* adalah teks **program yang tetap** — `InvoiceItem.programText`, hasil template produk yang
dibekukan saat baris disimpan — sehingga nama peserta tidak ikut tercantum. Prioritas: isian Remark manual → teks program (unik, digabung `; `) → (baris bebas tunggal) deskripsinya.

**Kontrol anti-pemalsuan (dokumen belum resmi):** invoice berstatus DRAFT/SUBMITTED dirender dengan watermark besar **DRAFT** (digambar di atas isi, tidak dapat tertutup),
tag `** DRAFT **`, kalimat peringatan di kaki halaman, nomor `DRAFT`, penandatangan `( menunggu verifikasi )`, dan **tanpa cap & tanda tangan**.
Pembatasan ini diterapkan di sumber data (`document-data.ts` tidak memuat file cap/tanda tangan untuk dokumen yang belum disetujui), bukan sekadar disembunyikan di template.
Nomor, nama penandatangan (**Finance Manager**), cap, dan tanda tangan baru muncul setelah invoice disetujui & diterbitkan; semuanya dibekukan di snapshot.
Unduhan PDF (termasuk draft) dicatat di audit log; tombol unduh hanya tersedia untuk invoice terbit.

**Kwitansi (invoice LUNAS):** setelah invoice terbit dilunasi (`paymentStatus = PAID`, termasuk lunas karena PPh yang dipotong pelanggan), PDF yang sama otomatis **berganti judul menjadi KWITANSI** dan diberi watermark hijau **LUNAS** (tag `** LUNAS **`, baris ringkasan `Status — LUNAS (tanggal pelunasan)`,
kalimat di kaki halaman "pembayaran diterima penuh pada … berfungsi sebagai bukti pembayaran", nama file `Kwitansi_<nomor>_<pelanggan>.pdf`). Status dibaca saat PDF dibuat, jadi bila pembayaran **dibalik** watermark hilang sendiri dan bila dibayar ulang tanggal pelunasan mengikuti pembayaran yang berlaku
(`settlementDate`, fungsi murni). Isi resmi (nomor, tanda tangan, cap, total) tidak berubah; watermark DIBATALKAN/DRAFT selalu didahulukan. Kwitansi bermeterai/e-meterai **tidak** ditangani — tanyakan konsultan pajak bila diperlukan.

Deviasi sadar dari referensi: (a) **A4 landscape** (atas permintaan revisi; referensi portrait); (b) nominal rata kanan; (c) nilai nol tetap ditampilkan "0" seperti referensi;
(d) baris *Subtotal/Discount/Sisa Tagihan* hanya muncul bila relevan; (e) nama penandatangan mengikuti brief (`Elva Aditya Fawwaz, S.E.`) — referensi bertuliskan `Elva Aditya S, S.E.` (ubah di Pengaturan);
(f) jabatan penandatangan **Finance Manager** (referensi: Finance).

## 10b. Modul keuangan — tahap 1 (buku kas internal; struktur akun SAK EMKM)

Cakupan tahap 1: **pengeluaran, kas & bank, arus kas, laba rugi (basis kas)**. Neraca, jurnal berpasangan, dan buku besar ada di **tahap 2** (§10c); pajak di §10d,
rekonsiliasi bank di §10e, tutup buku bulanan di §10f, laporan (pembanding, PDF, kecocokan kas) di §10g. Seluruh data tahap 1 dirancang kompatibel dengan jurnal
(setiap entri kas = akun kas ↔ akun lawan di bagan akun), sehingga tahap 2 menurunkan jurnal dari data yang sama.

| Tabel | Isi | Imutabilitas (trigger/CHECK DB) |
|---|---|---|
| `coa_accounts` | Bagan akun usulan SAK EMKM (`src/lib/accounting/coa-seed.ts`); `manualEntry` = boleh dipilih pada entri kas; `isSystem` = dicadangkan | kode/jenis terkunci setelah dipakai; akun sistem tak dapat diubah/dihapus; format kode `d-dddd` |
| `cash_accounts` | Kas/bank, **saldo awal manual** + tanggal saldo awal, default per jenis | tanggal saldo awal/jenis/akun bagan terkunci setelah ada mutasi; satu default aktif per jenis (indeks unik parsial); harus akun ASET |
| `cash_entries` | Entri kas manual: tanggal, arah IN/OUT, nominal, akun kas, akun lawan, status `PENDING/APPROVED/REJECTED`, bukti | **append-only** setelah diproses; hanya `PENDING` yang dapat berubah (→ keputusan) atau dihapus; tanggal ≥ saldo awal; BEBAN=OUT & PENDAPATAN=IN; pembalikan persis berlawanan, sekali saja |
| `cash_transfers` | Transfer antar akun | append-only; akun berbeda; pembalik menukar akun & nominal persis |
| `payments.cashAccountId` | Akun penerima pembayaran invoice (default menurut metode: Tunai → kas, lainnya → bank) | pembalikan harus ke akun asal; pembayaran baru hanya ke akun aktif |

**Bukti wajib:** uang keluar di atas Rp1.000.000 harus berbukti (`PROOF_REQUIRED_ABOVE` di `limits.ts`, dijaga juga oleh trigger DB; pembalikan & transfer dikecualikan).

**Aturan inti (diuji tuntas):** saldo akun = saldo awal + Σ mutasi bertanggal ≥ tanggal saldo awal; hanya entri **APPROVED** yang dihitung; pendapatan = penerimaan invoice neto pembalikan
(**diakui saat uang diterima**); beban = pengeluaran neto pembalikan; investasi & pendanaan tidak pernah masuk laba rugi; transfer tidak mengubah total kas; pembalikan bertanggal hari
pembalikan sehingga laporan periode lampau tidak berubah diam-diam; saldo negatif **tidak diblokir** (pencatatan bisa terlambat) tetapi ditandai peringatan. Batas wajar per entri Rp10 triliun
menjaga seluruh penjumlahan tetap eksak (< 2⁵³). Laba bersih sebelum pajak = kas neto aktivitas operasi bila semua penerimaan masuk saldo.
Perhitungan ada di fungsi murni `src/lib/accounting/statements.ts` (tanpa IO), data dimuat `finance-data.ts`, ditampilkan di `/expenses`, `/cash`, `/statements`.

## 10c. Modul keuangan — tahap 2 (buku besar berpasangan, basis kas)

Cakupan: **buku jurnal, jurnal manual, buku besar per akun, neraca saldo, neraca (Laporan Posisi Keuangan), laba rugi dari buku besar, penutupan buku**.
Prinsip desain: **jurnal kejadian kas tidak disimpan — diturunkan** dari tabel sumbernya setiap kali laporan dibuat (`src/lib/accounting/ledger.ts`, fungsi murni; dimuat oleh
`finance-ledger.ts`). Dengan begitu buku besar tidak mungkin berselisih dari modul kas dan tidak perlu backfill. Hanya **jurnal manual** yang disimpan.

| Kejadian | Jurnal turunan |
|---|---|
| Saldo awal akun kas/bank | Dr akun kas / **Cr 3-2100 Saldo Laba** (pada tanggal saldo awal) |
| Pembayaran invoice | Dr akun kas / Cr 4-1100 Pendapatan Jasa (pembalikan: kebalikannya). *Data lama* tanpa akun ("belum dialokasikan"; pembayaran baru wajib berakun): Dr **1-1450** (penampung) / Cr 4-1100. **Berakun** dan bertanggal **sebelum** saldo awal akunnya: dilewati buku (diperlakukan sebagai bagian saldo awal; belum tentu terbukti — perlu pemeriksaan). Tanpa akun: tidak dilewati (1-1450) |
| Entri kas manual berlaku | Uang keluar: Dr akun lawan / Cr akun kas · uang masuk: Dr akun kas / Cr akun lawan (hanya status `APPROVED`) |
| Transfer | Dr akun tujuan / Cr akun asal |
| Jurnal manual | Sebagaimana disimpan (`journal_entries` + `journal_lines`) |

| Tabel | Imutabilitas / pagar database |
|---|---|
| `journal_entries`, `journal_lines` | **append-only**; `debit`/`credit` ≥ 0 dan tepat satu sisi > 0; **trigger konstrain tertunda**: saat COMMIT setiap jurnal ≥ 2 baris dan Σ debit = Σ kredit; pembalikan harus **persis** kebalikan per akun, sekali saja; tanggal ≥ tanggal mulai pembukuan (saldo awal akun kas tertua); jurnal `OPENING` tepat pada tanggal itu dan hanya akun neraca; akun aktif |
| akun terlarang bagi jurnal manual | akun yang dipetakan ke kas/bank, **4-1100**, **1-1450**, **3-2200** (dijaga trigger DB) |
| pemetaan akun kas ↔ bagan akun | akun kas/bank hanya boleh dipetakan ke akun aset non-manual (bukan akun sistem selain 1-1100/1-1200) yang belum punya jurnal manual & belum jadi akun lawan entri kas; akun lawan entri kas tak boleh akun kas/bank; kode/jenis akun yang sudah dijurnal terkunci. Perubahan pemetaan memegang kunci advisory **eksklusif**, setiap sisipan jurnal/entri memegang kunci **bersama** (tak ada balapan) |
| `company_settings.booksLockedThrough` | **Kunci buku**: pembayaran, entri kas, transfer, jurnal, persetujuan pengeluaran, penerbitan invoice ber-PPN, dan saldo awal akun bertanggal ≤ tanggal kunci ditolak (service + trigger). Koreksi = pembalikan bertanggal hari ini. Nilainya **tidak diatur bebas**: dipelihara trigger dari periode yang ditutup lewat halaman Tutup Buku (§10f) |

**Identitas yang diuji:** neraca saldo selalu seimbang; Aset = Liabilitas + Ekuitas; saldo buku besar 1-1100/1-1200 = saldo akun kas di modul kas; laba rugi buku besar = laba rugi tahap 1 ± jurnal manual
(penyusutan, pajak). Neraca **menghitung** laba ditahan (laba tahun-tahun sebelumnya) dan laba tahun berjalan dari akun laba rugi — tidak ada jurnal penutup yang disimpan, sehingga tidak ada langkah
"tutup tahun" yang bisa terlupa atau salah. Akun 3-2200 karenanya dicadangkan. Pajak diotomasi sebagian di §10d (PPN keluaran, PPh dipotong pelanggan, estimasi PPh badan) tanpa tarif yang diasumsikan.

**Pengujian tahap 2 (4 putaran + penutupan buku):** A — skenario perusahaan hitung-tangan lewat service (`ledger-round1-recording`); B — adversarial: SQL langsung ke tabel jurnal, pemetaan akun, input aneh,
balapan (`ledger-round2-adversarial`); C — fuzz berbasis model dengan **tiga pembanding independen** (buku bayangan di tes, oracle SQL murni, mesin aplikasi) pada banyak tanggal + `db:reconcile`
bersih/rusak-terdeteksi (`ledger-round3-fuzz`); D — kesalahan pencatatan lazim (salah kategori, pembayaran ganda/salah akun, jurnal salah nominal, kas minus, invoice dibatalkan, bagan akun belum siap, dst.)
(`ledger-round4-mistakes`); E — penutupan buku (`ledger-round5-period-lock`). Uji mutasi (merusak mesin/trigger dengan sengaja) memastikan tes benar-benar gagal bila ada yang rusak.

## 10d. Pajak (PPN keluaran, PPh dipotong pelanggan, estimasi PPh badan)

**Tidak ada tarif atau aturan pajak yang diasumsikan sistem.** PPN mengikuti pajak yang sudah tercetak pada invoice; PPh yang dipotong pelanggan diinput dari bukti potong; rezim, tarif,
koreksi fiskal, kompensasi rugi, dan fasilitas PPh badan adalah masukan Administrator/Finance Manager. Semua keluaran = **estimasi manajemen**, bukan SPT (penafian ada di setiap laporan pajak).

| Hal | Rancangan |
|---|---|
| Kolom `payments` | `amount` tetap **uang yang benar-benar masuk**; `withholdingAmount` (PPh dipotong pelanggan; ikut melunasi invoice tetapi bukan uang), `withholdingRef` (no. bukti potong), `vatAmount` (bagian PPN, **dibekukan** saat dicatat). `payments_entry_shape` (CHECK), pembalikan = cermin persis (uang, PPh, PPN) dijaga trigger |
| PPN per pembayaran | `vatForPayment` (`src/lib/accounting/tax.ts`): kumulatif proporsional terhadap pajak invoice, Σ PPN semua pembayaran = PPN invoice tepat (selisih pembulatan jatuh pada pembayaran yang melunasi); DP ikut dipecah |
| Jurnal turunan pembayaran | Dr kas (uang) + Dr **1-1400** Uang Muka Pajak (PPh dipotong) / Cr **2-1210** Utang PPN + Cr **4-1100** Pendapatan (= uang + PPh − PPN). Pendapatan = nilai sebelum PPN |
| Batas PPh dipotong | uang + PPh ≤ sisa tagihan; PPh ≤ nilai invoice sebelum PPN (`total − pajak`) |
| Setoran pajak | **kas keluar** (`cash:record`) dengan akun lawan 2-1210 / 2-1230 (arus kas operasi, **bukan beban**) |
| Profil pajak | `company_settings`: `isPkp`, `corporateTaxRegime` (`NONE`/`GENERAL`/`FINAL`), tarif dalam basis poin (CHECK konsisten) — hanya Administrator (`finance:manage`); masukan tahunan (`tax_year_inputs`) dan jurnal estimasi memakai `journal:record` (Finance Manager/Admin) |
| Estimasi PPh badan | `GENERAL`: PKP = max(laba sebelum pajak + koreksi fiskal − kompensasi rugi, 0); `FINAL`: bruto di luar PPN × tarif. Jurnal penyesuaian disarankan (Dr 7-1100 / Cr 2-1230) dihitung ulang di server dan dibukukan **atomik** di bawah kunci advisory (tak mungkin ganda) |
| Laporan | `/taxes`: ringkasan, rekap PPN (menurut **invoice** vs menurut **penerimaan kas** vs setoran, dan PPN atas invoice yang belum dilunasi), register PPh dipotong (+ pelengkapan no. bukti potong), estimasi PPh badan, setoran; semuanya CSV/Excel/PDF |

**Catatan basis kas:** PPN dibukukan saat uang diterima, sedangkan kewajiban PPN menurut faktur pajak bisa timbul lebih awal. Karena itu rekap PPN selalu menampilkan dua sisi dan nilai "PPN atas invoice belum lunas".
Kewajiban pelaporan tetap pada konsultan pajak. Pengujian: `tax-round1..3` + unit `tax.test.ts` (hitung-tangan, adversarial/SQL, fuzz dengan oracle independen, uji mutasi).

## 10e. Rekonsiliasi bank

Rekening koran (impor CSV; format angka/tanggal Indonesia **dan** Inggris terdeteksi, pemetaan kolom otomatis dapat dipratinjau) dicocokkan dengan transaksi buku akun bank yang sama.

* **Selisih** = saldo akhir bank + Σ transaksi buku beredar (belum cocok, ≤ akhir periode) − saldo buku pada akhir periode. **Harus 0 untuk difinalisasi**; mutasi harus sama dengan selisih saldo awal/akhir; saldo awal harus menyambung dengan periode final sebelumnya.
* Pencocokan satu baris ↔ banyak transaksi (setoran gabungan), jumlah harus persis; satu transaksi hanya sekali per akun (indeks unik di DB). `autoMatch` hanya mengambil yang **tak ambigu** (jumlah sama, tanggal ≤ jendela, satu kandidat).
* Baris yang tak ada di buku (biaya admin, bunga) dicatat langsung dari mutasi (membuat entri kas + mencocokkannya; kategori sesuai arah).
* `DRAFT → FINALIZED`; yang final **tidak dapat diubah**; hanya yang terakhir pada akun itu dapat dibuka kembali (alasan wajib, audit). Hak: `bank:reconcile` (impor, cocokkan, hapus draft — Finance Manager/Admin/Staf Administrasi Keuangan) dan `bank:finalize` (finalisasi & buka kembali — hanya Finance Manager/Admin).
* Laporan rekonsiliasi (ringkasan, transaksi beredar, mutasi + status cocok) dapat diunduh CSV/Excel/PDF. Pengujian: `bank-round1..3` (fuzz dengan "bank" sebagai kebenaran independen) + unit `bank-recon.test.ts`; `db:reconcile` memeriksa mutasi, pencocokan, dan saldo menyambung.

## 10f. Tutup buku bulanan

Penutupan **per bulan, berurutan**, menggantikan kunci tanggal bebas (§10c). Tabel `accounting_periods` + trigger:

| Aturan | Penegakan |
|---|---|
| Hanya status `CLOSED` yang dapat disisipkan; berurutan dari **bulan mulai pembukuan** (saldo awal akun tertua); bulan sudah berakhir (hari terakhirnya sudah lewat); bulan sebelumnya sudah ditutup | trigger `accounting_periods_guard` + service |
| Buka kembali hanya **periode terakhir yang ditutup** (alasan ≥ 5 karakter, audit); foto/hash/waktu tutup tidak dapat diubah; tidak dapat dihapus | trigger + CHECK |
| `booksLockedThrough` = akhir bulan periode CLOSED terakhir | trigger `accounting_periods_sync_lock` (satu sumber kebenaran; `listPeriods.lockConsistent` + `db:reconcile` menandai bila diubah di luar prosedur) |
| Penutupan menunggu transaksi yang sedang mencatat dan menolak yang datang sesudahnya | kunci advisory `books_lock`: **eksklusif** saat tutup/buka, **bersama** pada setiap trigger pencatatan |

**Daftar periksa** (`periods.ts`): **WAJIB** — bulan sudah berakhir; bulan sebelumnya ditutup; **foto semua periode tertutup sebelumnya masih cocok** (hash neraca saldo dihitung ulang); neraca saldo & neraca seimbang;
saldo buku besar kas/bank = modul kas; tidak ada pengeluaran menunggu persetujuan bertanggal ≤ akhir bulan. **PERINGATAN** (harus diakui satu per satu + catatan wajib; tersimpan di periode): penerimaan belum dialokasikan (1-1450),
saldo kas negatif, rekonsiliasi bank belum final sampai akhir bulan (hanya rekening bank yang punya mutasi bulan itu), bukti potong belum lengkap, draft/diajukan bertanggal ≤ akhir bulan, estimasi PPh badan belum dibukukan (Desember/rezim final).
Penutupan menyimpan **foto** (neraca saldo, total aset/liabilitas/ekuitas, pendapatan & laba bulan itu) + **sha256**; `listPeriods` dan `db:reconcile` (SQL murni, total aset) mendeteksi perubahan diam-diam pada angka periode tertutup.
Halaman `/closing`; API `/api/finance/periods{,/checklist,/close,/reopen}`; hak `books:lock`. Pengujian: `period-round1..3` (hitung-tangan; SQL/balapan/tamper; fuzz dengan model bayangan + oracle SQL + pembekuan neraca saldo), E2E, 16 mutan.

## 10g. Laporan keuangan: pembanding, PDF, kecocokan kas

* **Lima laporan** (`/statements`): laba rugi, neraca, arus kas, neraca saldo, buku besar per akun — semuanya dari buku besar yang sama dengan jurnal; tersedia JSON/CSV/Excel/**PDF** (`/api/finance/statements/:type?format=`), tercatat di audit.
* **Pembanding** (`compare=previous|year`) untuk laba rugi, neraca, arus kas: kolom *periode ini / pembanding / selisih / %*. Rentang bulan penuh dibandingkan dengan **bulan kalender** sebelumnya (bukan N hari mundur); neraca membandingkan dua tanggal posisi.
  Logika murni di `src/lib/accounting/compare.ts` (unit + fuzz: kolom pembanding selalu identik dengan laporan biasa pada rentang masing-masing; total tetap = jumlah baris).
* **Kecocokan kas:** saldo kas & bank akhir menurut arus kas harus = saldo akun kas/bank di buku besar (neraca); ditampilkan sebagai baris "Pemeriksaan silang kas" di laporan, ekspor, dan layar.
* **PDF** (`ReportPdf.tsx`): satu templat untuk semua laporan dari `ReportTable` yang sama dengan CSV/Excel (angka identik); potret ≤ 4 kolom, lanskap bila lebih lebar; judul kolom, penafian, dan nomor halaman berulang di setiap halaman; simbol di luar WinAnsi diganti/dibuang (`pdfSafe`).
  PDF juga tersedia untuk laporan pajak dan laporan rekonsiliasi bank.
* Penafian laporan: basis kas, struktur SAK EMKM tetapi **bukan** laporan keuangan resmi lengkap (belum ada Catatan atas Laporan Keuangan) dan bukan SPT.
  Sejak keputusan #69 laporan **resmi** = buku akrual (§10m); laporan kas = *Laporan Manajemen — Basis Kas (internal)*: penanda itu tampil di layar dan ekspor bila basis dipilih (`basis=cash`), sedangkan respons tanpa `basis` tetap persis seperti sebelumnya (kompatibilitas API, WP-04).

## 10g-2. Riwayat pembayaran invoice vs uang yang dihitung sebagai kas

Tabel `payments` adalah **riwayat** (pembayaran, DP, pembalikan, refund). Menjumlahkannya menurut tanggal menghasilkan *neto riwayat* — **bukan** angka buku kas, karena buku memakai aturan tambahan: pembayaran bertanggal **sebelum saldo awal** akunnya dilewati (bagian saldo awal), pembayaran **belum berakun** belum di saldo rekening mana pun, dan pembalikan **salah catat** atas pembayaran pra-pembukuan dilewati bersama aslinya (`lib/accounting/reversal.ts`). Pada rentang 9–12 Nov (invoice 01151) neto riwayat = Rp0 sementara buku menghitung +Rp19.500.000.

* **Satu definisi** (`src/lib/accounting/payment-cash.ts`, murni): `classifyPaymentForBook` → `COUNTED | BEFORE_OPENING | NO_ACCOUNT | SKIPPED_REVERSAL`; `summarizePaymentCash` → `history`, `counted`, `notCounted{…}`, `difference`. Identitas yang diuji: **riwayat = dihitung + Σ tidak dihitung**. `buildCashFlow` (Arus Kas) memakai fungsi yang sama, sehingga *Penerimaan dari invoice* ≡ *dihitung sebagai kas* pada rentang yang sama (diuji acak).
* **Pemuat** `services/payment-cash.ts` (`loadInvoicePaymentCash`): pembayaran invoice pada rentang tanggal pembayaran + filter (pelanggan, nomor) diklasifikasikan memakai `loadExcludedReversalIds` — sumber tunggal "pembalikan yang dilewati buku". Dipakai Rekap Pembayaran, Rekap Bulanan, dan Dashboard.
* **Tampilan:** Rekap Pembayaran — kolom *Di Buku Kas* per baris, total berlabel *Neto riwayat pembayaran invoice* (label "penerimaan kas" dihapus), dan blok `summary` (riwayat, dihitung sebagai kas, tidak dihitung per sebab). Rekap Bulanan — kolom *Pembayaran Invoice (Riwayat)* dan *Dihitung sebagai Kas (Buku)*. `ReportTable.summary` ikut di layar, CSV, Excel, dan PDF. Dashboard — `receivedAmount` tetap **riwayat** (nama field dipertahankan) + `paymentCash{countedAmount, difference, notCounted{beforeOpening,noAccount,skippedReversal}}` + `trend[].cashCounted`; tile menampilkan baris "dihitung sebagai kas" dan, bila berbeda, tautan kuning **"Lihat selisih →"** (aturan murni `lib/dashboard-payment-lines.ts`; penjelasan lengkap selisih + sebab hanya sebagai tooltip/teks pembaca layar, rincian per transaksi di Rekap Pembayaran; hitungan tidak berubah).
* **Ruang lingkup perbandingan (eksplisit):** hanya **pembayaran invoice**. Bandingkan dengan *Penerimaan dari invoice* pada Arus Kas — **bukan** dengan saldo/mutasi seluruh buku kas (yang juga memuat penerimaan lain, pengeluaran, dan transfer; diuji dengan penerimaan lain dan pengeluaran pada rekening yang sama).

## 10h. Antarmuka: tema, kerangka aplikasi, pencarian, notifikasi, dashboard

* **Tema** (`src/app/globals.css`, `src/lib/theme.ts`, `src/components/theme-toggle.tsx`): seluruh warna adalah token Tailwind 4 (`@theme`) — `canvas`, `surface`, `field`, `ink`, `muted`, `line`, `brand-*`, `header`, `sidebar-*`, `series-a/b`. Tema gelap menimpa token yang sama di bawah `[data-theme="dark"]`, termasuk skala bawaan `stone/emerald/amber/sky/violet` yang dipakai lencana, sehingga komponen **tidak** memakai varian `dark:` satu per satu (varian `dark:` tetap tersedia dan mengikuti atribut yang sama). Skrip kecil di `<head>` (`THEME_INIT_SCRIPT`) memasang `data-theme` **sebelum cat pertama** (localStorage `fms-theme`, jatuh ke `prefers-color-scheme`; aman bila storage diblokir) → tanpa kedip. Aturan: jangan menulis warna heksadesimal/`bg-white`/`bg-black` di komponen — pakai token (`bg-surface`, `bg-hover`, …). PDF & ekspor tidak memakai tema.
* **Kerangka** (`src/components/app-shell.tsx`): bilah atas (merek dari nama perusahaan, pencarian, lonceng, tema, menu pengguna) + sidebar (daftar menu dari `NAV_ITEMS` menurut izin; laci di ponsel). Data lonceng diambil di `(app)/layout.tsx` oleh `getNotifications(actor)` — hitungan ringan per izin, tanpa tabel notifikasi.
* **Pencarian** (`services/search.ts`, `GET /api/search`, halaman `/search`): menyusun `listInvoices/listCustomers/listPayments/listEntries` → izin & visibilitas identik dengan halaman asal; bagian tanpa izin bernilai `null` (UI tidak menyiratkan "tidak ada hasil"). Batas: ≥ 2 dan ≤ 80 karakter, 6 hasil per bagian.
* **Dashboard** (`services/dashboard.ts`, `(app)/dashboard/page.tsx`): `statuses[]` = tujuh status saling lepas (`lib/invoice-status.ts`, `derivedStatus`) dengan agregat terpisah per status, sehingga jumlah baris = seluruh invoice pada filter. Filter periode & pelanggan adalah komponen klien (`dashboard-filters.tsx`) yang hanya mengubah URL; seluruh angka tetap dihitung di server. Grafik tren (`trend-chart.tsx`) = SVG tanpa pustaka (garis + area, skala "bulat" 1/2/5 × 10^k, label "Jt/Rb/M", tooltip, fokus keyboard, tombol tabel untuk aksesibilitas) memakai token `series-a/b`.

## 10i. Integrasi mesin-ke-mesin

* **Jalur terpisah dari pengguna manusia:** `/api/integration/v1/*` memakai `machineRoute` (`src/server/integration/machine-route.ts`) — tanpa cookie/CSRF, otentikasi = tanda tangan HMAC per permintaan; jalur browser (`route()`) tidak menerima tanda tangan mesin dan sebaliknya (diuji E2E).
* **Pustaka murni** `src/lib/integration/signing.ts` (kanonikalisasi, tanda tangan, pola header) dipakai server, klien contoh, dan tes → satu definisi; vektor emas diverifikasi silang PHP/`openssl`/Node.
* **Data:** `api_clients` (kredensial; trigger: tak dihapus, tak diaktifkan kembali, id tetap, versi rahasia hanya maju), `api_nonces` (anti-replay, PK `(klien, nonce)`), `api_idempotency` (kunci + hash permintaan + respons tersimpan). Rahasia **diturunkan** (`secrets.ts`) dari `INTEGRATION_MASTER_KEY`, tidak disimpan.
* **Urutan pemeriksaan** dan kode galat: `docs/INTEGRATION.md` §2–3. Handler bisnis berikutnya (reimbursement) cukup memakai `machineRoute({ scope }, …)` + `writeMachineAudit`. Handler pertama yang sudah berjalan: pembayaran peserta dari web utama (di bawah).
* **Pembayaran peserta dari web utama → invoice otomatis (fase 1; kontrak `docs/INTEGRASI-WEB-UTAMA.md`).** `POST /api/integration/v1/participant-payments` memanggil `receiveParticipantPayment` (`services/participant-payments.ts`): parse badan → `processParticipantPayment` → pada penolakan bisnis menulis audit mesin dan kotak masuk pengecualian **di luar** transaksi yang sudah di-rollback, lalu melempar ulang galat aslinya. `processParticipantPayment` (satu transaksi; juga dipakai "Proses ulang" Finance dengan `via: "reprocess"`) mengurutkan pra-cek ([v1.2, #113] status kartu `capture` harus `fraudStatus = accept` → harga → jenis → dedupe kunci alami → akun penerima & go-live → waktu → penomoran → buku terbuka → saldo awal akun → kecocokan pesanan → nominal → untuk invoice baru: [v1.2, #110] profil pajak non-PKP (`TAX_PROFILE_MISMATCH` bila `company_settings.isPkp`; sebelum jenis/nominal, tanpa efek samping) → nomor berikutnya belum dipakai, `peekNextInvoiceNumber`), lalu memakai varian dalam-transaksi `createDraftTx` / `issueInvoiceTx` (`services/invoices.ts`, dipecah dari `createDraft`/`issueInvoice`) dan menulis baris pembayaran biasa (`applyLedger`, bukan `recordPayment`; tanpa DP-saat-terbit, tanpa bukti file). Semua penolakan berupa `AppError` ber-`reason` stabil karena `machineRoute` tidak menerjemahkan galat Prisma/trigger (jadi 500 yang diulang pengirim): kondisi di-pra-cek, `P2002` dibedakan menurut model/kolom yang bentrok: kunci alami (atau kode produk) dibaca ulang di luar transaksi (200 / `EXTERNAL_ID_REUSED` / `CONCURRENT_DUPLICATE`); `invoices.number` menjadi penolakan bisnis `INVOICE_NUMBER_COLLISION` (masuk kotak pengecualian); kunci unik lain di luar dugaan tidak disamarkan dan tetap galat tak terduga.
* **Keterikatan kredensial & pengamanan lain (R7-C5, R7-C7; temuan audit P7-3, P7-6).** Pesanan web terikat ke kredensial pembuatnya TANPA kolom baru: `invoices.createdById` (dibekukan `trg_invoices_guard` pada invoice terbit) = `api_clients.systemUserId` (unik, tidak pernah diganti); `getParticipantPaymentStatus/Pdf` menyaring dengan `ownedBy(clientId)` dan menjawab `404 INVOICE_NOT_FOUND` yang tak terbedakan dari pesanan yang belum ada, sedangkan `processInTx` menolak `externalId`/`orderId` milik kredensial lain dengan `EXTERNAL_ID_REUSED`/`REGISTRATION_MISMATCH` (alasan katalog yang sudah ada). `reprocessIntegrationException` memeriksa ulang scope `participant-payments:write` (`CLIENT_SCOPE_MISSING`, pagar endpoint di luar katalog; pagar kedua di `processInTx` untuk `via = "reprocess"`). Awalan kode produk `WEB-` dicadangkan (`lib/integration/web-product.ts`, `products.ts: assertCodeNotReserved`; penanda sistem = pola `WEB-<angka>`, `ProductDto.systemManaged`). Jadwal seperti dikirim web disimpan pada `payments.externalMeta.schedule` dan dibandingkan oleh `assertRegistrationMatches` pada event berikutnya dan kiriman ulang `externalId` (`REGISTRATION_MISMATCH`). Tes: `participant-payments-ownership.test.ts`, `participant-payments-registration.test.ts`, `web-product-reserved.test.ts`, bagian R7-C7(a) di `integration-exceptions.test.ts`; mutan `R7-C5-*`, `R7-C7a/b/c-*` di `scripts/mutation/mutants.json`.
* **Pencocokan settlement Midtrans (R7-C2 bagian 1; keputusan CEO #113, #107(1), #117; kontrak §8.11, §14c).** Pembayaran web "belum dicocokkan" sampai muncul di laporan settlement Midtrans (CSV dari dashboard). Tiga **tabel integrasi baru** (migrasi `20261224000200_integration_settlement_matching`; tanpa kolom/trigger baru pada tabel lama; buku tidak berubah): `integration_settlement_matches` (satu baris per pembayaran web, dibuat di transaksi yang sama dengan pembayarannya lewat `createSettlementMatchTx` di `recordWebPayment`; status `BELUM_DICOCOKKAN`/`COCOK`/`SELISIH` dijaga CHECK `…_status_shape`), `integration_settlement_batches` (satu baris per impor; `fileSha256` unik → idempoten) dan `integration_settlement_rows` (baris laporan + hasilnya; **append-only** lewat trigger pada tabel baru). Lapisan: **parser murni** `lib/integration/settlement-csv.ts` (alias judul, angka ID/EN, tanggal, BOM, pemisah, batas, pembersihan teks + `neutralizeFormula`), **aturan keputusan murni** `lib/integration/settlement-match.ts` (`judgeRow`/`decidePayment`: nominal bruto tanpa toleransi, status/fraud/id transaksi, alasan terstruktur; **`decidePaymentWithHistory` (R7-E1, P7R-1): keputusan dari SEMUA baris tersimpan + berkas baru, `REFUND_CHARGEBACK` dan `FRAUD_BUKAN_ACCEPT` LENGKET — hanya baris bertanggal strictly lebih akhir dan semuanya sah yang menggantikan; tanggal sama/kosong gagal-aman; **R7-F1 (T2-1): baris hanya menggantikan baris lengket bila PERAN KOLOM TANGGAL sama dan dikenal (settlement vs transaksi vs tak dikenal; peran diturunkan dari judul kolom di `mapping.date` batch, tanpa kolom baru) dan tanggal berzona dinormalkan ke WIB (tanpa zona = WIB)**, lihat kontrak §8.11 butir 3a**; **R7-F2 (T2-2): penggantian hanya membatalkan baris LENGKET — baris bermasalah berkas baru dengan alasan biasa tetap menentukan (hasil = keputusan berkas baru sendiri bila SELISIH), sehingga refund yang tergantikan tidak menyembunyikan pending/nominal beda di berkas yang sama**; **R7-F5 (T2-5, #134a): urutan penilaian satu baris = refund/chargeback → fraud bukan accept → ID transaksi berbeda → status lain → nominal, sehingga kabar refund ber-ID transaksi lain tetap `REFUND_CHARGEBACK` lengket (baris selain itu ber-ID lain tetap `TRANSAKSI_BERBEDA`, non-lengket)**; **R7-E5 (P7R-3): sel status kosong pada berkas yang punya kolom status = SELISIH `STATUS_TIDAK_DIKENAL`, penanda `SettlementCsvRow.statusColumn`**), **layanan** `services/integration-settlement.ts` (`planSettlementImport` baca-saja (memuat riwayat baris lewat `loadSettlementHistory`), `importSettlementCsv` satu transaksi di bawah kunci penasihat `integration-settlement-import`, `previewSettlementImport` = transaksi yang selalu di-rollback, `backfillSettlementMatches`, daftar/rincian). Pembalikan COCOK↔SELISIH diaudit (`integration.settlement.status-changed`). Izin `integration:settlement` (Administrator dan Finance Manager). `payment-checks.ts` memakai `loadSettlementStates`: pembayaran web terbukti (`EXTERNAL`) hanya bila COCOK; menunggu = peringatan (`EXTERNAL_PENDING`), SELISIH = temuan (`EXTERNAL_MISMATCH`); jalur tutup buku **tidak** memakai mesin itu. Skrip: `npm run db:settlement-backfill` (tanpa `--apply` hanya melaporkan). Tes: `settlement-csv.test.ts`, `settlement-match.test.ts`, `integration-settlement.test.ts`, `integration-settlement-sticky.test.ts` (R7-E1), `integration-settlement-status-empty.test.ts` (R7-E5), `integration-settlement-payment-checks.test.ts`, mutan `R7-C2-*`, `R7-E1-*`, dan `R7-E5-*` di `scripts/mutation/mutants.json`. **Format CSV nyata belum diuji (asumsi; UAT berkas nyata wajib sebelum go-live).** ~~Layar impor, laporan harian, dan lonceng = R7-C2 bagian 2.~~
* **Pencocokan settlement Midtrans — layar, lonceng, dan ringkasan harian (R7-C2 bagian 2 dan R7-C8; keputusan #113, #107, #117; kontrak §8.12).** Tanpa tabel/kolom baru. **Halaman** `(app)/integration-settlement/page.tsx` (server component; izin `integration:settlement`; menu **Pencocokan settlement** di `NAV_ITEMS`): empat kartu ringkasan, tab Belum dicocokkan / Selisih / Cocok / Riwayat impor (parameter URL `tab`, `stale`, `q`, `page`; status tab tidak sah kembali ke bawaan), tabel dengan umur dalam hari kalender WIB, detail selisih (alasan, nominal kedua sisi, tindak lanjut dari `SETTLEMENT_REASONS`); `imports/[id]/page.tsx` = rincian satu impor (baris + filter hasil). **Komponen klien** `components/integration-settlement.tsx`: dialog impor (berkas/tempel → `POST /api/integration/settlement/preview` → konfirmasi, wajib centang bila ada pembalikan keputusan → `POST …/imports` → hasil), dan `SettlementRowsTable`; label/nada status & hasil di `lib/integration/settlement-labels.ts` (murni, dipakai server dan klien). **Lonceng:** `getNotifications` menambah `settlement-unmatched` dan `settlement-mismatch` bagi pemegang `integration:settlement` dari SATU hitungan `countSettlementAttention` (`services/integration-settlement.ts`: BELUM_DICOCOKKAN dengan umur > `STALE_UNMATCHED_DAYS` = 2 hari kalender WIB; SELISIH — **hanya yang BELUM ditinjau sejak R7-E8**, lihat butir berikut); butir 0 tidak tampil. **Notifikasi desktop harian:** kategori `integration.settlement` (`lib/notification-catalog.ts`, izin `integration:settlement`) + `enqueueSettlementDigest` (`services/push.ts`; hari kerja setelah `PUSH_DIGEST_HOUR`; kunci `settlement-digest:<tanggal WIB>`; tidak mengirim saat bersih) dipicu dari `push-dispatcher.ts` bersama ringkasan jatuh tempo (masing-masing terisolasi bila salah satu gagal); penerima lewat `queueNotification` = izin + bukan `isSystem` + tidak dimatikan pengguna. Tes: `integration-settlement-notify.test.ts`, `integration-settlement-page.test.ts`, E2E `integration-settlement.spec.ts`, mutan `R7-C2b-*`.
* **Catatan tinjauan settlement (R7-E8; keputusan CEO #121 = usulan W-5 opsi C; kontrak §8.12 butir 3a).** Finance Manager / Administrator (izin `integration:settlement`, tanpa izin baru) memberi catatan pada pembayaran web yang SELISIH atau BELUM_DICOCOKKAN (alasan ≥ 5 karakter, pelaku manusia, waktu). **Satu tabel integrasi baru** `integration_settlement_reviews` (migrasi `20261224000300_integration_settlement_reviews`; **tidak ada kolom, indeks, atau trigger baru pada tabel lama** — kunci asing dari tabel baru ke `payments`, `users`, dan `integration_settlement_batches` RESTRICT): **append-only** (trigger menolak UPDATE/DELETE), `seq` naik per pembayaran (unik `(paymentId, seq)`, tanpa lompatan), `status` `REVIEWED`, `reason` (CHECK ≥ 5 dan ≤ 400), `reasonAtReview` (BELUM_DICOCOKKAN atau kode alasan selisih; CHECK katalog) dan `batchIdAtReview` (berkas penetap keadaan SELISIH; CHECK bentuk). Trigger penyisipan membaca LANGSUNG baris pencocokan (`FOR SHARE`): bukan COCOK, keadaan yang ditinjau = keadaan sekarang, seq berurutan, peninjau bukan `isSystem`. **Aturan efektif murni** `lib/integration/settlement-review.ts` (`isSettlementReviewed`, `settlementNeedsReview`, `settlementNeedsAttention`, `settlementReviewKey`): "sudah ditinjau" = catatan TERBARU ada, `reasonAtReview` = keadaan pencocokan sekarang, dan `batchIdAtReview` = berkas penetap sekarang — **dibuka kembali = dihitung**, tidak pernah di-UPDATE (alasan selisih berubah, BELUM→SELISIH, atau COCOK lalu SELISIH lagi lewat berkas lain); mengimpor ulang laporan lama bukan cara membersihkan lonceng. **SELISIH → SELISIH beralasan sama tidak otomatis "tidak berubah" (R7-F3, temuan audit tahap 2 T2-3):** perencana impor (`planSettlementImport`) memakai `isSameSelisihState` (`lib/integration/settlement-match.ts`, fungsi murni) — kode alasan, nominal laporan (`reportAmount`), dan isi baris dasar (rincian alasan tanpa letak baris/nama berkas/tanggal, penjelasan lengket, dan jumlah baris bermasalah lain; `evidenceCore`) harus sama; bila ada yang berbeda baris pencocokan DITULIS ULANG (batch baru, `UPDATED_SELISIH`, audit `integration.settlement.mismatch`) sehingga catatan lama gugur lewat `batchIdAtReview` ≠ `batchId` — tanpa kolom atau migrasi baru; impor ulang bukti yang sama tidak menyentuh apa pun. **ID transaksi pada rincian lengket (R7-G2, saran T3-2):** pada alasan lengket (`REFUND_CHARGEBACK`, `FRAUD_BUKAN_ACCEPT`) `judgeRow` menulis `, ID transaksi "…"` di akhir rincian (ID dan teks fraud status lewat `evidenceText`: tanda pisah panjang di-escape supaya tidak membentuk penanda `" — LENGKET: "`), sehingga `evidenceCore` memuat ID: refund transaksi lain (status dan nominal sama) bukan keadaan sama, bukti identik tetap sama; nama berkas pada penanda letak dipersingkat bila rincian melampaui `SETTLEMENT_REASON_DETAIL_MAX` (inti dan ID tidak pernah dipotong); `reasonDetail` tidak keluar lewat API mesin (kabel v1.2 tetap). **Layanan** `services/integration-settlement-review.ts` (`reviewSettlementMatch`: transaksi, baris pencocokan `FOR UPDATE`, tolak COCOK/non-web/keadaan berubah, idempoten untuk alasan identik, audit `integration.settlement.review`; `loadLatestReviewMarks`, `loadReviewHistories`); route `POST /api/integration/settlement/matches/[paymentId]/review` (tidak ada ubah/hapus). **Satu hitungan** `loadSettlementAttention` / `countSettlementAttention` (`services/integration-settlement.ts`, opsi `paidThrough` WIB disiapkan untuk butir tutup buku R7-E3) dipakai lonceng, ringkasan harian, dan kartu halaman; DTO daftar memuat `reviewKey/reviewable/reviewed/review/reviews`; `payment-checks` menampilkan catatan tanpa mengubah angka. **UI**: `SettlementReviewButton` (dialog alasan) di `components/integration-settlement.tsx`, badge "Ditinjau oleh X pada tanggal (alasan)", riwayat append-only, filter Tinjauan; tab status tetap menampilkan semuanya. Tes: `settlement-review.test.ts`, `integration-settlement-reviews.test.ts`, `integration-settlement-review-page.test.ts`, `role-matrix.test.ts`, E2E `integration-settlement.spec.ts` (+ `contrast.ts`), mutan `R7-E8-*` (24: 22 pada R7-E8 + 2 dari tinjauan adversarial tahap 2; koreksi tahap 3 — dihitung dari `scripts/mutation/mutants.json`).
* **Retensi data pribadi integrasi (R7-E7; keputusan CEO #120 = usulan W-4 opsi A; kontrak §8.13).** Pekerja terjadwal **harian** `db:integration-retention` (`scripts/integration-retention.ts` → `runIntegrationRetention` di `src/server/services/integration-retention.ts`; cron 02:30, `docs/DEPLOYMENT.md` bagian 5b; **wajib sebelum go-live**). (a) `integration_events.requestBody`: baris RESOLVED/DISMISSED dengan `resolvedAt` > 90 hari (ketat) → `registration.participant.{name,email,phone,institution}` = `[dikaburkan]` (bukan email sah, jadi badan itu tak lolos `participantPaymentSchema` dan tak pernah dapat dikirim ulang), bagian non-pribadi utuh, penanda `_retensi` di akar badan membuat run berikutnya melewatinya (**idempoten**); baris OPEN tak pernah disentuh; penolakan baru atas ID yang sama membuka kembali baris dan menimpa badannya dengan badan utuh yang baru. (b) `api_idempotency.responseBody` baris `DONE` > 7 hari (`createdAt`, ketat) → `NULL`; **baris, `requestHash`, `state`, `responseStatus` tidak berubah** (kunci yang sama dengan isi berbeda tetap `422`). `machine-route.ts`: `DONE` + `NULL` pada isi yang sama = kunci **kedaluwarsa** (diambil alih atomik, dijalankan lagi; dedupe `externalId` menjaga tak ada pembayaran ganda; jawaban `200` tanpa `Idempotent-Replay`; R7-F8/T2-10: nilai JSON `null` diperlakukan sama dengan SQL NULL lewat `Prisma.AnyNull`, bukan 409 selamanya) — tak pernah memutar `null`, tak ada kode/bidang baru di kabel. Per batch 500 baris, satu pernyataan SQL = satu transaksi singkat (`FOR UPDATE SKIP LOCKED`, syarat diulang di UPDATE sehingga pembukaan kembali serentak aman); batas dihitung di aplikasi dari `now` (bukan `now()` basis data), jadi dapat diuji dengan tangan. Satu baris `audit_logs` `integration.retention.run` per run (pelaku `cli:integration-retention`, tanpa pengguna manusia; jumlah dan batas waktu; kegagalan dicatat dengan `error` lalu skrip keluar ≠ 0) = bukti berjalan; `-- --status` (kode 0 OK / 3 belum pernah, gagal, atau > 36 jam) untuk pemantauan; `-- --dry-run` hanya melaporkan. **Tidak ada migrasi dan tidak ada kolom, indeks, atau trigger baru; tabel buku/jurnal/pembayaran/invoice/pelanggan tak tersentuh** (diuji dengan sidik md5 dan neraca saldo). Di luar cakupan #120: `audit_logs`, `resolutionNote`, data buku, dan backup. Tes `integration-retention.test.ts` (hitung tangan, SQL langsung, replay kunci kedaluwarsa pada pembayaran nyata, skrip sebagai proses nyata) dan 30 mutan `R7-E7-*`.
* **Serialisasi:** kunci penasihat `wp-order:<orderId>` (semua event satu pesanan), `web-customer:<email>`, `web-product:<id program>`, kunci (akun, nominal) bersama semua pintu uang masuk, dan kunci per kredensial hanya saat pengguna sistem dibuat (`systemUserForActingTx` memakai jalur tanpa kunci bila baris sudah sinkron agar tidak menyerialkan seluruh pemrosesan satu kredensial).
* **Data:** kolom asal eksternal `externalSource`+`externalRef` (pasangan, unik, CHECK) pada `customers`/`invoices`/`payments` + `payments.externalMeta`; trigger kecil `trg_external_origin_immutable` (invoice & pelanggan); keunikan pelanggan nama+kota menjadi indeks parsial `customers_identity_manual_key` (hanya `externalSource IS NULL`) — pengecualian aturan main RENCANA-AKRUAL §2 untuk kolom, trigger, indeks, dan 14 test lama ini **disahkan CEO: keputusan #119** (usulan W-3, opsi A; syarat: bukti kesetaraan dan test emas kas tetap lulus; perubahan tabel/test lama berikutnya wajib usulan baru); `users.isSystem` + `api_clients.systemUserId/receivingCashAccountId/goLiveDate/invoiceTermDays` (**[R7-C6]** termin invoice web, nullable, CHECK 0–365; kosong = bawaan Pengaturan perusahaan; `resolveWebInvoiceTerm`); tabel `integration_events` (kotak masuk; unik `(clientId, externalId)`, CHECK bentuk status/penutupan); **[R7-C4, #108]** tabel `integration_clearing_accounts` (penanda akun penampung payment gateway; PK = akun, FK RESTRICT) — akun penerima kredensial wajib akun bertanda, ditegakkan `validateReceiving` dan `precheckAccount`, tanpa kolom baru di `cash_accounts`. **Akun bagan khusus, dua arah [R7-F4, R7-G1; temuan T2-4 dan T3-1]:** buku besar dan neraca menghitung saldo per akun bagan dan `cash_accounts.coaAccountId` tidak unik, jadi (a) `designateClearingAccount` menolak (`409 CLEARING_ACCOUNT_SHARES_COA`) akun kas yang berbagi akun bagan dengan akun kas lain (`findCoaSharers`; kunci `FOR UPDATE` pada baris akun bagan), dan (b) `createCashAccount` menolak (`422 VALIDATION`, galat kolom `coaAccountId`, `reason COA_USED_BY_CLEARING_ACCOUNT`) akun bagan yang dipakai akun penampung (`assertCoaFreeOfClearingAccounts` → `findClearingAccountsOnCoa`, di `integration-clearing-accounts.ts`, dipanggil dari `cash-accounts.ts` sesudah `updateMany isDefault` dan tepat sebelum INSERT, dalam transaksi yang sama). Sisi pembuatan mengunci `FOR KEY SHARE` (bertabrakan dengan `FOR UPDATE` penetapan, jadi tepat satu menang pada kedua urutan kedatangan) dan **bukan** `FOR UPDATE`, yang deadlock dengan jalur jurnal/entri kas/tagihan/templat akrual yang memegang kunci penasihat bersama `coa_cash_mapping` lalu FK ke akun bagan; urutan kunci seragam `cash_accounts` → `coa_accounts`. Tanpa migrasi; pagar hanya di layanan; ~~bukan pagar akun penampung penuh (usulan W-9)~~ pagar ini hanya menjaga akun bagan. **Pagar penggunaan akun penampung [R7-G3; keputusan CEO #145 = usulan W-9 opsi B; kontrak §8.5]:** pada akun bertanda (aktif atau nonaktif) entri kas manual hanya kategori 4-2100 (masuk) atau 6-1800 (keluar) (`createEntryTx`, satu-satunya pembuat entri kas bertipe ENTRY; juga entri dari mutasi bank, tagihan pemasok, setoran pajak, prabayar, pengganti Koreksi), pembayaran invoice manual hanya pada invoice asal website (`recordPayment`, DP di `assertDpDetails`, penahan pengaitan akun pembayaran lama di `buildAllocationPreview`), dan saldo awal serta tanggal saldo awal tidak dapat diubah (`updateCashAccount`). Fungsi murni dan galat baku di `lib/integration/clearing-fence.ts`; pembungkus pembaca penanda di `integration-clearing-accounts.ts` (`assertClearingEntryAllowed`, `assertClearingPaymentAllowed`, `clearingPaymentHold`, `assertClearingOpeningUnchanged`), dipanggil SESUDAH kunci akun penulis (`FOR SHARE`/`FOR UPDATE`) sehingga serial dengan penetapan (`FOR UPDATE`; tepat satu menang); hanya membaca tabel penanda. ~~Tidak dipagari: transfer, pembayaran mesin (`insertPaymentRowTx`), refund, pembalikan pembayaran dan entri (`requireMoneyAccount` sengaja tanpa pagar).~~ **[Koreksi tahap 5, 24 Des 2026]** Tidak dipagari: transfer, pembayaran mesin (`insertPaymentRowTx`), pembalikan pembayaran dan entri (`requireMoneyAccount` sengaja tanpa pagar). `refundPayment` memanggil pagar yang sama (jalur "REFUND", hanya bila uang refund > 0, pada akun yang MEMBAYAR; keputusan CEO #155, melengkapi #145): refund invoice lokal dari akun penampung ditolak, invoice asal website lolos. `422 VALIDATION`, `reason` `CLEARING_ACCOUNT_ENTRY_CATEGORY` / `_PAYMENT_NOT_WEB` / `_OPENING_LOCKED`; tanpa migrasi atau trigger. Pengguna sistem (`integration-system-user.ts`) disaring dari daftar pengguna, hitungan Administrator, login, sesi, reset, dan notifikasi.
* **Kotak masuk pengecualian:** sisi tulis `integration-events.ts` (hanya `AppError` 409/422 ber-`reason` dari `lib/integration/exception-reasons.ts`; tidak pernah melempar; menulis dalam transaksi pendek yang lebih dulu mengambil kunci `books_lock` **bersama** (R7-F6, T2-7: pengecualian tidak dapat komit di sela pemeriksaan butir wajib dan komit tutup buku; urutan kunci kunci-buku → baris sama dengan transaksi pemrosesan); menutup baris `OPEN` otomatis di dalam transaksi pemrosesan yang berhasil — `closeOpenExceptionsTx`); sisi manusia `integration-exceptions.ts` (daftar, **Proses ulang** — service yang sama dengan endpoint mesin atas nama pengguna sistem kredensial pengirim, **Tandai selesai** — alasan ≥ 5 karakter) dengan izin `integration:exceptions` (Finance Manager & Administrator), rute `route()` di `/api/integration/exceptions/**` (di luar `v1`), halaman `/integration-exceptions`, lonceng, dan kategori push `integration.exception`.
* **PDF jalur sistem:** `loadInvoiceDocument` dipecah menjadi otorisasi manusia + `buildInvoiceDocument` (tanpa Actor); `renderInvoicePdfSystem` dipakai `GET …/pdf` (JSON base64) sehingga dokumennya identik dengan unduhan manusia. `InvoiceDocument` membawa `total/settled/balance` numerik.
* **Era buku akrual (kontrak v1.1; keputusan CEO #115, #116, #107 — WI-1 = #115, WI-3…WI-9 dan WI-11 = #116, WI-10 = #107, WI-2 digantikan #104).** FMS tidak menyimpan jurnal kejadian: buku kas dan buku akrual DITURUNKAN dari baris yang sama (invoice, baris, rencana pengakuan, pembayaran), jadi pembayaran asal-web masuk kedua buku tanpa kode pembukuan tambahan — kalimat "invoice terbit tidak menjurnal apa pun" hanya benar untuk buku kas (akrual: terbit `Dr 1-1300 / Cr 2-1300`, bayar `Dr akun penerima / Cr 1-1300`, pendapatan per hari program). Perubahan di jalur web: (a) **pra-cek periode program** `decideProgramPeriod`/`resolveProgramPeriod` (murni; setelah jenis/nominal, sebelum `peekNextInvoiceNumber`) memetakan `scheduleStart/End` ke periode baris menurut tabel keputusan (S kosong → tanpa periode; invoice < S → petakan hanya bila sah dan selesai ≥ S, tidak pernah menolak; invoice ≥ S → petakan bila sah, produk `WEB-<id>` bertanda `AT_ISSUE` → tanpa periode, selain itu `PROGRAM_PERIOD_REQUIRED`/`PROGRAM_PERIOD_INVALID`); (b) galat periode tidak dilabel `PRICE_MISMATCH` (`mapDraftError`) dan galat periode dari penerbitan dipetakan (`mapIssueError`); (c) `translateKnownError` mengenali pesan trigger akrual dan (R7-B2) pagar rencana pengakuan PR #6 (C-04, urutan, hanya-invoice-terbit, seq 1 saat COMMIT → `PROGRAM_PERIOD_REQUIRED`); kunci akrual selalu ⊆ kunci kas sehingga `BOOKS_CLOSED` mencakup keduanya (tidak ada `ACCRUAL_PERIOD_CLOSED`); (d) produk `WEB-<id>` disimpan di luar transaksi yang di-rollback pada penolakan periode agar dapat ditandai `AT_ISSUE` lalu **Proses ulang**; (e) **fungsi bersama** `assertPayableAfterCredit` dan `insertPaymentRowTx` (`payments.ts`) dipakai pencatatan manual dan jalur web — pagar nota kredit hidup di satu tempat; (f) DTO aditif `credited`/`payable`/`settledByCreditNote` (+ `refunded` per pembayaran) dari satu agregat `credit_notes`; (g) butir tutup periode `integration-exceptions` (WI-9: ~~PERINGATAN~~ **WAJIB**/`HARD` menurut #123, R7-E3) dan butir PERINGATAN `settlement-review` (#123 + #121; memakai `countSettlementAttention` dengan `paidThrough` = akhir bulan — satu definisi dengan lonceng dan ringkasan harian). Tidak ada perubahan skema.
* **Tes:** `participant-payments.test.ts`, `participant-payments-adversarial.test.ts` (konkurensi nyata, uang, tanggal WIB, pembukuan, keamanan), `participant-payments-eras.test.ts` (inti alur di era kas S kosong/S besok dan era akrual, matriks tabel keputusan periode, hitung tangan buku akrual, nota kredit/refund/status, terjemahan trigger), `participant-payments-accrual-race.test.ts` (tutup buku kas + akrual SUNGGUHAN di sela pemrosesan, pesan trigger nyata, invarian kunci akrual ≤ kunci kas), `period-integration-exceptions.test.ts` (WI-9; R7-E3: dibalik menjadi WAJIB, #123), `period-settlement-review.test.ts` (R7-E3: butir PERINGATAN settlement, hitung tangan), unit `participant-payments-translate.test.ts` dan `exception-reasons.test.ts`; **R7-B2:** `participant-payments-fraud.test.ts` (R7-C1, #113: `capture` hanya bila `fraudStatus = accept`, alasan `FRAUD_NOT_ACCEPTED`, kotak Pengecualian, idempotensi, Proses ulang), `participant-payments-pkp.test.ts` (R7-C3, #110: `isPkp = true` → `TAX_PROFILE_MISMATCH` tanpa efek samping, Proses ulang setelah profil dikoreksi, jalur lain tidak berubah), `participant-payments-trigger-translation.test.ts` (pesan trigger NYATA dari basis data → 422 + kotak Pengecualian, jalur POST nyata, tabel yang tidak ditulis jalur POST), `participant-payments-invariants.test.ts` (alur web lengkap era kas/akrual/campuran → I-1…I-8 dan `db:reconcile` bersih), `notification-bells-coexist.test.ts` (lonceng `program-ending` dan `integration-exceptions` berdampingan, katalog push), unit `system-user-enumerations.test.ts` (penjaga statis: enumerasi pengguna menyaring pengguna sistem); `integration-exceptions*.test.ts`, `integration-settings.test.ts`, `system-user.test.ts`, `web-customers.test.ts`, `integration-schema.test.ts`, E2E `integration-exceptions.spec.ts`. Helper: `tests/helpers/participant-payload.ts` (payload & pemanggil bertanda tangan) dan `tests/helpers/accrual-era.ts` (era lewat UPDATE `accrualStartDate`, tanpa memutar jam).

## 10j. Autentikasi dua langkah (TOTP)

* **Pustaka murni** `src/lib/totp.ts` (RFC 4226/6238, base32, kode pemulihan, `otpauth://`) — diuji dengan vektor resmi RFC. **Enkripsi** `src/server/crypto.ts` (AES-256-GCM, kunci HKDF per tujuan dari `DATA_ENCRYPTION_KEY`). **Layanan** `services/two-factor.ts` (enrol, nonaktifkan, kode pemulihan, reset) dan `services/auth.ts` (`beginLogin` → tantangan, `verifyLoginChallenge` → sesi).
* **Data:** kolom 2FA pada `users` (rahasia terenkripsi, langkah TOTP terakhir), `two_factor_recovery_codes` (hash; trigger: terpakai tak dapat dihidupkan), `login_challenges` (hash token, kedaluwarsa, percobaan).
* **Kewajiban per peran:** `SessionUser.mfaEnrollmentRequired` dihitung dari `MFA_REQUIRED_ROLES`; `requirePageUser` mengarahkan ke `/security` (halaman di luar kerangka aplikasi agar tidak berputar), `requireApiUser` menolak 403 kecuali `allowMfaSetup` (hanya endpoint keamanan, logout, ganti password).
* **Atomisitas:** langkah TOTP diklaim dengan `UPDATE … WHERE lastStep < n`; kode pemulihan dengan `UPDATE … WHERE usedAt IS NULL`; tantangan dengan `UPDATE … WHERE consumedAt IS NULL` — permintaan paralel tidak mungkin sama-sama berhasil.

## 10k. Notifikasi desktop (Web Push)

Tujuan: Finance Manager/Administrator tahu ada pekerjaan menunggu (invoice diajukan, pengeluaran perlu disetujui, akun terkunci) **tanpa membuka FMS**; staf tahu hasil keputusan atas pekerjaannya. Lonceng di kerangka aplikasi (hitungan hasil-hitung, §10h) tetap sumber kebenaran antrean; push hanya "mengetuk bahu".

* **Alur:** aksi bisnis memanggil `queueNotification(tx, …)` (`services/push.ts`) **di dalam transaksinya** → satu baris `notification_outbox` per penerima (kunci unik `(userId, dedupeKey)`; rollback ⇒ tidak ada notifikasi hantu). `startPushDispatcher` (`server/push-dispatcher.ts`, dipanggil dari `instrumentation.ts`) memproses antrean tiap 10 dtk (+ dorongan ±1 dtk setelah antrean baru): klaim `UPDATE … FOR UPDATE SKIP LOCKED` dengan **sewa** 3 menit (aman untuk banyak proses; proses mati ⇒ baris tersedia lagi), enkripsi RFC 8291 + VAPID lewat pustaka `web-push`, kirim ke tiap perangkat; 404/410 ⇒ langganan dihapus; gangguan sementara ⇒ coba ulang dengan jeda 30 dtk·2ⁿ (maks 15 menit, 5 percobaan ⇒ `FAILED`). Riwayat selesai dibuang setelah 14 hari.
* **Prinsip:** (1) kegagalan push **tidak pernah** menggagalkan aksi bisnis (antrean hanya `INSERT` sederhana; pengiriman di luar transaksi); (2) **penerima = izin** kategori (`lib/notification-catalog.ts`, mis. `invoice:approve`) + pilihan pengguna + ≥ 1 perangkat — bukan nama peran, sehingga perubahan matriks izin otomatis mengikuti; (3) isi ringkas tanpa nominal/alasan; tautan wajib lokal; (4) tanpa kunci VAPID fitur nonaktif total (tidak ada yang diantrekan); (5) endpoint hanya layanan push resmi (anti-SSRF, lihat SECURITY.md).
* **Kategori & pemicu:** `invoice.submitted` (submitInvoice → penyetuju), `invoice.returned`/`invoice.issued` (rejectInvoice/issueInvoice → pembuat & pengaju, kecuali pelaku), `entry.pending` (createEntryTx status PENDING → penyetuju kecuali pengaju), `creditnote.submitted` (submitCreditNote → pemegang `creditnote:approve` kecuali pengaju; tautan `/credit-notes?status=SUBMITTED`, tanpa nominal — B-12, P2), `bill.pending` (createVendorBillTx status PENDING → pemegang `bill:approve` kecuali pencatat; tautan `/bills/{id}`, tanpa nominal — WP-11), `entry.decided` (approveEntry/rejectEntry → pencatat), `security.lockout` (beginLogin/verifyLoginChallenge saat batas gagal tercapai → pemegang `user:manage`; akun tak dikenal tidak memicu), `integration.exception` (`recordIntegrationException` saat pembayaran peserta dari web utama ditolak aturan pembukuan → pemegang `integration:exceptions`; isi tanpa nama/nominal, kunci dedupe per baris dan percobaan), `integration.settlement` (R7-C2: `enqueueSettlementDigest`, ringkasan harian hari kerja "N pembayaran web belum dicocokkan lebih dari 2 hari; N selisih settlement belum ditinjau" → pemegang `integration:settlement` = Administrator dan Finance Manager; pengguna sistem tidak pernah; satu kali per hari lewat kunci unik; tidak dikirim saat bersih; isi tanpa nominal/id pesanan), `overdue.digest` (ringkasan harian hari kerja setelah `PUSH_DIGEST_HOUR`, satu kali per hari lewat kunci unik).
* **Sisi peramban:** `public/sw.js` (hanya `push` + `notificationclick`; tanpa cache; tautan non-lokal dinetralkan ke `/`), `components/push-settings.tsx` + halaman `/notifications` (izin, `pushManager.subscribe({ userVisibleOnly })`, perangkat — dikenali lewat sidik jari SHA-256 endpoint sehingga server tidak mengembalikan endpoint/kunci —, pilihan kategori per peran, uji kirim). Header `Cache-Control: no-cache` untuk `/sw.js`.
* **Data:** `push_subscriptions` (endpoint unik, kunci p256dh/auth, label perangkat; CHECK https), `notification_preferences` (hanya kategori yang dimatikan/diubah), `notification_outbox`. Maks 10 perangkat per pengguna; endpoint yang sama didaftarkan pengguna lain ⇒ kepemilikan pindah (komputer bersama).
* **Batas yang jujur:** pengiriman *best-effort* lewat layanan Google/Mozilla/Microsoft/Apple (peramban harus berjalan; Safari/macOS dan Edge/Windows mengikuti pengaturan "Jangan ganggu"/Fokus OS). Yang dapat diuji otomatis: enkripsi/dekripsi muatan, antrean, penerima, retry, serentak, service worker (sandbox & CDP). Yang **tidak** dapat diuji tanpa peramban + internet sungguhan: penyampaian oleh layanan push — wajib dicoba di staging (UAT bagian N).

## 10l. Penandaan "data uji — sudah diperiksa" (kasus invoice 00434)

Tujuan: pembayaran percobaan awal yang **tidak pernah memindahkan uang** (dibayar → dibalik pada hari yang sama → invoice dibatalkan "CONTOH SAJA") berhenti tampil sebagai pekerjaan Finance, **tanpa** mengalokasikannya ke rekening sembarang (itu mengarang pergerakan uang). Penandaan **hanya menutup pemeriksaan**.

* **Tabel** `payment_test_data_reviews` (migrasi `20261125000000`): keputusan **append-only** `MARK` / `REOPEN` per pembayaran (yang berlaku = baris terbaru), berisi pembayaran + pembalik, alasan (≥10 karakter), pernyataan, **cuplikan syarat** (`evidence`: fakta + hasil tiap syarat + teks pernyataan), ID permintaan unik (`requestKey`/`requestHash`), pengguna, waktu. Tidak dapat diubah/dihapus (trigger). **Migrasi tidak menandai transaksi apa pun.**
* **Aturan kelayakan tunggal** `evaluateTestDataEligibility` (`lib/accounting/test-data-review.ts`, murni): (1) invoice DIBATALKAN; (2) pembayaran punya pembalik yang menunjuknya **langsung**; (3) neto uang + PPh + PPN = 0; (4) tanggal sama; (5) pembayaran **dan** pembalik tanpa akun kas/bank (dibaca dari **baris pembaliknya**, bukan dari tampilan pembayaran asli); (6) tanpa refund aktif; (7) tanpa pencocokan mutasi bank pada pembayaran maupun pembaliknya. Dipakai server (menolak/menyimpan), mesin pemeriksaan, skrip audit, dan dialog. **Pagar DB** (trigger BEFORE INSERT) membaca ulang syarat yang sama langsung dari baris pembayaran/pembalik/invoice/refund/pencocokan bank, memaksa urutan MARK → REOPEN → MARK (kunci advisory per pembayaran), dan melarang baris jejak `ALLOCATE` selama penandaan berlaku.
* **Keadaan** (mesin `loadPaymentChecks`): `NONE` · `REVIEWED` (penandaan terbaru + syarat **masih** terpenuhi) · `STALE` (penandaan terbaru tetapi syarat **sudah tidak** terpenuhi → **tidak dianggap selesai**, kembali perlu perhatian, ringkasan `testData.stale`, tidak dapat ditandai ulang sebelum dibuka kembali) · `REOPENED`. Syarat dibaca ulang dari data **setiap kali**, bukan dari keputusan lama.
* **Yang ditutup:** hanya kelompok *Tanpa akun* dan *Sebelum/tepat saldo awal* (keduanya akibat tiadanya akun). *Mungkin ganda* dan kelompok lain **tidak** ikut tertutup. **Bendera (fakta) tidak dihapus**: baris tetap bertanda *Tanpa akun* dan *Ada pembalikan*; kartu "Punya pembalikan/refund" tetap informasi historis. Hitungan `openByCategory`, `open`, halaman, dan `npm run db:audit-payments` memakai fungsi yang sama (`summarizeChecks`) — tidak ada baris yang hanya disembunyikan di tampilan.
* **Service** (`services/test-data-review.ts`; izin `payment:reverse` = Finance Manager + Administrator; melihat = `finance:view`): kunci invoice → baca ulang keadaan → periksa syarat → **satu** baris keputusan + **satu** audit log (`payment.test_data_review` / `payment.test_data_reopen`) dalam **satu transaksi**. Kirim ulang dengan ID yang sama → hasil sama (`replayed`); dua klik berbeda ID → satu menang, satu `409 ALREADY_REVIEWED`. Tidak menyentuh baris pembayaran/pembalik, akun, jurnal, refund, saldo, 1-1450, pendapatan, PPN, PPh, status/PDF invoice, rekonsiliasi final, atau periode tutup buku (tidak ada angka pembukuan yang bergerak — dibuktikan tes sidik-jari semua tabel + semua laporan).
* **Tampilan:** Kas & Bank → Pemeriksaan pembayaran: tombol **"Tandai sebagai data uji — selesai diperiksa"** (hanya bila syarat terpenuhi; bila belum, rincian syarat yang gagal), dialog fakta + syarat + pernyataan + alasan wajib, kartu **Data uji — sudah ditinjau**, filter **Sudah ditinjau (data uji)** (keputusan, alasan, pengguna, waktu), **Buka kembali pemeriksaan** (alasan wajib; riwayat tetap). Pilihan **Semua** juga menampilkan yang sudah ditinjau (dijelaskan di layar); **Hanya yang perlu tindakan** menyembunyikannya.

## 10m. Buku akrual (laporan resmi mulai 1 Januari 2027)

Keputusan pimpinan final K-1…K-8 = [BUSINESS-DECISIONS.md](BUSINESS-DECISIONS.md) #68–#75; instruksi kerja lengkap (paket WP-00…WP-12, aturan jurnal, invarian, hak akses):
**[RENCANA-AKRUAL.md](RENCANA-AKRUAL.md)**. Ringkasan:

**Dua buku, satu sumber data.** Seperti buku kas (§10c), buku akrual **tidak menyimpan jurnal kejadian** — diturunkan setiap kali dari tabel sumber yang sama (invoice, pembayaran, entri kas,
transfer, jurnal manual) **ditambah tabel akrual-saja yang baru** (rencana pengakuan, nota kredit, tagihan pemasok + tautan bayar, jadwal prabayar, jurnal penyesuaian akrual, saldo awal akrual,
foto periode akrual). `deriveLines`/`loadGl` (buku kas), `statements.ts`, `payment-cash.ts`, `buildCashFlow` **tidak diubah**; buku akrual memakai fungsi kedua
`deriveAccrualLines` (`src/lib/accounting/accrual/*`, murni) yang untuk kejadian non-invoice mengambil baris buku kas apa adanya. Fungsi laporan yang ada (`trialBalance`, `generalLedger`,
`glIncome`, `balanceSheet`, `groupJournals`, `compare.ts`, PDF/CSV/Excel) dipakai ulang di atas `GlLine[]`. **Arus kas tetap satu** (memang basis kas). API laporan tanpa `basis` = basis kas (kompatibel).

**Aturan jurnal akrual** (`S` = `accrualStartDate` = 2027-01-01; nominal bulat, alokasi `allocateProRata` sehingga jumlah selalu persis):

| # | Kejadian | Jurnal akrual |
|---|---|---|
| R0 | Saldo awal akrual (tanggal `S`) | pindahan neraca buku kas per `S−1` (laba rugi → 3-2100) + penyesuaian: reset 1-1300 ke Σ piutang per invoice, 2-1300 untuk program yang berlangsung ≥ `S`, 2-1310 uang muka, reset 2-1100 ke tagihan pembuka, 1-1500 prabayar, 2-1400 beban terutang (dikonfirmasi Finance Manager di wizard) |
| R1 | Invoice terbit (≥ `S`) | Dr 1-1300 total / Cr 2-1210 PPN (K-6) / Cr 4-1100 porsi hari program yang sudah lewat + Cr 2-1300 sisanya (K-3, K-4: DPP termasuk transport & administrasi, dialokasikan pro-rata per baris) |
| R2 | Pengakuan per segmen bulanan | Dr 2-1300 / Cr 4-1100 — proporsional per hari kalender atas **sisa** yang ditangguhkan, bertanggal akhir segmen |
| R3 | Pembayaran / DP | sisi kas **sama persis** dengan buku kas; Dr kas + Dr 1-1400 PPh / Cr 1-1300 (Cr 2-1310 bila sebelum tanggal invoice); tanpa kaki PPN. Pembalikan/refund = cermin |
| R4–R5 | Nota kredit (K-5) / pembatalan invoice | Dr 2-1210 + Dr 2-1300 (sisa ditangguhkan) + Dr 4-1900 sisanya / Cr 1-1300 |
| R6 | Jurnal penyesuaian akrual (WP-06, `adjustments.ts`) | sebagaimana disimpan pada tanggalnya; `autoReverse` → cermin otomatis tanggal 1 bulan berikutnya (tidak disimpan). OPENING (§5.3): Dr 3-2100 / Cr 2-1400 sebagai saldo awal (sumber `ACCRUAL_OPENING`) + pembalik Dr 2-1400 / Cr beban pada `S`. Pembalikan manual = cermin pada tanggalnya dan membatalkan pembalik otomatis |
| R7–R9 | Tagihan pemasok (Dr beban + 1-1410 / Cr 2-1100), pembayaran tagihan (Dr 2-1100 menggantikan beban), prabayar (Dr 1-1500, diamortisasi) | buku kas tetap seperti sekarang |
| R10 | Semua baris buku kas lain bertanggal ≥ `S` | identik dengan buku kas |
| R10a | Jurnal manual kas **pembalik** (`REVERSAL`) bertanggal ≥ `S` atas jurnal bertanggal < `S` (K-9, P0-1) | kaki 1-1300, 2-1100, dan seluruh kaki PENDAPATAN/BEBAN → **3-2100** (koreksi saldo awal, memo "Koreksi saldo awal (pembalik jurnal sebelum `S`)"); kaki neraca lain tetap; buku kas tidak berubah. ID diisi pemuat (`preStartReversalIds`); jembatan laba menampilkan baris "Koreksi periode lalu" dari kaki laba rugi jurnal itu di buku kas; `db:reconcile` butir 12 memeriksa tidak ada kaki yang lolos |

**Invarian yang dibuktikan tes** (dan dipakai daftar periksa tutup buku / `db:reconcile`): I-1 saldo setiap akun kas/bank di buku akrual = buku kas; I-2 neraca saldo seimbang & Aset = Liabilitas + Ekuitas;
I-3 1-1300 = Σ sisa piutang per invoice; I-4 2-1310 = Σ uang masuk sebelum tanggal invoice; I-5 kekekalan per baris invoice (diakui + ditangguhkan + nota kredit + batal = DPP baris);
I-6 2-1100 = Σ sisa tagihan, 1-1500 = Σ sisa prabayar; I-7 jembatan laba kas ↔ akrual tanpa selisih tak terjelaskan (catatan audit PR #6 A-01: I-7(a) setara I-2 — terpenuhi setiap jurnal seimbang); I-8 (R6-A1) sub-buku PPN keluaran 2-1210 per sumber = ekspektasi dari masukan — pemeriksa PPN (lihat baris "Sub-buku PPN (I-8)" di §10m).

**Pagar regresi (syarat setiap paket):** buku kas tidak bergeser satu rupiah pun — **test emas kas** `tests/integration/cash-golden.test.ts` (fixture fuzz bersemi tetap, > 300 kejadian, simulasi
kronologis dengan jam palsu) menserialisasi kanonik neraca saldo, buku besar semua akun, laba rugi, neraca, arus kas, tabel laporan, dan foto + hash periode tertutup, lalu membandingkannya **byte per byte**
dengan `tests/fixtures/cash-golden.json` yang dibuat **sebelum** perubahan akrual apa pun; hash foto periode tertutup tetap cocok; `db:reconcile` bersih; migrasi hanya aditif.

**Status per paket kerja:**

| Paket | Isi | Status |
|---|---|---|
| WP-00 | Dokumentasi keputusan #68–#75, revisi #26/#35, bagian ini, README | selesai |
| WP-01 | Akun bagan 1-1310, 1-1500, 2-1300, 2-1310, 2-1400, 4-1900 (`coa-seed.ts` + migrasi `20261206000000_accrual_foundation`, akun sistem, tidak dapat dipilih pada entri kas); kolom `company_settings.accrualStartDate` (diisi 2027-01-01); `ACCRUAL_MATERIALITY = 500_000`; pengetatan pagar buku kas; test emas kas | selesai |
| WP-02 | Mesin akrual murni R0–R5, R10 (`allocation.ts`, `recognition.ts`, `opening.ts`, `derive.ts`, `invariants.ts`, `types.ts`); input R6–R9 masih larik kosong (R6 diisi WP-06); tanpa IO/UI/tabel | selesai |
| WP-03 | Periode pelaksanaan program per baris invoice (`invoice_items.programStart/programEnd/recognition`), bendera produk `revenueRecognition`, tabel append-only `revenue_recognition_plans` (seq 1 saat terbit, ubah jadwal = seq berikutnya), izin `revenue:reschedule`, form + panel "Jadwal pengakuan pendapatan" (migrasi `20261207000000_revenue_recognition_plans`) | selesai |
| WP-04 | Buku & laporan akrual: `loadAccrualGl`, parameter `basis=cash\|accrual` (laporan, buku kas akun, buku jurnal), pengalih basis di `/statements` (bawaan akrual untuk tanggal ≥ `S`), pemeriksaan silang neraca (kas I-1, piutang I-3), laporan Rekonsiliasi Laba Kas ↔ Akrual (I-7, `bridge.ts`), Pendapatan Diterima di Muka, Uang Muka Pelanggan, saldo 2-1210 buku akrual di `/taxes`, buku jurnal akrual | selesai |
| WP-05 | Nota kredit: tabel `credit_notes` + `credit_note_number_sequences` (NK/{YYYY}/{SEQ:4}), alur draft → ajukan → terbit (penyetuju) → batal (jurnal balik bertanggal pembatalan), nota kredit otomatis bersama refund ≥ `S` (dibatalkan bersama pembalikan refund), batas = sisa tagihan setelah nota kredit (juga untuk pembayaran baru), tampilan "Nota kredit"/"Sisa setelah nota kredit"/"Selesai (nota kredit)", PDF, backfill idempoten | selesai |
| WP-06 | Jurnal penyesuaian akrual: tabel `accrual_journals` + `accrual_journal_lines` + `accrual_templates` (terpisah dari jurnal manual kas), R6 di mesin (pembalik otomatis tanggal 1 bulan berikutnya, OPENING §5.3), halaman `/accruals` (Finance Manager/Admin), templat berulang + daftar "belum dicatat bulan ini", peringatan materialitas lunak | selesai |
| WP-07 | Tagihan pemasok & utang usaha: tabel `vendors`, `vendor_bills`, `vendor_bill_lines`, `vendor_bill_payments` (migrasi `20261211000000_vendor_bills`), R7/R8 + tagihan pembuka (R0) di mesin, halaman `/bills` (+ `/bills/vendors`), bayar tagihan / tautkan entri yang sudah ada, laporan "Utang Usaha & Umur Utang", pemeriksaan silang I-6 di neraca akrual, lonceng menunggu persetujuan & jatuh tempo | selesai |
| WP-08 | Beban dibayar di muka: tabel `prepaid_schedules` (migrasi `20261212000000_prepaid_schedules`), R9 + sisa prabayar pembuka (R0) di mesin, pertanyaan "manfaat > 1 bulan?" di form pengeluaran, aksi baris "Jadwal prabayar", laporan "Beban Dibayar di Muka", pemeriksaan silang 1-1500 (I-6) | selesai |
| WP-09 | Saldo awal akrual: tabel `accrual_openings` (migrasi `20261213000000_accrual_opening`, append-only, satu kunci berlaku), izin `accrual:open`, wizard `/accruals/opening` (pindahan kas, piutang + konfirmasi jurnal manual 1-1300/2-1100, inventarisasi program, uang muka, tagihan/akrual/prabayar pembuka, ringkasan & ekuitas per pos, 9 syarat WAJIB), impor CSV G0-1/G0-3/G0-4/G0-5 (pratinjau → terapkan, ID permintaan), kunci (foto + sha256) / buka kembali, pembekuan data pra-`S`, `db:reconcile` butir 10 | selesai |
| WP-10 | Tutup buku akrual: tabel `accounting_period_accrual_snapshots` (migrasi `20261214000000_accrual_period_close`, append-only, satu foto berlaku per bulan), `accrual_locked_through()` + pagar beku `accrual_freeze_guard()` pada rencana pengakuan, nota kredit, tagihan, tautan bayar, prabayar, jurnal akrual; tutup buku satu tombol (kas + akrual), aksi "Bekukan buku akrual" (kas tutup dulu), buka kembali → foto akrual tidak berlaku; ubah jadwal program/prabayar berlaku sejak hari setelah kunci akrual; `db:reconcile` butir 11 | selesai |
| WP-11 | dashboard akrual (#94), lonceng program berakhir (#95), push `bill.pending` — lihat 10m-4 | selesai 19 Des 2026 |
| WP-12 | panduan/UAT | belum |

**Mesin akrual (WP-02)** — `deriveAccrual(input)` murni (BigInt, tanpa jam/IO) menghasilkan `{lines, cashLines, opening, items, diagnostics}`; baris akrual = `GlLine` + `invoiceItemId` opsional
(adaptor `asGlLines` untuk `trialBalance`/`glIncome`/`balanceSheet`/`groupJournals`). Ketentuan rinci yang diturunkan dari RENCANA §5:

| Hal | Ketentuan mesin |
|---|---|
| DPP per baris | D = total − PPN; diskon tambahan dibagi pro-rata atas netto baris, lalu D dialokasikan sisa-terbesar atas bobot (netto − porsi diskon) → Σ DPP baris = D persis |
| Segmen pengakuan (R2) | segmen = sisa hari program dipotong akhir bulan (dan `S−1`); nominal = ⌊sisa × hari segmen / sisa hari⌋, segmen terakhir mengambil semua sisa |
| Ganti rencana | rencana berlaku sejak `effectiveFrom`; sisa yang ditangguhkan disebar ulang atas hari program ≥ tanggal berlaku (catch-up bila program sudah lewat) |
| Urutan satu hari | pindah rencana → nota kredit → batal → pengakuan segmen |
| Tanggal batal efektif | maks(tanggal batal, tanggal invoice) |
| Pembayaran sebelum saldo awal akun kas (bertanggal ≥ `S`) | dicatat lawan 3-2100 (generalisasi R3c), sama seperti pembalikan salah catat |
| Invoice ≥ `S` tanpa rencana | diakui saat terbit + diagnostik `PLAN_MISSING` (rencana nyata diisi WP-03) |
| Data bisnis tidak sah (P0-2, audit B-04) | mesin **tidak melempar**: `deriveAccrual(input, { diagnose: true })` (dipakai SEMUA pemanggil produksi; test struktural `accrual-diagnostics` menjaganya) menghasilkan diagnostik `{ code, severity, source, sourceId, label, date, message }` dengan perlakuan aman yang terdokumentasi di `types.ts`: `INVOICE_INVALID`, `PAYMENT_ORPHAN`, `CREDIT_NOTE_INVALID`, `ACCRUAL_JOURNAL_INVALID`, `BILL_INVALID`, `BILL_LINK_INVALID`, `ENTRY_OVERLINKED`, `BILL_OVERPAID_ON_DATE` (tautan dibatasi agar 2-1100 tagihan ≥ 0, kelebihan tetap beban), `BILL_CANCELLED_WITH_PAYMENTS` (pembatalan diabaikan), `PREPAID_INVALID`, `PREPAID_AND_BILL_LINKED`, `PREPAID_BELOW_AMORTIZED` (sisa 1-1500 dibatasi 0, sisa dibebankan pada tanggal perubahan) — semuanya ERROR; `PLAN_MISSING`/`PLAN_INVALID` WARNING. I-1 & I-2 tetap berlaku pada buku berdiagnostik. Konsumen: butir WAJIB tutup buku `accrual-diagnostics` (ERROR bertanggal ≤ akhir bulan), spanduk laporan akrual "Data perlu ditinjau: N masalah" (layar + awal penafian → CSV/Excel/PDF), `db:reconcile` butir 12 (galat). Mode bawaan (tanpa opsi) tetap melempar dengan pesan lama — hanya untuk kompatibilitas test lama. Galat pemrograman (akun sistem tidak ada, urutan internal) tetap `throw` |
| `db:reconcile` butir 12 (P0-2/P0-4, audit B-05) | `checkRunningAccrualBook()` (`services/accrual-integrity.ts`): bila `S` terisi dan hari ini ≥ `S`, buku akrual disusun **sekali** sampai hari ini; `checkAccrualInvariants` pada setiap akhir bulan `S` … bulan berjalan + hari ini. Galat: diagnostik ERROR mesin, I-1, I-2, I-3, I-6, kaki R10a yang lolos; peringatan: I-4, I-5. Waktu jalan pada fixture test emas: ±1,1–1,3 dtk sebelum & sesudah (butir 12 ±70 ms untuk 11,5 bulan) |
| PPN inklusif (P0-6, K-13 cabang A) | pajak bermetode INCLUSIVE ditolak pada invoice bertanggal ≥ `S` saat diajukan/diterbitkan: service (`lines.<i>.taxConfigId`, invoice sudah diajukan → konflik "kembalikan ke staf"), trigger `invoices_zz_inclusive_tax` (pengecualian K-12, → 422), form invoice menonaktifkan pilihan pajak "termasuk" untuk tanggal ≥ `S`. Kueri hanya-baca langkah 0: `scripts/sql/audit-ppn-inklusif.sql` |
| Pagar database P0-2 | trigger `prepaid_schedules_zz_amortized_check` (seq > 1: nominal ≥ `prepaid_amortized_before(entri, effectiveFrom)` — fungsi SQL `prepaid_amortized_calc` meniru rumus segmen §5.1, potong akhir bulan & `S−1`; diuji fuzz 300 jadwal vs mesin + 9 kasus hitung tangan berangka literal, P-08; sifat KONSERVATIF: mengabaikan pembalikan entri sehingga "sudah dibebankan" ≥ mesin → pagar nominal lebih ketat, tidak pernah lebih longgar) dan `vendor_bill_payments_zzz_capacity` (Σ tautan berlaku pada setiap tanggal ≥ tanggal entri ≤ total, termasuk tautan yang entrinya dibalik kemudian pada [tanggal entri, tanggal pembalikan) — logika `linkCapacity`). Pesannya dipetakan `422` dengan kunci `prepaidAmount` / `amount`. Migrasi `20261215000000_p0_prepaid_bill_link_guards` (tabel modul akrual, aditif) |
| Saldo awal (R0) | jurnal terpisah per bagian (`opening:transfer/receivable/deferred/advance/payable`), lawan 3-2100; 2-1100 = Σ sisa tagihan pembuka per `S−1` (WP-07); 1-1500 = Σ sisa jadwal prabayar entri < `S` per `S−1` (`opening:prepaid`, WP-08) |

Uji: `tests/unit/accrual-round1-recording.test.ts` (hitung tangan setiap R), `accrual-engine-fuzz.test.ts` (1000 skenario bersemi + model bayangan harian, I-1…I-5),
`accrual-invariants.test.ts` (setiap I-x terpicu bila hasil dirusak), `tests/integration/accrual-engine-realdata.test.ts` (riwayat nyata, kasus R3c).

**Periode program pada invoice (WP-03)** — aturan murni `src/lib/accounting/accrual/program-period.ts` (dipakai service dan form), service `invoices.ts` + `revenue-plans.ts`:

| Hal | Ketentuan |
|---|---|
| Isian draft | Per baris "Periode pelaksanaan" (mulai–selesai, inklusif) + tombol "Terapkan ke semua baris". Keduanya diisi atau keduanya kosong, mulai ≤ selesai, ≤ 366 hari; mulai boleh sebelum tanggal invoice. Hanya dapat diubah selagi DRAFT (trigger lama `invoice_items_guard`) |
| Wajib | Saat diajukan/diterbitkan, invoice bertanggal ≥ `accrualStartDate`: setiap baris PROGRAM wajib berperiode (galat per kolom `lines.N.programStart`, pola field yang ada). Invoice < `accrualStartDate` opsional (yang diisi tetap menjadi rencana). `accrualStartDate` kosong = perilaku lama |
| Tanpa periode | Hanya produk bertanda `AT_ISSUE` ("bukan program — diakui saat terbit"); cara pengakuan baris ditetapkan server dari bendera produk (produk AT_ISSUE yang diberi periode → PROGRAM). Bendera dicabut setelah diajukan → persetujuan ditolak (konflik, kembalikan ke staf). Mengubah bendera = Administrator/Finance Manager (`revenue:reschedule`; staf tetap dapat mengubah data produk lain) |
| Penerbitan | `issueInvoice` membuat `revenue_recognition_plans` seq 1 (effectiveFrom = tanggal invoice) dalam transaksi penerbitan yang sama, SEBELUM itu periode diperiksa (nomor tidak hangus). Trigger tertunda `invoices_recognition_plans` menolak COMMIT transisi ke ISSUED tanpa rencana yang sama dengan isian draft / tanpa periode wajib |
| Ubah jadwal | `POST /api/invoices/:id/schedule` (Administrator/Finance Manager, alasan ≥ 5 karakter, satu alasan untuk beberapa baris): seq berikutnya, `effectiveFrom` = max(`accrualStartDate`, hari setelah bulan akrual beku terakhir) (WP-10); hanya mengatur sisa yang belum diakui; audit `invoice.reschedule`. Baris tanpa rencana (invoice 2026 tanpa periode) → inventarisasi WP-09; baris AT_ISSUE tidak dapat dijadwalkan ulang. Trigger menolak seq berlubang, UPDATE/DELETE, effectiveFrom < `accrualStartDate`; dan (WP-10) `effectiveFrom ≤ accrualLockedThrough` |
| Tampilan | Detail invoice: kolom "Periode pelaksanaan" (penyetuju melihatnya saat verifikasi) dan panel "Jadwal pengakuan pendapatan" (segmen, sudah diakui, sisa, riwayat jadwal) — angka dari mesin akrual yang sama (`accrual/schedule.ts`). **PDF invoice tidak berubah** |
| Duplikasi | Salin invoice & pengganti invoice batal ikut menyalin periode (diperiksa ulang saat diajukan) |

Uji: `tests/integration/accrual-round1-program-period.test.ts` (validasi, alur ajukan→terbit, kegagalan atomik, SQL langsung, ubah jadwal hitung tangan), `role-matrix.test.ts`, `tests/e2e/accrual-program-period.spec.ts`.

**Nota kredit (WP-05)** — service `src/server/services/credit-notes.ts`, fungsi murni `src/lib/accounting/credit-note.ts`, migrasi `20261208000000_credit_notes` (+ perbaikan review `20261209000000_credit_note_fixes`). Keputusan pimpinan 7 Des 2026: (1) batal = jurnal balik bertanggal pembatalan, aslinya tetap; porsi yang kembali ditangguhkan diakui pada sisa hari program, atau langsung bila program sudah selesai; (2) refund bertanggal sebelum tanggal invoice (pengembalian uang muka) tidak membuat nota kredit; (3) nota kredit manual ≤ sisa tagihan setelah nota kredit; (4) backfill sebagai fungsi idempoten.

| Hal | Ketentuan |
|---|---|
| Alur manual | `creditnote:submit` (Admin/FM/Staf) buat/ubah/hapus draft & ajukan/tarik (staf hanya miliknya); `creditnote:approve` (Admin/FM) kembalikan (alasan), terbitkan dari DRAFT/SUBMITTED, batalkan. Terbit: kunci invoice → validasi ulang → PPN dihitung ulang → nomor dialokasikan dalam transaksi yang sama |
| Nilai & PPN | `amount` termasuk PPN, ≤ total − pembayaran bersih − nota kredit terbit lain. PPN kumulatif proporsional = pola `vatForPayment` dengan pembayaran bersih + nota kredit terbit dianggap "terlunasi" (rumus sama di trigger) |
| Tanggal | ≥ `S`, ≥ tanggal invoice, tidak di masa depan, buku terbuka; hanya invoice terbit |
| Refund | Refund ≥ `S` dan ≥ tanggal invoice → nota kredit TERBIT dalam transaksi refund (`amount = −(uang + PPh)`, `vat = −PPN`, tanggal & alasan refund). Pembalikan refund membatalkannya (`cancelPaymentId`, `cancelDate` = tanggal pembalikan) dan ditolak bila dibayar + nota kredit terbit lain akan melebihi total (`REFUND_REVERSAL_OVER_CREDIT`, juga di trigger). Constraint trigger `payments_credit_notes` (DEFERRED) menolak COMMIT yang melanggar. Angka kas refund tidak berubah |
| Tagihan | paid/balance/paymentStatus invoice TIDAK berubah. DTO invoice: `creditNoteAmount`, `balanceAfterCreditNote`, `settledByCreditNote`. Pembayaran baru ≤ sisa setelah nota kredit (service + trigger; tombol "Catat pembayaran", isian awal, dan pemilih invoice memakai sisa setelah nota kredit). Sebaran status dashboard tetap partisi (invoice lewat jatuh tempo yang selesai oleh nota kredit dihitung Belum dibayar/Sebagian). Invoice selesai oleh nota kredit keluar dari daftar/ringkasan jatuh tempo (filter OVERDUE, dashboard, lonceng, digest push, laporan jatuh tempo); laporan piutang menambah kolom "Nota Kredit" dan "Sisa setelah Nota Kredit" |
| Pagar DB | `credit_notes_check`: insert hanya DRAFT (atau ISSUED dari refund); transisi DRAFT↔SUBMITTED→ISSUED→CANCELLED; isi beku setelah diajukan; Σ nota kredit ≤ total & Σ PPN ≤ pajak; manual ≤ sisa & PPN persis; refund = cermin; batal refund hanya bersama pembalikannya. `credit_notes_delete_guard`: hanya draft dapat dihapus |
| Pintas kunci buku (P0-3, audit B-03) | flag sesi `fms.credit_note_backfill` saja **tidak** lagi melewati kunci buku kas: pintas hanya untuk nota kredit refund yang tanggalnya = tanggal refund-nya (batal: = tanggal pembalikan refund-nya) dan baris pembayaran itu sudah ada sebelum transaksi berjalan (`xmin` ≠ transaksi ini). Nota kredit manual tidak pernah memakai pintas (migrasi `20261215000100_p0_credit_note_backfill_gate` + `20261215000300_p0_credit_note_backfill_subxact` — syarat "sudah ada" = `age(xmin) > 0`, juga menolak SAVEPOINT; `CREATE OR REPLACE trg_credit_notes_check`) |
| Backfill | `backfill_refund_credit_notes()` (dipanggil migrasi, `npm run accrual:backfill-credit-notes`, WAJIB oleh wizard saldo awal WP-09); refund yang cerminnya akan membuat pembayaran bersih (akhir) + nota kredit > total, atau Σ PPN > pajak invoice (data lama "dibayar ulang setelah refund" / kelebihan bayar — refund itu tidak mengurangi tagihan) dilewati tanpa nota kredit — menjaga invarian dibayar + nota kredit ≤ total — dan tampil sebagai PERINGATAN `db:reconcile` untuk ditinjau akuntan (refund yang sudah dibalik tidak diperingatkan); backfill saat deploy dijalankan oleh migrasi 20261209 (bukan 20261208); `db:reconcile` memeriksa refund ≥ `S` tanpa nota kredit (galat), cermin refund, Σ ≤ total/pajak, nomor & penghitung |
| Mesin | Terbit & batal nota kredit pada hari yang sama diproses menurut urutan waktu sebenarnya (waktu terbit vs waktu batal), lalu sisa yang dipulihkan tanpa jadwal diakui di akhir hari — koreksi "batalkan lalu terbitkan ulang" tidak menggeser pendapatan antarbulan |
| Terbit | Penyetuju mengirim `expectedVersion` (versi yang dilihat) → draft yang diubah pembuatnya sesudahnya ditolak `VERSION_MISMATCH` |
| PDF | `CreditNotePdf.tsx` memakai kop/identitas/cap/tanda tangan invoice (companySnapshot); draft → watermark DRAFT tanpa nomor/cap/tanda tangan; batal → DIBATALKAN |
| Notifikasi | Lonceng `creditnote-submitted` (P0-5, audit B-12): pemegang `creditnote:approve`, SEMUA nota kredit DIAJUKAN termasuk ajuan pengguna itu sendiri (keputusan #87; nota kredit tidak mensyaratkan maker ≠ checker), href `/credit-notes?status=SUBMITTED`, tone amber (pola `bill-pending`) |
| Push | `creditnote.submitted` (P2, B-12): submitCreditNote mengantrekan push di transaksinya untuk pemegang `creditnote:approve` kecuali pengaju |
| Belum | ~~Notifikasi push `creditnote.submitted` (WP-11)~~ (selesai P2); tidak ada menu navigasi baru (tautan dari halaman Invoice) |

Uji: `tests/unit/creditnote-engine.test.ts` (hitung tangan pembatalan), `tests/integration/creditnote-round1.test.ts` (alur, batas, refund, SQL langsung, balapan, peran, PDF, I-1…I-5), `tests/integration/creditnote-round2.test.ts` (perbaikan review: pembalikan refund, PPN invoice sangat besar, expectedVersion, backfill data lama, partisi dashboard), `tests/e2e/credit-notes.spec.ts`.

**Jurnal penyesuaian akrual (WP-06)** — service `src/server/services/accrual-journals.ts`, fungsi murni `src/lib/accounting/accrual/adjustments.ts` (R6), migrasi `20261210000000_accrual_journals`, halaman `/accruals` (`journal:record`; tanpa menu navigasi baru — tautan dari halaman Jurnal basis akrual). Keputusan pimpinan 7 Des 2026: (1) OPENING mengikuti §5.3; (2) hanya akun penyesuaian; (3) pembalikan manual atas jurnal yang dibalik otomatis hanya sebelum tanggal 1 bulan berikutnya.

| Hal | Ketentuan |
|---|---|
| Penyimpanan | `accrual_journals` (nomor tampilan `JA-000001`, `kind` ACCRUED_EXPENSE \| ACCRUED_REVENUE \| OPENING \| OTHER, `entryType` ENTRY/REVERSAL, `reversesId` unik, `autoReverse`, `templateId?`, `requestKey/Hash`, `duplicateOverrideReason`) + `accrual_journal_lines`. Tabel jurnal kas tidak disentuh; `loadGl` tidak membacanya → buku kas tidak bergerak 1 rupiah |
| Akun | Hanya akun penyesuaian: pendapatan/beban (kecuali 4-1900), 1-1310, 2-1400. Akun kas/bank selalu ditolak (kunci bersama `coa_cash_mapping`). ACCRUED_EXPENSE wajib Cr 2-1400; ACCRUED_REVENUE wajib Dr 1-1310; OPENING hanya Dr beban / Cr 2-1400 |
| Tanggal | ≥ `S`; tidak di masa depan; OPENING = `S` dan selalu `autoReverse`; buku terbuka (`booksLockedThrough`, service + trigger `accrual_journals_books_lock`) |
| Pembalik otomatis | Diturunkan mesin tanggal 1 bulan berikutnya (sumber `ACCRUAL_JOURNAL`, `sourceId` `<id>:balik`); bawaan aktif untuk ACCRUED_* & OPENING, nonaktif untuk OTHER |
| Pembalikan manual | `expense:void` + `journal:record`, alasan ≥ 5 karakter, sekali saja, cermin persis; bertanggal hari ini (OPENING: `S`); jurnal yang dibalik otomatis hanya sebelum tanggal 1 bulan berikutnya (`409 ALREADY_AUTO_REVERSED`) |
| Anti-ganda | ID permintaan wajib di API (kirim ulang aman, `REQUEST_KEY_MISMATCH`); jurnal serupa → `DUPLICATE_SUSPECTED` (`TEMPLAT_SUDAH_DICATAT` templat sama bulan sama, `REFERENSI_SAMA`, `ISI_SAMA` ±7 hari, `SALDO_AWAL_AKUN_SAMA` untuk OPENING) |
| Templat | `accrual_templates` (nama unik tanpa beda huruf besar/spasi, jenis tetap, akun beban/pendapatan sesuai jenis, perkiraan nominal, aktif). Tidak dihapus — dinonaktifkan; perubahan memakai `expectedVersion` dan tercatat di audit. `accrualTemplatesNotRecorded(db, "YYYY-MM")` = templat aktif tanpa jurnal ENTRY aktif bertemplat itu pada bulan tsb (dipakai `/accruals`, kelak daftar periksa tutup buku WP-10) |
| Materialitas | Total < `ACCRUAL_MATERIALITY` → peringatan lunak "di bawah batas materialitas; boleh dicatat sebagai pengeluaran kas saat dibayar" (form, templat, DTO `belowMateriality`), tidak diblokir |
| Hak akses | K-14: mencatat, membalikkan, dan mengelola templat hanya Admin & Finance Manager (`journal:record`; pembalikan juga `expense:void`; halaman `/accruals`, API `/api/finance/accrual-journals*` dan `/api/finance/accrual-templates*`). Staf **boleh membaca** jurnal manual dan jurnal penyesuaian akrual di Buku Jurnal (`finance:view`; basis akrual, sumber "Jurnal penyesuaian akrual"), **tidak boleh mencatat** |
| Pagar DB | append-only; `accrual_journals_check` (S aktif, tanggal, OPENING, pembalikan sejenis/sekali/tidak mendahului/sebelum pembalik otomatis); `accrual_journal_lines_check` (akun); `accrual_journal_lines_balanced` & `accrual_journals_has_lines` (DEFERRED: seimbang, ≥ 2 baris, cermin persis, kaki wajib per jenis); `accrual_templates_check`; trigger baru `coa_zz_accrual_journal_freeze` (kode/jenis/seksi akun yang dipakai dibekukan) & `cash_accounts_zz_accrual_journal` (akun yang dipakai tidak dapat dipetakan ke kas/bank) |
| Saldo awal | `result.opening.accruedExpenses` meringkas OPENING aktif untuk wizard WP-09 |
| Rekonsiliasi | `db:reconcile`: seimbang/≥ 2 baris, cermin pembalikan, akun terlarang/kas, tanggal vs `S`, pembalikan setelah pembalik otomatis |

Uji: `tests/unit/accrual-journal-engine.test.ts` (hitung tangan + fuzz 400 skenario: model bayangan per akun, buku kas identik, I-1…I-5, selisih laba tak terjelaskan 0), `tests/integration/accrual-journals.test.ts` (buku nyata, validasi, anti-ganda, pembalikan, kunci buku, templat, SQL langsung), `role-matrix.test.ts`, `tests/e2e/accrual-journals.spec.ts`.

**Tagihan pemasok & utang usaha (WP-07)** — service `src/server/services/vendor-bills.ts`, fungsi murni `src/lib/accounting/accrual/bills.ts` (R7, R8, R0 tagihan pembuka, I-6), migrasi `20261211000000_vendor_bills`, halaman `/bills`, `/bills/[id]`, `/bills/vendors` (tanpa menu navigasi baru — tautan dari Pengeluaran dan halaman Jurnal basis akrual). Keputusan pimpinan 7 Des 2026: (1) kunci buku kas tidak berlaku untuk tagihan/tautan — yang berlaku kunci buku akrual (WP-10); (2) baris tagihan hanya akun BEBAN; (3) PPN tagihan pembuka pro-rata atas sisa; (4) staf boleh menarik tagihannya yang menunggu, Koreksi rekonsiliasi bank ditolak untuk entri yang tertaut, bukti tagihan tidak dipakai ulang sebagai bukti bayar, tautan hanya ke tagihan disetujui, tagihan biasa hanya dibayar entri bertanggal ≥ tanggal tagihan.

| Hal | Ketentuan |
|---|---|
| Penyimpanan | `vendors` (nama unik setelah normalisasi badan usaha, NPWP/email sama → konfirmasi), `vendor_bills` (nomor tampilan `TP-000001`, `billNumberKey` ternormalisasi, `isOpening` = `billDate < S`, status PENDING/APPROVED/REJECTED/CANCELLED, `total` = Σ baris + PPN), `vendor_bill_lines` (1–20 baris akun beban), `vendor_bill_payments` (tautan entri kas keluar ↔ tagihan, unik per pasangan). Tabel kas tidak berubah; `loadGl` tidak membaca tabel ini → buku kas tidak bergerak 1 rupiah |
| Alur | `bill:record` (Admin, FM, Staf) mencatat; pencatat dengan `bill:approve` (Admin, FM) → langsung berlaku (approver = pencatat); Staf → menunggu, disetujui/ditolak FM/Admin lain (maker ≠ checker). Staf menarik miliknya yang menunggu (→ CANCELLED). Batal tagihan disetujui = `bill:approve`, hanya tanpa pembayaran hidup (`BILL_HAS_PAYMENTS`), bertanggal maks(hari ini, tanggal tagihan) |
| Validasi | tanggal tagihan ≤ hari ini; jatuh tempo ≥ tanggal tagihan (kosong = tanggal tagihan); akun baris BEBAN aktif, bukan sistem/terpetakan ke kas; bukti wajib bila total > Rp1.000.000 (berkas milik pencatat); `S` wajib terisi |
| Anti-ganda | ID permintaan wajib di API (kirim ulang aman, `REQUEST_KEY_MISMATCH`); nomor tagihan sama (huruf/tanda baca diabaikan) dari pemasok yang sama → `409 BILL_NUMBER_EXISTS`; nilai sama ±7 hari → `409 DUPLICATE_SUSPECTED` (`SIMILAR_BILL`), lanjut dengan alasan ≥ 5 karakter |
| Pembayaran | "Bayar tagihan" = entri kas keluar biasa (lawan = salah satu akun baris) + tautan senilai entri dalam transaksi yang sama (anti-ganda entri kas berlaku; Staf → entri menunggu). "Tautkan entri yang sudah ada": Staf hanya entri miliknya yang menunggu, FM/Admin entri mana pun; Σ tautan per entri ≤ nominal entri; bukti tagihan ditolak sebagai bukti pembayaran (juga entri lama yang membawanya). Entri menunggu **mencadangkan** sisa; ditolak/ditarik melepaskannya (tautan entri yang ditarik ikut terhapus). Nominal tautan ≤ kapasitas pada tanggal entri: Σ tautan yang berlaku pada tanggal mana pun ≥ tanggal entri — termasuk tautan yang entrinya dibalik kemudian, pada rentang [tanggal entri, tanggal pembalikan) — tidak boleh melebihi total |
| Mesin | R7: Dr beban per baris + Dr 1-1410 / Cr 2-1100 pada `billDate`; batal = cermin pada tanggal batal. R8: kaki lawan entri tertaut dipecah (sisa tak tertaut tetap beban, bagian tertaut Dr 2-1100), pembalik entri = cermin (tagihan terbuka lagi sejak tanggal pembalikan). Tagihan pembuka: sisa per `S−1` → saldo awal Cr 2-1100, Dr 1-1410 (PPN pro-rata sisa, sisa terbesar), Dr 3-2100; batal ≥ `S` menghapus total yang masih terbuka terhadap 3-2100. Tautan dengan entri menunggu/ditolak tidak dibukukan |
| Laporan | `payables` "Utang Usaha & Umur Utang" (per tanggal; kolom dibayar/sisa/hari terlambat; umur Belum jatuh tempo, 1–30, 31–60, 61–90, > 90 hari; pemeriksaan silang Σ sisa = saldo 2-1100). Neraca akrual menambah baris I-6 (2-1100 buku besar vs sub-buku tagihan) |
| Notifikasi | Lonceng `bill-pending` (`bill:approve`, tanpa milik sendiri) dan `bill-overdue` (`finance:view`, nilai sisa) |
| Rekonsiliasi bank | Koreksi kategori ditolak untuk entri yang tertaut (`409 ENTRY_LINKED_TO_BILL`); baris entri dikunci sebelum diperiksa agar penautan serentak tidak lolos |
| Pagar DB | `vendors_guard` (tidak dihapus), `vendor_bills_insert_check` / `vendor_bills_guard` (S aktif, tanda pembuka, status awal, maker ≠ checker, transisi, isi beku, batal tanpa pembayaran hidup, tidak dihapus), `vendor_bills_lines_total` + `vendor_bill_lines_total_recheck` (DEFERRED: ada baris, Σ baris + PPN = total — diperiksa ulang juga bila baris disisipkan kemudian), `vendor_bill_lines_check` / `_append_only` (akun BEBAN, baris hanya bersama tagihannya), `vendor_bill_payments_insert_check` / `_guard` (tagihan disetujui, entri keluar menunggu/disetujui belum dibalik, akun baris, tanggal, Σ hidup ≤ total, Σ per entri ≤ nominal, append-only kecuali cascade entri ditarik), `coa_zz_vendor_bill_freeze` |
| Rekonsiliasi | `db:reconcile`: Σ baris + PPN = total, akun baris, tanda pembuka vs `S`, maker = checker, bukti > Rp1 jt, tautan tidak sah, Σ tautan per entri, Σ hidup per tagihan, Σ berlaku pada setiap tanggal ≤ total, tautan hidup pada tagihan bukan APPROVED |
| Belum | Kompensasi 1-1410 ke 2-1210 (masa PPN); PPh 23 dipotong (sementara: catat bruto, setoran pajak terpisah); pembelian aset secara kredit. Kunci buku akrual untuk tagihan & tautan: WP-10. Tagihan pembuka beku setelah saldo awal akrual dikunci (WP-09); push notifikasi (WP-11) |

Uji: `tests/unit/accrual-bills.test.ts` (hitung tangan + fuzz 600 skenario: model bayangan per akun, buku kas identik, I-1…I-6), `tests/integration/vendor-bills.test.ts` (buku nyata, laporan, pembalikan, pembuka, validasi, anti-ganda, cadangan, balapan, Koreksi, lonceng, SQL langsung), `role-matrix.test.ts`, `tests/e2e/vendor-bills.spec.ts`.

**Beban dibayar di muka (WP-08)** — service `src/server/services/prepaid.ts`, fungsi murni `src/lib/accounting/accrual/prepaid.ts` (R9, R0 sisa pembuka, `expectedPrepaid`), I-6 1-1500 di `invariants.ts`, migrasi `20261212000000_prepaid_schedules`, dialog `src/components/prepaid-forms.tsx`. Keputusan pimpinan 7 Des 2026 (WP-08):

| Hal | Ketentuan |
|---|---|
| Penyimpanan | `prepaid_schedules` append-only per entri kas (`seq` 1, 2, …; terbaru berlaku): `coverageStart/End` (inklusif, ≤ 1.096 hari), `amount` (≤ nominal entri; kosong = seluruh entri), `effectiveFrom`, `reason` (wajib ≥ 5 karakter untuk `seq > 1`). Tabel kas tidak berubah; `loadGl` tidak membaca tabel ini → buku kas tidak bergerak 1 rupiah |
| Syarat | Entri kas biasa keluar (`ENTRY`/`OUT`), menunggu atau disetujui, belum dibalik, lawan akun BEBAN; `S` terisi. Jadwal pertama: akhir manfaat > akhir bulan pembayaran dan ≥ `S`; awal manfaat boleh sebelum tanggal bayar (catch-up). Entri < `S` boleh (sisa per `S−1` → saldo awal) — tetap dapat diubah sampai WP-09 mengunci saldo awal (`prepaidOpeningLocked`) |
| Isian | Form pengeluaran: bila buku akrual aktif dan nominal ≥ Rp500.000 (`ACCRUAL_MATERIALITY`) → pertanyaan wajib "Apakah pembayaran ini untuk manfaat lebih dari 1 bulan?" (Ya → periode + nominal opsional), satu transaksi dengan entri (ID permintaan mencakup jadwal). Di bawah batas: lewat aksi baris "Jadwal prabayar" (peringatan lunak) |
| Hak | Staf: hanya entri miliknya yang menunggu; FM/Admin: entri mana pun (langsung berlaku, audit `prepaid.create`/`prepaid.change`). Pengubah mengirim `expectedSeq` yang dilihatnya (kirim ulang isi sama = aman; berbeda → `409 PREPAID_CHANGED`); penyetuju mengirim `prepaidSeq` (tanpa = 0; berbeda → `409 PREPAID_CHANGED` — entri berjadwal tidak lolos dari klien lama/API tanpa urutan). Galat nominal jadwal berkunci `prepaidAmount` |
| Mesin (R9) | Pada tanggal bayar: kaki lawan entri dipecah — bagian jadwal Dr 1-1500, sisa entri tetap beban; bagian manfaat yang sudah lewat (awal manfaat < tanggal bayar) langsung beban (catch-up). Lalu satu jurnal per bulan `PREPAID_AMORTIZATION` Dr beban entri / Cr 1-1500 dengan rumus harian §5.1 (⌊sisa × hari segmen / sisa hari⌋, segmen terakhir mengambil semua). Jadwal baru berlaku sejak `prepaidEffectiveFrom` = max(tanggal entri, kunci akrual + 1) (WP-10; tanpa bulan beku = ganti rencana sejak tanggal entri); bila nominal baru < yang sudah dibebankan → selisih disesuaikan (`~adj`), "hentikan" = akhir manfaat lebih awal. Entri menunggu/ditolak tidak dibukukan |
| Pembalikan | Pada tanggal pembalikan R: segmen yang memuat R tidak dibukukan; pembalik entri = Cr 1-1500 sisa + Cr beban bagian yang sudah dibebankan. Jadwal baru pada entri yang dibalik ditolak; Koreksi rekonsiliasi bank ditolak (`409 ENTRY_HAS_PREPAID`) |
| Eksklusif | Satu entri tidak boleh berjadwal prabayar sekaligus tertaut tagihan pemasok (service `ENTRY_HAS_PREPAID` / `ENTRY_LINKED_TO_BILL`, trigger dua arah, mesin, `db:reconcile`); entri berjadwal tidak tampil sebagai entri yang dapat ditautkan |
| Laporan | `prepaid-expenses` "Beban Dibayar di Muka" (per tanggal; per entri: dijadwalkan, sudah dibebankan, sisa, amortisasi berikutnya; pemeriksaan silang Σ sisa = saldo 1-1500). Neraca akrual menambah baris I-6 1-1500. Lencana "Prabayar" di daftar pengeluaran |
| Invarian I-6 (1-1500) | saldo 1-1500 = Σ sisa jadwal; tidak ada baris 1-1500 dari sumber lain; per entri GL = jejak mesin; sisa tidak pernah negatif dan 0 setelah manfaat berakhir/entri dibalik |
| Pagar DB | `prepaid_schedules_insert_check` (S, entri dikunci, jenis/status/akun BEBAN, nominal, tidak tertaut tagihan, `seq` berurutan, aturan jadwal pertama, `effectiveFrom`), CHECK (`seq`, nominal, periode, ≤ 1.095 hari selisih, alasan), `prepaid_schedules_guard` (append-only; hapus hanya ikut entri yang ditarik), `vendor_bill_payments_zz_prepaid_check`, `coa_zz_prepaid_freeze` |
| Rekonsiliasi | `db:reconcile` (butir 7d): jadwal pada entri bukan pengeluaran ke akun beban; nominal > entri / periode tidak sah / > 1.096 hari; urutan berlubang; aturan berlaku (urutan 1 = tanggal entri, akhir manfaat > akhir bulan entri dan ≥ `S`, perubahan ≥ tanggal entri); entri tertaut tagihan sekaligus berjadwal; jadwal dicatat setelah entrinya dibalik |
| Periode beku | WP-10: jadwal pertama untuk entri bertanggal ≤ kunci akrual ditolak; perubahan berlaku sejak hari setelah kunci akrual, nominal baru ≥ bagian yang sudah dibebankan |

Uji: `tests/unit/accrual-prepaid.test.ts` (hitung tangan + fuzz 600 skenario dengan model bayangan independen), `tests/integration/prepaid.test.ts` (buku nyata, laporan, pembalikan, pembuka, validasi, anti-ganda, hak, eksklusif tagihan, balapan, Koreksi, SQL langsung), `role-matrix.test.ts`, `tests/e2e/prepaid.spec.ts`.

**Saldo awal akrual (WP-09)** — service `src/server/services/accrual-opening.ts` (+ `accrual-opening-lock.ts`), migrasi `20261213000000_accrual_opening`, halaman `src/app/(app)/accruals/opening/page.tsx`, dialog `src/components/accrual-opening-forms.tsx`. Keputusan pimpinan 8 Des 2026: RENCANA WP-09.

| Hal | Ketentuan |
|---|---|
| Wizard | `/accruals/opening` (`finance:view`; Staf hanya-baca). Bagian 1–9: pindahan buku kas per `S−1`, piutang per invoice (+ jurnal manual kas < `S` yang menyentuh 1-1300/2-1100, dikonfirmasi satu per satu saat kunci), inventarisasi program (filter belum berperiode / berdiferensi / semua), uang muka pelanggan, tagihan pemasok pembuka, beban masih harus dibayar pembuka (jurnal `OPENING`), prabayar pembuka, ringkasan neraca kas vs akrual + selisih ekuitas per pos, daftar syarat. Selalu dihitung ulang (pratinjau) sampai dikunci |
| Syarat kunci (semua WAJIB) | periode kas `S−1` tertutup; neraca saldo kas per `S−1` = foto tutup buku (hash `hashTb`); tidak ada tagihan pembuka / entri kas < `S` berjadwal prabayar yang menunggu; neraca akrual per `S` seimbang; pemeriksaan silang kas, piutang, utang usaha, prabayar. Plus pernyataan FM: inventarisasi lengkap, konfirmasi tiap jurnal manual, "tidak ada" untuk bagian 5–7 yang kosong |
| Kunci | `POST …/lock`: jalankan backfill nota kredit refund, `books_lock` (bersama) → `accrual_opening` (eksklusif), hitung ulang, bandingkan `expectedHash` (berubah → `409 OPENING_CHANGED`), syarat gagal → `409 CHECKS_FAILED`; simpan foto (versi, `S`, `cashTbHash`, ekuitas per bagian, total, neraca saldo `ACCRUAL_OPENING`) + sha256 (JSON kanonis); audit `accrual.opening.lock` |
| Buka kembali | `POST …/reopen` (alasan ≥ 5; audit `accrual.opening.reopen`): baris diberi `reopenedAt`, kunci ulang = baris baru. Hanya bila belum ada bulan akrual yang dibekukan (WP-10: service → `409`, trigger `accrual_openings_zz_period_snapshots`); buka kembali periode-periodenya dulu dari yang terakhir |
| Beku setelah kunci (trigger) | `accrualStartDate`; buka kembali periode kas < `S`; rencana pengakuan yang berlaku < `S` untuk invoice < `S`; jurnal akrual `OPENING` (tidak lagi ikut kunci buku kas — keputusan 3); tagihan pembuka baru / keputusan atas yang menunggu; tautan bayar & jadwal prabayar pada entri < `S`. Pesan seragam "Saldo awal akrual sudah dikunci: … (buka kunci saldo awal akrual dulu)" → `409`. Membatalkan tagihan pembuka yang sudah disetujui tetap boleh (dibukukan pada tanggal batal ≥ `S`) |
| Baris jurnal akrual | Migrasi `20261213000100_accrual_journal_lines_same_tx`: baris hanya dapat disisipkan pada transaksi yang membuat kepalanya (pola baris tagihan WP-07) — menutup jalur SQL langsung menambah baris seimbang ke jurnal `OPENING` setelah kunci atau ke jurnal bertanggal ≤ kunci buku |
| Inventarisasi | `POST …/inventory` (`revenue:reschedule`): baris tanpa rencana → seq 1 `effectiveFrom` = tanggal invoice; baris < `S` yang sudah berencana → seq berikutnya dengan `effectiveFrom` = tanggal invoice (koreksi mundur, alasan wajib, hanya sebelum kunci); baris ≥ `S` yang sudah berencana → ubah jadwal biasa. Invoice < `S` batal pada/setelah `S` boleh. Baris < `S` tanpa periode = program selesai 2026 |
| Impor CSV | `POST …/import/preview` lalu `POST …/import` (sama persis + `requestKey`; kirim ulang = jawaban yang sama, kunci dipakai untuk isi lain → `409 REQUEST_KEY_MISMATCH`, keputusan #93). Format §10 RENCANA (pemisah `;`). G0-1 → inventarisasi; G0-3 → tagihan pembuka (digabung per pemasok + nomor; pemasok baru setelah dikonfirmasi; satu bukti daftar bertanda tangan); G0-4 → satu jurnal `OPENING` per baris (Dr akun / Cr 2-1400); G0-5 → jadwal prabayar pada entri kas yang cocok (pilih bila lebih dari satu kandidat). Izin: G0-1 `revenue:reschedule`, lainnya `accrual:open` |
| Rekonsiliasi | `db:reconcile` butir 10: kunci berlaku vs `accrualStartDate`, periode `S−1` tertutup, `cashTbHash` vs foto tutup buku, total utang pembuka vs hitung ulang SQL, dan hitung ulang penuh lewat mesin (`verifyAccrualOpening`) |

Uji: `tests/integration/accrual-opening.test.ts` (hitung tangan, Staf hanya-baca, inventarisasi, batal setelah `S`, kunci/beku/buka/kunci ulang, pernyataan "tidak ada", foto diubah lewat SQL → `db:reconcile` gagal, balapan, impor G0-1/3/4/5), `role-matrix.test.ts`, `tests/e2e/accrual-opening.spec.ts`.

**Tutup buku akrual (WP-10)** — service `src/server/services/accrual-periods.ts` (daftar periksa, foto, aksi bekukan, verifikasi) + `accrual-period-lock.ts` (kunci akrual untuk pencatat), `periods.ts` (tutup/buka kembali gabungan), migrasi `20261214000000_accrual_period_close`, halaman `/closing`, dialog `src/components/closing-forms.tsx`. Keputusan pimpinan 8 Des 2026: RENCANA WP-10.

| Hal | Ketentuan |
|---|---|
| Foto | `accounting_period_accrual_snapshots` (append-only): `year, month, source` (`CLOSE` = bersama tutup buku, `FREEZE` = dibekukan menyusul), `openingId` (kunci saldo awal yang berlaku), foto (neraca saldo akrual per akhir bulan, total, neraca ringkas, pendapatan & laba bulan itu), `snapshotHash` = `hashTb(akhir bulan, neraca saldo)` (rumus foto kas, `period-hash.ts`), peringatan yang diakui, catatan/alasan, `supersededAt/By`. Satu foto berlaku per bulan (indeks unik parsial). Tabel `accounting_periods` tidak diubah |
| Kunci akrual | `accrual_locked_through()` = akhir bulan foto berlaku terakhir; selalu ≤ kunci buku kas (foto hanya untuk bulan yang kasnya CLOSED; buka kembali kas menonaktifkan fotonya lewat trigger `accounting_periods_zz_accrual_supersede`). `accrualStartDate` tidak dapat diubah dan kunci saldo awal tidak dapat dibuka selama ada foto berlaku |
| Pagar beku | `accrual_freeze_guard(tanggal, apa)` (kunci bersama `books_lock`, lalu banding kunci akrual) dipanggil trigger `*_yy_accrual_period`: rencana pengakuan (seq 1 → tanggal invoice; perubahan → max(berlaku sejak, tanggal invoice)), nota kredit (terbit → tanggal nota; batal → tanggal batal), tagihan (sisip & setujui → tanggal tagihan; batal yang disetujui → tanggal batal), tautan bayar (tanggal entri kas), prabayar (seq 1 → tanggal entri; perubahan → max(berlaku sejak, tanggal entri)), jurnal akrual non-`OPENING` (tanggal jurnal), pembatalan invoice terbit (max(tanggal batal WIB, tanggal invoice); migrasi `20261214000100_accrual_period_close_hardening` — jalur ini tidak dijaga kunci buku kas, dan lewat aplikasi selalu bertanggal hari ini sehingga hanya SQL langsung / balapan tengah malam yang ditolak; tanggal batal dihitung di WIB `Asia/Jakarta` seperti trigger WP-09 — `APP_TIMEZONE` harus tetap `Asia/Jakarta`). Pesan "Buku akrual sudah ditutup sampai …" → `422`. Service memeriksa lebih dulu (`assertAccrualPeriodOpen`, pesan per kolom). Jalur buku kas cukup dijaga kunci buku kas (selalu ≥ kunci akrual) |
| Tanggal berlaku perubahan | Ubah jadwal program: max(`S`, kunci akrual + 1). Ubah jadwal prabayar: max(tanggal entri, kunci akrual + 1); nominal baru < bagian yang sudah dibebankan sebelum tanggal itu → `422` (kolom `prepaidAmount`). Jadwal prabayar pertama, tagihan, tautan, inventarisasi seq 1 bertanggal ≤ kunci → `422` |
| Daftar periksa (id `accrual-…`) | Bulan ≥ `S`. Saldo awal belum dikunci → hanya PERINGATAN `accrual-opening` (kas boleh tutup dulu). Bulan kas sebelumnya tertutup tetapi belum dibekukan → WAJIB `accrual-previous` gagal. Selain itu WAJIB: buku akrual dapat dimuat (`accrual-ledger`), I-1/I-2/I-3/I-6 per akhir bulan (`accrual-invariants`, pemeriksa `checkCrossInvariants` yang sama dengan neraca & kunci saldo awal — B-06), foto bulan sebelumnya masih cocok (`accrual-snapshots`), saldo awal akrual dihitung ulang masih sama dengan hash saat dikunci (`accrual-opening-hash`, B-08: dari buku yang sudah dimuat; bila berbeda dihitung ulang dari buku per S), tidak ada tagihan `PENDING` / nota kredit `SUBMITTED` ≤ akhir bulan (`accrual-pending`); PERINGATAN: program ≥ Rp500.000 yang berlangsung di bulan itu (`accrual-programs`), templat akrual belum dicatat (`accrual-templates`), pernyataan program belum diinvoice (`accrual-uninvoiced`, selalu diakui), tagihan jatuh tempo belum lunas (`accrual-bills-due`), I-4 uang muka (`accrual-i4-advances`), I-5 kekekalan pendapatan (`accrual-i5-deferred`), I-7 jembatan laba bulan itu (`accrual-i7-bridge`), I-8 sub-buku PPN keluaran bulan itu (`accrual-vat-subledger`, R6-A1), selisih PPN setelah nota kredit > Rp1 pada invoice lunas bulan itu (`accrual-vat-residual`, R6-A5) — keputusan #88 |
| Tutup buku | `POST /api/finance/periods/close` (satu transaksi, `books_lock` eksklusif): syarat WAJIB kas + akrual; foto kas seperti sebelumnya (pengakuan non-`accrual-`) + foto akrual `CLOSE` (pengakuan `accrual-`). Trigger tertunda `accounting_periods_zz_accrual_required` menolak menutup bulan ≥ `S` tanpa foto akrual selama saldo awal terkunci (bulan sebelumnya belum dibekukan → foto tidak dapat dibuat → penutupan ditolak) |
| Bekukan menyusul | `GET /api/finance/periods/accrual-checklist`, `POST /api/finance/periods/accrual-freeze` (`books:lock`; alasan 5–300; berurutan; kas bulan itu CLOSED; saldo awal terkunci): foto `FREEZE`, audit `period.accrual_freeze`. Buku kas tidak berubah |
| Buka kembali | `reopenPeriod` seperti sebelumnya (hanya periode terakhir); foto akrual bulan itu ditandai tidak berlaku oleh trigger; audit mencatat hash foto akrual lama. Foto tidak pernah dihapus/diubah selain penanda itu |
| Halaman | `/closing`: panel buku akrual (mulai, beku sampai, status saldo awal), kolom "Buku akrual" (dibekukan / foto cocok / berubah / belum dibekukan), tombol "Bekukan buku akrual"; dialog tutup buku mengelompokkan daftar periksa kas & akrual |
| Rekonsiliasi | `db:reconcile` butir 11: foto berlaku tanpa periode kas CLOSED, tidak berurutan dari bulan `S`, tanpa kunci saldo awal yang berlaku; bulan ≥ `S` ditutup SETELAH kunci saldo awal yang berlaku tanpa foto; isi foto ↔ hash; hitung ulang mesin akrual ↔ hash (`verifyAccrualSnapshots`). Bulan kas yang ditutup SEBELUM kunci tanpa foto akrual SAH (keputusan 1). Halaman Tutup Buku menandai foto "berubah" bila buku akrual tidak dapat dihitung ulang |

Uji: `tests/integration/accrual-period-round1.test.ts` (hitung tangan, satu tombol, bekukan menyusul, pagar layanan, buka kembali, peran, pemetaan HTTP, foto diubah → `db:reconcile`), `accrual-period-round2.test.ts` (SQL langsung ke setiap pagar & foto, balapan tutup/bekukan vs pencatat), `accrual-period-round3-fuzz.test.ts`, `role-matrix.test.ts`, `tests/e2e/accrual-period-close.spec.ts`.

**Buku & laporan akrual (WP-04)** — pemuat `src/server/services/accrual-ledger.ts`, susunan baris bersama `statement-rows.ts` (dipakai juga laporan basis kas, keluarannya tidak berubah), rekonsiliasi laba murni `src/lib/accounting/accrual/bridge.ts`:

| Hal | Ketentuan |
|---|---|
| Pemuat | `loadAccrualGl(upTo)`: satu snapshot `REPEATABLE READ` — `loadGl(upTo)` (tidak diubah) + `invoiceId` pembayaran + SEMUA invoice yang pernah terbit beserta rencana pengakuannya → `deriveAccrual`. Akun sistem akrual tidak ada → konflik. Baris akrual dapat bertanggal setelah `upTo` (jadwal pengakuan): setiap laporan menyaring per tanggal |
| Tanggal | `accrualStartDate` kosong → `409` "Buku akrual belum diaktifkan"; tanggal akhir < `S` → `422` **"Buku akrual dimulai 1 Januari 2027."** (tanggal dibentuk dari `S`). Tanggal awal < `S` (laba rugi, buku besar, rekonsiliasi laba) dipotong ke `S` dengan keterangan di deskripsi |
| Parameter `basis` | Tanpa `basis` = respons lama **byte per byte** (JSON, CSV, Excel, PDF, buku kas akun, buku jurnal — dibuktikan baseline `report-accrual-round2-nobasis` yang direkam sebelum WP-04). `basis=cash` eksplisit = laporan yang sama dengan penafian diawali "Laporan Manajemen — Basis Kas (internal)." (judul kartu tetap "(Basis Kas)"). `basis=accrual`: judul "… (Basis Akrual)", penafian "Laporan Keuangan — Basis Akrual (SAK EMKM). Belum dilengkapi Catatan atas Laporan Keuangan." Arus kas mengabaikan `basis` |
| Laporan khusus akrual | `profit-bridge`, `deferred-revenue`, `customer-advances` (lewat `GET /api/finance/statements/:type`, selalu basis akrual; `basis=cash` ditolak `422`) |
| Pembanding | Laba rugi & neraca: kolom pembanding = laporan biasa pada rentang pembanding dari snapshot yang sama. Rentang pembanding seluruhnya sebelum `S` → sel "tidak tersedia" (selisih & % kosong); sebagian sebelum `S` → dipotong ke `S`, label "(sebagian: …)" |
| Neraca akrual | Ditambah "Pemeriksaan silang buku akrual": kas & bank akrual vs buku kas (per akun, I-1) dan piutang 1-1300 vs sub-buku invoice (I-3) — selisih harus 0 |
| Rekonsiliasi laba (I-7) | laba akrual − laba kas (keduanya `glIncome`) = Σ mutasi akun neraca akrual − kas (tanpa jurnal saldo awal R0) atas 1-1300, 1-1310, 1-1500, 2-1300, 2-1310, 2-1100, 2-1400, PPN/PPh (2-1210, 1-1400, 1-1410), R3c (3-2100, termasuk pembatalan tagihan pemasok pembuka). Akun neraca lain yang berbeda dicantumkan; "Selisih tidak terjelaskan (harus 0)". B-07: rincian informatif ember 3-2100 (R3c sebelum saldo awal akun / pembalikan salah catat / pembatalan tagihan pembuka / sisa koreksi periode lalu / sumber lain) dan pajak per sumber; pemeriksa `checkProfitBridge` (I-7) |
| Sub-buku PPN (I-8, R6-A1) | `vatSubledger`/`checkVatSubledger` (invariants.ts): mutasi 2-1210 buku akrual per sumber (ACCRUAL_OPENING per bagian `opening:transfer`/`receivable`/`advance`) dibanding ekspektasi dari MASUKAN — R1 −pajak terbit; R4 ±PPN nota kredit terbit/batal; R5 pajak − PPN nota kredit aktif − PPN yang selesai di saldo awal (#89); R3c PPN pembalik salah catat (#89); R0 pindahan buku kas per S−1, b1 −PPN belum dibayar, b3 +PPN uang muka yang dibukukan kas. **Tafsiran R6-A1 atas "sumber lain = 0":** baris 2-1210 dari entri kas / jurnal manual / transfer / saldo awal kas (setoran PPN, koreksi manual) = cermin baris buku kas yang sama (R10 menyalinnya apa adanya); sumber akrual lain (pengakuan, tagihan, prabayar, jurnal akrual) = 0. Entri tertaut tagihan / berjadwal prabayar **tidak** dikecualikan (review R6-A: R8/R9 hanya mengganti kaki lawan berakun beban, sehingga sisi buku I-8 = saldo penuh 2-1210 = baris neraca). Batas rancangan: I-8 menjumlah per sumber — salah atribusi antar-dokumen dalam sumber yang sama tidak terdeteksi. Toleransi 0: residu C-13 (#91) berasal dari PPN pembayaran buku KAS, bukan dari baris akrual. Pemakaian: daftar periksa tutup buku PERINGATAN `accrual-vat-subledger` (#88); `db:reconcile` butir 12 GALAT (S … hari ini); neraca akrual baris "PPN keluaran (2-1210) … / Selisih PPN keluaran (harus 0)" (ikut `ok`, bukan gerbang kunci saldo awal). Data yang dirusak lewat SQL dibaca mesin DAN ekspektasi sekaligus, sehingga I-8 menangkap salah POSTING (keluaran mesin), bukan data masukan yang salah — itu tugas diagnostik & trigger. |
| Pendapatan diterima di muka | Per baris invoice dengan sisa ≠ 0 per tanggal: nilai DPP, diakui, nota kredit/batal, sisa, periode program terkini, pengakuan berikutnya (tanggal & nilai); pemeriksaan silang Σ sisa = saldo 2-1300 |
| Uang muka pelanggan | Per invoice bertanggal > tanggal laporan yang sudah menerima pembayaran ≤ tanggal itu; pemeriksaan silang = saldo 2-1310 (I-4) |
| Buku jurnal & buku kas akun | `journal-book?basis=accrual` (sumber tambahan `ACCRUAL_OPENING`, `INVOICE_ISSUE`, `REVENUE_RECOGNITION`, `CREDIT_NOTE`, `INVOICE_CANCEL`; sumber akrual tanpa `basis=accrual` → `422`). `ledger?basis=accrual` = buku kas akun yang sama (I-1) setelah pemeriksaan tanggal |
| Pajak | Kartu "Utang PPN — buku akrual (2-1210)" (Ringkasan) dan tabel saldo akhir per masa buku kas vs buku akrual (tab PPN); masa sebelum `S` "tidak tersedia". Rekap PPN dua sisi lama tidak diubah |
| Hak akses | `finance:view` (Admin, Finance Manager, Staf hanya-baca) — RENCANA §7 |

Uji: `tests/integration/report-accrual-round1.test.ts` (hitung tangan, layar = CSV = Excel = PDF, pembanding, aturan tanggal), `report-accrual-round2-adversarial.test.ts` (data nakal, I-1…I-5 dari pemuat produksi,
pembanding acak, Staf = Finance, `S` dipindah), `report-accrual-round2-nobasis.test.ts` (tanpa `basis` = respons lama byte per byte), `tests/unit/accrual-bridge.test.ts` (hitung tangan, fuzz 1.000 skenario dengan
oracle sub-buku, uji mutasi), `role-matrix.test.ts`, `tests/e2e/accrual-reports.spec.ts`.

**Pengetatan pagar buku kas (WP-01)** — service (`journals.ts`, `cash-entries.ts`, aturan murni `src/lib/accounting/accrual/accounts.ts`) **dan** trigger database (`trg_journal_lines_check`,
`trg_cash_entries_counter_accrual`), hanya untuk INSERT baru:

| Aturan | Berlaku |
|---|---|
| Akun khusus akrual (1-1310, 1-1500, 2-1300, 2-1310, 2-1400, 4-1900) ditolak sebagai baris jurnal manual kas (termasuk jurnal saldo awal) | selalu |
| Akun khusus akrual ditolak sebagai akun lawan entri kas (juga bila penanda `manualEntry`/CHECK lama ditembus lewat SQL langsung) | selalu |
| 1-1300 Piutang Usaha & 2-1100 Utang Usaha ditolak pada jurnal manual kas bertanggal ≥ `accrualStartDate` (dikelola sub-buku invoice/tagihan) | bila `accrualStartDate` terisi |
| Jurnal lama dan **pembaliknya** tidak diperiksa (pola yang sama dengan akun cadangan 4-1100/1-1450/3-2200) | — |

`db:reconcile` memeriksa ulang ketiganya dalam SQL murni (baris yang menembus trigger terdeteksi). Uji: `tests/integration/accrual-foundation.test.ts` (service, SQL langsung, `db:reconcile`, uji mutasi
trigger), `tests/unit/accrual-accounts.test.ts`, `tests/integration/cash-golden.test.ts`.

### 10m-2. Salinan pemasok (K-14) dan pengujian konfigurasi produksi (B-18)

* **Salinan nama/NPWP pemasok (K-14, #81):** `vendor_bills.vendorNameSnapshot/vendorNpwpSnapshot` diisi trigger `vendor_bills_zzz_vendor_snapshot`
  saat tagihan disetujui (`approvedAt` terisi; baris pemasok dikunci `FOR SHARE`), tidak dapat diubah sesudahnya (CHECK `vendor_bills_vendor_snapshot_shape`).
  Tampilan tagihan, pencarian, laporan utang usaha, dan wizard saldo awal memakai salinan; tagihan belum disetujui memakai data pemasok terkini.
  `updateVendor`: nama/NPWP pemasok yang punya tagihan disetujui (termasuk yang kemudian dibatalkan) hanya `bill:approve` (FM/Admin); Staf tetap
  boleh mengubah kontak. Migrasi mengisi salinan tagihan lama dengan data terkini — periksa dulu `scripts/sql/pra-deploy-k14-pemasok.sql`.
* **Konfigurasi produksi (B-18):** `npm run test:prod-config` (job CI `test-prod-config`) menjalankan suite integrasi lama dengan
  `TEST_ACCRUAL_START` (fixture mengisi `accrualStartDate` dan periode program baris invoice), sehingga semua transaksi uji ≥ S. File yang dikecualikan
  beserta keputusan yang mendasarinya tercantum di `scripts/test-prod-config.sh` (WP-10 keputusan 1, K-5/#72, K-11, K-9/K-10, WP-03; golden test kas
  tetap dijaga job biasa). **E2E lama dengan S aktif:** `npm run test:e2e:prod-config` (langkah di job `test-prod-config`) — `E2E_ACCRUAL_START`
  (bawaan `today` = hari ini WIB) membuat global-setup mengisi `accrualStartDate` sehingga data demo seed menjadi riwayat pra-S dan transaksi uji ≥ S.
  Spesifikasi buku akrual yang mengatur S sendiri (`accrual-*`, nota kredit, prabayar, tagihan) dilewati di mode ini (`playwright.config.ts`) dan tetap
  dijalankan job `test`. Penyesuaian spesifikasi lama hanya aktif di mode ini (pengecualian §2.4 tercatat — RENCANA §2, keputusan #90): `withProgramPeriod` (periode program 1 hari =
  tanggal invoice, setara fixture integrasi, WP-03), jawaban "Tidak" pada pertanyaan prabayar (WP-08), `cashBasisUrl` (laporan default berbasis akrual
  sesudah S, WP-04 — spesifikasi buku kas meminta `basis=cash`). Temuan saat pertama dijalankan: kontras saklar basis aktif di tema gelap 1,14 (diperbaiki,
  `text-surface`); neraca saldo basis akrual belum menampilkan status "Seimbang" seperti basis kas — diperbaiki 16 Des 2026 (`ReportTable.balanced`, `tb-balance-status`).
* **Konfigurasi produksi — tiga mode (R6-B1, audit PR #6 B-18(c)):** (1) mode biasa (`npm run test:integration`, S kosong); (2) **S aktif**
  `npm run test:prod-config` (S = 2026-01-01, semua transaksi uji ≥ S); (3) **prestart** `npm run test:prod-config:prestart` (S = 2027-01-01, hari ini < S —
  keadaan sesudah deploy sebelum S berlaku). Mode S aktif kini mengecualikan hanya 6 file (3 test akrual yang mengatur S sendiri, `creditnote-backfill-gate`,
  `p09-creditnote-cancel-gate`, `cash-golden`); mode prestart 5 file (tanpa `cash-golden` — golden kas harus identik byte per byte). Tujuh file lama
  (period-round1/2/3, invoice-flow, payment-refund, payment-refund-reversal, dp-money-account) ikut berjalan dengan penyesuaian berbatas mode
  (U-4, perluasan pengecualian §2.4 #90(b), disetujui CEO — nomor keputusan dicatat sesi audit): helper `tests/helpers/db.ts` `withAccrualAck`/`withoutAccrualAck`
  (peringatan tutup buku `accrual-opening`), `withoutCreditNoteGate` (mematikan constraint trigger `payments_credit_notes` hanya di sekitar INSERT SQL yang sah
  di mode biasa), `accrualAppliesTo`; dua test di-skip di mode S aktif dengan alasan (bayar ulang sesudah refund ≥ S ditolak K-11/#72 — dicakup
  `creditnote-round1.test.ts`). Mode biasa: masukan dan assertion identik. Selama tanggal kalender < S mode prestart memakai jam nyata; sesudahnya
  `TEST_FAKE_TODAY=2026-12-28` menggeser `Date` uji per hari utuh (`tests/helpers/integration-env.ts`) dan `push-notifications.test.ts` dikecualikan (membandingkan
  jam aplikasi dengan `now()` basis data). Keterbatasan: `CURRENT_DATE`/`now()` basis data dan proses anak `db:reconcile` tetap jam nyata; E2E tidak punya
  mode prestart (`page.clock` tidak menggeser jam server). Perilaku khusus "S di masa depan" diuji tersendiri di `tests/integration/r6-b1-prestart.test.ts`
  (berjalan di semua mode). Skrip mencetak ringkasan per mode dari reporter JSON (`tests/.artifacts/prod-config-<mode>.json`).
* **Cakupan (B-18, R6-B7):** `npm run test:coverage` (CI) mengukur `src/lib/accounting/accrual/**` dengan ambang sebagai penjaga regresi
  (statements 99 / cabang 98 / fungsi 99 / baris 99). **Satu angka resmi** (R6-B7, audit A-14) = run CI lokal penuh terakhir, head `3a807e8`
  (unit + integrasi, 156 file / 1.617 test): statements 99,93%, **cabang 99,49% (1.174/1.180)**, fungsi 100%, baris 100%. Angka yang sama dipakai
  di deskripsi PR #6, catatan rilis, dan `vitest.config.mts`; perbarui ketiganya bersamaan dari run CI berikutnya. Enam cabang sisa: kode defensif
  yang tidak terjangkau dari masukan sah — `bills.ts` `linksOf.get(b.id) ?? []`, `derive.ts` `e?.date ?? S` (PREPAID_AND_BILL_LINKED) dan
  `PHASE_TAG[phase] ?? phase`, `prepaid.ts` `if (!e) continue` — serta dua jalur langka yang belum diuji khusus (`invariants.ts` daftar nota kredit
  per invoice pada pemeriksa pembatalan, `prepaid.ts` akhiran `#n` posting prabayar ke-2 dst. dengan kunci sama).
* **Uji mutasi (B-18b, R6-B2):** `npm run test:mutation` — 57 mutan (`scripts/mutation/mutants.json`): mesin/layanan akrual, nota kredit, tagihan,
  prabayar, C-03/C-04/C-12, WP-11, I-8, R6-B8, dan 9 mutan **trigger/CHECK SQL** (`kind: "sql"`, diterapkan ke DB test lalu dipulihkan). Mutan mati
  hanya bila test yang lulus di garis dasar gagal karena **assertion** (AssertionError / galat baku matcher `expect`); crash, timeout, galat berkas,
  dan potongan teks yang tidak tepat 1× dilaporkan terpisah dan membuat exit ≠ 0. Mutan yang tertinggal karena runner dimatikan keras dicatat di
  `scripts/mutation/out/pending-restore.json` dan dipulihkan di run berikutnya (hanya bila keadaan masih sama dengan teks mutan). Laporan:
  `scripts/mutation/out/report.json`. Job CI `.github/workflows/mutation.yml` (mingguan, manual, dan PR yang mengubah mutan/migrasi).

### 10m-3. Paket P2 audit (17 Des 2026, keputusan #90–#93)

**Status HTTP data beku (C-01, keputusan #93 — didokumentasikan, tidak diubah):**

| Penolakan | Status | Arti bagi pengguna |
|---|---|---|
| Buku KAS ditutup sampai tanggal itu (`books_lock`) | `422 VALIDATION` | Pilih tanggal lain |
| Buku AKRUAL bulan itu sudah dibekukan (`accrual_freeze_guard`, `assertAccrualPeriodOpen`) | `422 VALIDATION` + `fieldErrors` | Pilih tanggal lain / buka kembali periodenya |
| Saldo awal akrual sudah dikunci (`accrual_opening_frozen`, `assertAccrualOpeningOpen`) | `409 CONFLICT` | Keadaan — tidak ada kolom yang dapat diperbaiki; buka kunci saldo awal dulu |
| Syarat proses akrual (foto saldo awal / urutan tutup buku, "Saldo awal akrual masih sama…") | `409 CONFLICT` | Keadaan |

**Ringkasan perubahan P2:** C-02 kunci `books_lock` paling awal di trigger rencana pengakuan; C-03 idempotensi nota kredit (`requestKey` wajib di API,
kunci advisory per ID, jejak `request_tombstones` scope `CREDIT_NOTE`, satu kode `REQUEST_KEY_MISMATCH`); C-04 pagar DB seq 1 = tanggal invoice dan alasan
nota kredit manual ≥ 5 karakter (tanggal masa depan tetap aturan service); C-05 route memakai `readOptionalJson`; C-07 kode akun di `accrual/accounts.ts`;
C-08 akhiran fase `sourceId`; C-09/C-10 materialitas & `isPastDue`; C-11 `/journals` berbawaan akrual (#92); C-12 pembatalan > upTo tidak terlihat;
C-13 label selisih PPN ≤ Rp1 (#91, `accrual/vat-residual.ts`; R6-A5: |selisih| > Rp1 per invoice bukan pembulatan — GALAT `db:reconcile`, PERINGATAN tutup buku `accrual-vat-residual`, baris "Selisih PPN di luar pembulatan" di Rekonsiliasi Laba; ~~review R6-A: pada invoice yang punya pembayaran sebelum `S` selisih > Rp1 = PERINGATAN reconcile — kemungkinan PPN pembayaran lama~~ P6-2: tetap GALAT, keterangan menyebut kemungkinan PPN pembayaran lama; usulan U-3); C-14 diagnostik `PAYMENT_AFTER_CANCEL`; C-15 matriks peran nota kredit; C-16 daftar
periksa hanya-baca untuk Staf; C-18 urutan hash tanpa locale. Skrip pra-deploy hanya-baca: `scripts/sql/pra-deploy-c14-bayar-setelah-batal.sql`,
`scripts/sql/pra-deploy-c18-kode-akun.sql`.

### 10m-4. WP-11 — dashboard akrual, lonceng, push (19 Des 2026)

* **Dashboard (#94):** section "Ringkasan buku akrual" di bawah "Ringkasan keuangan" (yang tetap tiga tile): **Pendapatan Diakui (Akrual)** =
  `glIncome(...).totalRevenue` buku akrual untuk rentang dashboard dipotong ke [S, min(akhir rentang, hari ini)] — sama dengan "Jumlah pendapatan usaha"
  Laba Rugi basis akrual; **Pendapatan Diterima di Muka** = saldo 2-1300 per tanggal yang sama. Grafik tren mendapat seri ketiga putus-putus
  (`--color-series-c`; bulan sebelum S / sesudah hari ini kosong; nilai bisa negatif → `niceRange`). Fungsi murni `lib/accounting/accrual/dashboard.ts`,
  service `services/dashboard-accrual.ts` (izin `dashboard:view` + `finance:view`). Gerbang tanpa memuat buku: buku akrual belum aktif (section
  tidak tampil), rentang sebelum S, rentang di masa depan, filter pelanggan/nomor invoice aktif (keterangan "tidak tersedia"). Sesudah itu satu
  `loadAccrualGl` per tampilan (±1 dtk pada volume 3 tahun, B-09), dimuat dalam `<Suspense>` (pola streaming Next 16; `cache()` React agar tile & grafik
  berbagi satu pemuatan) — tile lama tampil lebih dulu; galat apa pun → Notice, dashboard lama utuh.
* **Lonceng "program berakhir" (#95):** `services/program-bell.ts` — bulan terlama yang belum ditutup buku akrualnya (`accrual_locked_through()` + 1;
  sebelum ada bulan beku = bulan S; tidak ada butir bila bulan itu belum dimulai), baris invoice TERBIT dengan rencana terkini PROGRAM yang
  `programEnd` di bulan itu, DPP baris (`dppPerLine`) ≥ `ACCRUAL_MATERIALITY`. Hitungan murah (query Prisma bertahap; tanpa buku akrual). Penerima
  `revenue:reschedule`; tautan `/invoices?programEndFrom=&programEndTo=` (saringan baru di daftar, API, ekspor; tanpa parameter perilaku lama).
  Berbeda dari butir tutup buku `accrual-programs` (program yang *berlangsung* di bulan itu; invoice batal dalam bulan ikut) — sengaja.
* **Push `bill.pending`:** lihat "Kategori & pemicu" (§10h). Push `creditnote.submitted` sudah di P2 (B-12).
* **Uji:** `tests/unit/wp11-accrual-dashboard.test.ts` (fuzz oracle Laba Rugi akrual, bulan negatif, `niceRange`), `tests/integration/wp11-dashboard-accrual.test.ts`,
  `tests/integration/wp11-program-ending-bell.test.ts`, `tests/integration/bill-pending-push.test.ts`, `tests/e2e/accrual-dashboard.spec.ts`.

## 11. Risiko teknis & mitigasi

| Risiko | Mitigasi | Bukti |
|---|---|---|
| Nomor ganda / lubang akibat konkurensi | Row lock + UNIQUE + alokasi dalam transaksi | Tes paralel (service & E2E) |
| Penerbitan/persetujuan ganda (klik ganda) | `lockInvoice` + cek status setelah kunci | Tes 4× paralel → 1 sukses; persetujuan paralel → 1 sukses |
| Isi diubah setelah diajukan/diperiksa | Isi SUBMITTED dikunci (aplikasi + trigger) dan persetujuan menghitung ulang & mensyaratkan hasil identik | Tes service + SQL langsung ditolak |
| Saldo kas salah / entri diubah diam-diam | Append-only + pembalikan, saldo dihitung dari ledger (bukan cache), `db:reconcile` menghitung ulang saldo di SQL murni | Tes 3 putaran (fuzz berbasis model, SQL langsung, konkurensi) |
| Buku besar tak seimbang / berselisih dari kas | Jurnal kas diturunkan (bukan disalin); jurnal manual dijaga trigger tertunda (Σ debit = Σ kredit); neraca saldo & neraca menampilkan status seimbang; `db:reconcile` memeriksa jurnal | Tes 4 putaran tahap 2 (fuzz dengan oracle SQL), uji mutasi |
| Transaksi bertanggal mundur mengubah laporan periode yang sudah dibaca | Tutup buku bulanan berurutan (service + trigger, kunci dipelihara dari tabel periode); koreksi = pembalikan bertanggal hari ini | `ledger-round5-period-lock`, `period-round1..3`, E2E |
| Angka periode tertutup berubah diam-diam (SQL langsung / trigger dimatikan) | Foto + sha256 neraca saldo per periode; pemeriksaan WAJIB "foto periode lama masih cocok" sebelum menutup bulan berikutnya; `db:reconcile` menghitung ulang total aset di SQL murni | `period-round2-adversarial` (tamper), uji mutasi |
| PPN/PPh salah pisah atau pembulatan menggantung | PPN dibekukan per pembayaran (kumulatif proporsional, Σ = PPN invoice), pembalikan = cermin (trigger), `db:reconcile` memeriksa Σ PPN ≤ PPN invoice | `tax-round1..3`, fuzz oracle |
| Saldo buku ≠ rekening koran tak terdeteksi | Rekonsiliasi bank: selisih harus 0 sebelum final, final tak dapat diubah, pencocokan unik per transaksi; periode tertutup memperingatkan bila belum final | `bank-round1..3`, `period-round1` |
| Laporan di layar ≠ Excel ≠ PDF | Satu `ReportTable` untuk ketiganya; kolom pembanding diuji identik dengan laporan biasa; kecocokan kas arus kas ↔ neraca | `report-round1..2` |
| Dokumen draft disalahgunakan sebagai invoice resmi | Watermark DRAFT, tanpa nomor/cap/tanda tangan di sumber data, peringatan di kaki halaman | Tes PDF (teks + hitung gambar) |
| Invoice lama berubah diam-diam | Snapshot + trigger DB + service menolak | Tes SQL langsung ditolak |
| Salah hitung / pembulatan | BigInt, urutan eksplisit, satu pembulatan, CHECK identitas total | Tes unit kalkulasi/terbilang + CHECK DB |
| Cache pembayaran ≠ ledger | Update dalam transaksi + `db:reconcile` | Tes + skrip rekonsiliasi |
| Akses tanpa izin (IDOR/privilege) | `assertCan` di service, filter visibilitas, 404 | Tes service + E2E API |
| CSRF / brute force / XSS / upload berbahaya | Origin check, rate limit di DB, React escaping + CSP, validasi magic-bytes | Tes E2E; [SECURITY.md](SECURITY.md) |
| Kehilangan data | Backup terverifikasi + latihan restore + audit append-only | Skrip + latihan DR |
| Ketergantungan versi (react-pdf, Next 16) | Versi dikunci lockfile; CI menjalankan build + E2E | `.github/workflows/ci.yml` |
| Hari libur nasional pada "hari kerja" | Belum ada kalender libur (dokumentasikan); fungsi menerima daftar libur | [BUSINESS-DECISIONS.md](BUSINESS-DECISIONS.md) |

## 12. Status implementasi terhadap brief

Seluruh bagian 3–19 brief **terimplementasi dan teruji**, ditambah modul keuangan buku kas (kas & bank, buku besar, laporan, pajak, rekonsiliasi bank, tutup buku bulanan). **Buku akrual** (laporan resmi mulai 1 Jan 2027) sudah diputuskan
(#68–#75) dan dikerjakan bertahap per paket kerja — status di §10m. Hal yang sengaja belum ada / perlu keputusan dicatat di
[BUSINESS-DECISIONS.md](BUSINESS-DECISIONS.md) (mis. token API untuk integrasi server-to-server, MFA, kalender libur, Catatan atas Laporan Keuangan, maker-checker jurnal manual).
