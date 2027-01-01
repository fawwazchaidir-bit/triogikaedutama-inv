# Catatan Hasil Staging UAT (kronologis)

> **Pembaruan status, 1 Januari 2027** (menggantikan status di bawah; riwayat tidak ditulis ulang). Sumber: branch audit `claude/wonderful-archimedes-hj018u`.
>
> - **Deploy produksi buku akrual sudah dilaksanakan** malam 31 Des 2026 (#164, merevisi tanggal 5 Jan pada #159), kode `07084f5`, alat `671550a`. Enam langkah LULUS, 55 migrasi, saldo kas/bank identik sebelum dan sesudah, smoke 20 lulus / 0 gagal / 0 peringatan. Hasil: `AUDIT-DEPLOY-GABUNGAN-2026-12-28.md` §8. **Jangan menjalankan deploy ini lagi.**
> - **#83 disahkan** Alfina Nur Atika 31 Des 2026 (baris #83 `BUSINESS-DECISIONS.md`); gerbang terpenuhi.
> - **Paraf UAT inti** Elva Aditya dan Alfina Nur Atika ada di lembar fisik (dikonfirmasi CEO); unggahannya menyusul.
> - Tindak lanjut sesudah deploy: lihat [SERAH-TERIMA-SESI-STAGING-2026-12-31.md](SERAH-TERIMA-SESI-STAGING-2026-12-31.md).

Catatan kerja untuk [STAGING-SIAP-UAT.md](STAGING-SIAP-UAT.md). Perintah dijalankan di server staging oleh CEO; keluarannya diperiksa sesi developer.
**Bukan pengganti paraf** (#98): tanggal, bukti, dan paraf resmi tetap diisi Alfina Nur Atika dan Elva Aditya.
Repositori ini publik: jangan menulis IP, password, isi `.env`, atau data pelanggan di sini.

Status: **Terbukti** = keluaran perintah memenuhi syarat · **Sebagian** = ada syarat yang belum dibuktikan · baris yang tidak disebut = belum diperiksa.

| Baris | Status | Tanggal | Bukti | Yang masih kurang |
|---|---|---|---|---|
| A1 | Terbukti | 27 Des 2026 | `docker compose ls`: hanya `fms-staging` dan staging Te-One (`deploy`); CEO mengonfirmasi FMS produksi berjalan di VPS lain | — |
| A2 | Terbukti (kriteria #156) | 27 Des 2026 | `basic_auth` pada seluruh situs staging; password pintu diminta dari jaringan kantor dan data seluler; sesudahnya login aplikasi, 2FA aktif untuk Finance Manager dan Administrator (CEO). Tanpa pembatasan IP: keputusan CEO #156 (`812cb31`) | Password pintu diganti bila anggota tim keluar; staging dimatikan atau password diganti setelah UAT |
| A3 | Terbukti | 27 Des 2026 | `git log -1` di `/opt/fms-staging` = `07084f5` (= `main`) | — |
| A4 | Terbukti | 27 Des 2026 | Alat = `90d40f5`, diterima sesi audit untuk A4 dan B4 (`AUDIT-PR17-18-19-2026-12-23.md` §8, `812cb31`) | — |
| A5 | Terbukti | 27 Des 2026 | `STAGING=ya`; `APP_URL` https staging. Rahasia dibuat baru dan disimpan di pengelola rahasia (konfirmasi pelaksana) | — |
| A6 | Terbukti | 27 Des 2026 | `APP_TIMEZONE` di kontainer aplikasi = `Asia/Jakarta` | — |
| A7 | Terbukti | 27 Des 2026 | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `INTEGRATION_MASTER_KEY` kosong di kontainer aplikasi | — |
| A8 | Terbukti | 27 Des 2026 | Port yang terbuka ke luar hanya 22, 80, 443; aplikasi di `127.0.0.1:3000`; 5432 tidak dipublikasikan | Catatan: `ufw` tidak aktif, perlindungan bergantung pada port yang memang tidak dibuka |
| A9 | Terbukti | 25 Des 2026 | Smoke pada database kosong lulus sebelum data produksi dimasukkan (konfirmasi pelaksana; berkas keluaran tidak disimpan). Diulang 27 Des pada data tersamar: smoke LULUS, reconcile bersih | — |
| B1 | Terbukti | 25 Des 2026 | `trilogika_20261225_004628.dump` (07.46 WIB), checksum cocok, dipulihkan pada hari yang sama | — |
| B2 | Terbukti | 28 Des 2026 | Backup otomatis produksi harian 25–28 Des, `[backup] OK`, sha256 tersimpan (keluaran dari server produksi) | — |
| B3 | Terbukti | 25 Des 2026 | `pemulihan-migrasi-20261225_082707.log`; 55 migrasi terpasang (= repo); tidak ada NOTICE | — |
| B4 | Terbukti | 25 Des 2026 | `laporan-penyamaran-20261225_083505`: semua berkas selisih kosong (angka, reconcile, hash foto, idempoten); sisa email, staf, tanda tangan, catatan = 0; 47 pelanggan tersamar. Hasil akhir di layar LULUS menurut pelaksana (CEO); skrip tidak menyimpan baris itu. Alat `90d40f5` diterima audit §8 | — (28 Des: nama penandatangan lama belum tersamar di audit log = 0) |
| B5 | Terbukti | 27 Des 2026 | Penyamaran terakhir 08.35 WIB; akun tim dibuat 09.53 WIB dan login pertama 09.56 WIB (25 Des); 0 akun produksi dapat login | — |
| B6 | Terbukti | 28 Des 2026 | Cocok (laporan disampaikan CEO; pemeriksa: Finance Manager) | — |
| B7 | Terbukti | 27 Des 2026 | `isPkp = f` | — |
| B8 | Terbukti | 28 Des 2026 | Saldo staging cocok dengan produksi (laporan disampaikan CEO; pemeriksa: Finance Manager). Nominal tidak ditulis di sini | Tindak lanjut di luar B8: satu rekening bersaldo buku minus, dugaan ada transaksi masuk belum diinput |
| C1 | Terbukti | 27 Des 2026 | `accrualStartDate = 2026-10-01` (hanya di staging) | — |
| C2 | Terbukti | 25 Des 2026, ulang 27 Des 2026 | `reconcile-gerbang4-lulus-2026-12-25_1045.txt`; diulang 27 Des: 0 diagnostik galat, 0 galat invarian, Rekonsiliasi bersih; 7 nota kredit dari refund sudah ada. 3 peringatan pada berkas 25 Des tidak dirinci di sini | Salin ke gerbang 4 |
| C3 | Terbukti | 27 Des 2026 | Smoke pada `https://fms-staging.trilogikaedutama.id`: SMOKE TEST LULUS, 20 lulus, 0 gagal, 0 peringatan (`/srv/bukti-uat/smoke-staging-2026-12-27_….txt`). Password pintu dikirim lewat pembantu `pintu.mjs`; `smoke.mjs` tidak diubah | — |
| C4 | Terbukti | 25 Des 2026 | `latihan-rollback-20261225_081410.log`: LATIHAN ROLLBACK LULUS dalam 8 menit 22 detik, kode `192348a` | Salin ke gerbang 5 |
| C5 | Terbukti | 25 Des 2026, 27 Des 2026 | Sesudah rollback (25 Des 08.14): pemulihan 08.27, penyamaran LULUS 08.35, 4a, reconcile bersih 10.45 WIB; smoke URL lulus 27 Des | — |
| C6 | Terbukti | 27 Des 2026 | `/srv/bukti-uat/latihan-pra-deploy.txt`: K-14, C-14, C-18 kosong; invoice 2027 kosong; tidak ada invoice/draft berpajak inklusif; 2 konfigurasi pajak INCLUSIVE masih ada | Hanya latihan; hasil mengikat tetap dari produksi. Elva meninjau 2 konfigurasi pajak itu |
| C7 | Terbukti | 27 Des 2026 | `[backup] OK` harian; reconcile harian terpasang di cron root pukul 03.00 WIB | — (jadwal pertama 28 Des: Rekonsiliasi bersih) |
| D1 | Terbukti | 27 Des 2026 | 3 akun salinan produksi, `bisa_login` = 0; percobaan login dengan email produksi tidak berhasil (konfirmasi pelaksana) | — |
| D2 | Terbukti | 27 Des 2026 | 4 akun `@staging.invalid`: 2 Administrator, 1 Finance Manager, 1 Staf | — |
| D3 | Terbukti | 28 Des 2026 | Finance Manager: 2FA aktif. Kedua Administrator: 2FA aktif (laporan CEO) | — |
| D4 | Terbukti | 27 Des 2026 | Dibagikan lewat pengelola rahasia (konfirmasi pelaksana) | — |
| E1 | Terbukti | 28 Des 2026 | Disetujui (disampaikan CEO) | — |
| E2 | Terbukti | 28 Des 2026 | Disetujui (disampaikan CEO) | — |
| E3 | Terbukti | 28 Des 2026 | Disetujui (disampaikan CEO) | — |
| E4 | Terbukti | 28 Des 2026 | Disetujui (disampaikan CEO) | — |
| E5 | Terbukti | 28 Des 2026 | Disetujui (disampaikan CEO) | — |

## Catatan lingkungan

- 27 Des 2026: VPS dipakai bersama staging Te-One. Port 80/443 dilayani kontainer Caddy milik Te-One, bukan Caddy di host; runbook langkah 3 (firewall, Caddy) dan 7 tidak dijalankan apa adanya.
- 27 Des 2026: disk 58 GB, sisa 22 GB (di bawah minimum runbook 80 GB). Diperiksa lagi sebelum latihan rollback, yang membangun image baru.
- 27 Des 2026: reconcile pertama (25 Des, 10.44 WIB) menemukan 7 refund tanpa nota kredit; bersih pada 10.45 WIB. Refund itu bertanggal sebelum 1 Jan 2027 dan baru wajib bernota kredit karena tanggal mulai dimundurkan di staging.
- Jam di server staging = WIB; jam di database = UTC.
- Staging 25 Des 2026 (pemulihan, penyamaran, gerbang 4, latihan rollback) dikerjakan CEO sendiri. Alfina dan Elva perlu memeriksa buktinya sebelum memaraf.
- 27 Des 2026: blok Caddy untuk staging FMS berada di `deploy/Caddyfile` milik Te-One. Deploy ulang Te-One dapat menghapusnya dan membuat URL staging FMS mati; periksa blok itu setelah setiap deploy Te-One. Deploy Te-One juga dipegang CEO.
- 27 Des 2026: perubahan `90d40f5` hanya mengecualikan alamat, telepon, dan email LEMBAGA di audit log `CompanySettings` dari daftar "nilai pribadi asli". Data itu memang tercetak di invoice dan sengaja tidak disamarkan. Dengan alat `07084f5`, verifikasi pada data produksi asli berakhir GAGAL karena alamat lembaga; pakai `90d40f5` bila penyamaran diulang.
- Keputusan #156 dan audit §8 berada di branch `claude/wonderful-archimedes-hj018u` (belum di `main`, masa pembekuan).
- 28 Des 2026, server produksi (hanya-baca, dijalankan CEO): invoice terbit berpajak INCLUSIVE = 0 (cabang A); konfigurasi INCLUSIVE aktif = 2; `isPkp` = false. Bahan gerbang 1; hasil resmi dicatat Finance Manager. Dua konfigurasi aktif itu sudah dinonaktifkan CEO di produksi pada hari yang sama.
- 30 Des 2026, uji P0-1/#83 oleh Alfina Nur Atika (disampaikan CEO, dengan tangkapan layar): jurnal manual Dr 1-1300 / Kr 4-2100 Rp500.000 bertanggal 24 Des 2026 ditolak, "Akun dikelola otomatis (buku akrual)". Penolakan itu benar (24 Des sesudah tanggal mulai staging 1 Okt 2026), tetapi **bukan** skenario #83: jurnal lama belum tersimpan, jadi pembaliknya dan angka 3-2100 belum teruji. **Gerbang 7 (#83) masih terbuka**; diulang dengan jurnal bertanggal sebelum 1 Okt 2026, lalu dibalikkan.
- 30 Des 2026: kalender jurnal di staging mulai November 2026 (tanggal saldo awal akun kas/bank paling awal), sedangkan buku akrual staging mulai 1 Okt 2026, sehingga jurnal pra-`S` untuk uji #83 tidak dapat dibuat. Jalan keluar **khusus staging**: akun bank uji `UJI #83` bersaldo awal Rp0 per 1 Sep 2026. Diuji developer di database uji: jurnal 30 Sep tersimpan, pembaliknya Db/Kr 3-2100 Rp500.000 (bersih 0), laba akrual tetap, reconcile bersih. Prasyarat: tidak ada periode tertutup dan tidak ada jurnal saldo awal. Tidak dilakukan di produksi (`S` = 1 Jan 2027, sehingga jurnal 2026 tersedia tanpa cara ini).
- 30 Des 2026: uji ulang #83 dilaporkan CEO **semua langkah sesuai** (jurnal 30 Sep tersimpan dan dibalikkan; 3-2100 Db/Kr Rp500.000; laba akrual tetap; selisih tidak terjelaskan 0; piutang cocok). Prasyarat terpenuhi: 0 periode tertutup, 0 jurnal saldo awal. **Gerbang 7 (#83) menunggu pernyataan tertulis Alfina Nur Atika** dan pencatatan sesi audit.
- 31 Des 2026: **I2 terpenuhi**: salinan backup produksi terenkripsi ke Google Drive aktif (skrip `07084f5`). Pengiriman pertama SUKSES 13.15 WIB menurut `cek-status.sh`; FMS 33 arsip terkirim & cocok (1 terbuang oleh retensi 30 hari), HRIS 20 arsip direncanakan pada putaran coba; jadwal tiap 6 jam terpasang. Hapus permanen oleh server terbukti ditolak. Penerima satu kunci (CEO). CEO mengonfirmasi: folder `fms` dan `hris` terlihat di Drive, kunci CEO tersimpan di dua tempat, `DATA_ENCRYPTION_KEY` dan passphrase HRIS tersimpan.
- 31 Des 2026: **uji pemulihan dari Google Drive LULUS (FMS)**, laporan CEO: arsip 31 Des diunduh dari Drive, dibuka di laptop dengan kunci CEO, SHA-256 cocok; dipulihkan ke database sementara di server staging tanpa galat (35 migrasi, sama dengan versi produksi `192348a`; invoice dan pembayaran ada). Database sementara dan berkas terbuka sudah dihapus. Tidak diuji: login/2FA dengan `DATA_ENCRYPTION_KEY` atas hasil pulihan, dan pemulihan arsip **HRIS** (lapisan passphrase tersendiri).
