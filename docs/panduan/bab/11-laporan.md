<!--roles:STAFF,FINANCE-->
# Bab 11 — Laporan Operasional

> **Peran:** Staf Administrasi Keuangan ✔ · Finance Manager ✔ (lihat & ekspor CSV/Excel)

Laporan operasional penagihan. **Bukan** laporan akuntansi: nilai invoice (penerbitan) dan pembayaran dilaporkan terpisah dan tidak boleh dijumlahkan. **Riwayat pembayaran invoice juga bukan buku kas** — lihat “Riwayat vs buku kas” di bawah.

| Kelompok | Laporan | Fungsi |
|---|---|---|
| Penerbitan invoice | Daftar Invoice | Seluruh invoice terbit & batal menurut tanggal invoice |
| | Rekap per Pelanggan | Nilai invoice, jumlah dibayar, dan sisanya per pelanggan |
| | Rekap per Produk / Skema | Nilai bersih baris per produk |
| | Invoice Lunas | Invoice terbit yang sudah lunas |
| | Invoice Dibatalkan | Beserta alasan dan pelakunya |
| Pembayaran invoice | Rekap Pembayaran Masuk | **Riwayat** menurut tanggal pembayaran (pembalikan & refund negatif), tiap baris ditandai “Di Buku Kas” |
| | Rekap Bulanan & Tahunan | Invoice terbit vs pembayaran invoice per bulan, **riwayat** dan **dihitung sebagai kas** terpisah |
| Piutang | Daftar Piutang | Sisa tagihan > 0 per hari ini beserta umur piutang |
| | Invoice Jatuh Tempo | Melewati jatuh tempo, belum lunas |

{{fig:rpt-invoices}}

{{fig:rpt-receivables}}

{{fig:rpt-monthly}}

{{fig:rpt-payments}}

## Riwayat vs buku kas

*Rekap Pembayaran Masuk* dan *Rekap Bulanan* menampilkan **riwayat** pembayaran invoice. Untuk mencegah salah baca, keduanya memisahkan **uang yang dihitung sebagai kas** di buku:

- Kolom **Di Buku Kas** (Rekap Pembayaran) menandai tiap baris: *Dihitung sebagai kas*, *Sebelum saldo awal akun*, *Belum berakun*, atau *Pembalikan salah catat (dilewati)*.
- Baris total berlabel **Neto riwayat pembayaran invoice** (bukan “penerimaan kas”). Di bawah tabel ada **ringkasan**: neto riwayat, yang dihitung sebagai kas, dan yang tidak dihitung menurut sebabnya. Jumlahnya selalu cocok: *riwayat = dihitung + tidak dihitung*.
- Rekap Bulanan memuat dua kolom: **Pembayaran Invoice (Riwayat)** dan **Dihitung sebagai Kas (Buku)**.
- Ringkasan ikut di **CSV, Excel, dan PDF**.

{{fig:rpt-payments-buku}}

**Cara membandingkan dengan buku kas:** cocokkan **Dihitung sebagai kas** dengan baris **Penerimaan dari invoice** di Laporan Keuangan → Arus Kas pada periode yang sama. Keduanya memakai aturan yang sama dan harus sama persis. Jangan membandingkan riwayat dengan saldo atau mutasi seluruh buku kas — buku kas juga memuat penerimaan lain, pengeluaran, dan transfer.

## Cara memakai

1. Pilih jenis laporan.
2. Atur **periode** dan **pelanggan** (laporan piutang selalu *per hari ini*, tanpa filter tanggal).
3. Klik **Terapkan**, lalu **CSV** atau **Excel** untuk mengunduh. Ekspor mengikuti filter yang tampil.

## Tips

- Gunakan *Daftar Piutang* untuk menyusun penagihan mingguan.
- Gunakan *Rekap Bulanan* untuk membandingkan penerbitan vs pembayaran; bila angka riwayat dan “dihitung sebagai kas” berbeda, lihat ringkasan di bawah tabel untuk sebabnya.
