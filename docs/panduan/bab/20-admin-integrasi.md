<!--roles:ADMIN-->
# Bab 20 — Integrasi dengan Sistem Lain

> **Peran:** hanya **Administrator** (Pengaturan → Integrasi). Pembayaran peserta yang ditolak ditangani Finance Manager **dan** Administrator di menu *Pengecualian integrasi* (Bab {{ref:29}}).

Tab **Integrasi** mengelola **kredensial mesin-ke-mesin** untuk sistem lain, misalnya website pendaftaran dan Trilogika Internal Portal/HRIS, yang memanggil FMS secara otomatis. Lapisan ini berupa **fondasi keamanan** — setiap permintaan ditandatangani HMAC, berlaku **sekali** (anti-replay), dibatasi per **scope**, dan tercatat di audit log — ditambah satu fitur bisnis yang sudah berjalan: **pembayaran peserta dari website menjadi invoice otomatis** (Midtrans). Spesifikasi teknis untuk pengembang ada di `docs/INTEGRATION.md`; kontrak pembayaran peserta (alur, aturan, katalog galat, panduan uji) di `docs/INTEGRASI-WEB-UTAMA.md`.

{{fig:adm-integration}}

## 20.1 Mengaktifkan

Fitur ini aktif bila **kunci induk integrasi** (`INTEGRATION_MASTER_KEY`) sudah diisi di server oleh tim teknis. Bila belum, halaman memberi tahu bahwa integrasi belum aktif dan pembuatan kredensial ditolak. **Kunci induk jangan diganti** setelah ada kredensial yang dipakai: semua rahasia diturunkan darinya, sehingga mengganti kunci berarti semua kredensial harus dirotasi.

## 20.2 Membuat kredensial

1. Klik **Buat kredensial**.
2. Isi **Nama** (mis. "Website pendaftaran") dan **Keterangan**.
3. Centang **scope** seperlunya (prinsip least privilege). Untuk website pendaftaran: `participant-payments:write` (mengirim pembayaran peserta yang sudah terverifikasi) **dan** `participant-payments:read` (membaca status dan PDF invoice/kwitansi). Scope `reimbursements:*` untuk Portal sudah terdaftar tetapi endpoint-nya belum tersedia.
4. (Opsional) isi **Daftar IP yang diizinkan**, satu IP per baris; kosong berarti semua IP (tanda tangan tetap wajib). Isi **Batas permintaan per menit**.
5. Untuk kredensial website, pilih juga **Akun penerima pembayaran** dan **Tanggal go-live** (lihat bagian berikut). Keduanya dapat diisi belakangan lewat **Ubah**.
6. Klik **Buat**. Muncul **Key ID** dan **Rahasia**.

{{fig:adm-integration-new}}

**Rahasia hanya tampil sekali.** Salin dan simpan **sekarang** di tempat aman milik sistem pengirim (mis. file `.env`-nya, bukan repository). Klik **Saya sudah menyimpannya** hanya setelah tersimpan. Jangan mengirim rahasia lewat chat atau email.

{{fig:adm-integration-secret}}

### Pengaturan penerimaan pembayaran (kredensial website)

Untuk kredensial ber-scope `participant-payments:write` (website pendaftaran), dua isian tambahan menentukan ke mana dan sejak kapan pembayaran peserta dibukukan. **Tanpa keduanya, setiap pembayaran peserta ditolak** (*Akun penerima / go-live belum diatur*) dan masuk Pengecualian integrasi.

- **Akun penerima pembayaran** — akun kas/bank FMS tempat pembayaran peserta dicatat, mis. **"Midtrans (dalam penyelesaian)"**. Akun ini **Anda buat sendiri** di Pengaturan → **Keuangan** (Bab {{ref:18}}), bukan oleh Finance. Syaratnya: **aktif**, dan **tanggal saldo awalnya harus lebih awal** dari tanggal go-live (tidak boleh sama). Hanya akun aktif yang muncul di pilihan.
- **Tanggal go-live** — pembayaran sebelum tanggal ini (00:00 WIB) **tidak** dibuatkan invoice. Kosongkan untuk menghapus.

