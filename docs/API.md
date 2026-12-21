# API

REST JSON di bawah `/api`. Dipakai oleh UI aplikasi; dapat dipakai pihak lain **dari browser pada origin yang sama**
(autentikasi = cookie sesi). Sistem lain (server-ke-server) memakai jalur terpisah `/api/integration/v1/*` dengan kredensial mesin bertanda tangan HMAC —
bukan cookie, bukan token umum: lihat [INTEGRATION.md](INTEGRATION.md) dan [BUSINESS-DECISIONS.md](BUSINESS-DECISIONS.md) #54, dan keputusan CEO #104–#117 di [BUSINESS-DECISIONS.md](BUSINESS-DECISIONS.md) (integrasi web utama; pemetaan label kontrak → nomor di [INTEGRASI-WEB-UTAMA.md](INTEGRASI-WEB-UTAMA.md) §1.1). ~~Usulan W-1 / W-2 (menunggu keputusan CEO)~~ sudah dijawab dan dihapus dari [USULAN-KEPUTUSAN.md](USULAN-KEPUTUSAN.md).

## Konvensi

- **Autentikasi:** `POST /api/auth/login` mengatur cookie `HttpOnly; SameSite=Lax` (`__Host-tes_session` di HTTPS). Semua endpoint lain menolak tanpa sesi (`401`).
- **CSRF:** request yang mengubah data (`POST/PUT/PATCH/DELETE`) wajib membawa header `Origin` yang **sama dengan host** aplikasi
  (browser mengirimnya otomatis), atau `Sec-Fetch-Site: same-origin`. Selain itu `403`.
- **Format sukses:** `{ "data": … }`. **Format error:** `{ "error": { "code", "message", "fieldErrors"? , …detail } }`.
  `code`: `BAD_REQUEST 400 · UNAUTHENTICATED 401 · FORBIDDEN 403 · NOT_FOUND 404 · CONFLICT 409 · VALIDATION 422 · RATE_LIMITED 429 · INTERNAL 500`.
  Pesan selalu Bahasa Indonesia dan aman ditampilkan; detail internal tidak pernah dikirim.
- **Uang:** bilangan bulat Rupiah (`number`). **Tanggal:** `YYYY-MM-DD` (zona Asia/Jakarta). **Waktu:** ISO-8601 UTC.
- **Paginasi:** `?page=1&pageSize=20` → `{ items, total, page, pageSize, pageCount }`.
- **Izin:** dicek di service; tabel di bawah menyebut izin minimum. `404` dipakai (bukan `403`) bila Staf menyunting/menghapus/mengajukan draft milik orang lain.

## Endpoint

