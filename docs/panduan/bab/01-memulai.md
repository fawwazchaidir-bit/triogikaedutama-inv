# Bab 1 — Memulai: Masuk, Keamanan, dan Mengenal Tampilan

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ (2FA **opsional**, tetapi dianjurkan)
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ (**wajib** mengaktifkan 2FA)
<!--/role-->
<!--role:ADMIN-->
> **Peran:** Administrator ✔ (**wajib** mengaktifkan 2FA; jaga minimal **dua** Administrator)
<!--/role-->

## 1.1 Masuk ke aplikasi

1. Buka alamat aplikasi di Chrome, Edge, atau Safari.
<!--role:STAFF,FINANCE-->
2. Isi **Email** dan **Password** yang diberikan Administrator, lalu klik **Masuk**.
<!--/role-->
<!--role:ADMIN-->
2. Isi **Email** dan **Password** Anda, lalu klik **Masuk**. Akun Administrator pertama dibuat saat instalasi; Administrator tambahan dibuat dari Pengaturan → Pengguna (Bab {{ref:16}}) atau, untuk pemulihan akses, lewat baris perintah di server (`npm run user:create`).
<!--/role-->
3. Bila salah 5 kali berturut-turut, akun dikunci sementara 15 menit. Tunggu atau minta bantuan Administrator.

{{fig:login}}

## 1.2 Mengganti password pertama kali

Akun baru memakai **password sementara**. Aplikasi memaksa Anda menggantinya sebelum dapat dipakai.

**Aturan password baru:** minimal 12 karakter, bukan password umum, dan tidak memuat nama atau email Anda. Setelah disimpan, sesi Anda di perangkat lain otomatis berakhir.

{{fig:pw-forced}}

Anda dapat mengganti password kapan saja lewat menu pengguna (pojok kanan atas).

## 1.3 Mengenal kerangka aplikasi

Semua halaman memiliki kerangka yang sama. **Menu yang tampil mengikuti peran Anda**; menu yang tidak ada berarti bukan wewenang peran Anda.

{{fig:shell}}

### Lonceng notifikasi

<!--role:STAFF-->
Berisi antrean pekerjaan sesuai peran, misalnya *invoice dikembalikan* untuk diperbaiki dan *invoice jatuh tempo*.
<!--/role-->
<!--role:FINANCE,ADMIN-->
Berisi antrean pekerjaan sesuai peran, misalnya *invoice menunggu verifikasi*, pengeluaran *menunggu persetujuan*, *pembalikan perlu klasifikasi*, *pengecualian integrasi menunggu penanganan* (pembayaran peserta dari website yang ditolak aturan pembukuan — Bab {{ref:23}}), serta *invoice jatuh tempo*.
<!--/role--> Klik butirnya untuk langsung membuka daftar yang sudah terfilter. **Titik merah** artinya ada yang perlu ditindak.

{{fig:shell-bell}}

### Menu pengguna

{{fig:shell-usermenu}}

### Pencarian global

Ketik minimal 2 karakter lalu tekan Enter. Hasil dikelompokkan per jenis dan hanya memuat data yang boleh Anda lihat.

{{fig:search}}

### Tema terang/gelap

{{fig:theme-dark}}

### Di ponsel

Aplikasi menyesuaikan layar kecil. Menu utama dibuka dari tombol tiga garis.

{{fig:mobile-list}}

{{fig:mobile-menu}}

## 1.4 Autentikasi dua langkah (2FA)

2FA menambah lapisan keamanan: selain password, Anda memasukkan kode 6 digit dari aplikasi autentikator di ponsel (Google Authenticator, Microsoft Authenticator, Aegis, dsb.). <!--role:STAFF-->
Peran Staf Administrasi Keuangan **boleh** mengaktifkannya secara sukarela (Finance Manager dan Administrator **wajib**).
<!--/role-->
<!--role:FINANCE,ADMIN-->
Peran Anda **wajib** mengaktifkannya; Anda diarahkan ke halaman ini saat pertama masuk. (Staf Administrasi Keuangan boleh mengaktifkan secara sukarela.)
<!--/role-->

### Mengaktifkan 2FA

1. Menu pengguna → **Keamanan (2FA)**, klik **Mulai mengaktifkan**.
2. Masukkan password Anda.
3. Pindai kode QR dengan aplikasi autentikator (atau ketik kunci manual), lalu masukkan 6 digit yang tampil.
4. Simpan **10 kode pemulihan**. Kode hanya ditampilkan **sekali**.

{{fig:sec-idle}}

{{fig:sec-password}}

{{fig:sec-qr}}

{{fig:sec-recovery}}

{{fig:sec-active}}

### Masuk dengan 2FA

Setelah password benar, masukkan kode 6 digit dari autentikator **atau** salah satu kode pemulihan (format `XXXXX-XXXXX`; tiap kode hanya sekali pakai).

{{fig:login-2fa}}

### Kode pemulihan habis atau menonaktifkan 2FA

Tindakan sensitif meminta password **dan** satu kode. Buat ulang kode pemulihan bila hampir habis (kode lama hangus). Peran yang diwajibkan tidak dapat mematikan 2FA.

{{fig:sec-regen}}

