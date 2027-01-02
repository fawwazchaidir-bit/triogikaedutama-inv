<!--roles:STAFF,FINANCE-->
# Bab 7 — Pengeluaran

<!--role:STAFF-->
> **Peran:** Staf Administrasi Keuangan ✔ ajukan, batalkan pengajuan sendiri · Menyetujui, menolak, dan membalikkan: **Finance Manager**
<!--/role-->
<!--role:FINANCE-->
> **Peran:** Finance Manager ✔ catat (langsung berlaku) + **setujui, tolak, balikkan**
<!--/role-->

## 7.1 Alur

```
Staf Administrasi Keuangan catat ──► Menunggu persetujuan ──► (Finance Manager) Setujui ──► Berlaku ──► (Finance Manager) Balikkan bila salah
                                      └─────► Tolak (alasan wajib) ──► Ditolak
```

Hanya entri berstatus **Berlaku** yang masuk saldo, buku kas, dan laporan.

## 7.2 Daftar pengeluaran

{{fig:exp-list}}

## 7.3 Mencatat pengeluaran

1. Klik **Catat pengeluaran**.
2. Pilih akun pembayar, kategori biaya, isi nominal, penerima, nomor bukti, dan keterangan.
3. Lampirkan bukti. **Wajib** bila nominal di atas Rp 1.000.000.
4. **Simpan**.

**Dibayar dari akun Midtrans?** Akun "Midtrans (dalam penyelesaian)" adalah akun penampung payment gateway: pengeluaran manual dari akun itu hanya boleh berkategori **6-1800 Administrasi & Biaya Bank** (selisih pencairan yang **kurang**, keputusan CEO #109 dan #145). Kategori lain ditolak saat **Simpan**, dengan pesan merah di bawah *Kategori* dan *Dibayar dari*; pilih rekening bank atau kas yang sebenarnya membayar.

<!--role:FINANCE-->
Pengeluaran yang dicatat Finance Manager **langsung berlaku**; pengeluaran yang dicatat Staf Administrasi Keuangan berstatus *Menunggu persetujuan* sampai Anda menyetujuinya (bagian berikut).
<!--/role-->

{{fig:exp-proof-required}}

{{fig:exp-new}}

{{fig:exp-pending}}

### Melihat atau mengunduh bukti

Pada setiap pengeluaran yang berbukti tampil dua tautan:

- **Lihat** membuka bukti di **tab baru** (PDF tampil di penampil PDF peramban, gambar tampil langsung). Cocok untuk memeriksa nota tanpa memenuhi folder unduhan.
- **Unduh** menyimpan berkas bukti ke komputer.

{{fig:exp-proof-view}}

> Untuk melampirkan bukti, klik **Choose file** pada formulir. Bila Anda membatalkan pemilihan berkas (tombol *Cancel* pada jendela pilih berkas), formulir pencatatan **tetap terbuka**.

<!--role:FINANCE-->
## 7.4 Persetujuan (Finance Manager)

{{fig:exp-list-fm}}

### Menyetujui

Periksa nominal, kategori, dan bukti (klik **Lihat** untuk membukanya di tab baru). Pencatat tidak dapat menyetujui pengeluarannya sendiri.

{{fig:exp-approve-dialog}}

### Menolak

{{fig:exp-reject-dialog}}
<!--/role-->

## 7.4b Perlindungan dari pengeluaran ganda

Seperti pembayaran invoice, pencatatan pengeluaran dan penerimaan lain dilindungi dari entri ganda (klik ganda, koneksi terputus, dua tab, atau dua orang memasukkan nota yang sama):

- **Kirim ulang aman.** Setiap dialog membawa **ID permintaan**. Bila koneksi terputus saat menyimpan, klik **Simpan** lagi (atau **Periksa status** lebih dulu): server mengembalikan entri yang sudah tersimpan — apa pun statusnya sekarang (menunggu, berlaku, ditolak) — bukan mencatat lagi. Bila halaman dimuat ulang, buka kembali dialog: isian dan bukti yang sudah terunggah dipulihkan.
- **Pengajuan yang sudah dibatalkan tidak hidup lagi.** Bila pengajuan dibatalkan (tombol **Batalkan**) lalu dialog yang lama mengirim ulang, sistem menjawab *“Pengajuan ini sudah dibatalkan”* dan **tidak** membuat pengajuan baru. Jika memang masih diperlukan, pilih **Ajukan lagi dengan isian ini** (ID baru).
- **Peringatan entri serupa.** Entri aktif (menunggu persetujuan atau berlaku, belum dibalik) pada akun, arah, dan nominal yang sama ditahan bila: **nomor bukti sama** (huruf besar-kecil, spasi, tanda hubung diabaikan — `KW-0012` sama dengan `kw 0012`), atau **tanggal, kategori, dan penerima/pemberi sama** (kecuali kedua entri punya nomor bukti berbeda — itu dua nota berbeda). Entri sebelumnya ditampilkan lengkap. Bila ternyata transaksi yang sama, tutup dialog. Bila memang terpisah (mis. dua kali parkir dengan nominal sama), pilih **Tetap catat sebagai entri terpisah** dan isi **alasan** (tercatat di audit log).
- Entri yang **ditolak** atau **sudah dibalik** tidak dihitung.

{{fig:exp-dup-warn}}

<!--role:FINANCE-->
## 7.5 Membalikkan pengeluaran berlaku (Finance Manager)

{{fig:exp-reverse-dialog}}

{{fig:exp-list-after}}
<!--/role-->

## Tips & Kesalahan Umum

- Pilih **kategori yang paling sesuai**; kategori menentukan posisi di laporan laba rugi (beban langsung program atau beban operasional).
- Foto nota harus jelas dan terbaca; nota buram adalah alasan penolakan paling umum. Finance Manager dapat memeriksa lewat **Lihat** sebelum menyetujui.
- Salah input sebelum disetujui: **Batalkan** pengajuan lalu catat ulang. Setelah berlaku: minta Finance Manager membalikkan.
- Pengeluaran yang **sudah cocok dengan mutasi bank** tidak dapat dibalik langsung. Salah kategori → **Koreksi** di Rekonsiliasi; uang dikembalikan → catat sebagai transaksi baru. Lihat Bab {{ref:10}}.
- Pengeluaran yang ditolak tidak pernah memengaruhi saldo.