| Metode & path | Izin | Fungsi |
|---|---|---|
| `POST /api/auth/login` · `POST /api/auth/logout` · `POST /api/auth/password` · `GET /api/me` | publik · login | Sesi & ganti password sendiri |
| `GET /api/health` | publik | Health check (`{status:"ok"}`) |
| `GET/POST /api/invoices` | `invoice:view(_own)` · `invoice:create` | Daftar (filter: `q from to customerId status[DRAFT|SUBMITTED|ISSUED|CANCELLED] paymentStatus sort dir`) · buat **draft** |
| `GET/PUT/DELETE /api/invoices/:id` | lihat · `invoice:create` | Detail · ubah draft (`expectedVersion` → optimistic locking) · hapus draft. Baris invoice (`lines[]`) memuat `programStart`/`programEnd` (periode pelaksanaan program, buku akrual WP-03: keduanya diisi atau keduanya kosong; kelengkapan wajib dicek saat diajukan/diterbitkan untuk invoice bertanggal ≥ tanggal mulai buku akrual) dan DTO baris memuat `recognition` (`PROGRAM`\|`AT_ISSUE` — `AT_ISSUE` hanya bila produknya bertanda diakui saat terbit dan baris tanpa periode). K-13 cabang A: pajak bermetode `INCLUSIVE` ditolak untuk invoice bertanggal ≥ tanggal mulai buku akrual (diperiksa saat diajukan/diterbitkan: `422` per baris; `409` bila diterbitkan dari `SUBMITTED` yang isinya sudah terkunci — kembalikan ke staf) |
| `GET/POST /api/invoices/:id/schedule` | GET `finance:view` + (`invoice:view` atau `invoice:view_own` — hanya invoice sendiri) · POST `revenue:reschedule` (Administrator/Finance Manager) | Jadwal pengakuan pendapatan invoice terbit/dibatalkan (WP-03): `{ accrualStartDate, asOf, rescheduleFrom, lines[{ itemId, lineNo, description, dpp, recognized, deferred, reduced, current, plans[] }], totals, warnings[] }`, atau `data: null` bila buku akrual belum diaktifkan atau invoice belum terbit. POST `{ reason (5–300), lines[{ itemId, programStart, programEnd }] }` = ubah jadwal program: rencana baru (append-only) per baris yang berubah, berlaku sejak hari setelah periode akrual tertutup terakhir (`rescheduleFrom`) dan hanya mengatur sisa yang belum diakui; `409` bila invoice bukan terbit, buku akrual belum aktif, baris belum berperiode atau diakui saat terbit |
| `POST /api/invoices/:id/submit` | `invoice:submit` | Ajukan draft sendiri untuk verifikasi → `SUBMITTED` (isi terkunci); `409` bila pajak nonaktif/pelanggan diarsipkan |
| `POST /api/invoices/:id/recall` | `invoice:submit` | Tarik kembali pengajuan sendiri → `DRAFT` |
| `POST /api/invoices/:id/reject` | `invoice:approve` | Kembalikan ke staff `{ reason }` (5–300 karakter) → `DRAFT` |
| `POST /api/invoices/:id/issue` | `invoice:approve` | **Setujui & terbitkan** (`{ expectedTotalAmount?, confirmDuplicate?, duplicateReason? }`; bila DP > 0, DP dibukukan dalam transaksi yang sama — lihat "DP diterima pada invoice") dari `SUBMITTED` atau `DRAFT`; `409` bila sudah terbit, total berubah, atau hasil hitung berbeda dari yang diajukan |
| `POST /api/invoices/:id/cancel` | `invoice:cancel` | `{ reason, createReplacement? }` |
| `POST /api/invoices/:id/duplicate` | `invoice:create` | Salin sebagai draft baru |
| `GET /api/invoices/:id/pdf[?download=1]` | `invoice:pdf` / `invoice:preview_draft` | PDF **A4 landscape** dari data tersimpan. Draft/menunggu verifikasi → watermark DRAFT tanpa nomor/cap/tanda tangan; unduhan tercatat di audit |
| `GET /api/invoices/:id/history` | `invoice:history` | Riwayat audit invoice |
| `GET /api/invoices/export?format=csv\|xlsx&…filter` | lihat | Ekspor sesuai filter daftar |
| `GET/POST /api/credit-notes` · `GET/PUT/DELETE /api/credit-notes/:id` | `invoice:view` · `creditnote:submit` | Daftar (`?status=&q=&from=&to=&page=&pageSize=`; nilai tidak valid → `422`) · buat draft nota kredit `{ invoiceId, creditNoteDate, amount, reason, requestKey }` (`requestKey` UUID WAJIB — tanpa itu `422`, keputusan #93; ID sama + isi sama → draft yang sama; isi beda → `409 REQUEST_KEY_MISMATCH`; draft yang dihapus → `409 REQUEST_CANCELLED`) (≤ sisa tagihan setelah nota kredit) · detail · ubah draft (`expectedVersion`) · hapus draft. Staf hanya draft miliknya |
| `POST /api/credit-notes/:id/submit` · `/recall` | `creditnote:submit` | Ajukan / tarik kembali |
| `POST /api/credit-notes/:id/return` · `/issue` · `/cancel` | `creditnote:approve` | Kembalikan `{ reason }` · terbitkan `{ expectedVersion? }` (nomor NK/{YYYY}/{SEQ:4}, PPN dihitung ulang; `409 VERSION_MISMATCH` bila draft diubah sejak versi yang dilihat penyetuju — UI selalu mengirimnya) · batalkan `{ reason }` (jurnal balik bertanggal hari ini; nota kredit dari refund hanya batal lewat pembalikan refund) |
| `GET /api/credit-notes/:id/pdf[?download=1]` | `invoice:pdf` / `invoice:preview_draft` | PDF nota kredit (draft berwatermark) |
| `GET /api/invoices/:id/credit-notes` | `invoice:view` | Ringkasan nota kredit invoice: `creditNoteAmount`, `balanceAfterCreditNote`, `room`, daftar |
| `GET/POST /api/payments` · `GET /api/payments/request/:key` · `POST /api/payments/:id/reverse` · `POST /api/payments/:id/refund` · `POST /api/payments/proof` | `payment:view` · `payment:record` · `payment:reverse` (pembalikan & refund) | Ledger (`GET ?type=PAYMENT\|REVERSAL\|REFUND`); catat (**`cashAccountId` wajib** — rekening yang benar-benar menerima uang; tanggal < saldo awal akun ditolak, tanggal = saldo awal perlu `confirmOpeningDate: true`; **`requestKey` UUID wajib**, lihat "Pembayaran anti-ganda" dan "Akun kas/bank wajib"); cek pembayaran **atau refund** milik sendiri menurut ID permintaan (`data: null` bila belum ada); pembalikan (`{reason}`); **refund** (lihat "Refund pembayaran"); unggah bukti (multipart; berkas identik dari pengguna yang sama dipakai ulang) |
| `GET/POST /api/customers` · `GET/PUT/PATCH /api/customers/:id` · `GET /api/customers/search?q=` | `customer:*` | Master pelanggan (`PATCH {isActive}` = arsip/aktifkan); `409 needsConfirmation` untuk kemiripan. `GET /api/customers?source=manual\|web\|all` (bawaan `manual`; `web` = peserta dari web utama, dibuat otomatis oleh integrasi); `search` hanya memuat pelanggan manual. Setiap pelanggan membawa `source` |
| `GET/POST /api/products` · `PUT /api/products/:id` · `GET /api/products/search?q=` | `product:*` | Master produk. `revenueRecognition` (`PROGRAM` bawaan \| `AT_ISSUE` = diakui penuh saat terbit, buku akrual WP-03); mengisi/mengubah nilai selain bawaan butuh `revenue:reschedule` (Administrator/Finance Manager), selain itu `403` |
| `GET/POST /api/tax` · `PATCH /api/tax/:id` | `tax:manage` (`?activeOnly=true` untuk pembuat invoice) | Konfigurasi pajak |
| `GET/PATCH /api/settings` · `POST /api/settings/files` | `settings:view` · `settings:manage` | Pengaturan perusahaan; unggah logo/cap/tanda tangan |
| `GET/PATCH /api/settings/numbering` · `POST …/numbering/confirm` · `POST …/numbering/next` | `numbering:manage` | Format, aktivasi, naikkan nomor |
| `GET/POST /api/settings/banks` · `PATCH /api/settings/banks/:id` | `settings:*` | Rekening bank |
| `GET/POST /api/users` · `PATCH /api/users/:id` · `POST /api/users/:id/password` | `user:manage` | Pengguna |
| `GET /api/dashboard?from&to&customerId&status&paymentStatus&q` | `dashboard:view` | Metrik (`receivedAmount` = neto **riwayat** pembayaran invoice; `paymentCash` = `{ countedAmount, difference, notCounted{ beforeOpening, noAccount, skippedReversal } }` — bagian yang dihitung sebagai kas di buku), tren (`received` riwayat, `cashCounted`), dan `statuses[]` (tujuh status invoice saling lepas: `UNPAID, PARTIAL, PAID, OVERDUE, PENDING, DRAFT, CANCELLED` dengan `count` & `amount`); `outstandingAmount`/`overdueAmount` = sisa tagihan (`balanceAmount`, tidak berubah oleh nota kredit) dan `outstandingAfterCreditNote`/`overdueAmountAfterCreditNote` = setelah Σ nota kredit terbit (B-13, WP-05) |
| `GET /api/search?q=` | salah satu: `invoice:view` / `invoice:view_own` / `customer:view` / `payment:view` / `finance:view` | Pencarian global (≥ 2, ≤ 80 karakter; 6 hasil per bagian + `total`). Bagian yang tidak boleh dilihat peran bernilai `null`. `tooShort: true` bila kata kunci terlalu pendek |
| `GET,POST /api/integration/clients` · `PATCH /api/integration/clients/:id` · `POST …/:id/rotate` · `POST …/:id/revoke` | `integration:manage` (Administrator) | Kelola kredensial integrasi. `POST` & `rotate` mengembalikan `secret` SEKALI; daftar tidak pernah memuat rahasia. `POST`/`PATCH` menerima `receivingCashAccountId` (akun kas/bank penerima pembayaran; aktif, saldo awal < go-live) dan `goLiveDate` (`YYYY-MM-DD`); di `PATCH`, field yang tidak dikirim tidak berubah dan `null` menghapus |
| `GET /api/integration/v1/ping` | kredensial mesin (tanpa scope) | Uji tanda tangan. **Autentikasi bukan cookie** — lihat `docs/INTEGRATION.md` (header `X-FMS-*`, `Idempotency-Key`) |
| `POST /api/integration/v1/participant-payments` | kredensial mesin, scope `participant-payments:write` | Web utama melaporkan SATU pembayaran peserta (Midtrans) terverifikasi → satu transaksi: pelanggan (kunci email) + produk `WEB-<id>` + invoice terbit + pembayaran ke akun penerima kredensial. `Idempotency-Key` wajib (disarankan `wp:<externalId>`; kirim ulang setelah perbaikan memakai kunci baru `wp:<externalId>:r<n>`). `201` pembayaran baru; `200` bila kunci BARU menabrak `externalId` yang sudah tercatat (`created.*` semua `false`); kunci SAMA memutar jawaban asli (status & badan beku) + `Idempotent-Replay: true`. Penolakan bisnis berupa `409`/`422` dengan `error.reason` (`ACCOUNT_NOT_CONFIGURED`, `NUMBERING_NOT_CONFIRMED`, `BOOKS_CLOSED`, `ACCOUNT_OPENING_DATE`, `PRICE_MISMATCH`, `REGISTRATION_MISMATCH`, `OVERPAYMENT`, `EXTERNAL_ID_REUSED`, `KIND_MISMATCH`, `KIND_NOT_SUPPORTED`, `PAID_AT_IN_FUTURE`, `BEFORE_GO_LIVE`, `INVOICE_CANCELLED`, `INVOICE_NUMBER_COLLISION`, `INVOICE_NOT_ISSUED`, `CLIENT_INACTIVE`, `CONCURRENT_DUPLICATE`, serta **[v1.1, era buku akrual]** `PROGRAM_PERIOD_REQUIRED` (422), `PROGRAM_PERIOD_INVALID` (422), `SETTLED_BY_CREDIT_NOTE` (409), serta **[v1.2, keputusan CEO #113]** `FRAUD_NOT_ACCEPTED` (422)); alasan tertentu (semua kecuali `BEFORE_GO_LIVE`, `CONCURRENT_DUPLICATE`, `INVOICE_NOT_ISSUED`, `CLIENT_INACTIVE`, dan kegagalan bentuk skema) masuk kotak pengecualian Finance. Bentuk badan, aturan field, dan urutan pemeriksaan: `docs/INTEGRASI-WEB-UTAMA.md` §5–§7. **Era buku akrual (kontrak v1.1, terimplementasi; keputusan CEO #115 untuk WI-1, #116 untuk WI-3…WI-9 dan WI-11, #107 untuk WI-10; WI-2 digantikan #104):** `registration.program.scheduleStart/scheduleEnd` (tanggal kalender WIB, keduanya atau tidak sama sekali, selesai ≥ mulai, ≤ 366 hari inklusif) dipetakan ke periode baris invoice menurut tabel keputusan (kontrak §6); pada invoice bertanggal ≥ `accrualStartDate` tanpa jadwal yang dapat dipakai → `422 PROGRAM_PERIOD_REQUIRED` (kosong, satu sisi, atau > 366 hari; kecuali produk `WEB-<id>` bertanda "diakui saat terbit") atau `422 PROGRAM_PERIOD_INVALID` (selesai < mulai) — ber-`reason`, masuk kotak pengecualian; era kas tidak pernah ditolak karena periode. Pembayaran pada invoice yang sisanya sudah habis oleh nota kredit → `409 SETTLED_BY_CREDIT_NOTE`; `OVERPAYMENT`/`KIND_MISMATCH` memakai sisa **setelah** nota kredit. Objek `invoice` bertambah (aditif) `credited` (Σ nota kredit terbit), `payable` (= max(`balance` − `credited`, 0)), `settledByCreditNote`; `balance` dan `paymentStatus` tetap dari ledger pembayaran. Galat trigger akrual yang kalah balapan diterjemahkan (tutup buku akrual / saldo awal terkunci → `409 BOOKS_CLOSED`; nota kredit melebihi sisa → `409 SETTLED_BY_CREDIT_NOTE`), bukan `500`. **Kontrak v1.2 [R7-C1, keputusan CEO #113]:** badan `payment.midtrans` bertambah `fraudStatus` (`accept` \| `challenge` \| `deny`; opsional di skema, nilai asing = `422` per field tanpa `reason`); `transactionStatus = capture` hanya diterima bila `fraudStatus = accept` — `capture` dengan `challenge`/`deny` atau **tanpa** `fraudStatus` → `422 FRAUD_NOT_ACCEPTED` (ber-`reason`, masuk kotak pengecualian; Proses ulang atas isi yang sama ditolak lagi, perbaikannya di web/Midtrans); `settlement` tidak berubah. Pemeriksaan ini di awal pemrosesan (kontrak §6 langkah 2), sebelum apa pun dibuat |
| `GET /api/integration/v1/participant-payments/:orderId` · `GET …/:orderId/pdf` | kredensial mesin, scope `participant-payments:read` | Status ringkas (invoice + daftar pembayaran + `lastChangedAt`) dan PDF TERKINI (`INVOICE` bila belum lunas, `KWITANSI` + LUNAS bila lunas) sebagai JSON base64 (`filename`, `documentType`, `invoiceNumber`, `paymentStatus`, `sha256`, `paidAsOf`, `contentBase64`). `404` `reason: INVOICE_NOT_FOUND` bila belum ada invoice. **[v1.1]** Status: `invoice` memuat `credited`, `payable`, `settledByCreditNote` dan tiap baris `payments[]` memuat `refunded` (refund neto atas baris itu, ≥ 0); PDF invoice **tidak** menampilkan nota kredit (tidak berubah) |
| `GET /api/integration/exceptions?status&reason&q&page&pageSize` · `POST /api/integration/exceptions/:id/reprocess` · `POST …/:id/resolve` | `integration:exceptions` (Finance Manager & Administrator) | Kotak masuk pengecualian integrasi (pembayaran peserta dari web utama yang ditolak aturan pembukuan). `GET` → `{ items[], total, page, pageSize, pageCount, counts{OPEN,RESOLVED,DISMISSED} }` (nama & email peserta, program, nominal, `reason`, `message`, `attempts`, waktu; tanpa telepon/instansi). `reprocess` (badan `{ requestId? }`) menjalankan service pemrosesan yang sama dengan endpoint mesin atas nama pengguna-sistem kredensial pengirimnya: sukses → `RESOLVED`; gagal → galat bisnis aslinya (`409`/`422` + `reason`), baris tetap `OPEN`, `attempts` + 1; `409` `reason: CLIENT_REVOKED` bila kredensial sudah dicabut, `EXCEPTION_NOT_OPEN` bila sudah ditangani. Sukses → `{ exception, invoiceId, invoiceNumber, alreadyRecorded }` (`alreadyRecorded: true` bila ternyata sudah tercatat sebelumnya). `422` `reason: STORED_PAYLOAD_INVALID` bila isi tersimpan tak lagi terbaca. `resolve` (`{ reason ≥ 5 karakter, requestId? }`) → `DISMISSED` dan mengembalikan butir yang diperbarui; tidak mencatat apa pun di pembukuan. Staf tidak punya akses (`403`; halaman `404`). Halaman: `/integration-exceptions` |
| `POST /api/auth/login` → `{ requiresTwoFactor, challenge }` · `POST /api/auth/2fa` | publik | Masuk dua langkah: akun ber-2FA mendapat tantangan (tanpa cookie) lalu mengirim `{ challenge, code }` (kode TOTP atau kode pemulihan) |
| `GET /api/account/2fa` · `POST …/setup` `…/enable` `…/disable` `…/recovery` | login (tetap bisa diakses saat wajib-enrol) | Status, mulai (password) → `{ secret, otpauthUri, qrDataUrl }`, aktifkan (kode) → kode pemulihan SEKALI, nonaktifkan / buat ulang kode (password + kode) |
| `POST /api/users/:id/reset-2fa` | `user:manage` (Administrator) | Reset 2FA akun lain; sesinya dicabut |
| `GET /api/reports/:type?format=json\|csv\|xlsx&from&to&customerId` | `report:view` | `invoices by-customer by-product payments receivables overdue paid cancelled monthly`. Respons JSON = `ReportTable` (`columns`, `rows`, `totals`, **`summary`**). **`payments` dan `monthly` melaporkan RIWAYAT pembayaran invoice**, bukan buku kas: `payments` menambah kolom `book` ("Di Buku Kas": *Dihitung sebagai kas / Sebelum saldo awal akun / Belum berakun / Pembalikan salah catat (dilewati)*), total `NETO RIWAYAT PEMBAYARAN INVOICE`, dan `summary` (`lines`: neto riwayat · dihitung sebagai kas · tidak dihitung per sebab — riwayat = dihitung + tidak dihitung); `monthly` memuat kolom `received` (riwayat) dan `cashCounted` (dihitung sebagai kas). Ruang lingkup: pembayaran invoice saja — bandingkan dengan *Penerimaan dari invoice* pada Arus Kas. `summary` ikut di CSV/XLSX/PDF. |
| `GET /api/audit-logs?q&action&entityType&entityId&from&to&page` | `audit:view` | Audit log |
| `GET/POST /api/finance/entries` · `DELETE …/:id` · `POST …/:id/approve\|reject\|reverse` | `expense:record` / `cash:receipt` / `cash:record` · `finance:view` · `expense:approve` · `expense:void` | Entri kas manual (pengeluaran dan penerimaan lain oleh staf → `PENDING`; modal/investasi/prive = `cash:record`); `DELETE` hanya pengajuan sendiri yang menunggu; `reject`/`reverse` butuh `{ reason }`. WP-08: POST boleh membawa `prepaid { coverageStart, coverageEnd, amount? }` (jadwal prabayar dicatat dalam transaksi yang sama, termasuk dalam pemeriksaan ID permintaan); DTO memuat `prepaid` (jadwal terbaru) dan `billLinked`; `approve` menerima badan opsional `{ prepaidSeq }` (urutan jadwal yang dilihat penyetuju; tanpa = 0 "tidak melihat jadwal"; berbeda dari jadwal terbaru → `409 PREPAID_CHANGED`, sehingga entri berjadwal tidak dapat disetujui tanpa menyebut urutannya) |
| `GET/POST /api/finance/transfers` · `POST …/:id/reverse` | `finance:view` · `cash:transfer` · `expense:void` | Transfer antar akun kas/bank (langsung berlaku); pembalikan = Finance/Admin |
| `GET/POST /api/finance/cash-accounts` · `PATCH …/:id` · `GET …/options` | `finance:view` · `finance:manage` · (opsi: pencatat) | Akun kas/bank + saldo awal; `options` = pilihan aktif tanpa saldo |
| `GET/POST /api/finance/coa` · `PATCH …/:id` | `finance:view`/`expense:record` · `finance:manage` | Bagan akun (staff hanya melihat kategori beban yang boleh dipilih) |
| `GET /api/finance/ledger?accountId&from&to&basis` | `finance:view` | Buku kas satu akun dengan saldo berjalan. `basis=accrual`: buku yang sama (saldo kas/bank akrual = buku kas, I-1), tetapi `to` harus ≥ tanggal mulai buku akrual; `from` sebelum tanggal mulai dipotong ke tanggal mulai dan respons memuat `note` (tanpa `basis` tidak ada `note`) |
| `GET /api/finance/statements/:type?format=json\|csv\|xlsx\|pdf&from&to&accountId&compare=none\|previous\|year` | `finance:view` | `cash-flow`, `income-statement` (dari buku besar), `balance-sheet`, `trial-balance` (per `to`), `general-ledger` (wajib `accountId`); tanpa `from` = 1 Jan tahun `to`; `compare` (hanya laba rugi, neraca, arus kas) menambah kolom pembanding/selisih/%; ekspor dicatat di audit. **`basis=cash\|accrual`** (WP-04): tanpa `basis` = respons lama persis; `cash` = sama + penafian "Laporan Manajemen — Basis Kas (internal)."; `accrual` = buku akrual (judul "(Basis Akrual)", penafian SAK EMKM, pembanding sebelum tanggal mulai = "tidak tersedia"; `409` bila buku akrual belum diaktifkan, `422` "Buku akrual dimulai …" bila `to` sebelumnya). `cash-flow` mengabaikan `basis`. Laporan khusus akrual: `profit-bridge` (Rekonsiliasi Laba Kas ↔ Akrual), `deferred-revenue` (Pendapatan Diterima di Muka, per `to`), `customer-advances` (Uang Muka Pelanggan, per `to`), `payables` (Utang Usaha & Umur Utang, per `to`; WP-07), `prepaid-expenses` (Beban Dibayar di Muka, per `to`; WP-08). P0-2: bila mesin akrual mencatat diagnostik ERROR bertanggal ≤ `to`, respons JSON laporan basis akrual memuat `alert` ("Data perlu ditinjau: N masalah — …"; spanduk di layar) dan `disclaimer` diawali "PERHATIAN — Data perlu ditinjau: N masalah." (ikut CSV/Excel/PDF); angka memakai perlakuan aman mesin dan tutup buku bulan itu ditolak (butir WAJIB `accrual-diagnostics`) |
| `GET/POST /api/finance/journals` · `POST …/:id/reverse` | `finance:view` · `journal:record` · `expense:void` + `journal:record` | Jurnal manual (`kind` GENERAL/OPENING, `lines[{accountId,debit,credit,memo}]` seimbang); pembalikan butuh `{ reason }` |
| `GET /api/finance/journal-book?from&to&source&page&basis` | `finance:view` | Buku jurnal gabungan (saldo awal kas, pembayaran, entri kas, transfer, manual). `basis=accrual`: jurnal buku akrual, `source` juga salah satu dari 8 sumber akrual `ACCRUAL_OPENING\|INVOICE_ISSUE\|REVENUE_RECOGNITION\|CREDIT_NOTE\|INVOICE_CANCEL\|ACCRUAL_JOURNAL\|BILL\|PREPAID_AMORTIZATION` (tanpa `basis=accrual` sumber itu ditolak `422` dengan galat validasi yang sama seperti sebelum WP-04). `409` bila buku akrual belum diaktifkan, bagan akun belum siap, atau buku akrual tidak dapat disusun karena galat tak terduga; data bisnis yang tidak sah tidak lagi menggagalkan permintaan (P0-2: dicatat sebagai diagnostik, lihat `alert` pada laporan) |
| `GET /api/finance/books-lock` | `finance:view` | Tanggal kunci buku `{ lockedThrough }` (hanya baca — dipelihara dari periode yang ditutup) |
| `GET /api/finance/periods` | `finance:view` | Daftar periode bulanan (status, foto ringkas, `verified`, `canClose/canReopen`, WP-10 `accrual`: `frozen/source/verified/canFreeze/snapshot`) + `lockedThrough`, `lockConsistent`, `accrualStartDate`, `accrualLockedThrough`, `accrualOpeningLocked` |
| `GET /api/finance/periods/checklist?year&month` | `finance:view` | Daftar periksa penutupan: butir `HARD`/`SOFT`, `ok`, `detail`, `closable` |
| `POST /api/finance/periods/close` · `POST …/reopen` | `books:lock` | Tutup `{ year, month, acknowledge: [id peringatan], note }` (berurutan; 409 bila syarat WAJIB gagal, 422 bila peringatan belum diakui); buka kembali `{ year, month, reason }` (hanya periode terakhir yang ditutup). WP-10: bulan ≥ tanggal mulai buku akrual setelah saldo awal akrual dikunci → satu transaksi membuat foto kas + foto akrual (daftar periksa memuat butir `accrual-…`); buka kembali menonaktifkan foto akrual bulan itu |
| `GET /api/finance/periods/accrual-checklist?year&month` | `finance:view` | WP-10: daftar periksa "Bekukan buku akrual" untuk bulan yang buku kasnya sudah ditutup lebih dulu: `{ checks, freezable, blockedReason }` |
| `POST /api/finance/periods/accrual-freeze` | `books:lock` | WP-10: bekukan buku akrual `{ year, month, acknowledge: [id peringatan accrual-…], reason }` (alasan 5–300; berurutan dari bulan mulai; kas bulan itu harus sudah ditutup; saldo awal akrual terkunci). 409 bila tidak memenuhi syarat, 422 bila peringatan belum diakui/alasan kurang. Transaksi bertanggal ≤ akhir bulan beku pada modul akrual → 422 "Buku akrual sudah ditutup sampai …" |
| `GET /api/finance/taxes/overview` | `finance:view` | Ringkasan pajak: utang PPN, kredit PPh, utang PPh badan, profil |
| `GET /api/finance/taxes/:type?format=json\|csv\|xlsx\|pdf&from&to&year&month` | `finance:view` | `vat` (rekap PPN), `pph23` (register PPh dipotong), `corporate` (estimasi PPh badan); ekspor dicatat di audit |
| `GET/PUT /api/finance/taxes/profile` | `finance:view` · `finance:manage` | Profil pajak `{ isPkp, regime: NONE\|GENERAL\|FINAL, rateBps }` (tarif diisi pengguna) |
| `PUT /api/finance/taxes/year-input` | `journal:record` | Masukan tahunan PPh badan (koreksi fiskal, kompensasi rugi, pengurang pajak) |
| `POST /api/finance/taxes/corporate-journal` | `journal:record` | Bukukan jurnal estimasi PPh badan `{ year, month? }` (dihitung ulang di server, atomik) |
| `GET/POST /api/finance/taxes/payments` | `finance:view` · `cash:record` | Setoran PPN/PPh badan (kas keluar ke 2-1210/2-1230) |
| `PUT /api/payments/:id/withholding-ref` | `payment:record` | Isi/ubah nomor bukti potong pada pembayaran bertanda PPh dipotong |
| `GET /api/finance/bank/overview` · `GET/POST /api/finance/bank/statements` · `POST …/statements/preview` | `finance:view` · `bank:reconcile` | Ringkasan per akun bank; daftar/impor rekening koran (`csv` teks atau `lines[]`); pratinjau pemetaan CSV |
| `GET /api/finance/bank/statements/:id?format=json\|csv\|xlsx\|pdf` · `DELETE` | `finance:view` · `bank:reconcile` | Ruang kerja rekonsiliasi atau laporan rekonsiliasi; hapus rekening koran draft. `DELETE` ditolak `409` bila masih ada entri kas terikat ke barisnya: `reason: "STATEMENT_HAS_PENDING_ENTRIES"` (selesaikan pengajuan dulu) atau `"STATEMENT_HAS_BOUND_ENTRIES"` (gunakan `archive`) |
| `POST …/statements/:id/archive` | `bank:reconcile` | Arsipkan draft (`{ reason }`, ≥ 5 karakter): status `ARCHIVED` (hanya-baca), pencocokan dilepas, entri kas **tidak** dibalik; periode dapat diimpor ulang. Ditolak bila ada pengajuan menunggu atau rekening koran bukan draft |
| `POST …/statements/:id/auto-match` · `POST …/finalize\|reopen` | `bank:reconcile` · `bank:finalize` | Cocokkan otomatis (tak ambigu); finalisasi (selisih harus 0) dan buka kembali (`{reason}`, hanya yang terakhir) hanya Finance/Admin |
| `POST /api/finance/bank/lines/:id/match\|unmatch\|entry` | `bank:reconcile` | Cocokkan satu baris dengan transaksi buku, batalkan, atau catat entri kas dari mutasi (`{ counterAccountId }` → `{ status: "MATCHED" \| "PENDING_APPROVAL" }`; entri staf menunggu persetujuan lalu **otomatis dicocokkan saat disetujui**). Pembuatan entri + pencocokan **atomik** dalam satu transaksi yang mengunci rekening koran; satu baris hanya boleh punya satu entri aktif (dijaga juga oleh trigger database) → permintaan kedua `409 CONFLICT` dengan `reason: "LINE_ENTRY_EXISTS"` (+ `entryStatus`, `createdByName`). **Transaksi serupa** (nominal sama, tanggal ± 7 hari, belum tercocok) → `409 DUPLICATE_SUSPECTED` dengan `reason: "SIMILAR_BOOK_ITEM"` dan `similar[]` (id, type, date, amount, label, accountName, reference, recordedByName); ulangi dengan `{ confirmSimilar: true, similarReason }` (≥ 5 karakter, tercatat di audit) bila memang transaksi terpisah. `match` pada baris dengan pengajuan menunggu → `409 reason: "LINE_HAS_PENDING_CLAIM"`; entri dari mutasi ke baris lain → `409 reason: "ENTRY_BOUND_TO_OTHER_LINE"`. Persetujuan (`POST /api/finance/entries/:id/approve`) pada entri dari mutasi dan pencocokannya **satu paket**: bila pencocokan gagal → `409 reason: "APPROVAL_MATCH_FAILED"`, persetujuan dibatalkan, pengajuan tetap menunggu |
| `POST /api/finance/bank/lines/:id/correct` | `expense:void` (Finance/Admin) | **Koreksi atomik** `{ counterAccountId, reason, description?, expectedEntryId }` (`expectedEntryId` = entri yang tampil di layar; bila sudah berganti — mis. pengguna lain sudah mengoreksi — `409 STALE_VIEW` dan tidak ada yang berubah: muat ulang lalu putuskan lagi) untuk baris yang **seluruh** pencocokannya adalah entri yang dibuat dari baris itu (termasuk riwayat koreksi sebelumnya; dapat diulang) pada rekening koran DRAFT yang periodenya mencakup hari ini: pembalikan + entri pengganti + pencocokan ulang dalam satu transaksi → `{ reversalId, replacementId }`. **Pembalik dan pengganti sama-sama bertanggal hari koreksi** sehingga saldo kas pada setiap tanggal sebelumnya tidak berubah. Ditolak `409`: `CORRECTION_NOT_APPLICABLE`, `CORRECTION_OUT_OF_PERIOD` (tidak ada yang berubah; tanggal/periode tidak diubah otomatis), `CORRECTION_PERIOD_CLOSED` (hanya bila **hari koreksi** tertutup bukunya). |
| `POST /api/finance/entries/:id/reverse` · `POST /api/payments/:id/reverse` · `POST /api/finance/transfers/:id/reverse` | `expense:void` · `payment:reverse` | Pembalikan item yang **sudah dicocokkan dengan mutasi bank** (rekening koran DRAFT maupun FINAL) → `409 reason: "ITEM_MATCHED_IN_STATEMENT"` (+ `sourceType`, `statementStatus`) dengan arahan (Koreksi / **Refund** untuk pembayaran invoice, transaksi baru untuk entri kas & transfer / lepaskan atau buka kembali rekonsiliasi). `GET …/bank/statements/:id` memuat `summary.warnings[]` (mis. pembalik atas transaksi tercocok) dan `outstanding[].reversesMatched`; peringatan tidak menghalangi finalisasi. Pihak yang kalah balapan mendapat `409 LINE_ENTRY_EXISTS` atau `LINE_ALREADY_MATCHED` dengan pesan yang jelas |
| `POST /api/finance/proof` | `expense:record` | Unggah bukti pengeluaran (PNG/JPEG/PDF) |
| `GET /api/files/:id` | tergantung jenis | Logo/cap/tanda tangan/bukti bayar (diunduh, bukan dirender inline) |

## Notifikasi desktop (`/api/account/notifications/*`)

Semua pengguna yang masuk (tanpa izin khusus — pengaturan pribadi); non-GET wajib `Origin` yang sama. Penjelasan arsitektur: ARCHITECTURE.md §10k.

| Metode & path | Fungsi |
|---|---|
| `GET /api/account/notifications` | `{ configured, publicKey, categories[{id,label,description,enabled}], devices[{id,label,fingerprint,createdAt,lastSuccessAt,failureCount}] }`. `categories` = yang sesuai izin peran pemanggil. Endpoint/kunci langganan **tidak** dikembalikan. |
| `POST /api/account/notifications/subscriptions` | `{ endpoint, keys:{p256dh,auth} }` (hasil `PushSubscription.toJSON()`) → `201` perangkat. Idempoten menurut endpoint; endpoint harus layanan push resmi (`422` bila bukan); `409 {reason:"PUSH_DISABLED"}` bila server belum berkunci VAPID; maks 10 perangkat (yang tertua digantikan). |
| `DELETE /api/account/notifications/subscriptions/:id` | Hapus perangkat milik sendiri (`404` bila bukan milik sendiri). |
| `PATCH /api/account/notifications/preferences` | `{ category, enabled }` — `403` bila kategori tidak tersedia untuk peran pemanggil, `422` bila bentuk salah. |
| `POST /api/account/notifications/test` | Antrekan + kirim notifikasi uji ke perangkat pemanggil sendiri → `{ delivered, devices, devicesRemoved }` (`delivered:false` = layanan push belum menerima; server mencoba ulang otomatis; `devicesRemoved > 0` = layanan push menyatakan perangkat sudah tidak berlaku (404/410) sehingga dihapus — aktifkan ulang). `409` bila belum ada perangkat/fitur nonaktif; `429` bila > 3 per menit. |

## Contoh (dari browser pada origin yang sama)

```js
// Membuat draft invoice 7 Pax Demi Chef lalu menerbitkannya
const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json());

const { data: draft } = await post("/api/invoices", {
  customerId, invoiceDate: "2026-01-13", paymentMethod: "Transfer", paymentTermDays: 4, dueDateBasis: "CALENDAR_DAYS",
  lines: [{ productId, description: "Biaya Diklat & Uji Kompetensi\nBidang Food Production\n(Skema Demi Chef)",
            quantity: 7, unit: "Pax", unitPrice: 2000000, discount: 0, taxConfigId: null }],
  extraDiscount: 0, transport: 0, admin: 0, downPayment: 0,
});
// draft.amounts.total === 14000000  (dihitung server)
const { data: issued } = await post(`/api/invoices/${draft.id}/issue`, { expectedTotalAmount: draft.amounts.total });
// issued.number === "00435", issued.dueDate === "2026-01-17"
window.open(`/api/invoices/${issued.id}/pdf`);   // pratinjau; ?download=1 untuk mengunduh
```


## Transfer & setoran pajak anti-ganda (`POST /api/finance/transfers`, `POST /api/finance/taxes/payments`)

Pola sama dengan pembayaran invoice; pemeriksaan dijalankan di server di dalam transaksi yang diserialkan kunci penasihat (permintaan bersamaan diproses satu per satu).

| Perilaku | Respons |
|---|---|
| `requestKey` (UUID) **wajib**; satu per percobaan pencatatan, **dipertahankan saat mengirim ulang** | tanpa ID → `422` (`fieldErrors.requestKey`) |
| Baru | `201` + data |
| ID sama + isi sama (kirim ulang) | `200` + data yang sudah tercatat, `replayed: true`; tidak ada efek baru. Diperiksa **sebelum** pengecekan buku ditutup, dan tetap berlaku walau yang asli sudah dibalik |
| ID sama + isi berbeda / pengguna lain | `409 CONFLICT`, `reason: "REQUEST_KEY_MISMATCH"` |
| **Transfer serupa**: transfer aktif (belum dibalik) dengan akun asal, akun tujuan, nominal sama, dan referensi sama (tidak kosong), atau tanggal sama bila salah satu referensi kosong; ID berbeda | `409 DUPLICATE_SUSPECTED` + `similar` (id, tanggal, nominal, akun, referensi, keterangan, pencatat, waktu) |
| **Setoran pajak serupa**: setoran aktif dengan **NTPN sama** (tanpa peduli huruf/spasi/nominal/tanggal/jenis), atau jenis + masa + nominal + tanggal sama | `409 DUPLICATE_SUSPECTED` + `similar` (…, `matchedBy`: `NTPN` \| `MASA_NOMINAL_TANGGAL`) |
| Melanjutkan dari peringatan | kirim ulang dengan `confirmDuplicate: true` + `duplicateReason` (≥ 5 karakter); disimpan pada baris dan audit log |
| Pemulihan setelah respons hilang | `GET /api/finance/transfers/request/:key` · `GET /api/finance/taxes/payments/request/:key` → data milik pengguna itu, atau `data: null` |

Database: kolom `requestKey` (unik, nullable), `requestHash`, `duplicateOverrideReason` pada `cash_transfers` dan `cash_entries` (entri lama tetap NULL); trigger guard `cash_entries` menolak perubahan ID/alasan saat keputusan persetujuan.

## Entri kas biasa anti-ganda (`POST /api/finance/entries`)

Berlaku untuk jalur UI/API (pengeluaran, penerimaan lain, non-operasional). Pemanggil internal (layanan lain, seed) memakai perilaku dasar tanpa lapisan ini.

| Perilaku | Respons |
|---|---|
| `requestKey` (UUID) **wajib**; satu per percobaan pencatatan, dipertahankan saat mengirim ulang | tanpa ID → `422` (`fieldErrors.requestKey`) |
| Baru | `201` + entri |
| ID sama + isi sama (kirim ulang) | `200` + entri yang sudah tercatat, `replayed: true` — apa pun statusnya sekarang (menunggu, berlaku, ditolak, sudah dibalik); tanpa efek baru |
| ID sama + isi berbeda / pengguna lain | `409`, `reason: "REQUEST_KEY_MISMATCH"` |
| ID yang pengajuannya sudah **dibatalkan** pencatat (entri dihapus; jejak ID disimpan di `request_tombstones`, append-only) | `409`, `reason: "REQUEST_CANCELLED"` — tidak membuat pengajuan baru; ID baru diperlukan |
| **Entri serupa** aktif (menunggu/berlaku, belum dibalik) pada akun + arah + nominal sama, dengan nomor bukti sama (spasi/tanda baca/huruf diabaikan), atau tanggal + kategori + penerima/pemberi sama kecuali kedua nomor bukti terisi dan berbeda; ID berbeda | `409 DUPLICATE_SUSPECTED` + `similar` (…, `matchedBy`: `NO_BUKTI` \| `TANGGAL_KATEGORI`, `status`) |
| Melanjutkan dari peringatan | `confirmDuplicate: true` + `duplicateReason` (≥ 5 karakter); disimpan pada baris dan audit log |
| Pemulihan | `GET /api/finance/entries/request/:key` → `{ state: "SAVED", entry }`, `{ state: "CANCELLED", cancelledAt, summary }`, atau `data: null` |

Pencarian serupa membaca **semua** kandidat (tanpa batas jumlah). Database: `cash_entries.requestKey` (unik, nullable), `requestHash`, `duplicateOverrideReason`; tabel `request_tombstones` (append-only) + trigger yang menolak entri baru ber-ID yang pernah dibatalkan.

## Akun kas/bank wajib & tanggal saldo awal

Berlaku untuk **pembayaran invoice, DP, dan refund uang** (bukan refund PPh saja). `GET /api/finance/cash-accounts/options` mengembalikan `{ id, name, kind, isDefault, openingDate }` — `isDefault` hanya **saran** untuk antarmuka; server tidak pernah memilihkan akun.

| Kondisi | Respons |
|---|---|
| `cashAccountId` kosong | `422` (`fieldErrors.cashAccountId`: "Pilih akun kas/bank … (wajib)") |
| Akun tidak ada / nonaktif | `422` |
| Tanggal < saldo awal akun | `422` (`fieldErrors` pada tanggal dan akun) — tidak ada tombol timpa |
| Tanggal = saldo awal akun, tanpa `confirmOpeningDate` | `409 CONFLICT`, `reason: "OPENING_DATE_CONFIRM_REQUIRED"` (+ `accountName`, `openingDate`); kirim ulang dengan `confirmOpeningDate: true` setelah memastikan saldo awal belum memuat transaksi hari itu |
| Tanggal terima < tanggal invoice | **Boleh** selama ≥ saldo awal akun dan periode belum ditutup |

Aturan yang sama dijaga trigger basis data (SQL langsung pun ditolak).

## Pembalikan atas pembayaran sebelum saldo awal

Pembayaran **berakun** yang bertanggal **sebelum saldo awal akunnya** dilewati buku (diperlakukan sebagai bagian saldo awal; belum tentu terbukti); pembaliknya (bertanggal hari pembalikan) dihitung kecuali dinyatakan **salah catat**. Pembayaran tanpa akun tidak dilewati (masuk 1-1450). Pasangan pembayaran → pembalik pada hari berbeda yang keduanya sesudah saldo awal tidak termasuk klasifikasi ini. Tidak ada aturan otomatis.

| Endpoint | Izin | Perilaku |
|---|---|---|
| `POST /api/payments/:id/reverse` `{ reason, preOpeningKind? }` | `payment:reverse` | Bila pembayaran asal berakun dan bertanggal sebelum saldo awal akunnya: **wajib** `preOpeningKind: "RECORDING_ERROR"`, kalau tidak `409 PRE_OPENING_REVERSAL_KIND_REQUIRED` (pesan mengarahkan ke Refund untuk uang yang memang sudah masuk lalu dikembalikan). Dengan `RECORDING_ERROR`: baris pembalik **dan** keputusan dibuat dalam satu transaksi; pembalik langsung dilewati bersama aslinya. Pembayaran yang aslinya dihitung buku: tanpa perubahan |
| `GET /api/finance/reversal-reviews?status=PENDING\|DECIDED\|ALL` | `finance:view` | Pembalikan yang perlu/sudah diputuskan: pembayaran asal & pembalik, keputusan + riwayat, `matchedToBank`, `replacements`, `suggestion` (saran, bukan keputusan), `impactIfRecordingError` (saldo, pendapatan, PPN, PPh), `effectLock` |
| `POST /api/finance/reversal-reviews/:reversalId` `{ kind: "RECORDING_ERROR" \| "MONEY_MOVED", reason }` | `payment:reverse` | Mencatat keputusan (append-only, audit log). `409`: `REVERSAL_MATCHED_TO_BANK` (sudah tercocok mutasi bank → tidak boleh salah catat), `REVIEW_EFFECT_LOCKED` (periode ditutup / rekonsiliasi FINAL memuat tanggal pembalik; hanya bila status dihitung/dilewati berubah), `REVIEW_ALREADY_DECIDED`, `REVIEW_NOT_APPLICABLE` |

`GET /api/payments` memuat `beforeOpening` dan `accountOpeningDate` pada setiap baris pembayaran. Peringatan "pembalikan belum diklasifikasikan" tampil di Kas & Bank, Laporan Keuangan, lonceng (`reversal-review`), dan sebagai pemeriksaan PERINGATAN Tutup Buku.

## Jurnal manual: ID permintaan dan jurnal serupa

| Endpoint | Izin | Perilaku |
|---|---|---|
| `POST /api/finance/journals` `{ requestKey, kind?, journalDate, description, reference?, lines[], confirmDuplicate?, duplicateReason? }` | `journal:record` | `requestKey` (UUID) **wajib** (tanpa → `422`). Jurnal baru → `201`; kirim ulang ID + isi sama → `200` + jurnal yang sama (`replayed: true`); ID sama + isi berbeda atau milik pengguna lain → `409` `reason: REQUEST_KEY_MISMATCH`. Jurnal serupa → `409 DUPLICATE_SUSPECTED` `reason: SIMILAR_JOURNAL` + `similar` (`matchedBy`: `ISI_SAMA` \| `REFERENSI_SAMA` \| `SALDO_AWAL_AKUN_SAMA`); lanjut dengan `confirmDuplicate: true` + `duplicateReason` ≥ 5 karakter (tanpa → `422`). Periode tertutup → `409` kunci buku (dijawab lebih dulu daripada peringatan serupa). |
| `GET /api/finance/journals/request/:key` | `journal:record` | Pemulihan: jurnal milik pengguna ini menurut ID permintaannya, atau `data: null`. |
| `GET/POST /api/finance/accrual-journals` | `journal:record` | Jurnal penyesuaian akrual (WP-06). GET: `?from=&to=&kind=&page=&pageSize=`. POST `{ requestKey, kind (ACCRUED_EXPENSE\|ACCRUED_REVENUE\|OPENING\|OTHER), journalDate? (wajib kecuali OPENING = tanggal mulai buku akrual), autoReverse?, description, reference?, templateId?, lines[], confirmDuplicate?, duplicateReason? }` — hanya akun pendapatan/beban (kecuali 4-1900), 1-1310, 2-1400. `201` baru; kirim ulang → `200 replayed`; `409 REQUEST_KEY_MISMATCH`; serupa → `409 DUPLICATE_SUSPECTED` (`matchedBy`: `TEMPLAT_SUDAH_DICATAT` \| `REFERENSI_SAMA` \| `ISI_SAMA` \| `SALDO_AWAL_AKUN_SAMA`). DTO memuat `autoReverseOn` dan `belowMateriality` (peringatan lunak). Buku akrual belum aktif → `409` |
| `POST /api/finance/accrual-journals/:id/reverse` `{ reason }` | `expense:void` + `journal:record` | Pembalikan bertanggal hari ini (OPENING: tanggal mulai buku akrual), sekali saja; jurnal yang dibalik otomatis hanya sebelum tanggal 1 bulan berikutnya (`409 ALREADY_AUTO_REVERSED`) |
| `GET /api/finance/accrual-journals/request/:key` | `journal:record` | Pemulihan menurut ID permintaan, atau `data: null` |
| `GET/POST /api/finance/vendors` · `GET/PUT/PATCH /api/finance/vendors/:id` | GET `finance:view` atau `bill:record`; POST/PUT `bill:record`; PATCH `{ isActive }` `bill:approve` | Pemasok (WP-07) `{ name, npwp?, contactName?, phone?, email?, address?, notes?, confirmDistinct? }`. Nama sama (badan usaha diabaikan) → `409`; NPWP/email sama → `409` `needsConfirmation` (kirim ulang dengan `confirmDistinct: true`). GET daftar: `?q=&status=active\|archived\|all&page=&pageSize=` (+ jumlah tagihan terbuka & sisa) |
| `GET/POST /api/finance/bills` | GET `finance:view` atau `bill:record`; POST `bill:record` | Tagihan pemasok. GET: `?status=&view=OPEN\|OVERDUE&vendorId=&q=&mine=&page=&pageSize=`. POST `{ requestKey, vendorId, billNumber, billDate, dueDate?, description, vatAmount?, proofFileId?, lines[{ accountId, amount, description? }], confirmDuplicate?, duplicateReason? }` — `201` baru (FM/Admin langsung berlaku, Staf menunggu); kirim ulang → `200 replayed`; `409 REQUEST_KEY_MISMATCH` \| `BILL_NUMBER_EXISTS` \| `DUPLICATE_SUSPECTED` (`SIMILAR_BILL`); buku akrual belum aktif → `409` |
| `GET /api/finance/bills/:id` | `finance:view` atau `bill:record`; `?linkable=1`: `expense:record` | Detail (baris, dibayar, menunggu, sisa, tersedia, pembayaran). `?linkable=1` → entri kas keluar yang dapat ditautkan (izin `expense:record`; Staf hanya entri miliknya yang menunggu; tagihan bukan disetujui → daftar kosong) |
| `POST /api/finance/bills/:id/approve` · `/reject { reason }` · `/cancel { reason }` | `bill:approve` (maker ≠ checker) | Setujui/tolak tagihan menunggu; batalkan tagihan disetujui tanpa pembayaran hidup (`409 BILL_HAS_PAYMENTS`) |
| `POST /api/finance/bills/:id/withdraw` | `bill:record` (pencatat) | Tarik tagihan sendiri yang masih menunggu |
| `POST /api/finance/bills/:id/pay` | `expense:record` | Isi = entri kas (`requestKey`, `entryDate`, `cashAccountId`, `counterAccountId` ∈ akun baris, `amount`, …; arah dipaksa keluar). Membuat entri + tautan; `201` / `200 replayed`; anti-ganda entri kas berlaku |
| `POST /api/finance/bills/:id/link` `{ cashEntryId, amount }` | `expense:record` (Staf: hanya entri miliknya yang menunggu) | Tautkan entri yang sudah ada; `409 ALREADY_LINKED`; nominal ≤ sisa tagihan pada tanggal entri dan ≤ sisa entri |
| `GET /api/finance/bills/request/:key` | `bill:record` | Pemulihan menurut ID permintaan, atau `data: null` |
| `GET/POST /api/finance/entries/:id/prepaid` | GET `finance:view` (atau pencatat entri); POST `expense:record` — Staf hanya entri miliknya yang menunggu, `expense:approve` entri mana pun | Jadwal beban dibayar di muka (WP-08). GET → `{ entry, versions[], plan { expensedAtEntry, remainingToday, segments[] }, canEdit, blockedReason }`. POST `{ coverageStart, coverageEnd, amount?, reason? (wajib ≥ 5 bila mengubah), expectedSeq }` → versi baru; kirim ulang isi sama → tidak dobel; `409 PREPAID_CHANGED` (seq usang) \| `ENTRY_NOT_ELIGIBLE` \| `ENTRY_LINKED_TO_BILL`; buku akrual belum aktif → `409` |
| `GET /api/finance/accrual-opening` | `finance:view` | Wizard saldo awal akrual (WP-09): `can`, `previewHash`, bagian 1–8, `checks[]`, `canLock`, `lock`, `lockVerified`, `history` |
| `POST /api/finance/accrual-opening/lock` | `accrual:open` | `{ reason, expectedHash, confirmedJournals[], inventoryComplete: true, none { bills, accrued, prepaid } }` → kunci + foto; `409 CHECKS_FAILED` \| `OPENING_CHANGED` \| sudah terkunci |
| `POST /api/finance/accrual-opening/reopen` | `accrual:open` | `{ reason }` (≥ 5) → buka kunci |
| `POST /api/finance/accrual-opening/inventory` | `revenue:reschedule` | `{ lines[{ itemId, programStart, programEnd, reason? }], reason? }` — isi/koreksi periode program invoice < `S` (koreksi butuh alasan; setelah kunci → `409`) |
| `POST /api/finance/accrual-opening/import/preview` | G0-1 `revenue:reschedule`; lainnya `accrual:open` | `{ kind: programs\|bills\|accrued\|prepaid, csv, proofFileId?, confirmNewVendors?, picks?, reason? }` → baris + galat, tanpa menulis |
| `POST /api/finance/accrual-opening/import` | sama | Isi pratinjau + `requestKey` → `201` (kirim ulang `200`, hasil sama); baris belum valid → `422`; `409 REQUEST_KEY_MISMATCH` (keputusan #93; dulu `REQUEST_KEY_REUSED`) |
| `GET/POST /api/finance/accrual-templates` · `PATCH /api/finance/accrual-templates/:id` | `journal:record` | Templat berulang `{ kind (ACCRUED_EXPENSE\|ACCRUED_REVENUE), name, accountId, estimatedAmount, description? }`; ubah `{ expectedVersion, name?, accountId?, estimatedAmount?, description?, active? }` (`409 VERSION_MISMATCH`). Tidak dapat dihapus |
| `GET /api/finance/accrual-templates/pending?month=YYYY-MM` | `journal:record` | Templat aktif yang belum dicatat pada bulan itu |

## Pengaman ganda lintas modul (DP · pembayaran invoice · penerimaan lain)

Uang masuk yang sama tidak boleh lolos tanpa peringatan lewat pintu mana pun, pada semua urutan. Kriteria serupa: akun sama + nominal uang sama + tanggal dalam ±7 hari. Semua jawaban `409 DUPLICATE_SUSPECTED` dapat dilanjutkan dengan `confirmDuplicate: true` + `duplicateReason` (≥ 5 karakter; tanpa alasan → `422`).

| Endpoint | `error.reason` | Isi |
|---|---|---|
| `POST /api/invoices/:id/issue` (DP > 0) | `DP_SIMILAR_BOOK_ITEM` | `similar[]`: entri kas masuk **atau** pembayaran invoice yang mirip DP; penerbitan dibatalkan seluruhnya (tanpa nomor/DP). |
| `POST /api/finance/entries` (arah `IN`) | `SIMILAR_INVOICE_PAYMENT` | `similarPayment`: DP / pembayaran invoice yang sudah ada (`isDownPayment`, `invoiceNumber`). Tanpa `reason`: entri serupa sesama penerimaan lain → `similar` (perilaku lama). |
| `POST /api/payments` | `SIMILAR_CASH_ENTRY` | `similarReceipt`: entri kas masuk (menunggu persetujuan/berlaku) bernominal sama pada akun yang sama. Pembayaran serupa pada invoice yang sama → `similar` (perilaku lama). |

Dua permintaan serentak (mis. DP diterbitkan bersamaan dengan penerimaan lain) diserialkan oleh kunci (akun, nominal): tepat satu lolos, yang kedua mendapat `409`.

## Pemeriksaan & pengaitan pembayaran lama (Tahap 2)

Memeriksa **semua** pembayaran dalam lima kelompok (`NO_ACCOUNT`, `ACCOUNT`, `OPENING`, `REVERSAL_REFUND`, `DUPLICATE`). Tidak ada parameter paksa/timpa: penahan keras selalu menolak (`409`).

| Endpoint | Izin | Perilaku |
|---|---|---|
| `GET /api/finance/payment-checks?category=&invoice=&accountId=&q=&proof=NONE&open=1&page=&pageSize=` | `finance:view` | Daftar pembayaran + bendera (`NO_ACCOUNT`, `ACCOUNT_UNPROVEN`, `BEFORE_OPENING`, `AT_OPENING`, `HAS_REVERSAL`, `HAS_REFUND`, `POSSIBLE_DUPLICATE`), `accountProof` (`BANK_MATCHED` \| `CONFIRMED` \| `NONE` \| `N/A`), butir `open` yang masih perlu tindakan, bukti (`evidence`), jejak pemeriksaan, dan `summary` (`openByCategory` = perlu tindakan; `flaggedByCategory` = pembayaran berbendera pada kelompok itu, dipakai kartu "pembalikan/refund" yang hanya informasi). `evidence.refunds[]` memuat `reversed` (refund sudah dibatalkan) dan `evidence.refundNet` = uang/PPh refund **neto** (refund yang dibatalkan tidak dihitung). `proof=NONE` = rekening terisi yang belum terbukti. |
| `POST /api/finance/payment-checks/:id/preview` `{ accountId }` | `finance:view` | Pratinjau pengaitan: `allowed`, `holds[]` (penahan keras), `warnings[]` (+`requires`), `impact` (saldo akun, 1-1450, pendapatan, PPN), `rows` (pembayaran + pembaliknya), `token`. |
| `POST /api/finance/payment-checks/:id/allocate` `{ accountId, reason, token, confirmOpeningDate?, notDuplicateReason? }` | `payment:reverse` | Mengisi akun yang **kosong** (pembayaran + pembaliknya) dengan jejak append-only + audit log, setelah pemeriksaan ulang di dalam transaksi. `409`: `ALLOCATION_HELD` (`details.holds`: `BEFORE_OPENING`, `PERIOD_CLOSED`, `RECON_FINAL`, `ACCOUNT_INACTIVE`, `ALREADY_ALLOCATED`, `NOT_ALLOCATABLE`), `PREVIEW_STALE` (bukti berubah sejak pratinjau), `OPENING_DATE_CONFIRM_REQUIRED`; `422` bila peringatan `POSSIBLE_DUPLICATE` tanpa `notDuplicateReason`. |
| `POST /api/finance/payment-checks/:id/confirm` `{ kind, reason }` | `payment:reverse` | `kind`: `CONFIRM_ACCOUNT`, `CONFIRM_IN_OPENING`, `CONFIRM_OPENING_EXCLUDES`, `CONFIRM_NOT_DUPLICATE`. Mencatat bahwa butir sudah diperiksa dengan bukti; **tidak mengubah angka**. `409`: `CHECK_NOT_APPLICABLE`, `CHECK_ALREADY_CONFIRMED`. |
| `GET /api/finance/payment-checks/:id/test-data` | `finance:view` | Keadaan penandaan data uji + syarat kelayakan **saat ini** (`testData.state` `NONE`/`REVIEWED`/`STALE`/`REOPENED`, `testData.eligibility.checks[]` {`code`,`ok`,`label`,`detail`}, `testData.reversal`, `testData.decisions[]`, `testData.current`). Daftar `GET /api/finance/payment-checks` memuat `testData`, `needsAttention`, `summary.testData` {`reviewed`,`stale`,`reopened`,`eligibleUnreviewed`} dan filter `reviewed=1` ("Sudah ditinjau"); `open=1` = perlu perhatian (kelompok terbuka ATAU penandaan tidak berlaku lagi). |
| `POST /api/finance/payment-checks/:id/test-data` `{ reason, confirmed: true, requestKey? }` | `payment:reverse` | Menandai pembayaran sebagai **data uji yang sudah diperiksa** (hanya menutup pemeriksaan; tidak mengubah pembukuan). Alasan ≥10 karakter dan `confirmed: true` wajib (`422`). Server memeriksa ulang semua syarat: `409` `NOT_ELIGIBLE` (`details.failures[]`: `INVOICE_CANCELLED`, `HAS_REVERSAL`, `NEUTRAL`, `SAME_DATE`, `PAYMENT_NO_ACCOUNT`, `REVERSAL_NO_ACCOUNT`, `NO_ACTIVE_REFUND`, `NO_BANK_MATCH`), `ALREADY_REVIEWED`, `STALE_REVIEW` (buka kembali dulu), `REQUEST_KEY_MISMATCH`. `requestKey` sama + isi sama → hasil sama (`replayed: true`). Keputusan + audit log `payment.test_data_review` dalam satu transaksi. |
| `POST /api/finance/payment-checks/:id/test-data/reopen` `{ reason, requestKey? }` | `payment:reverse` | Membuka kembali penandaan (alasan ≥10 karakter). Keputusan lama tetap sebagai riwayat; audit log `payment.test_data_reopen`. `409` `NOT_REVIEWED` bila tidak ada penandaan yang berlaku. |
| `GET /api/finance/payment-checks/invoice/:ref` | `finance:view` | Pemeriksaan DP invoice (nomor atau id): tiap DP → akun penerima, tanggal, hubungan dengan saldo awal (`BEFORE` \| `AT` \| `AFTER`), `bookEffect` (`ACCOUNT_BALANCE` \| `UNALLOCATED_ONLY` = hanya akun penampung 1-1450 \| `SKIPPED_BEFORE_OPENING` \| `REVERSED`), `confirmedInOpening` (hanya terisi setelah Finance mengonfirmasi; DP sebelum saldo awal tanpa konfirmasi = "perlu pemeriksaan"), sudah dibalik, mutasi bank bernominal sama di akun mana pun, kesimpulan; rincian DP di draft; catatan. **Hanya-baca.** |

Audit baca-saja untuk salinan data: `npm run db:audit-payments [-- --invoice 01151] [-- --all]`.

## DP diterima pada invoice

`POST/PUT /api/invoices` menerima rincian DP (semua opsional pada draft, **wajib lengkap saat diajukan/diterbitkan bila `downPayment` > 0**): `dpReceivedDate` (tanggal uang masuk, tidak di masa depan), `dpCashAccountId`, `dpMethod`, `dpReference`, `dpProofFileId` (bukti penerimaan, jenis `PAYMENT_PROOF`; **wajib** bersama tanggal, akun, dan metode — tanpa bukti `422` dengan `fieldErrors.dpProofFileId`; referensi tetap opsional), `dpWithholdingAmount` + `dpWithholdingRef` (PPh dipotong; < nilai DP), `dpOpeningConfirmed` (konfirmasi bila tanggal = saldo awal akun), serta `paymentNote` (≤ 500 karakter; dicetak di PDF, dibekukan saat terbit). Respons invoice memuat `paymentNote` dan `downPaymentDetail`.

| Langkah | Perilaku |
|---|---|
| `submit` / `issue` dengan DP > 0 tanpa tanggal/akun/metode | `422` dengan `fieldErrors` (`dpReceivedDate`, `dpCashAccountId`, `dpMethod`); tidak ada yang terbit |
| `issue` | Dalam **satu transaksi**: nomor dialokasikan **dan** DP dibukukan sebagai pembayaran (tanggal & akun dari rincian, `isDownPayment`). Gagal salah satu → semuanya dibatalkan |
| DP serupa dengan entri kas masuk / pembayaran lain (akun & nominal sama, ±7 hari) | `409 DUPLICATE_SUSPECTED`, `reason: "DP_SIMILAR_BOOK_ITEM"` + `similar[]`; lanjut dengan `confirmDuplicate: true` + `duplicateReason` (≥ 5 karakter) |
| Invoice tanpa DP | Terbit seperti biasa |

## Pembayaran anti-ganda (`POST /api/payments`)

| Perilaku | Respons |
|---|---|
| `requestKey` (UUID) wajib; buat satu per percobaan pencatatan dan **pertahankan saat mengirim ulang** | tanpa ID → `422` (`fieldErrors.requestKey`) |
| Pembayaran baru | `201` + pembayaran |
| ID sama + isi sama (pengiriman ulang) | `200` + pembayaran yang sudah tercatat, `replayed: true`; tidak ada pembayaran/saldo/kas baru. Diperiksa **sebelum** pengecekan "sudah lunas"/"buku ditutup" |
| ID sama + isi berbeda / invoice berbeda / pengguna lain | `409 CONFLICT`, `reason: "REQUEST_KEY_MISMATCH"` |
| Pembayaran **serupa** aktif (invoice, nominal, PPh, metode sama; referensi sama, atau tanggal sama bila referensi kosong; yang sudah dibalik diabaikan) dengan ID berbeda | `409 DUPLICATE_SUSPECTED` + `similar` (id, nominal, metode, tanggal, referensi, pencatat, waktu) |
| Melanjutkan dari peringatan serupa | kirim ulang dengan `confirmDuplicate: true` + `duplicateReason` (≥ 5 karakter); alasan disimpan pada baris pembayaran dan audit log |
| Pemulihan setelah respons hilang | `GET /api/payments/request/:key` → pembayaran milik pengguna itu, atau `data: null` |

Semua pemeriksaan dijalankan di server di dalam transaksi yang mengunci invoice, sehingga permintaan bersamaan diproses satu per satu. Database: kolom `payments.requestKey` (unik, nullable), `requestHash`, `duplicateOverrideReason`; pembayaran lama dan DP otomatis tetap tanpa ID.

### Refund pembayaran

Uang yang **dikembalikan kepada pelanggan** atas satu pembayaran. Satu baris ledger pembayaran `entryType: "REFUND"` bernilai **negatif** yang menunjuk pembayaran asal (`refundsPaymentId`); pembayaran asal **tidak dibalik** sehingga pencocokannya dengan mutasi masuk tetap menjadi riwayat. Uang keluar tercatat **sekali** (jangan juga dicatat sebagai pengeluaran biasa): saldo kas, sisa tagihan, PPN, register PPh, laporan, dan rekonsiliasi memakai baris yang sama. Refund dicocokkan ke mutasi pengembalian seperti transaksi buku lain (nilai negatif).

`POST /api/payments/:id/refund` (izin `payment:reverse`; `invoice:cancel` tambahan bila `cancelInvoice` dikirim):

| Field | Keterangan |
|---|---|
| `amount` (≥ 0) | Uang yang dikembalikan. Kumulatif ≤ uang pembayaran asal (refund sebagian boleh berulang sampai habis). **0 = refund khusus PPh** (bukti potong dibatalkan, tanpa uang keluar): wajib `withholdingAmount` > 0, tidak menyentuh kas/bank, `cashAccountId` diabaikan |
| `withholdingAmount` (default 0) | PPh dipotong pelanggan yang **ikut dibatalkan** (bukan uang keluar). Kumulatif ≤ PPh pembayaran asal. Wajib disertakan bila ingin invoice kembali ke pembayaran Rp0 |
| `refundDate` | Tidak di masa depan, tidak mendahului tanggal pembayaran asal, buku harus terbuka |
| `method`, `reason` (≥ 5 karakter), `reference?`, `note?`, `proofFileId?` | `reason` wajib dan tercatat di audit |
| `cashAccountId` | Akun kas/bank yang membayar — **wajib bila `amount` > 0** (tidak harus sama dengan akun pembayaran asal); refund PPh saja (`amount` 0) tidak memakai akun. Tanggal refund < saldo awal akun ditolak; = saldo awal perlu `confirmOpeningDate: true` |
| `requestKey` (UUID wajib), `confirmDuplicate?`, `duplicateReason?` | Anti-ganda, pola sama dengan pembayaran |
| `cancelInvoice?` `{ reason, createReplacement? }` | Batalkan invoice dalam **transaksi yang sama**. Hanya bila setelah refund pembayaran aktif invoice = Rp0; jika tidak → `409 REFUND_INVOICE_NOT_CLEARED` dan **seluruh** transaksi dibatalkan (tidak ada refund tersisa). Respons memuat `invoiceCancelled`, `replacementId` |

**Nota kredit (WP-05):** refund bertanggal ≥ tanggal mulai buku akrual dan ≥ tanggal invoice otomatis membuat nota kredit TERBIT dalam transaksi yang sama; respons memuat `creditNoteNumber`. Pembalikan refund (`POST /api/payments/:id/reverse` atas baris REFUND) membatalkannya; respons memuat `creditNoteNumber`. Pembayaran baru dibatasi sisa tagihan **setelah nota kredit** (`409 SETTLED_BY_CREDIT_NOTE` bila sudah habis).

| Perilaku | Respons |
|---|---|
| Refund baru | `201` + baris refund (`amount`, `withholdingAmount`, `vatAmount` negatif) |
| ID sama + isi sama (kirim ulang) | `200`, `replayed: true`; tidak ada efek baru. Diperiksa **sebelum** pengecekan status invoice (refund yang membatalkan invoice tetap dijawab) |
| ID sama + isi/pembayaran/pengguna berbeda | `409 REQUEST_KEY_MISMATCH` |
| Refund **serupa** pada pembayaran yang sama (nominal sama + referensi sama setelah normalisasi, atau tanggal sama bila referensi kosong) | `409 DUPLICATE_SUSPECTED` + `similar`; lanjut dengan `confirmDuplicate: true` + `duplicateReason` (≥ 5 karakter) |
| Melebihi sisa uang / PPh / mendahului tanggal pembayaran / di masa depan | `422` dengan `fieldErrors` |
| Pembayaran sudah dibalik; sudah di-refund seluruhnya; bukan pembayaran (refund/pembalikan); invoice tidak terbit | `409` |
| Pembalikan atas pembayaran yang sudah di-refund | `409 PAYMENT_ALREADY_REFUNDED` |
| Pemulihan | `GET /api/payments/request/:key` |
| **Batalkan refund** yang salah catat: `POST /api/payments/:refundId/reverse` `{reason}` (izin `payment:reverse`) | `200` + baris `REFUND_REVERSAL` (cermin persis refund — uang, PPh, PPN berlawanan tanda — bertanggal **hari ini**, menunjuk refund dan pembayaran asalnya). Refund neto pembayaran turun sehingga dapat di-refund lagi; refund serupa yang sudah dibalik tidak dihitung |
| Refund sudah dibalik / invoice sudah dibatalkan / sudah dicocokkan ke mutasi bank / total dibayar akan melebihi tagihan | `409` `REFUND_ALREADY_REVERSED` / `REFUND_INVOICE_NOT_ISSUED` / `ITEM_MATCHED_IN_STATEMENT` (lepaskan pencocokan dulu; final: buka kembali rekonsiliasi) / `REFUND_REVERSAL_OVERPAID` / `REFUND_REVERSAL_OVER_CREDIT` (buku akrual: dibayar + nota kredit terbit lain akan melebihi tagihan) |
| Pembalikan **pembayaran** | ditolak (`PAYMENT_ALREADY_REFUNDED`) selama ada refund yang **masih berlaku**; boleh setelah semua refund-nya dibalik |

PPN dibalik **proporsional** terhadap nilai yang dilunasi (kumulatif, pas pada refund terakhir). Dampak pada tagihan: total dibayar turun sebesar refund (+ PPh yang dibatalkan) sehingga **sisa tagihan muncul kembali** — kewajiban pelanggan tetap ada. Untuk program yang dibatalkan, refund penuh + `cancelInvoice`. Penjaga basis data (trigger + CHECK) menegakkan bentuk baris, cap kumulatif per pembayaran, dan eksklusivitas dengan pembalikan walau aplikasi dilewati; `npm run db:reconcile` memeriksa refund tidak valid dan refund melebihi pembayaran asal. Penyesuaian nilai invoice terbit dilakukan dengan **nota kredit** (`/api/credit-notes`, WP-05); refund bertanggal ≥ tanggal mulai buku akrual (dan ≥ tanggal invoice) otomatis membuat nota kredit TERBIT dalam transaksi yang sama. `GET /api/payments?type=REFUND_REVERSAL` menampilkan pembalikan refund.
