<!--roles:FINANCE-->
# Bab 2 — Dashboard Keuangan

> **Peran:** Finance Manager ✔ (juga Administrator) · Staf Administrasi Keuangan ✘ (menu tidak tersedia)

Dashboard memberi gambaran cepat kondisi penagihan. Semua angka dihitung langsung dari database, bukan input manual, sehingga selalu sama dengan daftar dan laporan.

## 2.1 Membaca dashboard

{{fig:dash}}

**Cara memahami angka:**

- **Nilai Invoice Terbit** = total nilai invoice yang diterbitkan pada periode (penerbitan, *bukan* uang masuk).
- **Pembayaran Invoice** = **riwayat** pembayaran invoice pada periode, menurut tanggal pembayaran (termasuk DP; pembalikan dan refund mengurangi). Ini **bukan** angka buku kas — lihat bagian berikutnya.
- **Piutang Belum Dibayar** = sisa tagihan invoice terbit per hari ini.
- Enam status invoice **saling lepas**: satu invoice hanya masuk ke satu status, sehingga jumlahnya cocok dengan Total.
- Angka Nilai Invoice dan Pembayaran Invoice **tidak boleh dijumlahkan**.

## 2.2 Riwayat pembayaran vs uang yang dihitung sebagai kas

Di bawah angka **Pembayaran Invoice** ada baris *“Dihitung sebagai kas di buku”*. Dua angka itu bisa berbeda, dan itu **wajar** — keduanya menjawab pertanyaan yang berbeda:

- **Riwayat** = jumlah semua baris pembayaran pada periode (pembayaran +, pembalikan dan refund −). Cocok untuk melihat piutang dan penagihan.
- **Dihitung sebagai kas** = bagian yang dihitung buku sebagai uang pada saldo rekening. Buku **tidak** menghitung: pembayaran bertanggal **sebelum saldo awal** akunnya (dianggap bagian saldo awal; belum tentu terbukti), pembayaran yang **belum berakun**, dan **pembalikan salah catat** (dilewati bersama pembayaran aslinya).

Bila beda, dashboard menampilkan tautan kuning **Lihat selisih →** (angka selisih dan sebabnya muncul sebagai keterangan saat kursor diarahkan ke tautan). Klik **Lihat selisih** atau kartunya untuk membuka **Rekap Pembayaran Masuk** (Bab {{ref:11}}) yang menandai tiap baris dan merinci sebabnya. Hitungannya tidak berubah; hanya tampilannya yang diringkas.

{{fig:dash-buku}}

**Contoh (invoice 01151, 9–12 November):** dua pembayaran Rp19.500.000 (9 dan 10 Nov) dan dua pembalikan Rp19.500.000 (11 dan 12 Nov) menghasilkan **riwayat Rp0**. Namun pembayaran 9 Nov bertanggal sebelum saldo awal akun, dan setelah pembalikan 11 dan 12 Nov diklasifikasikan *salah catat* di Kas & Bank → Pembalikan perlu klasifikasi, buku hanya menghitung pembayaran 10 Nov: **dihitung sebagai kas +Rp19.500.000**. Bukan kesalahan hitung: itu aturan buku yang dijelaskan baris demi baris di Rekap Pembayaran.

> **Ruang lingkup perbandingan.** Angka “dihitung sebagai kas” hanya mencakup **pembayaran invoice**. Bandingkan dengan baris **Penerimaan dari invoice** pada Laporan Keuangan → Arus Kas untuk periode yang sama (Bab {{ref:12.3}}). **Jangan** membandingkannya dengan saldo atau seluruh mutasi buku kas: buku kas juga memuat penerimaan lain, pengeluaran, dan transfer.

## 2.3 Memilih periode

{{fig:dash-period}}

Tombol **Terapkan** nonaktif bila tanggal tidak valid (tanggal akhir tidak boleh di masa depan atau sebelum tanggal awal).

## 2.4 Grafik dalam bentuk tabel

{{fig:dash-table}}

### Nilai invoice bulan berjalan dan tahun berjalan

Dua kartu ini menghitung invoice terbit bertanggal **dari awal bulan (atau tahun) kalender sampai hari ini**. Invoice yang tanggalnya masih di masa depan (lebih akhir bulan ini, bulan depan, atau tahun depan) belum dihitung — angkanya baru ikut pada tanggal tersebut. Pergantian bulan dan tahun mengikuti zona waktu Asia/Jakarta.

## 2.5 Dashboard untuk satu pelanggan

{{fig:dash-customer}}

## Tips

- Klik kartu atau status untuk membuka daftar invoice yang terfilter sesuai definisi yang sama.
- Cek dashboard dan lonceng setiap pagi sebagai titik awal pekerjaan harian.
