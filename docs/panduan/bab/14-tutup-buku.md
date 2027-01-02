<!--roles:STAFF,FINANCE-->
# Bab 14 — Tutup Buku

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ lihat · Menutup dan membuka kembali periode: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ lihat, **tutup**, dan **buka kembali**
<!--/role-->

Penutupan menyimpan **foto neraca saldo + hash** dan mengunci transaksi bertanggal sampai akhir bulan itu. Bulan ditutup **berurutan** dari yang paling awal.

## 14.1 Daftar periode

<!--role:STAFF-->
{{fig:close-staff}}
<!--/role-->
<!--role:FINANCE-->
{{fig:close-fm}}
<!--/role-->

| Status | Artinya |
|---|---|
| Belum ditutup | Bulan sudah berlalu, belum ditutup |
| Berjalan | Bulan berjalan, belum boleh ditutup |
| Ditutup | Terkunci, ada foto & hash |
| Dibuka kembali | Pernah ditutup lalu dibuka (alasan tercatat) |

<!--role:STAFF-->
## 14.2 Menutup bulan (oleh Finance Manager)

Anda tidak dapat menutup atau membuka kembali periode. Yang perlu Anda ketahui: setelah sebuah bulan ditutup, transaksi bertanggal pada bulan itu **ditolak** (pesan jelas di bawah kolom tanggal). Pastikan semua pekerjaan bulan itu lengkap **sebelum** Finance Manager menutupnya: invoice terbit, pembayaran tercatat, pengeluaran yang Anda ajukan sudah disetujui, dan rekonsiliasi bank sudah siap. Bila bulan sudah ditutup dan ada kekeliruan, sampaikan kepada Finance Manager — koreksi dilakukan lewat pembalikan bertanggal hari ini.
<!--/role-->
<!--role:FINANCE-->
## 14.2 Menutup bulan

1. Pastikan transaksi bulan itu lengkap: invoice, pembayaran, pengeluaran **sudah disetujui**, rekonsiliasi bank selesai.
2. Klik **Tutup bulan** pada bulan yang berhak ditutup.
3. Baca **daftar periksa**: ✔ lolos, ✘ menghalangi (selesaikan dulu), ⚠ peringatan (boleh dilanjutkan bila **diakui**). Bila website pembayaran peserta dipakai: *pengecualian integrasi menunggu penanganan bertanggal sampai akhir bulan* adalah butir **✘ menghalangi** — selesaikan lewat **Proses ulang** atau **Tandai selesai** beserta alasan (Bab {{ref:29}}); pembayaran yang ditolak `BOOKS_CLOSED` karena bulannya sudah tertutup juga menjadi pengecualian terbuka dan **memblokir tutup buku bulan-bulan berikutnya** sampai diselesaikan; *pembayaran web selisih atau belum dicocokkan lebih dari 2 hari yang belum ditinjau* adalah butir **⚠ peringatan** — telusuri dan beri catatan tinjauan (Bab {{ref:29}}) sebelum mengakuinya.
4. Isi **catatan penutupan** (min. 5 karakter) lalu klik **Tutup <bulan>**.

{{fig:close-checklist}}

{{fig:close-confirm}}

{{fig:close-done}}

**Foto cocok** berarti angka periode sama dengan perhitungan ulang buku besar. Bila muncul **Foto berubah!**, segera hubungi Administrator.

## 14.3 Membuka kembali

Hanya periode yang paling akhir ditutup. Alasan wajib dan tercatat di audit log.

{{fig:close-reopen}}
<!--/role-->

## Tips & Kesalahan Umum

- Tutup bulan setelah rekonsiliasi bank final dan tidak ada pengeluaran menunggu persetujuan.
- Setelah ditutup, koreksi dilakukan dengan pembalikan bertanggal hari ini (jatuh di bulan berjalan).
- Transaksi bertanggal pada bulan tertutup akan ditolak; ini disengaja.
