<!--roles:STAFF,FINANCE-->
# Bab 12 — Laporan Keuangan

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ **hanya lihat & ekspor**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ lihat & ekspor (Staf Administrasi Keuangan: hanya lihat & ekspor)
<!--/role-->

Laporan basis kas dari buku besar: pendapatan diakui saat uang diterima, beban saat dibayar. Hanya entri **berlaku (disetujui)** yang dihitung.

| Laporan | Isi |
|---|---|
| **Laba Rugi** | Pendapatan, beban langsung program, laba kotor, beban operasional, pendapatan lain, laba bersih |
| **Arus Kas** | Kas dari operasi, investasi, pendanaan |
| **Neraca** | Aset, kewajiban, ekuitas per tanggal |
| **Neraca Saldo** | Saldo seluruh akun; debit = kredit |
| **Buku Besar** | Mutasi satu akun dengan saldo berjalan |

## 12.1 Laba Rugi

{{fig:stm-income}}

PPN yang diterima dikeluarkan dari pendapatan (dicatat sebagai utang PPN). PPh yang dipotong pelanggan dicatat sebagai kredit pajak, bukan uang masuk.

## 12.2 Pembanding

Pilih **Pembanding** (periode sebelumnya / tahun lalu) untuk laba rugi, neraca, dan arus kas. Ekspor mengikuti tampilan yang sama.

{{fig:stm-compare}}

## 12.3 Arus Kas

Baris **Penerimaan dari invoice** adalah pembayaran invoice yang **dihitung sebagai kas** di buku (pada/sesudah saldo awal akun, berakun, dan tanpa pembalikan salah catat yang dilewati). Angkanya harus sama dengan “Dihitung sebagai kas” pada Rekap Pembayaran dan Dashboard untuk periode yang sama (Bab {{ref:11}}). Pembayaran yang tidak masuk saldo ditampilkan terpisah di catatan laporan ini.

Baris pengecekan memastikan **kas akhir arus kas = kas pada neraca**. Bila tampil merah “KAS TIDAK COCOK”, hubungi Administrator.

{{fig:stm-cashflow}}

## 12.4 Neraca

{{fig:stm-balance}}

## 12.5 Neraca Saldo

{{fig:stm-trial}}

## 12.6 Buku Besar

Pilih satu akun, lalu **Terapkan**.

{{fig:stm-gl}}

## Tips

- Peringatan di atas laporan (pembayaran belum dialokasikan, pengeluaran menunggu persetujuan) menjelaskan mengapa angka belum final.
- Ekspor **PDF** untuk arsip atau rapat; **Excel** untuk analisis.
- Laporan ini estimasi manajemen berbasis kas, bukan SPT.
