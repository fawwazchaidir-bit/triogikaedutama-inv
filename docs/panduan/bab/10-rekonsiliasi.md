# Bab 10 — Rekonsiliasi Bank

> **Peran:** Pelaksana ✔ impor, cocokkan, catat dari mutasi (diajukan), hapus/arsipkan draft · Finance Manager ✔ + **finalisasi**, **buka kembali**, dan **Koreksi**

Rekonsiliasi mencocokkan **rekening koran bank** dengan **buku**. Targetnya: **Selisih = 0**.

```
Saldo akhir bank + transaksi buku yang masih beredar = Saldo bank disesuaikan  ═  Saldo buku
```

## 10.1 Alur kerja

1. Unduh CSV mutasi dari internet banking.
2. **Impor** rekening koran (Pelaksana).
3. **Pencocokan otomatis**, lalu cocokkan sisanya secara **manual**.
4. Mutasi yang hanya ada di bank (biaya admin, bunga): **Catat dari mutasi**.
5. Selisih 0 → **Finalisasi** (Finance Manager).

## 10.2 Halaman awal

{{fig:rec-list-empty}}

## 10.3 Mengimpor rekening koran

Siapkan: periode (awal periode harus bersambung dengan periode sebelumnya), **saldo awal** dan **saldo akhir menurut rekening koran**, dan berkas CSV.

{{fig:rec-import-form}}

Klik **Pratinjau**. Sistem mendeteksi kolom, format tanggal, dan format angka. Ubah bila keliru lalu **Terapkan pemetaan**. Tombol **Impor** hanya aktif jika berkas tanpa error dan **saldo awal + mutasi = saldo akhir**.

{{fig:rec-import-preview}}

**Memetakan kolom:** kolom *Jumlah (bertanda)* dipakai bila bank memberi satu kolom positif/negatif; bila bank memisahkan *Debit (keluar)* dan *Kredit (masuk)*, pilih keduanya. Format angka Indonesia `1.234.567,00`; format Inggris `1,234,567.00`.

## 10.4 Ruang kerja rekonsiliasi

{{fig:rec-workspace}}

### Pencocokan otomatis

Menyamakan nominal yang persis sama dengan transaksi buku dalam jendela tanggal (± 0–14 hari; bawaan 5).

{{fig:rec-automatch}}

### Pencocokan manual

Untuk baris yang tidak cocok otomatis (mis. tanggal bergeser jauh atau satu setoran untuk beberapa transaksi). Pilih transaksi yang **totalnya persis sama** dengan sisa baris mutasi.

{{fig:rec-match-dialog}}

Tombol **Lepas** membatalkan pencocokan sebuah baris selama masih draft.

### Catat dari mutasi

Untuk mutasi yang belum ada di buku (biaya admin, bunga bank).

- **Pelaksana:** entri tercatat **menunggu persetujuan** Finance Manager; setelah disetujui, baris **otomatis dicocokkan** (tanpa langkah manual).
- **Finance Manager:** entri langsung berlaku dan otomatis dicocokkan.
- Uang keluar di atas Rp 1.000.000 wajib melampirkan bukti.

{{fig:rec-entry-staff}}

{{fig:rec-entry-fm}}

### Peringatan transaksi serupa

Sebelum membuat entri baru, sistem mencari transaksi buku yang **belum dicocokkan** dengan **nominal sama** dan **tanggal berdekatan (± 7 hari)** pada akun yang sama. Bila ada, entri **belum dibuat**; kandidat ditampilkan lengkap (tanggal, nominal, akun, referensi, siapa yang mencatat).

- **Cocokkan baris ini ke transaksi tersebut** — jalur yang benar bila biaya itu memang sudah tercatat. Tidak ada entri ganda di buku.
- **Lihat di Kas & Bank** — membuka daftar transaksi di tab baru untuk memeriksa lebih dulu.
- **Tetap catat sebagai transaksi berbeda** — hanya bila memang transaksi terpisah (mis. biaya admin bulan berbeda, nominal kebetulan sama). **Alasan wajib** dan tercatat di Audit Log.

{{fig:rec-similar-warning}}

### Perlindungan dari pengajuan ganda

Satu baris mutasi hanya boleh punya **satu** entri aktif — dijaga di aplikasi **dan** di database (dua pengguna yang menekan tombol bersamaan pun hanya menghasilkan satu entri):

