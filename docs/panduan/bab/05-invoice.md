# Bab 5 — Invoice

> **Peran:** Pelaksana ✔ buat, ubah draft, ajukan, tarik kembali, duplikasi, hapus draft, lihat PDF · Finance Manager ✔ + terbitkan, kembalikan, batalkan

## 5.1 Alur hidup sebuah invoice

```
Draft ──(Pelaksana ajukan)──► Menunggu Verifikasi ──(Finance Manager setujui)──► Diterbitkan ──► (dibayar bertahap) ──► Lunas
  ▲                                   │                                               │
  └──(Finance Manager kembalikan)─────┘                                               └──(Finance Manager batalkan)──► Dibatalkan
```

| Status | Artinya | Bisa diubah? |
|---|---|---|
| **Draft** | Belum bernomor, berwatermark DRAFT | Ya, oleh pembuatnya |
| **Menunggu Verifikasi** | Diajukan, menunggu Finance Manager | Tidak (terkunci); dapat ditarik kembali |
| **Diterbitkan** | Bernomor resmi, bertanda tangan & cap | Tidak (dibekukan) |
| **Dibatalkan** | Dibatalkan beserta alasan; nomor tidak dipakai ulang | Tidak |

Status **pembayaran** terpisah dari status dokumen: *Belum Dibayar → Dibayar Sebagian → Lunas*, dan *Jatuh Tempo* bila melewati tanggal jatuh tempo dengan sisa tagihan.

## 5.2 Daftar invoice

{{fig:inv-list}}

{{fig:inv-list-filtered}}

{{fig:inv-row-menu}}

Menu aksi (tombol titik tiga) selalu tampil utuh di atas tabel, tidak terpotong meski daftarnya hanya satu baris; bila ruang di bawah tombol kurang, menu otomatis terbuka ke atas.

## 5.3 Membuat invoice (Pelaksana)

Klik **Buat invoice**. Formulir terdiri dari tiga bagian.

### a. Informasi utama

{{fig:inv-new-top}}

### b. Rincian transaksi

{{fig:inv-new-lines}}

### c. Ringkasan biaya

{{fig:inv-new-summary}}

### Validasi

Isian wajib yang kosong ditandai merah dengan pesan. Perbaiki lalu simpan lagi.

{{fig:inv-new-error}}

### Tiga cara menyimpan

| Tombol | Hasil |
|---|---|
| **Simpan sebagai draft** | Draft tersimpan, dapat dilanjutkan nanti |
| **Simpan & lihat PDF draft** | Draft tersimpan, lalu pratinjau PDF berwatermark dibuka |
| **Simpan & ajukan verifikasi** | Draft tersimpan dan langsung dikirim ke Finance Manager |

## 5.4 Draft, pratinjau PDF, dan pengajuan

{{fig:inv-draft}}

{{fig:inv-pdf-draft}}

### Mengajukan untuk verifikasi

Setelah diajukan, isi invoice **terkunci**. Finance Manager menerima pemberitahuan di lonceng.

{{fig:inv-submit-dialog}}

{{fig:inv-submitted}}

### Menarik kembali pengajuan

Dipakai bila Anda menyadari kesalahan **sebelum** Finance Manager memeriksa. Invoice kembali menjadi draft yang bisa diedit.

{{fig:inv-withdraw-dialog}}

## 5.5 Verifikasi dan penerbitan (Finance Manager)

Buka invoice dari lonceng atau filter *Menunggu verifikasi*. Periksa pelanggan, rincian, nominal, dan PDF.

{{fig:inv-review}}

### Opsi 1 — Kembalikan ke Pelaksana

Tulis catatan perbaikan yang **spesifik**; catatan terlihat oleh Pelaksana.

{{fig:inv-return-dialog}}

### Pelaksana memperbaiki

{{fig:inv-returned}}

{{fig:inv-edit}}

### Opsi 2 — Setujui & terbitkan

Nomor dialokasikan (urut, tidak dipakai ulang), tanda tangan dan cap muncul, isi dibekukan. Bila ada DP yang diisi, DP dicatat sebagai pembayaran pertama.

{{fig:inv-approve-dialog}}

## 5.6 Invoice terbit

{{fig:inv-issued}}

{{fig:inv-pdf-issued}}

### Cara membaca ringkasan biaya di PDF

Ringkasan di kanan bawah PDF terdiri dari **dua bagian yang terpisah**:

1. **Nilai invoice saat diterbitkan** (Down Payment awal, Tax, Transport, Administrasi, **Nett Total**). Bagian ini adalah salinan beku dan **tidak pernah berubah**, sehingga menjadi riwayat dokumen.
2. **Posisi pembayaran per tanggal cetak** (muncul begitu ada pembayaran, termasuk DP): *Pembayaran diterima*, *Pembalikan pembayaran* (bila ada), *PPh dipotong pelanggan* (bila ada), dan **Sisa Tagihan**. Bagian ini **dihitung ulang dari catatan pembayaran setiap kali PDF dibuka**, sehingga selalu sama dengan kolom Sisa di aplikasi.

Karena itu PDF yang diunduh hari ini dapat menunjukkan sisa yang lebih kecil daripada PDF yang dikirim ke pelanggan bulan lalu: itu normal. Bila ingin menagih, pastikan memakai PDF yang diunduh pada hari penagihan.

## 5.7 Membatalkan invoice terbit (Finance Manager)

{{fig:inv-menu-detail}}

Alasan wajib. **Bila sudah ada pembayaran, balikkan pembayaran lebih dulu** (Bab 6). Invoice tetap tersimpan dengan status Dibatalkan.

{{fig:inv-cancel-dialog}}

{{fig:inv-cancelled}}

## 5.8 Menduplikasi invoice

Berguna untuk pelanggan berulang. Rincian disalin, tetapi **tanpa nomor, tanpa DP, dan tanpa pembayaran**. Sesuaikan tanggal dan jumlah, lalu simpan atau ajukan.

{{fig:inv-duplicated}}

## 5.9 Menghapus draft

Hanya draft (belum bernomor) yang dapat dihapus; penghapusan tercatat di audit log. Invoice yang sudah bernomor tidak dihapus, tetapi dibatalkan.

{{fig:inv-delete-dialog}}

## Tips & Kesalahan Umum

- **Periksa tanggal dan jatuh tempo** sebelum mengajukan; invoice terbit tidak dapat diubah.
- Gunakan kolom deskripsi baris untuk detail (nama peserta, periode); “Remark” program mengikuti produk.
- Bila salah setelah terbit: batalkan (Finance Manager) lalu duplikasi menjadi draft baru.
- Pelaksana hanya dapat mengedit/mengajukan/menghapus draft **miliknya sendiri**.
- DP tidak mengurangi nilai invoice; ia dicatat sebagai pembayaran pertama.
