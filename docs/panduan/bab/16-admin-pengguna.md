<!--roles:ADMIN-->
# Bab 16 — Pengguna, Peran, dan Keamanan Akun

> **Peran:** hanya **Administrator** (menu Pengaturan → Pengguna)

Administrator membuat akun, menetapkan peran, dan menangani akun yang bermasalah. Prinsipnya **least privilege**: berikan peran yang paling kecil yang cukup untuk pekerjaan orang itu.

## 16.1 Tiga peran

| Peran | Cocok untuk | Yang tidak dapat dilakukan |
|---|---|---|
| **Staf Administrasi Keuangan** | Staf yang menginput dan mengajukan | Menyetujui/menerbitkan, membalikkan, finalisasi rekonsiliasi, jurnal manual, setoran pajak, tutup buku; tanpa dashboard |
| **Finance Manager** | Penyetuju dan pemegang otoritas koreksi | Mengelola pengguna, pengaturan, bagan akun/akun kas, integrasi, audit log |
| **Administrator** | Pemilik sistem | — (memiliki seluruh izin) |

Pemisahan tugas dijaga sistem: pencatat tidak dapat menyetujui entrinya sendiri. Karena itu jangan memakai satu akun bersama untuk beberapa orang, dan jangan menjadikan semua orang Administrator. Matriks lengkapnya ada di Lampiran C.

## 16.2 Daftar pengguna

Buka **Pengaturan → Pengguna**. Setiap baris menampilkan nama (lencana *Anda* pada akun sendiri), email, **peran** (pilihan), status **2FA**, **terakhir masuk**, status akun (lencana *Wajib ganti password* bila belum menggantinya), dan tombol aksi.

{{fig:adm-users}}

## 16.3 Menambah pengguna

1. Klik **Tambah pengguna**.
2. Isi **Nama**, **Email** (unik; menjadi nama masuk), dan pilih **Peran**.
3. Isi **Password sementara** (minimal 12 karakter, bukan password umum, tidak memuat nama/email pengguna).
4. Klik **Simpan**, lalu sampaikan password sementara lewat saluran yang aman (bukan grup obrolan terbuka).

{{fig:adm-user-new}}

Pengguna baru **wajib mengganti password** pada login pertamanya. Finance Manager dan Administrator juga diarahkan mengaktifkan 2FA saat pertama masuk.

## 16.4 Mengubah peran

Pilih peran baru pada kolom **Peran** di baris pengguna. Perubahan berlaku segera dan pengguna **perlu masuk ulang**. Anda tidak dapat mengubah peran akun Anda sendiri; minta Administrator lain.

## 16.5 Reset password

Dipakai bila pengguna lupa password atau akunnya terkunci (5 kali salah → terkunci 15 menit). Klik **Reset password**, isi password sementara baru, lalu **Simpan**. Pengguna wajib menggantinya saat masuk, dan sesinya yang lama berakhir.

{{fig:adm-user-reset}}

## 16.6 Reset 2FA

Bila pengguna kehilangan ponsel **dan** kode pemulihan, klik **Reset 2FA** (hanya muncul untuk pengguna yang 2FA-nya aktif, dan tidak untuk akun Anda sendiri). Semua sesinya diakhiri dan ia harus mengaktifkan 2FA lagi. Pastikan identitas pemintanya jelas sebelum mereset; tindakan ini tercatat di audit log.

Bila **Administrator terkunci** dan Anda satu-satunya Administrator, pemulihan hanya mungkin lewat akses server/database. Karena itu **jaga minimal dua Administrator**, dan uji prosedur Reset 2FA sekali sebelum sistem dipakai produksi.

## 16.7 Menonaktifkan dan mengaktifkan kembali

**Nonaktifkan** pengguna yang keluar atau berganti tugas: ia tidak dapat masuk dan sesinya berakhir. Jangan menghapus akun — riwayat transaksi dan audit log tetap utuh atas namanya. Klik **Aktifkan** untuk membuka kembali. Anda tidak dapat menonaktifkan akun Anda sendiri.

## 16.8 Aturan keamanan yang berlaku

- **Password:** minimal 12 karakter, bukan password umum, tidak memuat nama atau email.
- **Penguncian:** 5 kali salah berturut-turut mengunci akun sementara 15 menit. Administrator yang mengaktifkan notifikasi desktop (Bab {{ref:1.5}}) menerima pop-up *Akun terkunci sementara* saat itu terjadi; periksa Audit Log untuk memastikan itu pemilik akun, bukan percobaan tidak sah.
- **2FA:** wajib untuk Finance Manager dan Administrator, sukarela untuk Staf Administrasi Keuangan. Peran yang diwajibkan tidak dapat mematikannya. Pengguna menyimpan 10 kode pemulihan sekali pakai (Bab {{ref:1}}).
- **Audit:** pembuatan akun, perubahan peran, reset password/2FA, dan nonaktivasi tercatat di Audit Log (Bab {{ref:21}}).

## 16.9 Membuat Administrator lewat baris perintah (pemulihan akses)

Untuk Administrator tambahan atau pemulihan akses, jalankan di server (bukan di aplikasi):

```
NEW_USER_PASSWORD='…' npm run user:create -- --email a@b.id --name "Nama" --role ADMIN
```

Password dibaca dari environment (bukan dari argumen) agar tidak tersimpan di riwayat shell. Akun yang dibuat wajib mengganti password saat login pertama dan tercatat di audit log sebagai tindakan `cli`.

## Tips & Kesalahan Umum

- Buat akun atas nama **orang**, bukan jabatan; satu orang satu akun.
- Tinjau daftar pengguna tiap bulan: peran masih sesuai, mantan karyawan sudah nonaktif.
- Jangan membagikan kode pemulihan; hanya pemilik akun yang menyimpannya.
- Ingin memberi seseorang akses baca saja? Tidak ada peran itu; peran terkecil adalah Staf Administrasi Keuangan.