- Setelah Pelaksana mengajukan, baris menampilkan **Menunggu persetujuan** dan tombol *Catat dari mutasi* hilang. Pengajuan kedua (klik ganda, tab lain, atau rekan lain) ditolak dengan pesan siapa yang sudah mengajukan.
- **Baris dengan pengajuan menunggu dilewati** oleh pencocokan otomatis, tidak dapat dicocokkan manual dengan transaksi lain, dan **menghalangi finalisasi** — jadi biaya yang sama tidak bisa masuk buku dua kali lewat jalur lain. Selesaikan dulu: **setujui**, **tolak**, atau pencatatnya **membatalkan** pengajuan.
- Bila pengajuan **ditolak** atau **dibatalkan**, atau entri yang berlaku **dibalikkan**, baris bebas dan dapat diajukan lagi.
- **Persetujuan dan pencocokan satu paket:** bila saat disetujui baris tidak dapat dicocokkan (mis. sudah dicocokkan dengan transaksi lain atau rekening koran asalnya sudah final), persetujuan **dibatalkan** dan pengajuan **tetap menunggu**, dengan pesan: *“Pengajuan belum dapat disetujui karena … Periksa rekonsiliasi atau tolak pengajuan ini.”*
- Untuk Finance Manager, pembuatan entri dan pencocokan juga **sekaligus**: bila pencocokan gagal, entri ikut dibatalkan.
- Entri dari mutasi **hanya boleh dicocokkan ke baris asalnya**. Entri berlaku yang belum tertaut ke barisnya ditandai **masalah** dan **menghalangi finalisasi** sampai dicocokkan atau dibalikkan.

{{fig:rec-line-pending}}

{{fig:rec-auto-after-approve}}

### Salah kategori? Gunakan Koreksi (Finance Manager)

Bila entri dari mutasi sudah tercocok tetapi **kategorinya keliru**, jangan membalik entrinya langsung — pembalikan langsung atas entri yang tercocok pada rekening koran draft **ditolak** (pencocokan lama akan tertinggal). Gunakan **Koreksi** pada baris mutasinya: dalam **satu transaksi** sistem (1) membalik entri lama, (2) mencatat entri pengganti berkategori benar, dan (3) mencocokkan ulang baris ke ketiganya. Riwayat, alasan, dan pelaku tercatat; selisih tetap 0. Bila satu langkah gagal, **semuanya dibatalkan**.

{{fig:rec-correct-dialog}}

Batasan yang perlu diketahui:

- Koreksi hanya untuk rekening koran yang **periodenya mencakup hari ini** (pembalikan bertanggal hari ini harus jatuh di periode yang sama). Untuk periode lampau atau **buku yang sudah ditutup**, sistem **tidak mengubah tanggal atau membuka periode otomatis** — Finance Manager menangani sesuai kebijakan koreksi (buka kembali periode di Tutup Buku bila memang perlu).
- **Uang benar-benar dikembalikan (refund)?** Jangan Koreksi. Pertahankan entri asli, catat refund sebagai **transaksi baru**, lalu cocokkan ke mutasi refund.
- Entri yang dibuat manual dan keliru: lepaskan pencocokannya dulu (**Lepas**), lalu balikkan.

### Setoran gabungan

Satu mutasi masuk dapat dicocokkan dengan **beberapa pembayaran invoice** sekaligus, asalkan **totalnya persis sama** dengan sisa baris. Gunakan **Cocokkan**, centang pembayaran-pembayarannya. Total yang tidak sama ditolak (tidak ada pencocokan sebagian); bila mutasinya sama sekali belum ada di buku, gunakan **Catat dari mutasi** sebagai **satu** entri.

## 10.5 Finalisasi (Finance Manager)

Setelah selisih 0, tombol **Finalisasi** aktif.

{{fig:rec-ready}}

{{fig:rec-finalize-dialog}}

{{fig:rec-final}}

### Membuka kembali

Hanya rekening koran **terakhir** yang final pada akun tersebut. Alasan wajib dan tercatat di audit.

{{fig:rec-reopen-dialog}}

{{fig:rec-list-after}}

## 10.6 Mengarsipkan draft (salah impor)

Draft yang sudah memiliki entri kas terikat **tidak dapat dihapus** — menghapusnya akan memutus jejak entri itu dari mutasinya dan memancing pencatatan ulang (biaya ganda). Gantinya: **Arsipkan draft** (alasan wajib).

- Syarat: tidak ada pengajuan yang masih **menunggu** persetujuan (selesaikan dulu).
- Yang terjadi: rekening koran berstatus **Diarsipkan** (hanya-baca, riwayat tetap ada), semua pencocokannya **dilepas**, dan **entri kas tidak disentuh** (tidak dibalik). Entri itu kembali tampil sebagai transaksi buku yang belum dicocokkan.
- **Impor ulang** periode yang sama sekarang diperbolehkan. Pada rekening koran baru, jalankan **Pencocokan otomatis**: entri lama dicocokkan ke baris yang sama; mencatat ulang akan ditahan peringatan transaksi serupa.
- Rekening koran yang **sudah final** tidak diarsipkan; gunakan **Buka kembali** (alasan wajib).

{{fig:rec-archive-dialog}}

## Tips & Kesalahan Umum

- Selisih tidak nol? Periksa: pembayaran/pengeluaran belum dicatat di buku, nominal salah, atau pencocokan keliru.
- “Transaksi buku yang beredar” normal untuk setoran atau cek dalam perjalanan; ia akan cocok di periode berikutnya.
- Salah impor? Bila belum ada entri yang terikat ke barisnya, **Hapus draft** lalu impor ulang. Bila sudah ada, **Hapus draft** diganti **Arsipkan draft** (lihat 10.6).
- Impor per bulan secara rutin; jangan menumpuk berbulan-bulan.
