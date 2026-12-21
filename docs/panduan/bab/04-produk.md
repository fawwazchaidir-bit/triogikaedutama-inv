<!--roles:STAFF,FINANCE-->
# Bab 4 — Produk & Layanan

> **Peran:** Staf Administrasi Keuangan ✔ · Finance Manager ✔ · Administrator ✔ (lihat, tambah, ubah)

Katalog yang dipilih saat membuat invoice. Memilih produk mengisi **satuan, harga, deskripsi, dan pajak bawaan** secara otomatis.

{{fig:prod-list}}

## Menambah produk atau layanan

1. Klik **Tambah produk**.
2. Isi **Kode produk** (unik; otomatis huruf besar), **Nama produk / layanan**, **Satuan**, dan **Harga default**. Kategori, bidang pelatihan, dan nama skema bersifat opsional tetapi membuat deskripsi invoice lebih lengkap.
3. Pilih **Pengaturan pajak** bila perlu (lembaga non-PKP umumnya tanpa pajak).
4. Tulis **Template deskripsi invoice**. Placeholder yang tersedia: `{name}` `{code}` `{category}` `{field}` `{scheme}` `{unit}`. Placeholder lain ditolak sistem.
5. Klik **Simpan**.

{{fig:prod-new}}

{{fig:prod-saved}}

Produk langsung tersedia di pilihan baris saat membuat invoice. Penambahan dan perubahan produk **tercatat di audit log** atas nama pembuatnya.

> **Awalan kode `WEB-` dicadangkan.** Kode berawalan `WEB-` (mis. `WEB-17`) hanya dibuat otomatis oleh integrasi website — satu produk per program yang dijual online. Anda **tidak dapat** menambah produk berawalan itu atau mengganti kode produk lain menjadi berawalan itu; sistem menolaknya dengan pesan "Awalan kode WEB- dicadangkan …". Pilih awalan lain untuk produk buatan sendiri.

## Mengubah atau menonaktifkan produk

Klik **Edit** pada baris produk. Anda dapat mengubah harga, deskripsi, pajak, dan status aktif.

**Produk dari web utama** (kode `WEB-<angka>`, bertanda **Dari web utama**) dibuat otomatis oleh integrasi website. Kodenya **terkunci** dan tidak dapat diganti — kode itulah yang mengaitkan program website dengan produk ini. Atribut lain tetap dapat diubah sesuai wewenang Anda. Nama dan harga produk web juga ikut diperbarui otomatis bila website mengubahnya.

<!--role:FINANCE,ADMIN-->
Bagi Administrator dan Finance Manager, atribut yang terpenting pada produk web adalah **Pengakuan pendapatan** — mis. menandai program belajar mandiri sebagai "diakui saat terbit" (langkahnya di Bab {{ref:29.4}}). Kode produk tetap terkunci saat Anda melakukannya.
<!--/role-->

**Perubahan harga tidak mengubah invoice yang sudah dibuat**: invoice menyimpan salinan (snapshot) barisnya sendiri. Produk yang tidak dipakai lagi sebaiknya dinonaktifkan (muncul di filter *Diarsipkan*), bukan dihapus.

<!--role:FINANCE-->
## Tampilan Finance Manager

{{fig:prod-list-fm}}
<!--/role-->

## Tips & Kesalahan Umum

- Cari dulu sebelum menambah; hindari produk ganda dengan nama mirip. Kode yang sudah dipakai ditolak (“Kode produk sudah dipakai”).
- Periksa harga dan template deskripsi dengan cermat: keduanya menjadi isi bawaan pada setiap invoice baru.
- Lembaga ini non-PKP, sehingga pajak bawaan umumnya *Tanpa pajak*.
- Harga di baris invoice boleh disesuaikan oleh yang berwenang, tanpa mengubah katalog.
