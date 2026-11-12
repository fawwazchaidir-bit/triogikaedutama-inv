# Bab 7 — Pengeluaran

> **Peran:** Pelaksana ✔ ajukan, batalkan pengajuan sendiri · Finance Manager ✔ + setujui, tolak, balikkan

## 7.1 Alur

```
Pelaksana catat ──► Menunggu persetujuan ──► (Finance Manager) Setujui ──► Berlaku ──► (Finance Manager) Balikkan bila salah
                                      └─────► Tolak (alasan wajib) ──► Ditolak
```

Hanya entri berstatus **Berlaku** yang masuk saldo, buku kas, dan laporan.

## 7.2 Daftar pengeluaran

{{fig:exp-list}}

## 7.3 Mencatat pengeluaran (Pelaksana)

1. Klik **Catat pengeluaran**.
2. Pilih akun pembayar, kategori biaya, isi nominal, penerima, nomor bukti, dan keterangan.
3. Lampirkan bukti. **Wajib** bila nominal di atas Rp 1.000.000.
4. **Simpan**.

{{fig:exp-proof-required}}

{{fig:exp-new}}

{{fig:exp-pending}}

### Melihat atau mengunduh bukti

Pada setiap pengeluaran yang berbukti tampil dua tautan:

- **Lihat** membuka bukti di **tab baru** (PDF tampil di penampil PDF peramban, gambar tampil langsung). Cocok untuk memeriksa nota tanpa memenuhi folder unduhan.
- **Unduh** menyimpan berkas bukti ke komputer.

{{fig:exp-proof-view}}

> Untuk melampirkan bukti, klik **Choose file** pada formulir. Bila Anda membatalkan pemilihan berkas (tombol *Cancel* pada jendela pilih berkas), formulir pencatatan **tetap terbuka**.

## 7.4 Persetujuan (Finance Manager)

{{fig:exp-list-fm}}

### Menyetujui

Periksa nominal, kategori, dan bukti (klik **Lihat** untuk membukanya di tab baru). Pencatat tidak dapat menyetujui pengeluarannya sendiri.

{{fig:exp-approve-dialog}}

### Menolak

{{fig:exp-reject-dialog}}

## 7.5 Membalikkan pengeluaran berlaku (Finance Manager)

{{fig:exp-reverse-dialog}}

{{fig:exp-list-after}}

## Tips & Kesalahan Umum

- Pilih **kategori yang paling sesuai**; kategori menentukan posisi di laporan laba rugi (beban langsung program atau beban operasional).
- Foto nota harus jelas dan terbaca; nota buram adalah alasan penolakan paling umum. Finance Manager dapat memeriksa lewat **Lihat** sebelum menyetujui.
- Salah input sebelum disetujui: **Batalkan** pengajuan lalu catat ulang. Setelah berlaku: minta Finance Manager membalikkan.
- Pengeluaran yang **sudah cocok dengan mutasi bank** tidak dapat dibalik langsung. Salah kategori → **Koreksi** di Rekonsiliasi; uang dikembalikan → catat sebagai transaksi baru. Lihat Bab 10.
- Pengeluaran yang ditolak tidak pernah memengaruhi saldo.
