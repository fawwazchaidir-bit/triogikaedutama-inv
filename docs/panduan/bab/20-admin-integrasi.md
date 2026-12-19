<!--roles:ADMIN-->
# Bab 20 — Integrasi dengan Sistem Lain

> **Peran:** hanya **Administrator** (Pengaturan → Integrasi)

Tab **Integrasi** mengelola **kredensial mesin-ke-mesin** untuk sistem lain, misalnya website pendaftaran dan Trilogika Internal Portal/HRIS, yang memanggil FMS secara otomatis. Lapisan ini hanya **fondasi keamanan**: setiap permintaan ditandatangani HMAC, berlaku **sekali** (anti-replay), dibatasi per **scope**, dan tercatat di audit log. Spesifikasi teknis untuk pengembang ada di `docs/INTEGRATION.md`.

{{fig:adm-integration}}

## 20.1 Mengaktifkan

Fitur ini aktif bila **kunci induk integrasi** (`INTEGRATION_MASTER_KEY`) sudah diisi di server oleh tim teknis. Bila belum, halaman memberi tahu bahwa integrasi belum aktif dan pembuatan kredensial ditolak. **Kunci induk jangan diganti** setelah ada kredensial yang dipakai: semua rahasia diturunkan darinya, sehingga mengganti kunci berarti semua kredensial harus dirotasi.

## 20.2 Membuat kredensial

1. Klik **Buat kredensial**.
2. Isi **Nama** (mis. "Website pendaftaran") dan **Keterangan**.
3. Centang **scope** seperlunya (prinsip least privilege).
4. (Opsional) isi **Daftar IP yang diizinkan**, satu IP per baris; kosong berarti semua IP (tanda tangan tetap wajib). Isi **Batas permintaan per menit**.
5. Klik **Buat**. Muncul **Key ID** dan **Rahasia**.

{{fig:adm-integration-new}}

**Rahasia hanya tampil sekali.** Salin dan simpan **sekarang** di tempat aman milik sistem pengirim (mis. file `.env`-nya, bukan repository). Klik **Saya sudah menyimpannya** hanya setelah tersimpan. Jangan mengirim rahasia lewat chat atau email.

{{fig:adm-integration-secret}}

### Pengaturan penerimaan pembayaran (kredensial website)

Untuk kredensial ber-scope `participant-payments:write` (website pendaftaran), dua isian tambahan menentukan ke mana dan sejak kapan pembayaran peserta dibukukan:

- **Akun penerima pembayaran** — akun kas/bank FMS tempat pembayaran peserta dicatat (mis. "Midtrans (dalam penyelesaian)", dibuat Finance di **Kas & Bank**). Harus aktif, dan **tanggal saldo awalnya harus lebih awal** dari tanggal go-live (tidak boleh sama).
- **Tanggal go-live** — pembayaran sebelum tanggal ini (00:00 WIB) **tidak** dibuatkan invoice. Kosongkan untuk menghapus.

Kedua isian boleh diisi saat membuat atau mengubah kredensial; mengubah isian lain tidak menyentuhnya. Perubahan tercatat di Audit Log (nilai lama dan baru). Di bawah daftar, kredensial seperti ini menampilkan **checklist kesiapan**: akun penerima terpilih (aktif), go-live terisi, **penomoran invoice sudah dikonfirmasi** (Pengaturan → Penomoran), dan **buku belum ditutup sejak go-live**. Tanda kuning berarti pembayaran peserta akan ditolak sampai dibereskan. Setiap kredensial otomatis punya satu **pengguna sistem** (peran Finance Manager, tanpa login) sebagai pelaku di invoice, pembayaran, dan audit; ia tidak tampil di daftar Pengguna dan ikut nonaktif saat kredensial dicabut.

## 20.3 Rotasi rahasia

Lakukan rotasi berkala atau bila rahasia diduga bocor. Pilih **Rotasi rahasia** pada kredensial; opsi **Rahasia lama tetap berlaku** (untuk jangka waktu tertentu) memberi sistem pengirim waktu memasang rahasia baru tanpa henti layanan. Rahasia **tidak disimpan** di database: kebocoran database saja tidak membocorkannya.

## 20.4 Mencabut

**Cabut** kredensial yang tidak dipakai lagi atau yang bocor. Seluruh permintaan dengan kredensial itu **langsung ditolak** dan tindakannya **tidak dapat dibatalkan**; untuk memakai lagi, buat kredensial baru. Alasan wajib dan tercatat.

## 20.5 Memantau

Daftar kredensial menampilkan **Nama**, **Key ID**, **Scope** (beserta akun penerima dan go-live bila diatur), **Batas** permintaan per menit, **Terakhir dipakai**, dan **Status**; tombol **Ubah**, **Rotasi rahasia**, dan **Cabut** ada pada kolom Aksi. Pembuatan, rotasi, dan pencabutan tercatat di Audit Log dengan aksi berawalan `integration.` (Bab {{ref:21}}).

## Tips & Kesalahan Umum

- Satu kredensial per sistem pengirim, dengan scope sesempit mungkin.
- Beri tahu pengembang bahwa tanda tangan harus dihitung atas **badan permintaan yang persis sama** dengan yang dikirim; contoh klien PHP tersedia di `docs/examples/`.
- Rahasia hilang? Tidak dapat ditampilkan lagi — lakukan rotasi.
- Pastikan jam server pengirim akurat (selisih waktu maksimal 5 menit).
