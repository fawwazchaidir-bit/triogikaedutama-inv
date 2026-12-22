# Catatan Keputusan Pemilik, 21 Des 2026 (untuk dicatat oleh CEO atau sesi audit)

> **Status:** keputusan sudah diambil pemilik di sesi audit; **belum dicatat** di `docs/BUSINESS-DECISIONS.md` FMS. Per #98a hanya CEO atau sesi audit yang mencatatnya. Nomor keputusan menyusul urutan terakhir di dokumen itu.
> **Dasar:** `AUDIT-INTEGRASI-WEB-UTAMA-2026-12-21.md`, `INSTRUKSI-00-KOORDINASI.md`, usulan keputusan W-1 dan W-2 dari developer web utama.

## A. Jalur integrasi (K-U1 sampai K-U4)

Teks lengkap ada di `INSTRUKSI-00-KOORDINASI.md`, Lampiran A. Ringkas: dua jalur (web lewat `participant-payments`, LMS lewat `lms-sales`); e-learning murni diarahkan ke checkout LMS; go-live web mengikuti #104/#122 (digantikan K-U9; tidak lagi 1 Feb); pesanan web sebelum go-live manual; payload outbox LMS dikosongkan 90 hari; tutup buku Januari paling cepat 20 Feb 2027; satu garis "Pendapatan E-Learning" dengan kanal sebagai dimensi.

## B. Temuan review PR #66 (W-1)

| Kode | Keputusan |
|---|---|
| **K-W1** | Alamat email di Activity Log (aksi "Perbaiki email peserta") disimpan **tersamar** (mis. `b***@domain`) dengan bendera `email_diubah`, bukan alamat utuh. Dokumen yang bertentangan (prinsip 8, aturan 4, checklist) disamakan. |
| **K-W2** | Payload beku di outbox web dikosongkan **90 hari setelah status akhir** (menggantikan D8: 365 hari), sama dengan LMS (K-U2). Cukup nilai `FMS_PAYLOAD_RETENSI_HARI`, tanpa migrasi. Baris macet dieskalasi (K-W5) supaya ikut terpangkas. |
| **K-W3** | Baris susulan hasil `fms:cocokkan-outbox` tetap **tidak diemail** (`DILEWATI`). Ditinjau ulang bersama D3 dan D7 saat email akan dinyalakan. |
| **K-W4** | Form "Tandai ditangani manual" menampilkan satu kalimat peringatan bahwa tindakan tidak bisa dibatalkan. Tidak ada aksi "Buka kembali". |
| **K-W5** | Galat program tak terduga: setelah **3 kali** per baris menjadi `NEEDS_ADMIN/GALAT_PROGRAM` (tampil di "perlu tindakan", ikut retensi). Galat tingkat baris `continue`, galat infrastruktur `break`. **Perbaikan temuan audit di PR #66, selesai sebelum staging**, tanpa migrasi baru. |
| **K-W6** | Rapikan jejak saat fitur mati (lewati `muatBaris`, memo `hasColumn`, bungkus `fms:prune` dan halaman Sinkron dengan cek tabel), sesudah PR dibuka. Prioritas rendah. |

## C. Pengalihan e-learning (W-2)

| Kode | Keputusan |
|---|---|
| **W2-1** | Pengakuan pendapatan e-learning yang lolos lewat web = **jaring pengaman sementara**, bukan kebijakan baru: Finance menandai produk `WEB-<id>` "diakui saat terbit" bila perlu, dan akuntan diberi tahu. Jalur utama e-learning adalah checkout LMS (diakui selama masa akses). |
| **W2-2** | Metode "tutup dan arahkan": penanda eksplisit per program, guard server di pembuatan pesanan, webhook tidak mengaktifkan ulang program bertanda, tombol Daftar ke LMS, halaman program tetap terbuka dan terindeks. **Tanpa 301**; bila perlu, mulai dengan 302 dan nilai ulang 2 sampai 4 minggu sesudah go-live. |
| **W2-3** | Penjualan e-learning di web dihentikan paling awal **26 Jan 2027** (cadangan 28 Jan), **hanya bila LMS menyatakan tertulis siap paling lambat 4 Jan**. Sejak K-U9 batas akhirnya mengikuti go-live web: guard aktif dan pesanan berjalan kedaluwarsa (24 jam) sebelum go-live. Pesanan web sebelum go-live diproses manual. |
| **W2-4** | Kode promo dan referral untuk e-learning: diputuskan setelah hasil Q-G1 dan jawaban LMS; usulan bawaan: dihentikan bila pemakaian tidak material. |
| **W2-5** | Pendaftar Manual untuk program e-learning bertanda ditutup (pengecualian super-admin). Pelunasan manual e-learning lewat LMS. |
| **W2-6** | Jadwal Self-Paced pada program BNSP bertaut LMS ditutup atau dihapus admin setelah Q-F menunjukkan program mana. |

