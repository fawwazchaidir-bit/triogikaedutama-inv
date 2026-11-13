<!--roles:ADMIN-->
# Bab 21 — Audit Log dan Pemantauan

> **Peran:** hanya **Administrator** (menu Audit Log)

Audit Log adalah jejak **siapa melakukan apa, kapan, dan apa yang berubah**. Catatannya **append-only**: tidak dapat diubah atau dihapus, juga di tingkat database.

{{fig:audit-admin}}

## 21.1 Menyaring

| Filter | Fungsi |
|---|---|
| **Cari ringkasan / email / alasan** | Teks bebas pada ringkasan kejadian, email pelaku, atau alasan yang ditulis |
| **Aksi (awalan)** | Awalan nama aksi, mis. `auth.` (masuk/gagal masuk), `user.` (pengguna), `payment.` (pembayaran), `bank.` (rekonsiliasi), `integration.` (integrasi) |
| **Objek** | Jenis objek: Invoice, Customer, Product, TaxConfiguration, BankAccount, CompanySettings, InvoiceNumberSequence, User, StoredFile, Export |
| **Dari / Sampai** | Rentang tanggal |

Klik **Terapkan**. Pada tiap baris, **Sebelum / sesudah** membuka nilai yang berubah.

## 21.2 Apa yang dicatat

Pembuatan dan perubahan data master (pelanggan, produk, pengaturan, rekening, penomoran, pajak, pengguna), seluruh transisi invoice (diajukan, dikembalikan, diterbitkan, dibatalkan), pembayaran dan pembaliknya, refund, pengaitan akun dan konfirmasi pemeriksaan pembayaran, keputusan klasifikasi pembalikan, finalisasi dan pembukaan kembali rekonsiliasi, penutupan buku, pembukaan bukti (Lihat/Unduh), ekspor laporan, serta kredensial integrasi. Tindakan lewat baris perintah tercatat dengan pelaku `cli`.

## 21.3 Yang perlu ditinjau berkala

- **Login gagal berulang** (`auth.login_failed`) dan akun terkunci: kemungkinan percobaan masuk tidak sah.
- **Perubahan peran, reset password/2FA, nonaktivasi**: cocokkan dengan permintaan yang sah.
- **Perubahan pengaturan** (identitas, rekening bank di invoice, penomoran, pajak): rekening bank yang berubah mendadak adalah tanda risiko penipuan.
- **Kredensial integrasi**: dibuat, dirotasi, dicabut oleh siapa.
- **Pembukaan kembali** periode atau rekonsiliasi, dan **pembalikan** bernilai besar.

## 21.4 Peringatan sistem yang harus ditindaklanjuti

| Peringatan | Artinya | Tindakan |
|---|---|---|
| **"Foto berubah!"** (Tutup Buku) | Angka periode yang sudah ditutup berbeda dari foto saat penutupan | Hentikan penutupan bulan berikutnya; telusuri di Audit Log siapa/apa yang mengubah data periode itu |
| **"KAS TIDAK COCOK"** (Arus Kas) | Arus kas tidak sama dengan perubahan saldo neraca | Telusuri: transaksi tanpa akun, saldo awal salah, atau data diubah di luar aplikasi; jalankan `db:reconcile` |
| Pembayaran **belum dialokasikan** / **sebelum saldo awal** | Data lama yang perlu diperiksa Finance | Arahkan Finance Manager ke Kas & Bank → Pemeriksaan pembayaran; jangan membalik/mencatat ulang manual |

## Tips & Kesalahan Umum

- Audit Log tidak dapat dihapus; **jangan** menuliskan data sensitif (password) di kolom alasan.
- Sebelum menghubungi pengembang, catat waktu dan ringkasan kejadian dari Audit Log.
- Halaman ini hanya untuk dibaca dan disaring; tidak ada tombol ubah atau hapus. Untuk kebutuhan auditor, saring sesuai rentang dan objek lalu sertakan tangkapan layarnya, atau minta tim teknis mengekspor dari basis data.
