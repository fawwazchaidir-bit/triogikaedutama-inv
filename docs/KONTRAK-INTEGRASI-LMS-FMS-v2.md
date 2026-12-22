# Kontrak Integrasi LMS → FMS v2 dan Pembagian Tugas

> **Status:** v2, disusun sesi audit 22 Des 2026 atas keputusan CEO **#125–#133**. Menggantikan draf v1 (`docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md` di branch `claude/jolly-brown-k2zgu0`, 20 Des 2026).
> **Dasar:** keputusan #104–#129 (`BUSINESS-DECISIONS.md`); kontrak integrasi web utama `docs/INTEGRASI-WEB-UTAMA.md` v1.2 (PR #7); `docs/INTEGRATION.md`.
> **Prasyarat FMS:** PR #7 sudah masuk `main`. Pengembangan FMS untuk LMS dimulai di branch terpisah **setelah** itu.

---

## 1. Apa yang berubah dari v1

| Butir v1 | v2 | Keputusan |
|---|---|---|
| Endpoint baru `POST /lms-sales`, scope `lms-sales:write` | **Dibuat dengan format kontrak final LMS** (pengirim LMS tidak diubah), sebagai lapisan penerjemah tipis di atas **mesin integrasi PR #7** (kredensial mesin kedua) | #126 direvisi #133 |
| "Kwitansi lunas" seri LMS | **Invoice terbit + pembayaran penuh** otomatis, seri nomor terpisah `LMS-YYYY-NNNNNN` | #128 |
| Go-live dan backfill Januari **sebelum** tutup buku Januari | Go-live **setelah** tutup buku akrual Januari 2027; backfill hanya untuk bulan yang belum ditutup | #125 |
| Akun kliring "Saldo Midtrans" sendiri | **Satu** akun penampung #108 bersama web utama (akun merchant Midtrans sama) | #127, #130 |
| Pengaturan PKP + pantauan omzet otomatis | **Saklar PKP manual** dengan tanggal berlaku; indikator omzet hanya informasi; saat PKP aktif pesanan web/LMS masuk Pengecualian | #129 |

Yang **tetap** dari v1 (keputusan finance 20 Des, menjadi isi kontrak ini): pemicu = transaksi **lunas di checkout LMS** (bukan `/enroll` dari web utama); transaksi Rp0 tidak dikirim; masa akses **365 hari**; pendapatan diakui harian selama masa akses; tanpa PPN; batas **Rp5.000.000** per pesanan; kode produk `EL-[program]-[level]` per kelas; refund dikerjakan Finance; invoice perusahaan tetap manual dengan merujuk nomor LMS.

---

## 2. Alur

