<!--roles:ADMIN-->
# Bab 18 — Bagan Akun, Akun Kas/Bank, dan Saldo Awal

> **Peran:** hanya **Administrator** mengubah (tab Pengaturan → Keuangan). Staf Administrasi Keuangan dan Finance Manager hanya melihat.

Semua laporan keuangan bertumpu pada tab ini. Kesalahan di sini merambat ke saldo, laba rugi, dan neraca, jadi kerjakan bersama Finance Manager dan akuntan.

{{fig:set-finance-admin}}

## 18.1 Konsep singkat

- **Basis kas:** pendapatan diakui saat uang diterima, beban saat dibayar.
- **Saldo akun = saldo awal + seluruh mutasi *berlaku* sejak tanggal saldo awal.** Transaksi bertanggal **sebelum** saldo awal sebuah akun tidak dihitung pada akun itu.
- **Bagan akun** (usulan awal berstandar SAK EMKM) memberi kategori pengeluaran dan penerimaan. Tinjau bersama akuntan.

## 18.2 Akun kas & bank

Setiap tempat uang (kas kecil, rekening bank) adalah satu akun. Pada kartu **Akun kas & bank**, klik **Tambah akun** (dialog *Tambah akun kas/bank*):

| Isian | Arti |
|---|---|
| **Nama akun** | mis. "Bank Mandiri IDR" atau "Kas Kecil" |
| **Jenis** | Kas atau Bank |
| **Akun bagan akun (aset)** | Akun aset di bagan akun yang diwakili (mis. 1-1100 Kas, 1-1200 Bank) |
| **Saldo awal** dan **Tanggal saldo awal** | Saldo per **awal hari** pada tanggal itu |
| **Catatan** | Opsional |

{{fig:adm-account-new}}

Aturan penting:

