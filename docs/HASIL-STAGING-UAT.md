# Catatan Hasil Staging UAT (kronologis)

Catatan kerja untuk [STAGING-SIAP-UAT.md](STAGING-SIAP-UAT.md). Perintah dijalankan di server staging oleh CEO; keluarannya diperiksa sesi developer.
**Bukan pengganti paraf** (#98): tanggal, bukti, dan paraf resmi tetap diisi Alfina Nur Atika dan Elva Aditya.
Repositori ini publik: jangan menulis IP, password, isi `.env`, atau data pelanggan di sini.

Status: **Terbukti** = keluaran perintah memenuhi syarat · **Sebagian** = ada syarat yang belum dibuktikan · **Penyimpangan disetujui CEO** = syarat asli tidak dipenuhi, diterima dengan sadar · baris yang tidak disebut = belum diperiksa.

| Baris | Status | Tanggal | Bukti | Yang masih kurang |
|---|---|---|---|---|
| A1 | Terbukti | 27 Des 2026 | `docker compose ls`: hanya `fms-staging` dan staging Te-One (`deploy`); CEO mengonfirmasi FMS produksi berjalan di VPS lain | — |
| A2 | Penyimpangan disetujui CEO | 27 Des 2026 | Password pintu aktif dari jaringan kantor dan data seluler. Pembatasan IP sengaja tidak dipasang (keputusan CEO) | Dicatat resmi sebagai revisi syarat A2 dan #140c di BUSINESS-DECISIONS oleh CEO/sesi audit (#98a) |
| A3 | Terbukti | 27 Des 2026 | `git log -1` di `/opt/fms-staging` = `07084f5` (= `main`) | — |
| A5 | Sebagian | 27 Des 2026 | `STAGING=ya`; `APP_URL` https staging | Rahasia baru dan tersimpan di pengelola rahasia |
| A6 | Terbukti | 27 Des 2026 | `APP_TIMEZONE` di kontainer aplikasi = `Asia/Jakarta` | — |
| A7 | Terbukti | 27 Des 2026 | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `INTEGRATION_MASTER_KEY` kosong di kontainer aplikasi | — |
| A8 | Sebagian | 27 Des 2026 | Aplikasi hanya di `127.0.0.1:3000`; 5432 tidak dipublikasikan ke host | Firewall host tidak aktif (`ufw`: inactive) |
| B1 | Sebagian | 25 Des 2026 | `trilogika_20261225_004628.dump` + `.sha256`, dipulihkan pada hari yang sama | Nilai checksum dan nama arsip pada pemulihan terakhir |
| B3 | Sebagian | 25 Des 2026 | `pemulihan-migrasi-20261225_082707.log`: All migrations have been successfully applied; tidak ada NOTICE | Jumlah migrasi terpasang (55) |
| B4 | Terbukti | 25 Des 2026 | `laporan-penyamaran-20261225_083505`: semua berkas selisih kosong (angka, reconcile, hash foto, idempoten); sisa email, staf, tanda tangan, catatan = 0; 47 pelanggan tersamar. Hasil akhir di layar LULUS menurut pelaksana (CEO); skrip tidak menyimpan baris itu | — |
| B5 | Terbukti | 27 Des 2026 | Penyamaran terakhir 08.35 WIB; akun tim dibuat 09.53 WIB dan login pertama 09.56 WIB (25 Des); 0 akun produksi dapat login | — |
| B7 | Terbukti | 27 Des 2026 | `isPkp = f` | — |
| C1 | Terbukti | 27 Des 2026 | `accrualStartDate = 2026-10-01` (hanya di staging) | — |
| C2 | Terbukti | 25 Des 2026 | `reconcile-gerbang4-lulus-2026-12-25_1045.txt`: 0 diagnostik galat, 0 galat invarian, Rekonsiliasi bersih; 3 peringatan (rincian di berkas, tidak ditulis di sini) | Konfirmasi backfill nota kredit dijalankan (lihat catatan); salin ke gerbang 4 |
| C4 | Terbukti | 25 Des 2026 | `latihan-rollback-20261225_081410.log`: LATIHAN ROLLBACK LULUS dalam 8 menit 22 detik, kode `192348a` | Salin ke gerbang 5 |
| C7 | Sebagian | 27 Des 2026 | Layanan `backup`: `[backup] OK`, `trilogika_20261227_025449.dump`, 51 tabel | Reconcile harian belum terjadwal (cron kosong) |
| D1 | Sebagian | 27 Des 2026 | 3 akun salinan produksi, `bisa_login` = 0 | Uji satu email produksi di halaman login |
| D2 | Terbukti | 27 Des 2026 | 4 akun `@staging.invalid`: 2 Administrator, 1 Finance Manager, 1 Staf | — |
| D3 | Sebagian | 27 Des 2026 | Finance Manager: sudah login, 2FA aktif | Kedua akun Administrator belum pernah login dan belum 2FA |

## Catatan lingkungan

- 27 Des 2026: VPS dipakai bersama staging Te-One. Port 80/443 dilayani kontainer Caddy milik Te-One, bukan Caddy di host; runbook langkah 3 (firewall, Caddy) dan 7 tidak dijalankan apa adanya.
- 27 Des 2026: disk 58 GB, sisa 22 GB (di bawah minimum runbook 80 GB). Diperiksa lagi sebelum latihan rollback, yang membangun image baru.
- 27 Des 2026: reconcile pertama (25 Des, 10.44 WIB) menemukan 7 refund tanpa nota kredit; bersih pada 10.45 WIB. Refund itu bertanggal sebelum 1 Jan 2027 dan baru wajib bernota kredit karena tanggal mulai dimundurkan di staging.
- Jam di server staging = WIB; jam di database = UTC.
- Staging 25 Des 2026 (pemulihan, penyamaran, gerbang 4, latihan rollback) dikerjakan CEO sendiri. Alfina dan Elva perlu memeriksa buktinya sebelum memaraf.
