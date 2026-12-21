# Lembar Ringkas Buku Akrual — Administrator

> Runbook lengkap: `docs/DEPLOYMENT.md` §7 **"Rilis buku akrual (Desember 2026)"**; backup/restore umum: §5–§6 berkas yang sama.
> ~~Jadwal rilis (K-10): staging + UAT 16–17 Des 2026 · merge ke `main` ≤ 18 Des · **deploy produksi ≤ 22 Des 2026**~~ (diganti #97: **deploy PR #5 6 Jan 2027**; PR #6 6–20 Jan 2027, urutan dua tahap — ikuti `DEPLOYMENT.md` §7.4 blok 0) · pembekuan perubahan 23 Des 2026 – 5 Jan 2027 (hanya hotfix). Anda menandatangani UAT bagian migrasi, backup, dan `db:reconcile`.

## 1. Deploy (ringkas — ikuti runbook)

0. **Sebelum deploy — pemeriksaan PPN inklusif (K-13)**: ~~`npm run db:audit-ppn-inklusif`~~ ambil paket skrip dulu (`DEPLOYMENT.md` §7.4 blok 0.0: `git archive <SHA> scripts/sql | tar -x -C /tmp/fms-pra-deploy`), lalu `psql "<DATABASE_URL tanpa ?schema=…>" -f /tmp/fms-pra-deploy/scripts/sql/audit-ppn-inklusif.sql` pada data produksi (hanya-baca) — skrip npm belum ada di kode produksi lama (P6-1). Kirim keluarannya ke Finance Manager; "CABANG B" (kode keluar 3) → lapor CEO hari itu juga.
1. **Backup dulu**: `BACKUP_DIR=/var/backups/trilogika npm run db:backup`. Simpan salinannya di luar server.
2. `git pull` → `npm ci` → `npm run build` → `npm run db:migrate` (hanya menjalankan migrasi baru) → restart → cek `GET /api/health`.
3. Migrasi berjalan berurutan: 12 migrasi akrual (`20261206000000_accrual_foundation` … `20261214000100_accrual_period_close_hardening`) lalu 4 migrasi P0 (`20261215000000_p0_prepaid_bill_link_guards`, `20261215000100_p0_credit_note_backfill_gate`, `20261215000200_p0_inclusive_tax_block`, `20261215000300_p0_credit_note_backfill_subxact`).
4. Migrasi `20261209000000_credit_note_fixes` menjalankan **backfill nota kredit** otomatis. Refund yang dilewati dicetak sebagai `NOTICE` *"backfill nota kredit: refund … dilewati …"* — salin ke catatan rilis dan teruskan ke Finance Manager.
5. `npm run db:reconcile` → harus **"✔ Rekonsiliasi bersih"**. Lalu smoke test.
6. `APP_TIMEZONE` wajib `Asia/Jakarta`. Aturan buku akrual pada invoice (periode program wajib, pajak inklusif ditolak) berlaku untuk **invoice bertanggal ≥ 1 Januari 2027**, **segera setelah deploy** — termasuk invoice bertanggal Januari yang dibuat pada Desember. Aturan yang bergantung pada tanggal transaksi lain (jurnal kas ke 1-1300/2-1100, nota kredit otomatis dari refund, dst.) berlaku untuk transaksi bertanggal ≥ 1 Januari 2027. ~~Sebelum deploy jalankan `scripts/sql/pra-deploy-invoice-2027.sql`~~ Setelah migrasi PR #5 (sebelum aplikasi dinyalakan) jalankan `psql … -f /tmp/fms-pra-deploy/scripts/sql/pra-deploy-invoice-2027.sql` (hanya-baca; skrip membaca kolom dari migrasi PR #5) dan kirim hasilnya ke Finance Manager. Deploy gabungan dengan PR #6: keempat skrip pra-deploy — `DEPLOYMENT.md` §7.4 blok 0.2.

**Rollback** = pulihkan backup sebelum deploy ke **database baru** (migrasi bersifat maju, tidak dapat dibalik otomatis) — sama dengan `DEPLOYMENT.md` §7.6:

> **Jangan memulihkan arsip pra-migrasi dengan menimpa database yang sudah dimigrasi — restore akan gagal** (tabel akrual baru ber-FK ke tabel lama).

1. Hentikan aplikasi.
2. `createdb trilogika_rollback`
3. `TARGET_URL=postgresql://…/trilogika_rollback npm run db:restore -- <arsip sebelum migrasi>` (**tanpa** `CONFIRM_RESTORE`).
4. Arahkan `DATABASE_URL` aplikasi ke `trilogika_rollback` (database lama disimpan untuk penyelidikan).
5. Checkout tag/commit rilis sebelumnya → `npm ci && npm run build`.
6. `npm run db:reconcile`.
7. Nyalakan aplikasi.

Latihan rollback ini dijalankan sekali di **staging** (16–17 Des); catat waktu & hasil reconcile-nya di catatan rilis.

## 2. Membaca `npm run db:reconcile`

- Kode keluar **0** = bersih; **1** = ada masalah (dicetak `✘ Ditemukan N masalah` + baris `- [pemeriksaan] ref: detail`); **2** = skrip gagal berjalan.
- Baris `⚠ PERINGATAN:` **tidak** menggagalkan; tinjau dan teruskan ke Finance Manager bila perlu.

| Butir | Galat yang mungkin | Arti / tindakan |
|---|---|---|
| 10 · Saldo awal akrual | `saldo awal akrual: kunci aktif tidak sesuai …`, `… utang usaha pada foto ≠ Σ sisa tagihan pembuka`, `… foto ≠ hitung ulang mesin akrual` | Angka penentu saldo awal berubah setelah dikunci, atau Desember 2026 tidak lagi tertutup. Periksa Audit Log; jangan buka kunci sebelum berkoordinasi dengan FM. |
| 11 · Foto akrual per bulan | `buku akrual: foto aktif tanpa periode kas tertutup`, `… tidak berurutan …`, `… tanpa kunci saldo awal akrual yang berlaku`, `… ditutup setelah saldo awal dikunci tanpa foto akrual`, `… isi foto tidak cocok dengan hash-nya`, `… foto ≠ hitung ulang mesin akrual (angka periode beku berubah)` | Angka bulan yang sudah dibekukan berubah di luar prosedur. Periksa Audit Log. |
| 12 · Buku akrual berjalan | `buku akrual berjalan: data tidak sah (KODE)` | Diagnostik mesin: data sumber (ref = ID sumber) tidak dapat dibukukan apa adanya; laporan memakai perlakuan aman sementara dan tutup buku terblokir. Perbaiki datanya bersama FM. |
| 12 | `… invarian I-1/I-2/I-3/I-6 gagal` (ref = tanggal) | Kas, keseimbangan, piutang, atau utang usaha/prabayar tidak cocok per tanggal itu. |
| 12 | `… pembalik jurnal sebelum tanggal mulai tidak dialihkan ke 3-2100 (R10a)` | Pelanggaran aturan K-9; laporkan ke developer. |
| 12 | `… tidak dapat disusun` | Buku akrual gagal dihitung; laporkan ke developer beserta pesannya. |
| 12 · peringatan | `⚠ PERINGATAN: buku akrual berjalan: I-4/I-5 per … — …` | Tidak menggagalkan; teruskan ke FM/developer untuk ditinjau. |

Baris ringkasan yang normal: `Saldo awal akrual terkunci: …`, `Buku akrual dibekukan: N bulan (N foto cocok)`, `Buku akrual berjalan per …: … 0 diagnostik galat, 0 galat invarian …`.

**Sampai 31 Des 2026** butir 12 belum berjalan; keluaran normalnya: `12. Buku akrual berjalan: dilewati — hari ini (2026-12-…) sebelum tanggal mulai buku akrual (2027-01-01)`.
Artinya rekonsiliasi saat deploy **belum** memeriksa buku akrual — karena itu di **staging** tanggal mulai dimundurkan dulu (runbook `DEPLOYMENT.md` §7.4 langkah 4a, **jangan di produksi**).

## 3. Buka kunci saldo awal akrual

- Yang berhak: pemegang izin **`accrual:open`** = **Administrator** dan **Finance Manager** (Staf hanya melihat).
- Halaman `/accruals/opening` → **Buka kunci** → isi alasan (min. 5 karakter). Tercatat di Audit Log (`accrual.opening.reopen`).
- **Ditolak** bila buku akrual sudah ditutup/dibekukan untuk bulan mana pun: *"Saldo awal akrual tidak dapat dibuka kembali: buku akrual sudah ditutup sampai … Buka kembali periode-periodenya dulu (mulai dari yang terakhir) di halaman Tutup Buku."*
- Setelah koreksi, Finance Manager mengunci ulang (semua syarat diperiksa lagi). Jalankan `db:reconcile` sesudahnya.

## 4. Backup & pemantauan rutin

- Jadwal harian (crontab): backup 01:30, `db:reconcile` 02:00 — lihat `DEPLOYMENT.md` §5. Alarm bila `db:reconcile` gagal atau backup terakhir > 26 jam.
- Pesan "Data perlu ditinjau" / "hubungi Administrator" dari pengguna → jalankan `db:reconcile`, cari baris butir 12, teruskan ID sumbernya.
