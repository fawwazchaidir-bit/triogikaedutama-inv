<!--roles:STAFF,FINANCE-->
# Bab 5 — Invoice

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ buat, ubah draft, ajukan, tarik kembali, duplikasi, hapus draft, lihat PDF · Menerbitkan, mengembalikan, dan membatalkan: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ semua fitur Staf + **verifikasi & terbitkan**, **kembalikan**, **batalkan** invoice terbit
<!--/role-->

## 5.1 Alur hidup sebuah invoice

```
Draft ──(Staf Administrasi Keuangan ajukan)──► Menunggu Verifikasi ──(Finance Manager setujui)──► Diterbitkan ──► (dibayar bertahap) ──► Lunas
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

## 5.3 Membuat invoice

Klik **Buat invoice**. Formulir terdiri dari tiga bagian.

### a. Informasi utama

{{fig:inv-new-top}}

### b. Rincian transaksi

{{fig:inv-new-lines}}

### c. Ringkasan biaya

{{fig:inv-new-summary}}

### d. Down Payment (DP) yang sudah diterima

Kolom **Down Payment (DP) diterima** hanya untuk uang yang **sudah benar-benar masuk**. Begitu diisi, muncul kartu rincian penerimaan:

- **Tanggal uang diterima** — boleh lebih awal dari tanggal invoice, tetapi tidak boleh mendahului saldo awal rekening dan tidak boleh di periode yang sudah ditutup.
- **Diterima di** — rekening yang **benar-benar menerima uang** (sesuai bukti), bukan sekadar rekening yang tercetak di invoice. Kolom ini kosong sampai Anda memilih; tombol **Pakai saran** hanya membantu mengisi bank/kas bawaan.
- **Metode** dan **bukti penerimaan** (bukti transfer atau kuitansi; PNG, JPEG, atau PDF) — keduanya wajib. **Referensi transfer** dan **PPh dipotong** (bila ada) opsional.

Tanggal, rekening, metode, dan **bukti penerimaan wajib jelas sebelum invoice dapat diajukan**; draft boleh disimpan dulu tanpa bukti. Finance Manager memeriksa rincian itu dengan bukti pada kotak persetujuan. Invoice **tanpa DP** tetap terbit seperti biasa.

{{fig:inv-new-dp}}

DP yang baru *diminta* (belum diterima) **tidak** diisi di kolom DP; tulis syaratnya di **Catatan pembayaran (dicetak)**, misalnya “DP Rp500.000; pelunasan sebelum pelaksanaan.” Catatan ini opsional, tercetak di PDF, dibekukan saat terbit, dan tidak mengubah status pembayaran.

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

<!--role:STAFF-->
### Mengajukan untuk verifikasi

Setelah diajukan, isi invoice **terkunci**. Finance Manager menerima pemberitahuan di lonceng.

{{fig:inv-submit-dialog}}

{{fig:inv-submitted}}

### Menarik kembali pengajuan

Dipakai bila Anda menyadari kesalahan **sebelum** Finance Manager memeriksa. Invoice kembali menjadi draft yang bisa diedit.

{{fig:inv-withdraw-dialog}}
<!--/role-->
<!--role:FINANCE-->
### Pengajuan dari Staf Administrasi Keuangan

Staf mengajukan draft untuk diverifikasi; sejak itu isi invoice **terkunci** dan Anda menerima pemberitahuan di lonceng (*invoice menunggu verifikasi*). Staf dapat **menarik kembali** pengajuannya selama Anda belum memeriksa; invoice lalu kembali menjadi draft yang bisa diedit. Pemeriksaan dan penerbitan dijelaskan pada bagian berikut.
<!--/role-->

<!--role:FINANCE-->
## 5.5 Verifikasi dan penerbitan (Finance Manager)

Buka invoice dari lonceng atau filter *Menunggu verifikasi*. Periksa pelanggan, rincian, nominal, dan PDF.

{{fig:inv-review}}

### Opsi 1 — Kembalikan ke Staf Administrasi Keuangan

Tulis catatan perbaikan yang **spesifik**; catatan terlihat oleh Staf Administrasi Keuangan.

{{fig:inv-return-dialog}}

### Staf Administrasi Keuangan memperbaiki

{{fig:inv-returned}}

{{fig:inv-edit}}

### Opsi 2 — Setujui & terbitkan

Nomor dialokasikan (urut, tidak dipakai ulang), tanda tangan dan cap muncul, isi dibekukan. Bila ada DP yang diisi, DP dicatat sebagai pembayaran pertama — dengan **tanggal dan rekening dari rincian DP** (bukan tanggal invoice) — dalam langkah yang **sama** dengan penerbitan: bila DP gagal dibukukan, invoice tidak terbit. Bila DP mirip penerimaan lain (rekening & nominal sama dalam ±7 hari), muncul peringatan; lanjutkan hanya dengan konfirmasi dan alasan.

{{fig:inv-approve-dialog}}

<!--/role-->
<!--role:STAFF-->
## 5.5 Invoice dikembalikan oleh Finance Manager

Bila Finance Manager menemukan yang perlu diperbaiki, invoice **dikembalikan** kepada Anda beserta catatan yang spesifik (tampil di halaman invoice dan lonceng). Perbaiki, lalu ajukan ulang.

{{fig:inv-returned}}

{{fig:inv-edit}}

Setelah Finance Manager menyetujui, nomor dialokasikan (urut, tidak dipakai ulang), tanda tangan dan cap muncul, dan isi dibekukan. Bila Anda mengisi DP, DP dicatat sebagai pembayaran pertama pada langkah penerbitan yang sama; bila DP mirip penerimaan lain, Finance Manager akan diminta mengonfirmasi dan memberi alasan.

<!--/role-->
## 5.6 Invoice terbit

{{fig:inv-issued}}

{{fig:inv-pdf-issued}}

### Cara membaca ringkasan biaya di PDF

Ringkasan di kanan bawah PDF terdiri dari **dua bagian yang terpisah**:

1. **Nilai invoice saat diterbitkan** (Down Payment awal, Tax, Transport, Administrasi, **Nett Total**). Bagian ini adalah salinan beku dan **tidak pernah berubah**, sehingga menjadi riwayat dokumen.
2. **Status Pembayaran per tanggal cetak** (muncul begitu ada pembayaran, termasuk DP): *Pembayaran diterima*, *Pembalikan pembayaran* (bila ada), *PPh dipotong pelanggan* (bila ada), dan **Sisa Tagihan**. Bagian ini **dihitung ulang dari catatan pembayaran setiap kali PDF dibuka**, sehingga selalu sama dengan kolom Sisa di aplikasi.

Karena itu PDF yang diunduh hari ini dapat menunjukkan sisa yang lebih kecil daripada PDF yang dikirim ke pelanggan bulan lalu: itu normal. Bila ingin menagih, pastikan memakai PDF yang diunduh pada hari penagihan.

<!--role:FINANCE-->
## 5.7 Membatalkan invoice terbit (Finance Manager)

{{fig:inv-menu-detail}}

Alasan wajib. **Bila sudah ada pembayaran, balikkan pembayaran lebih dulu** (Bab {{ref:6}}). Invoice tetap tersimpan dengan status Dibatalkan.

{{fig:inv-cancel-dialog}}

{{fig:inv-cancelled}}
<!--/role-->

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
- Staf Administrasi Keuangan hanya dapat mengedit/mengajukan/menghapus draft **miliknya sendiri**.
- DP tidak mengurangi nilai invoice; ia dicatat sebagai pembayaran pertama. Isi rincian DP (tanggal & rekening) dengan benar; DP yang baru diminta cukup ditulis di Catatan pembayaran.