## D. Bukti tes tanpa CI GitHub

| Kode | Keputusan |
|---|---|
| **CI-1** | CI GitHub yang merah **tidak menghalangi** merge atau gerbang audit selama **CI lokal sudah dijalankan dan dilaporkan** (langkah yang sama dengan berkas workflow repo itu, keluaran dilampirkan di PR). Berlaku untuk LMS, FMS, dan web utama; ketiganya merah dengan pola yang sama. Memulihkan penagihan GitHub Actions disarankan tetapi bukan syarat. |

## E. Tanggal go-live web (diputuskan 22 Des 2026)

| Kode | Keputusan |
|---|---|
| **K-U5** | ~~Go-live web tetap 1 Feb 2027~~ **DIGANTIKAN oleh K-U9 (23 Des).** |
| **K-U6** | ~~Tanpa aturan mundur otomatis~~ **DIGANTIKAN oleh K-U9.** Prinsip tetap: tidak ada tanggal cadangan; syarat #105, #107, #113 mengikat. |

## F. Percepatan jalur LMS → FMS (diputuskan 22 Des 2026)

| Kode | Keputusan |
|---|---|
| **K-U7** | **Seri nomor kwitansi LMS terpisah:** `KW-LMS-YYYY-NNNNNN` dengan penghitung sendiri (konfigurasi kedua dan `scopeKey` bernamespace pada `allocateInvoiceNumber`), bukan seri invoice yang sama. Developer FMS melaporkan estimasi dalam 1 hari; bila lebih dari 2 hari, kembali ke pemilik untuk memilih seri yang sama. |
| **K-U8** | **Pemangkasan ruang lingkup go-live LMS:** wajib ada saat go-live: penerima inti, seri nomor, jurnal kliring dan pengakuan harian, pengecualian harian (e-meterai, metode tak dikenal, selisih harian vs Midtrans), tindakan admin LMS (lepas, tutup, coba lagi, kirim ulang `:r<n>`), dan backfill. **Boleh menyusul:** laporan Penjualan bulanan (F-6a) paling lambat **10 Feb**; pantauan omzet 80% dan status PKP (F-6b) paling lambat **28 Feb**; pemetaan lini produk (F-8) **Maret**; email ringkasan finance (L-7e) dan pembersihan data 90 hari (L-7f) paling lambat **31 Mar**. Rencana: `RENCANA-PERCEPATAN-INTEGRASI-LMS-FMS-2026-12-22.md`. |

## G. Go-live web mengikuti #122 (diputuskan 23 Des 2026)

| Kode | Keputusan |
|---|---|
| **K-U9** | Go-live jalur web utama → FMS **mengikuti FMS #104 dan #122**: setelah tutup buku akrual Januari 2027 selesai dan PR #6 terpasang di produksi, dan hanya bila syarat #105, #107, #113 terpenuhi. **Go-live adalah syarat, bukan tanggal.** Perkiraan awal: awal Maret 2027 (tutup buku Januari paling cepat 20 Feb, K-U3). Akun penampung Midtrans bertanggal saldo awal ≥ 1 Jan 2027 (#104). K-U5 dan K-U6 digantikan; bagian "go-live 1 Feb" di K-U1 tidak berlaku. Dokumen sisi web diselaraskan oleh penanggung jawab (CEO, #106). Karena itu PR #7 tidak harus live sebelum 28 Jan dan boleh di-merge lebih awal (inert sampai kredensial dan tanggal go-live diisi). |
