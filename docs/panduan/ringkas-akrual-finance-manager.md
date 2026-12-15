# Lembar Ringkas Buku Akrual — Finance Manager

> **Mulai hari deploy (≤ 22 Des 2026)**, invoice yang **bertanggal** Januari 2027 atau sesudahnya wajib diisi periode pelaksanaan program dan tidak boleh memakai pajak "harga sudah termasuk PPN".
> Buku akrual mulai **1 Januari 2027**. Laporan resmi (bank, mitra, tender) = basis akrual; laporan kas tetap ada sebagai laporan manajemen internal.
> Rujukan: `docs/RENCANA-AKRUAL.md` §1, §1b, §7, §10.

**SOP harga sudah termasuk PPN (keputusan #85):** pakai pajak **eksklusif** dengan DPP = harga ÷ 1,11 (contoh: harga Rp1.110.000 termasuk PPN → harga satuan Rp1.000.000 + PPN 11% Rp110.000); selisih pembulatan (maksimal Rp1) disesuaikan pada baris. Pastikan staf memakainya untuk invoice bertanggal ≥ 1 Jan 2027.

## 1. Lonceng persetujuan

- **"nota kredit menunggu persetujuan"** → `/credit-notes?status=SUBMITTED` (termasuk ajuan Anda sendiri — keputusan #87).
- **"tagihan pemasok menunggu persetujuan"** → `/bills?status=PENDING`; **"tagihan pemasok jatuh tempo belum dibayar"**.

## 2. Menyetujui nota kredit dan tagihan pemasok

- **Nota kredit**: buka invoice → kartu **Nota kredit** → **Terbitkan** (atau **Kembalikan** dengan catatan untuk pembuat). Nota kredit terbit yang keliru: **Batalkan** (alasan wajib); buku akrual membuat jurnal balik bertanggal hari ini.
- Nota kredit tidak mengubah pembayaran tercatat; yang turun adalah **sisa tagihan setelah nota kredit**. Refund (≥ 1 Jan 2027) otomatis membuat nota kredit.
- **Tagihan pemasok**: buka tagihan → **Setujui** / **Tolak** (alasan wajib). Anda **tidak dapat** menyetujui/menolak tagihan yang Anda catat sendiri (maker ≠ checker). **Batalkan tagihan** hanya bila belum ada pembayaran tertaut.

## 3. SOP K-11 — pembayaran melebihi sisa setelah nota kredit

Sistem **menolak** pembayaran yang melebihi sisa tagihan setelah nota kredit. Bila pelanggan sudah mentransfer lebih:
- **nota kredit keliru** → Anda membatalkan nota kreditnya, lalu pembayaran dicatat;
- **nota kredit benar** → kelebihan dikembalikan ke pelanggan (pencatatannya dikonfirmasi akuntan).

## 4. SOP K-9 — koreksi jurnal 2026 yang menyentuh Piutang (1-1300) / Utang Usaha (2-1100)

- Selesaikan koreksinya **sebelum tutup buku Desember 2026** (paling lambat **10 Jan 2027**, G0-8).
- Pembalikan **sesudah 1 Januari 2027** atas jurnal 2026 dicatat buku akrual sebagai **koreksi saldo awal** (3-2100 Saldo Laba), bukan laba rugi 2027. Buku kas tidak berubah.

## 5. Wizard saldo awal akrual (`/accruals/opening`, izin `accrual:open`)

Bagian: pindahan buku kas, piutang per invoice, **inventarisasi periode program**, uang muka pelanggan, tagihan pemasok pembuka, beban masih harus dibayar, beban dibayar di muka (impor CSV G0-1/3/4/5), ringkasan. **Syarat mengunci** (semua harus ✔):
- periode kas **Desember 2026 sudah ditutup** dan neraca saldo kas per 31 Des 2026 sama dengan foto tutup bukunya;
- tidak ada tagihan pemasok pembuka / pengeluaran prabayar sebelum 1 Jan 2027 yang **menunggu persetujuan**;
- neraca akrual seimbang; kas, piutang, utang usaha, dan beban dibayar di muka cocok dengan sub-bukunya;
- Anda **mengonfirmasi** tiap jurnal manual kas 2026 yang menyentuh 1-1300/2-1100, menyatakan inventarisasi program lengkap, dan menyatakan "tidak ada" untuk bagian yang kosong.
Lalu klik **Kunci saldo awal akrual**. Setelah dikunci, data penentu saldo awal beku.

## 6. Tutup buku gabungan kas + akrual (halaman **Tutup Buku**)

- Setelah saldo awal dikunci: **satu tombol** menutup bulan sekaligus membekukan buku akrualnya. Butir **WAJIB** kas dan akrual harus lolos, antara lain: saldo awal terkunci, bulan sebelumnya sudah dibekukan, pemeriksaan silang I-1/I-2/I-3/I-6 cocok, **"Data sumber buku akrual sah (tidak ada diagnostik galat mesin)"** (`accrual-diagnostics`), foto bulan lalu masih cocok, tidak ada tagihan menunggu / nota kredit diajukan ≤ akhir bulan.
- Butir **PERINGATAN** (program terlaksana, templat beban akrual, program belum diinvoice, tagihan jatuh tempo) boleh dilanjutkan bila **diakui**.
- Bulan yang kasnya sudah ditutup **sebelum** saldo awal dikunci: bekukan menyusul dengan tombol **Bekukan buku akrual** (berurutan, alasan wajib).
- Butir diagnostik gagal / spanduk "Data perlu ditinjau" → **hubungi Administrator**; jangan dipaksa.

## 7. Tenggat Gelombang 0 (RENCANA §10)

| # | Tugas | Tenggat |
|---|---|---|
| G0-1 | Inventarisasi program: invoice 2026 yang programnya masih/akan berlangsung ≥ 1 Jan 2027 | 31 Des 2026 |
| G0-2 | Register periode program invoice terbit mulai 1 Jan 2027, sampai WP-03 live | berjalan |
| G0-3 | Tagihan pemasok belum dibayar per 31 Des 2026 ≥ Rp500.000 | 5 Jan 2027 |
| G0-4 | Beban terutang per 31 Des 2026 ≥ Rp500.000 tanpa tagihan | 5 Jan 2027 |
| G0-5 | Pembayaran di muka 2026 ≥ Rp500.000 yang manfaatnya melewati 1 Jan 2027 | 5 Jan 2027 |
| G0-6 | Register tagihan pemasok Januari 2027 dst. ≥ Rp500.000, sampai WP-07 live | berjalan |
| G0-7 | Refund sejak 1 Jan 2027: alasan lengkap di kolom alasan refund | berjalan |
| G0-8 | **Tutup buku kas Desember 2026** — prasyarat mengunci saldo awal akrual | 10 Jan 2027 |

Format CSV: UTF-8, pemisah `;`, tanggal `YYYY-MM-DD`, nominal tanpa titik/koma. Anda memeriksa dan menandatangani G0-1, G0-3, G0-4, G0-5.
