# Kontrak Integrasi LMS → FMS v1 dan Pembagian Tugas

Disusun 20 Des 2026. **Status: DRAFT**, untuk disetujui CEO dan dikonfirmasi developer LMS dan FMS sebelum dikerjakan.

Dasar: keputusan finance (lembar "Keputusan integrasi LMS–FMS"), `docs/INTEGRATION.md` dan `docs/RENCANA-AKRUAL.md` di repo FMS, serta kode LMS dan web utama. Nama field di bawah adalah usulan; developer boleh menyesuaikan selama artinya sama dan disepakati dua sisi.

---

## 1. Keputusan yang menjadi dasar

| # | Keputusan |
|---|---|
| 1 | Satu kwitansi lunas per transaksi, otomatis. Seri nomor terpisah dari invoice B2B (mis. `LMS-2027-000123`). Tinjauan harian berbasis pengecualian. |
| 2 | Pendapatan diakui selama masa akses (SAK EMKM). Masa akses 1 tahun untuk pembeli checkout LMS. Dasar pajak = Penjualan (saat dibayar), jadi FMS menyediakan laporan Penjualan dan Pendapatan Diakui. |
| 3 | Lembaga Non-PKP, tidak ada faktur pajak. Kwitansi atas nama perusahaan cukup. Invoice resmi tetap via email finance dan diinput manual Admin di FMS, dengan mencantumkan nomor kwitansi LMS (tidak boleh menambah pendapatan baru). Satu transaksi tidak boleh melebihi Rp 5.000.000 (batas e-meterai). |
| 4 | Uang masuk ke akun kliring "Saldo Midtrans". Biaya Midtrans dicatat saat settlement lewat rekonsiliasi bank FMS yang sudah ada. |
| 5 | Jasa pelatihan/e-learning dibebaskan dari PPN (terverifikasi). Tidak ada perhitungan PPN di sistem. Bila omzet melewati Rp 4,8 M, faktur memakai kode 08. Form NIK/NPWP semua pembeli belum dibangun. |
| 6 | Tanggal pembukuan 1 Jan 2027. Go-live teknis menyusul setelah lolos uji staging. Transaksi yang terlewat di-backfill, bukan diinput manual. |
| 7 | Satu produk per kelas e-learning yang aktif dijual, kode `EL-[program]-[level]`. |
| 8 | Fase 1 hanya penjualan checkout LMS. Penjualan web utama (BNSP, DP, manual) tetap proses sekarang. |

## 2. Ruang lingkup v1

**Masuk:** transaksi lunas di checkout LMS (Midtrans), termasuk bundle (satu pesanan, beberapa item).

**Tidak masuk:**
- Penjualan web utama. Pemicu pengiriman adalah transaksi lunas di checkout LMS, **bukan** panggilan `/enroll` dari web utama. Kalau dibalik, penjualan web utama bisa tercatat dua kali.
- Transaksi Rp 0 (kelas gratis, voucher 100%): tidak dikirim, tidak ada kwitansi.
- Refund: dikerjakan finance di Midtrans dan dicatat di FMS (nota kredit otomatis).
- Settlement dan biaya Midtrans: lewat rekonsiliasi bank FMS.
- Invoice perusahaan: manual, lewat alur FMS yang sekarang.

**Berlaku untuk:** transaksi lunas bertanggal 1 Jan 2027 00.00 WIB atau sesudahnya.

## 3. Kontrak API

**Endpoint:** `POST https://<domain-fms>/api/integration/v1/lms-sales`

**Autentikasi:** skema `FMS1-HMAC-SHA256` sesuai `docs/INTEGRATION.md` (header `X-FMS-*`, nonce, tanda tangan). Contoh klien: `docs/examples/fms-client.php`.

**Idempotency-Key:** `midtrans:<order_id>` (stabil per kejadian bisnis). Di FMS, `order_id` juga dijaga unik di database sebagai lapis kedua.

**Body:**

