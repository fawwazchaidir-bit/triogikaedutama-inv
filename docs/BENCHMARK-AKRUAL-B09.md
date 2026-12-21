# Benchmark buku akrual — temuan audit B-09 (P1)

Status: **target terpenuhi.** Tutup buku 2,75 detik pada volume 3 tahun; target di INSTRUKSI-P0 §6 adalah kurang dari 10 detik. Diukur 15 Desember 2026.

## 1. Cara menjalankan

```bash
npm run bench:accrual
```

- Benchmark memakai database khusus `trilogika_bench` dan membuatnya sendiri bila belum ada. Ia menolak berjalan bila nama database tidak memuat "bench". `DATABASE_URL` dan `TEST_DATABASE_URL` tidak pernah dipakai.
- Data dibangun sekali (±10 menit), lalu dipakai ulang selama versi, skala, dan jumlah bulannya sama. `BENCH_RESEED=1` memaksa data dibangun ulang.
- Ada tiga variabel pengatur:
  - `BENCH_SCALE`: skala volume, bawaan 1;
  - `BENCH_MONTHS`: jumlah bulan, bawaan 48;
  - `BENCH_RUNS`: jumlah pengulangan, bawaan 3 (angka yang dilaporkan adalah median).
- Hasil ditulis ke `bench-results/accrual-bench.json`. Folder ini tidak ikut git.
- Test gagal bila tutup buku ≥ `BENCH_CLOSE_BUDGET_MS`, bawaan 10.000.
- Benchmark tidak ikut `npm test`. Konfigurasinya ada di `vitest.bench.config.mts`.

## 2. Data uji

Semua data dibangun lewat service aplikasi, sehingga trigger, nomor urut, rencana pengakuan, dan pagar kunci buku ikut berjalan. Setiap bulan ditutup lewat `closePeriod`, sama seperti di produksi.

| | Per bulan (skala 1) | Total 48 bulan |
|---|---|---|
| Invoice terbit (1–3 baris, ±50% ber-PPN, periode program 0–90 hari, ±5% batal) | 85 | 4.080 invoice, 8.134 baris |
| Pembayaran invoice (1–2 per invoice) | ±100 | 4.855 |
| Pengeluaran kas (15% ≥ Rp1 juta dengan bukti) | 210 | 11.345 entri kas (termasuk pembayaran tagihan dan prabayar) |
| Tagihan pemasok (disetujui, dibayar 10–40 hari kemudian) | 35 | 1.260 |
| Nota kredit · jurnal akrual · prabayar · ubah jadwal | 3 · 2 · 1 · 2 | 102 · 72 · 36 · 64 |
| Periode ditutup / foto buku akrual | | 47 / 35 |

- **Asumsi volume:** setara omzet ±Rp10 miliar/tahun (target 2027+). Omzet saat ini ±Rp3 miliar, jadi asumsinya konservatif.
- **Linimasa:** buku kas dibuka 1 Des 2022, tanggal mulai buku akrual S = 1 Des 2023, data sampai Nov 2026. Totalnya 36 bulan buku akrual ditambah 12 bulan sebelum S.
- **Kenapa tanggalnya di masa lalu:** trigger database memakai jam database (misalnya "Periode belum berakhir"). Strukturnya sama dengan konfigurasi produksi S = 1 Jan 2027; hanya tanggalnya yang bergeser.

## 3. Hasil

Median tiga kali ukur, Node 22, Postgres 16 lokal, satu kontainer.

| Pengukuran | Sebelum B-09 | Sesudah B-09 |
|---|---:|---:|
| **Tutup buku bulan terakhir (`closePeriod`)** | **4.282 ms** | **2.754 ms** |
| Daftar periksa tutup buku | 2.467 ms | 1.385 ms |
| Pemuat buku akrual (`loadAccrualGl`) | 1.540 ms | 982 ms |
| ↳ mesin akrual `deriveAccrual` (CPU saja) | 232 ms | 270 ms (tidak diubah; selisihnya derau pengukuran) |
| ↳ pemeriksaan silang neraca (CPU) | 97 ms | 12 ms |
| ↳ invarian tutup buku satu tanggal (CPU) | 207 ms | 124 ms |
| Pemuat buku kas (`loadGl`, tidak diubah) | 186 ms | 205 ms |
| Halaman Tutup Buku | 1.869 ms | 1.130 ms |
| Halaman Pajak (ringkasan + PPN akrual hari ini) | 1.584 ms | 1.000 ms |
| Halaman Pajak tab PPN | 1.711 ms | 1.075 ms |
| Laporan akrual (7 jenis, YTD) | 1.558–1.706 ms | 817–965 ms |
| `db:reconcile` butir 12 | 5.460 ms | 2.786 ms |

