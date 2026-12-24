<!--roles:STAFF,FINANCE-->
# Bab 15 — Pengaturan (tampilan untuk Staf Administrasi Keuangan & Finance Manager)

> **Peran:** Staf Administrasi Keuangan ✔ lihat · Finance Manager ✔ lihat · Mengubah: **Administrator**

Staf Administrasi Keuangan dan Finance Manager dapat **melihat** beberapa tab pengaturan untuk memeriksa data yang tercetak atau dipakai sistem, tetapi tidak dapat mengubahnya.

## 15.1 Perusahaan & dokumen

Identitas lembaga yang tampil pada PDF invoice.

{{fig:set-company}}

Aturan unggah logo, cap/stempel, dan tanda tangan dikelola Administrator; hasilnya terlihat pada PDF invoice terbit.

## 15.2 Rekening bank

Rekening tujuan yang dapat dipilih pada invoice.

{{fig:set-banks}}

## 15.3 Penomoran invoice

Format dan urutan nomor berikutnya.

{{fig:set-numbering}}

## 15.4 Keuangan

Akun kas/bank, saldo awal, dan bagan akun. Bila akun kas belum ada, menu Kas & Bank memintanya dibuat Administrator. Akun bagan yang sudah dipakai akun penampung payment gateway (Midtrans) tidak dapat dipakai akun kas/bank baru; bila Administrator menyampaikan penolakan itu, itu aturan sistem (saldo Midtrans tidak boleh bercampur), bukan kesalahan data. Hal serupa berlaku pada akun Midtrans itu sendiri: saldo awal dan tanggal saldo awalnya tidak dapat diubah sesudah ditetapkan sebagai akun penampung, dan entri kas serta pembayaran manual padanya dibatasi (keputusan CEO #145; Bab {{ref:8.3}} dan {{ref:6.1}}).

{{fig:set-finance}}

## 15.5 Yang hanya ada bagi Administrator

Tab **Pajak**, **Pengguna**, dan **Integrasi** pada Pengaturan, serta menu **Audit Log**, hanya tersedia bagi Administrator. Bila Anda memerlukan perubahan di sana, hubungi Administrator (lihat tabel di bawah).

## Kapan menghubungi Administrator?

| Kebutuhan | Hubungi |
|---|---|
| Lupa password / akun terkunci / reset 2FA | Administrator |
| Tambah rekening bank atau akun kas, ubah saldo awal | Administrator |
| Ubah format nomor invoice | Administrator |
| Profil pajak (PKP, rezim, tarif) | Administrator |
| “Foto berubah!” atau “KAS TIDAK COCOK” | Administrator (segera) |
