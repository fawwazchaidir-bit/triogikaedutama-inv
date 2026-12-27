# Catatan Hasil Staging UAT (kronologis)

Catatan kerja untuk [STAGING-SIAP-UAT.md](STAGING-SIAP-UAT.md). Perintah dijalankan di server staging oleh CEO; keluarannya diperiksa sesi developer.
**Bukan pengganti paraf** (#98): tanggal, bukti, dan paraf resmi tetap diisi Alfina Nur Atika dan Elva Aditya.
Repositori ini publik: jangan menulis IP, password, isi `.env`, atau data pelanggan di sini.

Status: **Terbukti** = keluaran perintah memenuhi syarat · **Sebagian** = ada syarat yang belum dibuktikan · baris yang tidak disebut = belum diperiksa.

| Baris | Status | Tanggal | Bukti | Yang masih kurang |
|---|---|---|---|---|
| A1 | Terbukti | 27 Des 2026 | `docker compose ls`: hanya `fms-staging` dan staging Te-One (`deploy`); CEO mengonfirmasi FMS produksi berjalan di VPS lain | — |
| A2 | **Belum sesuai** | 27 Des 2026 | Dari data seluler (di luar jaringan tim) muncul permintaan password pintu, bukan "akses ditolak" | Periksa pembatasan IP di kontainer `fms-gerbang`; hasil dari jaringan kantor |
| A3 | Terbukti | 27 Des 2026 | `git log -1` di `/opt/fms-staging` = `07084f5` (= `main`) | — |
| A5 | Sebagian | 27 Des 2026 | `STAGING=ya`; `APP_URL` https staging | Rahasia baru dan tersimpan di pengelola rahasia |
| A6 | Terbukti | 27 Des 2026 | `APP_TIMEZONE` di kontainer aplikasi = `Asia/Jakarta` | — |
| A7 | Terbukti | 27 Des 2026 | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `INTEGRATION_MASTER_KEY` kosong di kontainer aplikasi | — |
| A8 | Sebagian | 27 Des 2026 | Aplikasi hanya di `127.0.0.1:3000`; 5432 tidak dipublikasikan ke host | Firewall host tidak aktif (`ufw`: inactive) |
| B3 | Sebagian | 25 Des 2026 | `pemulihan-migrasi-20261225_082707.log` (pemulihan terakhir, sesudah latihan rollback) | Isi log: migrasi selesai, NOTICE |
| B4 | Sebagian | 27 Des 2026 | 47 pelanggan, 0 email di luar `@contoh.invalid`; folder terakhir `laporan-penyamaran-20261225_083505` | Isi folder dan konfirmasi hasil akhir LULUS |
| B7 | Terbukti | 27 Des 2026 | `isPkp = f` | — |
| C1 | Terbukti | 27 Des 2026 | `accrualStartDate = 2026-10-01` (hanya di staging) | — |
| C2 | Sebagian | 25 Des 2026 | `reconcile-gerbang4-lulus-2026-12-25_1045.txt` | Isi berkas; sebab dua berkas sebelumnya (`…25.txt`, `…_1044.txt`) berbeda |
| C4 | Terbukti | 25 Des 2026 | `latihan-rollback-20261225_081410.log`: LATIHAN ROLLBACK LULUS dalam 8 menit 22 detik, kode `192348a` | Salin ke gerbang 5 |
| C7 | Sebagian | 27 Des 2026 | Layanan `backup`: `[backup] OK`, `trilogika_20261227_025449.dump`, 51 tabel | Reconcile harian belum terjadwal (cron kosong) |

## Catatan lingkungan

- 27 Des 2026: VPS dipakai bersama staging Te-One. Port 80/443 dilayani kontainer Caddy milik Te-One, bukan Caddy di host; runbook langkah 3 (firewall, Caddy) dan 7 tidak dijalankan apa adanya.
- 27 Des 2026: disk 58 GB, sisa 22 GB (di bawah minimum runbook 80 GB). Diperiksa lagi sebelum latihan rollback, yang membangun image baru.
