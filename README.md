# Trilogika Financial Management System

Aplikasi keuangan internal **Trilogika Edutama**: invoice (menggantikan pembuatan invoice manual di Microsoft Word), pembayaran, kas & bank,
buku besar, laporan keuangan, pajak, rekonsiliasi bank, dan tutup buku. Data dimasukkan **sekali**, disimpan terstruktur di PostgreSQL, lalu dipakai ulang untuk nomor otomatis,
perhitungan, terbilang, PDF, dashboard, dan seluruh laporan.

> Aplikasi **berfungsi penuh** (bukan mockup): login berperan, master data, mesin invoice dengan alur persetujuan, PDF A4 landscape, pembayaran,
> dashboard, laporan, audit log — semuanya tersimpan permanen di database dan diuji (lihat [Pengujian](#pengujian)).

## Fitur

| Area | Ringkasan |
|---|---|
| **Invoice** | **Staf Administrasi Keuangan** menginput data lengkap → **ajukan** → **Finance Manager** memeriksa (melihat seluruh data) lalu **menyetujui & menerbitkan** atau **mengembalikan** dengan alasan → unduh PDF resmi. Nomor otomatis & unik (aman untuk pengguna bersamaan), jatuh tempo otomatis (hari kalender/kerja), banyak item, diskon, pajak, transport, administrasi, DP, terbilang bahasa Indonesia. Duplikasi, pembatalan (nomor & riwayat dipertahankan), ekspor CSV/Excel. |
| **Keuangan** | Mesin kalkulasi terpusat berbasis bilangan bulat Rupiah (BigInt), urutan perhitungan eksplisit, satu aturan pembulatan, pajak dapat dikonfigurasi (tarif, DPP pecahan, inklusif/eksklusif). |
| **Snapshot** | Invoice terbit membekukan pelanggan, lembaga, rekening, harga, dan pajak. Mengubah master tidak mengubah invoice lama — dijaga aplikasi **dan** trigger database. |
| **Pembayaran** | Buku besar *append-only*; pembayaran sebagian/lunas; koreksi lewat pembalikan (tidak ada penghapusan); bukti bayar; kelebihan bayar ditolak. |
| **PDF** | **A4 landscape** meniru invoice referensi Trilogika (judul INVOICE di tengah, blok Number/Inv. Date/Payment Term/Due Date mepet kanan); *Product Description* dinamis (nama peserta, dll) sedangkan *Remark* tetap mengikuti program; deskripsi panjang & banyak item membungkus otomatis; header tabel berulang; **watermark DRAFT** pada dokumen yang belum diverifikasi (tanpa nomor, tanda tangan, dan cap — baru muncul setelah disetujui Finance Manager), watermark DIBATALKAN; logo, cap, tanda tangan dari Pengaturan; nama file otomatis `Invoice_00434_CV_Bima_Satria_Jaya.pdf`. Invoice **lunas** otomatis berjudul **KWITANSI** dengan watermark **LUNAS** + tanggal pelunasan (kembali ke INVOICE bila pembayaran dibalik). |
| **Keuangan — buku kas internal & laporan resmi basis akrual** | **Buku kas** (laporan manajemen internal: pendapatan saat uang diterima, beban saat dibayar) tetap berjalan; **laporan resmi** untuk bank, mitra, dan tender = **basis akrual (SAK EMKM) mulai 1 Januari 2027**, diturunkan dari data yang sama (keputusan #68–#75; dikerjakan bertahap — lihat [docs/RENCANA-AKRUAL.md](docs/RENCANA-AKRUAL.md) dan [ARCHITECTURE §10m](docs/ARCHITECTURE.md)). Pengeluaran (staff mengajukan → Finance Manager menyetujui; **bukti wajib di atas Rp1 juta**), Kas & Bank dengan **saldo awal manual**, transfer, penerimaan non-operasional, bagan akun usulan SAK EMKM. Pembayaran invoice otomatis masuk akun kas/bank. Entri berlaku tidak dapat diubah (koreksi = pembalikan). |
| **Buku besar & laporan** | **Buku jurnal** (jurnal kas diturunkan otomatis — tidak mungkin berselisih dari modul kas), **jurnal manual** seimbang, **buku besar per akun, neraca saldo, laba rugi, neraca, arus kas** dengan **pembanding periode sebelumnya / tahun lalu**, pemeriksaan silang kas, dan ekspor **CSV / Excel / PDF**. Dijaga trigger database (jurnal seimbang saat commit, append-only); diuji dengan fuzz + oracle SQL. |
| **Pajak** | **PPN keluaran** dipisah per pembayaran, **PPh yang dipotong pelanggan** (kredit pajak + register bukti potong), **setoran pajak**, dan **estimasi PPh badan** dengan tarif yang Anda isi sendiri (sistem tidak mengasumsikan tarif). Estimasi manajemen, bukan SPT. |
| **Rekonsiliasi bank** | Impor rekening koran CSV (format Indonesia/Inggris), pencocokan otomatis yang tak ambigu + manual (setoran gabungan), biaya/bunga dicatat langsung dari mutasi, selisih harus 0 untuk finalisasi; laporan rekonsiliasi CSV/Excel/PDF. |
| **Tutup buku bulanan** | Tutup bulan berurutan dengan **daftar periksa** (wajib vs peringatan yang harus diakui), **foto + hash** neraca saldo untuk mendeteksi perubahan diam-diam, transaksi bertanggal bulan tertutup ditolak (aplikasi **dan** database), buka kembali hanya periode terakhir dengan alasan. |
| **Master data** | Pelanggan (autocomplete, pencegahan duplikasi, arsip, riwayat & piutang), produk/layanan (template deskripsi otomatis), pajak, rekening bank. |
| **Dashboard & laporan** | **Dashboard Keuangan**: 3 KPI (nilai invoice terbit ≠ penerimaan kas ≠ piutang), strip & tabel **7 status invoice saling lepas**, grafik tren garis + area, invoice terbaru, filter periode & pelanggan; 9 laporan + ekspor CSV/XLSX. |
| **Tampilan & navigasi** | **Tema terang/gelap** (tersimpan per perangkat, bawaan mengikuti OS, tanpa kedip), bilah atas marun dengan **pencarian global** (invoice, pelanggan, pembayaran, entri kas — mengikuti izin), **lonceng notifikasi** (antrean kerja menurut peran), dan menu pengguna; layout responsif ponsel. |
| **Integrasi sistem lain** | API mesin-ke-mesin untuk website & Portal: tanda tangan HMAC per permintaan, anti-replay, idempotensi, scope per kredensial, batas laju, rotasi tanpa henti layanan; kelola di Pengaturan → Integrasi (Administrator). Endpoint pertama yang berjalan: **pembayaran peserta dari website → invoice otomatis** (pelanggan, invoice terbit, pembayaran ke akun penerima; penolakan masuk kotak *Pengecualian integrasi* Finance dengan Proses ulang). Lihat [docs/INTEGRATION.md](docs/INTEGRATION.md) dan [docs/INTEGRASI-WEB-UTAMA.md](docs/INTEGRASI-WEB-UTAMA.md). |
| **Autentikasi dua langkah** | TOTP (Google/Microsoft Authenticator, dll.) + kode pemulihan sekali pakai; dapat **diwajibkan per peran** (`MFA_REQUIRED_ROLES`); login dua langkah dengan anti-replay & batas percobaan; reset oleh Administrator. Gratis (tanpa email/SMS). Kelola di menu pengguna → Keamanan (2FA). |
| **Keamanan** | Login berperan (Administrator / Finance Manager / Staf Administrasi Keuangan; staf = mencatat & melihat, Finance Manager = menyetujui, membalikkan, memfinalisasi, dan menutup buku, sehingga input ↔ verifikasi terpisah; tombol tampil/sembunyikan password di halaman login) ditegakkan di backend, sesi ber-hash, scrypt, rate limit login, CSRF, header keamanan, validasi unggahan berdasarkan isi file, audit log append-only. |

## Deploy ke staging / produksi

Mulai dari **[docs/STAGING.md](docs/STAGING.md)** (runbook), **[docs/UAT.md](docs/UAT.md)** (skenario uji paralel + kriteria go-live), dan [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) (referensi teknis).
Paket siap pakai: `docker-compose.yml` (db, migrasi+seed, app, backup harian), `.env.staging.example`, `scripts/gen-secrets.sh`, `deploy/Caddyfile` / `deploy/nginx.conf`,
dan `npm run smoke` (smoke test pasca-deploy: kesehatan, HTTPS, header keamanan, CSRF, cookie, logout).

## Teknologi

Next.js 16 (App Router) · React 19 · TypeScript (strict) · Tailwind CSS 4 · PostgreSQL 16 · Prisma 6 ·
`@react-pdf/renderer` · Zod · Vitest · Playwright. Alasan pemilihan: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Mulai cepat (lokal)

Prasyarat: **Node.js ≥ 22**, **PostgreSQL ≥ 14**, dan `poppler-utils` (hanya untuk menjalankan test PDF).

```bash
npm ci
cp .env.example .env                 # lalu isi DATABASE_URL, TEST_DATABASE_URL, dsb.

# database (contoh)
createdb trilogika_dev && createdb trilogika_test

npm run db:migrate                   # terapkan migrasi (prisma migrate deploy)
npm run db:seed:dev                  # data demo + akun (password dicetak sekali / dari DEV_SEED_PASSWORD)
npm run dev                          # http://localhost:3000
```

Akun demo dari `db:seed:dev`: `admin@trilogika.test`, `finance@trilogika.test`, `staff@trilogika.test`.
**Seed development menolak berjalan** bila `NODE_ENV=production` atau database bukan lokal.

Untuk **produksi**, gunakan `npm run db:seed` (bukan `:dev`) — membuat identitas lembaga, rekening, produk awal, dan
**satu** akun Administrator dari `ADMIN_EMAIL` / `ADMIN_PASSWORD` (tanpa password default; seed gagal bila lemah).
Panduan lengkap: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

> ⚠️ **Sebelum invoice pertama diterbitkan**, Administrator wajib membuka *Pengaturan → Penomoran invoice* dan
> mengonfirmasi nomor berikutnya. Konfigurasi awal memakai contoh `00434` — **periksa dulu apakah nomor itu sudah
> pernah dipakai** (invoice contoh sudah bernomor 00434, sehingga nomor berikutnya kemungkinan `00435`).

## Perintah

| Perintah | Fungsi |
|---|---|
| `npm run dev` / `build` / `start` | Server development / build produksi / jalankan build |
| `npm run lint` · `typecheck` | ESLint · TypeScript |
| `npm test` | Unit + integration (butuh `TEST_DATABASE_URL`) |
| `npm run test:e2e` | E2E Playwright pada **build produksi** + database test |
| `npm run db:migrate` | `prisma migrate deploy` (aman untuk produksi) |
| `npm run db:migrate:dev` | Buat migrasi baru saat mengembangkan skema |
| `npm run db:seed` · `db:seed:dev` | Seed produksi · seed demo (lokal saja) |
| `npm run db:backup` · `db:restore` | Backup/restore PostgreSQL (lihat DEPLOYMENT) |
| `npm run db:audit-payments` | **Hanya-baca:** daftar pembayaran lama tanpa akun kas/bank beserta penanda penahan (sebelum saldo awal, rekonsiliasi FINAL terdampak, periode ditutup, mirip entri kas) — dijalankan sebelum go-live pada data riil |
| `npm run db:audit-ppn-inklusif` | **Hanya-baca (K-13, P0-6 langkah 0):** invoice berpajak "harga sudah termasuk PPN" per tahun, rincian 2026, konfigurasi pajak INCLUSIVE; mencetak keputusan cabang A/B (kode keluar 0 = A, 3 = B) |
| `npm run db:reconcile` | Rekonsiliasi integritas (cache pembayaran = ledger, identitas total, nomor, kas, jurnal seimbang & akun cadangan, dst.) |
| `npm run db:integration-retention` | Retensi data pribadi integrasi web (**harian lewat cron; wajib sebelum go-live**, keputusan #120): mengaburkan nama/email/telepon/instansi pada pengecualian yang ditutup > 90 hari dan mengosongkan jawaban idempotensi > 7 hari. `-- --dry-run` hanya melaporkan; `-- --status` memeriksa kesehatan (kode 3 = belum berjalan/gagal/> 36 jam). Lihat DEPLOYMENT bagian 5b |
| `npm run accrual:backfill-credit-notes` | Backfill nota kredit refund buku akrual (idempoten, aman diulang): membuat nota kredit TERBIT untuk refund bertanggal ≥ tanggal mulai buku akrual yang belum punya (refund yang sudah dibalik → nota kreditnya langsung dibatalkan); memanggil fungsi SQL `backfill_refund_credit_notes()`. Tanpa tanggal mulai buku akrual tidak ada yang dibuat |
| `npm run user:create` | Buat akun dari CLI (password lewat env `NEW_USER_PASSWORD`) |

## Struktur proyek

```
prisma/                skema, migrasi (termasuk trigger integritas), seed produksi & development
src/lib/finance/       modul MURNI: calculate, terbilang, due-date, invoice-number, description-template, money
src/lib/               permissions (RBAC), validation (zod bersama), types, format
src/server/services/   SELURUH logika bisnis: invoices, payments, customers, products, settings, tax, numbering, …
src/server/pdf/        template PDF (react-pdf) + penyusun data dari snapshot
src/server/            auth (sesi, password, rate limit), http wrapper (CSRF), audit, env, db
src/app/(app)/         halaman (server components) · src/app/api/ route handler REST
src/components/        komponen UI & form (form invoice, dialog aksi, pengaturan)
tests/                 unit · integration (PostgreSQL asli) · e2e (Playwright)
scripts/               backup, restore, reconcile, create-user
docs/                  arsitektur, keputusan bisnis, deployment, API, keamanan
```

Prinsip lapisan: **UI** → **API route (route wrapper: sesi, CSRF, error aman)** → **service (izin, validasi, transaksi, audit)** →
**Prisma** → **PostgreSQL (CHECK + trigger)**. Modul keuangan di `src/lib/finance` dipakai identik oleh server dan browser.

## Pengujian

- **Unit** (`tests/unit`): kalkulasi (termasuk pajak DPP 11/12, diskon pro-rata, DP), terbilang, jatuh tempo, penomoran, template, RBAC, pagar struktural API.
- **Integration** (`tests/integration`, PostgreSQL asli): skenario CV Bima Satria Jaya (Rp14.000.000), nomor unik pada **10 penerbitan paralel**,
  klik ganda, rollback transaksi, snapshot vs perubahan master, ledger & pembalikan, pembayaran paralel, imutabilitas lewat SQL langsung,
  **test emas buku kas** (`cash-golden.test.ts`: fixture fuzz bersemi tetap → neraca saldo, buku besar, laba rugi, neraca, arus kas, dan foto periode identik byte per byte dengan baseline — pagar regresi buku akrual),
  Modul keuangan (kas, buku besar, **pajak, rekonsiliasi bank, tutup buku, laporan**) masing-masing dalam **3 putaran uji** (hitungan tangan; adversarial: SQL langsung, input aneh, izin silang, balapan, perubahan diam-diam dengan trigger dimatikan; fuzz berbasis model dengan **oracle SQL independen** + `db:reconcile` bersih/rusak-terdeteksi) dan **uji mutasi** (merusak kode/trigger dengan sengaja → tes harus gagal), RBAC di service, alur persetujuan (ajukan → setujui/kembalikan, penguncian isi di aplikasi **dan** database, persetujuan paralel), Remark vs Product Description, laporan/dashboard/ekspor (+ proteksi formula-injection), PDF (landscape, teks, snapshot, multi-halaman, watermark DRAFT/DIBATALKAN, nomor/cap/tanda tangan hanya setelah disetujui), persistensi.
- **E2E** (`tests/e2e`, build produksi): tema terang/gelap (persisten, ikut OS, kontras teks terhitung di kedua tema), dashboard (struktur, filter, konsistensi angka), pencarian global, lonceng, menu pengguna, tanpa gulir horizontal di ponsel; alur UI penuh sampai PDF & pembayaran, alur Staff → Finance Manager (ajukan, kembalikan, setujui), dua tab menerbitkan bersamaan, RBAC lewat UI & API,
  CSRF, rate limit login, header keamanan.

## Dokumentasi

[Arsitektur & keputusan desain](docs/ARCHITECTURE.md) · [Keputusan bisnis yang perlu konfirmasi](docs/BUSINESS-DECISIONS.md) ·
[Deployment, backup, pemulihan](docs/DEPLOYMENT.md) · [API](docs/API.md) · [Keamanan](docs/SECURITY.md)
