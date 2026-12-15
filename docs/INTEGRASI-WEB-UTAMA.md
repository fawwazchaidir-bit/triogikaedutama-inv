# Integrasi Web Utama → FMS: invoice otomatis dari pembayaran Midtrans

> **Status: DRAF KONTRAK v0.1 — untuk di-review pemilik. Belum ada satu baris kode pun yang dibangun** (FMS maupun web utama).
> Dokumen ini mengunci _apa_ yang dijanjikan kedua sistem satu sama lain. Setelah disetujui, dokumen ini menjadi acuan
> implementasi dan tes (setiap aturan di §6 dan setiap error di §7 harus punya tes).
>
> Dasar teknis yang sudah ada: lapisan integrasi mesin-ke-mesin FMS (`docs/INTEGRATION.md`, `machineRoute`, HMAC `FMS1-HMAC-SHA256`,
> `Idempotency-Key`, scope). Keputusan bisnis: `docs/BUSINESS-DECISIONS.md` nomor 68.

---

## 1. Keputusan pemilik (sudah final)

| # | Keputusan | Konsekuensi teknis |
|---|-----------|--------------------|
| 1 | **Invoice terbit otomatis**, tanpa persetujuan Finance. Finance mendapat **laporan pengecualian** (hal yang gagal/ditolak). | Endpoint membuat _dan_ menerbitkan invoice dalam satu transaksi. Penolakan bisnis permanen disimpan di kotak masuk pengecualian (§8.4). |
| 2 | Dibuat **akun FMS "Midtrans (dalam penyelesaian)"**. Pembayaran masuk ke akun ini; saat Midtrans mencairkan ke BCA, Finance mencatat **Transfer** akun Midtrans → BCA. | Kredensial integrasi punya pengaturan "akun penerima pembayaran" (§8.5). Pelunasan/pencairan = fase 3. |
| 3 | **Biaya layanan Midtrans (admin fee) tidak dicatat di FMS.** Hanya nominal program. Selisih kecil dibereskan saat pencairan. | `payment.amount` = nominal program (tanpa admin fee). `serviceFee` dikirim hanya sebagai informasi/rekonsiliasi. |
| 4 | **Tanpa PPN** (non-PKP). | Konfigurasi pajak kosong, tidak ada baris pajak. Bila kelak PKP → perubahan kontrak versi baru. |
| 5 | **Satu pelanggan per peserta**, kunci unik = **email** (huruf kecil). | Pelanggan asal web diidentifikasi `(sumber=web-utama, email)`, bukan nama+kota (§8.2). |
| 6 | **Hanya pesanan online berbayar setelah tanggal go-live.** Pesanan gratis, manual, dan data lama/migrasi **tidak** dibuatkan invoice. | Filter ada di web (kirim) **dan** di FMS (tolak bila `paidAt` < go-live: `BEFORE_GO_LIVE`). Pelunasan manual → fase 2. |

---

## 2. Alur ringkas (fase 1)

```
Peserta daftar & bayar (Midtrans, rekening BCA)
        │
        ▼
Web utama: webhook Midtrans → re-fetch status → PembayaranService::catatDariMidtrans (SUDAH ADA)
        │  commit DB sukses
        ▼
Web utama: tulis baris OUTBOX (event "pembayaran peserta")            ← baru, di web
        │  command terjadwal mengirim (retry dengan backoff)
        ▼
FMS  POST /api/integration/v1/participant-payments                    ← baru, di FMS
        │  satu transaksi: upsert pelanggan + produk → buat & terbitkan invoice
        │                  → catat pembayaran ke akun "Midtrans (dalam penyelesaian)"
        ▼  201/200 {invoice, payment, customer}
Web utama: GET …/participant-payments/{orderId}/pdf                   ← baru, di FMS
        ▼
Web utama: kirim email ke peserta (lampiran PDF)                      ← baru, di web
          • DP    → INVOICE (menampilkan "Pembayaran diterima / Sisa Tagihan")
          • Lunas → KWITANSI (watermark LUNAS)
```

