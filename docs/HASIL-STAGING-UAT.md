# Catatan Hasil Staging UAT (kronologis)

Catatan kerja untuk [STAGING-SIAP-UAT.md](STAGING-SIAP-UAT.md). Perintah dijalankan di server staging oleh CEO; keluarannya diperiksa sesi developer.
**Bukan pengganti paraf** (#98): tanggal, bukti, dan paraf resmi tetap diisi Alfina Nur Atika dan Elva Aditya.
Repositori ini publik: jangan menulis IP, password, isi `.env`, atau data pelanggan di sini.

Status: **Terbukti** = keluaran perintah memenuhi syarat · **Sebagian** = ada syarat yang belum dibuktikan · baris yang tidak disebut = belum diperiksa.

| Baris | Status | Tanggal | Bukti | Yang masih kurang |
|---|---|---|---|---|
| A1 | Sebagian | 27 Des 2026 | `docker compose ls`: hanya `fms-staging` dan staging Te-One (`deploy`); tidak ada proyek produksi FMS | Konfirmasi server produksi berada di mesin lain |
| A3 | Terbukti | 27 Des 2026 | `git log -1` di `/opt/fms-staging` = `07084f5` (= `main`) | — |
| A5 | Sebagian | 27 Des 2026 | `STAGING=ya`; `APP_URL` https staging | Rahasia baru dan tersimpan di pengelola rahasia |
| A8 | Sebagian | 27 Des 2026 | Aplikasi hanya di `127.0.0.1:3000`; 5432 tidak dipublikasikan ke host | `sudo ufw status` |
| B4 | Sebagian | 27 Des 2026 | 47 pelanggan, 0 email di luar `@contoh.invalid` | Folder `laporan-penyamaran-…` berstatus LULUS |

## Catatan lingkungan

- 27 Des 2026: VPS dipakai bersama staging Te-One. Port 80/443 dilayani kontainer Caddy milik Te-One, bukan Caddy di host; runbook langkah 3 (firewall, Caddy) dan 7 tidak dijalankan apa adanya.
- 27 Des 2026: disk 58 GB, sisa 22 GB (di bawah minimum runbook 80 GB). Diperiksa lagi sebelum latihan rollback, yang membangun image baru.