- **Tanggal saldo awal dikunci** setelah ada mutasi pada akun itu. Mengubah **saldo awal** meminta **alasan** (tercatat di audit log).
- **Buku yang sudah ditutup** (Bab Tutup Buku pada panduan Finance Manager) menolak pembuatan atau perubahan saldo awal akun yang tanggalnya berada di periode tertutup.
- Saat mencatat pembayaran, penerimaan, atau refund, pengguna **wajib memilih akun**; akun default menurut metode (Tunai → kas, lainnya → bank) hanya dipakai sebagai **saran**.
- Tanggal transaksi **sebelum** saldo awal akun ditolak, dan yang **tepat pada** tanggal saldo awal meminta konfirmasi bahwa saldo awal belum memuat transaksi hari itu — supaya tidak terhitung dua kali.
- **Nonaktifkan** akun yang tidak dipakai lagi (tidak dihapus). Akun nonaktif tidak dapat menerima transaksi baru.
- **Akun bagan yang sudah dipakai akun penampung payment gateway (Midtrans) tidak dapat dipilih.** Bila Anda memilih akun bagan seperti itu untuk akun kas/bank baru, **Simpan** ditolak dan pesan merah muncul di bawah **Akun bagan akun**: *"Dipakai akun penampung payment gateway "…": saldo akan bercampur (keputusan CEO #108). Buat akun bagan aset lancar BARU lalu pilih akun itu."* Jalan keluarnya: tambahkan akun bagan aset lancar baru (Bab {{ref:18.3}}), lalu pilih akun itu. Akun bagan yang dipakai akun kas biasa tetap boleh.
- **Akun penampung payment gateway (Midtrans): saldo awal dan tanggal saldo awal terkunci (keputusan CEO #145).** Setelah sebuah akun ditetapkan sebagai akun penampung (Bab {{ref:20.2}}), menyimpan perubahan **Saldo awal** atau **Tanggal saldo awal** pada dialog *Edit akun kas/bank* ditolak; pesan merah muncul di bawah isian yang berubah: *"Akun penampung payment gateway: saldo awal tidak dapat diubah (keputusan CEO #145). Kembalikan ke Rp 0; nama, catatan, dan status aktif tetap boleh diubah."* (untuk tanggal: *"Akun penampung payment gateway: tanggal saldo awal tidak dapat diubah (keputusan CEO #145). Kembalikan ke 2027-01-01; …"*). **Nama**, **Catatan**, akun default, dan status aktif tetap boleh diubah: dialog selalu mengirim saldo awal dan tanggalnya, dan nilai yang **sama** dengan yang tersimpan bukan perubahan. Alasannya: saldo Midtrans harus murni berasal dari pembayaran website sejak akun dibuka. Karena itu pastikan saldo awal (0) dan tanggalnya benar **sebelum** akun ditetapkan sebagai akun penampung. Bila saldo awal memang keliru, Administrator mencabut penanda lebih dulu (Pengaturan → Integrasi → *Akun penampung payment gateway* → **Cabut penanda**; ditolak selama kredensial aktif memakai akun itu, dan akun yang sudah berjejak tidak dapat ditetapkan ulang) — putuskan bersama Finance Manager dan akuntan. Aturan ini juga berlaku pada akun penampung yang sudah dinonaktifkan; setelah penanda dicabut akun kembali bebas.

## 18.3 Bagan akun

Kartu **Bagan akun** berisi daftar akun beserta kodenya. Klik **Tambah akun** pada kartu itu (dialog *Tambah akun bagan akun*) untuk menambah kategori baru.

{{fig:adm-coa-new}}

- **Kode** berformat `d-dddd`, mis. `6-1250`. **Digit pertama** menentukan jenis: 1 aset, 2 liabilitas, 3 ekuitas, 4 penghasilan, 5–7 beban.
- **Jenis** dan **Nama** menentukan posisi di laporan laba rugi dan neraca. Pilih kode dalam deret yang sesuai.
- Akun bertanda **sistem** dicadangkan oleh sistem (mis. akun penampung dan akun pajak); jangan dijadikan kategori biasa.
- **Akun penampung payment gateway (Midtrans) wajib punya akun bagan sendiri.** Sebelum membuat akun kas/bank "Midtrans (dalam penyelesaian)", tambahkan akun bagan **aset** baru yang khusus untuk itu (mis. `1-1210`, nama "Midtrans (dalam penyelesaian)", **tanpa** centang "Dapat dipilih pada pencatatan kas manual"). Jangan memakai `1-1100 Kas`, `1-1200 Bank`, atau akun bagan rekening yang sudah ada: laporan neraca menghitung saldo per akun bagan, sehingga saldo Midtrans akan bercampur dengan saldo bank, dan sistem menolak menetapkan akun penampung yang berbagi akun bagan dengan akun kas/bank lain — serta, sesudah akun penampung ditetapkan, menolak akun kas/bank baru yang memilih akun bagan itu (Bab {{ref:20.2}}).

## 18.4 Saldo awal akun non-kas

Saldo awal aset tetap, utang, atau modal dicatat sebagai **jurnal manual jenis *Saldo awal*** bertanggal tepat pada tanggal mulai pembukuan, dengan debit = kredit (dikerjakan Finance Manager; lihat panduan Finance Manager, bab Jurnal). Akun kas/bank **tidak** dijurnal manual — saldo awalnya diisi di tab ini.

## 18.5 Memeriksa setelah menyiapkan

1. Buka **Kas & Bank**: setiap akun menampilkan saldo awal dan saldo kini yang wajar.
2. Buka **Laporan Keuangan → Neraca Saldo**: total debit harus sama dengan total kredit.
3. Pastikan tidak muncul peringatan "KAS TIDAK COCOK" pada Arus Kas.
4. Di server, `npm run db:reconcile` harus bersih (lihat Bab {{ref:22}}).

## Tips & Kesalahan Umum

- Siapkan akun dan saldo awal **sebelum** pengguna mulai mencatat transaksi.
- Salah tanggal saldo awal adalah sumber umum selisih dengan bank: cocokkan dengan **rekening koran pada awal hari** tanggal itu.
- Jangan membuat akun kas baru untuk "memperbaiki" selisih; tanyakan penyebabnya lewat rekonsiliasi bank.
- Jangan mencoba "membetulkan" saldo awal akun Midtrans yang sudah ditetapkan sebagai akun penampung lewat dialog Edit: sistem menolaknya (keputusan CEO #145). Cabut penanda lebih dulu bila memang perlu, setelah berunding dengan Finance Manager dan akuntan; akun yang sudah berjejak tidak dapat ditetapkan ulang, jadi akun baru yang bersih adalah jalan yang lebih aman.
