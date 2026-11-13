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

## Mengubah atau menonaktifkan produk

Klik **Edit** pada baris produk. Anda dapat mengubah harga, deskripsi, pajak, dan status aktif. **Perubahan harga tidak mengubah invoice yang sudah dibuat**: invoice menyimpan salinan (snapshot) barisnya sendiri. Produk yang tidak dipakai lagi sebaiknya dinonaktifkan (muncul di filter *Diarsipkan*), bukan dihapus.

<!--role:FINANCE-->
## Tampilan Finance Manager

{{fig:prod-list-fm}}
<!--/role-->

## Tips & Kesalahan Umum

- Cari dulu sebelum menambah; hindari produk ganda dengan nama mirip. Kode yang sudah dipakai ditolak (“Kode produk sudah dipakai”).
- Periksa harga dan template deskripsi dengan cermat: keduanya menjadi isi bawaan pada setiap invoice baru.
- Lembaga ini non-PKP, sehingga pajak bawaan umumnya *Tanpa pajak*.
- Harga di baris invoice boleh disesuaikan oleh yang berwenang, tanpa mengubah katalog.
