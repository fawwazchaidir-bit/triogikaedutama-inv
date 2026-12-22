# Catatan Rilis — Integrasi Web Utama → FMS (PR #7, kontrak v1.2)

> **Dasar:** [`AUDIT-PR6-PR7-PR8-2026-12-21.md`](AUDIT-PR6-PR7-PR8-2026-12-21.md) §4 (temuan P7-G1 … P7-G5, P7-1 … P7-7),
> [`INSTRUKSI-PERBAIKAN-PR7.md`](INSTRUKSI-PERBAIKAN-PR7.md), lembar keputusan CEO [`KEPUTUSAN-CEO-PR7-2026-12-21.md`](KEPUTUSAN-CEO-PR7-2026-12-21.md) dan
> keputusan resmi **#104–#117** ([`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md)). Kontrak: [`INTEGRASI-WEB-UTAMA.md`](INTEGRASI-WEB-UTAMA.md) **v1.2**.
> Rilis sebelumnya: [`CATATAN-RILIS-AKRUAL-PR6.md`](CATATAN-RILIS-AKRUAL-PR6.md). Runbook umum: [`DEPLOYMENT.md`](DEPLOYMENT.md) §6 · uji staging: [`STAGING.md`](STAGING.md) §7.y.
> Ringkasan untuk reviewer manusia (Elva Aditya, Alfina Nur Atika): [`RINGKASAN-REVIEWER-PR7.md`](RINGKASAN-REVIEWER-PR7.md).
>
> **Status (jujur).** PR #7 **belum di-merge** dan **belum go-live**. Merge mengikuti #98 (review manusia, audit ulang, CI GitHub hijau, staging dan UAT sendiri);
> pengecualian #102 (khusus PR #6) tidak berlaku (#104). Pembekuan perubahan 23 Des 2026 – 5 Jan 2027 berlaku untuk `main`. **Go-live adalah SYARAT, bukan tanggal** (#104, #107):
> setelah tutup buku akrual Januari 2027 selesai dan PR #6 terpasang di produksi (paling cepat Februari 2027), dan setelah semua butir checklist
> [kontrak §11](INTEGRASI-WEB-UTAMA.md) terpenuhi. Dokumen ini **tidak** menetapkan tanggal go-live.

## 1. Apa ini, dan apa yang tidak

