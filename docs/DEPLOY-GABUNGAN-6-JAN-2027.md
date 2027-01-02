# Deploy gabungan PR #5 + PR #6 di produksi (Docker), 6 Januari 2027

Dasar: keputusan #97, usulan U-8 (dipilih CEO 28 Des 2026), dan urutan dua tahap [DEPLOYMENT.md](DEPLOYMENT.md) §7.4 blok 0. Isi blok 0 ditulis untuk
server tanpa Docker; lembar ini versi Docker Compose-nya. Alat: [`scripts/deploy/deploy-gabungan.sh`](../scripts/deploy/deploy-gabungan.sh).

> **Status:** diuji developer di container (hasil di bawah). **Belum** ditinjau sesi audit; jangan dipakai di produksi sebelum SHA alatnya diterima (U-12).

| Kode | Commit | Migrasi terpasang |
|---|---|---|
| Sekarang di produksi | `192348a` | 35 |
| Tahap 1 (PR #5) | `7a7d490` | 51 |
| Rilis (PR #5 + PR #6, `main`) | `07084f5` | 55 |

## Syarat sebelum mulai

1. Persetujuan GO CEO; UAT diparaf Elva Aditya dan Alfina Nur Atika; pengesahan #83 (usulan U-10).
2. Salinan backup ke luar server aktif, atau ada orang yang siap menyalin arsip langkah 3 secara manual.
3. SHA alat sudah diterima audit.
4. Pengguna diberi tahu: aplikasi tidak dapat dipakai selama jendela pemeliharaan. Sediakan waktu 1 jam.

## Pasang alat (sekali)

```bash
cd /opt/trilogika-invoice
git fetch origin claude/focused-dirac-v7r264
sudo mkdir -p /opt/fms-alat-deploy
git archive <SHA_ALAT> scripts/deploy | sudo tar -x -C /opt/fms-alat-deploy
```

## Langkah

Jalankan satu per satu dari `/opt/trilogika-invoice`. Lanjut hanya bila baris terakhir **LANGKAH … LULUS**. Bila **BERHENTI**, jangan mencoba perintah lain.

```bash
sudo bash /opt/fms-alat-deploy/scripts/deploy/deploy-gabungan.sh 1-periksa
```

| Langkah | Yang terjadi | Aplikasi |
|---|---|---|
| `1-periksa` | Kode, tambalan Dockerfile, disk, jumlah migrasi, cek PPN, rekonsiliasi pembanding. Hanya baca; boleh dijalankan 5 Jan | Menyala (lama) |
| `2-bangun` | Simpan image lama, pindah ke `07084f5`, bangun image baru | Menyala (lama) |
| `3-backup` | Hentikan aplikasi, backup, uji pulihkan arsip ke database sementara, salin ke luar server | **Mati** |
| `4-tahap1` | 16 migrasi PR #5, lalu empat skrip pra-deploy. K-14, C-14, C-18 harus kosong; daftar invoice 2027 boleh berisi | **Mati** |
| `5-tahap2` | 4 migrasi PR #6 + seed, lalu rekonsiliasi | **Mati** |
| `6-nyalakan` | Aplikasi baru menyala, smoke test | Menyala (baru) |

Sejak langkah 2 sampai 6 selesai, jangan menjalankan `docker compose up` sendiri: perintah itu melompati pemeriksaan tahap 1. Jangan pula me-restart server.

Sesudah langkah 6: login, buka satu invoice dan satu laporan keuangan, lalu umumkan ke tim. Finance Manager menindaklanjuti daftar invoice 2027 dari langkah 4.
Besok pagi: `sudo docker compose logs --tail 5 backup` harus memuat `[backup] OK`.

## Rollback

```bash
sudo bash /opt/fms-alat-deploy/scripts/deploy/deploy-gabungan.sh rollback
```

Dapat dipakai sesudah langkah 2 sampai 6. Database hasil deploy diganti nama (tidak dihapus), arsip langkah 3 dipulihkan, kode dan image lama dipasang lagi.
Kriteria: DEPLOYMENT §7.6. Transaksi yang dicatat sesudah aplikasi baru menyala tidak ikut kembali, jadi putuskan sebelum tim mulai bekerja.

## Catatan & kerahasiaan

Keluaran tiap langkah tersimpan di `/srv/fms-deploy/log-…txt`. Isinya dapat memuat saldo dan nama pelanggan: jangan ditempel di chat atau repo. Yang dilaporkan
cukup baris LULUS/BERHENTI dan pesan kesalahannya.

## Hasil uji developer (28 Des 2026, container, data contoh)

| Uji | Hasil |
|---|---|
| Langkah dijalankan tidak berurutan | Ditolak |
| `192348a` + tambalan Dockerfile → langkah 1–6 | Lulus; migrasi 35 → 51 → 55; rekonsiliasi bersih; smoke 18 lulus, 0 gagal |
| Rollback sesudah langkah 6 | Lulus, 17 detik; 35 migrasi, jumlah invoice sama, rekonsiliasi bersih |
| Kode akun tidak sah disisipkan sebelum langkah 4 | Berhenti di C-18; rollback dari tahap 1 lulus |
| Ulang langkah 1–3 sesudah rollback | Lulus |

Durasi image: ±2 menit di container uji; di server produksi dapat lebih lama, tetapi aplikasi lama tetap melayani. **Tidak diuji:** data produksi dengan urutan
dua tahap, dan tanggal sistem 6 Jan 2027.