Kedua isian boleh diisi saat membuat atau mengubah kredensial; mengubah isian lain (nama, scope, daftar IP, batas laju) tidak menyentuhnya. Perubahan tercatat di Audit Log (nilai lama dan baru). Setiap perubahan divalidasi: akun harus ada dan aktif, dan saldo awalnya harus sebelum go-live — bila tidak, penyimpanan ditolak dengan penjelasan.

Di bawah baris kredensial seperti ini tampil **Kesiapan penerimaan pembayaran**, empat butir yang hijau (✔) bila siap dan kuning (!) bila belum:

| Butir | Hijau bila |
|---|---|
| **Akun penerima pembayaran dipilih** | Akun dipilih, aktif, dan saldo awalnya sebelum go-live |
| **Tanggal go-live terisi** | Go-live sudah diisi |
| **Penomoran invoice terkonfirmasi** | Administrator sudah mengonfirmasi penomoran (Pengaturan → Penomoran, Bab {{ref:17.3}}) |
| **Buku belum ditutup sejak go-live** | Tanggal tutup buku terakhir sebelum go-live |

Tanda kuning berarti pembayaran peserta akan ditolak (atau, untuk butir terakhir, pembayaran bertanggal pada periode tertutup ditolak) sampai dibereskan. Checklist hanya **menyarankan**; yang menegakkan aturan adalah pemrosesan pembayaran itu sendiri.

**Pengguna sistem.** Setiap kredensial otomatis punya satu **pengguna sistem** (peran Finance Manager, tanpa login) yang menjadi pelaku di invoice, pembayaran, dan audit hasil integrasi; tertulis sebagai `Integrasi: <nama kredensial>`. Ia tidak tampil di daftar Pengguna, tidak dapat masuk, namanya mengikuti nama kredensial, dan ikut nonaktif saat kredensial dicabut (riwayat yang dibuatnya tetap utuh).

## 20.3 Rotasi rahasia

Lakukan rotasi berkala atau bila rahasia diduga bocor. Pilih **Rotasi rahasia** pada kredensial; opsi **Rahasia lama tetap berlaku** (untuk jangka waktu tertentu) memberi sistem pengirim waktu memasang rahasia baru tanpa henti layanan. Rahasia **tidak disimpan** di database: kebocoran database saja tidak membocorkannya.

## 20.4 Mencabut

**Cabut** kredensial yang tidak dipakai lagi atau yang bocor. Seluruh permintaan dengan kredensial itu **langsung ditolak** dan tindakannya **tidak dapat dibatalkan**; untuk memakai lagi, buat kredensial baru. Alasan wajib dan tercatat.

Akibat bagi pembayaran peserta: pengecualian yang masih *Menunggu penanganan* atas nama kredensial itu **tidak dapat lagi diproses ulang** (tombol **Proses ulang** nonaktif); Finance hanya dapat **Tandai selesai** beserta alasan. Tangani dulu pengecualian yang terbuka **sebelum** mencabut bila pembayarannya masih perlu dibukukan otomatis.

## 20.5 Memantau

Daftar kredensial menampilkan **Nama**, **Key ID**, **Scope** (beserta akun penerima dan go-live bila diatur), **Batas** permintaan per menit, **Terakhir dipakai**, dan **Status**; tombol **Ubah**, **Rotasi rahasia**, dan **Cabut** ada pada kolom Aksi. Pembuatan, perubahan (termasuk akun penerima dan go-live), rotasi, dan pencabutan tercatat di Audit Log dengan aksi berawalan `integration.` (Bab {{ref:21}}); pembayaran peserta yang diproses atau ditolak tercatat dengan aksi `integration.participant-payment.*` atas nama `api:<Key ID>`.

