# UAT Inti sebelum Deploy 6 Januari 2027

> **Pembaruan status, 1 Januari 2027** (menggantikan status di bawah; riwayat tidak ditulis ulang). Sumber: branch audit `claude/wonderful-archimedes-hj018u`.
>
> - **Deploy produksi buku akrual sudah dilaksanakan** malam 31 Des 2026 (#164, merevisi tanggal 5 Jan pada #159), kode `07084f5`, alat `671550a`. Enam langkah LULUS, 55 migrasi, saldo kas/bank identik sebelum dan sesudah, smoke 20 lulus / 0 gagal / 0 peringatan. Hasil: `AUDIT-DEPLOY-GABUNGAN-2026-12-28.md` §8. **Jangan menjalankan deploy ini lagi.**
> - **#83 disahkan** Alfina Nur Atika 31 Des 2026 (baris #83 `BUSINESS-DECISIONS.md`); gerbang terpenuhi.
> - **Paraf UAT inti** Elva Aditya dan Alfina Nur Atika ada di lembar fisik (dikonfirmasi CEO); unggahannya menyusul.
> - Tindak lanjut sesudah deploy: lihat [SERAH-TERIMA-SESI-STAGING-2026-12-31.md](SERAH-TERIMA-SESI-STAGING-2026-12-31.md).

> **Tanggal deploy yang berlaku: 5 Januari 2027 (#159).** Nama berkas tidak diubah karena dirujuk keputusan #160.

**Status:** disahkan CEO, keputusan #160 (usulan U-9 di [USULAN-KEPUTUSAN.md](USULAN-KEPUTUSAN.md)).
**Isi:** 64 skenario pilihan dari [UAT.md](UAT.md) (41) dan [UAT-AKRUAL-JANUARI-2027.md](UAT-AKRUAL-JANUARI-2027.md) (23). Langkah dan hasil yang diharapkan
**mengikuti lembar asal**; kolom di sini hanya ringkasan.
**Kode yang diuji:** `07084f5` (PR #5 + PR #6 + PR #10) di staging.

## Dasar pemilihan

- Buku akrual, nota kredit, tagihan pemasok, dan prabayar adalah fitur **baru** pada rilis ini, jadi yang bisa diuji sebelum ada data Januari didahulukan.
- `UAT.md` tidak berubah antara kode produksi sekarang (`192348a`) dan `07084f5`: isinya fitur yang sudah ada di produksi. Yang dipilih adalah alur
  uang harian dan hak akses, untuk memastikan rilis ini tidak merusaknya.
- Skenario lain tetap berlaku dan **ditunda**, bukan dihapus. Pencocokan angka Januari (bagian B, M, N lembar akrual) menunggu data Januari 2027.

## Aturan

1. Transaksi uji **hanya di staging** (#140d). Tulis `UAT` di keterangan. PDF dari staging tidak dikirim ke siapa pun.
2. Buku akrual di staging mulai **1 Oktober 2026**. Bila lembar asal menyebut Januari 2027, pakai **Desember 2026**.
3. **Jangan** menutup buku atau mengunci saldo awal akrual di staging; itu mengubah hasil skenario lain.
4. Setiap skenario dijalankan peran yang tertulis, dengan akun masing-masing. Isi ✔ atau ✘ + nomor temuan, tanggal, dan nama penguji.
5. Temuan dicatat di UAT.md §K. **P0 yang terbuka menghentikan jadwal deploy** sampai CEO memutuskan. Repo ini publik: jangan menulis nama pelanggan, saldo, atau nomor invoice.

## Sesi 1 · Selasa 29 Des · Akses & invoice

| ID | Peran | Ringkasan | Hasil | Tanggal | Penguji |
|---|---|---|---|---|---|
| A3 | Admin | Logout lalu login: password + kode 2FA; kode salah ditolak | ✔ | 28 Des 2026 | CEO |
| A6 | Finance | Coba mematikan 2FA: ditolak | ✔ | 28 Des 2026 | CEO |
| A7 | Staf | Pengaturan Pengguna, Integrasi, Audit Log tidak terlihat | ✔ | 28 Des 2026 | CEO |
| A8 | Staf | Tidak ada tombol terbitkan, balikkan, atau tutup buku | ✔ | 28 Des 2026 | CEO |
| B1 | Staf | Buat draft lengkap lalu Ajukan; belum bernomor | ✔ | 28 Des 2026 | CEO |
| B2 | Finance | Kembalikan ke staf dengan catatan | ✔ | 28 Des 2026 | CEO |
| B3 | Finance | Setujui & terbitkan; nomor berurutan | ✔ | 28 Des 2026 | CEO |
| B4 | Finance | PDF sesuai contoh; disetujui pemilik | ✔ | 28 Des 2026 | CEO |
| B7 | Staf | Duplikasi invoice: draft baru tanpa nomor/pembayaran | ✔ | 28 Des 2026 | CEO |

## Sesi 2 · Rabu 30 Des · Pembayaran

| ID | Peran | Ringkasan | Hasil | Tanggal | Penguji |
|---|---|---|---|---|---|
| C13 | Staf | Rekening penerima kosong, harus dipilih | ✔ | 28 Des 2026 | CEO |
| C1 | Staf | Bayar sebagian; sisa tagihan turun | ✔ | 28 Des 2026 | CEO |
| C2 | Staf | Pelunasan; status Lunas | ✔ | 28 Des 2026 | CEO |
| C3 | Staf | Bayar melebihi sisa: ditolak | ✔ | 28 Des 2026 | CEO |
| C7 | Staf | Pembayaran serupa: muncul peringatan | ✔ | 28 Des 2026 | CEO |
| C14 | Staf | Tanggal sebelum saldo awal akun: ditolak | ✔ | 28 Des 2026 | CEO |
| C4 | Finance | Balikkan pembayaran; saldo kembali | ✔ | 28 Des 2026 | CEO |
| C44 | Staf + Finance | DP tanpa bukti: tidak bisa diajukan/terbit | ✔ | 28 Des 2026 | CEO |
| C17 | Staf | DP tanpa tanggal/rekening: tidak bisa diajukan | ✔ | 28 Des 2026 | CEO |
| C16 | Finance | Terbitkan invoice ber-DP; pembayaran DP terbentuk | ✔ | 28 Des 2026 | CEO |
| B8 | Finance | Invoice lunas: PDF menjadi KWITANSI | ✔ | 28 Des 2026 | CEO |
| B6 | Finance | Batalkan invoice terbit; nomor tetap tercatat | ✔ | 28 Des 2026 | CEO |
| C5 | Finance | Jatuh tempo sama di dashboard, lonceng, daftar | ✔ | 28 Des 2026 | CEO |

## Sesi 3 · Kamis 31 Des (pagi) · Pengeluaran, tagihan pemasok, prabayar

| ID | Peran | Ringkasan | Hasil | Tanggal | Penguji |
|---|---|---|---|---|---|
| D1 | Staf | Pengeluaran ≤ Rp1 juta: menunggu persetujuan | ✔ | 28 Des 2026 | CEO |
| D2 | Staf | Pengeluaran > Rp1 juta tanpa bukti: ditolak | ✔ | 28 Des 2026 | CEO |
| D3 | Finance | Setujui satu, tolak satu | ✔ | 28 Des 2026 | CEO |
| D14 | Staf | Simpan dua kali cepat: satu pengajuan | ✔ | 28 Des 2026 | CEO |
| D6 | Finance | Balikkan entri kas yang berlaku | ✔ | 28 Des 2026 | CEO |
| D4 | Staf | Transfer antar akun; total tetap | ✔ | 28 Des 2026 | CEO |
| TP6 | Staf, lalu Finance | Tagihan pemasok: menunggu, lalu disetujui | ✔ | 28 Des 2026 | CEO |
| PB2 | Staf + Finance | Biaya untuk manfaat > 1 bulan dicicil per bulan | ✔ | 28 Des 2026 | CEO |

## Sesi 4 · Kamis 31 Des (siang) · Refund, nota kredit, jadwal program

| ID | Peran | Ringkasan | Hasil | Tanggal | Penguji |
|---|---|---|---|---|---|
| R11 | Staf | Tombol Refund tidak ada | ✔ | 28 Des 2026 | CEO |
| R16 | Finance | Rekening pembayar refund wajib dipilih | ✔ | 28 Des 2026 | CEO |
| R4 | Finance | Refund sebagian, lalu sisanya; lebih dari sisa ditolak | ✔ | 28 Des 2026 | CEO |
| NK4 | Finance | Refund otomatis membuat nota kredit Terbit | ✔ | 28 Des 2026 | CEO |
| NK6 | Finance | Bayar melebihi sisa setelah nota kredit: ditolak | ✔ | 28 Des 2026 | CEO |
| R3 | Finance | Refund penuh + batalkan invoice sekaligus | ✔ | 28 Des 2026 | CEO |
| R7 | Finance | Pembayaran yang sudah di-refund tidak bisa dibalik | ✔ | 28 Des 2026 | CEO |
| R13 | Finance | Batalkan refund salah catat, lalu catat ulang | ✔ | 28 Des 2026 | CEO |
| PD8 | Finance | Ubah jadwal program yang tertunda | ✔ | 28 Des 2026 | CEO |
| PR5 | Staf | Nota kredit & tagihan staf menunggu persetujuan | ✔ | 28 Des 2026 | CEO |
| PR6 | Staf | Tombol Ubah jadwal tidak ada | ✔ | 28 Des 2026 | CEO |

## Sesi 5 · Senin 4 Jan · Buku akrual & laporan

| ID | Peran | Ringkasan | Hasil | Tanggal | Penguji |
|---|---|---|---|---|---|
| JP2 | Finance | Beban Desember dibayar Januari; pembalik 1 Jan 2027 | ✔ | 28 Des 2026 | CEO |
| JP4 | Finance | Simpan jurnal dua kali cepat: satu jurnal | ✔ | 28 Des 2026 | CEO |
| JP5 | Finance | Akun kas, piutang, 2-1300, 4-1900 ditolak | ✔ | 28 Des 2026 | CEO |
| PD11 | Staf | Pajak "harga sudah termasuk PPN" ditolak saat diajukan | ✔ | 28 Des 2026 | CEO |
| LP3 | Finance | Neraca Saldo Akrual: Seimbang ✓ | ✔ | 28 Des 2026 | CEO |
| LP4 | Finance | Pemeriksaan silang buku akrual: semua selisih 0 | ✔ | 28 Des 2026 | CEO |
| LP6 | Finance | Rekonsiliasi Laba: selisih tidak terjelaskan 0 | ✔ | 28 Des 2026 | CEO |
| LP9 | Finance | Laporan basis Kas tetap ada, angkanya tidak bergeser | ✔ | 28 Des 2026 | CEO |
| LP8 | Finance | Ekspor CSV, Excel, PDF sama dengan layar | ✔ | 28 Des 2026 | CEO |
| F1 | Finance | Laba rugi, neraca, arus kas seimbang | ✔ | 28 Des 2026 | CEO |
| F2b | Finance | Kas di Rekap Pembayaran = Dashboard = Arus Kas | ✔ | 28 Des 2026 | CEO |
| DB1 | Finance | Dashboard: Pendapatan Diakui = Laba Rugi Akrual | ✔ | 28 Des 2026 | CEO |
| DB2 | Finance | Dashboard: Diterima di Muka = Neraca Akrual | ✔ | 28 Des 2026 | CEO |
| PR1 | Staf | Laporan akrual dapat dilihat, angka sama | ✔ | 28 Des 2026 | CEO |
| PR2 | Staf | Saldo Awal Akrual hanya-baca | ✔ | 28 Des 2026 | CEO |
| PR3 | Staf | Tutup Buku hanya-baca | ✔ | 28 Des 2026 | CEO |
| PR4 | Staf | Jurnal akrual dapat dibaca; /accruals tidak ditemukan | ✔ | 28 Des 2026 | CEO |

## Sesi 6 · Selasa 5 Jan · Operasional & keputusan

| ID | Peran | Ringkasan | Hasil | Tanggal | Penguji |
|---|---|---|---|---|---|
| I1 | Admin | Smoke test URL staging lulus | ✔ | 28 Des 2026 | CEO |
| I5 | Admin | Rekonsiliasi harian bersih selama UAT | ✔ | 28 Des 2026 | CEO |
| RC1 | Admin | Rekonsiliasi sesudah transaksi UAT bersih | ✔ | 28 Des 2026 | CEO |
| I2 | Admin | Backup PRODUKSI harian ada dan tersalin ke luar server | ✔ | 31 Des 2026 | CEO |
| I3 | Admin | Latihan pemulihan (bukti 25 Des: B3 dan C2) | ✔ | 28 Des 2026 | CEO |
| H7 | Admin | http:// dialihkan ke https:// | ✔ | 28 Des 2026 | CEO |

**Catatan Sesi 6 (28 Des 2026).** I1: smoke URL 20 lulus, 0 gagal. RC1: kode keluar 0, 0 galat invarian. I5: putaran harian otomatis yang sudah tercatat bersih
(1 kali, 28 Des); pemantauan diteruskan sampai deploy. I2 terpenuhi 31 Des (salinan ke Google Drive aktif; uji pemulihan FMS dari Drive lulus 31 Des).

**Catatan penguji.** Sesi yang dijalankan CEO memakai akun Administrator (juga untuk peran Finance) dan akun Staf. Hasil dilaporkan CEO; Finance Manager dan
Administrator memeriksa serta mengulang sebagian skenario sebelum mengisi Penutup.

Sisa waktu Sesi 6 dipakai untuk menguji ulang temuan yang sudah diperbaiki.

## Penutup (gerbang 6 dan 9)

Diisi sendiri oleh yang bersangkutan.

| Peran | Nama | Yang disahkan | Tanggal | Paraf |
|---|---|---|---|---|
| Finance Manager | Elva Aditya | Alur & angka | | |
| Administrator | Alfina Nur Atika | Migrasi, backup, rekonsiliasi, rollback | | |
| CEO | | GO / NO-GO | | |
