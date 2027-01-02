# Jawaban developer atas dua pertanyaan audit website (paket B5)

> **Untuk:** tim audit website (penguji non-developer dan developer web).
>
> **Tanggal:** 23 Desember 2026.
>
> **Dasar:** kode FMS di head `2e048fd` (kode tahap 3 final; branch kerja `wt/tahap3-f`). Penyelidikan awal dibaca dari `2dd5d23`. Perbandingan `2dd5d23..2e048fd`
> (`git diff --stat`) menunjukkan berkas yang dipakai jawaban ini **tidak berubah**: `participant-payments.ts`, `products.ts`, `accrual/program-period.ts`, `accrual/recognition.ts`,
> `web-product.ts`, `exception-reasons.ts`, `integration-exceptions.ts`, `products-manager.tsx`, `integration-exceptions.tsx`, `permissions.ts`, `due-date.ts`, `common.ts`, `env.ts`,
> `errors.ts`, `http.ts`, `validate.ts`, `accrual-settings.ts`, `format.ts`, `prisma/`, serta tes `participant-payments-eras`, `participant-payments-translate`, `web-product-reserved`,
> `participant-payments-adversarial`, `exception-reasons`, dan e2e `accrual-program-period`. Yang berubah di rentang itu: `src/server/integration/machine-route.ts` (tiga baris:
> pengambilalihan kunci idempotensi yang jawabannya sudah dikosongkan kini juga mencocokkan nilai JSON `null`, R7-F8), `src/server/services/integration-events.ts` (pencatatan pengecualian
> kini satu transaksi pendek dengan kunci buku bersama, R7-F6), dan `tests/integration/participant-payments.test.ts` (hanya sela uji pencatatan pengecualian, R7-F6); ketiganya tidak mengubah
> satu pun jawaban di bawah, dan nomor baris `participant-payments.test.ts` yang dikutip adalah nomor di head ini.
>
> **Status:** **jawaban developer; bukan keputusan.** ~~Kebijakan baru hanya berupa usulan (**W-12**, `USULAN-KEPUTUSAN.md`, status **Menunggu CEO**).~~ **[Pembaruan tahap 4, 23 Des 2026]** Usulan **W-12** sudah dijawab CEO: **keputusan #148, opsi A** (diterima dan didokumentasikan, tanpa kode; dicatat sesi audit di branch audit, commit `fb866e9`, belum di `main`). Dokumen ini tetap jawaban developer atas pertanyaan audit website; prosedur resminya ada di kontrak §11, panduan Bab 20 dan 29, dan `STAGING.md` §7.y. Tidak ada kode yang diubah untuk jawaban ini.
>
> **Cara membaca bukti:** `berkas:baris` = baris kode di head ini (dicari ulang berdasarkan isi, bukan disalin dari catatan lama). "Tes: ..." = tes yang **dibaca**; **tidak ada tes yang dijalankan**
> (lihat bagian 4).

## Ringkasan