Jaminan desain:

- **Pendaftaran & konfirmasi pembayaran peserta tidak pernah menunggu FMS.** FMS mati = invoice tertunda, bukan peserta gagal daftar.
- **Satu pembayaran terverifikasi = paling banyak satu pencatatan di FMS** (idempotensi berlapis: `Idempotency-Key` + kunci alami `externalId`).
- **Invoice FMS tidak pernah ditulis ulang** setelah terbit (snapshot immutable — aturan FMS yang sudah ada).

---

## 3. Prinsip kontrak

1. **Rupiah = bilangan bulat** (tanpa desimal/pemisah ribuan), semua nominal ≥ 0.
2. **Waktu = ISO-8601 dengan offset** (`2027-01-10T14:03:22+07:00`). Tanggal invoice FMS = tanggal `paidAt` di zona **Asia/Jakarta**.
3. **JSON UTF-8**, `Content-Type: application/json`, badan ≤ 1 MB.
4. **Event, bukan perintah CRUD**: web melaporkan fakta ("pembayaran X sebesar Y sudah terverifikasi"); FMS memutuskan pembukuannya.
5. **Data pribadi minimal**: hanya nama, email, (opsional) telepon & instansi. Tidak ada tanggal lahir/KTP/alamat.
6. **Bahasa pesan error**: Indonesia (konsisten dengan FMS); kode mesin (`reason`) berbahasa Inggris huruf besar, stabil, tidak berubah antar versi.
7. **Versi**: path `/api/integration/v1`. Perubahan yang merusak → `v2`; penambahan field opsional tidak menaikkan versi (web wajib mengabaikan field tak dikenal di respons).

---

## 4. Autentikasi, scope, dan batas

Memakai lapisan yang **sudah ada** (`docs/INTEGRATION.md`):

- Header: `X-FMS-Key`, `X-FMS-Timestamp`, `X-FMS-Nonce`, `X-FMS-Signature` (HMAC-SHA256 atas string kanonik termasuk sha256 badan), toleransi jam ±300 dtk, nonce sekali pakai, daftar IP yang diizinkan, rate limit per kredensial.
- Scope (`src/lib/integration/scopes.ts`):
  - `participant-payments:write` — **sudah terdaftar**; dipakai `POST`.
  - `participant-payments:read` — **baru**; dipakai `GET` status & PDF.
- Metode penulis wajib header `Idempotency-Key` (8–128 karakter `[A-Za-z0-9_.:-]`).
  **Nilai yang diusulkan:** `wp:<payment.externalId>` untuk percobaan pertama dan retry otomatis (mis. `wp:midtrans:9b1f…-uuid`); `wp:<externalId>:r<n>` (n = 2, 3, …) untuk **kirim ulang manual setelah kegagalan bisnis permanen diperbaiki** (alasan di bawah).
  Ulang dengan kunci sama + badan sama → respons tersimpan + header `Idempotent-Replay: true`. Kunci sama + badan beda → `422 IDEMPOTENCY_KEY_REUSED`. Sedang diproses → `409 IDEMPOTENCY_IN_PROGRESS` (+`Retry-After`).
  **Perilaku FMS yang sudah ada (diverifikasi di `machine-route.ts`):** hasil handler — **termasuk error bisnis 4xx** — disimpan sebagai `DONE` selama 7 hari dan diputar ulang untuk kunci yang sama. Jadi setelah Finance memperbaiki penyebab penolakan (mis. membuka periode), kirim ulang dengan kunci yang **sama** akan mendapat error lama; wajib pakai kunci baru (`…:r2`). Keamanan tetap terjaga karena dedupe kunci alami `externalId` (§6 langkah 7). Hanya galat tak terduga (5xx) yang membebaskan kunci untuk dicoba ulang.
