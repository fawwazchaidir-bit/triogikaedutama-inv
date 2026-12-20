# Integrasi Web Utama → FMS: invoice otomatis dari pembayaran Midtrans

> **Status: v1.0 — fase 1 terimplementasi di FMS** (revisi 2026-12-19).
> Kontrak ini sudah **disetujui pemilik**, termasuk sembilan pertanyaan terbuka di §14 (semuanya sesuai usulan). Sisi FMS sudah dibangun dan diuji
> (`tests/integration/participant-payments*.test.ts`, `integration-exceptions*.test.ts`, `integration-settings.test.ts`, `web-customers.test.ts`,
> `system-user.test.ts`, E2E `integration-exceptions.spec.ts`). **Sisi web utama (`web-trilogika-utama`) belum dibangun** — §9 tetap berupa tanggung jawab
> yang diusulkan, dan repositori web tidak diubah.
> Dokumen ini adalah acuan yang **berlaku**: setiap aturan di §6 dan setiap error di §7 punya tes. Mengubah kontrak = merevisi dokumen ini (naikkan versi)
> **lebih dulu**, baru kode. Perbedaan antara draf v0.1 dan kenyataan dirangkum di §15; yang belum ada di §16; panduan uji untuk tim web di §17.
>
> Dasar teknis yang dipakai: lapisan integrasi mesin-ke-mesin FMS (`docs/INTEGRATION.md`, `machineRoute`, HMAC `FMS1-HMAC-SHA256`, `Idempotency-Key`, scope).
> Keputusan bisnis: `docs/BUSINESS-DECISIONS.md` nomor 88. Daftar endpoint: `docs/API.md`. Klien contoh: `docs/examples/fms-client.php`, `docs/examples/fms-client.mjs`.
> Panduan operasional Finance & Administrator: Panduan Finance Manager (Bab "Pengecualian Integrasi") dan Panduan Administrator (Bab "Integrasi dengan Sistem Lain").

---

## 1. Keputusan pemilik (sudah final)

| # | Keputusan | Konsekuensi teknis (sebagaimana terimplementasi) |
|---|-----------|--------------------|
| 1 | **Invoice terbit otomatis**, tanpa persetujuan Finance. Finance mendapat **laporan pengecualian** (hal yang gagal/ditolak). | Endpoint membuat _dan_ menerbitkan invoice dalam satu transaksi. Penolakan bisnis disimpan di kotak masuk **Pengecualian integrasi** (§8.4) beserta lonceng & notifikasi desktop. |
| 2 | Dibuat **akun FMS "Midtrans (dalam penyelesaian)"**. Pembayaran masuk ke akun ini; saat Midtrans mencairkan ke BCA, Finance mencatat **Transfer** akun Midtrans → BCA. | Kredensial integrasi punya pengaturan **Akun penerima pembayaran** dan **Tanggal go-live** (§8.5). Pencairan = fase 3 (§16). |
| 3 | **Biaya layanan Midtrans (admin fee) tidak dicatat di FMS.** Hanya nominal program. Selisih kecil dibereskan saat pencairan. | `payment.amount` = nominal program (tanpa biaya layanan). `serviceFee` dan `grossAmount` hanya disimpan sebagai informasi/rekonsiliasi (`payments.externalMeta`). |
| 4 | **Tanpa PPN** (non-PKP). | Produk dan baris invoice tanpa konfigurasi pajak; tidak ada baris pajak. Bila kelak PKP → perubahan kontrak versi baru. |
| 5 | **Satu pelanggan per peserta**, kunci unik = **email** (huruf kecil). | Pelanggan asal web diidentifikasi `(web-utama, email)`, bukan nama+kota (§8.2). |
| 6 | **Hanya pesanan online berbayar setelah tanggal go-live.** Pesanan gratis, manual, dan data lama/migrasi **tidak** dibuatkan invoice. | Filter ada di web (kirim) **dan** di FMS (tolak bila `paidAt` sebelum go-live: `BEFORE_GO_LIVE`). Pelunasan manual → fase 2. |

---

## 2. Alur ringkas (fase 1)

```
Peserta daftar & bayar (Midtrans, rekening BCA)
        │
        ▼
Web utama: webhook Midtrans → re-fetch status → PembayaranService::catatDariMidtrans (SUDAH ADA)
        │  commit DB sukses
        ▼
Web utama: tulis baris OUTBOX (event "pembayaran peserta")            ← baru, di web (BELUM dibangun)
        │  command terjadwal mengirim (retry dengan backoff)
        ▼
FMS  POST /api/integration/v1/participant-payments                    ← TERIMPLEMENTASI
        │  satu transaksi: upsert pelanggan + produk → buat & terbitkan invoice
        │                  → catat pembayaran ke akun penerima kredensial
        │  ditolak aturan pembukuan? → kotak masuk "Pengecualian integrasi" (Finance memperbaiki → Proses ulang)
        ▼  201/200 {invoice, payment, customer, created}
Web utama: GET …/participant-payments/{orderId}/pdf                   ← TERIMPLEMENTASI (sisi FMS)
        ▼
Web utama: kirim email ke peserta (lampiran PDF)                      ← baru, di web (BELUM dibangun)
          • DP    → INVOICE (menampilkan "Pembayaran diterima / Sisa Tagihan")
          • Lunas → KWITANSI (watermark LUNAS)
```

Jaminan desain:

- **Pendaftaran & konfirmasi pembayaran peserta tidak pernah menunggu FMS.** FMS mati = invoice tertunda, bukan peserta gagal daftar.
- **Satu pembayaran terverifikasi = paling banyak satu pencatatan di FMS** (idempotensi berlapis: `Idempotency-Key` + kunci alami `externalId` + kunci penasihat database per pesanan).
- **Invoice FMS tidak pernah ditulis ulang** setelah terbit (snapshot immutable — aturan FMS yang sudah ada).
- **Penolakan bisnis tidak menghilangkan uang peserta:** payload lengkap tersimpan di kotak masuk pengecualian sampai Finance memprosesnya ulang atau menandainya selesai.

---

## 3. Prinsip kontrak

1. **Rupiah = bilangan bulat** (tanpa desimal/pemisah ribuan), semua nominal ≥ 0; nominal pembayaran (`amount`) dan total tagihan (`totalBill`) harus > 0.
2. **Waktu = ISO-8601 dengan offset** (`2027-01-10T14:03:22+07:00`). Tanggal invoice dan tanggal pembayaran FMS = tanggal `paidAt` di zona **Asia/Jakarta**.
3. **JSON UTF-8**, `Content-Type: application/json`, badan ≤ 1 MB. Field yang tidak dikenal di badan permintaan diabaikan.
4. **Event, bukan perintah CRUD**: web melaporkan fakta ("pembayaran X sebesar Y sudah terverifikasi"); FMS memutuskan pembukuannya.
5. **Data pribadi minimal**: hanya nama, email, (opsional) telepon & instansi. Tidak ada tanggal lahir/KTP/alamat.
6. **Bahasa pesan error**: Indonesia (konsisten dengan FMS); kode mesin (`reason`) berbahasa Inggris huruf besar, stabil, tidak berubah antar versi.
7. **Versi**: path `/api/integration/v1`. Perubahan yang merusak → `v2`; penambahan field opsional tidak menaikkan versi (web wajib mengabaikan field tak dikenal di respons).

---

## 4. Autentikasi, scope, dan batas

Memakai lapisan yang **sudah ada** (`docs/INTEGRATION.md`):

- Header: `X-FMS-Key`, `X-FMS-Timestamp`, `X-FMS-Nonce`, `X-FMS-Signature` (HMAC-SHA256 atas string kanonik termasuk sha256 badan), toleransi jam ±300 dtk, nonce sekali pakai, daftar IP yang diizinkan, rate limit per kredensial.
- Scope (`src/lib/integration/scopes.ts`):
  - `participant-payments:write` — dipakai `POST`.
  - `participant-payments:read` — dipakai `GET` status & PDF (label: "Website: membaca status & PDF invoice/kwitansi pembayaran peserta").
  Kredensial web utama diberi **kedua** scope. Kredensial hanya-baca tidak dapat `POST` (403), dan sebaliknya.
- Metode penulis wajib header `Idempotency-Key` (8–128 karakter `[A-Za-z0-9_.:-]`).
  **Nilai yang disepakati:** `wp:<payment.externalId>` untuk percobaan pertama dan **semua** retry otomatis (mis. `wp:midtrans:9b1f…-uuid`, 48 karakter); `wp:<externalId>:r<n>` (n = 2, 3, …) untuk **kirim ulang setelah kegagalan bisnis yang sudah diperbaiki**.
  Karena `externalId` boleh sampai 200 karakter sementara kunci maksimal 128, web wajib menjaga `externalId` cukup pendek (bentuk `midtrans:<uuid>` aman) dan hanya berisi karakter yang diizinkan kunci.
  **Perilaku (diverifikasi di `machine-route.ts` dan tes):**
  - Kunci sama + badan sama → jawaban **tersimpan apa adanya** (status asli, mis. `201`, dan badan beku) + header `Idempotent-Replay: true`, tanpa menjalankan ulang. Angka `paid`/`balance` di badan itu adalah foto saat itu; keadaan terkini lewat `GET`.
  - Kunci sama + badan beda → `422 IDEMPOTENCY_KEY_REUSED`. Sedang diproses → `409 IDEMPOTENCY_IN_PROGRESS` (+`Retry-After`).
  - Hasil handler — **termasuk semua error bisnis 4xx** — disimpan selama 7 hari dan diputar ulang untuk kunci yang sama. Setelah penyebab penolakan diperbaiki (mis. Finance membuka periode), mengirim ulang dengan kunci **yang sama** hanya memutar error lama; wajib pakai kunci baru (`…:r2`). Ini juga berlaku untuk `CONCURRENT_DUPLICATE` (§7). Keamanan tetap terjaga karena dedupe kunci alami `externalId` (§6 langkah 3).
  - Hanya galat tak terduga (5xx) yang membebaskan kunci untuk dicoba ulang dengan kunci yang sama.
- Satu kredensial khusus integrasi ini (nama yang disarankan "Web Utama — pembayaran peserta"), IP allowlist = IP server web utama. Rahasia hanya di `.env` web (`FMS_KEY_ID`, `FMS_SECRET`) — **tidak pernah** di repo/log.

Contoh klien sudah ada: `docs/examples/fms-client.php` (cocok untuk Laravel) dan `fms-client.mjs`. Contoh pemakaian ujung ke ujung: §17.

---

## 5. Endpoint

Semua di bawah `https://<host-fms>/api/integration/v1`. Respons sukses dibungkus `{ "data": … }`; respons error `{ "error": { "code", "message", "fieldErrors?", "reason?" } }`.

### 5.1 `POST /participant-payments` — laporkan satu pembayaran terverifikasi

Scope: `participant-payments:write` · Idempotency-Key: wajib.

**Permintaan**

