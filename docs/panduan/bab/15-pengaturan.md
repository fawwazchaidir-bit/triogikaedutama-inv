# Bab 15 — Pengaturan dan Audit Log (tampilan untuk Pelaksana & Finance Manager)

> **Peran:** Pelaksana ✔ lihat · Finance Manager ✔ lihat · Mengubah: **Administrator**

Pelaksana dan Finance Manager dapat **melihat** beberapa tab pengaturan untuk memeriksa data yang tercetak atau dipakai sistem, tetapi tidak dapat mengubahnya.

## 15.1 Perusahaan & dokumen

Identitas lembaga yang tampil pada PDF invoice.

{{fig:set-company}}

### Aturan gambar logo, cap/stempel, dan tanda tangan (Administrator)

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

## 15.2 Rekening bank

Rekening tujuan yang dapat dipilih pada invoice.

{{fig:set-banks}}

## 15.3 Penomoran invoice

Format dan urutan nomor berikutnya.

{{fig:set-numbering}}

## 15.4 Keuangan

Akun kas/bank, saldo awal, dan bagan akun. Bila akun kas belum ada, menu Kas & Bank memintanya dibuat Administrator.

{{fig:set-finance}}

## 15.5 Tampilan Administrator (sebagai gambaran)

Tab Pajak, Pengguna, dan Integrasi hanya ada bagi Administrator.

{{fig:set-finance-admin}}

{{fig:audit-admin}}

## Kapan menghubungi Administrator?

| Kebutuhan | Hubungi |
|---|---|
| Lupa password / akun terkunci / reset 2FA | Administrator |
| Tambah rekening bank atau akun kas, ubah saldo awal | Administrator |
| Ubah format nomor invoice | Administrator |
| Profil pajak (PKP, rezim, tarif) | Administrator |
| “Foto berubah!” atau “KAS TIDAK COCOK” | Administrator (segera) |
