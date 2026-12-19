<!--roles:STAFF,FINANCE-->
# Bab 3 — Pelanggan

> **Peran:** Staf Administrasi Keuangan ✔ · Finance Manager ✔ · Administrator ✔ (lihat, tambah, ubah, arsipkan)

## 3.1 Daftar pelanggan

{{fig:cust-list}}

**Piutang** per pelanggan = nilai invoice terbit dikurangi pembayaran yang tercatat.

## 3.2 Menambah pelanggan

1. Klik **Tambah pelanggan**.
2. Isi **Nama** (wajib) persis seperti yang akan tercetak di invoice. Lengkapi kontak, kota, email, dan NPWP bila ada.
3. Klik **Simpan**.

{{fig:cust-new}}

{{fig:cust-saved}}

### Pencegahan duplikat

Sistem mencegah pelanggan ganda karena salah ketik.

- **Nama dan kota sama persis** → penyimpanan **ditolak** dan pelanggan yang cocok ditampilkan. Pakai yang sudah ada. (Aturan ini berlaku untuk pelanggan yang Anda input; peserta yang dibuat otomatis dari website boleh bernama sama selama emailnya berbeda — lihat 3.6.)

{{fig:cust-dup-exact}}

- **Nama sama, kota berbeda** → diminta **konfirmasi**. Pilih lanjut hanya bila memang entitas berbeda (misalnya cabang lain).

{{fig:cust-dup}}

## 3.3 Detail pelanggan

Klik nama pelanggan untuk melihat data kontak, ringkasan piutang, dan seluruh riwayat invoice.

{{fig:cust-detail}}

## 3.4 Mengubah pelanggan

Perubahan data pelanggan **tidak** mengubah invoice yang sudah terbit (nama pada invoice terbit adalah salinan beku).

{{fig:cust-edit}}

## 3.5 Mengarsipkan pelanggan

Pelanggan yang tidak aktif **diarsipkan**, bukan dihapus: riwayatnya tetap utuh dan pelanggan tidak muncul di pilihan invoice baru. Untuk mengaktifkan kembali, filter **Status → Diarsipkan** lalu aktifkan.

{{fig:cust-archive}}

## 3.6 Pelanggan dari website (peserta program)

Peserta yang mendaftar dan membayar lewat **website pendaftaran** dibuat otomatis sebagai pelanggan oleh integrasi — Anda tidak menginputnya.

- Daftar **Pelanggan** secara bawaan hanya menampilkan pelanggan yang diinput manual. Untuk melihat peserta, ubah filter **Sumber** menjadi **Web utama** (atau **Semua**), lalu klik **Terapkan**. Barisnya bertanda lencana **Web**.
- **Satu email = satu pelanggan.** Dua peserta bernama sama tetapi beralamat email berbeda adalah dua pelanggan. Bila peserta yang sama membayar program lain, invoicenya masuk ke pelanggan yang sama.
- Peserta dari website **tidak muncul** pada pilihan pelanggan saat Anda membuat invoice: invoice mereka terbit otomatis saat pembayaran diterima, bukan dibuat manual.
- Nama pelanggan yang sudah ada **tidak ditimpa** oleh kiriman berikutnya. Pelanggan yang diarsipkan diaktifkan kembali otomatis bila peserta itu membayar lagi.
- Detail pelanggan dan riwayat invoicenya dibuka seperti biasa. Hindari mengubah atau mengarsipkan pelanggan ini kecuali perlu.

## Tips & Kesalahan Umum

- Cari dulu sebelum menambah; hindari duplikat.
- Tulis nama lembaga lengkap dan konsisten (mis. “PT Nusantara Boga”, bukan “Nusantara”).
- Ejaan nama menentukan tampilan di PDF invoice; periksa sebelum menyimpan.