1. **Q1 (produk `WEB-<id>` "diakui saat terbit"): sebagian.** Sebelum pesanan pertama sebuah program tiba, **tidak ada jalur resmi di aplikasi** untuk membuat produknya (manusia ditolak `422`; produk hanya lahir dari integrasi). Sesudah pesanan pertama ditolak `PROGRAM_PERIOD_REQUIRED` atau `PROGRAM_PERIOD_INVALID`, produknya sudah ada: Administrator atau Finance Manager dapat menandainya, lalu **Proses ulang** berhasil.
2. **Jalur praktis:** bila program itu sudah punya pesanan yang lolos pada era kas (tanggal invoice < `S`), produknya sudah ada dan dapat ditandai **sebelum** pesanan era akrual pertama. Relevan terutama di staging (hari ini era kas); program yang belum pernah terjual tidak punya jalur ini.
3. **Akibat operasional:** sedikitnya satu pesanan pertama per program tanpa jadwal tertahan di Pengecualian sampai peninjau harian bertindak (#107, #123); pesanan tanpa jadwal berikutnya ikut tertahan sampai produknya ditandai. Opsi kebijakan A/B/C/D dan rekomendasi A: usulan **W-12** (menunggu CEO).
4. **Q2 (aturan `PROGRAM_PERIOD_REQUIRED`):** `HTTP 422`, `code = VALIDATION`, `reason = PROGRAM_PERIOD_REQUIRED`, pada jalur normal bila dan hanya bila: event pertama pesanan lolos semua pemeriksaan di depannya, tanggal invoice (tanggal WIB `paidAt`) `>= S`, jadwal tidak dapat dipakai (kosong, satu sisi, atau > 366 hari inklusif), dan produk `WEB-<id>` belum ditandai. Tabel kebenaran lengkap di bagian 2.3; JSON rusak dijawab `400`, bukan `422` (2.5); idempotensi di 2.6.
5. **Koreksi dokumen** yang bertentangan dengan kode sudah dikerjakan (bagian 5). Yang **belum terbukti** (sisi website, tes tidak dijalankan, dan lainnya) tercantum di bagian 4.

---

## 1. Q1: apakah produk `WEB-<id>` dapat ditandai "diakui saat terbit" sebelum pesanan web pertama program itu?

### 1.1 Jawaban tegas: sebagian

| Keadaan | Jawaban | Bukti |
|---|---|---|
| **Sebelum** pesanan pertama program itu tiba | **Tidak ada jalur resmi** untuk MEMBUAT produk `WEB-<id>`. Pembuatan lewat layar atau API Produk ditolak `422` untuk **semua peran** (Staf, Finance Manager, Administrator), dengan `fieldErrors.code` = "Awalan "WEB-" dicadangkan ...". Pemeriksaan dilakukan lebih dulu tanpa membaca database, jadi jawabannya sama ada atau tidaknya produk. | `src/server/services/products.ts:55-59` (`assertCodeNotReserved`), `:77` (`createProduct`); `src/lib/integration/web-product.ts:19,24-25`; tes: `web-product-reserved.test.ts:78` dan `:91` |
| Hanya dua tempat di `src` yang membuat produk | `createProduct` (menolak awalan `WEB-`) dan `upsertWebProduct` (milik integrasi); ditambah seed demo `DEMI-CHEF` (bukan `WEB-`). `upsertWebProduct` hanya dipanggil dari jalur sukses (`:800`) dan dari penyimpanan sesudah penolakan periode (`:691`). | `products.ts:84`; `participant-payments.ts:402` (`create`), `:792-800`, `:684-696`; `prisma/seed.ts:114` |
| **Sesudah** pesanan pertama ditolak `PROGRAM_PERIOD_REQUIRED` / `PROGRAM_PERIOD_INVALID` | **Bisa.** Produk sengaja disimpan di transaksi terpisah (di luar yang di-rollback) dan `await`-nya selesai **sebelum** galat sampai ke web; jadi saat web menerima `422` dan baris Pengecualian dibuat, produknya sudah ada. Produk itu dapat ditandai, lalu **Proses ulang** berhasil. | `participant-payments.ts:671-675` (`isPeriodRejection` -> `await keepWebProductAfterRejection`), `:684-696`; tes: `participant-payments-eras.test.ts:323` ("produk WEB-17 tetap tersimpan"), `:386` ("Proses ulang berhasil setelah produk ditandai AT_ISSUE"); `web-product-reserved.test.ts:170` (alur ujung ke ujung, lewat layanan) |
| **MENANDAI** produk `WEB-<angka>` yang sudah ada | Diizinkan **apa pun asal produknya** (dibuat integrasi atau warisan). Yang terkunci hanya **kodenya**; atribut lain, termasuk Pengakuan pendapatan, boleh diubah oleh yang berwenang. | `products.ts:56` (kode tidak berubah = lolos), `:58` (mengganti kode ditolak), `:43-47` dan `:99` (`assertRecognitionChange`); `participant-payments.ts:476-477` (bendera dibaca per kode produk) |
| Lewat SQL langsung | **Secara teknis mungkin** (tabel `products` tidak punya trigger atau constraint untuk kode maupun bendera; migrasi hanya `ADD COLUMN "revenueRecognition"`), tetapi **dilarang prosedur R7-E6**: produk `WEB-<angka>` tanpa audit `product.create` berpelaku `api:%` dianggap "bukan buatan integrasi" dan wajib dikosongkan sebelum deploy dan go-live. | `prisma/migrations/20261207000000_revenue_recognition_plans/migration.sql:14`; `scripts/sql/pra-deploy-produk-web.sql:8-9` dan `:17-24`; panduan Administrator Bab 20, "Langkah 0" |

Kesimpulan satu kalimat: **tidak ada jalur resmi di aplikasi untuk MEMBUAT produknya sebelum pesanan pertama; MENANDAI produk yang sudah ada diizinkan, dan produk itu sudah ada begitu pesanan pertama program tersebut ditolak karena periode atau pernah lolos.**

### 1.2 Urutan kejadian (kasus: era akrual, program tanpa jadwal yang dapat dipakai, tanggal invoice >= `S`, produk `WEB-<id>` belum pernah ada)

1. Web mengirim `POST` pembayaran pesanan pertama. FMS memeriksa **berurutan**: pemeriksaan tanpa database (fraud, harga, jenis; `participant-payments.ts:647-657`); dedupe `externalId` (`:745-757`); akun penerima, go-live, waktu, penomoran, **buku**, saldo awal (`:760`, isi di `:864-903`); kepemilikan `orderId` (`:763-764`). Untuk **invoice baru** disusul: profil pajak PKP (`assertNonPkp`, `:788`), jenis dan nominal terhadap `totalBill` (`assertKindFits`, `:790`), lalu **periode program** (`resolveProgramPeriod`, `:792`). Komentar kode di `:640` dan tes `participant-payments-pkp.test.ts:207` sejalan.
2. `resolveProgramPeriod` membaca `S` dan bendera produk `WEB-<id>` (`:474-478`). Produk belum ada, jadi `atIssueProduct = false`; `decideProgramPeriod` melempar `PROGRAM_PERIOD_REQUIRED` (`:470`). `upsertWebProduct` (`:800`) **belum sempat dijalankan**: tidak ada produk, pelanggan, invoice, nomor, atau pembayaran yang dibuat di transaksi ini.
3. `processParticipantPayment` menangkap galat; `isPeriodRejection` bernilai benar; fungsi itu `await keepWebProductAfterRejection` (`:671-675`): transaksi **baru** atas nama pengguna-sistem kredensial membuat produk `WEB-<id>` (bendera bawaan `PROGRAM`; nama = judul program, dipotong 160 karakter; harga dari web; kategori "Web Utama"; satuan "Peserta"; audit `product.create`) (`:684-696`, `:396-407`, `:65-70`).
4. Galat dilempar (`:674`) ke `receiveParticipantPayment` (`:1136-1142`): audit mesin `rejected` ditulis, baris `integration_events` dibuat `OPEN` (`attempts` 1; pemberitahuan ke Finance) lewat `recordIntegrationException` (`integration-events.ts:59`), dan web menerima `422 PROGRAM_PERIOD_REQUIRED`. Di FMS tidak ada invoice, pelanggan, atau pembayaran.
5. Finance Manager atau Administrator membuka **Pengecualian integrasi** dan melihat baris itu (alasan "Jadwal program tidak ada/tidak lengkap (era buku akrual)", penyebab, cara memperbaiki, judul program, peserta, nominal; `exception-reasons.ts:110-115`, `integration-exceptions.ts:66-90`). **Kode `WEB-<id>` dan `program.id` tidak tampil di baris itu**; produk dicari lewat judul program (nama produk = judul).
6. Akuntan memutuskan kebijakan pengakuan; bila diakui saat terbit, **Administrator atau Finance Manager menandai produk** (langkah layar di 1.3). Kode produk tetap terkunci.
7. Finance menekan **Proses ulang**. Pemrosesan yang sama (`processParticipantPayment`, `via: "reprocess"`) berjalan atas nama pengguna-sistem kredensial pengirim (bukan atas nama Finance; `participant-payments.ts:741-742`, `integration-exceptions.ts:165-167`, `:212-215`); Finance tercatat sebagai pelaku tindakan lewat `resolvedById` dan audit `integration.exception.reprocess` (`integration-exceptions.ts:200-208`); bendera `AT_ISSUE` dibaca ulang; hasilnya tanpa periode dengan baris `AT_ISSUE` dan rencana pengakuan `AT_ISSUE` seq 1; invoice terbit, pembayaran dicatat, pengecualian menjadi `RESOLVED/PROCESSED` (`integration-exceptions.ts:189-217`, `participant-payments.ts:462`, `:838`).
8. Pesanan berikutnya untuk program yang sama tanpa jadwal langsung `201` sebagai `AT_ISSUE` (bendera tetap; `upsertWebProduct` tidak pernah menulis `revenueRecognition`, `:408-412`). Pesanan berjadwal sah tetap dipetakan `PROGRAM` (`:461`). Kiriman ulang web untuk pesanan pertama (kunci baru) dijawab `200`.

Variasi: (a) pesanan pertama berjadwal sah, atau tanggal invoice < `S`: tidak ada penolakan, produk lahir di transaksi yang sama dengan invoice (`PROGRAM`). (b) Pesanan pertama ditolak pemeriksaan yang **lebih awal** dari periode (mis. `BOOKS_CLOSED`, `KIND_MISMATCH`, `TAX_PROFILE_MISMATCH`): produk **tidak** lahir (`:673` hanya untuk galat periode; tes `participant-payments-eras.test.ts:760-806`), jadi penandaan baru mungkin setelah pesanan itu lolos pemeriksaan tersebut dan ditolak oleh periode.

### 1.3 Siapa yang boleh dan apa yang diklik

- **Boleh menandai:** Administrator dan Finance Manager (izin `revenue:reschedule`; Administrator memegang semua izin). Staf Administrasi Keuangan **tidak**: kolom nonaktif di layar dan `403` bila nilainya diubah lewat API; Staf tetap boleh mengubah atribut produk lain selama nilai Pengakuan pendapatan tidak berubah. (`permissions.ts:86` (ADMIN), `:98` (FINANCE), `:70` (definisi izin); `products.ts:43-47`; `products-manager.tsx:94`; tes `web-product-reserved.test.ts:156`.)
- **Boleh Proses ulang dan melihat kotak Pengecualian:** Finance Manager dan Administrator (`integration:exceptions`, `permissions.ts:97`); Staf tidak melihat menunya.
- **Klik di layar:** menu **Produk** -> cari `WEB-<id>` (kolom Cari memadankan kode dan nama; produk bertanda lencana "Dari web utama") -> tombol **Edit** pada barisnya (dialog "Edit produk"; kode terkunci) -> pada **Pengakuan pendapatan (buku akrual)** pilih **Bukan program — diakui saat invoice terbit** -> **Simpan**. Lalu menu **Pengecualian integrasi** -> baris `OPEN` -> **Proses ulang** -> **Proses ulang sekarang**. (`products-manager.tsx:65-66` lencana dan tombol, `:74` judul dialog, `:94-98` pilihan; `integration-exceptions.tsx:58-60`.)
- Label tombolnya **Edit**, bukan "Ubah" (e2e `accrual-program-period.spec.ts:111` mencari tombol "Edit"). Spec itu hanya menguji Staf (kolom nonaktif) dan Finance (kolom aktif); **Administrator tidak diuji lewat UI**, melainkan lewat layanan (`web-product-reserved.test.ts:156` dan `:170`).
- Tombol Proses ulang untuk `PROGRAM_PERIOD_INVALID` **tetap tampil** dengan peringatan, tidak disembunyikan (`integration-exceptions.tsx:71`; `integration-exceptions.ts:88` `canReprocess` tidak memeriksa `fixableInFms`). Ia **berhasil** bila produk sudah ditandai `AT_ISSUE`, karena cabang `AT_ISSUE` (`participant-payments.ts:462`) mendahului cabang "terbalik" (`:463`); tes `participant-payments-eras.test.ts:340`.
- Proses ulang **sebelum** penanda diberikan: ditolak lagi dengan alasan yang sama, baris tetap `OPEN`, `attempts` + 1 (`integration-exceptions.ts:146-162`; tes `participant-payments-eras.test.ts:350`, `:386`).
- Mengubah penanda **tidak mengubah invoice yang sudah terbit** (`updateProduct` hanya menulis tabel produk dan audit, `products.ts:91-113`; baris invoice menetapkan pengakuannya saat draft). Terbukti dari kode; tidak ada tes khusus.
- Produk yang diarsipkan dan bertanda `AT_ISSUE` tetap dihormati: bendera dibaca tanpa filter `isActive` (`participant-payments.ts:476`), lalu `upsertWebProduct` mengaktifkannya kembali (`:412`). Terbukti dari kode; tidak ada tes khusus.

### 1.4 Jalur praktis: program yang sudah punya pesanan lolos pada era kas

Era kas tidak pernah menolak karena periode (`participant-payments.ts:460`), dan `upsertWebProduct` berjalan pada **setiap** pesanan yang sukses (`:800`). Jadi bila sebuah program sudah punya satu pesanan yang lolos dengan tanggal invoice < `S`, produk `WEB-<id>`-nya **sudah ada** dan Finance dapat menandainya `AT_ISSUE` **sebelum** pesanan era akrual pertama; pesanan tanpa jadwal pertama sesudah `S` lalu langsung `201` sebagai `AT_ISSUE` (`:461-462`, `:476-477`).

- **Syarat:** program itu sudah pernah terjual (dan pesanannya lolos). Produk yang sama dapat lahir juga dari pesanan era akrual yang berjadwal sah.
- **Di mana relevan:** `S` bawaan migrasi 2027-01-01 (`prisma/migrations/20261206000000_accrual_foundation/migration.sql:7`) dan hari ini masih era kas, jadi **staging** dapat memakai jalur ini. Di **produksi**, go-live paling cepat Februari 2027 (#104), sesudah `S` bawaan, sehingga semua pesanan web sudah era akrual dan jalur ini praktis tidak tersedia (kecuali `S` diatur lebih akhir daripada tanggal go-live).
- **Belum ditelusuri (dugaan):** penanda `AT_ISSUE` pada produk yang menerima pesanan era kas membuat barisnya `AT_ISSUE` dengan rencana pengakuan `AT_ISSUE` seq 1 walau tanggal invoice < `S` (`participant-payments.ts:456` dan `:460`; tes hanya untuk `S` kosong: `participant-payments-eras.test.ts:483`). Dampaknya pada inventarisasi saldo awal akrual tidak ditelusuri.
- Produk `WEB-<angka>` buatan manusia **warisan** (sebelum PR #7) juga dapat ditandai, tetapi wajib dikosongkan oleh prosedur R7-E6 sebelum go-live, sehingga bukan jalur yang direkomendasikan.

### 1.5 Gap dan konsekuensi operasional

| No | Gap | Dampak | Bukti |
|---|---|---|---|
| G1 | Tidak ada jalur resmi menandai sebelum pesanan pertama | Pesanan pertama tiap program tanpa jadwal pada era akrual **masuk Pengecualian bila produk `WEB-<id>` belum ada** ketika pesanan itu tiba. Uang sudah diterima web; invoice dan pembukuannya tertunda sampai Finance menandai produk lalu Proses ulang. Sedikitnya **satu** pesanan (yang pertama) per program tertahan; pesanan tanpa jadwal berikutnya ikut tertahan sampai produk ditandai, sesudah itu langsung lolos | 1.1, 1.2 |
| G2 | Kotak Pengecualian tidak menampilkan `program.id` atau `WEB-<id>` | Finance mencari produk lewat judul program; dua program berjudul sama dengan id berbeda menghasilkan dua produk bernama sama dan tidak terbedakan dari baris Pengecualian (dampak: dugaan) | `integration-exceptions.ts:66-74` (`summarizeBody` tanpa `program.id`) |
| G3 | Penyimpanan produk sesudah penolakan bersifat upaya terbaik | Kembali diam-diam bila kredensial tidak aktif (`:688`); hanya `console.error` bila gagal (`:693-695`). Penolakan tetap tercatat tetapi produk bisa tidak ada. Cabang gagal ini **tidak punya tes maupun mutan** (pencarian `keepWebProduct` dan "gagal menyimpan produk" di `tests/` dan `scripts/` kosong; terlindungi tidak langsung oleh `products: 1` di `participant-payments-eras.test.ts:304`). Pemulihan (dugaan): Proses ulang yang ditolak lagi memanggil fungsi yang sama | `participant-payments.ts:684-696` |
| G4 | Produk lahir hanya bila pesanan mencapai pra-cek periode | Pesanan pertama yang tertahan pemeriksaan lebih awal (buku ditutup, akun belum dikonfigurasi, dst.) belum menghasilkan produk | `:673`; tes `participant-payments-eras.test.ts:760-806` |
| G5 | Dokumen menyuruh membuat atau menandai produk sebelum pesanan pertama | Mustahil sejak commit `056700b` (21 Des 2026, 17:23 UTC) yang mencadangkan awalan `WEB-`; kalimat kontrak §11 ditulis `f983586` (20 Des 2026, 04:59 UTC) dan kalimat Bab 20 ditulis `e43175f` (20 Des 2026, 05:57 UTC), keduanya sebelum kode itu, sehingga tidak tersinkron (`2bab66c`, 21 Des 2026 15:15 UTC, hanya menambahkan rujukan "keputusan #115" pada kalimat kontrak; riwayat dibaca dengan `git log -S` pada kalimat lama) | bagian 5 |

Konsekuensi: sedikitnya satu pesanan pertama per program tertahan sampai **peninjau harian** bertindak (pesanan tanpa jadwal berikutnya ikut tertahan sampai produknya ditandai). Syarat go-live menetapkan peninjau harian kotak Pengecualian (Alfina Nur Atika; cadangan Elva Aditya) dan kotak Pengecualian wajib bersih sebelum tutup buku (#107, #123; `BUSINESS-DECISIONS.md`). Penguji website **jangan menganggap ini cacat**: ia konsekuensi desain #115 (FMS tidak menebak tanggal) ditambah pencadangan awalan `WEB-` (R7-C7(b)).

### 1.6 Opsi kebijakan (usulan; keputusan di tangan CEO)

Rincian, dampak, dan status ada di **W-12** (`USULAN-KEPUTUSAN.md`, ~~**Menunggu CEO**~~ **dijawab CEO: #148, opsi A**).

| Opsi | Isi |
|---|---|
| **A** (rekomendasi developer) | Terima dan dokumentasikan; tanpa kode. Kebijakan per program diputuskan sebelum go-live, penandaan produk dilakukan **sesudah** pesanan pertama program tanpa jadwal ditolak, lalu Proses ulang (satu kali per program). Program yang sudah punya pesanan era kas dapat ditandai lebih dulu |
| B | Fitur resmi "siapkan produk `WEB-<id>`" khusus Administrator: produk dibuat dengan penanda sebelum pesanan pertama, beraudit. Perlu keputusan CEO, di luar pembekuan, dan penyelarasan definisi "buatan integrasi" (skrip R7-E6) |
| C | Endpoint mesin "siapkan program" (kontrak v1.3): web memanggilnya saat program dipublikasikan sehingga produk lahir lebih awal lewat jalur integrasi. Perubahan di dua sisi, scope baru |
| D | Prosedur SQL sekali oleh tim teknis di produksi. **Tidak direkomendasikan**: melawan R7-E6 dan jejak audit |

Rekomendasi A untuk masa pembekuan (23 Des 2026 - 5 Jan 2027; #104 menyebutnya): nol perubahan kode, sesuai #115 dan #116. Perbaikan kecil terpisah (kode `WEB-<id>` pada baris Pengecualian; tes cabang gagal G3) juga hanya usulan di W-12 dan **belum dikerjakan**.

---

## 2. Q2: aturan pasti `PROGRAM_PERIOD_REQUIRED`

### 2.1 Jawaban singkat

`PROGRAM_PERIOD_REQUIRED` dijawab **HTTP 422**, `error.code = "VALIDATION"`, `error.reason = "PROGRAM_PERIOD_REQUIRED"` (`VALIDATION` dipetakan ke 422 di `errors.ts:19`; `BAD_REQUEST` ke 400 di `errors.ts:13`). **Pada jalur normal**, itu terjadi **bila dan hanya bila keempatnya benar**:

1. Ini **event pertama** sebuah pesanan (belum ada invoice untuk `orderId`) dan semua pemeriksaan di depannya lolos (2.2).
2. **Tanggal invoice `>= S`.** Tanggal invoice = tanggal kalender WIB dari `payment.paidAt` event itu (dijepit ke hari ini WIB bila lebih besar). `S` = `company_settings.accrualStartDate`, tidak kosong. Operatornya `>=`, bukan `>`.
3. Jadwal **tidak dapat dipakai**: kedua tanggal kosong, hanya satu sisi, atau panjang inklusif **> 366 hari** (366 masih sah). Jadwal terbalik (selesai < mulai) memakai kode lain: `PROGRAM_PERIOD_INVALID`.
4. Produk `WEB-<program.id>` **belum ditandai** "diakui saat terbit" atau belum ada.

"Pada jalur normal" karena kode yang sama juga keluar dari **jaring pengaman**: bila pra-cek lolos tetapi penerbitan atau trigger database menolak (mis. bendera produk berubah `AT_ISSUE` -> `PROGRAM` di sela proses), galatnya dijawab `422 PROGRAM_PERIOD_REQUIRED` juga; `fieldErrors` tetap `scheduleStart` (`participant-payments.ts:287-294` `translateTriggerMessage`, `:1002-1007` `mapIssueError`; tes `participant-payments-eras.test.ts:456`, `participant-payments-trigger-translation.test.ts:121`). Dan `PROGRAM_PERIOD_INVALID` juga dapat keluar dari jaring pengaman `mapDraftError` (`:988-996`). Jalur itu tidak muncul pada alur normal.

Cara cepat bagi penguji (jangan membaca kode):

1. Hitung **D** = tanggal WIB `paidAt`. Ambil **S**.
2. `S` kosong, atau `D < S` -> **tidak pernah ditolak karena periode** (era kas).
3. `D >= S` dan jadwal dapat dipakai -> `201`, jadwal dipetakan.
4. `D >= S`, jadwal tidak dapat dipakai, produk ditandai -> `201`, tanpa periode (diakui penuh saat terbit).
5. `D >= S`, jadwal tidak dapat dipakai, produk tidak ditandai: kedua tanggal ada dan selesai < mulai -> `INVALID`; selain itu (kosong, satu sisi, atau > 366 hari) -> `REQUIRED`.

### 2.2 Urutan pemeriksaan (yang pertama gagal menang; pesanan tanpa jadwal tetap menerima kode di atasnya)

| Urut | Pemeriksaan | Bila gagal | Bukti |
|---|---|---|---|
| 0 | Lapisan mesin: tanda tangan, jam, IP, laju, nonce, scope, `Idempotency-Key` | `401`/`403`/`429`; `400 IDEMPOTENCY_KEY_REQUIRED`/`_INVALID`; bukan Pengecualian | `machine-route.ts` (`machineRoute`; idempotensi `:188-239`) |
| 1 | `Content-Type` bukan `application/json`; badan bukan JSON | **`400 BAD_REQUEST`**, tanpa `reason` | `machine-route.ts:170-172`; tes `participant-payments.test.ts:1285` |
| 2 | Skema badan: bentuk, tipe, tanggal jadwal tak sah | `422 VALIDATION` + `fieldErrors`, **tanpa `reason`**, bukan Pengecualian | `participant-payments.ts:100`, `:111-117`; `common.ts:31`; `due-date.ts:30-38`; tes `participant-payments.test.ts:1267`, `:1285` |
| 3 | Fraud, lalu harga, lalu jenis | `FRAUD_NOT_ACCEPTED`, `PRICE_MISMATCH`, `KIND_NOT_SUPPORTED` | `participant-payments.ts:647`, `:649-654`, `:655-657` |
| 4 | `externalId` sudah tercatat (dedupe) | `200` (isi identik), `EXTERNAL_ID_REUSED`, atau `REGISTRATION_MISMATCH`; **periode tidak pernah dievaluasi** | `:745-757`; tes `participant-payments-eras.test.ts:794` |
| 5 | Akun penerima, go-live, waktu, penomoran, buku, saldo awal (urutan ini) | `ACCOUNT_NOT_CONFIGURED`, `BEFORE_GO_LIVE` (tidak masuk kotak), `PAID_AT_IN_FUTURE`, `NUMBERING_NOT_CONFIRMED`, `BOOKS_CLOSED`, `ACCOUNT_OPENING_DATE` | `:760`, `:864-903`; tes `participant-payments-eras.test.ts:778` |
| 6 | `orderId` sudah dibuat kredensial lain | `422 REGISTRATION_MISMATCH` | `:763-764` |
| 7 | Invoice untuk `orderId` **sudah ada** (event ke-2 dan seterusnya) | Periode **tidak dievaluasi lagi**: sumbernya dibaca dari baris tersimpan; jadwal berbeda dari cuplikan = `REGISTRATION_MISMATCH` (bila tidak ada cuplikan tersimpan, jadwal tidak dibandingkan). Jadi `PROGRAM_PERIOD_*` **tidak pernah** muncul untuk event lanjutan | `:772-785`, `:481-482`, `:909-933`; tes `participant-payments-eras.test.ts:441` |
| 8 | Invoice **baru**: profil pajak PKP, lalu jenis dan nominal terhadap `totalBill` | `TAX_PROFILE_MISMATCH`, lalu `OVERPAYMENT`/`KIND_MISMATCH` | `:788`, `:790`; tes `participant-payments-eras.test.ts:773`, `participant-payments-pkp.test.ts:207` |
| 9 | **Periode program** (`resolveProgramPeriod`; pra-cek murni, hanya membaca `S` dan bendera produk) | `PROGRAM_PERIOD_REQUIRED` / `PROGRAM_PERIOD_INVALID` / lolos | `:792`, `:474-478`, `:449-471` |
| 10 | Nomor invoice berikutnya sudah dipakai | `409 INVOICE_NUMBER_COLLISION` | `:796-798`; tes `participant-payments-eras.test.ts:419` (tanpa jadwal + nomor bentrok = `REQUIRED`; berjadwal + nomor bentrok = `INVOICE_NUMBER_COLLISION`) |

### 2.3 Tabel kebenaran periode (urutan 9)

Istilah. **D** = tanggal invoice. **S** = `accrualStartDate`. **Dapat dipakai** = kedua tanggal ada, selesai `>=` mulai, dan panjang inklusif `<= 366` hari (`program-period.ts:16-26`; hari inklusif = selisih hari + 1, `recognition.ts:27`; batas `PROGRAM_MAX_DAYS = 366`, `recognition.ts:25`). **Ditandai** = produk `WEB-<program.id>` bertanda `AT_ISSUE`; produk belum ada = tidak ditandai (`participant-payments.ts:476-477`).

| No | Kondisi (semuanya berlaku) | Hasil | Bukti |
|---|---|---|---|
| T1 | `S` kosong | `201` **tanpa periode**; apa pun jadwalnya (kosong, satu sisi, terbalik, terlalu panjang); produk ditandai -> baris `AT_ISSUE` | `participant-payments.ts:457`; tes `participant-payments-eras.test.ts:473`, `:483`; unit `participant-payments-translate.test.ts:125` |
| T2 | `S` terisi, `D < S` (era kas, termasuk `S - 1` hari) | **Tidak pernah ditolak karena periode.** Jadwal dipetakan hanya bila dapat dipakai **dan** selesai `>= S`; selain itu tanpa periode (produk ditandai: baris `AT_ISSUE` dengan rencana `AT_ISSUE` seq 1 tetap dibuat, terbukti dari kode `:456`, `:460`; tes hanya untuk `S` kosong). Jadwal rusak dibiarkan tanpa umpan balik ke web | `:460`; tes `participant-payments-eras.test.ts:514`; unit `participant-payments-translate.test.ts:130`, `:154` |
| T3 | `D = S` tepat | **Era akrual** (operator `>=`; hanya `<` yang era kas) | `:460`; `program-period.ts:37-38`; migrasi `20261207000000_revenue_recognition_plans/migration.sql:101`; unit `participant-payments-translate.test.ts:154` |
| T4 | `D >= S`, jadwal dapat dipakai | `201`, **dipetakan** ke baris (`PROGRAM`). Mulai boleh sebelum D dan program boleh sudah selesai (catch-up). **Jadwal sah selalu menang atas penanda `AT_ISSUE`** | `:461`; tes `participant-payments-eras.test.ts:312`, `:366`, `:409`; unit `:138` |
| T5 | `D >= S`, jadwal tidak dapat dipakai, produk **ditandai** | `201` tanpa periode (diakui penuh saat terbit). Berlaku juga untuk jadwal terbalik: cabang `AT_ISSUE` mendahului cabang terbalik | `:462` mendahului `:463`; tes `participant-payments-eras.test.ts:366`, `:340`; unit `:138` |
| T6 | `D >= S`, tidak ditandai, **kedua tanggal kosong** (tidak dikirim atau `null`) | `422 PROGRAM_PERIOD_REQUIRED`; `message` memuat "kosong" | `:470`; `program-period.ts:18`; tes `participant-payments-eras.test.ts:323`, `:334` |
| T7 | `D >= S`, tidak ditandai, **hanya satu** tanggal terisi | `422 PROGRAM_PERIOD_REQUIRED` (bukan "sehari"); `message` memuat "tidak lengkap (hanya salah satu tanggal terisi)" | `:458-459`, `:470`; tes `participant-payments-eras.test.ts:334` |
| T8 | `D >= S`, tidak ditandai, kedua tanggal ada, **selesai < mulai** | `422 PROGRAM_PERIOD_INVALID` (bukan `REQUIRED`), `fieldErrors` pada `scheduleEnd`. Diperiksa **sebelum** aturan panjang: mulai 2030-01-01 dan selesai 2027-01-01 = `INVALID`, bukan "terlalu panjang" | `:463-469`; tes `participant-payments-eras.test.ts:340`, `:350`; unit `:138` |
| T9 | **Selesai = mulai** (satu hari) | **Sah**, panjang 1 hari; tidak ditolak. Terbukti dari kode dan hitungan tangan; **tidak ada tes** pada jalur keputusan ini | `program-period.ts:23` (hanya `s > e` gagal); `recognition.ts:27` |
| T10 | Panjang inklusif **366** hari | Sah. Contoh: 2027-01-01..2028-01-01 = 366 -> `201` | `program-period.ts:24` (`> 366`); tes `participant-payments-eras.test.ts:359`; unit `:138` |
| T11 | Panjang inklusif **367** hari | Dianggap **tidak ada jadwal**, tidak dipotong -> `REQUIRED`; `message` memuat "terlalu panjang (lebih dari 366 hari; ...)". Contoh: 2027-01-01..2028-01-02 = 367. Tahun kabisat sama (hari kalender): 2028-01-01..2028-12-31 = 366 sah; 2028-01-01..2029-01-01 = 367 ditolak; 2028-02-29..2029-02-28 = 366 sah | `:470`; tes `participant-payments-eras.test.ts:359`; unit `:138` |
| T12 | Tanggal jadwal bukan `YYYY-MM-DD`, bukan tanggal kalender sah (`2027-02-30`), string kosong `""`, `2027-2-3`, atau datetime | **Bukan masalah periode:** `422 VALIDATION` tanpa `reason` (urutan 2), tidak masuk Pengecualian. `null` atau tidak dikirim = "kosong" (sah di tingkat bentuk); string kosong **bukan** kosong | `participant-payments.ts:100`; `common.ts:31` (regex `^\d{4}-\d{2}-\d{2}$`, `""`, `2027-2-3`, dan datetime tidak lolos); `due-date.ts:30-38` (`2027-02-30` tidak lolos); tes `participant-payments.test.ts:1267` hanya untuk `2027-02-30`; bentuk lain dari kode, tanpa tes |

Contoh uji dengan `S = 2027-01-01`, `paidAt = 2027-01-10`, produk belum ada atau `PROGRAM`:

| `scheduleStart` | `scheduleEnd` | Hasil |
|---|---|---|
| tidak dikirim / `null` | tidak dikirim / `null` | `422 REQUIRED` (kosong) |
| `2027-02-15` | `null` | `422 REQUIRED` (tidak lengkap) |
| `null` | `2027-02-19` | `422 REQUIRED` (tidak lengkap) |
| `2027-02-19` | `2027-02-15` | `422 INVALID` |
| `2030-01-01` | `2027-01-01` | `422 INVALID` (terbalik didahulukan) |
| `2027-02-15` | `2027-02-15` | `201` (satu hari) |
| `2027-01-01` | `2028-01-01` | `201` (366 hari) |
| `2027-01-01` | `2028-01-02` | `422 REQUIRED` (367 hari) |
| `2027-01-01` | `2030-01-01` | `422 REQUIRED` (terlalu panjang) |
| `""` | `2027-02-19` | `422 VALIDATION` tanpa `reason` |
| `2027-02-30` | `2027-03-01` | `422 VALIDATION` tanpa `reason` |

Dengan produk ditandai `AT_ISSUE`: kosong, satu sisi, terbalik, dan terlalu panjang semuanya `201` tanpa periode; jadwal sah tetap dipetakan.

Catatan pelaksanaan: tanggal contoh di atas (dan pada tabel tengah malam di bawah) berada di masa depan pada tanggal dokumen ini (23 Des 2026). `paidAt` yang lebih dari 5 menit di depan jam server FMS ditolak `PAID_AT_IN_FUTURE` pada pemeriksaan urut 5 (`participant-payments.ts:887`), sebelum periode dievaluasi, sehingga contoh itu belum dapat dijalankan apa adanya sebelum tanggalnya tiba. Pada staging yang masih era kas, uji era akrual memakai `paidAt` hari ini dan `S` yang digeser ke tanggal lampau oleh operator FMS (kontrak §17.9); semua kolom "Hasil" tetap berlaku dengan `D >= S`.

**Batas tengah malam WIB versus UTC** (contoh `S = 2027-01-01`). Tanggal invoice dihitung di zona `Asia/Jakarta` yang **dipaksa** oleh `APP_TIMEZONE` (`src/server/env.ts:15-16`; `participant-payments.ts:727-732`; `format.ts:39-41`), lalu dibandingkan sebagai teks ISO:

| `paidAt` | Tanggal WIB | Era (S = 2027-01-01) |
|---|---|---|
| `2026-12-31T16:59:59Z` (= 23:59:59 WIB, 31 Des) | 2026-12-31 | kas: tidak ditolak karena periode |
| `2026-12-31T17:00:00Z` (= 00:00:00 WIB, 1 Jan) | 2027-01-01 | akrual |

Bila `paidAt` hingga 5 menit di depan jam server melewati tengah malam, tanggal invoice **dijepit ke hari ini** (`:732`; tes `participant-payments.test.ts:1584`), sehingga bisa jatuh di sisi era kas. `BEFORE_GO_LIVE` memakai tanggal yang **belum** dijepit (`:884`). Tidak ada satu tes pun yang menyilangkan `S` dengan tengah malam; kesimpulan ini dari komposisi kode dan tes terpisah (tes `participant-payments.test.ts:272`, `participant-payments-adversarial.test.ts:468`, unit `participant-payments-translate.test.ts:154`). `registration.registeredAt` diparse tetapi **tidak dipakai** (`participant-payments.ts:154`, satu-satunya kemunculannya di `src`).

### 2.4 Bentuk respons

`REQUIRED` (`participant-payments.ts:430-435`, `:470`; `http.ts:65-70`). Teks `message` hanyalah contoh; yang stabil adalah `code`, `reason`, dan path `fieldErrors`. `requestId` ada di header `X-Request-Id`, bukan di badan (header: `machine-route.ts:62-64`; badan galat bisnis dibangun `errorResponse` tanpa `requestId`: `machine-route.ts:181-182`, `http.ts:65-70`; hanya galat lapisan mesin seperti `401` memuat `requestId` di badan, `machine-route.ts:75`).

```json
{
  "error": {
    "code": "VALIDATION",
    "message": "Invoice bertanggal 2027-01-10 wajib berperiode pelaksanaan program (buku akrual berlaku sejak 2027-01-01), tetapi jadwal yang dikirim kosong. Kirim ulang dengan jadwal lengkap (kunci idempotensi baru), atau Administrator/Finance Manager menandai produk ini \"diakui saat terbit\" lalu klik Proses ulang. FMS tidak memilih tanggal sendiri.",
    "fieldErrors": { "registration.program.scheduleStart": "Jadwal pelaksanaan program wajib dan harus lengkap" },
    "reason": "PROGRAM_PERIOD_REQUIRED"
  }
}
```

`INVALID` (`:463-469`):

```json
{
  "error": {
    "code": "VALIDATION",
    "message": "Jadwal program terbalik: tanggal selesai 2027-02-15 sebelum tanggal mulai 2027-02-19, padahal invoice bertanggal 2027-01-10 wajib berperiode pelaksanaan program. Perbaiki jadwal di web utama lalu kirim ulang dengan kunci idempotensi baru.",
    "fieldErrors": { "registration.program.scheduleEnd": "Tanggal selesai sebelum tanggal mulai" },
    "reason": "PROGRAM_PERIOD_INVALID"
  }
}
```

**`fieldErrors` `REQUIRED` selalu menunjuk `registration.program.scheduleStart`**, juga bila yang salah hanya `scheduleEnd` kosong atau rentang > 366 hari. **Bedakan sebabnya lewat teks `message`**: "kosong", "tidak lengkap (hanya salah satu tanggal terisi)", atau "terlalu panjang (lebih dari 366 hari; ...)". Pesan "tidak lengkap" juga dipakai jaring pengaman; untuk rentang > 366 hari jadwalnya sebenarnya lengkap, yang salah panjangnya.

### 2.5 Kasus 400, 422 tanpa `reason`, dan efek samping

- **JSON tidak valid** atau **`Content-Type` bukan `application/json`** -> **`400 BAD_REQUEST`** (`"JSON tidak valid."` / `"Content-Type harus application/json."`), **bukan** `422`. Tes `participant-payments.test.ts:1285`: `{bukan json` -> 400; tanpa `Content-Type` -> 400.
- **`422 VALIDATION` tanpa `reason`**, pada jalur normal, hanya untuk **badan JSON yang sah tetapi gagal skema**: termasuk `{}`, `[]`, `null`, tanggal jadwal tak sah, string kosong (tes `participant-payments.test.ts:1285` untuk `{}`, `[]`, `null`). Galat isian lain tanpa `reason` hanya mungkin sebagai jaring pengaman (`mapDraftError` meneruskan galat selain periode dan hitungan baris apa adanya, `participant-payments.ts:988-996`) dan tidak muncul pada alur normal. `message` = pesan galat field pertama; `fieldErrors` memuat path dan pesannya (`http.ts:72-75`, `validate.ts:20-27`).
- Kedua kelompok itu **tidak masuk kotak Pengecualian** (`exceptionReasonOf` hanya menerima `409`/`422` ber-`reason` katalog; `integration-events.ts:30-34`), tidak ada yang dibuat, dan hanya tercatat di audit mesin `rejected`. Web memperlakukannya sebagai bug klien (kontrak, tabel galat).
- **Penolakan karena periode:** transaksi di-rollback (tidak ada pelanggan, invoice, nomor, pembayaran, atau rencana). Pengecualian: produk `WEB-<id>` tetap disimpan (1.2 langkah 3). Satu baris `integration_events` per `(kredensial, externalId)`: `OPEN`, `attempts` 1, `reason`, `message`, `orderId`, `requestBody` lengkap, `lastRequestId`, `invoiceId` kosong. Kiriman ulang `externalId` yang sama ditolak lagi: `attempts` + 1 dan baris dibuka kembali bila sudah ditutup. Hanya penolakan `409`/`422` ber-`reason` katalog yang dicatat (tes `participant-payments-eras.test.ts:304`).

### 2.6 `Idempotency-Key`

| Kiriman ulang | Jawaban | Bukti |
|---|---|---|
| Kunci **sama**, badan **identik byte demi byte** | Jawaban 422 lama **diputar ulang** dengan header `Idempotent-Replay: true`, walau FMS sudah berubah (mis. produk sudah ditandai, buku dibuka). `attempts` tidak naik | `machine-route.ts:207`; tes `participant-payments-adversarial.test.ts:1135` (memakai penolakan `409 BOOKS_CLOSED`, bukan penolakan periode; mekanismenya sama untuk semua jawaban `4xx` tersimpan), `participant-payments.test.ts:367` (kasus sukses) |
| Kunci **sama**, badan **berbeda** (mis. jadwal sudah diperbaiki) | **`422 IDEMPOTENCY_KEY_REUSED`** tanpa `reason` (bukan replay). Sidik dihitung dari `rawBody` (`sha256` badan mentah + metode + path + query), sehingga beda spasi atau urutan kunci pun dianggap beda | `machine-route.ts:197`, `:206`; tes `participant-payments.test.ts:380` |
| Kunci **baru** (`wp:<externalId>:r<n>`), `externalId` sama | Diproses sebagai kiriman baru: event pertama dievaluasi lagi (belum ada invoice). Bila sah -> `201` dan baris `OPEN` tertutup otomatis; bila pembayaran sudah tercatat -> `200` (`created.*` semua `false`) | `participant-payments.ts:838`; tes `participant-payments-adversarial.test.ts:1135` (kunci `:r2` -> `201`, baris `RESOLVED`), `participant-payments-eras.test.ts:228` (kunci baru + `externalId` sama -> `200`) |
| Kunci dan badan sama, **sesudah 7 hari** | Hanya **sesudah** pekerja retensi mengosongkan jawaban tersimpan (atau pembersihan oportunistik menghapus barisnya): kunci dianggap kedaluwarsa dan permintaan **dijalankan ulang** (R7-E7; dedupe `externalId` mencegah pembayaran ganda). Pemutaran ulang di `:207` tidak memeriksa umur kunci, jadi sebelum pembersihan itu berjalan jawaban lama masih diputar | `integration-retention.ts:17-20`; `machine-route.ts:207`, `:208-223`, `:246-258` |

Konsekuensi untuk web: **perbaikan dari web wajib memakai kunci baru** (`wp:<externalId>:r<n>`), baik badannya diperbaiki (kunci sama akan ditolak `IDEMPOTENCY_KEY_REUSED`) maupun badannya identik tetapi FMS yang diperbaiki (kunci sama hanya memutar galat lama).

### 2.7 Era kas, produk `AT_ISSUE`, dan Proses ulang

- **Era kas** (`S` kosong atau `D < S`): tidak pernah ditolak karena periode (T1, T2). Tanpa periode; tanpa rencana pengakuan **hanya bila produk bukan `AT_ISSUE`**. Bila produk bertanda `AT_ISSUE`, `source = AT_ISSUE` (`participant-payments.ts:456`, dikembalikan di `:460`), sehingga baris `AT_ISSUE` dengan rencana `AT_ISSUE` seq 1 tetap dibuat walau `D < S` (terbukti dari kode; tes hanya untuk `S` kosong: `participant-payments-eras.test.ts:483`). Staging berada di era kas selama `S` belum tiba (kontrak §17.1 dan §17.9).
- **Produk `AT_ISSUE`:** penanda hanya melonggarkan kewajiban periode; jadwal sah tetap menang (T4, T5). `upsertWebProduct` tidak pernah menimpa penanda (`:408-412`; tes `participant-payments-eras.test.ts:401`).
- **Proses ulang** memeriksa ulang aturan yang sama **dari nol** atas badan tersimpan (`integration-exceptions.ts:189`, `:210-217`): `S` dan bendera produk dibaca saat itu; tanggal invoice tetap tanggal WIB `paidAt` tersimpan, bukan tanggal Proses ulang. **Jadwal tersimpan tidak dapat diperbaiki lewat Proses ulang**; yang dapat berubah hanya bendera produk (atau `S`). `REQUIRED`: berhasil setelah produk ditandai; gagal -> tetap `OPEN`, `attempts` + 1. **`INVALID`: gagal lagi dengan alasan yang sama kecuali produk ditandai `AT_ISSUE`, maka berhasil** (tes `participant-payments-eras.test.ts:340` dan `:350`). Katalog (`exception-reasons.ts:120`, `fixableInFms = false`) tetap menyatakan `INVALID` "tidak dapat diperbaiki di FMS"; itu bendera katalog (tidak diubah), bukan larangan.

---

## 3. Catatan untuk sisi website (developer web)

1. **Pemotongan `start_time`/`end_time` ke UTC dapat menggeser tanggal satu hari.** Jadwal diperlakukan FMS sebagai tanggal kalender **WIB**. Kontrak sudah menyebutnya sebagai penyebab umum `REQUIRED` (kontrak §17.8, baris "Pesanan era akrual selalu `PROGRAM_PERIOD_REQUIRED`"). Contoh: mulai 2027-01-01 06:00 WIB = 2026-12-31 23:00 UTC; dipotong UTC menjadi 2026-12-31, sehingga rentang ke 2028-01-01 berubah dari 366 menjadi 367 hari inklusif -> `REQUIRED`. Pergeseran yang sama dapat memindahkan batas "selesai `>= S`" (era kas) dan tanggal mulai/selesai. **FMS tidak dapat mendeteksinya.** Perlu dicek di kode website (di luar cakupan jawaban ini).
2. **`S` adalah pengaturan perusahaan, bukan tanggal tetap.** Kode memakai `company_settings.accrualStartDate` (`participant-payments.ts:474-478`; `accrual-settings.ts:12-15`). Migrasi mengisinya 2027-01-01 **hanya bila NULL** (`20261206000000_accrual_foundation/migration.sql:7`). Teks keputusan #115 menulis "invoice >= 1 Jan 2027" (`BUSINESS-DECISIONS.md`), tetapi nilai di basis data menentukan perilaku. Tidak ada layar atau API aplikasi yang mengubahnya (pencarian `accrualStartDate` di `src` hanya menemukan pembacaan; kontrak §17.9: "tidak ada layar maupun API untuk ini"); yang dapat mengubahnya hanya operator FMS lewat SQL di staging, dan basis data menolak perubahan itu setelah saldo awal akrual dikunci (kontrak §17.9). **Penguji harus menanyakan nilai `S` pada lingkungan yang diuji** dan tidak boleh mengandaikan 2027-01-01.
3. **`fieldErrors` `REQUIRED` selalu menunjuk `scheduleStart`.** Bedakan sebab lewat teks `message` (2.4). Jangan memetakan `fieldErrors` ke kolom form secara harfiah.
4. **`400` dan `422` tanpa `reason` bukan Pengecualian.** Hanya `409`/`422` ber-`reason` katalog yang muncul di kotak Finance; sisanya bug klien yang harus terlihat di sisi web.
5. **Kirim ulang dengan kunci baru** (`wp:<externalId>:r<n>`) dan badan yang sudah diperbaiki; jangan mengirim ulang badan yang sama dengan kunci yang sama setelah FMS diperbaiki (hanya memutar galat lama). 2.6.
6. **Pesanan pertama program tanpa jadwal pada era akrual akan `422 REQUIRED`** selama produknya belum ada dan belum ditandai (Q1). Itu bukan cacat integrasi web; web menandainya `GAGAL` tanpa retry otomatis dan menyediakan "Kirim ulang" (kontrak §9 butir 10). Perilaku itu **dibaca dari kontrak, bukan dari kode website**.
7. Perilaku web terhadap `Idempotent-Replay` dan `IDEMPOTENCY_KEY_REUSED` sebaiknya diuji sengaja di staging (kontrak §17.6, skenario 2 dan 4).

---

## 4. Yang belum terbukti, dan tes yang dibaca (bukan dijalankan)

### Belum terbukti

1. **Tidak ada tes yang dijalankan.** Jawaban ini dibatasi membaca kode dan isi tes di head `2e048fd`; status hijau atau merah CI di head ini tidak diperiksa. Semua "terbukti dari tes" berarti "isi tes dibaca".
2. **Sisi website tidak diperiksa** (cara membentuk `scheduleStart/End` dari `start_time/end_time`, apakah mengirim `null` atau `""`, perilaku saat menerima `422`): hanya dibaca dari kontrak.
3. Cabang gagal `keepWebProductAfterRejection` (kredensial tidak aktif, galat database) **tidak punya tes dan tidak punya mutan**; pemulihannya hanya dugaan dari kode.
4. Tidak diperiksa apakah ada tes E2E UI yang menelusuri alur "baris Pengecualian -> Produk -> tandai -> Proses ulang" lewat browser; tes ujung ke ujung yang ada memanggil layanan Produk dan `reprocessIntegrationException` langsung. Administrator tidak diuji lewat UI.
5. Perilaku **produksi atau staging nyata** tidak diverifikasi (data, peran sungguhan, pemberitahuan ke Finance, nilai `S` per lingkungan).
6. Isi migrasi atau trigger database yang menjadi pagar akhir (`invoices_recognition_plans`) tidak dibaca ulang; jawaban bertumpu pada lapisan layanan.
7. **Tidak ada tes tunggal** yang menyilangkan `S` dengan tengah malam WIB/UTC pada level HTTP, dan interaksi penjepitan "hari ini" dengan batas `S` tidak punya tes (hanya dari kode).
8. Jadwal **satu hari** dan rentang 366 hari pada **tahun kabisat** pada jalur keputusan periode tidak punya tes (hanya kode dan hitungan tangan; `participant-payments.test.ts:1205` menguji teks deskripsi pada era kas saja).
9. **Dampak penanda `AT_ISSUE` pada baris era kas** terhadap inventarisasi saldo awal akrual tidak ditelusuri (dugaan); wizard saldo awal tidak dibaca.
10. Produk diarsipkan lalu bertanda `AT_ISSUE`, dan "penanda tidak mengubah invoice lama": terbukti dari kode, **tanpa tes khusus**.
11. Dampak G2 (dua program berjudul sama) adalah dugaan; tidak ada tes.
12. Tampilan layar Pengecualian dibaca hanya dari komponen dan layanan, bukan dari tangkapan layar.

### Tes yang dibaca (bukan dijalankan)

- `tests/integration/participant-payments-eras.test.ts`: `:293` (matriks periode era akrual), `:297-310` (`expectPeriodRejected`), `:312`, `:323`, `:334`, `:340`, `:350`, `:359`, `:366`, `:386`, `:401`, `:409`, `:419`, `:427`, `:441`, `:456`, `:470-523` (era kas dan `S` kosong), `:760-806` (urutan pra-cek), `:228` (dedupe/replay).
- `tests/unit/participant-payments-translate.test.ts:119-158` (tabel keputusan `decideProgramPeriod`; batas `S`).
- `tests/integration/web-product-reserved.test.ts`: `:78`, `:91`, `:120`, `:134`, `:144`, `:156`, `:170`.
- `tests/integration/participant-payments.test.ts`: `:272`, `:367`, `:380`, `:390`, `:1205`, `:1267`, `:1285`, `:1584`.
- `tests/integration/participant-payments-adversarial.test.ts`: `:468`, `:1135`.
- `tests/integration/participant-payments-pkp.test.ts:207`; `participant-payments-trigger-translation.test.ts:121`.
- `tests/unit/exception-reasons.test.ts:6-52` (18 alasan; `fixableInFms`; teks perbaikan).
- `tests/e2e/accrual-program-period.spec.ts:105-116` (hanya Staf versus Finance).

---

## 5. Koreksi dokumen yang dikerjakan (butir f)

Dikerjakan pada commit kedua paket B5 (ditambah satu commit koreksi hasil verifikasi independen) dan **hanya teks**: tidak ada perubahan kode, katalog `src/lib/integration/exception-reasons.ts`, atau `docs/panduan/dist` (hasil bangun; dibangun ulang oleh orkestrator). Nomor baris dokumen sengaja tidak dikutip karena bergeser; lokasi dinyatakan dengan bagian dan isi. Dasar kode ada di bagian 1 dan 2.

### 5.1 `docs/INTEGRASI-WEB-UTAMA.md` (kontrak)

| No | Lokasi | Lama | Baru |
|---|---|---|---|
| K1 | §11 checklist go-live, butir "Kebijakan pengakuan pendapatan per produk diputuskan" | "Bila ya, **Administrator membuat produk `WEB-<id>`** (kode `WEB-` + id program di web; nama, satuan "Peserta", tanpa pajak) **dan menandainya** "Bukan program — diakui saat invoice terbit" (Produk → Pengakuan pendapatan, izin `revenue:reschedule`) **sebelum** pesanan pertama; pembaruan produk oleh web tidak menimpa penanda itu." | "Bila ya, **Administrator atau Finance Manager menandai produk `WEB-<id>`** ... (Produk → `WEB-<id>` → **Edit** → Pengakuan pendapatan → Simpan, izin `revenue:reschedule`) **sesudah produk itu ada**. Produk **tidak dapat dibuat manual** (awalan `WEB-` dicadangkan, R7-C7(b); §8.10 butir 6) ...; urutan yang berlaku **(i)** pesanan pertama program tanpa jadwal ditolak lalu produk ditandai lalu Proses ulang (satu kali per program), atau **(ii)** program yang sudah punya pesanan era kas: produk ditandai sebelum pesanan era akrual pertama. Tidak ada jalur resmi untuk program yang belum pernah terjual (usulan W-12, menunggu CEO) ..." Kalimat berikutnya ("Tanpa keputusan, pesanan program itu masuk Pengecualian `PROGRAM_PERIOD_REQUIRED` ... produknya tetap tersimpan sehingga dapat ditandai kemudian lalu di-**Proses ulang**") **dipertahankan** karena benar. Jadi butir itu **sebagian** benar: hanya bagian membuat atau menandai produk **sebelum** pesanan pertama yang tidak dapat dipenuhi (butir 10 pada tabel Bab 20 menyatakan hal yang sama dan diluruskan di P2) |
| K2 | §6 "Kebijakan WI-1", butir 1 | "membuka **Produk → `WEB-<id>`** dan mengubah **Pengakuan pendapatan (buku akrual)**" | "membuka **Produk → `WEB-<id>` → Edit** dan mengubah ..." (label tombol) |
| K3 | §11 butir "Tidak ada produk berawalan `WEB-` buatan manusia" | "(Produk → Ubah, mis. `WEB-17` → `PRG-17`, ..." | "(Produk → Edit, mis. ..." |
| K4 | §17.6 skenario 21 | "Administrator/Finance Manager mengubah **Pengakuan pendapatan** produk menjadi "diakui saat terbit", lalu **Proses ulang**" | "... membuka **Produk → `WEB-<id>` → Edit**, mengubah **Pengakuan pendapatan** menjadi ..." |
| K5 | §7 tabel galat, baris `PROGRAM_PERIOD_INVALID` | "... Perbaiki di web lalu kirim ulang dengan kunci baru" | + "Bendera katalog "dapat diperbaiki di FMS" = tidak, tetapi **Proses ulang berhasil bila Finance menandai produk "diakui saat terbit"** (cabang `AT_ISSUE` mendahului cabang terbalik; jadwal terbaliknya lalu diabaikan)" |
| K6 | §17.6 skenario 23 | "`422 PROGRAM_PERIOD_INVALID` (**tidak** dapat diperbaiki lewat Proses ulang)" | "(bila produk **bukan** "diakui saat terbit": **tidak** dapat diperbaiki lewat Proses ulang; bila produk ditandai, Proses ulang **berhasil** dan baris diakui saat terbit)" |
| K7 | §17.7 baris `PROGRAM_PERIOD_INVALID` | "... **Kirim ulang** dengan kunci baru (Proses ulang tidak membantu)" | "... **Kirim ulang** dengan kunci baru. **Proses ulang tidak membantu bila produk `WEB-<id>` BUKAN "diakui saat terbit"** (jadwal tersimpan tidak dapat diperbaiki lewat Proses ulang); bila Finance menandai produk itu "diakui saat terbit", Proses ulang **berhasil** (penanda mendahului pemeriksaan terbalik; baris diakui penuh saat terbit)" |
| K8 | §4 perilaku idempotensi, butir "Hasil handler — termasuk semua error bisnis 4xx" | "Setelah penyebab penolakan diperbaiki (mis. Finance membuka periode), mengirim ulang dengan kunci **yang sama** hanya memutar error lama; wajib pakai kunci baru (`…:r2`)." | "Setelah penyebab penolakan diperbaiki **di FMS** ... dan web mengirim ulang **badan yang identik byte demi byte**, kunci yang sama hanya memutar error lama (`Idempotent-Replay: true`); bila web memperbaiki **badan** (mis. jadwal) tetapi memakai kunci yang sama, jawabannya `422 IDEMPOTENCY_KEY_REUSED` (bukan putar ulang; sidik dari badan mentah). Dalam kedua kasus wajib pakai kunci baru (`…:r2`)." |
| K9 | §17.8 baris "`PROGRAM_PERIOD_REQUIRED` berulang setelah produk ditandai" | "Mengirim ulang dengan kunci yang sama (memutar galat lama) — pakai `…:r<n>`, atau Finance menekan **Proses ulang**" | "Mengirim ulang **badan yang sama** dengan kunci yang sama (memutar galat lama; badan yang sudah diperbaiki dengan kunci yang sama = `422 IDEMPOTENCY_KEY_REUSED`) — pakai `…:r<n>`, atau ..." |
| K10 | Kepala dokumen, tabel riwayat versi | (baris terakhir "v1.2 (tahap 3)") | baris baru "v1.2 (B5)": tanpa perubahan kabel, kode, atau migrasi; ringkasan K1-K9 |

### 5.2 `docs/panduan/bab/20-admin-integrasi.md` (Panduan Administrator)

| No | Lokasi | Lama | Baru |
|---|---|---|---|
| P1 | 20.6, kotak "Langkah 0" | "ubah kodenya di **Produk → Ubah**" | "**Produk → Edit**" |
| P2 | 20.6, tabel langkah 10 | "bila pendapatannya diakui saat terbit, **buat produk `WEB-<id program>` lebih dulu** (nama, satuan "Peserta", tanpa pajak) dan **tandai** "Bukan program — diakui saat invoice terbit" **sebelum pesanan pertama**" dan kolom "Menu Produk → Ubah → Pengakuan pendapatan" | "putuskan sebelum go-live apakah pendapatannya diakui saat terbit. **Jangan membuat produk `WEB-<id program>` sendiri** (awalan dicadangkan, Langkah 0): produk lahir otomatis dari pesanan pertama program itu. Bila diakui saat terbit, **tandai** produk itu **SESUDAH** pesanan pertama program tanpa jadwal ditolak ke Pengecualian, lalu **Proses ulang** (satu kali per program). Bila program sudah punya pesanan lolos pada era kas, produknya sudah ada dan dapat ditandai sebelum pesanan era akrual pertama. Usulan W-12 menunggu CEO"; kolom "Menu Produk → **Edit** → Pengakuan pendapatan". Ini meluruskan pertentangan dengan Langkah 0 (R7-E6: tidak boleh ada produk `WEB-<angka>` buatan manusia) |
| P3 | 20.7, tabel alasan, baris "Jadwal program tidak ada/tidak lengkap" | "(Produk → Pengakuan pendapatan)" | "(Produk → Edit → Pengakuan pendapatan)" |

### 5.3 `docs/panduan/bab/29-pengecualian-integrasi.md` (Panduan Finance Manager dan Administrator)

| No | Lokasi | Lama | Baru |
|---|---|---|---|
| P4 | 29.3, baris `PROGRAM_PERIOD_REQUIRED` | "(Produk → ubah **Pengakuan pendapatan (buku akrual)** menjadi ...)" | "(Produk → **Edit** → ubah **Pengakuan pendapatan (buku akrual)** menjadi ...)" |
| P5 | 29.4, langkah 2 | "... jadi Anda dapat langsung menandainya), memilih **Ubah**, lalu ..." | "... jadi Anda dapat langsung menandainya; ia baru ada setelah pesanan pertama program itu tiba, dan Anda tidak dapat membuatnya lebih dulu karena awalan `WEB-` dicadangkan), memilih **Edit**, lalu ..." |
| P6 | 29.4, "Hal yang perlu diketahui", butir pertama | (berakhir di "... atau **Tandai selesai**.") | + catatan: untuk *Jadwal program terbalik* (`PROGRAM_PERIOD_INVALID`) Proses ulang ditolak lagi selama produknya bukan "diakui saat terbit"; bila produk ditandai, Proses ulang **berhasil** karena penanda mengalahkan jadwal |
| P7 | Bab 29, "Tips & Kesalahan Umum", butir "Putuskan kebijakan pengakuan pendapatan per produk SEBELUM go-live" | "... Produk `WEB-<id>` dapat dibuat dan ditandai Administrator lebih dulu." | "... Produk `WEB-<id>` tidak dapat dibuat lebih dulu (awalan `WEB-` dicadangkan): ia lahir dari pesanan pertama program itu, lalu Administrator atau Finance Manager menandainya dan menekan **Proses ulang**." Ditemukan pada verifikasi independen (kalimat itu lolos dari commit koreksi pertama) |

### 5.4 `docs/CATATAN-RILIS-INTEGRASI-WEB.md` (dokumen status: pola coretan)

| No | Lokasi | Lama | Baru |
|---|---|---|---|
| C1 | Bagian 3, baris "Keputusan pengakuan pendapatan per produk" | "... **sebelum** pesanan pertama; tanpa itu ..." | "~~**sebelum** pesanan pertama~~ **[koreksi paket B5, 23 Des 2026: ...]**" (kebijakan diputuskan sebelum go-live; produk tidak dapat dibuat atau ditandai sebelum pesanan pertama program yang belum pernah terjual; urutan yang benar; W-12) |
| C2 | Bagian 7, baris 0b | "(Produk → Ubah, mis. `WEB-17` → `PRG-17`)" | "(~~Produk → Ubah~~ Produk → **Edit**, ...)" |
| C3 | Bagian 10, butir 19 (baru; commit pertama) | (tidak ada) | butir yang merujuk W-12 dan dokumen ini |

### 5.5 Sengaja tidak diubah (dan alasannya)

- **Katalog `exception-reasons.ts`** (`PROGRAM_PERIOD_INVALID`: `fixableInFms = false`, dan teks perbaikannya): kode; dilarang disentuh paket ini. Pertentangannya diselesaikan di dokumen (K5-K7, P6).
- **Kontrak §8.10 butir 5** ("`PROGRAM_PERIOD_INVALID` (tidak)"): menyatakan bendera katalog, yang benar; tidak diubah.
- **Panduan Bab 29, baris `PROGRAM_PERIOD_INVALID` dan kolom "Proses ulang?" = tidak**, serta lampiran Bab 90 (baris `PROGRAM_PERIOD_INVALID`): meniru katalog dan tidak menyatakan "tidak membantu"; ditambah catatan P6, tanpa mengubah barisnya.
- **`docs/STAGING.md`** (butir pra-deploy PR #7: "Produk → Ubah") dan **komentar kepala `scripts/sql/pra-deploy-produk-web.sql`** ("menu Produk → Ubah"): masih menulis label lama. STAGING.md di luar daftar berkas paket ini dan skrip termasuk `scripts/` (dilarang disentuh); **disarankan dikoreksi pada paket berikutnya**.
- **`docs/API.md`** ("kunci SAMA memutar jawaban asli"): benar untuk badan identik; tidak diubah.
- **`docs/panduan/dist/*`** (hasil bangun): tidak disentuh. Bab yang berubah dan menuntut bangun ulang: **Bab 20** (`20-admin-integrasi.md`; hanya Panduan Administrator) dan **Bab 29** (`29-pengecualian-integrasi.md`; Panduan Finance Manager dan Panduan Administrator).

---

## Lampiran: penyerapan koreksi penyanggah

| Koreksi atau tambahan penyanggah | Diserap di |
|---|---|
| Q1: urutan langkah 1 (buku; lalu PKP, jenis/nominal, periode) | 1.2 langkah 1 |
| Q1: "pasti" dan "tidak bisa" terlalu mutlak; membuat versus menandai; SQL secara teknis mungkin tetapi dilarang R7-E6 | 1.1, 1.2 langkah 8 dan variasi, 1.5 G1 |
| Q1: baris kontrak go-live sebagian benar; riwayat commit `f983586` / `e43175f` / `2bab66c` / `056700b`; rujukan butir Bab 20 | 1.5 G5, bagian 5 |
| Q1: label "Edit", bukan "Ubah"; klaim e2e hanya Staf versus Finance | 1.3 |
| Q1: jalur praktis pesanan era kas; produk arsip + `AT_ISSUE`; tombol Proses ulang tetap tampil untuk `INVALID`; G3 tanpa tes | 1.4, 1.3, 1.3, 1.5 G3 |
| Q2: JSON rusak dan `Content-Type` salah = `400`; `422` tanpa `reason` hanya skema | 2.2 urut 1-2, 2.5 |
| Q2: `Idempotency-Key` (badan identik = putar ulang; badan berbeda = `IDEMPOTENCY_KEY_REUSED`; rujukan `:206-207`) | 2.6, 2.7 |
| Q2: "bila dan hanya bila" hanya pada jalur normal; jaring pengaman | 2.1 |
| Q2: baris era kas (rencana `AT_ISSUE` bila produk ditandai) | T2, 2.7 |
| Q2: usulan B salah susun (menandai "di muka" setelah pesanan masuk) | 1.4, 1.6 (opsi A; opsi B disusun ulang di W-12) |
| Q2: Proses ulang `INVALID` berhasil bila `AT_ISSUE`; katalog dan dokumen hanya benar untuk produk bukan `AT_ISSUE` | 1.3, 2.7, bagian 5 |
| Q2: pemotongan UTC; `S` bukan tanggal tetap; tes satu hari era kas; `errors.ts:19` | bagian 3, bagian 4 butir 8 |