Waktu tutup buku per bulan naik seiring data bertambah (sebelum optimasi):

| Bulan | Waktu tutup buku |
|---|---:|
| Bulan sebelum S | ±0,1–0,2 dtk |
| Bulan pertama buku akrual (Des 2023) | 0,96 dtk |
| Des 2024 | 1,96 dtk |
| Des 2025 | 3,32 dtk |
| Jun 2026 | 3,73 dtk |

Kenaikannya mendekati linear terhadap jumlah data. Dengan optimasi ini, tutup buku diperkirakan tetap di bawah 10 detik sampai sekitar 9–10 tahun data pada volume yang sama. Benchmark yang sama dipakai untuk memantaunya.

## 4. Yang diubah (hasil identik)

1. **Query invoice hanya mengambil kolom yang dipakai** (`accrualInvoiceSelect` di `revenue-plans.ts`). Snapshot JSON invoice dan baris, serta nama pembuat rencana, tidak dimuat lagi. Query turun dari 853 ms menjadi 294 ms. Urutan baris (lineNo) dan rencana (seq) tetap sama.
2. **Tutup buku memuat buku kas sekali.** Hasil `loadGl(akhir bulan)` dari daftar periksa kas dioper ke pemuat akrual dalam transaksi dan tanggal yang sama. Opsinya `loadAccrualGlTx(tx, upTo, cash)`, dan mesin menerima `deriveAccrual(…, { cashLines })`. `loadGl` dan `deriveLines` tidak diubah.
3. **Sub-buku piutang (I-3) dan utang usaha (I-6) diindeks.** Pembayaran, nota kredit, dan tautan tagihan dikelompokkan sekali, tidak lagi disaring ulang untuk setiap invoice atau tagihan (sebelumnya O(n²)). Urutan penjumlahan dipertahankan. Ini berlaku di `expectedReceivable`, `expectedPayable`, dan cek tagihan jatuh tempo di daftar periksa tutup buku.

Bukti kesetaraan ada di `tests/unit/b09-equivalence.test.ts`. Versi lama disalin beku dan dibandingkan dengan versi baru:
- piutang dan utang usaha: 600 skenario fuzz × 16 tanggal;
- buku akrual dengan baris kas yang dioper: identik dengan tanpa opsi (300 skenario);
- `deriveLines` tidak membaca bagian akrual masukan.

Seluruh test integrasi (hash foto tutup buku, laporan akrual, golden test buku kas) tetap hijau tanpa mengubah baseline.

## 4a. Setelah B-06, B-07, B-08 (15 Des 2026)

Diukur ulang dengan data yang sama:
- **tutup buku:** 2.836 ms;
- **daftar periksa:** 1.529 ms;
- **`db:reconcile` butir 12:** 1.594 ms (turun karena `checkPrepaid` diindeks);
- **pemeriksa I-7** (`checkProfitBridge`, S sampai akhir bulan): 40 ms, dan bersih pada data volume.

Butir WAJIB baru `accrual-opening-hash` (B-08) memakai jalur cepat dari buku yang sudah dimuat, jadi tidak menambah waktu tutup buku.

## 5. Belum dikerjakan (tidak diperlukan untuk target; kandidat bila volume naik)

Rencana lengkap ada di hasil analisis jalur lambat, paket P2 dan P5–P10. Ringkasannya:
- neraca saldo per akhir bulan untuk verifikasi foto dihitung dalam satu lintasan;
- tab PPN di halaman Pajak memakai satu pemuatan untuk kartu dan tab;
- halaman Tutup Buku berbagi pemuatan buku kas dan akrual;
- indeks di rekonsiliasi multi-tanggal (`db:reconcile` butir 12);
- sort akhir di mesin akrual memakai collator modul;
- indeks di tabel laporan akrual.

Temuan sampingan yang tercatat untuk tiket terpisah (bukan kinerja, sudah ada sebelum B-09):
- `dppPerLine` di daftar periksa program bisa melempar galat untuk invoice yang punya diagnostik INVOICE_INVALID;
- urutan tautan pembayaran tagihan yang `createdAt`-nya sama tidak deterministik.