Pantau juga **lonceng** dan menu **Pengecualian integrasi** (Bab {{ref:29}}): setiap penolakan pembayaran peserta muncul di sana.

## 20.6 Menyiapkan penerimaan pembayaran peserta (go-live)

Urutan kerja Administrator sebelum website mulai mengirim pembayaran sungguhan. Uji dulu di **lingkungan staging** — invoice yang sudah terbit tidak dapat dihapus dan nomornya tidak dipakai ulang.

| # | Langkah | Di mana |
|---|---|---|
| 1 | Pastikan kunci induk integrasi sudah terpasang di server | Bagian 20.1 |
| 2 | Tambah akun bagan akun **aset** "Midtrans (dalam penyelesaian)" dengan kode yang belum dipakai (mis. `1-1210`); **hilangkan centang** "Dapat dipilih pada pencatatan kas manual" (akun yang dapat dipilih manual ditolak sebagai akun kas/bank) | Pengaturan → Keuangan → Bagan akun (Bab {{ref:18.3}}) |
| 3 | Tambah **akun kas/bank**: nama "Midtrans (dalam penyelesaian)", jenis **Bank**, akun bagan akun tadi, **saldo awal 0**, tanggal saldo awal **sebelum** tanggal go-live | Pengaturan → Keuangan → Akun kas & bank (Bab {{ref:18.2}}) |
| 4 | **Konfirmasi penomoran invoice** (aktivasi penomoran) | Pengaturan → Penomoran invoice (Bab {{ref:17.3}}) |
| 5 | **Simpan** identitas lembaga, penandatangan, **logo, cap, dan tanda tangan**, catatan pembayaran default | Pengaturan → Perusahaan & dokumen (Bab {{ref:17.1}}) |
| 6 | Pastikan rekening bank **default yang aktif** adalah rekening lembaga yang benar (BCA) — itulah yang tercetak di blok "Transfer Via" pada invoice otomatis | Pengaturan → Rekening bank (Bab {{ref:17.2}}) |
| 7 | **Buat kredensial** website (kedua scope, IP server website), pilih **Akun penerima pembayaran** dan **Tanggal go-live**; serahkan Key ID dan Rahasia kepada tim website secara aman | Bagian 20.2 |
| 8 | Pastikan keempat butir **Kesiapan penerimaan pembayaran** hijau; minta Finance Manager **tidak menutup buku melewati tanggal go-live** sebelum kotak pengecualian bersih | Bagian 20.2 |
| 9 | Uji ujung ke ujung bersama tim website di staging (DP, pembayaran penuh, kegagalan lalu pemulihan) | `docs/INTEGRASI-WEB-UTAMA.md` §17 |
| 10 | **Putuskan bersama akuntan kebijakan pengakuan pendapatan per program** yang dijual online: program **berjadwal** → website wajib mengirim jadwalnya; program **tanpa jadwal / belajar mandiri** → bila pendapatannya diakui saat terbit, **buat produk `WEB-<id program>` lebih dulu** (nama, satuan "Peserta", tanpa pajak) dan **tandai "Bukan program — diakui saat invoice terbit"** sebelum pesanan pertama. Tanpa keputusan, pesanannya masuk Pengecualian *Jadwal program tidak ada/tidak lengkap* | Menu Produk → Ubah → Pengakuan pendapatan; Bab {{ref:29}} |
| 11 | Pastikan Finance Manager memahami bahwa **laporan resmi = akrual**: pembayaran peserta **tidak menjadi pendapatan sampai program berjalan**, jadi laba kas dan laba akrual berbeda | Bab {{ref:29}} (bagian "mengapa pendapatan belum muncul") |
| 12 | Pastikan Finance Manager dan Anda tahu cara menangani pengecualian | Bab {{ref:29}} |

