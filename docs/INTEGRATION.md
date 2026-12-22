# Integrasi mesin-ke-mesin

Cara sistem lain (website pendaftaran Laravel, Trilogika Internal Portal/HRIS) memanggil Financial Management System secara aman.
Lapisan ini adalah **fondasi**: otentikasi, anti-replay, idempotensi, scope, batas laju, audit. Endpoint bisnis ditambahkan di atasnya dan
masing-masing mendapat scope sendiri. Yang sudah ada: **pembayaran peserta dari web utama → invoice otomatis** (fase 1; kontrak lengkap
[INTEGRASI-WEB-UTAMA.md](INTEGRASI-WEB-UTAMA.md)). Reimbursement (Portal) belum ada endpoint-nya.

## 0. Daftar endpoint dan scope

Semua di bawah `https://<domain>/api/integration/v1`. Otentikasi **bukan cookie** — header `X-FMS-*` (bagian 2).

| Metode & path | Scope | Fungsi |
|---|---|---|
| `GET /ping` | (kredensial sah, tanpa scope) | Uji tanda tangan & koneksi |
| `POST /participant-payments` | `participant-payments:write` | Web utama melaporkan SATU pembayaran peserta (Midtrans) yang sudah terverifikasi → satu transaksi: pelanggan (kunci email) + produk `WEB-<id>` + invoice terbit + pembayaran ke akun penerima kredensial. `Idempotency-Key` wajib. `201` baru, `200` bila `externalId` sudah tercatat. Penolakan bisnis `409`/`422` dengan `error.reason` (katalog: INTEGRASI-WEB-UTAMA.md §7; **18 alasan** masuk kotak pada kontrak v1.2, termasuk `PROGRAM_PERIOD_REQUIRED`, `PROGRAM_PERIOD_INVALID`, `SETTLED_BY_CREDIT_NOTE` untuk era buku akrual `FRAUD_NOT_ACCEPTED` untuk status kartu `capture` yang `fraudStatus`-nya bukan `accept` (#113), dan `TAX_PROFILE_MISMATCH` bila profil pajak perusahaan PKP (#110)); alasan tertentu masuk kotak **Pengecualian integrasi** Finance |
| `GET /participant-payments/{orderId}` | `participant-payments:read` | Status ringkas: invoice + daftar pembayaran + `lastChangedAt` (`404` `reason: INVOICE_NOT_FOUND` bila belum ada invoice) |
| `GET /participant-payments/{orderId}/pdf` | `participant-payments:read` | PDF TERKINI (INVOICE bila belum lunas, KWITANSI + LUNAS bila lunas) sebagai JSON base64 (`filename`, `documentType`, `invoiceNumber`, `paymentStatus`, `sha256`, `paidAsOf`, `contentBase64`) |
| `POST /lms-sales` | `lms-sales:write` | LMS melaporkan SATU penjualan checkout e-learning yang sudah lunas → kwitansi seri `KW-LMS-` (invoice terbit + pembayaran penuh). Rincian: bagian 6 |
| _(belum ada)_ | `reimbursements:write` · `reimbursements:read` | Portal HRIS — scope terdaftar, endpoint ditunda |

Scope hanya bisa dipilih Administrator saat membuat/mengubah kredensial (`src/lib/integration/scopes.ts`). Kredensial web utama diberi `participant-payments:write` **dan** `participant-payments:read`; kredensial hanya-baca tidak dapat `POST` (`403`).

## 1. Mengaktifkan

1. Buat kunci induk **sekali** di server: `openssl rand -hex 32`, isi `INTEGRATION_MASTER_KEY` pada environment aplikasi, jalankan ulang.
   Kosong = seluruh API mesin menjawab 503 dan pembuatan kredensial ditolak.
   **Jangan mengganti kunci ini** setelah kredensial dipakai: semua rahasia diturunkan darinya, jadi mengganti = semua kredensial harus dirotasi.
   Simpan di pengelola rahasia yang sama dengan `DATABASE_URL`; sertakan di prosedur backup *terpisah* dari backup database.
2. Masuk sebagai **Administrator** → Pengaturan → **Integrasi** → *Buat kredensial*: beri nama sistem pengirim, centang **scope** seperlunya
   (least privilege), opsional daftar IP dan batas per menit. Salin **Key ID** dan **Rahasia**; rahasia hanya tampil sekali.
3. Pasang keduanya di sistem pengirim (mis. `.env`), bukan di repository.
4. **Kredensial pembayaran peserta (website)** — dua isian tambahan menentukan ke mana dan sejak kapan pembayaran dibukukan; tanpa keduanya `POST` ditolak `409 ACCOUNT_NOT_CONFIGURED`:
   - **Akun penerima pembayaran** — akun kas/bank FMS (mis. "Midtrans (dalam penyelesaian)") tempat pembayaran peserta dicatat. Harus ada dan **aktif**; **tanggal saldo awalnya harus sebelum tanggal go-live** (ketat); dan harus **akun penampung payment gateway** (keputusan CEO #108): Administrator lebih dulu menetapkannya di Pengaturan → Integrasi → *Akun penampung payment gateway* (`POST /api/integration/clearing-accounts`; penanda disimpan di tabel integrasi `integration_clearing_accounts`, bukan di tabel kas). Rekening bank/kas biasa ditolak `422` saat disimpan dan `409 ACCOUNT_NOT_CONFIGURED` saat pembayaran diproses; penanda tidak dapat dicabut selama kredensial aktif memakainya. Akunnya dibuat Administrator di Pengaturan → Keuangan (bagan akun aset **tanpa** centang "dapat dipilih pada pencatatan kas manual", lalu akun kas/bank).
   - **Tanggal go-live** — pembayaran dengan `paidAt` sebelum tanggal ini (00:00 WIB) ditolak `422 BEFORE_GO_LIVE` dan tidak dibuatkan invoice.
   - **Termin pembayaran invoice** (opsional, `invoiceTermDays`, hari kalender 0–365) — jatuh tempo invoice yang dibuat otomatis = tanggal invoice + termin; **kosong = ikut Pengaturan perusahaan** (`defaultPaymentTermDays` + `defaultDueDateBasis`, dibaca saat invoice dibuat). Dengan begitu invoice DP tidak langsung terlambat (sebelumnya selalu 0 hari). `422` untuk nilai non-bulat, < 0, atau > 365.
   Ketiganya boleh diisi saat membuat atau mengubah kredensial (`receivingCashAccountId`, `goLiveDate`, `invoiceTermDays`); pada `PATCH` field yang tidak dikirim tidak berubah dan `null` menghapus. Di bawah baris kredensial, Pengaturan → Integrasi menampilkan **checklist kesiapan**: akun penerima dipilih, akun penerima = akun penampung, go-live terisi, penomoran invoice terkonfirmasi (Pengaturan → Penomoran), dan buku belum ditutup sejak go-live.
5. Setiap kredensial otomatis memiliki satu **pengguna sistem** non-login (`api:<keyId>`, peran Finance Manager, nama `Integrasi: <nama kredensial>`) sebagai pelaku invoice, pembayaran, dan audit layanan hasil integrasi. Ia tidak tampil di daftar Pengguna, tidak dapat login, dan **nonaktif** begitu kredensial dicabut (riwayatnya tetap utuh).

Rahasia **tidak disimpan** di database: `rahasia = "fmss_" + base64url(HMAC-SHA256(INTEGRATION_MASTER_KEY, "fms-api-secret:v1:<id>:<versi>"))`.
Kebocoran database saja tidak membocorkan rahasia; rotasi = menaikkan versi.

## 2. Spesifikasi permintaan (skema `FMS1-HMAC-SHA256`)

Alamat dasar: `https://<domain>/api/integration/v1`. Setiap permintaan membawa header:

| Header | Isi |
|---|---|
| `X-FMS-Key` | Key ID (`fmsk_` + 20 heksa) |
| `X-FMS-Timestamp` | Detik Unix saat ini (selisih dengan server ≤ 300 detik) |
| `X-FMS-Nonce` | 16–64 karakter `[A-Za-z0-9_-]`, **baru untuk setiap permintaan** |
| `X-FMS-Signature` | `hex(HMAC-SHA256(rahasia, string_kanonik))` |
| `Idempotency-Key` | **Wajib** untuk metode selain GET: 8–128 karakter `[A-Za-z0-9_.:-]`, stabil per *kejadian bisnis* (mis. `midtrans:<order_id>`) |
| `Content-Type` | `application/json` bila ada badan |

String kanonik (digabung dengan `\n`, tanpa baris tambahan di akhir):

```
FMS1-HMAC-SHA256
<METHOD huruf besar>
<PATH, mis. /api/integration/v1/ping>        ← tanpa host & query
<QUERY kanonik>                              ← pasangan nama=nilai, dikodekan RFC 3986, diurutkan menurut nama lalu nilai, digabung "&"; kosong bila tak ada
<TIMESTAMP>
<NONCE>
<sha256-heksa dari BADAN MENTAH>             ← byte persis yang dikirim; GET = sha256 string kosong
```

Hal yang sering salah: (a) tanda tangani **string badan yang sama persis** dengan yang dikirim (jangan serialisasi ulang JSON setelah menandatangani);
(b) kodekan spasi sebagai `%20`, bukan `+`; (c) kirim query dalam bentuk kanonik; (d) jangan menaruh prefiks path dari proxy ke dalam tanda tangan
— yang ditandatangani adalah path yang dilihat aplikasi.

**Vektor uji tetap** (harus sama di implementasi Anda; diverifikasi silang PHP, `openssl`, dan Node):

```
rahasia   : fmss_test-secret
POST /api/integration/v1/demo?b=2&a=1&a=%C3%A9%20%21        (nilai "é !")
timestamp : 1790000000      nonce: abcdefghijklmnop0123456789
badan     : {"nama":"Budi","jumlah":150000}
kanonik   : "FMS1-HMAC-SHA256\nPOST\n/api/integration/v1/demo\na=%C3%A9%20%21&a=1&b=2\n1790000000\nabcdefghijklmnop0123456789\ndd4f747734879562489488dc4a73adb1316fa50a188b0a14972434fb77093f86"
tanda tangan: a70c7bfcd6ecd57efd951934949329c4b5e1c770411ddb127afe47ac2be06501
```

Contoh klien siap pakai: [`docs/examples/fms-client.php`](examples/fms-client.php) (Laravel/PHP, tanpa dependensi) dan
[`docs/examples/fms-client.mjs`](examples/fms-client.mjs) (Node ≥ 18). Uji kredensial baru: `GET /api/integration/v1/ping`.

## 3. Respons & galat

Sukses: `{ "data": … }`. Galat: `{ "error": { "code", "message", "requestId", … } }`. Setiap respons membawa `X-Request-Id` (sertakan saat melapor masalah)
dan `Cache-Control: no-store`.

| Status | `code` | Arti & tindakan pengirim |
|---|---|---|
| 401 | `AUTH_FAILED` | Key tidak dikenal / dicabut / tanda tangan salah — **sengaja tidak dibedakan**. Periksa rahasia, badan mentah, path, query. Jangan ulangi tanpa perbaikan. |
| 401 | `TIMESTAMP_SKEW` | Jam pengirim melenceng > 300 dtk (`serverTime` ikut dikirim). Sinkronkan NTP. |
| 401 | `NONCE_REPLAYED` | Nonce sudah dipakai. Buat nonce baru *dan tanda tangan baru* untuk percobaan ulang. |
| 403 | `FORBIDDEN` / `FORBIDDEN_IP` | Scope kurang / IP tidak terdaftar. |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` / `_INVALID` | Header kunci idempotensi hilang atau salah format. |
| 409 | `IDEMPOTENCY_IN_PROGRESS` | Permintaan berkunci sama sedang diproses. Tunggu `Retry-After` lalu kirim ulang. |
| 422 | `IDEMPOTENCY_KEY_REUSED` | Kunci sama dipakai untuk isi/path/query berbeda. |
| 413 | `PAYLOAD_TOO_LARGE` | Badan > 1 MB. |
| 429 | `RATE_LIMITED` | Lewati batas/menit atau terlalu banyak otentikasi gagal dari IP itu. Hormati `Retry-After`. |
| 503 | `INTEGRATION_DISABLED` | Server belum diberi `INTEGRATION_MASTER_KEY`. |
| 422/400/404/409 | `VALIDATION`, … | Galat bisnis dari endpoint; deterministik. |

**Percobaan ulang yang benar:** pakai `Idempotency-Key` yang SAMA, isi yang sama, nonce & tanda tangan BARU. Jawaban sebelumnya diputar ulang
(header `Idempotent-Replay: true`, status asli — mis. `201` — dan badan yang sama persis) tanpa menjalankan ulang. Galat 4xx bisnis ikut diputar ulang (deterministik; disimpan 7 hari, sesudah itu kunci dianggap kedaluwarsa — lihat *Pembersihan* di bagian 4); galat 5xx tidak disimpan sehingga boleh dicoba lagi.
**Setelah penyebab penolakan bisnis diperbaiki di FMS** (mis. periode dibuka kembali, penomoran dikonfirmasi) kirim ulang dengan **`Idempotency-Key` baru** — kunci lama hanya memutar galat lama. Keamanan ganda tetap terjaga oleh kunci alami endpoint
(untuk pembayaran peserta: `payment.externalId`; kiriman ulang dengan kunci baru atas pembayaran yang sudah tercatat dijawab `200`, bukan dicatat dua kali).
Gunakan backoff eksponensial dengan jitter (mis. 2, 4, 8, 16 dtk, maks 5 kali) dan simpan kejadian yang gagal permanen di antrean pengirim untuk ditinjau manual.

Galat bisnis endpoint membawa `error.reason` (kode mesin huruf besar yang stabil) selain `code`; contoh: `{"error":{"code":"CONFLICT","message":"Buku sudah ditutup sampai …","reason":"BOOKS_CLOSED"}}`.
Katalog `reason` pembayaran peserta dan tindakan yang disarankan: [INTEGRASI-WEB-UTAMA.md §7](INTEGRASI-WEB-UTAMA.md).

## 4. Operasional

- **Rotasi** (Integrasi → *Rotasi rahasia*): pilih masa tenggang (0/15 menit/1 jam/24 jam) agar rahasia lama tetap sah sementara rahasia baru dipasang di pengirim.
  Rotasi dilakukan berkala (saran: tiap 6 bulan) dan segera bila ada dugaan kebocoran.
- **Pencabutan**: berlaku seketika dan tidak dapat dibatalkan (dijaga trigger database); buat kredensial baru bila perlu. Pengguna sistem kredensial itu ikut nonaktif; pengecualian integrasi yang masih terbuka atas namanya tidak dapat lagi **diproses ulang** (hanya **ditandai selesai** dengan alasan).
- **Daftar IP**: efektif bila server melihat IP asli pengirim (`TRUST_PROXY=true` di belakang proxy tepercaya). Bila IP tidak dapat ditentukan dan daftar diisi, permintaan ditolak.
- **Audit**: pembuatan/ubah/rotasi/pencabutan (termasuk akun penerima & go-live, nilai lama dan baru) tercatat atas nama Administrator; perubahan data lewat API tercatat atas nama `api:<keyId>` beserta nama kredensial dan IP. Untuk pembayaran peserta ada dua lapis: audit mesin (`integration.participant-payment.recorded` / `.duplicate` / `.rejected`, berisi `requestId`, `orderId`, `externalId`, `invoiceId`) dan audit layanan biasa atas nama pengguna sistem (`invoice.issue`, `payment.record`, …). Permintaan `GET` tidak diaudit.
- **Kotak masuk pengecualian** (Finance Manager & Administrator, menu **Pengecualian integrasi**): penolakan bisnis atas pembayaran peserta tidak hilang — payload lengkap tersimpan sampai Finance menekan **Proses ulang** (menjalankan pemrosesan yang sama atas nama kredensial pengirim) atau **Tandai selesai** (alasan wajib). Lonceng dan notifikasi desktop memberi tahu. Lihat INTEGRASI-WEB-UTAMA.md §8.4 dan Panduan Finance Manager.
- **Pembersihan**: nonce > 1 hari dan kunci idempotensi selesai > 7 hari dihapus otomatis (oportunistik). **[R7-E7, keputusan #120]** Selain itu pekerja harian `db:integration-retention` (DEPLOYMENT.md bagian 5b; wajib bila integrasi pembayaran peserta dipakai) **mengosongkan jawaban tersimpan** yang lebih tua dari 7 hari (barisnya dan sidik permintaannya tetap, tidak bergantung lalu lintas) dan mengaburkan data pribadi pada pengecualian yang ditutup > 90 hari. Kunci yang jawabannya sudah dikosongkan diperlakukan **kedaluwarsa**: kiriman ulang dengan kunci dan isi yang sama dijalankan lagi (kunci alami endpoint menjaga agar tidak ada yang ganda; pembayaran peserta yang sudah tercatat dijawab `200`), tidak pernah diputar ulang sebagai jawaban kosong; isi berbeda dengan kunci yang sama tetap `422 IDEMPOTENCY_KEY_REUSED`. Rincian: INTEGRASI-WEB-UTAMA.md §8.13.
- **Pemantauan**: kolom *Terakhir dipakai* (waktu & IP) di halaman Integrasi; lonjakan 401/429 muncul di log aplikasi dengan `requestId`.

## 5. Untuk pengembang: menambah endpoint

```ts
// src/app/api/integration/v1/<nama>/route.ts
export const POST = machineRoute({ scope: "reimbursements:write" }, async ({ json, principal }) => {
  const input = json(schema);                       // badan mentah sudah diverifikasi tanda tangannya
  return created(await service(principal, input));  // pakai writeMachineAudit(tx, principal, …) di transaksi yang sama
});
```

Aturan: (1) scope baru didaftarkan di `src/lib/integration/scopes.ts` **bersama** endpoint-nya; (2) handler harus punya kunci unik alami
(mis. `order_id` unik di database) sebagai lapis kedua setelah idempotensi; (3) jangan membaca `req` lagi — pakai `rawBody`/`json`;
(4) jangan mengembalikan data di luar kebutuhan pemanggil; (5) tambahkan tes di `tests/integration/` dan perluas E2E.

Pelajaran dari endpoint pembayaran peserta (`src/server/services/participant-payments.ts`):
(6) **galat Prisma dan pesan trigger database tidak diterjemahkan** oleh `machineRoute` (jadi `500`, kunci idempotensi dibebaskan, dan pengirim mengulang tanpa akhir) —
periksa semua kondisi di muka di service, tangkap `P2002` pada kunci alami sendiri, dan lempar `AppError` ber-`reason` (`new AppError("CONFLICT", pesan, undefined, { reason })`); pesan trigger yang tetap dapat kalah balapan (tutup buku kas/akrual, saldo awal akrual terkunci, nota kredit melebihi sisa, periode wajib) diterjemahkan di `translateKnownError` — string-nya SALINAN PERSIS dari migrasi dan dikunci tes unit, jadi menambah/mengubah pesan trigger berarti memperbarui keduanya;
(7) **BigInt** harus dikonversi ke `Number` sebelum dikembalikan (respons dan kolom JSON idempotensi tidak dapat menyerialisasinya);
(8) respons sukses hanya JSON (`{ data }`) tanpa header kustom dan tanpa badan biner — PDF dikirim sebagai base64;
(9) penolakan bisnis yang perlu ditindaklanjuti manusia ditulis ke tabel terpisah **setelah** transaksi gagal (transaksi yang di-rollback tidak dapat menyimpannya) lalu galat dilempar ulang;
(10) rute untuk **manusia** (mis. kotak masuk pengecualian) berada di luar `v1`, memakai `route(...)`, bukan `machineRoute(...)` (dijaga `tests/unit/api-routes.test.ts`).

## 6. Penjualan checkout LMS (`POST /lms-sales`)

Kontrak bentuk kiriman: `docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md` di repositori LMS; contoh bersama: `tests/fixtures/kontrak-fixtures-lms-fms-v1.json` (18 kasus).
Selisih terhadap keputusan #104–#133 yang masih menunggu jawaban: [USULAN-KEPUTUSAN-LMS-SALES.md](USULAN-KEPUTUSAN-LMS-SALES.md).

### 6.1 Yang terjadi saat diterima

Satu transaksi basis data: pelanggan → invoice terbit seri `KW-LMS-{YYYY}-{SEQ:6}` (terpisah dari seri invoice B2B) → pembayaran penuh ke akun penampung
Midtrans → baris pencocokan settlement → audit. Tanpa PPN. Pendapatan diakui harian sepanjang masa akses tiap item (`access_start` sampai `access_end` − 1 hari).
Gagal di langkah mana pun: tidak ada yang tersimpan dan tidak ada nomor terpakai.

### 6.2 Menyiapkan (sekali)

1. **Produk** (Finance Manager atau Administrator, menu **Produk**): buat satu produk per kelas e-learning, kode `EL-[program]-[level]` (keputusan #131), mis.
   `EL-PTOT-L4` dan `EL-CHEF-L<angka level sesuai admin web>`. Cara pengakuan biarkan **Sepanjang program** (bawaan). Kode harus sama persis dengan isian kursus di LMS.
2. **Akun penampung**: akun yang sama dengan web utama (#130). Tanggal saldo awalnya harus **sebelum** tanggal penjualan pertama yang dikirim
   (penjualan bertanggal sama dengan saldo awal ditolak `ACCOUNT_OPENING_DATE`).
3. **Kredensial** (Administrator, Pengaturan → Integrasi): kredensial baru khusus LMS, centang hanya `lms-sales:write`, pilih akun penerima. Tanggal go-live opsional.
   Checklist kesiapan di halaman itu belum mencakup kredensial LMS.
4. **Penomoran invoice** sudah dikonfirmasi (Pengaturan → Penomoran). Seri `KW-LMS-` mulai dari 1 tiap tahun tanpa pengaturan tambahan.
5. **Buku akrual**: `accrualStartDate` terisi (2027-01-01).

### 6.3 Jawaban

| Status | Isi | Arti |
|---|---|---|
| 201 | `data.receipt_number` (juga `invoice_id`, `total`, `tax`, `payment_date`, `flags`) | Kwitansi dibuat |
| 200 | sama | `lms_transaction_id` sudah tercatat dengan isi yang sama |
| 409 | `error.code` = `error.reason` = `LMS_TRANSACTION_CONFLICT` | Sudah tercatat dengan isi berbeda; periksa manual |
| 400 | `IDEMPOTENCY_KEY_INVALID` | Kunci bukan `lms-tx:<lms_transaction_id>` atau `lms-tx:<id>:r<n>` |
| 422 | `error.reason` | Lihat tabel di bawah. Tidak ada yang tersimpan |

| `reason` | Cara memperbaiki (lalu kirim ulang dari LMS dengan kunci `:r<n>`) |
|---|---|
| `PERIOD_CLOSED` | Buka kembali periode, atau catat manual |
| `PRODUCT_CODE_UNKNOWN` | Buat/aktifkan produk `EL-…` atau betulkan kode di LMS |
| `PRODUCT_NOT_PROGRAM` | Ubah cara pengakuan produk menjadi sepanjang program |
| `AMOUNT_MISMATCH` | Perbaiki pembagian harga item di LMS |
| `ACCESS_PERIOD_INVALID` | Masa akses kosong, terbalik, atau > 366 hari |
| `BEFORE_START_DATE` | Sebelum 1 Jan 2027 (atau sebelum go-live kredensial): tidak lewat jalur ini |
| `PAID_AT_IN_FUTURE` | Jam server LMS melenceng |
| `ACCOUNT_NOT_CONFIGURED`, `ACCOUNT_OPENING_DATE` | Periksa akun penerima kredensial |
| `NUMBERING_NOT_CONFIRMED`, `NUMBER_COLLISION` | Pengaturan → Penomoran |
| `TAX_PROFILE_MISMATCH` | Profil perusahaan bertanda PKP |
| `CLIENT_INACTIVE` | Kredensial dicabut |

### 6.4 Tugas harian Finance

- **`/lms-exceptions`** (belum ada di menu; simpan sebagai bookmark): kwitansi di atas Rp 5.000.000 (perlu e-meterai), metode bayar tak dikenal, dan pelunasan manual.
- **Pencocokan settlement**: impor laporan Midtrans seperti biasa; penjualan LMS ikut dicocokkan per `order_id` dan nominal. Pelunasan manual tidak punya transaksi
  Midtrans sehingga tidak ikut: pastikan dananya, dan bila masuk rekening bank catat Transfer dari akun penampung.
- **Antrean `perlu_ditinjau` di LMS**: penolakan 422 **belum** disimpan di kotak Pengecualian FMS. Antrean itu harus kosong sebelum tutup buku bulanan.

### 6.5 Identitas pelanggan

Individu: email pembeli (memakai ulang pelanggan web utama beremail sama). Perusahaan: NPWP (15/16 digit, termasuk pelanggan yang dibuat manual);
tanpa NPWP: pasangan nama perusahaan + email. Data pelanggan yang sudah ada tidak ditimpa.

