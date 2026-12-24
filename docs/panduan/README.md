# Panduan Pengguna FMS — tiga panduan, satu sumber

Panduan bergambar **per peran**, dibangun dari satu sumber (`bab/*.md` + `figures.json` + `img/`):

| Peran | Berkas (di `dist/`) | Isi |
|---|---|---|
| **Staf Administrasi Keuangan** | `Panduan-Staf-Administrasi-Keuangan.pdf` | Pekerjaan input harian: pelanggan, invoice (draft → ajukan), pembayaran, pengeluaran, kas & bank, rekonsiliasi (sampai draft siap), laporan (hanya lihat) |
| **Finance Manager** | `Panduan-Finance-Manager.pdf` | Semua pekerjaan Staf **plus** wewenang: verifikasi & terbitkan, pembalikan, refund, jurnal manual, finalisasi rekonsiliasi, pemeriksaan pembayaran lama, setoran pajak, tutup buku, dashboard, **pengecualian integrasi** (pembayaran peserta dari website yang ditolak: Proses ulang / Tandai selesai) dan **pencocokan settlement Midtrans** (cadangan harian + tinjauan mingguan) |
| **Administrator** | `Panduan-Administrator.pdf` | Pengguna & peran, pengaturan (perusahaan, rekening, penomoran, keuangan, pajak), integrasi (termasuk pelaksana harian **pencocokan settlement Midtrans** dan syarat go-live), audit log, pemeriksaan data di server; ringkasan operasional |

Tiap panduan juga tersedia sebagai `*.html` (gambar di `dist/img/`). Versi `*-mandiri.html` (satu berkas, gambar tertanam; ±15 MB per panduan) dibuat sesuai kebutuhan dengan `--embed` dan tidak disimpan di repo. Panduan gabungan lama (`Panduan-Pengguna-FMS.*`) sudah digantikan oleh ketiga panduan ini.

Bab buku akrual (23–28: buku akrual & dua laporan, periode program, nota kredit, tagihan pemasok, penyesuaian & prabayar, saldo awal & tutup buku akrual) dimuat pada panduan Staf dan Finance Manager; bab 23 dan 28 juga pada panduan Administrator.

## Lembar ringkas buku akrual (mulai 1 Januari 2027)

Satu halaman per peran, berdiri sendiri (tidak ikut build `bab/`): [Staf Administrasi Keuangan](ringkas-akrual-staf.md) · [Finance Manager](ringkas-akrual-finance-manager.md) · [Administrator](ringkas-akrual-administrator.md). Sumber aturan: `docs/RENCANA-AKRUAL.md` (§1, §1b, §7, §10) dan `docs/INSTRUKSI-P0-AUDIT-AKRUAL.md` P0-8.

## Menulis / mengubah isi

Teks ada di `bab/*.md`. Penanda yang dipahami skrip build:

```
<!--roles:FINANCE-->            ← baris pertama berkas: bab hanya dimuat pada panduan peran ini (bawaan: semua)
<!--role:STAFF,FINANCE-->       ← awal blok khusus peran (satu baris sendiri; tidak boleh bersarang)
… isi …
<!--/role-->                    ← akhir blok
{{fig:inv-list}}                ← gambar (baris sendiri), data dari figures.json
{{ref:5.5}}  {{ref:8}}          ← rujukan silang ke bab/bagian (nomor sumber) → nomor BARU per panduan
```

- Nomor bab/bagian pada judul (`# Bab 5 — …`, `## 5.5 …`) adalah **ID sumber**; build menomori ulang per panduan sehingga tidak ada lubang nomor. Rujukan memakai token `{{ref:ID}}`.
- Bila rujukan menunjuk bagian yang tidak dimuat pada suatu panduan, **build gagal** dan menunjuk berkas/baris — pindahkan kalimatnya ke blok peran yang sama.
- Setiap gambar di `figures.json` harus dipakai oleh ≥ 1 panduan.
- Istilah: tulis **Staf Administrasi Keuangan** (bukan "Pelaksana"), **Finance Manager**, **Administrator**.

## Membangun ulang

```bash
node scripts/docs/build-guide.mjs                 # tiga HTML + tiga PDF (dist/)
node scripts/docs/build-guide.mjs --embed --no-pdf  # tiga HTML mandiri
node scripts/docs/build-guide.mjs --only FINANCE  # satu panduan saja (pemeriksaan gambar tak terpakai dilewati)
```

## Mengambil ulang gambar (setelah UI berubah)

```bash
# 1. Postgres hidup + server produksi uji di port 3100 (build produksi dengan TEST_DATABASE_URL, INTEGRATION_MASTER_KEY terisi)
bash scripts/docs/run-all.sh          # reset data demo + ambil ulang SEMUA gambar (±10 menit)
node scripts/docs/build-guide.mjs
```

Bab notifikasi (`ch23-notifikasi.mjs`) memerlukan server yang berkunci VAPID (`VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`, buat dengan `npm run push:keys`) agar tombol Aktifkan tampil; layanan push peramban digantikan langganan tiruan (perangkat dibersihkan sesudahnya).
Skenario tiap bab: `scripts/docs/ch/*.mjs` (legenda ditulis di samping elemen yang ditandai, sehingga tidak bisa tidak sinkron). `ch16-tambahan.mjs` memuat gambar fitur baru dan seluruh bab Administrator; ia berjalan paling akhir dan membentuk **data lama** (DP/pembalikan sebelum saldo awal) lewat SQL. Satu bab saja: `node scripts/docs/shots.mjs --only ch05` (data demo harus sesuai; bila ragu, jalankan `run-all.sh`).