<!--role:STAFF,FINANCE-->
> **Ponsel hilang?** Masuk dengan kode pemulihan, lalu daftarkan ponsel baru. Bila kode pun hilang, hubungi Administrator untuk mereset 2FA Anda.
<!--/role-->
<!--role:ADMIN-->
> **Ponsel hilang?** Masuk dengan kode pemulihan, lalu daftarkan ponsel baru. Bila kode pun hilang, **Administrator lain** mereset 2FA Anda (Pengaturan → Pengguna → Reset 2FA; Bab {{ref:16}}). Bila Anda **satu-satunya** Administrator, pemulihan hanya lewat akses server/database — karena itu jaga minimal dua Administrator dan simpan kode pemulihan di brankas.
<!--/role-->

## 1.5 Notifikasi desktop (pop-up di layar komputer)

Selain lonceng di dalam aplikasi, FMS dapat memunculkan **pop-up di layar komputer** saat ada pekerjaan yang menunggu Anda — **meskipun FMS tidak sedang dibuka** (peramban cukup masih berjalan). Fitur ini **opsional** dan harus Anda aktifkan sendiri di tiap komputer yang Anda pakai.

**Cara mengaktifkan**

1. Klik **menu pengguna** (nama perusahaan di pojok kanan atas) → **Notifikasi desktop**.
2. Klik **Aktifkan notifikasi desktop**. Peramban akan meminta izin satu kali — pilih **Izinkan**.
3. Klik **Kirim notifikasi uji**. Dalam beberapa detik pop-up "Notifikasi uji" muncul di pojok layar. Bila muncul, pengaturan sudah benar.
4. Di bagian **Jenis notifikasi**, matikan jenis yang tidak Anda perlukan. Di bagian **Perangkat terdaftar**, hapus komputer yang tidak lagi dipakai.

Sebelum diaktifkan, kartu **Perangkat ini** tampak seperti berikut (tombol uji baru dapat dipakai setelah perangkat terdaftar):

{{fig:notif-belum}}

Yang perlu diketahui:

- Isi pop-up **sengaja singkat**: nama pelanggan atau nama pengaju, **tanpa nominal dan tanpa alasan**. Klik pop-up untuk membuka halaman terkait (Anda akan diminta masuk bila sesi sudah berakhir).
- Notifikasi aktif **per peramban per komputer**. Bila memakai komputer bersama, **matikan** notifikasi sebelum pergi atau pakai tombol **Keluar** dan jangan mengaktifkannya di komputer yang dipakai orang lain.
- Bila Anda menekan **Blokir** pada permintaan izin, buka ikon gembok di kolom alamat → **Pengaturan situs** → **Notifikasi** → **Izinkan**, lalu muat ulang halaman.
- Pengaturan "Jangan ganggu"/mode Fokus pada Windows atau macOS dapat menyembunyikan pop-up. Lonceng di dalam aplikasi tetap menjadi daftar pekerjaan yang pasti — pop-up hanya pengingat.
<!--role:STAFF,FINANCE-->
- Bila halaman menyatakan **"belum diaktifkan di server"**, minta Administrator mengaktifkannya.
<!--/role-->
<!--role:ADMIN-->
- Bila halaman menyatakan **"belum diaktifkan di server"**, aktifkan dulu kunci VAPID di server (Bab {{ref:22.5}}).
<!--/role-->

<!--role:STAFF-->
**Yang akan Anda terima:** *Invoice dikembalikan* (beserta nama yang mengembalikan; alasan dibaca di aplikasi), *Invoice diterbitkan*, serta *Pengajuan disetujui/ditolak* untuk pengeluaran atau penerimaan yang Anda catat. Anda juga dapat memilih ringkasan *invoice jatuh tempo* harian.

{{fig:notif-staf}}
<!--/role-->
<!--role:FINANCE-->
**Yang akan Anda terima:** *Invoice menunggu verifikasi* (ada pengajuan staf yang perlu diperiksa dan diterbitkan), *Pengeluaran/penerimaan menunggu persetujuan*, *Pengecualian integrasi baru* (pembayaran peserta dari website yang ditolak aturan pembukuan dan perlu Anda tangani — Bab {{ref:23}}), serta ringkasan *invoice jatuh tempo* harian pada hari kerja. Anda tidak menerima notifikasi atas pengajuan yang Anda buat sendiri. Jenis lain yang tampil di halaman (mis. *Pengajuan Anda diputuskan*) hanya berbunyi bila relevan dengan pekerjaan Anda; matikan bila tidak diperlukan.

{{fig:notif-fm}}
<!--/role-->
<!--role:ADMIN-->
**Yang akan Anda terima:** semua jenis di atas bagi Finance Manager (antrean persetujuan, *Pengecualian integrasi baru*, dan ringkasan jatuh tempo), ditambah **Akun terkunci sementara** — peringatan keamanan saat seorang pengguna terkunci karena salah masuk berulang (periksa Audit Log bila Anda tidak mengenal sumbernya). Anda juga dapat memilih notifikasi hasil keputusan atas pekerjaan Anda sendiri.

{{fig:notif-admin}}
<!--/role-->

## Tips & Kesalahan Umum

- Jangan menyimpan kode pemulihan di ponsel yang sama dengan autentikator; pakai brankas/pengelola password.
- Selalu **Keluar** bila memakai komputer bersama.
- Jam ponsel harus akurat; kode 6 digit bergantung pada waktu.
