# Bab 13 — Pajak

> **Peran:** Pelaksana ✔ lihat, **isi nomor bukti potong** · Finance Manager ✔ + **catat setoran pajak** dan masukan tahunan · Profil pajak: Administrator

Rekap PPN, PPh yang dipotong pelanggan, estimasi PPh badan, dan setoran pajak. Ini **estimasi manajemen** dari pembukuan basis kas, **bukan SPT**. Sistem tidak mengasumsikan tarif.

## 13.1 Ringkasan

{{fig:tax-summary-staff}}

## 13.2 PPN

Lembaga non-PKP umumnya bernilai nol. Tabel membandingkan PPN menurut invoice (acuan faktur pajak) dengan PPN yang diterima kas.

{{fig:tax-ppn}}

## 13.3 PPh dipotong pelanggan

Register seluruh pembayaran yang dipotong PPh. Lencana **Belum ada** berarti nomor bukti potong belum diisi.

{{fig:tax-pph23}}

### Mengisi nomor bukti potong

Dapat diisi **satu kali**. Untuk koreksi, minta Finance Manager membalikkan pembayaran lalu catat ulang dengan nomor yang benar.

{{fig:tax-pph23-ref}}

## 13.4 Estimasi PPh badan

{{fig:tax-corp}}

Bila rezim dan tarif sudah diaktifkan Administrator, halaman menampilkan perhitungan dan **jurnal penyesuaian yang disarankan**, yang dapat dicatat Finance Manager. Untuk tarif umum, Finance Manager menginput **masukan tahun** (koreksi fiskal, kompensasi kerugian, pengurang) dari akuntan.

## 13.5 Setoran pajak (Finance Manager)

Kas keluar yang mengurangi utang PPN atau utang PPh badan (**bukan beban**). NTPN/ID billing wajib sebagai bukti.

> **Catat setelah uang benar-benar dibayarkan.** Kode billing hanya menandakan tagihan pajak sudah dibuat; yang membuktikan pembayaran berhasil adalah **NTPN** (Nomor Transaksi Penerimaan Negara) yang terbit sesudah pembayaran. Jangan mencatat setoran hanya dengan kode billing sebelum dibayar.

{{fig:tax-payments-fm}}

{{fig:tax-payment-new}}

**Perlindungan dari setoran ganda.** NTPN/ID billing unik untuk setiap setoran ke negara, sehingga mencatat NTPN yang sama dua kali hampir pasti ganda. Sistem menahan penyimpanan dan menampilkan setoran sebelumnya bila:

- **NTPN/ID billing sama** (huruf besar-kecil, spasi di mana pun, tanda hubung, titik, dan garis miring diabaikan — `ABC123`, `abc 123`, dan `ABC-123` dianggap sama), berapa pun nominal, tanggal, atau jenisnya; atau
- **jenis, masa/tahun pajak, nominal, dan tanggal sama** walau NTPN berbeda (mis. salah ketik).

Bila ternyata setoran yang sama, tutup dialog. Bila memang terpisah, pilih **Tetap catat sebagai setoran terpisah** dan isi **alasan** (tercatat di audit log). Setoran yang sudah **dibalik** tidak dihitung. Seperti pembayaran invoice, kirim ulang setelah koneksi terputus aman (ID permintaan) dan **Periksa status** tersedia setelah halaman dimuat ulang.

{{fig:tax-payment-dup}}

## 13.6 Profil pajak (Administrator)

{{fig:tax-profile-admin}}

## Tips

- Setiap bulan, tindak lanjuti baris **Belum ada** pada register PPh agar kredit pajak punya bukti.
- Konsultasikan tarif dan rezim dengan konsultan pajak sebelum mengaturnya.