```jsonc
{
  "registration": {
    "orderId": "9b1f2c1e-3a45-4c0e-9d3b-0f6a7e1b2c3d",   // PesanProgram.uuid — kunci pendaftaran (1 pendaftaran = 1 invoice)
    "registeredAt": "2027-01-10T13:58:41+07:00",           // opsional (informasi)
    "participant": {
      "name": "Budi Santoso",                              // wajib, 2–150 karakter
      "email": "budi@example.com",                         // wajib, valid; dinormalisasi huruf kecil → kunci pelanggan
      "phone": "08123456789",                              // opsional
      "institution": "PT Maju Jaya"                        // opsional
    },
    "program": {
      "id": 17,                                            // id_program di web → kode produk FMS "WEB-17"
      "title": "Training of Trainers BNSP",                // wajib
      "scheduleId": 42,                                    // program_schedule_id (opsional bila program tanpa jadwal)
      "scheduleStart": "2027-02-15",                       // opsional (YYYY-MM-DD)
      "scheduleEnd": "2027-02-19"                          // opsional
    },
    "pricing": {
      "programPrice": 3500000,                             // harga program sebelum diskon
      "discountAmount": 250000,                            // 0 bila tidak ada
      "promoCode": "ALUMNI25",                             // opsional (informasi)
      "totalBill": 3250000                                 // = programPrice − discountAmount (FMS memverifikasi)
    }
  },
  "payment": {
    "externalId": "midtrans:9b1f2c1e-3a45-4c0e-9d3b-0f6a7e1b2c3d", // unik per pembayaran; = ledger web (midtrans_order_id)
    "kind": "dp",                                          // "dp" | "penuh"   ("pelunasan" = fase 2, ditolak KIND_NOT_SUPPORTED)
    "amount": 1000000,                                     // nominal PROGRAM yang diterima, TANPA biaya layanan
    "serviceFee": 4440,                                    // biaya layanan Midtrans yang dibayar peserta (informasi)
    "grossAmount": 1004440,                                // amount + serviceFee = yang dicharge Midtrans
    "method": "bank_transfer",                             // payment_type Midtrans
    "paidAt": "2027-01-10T14:03:22+07:00",                 // waktu settlement/capture terverifikasi
    "source": "midtrans",                                  // fase 1 hanya "midtrans"
    "midtrans": {
      "orderId": "9b1f2c1e-3a45-4c0e-9d3b-0f6a7e1b2c3d",
      "transactionId": "b6c1…",
      "transactionStatus": "settlement"                    // "settlement" | "capture"
    }
  }
}
```

Aturan field (pelanggaran → `422 VALIDATION` dengan `fieldErrors` berpath titik, mis. `registration.participant.email`, tanpa `reason`, tidak masuk kotak pengecualian):

| Field | Aturan |
|-------|--------|
| `registration.orderId` | UUID (huruf besar dinormalkan ke kecil). Kunci pesanan: satu pesanan = satu invoice |
| `participant.name` | 2–150 karakter; spasi/baris baru berurutan dilipat menjadi satu spasi; disimpan maksimal 160 karakter |
| `participant.email` | valid, ≤ 200 karakter, dinormalisasi huruf kecil |
| `participant.phone` | opsional. Dipakai hanya bila lolos pola telepon FMS (5–30 karakter dari angka, `+ ( ) - . /` dan spasi); selain itu **dibuang diam-diam** (pesanan berbayar tidak digagalkan) |
| `participant.institution` | opsional, ≤ 300 karakter; disimpan sebagai catatan internal pelanggan ("Instansi: …") |
| `program.id` | bilangan bulat positif; membentuk kode produk `WEB-<id>` |
| `program.title` | 1–1000 karakter (nama produk dipotong 160) |
| `program.scheduleStart` / `scheduleEnd` | opsional, `YYYY-MM-DD` valid |
| `pricing.programPrice`, `discountAmount` | bilangan bulat ≥ 0 |
| `pricing.totalBill` | bilangan bulat > 0 |
| `payment.externalId` | 1–200 karakter, tanpa spasi; **kunci alami** pembayaran (unik) |
| `payment.kind` | `dp` · `penuh` · `pelunasan` |
| `payment.amount` | bilangan bulat > 0 |
| `payment.serviceFee`, `grossAmount` | ≥ 0; wajib `grossAmount == amount + serviceFee` |
| `payment.method` | `payment_type` Midtrans: 1–40 karakter dari `A-Z a-z 0-9 _ . -` |
| `payment.paidAt` | ISO-8601 **dengan offset** |
| `payment.source` | harus `midtrans` |
| `midtrans.orderId`, `transactionId` | 1–100 karakter; `transactionStatus` ∈ `settlement` · `capture` |

Label metode di FMS (`payments.method`, `invoices.paymentMethod`): `bank_transfer`/`echannel` → "Midtrans – Transfer Bank", `qris` → "Midtrans – QRIS", `gopay` → "Midtrans – GoPay", `shopeepay`, `credit_card` ("Kartu Kredit"), `cstore` ("Gerai Retail"), `akulaku`, `dana`, `kredivo`; jenis yang belum dikenal tetap diterima apa adanya (`Midtrans – <payment_type>`, maksimal 40 karakter).

**Respons sukses**

- `201 Created` — pembayaran baru dicatat (dan invoice dibuat bila ini event pertama untuk `orderId`).
- `200 OK` — `externalId` sudah pernah dicatat dengan isi sama; tidak ada yang berubah (`created.*` semua `false`). Muncul bila **kunci idempotensi baru** menabrak `externalId` yang sudah tercatat. (Replay dengan kunci yang sama tetap memutar status asli, mis. `201`.)

Web memperlakukan `200` dan `201` sebagai sukses yang sama.

```jsonc
{
  "data": {
    "invoice": {
      "id": "…uuid…",
      "number": "00457",                         // nomor resmi FMS, mengikuti format penomoran yang dikonfirmasi Administrator
      "status": "ISSUED",
      "documentType": "INVOICE",                 // "INVOICE" (belum lunas) | "KWITANSI" (lunas)
      "paymentStatus": "PARTIAL",                // "UNPAID" | "PARTIAL" | "PAID"  (POST: PARTIAL atau PAID)
      "issuedAt": "2027-01-10",                  // = tanggal invoice (tanggal paidAt di WIB), BUKAN waktu sistem menerbitkan
      "dueDate": "2027-01-10",
      "total": 3250000,
      "paid": 1000000,
      "balance": 2250000
    },
    "payment": { "id": "…uuid…", "externalId": "midtrans:9b1f…", "amount": 1000000, "paidAt": "2027-01-10T14:03:22+07:00" },
    "customer": { "id": "…uuid…", "name": "Budi Santoso", "email": "budi@example.com" },
    "created": { "invoice": true, "payment": true, "customer": true, "product": true }
  }
}
```

Catatan: `paid`/`balance` di respons POST adalah keadaan sesaat setelah pencatatan; pakai `GET` untuk keadaan terkini. `invoice.status` dapat `CANCELLED` pada `GET` bila Finance membatalkan invoice (saldo 0).

**Contoh respons error** (`422`, jenis dan nominal tidak cocok):

```json
{ "error": { "code": "VALIDATION", "message": "Jenis 'penuh' harus sama dengan total tagihan Rp 3.250.000.", "fieldErrors": { "payment.kind": "Tidak sesuai nominal" }, "reason": "KIND_MISMATCH" } }
```

### 5.2 `GET /participant-payments/{orderId}` — status ringkas

Scope `participant-payments:read`. `orderId` harus UUID (`422` bila bukan). `404 NOT_FOUND` (`reason: INVOICE_NOT_FOUND`) bila belum ada invoice untuk `orderId`. Tidak menulis audit.

```jsonc
{
  "data": {
    "invoice": { /* objek yang sama seperti §5.1: id, number, status, documentType, paymentStatus, issuedAt, dueDate, total, paid, balance */ },
    "payments": [
      { "id": "…uuid…", "externalId": "midtrans:9b1f…", "amount": 1000000, "paymentDate": "2027-01-10", "paidAt": "2027-01-10T14:03:22+07:00", "reversed": false }
    ],
    "lastChangedAt": "2026-12-19T16:31:05.064Z"
  }
}
```

`payments[]` memuat baris pembayaran (bukan baris pembalikan/refund), termasuk pembayaran yang dicatat manual oleh Finance di FMS — untuk itu `externalId` dan `paidAt` bernilai `null`. `reversed: true` bila Finance membalikkan pembayaran itu; `paid`/`balance`/`paymentStatus` pada `invoice` selalu mengikuti buku terkini (bisa kembali `UNPAID`/`PARTIAL`). Dipakai web untuk rekonsiliasi dan menampilkan status "invoice tertunda/terbit" di panel admin — dan, setelah Finance menekan **Proses ulang**, untuk mengetahui bahwa pesanan sudah berhasil dicatat (§9).

### 5.3 `GET /participant-payments/{orderId}/pdf` — ambil PDF terkini

Scope `participant-payments:read`. **Format: JSON dengan PDF base64** (lapisan mesin hanya menjawab JSON).

```jsonc
{
  "data": {
    "filename": "Invoice_00457_Budi_Santoso.pdf",   // konvensi FMS: Invoice_<no>_<nama>.pdf; bila lunas Kwitansi_<no>_<nama>.pdf
    "contentType": "application/pdf",
    "documentType": "INVOICE",                      // "INVOICE" | "KWITANSI"
    "invoiceNumber": "00457",
    "paymentStatus": "PARTIAL",                     // "UNPAID" | "PARTIAL" | "PAID"
    "sha256": "…hex…",                              // hash byte PDF (hex), untuk verifikasi setelah decode
    "paidAsOf": 1000000,                            // nilai terlunasi menurut buku yang dipakai saat PDF dibuat
    "contentBase64": "JVBERi0x…"
  }
}
```

- PDF **mencerminkan keadaan saat diminta** (judul berubah menjadi KWITANSI + watermark LUNAS ketika lunas; kembali INVOICE bila pembayaran dibalik). Web wajib mengambil ulang setelah **setiap** pembayaran baru; jangan menyimpan PDF lama sebagai "terbaru".
- Dokumen identik dengan yang dilihat pengguna FMS (jalur sistem memakai inti penyusun dokumen yang sama, tanpa pemeriksaan peran manusia). Nama file memakai nama pelanggan yang dibersihkan menjadi huruf/angka (nama tanpa huruf Latin menghasilkan `Invoice_<no>_.pdf`).
- Alternatif (ditunda): respons biner `application/pdf` bila nanti `machineRoute` mendukung badan biner.

### 5.4 Dicadangkan untuk fase 2 (BELUM diimplementasi)

