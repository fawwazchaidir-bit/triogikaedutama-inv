<!--roles:ADMIN-->
# Bab 17 — Perusahaan, Rekening Bank, dan Penomoran Invoice

> **Peran:** hanya **Administrator** mengubah. Staf Administrasi Keuangan dan Finance Manager dapat melihat.

Tiga tab pertama di **Pengaturan** menentukan tampilan dokumen yang diterima pelanggan. Perubahan berlaku untuk **invoice baru**; invoice yang sudah terbit tetap memakai identitas, rekening, dan nomor saat diterbitkan (dibekukan).

## 17.1 Perusahaan & dokumen

Tab **Perusahaan & dokumen** terdiri dari lima kartu:

| Kartu | Isi |
|---|---|
| **Identitas lembaga** | Nama lembaga, tagline, alamat (Enter memecah baris di invoice), telepon, email, NPWP, website |
| **Penandatangan** | Nama dan jabatan penandatangan, serta teks penutup |
| **Logo, cap & tanda tangan** | Berkas gambar (PNG/JPEG, maks. 3 MB). Berkas lama tetap tersimpan sehingga invoice terdahulu tidak berubah |
| **Ketentuan pembayaran default** | Metode pembayaran default, jangka waktu default (hari), hitungan hari (kalender/kerja), catatan pembayaran di bawah rekening, footer dokumen |
| **Tampilan dokumen** | Format Rupiah, sumber terbilang (Inword): total invoice atau sisa tagihan setelah DP |

{{fig:adm-company}}

Klik **Simpan pengaturan** di bawah halaman. Setiap perubahan tercatat di Audit Log (Bab {{ref:21}}).

### Aturan gambar logo, cap/stempel, dan tanda tangan

Cap dan tanda tangan hanya tercetak pada invoice yang **sudah diterbitkan**. Agar posisinya selalu rapi dan tidak saling menutupi, sistem menerapkan aturan ukuran berikut saat berkas diunggah:

| | Cap / stempel | Tanda tangan |
|---|---|---|
| **Ukuran ideal** | PNG transparan **400 × 400 px** | PNG transparan **600 × 240 px** |
| **Format diterima** | PNG atau JPG | PNG atau JPG |
| **Ukuran minimum** | 200 px (sisi terpanjang dan terpendek) | 250 px (sisi terpanjang), 100 px (sisi terpendek) |
| **Ukuran maksimum** | 4.000 px per sisi | 4.000 px per sisi |
| **Bentuk (lebar : tinggi)** | kira-kira persegi (0,8 : 1 s.d. 1,25 : 1) | memanjang (1,5 : 1 s.d. 4 : 1) |
| **Berat berkas** | maks. 3 MB (bawaan) | maks. 3 MB (bawaan) |

Yang dilakukan sistem secara otomatis terhadap cap dan tanda tangan:

1. **Latar putih dihapus** (menjadi transparan) sehingga tanda tangan tidak menutupi cap atau teks di bawahnya.
2. **Tepi kosong dipangkas**, lalu gambar diletakkan di tengah kanvas baku (400 × 400 atau 600 × 240 px).
3. Hasilnya disimpan sebagai PNG transparan. Berkas yang lebih lama (diunggah sebelum aturan ini) tetap diperbaiki otomatis saat PDF dibuat.

Penempatan di PDF: cap berada di kiri-tengah blok penutup, tanda tangan di atasnya dan menimpa sebagian kecil sisi kanan cap (seperti pada dokumen bercap), sedangkan **nama penandatangan selalu di bawah keduanya dan tidak tertutup**.

**Tips:** tanda tangan paling baik dibuat dengan tinta gelap di kertas putih polos, difoto/dipindai dari atas dengan cahaya merata. Pesan penolakan akan menyebutkan ukuran berkas Anda dan batas yang berlaku; pangkas tepi gambar atau ubah ukurannya lalu unggah ulang.


## 17.2 Rekening bank

Daftar rekening yang dicetak pada blok **Transfer Via** di invoice. Tambah rekening dengan **Label bank**, **Nomor rekening**, dan **Nama pemilik rekening**. Rekening yang **dinonaktifkan** tidak muncul di invoice baru; invoice lama tetap memakai rekening saat diterbitkan.

{{fig:adm-banks}}

> Daftar ini hanya untuk **tampilan di invoice**. Akun tempat uang benar-benar masuk (kas/bank di pembukuan, lengkap dengan saldo awal) diatur di tab **Keuangan** (Bab {{ref:18}}).

## 17.3 Penomoran invoice

Nomor invoice dialokasikan **saat diterbitkan**, berurutan, dan tidak pernah dipakai ulang (invoice batal tetap memakai nomornya).

{{fig:adm-numbering}}

- **Format** memakai token `{PREFIX}` `{YYYY}` `{YY}` `{MM}` `{SEQ:n}`. Contoh: `{SEQ:5}` → `00434`; `INV/TE/{YYYY}/{SEQ:4}` → `INV/TE/2026/0001`.
- **Awalan**, **Reset urutan** (tidak pernah / setiap tahun / setiap bulan; mengikuti tanggal invoice), dan **Nomor awal untuk periode baru**.
- **Aktivasi penomoran** adalah langkah **wajib sebelum invoice pertama diterbitkan**: isi **Nomor invoice berikutnya**.
- **Naikkan nomor berikutnya** dipakai, misalnya, setelah menginput invoice lama secara manual. **Nomor tidak boleh mundur**; isi alasan, dan setiap perubahan tercatat di audit log.

## Tips & Kesalahan Umum

- Ubah format **sebelum** invoice pertama diterbitkan; mengubahnya di tengah tahun membuat nomor tidak seragam.
- Periksa PDF contoh (pratinjau draft) setelah mengganti identitas, logo, atau tanda tangan.
- Penandatangan tercetak di setiap invoice terbit: ganti dengan hati-hati dan umumkan kepada Finance Manager.
