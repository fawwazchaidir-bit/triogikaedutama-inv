# Bukti Gladi Staging — 23 Desember 2026 (sesi developer)

**Tujuan:** membuktikan tugas staging keputusan #140 sebelum server staging sungguhan disewa: (1) stack Docker Compose berjalan dari nol,
(2) migrasi pada database kosong dan pada salinan berskema produksi lama, (3) penyamaran data pribadi tidak mengubah angka maupun hash foto,
(4) latihan rollback (gerbang 5). Runbook hasilnya: [RUNBOOK-STAGING-UAT.md](RUNBOOK-STAGING-UAT.md).

**Tidak ada server, database, backup, atau kredensial produksi yang disentuh.** "Backup produksi" di bawah adalah **tiruan** yang dibuat di container
uji (data generator + data pribadi rekaan). Semua kode aplikasi, migrasi, test, `Dockerfile`, dan `docker-compose.yml` **tidak diubah**.

## 1. Lingkungan uji dan batasannya (jujur)

| Hal | Keterangan |
|---|---|
| Mesin | Container cloud sesi developer: Ubuntu 24.04, 4 vCPU, 15 GB RAM, Docker Engine 29.10.1, Docker Compose v5.8.1 (daemon dinyalakan manual) |
| Kode | `main` @ `305f8e6` (Merge PR #10) — worktree bersih, `.env` uji berisi rahasia dari `scripts/gen-secrets.sh` |
| **Batasan 1** | Jaringan container ini **memblokir `deb.debian.org`**, sehingga baris `apt-get install openssl ca-certificates postgresql-client` di `Dockerfile` tidak dapat dijalankan di sini. Untuk uji, `node:22-bookworm-slim` diganti (lewat `additional_contexts` compose, berkas override di luar repo) dengan image lokal **Debian 12 + klien PostgreSQL 15 + Node 22 dari image `node:22-bookworm-slim` resmi**, dan `apt-get` di image itu dibuat no-op. Klien 15 dipilih karena sama dengan versi `postgresql-client` Debian bookworm, agar perilaku image asli (termasuk temuan U-6) tetap tereproduksi. **Langkah `apt-get` asli belum pernah dieksekusi**; di VPS biasa langkah itu berjalan normal (risiko sisa: rendah). |
| **Batasan 2** | Build memakai jaringan host + proxy keluar container ini (khusus lingkungan uji). |
| **Batasan 3** | Tanpa domain/HTTPS sungguhan: aplikasi diuji di `http://127.0.0.1:3000`. `deploy/Caddyfile.staging` hanya divalidasi (`caddy validate` → *Valid configuration*), belum melayani trafik nyata. |
| **Batasan 4** | Data produksi asli tidak tersedia (dan tidak boleh diakses). Dua tiruan dipakai — lihat §3. Hasil pada data produksi sungguhan dibuktikan Alfina di staging (lembar STAGING-SIAP-UAT B3–B4, C2). |

## 2. Langkah, kegagalan, dan perbaikan

| # | Langkah | Hasil | Catatan / perbaikan |
|--:|---|---|---|
| 1 | `cp .env.staging.example .env` (STAGING.md §3, DEPLOYMENT.md §3, komentar docker-compose.yml) | ✘ **berkas tidak ada di repo** | Ditambahkan `.env.staging.example` (nilai palsu) — berkas konfigurasi contoh, bukan kode |
| 2 | `docker compose build` (dari nol) | ✔ 2 menit 9 detik; image `app` 1,07 GB, `migrate`/`backup` 3,73 GB; cache build ±8,6 GB | Peringatan tak berbahaya `useradd … uid 1001 > SYS_UID_MAX` |
| 3 | `docker compose up -d` pada database kosong | ✔ `db` healthy → `migrate` Exited (0): **55/55 migrasi**, Administrator dibuat → `app` healthy; `/api/health` = ok | — |
| 4 | Layanan `backup` | ✘ `pg_dump: error: aborting because of server version mismatch — server 16.16; pg_dump 15.20` | **Tidak diperbaiki diam-diam** (butuh ubah `Dockerfile`/compose) → **USULAN U-6**. Di staging: backup/pemulihan memakai `pg_dump`/`pg_restore` 16 di kontainer `db`; layanan `backup` tidak dinyalakan (runbook langkah 6, 15) |
| 5 | `npm run db:restore` dari image alat (STAGING §7 / DEPLOYMENT §7.6 versi Docker) atas arsip PostgreSQL 16 | ✘ `pg_restore: error: unsupported version (1.15) in file header` | Sama dengan U-6. Skrip staging memulihkan lewat kontainer `db` |
| 6 | `db:reconcile`, `prisma migrate status`, smoke test pada database kosong | ✔ `✔ Rekonsiliasi bersih`; `Database schema is up to date!`; `SMOKE TEST LULUS — 18 lulus, 0 gagal` | Smoke dari dalam kontainer alat ke `http://app:3000` ditolak smoke (HTTP hanya boleh untuk localhost) → runbook memakai `docker run --network host` |
| 7 | `. ./.env` dengan nilai berspasi tanpa kutip (`ADMIN_NAME=Administrator Staging`) | ✘ `line 6: Staging: command not found` | Dokumentasi: nilai berspasi wajib dikutip (`.env.staging.example`, runbook §16) |
| 8 | Pulihkan "backup produksi" berskema **lama** (kode `192348a`, 35 migrasi) → `migrate deploy` dengan `main` | ✔ pemulihan 9,5 dtk; **20 migrasi** akrual + PR #6 diterapkan; seed melewati Administrator; `migrate status` up to date; `prisma migrate diff` → *No difference detected* (setelah penyamaran juga) | Log migrasi tidak menampilkan `NOTICE` backfill (sesuai DEPLOYMENT §7.3: bergantung alat) |
| 9 | Penyamaran + verifikasi (§3) | ✔ LULUS | Selama pengembangan skrip ditemukan & diperbaiki: (a) `diff` gagal menghentikan skrip sebelum semua pemeriksaan (`set -e`); (b) penyamaran keterangan mutasi bank membuang spasi (tidak idempoten); (c) nama **lama** pelanggan yang hanya tersisa di audit log lolos → ditambah panen nama historis dari `before/after` audit log; (d) regex telepon pada teks JSON mentah dapat mengenai angka nominal → hanya diterapkan pada nilai string JSON |
| 10 | Langkah 4a (tanggal mulai akrual dimundurkan 2 bulan, **khusus staging**) + `db:reconcile` | ✔ `Buku akrual berjalan per 2026-12-23: 3 tanggal diperiksa (akhir bulan 2026-10 … 2026-12 + hari ini), 0 diagnostik galat, 0 galat invarian` → `✔ Rekonsiliasi bersih` | — |
| 11 | Akun tim staging (`npm run user:create`) + login | ✔ 3 akun (ADMIN/FINANCE/STAFF). Smoke dengan akun staging: sesi, cookie HttpOnly/SameSite, logout mencabut sesi — LULUS (peringatan wajar: wajib ganti password, 2FA belum aktif). **Akun produksi tersalin ditolak**: `Login akun uji — HTTP 401 Email atau password salah` | Password yang memuat nama pengguna ditolak aplikasi (benar) → catatan di runbook langkah 11 |
| 12 | **Latihan rollback** (`latihan-rollback.sh`, gerbang 5) | ✔ `LATIHAN ROLLBACK LULUS` — 2 mnt 49 dtk (build pertama versi lama), 53 dtk (ulang). DB hasil migrasi disimpan sebagai `trilogika_gagal_…`; arsip pra-migrasi ke DB baru; kode `192348a` (35 migrasi); `/api/health` ok; `db:reconcile` (kode lama) bersih | — |
| 13 | Maju kembali ke `main` | ✘ pertama kali: setelah `git checkout`, `docker compose run migrate` memakai **image lama** (35 migrasi, kolom `accrualStartDate` tidak ada) | Skrip pemulihan kini menjalankan `docker compose build` dulu. Ulang: ✔ 20 migrasi, penyamaran LULUS, 4a + reconcile bersih, app healthy |
| 14 | `tsc --noEmit`, `eslint scripts/staging` (berkas `.ts` baru ikut `include: **/*.ts`) | ✔ keduanya kode keluar 0 | — |

Rangkaian final (langkah 3 → 13, versi akhir skrip, volume database dihapus dulu) dijalankan ulang tanpa campur tangan dan seluruhnya lulus.

## 3. Penyamaran: angka & hash foto tidak berubah

**Data uji.**
- **T1 — data volume** (`tests/bench/accrual-volume.ts`, `BENCH_SCALE=0.1`, 16 bulan; dibangun lewat service aplikasi): 150 pelanggan, 136 invoice,
  167 pembayaran, 348 entri kas, 15 tagihan pemasok, **15 periode kas tertutup** (berfoto + hash), **saldo awal akrual terkunci**, **3 foto akrual
  bulanan**. Lalu `scripts/staging/uji/suntik-data-pribadi-palsu.sql` menyuntikkan data pribadi rekaan ke kolom terstruktur, salinan invoice terbit
  (dijaga trigger), audit log (ringkasan + JSON, termasuk angka 6.281.234.567 di JSON untuk menguji regex telepon), penerima entri kas, rekening koran,
  sesi, langganan push, 2FA. Nama lama hasil generator dibiarkan di audit log = simulasi pelanggan berganti nama.
- **T2 — skema produksi lama**: kode `192348a` + `db:seed` + `db:seed:dev` (9 invoice, 5 pembayaran, 5 pelanggan), di-backup lalu dimigrasi `main` (langkah 8).

**Hasil `verifikasi-penyamaran.sh`** (T1; T2 identik polanya):

| Pemeriksaan | T1 | T2 |
|---|---|---|
| Sidik jari angka (semua tabel, semua kolom kecuali kolom pribadi) sebelum = sesudah | ✔ 50 tabel identik | ✔ 50 tabel identik |
| `db:reconcile` sebelum/sesudah | ✔ bersih / bersih (kode 0) | ✔ bersih / bersih |
| Baris ringkas reconcile identik | ✔ `Saldo awal akrual terkunci: foto 7f52815948ab… cocok` · `Buku akrual dibekukan: 3 bulan (3 foto cocok)` · `Buku akrual berjalan per 2026-12-23: 37 tanggal … 0 galat` · `Saldo kas/bank: Bank Mandiri=6959331000; Kas Kecil=560116000` | ✔ |
| Hash setiap foto dihitung ulang mesin aplikasi (`periksa-hash-foto.ts`, fungsi halaman Tutup Buku) | ✔ **15 foto kas cocok, 3 foto akrual cocok, 0 tidak cocok** — sebelum dan sesudah identik | ✔ (tidak ada periode tertutup) |
| Nilai pribadi asli tersisa di seluruh `pg_dump --data-only` | ✔ **0** dari 897 nilai asli (termasuk nama historis audit log) | ✔ 0 dari 16 |
| Email pelanggan/pemasok di luar `@contoh.invalid` | ✔ 0 | ✔ 0 |
| Penyamaran ke-2: sidik jari **semua** kolom identik (idempoten) | ✔ | ✔ |
| Waktu total verifikasi | 9,7 dtk | ±7 dtk |

**Kontrol negatif (pemeriksaan benar-benar menangkap masalah):**
- versi skrip **tanpa** panen nama historis → `✘ baris dump data yang masih memuat nilai pribadi asli: 354` → GAGAL;
- `amount + 1` pada satu entri kas Mei 2023 (periode tertutup) → `periksa-hash-foto.ts`: `10 TIDAK COCOK` (kode keluar 1); `db:reconcile`: `✘ Ditemukan 14 masalah` (foto periode ≠ hitung ulang).

**Mengapa hash tidak berubah:** hash foto = SHA-256 atas `[kode akun, saldo bersih]` per tanggal (`src/server/services/period-hash.ts`, "Nama akun
tidak ikut di-hash"); foto saldo awal akrual = JSON kanonik berisi total dan baris `[kode, saldo]`. Penyamaran tidak menyentuh nominal, tanggal, kode
akun, maupun kolom `snapshot`/`snapshotHash` — dibuktikan oleh sidik jari dan perhitungan ulang di atas. **Tidak perlu jalan keluar khusus; logika hash
tidak diubah.**

## 4. Yang belum terbukti (diserahkan ke staging sungguhan)

- `apt-get` di `Dockerfile` dan build di VPS sungguhan (batasan 1); kebutuhan RAM puncak build tidak diukur (spesifikasi runbook memberi swap 4 GB).
- HTTPS Let's Encrypt, pembatasan IP, dan password pintu Caddy pada trafik nyata (runbook langkah 7, lembar A2).
- Data produksi sungguhan: volume, kode akun buatan Administrator (bentrok 7.1), peringatan reconcile lama, nama di teks bebas yang tidak terhubung
  ke data pelanggan (USULAN U-7).
- ~~Versi PostgreSQL produksi & keberhasilan backup harian produksi (U-6)~~ — diperiksa 23 Des (§4a): sehat, lewat tambalan lokal `Dockerfile`.

## 4a. Pemeriksaan produksi (hanya-baca, 23 Des 2026, dijalankan di server produksi atas arahan CEO)

| Diperiksa | Hasil |
|---|---|
| Jalur & kode | Docker Compose `trilogika-invoice`, `/opt/trilogika-invoice`, `192348a`; `git status`: ` M Dockerfile`, `?? Dockerfile.before-pg16` |
| Backup harian | ✔ sehat — `[backup] OK` tiap hari ±10.24 WIB, terbaru `trilogika_20261223_032441.dump` 8,8 MB / 38 tabel data |
| Versi | database 16.15; `pg_dump` image produksi 16.16 (pgdg12) — dari tambalan lokal `Dockerfile` (PGDG `postgresql-client-16`), tidak ada di repo |
| Checksum dari host | `sha256sum -c` gagal "No such file" karena `.sha256` memuat jalur `/backups/…` di dalam kontainer — bukan arsip rusak. Skrip staging diperbaiki (`cek_checksum`: bandingkan nilai hash); diuji: format produksi diterima, arsip terpotong 100 byte ditolak |
| Salinan luar server | ✘ tidak ada jadwal untuk FMS di crontab root (hanya `hris-backup.sh`) |

Kesimpulan: temuan U-6 pada repo terkonfirmasi (produksi sampai perlu ditambal); dugaan backup produksi gagal tidak terbukti. Rincian & usulan: USULAN U-6 (pembaruan).

## 4b. Perbaikan audit `AUDIT-PR17-18-19-2026-12-23.md` (23 Des, sesudah #18 di-merge; stack staging = `main` `cc7cecb`)

| Butir | Perubahan | Bukti uji |
|---|---|---|
| **T17-1** (STG-R1) | `latihan-rollback.sh` menyamarkan data & mematikan password/2FA produksi **sebelum** aplikasi lama dibangun/dinyalakan; berhenti bila masih ada akun yang dapat login. SQL penyamaran tahan-skema (tabel akrual/pemasok belum ada di skema lama) | arsip berskema `192348a`: penyamaran ✔, `LATIHAN ROLLBACK LULUS` 54 dtk, aplikasi lama melayani nama samaran, login password produksi → 401, `db:reconcile` kode lama bersih |
| **T17-2** (STG-R2) | + `users.name/email`, `audit_logs.actorEmail`, nama penandatangan (pengaturan + `invoices.companySnapshot`), berkas `SIGNATURE` (PNG kosong); catatan administratif diganti seluruhnya (`bank_statements` label/note/alasan, `tax_year_inputs.note`, `cash_accounts.notes`, `accrual_templates` name/description, `accrual_openings` reason/reopenReason + kalimat di `statement`). Pemindai: daftar nilai asli + staf, cek tanda tangan, cek identitas staf, cek kolom catatan (tidak bergantung daftar nama) | data volume + fixture diperluas: **sidik jari angka 50 tabel identik, reconcile identik, 15 foto kas + 3 foto akrual dihitung ulang cocok** (termasuk saldo awal akrual — `statement`/`reason` tidak di-hash), 0 dari 906 nilai asli tersisa, 0 tanda tangan asli, 0 staf, catatan 6 → 0, idempoten; skema lama ✔. **Temuan selama perbaikan:** pemindai lama LULUS padahal nama yang tak terdaftar ("Budi Rekaan Bendahara" di label rekening koran, dll.) masih ada — karena itu kolom catatan diganti seluruhnya dan diperiksa langsung |

## 5. Berkas yang ditambahkan (tanpa kode aplikasi)

| Berkas | Isi |
|---|---|
| `.env.staging.example` | contoh `.env` staging (nilai palsu; kanal keluar mati; penanda `STAGING=ya`) |
| `deploy/Caddyfile.staging` | reverse proxy: allowlist IP + password pintu + `noindex` (tervalidasi `caddy validate`) |
| `scripts/staging/_umum.sh` | pagar "hanya staging" + fungsi bersama |
| `scripts/staging/pulihkan-backup-produksi.sh` | pulihkan arsip produksi ke DB staging (pg_restore 16 di kontainer db) + build + migrasi |
| `scripts/staging/samarkan-data-pribadi.sql` / `.sh` | penyamaran (satu transaksi, idempoten, superuser staging) |
| `scripts/staging/sidik-jari-angka.sql` | sidik jari per tabel (mode `angka` / `semua`) |
| `scripts/staging/periksa-hash-foto.ts` | hitung ulang hash semua foto tutup buku (hanya-baca) |
| `scripts/staging/verifikasi-penyamaran.sh` | penyamaran + 7 pemeriksaan bukti |
| `scripts/staging/latihan-rollback.sh` | latihan rollback §7.6 versi Compose |
| `scripts/staging/uji/suntik-data-pribadi-palsu.sql` | fixture uji (data pribadi rekaan) — bukan untuk staging sungguhan |
| `docs/RUNBOOK-STAGING-UAT.md`, `docs/STAGING-SIAP-UAT.md`, dokumen ini | runbook, daftar periksa, bukti |
| `docs/USULAN-KEPUTUSAN.md` U-6, U-7 | usulan menunggu CEO |