> **Rekomendasi tanggal go-live pada era buku akrual (default yang dipakai; usulan — menunggu keputusan CEO, W-2).** Pilih **tanggal go-live 1 Januari 2027 atau sesudahnya**, dan buat akun kas "Midtrans (dalam penyelesaian)" **sebelum Desember 2026 ditutup** dengan **tanggal saldo awal 31 Desember 2026 atau sebelumnya**. Bila akun terpaksa dibuat sesudah Desember 2026 ditutup, tanggal saldo awalnya tidak boleh jatuh di periode tertutup (paling awal 1 Januari 2027), sehingga go-live paling awal **2 Januari 2027** (aturan "saldo awal akun sebelum go-live" tidak berubah). Alasannya: menghindari invoice era kas yang programnya menyentuh tahun 2027 (harus diinventarisasi ke saldo awal akrual) dan jendela pembekuan perubahan 23 Des 2026 – 5 Jan 2027. Ini rekomendasi, bukan batasan sistem.

> **Peringatan — snapshot logo, cap, dan tanda tangan.** Gambar dan teks perusahaan diambil sebagai *salinan beku* **pada saat invoice terbit**, dan invoice yang sudah terbit **tidak dapat diperbaiki**. Karena invoice otomatis terbit tanpa Anda melihatnya lebih dulu, **simpan langkah 5 sebelum pembayaran peserta pertama masuk** — invoice otomatis pertama yang terbit tanpa cap atau tanda tangan akan selamanya tanpa keduanya. Periksa PDF contoh (pratinjau draft) terlebih dahulu.

## 20.7 Pengecualian integrasi: bagian Administrator

Pembayaran peserta yang ditolak aturan pembukuan tidak hilang: ia masuk ke **Pengecualian integrasi** dan ditangani lewat **Proses ulang** atau **Tandai selesai** (Bab {{ref:29}}; Finance Manager dan Administrator sama-sama dapat melakukannya). Penyebab yang **memerlukan Anda**:

| Alasan di halaman | Yang Anda lakukan |
|---|---|
| **Akun penerima / go-live belum diatur** | Isi **Akun penerima pembayaran** dan **Tanggal go-live** pada kredensial (**Ubah**) |
| **Penomoran invoice belum dikonfirmasi** | Konfirmasi penomoran (Bab {{ref:17.3}}) |
| **Tanggal pembayaran tidak setelah saldo awal akun** | Periksa tanggal saldo awal akun penerima (Bab {{ref:18.2}}); koreksi bila keliru |
| **Jadwal program tidak ada/tidak lengkap (era buku akrual)** | Bersama akuntan putuskan pengakuan pendapatan produk itu; bila diakui saat terbit, **tandai produk `WEB-<id>`** (Produk → Pengakuan pendapatan) lalu Proses ulang (Bab {{ref:29}}); selain itu website memperbaiki jadwal dan mengirim ulang |
| **Sisa tagihan sudah habis oleh nota kredit** | Finance Manager membatalkan nota kredit yang keliru lalu Proses ulang; bila benar, refund lalu Tandai selesai |

Setelah diperbaiki, Finance Manager atau Anda menekan **Proses ulang** pada baris yang bersangkutan.

## Tips & Kesalahan Umum

- Satu kredensial per sistem pengirim, dengan scope sesempit mungkin.
- Beri tahu pengembang bahwa tanda tangan harus dihitung atas **badan permintaan yang persis sama** dengan yang dikirim; contoh klien PHP tersedia di `docs/examples/`.
- Rahasia hilang? Tidak dapat ditampilkan lagi — lakukan rotasi.
- Pastikan jam server pengirim akurat (selisih waktu maksimal 5 menit).
- Jangan menonaktifkan **akun penerima pembayaran** atau mengosongkan pengaturannya selagi website masih mengirim: setiap pembayaran baru akan ditolak dan menumpuk di Pengecualian integrasi.
- Mengubah **Tanggal go-live** ke tanggal yang lebih akhir membuat pembayaran sebelum tanggal itu ditolak (*sebelum go-live*) — termasuk pada **Proses ulang** pengecualian yang sudah ada.