```json
{
  "event": "sale.paid",
  "source": "lms_checkout",
  "order_id": "ORDER-ID-YANG-DIKIRIM-KE-MIDTRANS",
  "midtrans_transaction_id": "…",
  "paid_at": "2027-01-12T14:03:22+07:00",
  "payment_method": "qris",
  "gross_amount": 299000,
  "voucher_code": null,
  "buyer": { "name": "Nama Pembeli", "email": "pembeli@contoh.id" },
  "company": { "is_company_paid": true, "name": "PT Contoh", "npwp": "00.000.000.0-000.000" },
  "items": [
    {
      "product_code": "EL-PTOT-L4",
      "lms_course_id": 123,
      "title": "E-Learning Professional Trainer ToT Level 4",
      "list_price": 299000,
      "discount": 0,
      "net_amount": 299000,
      "access_start": "2027-01-12T14:03:22+07:00",
      "access_end": "2028-01-12T14:03:22+07:00"
    }
  ]
}
```

**Aturan isi:**
- Nominal dalam rupiah bulat (integer). `gross_amount` = jumlah yang benar-benar dibayar = jumlah `net_amount` semua item.
- `company` boleh `null` bila pembeli individu. `npwp` dan `name` terisi bila `is_company_paid` true.
- `access_start` / `access_end` = periode yang dibeli oleh transaksi ini. Untuk perpanjangan, mulai dari tanggal habis akses lama sampai tanggal habis baru. Wajib terisi (akses tanpa batas tidak diterima).
- Satu pesanan boleh punya banyak item (bundle); tiap item punya kode produk dan periode sendiri.

**Respons:**

| Kode | Arti | Tindakan LMS |
|---|---|---|
| 201 | Kwitansi dibuat; berisi `receipt_number` | Tandai terkirim |
| 200 | Pengiriman ulang yang sama (idempoten); isi sama dengan sebelumnya | Tandai terkirim |
| 422 + `reason` | Ditolak karena data: `PERIOD_CLOSED`, `PRODUCT_CODE_UNKNOWN`, `AMOUNT_MISMATCH`, `AMOUNT_OVER_LIMIT`, `ACCESS_PERIOD_INVALID`, `BEFORE_START_DATE` | **Jangan retry.** Tandai "perlu ditinjau" dan beri tahu finance |
| 401 / 400 | Tanda tangan atau kunci idempotensi salah | Jangan retry berulang; periksa konfigurasi |
| 429 / 5xx / timeout | Gangguan sementara | Retry dengan **Idempotency-Key yang sama**, isi sama, nonce dan tanda tangan baru. Jeda bertahap (1 mnt, 5 mnt, 30 mnt, 2 jam, 6 jam, lalu harian) |

Daftar kode galat umum mengikuti `docs/INTEGRATION.md` §3.

## 4. Aturan pencatatan di FMS

- Satu kwitansi lunas per `order_id`, seri `LMS-YYYY-NNNNNN` terpisah dari invoice B2B. Tanggal = `paid_at` (WIB). Pelanggan = perusahaan bila diisi, selain itu pembeli.
- Uang masuk ke akun kliring "Saldo Midtrans". Kode akun ditentukan Finance Manager.
- Buku akrual: nilai masuk Pendapatan Diterima di Muka, lalu diakui harian dari `access_start` sampai `access_end` ke akun pendapatan e-learning. Periode ini memenuhi aturan FMS bahwa tiap baris invoice wajib punya periode program (K-3).
- Tanpa PPN. Tanpa faktur pajak.
- Buku kas tidak boleh bergeser (aturan main §2 `RENCANA-AKRUAL.md`). Cara akun kliring ditampilkan di buku kas perlu dipastikan developer FMS memenuhi aturan itu.
- Transaksi bertanggal di bulan yang sudah ditutup ditolak (`PERIOD_CLOSED`) dan muncul di daftar "perlu ditinjau".
- Backfill: transaksi bertanggal lampau (Januari) diterima selama periodenya belum ditutup.

## 5. Tugas LMS (boleh mulai sekarang, tidak butuh FMS)

