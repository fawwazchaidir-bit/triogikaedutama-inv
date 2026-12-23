# Daftar Periksa "Staging Siap UAT" — buku akrual (keputusan #140)

**Diisi oleh:** Alfina Nur Atika (Administrator) dan Elva Aditya (Finance Manager), bersama, sebelum skenario UAT pertama dijalankan (target **30–31 Des 2026**).
**Cara mengisi:** setiap baris diisi oleh penanggung jawabnya sendiri — tanggal, bukti (nama berkas/log/tangkapan layar), paraf. Developer hanya
menyiapkan lembar ini (#98). Bila satu baris **P0** belum terpenuhi, UAT **belum** dimulai.
**Rujukan:** [RUNBOOK-STAGING-UAT.md](RUNBOOK-STAGING-UAT.md) (langkah teknis), [UAT.md](UAT.md) (lembar UAT umum), [UAT-AKRUAL-JANUARI-2027.md](UAT-AKRUAL-JANUARI-2027.md)
(lembar UAT buku akrual), [GERBANG-RILIS-JANUARI-2027.md](GERBANG-RILIS-JANUARI-2027.md) (gerbang 4, 5, 6, 9).

## A. Server & akses — penanggung jawab: Alfina

| # | Periksa | Prioritas | Runbook | Tanggal | Bukti | Paraf |
|--:|---|:--:|---|---|---|---|
| A1 | VPS staging terpisah dari produksi (IP berbeda; tidak ada koneksi ke database produksi) | P0 | 1 | | | |
| A2 | Akses dibatasi: dari IP di luar daftar tim → "akses ditolak"; dari IP tim → diminta password pintu | P0 | 7 | | | |
| A3 | Kode yang berjalan = `main` pada SHA `__________` (catat; sama dengan yang diaudit) | P0 | 4 | | | |
| A4 | Paket alat staging dari SHA `__________` (diaudit) | P0 | 4 | | | |
| A5 | `.env` staging: rahasia **baru** (bukan produksi) tersimpan di pengelola rahasia folder FMS STAGING; `STAGING=ya`; `APP_URL` https staging | P0 | 5 | | | |
| A6 | Zona waktu `Asia/Jakarta` (#99): `docker compose exec app printenv APP_TIMEZONE` → `Asia/Jakarta` | P0 | 5 | | | |
| A7 | Kanal keluar mati: `VAPID_*` kosong (tidak ada notifikasi desktop); tidak ada pengiriman email ke pelanggan di `main`; `INTEGRATION_MASTER_KEY` kosong atau khusus staging | P0 | 5 | | | |
| A8 | Port 3000 & 5432 tidak terbuka dari luar (`sudo ufw status` hanya OpenSSH, 80, 443) | P0 | 3 | | | |
| A9 | Build pertama pada database kosong: `SMOKE TEST LULUS` + `✔ Rekonsiliasi bersih` | P0 | 6 | | | |

## B. Data — penanggung jawab: Alfina (Elva memeriksa B6–B8)

| # | Periksa | Prioritas | Runbook | Tanggal | Bukti | Paraf |
|--:|---|:--:|---|---|---|---|
| B1 | Backup produksi terbaru: nama berkas `trilogika_________________.dump`, checksum `OK`, tanggal backup ≤ 1 hari sebelum pemulihan | P0 | 8 | | | |
| B2 | Backup harian produksi terbentuk tiap hari (bukan hanya berkas lama); bila produksi memakai Docker Compose, log `backup` tanpa `server version mismatch` (U-6) — **bila gagal, lapor CEO** | P0 | 8 | | | |
| B3 | Pemulihan + migrasi berhasil (log `pemulihan-migrasi-….log`; `Database schema is up to date!`); `NOTICE` backfill nota kredit (bila ada) dicatat | P0 | 9 | | | |
| B4 | `verifikasi-penyamaran.sh` **LULUS** — folder `laporan-penyamaran-…` dilampirkan (sidik jari angka identik, reconcile bersih, hash foto cocok, 0 nilai pribadi asli tersisa, idempoten) | P0 | 10 | | | |
| B5 | Tidak ada yang login ke staging sebelum B4 lulus | P0 | 10 | | | |
| B6 | Pemeriksaan mata: daftar Pelanggan berisi nama samaran (`… Pelanggan-XXXXXXXX`), email `@contoh.invalid`; nomor & nominal invoice **sama** dengan produksi untuk 3 invoice acak (bandingkan dengan PDF/arsip produksi) | P0 | — | | | |
| B7 | `isPkp = false` di Pengaturan → Perusahaan / Pajak (#110) | P0 | 10 | | | |
| B8 | Saldo kas/bank pada baris `Saldo kas/bank (hitung ulang SQL)` reconcile = saldo di produksi per tanggal backup (Elva mencocokkan dengan laporan produksi) | P0 | 10 | | | |

## C. Gerbang rilis di staging — penanggung jawab: Alfina

| # | Periksa | Prioritas | Runbook | Tanggal | Bukti | Paraf |
|--:|---|:--:|---|---|---|---|
| C1 | Langkah 4a: `accrualStartDate` dimundurkan **hanya di staging**; nilai: `__________` | P0 | 12 | | | |
| C2 | `db:reconcile` bersih termasuk butir 12 (`Buku akrual berjalan per …: … 0 diagnostik galat, 0 galat invarian`) → **gerbang 4** diisi | P0 | 12 | | | |
| C3 | Smoke test pada URL staging `SMOKE TEST LULUS` (peringatan dicatat) | P0 | 12 | | | |
| C4 | Latihan rollback `LULUS dalam … menit` (arsip pra-migrasi → database baru → kode produksi lama → reconcile bersih) → **gerbang 5** diisi | P0 | 13 | | | |
| C5 | Maju kembali ke `main`: pemulihan + penyamaran LULUS lagi + 4a + reconcile bersih (C1–C3 diulang) | P0 | 13 | | | |
| C6 | Latihan skrip pra-deploy DEPLOYMENT §7.4 blok 0 di staging (PPN inklusif, K-14, C-14, C-18) — hasil latihan dicatat; yang mengikat tetap hasil di produksi | P1 | 12 | | | |
| C7 | Backup harian staging & reconcile harian terjadwal (cron) | P1 | 15 | | | |

## D. Pengguna — penanggung jawab: Alfina (D3 Elva)

| # | Periksa | Prioritas | Runbook | Tanggal | Bukti | Paraf |
|--:|---|:--:|---|---|---|---|
| D1 | Akun produksi yang tersalin tidak dapat login (coba satu email produksi + password produksi → "Email atau password salah") | P0 | 11 | | | |
| D2 | Akun staging dibuat dengan email `nama@staging.invalid`: Administrator, Finance Manager, Staf (+ penguji luar bila ada) | P0 | 11 | | | |
| D3 | Setiap Admin & Finance: password diganti, **2FA aktif**, kode pemulihan staging disimpan (UAT.md §A) | P0 | 11 | | | |
| D4 | Kredensial (password pintu, akun) dibagikan hanya lewat pengelola rahasia | P0 | 11 | | | |

## E. Siap menjalankan skenario — penanggung jawab: Elva (E4 Alfina)

| # | Periksa | Prioritas | Rujukan | Tanggal | Bukti | Paraf |
|--:|---|:--:|---|---|---|---|
| E1 | Lembar [UAT.md](UAT.md) disalin untuk siklus ini; buku temuan §K siap; skenario yang dijalankan di staging ditandai (A, B, C, D, R, F, G, I) | P0 | UAT.md | | | |
| E2 | Lembar [UAT-AKRUAL-JANUARI-2027.md](UAT-AKRUAL-JANUARI-2027.md): bagian yang dapat dijalankan di staging **dengan tanggal mulai dimundurkan** ditandai (§A persiapan, §C pengakuan pendapatan, §D nota kredit, §E tagihan pemasok, §F prabayar, §G jurnal akrual, §J integritas, §L peran); pencocokan per baris Januari asli (§M, §N) tetap menunggu data Januari 2027 di produksi | P0 | UAT-AKRUAL | | | |
| E3 | Disepakati: transaksi uji **hanya** di staging; **tidak ada transaksi uji di produksi** (#140d) | P0 | #140 | | | |
| E4 | Review manusia (#140a) dicatat bersamaan dengan UAT: Elva (alur & angka), Alfina (deploy: B3, C2, C4) — gerbang 9 | P0 | #140 | | | |
| E5 | Jalur pelaporan temuan disepakati (buku temuan UAT.md §K → developer → sesi audit); temuan P0 menghentikan jadwal deploy 6 Jan sampai diputuskan CEO | P0 | #97 | | | |

## Tanda tangan "staging siap UAT"

| Peran | Nama | Tanggal | Paraf |
|---|---|---|---|
| Administrator | Alfina Nur Atika | | |
| Finance Manager | Elva Aditya | | |