| Endpoint | Tujuan |
|----------|--------|
| `POST /participant-payments` dengan `payment.kind = "pelunasan"` (+ `source: "manual"`) | pelunasan yang dicatat admin di web. Saat ini `pelunasan` ditolak `422 KIND_NOT_SUPPORTED` |
| `POST /participant-payments/{orderId}/refunds` | refund Midtrans/manual |
| `POST /participant-payments/{orderId}/payments/{externalId}/void` | pembayaran dibatalkan (`void` di ledger web) |
| `POST /participant-payments/{orderId}/cancel` | pendaftaran dibatalkan → invoice dibatalkan (hanya bila total terbayar 0 setelah refund) |

---

## 6. Aturan pemrosesan di FMS (semua dalam **satu transaksi**)

**Urutan pemeriksaan** (gagal di langkah mana pun → tidak ada yang tersimpan — pelanggan, produk, invoice, nomor, pembayaran, dan audit layanan ikut batal; yang tersisa hanya audit penolakan mesin dan, untuk alasan tertentu, catatan pengecualian §8.4, keduanya ditulis **setelah** rollback):

0. **Lapisan mesin:** tanda tangan, jam, nonce, IP, scope, batas laju, `Idempotency-Key`.
1. **Skema:** bentuk, bilangan bulat, `grossAmount == amount + serviceFee`, `totalBill > 0`, `amount > 0` → `422` + `fieldErrors` (tanpa `reason`).
2. **Pemeriksaan tanpa database:** `totalBill ≠ programPrice − discountAmount` → `422 PRICE_MISMATCH`; `kind = pelunasan` → `422 KIND_NOT_SUPPORTED`.
3. **Serialisasi & dedupe kunci alami:** mengambil kunci penasihat per pesanan (`wp-order:<orderId>`) sehingga dua event satu pesanan (DP + pelunasan) atau dua pengiriman ganda diproses berurutan. Bila `externalId` sudah tercatat: isi sama (pesanan, nominal, `paidAt`, id transaksi) → **`200`** dengan data yang tersimpan (dan menutup pengecualian `OPEN` untuk `externalId` itu); isi beda → `422 EXTERNAL_ID_REUSED`. Pemeriksaan ini sengaja **di depan** langkah 4–9 agar kiriman ulang pembayaran yang sudah tercatat tetap `200` walau buku sudah ditutup atau akun dinonaktifkan sesudahnya.
4. Kredensial punya **akun penerima** aktif **dan** **tanggal go-live** → bila tidak: `409 ACCOUNT_NOT_CONFIGURED`.
5. Tanggal `paidAt` (WIB) ≥ tanggal go-live (00:00 WIB) → bila tidak: `422 BEFORE_GO_LIVE`.
6. `paidAt` tidak lebih dari 5 menit di depan jam server FMS → bila tidak: `422 PAID_AT_IN_FUTURE`. Selisih jam ≤ 5 menit yang melewati tengah malam dijepit ke hari ini (pembukuan tidak pernah bertanggal masa depan).
7. Penomoran invoice sudah dikonfirmasi Administrator → bila tidak: `409 NUMBERING_NOT_CONFIRMED`.
8. Tanggal pembayaran tidak berada di periode **buku tertutup** → bila tidak: `409 BOOKS_CLOSED`. (Penutupan buku yang terjadi di sela transaksi ditangkap trigger database dan diterjemahkan ke `BOOKS_CLOSED` yang sama, bukan 500.)
9. Tanggal pembayaran **sesudah** tanggal saldo awal akun penerima → bila tidak: `409 ACCOUNT_OPENING_DATE`.
10. **Invoice pesanan ini sudah ada?**
    - **Ya:** data pendaftaran harus sama dengan yang tersimpan (total tagihan, harga program, diskon, program, email) → bila tidak: `422 REGISTRATION_MISMATCH` (+`differences`). Invoice berstatus dibatalkan → `409 INVOICE_CANCELLED`. Lalu nominal vs sisa tagihan (di bawah).
    - **Belum:** nominal diperiksa terhadap `totalBill` **sebelum** ada yang dibuat; lalu pelanggan, produk, invoice dibuat dan diterbitkan. Nomor invoice berikutnya (menurut pengaturan penomoran, pada cakupan tanggal invoice) harus belum dipakai invoice lain → bila sudah: `409 INVOICE_NUMBER_COLLISION` (mis. penghitung mulai lagi dari 1 pada pergantian tahun/bulan dengan format tanpa token tahun/bulan, atau nomor berikutnya diatur mundur). Total hasil hitung FMS harus `== totalBill` (hitungan baris yang ditolak, mis. diskon melebihi harga, diperlakukan sama) → bila tidak: `422 PRICE_MISMATCH`, dan semuanya di-rollback.
11. **Jenis & nominal:** `amount` melebihi sisa tagihan → `422 OVERPAYMENT`. `kind = penuh` ⇒ belum ada pembayaran aktif **dan** `amount == total`; `kind = dp` ⇒ `amount < sisa`; selain itu `422 KIND_MISMATCH`.
12. Pembayaran dicatat; invoice, pelanggan, produk, dan audit ditulis; pengecualian `OPEN` untuk `externalId` ini (bila ada) ditutup `RESOLVED`.

Kondisi tak terduga di database yang mungkin kalah balapan dengan pra-cek diterjemahkan, bukan dilempar sebagai 500 (yang akan diulang web tanpa akhir): pelanggaran kunci unik pada kunci alami dibaca ulang di luar transaksi → isi sama `200`, isi beda `EXTERNAL_ID_REUSED`, tidak ditemukan `409 CONCURRENT_DUPLICATE` (sementara, §7). Pelanggaran kunci unik pada **nomor invoice** (nomor berikutnya baru bentrok di sela proses, lolos dari pemeriksaan di langkah 10) diterjemahkan ke `409 INVOICE_NUMBER_COLLISION` yang sama dengan pemeriksaan di muka — bukan `CONCURRENT_DUPLICATE`, karena mengirim ulang tidak akan menolong sampai Administrator memperbaiki penomoran. Pelanggaran kunci unik lain di luar dugaan tidak disamarkan: tetap galat tak terduga `5xx`.

**Pelanggan** — cari `(web-utama, email huruf kecil)` di bawah kunci penasihat `web-customer:<email>`:
- ada → pakai; nama **tidak** ditimpa (nama di invoice lama tidak berubah) — perbedaan nama dicatat di audit mesin (`customerNameDiffers`). Pelanggan yang diarsipkan **diaktifkan kembali otomatis** (+audit `customer.unarchive`) agar pesanan berbayar tidak gagal.
- tidak ada → buat (nama, email, telepon bila sah, instansi → catatan internal, kota kosong). Keunikan nama+kota hanya berlaku untuk pelanggan manual (§8.2).

**Produk** — kode `WEB-<program.id>` di bawah kunci penasihat `web-product:<id>`: dibuat bila belum ada (nama = judul program, satuan "Peserta", harga bawaan = `programPrice`, kategori "Web Utama", tanpa pajak). Bila sudah ada hanya **nama dan harga bawaan** yang mengikuti web (invoice lama tidak berubah — snapshot); produk yang diarsipkan diaktifkan kembali. Setiap perubahan tercatat di audit (`product.create`/`product.update`).