- Satu kredensial khusus integrasi ini (mis. nama "Web Utama — pembayaran peserta"), IP allowlist = IP server web utama. Rahasia hanya di `.env` web (`FMS_KEY_ID`, `FMS_SECRET`) — **tidak pernah** di repo/log.

Contoh klien sudah ada: `docs/examples/fms-client.php` (cocok untuk Laravel) dan `fms-client.mjs`.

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
    "registeredAt": "2027-01-10T13:58:41+07:00",
    "participant": {
      "name": "Budi Santoso",                              // wajib, 2–150 karakter
      "email": "budi@example.com",                         // wajib, valid; dinormalisasi huruf kecil → kunci pelanggan
      "phone": "08123456789",                              // opsional
      "institution": "PT Maju Jaya"                        // opsional
    },
    "program": {
      "id": 17,                                            // id_program di web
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
    "kind": "dp",                                          // "dp" | "penuh"   (fase 2: "pelunasan")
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

**Respons sukses**

- `201 Created` — pembayaran baru dicatat (dan invoice dibuat bila ini event pertama untuk `orderId`).
- `200 OK` — `externalId` sudah pernah dicatat dengan isi sama (pengulangan yang selamat; `created.payment=false`).

```jsonc
{
  "data": {
    "invoice": {
      "id": "…uuid…",
      "number": "INV/2027/00457",                // nomor resmi FMS
      "status": "ISSUED",
      "documentType": "INVOICE",                 // "INVOICE" (belum lunas) | "KWITANSI" (lunas)
      "paymentStatus": "PARTIAL",                // "PARTIAL" | "PAID"
      "issuedAt": "2027-01-10",
      "dueDate": "2027-01-10",
      "total": 3250000,
      "paid": 1000000,
      "balance": 2250000
    },
    "payment": { "id": "…uuid…", "externalId": "midtrans:9b1f…", "amount": 1000000, "paidAt": "2027-01-10T14:03:22+07:00" },
    "customer": { "id": "…uuid…", "name": "Budi Santoso", "email": "budi@example.com" },
    "created": { "invoice": true, "payment": true, "customer": true, "product": false }
  }
}
```

Catatan: format nomor di atas ilustratif — FMS memakai penomoran yang sudah dikonfirmasi Administrator (`invoiceNumberConfirmedAt`).

### 5.2 `GET /participant-payments/{orderId}` — status ringkas

Scope `participant-payments:read`. `404 NOT_FOUND` (`reason: INVOICE_NOT_FOUND`) bila belum ada invoice untuk `orderId`. Respons: objek `invoice` yang sama seperti §5.1 + daftar `payments[]` (`externalId`, `amount`, `paidAt`, `reversed`) + `lastChangedAt`. Dipakai web untuk rekonsiliasi dan menampilkan status "invoice tertunda/terbit" di panel admin.

### 5.3 `GET /participant-payments/{orderId}/pdf` — ambil PDF terkini

Scope `participant-payments:read`.

**Format (usulan v1): JSON dengan PDF base64** — tidak butuh perubahan `machineRoute` (saat ini hanya JSON), ukuran PDF kecil.

```jsonc
{
  "data": {
    "filename": "INV-2027-00457.pdf",           // atau KWITANSI-… bila lunas
    "contentType": "application/pdf",
    "documentType": "INVOICE",                  // "INVOICE" | "KWITANSI"
    "invoiceNumber": "INV/2027/00457",
    "paymentStatus": "PARTIAL",
    "sha256": "…hex…",                          // hash byte PDF, untuk verifikasi
    "paidAsOf": 1000000,                        // pembayaran yang tercermin di PDF
    "contentBase64": "JVBERi0x…"
  }
}
```

- PDF **mencerminkan keadaan saat diminta** (judul berubah menjadi KWITANSI + watermark LUNAS ketika lunas). Web wajib mengambil ulang setelah **setiap** pembayaran baru; jangan menyimpan PDF lama sebagai "terbaru".
- Alternatif (ditunda): respons biner `application/pdf` bila nanti `machineRoute` mendukung badan biner.

### 5.4 Disediakan tempat untuk fase 2 (belum diimplementasi, hanya dicadangkan)

| Endpoint | Tujuan |
|----------|--------|
| `POST /participant-payments` dengan `payment.kind = "pelunasan"` (+ `source: "manual"`) | pelunasan yang dicatat admin di web |
| `POST /participant-payments/{orderId}/refunds` | refund Midtrans/manual |
| `POST /participant-payments/{orderId}/payments/{externalId}/void` | pembayaran dibatalkan (`void` di ledger web) |
| `POST /participant-payments/{orderId}/cancel` | pendaftaran dibatalkan → invoice dibatalkan (hanya bila total terbayar 0 setelah refund) |

---

## 6. Aturan pemrosesan di FMS (semua dalam **satu transaksi**)

**Urutan pemeriksaan** (gagal di langkah mana pun → tidak ada yang tersimpan, kecuali catatan pengecualian §8.4):

1. Validasi skema, nominal bilangan bulat, `totalBill == programPrice − discountAmount`, `grossAmount == amount + serviceFee`, `0 < amount`.
2. Kredensial punya "akun penerima pembayaran" terkonfigurasi dan aktif → bila tidak: `409 ACCOUNT_NOT_CONFIGURED`.
3. `paidAt` ≥ tanggal go-live kredensial → bila tidak: `422 BEFORE_GO_LIVE`.
4. Penomoran invoice sudah dikonfirmasi Administrator → bila tidak: `409 NUMBERING_NOT_CONFIRMED`.
5. Tanggal invoice (WIB dari `paidAt`) tidak berada di periode **buku tertutup** (`assertBooksOpen`) → bila tidak: `409 BOOKS_CLOSED`.
6. Tanggal ≥ tanggal saldo awal akun penerima → bila tidak: `409 BEFORE_ACCOUNT_OPENING`.
7. Dedupe kunci alami: `externalId` sudah ada → bila isi sama → `200` (isi yang tersimpan); bila `amount`/`paidAt`/`orderId` beda → `422 EXTERNAL_ID_REUSED`.

**Pelanggan** — cari `(sumber=web-utama, email)`:
- ada → pakai; nama **tidak** ditimpa (nama di invoice lama tidak berubah) — perbedaan nama dicatat di audit.
- tidak ada → buat. Keunikan nama+kota yang ada tidak berlaku untuk pelanggan asal web (§8.2).

**Produk** — kode `WEB-<program.id>` (di-upsert; judul program diperbarui bila berubah, tidak memengaruhi invoice lama). Satuan "Peserta" (usulan; §14-3).

**Invoice** (hanya pada event pertama per `orderId`):
- Tanggal terbit = tanggal `paidAt` (WIB); **jatuh tempo = tanggal yang sama** (termin 0).
- **Satu baris**: deskripsi = `"<program.title> — Peserta: <nama> — Jadwal: <mulai–selesai>"`, qty 1, harga satuan = `programPrice`, diskon = `discountAmount`, **tanpa pajak**.
- Total invoice harus = `totalBill` (cek silang; selisih → `422 PRICE_MISMATCH`).
- Langsung status `ISSUED` (keputusan #1). Snapshot perusahaan (logo/cap/TTD/rekening) diambil **saat terbit** — lihat prasyarat §11.
- Event berikutnya untuk `orderId` yang sama **tidak** mengubah invoice; bila `pricing.totalBill` berbeda dengan yang tersimpan → `422 REGISTRATION_MISMATCH`.

**Pembayaran**:
- `kind=dp` → `amount < sisa tagihan`; `kind=penuh` → `amount == total`; akumulasi `paid ≤ total` (kelebihan → `422 OVERPAYMENT`).
- Dicatat ke akun penerima, tanggal = tanggal `paidAt`, `externalRef = externalId`, referensi = id transaksi Midtrans, dibuat oleh pengguna sistem integrasi (audit `api:<keyId>`).
- **Tanpa bukti file** (aturan bukti DP #63 berlaku untuk DP yang ditagih _saat terbit_ oleh staf; di sini pembayaran terverifikasi Midtrans adalah buktinya — verifikasi sumber via `midtrans.transactionId`).
- Efek pembukuan (basis kas FMS): `Dr akun "Midtrans (dalam penyelesaian)" / Cr 4-1100 Pendapatan Jasa` sebesar `amount`.

**Dampak pada dokumen**: invoice dengan `paid < total` → judul INVOICE + "Pembayaran diterima / Sisa Tagihan"; `paid == total` → KWITANSI + LUNAS.

---

## 7. Katalog error

Bentuk: `{ "error": { "code": "<KODE-FMS>", "message": "…", "reason": "<SUBKODE>", "fieldErrors": {…} } }`.

| HTTP | `code` | `reason` | Arti | Sifat → tindakan web |
|------|--------|----------|------|----------------------|
| 400 | `BAD_REQUEST` / `IDEMPOTENCY_*` | — | Header/format/badan JSON salah | **Permanen** → bug klien; alarm, jangan retry |
| 401/403 | `UNAUTHENTICATED`/`FORBIDDEN` | — | HMAC salah, jam melenceng, IP/scope tidak diizinkan | **Permanen sampai diperbaiki**; alarm; retry berkala |
| 404 | `NOT_FOUND` | `INVOICE_NOT_FOUND` | (GET) belum ada invoice | Normal |
| 409 | `CONFLICT` | `IDEMPOTENCY_IN_PROGRESS` | Kunci sedang diproses | **Sementara** → retry (hormati `Retry-After`) |
| 409 | `CONFLICT` | `BOOKS_CLOSED` | Periode pembukuan sudah ditutup | Permanen → masuk **Pengecualian** FMS |
| 409 | `CONFLICT` | `BEFORE_ACCOUNT_OPENING` | Tanggal sebelum saldo awal akun | Permanen → Pengecualian |
| 409 | `CONFLICT` | `NUMBERING_NOT_CONFIRMED` | Penomoran invoice belum dikonfirmasi | Permanen sampai Admin menyetel → Pengecualian |
| 409 | `CONFLICT` | `ACCOUNT_NOT_CONFIGURED` | Akun penerima belum diatur | Permanen sampai diatur → Pengecualian |
| 422 | `VALIDATION` | (per field) | Skema/nominal salah | Permanen → bug klien |
| 422 | `VALIDATION` | `PRICE_MISMATCH` | total ≠ harga−diskon / hasil hitung ≠ `totalBill` | Permanen → Pengecualian |
| 422 | `VALIDATION` | `REGISTRATION_MISMATCH` | Data harga beda dengan event pertama | Permanen → Pengecualian |
| 422 | `VALIDATION` | `OVERPAYMENT` | Akumulasi > total | Permanen → Pengecualian |
| 422 | `VALIDATION` | `EXTERNAL_ID_REUSED` | `externalId` sama, isi beda | Permanen → Pengecualian (+alarm) |
| 422 | `VALIDATION` | `BEFORE_GO_LIVE` | `paidAt` sebelum go-live | Permanen → abaikan (web seharusnya sudah menyaring) |
| 422 | `VALIDATION` | `IDEMPOTENCY_KEY_REUSED` | Kunci sama, badan beda | Permanen → bug klien |
| 429 | `RATE_LIMITED` | — | Terlalu cepat | **Sementara** → backoff (`Retry-After`) |
| 5xx / jaringan / timeout | — | — | Gangguan | **Sementara** → retry backoff |

**Aturan retry web**: ulangi hanya **sementara** (5xx, 429, 409 `IDEMPOTENCY_IN_PROGRESS`, timeout/jaringan) dengan _backoff_ eksponensial (mis. 1 mn, 5 mn, 15 mn, 1 jam, lalu tiap 6 jam hingga 7 hari) dan **kunci idempotensi yang sama**. Error **permanen** → tandai event `GAGAL` di outbox, tampilkan ke admin web, **berhenti retry otomatis**. Setelah penyebabnya dibereskan di FMS, tombol **"Kirim ulang"** (manual, atau dipicu dari "Proses ulang" Finance) mengirim badan yang sama dengan **`Idempotency-Key` baru** (`wp:<externalId>:r<n>`), karena kunci lama memutar ulang error lama (§4).

---

## 8. Perubahan yang dibutuhkan di FMS (usulan — belum dibangun)

### 8.1 Skema
- `invoices`: `externalSource String?`, `externalRef String?` (**unik** bersama) → `("web-utama", orderId)`.
- `payments`: `externalSource`, `externalRef` (**unik** bersama) → `("web-utama", externalId)`.
- `products`: kode `WEB-<id>` memakai kolom `code` yang sudah ada (unik).

### 8.2 Pelanggan asal web
- `customers`: `externalSource`, `externalRef` (= email huruf kecil), **unik** bersama.
- Keunikan `(normalizedName, cityKey)` saat ini mencegah dua "Budi Santoso" → dilonggarkan **hanya** untuk baris yang punya `externalSource` (dua peserta bernama sama tetapi email beda = dua pelanggan). Pelanggan manual tetap memakai aturan lama.

### 8.3 Pengguna sistem
- Tiap kredensial integrasi punya pengguna sistem non-login (peran terbatas) sebagai `createdBy` invoice/pembayaran, agar audit & pembatasan peran tetap utuh. Audit mesin: `api:<keyId>` (sudah ada via `writeMachineAudit`).

### 8.4 Kotak masuk pengecualian (`integration_events`)
- Setiap `POST` yang **ditolak secara bisnis permanen** (tabel §7: "→ Pengecualian") disimpan: waktu, `externalId`, `orderId`, kode `reason`, ringkasan badan (tanpa data pribadi berlebih), status `TERBUKA/SELESAI`.
- UI Finance: daftar **"Pengecualian integrasi"** + lonceng notifikasi (memakai notifikasi/Web Push yang sudah ada). Finance memperbaiki penyebab (mis. buka kunci periode, setel penomoran), lalu menekan **"Proses ulang"** atau web mengirim ulang.
- Laporan ini yang menjadi "ganti" persetujuan manual (keputusan #1).

### 8.5 Pengaturan kredensial
- Di layar kredensial API: **"Akun penerima pembayaran"** (akun kas FMS "Midtrans (dalam penyelesaian)") dan **tanggal go-live**.
- Akun kas "Midtrans (dalam penyelesaian)": dibuat Finance lewat modul Kas & Bank (saldo awal 0, tanggal saldo awal ≤ go-live) — **bukan** lewat form Bagan Akun.

### 8.6 Respons PDF
- Layanan penghasil PDF invoice yang sudah ada dipanggil dari endpoint; tidak ada rendering baru.

---

## 9. Tanggung jawab web utama (`web-trilogika-utama`)

> Diusulkan; web utama **tidak** diubah dalam sesi ini (akses read-only).

1. **Pemicu**: setelah `PembayaranService::catatDariMidtrans` ter-commit (`DB::afterCommit`), tulis satu baris **outbox** `fms_outbox` (`event_id` = `externalId`, `payload`, `status`, `attempts`, `next_attempt_at`, `last_error`). Tidak pernah memanggil FMS di dalam transaksi webhook.
2. **Pengirim**: command terjadwal (cron `schedule:run` sudah ada; `QUEUE_CONNECTION=sync` sehingga **tidak** memakai worker antrean) mengambil baris jatuh tempo, memanggil FMS (klien HMAC), menerapkan aturan retry §7.
3. **Filter kelayakan** (di web, sebelum menulis outbox): `sumber=midtrans`, status dibayar, bukan gratis/manual/migrasi, `dibayar_at ≥ FMS_GO_LIVE_AT`, `void` kosong.
4. **Email** (`Mailable` baru, kirim hanya **setelah** FMS merespons sukses **dan** PDF terambil): lampiran PDF; subjek/teks berbeda untuk DP vs lunas; penanda `invoice_email_sent_at` per event (cegah email ganda); kegagalan email di-retry terpisah dari pengiriman FMS.
5. **Visibilitas admin**: panel pendaftaran menampilkan status "invoice terbit / tertunda / gagal (alasan)" + tombol "Kirim ulang".
6. **Konfigurasi `.env` web**: `FMS_BASE_URL`, `FMS_KEY_ID`, `FMS_SECRET`, `FMS_GO_LIVE_AT`. Rahasia tidak di repo.
7. **Data pribadi**: kirim hanya field di §5.1; log tidak boleh memuat badan permintaan lengkap.

---

## 10. Contoh skenario (pembukuan basis kas FMS)

Harga program 3.500.000, diskon 250.000 → total 3.250.000.

| Peristiwa | Panggilan | Invoice FMS | Pembukuan |
|-----------|-----------|-------------|-----------|
| 10 Jan: DP 1.000.000 via transfer (fee 4.440) | `POST` `kind=dp, amount=1.000.000` | terbit `INV…`; total 3.250.000; terbayar 1.000.000; sisa 2.250.000 | Dr Midtrans 1.000.000 / Cr 4-1100 1.000.000 |
| Web kirim email **invoice** (PDF "Sisa Tagihan 2.250.000") | — | — | — |
| 5 Feb: peserta melunasi (online / admin catat manual) | **fase 2** `kind=pelunasan` | `PAID` → dokumen jadi **KWITANSI** | Dr akun terkait / Cr 4-1100 2.250.000 |
| Pembayaran penuh sekaligus 3.250.000 (QRIS) | `POST` `kind=penuh` | terbit & langsung `PAID` → KWITANSI | Dr Midtrans 3.250.000 / Cr 4-1100 3.250.000 |
| 12 Jan: Midtrans mencairkan ke BCA (hasil bersih) | _bukan API_ — Finance, **fase 3** | — | Transfer Midtrans → BCA; selisih fee vs biaya layanan dibereskan lewat entri kas pada akun Midtrans (mis. 4-2100 bila lebih, 6-1800 bila kurang) sebelum transfer |

---

## 11. Prasyarat go-live (checklist)

- [ ] `INTEGRATION_MASTER_KEY` terpasang di server FMS.
- [ ] Kredensial dibuat: scope `participant-payments:write` + `read`, IP allowlist = IP web utama, `TRUST_PROXY` benar.
- [ ] Akun kas "Midtrans (dalam penyelesaian)" dibuat; saldo awal 0; tanggal saldo awal ≤ go-live; dipilih sebagai akun penerima kredensial; tanggal go-live diisi.
- [ ] **Penomoran invoice dikonfirmasi Administrator** (kalau tidak: setiap event ditolak `NUMBERING_NOT_CONFIRMED`).
- [ ] **Pengaturan perusahaan (logo, cap, tanda tangan) sudah _disimpan_ sebelum invoice otomatis pertama** — gambar diambil sebagai snapshot saat terbit; invoice yang sudah terbit tanpa tanda tangan tidak bisa diperbaiki.
- [ ] Buku **belum ditutup** untuk tanggal go-live dan sesudahnya.
- [ ] Rekening BCA & blok pembayaran di PDF sudah sesuai (lihat §14-4).
- [ ] Uji coba **sandbox Midtrans** ujung ke ujung (DP, penuh, QRIS, kegagalan FMS lalu pulih) sebelum produksi.
- [ ] Web: `.env` terisi, `schedule:run` aktif, email SMTP teruji (saat ini web belum mengirim email peserta sama sekali).

---

## 12. Fase

| Fase | Isi | Status |
|------|-----|--------|
| **1** | Pembayaran Midtrans pertama (DP/penuh) → invoice terbit + PDF + email peserta; kotak masuk pengecualian | **Menunggu persetujuan kontrak ini** |
| 2 | Pelunasan DP (manual admin / online), refund, void, pembatalan pendaftaran → sinkron ke FMS (§5.4); keputusan pesanan manual & data migrasi | Direncanakan; kontrak dicadangkan |
| 3 | Laporan pengecualian lanjutan + rekonsiliasi pencairan Midtrans ke BCA (pencocokan settlement report vs saldo akun Midtrans) | Direncanakan |
| — | Reimbursement (`reimbursements:*`) | **Ditunda** — bukan prioritas |

---

## 13. Risiko utama

1. **Pelunasan/refund/void yang dicatat manual di web tidak otomatis sampai ke FMS** pada fase 1 → angka FMS bisa tertinggal dari web. Mitigasi: fase 2 + laporan selisih (web vs FMS) per `orderId`; admin web **tidak** menandai pendaftaran lunas manual tanpa memberi tahu Finance sampai fase 2 aktif.
2. **Snapshot cap/TTD** pada invoice yang terlanjur terbit tanpa pengaturan → checklist §11.
3. **Buku ditutup** sementara pembayaran masih masuk → event menumpuk di Pengecualian; Finance perlu disiplin menutup buku setelah pengecualian bersih.
4. **Duplikasi** (webhook ganda, retry) → dijaga idempotensi berlapis + tes mutasi.
5. **Ketergantungan email**: web belum punya infrastruktur email peserta → perlu diuji sebelum go-live.

---

## 14. Pertanyaan terbuka untuk Anda (jawab singkat saja)

1. **Satuan baris invoice**: "Peserta" (usulan) atau "Pax"?
2. **Pengguna sistem**: setuju satu pengguna sistem non-login per kredensial (§8.3)?
3. **Email peserta kosong/tidak valid**: web tetap kirim event? Usulan: **tidak** — pendaftaran tanpa email valid ditandai "perlu tindakan admin" dan tidak masuk FMS sampai email diperbaiki.
4. **Blok pembayaran di PDF**: rekening mana yang tampil di invoice DP (BCA lembaga)? Atau "sudah dibayar via Midtrans" tanpa rekening?
5. **Pengirim & isi email** (nama pengirim, alamat balas, teks): dibuat dari template yang Anda setujui — siapa yang menyetujui teksnya?
6. **Residu pembulatan saat pencairan**: akun mana — 4-2100 Pendapatan Lain-lain (lebih) dan 6-1800 Administrasi & Biaya Bank (kurang)? (usulan: ya)
7. **Nama program berubah** setelah invoice terbit: invoice lama **tidak** berubah (snapshot) — setuju?
8. **Kegagalan permanen lalu diperbaiki**: usulan (tanpa mengubah `machineRoute`) — kirim ulang memakai `Idempotency-Key` baru (`…:r<n>`), keamanan ganda tetap dari `externalId`. Setuju? (Alternatif: ubah `machineRoute` agar tidak menyimpan error bisnis — tidak disarankan karena menyentuh lapisan yang sudah teruji.)
9. **Pesanan dengan promo/referral**: diskon sudah tercermin di `discountAmount`; setuju hanya itu yang dikirim (tanpa kode referral pihak ketiga)?

---

_Dokumen ini dibuat dari pembacaan kode FMS dan pembacaan read-only repositori web utama (commit `dd449f0`). Tidak ada perubahan pada repositori web utama._