Peserta yang membayar program lewat website (Midtrans) otomatis dibuatkan **pelanggan, invoice terbit, dan pembayaran** di FMS (satu transaksi), tanpa input manual staf.
Pembayaran masuk ke akun penampung "Midtrans (dalam penyelesaian)" (#108). Pesanan yang ditolak aturan pembukuan tidak hilang: masuk kotak **Pengecualian integrasi**
untuk ditangani Finance. Pembayaran web baru **terbukti** setelah cocok dengan laporan settlement Midtrans (#113).

**Tidak dikerjakan di PR ini (sengaja):** pelunasan DP, refund, void, dan pembatalan pendaftaran dari web (fase 2 = PR terpisah; pelunasan dari web ditolak `KIND_NOT_SUPPORTED`
dan dicatat manual oleh Finance); jurnal otomatis pencairan Midtrans → BCA dan selisihnya (#109: manual Finance); ~~status "sudah ditinjau" untuk selisih settlement~~ (**sudah ada sejak R7-E8**: catatan tinjauan, keputusan **#121**);
filter "Sumber = Web" pada daftar Invoice; pembersihan data pribadi `integration_events.requestBody` (~~usulan **W-4**, menunggu CEO~~ keputusan **#120**, opsi A: dikaburkan > 90 hari + pembersihan terjadwal harian; pengerjaan paket R7-E7, wajib sebelum go-live); PPN (lembaga non-PKP, #110).
Buku kas dan perilaku buku besar **tidak diubah**: test emas kas lulus tanpa memperbarui baseline; `deriveLines`/`loadGl` tidak disentuh.

## 2. Yang terasa bagi Finance Manager (Elva Aditya; juga Administrator)

| Perubahan | Rujukan |
|---|---|
| Menu baru **Pengecualian integrasi** (`/integration-exceptions`): tab *Menunggu penanganan / Sudah diproses / Ditandai selesai*, filter alasan dan kata kunci, tiap baris memuat **penyebab dan cara memperbaiki**. Aksi **Proses ulang** (menjalankan pemrosesan yang sama atas data tersimpan) dan **Tandai selesai** (alasan ≥ 5 karakter). **18 alasan** penolakan (13 era kas + 3 era akrual + 2 baru v1.2). Staf tidak melihat menu maupun API-nya | Kontrak §7, §8.4; #107 |
| Menu baru **Pencocokan settlement** (`/integration-settlement`): unggah CSV laporan settlement Midtrans → **Pratinjau** → konfirmasi → hasil tercatat; tab *Belum dicocokkan / Selisih / Cocok / Riwayat impor*; umur dalam hari dan penanda **Terlambat** (> 2 hari). Pelaksana harian Administrator; **Elva Aditya = cadangan** (izin `integration:settlement`) | Kontrak §8.11, §8.12; #113, #117 |
| **Lonceng** baru: "pengecualian integrasi menunggu penanganan" (merah), "N pembayaran web belum dicocokkan lebih dari 2 hari" (kuning), "N selisih settlement belum ditinjau" (merah). Lonceng "program berakhir" (PR #6, #95) **tetap ada berdampingan**. Butir bernilai 0 tidak tampil | #95, #113, #117 |
| **Notifikasi desktop** (bila kunci VAPID terpasang): `integration.exception` (pengecualian baru) dan `integration.settlement` (satu ringkasan per hari kerja bila ada belum-dicocokkan > 2 hari atau selisih; hari bersih tidak mengirim) | Kontrak §8.12 |
| **Invoice otomatis**: terbit oleh pengguna sistem "Integrasi: *nama kredensial*" (peran Finance Manager, tidak dapat login), satu baris produk `WEB-<id program>`, **tanpa PPN**, satuan "Peserta"; **jatuh tempo = tanggal terbit + termin** (bawaan Pengaturan perusahaan), bukan lagi hari terbit (invoice DP tidak langsung tampil terlambat) | #107, #110; audit P7-5 |
| **Pelanggan**: pilihan **Sumber** (Manual · Web utama · Semua; bawaan Manual) dan lencana "Web"; satu pelanggan per peserta, dikenali dari email. **Produk**: kode berawalan `WEB-` dicadangkan untuk integrasi (staf tidak dapat membuat atau mengganti kode ke awalan itu); produk asal web berlencana "Dari web utama"; Administrator/Finance Manager tetap dapat menandai produk "diakui saat terbit" | #111, #115; audit P7-6 |
| **Pemeriksaan pembayaran**: pembayaran asal web **tidak lagi otomatis terbukti** — "belum terbukti — menunggu settlement" (peringatan, tidak menggagalkan tutup buku) sampai COCOK; SELISIH = temuan yang harus ditinjau. Filter baru "Web belum terbukti (settlement)". Pembayaran non-web tidak berubah | #113 |
| **Tutup buku**: ~~butir **PERINGATAN** "pengecualian integrasi `OPEN` bertanggal ≤ akhir bulan". Kebijakan #107(3): kotak Pengecualian **bersih** sebelum tutup buku — peringatan itu **jangan diakui begitu saja**~~ **[R7-E3]** butir **WAJIB** "pengecualian integrasi `OPEN` bertanggal ≤ akhir bulan": tutup buku **ditolak** sampai kotak Pengecualian bersih (**Proses ulang**, atau **Tandai selesai** beralasan; kebijakan #107(3)) dan tidak dapat diakui. **Ditambah** butir **PERINGATAN** `settlement-review`: pembayaran web SELISIH atau belum dicocokkan > 2 hari yang belum diberi catatan tinjauan — **jangan diakui begitu saja**, telusuri lalu beri catatan tinjauan | #107, #116 (WI-9), **#123**, #121 |
| **SOP baru**: harian (impor settlement, tinjau selisih dan belum-dicocokkan, tangani Pengecualian), mingguan Finance Manager (tinjau daftar invoice otomatis; sistem tidak menyimpan tanda "sudah ditinjau", catat di catatan kerja), sebelum tutup buku. Panduan Finance Manager **Bab 29** | Kontrak §8.12 butir 4; #107 |
| **Laba kas ≠ laba akrual**: pembayaran web tidak menjadi pendapatan akrual sampai program berjalan (laporan resmi = akrual, #69). Contoh hitung tangan: [`RINGKASAN-REVIEWER-PR7.md`](RINGKASAN-REVIEWER-PR7.md) dan kontrak §10 | #116 (WI-11) |

## 3. Yang terasa bagi Administrator (Alfina Nur Atika)

| Perubahan | Rujukan |
|---|---|
| **Pengaturan → Integrasi**: kredensial kini punya **Akun penerima pembayaran**, **Tanggal go-live**, dan **Termin pembayaran invoice** (opsional, 0–365 hari kalender; kosong = bawaan Pengaturan perusahaan; berlaku untuk invoice DP maupun penuh). Checklist **kesiapan** per kredensial (lima butir: akun dipilih · akun = akun penampung · go-live terisi · penomoran terkonfirmasi · buku belum ditutup sejak go-live) | Kontrak §8.5; #104; audit P7-5 |
| Bagian baru **Akun penampung payment gateway**: Administrator **menetapkan** akun kas/bank aktif sebagai akun penampung (mis. "Midtrans (dalam penyelesaian)") dan dapat **mencabut penanda** (alasan ≥ 5 karakter; ditolak selama kredensial aktif memakainya). Akun penerima kredensial **wajib** akun penampung; rekening bank/kas biasa **ditolak** (saat disimpan `422`, saat pembayaran diproses `409 ACCOUNT_NOT_CONFIGURED` → Pengecualian). Penanda disimpan di tabel integrasi baru, bukan di `cash_accounts`. Pencairan ke BCA dicatat Finance sebagai **Transfer** | #108; audit P7-4 |
| **Pelaksana harian pencocokan settlement** (impor CSV laporan Midtrans; UAT dengan **berkas NYATA** sebelum go-live — format CSV di kode masih **asumsi**, kontrak §14c). Skrip `npm run db:settlement-backfill` (tanpa `--apply` hanya melaporkan) hanya perlu bila ada pembayaran web yang tercatat **sebelum** fitur ini (mis. database staging); di produksi tidak ada | #113, #117 |
| **Peninjau harian kotak Pengecualian** (cadangan Elva Aditya). Menyaksikan **bukti webhook server Midtrans** di staging sebelum go-live | #107, #117, #105 |
| **Profil pajak**: pengaturan perusahaan produksi wajib **non-PKP** (`isPkp = false`). Bila dicentang PKP, setiap pesanan web baru ditolak `TAX_PROFILE_MISMATCH` dan menumpuk di Pengecualian. Bukti konfirmasi konsultan pajak dilampirkan tertulis bersama pengesahan 15 Jan 2027 (#96) | #110 |
| **Server**: `APP_TIMEZONE` wajib `Asia/Jakarta` (atau kosong) — aplikasi menolak start dengan zona lain; `INTEGRATION_MASTER_KEY` terpasang bila kredensial dibuat; kunci VAPID bila notifikasi desktop diinginkan. Panduan Administrator **Bab 20** | #99 |
| Keputusan pengakuan pendapatan **per produk** (akuntan) untuk program tanpa jadwal/belajar mandiri, **sebelum** pesanan pertama; tanpa itu pesanan masuk Pengecualian `PROGRAM_PERIOD_REQUIRED` | #115 |

## 4. Yang terasa bagi tim web (kontrak v1.2) — penanggung jawab sisi website: CEO (#106)

Bentuk kabel v1.1 tetap berlaku; v1.2 **aditif**, dengan **satu keharusan baru** (`fraudStatus` untuk `capture`) dan **dua pengetatan penolakan** yang hanya mengenai kiriman tidak konsisten (pesanan milik kredensial lain; jadwal/isi pendaftaran berbeda dari kiriman pertama). Rincian: kontrak §3 butir 7, §5–§9, §15c.

| Perubahan | Yang harus dilakukan web | Rujukan |
|---|---|---|
| Field baru `payment.midtrans.fraudStatus` (`accept` · `challenge` · `deny`; opsional di skema). **`capture` hanya diterima bila `fraudStatus = accept`**; `capture` dengan `challenge`/`deny` **atau tanpa `fraudStatus`** → `422 FRAUD_NOT_ACCEPTED` (masuk Pengecualian; **Proses ulang atas isi yang sama ditolak lagi**). `settlement` tidak berubah | Web **wajib** meneruskan `fraud_status` Midtrans apa adanya (jangan mengisi `accept` bila Midtrans tidak mengirimnya), tidak mengirim `capture` yang belum `accept`, dan mengirim ulang dengan **`externalId` sama + `Idempotency-Key` baru** (`wp:<externalId>:r<n>`) setelah Midtrans memutuskan | #113; kontrak §5.1, §9 butir 13 |
| Alasan baru `TAX_PROFILE_MISMATCH` (`422`): FMS berstatus PKP, pesanan baru tidak diterbitkan. Tanpa `fieldErrors` | Tidak ada yang diubah di web; perlakukan **permanen** (event `GAGAL`, berhenti retry otomatis); Finance/Administrator mengoreksi profil pajak lalu **Proses ulang**, web **Kirim ulang** (kunci baru → `200`) | #110; §9 butir 14 |
| **Pesanan terikat ke kredensial pembuatnya**: `GET` status/PDF dan event lanjutan hanya oleh kredensial yang sama; kredensial lain mendapat `404 INVOICE_NOT_FOUND` (sama persis dengan pesanan yang belum ada), `422 EXTERNAL_ID_REUSED` atau `422 REGISTRATION_MISMATCH` — **tanpa alasan baru** | Pakai **satu** kredensial; ganti rahasia dengan **Rotasi**, bukan membuat kredensial baru (kredensial pengganti tidak mewarisi pesanan lama) | Audit P7-3; §4 |
| Jadwal program atau isi pendaftaran yang **berbeda** dari kiriman pertama pesanan (event baru maupun kiriman ulang `externalId` sama) → `422 REGISTRATION_MISMATCH` (+`differences`); dulu diabaikan diam-diam | Kirim jadwal/isi yang konsisten per pesanan; perubahan jadwal setelah terbit ditangani Finance manual (**Ubah jadwal**) | Audit P7-6; §6 langkah 10, §9 butir 12 |
| Akun penerima bukan akun penampung → `409 ACCOUNT_NOT_CONFIGURED` (alasan lama, **tanpa kode baru**) | Tidak ada | #108 |
| `invoice.dueDate` pada respons dan PDF = tanggal terbit + termin (bukan lagi tanggal terbit). **Bidang dan bentuk sama** | Tidak ada | Audit P7-5 |
| Awalan kode produk `WEB-` dicadangkan di FMS | Tidak ada (web tetap mengirim `program.id`) | Audit P7-6 |
| Katalog alasan yang masuk kotak: **16 → 18** (+ `FRAUD_NOT_ACCEPTED`, `TAX_PROFILE_MISMATCH`) | `reason` yang tidak dikenal web diperlakukan sebagai `4xx` permanen | §7 |
| **Prasyarat go-live sisi web:** bukti **webhook server Midtrans** (bukan hanya callback browser) di staging, disaksikan Administrator | CEO/tim web menyiapkan; langkah uji di kontrak §11 dan `STAGING.md` §7.y | #105, #106 |

Tidak berubah: tanda tangan HMAC, `Idempotency-Key`, bentuk respons sukses, endpoint, scope, dan perilaku era kas.

**Keadaan sisi web (apa adanya).** Perubahan v1.2 di sisi web (meneruskan `fraud_status`; `capture` yang fraud status-nya tidak diketahui tidak dikirim dan ditandai butuh tindakan admin; katalog 18 alasan) dikerjakan **terpisah di repositori web** (commit `f2e5581` dan `f7b49cf`), **bukan bagian PR #7**; PR ini tidak mengubah repositori web. Branch web yang sama menerima dua commit dari sesi lain (`49cb9ef`: hook outbox tidak menelan koneksi putus di savepoint dan tidak membocorkan data peserta ke log; `1f46933`: dokumen merujuk go-live 2027-02-01, K-U1 — **tidak berlaku: tanggal go-live tetap #104, keputusan #122**), digabung dengan commit di atas pada `10b3c7e`; hasil ujinya ada di baris "Sisi web" bagian 9 dan butir 7 bagian 10. Uji lintas sistem HTTP untuk v1.2 **sudah dijalankan pada tahap X2** (kontrak §15c butir 52; kedua era, tanpa ketidakselarasan pada kabel). Yang **belum ada**: bukti webhook server Midtrans di staging (#105), UAT impor berkas settlement NYATA (kontrak §14c), dan pengambilan status terbaru dari Midtrans oleh "Bangun ulang" web.

## 5. Keputusan resmi yang menjadi dasar

Pemetaan label kontrak → nomor resmi ada di [kontrak §1.1](INTEGRASI-WEB-UTAMA.md). Label "K-1…K-11" versi sebelumnya sudah diganti **WI-1…WI-11**.

| Nomor | Isi singkat | Terimplementasi di |
|---|---|---|
| #104 | Integrasi dimajukan; go-live setelah tutup buku akrual Januari 2027 dan PR #6 di produksi (paling cepat Februari 2027); akun Midtrans bertanggal saldo awal ≥ 1 Jan 2027, di luar pembekuan | Dokumen/checklist (kontrak §8.5, §11; `STAGING.md`) — bukan kode |
| #105, #106 | Bukti webhook server Midtrans di staging disaksikan Administrator; penanggung jawab sisi web = CEO | Checklist go-live (kontrak §11) |
| #107 | Invoice web terbit otomatis (pengecualian maker ≠ checker), bersyarat: pencocokan harian, tinjauan mingguan FM, kotak Pengecualian bersih | Terbit otomatis: kode. Syarat: Pencocokan settlement (kode) + SOP/checklist (prosedur) |
| #108 | Akun penampung wajib; rekening bank biasa ditolak; pencairan = Transfer | Kode (R7-C4) |
| #109 | Biaya layanan tidak dicatat per transaksi; selisih pencairan lebih → 4-2100, kurang → 6-1800 | `externalMeta` + prosedur manual Finance |
| #110 | Tanpa PPN, non-PKP; pengaman `isPkp` → `TAX_PROFILE_MISMATCH` | Kode (R7-C3) |
| #111, #112 | Satu pelanggan per peserta (email); hanya pesanan online berbayar setelah go-live | Kode (v1.0) |
| #113, #117 | `capture` hanya bila `fraud_status = accept`; pembayaran web "belum dicocokkan" sampai cocok dengan settlement; pencocokan harian oleh Alfina Nur Atika, cadangan Elva Aditya | Kode (R7-C1, R7-C2) |
| #114 | Sembilan pertanyaan kontrak §14 disetujui sesuai usulan | Kontrak §14 |
| #115 (WI-1), #116 (WI-3…WI-9, WI-11) | Pesanan tanpa jadwal sah ditolak ke Pengecualian; ketetapan teknis era akrual | Kode (v1.1) |

## 6. Migrasi baru (4, semua aditif; berurutan setelah migrasi PR #6 `20261222000000`)

| Migrasi | Isi |
|---|---|
| `20261223000000_integration_participant_payments` | Kolom asal eksternal `externalSource`/`externalRef` pada `invoices`, `payments`, `customers` (+ `payments.externalMeta`), `users.isSystem`, `api_clients` (`goLiveDate`, `receivingCashAccountId`, `systemUserId`), tabel `integration_events`; trigger `invoices_external_immutable` dan `customers_external_immutable` (hanya menolak); indeks unik pelanggan manual diganti indeks parsial. **Menyentuh tabel lama — dicatat sebagai usulan W-3, ~~menunggu CEO~~ disahkan CEO 22 Des 2026: keputusan #119 (opsi A)** |
| `20261224000000_integration_clearing_account` | Tabel baru `integration_clearing_accounts` (penanda akun penampung; #108) |
| `20261224000100_integration_invoice_term` | Kolom `api_clients.invoiceTermDays` (nullable; CHECK 0–365; tabel milik integrasi) |
| `20261224000200_integration_settlement_matching` | Tiga tabel baru `integration_settlement_matches`, `_batches`, `_rows` + enum + CHECK + trigger append-only pada tabel baru itu (#113) |

Tidak ada migrasi yang berisi `INSERT`/`UPDATE` data; baris lama tidak diubah. Pembuktian (R7-B1): pada database scratch berisi data `main`, jumlah baris dan checksum md5 kolom lama di 50 tabel lama **identik** sebelum dan sesudah migrasi integrasi,
`prisma migrate diff` tanpa drift, `db:reconcile` bersih. **Rollback** = pulihkan backup sebelum upgrade ([`DEPLOYMENT.md`](DEPLOYMENT.md) §6 dan §7.6); migrasi tidak menyediakan "down".

### 6a. Pengecualian aturan main RENCANA-AKRUAL §2 — ~~menunggu CEO~~ disahkan CEO: #119

PR ini menyimpang dari aturan "tabel lama tidak disentuh" dan "test lama tidak diubah" (kolom/trigger/indeks pada tabel lama; 14 berkas test lama berubah karena satu izin baru, satu menu baru,
satu kategori notifikasi baru, dan daftar tabel `TRUNCATE`). Seluruhnya dicatat dengan bukti kesetaraan perilaku data lama di [`USULAN-KEPUTUSAN.md`](USULAN-KEPUTUSAN.md) **W-3**
(status: ~~**Menunggu CEO**~~ **dijawab CEO 22 Des 2026 → #119**, disahkan opsi A; syarat: bukti kesetaraan dan test emas kas tetap lulus; perubahan tabel/test lama berikutnya wajib usulan baru); retensi data pribadi di **W-4** (~~**Menunggu CEO**~~ **→ #120**, opsi A; paket R7-E7); penanda "sudah ditangani" untuk lonceng settlement di **W-5** (~~**Menunggu CEO**~~ **→ #121**, opsi C; R7-E8 terimplementasi; bukan pengecualian aturan main). Nomor #119–#123 dicatat sesi audit di `BUSINESS-DECISIONS.md` pada branch audit PR #10 yang masuk `main` sebelum PR #7 di-merge (belum ada di salinan branch ini; #98a). Paket perbaikan R7-C1 … R7-C8 menambah **satu** kolom opsional pada tabel milik integrasi (`api_clients.invoiceTermDays`, R7-C6) dan tabel integrasi **baru**; **tidak** ada kolom, trigger, atau indeks baru pada `invoices`, `payments`, `cash_accounts`, atau tabel keuangan lain (catatan per tahap di W-3).

## 7. Langkah pra-deploy dan urutan go-live

Urutan ini **wajib**; **Tanggal go-live diisi paling akhir** karena go-live kosong menahan pemrosesan (`409 ACCOUNT_NOT_CONFIGURED`). Rincian klik demi klik ada di kontrak §11.

| # | Langkah | Pelaksana |
|--:|---|---|
| 0 | Prasyarat waktu: PR #6 live di produksi, **tutup buku akrual Januari 2027 selesai** (#104); PR #7 sudah lolos audit ulang, CI GitHub hijau, review manusia, dan staging/UAT sendiri (#98) | CEO · Elva Aditya · Alfina Nur Atika |
| 0b | **Pra-deploy (R7-E6, audit ulang P7R-5):** jalankan skrip hanya-baca `scripts/sql/pra-deploy-produk-web.sql` pada produksi (`psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-produk-web.sql`); daftar produk berkode `WEB-<angka>` yang **bukan buatan integrasi** **wajib kosong** sebelum deploy dan go-live. Bila ada baris, ganti kode produk lama itu (Produk → Ubah, mis. `WEB-17` → `PRG-17`) lalu jalankan ulang sampai kosong; kalau tidak, pesanan web pertama untuk program yang sama menimpa nama dan harga produk lama itu | Administrator |
| 1 | Backup; deploy PR #7 mengikuti [`DEPLOYMENT.md`](DEPLOYMENT.md) §6 (`git pull` → `npm ci` → `npm run build` → `npm run db:migrate` → restart); cek `GET /api/health` dan `npm run db:reconcile` (**bersih**; data lama tidak bergeser) | Administrator |
| 2 | `.env` produksi: `APP_TIMEZONE` kosong atau `Asia/Jakarta`; `INTEGRATION_MASTER_KEY` (≥ 32 karakter; **jangan diganti** setelah kredensial dibuat); kunci VAPID bila perlu | Administrator |
| 3 | Bagan akun aset "Midtrans (dalam penyelesaian)" (tanpa centang "dapat dipilih pada pencatatan kas manual") lalu **akun kas/bank BARU KHUSUS** dengan saldo awal 0 dan **tanggal saldo awal ≥ 2027-01-01** dan sebelum go-live; **jangan mencatat transaksi apa pun ke akun itu sebelum butir 4** | Administrator |
| 4 | **Tetapkan** akun itu sebagai **akun penampung** (Pengaturan → Integrasi → Akun penampung payment gateway). **[R7-E2, P7R-2]** Sistem **menolak** akun yang sudah punya pembayaran, entri kas, transfer, saldo awal ≠ 0, atau impor rekening koran (rekening BCA operasional tidak dapat dijadikan akun penampung) | Administrator |
| 5 | Pastikan profil pajak **non-PKP**; penomoran invoice dikonfirmasi; Pengaturan perusahaan **disimpan** (logo, cap, tanda tangan — snapshot saat terbit tidak dapat diperbaiki); rekening default aktif = BCA lembaga | Administrator |
| 6 | Buat **kredensial** (scope `participant-payments:write` dan `:read`, IP allowlist = IP server web, akun penerima = akun penampung, termin invoice bila perlu), **Tanggal go-live dibiarkan KOSONG**; salin Key ID dan Rahasia ke `.env` web | Administrator → CEO/tim web |
| 7 | Keputusan pengakuan pendapatan per produk; tidak ada produk berawalan `WEB-` buatan manusia (skrip butir 0b dijalankan ulang dan **kosong**) | Akuntan · Finance Manager · Administrator |
| 8 | **UAT** di staging: (a) impor laporan settlement **NYATA** Midtrans — Order ID dan Nominal bruto terdeteksi benar, pembayaran uji COCOK, nominal diubah = SELISIH, berkas sama ditolak, Elva membuktikan dapat mengimpor; (b) **bukti webhook server Midtrans** (browser ditutup sebelum redirect) disaksikan Alfina; (c) `capture` + `challenge`/tanpa `fraudStatus` berhenti di `FRAUD_NOT_ACCEPTED`; (d) uji ujung ke ujung (`STAGING.md` §7.y, kontrak §17) | Alfina Nur Atika · Elva Aditya · CEO/tim web |
| 9 | Syarat #107 berjalan: pencocokan harian siap; **tinjauan mingguan** Finance Manager terjadwal; peninjau harian kotak Pengecualian ditetapkan (Alfina; cadangan Elva); kotak Pengecualian bersih | Elva Aditya · Alfina Nur Atika |
| 10 | Web memakai `fraudStatus` dari `fraud_status` Midtrans; `.env` web terisi (`FMS_BASE_URL`, `FMS_KEY_ID`, `FMS_SECRET`, `FMS_GO_LIVE_DATE` **sama** dengan go-live FMS, `FMS_EMAIL_ENABLED` hanya bila templat email disetujui, #114) | CEO/tim web |
| 11 | **Terakhir:** isi **Tanggal go-live** pada kredensial (tanggal ditetapkan CEO/Administrator, bukan oleh dokumen ini; sesudah tutup buku Januari 2027), lalu web menyalakan `FMS_ENABLED`; pantau lonceng dan Pengecualian pada hari-hari pertama | CEO · Administrator |

## 8. Status paket perbaikan (instruksi PR #7)

| Paket | Status | Isi dan penyimpangan yang dicatat terbuka | Commit |
|---|---|---|---|
| R7-A1 | Selesai | Dua usulan awal integrasi dihapus (dijawab CEO → #104–#117); rujukan ke nomor keputusan lama versi PR #7 diganti nomor resmi; `BUSINESS-DECISIONS.md` identik dengan `main` | `2bab66c` |
| R7-A2 | Selesai | Label K-1…K-11 milik integrasi → WI-1…WI-11 | `e42fc30` |
| R7-A3 | Selesai | Usulan **W-3** (pengecualian aturan main §2; bukti kesetaraan) dan **W-4** (retensi data pribadi); catatan tahap C ditambahkan. Kemudian dijawab CEO 22 Des 2026: W-3 = **#119**, W-4 = **#120** | `23e9c70` |
| R7-B1 | Selesai | `main` digabung (merge commit); konflik diselesaikan sesuai tabel instruksi; panduan dibangun ulang; satu test balapan tutup buku **milik integrasi** disesuaikan dengan urutan kunci baru (R6-B4); kode produksi tidak berubah | `8917066`, `9fb0f16`, `148dc43` |
| R7-B2 | Selesai | `translateKnownError` mengenali pagar PR #6 (C-04, urutan rencana, status rencana, COMMIT seq 1) → `422 PROGRAM_PERIOD_REQUIRED` (katalog tidak bertambah); `APP_TIMEZONE` = `Asia/Jakarta` di dokumen; test invarian I-1…I-8 + `db:reconcile` bersih atas alur web lengkap (DP, penuh, nota kredit, refund, pembatalan; era kas/akrual/campuran); lonceng berdampingan; penjaga pengguna sistem | `6d110cb`, `80bb775` |
| R7-C1 | Selesai | `fraudStatus` (#113): `capture` hanya bila `accept`; kontrak v1.2 | `6a1c00f` |
| R7-C2 | Selesai | Pencocokan settlement: skema, mesin, impor CSV, pemeriksaan pembayaran (bagian 1); halaman, lonceng, ringkasan harian (bagian 2). **Format CSV = asumsi; UAT berkas nyata wajib** | `b0c6a06`, `486be3e`, `7204c33`, `da533f8`, `7cb1ef1`, `edfd4ad` |
| R7-C3 | Selesai | Pengaman PKP → `TAX_PROFILE_MISMATCH` (#110) | `edc593f`, `ec13943` |
| R7-C4 | Selesai | Akun penerima wajib akun penampung (#108); penanda di tabel integrasi baru | `b164021` |
| R7-C5 | Selesai | Pesanan terikat ke kredensial pembuatnya, tanpa kolom baru | `03ce1bd` |
| R7-C6 | Selesai | Termin invoice web dari pengaturan kredensial (kolom `api_clients.invoiceTermDays`) | `dc3e95d` |
| R7-C7 | Selesai (a)(b)(c); (d) = usulan W-4 → **#120** | (a) Proses ulang memeriksa ulang scope; (b) awalan `WEB-` dicadangkan; (c) jadwal/pendaftaran berbeda → `REGISTRATION_MISMATCH`; (d) retensi **diusulkan**; ~~pengerjaan menunggu CEO~~ dijawab CEO 22 Des 2026 → **#120** (pengerjaan: paket R7-E7) | `6ea57f6`, `056700b`, `21afda8`, `b7897e1`, `6681c4d` |
| R7-C8 | Selesai | Checklist go-live (#104, #105, #106, #107, #110, #113, #117), SOP, `STAGING.md`, panduan Bab 20 dan 29 | `2a97516` |
| R7-D1 | Selesai | Catatan rilis ini | `10eb84d`, `6368bf1` |
| R7-D2 | Selesai | Hasil test lengkap (§9): replika semua job CI + uji mutasi + migrasi pada database kosong dan salinan berisi data `main`. Replika menemukan **tiga ketidakselarasan test** (bukan kode produksi), diperbaiki dan diulang sampai hijau (§9, D-3) | `df255af`, `35a604d`, `993e93c`, dan commit terakhir cabang ("R7-D2: hasil test lengkap") |
| R7-D3 | Selesai | [`RINGKASAN-REVIEWER-PR7.md`](RINGKASAN-REVIEWER-PR7.md) | `1c99d92` |
| R7-D4 | Selesai | Kontrak ditandai v1.2, "disetujui" mengacu ke nomor resmi, konsistensi dokumen diperiksa programatik | `6cd8b2a` |
| R7-review | Selesai | Tinjauan adversarial independen (tahap R) atas R7-B2…R7-D: (1) parser CSV settlement — waktu linear untuk sel berisi deret tanda kutip (sebelumnya kuadratik: berkas sebesar batas 1 juta karakter menahan seluruh server berpuluh menit) dan pemotongan teks tidak membelah emoji (sebelumnya impor gagal 500); (2) tes regresi: kunci idempotensi lintas kredensial, dan buku akrual + `db:reconcile` bersih sesudah impor serta pembalikannya; (3) usulan **W-5** (lonceng/ringkasan settlement tidak dapat dibersihkan sesudah pembayaran dibalik atau direfund di FMS; ~~**menunggu CEO**~~ **dijawab CEO 22 Des 2026 → #121**); (4) rujukan "katalog 16" yang tertinggal diselaraskan ke 18 | `7fee581`, `56ff079` |

## 9. Hasil test (R7-D2)

> Dijalankan tahap verifikasi pada 21–22 Des 2026 di sandbox (Node 22.23.5, PostgreSQL 16, Chromium bawaan sandbox), terhadap database uji kosong (`trilogika_test`, dibuat ulang lalu
> `prisma migrate deploy`) dan database scratch yang di-DROP sesudahnya. Angka disalin dari keluaran perintah; tidak ada yang disentuh di produksi. Kode yang diuji = cabang ini pada `993e93c`
> (dokumen ini commit sesudahnya). Tiga perbaikan **test** (bukan kode produksi) ditemukan lewat replika dan dijelaskan di bawah tabel (D-3); run yang gagal sebelum perbaikan dicatat apa adanya.

| Langkah | Perintah | Hasil |
|---|---|---|
| Migrasi pada database kosong | `npx prisma generate`; `npx prisma migrate deploy` | 59 migrasi diterapkan pada database uji kosong (2,2 detik); `prisma migrate status`: "Database schema is up to date" |
| Drift skema | `npx prisma migrate diff --from-url <db uji> --to-schema-datamodel prisma/schema.prisma --exit-code` | exit 0, "No difference detected" |
| Database scratch dari nol | `migrate deploy` + `migrate diff` (scratch baru, di-DROP sesudahnya) | exit 0; `pg_dump -s` (termasuk fungsi dan trigger) identik dengan skema hasil jalur "migrasi `main` lalu migrasi cabang" (hanya nonce `\restrict` pg_dump yang berbeda) |
| Simulasi produksi (salinan berisi data `main`) | scratch berisi 55 migrasi `origin/main` (`05961e0`) + data representatif dari `db:seed:dev` kode `main` (50 tabel lama, 139 baris di 16 tabel berisi), lalu `migrate deploy` untuk **4 migrasi cabang** | jumlah baris dan hash md5 isi kolom lama **identik di 50 dari 50 tabel lama**; 5 tabel baru (`integration_clearing_accounts`, `integration_events`, `integration_settlement_batches/_matches/_rows`); `migrate diff` exit 0; keempat migrasi tidak memuat INSERT/UPDATE/DELETE |
| Lint | `npm run lint` | 0 galat, 4 peringatan (variabel tak terpakai di `scripts/docs/*.mjs`, berkas milik `main` yang tidak diubah PR ini); 27 detik |
| Typecheck | `npm run typecheck` | 0 galat (juga `tsc --noEmit --incremental false`: 0 galat, 28 detik) |
| Unit + integrasi + cakupan | `npm run test:coverage` | **193 file / 2.396 test: 2.396 lulus, 0 gagal, 0 dilewati**; 1.874 detik (31 menit). Cakupan mesin akrual: pernyataan 99,93% (1628/1629), cabang 99,49% (1174/1180), fungsi 100% (378/378), baris 100% (1061/1061); ambang 99/98/99/99 terpenuhi, angka sama dengan PR #6. Lihat **D-1** (hak database uji) |
| Test emas kas (baseline **tidak** diperbarui) | termasuk di `test:coverage` (`cash-golden`) dan di mode prestart | lulus; tidak ada berkas golden/baseline yang berubah di diff terhadap `main`; `deriveLines`/`loadGl` tidak disentuh |
| Build | `npm run build` | sukses: Next.js 16.5.1 (Turbopack), 87/87 halaman, 48 detik, tanpa pesan peringatan atau penasihat |
| E2E | `npm run test:e2e` (`CI=true`) | **157 lulus, 0 gagal, 0 dilewati** (5,7 menit). Dua run sebelumnya gagal karena test (D-3b, D-3c) |
| Konfigurasi produksi — S aktif | `npm run test:prod-config` | **124 file / 1.713 test: 1.711 lulus, 0 gagal, 2 dilewati**; 1.787 detik. Run pertama: 1.710 lulus, 1 gagal (D-3a) |
| Konfigurasi produksi — prestart | `npm run test:prod-config:prestart` | **125 file / 1.714 test: 1.714 lulus, 0 gagal, 0 dilewati**; 1.854 detik |
| E2E konfigurasi produksi | `npm run test:e2e:prod-config` | **136 lulus, 0 gagal** (5,0 menit) |
| Uji mutasi | `npm run test:mutation` | **104/104 mutan mati karena assertion** (hidup 0, crash 0, timeout 0, invalid 0); 26 menit; head `df255af`. Mutan PR #7 = 47 dari 104 (R7-B2 ×4, R7-C5 ×4, R7-C7a ×3, R7-C7b ×4, R7-C7c ×6, R7-C2 ×17, R7-C2b ×9) |
| `db:reconcile` (database uji sesudah seluruh E2E, bukan produksi) | `npm run db:reconcile` | exit 0, "Rekonsiliasi bersih": 0 diagnostik galat, 0 galat invarian; 58 invoice, 68 baris pembayaran; dua PERINGATAN yang memang dibuat skenario E2E (6 pembayaran tanpa akun kas — payment-checks; 3 pembayaran bertanggal sebelum saldo awal akunnya — pre-opening-reversal), bukan temuan |
| Audit dependensi (informasi; job CI tidak digagalkan olehnya) | `npm audit --omit=dev` | 6 kerentanan "high" pada rantai transitif (prisma/effect/deepmerge-ts dan exceljs/unzipper); `package-lock.json` tidak berbeda dari `main`; tidak ditangani PR ini |
| Sisi web (repositori terpisah, dijalankan tahap lain; **tidak diulang** di sini) | `php artisan test` (suite penuh, kode final) | 4.419 lulus, 0 gagal, 2 peringatan (22.544 asersi, 644,15 detik); dua peringatan sama dengan baseline (`BatchSertifikatKompetensiTest` S6, tidak ada berkas `.env`); baseline 4.359 lulus, selisih 60 test baru (`FmsFraudStatusTest` 43, `FmsAlasanTest` +11, `FmsKlasifikasiTest` +6). `vendor/bin/pint --test` pada 14 berkas PHP baru/diubah: lulus. Payload hasil pembangun web divalidasi terhadap skema zod FMS asli (8 payload lolos, 4 kontrol negatif ditolak; `capture`+`challenge`/`deny` ditolak `FRAUD_NOT_ACCEPTED`). Uji mutasi sementara sisi web (dikembalikan; kontrol asli 297 test lulus): 5 mutan semuanya terdeteksi (16, 9, 9, 3, dan 1 test gagal). **Sesudah penggabungan** branch web dengan dua commit sesi lain (`49cb9ef`, `1f46933`; hasil gabungan `10b3c7e`; kode `FmsOutboxService` dan `FmsOutboxAtomikTest` tergabung tanpa konflik): `php artisan test` (suite penuh, `APP_ENV=testing`) **4.422 lulus, 0 gagal, 2 peringatan yang sama** (22.557 asersi, 705,42 detik; +3 test dari commit `49cb9ef`); `vendor/bin/pint --test` pada 15 berkas PHP baru/diubah: lulus |
| Lintas sistem FMS ↔ web (tahap X2, server sungguhan pada database scratch, bukan produksi) | skenario regresi era kas dan era akrual + skenario baru v1.2 (kontrak §15c butir 52) | DP berjadwal, penuh, mandiri, promo, email tidak valid, rahasia salah (sirkuit terbuka), FMS mati lalu kunci idempotensi sama, lima variasi idempotensi, email dan PDF: sesuai harapan di kedua era; `fraudStatus`: `capture`+`accept` terbit, `challenge`/`deny`/tanpa `fraudStatus` tidak terbit dan tidak ada baris buku; PKP: `isPkp=true` → `422 TAX_PROFILE_MISMATCH` tanpa perubahan data lalu terbit setelah dikoreksi dan Proses ulang. Rincian di kontrak §15c |
| CI GitHub (wajib hijau sebelum merge, #98; #86 **tidak** berlaku untuk PR #7) | run pada commit akhir | **Belum ada**: cabang belum di-push dari commit ini; diisi pengesah sesudah push |

### Penyimpangan lingkungan dan temuan replika

- **D-1 — hak database uji (kegagalan lingkungan, bukan regresi).** Role `trilogika` pada database uji sandbox bukan superuser, sedangkan tiga file test (`accrual-diagnostics`, `p09-creditnote-cancel-gate`, `report-accrual-round1`)
  memakai `SET LOCAL session_replication_role` untuk merusak data secara sengaja. Run pertama `test:coverage` tanpa hak itu: 193 file, **7 test gagal** (5 + 1 + 1), 2.389 lulus; semua galat `42501 permission denied to set parameter "session_replication_role"`.
  Tiga file yang sama dijalankan pada `origin/main` murni (`05961e0`, worktree dan database scratch bermigrasi `main`): **7 gagal dan 11 lulus dengan galat 42501 yang sama** — jadi bukan akibat PR ini.
  Run hijau di atas dijalankan dengan `GRANT SET ON PARAMETER session_replication_role TO trilogika` **sementara** (oleh pemilik cluster), dicabut dengan `REVOKE` setelah seluruh run vitest dan uji mutasi selesai;
  `pg_parameter_acl` diverifikasi kosong dan `SET` oleh `trilogika` kembali ditolak (42501). Tidak ada role superuser dibuat. Pada CI GitHub, `POSTGRES_USER` image postgres adalah superuser sehingga hal ini tidak muncul.
- **D-2 — `node_modules` sandbox tidak sesuai `package-lock.json`.** Pohon lama memuat Next.js 16.4.3 (lockfile: 16.5.1) dan tidak memuat `@vitest/coverage-v8` serta lima paket pendukungnya, sehingga `test:coverage` berhenti
  dengan "Cannot find dependency '@vitest/coverage-v8'". Dipasang ulang persis sesuai lockfile (`npm ci --ignore-scripts` di direktori samping, mesin Prisma disalin dari pohon lama, `prisma generate`, lalu pohon baru menggantikan yang lama dan yang lama dihapus).
  Semua hasil di atas memakai pohon sesuai lockfile, sama dengan `npm ci` di CI. Build pada pohon ini tidak menampilkan pesan penasihat "next upgrade".
- **D-3 — tiga ketidakselarasan TEST yang ditemukan replika (kode produksi tidak berubah).**
  (a) `participant-payments-registration.test.ts`, test "pesanan yang dicatat TANPA jadwal…" menguji era kas, tetapi pada `test:prod-config` (S aktif) pesanan tanpa jadwal ditolak `PROGRAM_PERIOD_REQUIRED` (#115, perilaku benar) →
  1 gagal (1.710 lulus). Perbaikan: S dikosongkan eksplisit di test itu (pola R7-B2); 13 test berkas itu lulus di kedua mode; run ulang penuh 1.711 lulus. Commit `df255af`.
  (b) `finance.spec.ts` membandingkan daftar menu Finance Manager yang belum memuat butir "Pencocokan settlement" (R7-C2; Finance Manager = cadangan, #117; `rbac.spec` sudah memuatnya) → 1 gagal, 6 tidak berjalan (150 lulus). Commit `35a604d`.
  (c) Sesudah (b), `finance.spec` "Pajak: Admin mengatur profil" menandai perusahaan PKP di database E2E bersama dan tidak memulihkannya, sehingga pembayaran peserta yang sah di `integration-exceptions` dan `integration-settlement` ditolak
  pengaman PKP (`422 TAX_PROFILE_MISMATCH`, #110 — perilaku benar) → 2 gagal, 10 tidak berjalan (145 lulus). Kedua spesifikasi kini menyetel `isPkp = false` di `beforeAll` dan memulihkan nilai semula di `afterAll`. Commit `993e93c`; run akhir 157 lulus.
- **Urutan dan cakupan run.** `test:coverage` dijalankan sebelum perbaikan (a), jadi memakai berkas test registrasi versi lama (lulus di mode biasa); versi baru diulang 13/13 lulus di mode biasa dan mode konfigurasi produksi.
  `test:prod-config` (run ulang), `test:prod-config:prestart`, uji mutasi, dan build dijalankan pada `df255af`; kedua run E2E pada `993e93c`. Selisih antara kode yang diuji tiap langkah dan HEAD akhir hanya berkas test (3 commit di atas);
  kode produksi, skema, dan migrasi sama.
- **Pembersihan.** Worktree `origin/main`, database scratch, dan salinan `node_modules` lama dihapus; tidak ada proses atau server tersisa; port 3100/3101 bebas; hak database dikembalikan.

Hal yang **belum dan tidak dapat dibuktikan oleh test otomatis**: kecocokan parser dengan berkas settlement **nyata** Midtrans (berkas uji di repo **sintetis**), bukti webhook server Midtrans, dan perilaku web
setelah diubah (repositori web tidak diubah oleh PR ini).

## 10. Risiko terbuka

1. **Format CSV settlement Midtrans diasumsikan** (kontrak §14c, §13 butir 14). Gagal-aman (tidak pernah COCOK palsu) tetapi pencocokan harian bisa tidak berjalan sampai alias ditambahkan. UAT Alfina dengan berkas nyata = syarat go-live.
2. **Sisi web di luar repositori ini:** perubahan `fraudStatus` ada di repositori web dan sudah diuji lintas sistem pada tahap X2 (kontrak §15c butir 52); bukti webhook server (#105) belum ada dan tetap syarat go-live (kontrak §9 butir 13, §11).
3. ~~**W-3, W-4, dan W-5 menunggu CEO.** Selama W-3 belum dijawab, pengecualian aturan main §2 belum bernomor.~~ **Dijawab CEO 22 Des 2026:** W-3 = **#119** (pengecualian aturan main §2 disahkan, opsi A), W-4 = **#120** (retensi; pengerjaan R7-E7, wajib sebelum go-live), W-5 = **#121** (catatan tinjauan; R7-E8 terimplementasi). Nomor-nomornya dicatat sesi audit pada branch audit PR #10 (masuk `main` sebelum PR #7 di-merge); developer tidak menulis ke `BUSINESS-DECISIONS.md` (#98a).
4. **Peninjauan manual bergantung orang**: kotak Pengecualian bersih sebelum tutup buku dan tinjauan mingguan adalah prosedur; ~~sistem hanya memberi PERINGATAN, bukan memblokir (#116)~~ kotak Pengecualian bersih kini **ditegakkan sistem** (butir WAJIB tutup buku, #123, R7-E3); yang masih bergantung orang: tinjauan mingguan dan penelusuran selisih settlement (butir PERINGATAN `settlement-review`). ~~Sistem tidak menyimpan tanda "sudah ditinjau": akibatnya lonceng dan ringkasan settlement tetap menghitung pembayaran web yang sudah dibalik/direfund di FMS (usulan **W-5**, menunggu CEO).~~ Sejak R7-E8 ada **catatan tinjauan** atas nama manusia (keputusan **#121**, usulan W-5 opsi C): lonceng, ringkasan harian, dan butir tutup buku hanya menghitung yang belum ditinjau.
5. Penanda akun penampung adalah tindakan Administrator yang diaudit; sistem tidak dapat mengenali apakah akun yang ditandai benar-benar "dalam penyelesaian" — pengawasnya pencocokan settlement.
6. Pelunasan, refund, void, dan pembatalan dari web belum otomatis (fase 2): angka FMS bisa tertinggal dari web sampai Finance mencatat manual (kontrak §13 butir 1).
7. ~~**Dokumen sisi web memuat jawaban pemilik yang belum bernomor dan berbeda dari #104.**~~ **Dokumen sisi web memuat rujukan go-live yang berbeda dari #104 — diputuskan CEO 22 Des 2026: tanggal go-live TETAP #104 (keputusan #122).** Sesi lain di repositori web (PR web #66) menulis go-live **2027-02-01** (K-U1) dengan tutup buku Januari 2027 paling cepat 20 Februari 2027 (K-U3) dan tanggal saldo awal akun Midtrans <= 2026-12-31 (Paket 0-B). Keputusan resmi #104 mensyaratkan go-live **sesudah** tutup buku akrual Januari 2027 selesai dan PR #6 di produksi, dan tanggal saldo awal akun >= 1 Jan 2027. Dokumen web hasil penggabungan (`10b3c7e`) menaruh #104 sebagai yang resmi, mempertahankan K-U1/K-U2/K-U3 sebagai rujukan yang belum bernomor, dan memuat banner rekonsiliasi. Kode FMS tidak menanamkan tanggal go-live (diisi Administrator pada kredensial, paling akhir). ~~CEO perlu menetapkan mana yang berlaku; bila yang berlaku berbeda dari #104, itu keputusan baru yang dicatat bernomor di `BUSINESS-DECISIONS.md`.~~ **Dijawab: #122** — go-live tetap sesuai #104 (setelah tutup buku akrual Januari 2027 selesai dan PR #6 terpasang di produksi; akun penampung Midtrans bersaldo awal ≥ 1 Jan 2027); rujukan "go-live 2027-02-01" (K-U1), K-U3, dan saldo awal ≤ 31 Des 2026 (Paket 0-B) di dokumen repositori website **tidak berlaku**, dan penyelarasan dokumen website adalah tugas penanggung jawab sisi website (CEO, #106; repositori web tidak diubah oleh PR ini).

## 11. Pengesahan — diisi oleh pengesah sendiri, bukan developer

| Peran | Nama | Yang disahkan | Tanggal | Paraf |
|---|---|---|---|---|
| Finance Manager (reviewer alur & angka, #98b) | Elva Aditya | Alur invoice/pembayaran/lonceng/laporan; contoh hitung tangan; SOP mingguan dan tutup buku | | |
| Administrator (reviewer deploy, #98b) | Alfina Nur Atika | Migrasi, akun penampung, kredensial, pencocokan settlement harian (UAT berkas nyata), saksi bukti webhook | | |
| Penanggung jawab sisi website (#106) | Fawwaz Chaidir (CEO) | `fraudStatus` diteruskan; bukti webhook server Midtrans di staging; ~~keputusan W-3, W-4, dan W-5~~ penyelarasan dokumen website dengan #104 (#122) | | |
| Konsultan pajak | Nur Sahbir Khan | Konfirmasi tertulis status non-PKP (#110), dilampirkan bersama pengesahan 15 Jan 2027 (#96) | | |