| # | Tugas |
|---|---|
| L-1 | **Outbox pengiriman.** Tabel antrean berisi payload lengkap per `order_id` (unik). Baris dibuat di transaksi database yang sama saat transaksi menjadi lunas, supaya tidak ada yang hilang. Status pengiriman dicatat **per target** (staging dan produksi terpisah). Flag `FMS_SYNC_ENABLED` bawaan mati: outbox terisi, tidak ada yang dikirim. Halaman admin menampilkan jumlah menunggu, gagal, dan perlu ditinjau. |
| L-2 | **Klien pengirim** FMS1-HMAC-SHA256, kebijakan retry sesuai §3. Checkout tidak boleh terhambat bila FMS mati. |
| L-3 | **Kode produk FMS per kursus** (field baru, format `EL-…`). Kursus tanpa kode tetap bisa dibeli, tetapi transaksinya ditandai "perlu ditinjau". |
| L-4 | **Masa akses:** isi `access_duration_days` = 365 untuk semua kursus yang dijual. Pastikan tidak ada kursus aktif dengan durasi kosong untuk penjualan setelah 1 Jan. Aturan baru tampil di halaman produk dan syarat pembelian. Pembeli lama tidak berubah. |
| L-5 | **Batas Rp 5 juta:** cegah atau tandai pesanan di atas Rp 5.000.000 (termasuk bundle). |
| L-6 | **Uji:** Midtrans sandbox end-to-end, pengiriman ulang idempoten, FMS mati lalu hidup, transaksi gagal tidak membuat baris outbox, perpanjangan akses menghasilkan periode yang benar. |

**Tugas terpisah, bukan prasyarat integrasi:** aturan akses web utama sekarang tanpa batas (E17 di `EnrollmentApiController`). Untuk menerapkan 2 tahun, bagian itu diubah supaya hanya enrollment baru yang berbatas, dan panggilan ulang tidak memperpanjangnya.

## 6. Tugas FMS (dikembangkan di branch terpisah, **jangan di-merge sebelum pembekuan berakhir 5 Jan 2027**)

| # | Tugas |
|---|---|
| F-1 | Scope baru `lms-sales:write` di `src/lib/integration/scopes.ts` bersama endpoint `lms-sales` (pola `machineRoute`). |
| F-2 | Validasi payload, kunci unik `order_id` di database, idempotensi, kode `reason` sesuai §3. |
| F-3 | Kwitansi lunas seri LMS, jurnal kliring dan rencana pengakuan harian sesuai §4. |
| F-4 | Master produk: kode `EL-…`; produk tidak dikenal menghasilkan `PRODUCT_CODE_UNKNOWN`. |
| F-5 | Tinjauan harian berbasis pengecualian: daftar "perlu ditinjau" dan peringatan bila total harian tidak cocok dengan laporan Midtrans. |
| F-6 | Laporan **Penjualan** bulanan (dasar pajak) di samping Pendapatan Diakui. Pantauan omzet kumulatif tahun berjalan terhadap Rp 4,8 M dengan peringatan di 80% (Rp 3,84 M). Pengaturan status PKP dengan tanggal berlaku (faktur kode 08 belum dibangun). |
| F-7 | Uji pola 3 lapis repo (hitung tangan, adversarial/SQL, fuzz dengan oracle), `db:reconcile` bersih, test emas kas tidak berubah. |

## 7. Jadwal

| Kapan | LMS | FMS |
|---|---|---|
| Sampai 22 Des | Kunci kontrak ini | Fokus deploy buku akrual |
| 23 Des sampai 5 Jan (FMS beku) | L-1 sampai L-5, flag kirim mati | Boleh dikembangkan di branch, **tidak di-merge** |
| 6 sampai ±20 Jan | Sambung ke FMS staging, Midtrans sandbox | Merge endpoint, uji di staging |
| Sampai akhir Jan | Mode bayangan 1–2 minggu (LMS produksi ke FMS staging, finance membandingkan dengan laporan Midtrans), lalu nyalakan ke produksi dan kuras outbox sejak 1 Jan | Finance mengecek total harian |

**Batas keras:** backfill Januari selesai sebelum tutup buku Januari.

## 8. Masih terbuka (tidak menahan developer)

1. Akun Midtrans LMS dan web utama sama atau beda (menentukan satu atau dua akun kliring, dan cara memisahkan sumber saat rekonsiliasi).
2. Konfirmasi akuntan: nomor 2 (SAK EMKM, pengakuan selama masa akses) dan perlakuan paket BNSP bila nanti web utama ikut feed.
3. Konsultan pajak: setelah PKP, apakah faktur kode 08 harus per transaksi untuk pembeli perorangan atau boleh digunggung. Pemicu: peringatan omzet 80%.
4. Cek apakah jadwal pembekuan FMS (23 Des sampai 5 Jan) masih berlaku.
5. Aturan akses web utama (2 tahun) sebagai tugas terpisah di LMS.