**Invoice** (hanya pada event pertama per `orderId`):
- Tanggal invoice = tanggal `paidAt` (WIB); **jatuh tempo = tanggal yang sama** (termin 0, hari kalender). `reference` = `orderId`; metode pembayaran = label metode (§5.1); `externalSource = web-utama`, `externalRef = orderId`.
- **Satu baris**: produk `WEB-<id>`; deskripsi = `"<program.title> — Peserta: <nama> — Jadwal: <mulai>–<selesai>"` (tanggal ringkas Indonesia, mis. "15 Feb 2027–19 Feb 2027"; satu tanggal bila hanya satu/sama; bagian jadwal dihilangkan bila tidak ada; maksimal 3000 karakter), jumlah 1, satuan "Peserta", harga satuan = `programPrice`, diskon = `discountAmount`, **tanpa pajak**.
- **DP-saat-terbit tidak dipakai** (`downPayment = 0`): pembayaran web dicatat sebagai pembayaran biasa, bukan DP invoice.
- Langsung `ISSUED` (keputusan #1) dalam transaksi yang sama. Snapshot perusahaan (logo/cap/TTD/penandatangan/catatan pembayaran) dan blok rekening (rekening default yang aktif) diambil **saat terbit** — lihat prasyarat §11.
- Event berikutnya untuk `orderId` yang sama **tidak** mengubah invoice (langkah 10).

**Pembayaran**:
- Baris pembayaran biasa (`entryType = PAYMENT`) ke akun penerima kredensial; tanggal = tanggal `paidAt` (WIB); `reference` = id transaksi Midtrans; `externalSource/externalRef = web-utama / externalId`; dibuat oleh **pengguna sistem** kredensial (§8.3). Tidak bertanda DP (`isDownPayment = false`) — jenis asli (`dp`/`penuh`), `paidAt`, `serviceFee`, `grossAmount`, metode, sumber, data Midtrans, dan `promoCode` tersimpan di `payments.externalMeta`.
- **Tanpa bukti file** (pembayaran terverifikasi Midtrans adalah buktinya; aturan bukti DP #63 hanya untuk DP yang ditagih staf saat terbit). Tanpa PPh dipotong, tanpa PPN.
- **Kunci (akun, nominal) bersama semua pintu uang masuk** diambil, tetapi pemeriksaan "penerimaan serupa" **tidak pernah menolak**: bila ada entri kas masuk yang mirip (akun & nominal sama, ±7 hari), pembayaran **tetap dicatat** dengan penanda `duplicateOverrideReason = "AUTO: pembayaran web-utama terverifikasi <transactionId>; mirip entri kas <id>"` dan tercatat di audit — Finance dapat meninjaunya. Pembayaran serupa pada invoice yang sama diabaikan (kunci alami `externalId` lebih kuat).
- Efek pembukuan (basis kas FMS): `Dr akun penerima ("Midtrans (dalam penyelesaian)") / Cr 4-1100 Pendapatan Jasa` sebesar `amount`. Menerbitkan invoice sendiri tidak menjurnal apa pun.

**Dampak pada dokumen**: invoice dengan `paid < total` → judul INVOICE + "Pembayaran diterima / Sisa Tagihan"; `paid == total` → KWITANSI + LUNAS.

**Audit** (§8.8): tiap pemrosesan menulis audit mesin (`integration.participant-payment.recorded` / `.duplicate` / `.rejected`) atas nama `api:<keyId>` berisi `requestId`, `orderId`, `externalId`, `invoiceId`, ditambah audit layanan biasa (`customer.create`, `product.create`, `invoice.create_draft`, `invoice.issue`, `payment.record`) atas nama pengguna sistem. Permintaan `GET` tidak mengaudit.

---

## 7. Katalog error

Bentuk: `{ "error": { "code": "<KODE-FMS>", "message": "…", "reason": "<SUBKODE>", "fieldErrors": {…} } }`. Kolom **Pengecualian** = apakah penolakan itu masuk kotak masuk Finance (§8.4).

| HTTP | `code` | `reason` | Arti | Pengecualian | Sifat → tindakan web |
|------|--------|----------|------|:-:|----------------------|
| 400 | `BAD_REQUEST` / `IDEMPOTENCY_*` | — | Header/format/badan JSON salah, `Content-Type` bukan JSON, kunci idempotensi hilang/tidak sah | tidak | **Permanen** → bug klien; alarm, jangan retry |
| 401/403 | `AUTH_FAILED` / `TIMESTAMP_SKEW` / `NONCE_REPLAYED` / `FORBIDDEN` / `FORBIDDEN_IP` | — | HMAC salah, jam melenceng, nonce dipakai ulang, IP/scope tidak diizinkan, kredensial dicabut | tidak | **Permanen sampai diperbaiki**; alarm; retry berkala |
| 404 | `NOT_FOUND` | `INVOICE_NOT_FOUND` | (GET) belum ada invoice untuk `orderId` | — | Normal |
| 409 | `CONFLICT` | `IDEMPOTENCY_IN_PROGRESS` | Kunci sedang diproses | tidak | **Sementara** → retry kunci SAMA (hormati `Retry-After`) |
| 409 | `CONFLICT` | `CONCURRENT_DUPLICATE` | Dua permintaan untuk pesanan/pembayaran yang sama bertabrakan dan yang ini kalah | tidak | **Sementara**, tetapi jawabannya tersimpan untuk kunci itu → kirim ulang dengan kunci **baru** (`…:r<n>`) setelah beberapa detik; kiriman itu mendapat `200` bila yang menang sudah mencatat |
| 409 | `CONFLICT` | `ACCOUNT_NOT_CONFIGURED` | Akun penerima atau go-live belum diatur / akun tidak aktif | ya | Permanen sampai Admin menyetel → Pengecualian (Proses ulang) |
| 409 | `CONFLICT` | `NUMBERING_NOT_CONFIRMED` | Penomoran invoice belum dikonfirmasi | ya | Permanen sampai Admin mengonfirmasi → Pengecualian |
| 409 | `CONFLICT` | `BOOKS_CLOSED` | Tanggal pembayaran di periode buku yang sudah ditutup | ya | Permanen sampai periode dibuka → Pengecualian |
| 409 | `CONFLICT` | `ACCOUNT_OPENING_DATE` | Tanggal pembayaran sama dengan/sebelum saldo awal akun penerima (menggantikan `BEFORE_ACCOUNT_OPENING` di v0.1) | ya | Permanen → Pengecualian (periksa saldo awal akun) |
| 409 | `CONFLICT` | `INVOICE_NUMBER_COLLISION` | Nomor invoice berikutnya sudah dipakai invoice lain (penghitung mulai lagi/dimundurkan; format penomoran tanpa token tahun/bulan pada reset tahunan/bulanan), sehingga invoice pesanan ini tidak dapat terbit | ya | Permanen sampai Administrator menaikkan nomor berikutnya atau mengubah format → Pengecualian (Proses ulang) |
| 409 | `CONFLICT` | `INVOICE_CANCELLED` | Invoice pesanan ini sudah dibatalkan Finance, lalu datang pembayaran baru | ya | Permanen → Pengecualian (ditangani manual) |
| 409 | `CONFLICT` | `INVOICE_NOT_ISSUED` | Invoice pesanan ini ada tetapi belum berstatus terbit (hampir mustahil: invoice web dibuat dan diterbitkan dalam satu transaksi) | tidak | Permanen → laporkan ke tim FMS |
| 409 | `CONFLICT` | `CLIENT_INACTIVE` | Kredensial dicabut di tengah pemrosesan (jarang; biasanya sudah `401` lebih dulu) | tidak | Permanen |
| 422 | `VALIDATION` | (per field, tanpa `reason`) | Skema/nominal salah | tidak | Permanen → bug klien |
| 422 | `VALIDATION` | `PRICE_MISMATCH` | `totalBill ≠ programPrice − discountAmount` / hasil hitung FMS ≠ `totalBill` | ya | Permanen → Pengecualian (perbaiki data di web, kirim ulang) |
| 422 | `VALIDATION` | `REGISTRATION_MISMATCH` | Data pendaftaran berbeda dari event pertama pesanan itu | ya | Permanen → Pengecualian |
| 422 | `VALIDATION` | `OVERPAYMENT` | Nominal melebihi sisa tagihan (termasuk invoice yang sudah lunas) | ya | Permanen → Pengecualian |
| 422 | `VALIDATION` | `EXTERNAL_ID_REUSED` | `externalId` sama, isi beda | ya | Permanen → Pengecualian (+alarm: kemungkinan bug web) |
| 422 | `VALIDATION` | `KIND_MISMATCH` | Jenis tidak cocok dengan nominal/sisa (`penuh` bukan sebesar total atau bukan pembayaran pertama; `dp` sebesar atau melebihi sisa) | ya | Permanen → Pengecualian |
| 422 | `VALIDATION` | `KIND_NOT_SUPPORTED` | `kind = pelunasan` (fase 2) | ya | Permanen → Pengecualian (catat manual di FMS) |
| 422 | `VALIDATION` | `PAID_AT_IN_FUTURE` | `paidAt` > 5 menit di depan jam FMS | ya | Sampai waktunya lewat → Pengecualian (periksa jam server web) |
| 422 | `VALIDATION` | `BEFORE_GO_LIVE` | `paidAt` sebelum go-live | tidak | Permanen → abaikan (web seharusnya sudah menyaring) |
| 422 | `IDEMPOTENCY_KEY_REUSED` | — | Kunci sama, badan beda | tidak | Permanen → bug klien |
| 429 | `RATE_LIMITED` | — | Terlalu cepat | tidak | **Sementara** → backoff (`Retry-After`) |
| 5xx / jaringan / timeout | — | — | Gangguan | tidak | **Sementara** → retry backoff, kunci SAMA |

Daftar kode `reason` yang masuk kotak masuk (13): `ACCOUNT_NOT_CONFIGURED`, `NUMBERING_NOT_CONFIRMED`, `BOOKS_CLOSED`, `ACCOUNT_OPENING_DATE`, `PRICE_MISMATCH`, `REGISTRATION_MISMATCH`, `OVERPAYMENT`, `EXTERNAL_ID_REUSED`, `KIND_MISMATCH`, `KIND_NOT_SUPPORTED`, `PAID_AT_IN_FUTURE`, `INVOICE_CANCELLED`, `INVOICE_NUMBER_COLLISION` — hanya untuk `409`/`422` yang punya `reason` dari daftar itu. `BEFORE_GO_LIVE`, `CONCURRENT_DUPLICATE`, kegagalan bentuk skema, dan semua kegagalan autentikasi/idempotensi cukup tercatat di audit log mesin.

**Aturan retry web**: ulangi hanya **sementara** (5xx, 429, 409 `IDEMPOTENCY_IN_PROGRESS`, timeout/jaringan) dengan _backoff_ eksponensial (mis. 1 mn, 5 mn, 15 mn, 1 jam, lalu tiap 6 jam hingga 7 hari) dan **kunci idempotensi yang sama**. `CONCURRENT_DUPLICATE` dicoba ulang **sekali** dengan kunci baru. Error **permanen** → tandai event `GAGAL` di outbox, tampilkan ke admin web, **berhenti retry otomatis**. Setelah penyebabnya dibereskan di FMS, tombol **"Kirim ulang"** mengirim badan yang sama dengan **`Idempotency-Key` baru** (`wp:<externalId>:r<n>`), karena kunci lama memutar ulang error lama (§4). Bila Finance sudah menekan **Proses ulang** (§8.4) dan berhasil, "Kirim ulang" mendapat `200` dengan data yang sudah tercatat — web lalu melanjutkan ke PDF dan email.

---

## 8. Perubahan di FMS (terimplementasi)

### 8.1 Skema (migrasi `20261220000000_integration_participant_payments`)
- `invoices`, `payments`, `customers`: `externalSource String?` + `externalRef String?` — keduanya NULL (data biasa) atau keduanya terisi (CHECK), **unik** berpasangan: invoice `("web-utama", orderId)`, pembayaran `("web-utama", externalId)`, pelanggan `("web-utama", email huruf kecil)`. Trigger kecil terpisah melarang mengubah/mengosongkan asal eksternal `invoices` dan `customers` setelah terisi (`payments` sudah append-only).
- `payments.externalMeta Json?`: `paidAt`, `serviceFee`, `grossAmount`, `kind`, `method`, `source`, `midtrans{orderId, transactionId, transactionStatus}`, `promoCode` bila ada.
- `products`: tidak ada kolom baru; kode `WEB-<id>` memakai kolom `code` yang sudah ada (unik).
- `users.isSystem`; `api_clients.systemUserId` (unik), `receivingCashAccountId` (FK ke akun kas, Restrict), `goLiveDate`.
- `integration_events` (kotak masuk pengecualian, §8.4).
- Keunikan pelanggan nama+kota menjadi indeks unik **parsial** `customers_identity_manual_key` (hanya `externalSource IS NULL`).

### 8.2 Pelanggan asal web
- Aturan keras nama+kota hanya berlaku untuk pelanggan **manual**; dua peserta bernama sama dengan email berbeda = dua pelanggan. Pelanggan manual tetap memakai aturan lama persis. Peringatan lunak "identitas mirip" masih memandang semua pelanggan.
- Pelanggan asal web **tidak muncul** di pilihan pelanggan pada form invoice (autocomplete); daftar **Pelanggan** menampilkan pelanggan manual secara bawaan, dengan pilihan **Sumber** (Manual · Web utama · Semua) dan lencana "Web" pada barisnya. API: `GET /api/customers?source=manual|web|all`. Pencarian global tetap memuat semuanya. Detail pelanggan dan riwayat invoicenya dapat dibuka seperti biasa.

### 8.3 Pengguna sistem
- Satu pengguna sistem **non-login** per kredensial: email `api:<keyId>`, nama `Integrasi: <nama kredensial>`, peran **Finance Manager** (bukan Administrator — tidak menambah hitungan Administrator), `isSystem = true`, kata sandi bukan hash sah (tidak mungkin login), aktif mengikuti kredensial (nonaktif saat dicabut; riwayatnya tetap utuh). Dibuat dalam transaksi pembuatan kredensial dan, untuk kredensial lama, secara malas pada pemrosesan pertama; namanya mengikuti nama kredensial.
- Menjadi pelaku invoice (dibuat/diterbitkan), pembayaran (dicatat), pelanggan, produk, dan audit layanan. Disaring dari daftar Pengguna, hitungan Administrator, login, sesi, reset password/2FA, dan notifikasi.

### 8.4 Kotak masuk pengecualian (`integration_events`)
- **Menyimpan** satu baris per `(kredensial, externalId)`: status (`OPEN` / `RESOLVED` / `DISMISSED`), `reason`, `message`, **payload lengkap** (agar Proses ulang tidak bergantung pada web), `attempts`, waktu pertama/terakhir, penyelesaian, tautan invoice. Penolakan baru atas `externalId` yang sama menambah `attempts` dan memperbarui alasan/pesan/payload; baris yang sudah ditutup dibuka lagi.
- Ditulis di panggilan database **terpisah setelah** transaksi gagal (transaksi yang di-rollback tidak bisa menyimpannya) lalu galat aslinya dilempar ulang — jawaban ke web tetap persis galat bisnisnya, dan kegagalan mencatat pengecualian tidak pernah menutupi galat asli.
- **Penutupan otomatis:** pemrosesan yang berhasil untuk `externalId` yang sama (kiriman ulang web dengan kunci baru, atau Proses ulang) menutup baris `OPEN` → `RESOLVED` (penyelesaian `PROCESSED`) di dalam transaksi pemrosesan itu. Baris `DISMISSED` tidak disentuh oleh pemrosesan yang berhasil.
- **UI Finance Manager & Administrator** (izin `integration:exceptions`): menu **Pengecualian integrasi** (`/integration-exceptions`), tab *Menunggu penanganan / Sudah diproses / Ditandai selesai* dengan hitungan, filter alasan dan kata kunci (peserta, email, program, id pesanan/pembayaran), dan lonceng "pengecualian integrasi menunggu penanganan" (merah). Tiap baris memuat penyebab dan **cara memperbaiki** per alasan. Aksi:
  - **Proses ulang** — menjalankan service pemrosesan yang **sama** dengan endpoint mesin atas nama pengguna sistem kredensial pengirim, memakai payload tersimpan dan pengaturan kredensial **saat ini** (akun penerima, go-live). Sukses → `RESOLVED` (atas nama Finance) + audit tindakan manusia dalam transaksi yang sama; gagal → tetap `OPEN`, `attempts` + 1, pesan terbaru ditampilkan. Ditolak `409` bila kredensial sudah dicabut (`CLIENT_REVOKED`) atau baris sudah ditangani (`EXCEPTION_NOT_OPEN`).
  - **Tandai selesai** — Finance memutuskan menangani di luar jalur otomatis; alasan ≥ 5 karakter wajib → `DISMISSED`, tercatat di audit. FMS **tidak mencatat apa pun** saat ini.
- **Privasi tampilan:** UI dan API hanya menampilkan nama & email peserta, program, nominal, jenis, waktu bayar, dan id pesanan/pembayaran — **tanpa telepon, instansi, dan kode promo**, meski payload lengkap tersimpan di server.
- **Notifikasi:** kategori push `integration.exception` ("Pengecualian integrasi baru") untuk pemegang izin `integration:exceptions` (Finance Manager & Administrator) yang mengaktifkan notifikasi desktop; isi tanpa nama/nominal. Kunci dedupe per baris dan percobaan. Aktif bila server berkunci VAPID.
- API: `GET /api/integration/exceptions`, `POST …/:id/reprocess`, `POST …/:id/resolve` (`docs/API.md`).

### 8.5 Pengaturan kredensial
- Di **Pengaturan → Integrasi** (Administrator): **Akun penerima pembayaran** dan **Tanggal go-live**. Validasi: akun ada dan aktif; **tanggal saldo awal akun harus sebelum tanggal go-live** (ketat). Pembaruan parsial: field yang tidak dikirim tidak berubah, `null` menghapus (dua nilai bawaan lama — daftar IP dan batas laju — ikut diperbaiki agar PATCH parsial tidak mereset keduanya). Setiap perubahan tercatat di audit dengan nilai lama dan baru.
- **Checklist kesiapan** per kredensial aktif ber-scope `participant-payments:write`: akun penerima dipilih (aktif, saldo awal < go-live) · go-live terisi · penomoran invoice terkonfirmasi · buku belum ditutup sejak go-live. Hanya menyarankan; penegakan ada pada pemrosesan pembayaran.
- Akun kas **"Midtrans (dalam penyelesaian)"** dibuat **Administrator** (izin `finance:manage`) di Pengaturan → Keuangan, bukan oleh Finance — langkahnya di §11.

### 8.6 Respons PDF
- Layanan penghasil PDF invoice yang sudah ada dipecah menjadi langkah otorisasi dan inti penyusun dokumen; jalur sistem (`renderInvoicePdfSystem`) memakai inti yang sama tanpa Actor. Tidak ada rendering baru; dokumen identik dengan yang dilihat pengguna.

### 8.7 Izin, menu, dan tampilan
- Izin baru `integration:exceptions` (Finance Manager dan Administrator; Staf tidak melihat menu, halaman, maupun API-nya — `404`/`403`). Izin `integration:manage` (kredensial) tetap hanya Administrator. Scope baru `participant-payments:read`.

### 8.8 Audit
| Tindakan | Pelaku | Isi |
|---|---|---|
| `integration.participant-payment.recorded` / `.duplicate` / `.rejected` | `api:<keyId>` (audit mesin) | `requestId`, `orderId`, `externalId`, `invoiceId`, `via` (`machine` / `reprocess`), alasan penolakan, `fieldErrors` |
| `customer.create`, `customer.unarchive`, `product.create`, `product.update`, `invoice.create_draft`, `invoice.issue`, `payment.record` | pengguna sistem | audit layanan biasa, memuat `orderId`/`externalId` |
| `integration.exception.reprocess`, `integration.exception.reprocess_failed`, `integration.exception.dismiss` | Finance/Administrator | `requestId`, status sebelum/sesudah, alasan |
| `integration.client.create` / `.update` / `.rotate` / `.revoke`, `integration.system_user.create` | Administrator / sistem | pengaturan kredensial (akun penerima, go-live) beserta nilai lama/baru |

---

## 9. Tanggung jawab web utama (`web-trilogika-utama`)

> Diusulkan; **belum dibangun**. Web utama **tidak** diubah dalam pekerjaan FMS fase 1 (akses read-only).

1. **Pemicu**: setelah `PembayaranService::catatDariMidtrans` ter-commit (`DB::afterCommit`), tulis satu baris **outbox** `fms_outbox` (`event_id` = `externalId`, `payload`, `status`, `attempts`, `next_attempt_at`, `last_error`). Tidak pernah memanggil FMS di dalam transaksi webhook.
2. **Pengirim**: command terjadwal (cron `schedule:run` sudah ada; `QUEUE_CONNECTION=sync` sehingga **tidak** memakai worker antrean) mengambil baris jatuh tempo, memanggil FMS (klien HMAC), menerapkan aturan retry §7. Kunci idempotensi `wp:<externalId>`; kirim ulang manual `wp:<externalId>:r<n>`.
3. **Filter kelayakan** (di web, sebelum menulis outbox): `sumber=midtrans`, status dibayar, bukan gratis/manual/migrasi, `dibayar_at ≥ FMS_GO_LIVE_AT`, `void` kosong. Pendaftaran tanpa email valid tidak dikirim (§14-3).
4. **Email** (`Mailable` baru, kirim hanya **setelah** FMS merespons sukses **dan** PDF terambil): lampiran PDF; subjek/teks berbeda untuk DP vs lunas (pilih menurut `documentType` pada respons PDF, bukan menurut `kind`); penanda `invoice_email_sent_at` per event (cegah email ganda); kegagalan email di-retry terpisah dari pengiriman FMS.
5. **Visibilitas admin**: panel pendaftaran menampilkan status "invoice terbit / tertunda / gagal (alasan)" + tombol "Kirim ulang".
6. **Konfigurasi `.env` web**: `FMS_BASE_URL`, `FMS_KEY_ID`, `FMS_SECRET`, `FMS_GO_LIVE_AT`. Rahasia tidak di repo.
7. **Data pribadi**: kirim hanya field di §5.1; log tidak boleh memuat badan permintaan lengkap.
8. **FMS tidak memanggil balik web.** Setelah Finance berhasil menekan **Proses ulang**, outbox web masih `GAGAL` sampai web mengirim ulang (kunci baru → `200`) atau mengecek `GET …/{orderId}`; admin web diberi tahu oleh Finance (di luar sistem) atau web memeriksa berkala event yang `GAGAL`.

---

## 10. Contoh skenario (pembukuan basis kas FMS)

Harga program 3.500.000, diskon 250.000 → total 3.250.000.

| Peristiwa | Panggilan | Invoice FMS | Pembukuan |
|-----------|-----------|-------------|-----------|
| 10 Jan: DP 1.000.000 via transfer (fee 4.440) | `POST` `kind=dp, amount=1.000.000` | terbit `00457`; total 3.250.000; terbayar 1.000.000; sisa 2.250.000; `PARTIAL` | Dr Midtrans 1.000.000 / Cr 4-1100 1.000.000 |
| Web kirim email **invoice** (PDF "Sisa Tagihan 2.250.000") | `GET …/pdf` | — | — |
| 5 Feb: peserta melunasi (online / admin catat manual di web) | **fase 2** `kind=pelunasan` (saat ini `422 KIND_NOT_SUPPORTED`; Finance mencatat manual di FMS pada invoice yang sama — menu Pembayaran — lalu menandai pengecualian selesai) | `PAID` → dokumen jadi **KWITANSI** | Dr akun terkait / Cr 4-1100 2.250.000 |
| Pembayaran penuh sekaligus 3.250.000 (QRIS) | `POST` `kind=penuh` | terbit & langsung `PAID` → KWITANSI | Dr Midtrans 3.250.000 / Cr 4-1100 3.250.000 |
| Buku bulan itu sudah ditutup lalu pembayaran masuk | `POST` → `409 BOOKS_CLOSED` | belum ada | belum ada → Pengecualian; Finance membuka periode lalu **Proses ulang** |
| 12 Jan: Midtrans mencairkan ke BCA (hasil bersih) | _bukan API_ — Finance, **fase 3** | — | Transfer Midtrans → BCA; selisih fee vs biaya layanan dibereskan lewat entri kas pada akun Midtrans (mis. 4-2100 bila lebih, 6-1800 bila kurang) sebelum transfer |

---

## 11. Prasyarat go-live (checklist)

Langkah nyata di FMS (peran dalam kurung). Ikuti urutannya; checklist kesiapan di **Pengaturan → Integrasi** (langkah 6) menunjukkan yang masih kurang.

- [ ] **Server** (tim teknis): `INTEGRATION_MASTER_KEY` terpasang (`docs/INTEGRATION.md` §1); `TRUST_PROXY` benar bila memakai daftar IP; kunci VAPID terpasang bila notifikasi desktop pengecualian diinginkan (`npm run push:keys`); jam server akurat (NTP).
- [ ] **Akun bagan akun untuk Midtrans** (Administrator): **Pengaturan → Keuangan → Bagan akun → Tambah akun** — kode aset yang belum dipakai (mis. `1-1210`), nama "Midtrans (dalam penyelesaian)", jenis **Aset**, dan **hilangkan centang** "Dapat dipilih pada pencatatan kas manual" (akun yang dapat dipilih manual ditolak sebagai akun kas/bank).
- [ ] **Akun kas/bank Midtrans** (Administrator): **Pengaturan → Keuangan → Akun kas & bank → Tambah akun** — nama "Midtrans (dalam penyelesaian)", jenis Bank, akun bagan akun tadi, **saldo awal 0**, tanggal saldo awal **sebelum** tanggal go-live (ketat; bukan di periode yang sudah ditutup).
- [ ] **Penomoran invoice dikonfirmasi** (Administrator): **Pengaturan → Penomoran invoice** → aktivasi penomoran (kalau tidak, setiap event ditolak `NUMBERING_NOT_CONFIRMED`).
- [ ] **Pengaturan perusahaan _disimpan_ sebelum invoice otomatis pertama** (Administrator): **Pengaturan → Perusahaan & dokumen** — identitas, penandatangan, **logo, cap, dan tanda tangan**, catatan pembayaran default, footer. **Peringatan snapshot:** gambar dan teks ini diambil sebagai snapshot **saat invoice terbit** dan invoice yang sudah terbit **tidak dapat diperbaiki** — invoice otomatis pertama yang terbit tanpa cap/tanda tangan akan selamanya tanpa keduanya. Periksa PDF contoh (pratinjau draft) lebih dulu.
- [ ] **Rekening bank di PDF** (Administrator): **Pengaturan → Rekening bank** — rekening **default yang aktif** (BCA lembaga) adalah yang tercetak di blok "Transfer Via" pada invoice otomatis (§14-4); tidak ada catatan pembayaran khusus integrasi.
- [ ] **Kredensial dibuat** (Administrator): **Pengaturan → Integrasi → Buat kredensial** — nama "Web Utama — pembayaran peserta", scope `participant-payments:write` **dan** `participant-payments:read`, IP allowlist = IP server web utama, **Akun penerima pembayaran** = akun Midtrans tadi, **Tanggal go-live**. Salin **Key ID** dan **Rahasia** (tampil sekali) ke `.env` web (`FMS_KEY_ID`, `FMS_SECRET`). Keempat butir **Kesiapan penerimaan pembayaran** harus hijau.
- [ ] **Buku belum ditutup** untuk tanggal go-live dan sesudahnya (Finance Manager: jangan menutup periode melewati go-live sebelum kotak masuk pengecualian bersih).
- [ ] **Finance & Administrator tahu cara menangani pengecualian** (Panduan Finance Manager, Bab "Pengecualian Integrasi"); notifikasi desktop diaktifkan di perangkat masing-masing (opsional).
- [ ] **Uji coba** ujung ke ujung di **FMS staging** (`docs/STAGING.md`; invoice terbit tidak dapat dihapus dan nomornya tidak dipakai ulang, jadi jangan menguji di produksi): DP, penuh, QRIS, kegagalan FMS lalu pulih — panduan di §17. Tim web juga menguji dengan sandbox Midtrans.
- [ ] Web: `.env` terisi, `schedule:run` aktif, email SMTP teruji (saat ini web belum mengirim email peserta sama sekali).

---

## 12. Fase

| Fase | Isi | Status |
|------|-----|--------|
| **1 — sisi FMS** | Pembayaran Midtrans pertama (DP/penuh) → invoice terbit + PDF + kotak masuk pengecualian | **Terimplementasi (v1.0)** |
| 1 — sisi web | Outbox, pengirim terjadwal, email peserta, status di panel admin (§9) | Belum dibangun |
| 2 | Pelunasan DP (manual admin / online), refund, void, pembatalan pendaftaran → sinkron ke FMS (§5.4); keputusan pesanan manual & data migrasi | Direncanakan; kontrak dicadangkan |
| 3 | Laporan pengecualian lanjutan + rekonsiliasi pencairan Midtrans ke BCA (pencocokan settlement report vs saldo akun Midtrans) | Direncanakan |
| — | Reimbursement (`reimbursements:*`) | **Ditunda** — scope terdaftar, endpoint belum ada |

---

## 13. Risiko utama

1. **Pelunasan/refund/void yang dicatat manual di web tidak otomatis sampai ke FMS** pada fase 1 → angka FMS bisa tertinggal dari web. Mitigasi: fase 2 + laporan selisih (web vs FMS) per `orderId`; admin web **tidak** menandai pendaftaran lunas manual tanpa memberi tahu Finance sampai fase 2 aktif. Pelunasan yang dikirim web sebagai `pelunasan` masuk Pengecualian (`KIND_NOT_SUPPORTED`) sehingga tidak hilang.
2. **Snapshot cap/TTD** pada invoice yang terlanjur terbit tanpa pengaturan → checklist §11.
3. **Buku ditutup** sementara pembayaran masih masuk → event menumpuk di Pengecualian; Finance perlu disiplin menutup buku setelah pengecualian bersih.
4. **Duplikasi** (webhook ganda, retry) → dijaga idempotensi berlapis + kunci penasihat + tes konkurensi nyata.
5. **Ketergantungan email**: web belum punya infrastruktur email peserta → perlu diuji sebelum go-live.
6. **FMS tidak memberi tahu web** setelah Proses ulang berhasil (§9 butir 8) → outbox web bisa tertinggal `GAGAL`; web perlu "Kirim ulang"/polling.
7. **Pembayaran manual Finance pada invoice web** (mis. pelunasan dicatat di FMS) tidak diketahui web sampai fase 2; `GET` status mencerminkannya di `paid/balance` dan sebagai baris `payments[]` ber-`externalId` `null`, sehingga web yang menghitung ulang dari ledger-nya sendiri akan melihat selisih.

---

## 14. Pertanyaan terbuka — **disetujui pemilik sesuai usulan**

Pemilik telah menyetujui seluruh usulan di bawah. Kolom kanan menjelaskan bagaimana tiap butir direalisasikan.

| # | Pertanyaan | Keputusan (sesuai usulan) | Realisasi di FMS v1.0 |
|---|------------|---------------------------|-----------------------|
| 1 | **Satuan baris invoice**: "Peserta" atau "Pax"? | **"Peserta"** | Satuan produk dan baris `Peserta` |
| 2 | **Pengguna sistem**: satu pengguna sistem non-login per kredensial? | **Setuju** | §8.3 |
| 3 | **Email peserta kosong/tidak valid**: web tetap kirim event? | **Tidak** — ditandai "perlu tindakan admin", tidak masuk FMS sampai email diperbaiki | Sisi web (§9 butir 3). FMS menolak email tidak sah dengan `422` (`registration.participant.email`) |
| 4 | **Blok pembayaran di PDF**: rekening mana yang tampil di invoice DP? | **Rekening BCA lembaga** (tanpa catatan "sudah dibayar via Midtrans") | Rekening default yang aktif (§6, §11); tidak ada catatan pembayaran khusus integrasi |
| 5 | **Pengirim & isi email** peserta | **Template disetujui pemilik** | Sisi web (belum dibangun) |
| 6 | **Residu pembulatan saat pencairan**: akun mana? | **4-2100 Pendapatan Lain-lain** (lebih) dan **6-1800 Administrasi & Biaya Bank** (kurang) | Fase 3 / manual Finance (§10); belum ada otomatisasi |
| 7 | **Nama program berubah** setelah invoice terbit | **Invoice lama tidak berubah** (snapshot) | Produk `WEB-<id>` mengikuti nama/harga terbaru; invoice terbit tidak berubah (§6) |
| 8 | **Kegagalan permanen lalu diperbaiki** | Kirim ulang memakai `Idempotency-Key` baru (`…:r<n>`); keamanan ganda dari `externalId` | §4, §7; `machineRoute` tidak diubah |
| 9 | **Pesanan dengan promo/referral** | Hanya `discountAmount` (dan `promoCode` sebagai informasi); tanpa kode referral pihak ketiga | `promoCode` disimpan di `payments.externalMeta` |

---

## 15. Deviasi dari draf v0.1

Hal-hal yang berbeda antara draf v0.1 dan implementasi; **yang tertulis di dokumen ini (v1.0) yang berlaku.**

| # | Draf v0.1 | Kenyataan v1.0 | Alasan |
|---|-----------|----------------|--------|
| 1 | `409 BEFORE_ACCOUNT_OPENING` bila tanggal **<** saldo awal akun | **`409 ACCOUNT_OPENING_DATE`** bila tanggal **≤** saldo awal akun | Pembayaran pada tanggal saldo awal memicu konfirmasi saldo awal (`confirmOpeningDate`) yang tak mungkin dijawab mesin |
| 2 | Tanggal saldo awal akun penerima **≤** go-live | Tanggal saldo awal akun **<** go-live (ketat); divalidasi saat kredensial disimpan | Sama dengan butir 1 |
| 3 | Dedupe `externalId` adalah langkah ke-7 (terakhir) | Dedupe di depan pra-cek konfigurasi/pembukuan (langkah 3); `PRICE_MISMATCH` dan `KIND_NOT_SUPPORTED` diperiksa lebih awal lagi | Kiriman ulang pembayaran yang **sudah tercatat** harus tetap `200` walau buku ditutup/akun dinonaktifkan sesudahnya |
| 4 | `ACCOUNT_NOT_CONFIGURED` hanya untuk akun penerima | Juga bila **tanggal go-live** belum diisi, atau akun penerima tidak aktif | Tanpa go-live filter pembayaran lama tidak berlaku |
| 5 | Nama file PDF `INV-2027-00457.pdf` | `Invoice_<no>_<nama>.pdf` / `Kwitansi_<no>_<nama>.pdf` (konvensi FMS) | Konsisten dengan unduhan manusia |
| 6 | `paymentStatus`: `PARTIAL` \| `PAID` | `UNPAID` \| `PARTIAL` \| `PAID` (POST hanya PARTIAL/PAID; GET dapat UNPAID setelah pembalikan) | DTO internal `PARTIALLY_PAID` dipetakan ke `PARTIAL` |
| 7 | `issuedAt` tidak dijelaskan | `issuedAt` = **tanggal invoice** (`YYYY-MM-DD`, tanggal `paidAt` di WIB), bukan waktu sistem menerbitkan | Tanggal invoice FMS = tanggal bayar |
| 8 | `200` untuk "pengulangan yang selamat" | Replay kunci **sama** memutar status & badan asli (mis. `201`, `created.payment=true`) + `Idempotent-Replay: true`; `200` (`created.*=false`) hanya untuk **kunci baru** pada `externalId` yang sudah tercatat | Perilaku `machineRoute` yang sudah ada dipertahankan (tidak diubah) |
| 9 | `CONCURRENT_DUPLICATE` tidak ada; kegagalan sementara = retry kunci sama | `409 CONCURRENT_DUPLICATE` untuk kekalahan balapan; jawabannya tersimpan 7 hari untuk kunci itu, jadi dicoba ulang dengan **kunci baru** | Semua `AppError` 4xx disimpan oleh `machineRoute` |
| 10 | Kotak masuk menyimpan "ringkasan badan (tanpa data pribadi berlebih)", status `TERBUKA/SELESAI` | Menyimpan **payload lengkap**; status `OPEN` / `RESOLVED` / `DISMISSED`; UI/API hanya menampilkan field terbatas | **Proses ulang** harus dapat dijalankan Finance tanpa web |
| 11 | Akun Midtrans "dibuat Finance lewat modul Kas & Bank" | Dibuat **Administrator** di Pengaturan → Keuangan (bagan akun lalu akun kas/bank) | Izin `finance:manage` hanya Administrator |
| 12 | Pengguna sistem berperan "terbatas" | Peran **Finance Manager** (bukan Administrator), non-login, satu per kredensial | Perlu hak menerbitkan invoice & mencatat pembayaran lewat layanan yang sama |
| 13 | Tidak disebut | Pembayaran web **tidak bertanda DP** (`isDownPayment=false`), baik `dp` maupun `penuh`; jenis asli di `externalMeta.kind` | `kind=dp` di sini adalah pembayaran biasa pada invoice tanpa DP-saat-terbit |
| 14 | Tidak disebut | Penerimaan serupa (entri kas ±7 hari) **tidak menolak**; dicatat dengan penanda `AUTO:` + audit | Pembayaran terverifikasi tidak boleh ditolak oleh heuristik |
| 15 | Tidak disebut | Pelanggan arsip diaktifkan kembali otomatis; nama tidak ditimpa; produk arsip diaktifkan kembali | Pesanan berbayar tidak boleh gagal karena data master |
| 16 | Tidak disebut | Pelanggan asal web tidak muncul di autocomplete invoice; daftar Pelanggan punya filter "Sumber" (bawaan Manual) | Menghindari ribuan peserta mengganggu pekerjaan staf |
| 17 | Katalog reason di §7 v0.1 lebih pendek (memuat `BEFORE_ACCOUNT_OPENING`) | Tambahan: `PAID_AT_IN_FUTURE`, `KIND_MISMATCH`, `KIND_NOT_SUPPORTED`, `CONCURRENT_DUPLICATE`, `INVOICE_CANCELLED`, `INVOICE_NUMBER_COLLISION`, `INVOICE_NOT_ISSUED`, `CLIENT_INACTIVE`; `BEFORE_GO_LIVE` dan `CONCURRENT_DUPLICATE` tidak masuk kotak masuk | §7 |
| 18 | Tidak disebut | Selisih jam: `paidAt` > 5 menit di depan jam FMS ditolak; ≤ 5 menit yang melewati tengah malam dijepit ke hari ini | Pembukuan tidak boleh bertanggal masa depan |
| 19 | Tidak disebut | Format deskripsi jadwal memakai tanggal ringkas ("15 Feb 2027–19 Feb 2027") | Format tanggal FMS |
| 20 | "Kirim ulang … dipicu dari Proses ulang Finance" | **Proses ulang berjalan sepenuhnya di FMS** dan tidak memanggil web; web menyelesaikan lewat Kirim ulang (kunci baru) atau `GET` | Tidak ada callback keluar di fase 1 (§16) |

---

## 16. Yang BELUM dibangun (fase 2/3)

**Di FMS**
- **Pelunasan** otomatis (`kind = pelunasan` → `422 KIND_NOT_SUPPORTED`, masuk Pengecualian; Finance mencatat manual lalu menandai selesai), **refund**, **void**, dan **pembatalan pendaftaran** (§5.4).
- **Callback/webhook FMS → web** (mis. memberi tahu web setelah Proses ulang berhasil). Web memakai Kirim ulang atau `GET`.
- **Rekonsiliasi pencairan Midtrans → BCA** (pencocokan settlement report vs saldo akun Midtrans, penyesuaian residu fee): sekarang manual — Finance mencatat **Transfer** akun Midtrans → BCA dan entri kas untuk selisih (fase 3).
- **Laporan selisih web vs FMS** per `orderId`.
- Pemberitahuan **email** untuk pengecualian (hanya lonceng dan notifikasi desktop), ekspor kotak masuk, dan pembersihan otomatis baris lama.
- **PPN** (kontrak mengasumsikan non-PKP).
- **Era buku akrual** (invoice bertanggal ≥ `accrualStartDate`, bawaan 2027-01-01; `docs/RENCANA-AKRUAL.md`): sesudah penggabungan dengan `main`, penerbitan invoice mensyaratkan **periode pelaksanaan program per baris** (K-3) dan menolak pajak inklusif (K-13). Alur pembayaran peserta belum memetakan `program.scheduleStart/scheduleEnd` ke periode baris itu, sehingga untuk `paidAt` pada/sesudah tanggal mulai akrual penerbitan otomatis ditolak `422 VALIDATION` (`Periode pelaksanaan program wajib diisi…`) — galat ini tidak ber-`reason`, sehingga **tidak** masuk kotak Pengecualian (hanya audit mesin). Perilaku era kas (tanggal invoice < `accrualStartDate`) tidak berubah. Penyesuaian alur ini = tahap berikutnya.
- Respons PDF **biner** (hanya JSON base64).
- Endpoint **reimbursement** (scope terdaftar; endpoint belum ada).

**Di web utama (`web-trilogika-utama`)** — seluruh §9: outbox, pengirim terjadwal dengan retry, filter kelayakan, email peserta (belum ada infrastruktur email), status/tombol "Kirim ulang" di panel admin, dan konfigurasi `.env`.

---

## 17. Panduan uji sandbox untuk tim web

Uji di **FMS staging** (bukan produksi). Hasil uji dapat dilihat di FMS oleh Administrator/Finance (daftar Pelanggan dengan Sumber "Web utama", Invoice, Pembayaran, Kas & Bank, **Pengecualian integrasi**).

### 17.1 Yang disiapkan tim FMS

Administrator FMS menyiapkan sesuai §11 di staging: `INTEGRATION_MASTER_KEY` terisi; akun Midtrans (saldo awal 0, tanggal saldo awal **sebelum** go-live); penomoran dikonfirmasi; pengaturan perusahaan; kredensial dengan scope `participant-payments:write` **dan** `read`, akun penerima, dan **Tanggal go-live** (untuk uji, pakai tanggal kemarin atau hari ini; `paidAt` sebelum go-live ditolak). Tim web menerima `FMS_BASE_URL`, `FMS_KEY_ID`, `FMS_SECRET`.

### 17.2 Alat bantu curl bertanda tangan

Cuplikan ini sudah diuji terhadap vektor uji tetap di `docs/INTEGRATION.md` dan klien contoh `docs/examples/fms-client.mjs` (tanda tangan identik). Butuh `bash`, `openssl`, `curl`.

```bash
export FMS_BASE_URL='https://fms-staging.example.id'   # tanpa garis miring di akhir
export FMS_KEY_ID='fmsk_…'
export FMS_SECRET='fmss_…'

# Pemakaian: fms METHOD PATH [BERKAS_BADAN] [IDEMPOTENCY_KEY]
fms() {
  local method="$1" path="$2" body_file="${3:-}" idem="${4:-}"
  local body="" ts nonce sha canon sig
  [ -n "$body_file" ] && body="$(cat "$body_file")"
  ts=$(date +%s); nonce=$(openssl rand -hex 16)
  sha=$(printf '%s' "$body" | openssl dgst -sha256 -hex | sed 's/^.* //')
  canon=$(printf 'FMS1-HMAC-SHA256\n%s\n%s\n\n%s\n%s\n%s' "$method" "$path" "$ts" "$nonce" "$sha")   # baris kosong = query
  sig=$(printf '%s' "$canon" | openssl dgst -sha256 -hmac "$FMS_SECRET" -hex | sed 's/^.* //')
  local args=(-sS -X "$method" "$FMS_BASE_URL$path"
    -H "X-FMS-Key: $FMS_KEY_ID" -H "X-FMS-Timestamp: $ts" -H "X-FMS-Nonce: $nonce" -H "X-FMS-Signature: $sig")
  if [ "$method" != "GET" ]; then
    args+=(-H "Content-Type: application/json" -H "Idempotency-Key: $idem" --data-binary "$body")
  fi
  curl ${FMS_CURL_OPTS-} "${args[@]}"
}
```

Yang ditandatangani adalah **string badan yang sama persis** dengan yang dikirim (fungsi di atas mengirim variabel `$body` yang sama dengan yang di-hash). Untuk melihat status dan header respons (mis. `Idempotent-Replay`), awali pemanggilan dengan `FMS_CURL_OPTS=-i`. Uji koneksi:

```bash
fms GET /api/integration/v1/ping | jq .
```

### 17.3 Contoh payload

**DP** (`kind: dp`). Tanggal `paidAt` harus **tidak di masa depan** dan **≥ go-live**; contoh memakai waktu sekarang (`date` GNU):

```bash
ORDER_ID=$(cat /proc/sys/kernel/random/uuid)          # atau uuidgen
PAID_AT=$(date +%Y-%m-%dT%H:%M:%S%:z)                 # mis. 2026-12-19T14:03:22+07:00

cat > dp.json <<JSON
{
  "registration": {
    "orderId": "$ORDER_ID",
    "registeredAt": "$PAID_AT",
    "participant": { "name": "Budi Santoso", "email": "budi.uji@example.com", "phone": "08123456789", "institution": "PT Maju Jaya" },
    "program": { "id": 17, "title": "Training of Trainers BNSP", "scheduleId": 42, "scheduleStart": "2027-02-15", "scheduleEnd": "2027-02-19" },
    "pricing": { "programPrice": 3500000, "discountAmount": 250000, "promoCode": "ALUMNI25", "totalBill": 3250000 }
  },
  "payment": {
    "externalId": "midtrans:$ORDER_ID",
    "kind": "dp", "amount": 1000000, "serviceFee": 4440, "grossAmount": 1004440,
    "method": "bank_transfer", "paidAt": "$PAID_AT", "source": "midtrans",
    "midtrans": { "orderId": "$ORDER_ID", "transactionId": "uji-$ORDER_ID", "transactionStatus": "settlement" }
  }
}
JSON

fms POST /api/integration/v1/participant-payments dp.json "wp:midtrans:$ORDER_ID" | jq .
```

Hasil yang diharapkan: `201`, `invoice.status = ISSUED`, `documentType = INVOICE`, `paymentStatus = PARTIAL`, `total 3250000`, `paid 1000000`, `balance 2250000`, `created` semua `true`.

**Pembayaran penuh** (`kind: penuh`, pesanan lain, email lain, QRIS):

```bash
ORDER2=$(cat /proc/sys/kernel/random/uuid)

cat > penuh.json <<JSON
{
  "registration": {
    "orderId": "$ORDER2",
    "participant": { "name": "Siti Aminah", "email": "siti.uji@example.com" },
    "program": { "id": 17, "title": "Training of Trainers BNSP", "scheduleStart": "2027-02-15", "scheduleEnd": "2027-02-19" },
    "pricing": { "programPrice": 3500000, "discountAmount": 250000, "totalBill": 3250000 }
  },
  "payment": {
    "externalId": "midtrans:$ORDER2",
    "kind": "penuh", "amount": 3250000, "serviceFee": 2000, "grossAmount": 3252000,
    "method": "qris", "paidAt": "$PAID_AT", "source": "midtrans",
    "midtrans": { "orderId": "$ORDER2", "transactionId": "uji-$ORDER2", "transactionStatus": "settlement" }
  }
}
JSON

fms POST /api/integration/v1/participant-payments penuh.json "wp:midtrans:$ORDER2" | jq .
```

Hasil: `201`, `documentType = KWITANSI`, `paymentStatus = PAID`, `paid 3250000`, `balance 0`; pelanggan dan produk `WEB-17` dipakai ulang bila sudah ada (`created.product = false`).

### 17.4 Status dan PDF

```bash
fms GET "/api/integration/v1/participant-payments/$ORDER_ID" | jq .

fms GET "/api/integration/v1/participant-payments/$ORDER_ID/pdf" > pdf.json
jq -r '.data.contentBase64' pdf.json | base64 -d > "$(jq -r '.data.filename' pdf.json)"
# verifikasi hash: harus sama dengan .data.sha256
jq -r '.data.contentBase64' pdf.json | base64 -d | sha256sum
jq -r '.data.sha256' pdf.json
```

PDF DP berjudul INVOICE dengan "Pembayaran diterima" dan "Sisa Tagihan"; PDF pembayaran penuh berjudul KWITANSI dengan watermark LUNAS. Ambil ulang setelah setiap pembayaran baru.

### 17.5 Contoh PHP (Laravel) dengan `docs/examples/fms-client.php`

```php
<?php
require __DIR__ . '/fms-client.php';   // salin dari docs/examples/ ke proyek web

$fms = new FmsClient(getenv('FMS_BASE_URL'), getenv('FMS_KEY_ID'), getenv('FMS_SECRET'));
$payload    = json_decode(file_get_contents(__DIR__ . '/dp.json'), true, 512, JSON_THROW_ON_ERROR);
$orderId    = $payload['registration']['orderId'];
$externalId = $payload['payment']['externalId'];
$base       = '/api/integration/v1/participant-payments';

// 1) Laporkan pembayaran. Kunci idempotensi STABIL: percobaan pertama dan semua retry otomatis memakai kunci yang sama.
$res = $fms->request('POST', $base, $payload, "wp:$externalId");

if (in_array($res['status'], [200, 201], true)) {
    // 2) Ambil PDF TERKINI (jangan memakai PDF lama setelah ada pembayaran baru).
    $pdf = $fms->request('GET', "$base/$orderId/pdf");
    $d   = $pdf['body']['data'];
    $bytes = base64_decode($d['contentBase64'], true);
    if ($bytes === false || hash('sha256', $bytes) !== $d['sha256']) {
        throw new RuntimeException('PDF dari FMS rusak');
    }
    file_put_contents(__DIR__ . '/' . $d['filename'], $bytes);
    // $d['documentType'] === 'KWITANSI' → email kwitansi; 'INVOICE' → email invoice.
} elseif ($res['status'] === 429 || $res['status'] >= 500 || ($res['body']['error']['reason'] ?? '') === 'IDEMPOTENCY_IN_PROGRESS') {
    // Sementara: jadwalkan retry dengan backoff dan kunci SAMA.
} else {
    // Penolakan permanen: tandai event GAGAL (+ simpan $res['body']['error']['reason']); jangan retry otomatis.
    // Setelah Finance memperbaiki di FMS: kirim ulang dengan kunci baru "wp:$externalId:r2".
}
```

Ingat: ke FMS, kirim **string JSON yang sama** yang ditandatangani — klien contoh sudah menjamin ini (badan dibentuk sekali, lalu ditandatangani dan dikirim).

### 17.6 Skenario uji yang disarankan

| # | Skenario | Cara memicu | Hasil yang diharapkan |
|---|----------|-------------|-----------------------|
| 1 | DP | `dp.json` (§17.3) | `201`; invoice `ISSUED` `PARTIAL`; di FMS: pelanggan (Sumber "Web utama"), invoice, pembayaran di akun Midtrans |
| 2 | Retry kunci sama | kirim `dp.json` lagi dengan kunci yang sama (`FMS_CURL_OPTS=-i fms POST …`) | `201` + header `Idempotent-Replay: true`; tidak ada pembayaran baru |
| 3 | Kunci baru, isi sama | kirim `dp.json` dengan kunci `wp:midtrans:$ORDER_ID:r2` | `200`; `created.*` semua `false`; tidak ada pembayaran baru |
| 4 | Kunci sama, isi beda | ubah `amount` lalu kirim dengan kunci yang sama | `422 IDEMPOTENCY_KEY_REUSED` |
| 5 | Pembayaran penuh | `penuh.json` | `201`; `KWITANSI` `PAID`, saldo 0 |
| 6 | DP kedua pesanan sama | event baru (`externalId` baru), nominal < sisa | `201`; invoice yang sama; `created.invoice = false` |
| 7 | Status & PDF | §17.4 | status mencerminkan pembayaran; PDF berganti sesuai keadaan |
| 8 | Pelunasan | `kind: "pelunasan"` | `422 KIND_NOT_SUPPORTED`; muncul di **Pengecualian integrasi** |
| 9 | Jenis tidak cocok | `kind: "penuh"` dengan `amount` < total | `422 KIND_MISMATCH`; masuk Pengecualian |
| 10 | Kelebihan bayar | event kedua dengan `amount` > sisa | `422 OVERPAYMENT` |
| 11 | Harga tak konsisten | `totalBill` ≠ `programPrice − discountAmount` | `422 PRICE_MISMATCH` |
| 12 | Data pesanan berubah | event kedua dengan `programPrice` berbeda | `422 REGISTRATION_MISMATCH` |
| 13 | ID dipakai ulang | `externalId` lama dengan `amount` berbeda (kunci baru) | `422 EXTERNAL_ID_REUSED` |
| 14 | Sebelum go-live | `paidAt` sebelum tanggal go-live | `422 BEFORE_GO_LIVE` (tidak masuk Pengecualian) |
| 15 | Waktu di masa depan | `paidAt` 1 jam di depan | `422 PAID_AT_IN_FUTURE` |
| 16 | Akun belum diatur | Administrator mengosongkan **Akun penerima pembayaran** lalu kirim DP baru | `409 ACCOUNT_NOT_CONFIGURED`; setelah diatur, Finance menekan **Proses ulang** → invoice terbit; web kirim ulang dengan kunci `…:r2` → `200` |
| 17 | Buku ditutup | Finance menutup periode yang memuat tanggal pembayaran, lalu kirim | `409 BOOKS_CLOSED`; buka periode, **Proses ulang** |
| 18 | Autentikasi | tanda tangan salah / jam melenceng / scope kurang | `401` / `401` / `403` |

`NUMBERING_NOT_CONFIRMED` hanya dapat diuji sebelum Administrator mengonfirmasi penomoran; `ACCOUNT_OPENING_DATE` baru terjadi bila saldo awal akun penerima diubah sesudah kredensial diatur; `CONCURRENT_DUPLICATE` timbul dari dua pengiriman identik yang benar-benar bersamaan (jawab: kirim ulang dengan kunci baru).

### 17.7 Ringkasan `reason` dan tindakan web

Rincian lengkap di §7. Ringkasnya, yang dilakukan web ketika `POST` ditolak:

| `reason` | HTTP | Tindakan web |
|----------|:----:|--------------|
| `IDEMPOTENCY_IN_PROGRESS`, `429`, `5xx`, timeout | 409 / 429 / 5xx | Retry otomatis, backoff, **kunci SAMA** |
| `CONCURRENT_DUPLICATE` | 409 | Tunggu beberapa detik, kirim ulang **sekali** dengan kunci **baru** (`…:r<n>`) |
| `ACCOUNT_NOT_CONFIGURED`, `NUMBERING_NOT_CONFIRMED`, `BOOKS_CLOSED`, `ACCOUNT_OPENING_DATE`, `PAID_AT_IN_FUTURE`, `INVOICE_NUMBER_COLLISION` | 409 / 422 | Event `GAGAL`; Finance/Administrator memperbaiki di FMS lalu **Proses ulang**; web **Kirim ulang** (kunci baru → `200`) |
| `PRICE_MISMATCH`, `REGISTRATION_MISMATCH`, `KIND_MISMATCH`, `OVERPAYMENT`, `EXTERNAL_ID_REUSED`, `INVOICE_CANCELLED` | 422 / 409 | Event `GAGAL`; periksa data/ledger di web (kemungkinan bug); koreksi lalu **Kirim ulang** dengan kunci baru, atau Finance menangani manual |
| `KIND_NOT_SUPPORTED` | 422 | Pelunasan belum otomatis: Finance mencatat manual di FMS; web tidak mengirim `pelunasan` sampai fase 2 |
| `BEFORE_GO_LIVE` | 422 | Abaikan (jangan kirim pesanan sebelum go-live); tidak masuk Pengecualian |
| `fieldErrors` berpath titik (tanpa `reason`) | 422 | Bug klien: perbaiki kode, jangan retry otomatis |
| `AUTH_FAILED`, `TIMESTAMP_SKEW`, `NONCE_REPLAYED`, `FORBIDDEN(_IP)` | 401 / 403 | Alarm; perbaiki rahasia/jam/IP/scope |
| `INVOICE_NOT_FOUND` (GET) | 404 | Normal: invoice belum ada (event belum diproses) |

### 17.8 Kesalahan yang sering terjadi

| Gejala | Penyebab biasa |
|--------|----------------|
| `401 AUTH_FAILED` | Badan yang ditandatangani berbeda dari yang dikirim (JSON diserialisasi ulang, baris baru di akhir), path berisi prefiks proxy, atau rahasia/Key ID salah |
| `401 TIMESTAMP_SKEW` | Jam server web melenceng > 5 menit |
| `401 NONCE_REPLAYED` | Nonce dipakai ulang — buat nonce **dan** tanda tangan baru tiap percobaan |
| `400 IDEMPOTENCY_KEY_INVALID` | Kunci di luar 8–128 karakter `[A-Za-z0-9_.:-]` |
| `400` "Content-Type harus application/json" | Header `Content-Type` tidak dikirim pada `POST` |
| `422` `fieldErrors` berpath titik | Bentuk badan salah (mis. `paidAt` tanpa offset, `grossAmount ≠ amount + serviceFee`) |
| Selalu `409` lama setelah diperbaiki | Memakai kunci idempotensi yang sama — pakai `…:r<n>` |

---

_Dokumen ini dibuat dari pembacaan kode FMS dan pembacaan read-only repositori web utama (commit `dd449f0`); v1.0 menyesuaikannya dengan implementasi FMS fase 1. Tidak ada perubahan pada repositori web utama._