1. Pembeli membayar di checkout LMS (Midtrans). Webhook **server** Midtrans menandai transaksi lunas (#105 berlaku juga untuk LMS).
2. Dalam **transaksi database yang sama**, LMS menulis satu baris antrean kirim (outbox) berisi payload lengkap per `order_id`.
3. Pengirim LMS mengirim ke FMS dengan kredensial mesin LMS (HMAC `FMS1-HMAC-SHA256`, Idempotency-Key `midtrans:<order_id>`).
4. FMS membuat pelanggan (per email, #111), produk `EL-…` (harus sudah dikenal), **invoice terbit** seri LMS dengan satu baris per item, dan **pembayaran penuh** ke akun penampung; semuanya satu transaksi. Status pencocokan settlement = belum dicocokkan (#113).
5. Penolakan bisnis → `422 + reason` → kotak **Pengecualian integrasi** (#107, #123). LMS tidak mengulang; menandai "perlu ditinjau".
6. Finance mengimpor laporan settlement Midtrans harian; pembayaran LMS dicocokkan seperti pembayaran web (#113, #117, #121).

---

## 3. Bentuk pesanan LMS

**#133:** bentuk kiriman, kode respons, dan `reason` mengikuti **kontrak final LMS** yang sudah dibangun pengirim LMS (repo LMS); FMS menyesuaikan diri. Tabel di bawah adalah **isi minimal** yang wajib ada di kontrak LMS itu; kekurangan atau pertentangan dengan keputusan FMS dicatat sebagai usulan, dan yang berlaku keputusan FMS:

| Isi | Aturan |
|---|---|
| Sumber | `lms_checkout` (membedakan dari web utama; menentukan seri nomor `LMS-`) |
| `order_id` Midtrans | Unik; kunci pesanan (satu pesanan = satu invoice) |
| Data Midtrans | `transaction_id`, `transaction_status` (`settlement`/`capture`), `fraud_status` (wajib `accept` untuk `capture`, #113), `payment_type`, `paid_at` (ISO-8601 dengan offset), `gross_amount` |
| Pembeli | nama, email (kunci pelanggan, #111); opsional perusahaan (nama, NPWP) bila dibayar perusahaan |
| Item (≥ 1, bundle) | `product_code` (`EL-…`), judul, harga daftar, diskon, nilai bersih, **`access_start` dan `access_end`** (tanggal kalender WIB; panjang inklusif ≤ 366 hari; perpanjangan = dari habis akses lama sampai habis baru) |
| Konsistensi | Σ nilai bersih item = `gross_amount` dikurangi biaya layanan (bila biaya layanan ditanggung pembeli, kirim terpisah seperti web: `amount + serviceFee = grossAmount`) |

**Penolakan tambahan** (`422 + reason`, masuk Pengecualian; katalog ditambah, bukan diganti): `PRODUCT_CODE_UNKNOWN`, `AMOUNT_OVER_LIMIT` (> Rp5.000.000), `ACCESS_PERIOD_INVALID`, `ITEM_SUM_MISMATCH`. Penolakan yang sudah ada tetap berlaku untuk LMS, termasuk `BOOKS_CLOSED`/periode tertutup, `FRAUD_NOT_ACCEPTED`, `TAX_PROFILE_MISMATCH` (#110/#129).

**Respons dan retry** sama dengan kontrak v1.2: `201` dibuat; `200` kiriman ulang yang sama; `422 + reason` jangan diulang; `401/400` periksa konfigurasi; `429/5xx/timeout` ulangi dengan Idempotency-Key **sama**, isi sama, nonce/tanda tangan baru, jeda bertahap (1 mnt, 5 mnt, 30 mnt, 2 jam, 6 jam, lalu harian).

---

## 4. Tugas LMS (boleh mulai sekarang, tidak menunggu FMS)

| # | Tugas | Selesai bila |
|---|---|---|
| L-1 | **Outbox** per `order_id` (unik), ditulis dalam transaksi yang sama saat lunas; status kirim **per target** (staging/produksi); flag `FMS_SYNC_ENABLED` bawaan **mati**; halaman admin: menunggu, gagal, perlu ditinjau | Transaksi gagal/Rp0 tidak membuat baris; lunas selalu membuat tepat satu baris |
| L-2 | **Klien pengirim** HMAC + kebijakan retry §3; checkout tidak terhambat bila FMS mati | Uji FMS mati → hidup: terkirim tanpa duplikat |
| L-3 | **Kode produk FMS per kursus** `EL-[program]-[level]` (#131; angka level = yang tertulis di admin web utama, termasuk Demi Chef); kursus tanpa kode tetap bisa dibeli tetapi pesanannya "perlu ditinjau" | Daftar final (kode, judul, level) dilampirkan untuk dibuat Finance di FMS |
| L-4 | **Masa akses 365 hari** untuk semua kursus yang dijual; tampil di halaman produk dan syarat pembelian; pembeli lama tidak berubah | Tidak ada kursus aktif berdurasi kosong |
| L-5 | **Batas Rp5.000.000** per pesanan (termasuk bundle): dicegah di checkout | Uji bundle di atas batas ditolak |
| L-6 | **Webhook server Midtrans** sebagai satu-satunya pemicu lunas (bukan callback browser); teruskan `fraud_status` | Bukti di staging disaksikan Alfina (#105) |
| L-7 | **Uji**: sandbox end-to-end, kirim ulang idempoten, perpanjangan akses, bundle, `capture` + `challenge` tidak dikirim | Laporan uji dilampirkan |

Tugas terpisah, bukan prasyarat: aturan akses web utama (2 tahun, E17 `EnrollmentApiController`).

---

## 5. Tugas FMS (branch terpisah setelah PR #7 masuk `main`; satu PR, diaudit sebelum merge)

| # | Tugas |
|---|---|
| F-1 | Endpoint `POST /api/integration/v1/lms-sales` (`machineRoute`, HMAC, Idempotency-Key) dengan **format kontrak final LMS**; kredensial mesin LMS (pengguna sistem sendiri, scope khusus LMS); seri nomor invoice `LMS-` |
| F-2 | Lapisan penerjemah `lms-sales` → mesin PR #7 (multi-item, masa akses per item); endpoint web utama v1.2 **tidak berubah**; selisih kontrak LMS vs keputusan FMS dicatat di `USULAN-KEPUTUSAN.md` sebelum dikodekan |
| F-3 | Kode produk `EL-` dicadangkan seperti `WEB-` (staf tidak bisa membuat/mengubah); produk `EL-` dibuat Finance, bukan otomatis; tidak dikenal → `PRODUCT_CODE_UNKNOWN` |
| F-4 | Periode program per baris = masa akses item; pengakuan harian lewat mesin akrual yang ada |
| F-5 | Penolakan tambahan §3 masuk katalog alasan dan kotak Pengecualian; batas Rp5.000.000 |
| F-6 | Pencocokan settlement mengenali pembayaran LMS dalam **impor harian yang sama** dengan web (#130); lonceng/ringkasan menyebut sumber |
| F-7 | **#129:** saklar status PKP manual dengan tanggal berlaku (Administrator, diaudit, tidak otomatis); indikator omzet kumulatif tahun berjalan vs Rp4,8 M dengan peringatan 80% (informasi saja); laporan **Penjualan** bulanan (dasar pajak) di samping Pendapatan Diakui |
| F-8 | Uji pola 3 lapis repo + mutan; test emas kas tidak berubah; `db:reconcile` bersih; perubahan tabel/test lama hanya lewat usulan bernomor (#98a, #119) |

---

## 6. Jadwal

| Kapan | LMS | FMS | Finance/Admin |
|---|---|---|---|
| 23 Des – 5 Jan (pembekuan `main`) | L-1 … L-7, flag kirim mati | — (PR #7 menunggu merge) | Akun merchant sama: terkonfirmasi (#130) |
| 6 – 20 Jan | Sambung ke FMS staging bila F-1…F-8 siap | Deploy PR #5/#6 (prioritas). PR #7 merge setelah stabil; lalu F-1…F-8 di branch | Finance membuat produk `EL-` dari daftar final L-3 (#131) |
| Setelah tutup buku Januari | Mode bayangan 1–2 minggu (LMS produksi → FMS staging) | PR LMS diaudit & di-merge | Bandingkan total harian dengan laporan Midtrans |
| Go-live (#125) | Nyalakan ke produksi; kirim antrean untuk bulan yang belum ditutup | Kredensial LMS aktif dengan tanggal go-live | Pencocokan harian berjalan (Alfina, cadangan Elva) |

Penjualan LMS Januari (sebelum go-live) dicatat Finance secara manual atau dikirim dari antrean sesudah go-live hanya bila bulannya belum ditutup. Pilihan dicatat Finance Manager di SOP sebelum 31 Jan 2027.

---

## 7. Masih terbuka

1. ~~Fakta akun merchant Midtrans LMS vs web (#127)~~ → **sama, satu akun penampung (#130)**.
2. Konfirmasi akuntan atas pengakuan selama masa akses (SAK EMKM), bersama pengesahan 15 Jan 2027 (#96).
3. Perlakuan PPN setelah PKP (dibebaskan atau tidak, faktur kode 08, digunggung atau per transaksi), atas saran konsultan pajak, sebelum saklar PKP dinyalakan. Sementara itu berlaku #129 (dikonfirmasi ulang CEO 22 Des 2026); konsultasi belum dimulai — disarankan sebelum omzet mencapai Rp3,84 M.
4. ~~Daftar kode produk `EL-`~~ → skema disetujui (#131); angka level mengikuti admin web utama; daftar final dilampirkan di L-3.
