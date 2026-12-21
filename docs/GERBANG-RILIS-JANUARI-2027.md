# Gerbang Rilis Januari 2027 — PR #5 dan PR #6

> **Dasar:** keputusan #96 (pengesah), #97 (jadwal), #98 (aturan kerja); laporan audit PR #6 temuan G-3/G-4; [`INSTRUKSI-PERBAIKAN-PR6.md`](INSTRUKSI-PERBAIKAN-PR6.md) R6-A7.
> Runbook: [`DEPLOYMENT.md`](DEPLOYMENT.md) §7.4 · catatan rilis: [`CATATAN-RILIS-AKRUAL-P0.md`](CATATAN-RILIS-AKRUAL-P0.md) (PR #5),
> [`CATATAN-RILIS-AKRUAL-PR6.md`](CATATAN-RILIS-AKRUAL-PR6.md) (PR #6).
>
> **Cara mengisi.** Setiap gerbang diisi oleh **penanggung jawabnya sendiri**: tanggal, bukti (tautan log, commit, run CI, berkas), dan paraf.
> Developer **hanya** menyiapkan lembar ini; developer tidak mengisi tanggal, bukti, atau paraf atas nama orang lain (#98).
> PR #6 **tidak di-merge** sebelum semua gerbang kolom PR #6 terisi (instruksi §4).

**Jadwal (#97):** PR #5 deploy **6 Jan 2027**. PR #6 merge & deploy **6–20 Jan 2027**, wajib live **sebelum** foto akrual Januari pertama dibekukan.
Pembekuan perubahan 23 Des 2026 – 5 Jan 2027.

## PR #5 — buku akrual + P0 (deploy 6 Jan 2027)

| # | Gerbang | Penanggung jawab | Tanggal | Bukti (log / commit / run CI / berkas) | Paraf |
|--:|---|---|---|---|---|
| 1 | Cek PPN inklusif **produksi** (~~`npm run db:audit-ppn-inklusif`~~ — skrip npm belum ada di kode produksi lama; P6-1: `psql "<DATABASE_URL tanpa ?schema=…>" -f /tmp/fms-pra-deploy/scripts/sql/audit-ppn-inklusif.sql` dari paket DEPLOYMENT §7.4 blok 0.0; catat SHA paket; hasil dicatat di catatan rilis P0 §2) | Administrator (Alfina Nur Atika) menjalankan; Finance Manager (Elva Aditya) mencatat | | | |
| 2 | Skrip pra-deploy dari paket blok 0.0 — **PR #5 sendiri:** paket `7a7d490`, hanya `pra-deploy-invoice-2027.sql` (setelah migrasi PR #5, sebelum aplikasi dinyalakan; boleh berisi baris = daftar tinjauan FM). **Deploy gabungan:** paket commit rilis PR #6, keempat skrip setelah migrasi PR #5 (C-18 kosong = penghenti keras) — lihat gerbang 2 PR #6 | Administrator | | | |
| 3 | Backup sebelum migrasi terbaca & tersalin keluar server (nama arsip) | Administrator | | | |
| 4 | `db:reconcile` bersih di staging, termasuk butir 12 dengan `accrualStartDate` dimundurkan (**khusus staging**, §7.4 langkah 4a) | Administrator | | | |
| 5 | Latihan rollback (§7.6) di staging berhasil | Administrator | | | |
| 6 | UAT ditandatangani Finance Manager (alur & angka) + Administrator (migrasi, backup, reconcile) | Elva Aditya · Alfina Nur Atika | | | |
| 7 | Pengesahan akuntan (P0-1/#83) & konsultan pajak (#85) — tertulis, ≤ 15 Jan 2027 (#96) | Alfina Nur Atika (akuntan) · Nur Sahbir Khan (konsultan pajak) | | | |
| 8 | **CI GitHub hijau** pada commit yang di-deploy (G-4) | Administrator (setelah billing dipulihkan CEO) | | | |
| 9 | Review manusia (#98b) | Elva Aditya · Alfina Nur Atika | | | |
| 10 | Persetujuan go-live CEO | CEO | | | |

## PR #6 — P1, P2, WP-11, WP-12 + perbaikan audit (merge & deploy 6–20 Jan 2027)

| # | Gerbang | Penanggung jawab | Tanggal | Bukti (log / commit / run CI / berkas) | Paraf |
|--:|---|---|---|---|---|
| 1 | Cek PPN inklusif produksi (sama dengan PR #5 gerbang 1; ulangi bila data berubah) | Administrator · Finance Manager | | | |
| 2 | Skrip pra-deploy ~~**kosong**~~ dijalankan dari paket commit rilis PR #6 (§7.4 blok 0.0) **setelah migrasi PR #5, sebelum migrasi PR #6**; hasil **sesuai tabel** §7.4 blok 0.2 (P6-6): K-14, C-14, C-18 kosong (C-18 = penghenti keras); `pra-deploy-invoice-2027` boleh berisi baris = daftar tinjauan FM. Catat SHA commit paket | Administrator | | | |
| 3 | Backup sebelum migrasi PR #6 (deploy gabungan 6 Jan: sama dengan backup tahap 1 sebelum migrasi PR #5 — catat nama arsip yang sama) | Administrator | | | |
| 4 | `db:reconcile` bersih di staging (termasuk butir 12 dengan S dimundurkan, **khusus staging**) | Administrator | | | |
| 5 | Latihan rollback PR #6 di staging | Administrator | | | |
| 6 | UAT ditandatangani FM (Elva Aditya) + Administrator (Alfina Nur Atika) — termasuk [UAT-AKRUAL-JANUARI-2027.md](UAT-AKRUAL-JANUARI-2027.md) bila sudah dapat dijalankan | Elva Aditya · Alfina Nur Atika | | | |
| 7 | Pengesahan akuntan & konsultan pajak atas #89, #91 (≤ 15 Jan 2027, #96) | Alfina Nur Atika · Nur Sahbir Khan | | | |
| 8 | **CI GitHub hijau** pada `main` dan PR #6 (G-4); tautan run dilampirkan di komentar PR | Administrator / developer melampirkan tautan setelah billing pulih | | | |
| 9 | Review manusia (#98b): ringkasan reviewer di komentar PR sudah dibaca dan disetujui | Elva Aditya · Alfina Nur Atika | | | |
| 10 | Persetujuan go-live CEO | CEO | | | |
| 11 | **PR #6 live sebelum tutup buku Januari 2027** (pembekuan foto akrual Januari pertama, paling cepat 1 Feb 2027; R6-A6). Bila belum live per 31 Jan: tutup buku Januari ditunda | Finance Manager (Elva Aditya) · Administrator (Alfina Nur Atika) | | | |

**Catatan G-4.** Bila billing GitHub Actions belum pulih saat 6 Jan 2027, gerbang 8 **tidak** boleh diganti dengan rujukan keputusan #86 (hanya
untuk PR #5). Developer menulis usulan keputusan di [`USULAN-KEPUTUSAN.md`](USULAN-KEPUTUSAN.md) dan menunggu CEO.
