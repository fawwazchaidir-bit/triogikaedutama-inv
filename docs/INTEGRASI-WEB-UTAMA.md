# Integrasi Web Utama → FMS: invoice otomatis dari pembayaran Midtrans

> **Versi dokumen: v1.2 — 2026-12-21 (PR #7; paket R7-C1 … R7-C8; serah terima R7-D4).** v1.2 **menggantikan v1.1** sebagai acuan kontrak. Butir yang baru atau berubah pada v1.2 ditandai **[v1.2]**, pada v1.1 (era buku akrual) **[v1.1]**. Yang ditambahkan v1.2 berasal dari keputusan CEO 21 Des 2026 (**#104–#117**, `docs/BUSINESS-DECISIONS.md`) dan temuan audit PR #7 (`docs/AUDIT-PR6-PR7-PR8-2026-12-21.md` §4):
>
> 1. **Status kartu:** `capture` hanya sah bila `payment.midtrans.fraudStatus = accept`; alasan baru `FRAUD_NOT_ACCEPTED` (#113; §5.1, §6 langkah 2).
> 2. **Pengaman profil pajak:** `company_settings.isPkp = true` → pesanan web baru tidak diterbitkan, alasan baru `TAX_PROFILE_MISMATCH` (#110; §6 langkah 10).
> 3. **Akun penerima wajib akun penampung payment gateway** (#108; §6 langkah 4, §8.5): rekening bank atau kas biasa ditolak dengan alasan yang sudah ada `ACCOUNT_NOT_CONFIGURED`; penandanya di tabel integrasi baru, bukan di tabel kas lama. **[R7-E2, audit ulang P7R-2]** Hanya akun **baru yang masih kosong** yang dapat ditandai: akun yang sudah punya pembayaran, entri kas, transfer, saldo awal ≠ 0, atau rekening koran ditolak `409` saat ditandai (sisi admin; bentuk kabel kontrak tidak berubah).
> 4. **Termin invoice web** (temuan P7-5): jatuh tempo = tanggal terbit + termin, bukan 0 hari; hanya angka `dueDate` yang berubah (§6 "Invoice", §8.5).
> 5. **Pesanan terikat ke kredensial pembuatnya** (temuan P7-3): status, PDF, dan event lanjutan hanya oleh kredensial yang sama, tanpa alasan baru (§4, §5.2, §5.3, §6 langkah 3 dan 10).
> 6. **Kiriman berikutnya dengan jadwal atau isi pendaftaran berbeda** → `REGISTRATION_MISMATCH` (tidak lagi diabaikan diam-diam); Proses ulang memeriksa ulang hak kredensial; awalan kode produk `WEB-` dicadangkan (R7-C7, temuan P7-6; §6 langkah 10, §8.4, §8.10 butir 6).
> 7. **Pencocokan settlement Midtrans** (#113, #107(1), #117): tiga tabel integrasi baru, impor CSV, halaman **Pencocokan settlement**, lonceng, ringkasan notifikasi harian, dan SOP harian/mingguan/tutup buku (§8.11, §8.12) — **tanpa perubahan bentuk kabel**. Format CSV yang dipakai parser masih **asumsi**: UAT dengan berkas NYATA Midtrans adalah syarat go-live (§14c).
> 8. **Prasyarat go-live** disesuaikan dengan #104, #105, #106, #107, #110, #113, #117 (§11): **syarat, bukan tanggal**.
>
> Ringkasan perubahan: tabel riwayat di bawah, §15c (deviasi v1.1 → v1.2), dan §8.10–§8.12 (realisasi di FMS). Catatan rilis: [`CATATAN-RILIS-INTEGRASI-WEB.md`](CATATAN-RILIS-INTEGRASI-WEB.md); ringkasan untuk reviewer: [`RINGKASAN-REVIEWER-PR7.md`](RINGKASAN-REVIEWER-PR7.md).
>
> **Riwayat v1.1 — 2026-12-20; sisi FMS terimplementasi dan teruji (tahap FA1).** v1.1 menyesuaikan kontrak untuk **era buku akrual**. Kontrak (spesifikasi) dinaikkan lebih dulu, lalu diimplementasikan di FMS pada commit berikutnya di branch yang sama; penyimpangan yang ditemukan saat implementasi dicatat sebagai **deviasi implementasi** di §15b (butir 33–38) dan §8.9. Mengubah kontrak = merevisi dokumen ini (naikkan versi) **lebih dulu**, baru kode.
>
> **Status per era (jujur soal apa yang sudah ada):**
>
> | Era | Definisi | Status |
> |---|---|---|
> | **Era kas** | tanggal invoice < `company_settings.accrualStartDate` (disingkat `S`), atau `S` kosong | **Terimplementasi dan teruji (v1.0).** v1.1 tidak mengubah perilaku era kas; pengaman v1.2 (fraud, PKP, akun penampung, termin, kepemilikan pesanan) berlaku di **kedua** era. Dasar keputusan: enam butir §1 = #107–#112, sembilan pertanyaan §14 = #114 (pemetaan §1.1). Tes: `tests/integration/participant-payments*.test.ts`, `integration-exceptions*.test.ts`, `integration-settings.test.ts`, `web-customers.test.ts`, `system-user.test.ts`, E2E `integration-exceptions.spec.ts` |
> | **Era akrual** | tanggal invoice ≥ `S` (produksi: 2027-01-01, keputusan #68) | **Terimplementasi dan teruji (v1.1, tahap FA1; diselaraskan dengan pagar buku akrual PR #6 pada R7-B2).** Pemetaan jadwal → periode baris, alasan pengecualian era akrual, terjemahan galat trigger akrual dan PR #6, bidang aditif nota kredit/refund, dan butir PERINGATAN tutup periode sudah berjalan. Tes: `participant-payments-eras.test.ts`, `participant-payments-accrual-race.test.ts`, `participant-payments-invariants.test.ts` (invarian I-1…I-8 dan `db:reconcile` bersih atas alur web lengkap), `period-integration-exceptions.test.ts`, unit `participant-payments-translate.test.ts` dan `exception-reasons.test.ts`. **WI-1 = #115; WI-2 digantikan #104; WI-3…WI-9 dan WI-11 = #116; WI-10 = #107 (§14b).** Syarat dan pengaman dari keputusan CEO: **#113 fraud status** (R7-C1), **#110 pengaman PKP** (R7-C3), **#108 akun penampung wajib** (R7-C4) dan **#113 pencocokan settlement** (R7-C2: mesin, impor, layar, lonceng, ringkasan harian) **terimplementasi**; syarat go-live #104, #105 dan #107 adalah **prosedur dan checklist** (§11, §8.12), bukan kode. Peta lengkap per butir: kolom "Implementasi di FMS" di §1.1 |
> | **Sisi web utama** (`web-trilogika-utama`) | outbox, pengirim, email, panel admin (§9) | **Terimplementasi** di repositori web (tesnya memalsukan FMS) dan **terbukti selaras dengan FMS sungguhan** untuk **v1.1** lewat HTTP nyata di mesin lokal pada tahap X1 (§15b butir 39–41). Perubahan sisi web untuk **v1.2** (meneruskan `fraudStatus`, 18 alasan) dikerjakan terpisah di repositori web (commit `f2e5581` dan `f7b49cf`); **bukan bagian PR #7**, dan **terbukti selaras dengan FMS sungguhan** juga untuk **v1.2** lewat HTTP nyata di mesin lokal pada tahap X2 (§15c butir 52; web `artisan fms:*` terhadap FMS `next start`, kedua era). **Belum** terbukti dan tetap syarat go-live: bukti webhook server Midtrans (#105), UAT impor berkas settlement NYATA (§14c), dan pengambilan status terbaru dari Midtrans oleh "Bangun ulang" web (sandbox Midtrans tidak dijangkau pada uji X2). Sakelar email `FMS_EMAIL_ENABLED` bawaannya mati sampai templat email ditetapkan pemilik (#114 butir 3.5) |
>
> **Kompatibilitas v1.2 terhadap v1.1 [v1.2]: aditif di bentuk kabel, dengan SATU keharusan baru dan dua pengetatan penolakan.** Field `payment.midtrans.fraudStatus` opsional di skema, jadi web v1.1 yang belum mengirimnya tetap lolos skema dan tidak ada field yang dihapus atau berganti nama. Keharusan baru: kiriman `transactionStatus = "capture"` **wajib** membawa `fraudStatus = "accept"` (#113); `capture` tanpa `fraudStatus` atau dengan `challenge`/`deny` ditolak `422 FRAUD_NOT_ACCEPTED` dan masuk Pengecualian (bukan galat bentuk); `settlement` tidak berubah. Web **wajib** meneruskan `fraud_status` Midtrans untuk setiap `capture` (§9 butir 13). Dua pengetatan yang hanya menolak kiriman yang tidak konsisten: pesanan milik kredensial lain (§15c butir 49) dan jadwal/isi pendaftaran yang berbeda dari kiriman pertama pesanan itu (§15c butir 51). `TAX_PROFILE_MISMATCH` **tidak** mengubah bentuk kabel: ia hanya penolakan bisnis (`422`, ber-`reason`, masuk Pengecualian) yang terjadi bila FMS sendiri berstatus PKP; selama profil pajak non-PKP (keadaan yang diputuskan #110) perilaku identik dengan v1.1.
>
> **Kompatibilitas: v1.1 ADITIF terhadap v1.0.** Web v1.0 yang mengabaikan field tak dikenal (§3 butir 7) tetap berjalan. Yang bertambah: (a) aturan isi `program.scheduleStart/scheduleEnd` (§5.1);
> (b) langkah "periode program" (§6 langkah 12); (c) tiga alasan pengecualian baru, katalog 13 → 16 (§7); (d) bidang aditif `credited`, `payable`, `settledByCreditNote` pada `invoice` dan
> `refunded` pada `payments[]` (§5.1, §5.2); (e) koreksi uraian efek pembukuan menjadi dua buku (§6, §10). Satu-satunya perubahan yang dapat terasa oleh web v1.0: pada era akrual, kiriman tanpa
> jadwal yang dapat dipakai, yang semula ditolak `422` tanpa `reason`, kini ditolak `422` **dengan** `reason` (`PROGRAM_PERIOD_*`) — keduanya permanen bagi web (§7).
>
> Dokumen ini adalah acuan kontrak: setiap aturan di §6 dan setiap error di §7 punya tes (era kas: v1.0; butir **[v1.1]**: tahap FA1; butir **[v1.2]**: paket R7-C1 … R7-C8). Perbedaan antara draf v0.1 dan kenyataan
> dirangkum di §15 (perubahan v1.0 → v1.1 di §15b dan v1.1 → v1.2 di §15c); yang belum ada di §16; panduan uji untuk tim web di §17.
>
> | Versi | Tanggal | Perubahan |
> |---|---|---|
> | v0.1 | sebelum 2026-12-19 | Draf awal (selisih terhadap v1.0 dirangkum di §15). |
> | v1.0 | 2026-12-19 | Kontrak disusun atas permintaan CEO (brief integrasi 19 Des 2026) untuk di-review lebih dulu. Fase 1 sisi FMS terimplementasi untuk era kas. Butir keputusan dan sembilan pertanyaan terbuka draf ini dijawab CEO pada 21 Des 2026 dan dicatat sebagai **#104–#117** (§1.1); sebelum itu draf menyebutnya final tanpa nomor keputusan resmi — klaim itu tidak berlaku (audit P7-G1, P7-G2). |
> | v1.1 | 2026-12-20 | Aditif, era buku akrual (**terimplementasi di FMS pada tahap FA1**; deviasi implementasi di §15b): jadwal program → periode baris (§5.1, §6); katalog alasan 13 → 16 (§7); bidang aditif nota kredit/refund (§5.1, §5.2); efek pembukuan dua buku dengan contoh hitung tangan (§6, §10); rekomendasi go-live dan penandaan produk "diakui saat terbit" (§8.5, §11); tugas web (§9); deviasi dan batasan (§15b, §16); panduan uji era akrual (§17). Keputusan resmi atas butir era akrual: #115 (WI-1), #116 (WI-3…WI-9, WI-11), #107 (WI-10); WI-2 digantikan #104. |
> | **v1.2** | 2026-12-21 | Aditif, dari keputusan CEO #113 (R7-C1, R7-C2), #110 (R7-C3), #108 (R7-C4), #104/#105/#106/#107/#117 (R7-C8) dan temuan audit P7-3, P7-5, P7-6 (R7-C5, R7-C6, R7-C7): `payment.midtrans.fraudStatus` (opsional di skema, **wajib `accept` untuk `capture`**; §5.1); pengaman profil pajak pada event pertama per pesanan (§6 langkah 10); alasan pengecualian baru `FRAUD_NOT_ACCEPTED` dan `TAX_PROFILE_MISMATCH`, katalog 16 → **18** (§7); akun penerima wajib akun penampung (§6 langkah 4, §8.5); termin invoice web (`dueDate` = tanggal terbit + termin; §6, §8.5); pesanan terikat ke kredensial (§4); `REGISTRATION_MISMATCH` untuk jadwal/pendaftaran berbeda, Proses ulang memeriksa ulang scope, awalan `WEB-` dicadangkan (§6, §8.4, §8.10); **pencocokan settlement Midtrans** dan SOP (§8.11, §8.12, §14c, **tanpa perubahan bentuk kabel**); tugas web (§9 butir 13–14); prasyarat go-live (§11); deviasi v1.1 → v1.2 (§15c); panduan uji (§17). Perubahan skema (semua aditif): `integration_clearing_accounts` (migrasi `20261224000000_integration_clearing_account`), kolom `api_clients.invoiceTermDays` (`20261224000100_integration_invoice_term`; `api_clients` milik integrasi), dan tiga tabel pencocokan settlement (`20261224000200_integration_settlement_matching`); v1.2 tidak menambah kolom atau trigger pada tabel keuangan lama (perubahan tabel lama oleh PR ini berasal dari v1.0 dan dicatat di usulan W-3). |
> | v1.2 (R7-D4) | 2026-12-21 | **Tanpa perubahan bentuk kabel dan tanpa perubahan kode.** Serah terima: kepala dokumen dan riwayat dirapikan, klaim persetujuan tanpa nomor dihapus (hanya #104–#117 yang dirujuk; §1.1), daftar alasan dan rujukan kode diperiksa programatik terhadap kode (`EXCEPTION_REASON_IDS`, berkas, fungsi, migrasi, mutan), §9 butir 13 dan §12 disesuaikan dengan keadaan sisi web. |
>
> Dasar teknis yang dipakai: lapisan integrasi mesin-ke-mesin FMS (`docs/INTEGRATION.md`, `machineRoute`, HMAC `FMS1-HMAC-SHA256`, `Idempotency-Key`, scope).
> Keputusan bisnis resmi (jawaban CEO 21 Des 2026, dicatat sesi audit): `docs/BUSINESS-DECISIONS.md` **#104–#117**; pemetaan label kontrak → nomor keputusan di §1.1. Usulan yang masih terbuka dan menyangkut PR ini: `docs/USULAN-KEPUTUSAN.md` **W-3** (pengecualian aturan main RENCANA-AKRUAL §2) dan **W-4** (retensi data pribadi `integration_events.requestBody`), keduanya menunggu CEO (#98a). Lembar keputusan CEO: `docs/KEPUTUSAN-CEO-PR7-2026-12-21.md`. Keputusan resmi buku akrual yang menjadi dasar: `docs/BUSINESS-DECISIONS.md` #68–#102. Daftar endpoint: `docs/API.md`. Klien contoh: `docs/examples/fms-client.php`, `docs/examples/fms-client.mjs`.
> Panduan operasional Finance & Administrator: Panduan Finance Manager (Bab "Pengecualian Integrasi" dan "Pencocokan Settlement Midtrans", Bab 29) dan Panduan Administrator (Bab "Integrasi dengan Sistem Lain", Bab 20).

---

## 1. Keputusan CEO (#104–#117)

> **Riwayat status (apa adanya).** Keenam butir di bawah semula ditulis sesi developer sebagai keputusan pemilik yang sudah final dan dicatat di daftar keputusan resmi dengan nomor yang bentrok (audit PR #6/#7/#8, temuan P7-G1 dan P7-G2). Pada R7-A1 isinya dikeluarkan dari [`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md). **CEO menjawab lembar keputusan** ([`KEPUTUSAN-CEO-PR7-2026-12-21.md`](KEPUTUSAN-CEO-PR7-2026-12-21.md)) pada 21 Des 2026 dan sesi audit mencatatnya sebagai keputusan resmi **#104–#117**. Kolom "Keputusan resmi" di bawah dan §1.1 memuat nomornya; hanya nomor itu yang berlaku. Beberapa keputusan menambah syarat atau pengaman; paket pekerjaan yang mengerjakannya (R7-C…, `INSTRUKSI-PERBAIKAN-PR7.md`) disebut di kolom "Implementasi di FMS" §1.1.

| # | Keputusan | Konsekuensi teknis (sebagaimana terimplementasi) | Keputusan resmi |
|---|-----------|--------------------|-----------------|
| 1 | **Invoice terbit otomatis**, tanpa persetujuan Finance. Finance mendapat **laporan pengecualian** (hal yang gagal/ditolak). | Endpoint membuat _dan_ menerbitkan invoice dalam satu transaksi. Penolakan bisnis disimpan di kotak masuk **Pengecualian integrasi** (§8.4) beserta lonceng & notifikasi desktop. | **#107** — bersyarat: (1) pembayaran web dicocokkan **harian** dengan laporan settlement Midtrans (#113); (2) Finance Manager meninjau daftar invoice otomatis **mingguan**; (3) kotak Pengecualian **bersih** sebelum tutup buku. Peninjau harian kotak Pengecualian: Alfina Nur Atika, cadangan Elva Aditya (#117). Bila salah satu syarat belum berjalan, integrasi tidak go-live |
| 2 | Dibuat **akun FMS "Midtrans (dalam penyelesaian)"**. Pembayaran masuk ke akun ini; saat Midtrans mencairkan ke BCA, Finance mencatat **Transfer** akun Midtrans → BCA. | Kredensial integrasi punya pengaturan **Akun penerima pembayaran** dan **Tanggal go-live** (§8.5). Pencairan = fase 3 (§16). | **#108** — pembayaran web **wajib** masuk akun penampung ini; sistem **menolak** rekening bank biasa sebagai akun penerima (**terimplementasi v1.2, R7-C4**; §6 langkah 4, §8.5). Pencairan ke BCA dicatat Finance sebagai **Transfer** |
| 3 | **Biaya layanan Midtrans (admin fee) tidak dicatat di FMS.** Hanya nominal program. Selisih kecil dibereskan saat pencairan. | `payment.amount` = nominal program (tanpa biaya layanan). `serviceFee` dan `grossAmount` hanya disimpan sebagai informasi/rekonsiliasi (`payments.externalMeta`). | **#109** — selisih saat pencairan: lebih → 4-2100, kurang → 6-1800 (juga pertanyaan kontrak 3.6) |
| 4 | **Tanpa PPN** (non-PKP). | Produk dan baris invoice tanpa konfigurasi pajak; tidak ada baris pajak. Bila kelak PKP → perubahan kontrak versi baru; sampai itu, **[v1.2]** pesanan baru ditolak `TAX_PROFILE_MISMATCH` selama profil pajak berstatus PKP. | **#110** — non-PKP (menurut CEO; konfirmasi konsultan pajak dilampirkan tertulis bersama pengesahan 15 Jan 2027, #96). **Pengaman:** bila `company_settings.isPkp = true`, pesanan web **tidak** diterbitkan dan masuk Pengecualian `TAX_PROFILE_MISMATCH` (**terimplementasi v1.2, R7-C3**; §6 langkah 10) |
| 5 | **Satu pelanggan per peserta**, kunci unik = **email** (huruf kecil). | Pelanggan asal web diidentifikasi `(web-utama, email)`, bukan nama+kota (§8.2). | **#111** |
| 6 | **Hanya pesanan online berbayar setelah tanggal go-live.** Pesanan gratis, manual, dan data lama/migrasi **tidak** dibuatkan invoice. | Filter ada di web (kirim) **dan** di FMS (tolak bila `paidAt` sebelum go-live: `BEFORE_GO_LIVE`). Pelunasan manual → fase 2. | **#112** |

**Tambahan v1.1 (era buku akrual) — keputusan CEO #115, #116, #107 (`BUSINESS-DECISIONS.md`).** Sebelas butir WI-1…WI-11 dirangkum di §14b.
**WI-1 = #115** (pesanan tanpa jadwal sah ditolak ke Pengecualian) dan **WI-2 digantikan #104** (go-live setelah tutup buku akrual Januari 2027; §8.5, §14b).
Butir 1 di atas (invoice terbit otomatis tanpa persetujuan Finance) tetap berlaku di era akrual; v1.1 mencatatnya secara eksplisit sebagai **pengecualian terdokumentasi** atas pola Staf-ajukan / Finance-Manager-setujui (§14b, WI-10), yang kini **disahkan bersyarat oleh #107**.

### 1.1 Pemetaan label kontrak → nomor keputusan resmi

Label "butir 1–6" (§1), "WI-1…WI-11" (§14b) dan "pertanyaan 3.1–3.9" (§14) adalah label **kontrak ini**; yang berlaku adalah nomor di `BUSINESS-DECISIONS.md`. Label berawalan "K" yang dipakai draf v1.1 diganti **WI-1…WI-11** (#116) agar tidak tertukar dengan kode K keputusan buku akrual di `RENCANA-AKRUAL.md` §1.

| Label / butir kontrak | Isi | Keputusan resmi | Implementasi di FMS |
|---|---|---|---|
| Butir 1 (§1); **WI-10** | Invoice web terbit otomatis oleh pengguna sistem berperan Finance Manager (pengecualian maker ≠ checker, #23/#75), bersyarat | **#107** | Terbit otomatis: terimplementasi (v1.0/v1.1). Syarat (1) pencocokan harian: **mesin dan impor CSV terimplementasi (R7-C2 bagian 1, §8.11)**; **layar impor, lonceng, dan ringkasan harian terimplementasi (R7-C2 bagian 2, §8.12)**; syarat (2) tinjauan mingguan dan (3) kotak Pengecualian bersih: **prosedur Finance** (SOP di §8.12; butir PERINGATAN tutup periode WI-9 sudah ada dan tetap), masuk **checklist go-live §11 (R7-C8)** |
| Butir 2 (§1) | Akun penampung "Midtrans (dalam penyelesaian)"; pencairan ke BCA = Transfer | **#108** | Akun penerima per kredensial: terimplementasi (v1.0). Penolakan rekening bank biasa: **terimplementasi v1.2 (R7-C4)** — penanda akun penampung di tabel integrasi, §8.5 |
| Butir 3 (§1); pertanyaan 3.6 | Biaya layanan tidak dicatat per transaksi; selisih pencairan lebih → 4-2100, kurang → 6-1800 | **#109** | Terimplementasi (`externalMeta`); pencairan = fase 3 (manual Finance) |
| Butir 4 (§1) | Tanpa PPN; non-PKP; pengaman `isPkp` | **#110** | Tanpa PPN: terimplementasi. Pengaman `TAX_PROFILE_MISMATCH`: **terimplementasi v1.2 (R7-C3)** |
| Butir 5 (§1) | Satu pelanggan per peserta (email) | **#111** | Terimplementasi |
| Butir 6 (§1) | Hanya pesanan online berbayar setelah go-live | **#112** | Terimplementasi (`BEFORE_GO_LIVE`) |
| (tidak ada di draf v1.1) | `capture` hanya bila `fraud_status = accept`; pembayaran web "belum dicocokkan" sampai cocok dengan laporan settlement; pencocokan harian wajib sebelum go-live; pelaksana Alfina Nur Atika, cadangan Elva Aditya | **#113**, #117 | Fraud status (`capture` hanya bila `accept`): **terimplementasi v1.2 (R7-C1)**. Pencocokan settlement: **skema, mesin, impor CSV, dan pemeriksaan pembayaran terimplementasi (R7-C2 bagian 1; §8.11; format CSV = asumsi, UAT berkas nyata wajib: §14c)**; **layar impor; lonceng "belum dicocokkan > 2 hari" dan "selisih belum ditinjau" serta ringkasan notifikasi desktop harian ke Administrator (Alfina) dan Finance Manager (Elva, cadangan) — ditentukan oleh izin, bukan nama (R7-C2 bagian 2; §8.12)** |
| Pertanyaan 3.1–3.9 (§14) | Sembilan pertanyaan terbuka, disetujui sesuai usulan | **#114** | §14 (kolom Realisasi) |
| **WI-1** | Pesanan web tanpa jadwal sah pada invoice ≥ `S` ditolak ke Pengecualian; akuntan memutuskan per produk | **#115** | Terimplementasi (v1.1) |
| ~~**WI-2**~~ | ~~Go-live ≥ 2027-01-01; akun Midtrans dibuat sebelum Desember 2026 ditutup (usulan PR #7)~~ | digantikan **#104** | Dokumen/checklist (§8.5, §11; R7-C8: **dikerjakan** — go-live dinyatakan sebagai syarat, bukan tanggal) |
| **WI-3…WI-9, WI-11** | Ketetapan teknis era akrual | **#116** | Terimplementasi (v1.1) |
| (prasyarat go-live) | Bukti webhook server Midtrans (bukan hanya callback browser) di staging, disaksikan Administrator | **#105** | Prasyarat go-live: **butir checklist §11 (R7-C8)** dan langkah uji di `docs/STAGING.md` §7.y; pembuktiannya dikerjakan di sisi website (penanggung jawab: CEO, #106) |
| (organisasi) | Penanggung jawab sisi website = CEO | **#106** | Tercantum di checklist go-live §11 dan panduan Administrator (Bab 20) |
| (organisasi) | Cadangan pencocokan harian dan peninjau kotak Pengecualian = Elva Aditya | **#117** | **Terdokumentasi (R7-C8)**: SOP §8.12, checklist §11, panduan Bab 20 dan 29; dan **terimplementasi di lonceng/ringkasan harian** — penerima ditentukan izin `integration:settlement` (Administrator dan Finance Manager), bukan nama orang di kode |

Merge PR ini tetap mengikuti #98 (review manusia, audit ulang, CI hijau); pengecualian #102 tidak berlaku (#104).

---

## 2. Alur ringkas (fase 1)

```
Peserta daftar & bayar (Midtrans, rekening BCA)
        │
        ▼
Web utama: webhook Midtrans → re-fetch status → PembayaranService::catatDariMidtrans (SUDAH ADA)
        │  commit DB sukses
        ▼
Web utama: tulis baris OUTBOX (event "pembayaran peserta")            ← di web (terimplementasi; terbukti X1)
        │  command terjadwal mengirim (retry dengan backoff)
        ▼
FMS  POST /api/integration/v1/participant-payments                    ← era kas (v1.0) dan era akrual (v1.1): TERIMPLEMENTASI
        │  satu transaksi: upsert pelanggan + produk → [v1.1] tentukan periode program → buat & terbitkan invoice
        │                  → catat pembayaran ke akun penerima kredensial
        │  ditolak aturan pembukuan? → kotak masuk "Pengecualian integrasi" (Finance memperbaiki → Proses ulang)
        ▼  201/200 {invoice, payment, customer, created}
Web utama: GET …/participant-payments/{orderId}/pdf                   ← TERIMPLEMENTASI (sisi FMS)
        ▼
Web utama: kirim email ke peserta (lampiran PDF)                      ← di web (terimplementasi; terbukti X1)
          • DP    → INVOICE (menampilkan "Pembayaran diterima / Sisa Tagihan")
          • Lunas → KWITANSI (watermark LUNAS)
```

Jaminan desain:

- **Pendaftaran & konfirmasi pembayaran peserta tidak pernah menunggu FMS.** FMS mati = invoice tertunda, bukan peserta gagal daftar.
- **Satu pembayaran terverifikasi = paling banyak satu pencatatan di FMS** (idempotensi berlapis: `Idempotency-Key` + kunci alami `externalId` + kunci penasihat database per pesanan).
- **Invoice FMS tidak pernah ditulis ulang** setelah terbit (snapshot immutable — aturan FMS yang sudah ada).
- **Penolakan bisnis tidak menghilangkan uang peserta:** payload lengkap tersimpan di kotak masuk pengecualian sampai Finance memprosesnya ulang atau menandainya selesai.
- **FMS tidak memercayai website begitu saja [v1.2, #113]:** pembayaran kartu berstatus `capture` baru diterima bila `fraudStatus = accept`; selain itu ditolak `FRAUD_NOT_ACCEPTED` dan masuk kotak Pengecualian (§5.1, §6 langkah 2).
- **Masalah periode program tidak pernah ditolak diam-diam [v1.1]:** pada era akrual, kiriman tanpa jadwal yang dapat dipakai ditolak **dengan `reason`** (`PROGRAM_PERIOD_REQUIRED` / `PROGRAM_PERIOD_INVALID`) dan masuk kotak Pengecualian. FMS **tidak pernah memilih tanggal sendiri** untuk mengisi periode (§6 "Periode program"); pada era kas, periode tidak pernah menjadi alasan penolakan.

---

## 3. Prinsip kontrak

1. **Rupiah = bilangan bulat** (tanpa desimal/pemisah ribuan), semua nominal ≥ 0; nominal pembayaran (`amount`) dan total tagihan (`totalBill`) harus > 0.
2. **Waktu = ISO-8601 dengan offset** (`2027-01-10T14:03:22+07:00`). Tanggal invoice dan tanggal pembayaran FMS = tanggal `paidAt` di zona **Asia/Jakarta**.
3. **JSON UTF-8**, `Content-Type: application/json`, badan ≤ 1 MB. Field yang tidak dikenal di badan permintaan diabaikan.
4. **Event, bukan perintah CRUD**: web melaporkan fakta ("pembayaran X sebesar Y sudah terverifikasi"); FMS memutuskan pembukuannya.
5. **Data pribadi minimal**: hanya nama, email, (opsional) telepon & instansi. Tidak ada tanggal lahir/KTP/alamat.
6. **Bahasa pesan error**: Indonesia (konsisten dengan FMS); kode mesin (`reason`) berbahasa Inggris huruf besar, stabil, tidak berubah antar versi.
7. **Versi**: path `/api/integration/v1`. Perubahan yang merusak → `v2`; penambahan field opsional tidak menaikkan versi (web wajib mengabaikan field tak dikenal di respons). Nomor versi **dokumen** ini (v1.2) adalah versi kontrak, bukan versi path: perubahan aditif seperti v1.1 dan v1.2 menaikkan nomor dokumen tetapi path tetap `v1`. **[v1.2]** Satu keharusan baru (`fraudStatus = accept` untuk `capture`, #113) diwajibkan keputusan CEO **sebelum go-live**, saat belum ada pengirim produksi, sehingga tidak menaikkan path; itu satu-satunya keharusan baru v1.2 bagi kiriman v1.1 yang konsisten (§15c butir 43); pengetatan lain (§15c butir 49 dan 51) hanya menolak kiriman yang tidak konsisten.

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
- **[v1.2, R7-C5; temuan audit P7-3] Pesanan terikat ke kredensial yang membuatnya.** Pesanan (invoice, pembayaran, status, PDF) hanya dapat dibaca dan dilanjutkan oleh kredensial yang **pertama kali melaporkannya** — meski kredensial lain berscope `participant-payments:read` atau `:write` penuh:
  - `GET` status / PDF atas pesanan **kredensial lain** → `404 NOT_FOUND` `INVOICE_NOT_FOUND`, **persis sama** (kode, alasan, pesan) dengan pesanan yang memang belum ada — keberadaan pesanan tidak bocor, dan tidak ada data pribadi peserta yang keluar.
  - `POST` dengan `payment.externalId` yang sudah tercatat pada pesanan kredensial lain → `422 EXTERNAL_ID_REUSED` (`differences: ["payment.externalId"]`), **bukan** `200` berisi data pesanan itu; `POST` event untuk `registration.orderId` milik kredensial lain → `422 REGISTRATION_MISMATCH` (`differences: ["registration.orderId"]`). Keduanya alasan yang sudah ada di katalog (§7) dan masuk kotak Pengecualian atas nama kredensial pengirim, sehingga Finance melihat percobaan itu; tidak ada alasan baru.
  - **Cara pengikatan (tanpa kolom baru):** pembuat invoice (`invoices.createdById`) = pengguna sistem kredensial (`api_clients.systemUserId`). Itu andal: tiap kredensial punya **satu** pengguna sistem yang unik dan tidak pernah diganti; `createdById` invoice terbit dibekukan trigger basis data; pengguna sistem yang punya invoice tidak dapat dihapus. **Rotasi rahasia, ganti nama, dan ubah scope tidak memutus pengikatan** (kredensial yang sama); **mencabut kredensial lalu membuat kredensial BARU memutusnya** — kredensial baru tidak mewarisi pesanan lama (404 / `REGISTRATION_MISMATCH`). Maka untuk mengganti rahasia pakai **Rotasi** (dengan masa tenggang), bukan membuat kredensial baru, setelah ada pesanan yang masih bisa menerima pembayaran lanjutan; pesanan yang tertinggal pada kredensial yang sudah dicabut ditangani Finance manual di FMS.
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
      "scheduleStart": "2027-02-15",                       // opsional; [v1.1] tanggal kalender WIB (YYYY-MM-DD), keduanya atau tidak sama sekali; wajib untuk program berjadwal pada era akrual
      "scheduleEnd": "2027-02-19"                          // opsional; [v1.1] selesai ≥ mulai, inklusif ≤ 366 hari; program belajar mandiri: JANGAN kirim kedua field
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
      "transactionStatus": "settlement",                   // "settlement" | "capture"
      "fraudStatus": "accept"                              // [v1.2] fraud_status Midtrans: "accept" | "challenge" | "deny". WAJIB "accept" bila transactionStatus = "capture"; opsional (informasi) untuk "settlement"
    }
  }
}
```

Aturan field (pelanggaran → `422 VALIDATION` dengan `fieldErrors` berpath titik, mis. `registration.participant.email`, tanpa `reason`, tidak masuk kotak pengecualian):

| Field | Aturan |
|-------|--------|
| `registration.orderId` | UUID (huruf besar dinormalkan ke kecil). Kunci pesanan: satu pesanan = satu invoice |
| `registration.registeredAt` | opsional (informasi); ISO-8601 dengan offset |
| `participant.name` | 2–150 karakter; spasi/baris baru berurutan dilipat menjadi satu spasi; disimpan maksimal 160 karakter |
| `participant.email` | valid, ≤ 200 karakter, dinormalisasi huruf kecil |
| `participant.phone` | opsional, ≤ 200 karakter (lebih panjang = `422` per field). Dipakai hanya bila lolos pola telepon FMS (5–30 karakter dari angka, `+ ( ) - . /` dan spasi); selain itu **dibuang diam-diam** (pesanan berbayar tidak digagalkan) |
| `participant.institution` | opsional, ≤ 300 karakter; disimpan sebagai catatan internal pelanggan ("Instansi: …") |
| `program.id` | bilangan bulat positif; membentuk kode produk `WEB-<id>` |
| `program.title` | 1–1000 karakter (nama produk dipotong 160) |
| `program.scheduleId` | opsional; bilangan bulat positif (informasi; ikut dibandingkan pada event berikutnya, §6 langkah 10) |
| `program.scheduleStart` / `scheduleEnd` | opsional, `YYYY-MM-DD` valid (format salah → `422` per field, tanpa `reason`). **[v1.1] Aturan isi:** tanggal kalender **WIB**; **keduanya atau tidak sama sekali** (satu sisi = tidak lengkap); `selesai ≥ mulai`; panjang **inklusif ≤ 366 hari** (rentang lebih panjang dianggap *tidak ada jadwal*, tidak dipotong); **wajib dikirim untuk program berjadwal pada era akrual**; program belajar mandiri dikirim **tanpa** jadwal. Pelanggaran aturan isi bukan galat skema: dijawab menurut tabel keputusan "Periode program" di §6 (bisa `PROGRAM_PERIOD_REQUIRED` / `PROGRAM_PERIOD_INVALID`, ber-`reason`, masuk Pengecualian) |
| `pricing.programPrice`, `discountAmount` | bilangan bulat ≥ 0 |
| `pricing.promoCode` | opsional (informasi), ≤ 100 karakter; kosong = tidak ada |
| `pricing.totalBill` | bilangan bulat > 0 |
| `payment.externalId` | 1–200 karakter, tanpa spasi; **kunci alami** pembayaran (unik) |
| `payment.kind` | `dp` · `penuh` · `pelunasan` |
| `payment.amount` | bilangan bulat > 0 |
| `payment.serviceFee`, `grossAmount` | ≥ 0; wajib `grossAmount == amount + serviceFee` |
| `payment.method` | `payment_type` Midtrans: 1–40 karakter dari `A-Z a-z 0-9 _ . -` |
| `payment.paidAt` | ISO-8601 **dengan offset** |
| `payment.source` | harus `midtrans` |
| `midtrans.orderId`, `transactionId` | 1–100 karakter; `transactionStatus` ∈ `settlement` · `capture` |
| `midtrans.fraudStatus` **[v1.2]** | opsional (boleh tidak ada atau `null`); bila ada ∈ `accept` · `challenge` · `deny` (huruf kecil, nilai lain = galat bentuk `422` per field, tanpa `reason`). **Wajib `accept` bila `transactionStatus = capture`** — pelanggarannya bukan galat bentuk melainkan penolakan bisnis `FRAUD_NOT_ACCEPTED` (di bawah) |

**Jadwal program (`scheduleStart` / `scheduleEnd`) [v1.1].** Web menurunkan kedua tanggal dari `start_time` / `end_time` (datetime) ke **tanggal kalender di zona Asia/Jakarta** — bukan memotong string UTC; salah zona = salah satu hari pengakuan pendapatan. FMS menilai jadwal dengan istilah berikut (dipakai tabel keputusan di §6):

| Keadaan jadwal pada kiriman | Dianggap |
|---|---|
| kedua tanggal kosong | tidak ada jadwal |
| hanya satu tanggal terisi (mis. `end_time` web kosong = tanpa batas akhir) | **tidak lengkap** = tidak ada jadwal yang dapat dipakai (bukan "satu hari") |
| `scheduleEnd` sebelum `scheduleStart` | **tidak sah** (terbalik) |
| panjang inklusif lebih dari 366 hari (mis. jadwal belajar mandiri LMS yang berentang sekitar 10 tahun) | tidak ada jadwal yang dapat dipakai; **tidak dipotong** menjadi 366 hari |
| lengkap, `selesai ≥ mulai`, panjang inklusif ≤ 366 hari | **jadwal sah (dapat dipakai)** |

Alasan FMS tidak memperbaiki atau memilih tanggal sendiri: pendapatan pelatihan diakui **saat program dilaksanakan** (keputusan #70). Tanpa jadwal yang dapat dipakai, satu-satunya pengakuan yang sah adalah "diakui saat terbit" — itu **keputusan akuntansi per produk**, bukan keputusan kode (WI-1, §6 "Periode program"). Jadwal **tidak dicetak** pada PDF invoice; ia hanya tampil sebagai teks pada deskripsi baris (§6 "Invoice"), dan perubahan jadwal oleh web setelah invoice terbit tidak otomatis (WI-8, §16).

Label metode di FMS (`payments.method`, `invoices.paymentMethod`): `bank_transfer`/`echannel` → "Midtrans – Transfer Bank", `qris` → "Midtrans – QRIS", `gopay` → "Midtrans – GoPay", `shopeepay`, `credit_card` ("Kartu Kredit"), `cstore` ("Gerai Retail"), `akulaku`, `dana`, `kredivo`; jenis yang belum dikenal tetap diterima apa adanya (`Midtrans – <payment_type>`, maksimal 40 karakter).

**Status kartu dan fraud [v1.2, keputusan CEO #113].** FMS tidak memercayai website begitu saja: sebuah pembayaran kartu baru dianggap **diterima** bila Midtrans menyatakannya selesai (`settlement`) **atau** `capture` yang lolos pemeriksaan fraud (`fraud_status = accept`). Web mengisi `fraudStatus` dari field `fraud_status` pada notifikasi/status transaksi Midtrans, apa adanya.

| `transactionStatus` | `fraudStatus` | Hasil di FMS |
|---|---|---|
| `settlement` | tidak ada / `null` / `accept` / `challenge` / `deny` | Diterima seperti v1.1; nilai `fraudStatus` bila dikirim hanya disimpan (`payments.externalMeta`), tidak mengubah hasil |
| `capture` | `accept` | Diterima |
| `capture` | `challenge` atau `deny` | **`422 FRAUD_NOT_ACCEPTED`** (masuk Pengecualian) |
| `capture` | tidak ada / `null` | **`422 FRAUD_NOT_ACCEPTED`** (masuk Pengecualian) — FMS tidak menganggap "tanpa kabar" sebagai `accept` |
| apa pun | nilai selain `accept`/`challenge`/`deny` | `422 VALIDATION` per field `payment.midtrans.fraudStatus`, tanpa `reason` (bug klien; tidak masuk Pengecualian) |

Pemeriksaan ini dilakukan **di awal pemrosesan** (§6 langkah 2), sebelum apa pun dibuat: pelanggan, produk, invoice, nomor, dan pembayaran tidak tersimpan. Perbaikannya **bukan** di FMS: tombol **Proses ulang** atas kiriman yang sama akan ditolak lagi. Jalan yang benar: web **tidak mengirim** `capture` yang belum `accept` (tunggu keputusan Midtrans); setelah Midtrans menyetujui, web mengirim **ulang** dengan status terbaru (`capture` + `accept`, atau `settlement`) memakai **`externalId` yang sama dan `Idempotency-Key` baru** (`wp:<externalId>:r<n>`) — kiriman itu berhasil dan baris Pengecualiannya menutup sendiri. Bila Midtrans menolak (`deny`) atau transaksi batal, Finance memakai **Tandai selesai** beserta alasannya.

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
      "dueDate": "2027-01-14",                 // [v1.2] = tanggal invoice + termin (bawaan Pengaturan perusahaan 4 hari kalender, atau termin kredensial); sebelumnya = tanggal invoice (termin 0)
      "total": 3250000,
      "paid": 1000000,
      "balance": 2250000,                        // total − dibayar bersih menurut ledger pembayaran; TIDAK memperhitungkan nota kredit
      "credited": 0,                             // [v1.1] Σ nota kredit terbit atas invoice ini
      "payable": 2250000,                        // [v1.1] yang masih dapat dibayar = max(balance − credited, 0)
      "settledByCreditNote": false               // [v1.1] true bila ada nota kredit dan sisa tagihan habis olehnya
    },
    "payment": { "id": "…uuid…", "externalId": "midtrans:9b1f…", "amount": 1000000, "paidAt": "2027-01-10T14:03:22+07:00" },
    "customer": { "id": "…uuid…", "name": "Budi Santoso", "email": "budi@example.com" },
    "created": { "invoice": true, "payment": true, "customer": true, "product": true }
  }
}
```

Catatan: `paid`/`balance` di respons POST adalah keadaan sesaat setelah pencatatan; pakai `GET` untuk keadaan terkini. `invoice.status` dapat `CANCELLED` pada `GET` bila Finance membatalkan invoice (saldo 0).

**Bidang aditif nota kredit [v1.1]** — `credited`, `payable`, dan `settledByCreditNote` ada pada objek `invoice` di `POST` dan `GET` (kontrak ini memakai istilah "nota kredit" seperti modul Nota Kredit FMS). Web v1.0 yang mengabaikan field tak dikenal tidak terpengaruh. Semantik:

| Field | Arti |
|---|---|
| `balance` | **tetap**: total − dibayar bersih (pembayaran aktif; refund dan pembalikan sudah dihitung). **Tidak** memperhitungkan nota kredit |
| `credited` | jumlah seluruh nota kredit berstatus terbit atas invoice ini (Rupiah bulat ≥ 0; 0 bila tidak ada) |
| `payable` | yang masih dapat dibayar/ditagih = `max(balance − credited, 0)`; 0 bila invoice tidak berstatus `ISSUED` |
| `settledByCreditNote` | `true` bila invoice `ISSUED`, `credited > 0`, dan `balance − credited ≤ 0` (sisa tagihan habis oleh nota kredit: "selesai (nota kredit)") |

`paymentStatus` dan `documentType` **tetap diturunkan dari ledger pembayaran saja** (nota kredit tidak mengubahnya), sehingga kontrak v1.0 tidak berubah. Konsekuensinya, setelah refund penuh disusul nota kredit, invoice tampil `UNPAID` dengan `balance` penuh padahal tidak ada lagi yang harus dibayar — karena itu **web wajib memakai `payable` dan `settledByCreditNote`**, bukan `balance` atau `paymentStatus`, untuk menampilkan sisa tagihan dan status "selesai". Tidak ada kolom basis data baru: nilainya dihitung dari satu agregat tambahan atas nota kredit terbit. **PDF invoice tidak berubah** — tidak menampilkan nota kredit dan tetap memakai "Sisa Tagihan" menurut ledger pembayaran (WI-7, §16).

**Contoh respons error** (`422`, jenis dan nominal tidak cocok):

```json
{ "error": { "code": "VALIDATION", "message": "Jenis 'penuh' harus sama dengan total tagihan Rp 3.250.000.", "fieldErrors": { "payment.kind": "Tidak sesuai nominal" }, "reason": "KIND_MISMATCH" } }
```

**Contoh respons error [v1.1]** (`422`, era akrual, program berjadwal tetapi jadwal tidak dikirim; teks `message` hanyalah contoh — yang stabil adalah `code`, `reason`, dan path `fieldErrors`):

```json
{ "error": { "code": "VALIDATION", "message": "Invoice bertanggal 2027-01-10 wajib berperiode pelaksanaan program, tetapi jadwal yang dikirim tidak lengkap atau tidak dapat dipakai.", "fieldErrors": { "registration.program.scheduleStart": "Jadwal pelaksanaan program wajib dan harus lengkap" }, "reason": "PROGRAM_PERIOD_REQUIRED" } }
```

`PROGRAM_PERIOD_INVALID` memakai bentuk yang sama dengan `fieldErrors` pada `registration.program.scheduleEnd` ("Tanggal selesai sebelum tanggal mulai").

**Contoh respons error [v1.2]** (`422`, kartu `capture` yang fraud status-nya belum `accept`; `message` hanyalah contoh):

```json
{ "error": { "code": "VALIDATION", "message": "Status transaksi capture dengan fraudStatus challenge: pembayaran kartu baru dianggap diterima bila fraudStatus = accept (atau statusnya settlement). Pembayaran ini tidak dicatat.", "fieldErrors": { "payment.midtrans.fraudStatus": "Harus accept untuk status capture" }, "reason": "FRAUD_NOT_ACCEPTED" } }
```

### 5.2 `GET /participant-payments/{orderId}` — status ringkas

Scope `participant-payments:read`. `orderId` harus UUID (`422` bila bukan). `404 NOT_FOUND` (`reason: INVOICE_NOT_FOUND`) bila belum ada invoice untuk `orderId` **atau pesanan itu dibuat kredensial lain** (**[v1.2, R7-C5]** kedua keadaan dijawab sama persis; §4). Tidak menulis audit.

```jsonc
{
  "data": {
    "invoice": { /* objek yang sama seperti §5.1: id, number, status, documentType, paymentStatus, issuedAt, dueDate, total, paid, balance, [v1.1] credited, payable, settledByCreditNote */ },
    "payments": [
      { "id": "…uuid…", "externalId": "midtrans:9b1f…", "amount": 1000000, "paymentDate": "2027-01-10", "paidAt": "2027-01-10T14:03:22+07:00", "reversed": false, "refunded": 0 }
    ],
    "lastChangedAt": "2026-12-19T16:31:05.064Z"
  }
}
```

`payments[]` memuat baris pembayaran (bukan baris pembalikan/refund), termasuk pembayaran yang dicatat manual oleh Finance di FMS — untuk itu `externalId` dan `paidAt` bernilai `null`. `reversed: true` bila Finance membalikkan pembayaran itu; **[v1.1]** `refunded` = jumlah uang yang sudah dikembalikan (refund) atas baris pembayaran itu (Rupiah bulat ≥ 0; 0 bila tidak ada; refund otomatis dari web = fase 2, tetapi refund yang dicatat Finance di FMS tampak di sini); `paid`/`balance`/`paymentStatus` pada `invoice` selalu mengikuti buku terkini (bisa kembali `UNPAID`/`PARTIAL`), dan sisa yang masih dapat dibayar ada di `payable` (§5.1). Dipakai web untuk rekonsiliasi dan menampilkan status "invoice tertunda/terbit" di panel admin — dan, setelah Finance menekan **Proses ulang**, untuk mengetahui bahwa pesanan sudah berhasil dicatat (§9).

### 5.3 `GET /participant-payments/{orderId}/pdf` — ambil PDF terkini

Scope `participant-payments:read`. **Format: JSON dengan PDF base64** (lapisan mesin hanya menjawab JSON). **[v1.2, R7-C5]** Hanya untuk kredensial pembuat pesanan; pesanan kredensial lain atau yang belum ada → `404 INVOICE_NOT_FOUND` yang sama (§4).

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

**Urutan pemeriksaan** (gagal di langkah mana pun → tidak ada yang tersimpan — pelanggan, produk, invoice, nomor, pembayaran, dan audit layanan ikut batal; yang tersisa hanya audit penolakan mesin dan, untuk alasan tertentu, catatan pengecualian §8.4, keduanya ditulis **setelah** rollback). **[v1.1] Satu pengecualian disengaja:** pada penolakan karena periode program (`PROGRAM_PERIOD_REQUIRED` / `PROGRAM_PERIOD_INVALID`), produk `WEB-<id>` **tetap tersimpan** — dibuat di luar transaksi yang di-rollback (sesudah rollback, dengan audit `product.create` atas nama pengguna sistem) — supaya Administrator/Finance Manager dapat menandainya "diakui saat terbit" (lihat "Periode program" di bawah). Tidak ada yang lain yang tersisa:

0. **Lapisan mesin:** tanda tangan, jam, nonce, IP, scope, batas laju, `Idempotency-Key`.
1. **Skema:** bentuk, bilangan bulat, `grossAmount == amount + serviceFee`, `totalBill > 0`, `amount > 0` → `422` + `fieldErrors` (tanpa `reason`).
2. **Pemeriksaan tanpa database:** **[v1.2]** `transactionStatus = capture` dengan `fraudStatus` selain `accept` (atau tidak dikirim) → `422 FRAUD_NOT_ACCEPTED` — didahulukan atas pemeriksaan lain di langkah ini karena pembayaran yang belum pasti diterima tidak boleh dikoreksi atau dicatat manual sebelum statusnya jelas; lalu `totalBill ≠ programPrice − discountAmount` → `422 PRICE_MISMATCH`; `kind = pelunasan` → `422 KIND_NOT_SUPPORTED`.
3. **Serialisasi & dedupe kunci alami:** mengambil kunci penasihat per pesanan (`wp-order:<orderId>`) sehingga dua event satu pesanan (DP + pelunasan) atau dua pengiriman ganda diproses berurutan. Bila `externalId` sudah tercatat: isi sama (pesanan, nominal, `paidAt`, id transaksi) → **`200`** dengan data yang tersimpan (dan menutup pengecualian `OPEN` untuk `externalId` itu); isi beda → `422 EXTERNAL_ID_REUSED`. **[v1.2, R7-C5]** `externalId` yang tercatat pada pesanan **kredensial lain** juga `422 EXTERNAL_ID_REUSED` (tanpa data pesanan; pemeriksaan pemilik mendahului pembandingan isi). Pemeriksaan ini sengaja **di depan** langkah 4–9 agar kiriman ulang pembayaran yang sudah tercatat tetap `200` walau buku sudah ditutup atau akun dinonaktifkan sesudahnya. **[v1.2]** Karena pemeriksaan fraud (langkah 2) menilai isi kiriman itu sendiri, ia mendahului dedupe: kiriman ulang berisi `capture` + `accept` yang sama tetap `200`, sedangkan kiriman yang isinya bertentangan (mis. `challenge`) untuk `externalId` yang sudah tercatat ditolak `FRAUD_NOT_ACCEPTED` tanpa mengubah pembayaran yang sudah tercatat.
4. Kredensial punya **akun penerima** aktif **dan** **tanggal go-live** → bila tidak: `409 ACCOUNT_NOT_CONFIGURED`. **[v1.2, #108]** Akun penerima juga **harus akun penampung payment gateway** (bertanda di `integration_clearing_accounts`); rekening bank atau kas biasa → `409 ACCOUNT_NOT_CONFIGURED` dengan pesan "… bukan akun penampung payment gateway …" (alasan yang sama, tanpa kode baru, sehingga web yang sudah ada tidak perlu diubah). Kredensial yang dibuat sebelum aturan ini dan beralamat rekening biasa ditolak di langkah ini sampai Administrator menetapkan akunnya sebagai akun penampung atau memilih akun penampung; sesudahnya Finance menekan **Proses ulang** (kiriman ulang pembayaran yang sudah tercatat tetap `200`, langkah 3).
5. Tanggal `paidAt` (WIB) ≥ tanggal go-live (00:00 WIB) → bila tidak: `422 BEFORE_GO_LIVE`.
6. `paidAt` tidak lebih dari 5 menit di depan jam server FMS → bila tidak: `422 PAID_AT_IN_FUTURE`. Selisih jam ≤ 5 menit yang melewati tengah malam dijepit ke hari ini (pembukuan tidak pernah bertanggal masa depan).
7. Penomoran invoice sudah dikonfirmasi Administrator → bila tidak: `409 NUMBERING_NOT_CONFIRMED`.
8. Tanggal pembayaran tidak berada di periode **buku tertutup** → bila tidak: `409 BOOKS_CLOSED`. (Penutupan buku yang terjadi di sela transaksi ditangkap trigger database dan diterjemahkan ke `BOOKS_CLOSED` yang sama, bukan 500.) **[v1.1]** Pemeriksaan ini sudah mencakup buku akrual: foto penutupan akrual hanya dapat dibuat untuk bulan yang buku kasnya sudah ditutup, sehingga kunci akrual selalu bagian dari kunci kas — maka **tidak ada** alasan terpisah `ACCRUAL_PERIOD_CLOSED`; pesan trigger akrual yang kalah balapan diterjemahkan ke `BOOKS_CLOSED` (paragraf penerjemahan di bawah).
9. Tanggal pembayaran **sesudah** tanggal saldo awal akun penerima → bila tidak: `409 ACCOUNT_OPENING_DATE`.
10. **Invoice pesanan ini sudah ada?**
    - **Ya:** **[v1.2, R7-C5]** pesanan harus milik kredensial pengirim — bila dibuat kredensial lain → `422 REGISTRATION_MISMATCH` (`differences: ["registration.orderId"]`), tanpa data pesanan (§4). Lalu data pendaftaran harus sama dengan yang tersimpan (total tagihan, harga program, diskon, program, email, **[v1.2, R7-C7(c)] dan jadwal program: `scheduleId`, `scheduleStart`, `scheduleEnd`**) → bila tidak: `422 REGISTRATION_MISMATCH` (+`differences`, mis. `program.scheduleStart`). Invoice berstatus dibatalkan → `409 INVOICE_CANCELLED`. **[v1.1]** Invoice yang sudah punya nota kredit terbit dan **sisa yang masih dapat dibayar sudah habis** (`payable ≤ 0` sementara `balance > 0`, §5.1) → `409 SETTLED_BY_CREDIT_NOTE` (invoice yang lunas oleh pembayaran tetap `OVERPAYMENT`, seperti v1.0). Lalu nominal vs sisa tagihan (langkah 11). Jadwal pada kiriman event berikutnya **tidak dievaluasi sebagai periode** (langkah 12 hanya untuk invoice yang akan dibuat; tidak pernah `PROGRAM_PERIOD_*`) dan tidak mengubah invoice; **[v1.2, R7-C7(c)] bila jadwal itu berbeda dari yang dilaporkan pada pembayaran pertama pesanan, kiriman ditolak `REGISTRATION_MISMATCH`** — dulu (v1.1) jadwal yang berbeda diabaikan diam-diam sehingga web mengira jadwal barunya terpakai. Pembanding = cuplikan jadwal seperti dikirim web yang disimpan pada pembayaran pertama (`payments.externalMeta.schedule`, JSON yang sudah ada); pesanan yang pembayarannya dicatat sebelum R7-C7(c) tidak punya cuplikan, sehingga jadwalnya tidak dibandingkan. Bagian yang berbeda hanya nama/judul/telepon/instansi/kode promo tetap **ditoleransi** (tidak dibandingkan). Bila `externalId` yang SAMA dikirim ulang (dedupe, langkah 3) dengan isi pembayaran identik tetapi isi pendaftaran/jadwal berbeda → juga `REGISTRATION_MISMATCH` (bukan `200`); isi identik penuh tetap `200` tanpa duplikat.
    - **Belum:** **[v1.2, #110] profil pajak diperiksa lebih dulu**: bila `company_settings.isPkp = true` → `422 TAX_PROFILE_MISMATCH` (pra-cek murni — hanya membaca pengaturan perusahaan; tidak ada pelanggan, produk `WEB-<id>`, invoice, nomor, atau pembayaran yang dibuat, dan produk **tidak** ditahan seperti pada penolakan periode). Pemeriksaan ini hanya untuk **event pertama** pesanan, yaitu yang akan menerbitkan invoice **tanpa PPN**: ia diletakkan sebelum jenis & nominal supaya masalah yang berlaku untuk semua pesanan web (FMS berstatus PKP) terlihat Finance lebih dulu daripada masalah satu kiriman, dan sesudah pemeriksaan konfigurasi dan pembukuan (langkah 4–9). Event berikutnya pada invoice yang sudah ada **tidak** diperiksa (tidak ada invoice baru; uang yang sudah diterima tetap harus tercatat), kiriman ulang pembayaran yang sudah tercatat tetap `200` (langkah 3), dan invoice manual tidak terpengaruh. Lalu jenis & nominal diperiksa terhadap `totalBill` (langkah 11) **sebelum** ada yang dibuat; **[v1.1]** disusul **periode program** (langkah 12), juga sebelum ada yang dibuat dan sebelum nomor dialokasikan; lalu pelanggan, produk, invoice dibuat dan diterbitkan. Nomor invoice berikutnya (menurut pengaturan penomoran, pada cakupan tanggal invoice) harus belum dipakai invoice lain → bila sudah: `409 INVOICE_NUMBER_COLLISION` (mis. penghitung mulai lagi dari 1 pada pergantian tahun/bulan dengan format tanpa token tahun/bulan, atau nomor berikutnya diatur mundur). Total hasil hitung FMS harus `== totalBill` (hitungan baris yang ditolak, mis. diskon melebihi harga, diperlakukan sama) → bila tidak: `422 PRICE_MISMATCH`, dan semuanya di-rollback.
11. **Jenis & nominal:** `amount` melebihi sisa tagihan → `422 OVERPAYMENT`. `kind = penuh` ⇒ belum ada pembayaran aktif **dan** `amount == total`; `kind = dp` ⇒ `amount < sisa`; selain itu `422 KIND_MISMATCH`. **[v1.1]** Untuk invoice yang sudah ada, "sisa" di sini adalah sisa **setelah nota kredit** (`payable`, §5.1): `amount` melebihi `payable` → `OVERPAYMENT`, dan `kind = dp` ⇒ `amount < payable`. Pembulatan, perbandingan, dan galat nominalnya sama dengan pencatatan pembayaran manual oleh Finance di FMS (yang sudah kredit-sadar sejak keputusan #78).
12. **[v1.1] Periode program** — hanya untuk invoice yang akan dibuat (event pertama per `orderId`). Pra-cek **murni** (dihitung dari badan permintaan, `accrualStartDate`, tanggal invoice, dan bendera pengakuan produk `WEB-<id>`; tanpa efek samping) yang ditempatkan **setelah jenis/nominal dan sebelum pemeriksaan nomor invoice berikutnya**. Hasilnya: periode yang dipetakan ke baris invoice, tanpa periode, atau penolakan `422 PROGRAM_PERIOD_REQUIRED` / `422 PROGRAM_PERIOD_INVALID`. Tabel keputusan lengkap ada di "Periode program" di bawah. **Era kas tidak berubah dan tidak pernah ditolak karena periode.**
13. Pembayaran dicatat; invoice, pelanggan, produk, dan audit ditulis; pengecualian `OPEN` untuk `externalId` ini (bila ada) ditutup `RESOLVED`.

Kondisi tak terduga di database yang mungkin kalah balapan dengan pra-cek diterjemahkan, bukan dilempar sebagai 500 (yang akan diulang web tanpa akhir): pelanggaran kunci unik pada kunci alami dibaca ulang di luar transaksi → isi sama `200`, isi beda `EXTERNAL_ID_REUSED`, tidak ditemukan `409 CONCURRENT_DUPLICATE` (sementara, §7). Pelanggaran kunci unik pada **nomor invoice** (nomor berikutnya baru bentrok di sela proses, lolos dari pemeriksaan di langkah 10) diterjemahkan ke `409 INVOICE_NUMBER_COLLISION` yang sama dengan pemeriksaan di muka — bukan `CONCURRENT_DUPLICATE`, karena mengirim ulang tidak akan menolong sampai Administrator memperbaiki penomoran. Pelanggaran kunci unik lain di luar dugaan tidak disamarkan: tetap galat tak terduga `5xx`.

**Penerjemahan galat trigger akrual [v1.1].** Pagar basis data era akrual dapat menolak sebuah transaksi yang lolos pra-cek (kalah balapan dengan penutupan buku, pembuatan nota kredit, atau perubahan bendera produk). Galat itu **tidak boleh** menjadi `500` (web akan mengulangnya tanpa akhir, dan kuncinya dibebaskan, §4), maka diterjemahkan:

| Pesan trigger (galat basis data) | Dijawab |
|---|---|
| "Buku sudah ditutup sampai …" (buku kas; sudah ada di v1.0) | `409 BOOKS_CLOSED` |
| **[v1.1]** "Buku akrual sudah ditutup sampai …" (penutupan periode akrual) | `409 BOOKS_CLOSED` |
| **[v1.1]** "Saldo awal akrual sudah dikunci …" (saldo awal akrual terkunci) | `409 BOOKS_CLOSED` |
| **[v1.1]** "Nota kredit: pembayaran melebihi sisa tagihan setelah nota kredit" | `409 SETTLED_BY_CREDIT_NOTE` |
| **[v1.1]** "Periode pelaksanaan program wajib diisi untuk invoice bertanggal mulai …" (pertahanan terakhir; pra-cek langkah 12 seharusnya sudah menangkapnya, mis. bila bendera produk berubah di sela proses) | `422 PROGRAM_PERIOD_REQUIRED` |
| **[R7-B2]** Pagar rencana pengakuan pendapatan dari PR #6 yang dapat tersentuh penerbitan invoice (rencana seq 1): "Rencana pengakuan pertama harus berlaku sejak tanggal invoice (…)" (C-04), "Urutan rencana pengakuan harus …, bukan …", "Rencana pengakuan pendapatan hanya untuk invoice terbit (status …)", "Rencana pengakuan pendapatan (seq 1) tidak dibuat/tidak sama dengan periode baris …" (pertahanan terakhir; hanya mungkin bila periode tersimpan tidak konsisten dengan rencananya) | `422 PROGRAM_PERIOD_REQUIRED` (alasan katalog terdekat; katalog tidak bertambah — 18 alasan pada v1.2; pesan trigger dibawa utuh, tercatat di kotak Pengecualian) |

Galat isian periode **tidak pernah** diberi label `PRICE_MISMATCH` (label itu hanya untuk ketidakcocokan harga). Pesan trigger akrual dikenali dari teksnya yang sama dengan pola yang sudah dipakai untuk "Buku sudah ditutup sampai …". **[R7-B2]** Pagar basis data yang tabelnya tidak ditulis jalur POST (bagan akun B-16, tagihan pemasok K-14, nota kredit manual C-03/C-04, perubahan jadwal rencana seq > 1) sengaja **tidak** diterjemahkan: tidak ada alasan katalog yang jujur untuknya dan tes `participant-payments-trigger-translation` menegaskan jalur POST tidak menulis tabel itu; bila suatu hari muncul, tetap galat tak terduga `5xx`.

**Periode program [v1.1].** Dihitung sekali, pada event pertama per `orderId` (langkah 12). Masukannya: (1) `registration.program.scheduleStart/scheduleEnd`; (2) **tanggal invoice** = tanggal `paidAt` (WIB) event itu (sama dengan tanggal yang dipakai untuk invoice, lihat "Invoice" di bawah); (3) `S` = `company_settings.accrualStartDate` (buku akrual berlaku sejak tanggal itu; kosong = belum aktif; produksi 2027-01-01, keputusan #68); (4) bendera pengakuan produk `WEB-<id>`: `PROGRAM` (bawaan) atau `AT_ISSUE` ("diakui saat terbit"), yang hanya dapat diubah Administrator/Finance Manager. Istilah jadwal (**lengkap**, **sah**, **dapat dipakai**) didefinisikan di §5.1: *dapat dipakai* = kedua tanggal ada, `selesai ≥ mulai`, dan panjang inklusif ≤ 366 hari.

| # | Keadaan | Hasil |
|---|---|---|
| 1 | `S` kosong (buku akrual belum aktif) | **Tanpa periode**; perilaku v1.0 persis. Tidak pernah ditolak karena periode |
| 2 | Tanggal invoice < `S` (era kas) | Jadwal dipetakan ke baris invoice **hanya bila** dapat dipakai **dan** `scheduleEnd ≥ S` (program menyentuh era akrual, sehingga ikut inventarisasi saldo awal akrual). Selain itu **tanpa periode**. **Tidak pernah menolak karena periode** |
| 3a | Tanggal invoice ≥ `S`; jadwal dapat dipakai | **Dipetakan** ke baris (`PROGRAM`). `scheduleStart` boleh lebih awal dari tanggal invoice (hari yang sudah lewat diakui sekaligus saat terbit). Jadwal yang dapat dipakai **selalu menang**, juga bila produk bertanda `AT_ISSUE` |
| 3b | Tanggal invoice ≥ `S`; **tidak ada** jadwal yang dapat dipakai; produk `WEB-<id>` bertanda `AT_ISSUE` | **Tanpa periode** — pendapatan diakui penuh saat terbit |
| 3c | Tanggal invoice ≥ `S`; tidak ada jadwal yang dapat dipakai; produk bukan `AT_ISSUE`; kedua tanggal ada tetapi `selesai < mulai` | **`422 PROGRAM_PERIOD_INVALID`** |
| 3d | Tanggal invoice ≥ `S`; tidak ada jadwal yang dapat dipakai; produk bukan `AT_ISSUE`; jadwal kosong, satu sisi, atau lebih dari 366 hari inklusif | **`422 PROGRAM_PERIOD_REQUIRED`** |

"Tidak ada jadwal yang dapat dipakai" = kosong, satu sisi, terbalik, atau lebih dari 366 hari; baris 3b diperiksa lebih dulu daripada 3c/3d. Dampaknya pada invoice: baris yang dipetakan memuat `programStart`/`programEnd` dan pengakuan `PROGRAM`, dan saat terbit FMS membuat **rencana pengakuan awal** untuk baris itu; baris tanpa periode pada era akrual (3b) diakui penuh saat terbit; pada era kas tanpa periode tidak ada rencana pengakuan — kecuali bila produk `WEB-<id>` bertanda `AT_ISSUE`: baris itu `AT_ISSUE` dan rencana `AT_ISSUE` seq 1 tetap dibuat, apa pun `S` (trigger penerbitan mensyaratkannya untuk setiap baris `AT_ISSUE`), tanpa efek pada buku kas. Pada produksi (`S` = 2027-01-01) baris 2 praktis hanya terjadi selama Desember 2026 belum ditutup: sesudahnya pembayaran bertanggal < `S` sudah ditolak `BOOKS_CLOSED` lebih dulu (langkah 8).

**Kebijakan WI-1 (keputusan CEO #115): FMS tidak pernah memilih tanggal sendiri.** Memakai tanggal bayar sebagai periode, atau menganggap semua pesanan tanpa jadwal "diakui saat terbit", berarti mengarang pengakuan pendapatan dan menggeser laba antar bulan (keputusan #70 mengakui pendapatan saat program dilaksanakan). Karena itu pesanan tanpa jadwal yang dapat dipakai pada era akrual **ditolak ke kotak Pengecualian** (`PROGRAM_PERIOD_REQUIRED`, dapat diperbaiki di FMS) dan **akuntan memutuskan per produk**:
1. Bila pendapatan produk itu memang diakui saat terbit (mis. program belajar mandiri), Administrator/Finance Manager membuka **Produk → `WEB-<id>`** dan mengubah **Pengakuan pendapatan (buku akrual)** menjadi "Bukan program — diakui saat invoice terbit" (izin `revenue:reschedule`), lalu menekan **Proses ulang** di kotak Pengecualian; bendera dibaca ulang saat Proses ulang dan kiriman berhasil. Produk `WEB-<id>` sudah ada karena **tetap tersimpan walau permintaan ditolak** (lihat catatan di atas). Pembaruan produk oleh web hanya menyentuh nama, harga bawaan, dan status aktif — **tidak pernah menimpa** bendera pengakuan.
2. Bila program sebenarnya berjadwal, web memperbaiki datanya dan **mengirim ulang dengan kunci idempotensi baru** (`wp:<externalId>:r<n>`) beserta jadwal yang lengkap.
3. Tidak ada layar "Proses ulang dengan Finance mengisi periode" (WI-5): jalannya hanya dua di atas.

Audit mesin pemrosesan memuat sumber periode yang dipakai (`programPeriod`: `web` bila jadwal dipetakan, `AT_ISSUE`, atau `none`).

**Pelanggan** — cari `(web-utama, email huruf kecil)` di bawah kunci penasihat `web-customer:<email>`:
- ada → pakai; nama **tidak** ditimpa (nama di invoice lama tidak berubah) — perbedaan nama dicatat di audit mesin (`customerNameDiffers`). Pelanggan yang diarsipkan **diaktifkan kembali otomatis** (+audit `customer.unarchive`) agar pesanan berbayar tidak gagal.
- tidak ada → buat (nama, email, telepon bila sah, instansi → catatan internal, kota kosong). Keunikan nama+kota hanya berlaku untuk pelanggan manual (§8.2).

**Produk** — kode `WEB-<program.id>` di bawah kunci penasihat `web-product:<id>`: dibuat bila belum ada (nama = judul program, satuan "Peserta", harga bawaan = `programPrice`, kategori "Web Utama", tanpa pajak). Bila sudah ada hanya **nama dan harga bawaan** yang mengikuti web (invoice lama tidak berubah — snapshot); produk yang diarsipkan diaktifkan kembali. Setiap perubahan tercatat di audit (`product.create`/`product.update`).

**Invoice** (hanya pada event pertama per `orderId`):
- Tanggal invoice = tanggal `paidAt` (WIB); **[v1.2, R7-C6] jatuh tempo = tanggal invoice + termin**: `api_clients.invoiceTermDays` bila diisi (hari **kalender**, 0–365), selain itu bawaan **Pengaturan perusahaan** (`defaultPaymentTermDays` + `defaultDueDateBasis`) pada saat invoice dibuat — sama dengan invoice manual. ~~Jatuh tempo = tanggal yang sama (termin 0)~~ (v1.0/v1.1): dengan termin 0 invoice DP langsung jatuh tempo pada hari terbit dan esoknya tampil **terlambat** di Daftar Piutang, dashboard, lonceng, dan digest (temuan audit P7-5). Berlaku untuk DP maupun pembayaran penuh (invoice yang langsung lunas tidak pernah tampil terlambat); event berikutnya dan perubahan termin sesudahnya **tidak** mengubah invoice yang sudah terbit. `reference` = `orderId`; metode pembayaran = label metode (§5.1); `externalSource = web-utama`, `externalRef = orderId`.
- **Satu baris**: produk `WEB-<id>`; deskripsi = `"<program.title> — Peserta: <nama> — Jadwal: <mulai>–<selesai>"` (tanggal ringkas Indonesia, mis. "15 Feb 2027–19 Feb 2027"; satu tanggal bila hanya satu/sama; bagian jadwal dihilangkan bila tidak ada; maksimal 3000 karakter), jumlah 1, satuan "Peserta", harga satuan = `programPrice`, diskon = `discountAmount`, **tanpa pajak**. **[v1.1]** Periode pengakuan baris (`programStart`/`programEnd`) diisi menurut tabel "Periode program" di atas; teks "Jadwal: …" pada deskripsi tidak berubah dan **tidak menentukan** periode pengakuan (ia hanya informasi untuk pembaca invoice).
- **DP-saat-terbit tidak dipakai** (`downPayment = 0`): pembayaran web dicatat sebagai pembayaran biasa, bukan DP invoice.
- Langsung `ISSUED` (§1 butir 1; keputusan #107) dalam transaksi yang sama. Snapshot perusahaan (logo/cap/TTD/penandatangan/catatan pembayaran) dan blok rekening (rekening default yang aktif) diambil **saat terbit** — lihat prasyarat §11.
- Event berikutnya untuk `orderId` yang sama **tidak** mengubah invoice (langkah 10); **[v1.2]** yang jadwal/pendaftarannya berbeda dari yang tersimpan ditolak `REGISTRATION_MISMATCH`.

**Pembayaran**:
- Baris pembayaran biasa (`entryType = PAYMENT`) ke akun penerima kredensial; tanggal = tanggal `paidAt` (WIB); `reference` = id transaksi Midtrans; `externalSource/externalRef = web-utama / externalId`; dibuat oleh **pengguna sistem** kredensial (§8.3). Tidak bertanda DP (`isDownPayment = false`) — jenis asli (`dp`/`penuh`), `paidAt`, `serviceFee`, `grossAmount`, metode, sumber, data Midtrans, dan `promoCode` tersimpan di `payments.externalMeta`.
- **Tanpa bukti file** (pembayaran terverifikasi Midtrans adalah buktinya; aturan bukti DP #63 hanya untuk DP yang ditagih staf saat terbit). Tanpa PPh dipotong, tanpa PPN.
- **Kunci (akun, nominal) bersama semua pintu uang masuk** diambil, tetapi pemeriksaan "penerimaan serupa" **tidak pernah menolak**: bila ada entri kas masuk yang mirip (akun & nominal sama, ±7 hari), pembayaran **tetap dicatat** dengan penanda `duplicateOverrideReason = "AUTO: pembayaran web-utama terverifikasi <transactionId>; mirip entri kas <id>"` dan tercatat di audit — Finance dapat meninjaunya. Pembayaran serupa pada invoice yang sama diabaikan (kunci alami `externalId` lebih kuat).
- **Efek pembukuan — dua buku** *(koreksi v1.1: v1.0 hanya menyebut buku kas, dan kalimat "menerbitkan invoice tidak menjurnal apa pun" hanya benar untuk buku kas)*. FMS tidak menyimpan jurnal kejadian: kedua buku **diturunkan** saat laporan dibuat dari baris yang sama (invoice, baris invoice, rencana pengakuan, pembayaran), sehingga pembayaran asal-web otomatis masuk keduanya tanpa kode pembukuan tambahan. Akun yang dipakai: `1-1300` Piutang Usaha, `2-1300` Pendapatan Diterima di Muka, `4-1100` Pendapatan Jasa; "akun penerima" = akun kas/bank kredensial ("Midtrans (dalam penyelesaian)"). Buku kas = laporan manajemen internal; buku akrual = **laporan resmi** (keputusan #69).

  | Kejadian | **Buku kas** (tidak berubah dari v1.0) | **Buku akrual**, untuk invoice bertanggal ≥ `S` |
  |---|---|---|
  | Invoice terbit | Tidak ada jurnal | `Dr 1-1300` sebesar total / `Cr 2-1300` untuk porsi hari program **sesudah** tanggal invoice; porsi hari program **≤ tanggal invoice** langsung `Cr 4-1100`. Baris tanpa periode (`AT_ISSUE`, baris 3b): seluruhnya `Cr 4-1100` saat terbit. Web tanpa pajak, jadi tidak ada `Cr 2-1210` |
  | Pembayaran masuk | `Dr akun penerima / Cr 4-1100` sebesar `amount`, pada tanggal uang masuk | `Dr akun penerima / Cr 1-1300` sebesar `amount`, pada tanggal bayar. (Pembayaran bertanggal sebelum tanggal invoice tetapi ≥ `S` ditampung di akun uang muka lebih dulu — ditangani mesin akrual, tanpa perlakuan khusus di kontrak) |
  | Program berjalan | — | Pengakuan per hari kalender: `Dr 2-1300 / Cr 4-1100`, dijurnal pada **akhir bulan atau akhir program** (mana lebih dulu). Nilai segmen = ⌊sisa × hari segmen ÷ sisa hari program⌋; segmen terakhir mengambil seluruh sisa |
  | Invoice bertanggal < `S` | sama dengan kolom kas | Tidak ada jurnal terbit: masuk **saldo awal akrual** per `S` (piutang = total − terlunasi sebelum `S`; 2-1300 dari rencana pengakuan bila jadwal dipetakan, baris 2) |

  Akibatnya **laba kas dan laba akrual berbeda**: pembayaran web tidak menjadi pendapatan akrual sampai program berjalan (WI-11, §10). Contoh hitung tangan ada di §10.

**Dampak pada dokumen**: invoice dengan `paid < total` → judul INVOICE + "Pembayaran diterima / Sisa Tagihan"; `paid == total` → KWITANSI + LUNAS.

**Audit** (§8.8): tiap pemrosesan menulis audit mesin (`integration.participant-payment.recorded` / `.duplicate` / `.rejected`) atas nama `api:<keyId>` berisi `requestId`, `orderId`, `externalId`, `invoiceId` (**[v1.1]** dan `programPeriod`: `web`, `AT_ISSUE`, atau `none`), ditambah audit layanan biasa (`customer.create`, `product.create`, `invoice.create_draft`, `invoice.issue`, `payment.record`) atas nama pengguna sistem. Permintaan `GET` tidak mengaudit.

---

## 7. Katalog error

Bentuk: `{ "error": { "code": "<KODE-FMS>", "message": "…", "reason": "<SUBKODE>", "fieldErrors": {…} } }`. Kolom **Pengecualian** = apakah penolakan itu masuk kotak masuk Finance (§8.4).

| HTTP | `code` | `reason` | Arti | Pengecualian | Sifat → tindakan web |
|------|--------|----------|------|:-:|----------------------|
| 400 | `BAD_REQUEST` / `IDEMPOTENCY_*` | — | Header/format/badan JSON salah, `Content-Type` bukan JSON, kunci idempotensi hilang/tidak sah | tidak | **Permanen** → bug klien; alarm, jangan retry |
| 401/403 | `AUTH_FAILED` / `TIMESTAMP_SKEW` / `NONCE_REPLAYED` / `FORBIDDEN` / `FORBIDDEN_IP` | — | HMAC salah, jam melenceng, nonce dipakai ulang, IP/scope tidak diizinkan, kredensial dicabut | tidak | **Permanen sampai diperbaiki**; alarm; retry berkala |
| 404 | `NOT_FOUND` | `INVOICE_NOT_FOUND` | (GET) belum ada invoice untuk `orderId`, **atau [v1.2, R7-C5] pesanan itu dibuat kredensial lain** (jawabannya sama persis) | — | Normal |
| 409 | `CONFLICT` | `IDEMPOTENCY_IN_PROGRESS` | Kunci sedang diproses | tidak | **Sementara** → retry kunci SAMA (hormati `Retry-After`) |
| 409 | `CONFLICT` | `CONCURRENT_DUPLICATE` | Dua permintaan untuk pesanan/pembayaran yang sama bertabrakan dan yang ini kalah | tidak | **Sementara**, tetapi jawabannya tersimpan untuk kunci itu → kirim ulang dengan kunci **baru** (`…:r<n>`) setelah beberapa detik; kiriman itu mendapat `200` bila yang menang sudah mencatat |
| 409 | `CONFLICT` | `ACCOUNT_NOT_CONFIGURED` | Akun penerima atau go-live belum diatur / akun tidak aktif / **[v1.2, #108] akun penerima bukan akun penampung payment gateway** | ya | Permanen sampai Admin menyetel → Pengecualian (Proses ulang) |
| 409 | `CONFLICT` | `NUMBERING_NOT_CONFIRMED` | Penomoran invoice belum dikonfirmasi | ya | Permanen sampai Admin mengonfirmasi → Pengecualian |
| 409 | `CONFLICT` | `BOOKS_CLOSED` | Tanggal pembayaran di periode buku yang sudah ditutup | ya | Permanen sampai periode dibuka → Pengecualian |
| 409 | `CONFLICT` | `ACCOUNT_OPENING_DATE` | Tanggal pembayaran sama dengan/sebelum saldo awal akun penerima (menggantikan `BEFORE_ACCOUNT_OPENING` di v0.1) | ya | Permanen → Pengecualian (periksa saldo awal akun) |
| 409 | `CONFLICT` | `INVOICE_NUMBER_COLLISION` | Nomor invoice berikutnya sudah dipakai invoice lain (penghitung mulai lagi/dimundurkan; format penomoran tanpa token tahun/bulan pada reset tahunan/bulanan), sehingga invoice pesanan ini tidak dapat terbit | ya | Permanen sampai Administrator menaikkan nomor berikutnya atau mengubah format → Pengecualian (Proses ulang) |
| 409 | `CONFLICT` | `INVOICE_CANCELLED` | Invoice pesanan ini sudah dibatalkan Finance, lalu datang pembayaran baru | ya | Permanen → Pengecualian (ditangani manual) |
| 409 | `CONFLICT` | `SETTLED_BY_CREDIT_NOTE` | **[v1.1]** Invoice pesanan ini sudah punya nota kredit terbit sehingga sisa yang masih dapat dibayar (sisa tagihan − nota kredit) sudah habis; pembayaran baru tidak dapat dicatat. Juga jawaban untuk penolakan trigger "pembayaran melebihi sisa tagihan setelah nota kredit" yang kalah balapan | ya | Permanen → Pengecualian (dapat diperbaiki di FMS): bila nota kredit keliru, Finance Manager membatalkannya lalu **Proses ulang**; bila benar, kembalikan uang peserta (refund) lalu **Tandai selesai** beserta alasan |
| 409 | `CONFLICT` | `INVOICE_NOT_ISSUED` | Invoice pesanan ini ada tetapi belum berstatus terbit (hampir mustahil: invoice web dibuat dan diterbitkan dalam satu transaksi) | tidak | Permanen → laporkan ke tim FMS |
| 409 | `CONFLICT` | `CLIENT_INACTIVE` | Kredensial dicabut di tengah pemrosesan (jarang; biasanya sudah `401` lebih dulu) | tidak | Permanen |
| 422 | `VALIDATION` | (per field, tanpa `reason`) | Skema/nominal salah | tidak | Permanen → bug klien |
| 422 | `VALIDATION` | `PRICE_MISMATCH` | `totalBill ≠ programPrice − discountAmount` / hasil hitung FMS ≠ `totalBill` | ya | Permanen → Pengecualian (perbaiki data di web, kirim ulang) |
| 422 | `VALIDATION` | `REGISTRATION_MISMATCH` | Data pendaftaran berbeda dari event pertama pesanan itu; **[v1.2, R7-C5]** atau `orderId` itu milik pesanan kredensial lain (`differences: ["registration.orderId"]`) | ya | Permanen → Pengecualian |
| 422 | `VALIDATION` | `OVERPAYMENT` | Nominal melebihi sisa tagihan (termasuk invoice yang sudah lunas). **[v1.1]** Dibandingkan dengan sisa **setelah nota kredit** (`payable`) | ya | Permanen → Pengecualian |
| 422 | `VALIDATION` | `EXTERNAL_ID_REUSED` | `externalId` sama, isi beda; **[v1.2, R7-C5]** atau `externalId` itu tercatat pada pesanan kredensial lain (`differences: ["payment.externalId"]`) | ya | Permanen → Pengecualian (+alarm: kemungkinan bug web) |
| 422 | `VALIDATION` | `KIND_MISMATCH` | Jenis tidak cocok dengan nominal/sisa (`penuh` bukan sebesar total atau bukan pembayaran pertama; `dp` sebesar atau melebihi sisa) | ya | Permanen → Pengecualian |
| 422 | `VALIDATION` | `KIND_NOT_SUPPORTED` | `kind = pelunasan` (fase 2) | ya | Permanen → Pengecualian (catat manual di FMS) |
| 422 | `VALIDATION` | `PROGRAM_PERIOD_REQUIRED` | **[v1.1]** Invoice bertanggal ≥ `accrualStartDate` wajib berperiode pelaksanaan program, tetapi kiriman tidak membawa jadwal yang dapat dipakai (kosong, satu sisi, atau lebih dari 366 hari) dan produk `WEB-<id>` belum "diakui saat terbit". `fieldErrors`: `registration.program.scheduleStart` | ya | Permanen sampai jadwal diperbaiki atau produk ditandai → Pengecualian (dapat diperbaiki di FMS). Web: kirim ulang dengan jadwal lengkap (kunci baru `…:r<n>`). Atau Administrator/Finance Manager menandai produk "diakui saat terbit" lalu **Proses ulang** (§6 WI-1) |
| 422 | `VALIDATION` | `PROGRAM_PERIOD_INVALID` | **[v1.1]** `scheduleEnd` sebelum `scheduleStart` pada invoice bertanggal ≥ `accrualStartDate` (produk bukan "diakui saat terbit"). `fieldErrors`: `registration.program.scheduleEnd` | ya | Permanen → Pengecualian (bukan perbaikan di FMS: data jadwal di web keliru). Perbaiki di web lalu kirim ulang dengan kunci baru |
| 422 | `VALIDATION` | `FRAUD_NOT_ACCEPTED` | **[v1.2, #113]** `transactionStatus = capture` tetapi `fraudStatus` bukan `accept` (`challenge`, `deny`, atau tidak dikirim). `fieldErrors`: `payment.midtrans.fraudStatus` | ya | Permanen sampai Midtrans memutuskan → Pengecualian (**bukan** perbaikan di FMS: **Proses ulang** atas isi yang sama ditolak lagi). Web: jangan kirim `capture` yang belum `accept`; setelah Midtrans menyetujui, kirim ulang dengan status terbaru, `externalId` sama, kunci baru (`…:r<n>`) → baris menutup sendiri. Bila ditolak/batal: Finance **Tandai selesai** beserta alasan |
| 422 | `VALIDATION` | `TAX_PROFILE_MISMATCH` | **[v1.2, #110]** Pengaturan perusahaan berstatus PKP (`company_settings.isPkp = true`), padahal invoice web diterbitkan tanpa PPN. Hanya untuk **event pertama** pesanan (invoice belum ada); tanpa `fieldErrors` | ya | Permanen sampai profil pajak dikoreksi → Pengecualian (dapat diperbaiki di FMS): Administrator memeriksa **Pajak → Ubah profil pajak**; bila lembaga memang bukan PKP, hapus centang PKP lalu **Proses ulang**. Bila lembaga sudah PKP: jangan ubah profil — integrasi belum mendukung PPN; tangani manual lalu **Tandai selesai** dan minta keputusan baru. Web: event `GAGAL`, berhenti retry otomatis, **Kirim ulang** (kunci baru) setelah dikoreksi |
| 422 | `VALIDATION` | `PAID_AT_IN_FUTURE` | `paidAt` > 5 menit di depan jam FMS | ya | Sampai waktunya lewat → Pengecualian (periksa jam server web) |
| 422 | `VALIDATION` | `BEFORE_GO_LIVE` | `paidAt` sebelum go-live | tidak | Permanen → abaikan (web seharusnya sudah menyaring) |
| 422 | `IDEMPOTENCY_KEY_REUSED` | — | Kunci sama, badan beda | tidak | Permanen → bug klien |
| 429 | `RATE_LIMITED` | — | Terlalu cepat | tidak | **Sementara** → backoff (`Retry-After`) |
| 5xx / jaringan / timeout | — | — | Gangguan | tidak | **Sementara** → retry backoff, kunci SAMA |

Daftar kode `reason` yang masuk kotak masuk (**18** pada v1.2; 16 pada v1.1; 13 pada v1.0): `ACCOUNT_NOT_CONFIGURED`, `NUMBERING_NOT_CONFIRMED`, `BOOKS_CLOSED`, `ACCOUNT_OPENING_DATE`, `PRICE_MISMATCH`, `REGISTRATION_MISMATCH`, `OVERPAYMENT`, `EXTERNAL_ID_REUSED`, `KIND_MISMATCH`, `KIND_NOT_SUPPORTED`, `PAID_AT_IN_FUTURE`, `INVOICE_CANCELLED`, `INVOICE_NUMBER_COLLISION`, **[v1.1]** `PROGRAM_PERIOD_REQUIRED`, `PROGRAM_PERIOD_INVALID`, `SETTLED_BY_CREDIT_NOTE`, **[v1.2]** `FRAUD_NOT_ACCEPTED`, `TAX_PROFILE_MISMATCH` — hanya untuk `409`/`422` yang punya `reason` dari daftar itu. `BEFORE_GO_LIVE`, `CONCURRENT_DUPLICATE`, kegagalan bentuk skema, dan semua kegagalan autentikasi/idempotensi cukup tercatat di audit log mesin.

**Jaminan baru v1.2:** `capture` yang fraud status-nya belum `accept` tidak pernah menjadi pembayaran tercatat dan tidak pernah ditolak diam-diam: selalu `422 FRAUD_NOT_ACCEPTED` ber-`reason` yang tampil di kotak Pengecualian. Invoice web tidak pernah terbit tanpa PPN pada perusahaan berstatus PKP: pesanan baru selalu `422 TAX_PROFILE_MISMATCH` (tampil di kotak, tanpa efek samping selain baris kotak). Keduanya termasuk **permanen** bagi web (`GAGAL`, berhenti retry otomatis) sampai penyebabnya hilang dan web mengirim ulang dengan kunci baru (atau Finance menekan **Proses ulang** untuk `TAX_PROFILE_MISMATCH`).

**Jaminan baru v1.1:**
- **Masalah periode program tidak lagi dijawab `422` tanpa `reason`.** Setiap penolakan karena periode (era akrual) ber-`reason` (`PROGRAM_PERIOD_REQUIRED` / `PROGRAM_PERIOD_INVALID`) dan masuk kotak Pengecualian; pada era kas periode tidak pernah menjadi alasan penolakan. Galat isian periode juga tidak pernah diberi label `PRICE_MISMATCH`.
- **Galat trigger akrual tidak lagi menjadi `500`.** Tutup buku akrual dan saldo awal akrual terkunci → `409 BOOKS_CLOSED`; nota kredit melebihi sisa → `409 SETTLED_BY_CREDIT_NOTE`; periode wajib yang lolos pra-cek → `422 PROGRAM_PERIOD_REQUIRED` (§6 "Penerjemahan galat trigger akrual").
- **Tidak ada `ACCRUAL_PERIOD_CLOSED`.** Kunci akrual selalu bagian dari kunci kas, jadi `BOOKS_CLOSED` sudah mencakup.
- **`reason` yang tidak dikenal oleh web** (kontrak dapat bertambah secara aditif) diperlakukan sama seperti `4xx` permanen lainnya: tandai `GAGAL`, berhenti retry otomatis.

**Aturan retry web**: ulangi hanya **sementara** (5xx, 429, 409 `IDEMPOTENCY_IN_PROGRESS`, timeout/jaringan) dengan _backoff_ eksponensial (mis. 1 mn, 5 mn, 15 mn, 1 jam, lalu tiap 6 jam hingga 7 hari) dan **kunci idempotensi yang sama**. `CONCURRENT_DUPLICATE` dicoba ulang **sekali** dengan kunci baru. Error **permanen** → tandai event `GAGAL` di outbox, tampilkan ke admin web, **berhenti retry otomatis**. Setelah penyebabnya dibereskan di FMS, tombol **"Kirim ulang"** mengirim badan yang sama (**[v1.1]** untuk `PROGRAM_PERIOD_*`: badan dengan jadwal yang sudah diperbaiki di web) dengan **`Idempotency-Key` baru** (`wp:<externalId>:r<n>`), karena kunci lama memutar ulang error lama (§4). `PROGRAM_PERIOD_REQUIRED`, `PROGRAM_PERIOD_INVALID`, `SETTLED_BY_CREDIT_NOTE`, **[v1.2]** `FRAUD_NOT_ACCEPTED`, dan `TAX_PROFILE_MISMATCH` termasuk **permanen**. Bila Finance sudah menekan **Proses ulang** (§8.4) dan berhasil, "Kirim ulang" mendapat `200` dengan data yang sudah tercatat — web lalu melanjutkan ke PDF dan email.

---

## 8. Perubahan di FMS (§8.1–§8.8 terimplementasi untuk era kas; §8.9 = realisasi implementasi v1.1; §8.10 = realisasi v1.2 (R7-C1, C3–C7); §8.11–§8.12 = pencocokan settlement, layar, lonceng, dan SOP (R7-C2, R7-C8))

### 8.1 Skema (migrasi `20261223000000_integration_participant_payments`)
- `invoices`, `payments`, `customers`: `externalSource String?` + `externalRef String?` — keduanya NULL (data biasa) atau keduanya terisi (CHECK), **unik** berpasangan: invoice `("web-utama", orderId)`, pembayaran `("web-utama", externalId)`, pelanggan `("web-utama", email huruf kecil)`. Trigger kecil terpisah melarang mengubah/mengosongkan asal eksternal `invoices` dan `customers` setelah terisi (`payments` sudah append-only).
- `payments.externalMeta Json?`: `paidAt`, `serviceFee`, `grossAmount`, `kind`, `method`, `source`, `midtrans{orderId, transactionId, transactionStatus, fraudStatus?}` (**[v1.2]** `fraudStatus` hanya bila dikirim), `promoCode` bila ada.
- `products`: tidak ada kolom baru; kode `WEB-<id>` memakai kolom `code` yang sudah ada (unik).
- `users.isSystem`; `api_clients.systemUserId` (unik), `receivingCashAccountId` (FK ke akun kas, Restrict), `goLiveDate`; **[v1.2]** `api_clients.invoiceTermDays` (nullable; CHECK 0–365; migrasi `20261224000100_integration_invoice_term`).
- `integration_events` (kotak masuk pengecualian, §8.4).
- **[v1.2] Migrasi tambahan (aditif; tanpa `INSERT`/`UPDATE` data):** `20261224000000_integration_clearing_account` (tabel `integration_clearing_accounts`, §8.5), `20261224000100_integration_invoice_term` (kolom `api_clients.invoiceTermDays`), dan `20261224000200_integration_settlement_matching` (tabel `integration_settlement_matches`, `integration_settlement_batches`, `integration_settlement_rows`; §8.11). Ketiganya berurutan setelah `20261223000000_integration_participant_payments`, yang berurutan setelah migrasi PR #6 (`20261222000000`).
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
  - **Proses ulang** — menjalankan service pemrosesan yang **sama** dengan endpoint mesin atas nama pengguna sistem kredensial pengirim, memakai payload tersimpan dan pengaturan kredensial **saat ini** (akun penerima, go-live). **[v1.2, R7-C7(a); temuan audit P7-6]** Hak kredensial diperiksa **ulang saat Proses ulang**, bukan hanya saat event pertama: kredensial yang **dicabut** ditolak (`CLIENT_REVOKED`); kredensial yang scope `participant-payments:write`-nya **sudah dicabut atau dikurangi** ditolak `409 CLIENT_SCOPE_MISSING` (pesan Indonesia; **tanpa efek samping** — tanpa `attempts` + 1, tanpa audit gagal, tanpa invoice/pembayaran; pagar yang sama juga ada di dalam transaksi pemrosesan untuk balapan); sedangkan akun penerima, go-live, status akun penampung (#108), penomoran, dan buku dibaca ulang oleh pemrosesan itu sendiri (penolakan memakai alasan katalog yang sudah ada dan menaikkan `attempts`). Tombol **Proses ulang** nonaktif dan DTO menandai `clientScopeMissing`/`canReprocess = false` selama scope itu hilang; **Tandai selesai** tetap tersedia. `CLIENT_SCOPE_MISSING` hanyalah pagar endpoint Proses ulang (sejenis `CLIENT_REVOKED`, `EXCEPTION_NOT_OPEN`, `STORED_PAYLOAD_INVALID`): **bukan** alasan kotak Pengecualian dan tidak menambah katalog §7. Sukses → `RESOLVED` (atas nama Finance) + audit tindakan manusia dalam transaksi yang sama; gagal → tetap `OPEN`, `attempts` + 1, pesan terbaru ditampilkan. Ditolak `409` bila kredensial sudah dicabut (`CLIENT_REVOKED`), kredensial tidak lagi berscope tulis (`CLIENT_SCOPE_MISSING`), atau baris sudah ditangani (`EXCEPTION_NOT_OPEN`).
  - **Tandai selesai** — Finance memutuskan menangani di luar jalur otomatis; alasan ≥ 5 karakter wajib → `DISMISSED`, tercatat di audit. FMS **tidak mencatat apa pun** saat ini.
- **Privasi tampilan:** UI dan API hanya menampilkan nama & email peserta, program, nominal, jenis, waktu bayar, dan id pesanan/pembayaran — **tanpa telepon, instansi, dan kode promo**, meski payload lengkap tersimpan di server.
- **Notifikasi:** kategori push `integration.exception` ("Pengecualian integrasi baru") untuk pemegang izin `integration:exceptions` (Finance Manager & Administrator) yang mengaktifkan notifikasi desktop; isi tanpa nama/nominal. Kunci dedupe per baris dan percobaan. Aktif bila server berkunci VAPID.
- API: `GET /api/integration/exceptions`, `POST …/:id/reprocess`, `POST …/:id/resolve` (`docs/API.md`).
- **[v1.1]** Katalog alasan yang dapat disaring dan dijelaskan di UI bertambah dari 13 menjadi **16** (§7), dan **[v1.2]** menjadi **18** (+ `FRAUD_NOT_ACCEPTED`, tidak dapat diperbaiki di FMS: Proses ulang akan ditolak lagi; + `TAX_PROFILE_MISMATCH`, dapat diperbaiki di FMS: profil pajak dikoreksi lalu Proses ulang); filter alasan dan teks "Penyebab & cara memperbaiki" mengikuti katalog itu. **Proses ulang** selalu membaca ulang keadaan FMS **saat ini** — termasuk bendera pengakuan produk `WEB-<id>` — sehingga pengecualian `PROGRAM_PERIOD_REQUIRED` dapat berhasil setelah produk ditandai "diakui saat terbit" tanpa menyentuh web.

### 8.5 Pengaturan kredensial
- Di **Pengaturan → Integrasi** (Administrator): **Akun penerima pembayaran** dan **Tanggal go-live**. Validasi: akun ada dan aktif; **[v1.2, #108] akun harus akun penampung payment gateway** (`422` pada kolom `receivingCashAccountId`, pesan "… bukan akun penampung payment gateway …"; rekening bank/kas biasa ditolak); **tanggal saldo awal akun harus sebelum tanggal go-live** (ketat). Pembaruan parsial: field yang tidak dikirim tidak berubah, `null` menghapus (dua nilai bawaan lama — daftar IP dan batas laju — ikut diperbaiki agar PATCH parsial tidak mereset keduanya). Setiap perubahan tercatat di audit dengan nilai lama dan baru.
- **Termin pembayaran invoice [v1.2, R7-C6]** — isian opsional pada kredensial (hari kalender, 0–365; `invoiceTermDays`). Kosong = ikut Pengaturan perusahaan (bawaan hari **dan** dasar hitung kalender/kerja, dibaca saat invoice dibuat); diisi = tepat sekian hari **kalender** (0 dihormati: jatuh tempo = tanggal invoice). Validasi `422` pada `invoiceTermDays` untuk nilai non-angka, pecahan, < 0, atau > 365 (CHECK juga di basis data). Perubahannya tercatat di audit `integration.client.update`. Tidak muncul di checklist kesiapan (opsional).
- **Checklist kesiapan** per kredensial aktif ber-scope `participant-payments:write` (**lima butir pada v1.2**): akun penerima dipilih (aktif, saldo awal < go-live) · **[v1.2] akun penerima = akun penampung payment gateway** · go-live terisi · penomoran invoice terkonfirmasi · buku belum ditutup sejak go-live. Hanya menyarankan; penegakan ada pada pemrosesan pembayaran.
- **Akun penampung payment gateway [v1.2, #108]** — bagian tersendiri di Pengaturan → Integrasi, hanya Administrator (`integration:manage`). **Tetapkan akun penampung** menandai satu akun kas/bank **aktif** (mis. "Midtrans (dalam penyelesaian)"); **Cabut penanda** (alasan ≥ 5 karakter) ditolak `409` selama kredensial **aktif** masih memakai akun itu. Penanda disimpan di tabel integrasi **`integration_clearing_accounts`** (kunci utama = akun; `designatedById`, `designatedAt`) — **bukan** kolom di `cash_accounts`, supaya tabel kas lama tidak disentuh. Penegakan di dua tempat: saat kredensial disimpan (`validateReceiving`) dan saat pembayaran diproses (`precheckAccount`, langkah 4 di §6); penetapan/pencabutan mengunci baris akun (`FOR UPDATE`; menyimpan kredensial dan memproses pembayaran memakai `FOR SHARE`) sehingga pencabutan yang berbarengan dengan penyimpanan kredensial tidak pernah meninggalkan kredensial aktif beralamat akun tanpa penanda. Audit: `integration.clearing-account.designate` / `.revoke`. API: `GET,POST /api/integration/clearing-accounts`, `POST /api/integration/clearing-accounts/:cashAccountId/revoke`. **Batas pagar yang jujur:** penanda adalah tindakan Administrator yang disengaja dan diaudit — sistem tidak dapat mengenali apakah akun yang ditandai benar-benar "dalam penyelesaian"; pencocokan harian dengan laporan settlement Midtrans (#113) tetap menjadi pengawas uangnya.
- **Hanya akun BARU yang kosong yang dapat ditandai [R7-E2, P7R-2, #108].** `designateClearingAccount` menolak (`409`, `reason: CLEARING_ACCOUNT_HAS_ACTIVITY`, daftar `traces: [{kind, count}]`) akun yang sudah punya **jejak** apa pun: pembayaran invoice (`PAYMENT`, termasuk pembalik dan refund), entri kas dalam status apa pun (`CASH_ENTRY`), transfer masuk atau keluar (`TRANSFER`), saldo awal ≠ 0 (`OPENING_BALANCE`), rekening koran hasil impor termasuk yang diarsipkan (`BANK_STATEMENT`; pencocokan bank selalu melekat pada akun rekening korannya sehingga tercakup), invoice ber-DP ke akun itu (`DP_INVOICE`), dan pemeriksaan/alokasi pembayaran lama (`PAYMENT_CHECK`). **Saldo awal 0 bukan jejak**: akun yang baru dibuat boleh langsung ditandai. Pesan galat (Bahasa Indonesia) menyebut jenis dan jumlah jejak yang menghalangi serta caranya (buat akun baru khusus payment gateway). Urutan pemeriksaan: izin → akun ada → aktif → **sudah ditandai** (`409` "sudah ditetapkan") → jejak; jadi akun penampung yang sudah menerima pembayaran tidak dijawab "sudah dipakai" bila ditetapkan ulang. Pemeriksaan berjalan di **transaksi yang sama** dengan penandaan, **setelah** kunci akun `FOR UPDATE`; pencatat pembayaran/entri/transfer memakai `FOR SHARE` dan baris ber-FK ke akun (rekening koran, DP invoice, pemeriksaan) otomatis mengambil kunci `FOR KEY SHARE` pada baris akun yang bertabrakan dengan `FOR UPDATE`, sehingga jejak yang sedang ditulis ditunggu lalu terlihat — tidak ada jejak yang lolos. Batas: jejak yang ditulis **sesudah** penandaan sah (akun penampung memang menerima pembayaran web); aturan ini hanya melarang menandai akun yang **sudah** dipakai. Akibatnya, akun yang sudah dipakai lalu **dicabut** penandanya tidak dapat ditandai ulang (buat akun baru). Jurnal manual pada akun bagan akun kas tidak dihitung karena sistem sudah melarangnya. Tabel lama tidak disentuh (hanya `SELECT`).
- **Kredensial lama (dibuat sebelum aturan ini) yang akunnya bukan akun penampung:** tidak diubah otomatis. `POST` ditolak `409 ACCOUNT_NOT_CONFIGURED` dan masuk kotak Pengecualian; butir checklist "akun penerima = akun penampung" kuning. Jalan keluarnya: Administrator memilih **akun penampung** di kredensial, lalu Finance menekan **Proses ulang**. **[R7-E2]** Bila akun penerima lama adalah rekening bank yang sudah berisi transaksi, akun itu **tidak dapat** ditandai sebagai akun penampung (lihat butir di atas): buat akun kas/bank **baru** khusus payment gateway, tandai, ganti akun penerima kredensial, lalu **Proses ulang**. Hanya akun lama yang masih kosong yang dapat langsung ditandai.
- Akun kas **"Midtrans (dalam penyelesaian)"** dibuat **Administrator** (izin `finance:manage`) di Pengaturan → Keuangan, bukan oleh Finance — langkahnya di §11.
- **Jadwal go-live dan akun Midtrans (keputusan CEO #104, menggantikan WI-2; dokumen/checklist, bukan perubahan kode).** Aturan v1.0 di atas (tanggal saldo awal akun **<** go-live; pembayaran **>** saldo awal) tidak berubah; yang ditetapkan #104 adalah jadwalnya:
  - **Go-live setelah tutup buku akrual Januari 2027 selesai dan PR #6 (buku akrual) terpasang di produksi — paling cepat Februari 2027**; tidak bersamaan dengan bulan pertama buku akrual. Dengan begitu setiap invoice integrasi bertanggal era akrual (≥ `S` = 2027-01-01) dan tidak ada invoice era kas yang programnya menyentuh 2027.
  - Akun kas Midtrans dibuat dengan **tanggal saldo awal ≥ 2027-01-01**, **di luar** pembekuan perubahan 23 Des 2026 – 5 Jan 2027 (#97). Karena tanggal saldo awal harus < go-live, go-live otomatis jatuh sesudah tanggal itu.
  - ~~Akun dibuat **sebelum Desember 2026 ditutup** dengan tanggal saldo awal ≤ 2026-12-31; bila terpaksa sesudahnya, tanggal saldo awal ≥ 2027-01-01 dan go-live ≥ 2027-01-02; go-live ≥ 2027-01-01 (keputusan #77).~~ (WI-2 usulan PR #7; **digantikan #104**.)
- **Penandaan produk "diakui saat terbit" [v1.1]:** untuk produk `WEB-<id>` yang pendapatannya memang diakui saat terbit, Administrator/Finance Manager mengubah **Pengakuan pendapatan (buku akrual)** di Produk (izin `revenue:reschedule`, hanya Administrator dan Finance Manager). Itu keputusan akuntansi per produk (WI-1, §6 "Periode program"); FMS tidak menandainya otomatis.

### 8.6 Respons PDF
- Layanan penghasil PDF invoice yang sudah ada dipecah menjadi langkah otorisasi dan inti penyusun dokumen; jalur sistem (`renderInvoicePdfSystem`) memakai inti yang sama tanpa Actor. Tidak ada rendering baru; dokumen identik dengan yang dilihat pengguna.

### 8.7 Izin, menu, dan tampilan
- Izin baru `integration:exceptions` (Finance Manager dan Administrator; Staf tidak melihat menu, halaman, maupun API-nya — `404`/`403`). Izin `integration:manage` (kredensial) tetap hanya Administrator. Scope baru `participant-payments:read`.
- **[v1.2, R7-C2 bagian 2]** Izin `integration:settlement` (Administrator = pelaksana, Finance Manager = cadangan; Staf tidak): menu **Pencocokan settlement** (`/integration-settlement`, tepat sesudah **Pengecualian integrasi**), halaman rincian impor (`/integration-settlement/imports/:id`), dua butir lonceng, dan kategori notifikasi desktop `integration.settlement` (§8.12). Menu dan halaman memakai izin, bukan nama peran atau nama orang.

### 8.8 Audit
| Tindakan | Pelaku | Isi |
|---|---|---|
| `integration.participant-payment.recorded` / `.duplicate` / `.rejected` | `api:<keyId>` (audit mesin) | `requestId`, `orderId`, `externalId`, `invoiceId`, `via` (`machine` / `reprocess`), alasan penolakan, `fieldErrors`; **[v1.1]** `programPeriod` (`web`, `AT_ISSUE`, atau `none`) |
| `customer.create`, `customer.unarchive`, `product.create`, `product.update`, `invoice.create_draft`, `invoice.issue`, `payment.record` | pengguna sistem | audit layanan biasa, memuat `orderId`/`externalId` |
| `integration.exception.reprocess`, `integration.exception.reprocess_failed`, `integration.exception.dismiss` | Finance/Administrator | `requestId`, status sebelum/sesudah, alasan |
| `integration.client.create` / `.update` / `.rotate` / `.revoke`, `integration.system_user.create` | Administrator / sistem | pengaturan kredensial (akun penerima, go-live, **[v1.2]** termin invoice) beserta nilai lama/baru |
| **[v1.2]** `integration.clearing-account.designate` / `.revoke` | Administrator | akun yang ditetapkan/dicabut sebagai akun penampung payment gateway (alasan pencabutan; §8.5) |
| **[v1.2]** `integration.settlement.import`, `.matched`, `.mismatch`, `.status-changed` | Administrator / Finance Manager (pengguna yang mengimpor) | ringkasan berkas (`import`), satu per pembayaran yang statusnya berubah menjadi cocok atau selisih, dan pembalikan keputusan (status, alasan, berkas, baris sebelum/sesudah); §8.11 butir 4 |

### 8.9 Realisasi implementasi FMS untuk v1.1 (terimplementasi, tahap FA1)

Peta butir kontrak → kode dan tes. Penyimpangan dari teks v1.1 sebelumnya dicatat di §15b (butir 33–38).

1. **Pemetaan jadwal → periode baris** (pra-cek murni langkah 12): `decideProgramPeriod` / `resolveProgramPeriod` di `services/participant-payments.ts`, dipanggil setelah jenis/nominal dan **sebelum** `peekNextInvoiceNumber`; validasi periode memakai `programPeriodErrors` yang sama dengan form invoice manual. Tes: tabel keputusan baris demi baris di `participant-payments-eras.test.ts` + unit `decideProgramPeriod`.
2. **Produk `WEB-<id>` tetap tersimpan** pada penolakan `PROGRAM_PERIOD_REQUIRED`/`PROGRAM_PERIOD_INVALID`: `keepWebProductAfterRejection` (transaksi terpisah setelah rollback, atas nama pengguna sistem, audit `product.create`); `upsertWebProduct` tidak menyentuh `revenueRecognition`. Berlaku juga bagi "Proses ulang" yang gagal lagi, karena ada di `processParticipantPayment`.
3. **Galat periode tidak lagi dilabel `PRICE_MISMATCH`** (`mapDraftError`; hanya galat hitungan baris `lines.N` yang tetap `PRICE_MISMATCH`); sabuk pengaman penerbitan (`mapIssueError`): galat periode tak ber-reason dari `issueInvoiceTx` → `PROGRAM_PERIOD_REQUIRED`. Galat trigger akrual diterjemahkan oleh `translateKnownError` (terekspor; AppError maupun galat Prisma mentah, string persis dari migrasi).
4. **Pemeriksaan sisa setelah nota kredit dipakai bersama:** `assertPayableAfterCredit` dan `insertPaymentRowTx` (PPN pembayaran + baris `payments` + `applyLedger`) diekstrak ke `services/payments.ts`; `recordPayment` (manual) dan jalur web memakainya (perilaku dan pesan manual identik; tes lama tetap lulus). Jalur web: `SETTLED_BY_CREDIT_NOTE` (409) / `OVERPAYMENT` (422) memakai sisa setelah nota kredit.
5. **Katalog alasan 13 → 16** (`lib/integration/exception-reasons.ts`): `PROGRAM_PERIOD_REQUIRED` (dapat diperbaiki di FMS), `PROGRAM_PERIOD_INVALID` (tidak), `SETTLED_BY_CREDIT_NOTE` (dapat diperbaiki di FMS). Tes unit mengunci daftar persis dan himpunan `fixableInFms`; filter alasan di halaman kotak masuk mengikuti katalog otomatis.
6. **DTO kredit-sadar:** `credited`, `payable`, `settledByCreditNote` pada `invoice` (POST, GET) dan `refunded` pada `payments[]` (GET); satu agregat nota kredit terbit per permintaan (`creditedAmountOf`). Bidang lama tidak berubah.
7. **Pemeriksaan tutup periode (WI-9):** butir PERINGATAN `integration-exceptions` di `services/periods.ts` (`computeChecks`): pengecualian `OPEN` bertanggal bayar (WIB, dari payload tersimpan; cadangan tanggal pertama terlihat) ≤ akhir bulan. Tes: `period-integration-exceptions.test.ts`.
8. **Audit mesin** `recorded` memuat `programPeriod` (`web` | `AT_ISSUE` | `none`); untuk event berikutnya pada invoice yang sudah ada, nilainya dibaca dari baris invoice tersimpan; audit `invoice.create_draft` juga memuatnya.
9. **Dokumen pendamping** diperbarui: `docs/API.md`, `docs/INTEGRATION.md`, `docs/ARCHITECTURE.md` §10i, `docs/STAGING.md` (menyalakan `accrualStartDate` untuk uji) (butir era akrual dijawab CEO sebagai #115/#116/#107), panduan (bab Pengecualian Integrasi **dipindah ke nomor 29** agar tidak bentrok dengan bab 23–28 rencana buku akrual WP-12; lampiran dan bab Integrasi Administrator ikut diperbarui), dan docstring `participant-payments.ts` (kalimat "invoice terbit tidak menjurnal apa pun" hanya benar untuk buku kas).

Tidak ada perubahan skema basis data (tabel, kolom, atau trigger baru); implementasi memakai kolom dan mekanisme yang sudah ada (periode baris invoice, rencana pengakuan, bendera produk, nota kredit, kotak pengecualian).

### 8.10 Realisasi implementasi FMS untuk v1.2 (paket R7-C1, R7-C3, R7-C4, R7-C5, R7-C6 dan R7-C7, PR #7)

Peta butir kontrak → kode dan tes. Perubahan skema basis data hanya dari R7-C4 (butir 3) dan R7-C6 (butir 4): **satu tabel integrasi baru** `integration_clearing_accounts` dan **satu kolom** `api_clients.invoiceTermDays` (keduanya milik integrasi); tidak ada kolom atau trigger baru pada tabel lama (`fraudStatus` hidup di `payments.externalMeta` JSON yang sudah ada; R7-C5 tidak mengubah skema sama sekali).

1. **Fraud status (R7-C1, #113):** skema `payment.midtrans.fraudStatus` (`participantPaymentSchema`, `services/participant-payments.ts`); fungsi murni `assertFraudAccepted`, dipanggil di awal `processParticipantPayment` — sebelum pemeriksaan harga/jenis, sebelum dedupe, tanpa membaca database. Alasan baru `FRAUD_NOT_ACCEPTED` di `lib/integration/exception-reasons.ts` (`fixableInFms = false`); filter alasan dan teks "Penyebab & cara memperbaiki" di halaman Pengecualian mengikuti katalog. `fraudStatus` yang dikirim disimpan di `payments.externalMeta.midtrans.fraudStatus`. Tes: `tests/integration/participant-payments-fraud.test.ts` (capture × challenge/deny/tanpa/`null`/accept, settlement tanpa/dengan `fraudStatus`, nilai asing, replay dan idempotensi, penutupan otomatis, Proses ulang, Tandai selesai, urutan pemeriksaan, bukti SQL langsung) dan unit `exception-reasons.test.ts`.
2. **Pengaman profil pajak (R7-C3, #110):** `assertNonPkp` (`services/participant-payments.ts`) membaca `company_settings.isPkp` (kolom yang sudah ada; tidak ada perubahan skema) dan melempar `422 TAX_PROFILE_MISMATCH`. Dipanggil di cabang "invoice belum ada" `processInTx`, **sebelum** `assertKindFits`, periode program, pengecekan nomor, `upsertWebCustomer`, dan `upsertWebProduct` — sehingga penolakan tidak meninggalkan pelanggan, produk `WEB-<id>`, invoice, nomor, atau pembayaran, dan produk tidak ditahan (hanya penolakan `PROGRAM_PERIOD_*` yang menahan produk, §6). Alasan baru di katalog dengan `fixableInFms = true`: Proses ulang membaca ulang `isPkp` **saat ini**, jadi berhasil setelah Administrator mengoreksi profil pajak (**Pajak → Ubah profil pajak**). Jalur lain tidak berubah: dedupe pembayaran yang sudah tercatat (`200`), pembayaran berikutnya pada invoice yang sudah ada, invoice manual. Tes: `tests/integration/participant-payments-pkp.test.ts` (PKP ditolak tanpa efek samping, non-PKP seperti sebelumnya, SQL langsung, Proses ulang dan kiriman ulang setelah koreksi lewat layanan profil pajak, jalur lain tidak berubah, era akrual, urutan pemeriksaan) dan unit `exception-reasons.test.ts`.
3. **Akun penampung payment gateway (R7-C4, #108; temuan audit P7-4):** layanan baru `services/integration-clearing-accounts.ts` (`designateClearingAccount`, `revokeClearingAccount`, `listClearingAccounts`, `isClearingAccount`, pesan baku `notClearingMessage`), tabel integrasi baru `integration_clearing_accounts` (migrasi `20261224000000_integration_clearing_account`; PK `cashAccountId`, FK RESTRICT ke `cash_accounts` dan `users`; **tabel lama tidak disentuh**), rute `/api/integration/clearing-accounts` (daftar/tetapkan) dan `/api/integration/clearing-accounts/:cashAccountId/revoke`, izin `integration:manage` (hanya Administrator). Penegakan: `validateReceiving` (`services/integration-clients.ts`) menolak akun bukan penampung saat kredensial dibuat atau pengaturan penerimaannya diubah (`422`, galat pada `receivingCashAccountId`); `precheckAccount` (`services/participant-payments.ts`) menolak saat pembayaran diproses (`409 ACCOUNT_NOT_CONFIGURED`, kotak Pengecualian) — **tanpa alasan baru, katalog tetap 18**; teks katalog `ACCOUNT_NOT_CONFIGURED` diperluas. Checklist kesiapan menjadi lima butir (butir baru `clearing`). UI: bagian "Akun penampung payment gateway" di Pengaturan → Integrasi dan pilihan akun penerima yang hanya memuat akun penampung. Tes: `tests/integration/integration-clearing-accounts.test.ts` (penetapan/pencabutan, izin, audit, validasi, balapan nyata tetapkan↔tetapkan dan cabut↔simpan kredensial, penolakan POST + Proses ulang setelah penanda, dedupe mendahului pra-cek, struktur DB, kesiapan), `integration-settings.test.ts` (rekening biasa ditolak; checklist lima butir), `role-matrix.test.ts` (tiga aksi baru, hanya Administrator); tes lama yang memakai akun Midtrans kini menetapkannya lebih dulu lewat `tests/helpers/clearing.ts`.

4. **Termin invoice web (R7-C6, temuan audit P7-5):** kolom `api_clients.invoiceTermDays` (nullable; CHECK 0–365; migrasi `20261224000100_integration_invoice_term`; `api_clients` milik integrasi — tidak ada kolom baru di `invoices`), skema `client-schema.ts` (`z.number().int()` 0–365, nullable/optional; sengaja bukan `z.coerce` karena `null` akan menjadi 0), `ApiClientDto.invoiceTermDays`, audit pembuatan/ubah, kolom "Termin pembayaran invoice" di form kredensial (hint menampilkan bawaan Pengaturan perusahaan). `processInTx` memanggil fungsi murni `resolveWebInvoiceTerm(client, settings)` (`services/participant-payments.ts`) pada event pertama per pesanan: termin kredensial (hari kalender) bila terisi, selain itu `defaultPaymentTermDays` + `defaultDueDateBasis` yang dibaca di transaksi yang sama; hasilnya menggantikan `paymentTermDays: 0` pada `createDraftTx`. **Buku tidak bergeser:** jatuh tempo tidak ada di jurnal kas maupun akrual. Tes: `tests/integration/participant-payments-term.test.ts` (hitung tangan jatuh tempo; 0 dihormati; basis kalender vs kerja; bawaan mengikuti Pengaturan saat invoice dibuat; event berikutnya tidak mengubah; umur piutang hari demi hari di era kas dan era akrual lewat Daftar Piutang, laporan jatuh tempo, detail invoice, lonceng, dan dashboard; pembanding termin 0; neraca saldo kas dan resmi identik antara termin 0 dan 30; validasi dan audit; CHECK basis data) serta penyesuaian `participant-payments*.test.ts` yang sebelumnya menegaskan jatuh tempo = tanggal terbit.

5. **Pesanan terikat kredensial (R7-C5, temuan audit P7-3):** tanpa kolom, tabel, atau trigger baru. `participant-payments.ts`: GET status/PDF memakai `invoice.findFirst` dengan saringan relasi `createdBy.apiClient.id = <kredensial pemanggil>` (`ownedBy`) sehingga pesanan kredensial lain tak terbedakan dari pesanan yang belum ada (`notFoundInvoice`); route GET meneruskan `principal.clientId`. Jalur POST (`processInTx`): setelah pengguna sistem kredensial dipastikan, `externalId` yang sudah tercatat pada invoice dengan `createdById` lain → `EXTERNAL_ID_REUSED` (`externalIdTaken`, sebelum pembandingan isi), dan invoice pesanan yang sudah ada dengan `createdById` lain → `REGISTRATION_MISMATCH` (`orderIdTaken`) — keduanya alasan katalog yang sudah ada; tidak ada alasan baru. Jalur balapan kunci unik (`resolveUniqueRace`) tidak butuh pemeriksaan pemilik sendiri (kunci penasihat `wp-order:<id>` menyerialkan satu pesanan, dan baris pemenang untuk pesanan lain berbeda pada `orderId`). Keandalan pengikat dibuktikan tes: `invoices.createdById` dibekukan `trg_invoices_guard` (UPDATE langsung ditolak), `api_clients.systemUserId` unik, FK pengguna sistem RESTRICT, rotasi rahasia/ganti nama/ubah scope tidak mengubah pengguna sistem, kredensial pengganti tidak mewarisi pesanan (`tests/integration/participant-payments-ownership.test.ts`; test "TEMUAN" di `participant-payments-adversarial.test.ts` kini menegaskan penolakan).

6. **Hak kredensial pada Proses ulang, awalan `WEB-` dicadangkan, dan perbedaan jadwal/pendaftaran (R7-C7(a)(b)(c), temuan audit P7-6):** tanpa kolom, tabel, atau trigger baru. **(a)** `reprocessIntegrationException` menolak lebih dulu kredensial yang scope `participant-payments:write`-nya hilang (`CLIENT_SCOPE_MISSING`, tanpa efek samping) dan `processInTx` mengulang pemeriksaan itu untuk `via = "reprocess"` di dalam transaksi; akun penerima/go-live/akun penampung/buku sudah dibaca ulang oleh pemrosesan (`precheckAccount`) dan kini dibuktikan tes; DTO `clientScopeMissing`. **(b)** modul murni `lib/integration/web-product.ts` (`WEB_PRODUCT_PREFIX`, `webProductCode`, `isReservedProductCode`, `isWebOriginProductCode`); `services/products.ts` `assertCodeNotReserved` menolak (422, `fieldErrors.code`) pembuatan produk berawalan `WEB-`, penggantian kode menjadi berawalan itu, dan penggantian kode produk asal web (`WEB-<angka>`); kode yang tidak berubah selalu lolos sehingga Administrator/Finance Manager tetap dapat menandai `WEB-<id>` "diakui saat terbit" (WI-1/#115) dan mengubah atribut lain; penanda sistem = pola kode `WEB-<angka>` (`ProductDto.systemManaged`; badge "Dari web utama" dan kolom kode terkunci di layar Produk), jejak pembuat = audit `product.create` atas nama pengguna sistem — tanpa kolom di `products`. **(c)** `participant-payments.ts`: jadwal seperti dikirim web disimpan pada `payments.externalMeta.schedule` (`scheduleOf`; JSON yang sudah ada, tanpa kolom baru); `assertRegistrationMatches(inv, input, stored)` kini membandingkan `program.scheduleId/scheduleStart/scheduleEnd` terhadap cuplikan tersimpan (`storedSchedule`: cuplikan pembayaran web mana pun pada invoice itu — identik semuanya karena setiap event diterima hanya bila sama; `null` = tidak ada pembanding, dilewati), dipakai oleh event berikutnya dan oleh cabang dedupe (`assertDuplicateRegistration`, sesudah `assertSamePayment`, sehingga isi pembayaran yang berbeda tetap `EXTERNAL_ID_REUSED` lebih dulu). Alasan `REGISTRATION_MISMATCH` sudah ada di katalog (tidak ada alasan baru). Tes: `integration-exceptions.test.ts` (R7-C7(a)), `web-product-reserved.test.ts` (R7-C7(b)), `participant-payments-registration.test.ts` dan unit `participant-payments-registration.test.ts` (R7-C7(c)); lima tes PR #7 yang menegaskan "jadwal event kedua diabaikan/dedupe 200 walau tanpa jadwal" diubah menjadi penolakan; mutan `R7-C7a-*`, `R7-C7b-*`, `R7-C7c-*` di `scripts/mutation/mutants.json`.


---

### 8.11 Realisasi implementasi FMS: pencocokan settlement Midtrans (paket R7-C2 bagian 1; keputusan #113, #107(1), #117)

FMS tidak memercayai website begitu saja (#113): pembayaran web berstatus **belum dicocokkan** sampai FMS melihatnya di **laporan settlement Midtrans** (CSV dari dashboard Midtrans). Pencocokan harian wajib berjalan sebelum go-live; pelaksana **Alfina Nur Atika** (Administrator), cadangan **Elva Aditya** (Finance Manager, #117). **Bagian 1 (bagian ini)** = skema, mesin, impor CSV, izin, dan pemeriksaan pembayaran. **Bagian 2 (terimplementasi, §8.12)** = layar impor, lonceng "belum dicocokkan > 2 hari" dan "selisih belum ditinjau", dan ringkasan notifikasi desktop harian ke Administrator (Alfina) **dan** Finance Manager (Elva). Pencocokan hanyalah **bukti**: tidak ada jurnal, pembayaran, atau invoice yang berubah, dan **selisih pencairan** (4-2100 / 6-1800, #109) **tidak** diautomasi di sini (tetap dibereskan Finance saat pencairan).

1. **Skema (migrasi `20261224000200_integration_settlement_matching`; hanya menambah, tanpa `INSERT`/`UPDATE` data; tanpa kolom atau trigger baru pada tabel lama):** tiga tabel integrasi baru.
   - `integration_settlement_matches` — **satu baris per pembayaran web** (`paymentId` unik, FK `payments` RESTRICT): `externalId`, `midtransOrderId` (= `payment.midtrans.orderId`), `midtransTransactionId`, `expectedAmount` (nominal **bruto** yang di-charge = `amount + serviceFee` = `payment.grossAmount`; pembanding `gross_amount` laporan), `paidAt`, `status` (`BELUM_DICOCOKKAN` | `COCOK` | `SELISIH`), `matchedAt`, `batchId` (berkas yang menetapkan status terakhir), `reasonCode` + `reasonDetail` (SELISIH), `reportAmount`, `settlementDate`. CHECK `…_status_shape` menjaga bentuk di basis data: BELUM tidak membawa bukti apa pun; COCOK membawa waktu + berkas dan tanpa alasan; SELISIH membawa berkas + alasan terstruktur; CHECK `…_reason_known` membatasi alasan pada katalog di bawah.
   - `integration_settlement_batches` — satu baris per **impor** (`fileSha256` **unik**: berkas yang sama tidak diproses dua kali), nama berkas, jumlah baris sah/ditolak/cocok/selisih/dibalik/tak dikenal/sudah cocok/kembar/ambigu, pemetaan kolom yang terdeteksi, daftar galat/peringatan per baris (dipangkas 200), pengguna dan waktu.
   - `integration_settlement_rows` — baris laporan yang sah beserta **hasil pencocokannya** (`COCOK`, `SELISIH`, `SUDAH_COCOK`, `TAK_DIKENAL`, `DUPLIKAT`, `AMBIGU`) dan keterangannya. Berkas dan barisnya **append-only** (trigger pada tabel baru ini; yang boleh berubah hanya status pembayaran di `…_matches`).
2. **Baris pencocokan dibuat di transaksi yang sama dengan pembayarannya** (`recordWebPayment` → `createSettlementMatchTx`, status awal `BELUM_DICOCOKKAN`): pembayaran web, invoice, dan baris pencocokan tercatat bersama atau tidak sama sekali; penolakan bisnis tidak meninggalkan baris; **tidak ada alasan penolakan baru dan tidak ada perubahan bentuk kabel**. Pembayaran web yang dicatat **sebelum** fitur ini (mis. database staging) belum punya baris: dibuatkan otomatis oleh impor, atau `npm run db:settlement-backfill` (tanpa `--apply` hanya melaporkan; aman diulang; yang `externalMeta`-nya tidak lengkap dilewati dan dilaporkan). Pembayaran manual Finance pada invoice web **tidak** punya baris.
3. **Aturan pencocokan** (`lib/integration/settlement-match.ts`, fungsi murni): satu baris laporan dicari per **order id** (`midtrans.orderId`, dibandingkan persis, huruf besar/kecil dibedakan) dan, bila ada kolom id transaksi, harus sama dengan `midtrans.transactionId`. **COCOK** = **semua** baris laporan untuk pembayaran itu sah: status settlement/capture (capture dengan kolom fraud ≠ accept = tidak sah), id transaksi sama, dan nominal bruto **sama persis** (tanpa toleransi — selisih Rp1 pun SELISIH). **SELISIH** = ada baris yang berbeda; satu baris bermasalah cukup (baris settlement yang sah tidak menutupi baris refund pada pembayaran yang sama). Alasan terstruktur (urutan prioritas): `REFUND_CHARGEBACK`, `FRAUD_BUKAN_ACCEPT`, `TRANSAKSI_BERBEDA`, `NOMINAL_BERBEDA` (pesan memuat kedua nominal, selisihnya, dan petunjuk bila nominal laporan = nominal program tanpa biaya layanan), `STATUS_BUKAN_SETTLEMENT` (pending, expire, cancel, deny, …), `STATUS_TIDAK_DIKENAL` (gagal-aman: teks status asing tidak pernah dianggap bukti; **[R7-E5, P7R-3] begitu pula sel status yang KOSONG atau hanya spasi pada berkas yang MEMILIKI kolom status** — baris yang tidak menyatakan statusnya bukan bukti, dan baris lain yang sah tidak menutupinya; berkas **tanpa** kolom status tetap diperlakukan seperti sebelumnya: semua baris dianggap settlement dan berkas diberi peringatan). Baris yang order id-nya **tak dikenal** = **informasi, bukan galat** (`TAK_DIKENAL`; mis. pesanan lain/manual, atau pembayaran web yang belum sampai ke FMS); order id yang cocok **dua** pembayaran web dan tidak dibedakan id transaksi = `AMBIGU` (tidak dicocokkan, tidak ditebak); baris kembar (isi sama) dalam satu berkas = `DUPLIKAT` (hanya yang pertama dihitung).
   **3a. Aturan LENGKET: keputusan dinilai dari semua baris, bukan hanya berkas baru [R7-E1; temuan audit ulang P7R-1; keputusan #113, #121].** Keputusan COCOK/SELISIH per pembayaran dihitung dari **semua baris laporan yang pernah tersimpan untuk pembayaran itu** (`integration_settlement_rows` yang bertaut ke baris pencocokannya, **semua** impor) **ditambah** baris berkas yang sedang diimpor (`decidePaymentWithHistory`; riwayat dimuat `loadSettlementHistory`, teks aman-rumus dikembalikan ke aslinya lewat `restoreFormula`; baris `TAK_DIKENAL`, `AMBIGU`, `DUPLIKAT` tidak bertaut ke pembayaran mana pun sehingga bukan riwayat). Dua alasan bersifat **lengket**: `REFUND_CHARGEBACK` dan `FRAUD_BUKAN_ACCEPT` (uang dikembalikan/ditarik; kartu tidak lolos fraud). Tanpa aturan ini, laporan lama yang diunduh ulang (rentang tumpang tindih, sidik berkas berbeda) hanya memuat baris settlement dan membalik SELISIH menjadi COCOK, padahal uangnya sudah dikembalikan.
   - **Selama ada baris lengket yang belum digantikan, hasilnya SELISIH; ketiadaan baris tidak mengubahnya.** Contoh: settlement 10 Jan → refund 15 Jan → impor ulang rentang 1–10 Jan ⇒ tetap SELISIH `REFUND_CHARGEBACK`; urutan impor terbalik (15 Jan dulu) pun sama — yang menentukan **tanggal baris**, bukan urutan impor.
   - **Hanya baris yang LEBIH BARU yang dapat menggantikannya:** tanggal baris (kolom tanggal berkas, §14c) **strictly lebih akhir** daripada tanggal baris lengket **terakhir**, dan **semua** baris yang lebih baru dari tanggal itu sah (settlement atau capture-accept, nominal bruto sama persis, id transaksi sama). Contoh: challenge 10 Jan → accept 12 Jan ⇒ COCOK (dibalik dan diaudit `status-changed`); settlement bertanggal 20 Jan setelah refund 15 Jan ⇒ COCOK; sebaliknya baris lama yang diimpor belakangan (challenge 10 Jan sesudah accept 12 Jan tersimpan) tidak menurunkan COCOK.
   - **Tanggal sama = bukan lebih baru** (gagal-aman: settlement bertanggal 15 Jan tidak menggantikan refund bertanggal 15 Jan). **Tanggal kosong:** baris lengket tanpa tanggal tidak dapat digantikan oleh apa pun, dan baris tanpa tanggal tidak pernah dihitung lebih baru.
   - **Baris kembar:** isi sama (kunci kembar) **dan** tanggal sama di berbagai berkas dihitung sekali; isi sama dengan tanggal lebih akhir adalah bukti baru. Di dalam satu berkas, kembar tetap `DUPLIKAT` (hanya yang pertama dihitung).
   - **Baris bernominal beda** dan alasan biasa (`NOMINAL_BERBEDA`, `STATUS_BUKAN_SETTLEMENT`, `TRANSAKSI_BERBEDA`, `STATUS_TIDAK_DIKENAL`) **tidak lengket**: tanpa baris lengket, **berkas terakhir yang diimpor menentukan** seperti sebelumnya (berkas koreksi membalik SELISIH menjadi COCOK). Baris bernominal beda yang lebih baru **tidak** menggantikan refund (bukan "menyatakan lain"); refund sebagian (nominal berbeda dari yang dicharge) tetap `REFUND_CHARGEBACK` karena status didahulukan atas nominal.
   - Status pembayaran ditulis dan diaudit **hanya bila hasilnya berubah** (tidak ada penulisan dan audit baru untuk impor ulang yang tidak mengubah apa pun); baris berkas yang diimpor ulang tetap tercatat apa adanya di rincian impor (hasil "COCOK" dengan keterangan bahwa pembayaran berstatus SELISIH karena baris refund berkas X tanggal Y). `integration_settlement_matches` tetap satu baris per pembayaran yang diperbarui di tempat; jejaknya = baris laporan append-only + audit. **Tanpa tabel, kolom, atau trigger baru; bentuk kabel tidak berubah; buku tidak bergeser.**
   - **Risiko terbuka (UAT):** "lebih baru" memakai tanggal yang tertulis di berkas (zona waktu dibuang tanpa konversi). Bila format Midtrans nyata memberi baris refund tanggal yang lebih awal daripada baris settlement-nya, refund dapat tergantikan; **Alfina memeriksa tanggal baris refund pada berkas nyata saat UAT (§14c, P7R-4)**. Pengaman lain: catatan tinjauan Finance (#121). **Mengimpor ulang laporan lama bukan cara membersihkan lonceng** (#121).
4. **Idempotensi dan perubahan status:** berkas dengan isi yang sama (SHA-256 isi; BOM dibuang dan akhir baris dinormalkan, jadi CRLF/BOM tidak membedakan) ditolak `409 FILE_ALREADY_IMPORTED` tanpa mengubah apa pun; impor diserialkan (kunci penasihat) sehingga unggahan serentak berkas yang sama menghasilkan tepat satu impor. Berkas yang **ditolak** (judul tak dikenal, semua baris rusak) **tidak** dicatat, jadi tidak "membakar" hash — versi yang diperbaiki dapat diimpor. Baris laporan yang menguatkan pembayaran yang sudah COCOK = `SUDAH_COCOK` (tidak ada penulisan ulang, tidak ada audit baru). **Pembalikan keputusan tidak diam-diam:** COCOK → SELISIH (mis. laporan baru memuat refund) atau SELISIH → COCOK (berkas koreksi, atau baris yang lebih baru menurut butir 3a) masuk audit `integration.settlement.status-changed` (status, alasan, berkas, baris sebelum/sesudah), terhitung di `changedCount` berkas, dan ditandai di hasil impor. Audit lain: `integration.settlement.matched` / `.mismatch` (satu per pembayaran yang statusnya berubah), `integration.settlement.import` (ringkasan berkas); pelaku = pengguna yang mengimpor.
5. **Impor atomik:** satu transaksi (berkas, baris, status pembayaran, audit); galat di mana pun membatalkan seluruhnya.
6. **Izin `integration:settlement`:** Administrator dan Finance Manager (Staf tidak: `403`). Matriks peran (`role-matrix.test.ts`) dan daftar izin (`finance-misc.test.ts`) diperbarui.
7. **Endpoint** (sesi manusia; `docs/API.md`): `POST /api/integration/settlement/preview` (pratinjau tanpa menyimpan; menandai berkas yang sudah diimpor), `POST …/imports` (impor; `201`), `GET …/imports` (riwayat), `GET …/imports/:id` (rincian + baris; filter `outcome`), `GET …/matches` (pembayaran web + status; filter `status`, `staleOnly` = belum dicocokkan **> 2 hari** sejak tanggal bayar WIB, `q`; ringkasan memuat hitungan per status dan `belumLebihDari2Hari`). CSV dikirim sebagai teks di badan JSON (pola impor rekening koran): `{ "fileName": "...", "text": "..." }`.
8. **Pemeriksaan pembayaran (`payment-checks`, `db:audit-payments`):** pembayaran asal web **tidak lagi otomatis "terbukti"**. `BELUM_DICOCOKKAN` → bukti rekening `EXTERNAL_PENDING` ("belum terbukti — menunggu settlement"), bendera `SETTLEMENT_PENDING`: **peringatan**, bukan temuan terbuka (tidak membuat `needsAttention`); `COCOK` → `EXTERNAL` (terbukti); `SELISIH` → `EXTERNAL_MISMATCH`, bendera `SETTLEMENT_MISMATCH`, **temuan yang harus ditinjau** (`needsAttention`, dihitung di ringkasan `open`). Filter baru `proof=SETTLEMENT` ("Web belum terbukti (settlement)"). **Jalur tutup buku tidak memakai mesin pemeriksaan ini** (dibuktikan tes: layanan tutup buku/kunci buku tidak mengimpornya), sehingga peringatan itu tidak dapat menggagalkan tutup buku; pembayaran non-web tidak berubah sama sekali (tes). `db:reconcile` (invarian buku I-1…I-8) tidak relevan: pencocokan tidak menyentuh buku.
9. **Tes:** unit `settlement-csv.test.ts` (parser), `settlement-match.test.ts` (aturan keputusan); integrasi `integration-settlement-sticky.test.ts` (**R7-E1**, aturan lengket butir 3a: urutan 10 Jan → 15 Jan → ulang 1–10 Jan dan urutan terbalik, penggantian oleh baris lebih baru, tanggal sama/kosong, refund sebagian, fraud challenge → accept, teks berawalan `=`, pratinjau, skenario hitung tangan F1–F3 dengan lonceng/ringkasan halaman, sidik md5 tabel buku identik, dan `db:reconcile` bersih) `integration-settlement-status-empty.test.ts` (**R7-E5**: berkas ber-kolom status dengan sel kosong, hanya spasi, dan baris sah + baris kosong untuk pembayaran yang sama; berkas tanpa kolom status tetap COCOK; koreksi membalik; pratinjau; riwayat membaca penanda dari berkas asal; lonceng, audit, sidik buku) dan `integration-settlement.test.ts` (hitung tangan + SQL langsung: P1 COCOK, P2 SELISIH nominal −Rp10.000, P3 belum muncul, satu baris tak dikenal; idempotensi, pembalikan status + audit, baris kembar/ambigu, berkas rusak, injeksi rumus, pratinjau, pagar basis data, izin, route, sidik jari buku identik sebelum/sesudah), `integration-settlement-payment-checks.test.ts` (pemeriksaan pembayaran, skrip audit/backfill); berkas uji sintetis di `tests/fixtures/settlement-midtrans-sintetis*.csv` (**bukan berkas nyata Midtrans**). Mutan (`scripts/mutation/mutants.json`, 17 mutan `R7-C2-*`): nominal tak dibandingkan, status tak ditulis, refund diabaikan, status asing diterima, id transaksi tak dibandingkan, fraud diabaikan, berkas sama diproses lagi, pembalikan tanpa audit, baris pencocokan tak dibuat saat ingest, baris kembar dihitung dua kali, ambigu ditebak, notasi ilmiah diterima, rumus tak dinetralkan, pembayaran web selalu terbukti, SELISIH bukan temuan, dan dua pagar basis data dimatikan — **semuanya mati oleh assertion**; ditambah 11 mutan `R7-E1-*` untuk aturan lengket (lengket dihapus, hanya baris berkas baru, tanggal terbalik, tanggal sama menggantikan, satu baris sah cukup, baris lengket tanpa tanggal dapat digantikan, fraud/refund tidak lengket, kembar tanpa tanggal, alasan menurut tanggal bukan prioritas, teks riwayat tidak dikembalikan) — **semuanya mati oleh assertion**; ditambah 4 mutan `R7-E5-*` (sel kosong dianggap bukti, penanda kolom status tak pernah/selalu menyala, riwayat dinilai tanpa penanda) — **semuanya mati oleh assertion**.
10. **Layar impor, daftar, lonceng, dan ringkasan harian ada (§8.12). Yang belum dibangun:** jalur **tinjau manual** SELISIH (saat ini SELISIH hanya berubah lewat berkas laporan berikutnya yang memuat bukti sah); **pencocokan ulang otomatis** baris "tak dikenal" bila pembayarannya baru sampai ke FMS sesudah berkas diimpor (mitigasi sekarang: impor laporan yang lebih baru/cakupan lebih luas — baris yang sudah cocok tidak berubah); selisih pencairan (#109).

### 8.12 Realisasi implementasi FMS: layar impor, lonceng, ringkasan harian, dan SOP (paket R7-C2 bagian 2 dan R7-C8; keputusan #113, #107, #117)

Melengkapi §8.11. **Tanpa perubahan bentuk kabel, tanpa tabel atau kolom baru** (angkanya dihitung dari `integration_settlement_matches`; tidak ada kolom atau trigger baru pada tabel lama), **tanpa jurnal**: pencocokan hanya bukti.

**1. Halaman Pencocokan settlement** (`/integration-settlement`; menu **Pencocokan settlement**; izin `integration:settlement` — Administrator pelaksana, Finance Manager cadangan; Staf mendapat `404` pada halaman dan `403` pada API).
- **Empat kartu ringkasan**: belum dicocokkan, belum dicocokkan **lebih dari 2 hari** (terlambat), selisih, cocok — masing-masing tautan ke daftarnya — dan keterangan "laporan terakhir diimpor kapan, oleh siapa, berkas apa".
- **Impor laporan settlement** (tombol di kanan atas): **pilih berkas CSV** (atau tempel isinya) → **Pratinjau** (tidak menyimpan apa pun): hitungan (baris sah, akan menjadi cocok, selisih, tak dikenal, baris ditolak, status dibalik, sudah cocok, kembar, ambigu), kolom yang terdeteksi, daftar baris ditolak, **pembayaran yang statusnya akan berubah** (dengan alasan terstruktur), dan **hasil per baris** (Cocok / Selisih / Sudah cocok / Tak dikenal (informasi) / Ambigu / Baris kembar; filter hasil) → **konfirmasi** (tombol **Impor ke FMS**; bila ada pembalikan keputusan sebelumnya — cocok ↔ selisih — wajib mencentang pernyataan bahwa pembalikan sudah diperiksa) → **hasil tercatat** (ringkasan yang sama + tautan ke rincian impor). Berkas yang isinya **sama persis** dengan yang pernah diimpor ditandai sejak pratinjau dan tombol impor terkunci (server juga menolak `409 FILE_ALREADY_IMPORTED`). Berkas terlalu besar/bukan CSV/judul tak dikenal: pesan galat berbahasa Indonesia, memuat judul kolom yang terbaca bila perlu; tidak ada yang tersimpan.
- **Daftar pembayaran web** menurut status — tab **Belum dicocokkan**, **Selisih**, **Cocok** (dengan hitungan), filter kata kunci (order id, id transaksi, nomor invoice, pelanggan) dan, pada tab Belum dicocokkan, filter **umur** "hanya yang lebih dari 2 hari". Tiap baris menunjukkan waktu dibayar, **umur dalam hari kalender WIB sejak dibayar** (penanda **Terlambat** bila > 2 hari), invoice (tautan) dan pelanggan, order id dan id transaksi Midtrans, nominal bruto yang dicharge dan nominal program. **Detail selisih** tampil terbuka pada tab Selisih: alasan terstruktur, penjelasan (nominal kedua sisi dan selisihnya), tanggal settlement, dan **tindak lanjut** (§8.11 butir 3). Baris Cocok menampilkan waktu cocok, tanggal settlement, dan nominal laporan.
- **Riwayat impor** (tab keempat): satu baris per berkas (waktu, berkas, pengimpor, jumlah baris sah / baru cocok / selisih / tak dikenal / dibalik / ditolak) dengan tautan ke **rincian impor** (`/integration-settlement/imports/:id`): ringkasan, kolom terdeteksi, baris laporan beserta hasil dan keterangannya, filter hasil, paginasi. Catatan impor bersifat tetap (append-only, §8.11).
- Aksesibilitas dan tema: label teks untuk setiap status dan hasil (tidak hanya warna), tabel dengan `caption` dan `scope`, dialog `<dialog>` native (fokus terkunci, Esc menutup), kolom berkas berlabel; token warna yang sama dengan halaman lain (tema terang dan gelap).

**2. Lonceng dan ringkasan harian (#113, #117).** Dua angka dari **satu fungsi** (`countSettlementAttention`; juga dipakai kartu ringkasan halaman): **(a)** pembayaran web `BELUM_DICOCOKKAN` yang umurnya **lebih dari 2 hari kalender WIB** sejak dibayar (tepat 2 hari belum dihitung; waktu bayar tak diketahui tidak pernah dihitung terlambat); **(b)** pembayaran web berstatus `SELISIH`.
- **Lonceng** (in-app; dihitung dari data setiap kali dibuka, mengikuti pola lonceng lain): butir `settlement-unmatched` "**N pembayaran web belum dicocokkan lebih dari 2 hari**" (nada kuning; tautan ke tab Belum dicocokkan dengan filter umur) dan `settlement-mismatch` "**N selisih settlement belum ditinjau**" (nada merah; tautan ke tab Selisih). **Butir bernilai 0 tidak tampil** — lonceng hilang sendiri saat bersih, tanpa tombol "tandai selesai".
- **Notifikasi desktop harian** (kategori `integration.settlement`, "Pencocokan settlement Midtrans (ringkasan harian)"; hanya bila kunci VAPID terpasang): **satu ringkasan per hari kerja** setelah jam ringkasan (`PUSH_DIGEST_HOUR`, sama dengan ringkasan jatuh tempo), memuat kedua angka, hanya bila salah satunya > 0 (**hari yang bersih tidak mengirim apa pun**); kunci unik per hari — dipanggil berulang tidak menggandakan. Berjalan di pengirim latar belakang yang sama dengan ringkasan jatuh tempo (`push-dispatcher.ts`); tidak ada pekerjaan terjadwal baru dan tidak ada tabel baru.
- **Penerima = izin, bukan nama orang**: pengguna **aktif** pemegang izin `integration:settlement` — **Administrator (Alfina Nur Atika, pelaksana)** dan **Finance Manager (Elva Aditya, cadangan)** — yang tidak mematikan kategorinya dan punya perangkat. **Pengguna sistem integrasi** (`isSystem`, berperan Finance Manager) **tidak pernah menerima**; Staf tidak punya izinnya. Ganti orang = ganti pemegang peran, tanpa mengubah kode.

**3. Yang sengaja tidak dibangun** (di luar instruksi; tercatat agar jujur): **status "sudah ditinjau"** untuk SELISIH — butir "selisih settlement belum ditinjau" = jumlah pembayaran berstatus SELISIH, dan hilang hanya bila laporan berikutnya membalikkannya menjadi COCOK (usulan: tanda "ditinjau + catatan" butuh keputusan dan tabel; diajukan sebagai usulan W-5 di [`USULAN-KEPUTUSAN.md`](USULAN-KEPUTUSAN.md) pada tinjauan adversarial tahap R, menunggu CEO); **jurnal otomatis** pencairan/selisih (#109) dan **ekspor baru**; **filter "Sumber = Web" pada daftar Invoice** — filter Sumber yang ada hanya pada halaman **Pelanggan** (`source=web`); daftar Invoice tidak memilikinya (usulan; tidak dibangun, lihat SOP mingguan).

**4. SOP (prosedur tertulis; syarat go-live #107).** Pelaksana harian **Alfina Nur Atika** (Administrator), cadangan **Elva Aditya** (Finance Manager) — kedua peran dapat mengimpor, dan impor diserialkan (kunci) sehingga tidak saling menimpa; berkas yang sama tidak dapat diimpor dua kali.
- **Harian (hari kerja):** (1) di dashboard Midtrans ekspor laporan settlement (CSV) untuk rentang sejak impor terakhir; **boleh tumpang tindih** — baris yang sudah cocok tidak berubah, dan refund/chargeback atau fraud yang sudah tercatat **tidak hilang** karena laporan yang lebih lama (aturan lengket, §8.11 butir 3a; mengimpor ulang laporan lama **bukan** cara membersihkan lonceng); **jangan membuka lalu menyimpan ulang di spreadsheet** (merusak id dan angka); (2) FMS → **Pencocokan settlement** → **Impor laporan settlement** → pilih berkas → **Pratinjau**: pastikan kolom **Order ID** dan **Nominal bruto** terdeteksi benar, baca baris ditolak, selisih, dan pembalikan → **Impor ke FMS**; (3) tab **Selisih**: baca alasan dan tindak lanjut, selesaikan di dashboard Midtrans, impor laporan koreksi bila perlu; (4) tab **Belum dicocokkan**, terutama yang **Terlambat**: periksa di dashboard Midtrans — bila memang tidak settlement, pembayaran itu **belum terbukti** (jangan dianggap uang diterima); laporkan ke penanggung jawab sisi website (CEO, #106); (5) buka **Pengecualian integrasi** dan tangani (peninjau harian yang sama, #107, #117); (6) lonceng settlement dan lonceng pengecualian **bersih = selesai hari itu**. Baris "Tak dikenal (informasi)" bukan galat. Pencairan Midtrans ke BCA tetap dicatat Finance sebagai Transfer (#108) dan selisih pencairan menurut #109 — di luar halaman ini.
- **Berhalangan (#117):** Elva Aditya menjalankan langkah harian di atas; keduanya menerima lonceng dan ringkasan yang sama. Tidak ada serah-terima di sistem; cukup berkomunikasi.
- **Mingguan (Finance Manager, syarat #107 butir 2):** tinjau daftar **invoice otomatis** pekan lalu — gunakan **Pencocokan settlement** (tiga tab; setiap baris bertaut ke invoicenya; urut terlama dibayar) dan **Pelanggan → Sumber = Web**; periksa nominal, nama program, jatuh tempo (termin), dan beberapa PDF; cocokkan jumlah dengan dashboard Midtrans. Sistem **tidak** menyimpan tanda "sudah ditinjau": catat hasil tinjauan mingguan di catatan kerja Finance. (Filter Sumber = Web pada daftar Invoice belum ada; usulan, tidak dibangun.)
- **Sebelum tutup buku (syarat #107 butir 3):** kotak **Pengecualian integrasi** harus **bersih** (tab Menunggu penanganan = 0; yang ditangani di luar jalur otomatis ditandai selesai beserta alasannya); tidak ada **Selisih** yang belum dijelaskan dan tidak ada **Belum dicocokkan > 2 hari** yang belum ditelusuri. Pemeriksaan tutup periode hanya memberi butir **PERINGATAN** (WI-9; keputusan #116 menyetujui peringatan, bukan pemblokiran) — **jangan diakui begitu saja**: kebijakan #107(3) meminta kotaknya bersih, jadi kepatuhannya bergantung pada prosedur ini.

**5. Tes:** integrasi `integration-settlement-notify.test.ts` (lonceng: penerima benar, Staf tidak, ambang 2 hari hitung tangan termasuk batas tepat 2 hari dan batas tengah malam WIB vs UTC, hilang saat bersih; ringkasan harian: penerima Administrator + Finance Manager saja, pengguna sistem tersaring, isi hitung tangan, sekali per hari, akhir pekan/sebelum jam, hanya-selisih, opt-out, hilang saat bersih), `integration-settlement-page.test.ts` (halaman, tab, umur, detail selisih, riwayat, rincian impor, izin, paginasi); unit `push.test.ts` (katalog); matriks peran dan menu (`role-matrix.test.ts`, `finance-misc.test.ts`, `ui-helpers.test.ts`); E2E `integration-settlement.spec.ts` (unggah CSV sintetis → pratinjau → impor → daftar → rincian → berkas koreksi membalik selisih → lonceng → Staf 404/403; `rbac.spec.ts` dan `ui-theme-dashboard.spec.ts` diperbarui untuk menu baru). Mutan `R7-C2b-*` (9; `scripts/mutation/mutants.json`): ambang `>=`, umur memakai UTC, selisih tak dihitung, izin lonceng diabaikan, kunci harian dimatikan, akhir pekan, ringkasan saat bersih, filter pengguna sistem dimatikan, filter umur halaman diabaikan — **semuanya mati oleh assertion**.

## 9. Tanggung jawab web utama (`web-trilogika-utama`)

> **Terimplementasi** di repositori web dan terbukti selaras dengan FMS lewat uji lintas sistem X1 (§15b butir 39–41). Butir di bawah tetap menjadi tanggung jawab yang disepakati; nama dan rincian yang berbeda dari usulan awal dicatat di §15b butir 39 (teks di bawah sudah disesuaikan).
> **[v1.2]** Perubahan sisi web untuk v1.2 (meneruskan `fraud_status`, alasan lokal untuk `capture` yang fraud status-nya tidak diketahui, katalog 18 alasan) dikerjakan terpisah di repositori web (commit `f2e5581` dan `f7b49cf`); itu bukan bagian PR #7. Uji lintas sistem HTTP untuk v1.2 sudah dijalankan pada tahap X2 dan hasilnya tercatat di §15c butir 52; bukti webhook server Midtrans (#105) belum ada.

1. **Pemicu**: pada `PembayaranService::catatDariMidtrans`, tulis satu baris **outbox** `fms_outbox` (`event_id` = `externalId`, `payload` beku sebagai string JSON, `status_sinkron`, `percobaan`, `next_attempt_at`, `alasan`, `pesan_terakhir`). Web menulisnya **di dalam transaksi yang sama** dengan baris buku pembayaran (bukan `DB::afterCommit`: tidak ada celah crash antara commit dan callback; kegagalan menulis outbox tidak membatalkan pencatatan uang dan dipulihkan `fms:cocokkan-outbox`). Tidak pernah memanggil FMS di dalam transaksi webhook.
2. **Pengirim**: command terjadwal (cron `schedule:run` sudah ada; `QUEUE_CONNECTION=sync` sehingga **tidak** memakai worker antrean) mengambil baris jatuh tempo, memanggil FMS (klien HMAC), menerapkan aturan retry §7. Kunci idempotensi `wp:<externalId>`; kirim ulang manual `wp:<externalId>:r<n>`.
3. **Filter kelayakan** (di web, sebelum menulis outbox): `sumber=midtrans`, status dibayar, bukan gratis/manual/migrasi, `dibayar_at ≥ FMS_GO_LIVE_DATE` (00:00 WIB), `void` kosong. Pendaftaran tanpa email valid tidak dikirim (§14-3).
4. **Email** (`Mailable` baru, kirim hanya **setelah** FMS merespons sukses **dan** PDF terambil): lampiran PDF; subjek/teks berbeda untuk DP vs lunas (pilih menurut `documentType` pada respons PDF, bukan menurut `kind`); penanda `invoice_email_sent_at` per event (cegah email ganda); kegagalan email di-retry terpisah dari pengiriman FMS.
5. **Visibilitas admin**: panel pendaftaran menampilkan status "invoice terbit / tertunda / gagal (alasan)" + tombol "Kirim ulang".
6. **Konfigurasi `.env` web**: `FMS_ENABLED` (bawaan `false`), `FMS_BASE_URL` (origin tanpa path; produksi wajib https), `FMS_KEY_ID`, `FMS_SECRET`, `FMS_GO_LIVE_DATE` (tanggal `YYYY-MM-DD` zona WIB, harus **sama** dengan go-live kredensial di FMS; kosong = fitur mati) dan `FMS_EMAIL_ENABLED` (bawaan `false`). Rahasia tidak di repo. Nama variabel yang benar adalah `FMS_GO_LIVE_DATE`: variabel lain (mis. `FMS_GO_LIVE_AT` pada usulan awal) tidak dibaca web dan membuat fitur diam-diam tetap mati.
7. **Data pribadi**: kirim hanya field di §5.1; log tidak boleh memuat badan permintaan lengkap.
8. **FMS tidak memanggil balik web.** Setelah Finance berhasil menekan **Proses ulang**, outbox web masih `GAGAL` sampai web mengirim ulang (kunci baru → `200`) atau mengecek `GET …/{orderId}`; admin web diberi tahu oleh Finance (di luar sistem) atau web memeriksa berkala event yang `GAGAL`.
9. **Jadwal program [v1.1]**: kirim `program.scheduleStart` / `scheduleEnd` sebagai **tanggal kalender WIB** (`YYYY-MM-DD`) yang diturunkan dari `start_time` / `end_time` (datetime) di zona Asia/Jakarta — jangan memotong string UTC (salah zona = salah satu hari pengakuan pendapatan). Kirim **keduanya atau tidak sama sekali**; `end_time` kosong → jangan kirim jadwal (satu sisi dianggap tidak lengkap, bukan satu hari). **Program berjadwal pada era akrual wajib mengirim jadwalnya.** **Hilangkan jadwal self-paced:** program belajar mandiri (mis. jadwal bawaan LMS yang berentang sekitar 10 tahun, atau rentang apa pun > 366 hari inklusif) dikirim **tanpa** jadwal — FMS menganggap rentang > 366 hari sebagai tidak ada jadwal dan tidak memotongnya (§5.1, §6).
10. **Penanganan alasan baru [v1.1]**: `PROGRAM_PERIOD_REQUIRED`, `PROGRAM_PERIOD_INVALID`, dan `SETTLED_BY_CREDIT_NOTE` = **permanen** → tandai event `GAGAL`, **berhenti retry otomatis**, tampilkan `reason` ke admin web. Setelah penyebabnya diperbaiki (jadwal dibetulkan di web; atau Finance menandai produk "diakui saat terbit" lalu **Proses ulang**; atau Finance menangani nota kredit), **"Kirim ulang"** memakai **`Idempotency-Key` baru** (`wp:<externalId>:r<n>`) dengan badan yang sudah diperbaiki. `reason` apa pun yang tidak dikenal web diperlakukan sama (`4xx` permanen).
11. **Status dan sisa tagihan [v1.1]**: tampilkan sisa tagihan dari `invoice.payable` dan status "selesai (nota kredit)" dari `invoice.settledByCreditNote` — **jangan** menyimpulkan "belum dibayar" dari `balance` atau `paymentStatus` saja (nota kredit tidak mengubah keduanya). `payments[].refunded` menunjukkan uang yang sudah dikembalikan.
12. **Perubahan jadwal setelah invoice terbit [v1.1] (WI-8)**: mengubah jadwal di web setelah invoice terbit **tidak** disinkronkan otomatis pada fase 1 — event berikutnya untuk `orderId` yang sama tidak mengubah invoice (§6 langkah 10). **[v1.2, R7-C7(c)]** Event berikutnya (atau kiriman ulang `externalId` yang sama) yang membawa jadwal baru itu **ditolak `REGISTRATION_MISMATCH`** (permanen: web menandai event `GAGAL`, tanpa retry otomatis). Pembayaran pertama sudah tercatat di FMS; untuk event yang ditolak, Finance mencatat pembayarannya manual pada invoice pesanan (menu Pembayaran) lalu klik **Tandai selesai** di Pengecualian. Admin web memberi tahu Finance, dan Finance mengubahnya manual di FMS lewat **Ubah jadwal** pada invoice (§16).
13. **Status kartu dan fraud [v1.2, #113] — WAJIB diubah di web sebelum go-live.** Web **wajib** mengirim `payment.midtrans.fraudStatus` = nilai `fraud_status` Midtrans (apa adanya: `accept`, `challenge`, atau `deny`) untuk **setiap** kiriman, dan **wajib** `accept` bila `transactionStatus = "capture"`. Praktisnya: (a) isi `fraudStatus` dari `fraud_status` pada data transaksi yang sudah web verifikasi ke Midtrans — **jangan** mengisinya dengan nilai bawaan `accept` bila Midtrans tidak mengirimnya (FMS sengaja menolak `capture` tanpa `fraudStatus`; pada kode web sebelum v1.2, `fraud_status` kosong dibaca sebagai `accept`, dan itu tidak boleh dikirim ke FMS); (b) `capture` dengan `challenge` **tidak dikirim** ke FMS — tahan sampai Midtrans memutuskan, lalu kirim `capture` + `accept` atau `settlement`; `deny` bukan pembayaran dan tidak dikirim; (c) `FRAUD_NOT_ACCEPTED` = **permanen** (`GAGAL`, berhenti retry otomatis, tampilkan `reason` ke admin web); setelah Midtrans menyetujui, **Kirim ulang** dengan **`externalId` yang sama** dan **`Idempotency-Key` baru** (`wp:<externalId>:r<n>`) — kiriman itu berhasil dan menutup baris Pengecualiannya. Tidak ada perubahan lain pada kabel; `settlement` tanpa `fraudStatus` tetap sah.
14. **Profil pajak FMS [v1.2, #110]**: web **tidak** mengirim PPN (kontrak mengasumsikan lembaga non-PKP) dan tidak perlu mengubah apa pun untuk `TAX_PROFILE_MISMATCH`. Respons itu berarti pengaturan perusahaan **di FMS** berstatus PKP: perlakukan sebagai **permanen** (event `GAGAL`, berhenti retry otomatis, tampilkan `reason` ke admin web). Finance/Administrator mengoreksi profil pajak di FMS lalu menekan **Proses ulang**; setelah itu **Kirim ulang** (kunci baru `wp:<externalId>:r<n>`) dijawab `200`. Bila lembaga memang sudah PKP, integrasi harus dihentikan sampai ada keputusan baru dan versi kontrak baru (PPN).

---

## 10. Contoh skenario (pembukuan dua buku: kas dan akrual)

*(v1.1 mengoreksi v1.0, yang hanya menguraikan buku kas.)* Harga program 3.500.000, diskon 250.000 → total 3.250.000. Program berjadwal **15–19 Feb 2027** (5 hari kalender); kiriman memuat `scheduleStart = 2027-02-15` dan `scheduleEnd = 2027-02-19`. Tanggal invoice 10 Jan 2027 ≥ `S` (2027-01-01) sehingga ini **era akrual**; tanpa pajak. Kolom "Buku kas" = laporan manajemen internal; "Buku akrual" = laporan resmi. "Midtrans" = akun kas/bank "Midtrans (dalam penyelesaian)".

| Peristiwa | Panggilan | Invoice FMS | Buku kas | Buku akrual (resmi) |
|-----------|-----------|-------------|----------|---------------------|
| 10 Jan: DP 1.000.000 via transfer (fee 4.440) | `POST` `kind=dp, amount=1.000.000` | terbit `00457`; total 3.250.000; terbayar 1.000.000; sisa 2.250.000; `PARTIAL`; baris berperiode 15–19 Feb 2027 | `Dr Midtrans 1.000.000 / Cr 4-1100 1.000.000` | **terbit:** `Dr 1-1300 3.250.000 / Cr 2-1300 3.250.000` (porsi hari program ≤ 10 Jan = 0). **bayar:** `Dr Midtrans 1.000.000 / Cr 1-1300 1.000.000` |
| Web kirim email **invoice** (PDF "Sisa Tagihan 2.250.000") | `GET …/pdf` | — | — | — |
| 5 Feb: peserta melunasi (online / admin catat manual di web) | **fase 2** `kind=pelunasan` (saat ini `422 KIND_NOT_SUPPORTED`; Finance mencatat manual di FMS pada invoice yang sama — menu Pembayaran — lalu menandai pengecualian selesai) | `PAID` → dokumen jadi **KWITANSI** | `Dr akun terkait / Cr 4-1100 2.250.000` | `Dr akun terkait / Cr 1-1300 2.250.000` (piutang lunas; pendapatan belum bertambah) |
| 19 Feb: akhir program | _bukan API_ | — | tidak ada jurnal | `Dr 2-1300 3.250.000 / Cr 4-1100 3.250.000` (pengakuan akhir segmen; kelima hari program ada di Februari) |
| Pembayaran penuh sekaligus 3.250.000 (QRIS) pada 10 Jan | `POST` `kind=penuh` | terbit & langsung `PAID` → KWITANSI | `Dr Midtrans 3.250.000 / Cr 4-1100 3.250.000` | **terbit:** `Dr 1-1300 / Cr 2-1300` 3.250.000. **bayar:** `Dr Midtrans / Cr 1-1300` 3.250.000. **19 Feb:** `Dr 2-1300 / Cr 4-1100` 3.250.000 |
| Buku bulan itu sudah ditutup (kas, atau akrual — keduanya dijawab sama) lalu pembayaran masuk | `POST` → `409 BOOKS_CLOSED` | belum ada | belum ada → Pengecualian; Finance membuka periode lalu **Proses ulang** | idem |
| Era akrual, **jadwal tidak dikirim**, produk bukan "diakui saat terbit" **[v1.1]** | `POST` → `422 PROGRAM_PERIOD_REQUIRED` | belum ada | belum ada → Pengecualian | Setelah Administrator/Finance Manager menandai produk "diakui saat terbit" lalu **Proses ulang**: terbit `Dr 1-1300 3.250.000 / Cr 4-1100 3.250.000` (diakui penuh saat terbit). Alternatif: web kirim ulang dengan jadwal (kunci baru) → pengakuan per hari seperti baris pertama |
| 12 Jan: Midtrans mencairkan ke BCA (hasil bersih) | _bukan API_ — Finance, **fase 3** | — | Transfer Midtrans → BCA; selisih fee vs biaya layanan dibereskan lewat entri kas pada akun Midtrans (mis. 4-2100 bila lebih, 6-1800 bila kurang) sebelum transfer | idem (transfer antar akun tidak mengubah laba) |

### 10.1 Contoh hitung tangan (DP pada 10 Jan 2027, tanpa pelunasan)

Harga 3.500.000 − diskon 250.000 = **3.250.000**; DP **1.000.000**; piutang = 3.250.000 − 1.000.000 = **2.250.000**; program 15–19 Feb 2027 = 5 hari, seluruhnya di Februari, sehingga seluruh nilai diakui sebagai satu segmen pada 19 Feb. Biaya layanan Midtrans (4.440) tidak dibukukan (butir 3 di §1; keputusan #109).

| Saldo per tanggal | 1-1300 Piutang Usaha | 2-1300 Pendapatan Diterima di Muka | 4-1100 Pendapatan Jasa | Akun Midtrans |
|---|---:|---:|---:|---:|
| 10 Jan s.d. 18 Feb 2027 | 2.250.000 | 3.250.000 | 0 | 1.000.000 |
| 19 Feb s.d. 28 Feb 2027 | 2.250.000 | 0 | 3.250.000 | 1.000.000 |

Laba pada 10 Jan: **buku kas = 1.000.000** (uang masuk), **buku akrual = 0** (program belum berjalan). Laba Februari: buku akrual 3.250.000. Bila sisa 2.250.000 dilunasi 5 Feb, buku kas memuat 2.250.000 pada Februari; totalnya sama (3.250.000), **waktunya berbeda**.

### 10.2 Variasi yang ditangani mesin akrual (tanpa perlakuan khusus di kontrak)

- **Dibayar setelah program selesai** (mis. invoice 20 Feb untuk program 15–19 Feb): seluruh hari program ≤ tanggal invoice, jadi saat terbit `Dr 1-1300 3.250.000 / Cr 4-1100 3.250.000` sekaligus; tidak ada saldo 2-1300.
- **Program lintas bulan** (28 Feb–3 Mar 2027 = 4 hari; invoice 10 Jan): pada 28 Feb diakui ⌊3.250.000 × 1 ÷ 4⌋ = **812.500**; pada 3 Mar sisanya **2.437.500**.
- **Era kas** (tanggal invoice < `S`): hanya buku kas yang bergerak saat invoice terbit/dibayar; di buku akrual invoice itu masuk saldo awal per `S` (§6).

### 10.3 Catatan untuk Finance (WI-11): laba kas dan laba akrual berbeda

Laporan **resmi** (bank, mitra, tender) memakai basis **akrual** (keputusan #69). Pembayaran web **tidak menjadi pendapatan akrual sampai program berjalan**: sejak invoice terbit hingga program berjalan, nilai invoice berada di 2-1300 (Pendapatan Diterima di Muka; bagian yang belum dibayar tercatat juga sebagai piutang di 1-1300) dan baru pindah ke 4-1100 saat program dilaksanakan. Karena itu uang peserta sudah masuk akun Midtrans tetapi "pendapatan" laporan resmi bulan itu masih 0 — itu **bukan** pembayaran yang hilang. Laporan manajemen basis kas tetap menampilkan pendapatan saat uang diterima. Hal ini dijelaskan kepada Finance lewat panduan dan checklist go-live (§11).

---

## 11. Prasyarat go-live (checklist)

Langkah nyata di FMS (peran dalam kurung). Ikuti urutannya; checklist kesiapan di **Pengaturan → Integrasi** (langkah 6) menunjukkan yang masih kurang.

> **[R7-C8] Checklist ini menyatakan SYARAT, bukan tanggal.** Tanggal go-live **tidak** ditetapkan di dokumen ini; ia ditetapkan CEO/Administrator setelah semua butir di bawah terpenuhi dan diisi sebagai **Tanggal go-live** kredensial. Bila salah satu syarat #107 (pencocokan harian, tinjauan mingguan, kotak Pengecualian bersih) belum berjalan, **integrasi tidak go-live** (#107).

- [ ] **[#104] Urutan waktu** (CEO + Administrator + Finance Manager): go-live **setelah tutup buku akrual Januari 2027 selesai** dan **PR #6 (buku akrual) terpasang di produksi** — paling cepat Februari 2027 — dan **tidak bersamaan dengan bulan pertama buku akrual**. Merge PR #7 mengikuti #98 (review manusia Elva Aditya dan Alfina Nur Atika, audit ulang, CI GitHub hijau, staging dan UAT sendiri); pembekuan perubahan 23 Des 2026 – 5 Jan 2027 tidak dilanggar (akun Midtrans dibuat dengan tanggal saldo awal ≥ 1 Jan 2027, lihat butir akun kas di bawah).
- [ ] **[#106] Penanggung jawab sisi website = CEO (Fawwaz Chaidir)**: perbaikan sisi web, uji bersama, dan bukti #105 berada di tangannya; setiap penolakan permanen yang berasal dari web (mis. `FRAUD_NOT_ACCEPTED`, `REGISTRATION_MISMATCH`) dieskalasi kepadanya.
- [ ] **[#105] Bukti webhook server Midtrans di staging** (CEO/tim web menyiapkan; **Administrator — Alfina Nur Atika — menyaksikan**): **sebelum go-live**, tunjukkan bahwa status bayar yang dikirim web ke FMS **berasal dari webhook server Midtrans** (notifikasi HTTP dari server Midtrans ke endpoint notifikasi web, diverifikasi tanda tangannya), **bukan hanya** dari callback/redirect browser peserta. Langkah uji: (1) di sandbox Midtrans buat transaksi uji dengan **browser ditutup sebelum redirect** (atau callback browser diblokir) — pembayaran **tetap** harus sampai ke FMS lewat webhook; (2) tunjukkan log webhook yang diterima server web (waktu, order id, status) dan baris outbox web yang terbentuk karenanya; (3) tunjukkan di FMS (staging) invoice dan pembayaran yang lahir dari event itu dengan `externalId` sama; (4) uji **transaksi `capture` dengan `fraud_status` selain `accept`**: harus berhenti di Pengecualian `FRAUD_NOT_ACCEPTED` (#113). Hasilnya dicatat tertulis (tanggal, penguji, saksi) dan **tidak diparaf atas nama orang lain**.

- [x] **[v1.1] Implementasi era akrual sudah mendarat dan teruji** (tim teknis): kepala dokumen ini menyatakan era akrual "terimplementasi" (tahap FA1). Jalankan juga skenario §17.6b di staging sebelum go-live.
- [x] **Keputusan CEO atas butir integrasi sudah tercatat resmi dan bernomor di `BUSINESS-DECISIONS.md`: #104–#117** (dijawab CEO 21 Des 2026, dicatat sesi audit; pemetaan di §1.1): WI-1 = #115; WI-2 digantikan #104 (§14b). Syarat go-live baru dari keputusan itu (#104 jadwal, #105 bukti webhook server Midtrans, #107 syarat bersyarat, #113 pencocokan harian) ditambahkan ke checklist ini oleh paket R7-C8 (`INSTRUKSI-PERBAIKAN-PR7.md`).
- [ ] **Server** (tim teknis): `APP_TIMEZONE=Asia/Jakarta` (atau kosong; **tidak dapat diubah**, keputusan #99/B-17 — aplikasi menolak start dengan zona lain; tanggal invoice dan pembayaran dari web = tanggal `paidAt` di zona ini); `INTEGRATION_MASTER_KEY` terpasang (`docs/INTEGRATION.md` §1); `TRUST_PROXY` benar bila memakai daftar IP; kunci VAPID terpasang bila notifikasi desktop pengecualian diinginkan (`npm run push:keys`); jam server akurat (NTP).
- [ ] **Akun bagan akun untuk Midtrans** (Administrator): **Pengaturan → Keuangan → Bagan akun → Tambah akun** — kode aset yang belum dipakai (mis. `1-1210`), nama "Midtrans (dalam penyelesaian)", jenis **Aset**, dan **hilangkan centang** "Dapat dipilih pada pencatatan kas manual" (akun yang dapat dipilih manual ditolak sebagai akun kas/bank).
- [ ] **Akun kas/bank Midtrans — akun BARU KHUSUS** (Administrator): **Pengaturan → Keuangan → Akun kas & bank → Tambah akun** — nama "Midtrans (dalam penyelesaian)", jenis Bank, akun bagan akun tadi, **saldo awal 0**, tanggal saldo awal **sebelum** tanggal go-live (ketat; bukan di periode yang sudah ditutup). **[v1.1] Keputusan #104 (menggantikan ~~WI-2~~, §8.5):** tanggal saldo awal akun **≥ 2027-01-01**, di luar pembekuan 23 Des 2026 – 5 Jan 2027; go-live sesudah tutup buku Januari 2027 (paling cepat Februari 2027). ~~Buat sebelum Desember 2026 ditutup dengan tanggal saldo awal ≤ 2026-12-31.~~ **#108:** ini adalah akun penampung — pembayaran web wajib masuk akun ini; sistem **menolak** rekening bank biasa sebagai akun penerima (v1.2, R7-C4). **[R7-E2, P7R-2]** Buat akun ini **baru** (saldo awal 0 bertanggal ≥ 2027-01-01, #104) dan **jangan mencatat transaksi apa pun ke akun itu sebelum langkah penandaan di bawah**: sistem menolak menandai akun yang sudah punya pembayaran, entri kas, transfer, saldo awal ≠ 0, atau impor rekening koran (rekening BCA operasional tidak dapat dijadikan akun penampung).
- [ ] **[v1.2, #108] Akun ditetapkan sebagai akun penampung** (Administrator): **Pengaturan → Integrasi → Akun penampung payment gateway → Tetapkan akun penampung** — pilih akun "Midtrans (dalam penyelesaian)" (hanya akun yang menampung dana dalam penyelesaian Midtrans; **bukan** rekening bank operasional seperti BCA). **[R7-E2]** Penandaan **ditolak** (`409`, pesan menyebut jenis jejaknya) bila akun itu sudah punya transaksi atau saldo awal ≠ 0; akun baru yang kosong diterima. Tanpa langkah ini akun tidak muncul sebagai pilihan **Akun penerima pembayaran** pada kredensial. Pencairan Midtrans ke BCA dicatat Finance sebagai **Transfer** (#108); selisih pencairan: lebih → 4-2100, kurang → 6-1800 (#109).
- [ ] **[v1.2] Profil pajak non-PKP** (Administrator): **Pajak → Ubah profil pajak** — kotak "Perusahaan adalah Pengusaha Kena Pajak (PKP)" **tidak dicentang** (keputusan #110: lembaga non-PKP; **status non-PKP sudah dikonfirmasi konsultan pajak (Nur Sahbir Khan) — menurut CEO, 21 Des 2026**). **Pengaman produksi:** pengaturan perusahaan **produksi** wajib `isPkp = false` — periksa sebelum go-live; **bukti konfirmasi konsultan pajak dilampirkan tertulis bersama pengesahan 15 Jan 2027 (#96, catatan #110)**; pemeriksaan PPN inklusif produksi (#84) tetap dijalankan sebelum deploy 6 Jan. Bila dicentang, **setiap pesanan web baru ditolak** `TAX_PROFILE_MISMATCH` dan menumpuk di Pengecualian. Pengaturan ini tidak tampil pada checklist kesiapan di Pengaturan → Integrasi; periksa manual.
- [ ] **Penomoran invoice dikonfirmasi** (Administrator): **Pengaturan → Penomoran invoice** → aktivasi penomoran (kalau tidak, setiap event ditolak `NUMBERING_NOT_CONFIRMED`).
- [ ] **Pengaturan perusahaan _disimpan_ sebelum invoice otomatis pertama** (Administrator): **Pengaturan → Perusahaan & dokumen** — identitas, penandatangan, **logo, cap, dan tanda tangan**, catatan pembayaran default, footer. **Peringatan snapshot:** gambar dan teks ini diambil sebagai snapshot **saat invoice terbit** dan invoice yang sudah terbit **tidak dapat diperbaiki** — invoice otomatis pertama yang terbit tanpa cap/tanda tangan akan selamanya tanpa keduanya. Periksa PDF contoh (pratinjau draft) lebih dulu.
- [ ] **Rekening bank di PDF** (Administrator): **Pengaturan → Rekening bank** — rekening **default yang aktif** (BCA lembaga) adalah yang tercetak di blok "Transfer Via" pada invoice otomatis (§14-4); tidak ada catatan pembayaran khusus integrasi.
- [ ] **Kredensial dibuat** (Administrator): **Pengaturan → Integrasi → Buat kredensial** — nama "Web Utama — pembayaran peserta", scope `participant-payments:write` **dan** `participant-payments:read`, IP allowlist = IP server web utama, **Akun penerima pembayaran** = akun Midtrans tadi (**akun penampung**, #108), **Tanggal go-live dibiarkan KOSONG di produksi sampai butir terakhir checklist ini** (selama kosong, pembayaran dari web ditolak `ACCOUNT_NOT_CONFIGURED` sehingga tidak ada yang tercatat; di staging untuk uji, §17.1, isi tanggal kemarin atau hari ini). **[v1.2] Termin pembayaran invoice** (opsional; kosong = bawaan Pengaturan perusahaan — periksa nilainya di Pengaturan → Perusahaan & dokumen → Ketentuan pembayaran default sebelum go-live: itulah jangka waktu pelunasan yang tertera di invoice DP otomatis). Salin **Key ID** dan **Rahasia** (tampil sekali) ke `.env` web (`FMS_KEY_ID`, `FMS_SECRET`). **[v1.2]** Butir **Kesiapan penerimaan pembayaran** (akun penerima dipilih · akun penerima = akun penampung · go-live terisi · penomoran terkonfirmasi · buku belum ditutup sejak go-live) harus hijau semuanya pada butir terakhir; "go-live terisi" sengaja kuning sampai saat itu.
- [ ] **[v1.1] Kebijakan pengakuan pendapatan per produk diputuskan** (akuntan, Finance Manager, Administrator) — sebelum go-live, untuk setiap program yang akan dijual online: program **berjadwal** → web wajib mengirim jadwal (§9 butir 9); program **tanpa jadwal / belajar mandiri** → putuskan apakah pendapatannya diakui saat terbit. Bila ya, **Administrator membuat produk `WEB-<id>`** (kode `WEB-` + id program di web; nama, satuan "Peserta", tanpa pajak) **dan menandainya "Bukan program — diakui saat invoice terbit"** (Produk → Pengakuan pendapatan, izin `revenue:reschedule`) **sebelum** pesanan pertama; pembaruan produk oleh web tidak menimpa penanda itu. Tanpa keputusan, pesanan program itu masuk Pengecualian `PROGRAM_PERIOD_REQUIRED` (sengaja; keputusan #115, §6 WI-1) — produknya tetap tersimpan sehingga dapat ditandai kemudian lalu di-**Proses ulang**.
- [ ] **[v1.2, R7-C7(b), R7-E6] Tidak ada produk berawalan `WEB-` buatan manusia — WAJIB KOSONG sebelum go-live; langkah PRA-DEPLOY** (Administrator, **sebelum deploy PR #7** dan diulang sebelum go-live): jalankan skrip hanya-baca **`scripts/sql/pra-deploy-produk-web.sql`** pada produksi (`psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-produk-web.sql`; kueri `products.code ~ '^WEB-[0-9]+$'` yang **tidak** punya audit `product.create` oleh pengguna sistem integrasi) — daftar bagian 1 **harus kosong**. Setelah aturan pencadangan berlaku tidak ada produk baru berawalan `WEB-` yang dapat dibuat manusia, dan kode `WEB-<angka>` yang sudah ada terkunci, tetapi produk **lama** berkode `WEB-<id program>` yang bukan buatan integrasi akan "diambil alih" integrasi (nama dan harga default ditimpa; temuan audit ulang P7R-5). Bila ada baris, ganti kode produk lama itu ke awalan lain (Produk → Ubah, mis. `WEB-17` → `PRG-17`, **sebelum** deploy karena sesudahnya kodenya terkunci) lalu jalankan skrip lagi sampai kosong. Keterbatasan pembeda "buatan integrasi" (audit) ada di kepala skrip. Produk yang dibuat integrasi sendiri (bertanda **Dari web utama**) tidak perlu disentuh. Tes: `tests/integration/pra-deploy-produk-web-sql.test.ts`. Dicatat juga di `STAGING.md` §7.y dan catatan rilis §7 butir 0b.
- [ ] **Buku belum ditutup** untuk tanggal go-live dan sesudahnya (Finance Manager: jangan menutup periode melewati go-live sebelum kotak masuk pengecualian bersih). **[v1.1]** Pemeriksaan tutup periode memberi butir **PERINGATAN** "pengecualian integrasi `OPEN` bertanggal ≤ akhir bulan" (WI-9) — jangan diakui begitu saja: membuka kembali bulan akrual yang sudah beku itu mahal.
- [ ] **[v1.1] Finance memahami dua buku** (Finance Manager): laporan resmi = akrual, jadi pembayaran web **tidak menjadi pendapatan sampai program berjalan** dan **laba kas ≠ laba akrual** (WI-11, §10.3). Disampaikan lewat panduan dan checklist ini, sebelum laporan Januari 2027 dibaca.
- [ ] **Finance & Administrator tahu cara menangani pengecualian dan pencocokan settlement** (Panduan Finance Manager, Bab "Pengecualian Integrasi" dan Bab "Pencocokan Settlement Midtrans" (Bab 29); Panduan Administrator, Bab "Integrasi dengan Sistem Lain"); notifikasi desktop diaktifkan di perangkat masing-masing (opsional).
- [ ] **[v1.2, #113, #107(1), #117] Pencocokan settlement harian siap dan berjalan** (Alfina Nur Atika = pelaksana; Elva Aditya = cadangan): halaman **Pencocokan settlement** tersedia (§8.12). **Sebelum go-live**, Alfina mengimpor **berkas settlement NYATA dari dashboard Midtrans** di staging (**UAT impor berkas nyata — syarat go-live, §14c**; format CSV di FMS masih asumsi dan **tidak boleh** dianggap teruji sebelum ini): pratinjau lalu impor; kolom **Order ID** dan **Nominal bruto** terdeteksi benar; pembayaran uji berstatus **COCOK**; **tidak ada** pembayaran web berstatus SELISIH yang belum dijelaskan; **berkas yang sama ditolak** bila diimpor lagi; Elva Aditya (cadangan) membuktikan ia dapat membuka halaman dan mengimpor. Ekspor dari dashboard **jangan dibuka lalu disimpan ulang di spreadsheet** (merusak id dan angka). **Pencocokan harian = syarat go-live (#107(1), #113); sesudah go-live, pembayaran web berstatus "belum dicocokkan" sampai muncul di laporan.** Lonceng dan ringkasan harian ke Administrator **dan** Finance Manager sudah ada (§8.12); pastikan keduanya menerimanya (notifikasi desktop diaktifkan di perangkat masing-masing bila VAPID terpasang).
- [ ] **[#107(2)] Tinjauan mingguan Finance Manager berjalan** (Elva Aditya): jadwal tetap (mis. setiap Senin) untuk meninjau daftar invoice otomatis pekan lalu sesuai SOP §8.12 butir 4; hasilnya dicatat di catatan kerja Finance (sistem tidak menyimpan tanda "sudah ditinjau"). Filter "Sumber = Web" pada daftar Invoice **belum ada** (usulan; §8.12 butir 3) — gunakan Pencocokan settlement dan Pelanggan → Sumber = Web.
- [ ] **[#107(3), #117] Kotak Pengecualian bersih sebelum tutup buku; peninjau harian ditetapkan**: **Alfina Nur Atika meninjau kotak Pengecualian integrasi setiap hari kerja; cadangan Elva Aditya (#117)**. Kebijakan: kotak **bersih** (tab Menunggu penanganan = 0) sebelum **setiap** tutup buku; pemeriksaan tutup periode hanya memberi butir PERINGATAN (WI-9, #116) — jangan diakui begitu saja (SOP §8.12 butir 4).
- [ ] **Uji coba** ujung ke ujung di **FMS staging** (`docs/STAGING.md`; invoice terbit tidak dapat dihapus dan nomornya tidak dipakai ulang, jadi jangan menguji di produksi): DP, penuh, QRIS, kegagalan FMS lalu pulih — panduan di §17. **[v1.1]** Staging berada di era kas sampai 2027-01-01; uji era akrual memerlukan `accrualStartDate` dinyalakan khusus di staging (§17.9). Tim web juga menguji dengan sandbox Midtrans.
- [ ] **[#113, kontrak §9 butir 13] Web meneruskan `fraudStatus`** (CEO/tim web): setiap kiriman membawa `payment.midtrans.fraudStatus` apa adanya dari Midtrans; uji di staging bahwa `capture` + `accept` diterima dan `capture` + `challenge`/`deny`/tanpa `fraudStatus` ditolak `FRAUD_NOT_ACCEPTED` (bagian dari bukti #105 di atas).
- [ ] Web: `.env` terisi, `schedule:run` aktif, email SMTP teruji (web mengirim email peserta hanya bila `FMS_EMAIL_ENABLED=true`; bawaan mati sampai templat email ditetapkan pemilik, #114 butir 3.5).
- [ ] **TERAKHIR — Tanggal go-live diisi** (Administrator, Pengaturan → Integrasi → **Ubah** pada kredensial) setelah **semua butir di atas** terpenuhi (termasuk syarat #104, #105, #107, #113 dan UAT berkas settlement nyata). Tanggalnya ditetapkan CEO/Administrator — **bukan oleh dokumen ini** — sesudah tutup buku akrual Januari 2027 selesai dan PR #6 terpasang di produksi (paling cepat Februari 2027, #104); **sama** dengan `FMS_GO_LIVE_DATE` di web (§9 butir 6) dan sesudah tanggal saldo awal akun penampung (ketat). Kelima butir kesiapan kini hijau. Lalu web menyalakan `FMS_ENABLED`.

---

## 12. Fase

| Fase | Isi | Status |
|------|-----|--------|
| **1 — sisi FMS, era kas** | Pembayaran Midtrans pertama (DP/penuh) → invoice terbit + PDF + kotak masuk pengecualian | **Terimplementasi (v1.0)** |
| **1 — sisi FMS, era akrual** | Jadwal program → periode baris, tiga alasan pengecualian baru, DTO kredit-sadar, peringatan tutup periode, koreksi dua buku (§5.1, §6, §7, §8.9) | **Terimplementasi (v1.1, tahap FA1)**; WI-1 = keputusan CEO #115, WI-2 digantikan #104 |
| **1 — sisi FMS, pengaman dan pencocokan v1.2** | Fraud status (#113), pengaman PKP (#110), akun penampung (#108), termin invoice, pesanan terikat kredensial, pagar Proses ulang/`WEB-`/jadwal berbeda (§8.10); pencocokan settlement, layar, lonceng, ringkasan harian, SOP (§8.11, §8.12); checklist go-live (§11) | **Terimplementasi (v1.2, PR #7)**; UAT dengan berkas settlement NYATA dan bukti webhook server Midtrans belum dilakukan (§11, §14c) |
| 1 — sisi web | Outbox, pengirim terjadwal, email peserta, status di panel admin (§9) | **Terimplementasi** di repositori web untuk v1.1; terbukti selaras dengan FMS sungguhan (tahap X1, §15b butir 41). Perubahan v1.2 (`fraudStatus`, 18 alasan) dikerjakan terpisah di repositori web (commit `f2e5581`, `f7b49cf`), bukan bagian PR #7; uji lintas sistem v1.2 tercatat pada tahap X2 (§15c butir 52); bukti webhook server (#105) belum ada. Templat email menunggu penetapan pemilik (#114 butir 3.5) |
| 2 | Pelunasan DP (manual admin / online), refund, void, pembatalan pendaftaran → sinkron ke FMS (§5.4); keputusan pesanan manual & data migrasi | Direncanakan; kontrak dicadangkan |
| 3 | Laporan pengecualian lanjutan + rekonsiliasi pencairan Midtrans ke BCA (pencocokan settlement report vs saldo akun Midtrans). **[v1.2]** Pencocokan **transaksi per pembayaran** dengan laporan settlement (#113) sudah masuk fase 1 (§8.11); yang tersisa di fase 3 hanya pencocokan **saldo/pencairan** ke BCA dan selisihnya (#109) | Direncanakan |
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
8. **[v1.1] Pesanan tanpa jadwal yang dapat dipakai menumpuk di Pengecualian** (mis. program LMS belajar mandiri berentang ±10 tahun) bila kebijakan pengakuan per produk (WI-1) belum diputuskan sebelum go-live → putuskan per produk lebih dulu (§11); pesanan tetap aman (payload tersimpan) dan diselesaikan dengan menandai produk lalu **Proses ulang**.
9. **[v1.1] Salah konversi tanggal di web** (datetime → tanggal kalender WIB) menggeser satu hari pengakuan pendapatan, dan tidak terdeteksi FMS → §9 butir 9 dan tes sandbox (§17.6b).
10. **[v1.1] Laba kas ≠ laba akrual (WI-11)** → Finance dapat mengira pembayaran web "belum masuk pendapatan" sebagai hilang; dijelaskan di §10.3 dan panduan.
11. **[v1.1] Membuka kembali bulan akrual yang sudah beku** karena pengecualian yang diselesaikan terlambat membatalkan foto penutupan akrual dan menuntut pembekuan ulang berurutan → butir PERINGATAN tutup periode (WI-9, §8.9) dan disiplin membersihkan kotak Pengecualian sebelum menutup bulan.
12. **[v1.1] Perubahan jadwal oleh web setelah invoice terbit tidak otomatis (WI-8):** Finance mengubahnya manual (**Ubah jadwal**); teks "Jadwal: …" pada deskripsi baris/PDF tetap snapshot lama. Nota kredit dan refund yang dicatat Finance di FMS baru dikenali web bila web memakai `payable`/`settledByCreditNote` (§9 butir 11); PDF invoice tidak menampilkan nota kredit (WI-7, §16).
14. **[v1.2, R7-C2] Format CSV settlement Midtrans belum diuji dengan berkas nyata (risiko terbuka):** parser memakai nama kolom dan aturan angka/tanggal/status yang **diasumsikan** (§14c). Bila format nyata berbeda, hasilnya aman-gagal (judul tak dikenal = berkas ditolak; status/nominal tak dikenal = SELISIH) — tidak pernah COCOK palsu — tetapi pencocokan harian bisa tidak berjalan atau menghasilkan banyak SELISIH/tak dikenal. Wajib diuji Alfina dengan berkas nyata sebelum go-live; alias ditambahkan bila perlu.
13. **[v1.2] Lembaga menjadi PKP, atau profil pajak salah dicentang PKP:** semua pesanan web baru ditolak `TAX_PROFILE_MISMATCH` (pengaman #110) dan menumpuk di Pengecualian sampai profil dikoreksi (bila keliru) atau sampai integrasi mendukung PPN (bila sudah PKP, perlu keputusan dan versi kontrak baru). Mitigasi: periksa profil pajak sebelum go-live (§11) dan tinjauan harian kotak Pengecualian (#107, #117).

---

## 14. Pertanyaan terbuka — disetujui CEO sesuai usulan (#114)

**CEO menyetujui kesembilan butir sesuai usulan** pada lembar keputusan (butir 3.1–3.9), dicatat sesi audit sebagai **#114** di [`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md) (21 Des 2026; butir 6 = juga #109). Kolom kanan menjelaskan bagaimana tiap butir direalisasikan.

| # | Pertanyaan | Keputusan (#114; sesuai usulan) | Realisasi di FMS v1.0 |
|---|------------|---------------------------|-----------------------|
| 1 | **Satuan baris invoice**: "Peserta" atau "Pax"? | **"Peserta"** | Satuan produk dan baris `Peserta` |
| 2 | **Pengguna sistem**: satu pengguna sistem non-login per kredensial? | **Setuju** | §8.3 |
| 3 | **Email peserta kosong/tidak valid**: web tetap kirim event? | **Tidak** — ditandai "perlu tindakan admin", tidak masuk FMS sampai email diperbaiki | Sisi web (§9 butir 3). FMS menolak email tidak sah dengan `422` (`registration.participant.email`) |
| 4 | **Blok pembayaran di PDF**: rekening mana yang tampil di invoice DP? | **Rekening BCA lembaga** (tanpa catatan "sudah dibayar via Midtrans") | Rekening default yang aktif (§6, §11); tidak ada catatan pembayaran khusus integrasi |
| 5 | **Pengirim & isi email** peserta | **Templat yang disetujui pemilik** (#114 butir 3.5) | Sisi web (terimplementasi sebagai draf; `FMS_EMAIL_ENABLED` bawaan mati) |
| 6 | **Residu pembulatan saat pencairan**: akun mana? | **4-2100 Pendapatan Lain-lain** (lebih) dan **6-1800 Administrasi & Biaya Bank** (kurang) | Fase 3 / manual Finance (§10); belum ada otomatisasi |
| 7 | **Nama program berubah** setelah invoice terbit | **Invoice lama tidak berubah** (snapshot) | Produk `WEB-<id>` mengikuti nama/harga terbaru; invoice terbit tidak berubah (§6) |
| 8 | **Kegagalan permanen lalu diperbaiki** | Kirim ulang memakai `Idempotency-Key` baru (`…:r<n>`); keamanan ganda dari `externalId` | §4, §7; `machineRoute` tidak diubah |
| 9 | **Pesanan dengan promo/referral** | Hanya `discountAmount` (dan `promoCode` sebagai informasi); tanpa kode referral pihak ketiga | `promoCode` disimpan di `payments.externalMeta` |

### 14b. Ketetapan v1.1 (era buku akrual) — keputusan CEO #115, #116, #107 (WI-2 digantikan #104)

**CEO menjawab lembar keputusan pada 21 Des 2026** dan sesi audit mencatatnya di `BUSINESS-DECISIONS.md`: **WI-1 = #115**, **WI-3…WI-9 dan WI-11 = #116**, **WI-10 = #107**, dan **WI-2 digantikan #104**. Butir-butir ini sebelumnya berlabel lain pada draf v1.1 yang beredar sebelum 21 Des 2026; sekarang WI-1…WI-11 (WI-n = butir ke-n; #116). Perubahan atas butir-butir ini hanya lewat keputusan baru; dokumen ini direvisi (versi) lebih dulu, baru kode.

| # | Butir | Keputusan yang dipakai | Status |
|---|-------|------------------------|--------|
| WI-1 | Pesanan web **tanpa jadwal sah** pada invoice bertanggal ≥ `accrualStartDate` | **Ditolak ke kotak Pengecualian** (`PROGRAM_PERIOD_REQUIRED`); FMS **tidak pernah diam-diam memilih tanggal**. Akuntan memutuskan **per produk**; bila memang diakui saat terbit, Administrator/Finance Manager menandai produk `WEB-<id>` "diakui saat terbit" (`AT_ISSUE`) lalu **Proses ulang**. Produk `WEB-<id>` tetap tersimpan walau permintaan ditolak supaya dapat ditandai (§6) | **Keputusan CEO #115** |
| ~~WI-2~~ | Tanggal go-live dan pembuatan akun Midtrans | ~~Disarankan ≥ 2027-01-01; akun kas Midtrans dibuat sebelum Desember 2026 ditutup dengan tanggal saldo awal ≤ 2026-12-31, atau (bila dibuat sesudahnya) tanggal saldo awal ≥ 2027-01-01 dan go-live ≥ 2027-01-02.~~ **Digantikan #104:** go-live **setelah tutup buku akrual Januari 2027 selesai dan PR #6 terpasang di produksi** (paling cepat Februari 2027); akun Midtrans dibuat dengan tanggal saldo awal **≥ 2027-01-01**, di luar pembekuan 23 Des 2026 – 5 Jan 2027. Dokumen/checklist (§8.5, §11), **bukan perubahan kode** | **Digantikan #104** |
| WI-3 | Rentang jadwal > 366 hari inklusif | Dianggap **tidak ada jadwal** (tidak dipotong menjadi 366 hari; memotong adalah estimasi pengakuan yang harus diputuskan akuntan) | **Keputusan CEO #116** |
| WI-4 | Jadwal satu sisi (hanya mulai atau hanya selesai) | **Tidak lengkap** (bukan "satu hari"): `end_time` kosong di web berarti tanpa batas akhir | **Keputusan CEO #116** |
| WI-5 | "Proses ulang dengan Finance mengisi periode" | **Tidak ada UI**: cukup web kirim ulang (`wp:<externalId>:r<n>`) atau produk ditandai `AT_ISSUE` | **Keputusan CEO #116** |
| WI-6 | Status nota kredit pada DTO invoice | Bidang aditif `credited`, `payable`, `settledByCreditNote` (invoice) dan `refunded` (`payments[]`); kontrak v1.1 (§5.1, §5.2) | **Keputusan CEO #116** |
| WI-7 | PDF invoice menampilkan nota kredit/periode | **Tidak diubah** (ditunda; mengubah dokumen resmi FMS secara menyeluruh adalah tugas terpisah) | **Keputusan CEO #116** |
| WI-8 | Perubahan jadwal oleh web setelah invoice terbit | **Manual oleh Finance** (**Ubah jadwal**, izin `revenue:reschedule`) pada fase 1 | **Keputusan CEO #116** |
| WI-9 | Pemeriksaan tutup periode | Butir **PERINGATAN** "pengecualian integrasi `OPEN` bertanggal ≤ akhir bulan" (§8.9) | **Keputusan CEO #116** |
| WI-10 | Terbit otomatis oleh pengguna sistem (§1 butir 1) vs pola Staf-ajukan / Finance-Manager-setujui (#23, #75) | **Pengecualian terdokumentasi**: pengguna sistem berperan Finance Manager menerbitkan draftnya sendiri (diizinkan #23 bagi Finance/Administrator) dan tidak ada aturan kode maker ≠ checker pada invoice. Kontrol penggantinya: kotak Pengecualian, audit mesin dan layanan, pra-cek harga, idempotensi. Dicatat eksplisit agar tidak dibaca auditor sebagai pelanggaran | **Keputusan CEO #107** (bersyarat: pencocokan harian #113, tinjauan mingguan Finance Manager, kotak Pengecualian bersih sebelum tutup buku) |
| WI-11 | Komunikasi ke Finance | Panduan dan checklist go-live menjelaskan bahwa laporan resmi = akrual: pembayaran web tidak menjadi pendapatan sampai program berjalan; **laba kas ≠ laba akrual** (§10.3, §11) | **Keputusan CEO #116** |

---

### 14c. Format CSV laporan settlement Midtrans yang DIASUMSIKAN, dan syarat UAT [v1.2, R7-C2]

> ⚠ **Ini asumsi, bukan format nyata yang sudah diuji.** Saat parser ditulis tidak ada contoh berkas dari dashboard Midtrans dan tidak ada akses ke dokumentasinya. Parser dirancang **toleran** (kolom dikenali dari daftar alias nama judul, bukan posisi) dan **aman-gagal**; berkas uji di repositori (`tests/fixtures/settlement-midtrans-sintetis*.csv`) **sintetis**. **Syarat UAT sebelum go-live: Alfina Nur Atika menguji impor dengan berkas settlement NYATA dari dashboard Midtrans** (§11). Sampai itu dilakukan, kecocokan dengan format nyata **tidak boleh diklaim**; ini **risiko terbuka** (§13 butir 14).

**Kolom** (judul dicocokkan **persis** setelah dinormalkan: huruf kecil, spasi/garis bawah/tanda baca diabaikan — "Order ID", `order_id`, `ORDER-ID` sama; alias lebih awal di daftar diutamakan; satu kolom hanya satu peran). Judul dicari di 12 baris tak-kosong pertama (baris judul laporan/periode di atas tabel diabaikan):

| Peran | Wajib | Alias (bentuk ternormalisasi, berurutan prioritas) | Dipakai untuk |
|---|---|---|---|
| Order ID | **ya** | `orderid`, `midtransorderid`, `merchantorderid`, `ordernumber`, `idorder`, `nomororder`, `noorder` | dibandingkan persis dengan `payment.midtrans.orderId` (≤ 100 karakter) |
| Nominal bruto | **ya** | `grossamount`, `gross`, `jumlahkotor`, `totalamount`, `transactionamount`, `amount`, `jumlah`, `nominal`, `total`, `nilaitransaksi`, `jumlahtransaksi` | dibandingkan dengan **nominal bruto yang di-charge** (`payment.grossAmount` = nominal program + biaya layanan). Kolom nominal **bersih** (`net amount`, `settlement amount`, `fee`, `mdr`) **tidak** dikenali sebagai nominal |
| ID transaksi | tidak | `transactionid`, `midtranstransactionid`, `transid`, `trxid`, `idtransaksi`, `nomortransaksi`, `notransaksi`, `transactionnumber` | bila ada: harus sama dengan `payment.midtrans.transactionId`; membedakan dua pembayaran ber-order id sama |
| Status | tidak | `transactionstatus`, `status`, `statustransaksi`, `settlementstatus`, `paymentstatus` | settlement/capture = sah; refund/chargeback, pending/expire/cancel/deny/failure, atau teks asing = SELISIH. **[R7-E5] Berkas PUNYA kolom status tetapi sel baris itu kosong (atau hanya spasi)** = SELISIH `STATUS_TIDAK_DIKENAL` (bukan bukti). **Tanpa kolom status**: semua baris dianggap sudah settlement dan berkas diberi **peringatan** (refund/expire tidak terdeteksi) |
| Status fraud | tidak | `fraudstatus`, `statusfraud` | `capture` dengan nilai ≠ `accept` = SELISIH; kolom kosong/tidak ada = tidak ada informasi |
| Jenis pembayaran | tidak | `paymenttype`, `paymentmethod`, `paymentchannel`, `metodepembayaran`, `tipepembayaran`, `channel` | informasi (disimpan) |
| Tanggal settlement | tidak | `settlementtime`, `settlementdate`, `settlementat`, `waktusettlement`, `tanggalsettlement`, `tanggalpenyelesaian`, `transactiontime`, `transactiondate`, `tanggaltransaksi`, `waktutransaksi`, `paidat`, `tanggal`, `date`, `time` | disimpan; **menentukan "lebih baru"** pada aturan lengket refund/fraud (§8.11 butir 3a; tidak dipakai mencocokkan nominal/status) |

**Daftar status yang dikenali** (dinormalkan seperti judul): *sah* — `settlement`, `settled`, `capture`, `captured`, `success`, `sukses`, `berhasil`, `paid`, `lunas`, `selesai`; *refund* — `refund`, `refunded`, `partial_refund`, `chargeback`, `partial_chargeback`, `pengembalian`; *belum/bukan settlement* — `pending`, `authorize`, `cancel`, `expire`, `deny`, `failure`, `void`, `batal`, `gagal`, `kedaluwarsa`, `ditolak`, `menunggu` (dan bentuk lampaunya); **teks lain = tidak dikenal = SELISIH** (gagal-aman).

**Aturan berkas:** pemisah `,` `;` atau TAB dideteksi otomatis; kutip ganda (termasuk koma/baris baru di dalam kutip); BOM dibuang; maksimal **1 juta karakter** dan **5.000 baris** per berkas (pecah per periode bila lebih); nominal Rupiah **bulat** — diterima `1004440`, `1.004.440`, `1,004,440`, `1004440.00`, `1.004.440,00`, `Rp 1.004.440`, `IDR 1,004,440.00`, `(1.000)`/`-1000`; aturan satu pemisah: tepat tiga digit sesudahnya = pemisah **ribuan** (`1.000` = 1000), selain itu desimal; **sen non-nol** dan **notasi ilmiah** (tanda berkas dibuka/disimpan ulang di spreadsheet) ditolak per baris; tanggal ISO (`2027-02-02 03:00:00`, `…T03:00:00+07:00`), `dd/mm/yyyy` (hari-bulan dianggap bawaan; `mm/dd/yyyy` hanya bila ada bulan > 12), `dd-Mon-yyyy`; tanggal tak terbaca = peringatan (baris tetap diproses). **Kolom wajib kosong / nominal rusak / order id terlalu panjang = baris ditolak** dan dilaporkan per baris dengan nomornya **tanpa menghentikan** baris lain; **hanya judul tak dikenal (tanpa Order ID + nominal bruto), berkas kosong, terlalu besar, atau semua baris rusak** menggagalkan seluruh impor (berkas tidak dicatat).

**Keamanan teks:** karakter kontrol dibuang; teks dari berkas yang **disimpan/ditampilkan** diawali tanda petik bila dimulai `=` `+` `-` `@` (tab/CR) sehingga tidak pernah menjadi rumus; nilai mentah dari berkas tidak diekspor ke CSV/Excel baru oleh fitur ini. **Bila kelak ada ekspor yang memuat teks dari berkas, wajib memakai `neutralizeFormula` (`lib/integration/settlement-csv.ts`).** Layar yang merender nilai memakai escape bawaan React.

**Langkah UAT (Alfina; Elva sebagai cadangan):** (1) unduh laporan settlement dari dashboard Midtrans — **jangan dibuka lalu disimpan ulang di spreadsheet**; (2) di staging, di halaman **Pencocokan settlement** (§8.12), impor lewat **pratinjau** dan periksa pemetaan kolom yang terbaca (judul → peran) dan hitungan; (3) pastikan kolom nominal yang terbaca = nominal yang **di-charge ke pembeli** (bruto), bukan setelah potongan; (4) buat satu-dua pembayaran uji (sandbox atau nominal kecil) yang ada di laporan, impor, dan pastikan **COCOK**; ubah satu nominal di salinan berkas dan pastikan **SELISIH** dengan alasan yang jelas; (5) impor ulang berkas yang sama → harus ditolak; (4a) **sel status kosong (R7-E5):** bila berkas nyata memuat baris dengan sel status kosong, FMS menandainya **Selisih (status tidak dikenal)** — catat baris itu dan periksa di dashboard Midtrans apakah memang tidak ada statusnya; jangan mengisi sel secara manual di spreadsheet; (5a) **aturan lengket (R7-E1):** pada berkas yang memuat refund, periksa bahwa **tanggal baris refund sama atau lebih akhir** daripada tanggal baris settlement pembayaran yang sama, lalu impor ulang laporan rentang lebih lama (isi berbeda) dan pastikan pembayaran itu **tetap Selisih**; (6) bila judul/format tidak dikenali: kirim **hanya baris judul** (tanpa data peserta) ke tim teknis agar alias ditambahkan; (7) catat hasil di catatan rilis (paraf diisi oleh yang bersangkutan sendiri). **Status saat ini: belum dilakukan.**

## 15. Deviasi dari draf v0.1

Hal-hal yang berbeda antara draf v0.1 dan implementasi; **yang tertulis di dokumen ini (v1.0) yang berlaku.**

| # | Draf v0.1 | Kenyataan v1.0 | Alasan |
|---|-----------|----------------|--------|
| 1 | `409 BEFORE_ACCOUNT_OPENING` bila tanggal **<** saldo awal akun | **`409 ACCOUNT_OPENING_DATE`** bila tanggal **≤** saldo awal akun | Pembayaran pada tanggal saldo awal memicu konfirmasi saldo awal (`confirmOpeningDate`) yang tak mungkin dijawab mesin |
| 2 | Tanggal saldo awal akun penerima **≤** go-live | Tanggal saldo awal akun **<** go-live (ketat); divalidasi saat kredensial disimpan | Sama dengan butir 1 |
| 3 | Dedupe `externalId` adalah langkah ke-7 (terakhir) | Dedupe di depan pra-cek konfigurasi/pembukuan (langkah 3); `PRICE_MISMATCH` dan `KIND_NOT_SUPPORTED` diperiksa lebih awal lagi | Kiriman ulang pembayaran yang **sudah tercatat** harus tetap `200` walau buku ditutup/akun dinonaktifkan sesudahnya |
| 4 | `ACCOUNT_NOT_CONFIGURED` hanya untuk akun penerima | Juga bila **tanggal go-live** belum diisi, atau akun penerima tidak aktif; **[v1.2, #108]** juga bila akun penerima **bukan akun penampung payment gateway** (§15c butir 47) | Tanpa go-live filter pembayaran lama tidak berlaku |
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

### 15b. Perubahan v1.0 → v1.1 (deviasi baru)

Hal-hal yang berbeda antara v1.0 dan v1.1; **yang tertulis di dokumen ini (v1.1) yang berlaku** untuk era akrual (era kas tetap seperti v1.0). Butir 21–32 adalah perubahan kontrak; butir 33–38 adalah **deviasi implementasi** yang ditemukan saat FA1 (kenyataan kode yang lebih sempit atau lebih rinci daripada teks spesifikasi); butir 39–41 berasal dari uji lintas sistem X1 (web sungguhan menembak FMS sungguhan); **butir 42 (R7-B2)** berasal dari penyelarasan dengan buku akrual PR #6 sesudah digabung ke `main`.

| # | v1.0 | v1.1 | Alasan |
|---|------|------|--------|
| 21 | `scheduleStart/End`: "opsional (`YYYY-MM-DD`)", hanya masuk teks deskripsi baris | Aturan isi (WIB, keduanya atau tidak sama sekali, selesai ≥ mulai, ≤ 366 hari inklusif) dan **dipetakan ke periode baris** invoice; wajib untuk program berjadwal pada era akrual (§5.1, §6) | Keputusan #70: pendapatan diakui saat program dilaksanakan; invoice bertanggal ≥ `accrualStartDate` wajib berperiode |
| 22 | Katalog `reason` yang masuk kotak: 13 | **16** (+ `PROGRAM_PERIOD_REQUIRED`, `PROGRAM_PERIOD_INVALID`, `SETTLED_BY_CREDIT_NOTE`) (§7) | Penolakan era akrual harus terlihat Finance |
| 23 | Era akrual (§16 v1.0): penerbitan otomatis ditolak `422 VALIDATION` **tanpa `reason`**, tidak masuk kotak | `PROGRAM_PERIOD_*` ber-`reason` dan masuk Pengecualian; "era akrual belum didukung" dihapus dari §16 | Pembayaran peserta yang sudah diterima tidak boleh ditolak tanpa sepengetahuan Finance |
| 24 | Kegagalan validasi saat membuat draft dilabel `PRICE_MISMATCH` (memadai di v1.0, karena periode tidak dikirim ke draft) | Galat periode **tidak pernah** dilabel `PRICE_MISMATCH`; ada pra-cek periode terpisah (§6 langkah 12) | Setelah jadwal dipetakan, label itu menyesatkan ("perbaiki harga di web") |
| 25 | Galat trigger selain "Buku sudah ditutup sampai …" menjadi `500` (diulang web tanpa akhir) | Pesan trigger akrual diterjemahkan: tutup buku akrual / saldo awal akrual terkunci → `BOOKS_CLOSED`; nota kredit melebihi sisa → `SETTLED_BY_CREDIT_NOTE`; periode wajib → `PROGRAM_PERIOD_REQUIRED` (§6) | Hanya `AppError` yang diterjemahkan mesin; selebihnya `500` |
| 26 | `OVERPAYMENT`/`KIND_MISMATCH` dibandingkan dengan sisa tagihan menurut ledger pembayaran | Dibandingkan dengan sisa **setelah nota kredit** (`payable`); `SETTLED_BY_CREDIT_NOTE` bila sisa habis (§6 langkah 10–11) | Pembayaran manual Finance sudah kredit-sadar (#78); jalur web menyamakannya |
| 27 | "Efek pembukuan (basis kas FMS) … menerbitkan invoice tidak menjurnal apa pun" | **Dua buku**: kas (tidak berubah) dan akrual (terbit `Dr 1-1300 / Cr 2-1300`, bayar `Dr akun / Cr 1-1300`, pengakuan per hari `Dr 2-1300 / Cr 4-1100`) dengan contoh hitung tangan (§6, §10) | Laporan resmi adalah akrual (#69); kalimat v1.0 hanya benar untuk buku kas |
| 28 | Objek `invoice` tanpa informasi nota kredit; `payments[]` tanpa refund | + `credited`, `payable`, `settledByCreditNote`; + `refunded` (§5.1, §5.2) | `balance` dan `paymentStatus` tidak melihat nota kredit |
| 29 | Produk `WEB-<id>` ikut batal (rollback) bila pesanan ditolak | Tetap tersimpan pada penolakan karena periode (§6) | Finance perlu produk itu agar dapat menandainya `AT_ISSUE` |
| 30 | Pemeriksaan tutup periode tidak mengenal kotak Pengecualian | Butir PERINGATAN "pengecualian integrasi `OPEN` bertanggal ≤ akhir bulan" (§8.9) | Membuka kembali bulan akrual yang beku mahal |
| 31 | Audit mesin tanpa sumber periode | `programPeriod` (`web`, `AT_ISSUE`, `none`) (§8.8) | Penelusuran asal pengakuan pendapatan |
| 32 | Go-live: saldo awal akun < go-live (tanpa rekomendasi tanggal) | Rekomendasi go-live ≥ 2027-01-01 dan saldo awal akun Midtrans ≤ 2026-12-31 (§8.5, §11) — **aturan tidak berubah**, hanya rekomendasi | Menghindari invoice era kas yang programnya menyentuh 2027 dan jendela pembekuan 23 Des – 5 Jan |
| 33 | Teks spesifikasi: galat trigger akrual "yang kalah balapan" diterjemahkan (kesan: dapat terjadi pada jalur web) | **Pesan "Buku akrual sudah ditutup sampai …" tidak dapat muncul pada jalur web dalam praktik**: UPDATE invoice → terbit memegang kunci bersama `books_lock` dan trigger `invoices_zz_issue_lock` menolak tanggal ≤ kunci kas (pesan buku KAS) **sebelum** rencana pengakuan disisipkan; tutup buku yang menang balapan selalu menjawab `409 BOOKS_CLOSED`. Penerjemahan pesan trigger akrual tetap dipasang sebagai pertahanan terakhir dan diuji dengan pesan trigger nyata | Kunci akrual ⊆ kunci kas; diverifikasi `participant-payments-accrual-race.test.ts` |
| 34 | Pemrosesan pertama setelah penolakan periode menghasilkan `created.product = true` (kesan spesifikasi: produk dibuat pada pemrosesan itu) | Karena produk `WEB-<id>` **tetap tersimpan** pada penolakan periode, pemrosesan berikutnya (Proses ulang atau kiriman ulang) menjawab `created.product = false` | §6 "produk tetap tersimpan" |
| 35 | Sabuk pengaman penerbitan memetakan "galat tak ber-reason dari `assertProgramPeriods`/`assertNoInclusiveTax`" | Hanya galat **periode** yang dipetakan (`PROGRAM_PERIOD_REQUIRED`). Galat pajak INCLUSIVE tidak dipetakan: baris web tidak pernah berpajak (§1 butir 4; keputusan #110), jadi tidak dapat terjadi, dan katalog tidak punya alasan yang cocok | Menghindari alasan baru di luar katalog (16 pada v1.1; sejak v1.2 berjumlah 18, dua yang baru bukan untuk galat ini) |
| 36 | `payable` pada `assertKindFits`: "sisa setelah nota kredit" untuk invoice yang ada | Pada invoice yang sudah **lunas oleh pembayaran** (`balance = 0`) jawabannya tetap `OVERPAYMENT` ("sudah lunas") seperti v1.0, bukan `SETTLED_BY_CREDIT_NOTE`; `SETTLED_BY_CREDIT_NOTE` hanya bila `balance > 0` dan `payable ≤ 0`. Pesan `SETTLED_BY_CREDIT_NOTE` memuat kalimat SOP K-11 buku akrual (#78) pencatatan manual (sama dengan pesan manual Finance) | Satu sumber pesan: `assertPayableAfterCredit` di `payments.ts` |
| 37 | Audit `programPeriod` untuk event berikutnya tidak disebut | Dibaca dari baris invoice tersimpan (`web` bila baris berperiode, `AT_ISSUE`, selain itu `none`); audit `invoice.create_draft` juga memuat `programPeriod` | Penelusuran asal pengakuan pendapatan |
| 38 | Butir PERINGATAN WI-9: "pengecualian OPEN bertanggal pembayaran ≤ akhir bulan" | Tanggal diambil dari `payment.paidAt` (WIB) pada payload tersimpan; bila tidak terbaca, dari tanggal pertama terlihat (`firstSeenAt`). Id butir: `integration-exceptions` | Baris kotak masuk tidak punya kolom tanggal bayar |
| 39 | §9 (usulan awal, "belum dibangun"): outbox ditulis `DB::afterCommit`, kolom `status`/`attempts`/`last_error`, variabel `FMS_GO_LIVE_AT`, email "belum ada" | Web yang terimplementasi: baris outbox ditulis **dalam transaksi yang sama** dengan baris buku; kolom `status_sinkron`/`percobaan`/`alasan`/`pesan_terakhir`; variabel **`FMS_GO_LIVE_DATE`** (tanggal WIB), sakelar `FMS_ENABLED` dan `FMS_EMAIL_ENABLED`; penanda email terkirim `email_sent_at`. §9, §2, §11, §12 disesuaikan; perilaku di kabel (kontrak §3–§8) **tidak berubah** | Operator yang mengikuti teks lama akan mengisi `FMS_GO_LIVE_AT` yang tidak dibaca web, sehingga fitur diam-diam tetap mati. Ditemukan saat X1 |
| 40 | §7: "hormati `Retry-After`" untuk `429` | Web menunda **15 menit** untuk respons tingkat sistem (`401`/`403`/`429`/`503`, atau tiga kegagalan koneksi beruntun) dengan membuka sakelar sirkuit, walau `Retry-After` FMS hanya 60 detik. Konservatif dan tetap memenuhi kontrak (15 menit ≥ 60 detik); baris yang sedang dikerjakan tidak menghabiskan urutan backoff | Melindungi kredensial dari blokir IP FMS (20 gagal-otentikasi per 5 menit) dan dari semburan kiriman. Teramati saat X1 (hanya satu permintaan gagal mencapai FMS; putaran berikutnya tanpa HTTP) |
| 41 | — | **Hasil uji lintas sistem X1** (kontrak v1.1, HTTP nyata di mesin lokal; FMS `next start` terhadap PostgreSQL scratch, web `artisan fms:*` terhadap SQLite scratch, email ditangkap lewat `MAIL_MAILER=log`): era kas dan era akrual dijalankan bergantian; DP, penuh, mandiri tanpa jadwal, email tidak sah, jadwal terbalik/satu sisi/366 vs 367 hari, kode promo, nama berhuruf non-Latin, pembayaran 00:20 WIB; `PROGRAM_PERIOD_REQUIRED` lalu produk ditandai `AT_ISSUE` dan "Kirim ulang" `…:r2` (201 atau 200), "Proses ulang" di FMS lalu `fms:periksa-status`, rahasia salah (sirkuit terbuka, satu permintaan gagal), FMS dimatikan lalu dihidupkan (kunci sama, tanpa ganda), batas laju `429`, idempotensi (kunci sama `Idempotent-Replay`, kunci baru `200`, dua kiriman bersamaan satu invoice). Buku kas dan buku akrual seimbang, `checkRunningAccrualBook` bersih, lampiran email `%PDF` valid dengan templat INVOICE (DP) dan KWITANSI (penuh). **Tidak ada ketidakselarasan perilaku** pada kabel; hanya butir 39 (dokumen) | Bukti bahwa kedua sisi, yang diuji terpisah dengan tiruan, benar-benar selaras |
| 42 | Penerjemahan pesan trigger hanya mengenal pesan akrual PR #5 (tutup buku akrual, saldo awal terkunci, nota kredit, periode wajib) | **R7-B2:** ditambah pagar rencana pengakuan PR #6 yang dapat tersentuh penerbitan invoice web — C-04 "Rencana pengakuan pertama harus berlaku sejak tanggal invoice", "Urutan rencana pengakuan harus …, bukan …", "Rencana pengakuan pendapatan hanya untuk invoice terbit", dan pagar COMMIT "Rencana pengakuan pendapatan (seq 1) tidak dibuat/tidak sama dengan periode baris …" → `422 PROGRAM_PERIOD_REQUIRED` (alasan katalog terdekat; katalog TIDAK bertambah oleh R7-B2: 16 pada v1.1, 18 pada v1.2). Pagar B-16 (bagan akun), tagihan pemasok K-14, nota kredit manual C-03/C-04 dan perubahan jadwal seq > 1 **tidak** diterjemahkan karena jalur `POST` tidak menulis tabelnya (dibuktikan test sidik jari tabel). Test `participant-payments-invariants` menegaskan invarian I-1 … I-8 dan `db:reconcile` bersih atas alur web lengkap (era kas, akrual, campuran). `APP_TIMEZONE` wajib `Asia/Jakarta` (§11, §17.1) | Audit P7-7 (belum teruji pada gabungan PR #6 + PR #7); web menerima `5xx` dan mengulang tanpa akhir bila pesan tidak dikenal |

### 15c. Perubahan v1.1 → v1.2 (deviasi baru)

Hal-hal yang berbeda antara v1.1 dan v1.2; **yang tertulis di dokumen ini (v1.2) yang berlaku.** Bersumber dari keputusan CEO 21 Des 2026 (`docs/BUSINESS-DECISIONS.md` #104–#117; butir 43–47) dan dari temuan audit PR #7 (`docs/AUDIT-PR6-PR7-PR8-2026-12-21.md` §4: P7-3, P7-5, P7-6; butir 48–51); butir 52 mencatat hasil uji lintas sistem X2. Bentuk kabel v1.1 tidak berubah selain butir 43 (keharusan `fraudStatus`) dan dua pengetatan penolakan: butir 49 (kredensial yang bukan pembuat pesanan) dan butir 51 (jadwal/isi pendaftaran berbeda dari kiriman pertama) — kiriman web yang memakai satu kredensial dan isi pendaftaran yang konsisten per pesanan tidak terpengaruh.

| # | v1.1 | v1.2 | Alasan |
|---|------|------|--------|
| 43 | `midtrans` hanya memuat `orderId`, `transactionId`, `transactionStatus` (`settlement` \| `capture`); `capture` diterima apa adanya | + `midtrans.fraudStatus` (opsional di skema: `accept` \| `challenge` \| `deny`). **`capture` hanya diterima bila `fraudStatus = accept`**; `settlement` tidak berubah (§5.1, §6 langkah 2). `fraudStatus` disimpan di `payments.externalMeta.midtrans` | #113: kartu berstatus *challenge* tidak boleh tercatat lunas (audit P7-1). Satu-satunya perubahan v1.2 yang dapat memutus kiriman lama: `capture` tanpa `fraudStatus` |
| 44 | Katalog `reason` yang masuk kotak: 16 | **18** (+ `FRAUD_NOT_ACCEPTED`, 422, tidak dapat diperbaiki di FMS; + `TAX_PROFILE_MISMATCH`, 422, dapat diperbaiki di FMS) (§7) | Penolakan karena status kartu atau profil pajak harus terlihat Finance, bukan senyap atau galat bentuk |
| 45 | Pemeriksaan tanpa database (langkah 2): harga, jenis | Fraud didahulukan atas harga dan jenis; dan **mendahului dedupe** (langkah 3): isi kiriman yang tidak lolos tidak pernah dianggap pembayaran, termasuk bila `externalId`-nya sudah tercatat | Pembayaran yang belum pasti diterima tidak boleh dikoreksi atau dicatat manual lebih dulu; pembayaran yang sudah tercatat tidak diubah |
| 46 | Event pertama pesanan langsung memeriksa jenis/nominal lalu membuat pelanggan, produk, dan invoice (tanpa memeriksa profil pajak); `company_settings.isPkp` tidak dibaca | **Pengaman profil pajak:** `isPkp = true` → `422 TAX_PROFILE_MISMATCH`, diperiksa **lebih dulu** pada event pertama (pra-cek murni, tanpa efek samping; produk `WEB-<id>` tidak ditahan). Event berikutnya pada invoice yang sudah ada, kiriman ulang pembayaran tercatat, dan invoice manual tidak diperiksa (§6 langkah 10) | #110: lembaga non-PKP; pada perusahaan PKP, invoice tanpa PPN salah pajak dan jurnal PPN akrual hilang (audit P7-2). Diletakkan sebelum jenis/nominal agar masalah yang berlaku untuk semua pesanan web terlihat lebih dulu |
| 47 | Akun penerima kredensial = akun kas/bank aktif **apa pun** (kas, bank, atau akun penampung); `ACCOUNT_NOT_CONFIGURED` untuk akun belum dipilih / tidak aktif / go-live kosong | Akun penerima **wajib akun penampung payment gateway** (bertanda Administrator di tabel integrasi `integration_clearing_accounts`): rekening bank atau kas biasa → `422` saat kredensial disimpan dan `409 ACCOUNT_NOT_CONFIGURED` saat pembayaran diproses (alasan yang sama, **tanpa alasan atau field baru**; teks katalog diperluas). Checklist kesiapan 4 → **5** butir. Kredensial lama beralamat rekening biasa ditolak sampai akunnya ditetapkan sebagai penampung atau diganti (§8.5) | #108 (audit P7-4): bila BCA dipilih, uang tercatat masuk bank sebelum Midtrans mencairkan (T+n) dan rekonsiliasi bank tidak cocok |
| 48 | Invoice web selalu berjangka **0 hari** (`paymentTermDays: 0`): jatuh tempo = tanggal terbit; `dueDate` pada respons dan PDF = tanggal invoice | Jatuh tempo = tanggal terbit + **termin**: `api_clients.invoiceTermDays` (hari kalender, 0–365) bila diisi, selain itu bawaan **Pengaturan perusahaan** (hari + dasar hitung) pada saat invoice dibuat (§6 "Invoice", §8.5). **Hanya angka `dueDate` yang berubah** (bidang dan bentuk kabel sama); web tidak perlu mengubah apa pun. Event berikutnya dan perubahan termin sesudahnya tidak mengubah invoice yang sudah terbit | Audit P7-5: invoice DP langsung jatuh tempo pada hari terbit dan esoknya tampil terlambat di piutang, dashboard, lonceng, dan digest padahal peserta baru membayar uang muka |
| 49 | Pesanan web terbuka bagi **semua** kredensial: `GET` status/PDF atas pesanan mana pun dijawab 200 selama kredensial berscope baca, `POST` dengan `externalId` yang sudah tercatat dijawab `200` berisi data pesanan itu walau dikirim kredensial lain | **Pesanan terikat ke kredensial pembuatnya** (pembuat invoice = pengguna sistem kredensial; tanpa kolom baru). `GET` atas pesanan kredensial lain → `404 INVOICE_NOT_FOUND` yang sama dengan pesanan yang belum ada; `POST` atas `externalId`/`orderId` milik kredensial lain → `422 EXTERNAL_ID_REUSED` / `422 REGISTRATION_MISMATCH` tanpa data pesanan (§4, §5.2, §5.3, §6 langkah 3 dan 10). Kredensial **pengganti** (bukan rotasi) tidak mewarisi pesanan lama | Audit PR #7 temuan P7-3: data pribadi peserta (nama, email, nomor invoice, PDF) tidak boleh terbaca kredensial lain; keberadaan pesanan tidak boleh bocor. Tidak ada alasan baru di katalog (yang sah di PR ini hanya `FRAUD_NOT_ACCEPTED` dan `TAX_PROFILE_MISMATCH`) |
| 50 | "Proses ulang" hanya memeriksa kredensial belum dicabut (scope `participant-payments:write` yang sudah dicabut tidak menghalangi); awalan kode produk `WEB-` tidak dicadangkan (staf dapat membuat/mengganti kode menjadi `WEB-17`, lalu produk itu "diambil alih" integrasi atau sebaliknya) | **Proses ulang** menolak kredensial yang scope tulisnya hilang (`409 CLIENT_SCOPE_MISSING`, tanpa efek samping; pagar endpoint, **bukan** alasan katalog); akun penerima/go-live/akun penampung dibaca ulang oleh pemrosesan (§8.4). **Awalan `WEB-` dicadangkan**: manusia tidak dapat membuat produk berawalan itu, mengganti kode menjadi berawalan itu, atau mengganti kode produk asal web (`WEB-<angka>`); integrasi tetap membuatnya, dan Administrator/Finance Manager tetap dapat mengubah atribut produk web, terutama menandainya "diakui saat terbit" (WI-1/#115) — kode tidak berubah (§8.10 butir 6). **Tidak ada perubahan bentuk kabel** | Audit PR #7 temuan P7-6. Penanda sistem produk = pola kode `WEB-<angka>` yang dicadangkan; tidak ada kolom baru di tabel `products` |
| 51 | Kiriman berikutnya untuk pesanan yang sama dengan jadwal program BERBEDA diabaikan diam-diam: event baru (jadwal tidak dibandingkan, §6 langkah 10) dan kiriman ulang `externalId` yang sama (dedupe → `200` walau jadwal/harga/email pendaftarannya berbeda dari invoice) | **Ditolak `422 REGISTRATION_MISMATCH`** (+`differences`: `program.scheduleId` / `program.scheduleStart` / `program.scheduleEnd`, dan untuk dedupe juga harga/diskon/program/email) bila berbeda dari yang tersimpan; isi identik penuh tetap `200` tanpa duplikat. Pembanding = cuplikan jadwal pada `payments.externalMeta.schedule`; pesanan tanpa cuplikan (dicatat sebelum R7-C7(c)) tidak dibandingkan jadwalnya. **Bentuk kabel tidak berubah**; web yang mengirim isi pendaftaran konsisten per pesanan tidak terpengaruh | Audit PR #7 temuan P7-6 ("jadwal berbeda pada kiriman kedua diabaikan diam-diam"; INSTRUKSI-PERBAIKAN-PR7 R7-C7(c)). `REGISTRATION_MISMATCH` sudah ada di katalog; yang sah bertambah di PR ini hanya `FRAUD_NOT_ACCEPTED` dan `TAX_PROFILE_MISMATCH` |
| 52 | — | **Hasil uji lintas sistem X2** (kontrak v1.2; HTTP nyata di mesin lokal, dua era dijalankan bergantian pada dua database scratch: FMS `next start` build produksi dari HEAD terhadap PostgreSQL, web `artisan fms:*` dengan `MAIL_MAILER=log` terhadap SQLite; kredensial dan rahasia hanya di lingkungan sementara). **Era kas** (S kosong; 18 invoice 00434–00451): DP berjadwal, penuh, mandiri tanpa jadwal, tanpa jadwal (DP), email tidak sah lalu perbaiki + bangun ulang (`…:r2`), jadwal terbalik/366/367 hari, promo (diskon 250.000 tercetak di PDF), rahasia salah (sirkuit terbuka, run kedua tidak menembak FMS), FMS dimatikan lalu dihidupkan (kunci sama, percobaan 2, satu invoice), idempotensi (kunci sama → `201` + `Idempotent-Replay`; kunci baru → `200` tanpa efek; badan beda → `IDEMPOTENCY_KEY_REUSED`; `externalId` sama isi beda → `EXTERNAL_ID_REUSED`; outbox dikembalikan PENDING dengan kunci sama → replay, jumlah invoice tidak bertambah), email berlampiran `%PDF` valid (INVOICE untuk DP, KWITANSI untuk penuh; teks PDF `GET` identik dengan lampiran) dan tidak ganda. **Era akrual** (S = 2026-11-07; 26 invoice 00434–00459): ulangan semua di atas, ditambah `PROGRAM_PERIOD_REQUIRED` (mandiri 10 tahun, tanpa jadwal, 367 hari) → produk `WEB-4`/`WEB-6`/`WEB-10` ditandai `AT_ISSUE` → "Proses ulang" FMS lalu "Kirim ulang" `…:r2` (`200` tanpa ganda, atau `201`), `PROGRAM_PERIOD_INVALID` (jadwal terbalik) → jadwal diperbaiki di web → bangun ulang `…:r2` (periode 10–12 Mar 2027 dengan rencana pengakuan seq 1), 366 hari dipetakan penuh (1 Mar 2027–29 Feb 2028). **Skenario baru v1.2** (era akrual, sebagian juga era kas): (i) `capture` + `accept` lewat jalur web nyata (`MidtransPaymentService::apply`) terbit 00446/00453 dengan `fraudStatus` tersimpan; `capture` + `challenge`/`deny` **tidak dibukukan web** (apply → pending, tanpa baris buku dan tanpa outbox, jadi tidak pernah sampai ke FMS); `capture` tanpa properti `fraud_status` dibukukan web tetapi outbox `NEEDS_ADMIN` `FRAUD_STATUS_TIDAK_DIKETAHUI` tanpa payload; langsung ke FMS (curl bertanda tangan) `capture` + `challenge`/`deny`/tanpa `fraudStatus` → `422 FRAUD_NOT_ACCEPTED` tanpa invoice/pelanggan/pembayaran dan baris Pengecualian `OPEN`, nilai asing (`review`) → `422` per field tanpa `reason`, kiriman ulang `capture` + `accept` dengan `externalId` sama dan kunci `…:r2` → `201` dan baris menutup `RESOLVED`; `settlement` + `fraud_status = deny` tetap diterima (00447, informasi saja); (ii) `isPkp = true` → `422 TAX_PROFILE_MISMATCH` tanpa pelanggan/produk/invoice (jumlah tidak berubah), web `NEEDS_ADMIN`; `isPkp = false` lalu "Proses ulang" FMS (invoice 00449 / 00454, `RESOLVED`) atau "Kirim ulang" web (`201`), kiriman ulang pesanan yang sudah diproses → `200` tanpa ganda, dan `fms:periksa-status` web menandai baris `SENT` setelah Finance memproses ulang (GET dengan kredensial pemilik tetap `200`; email terkirim sekali); (iii) akun penerima rekening bank biasa ditolak `422` saat kredensial dibuat dan saat diubah, akun penampung diterima; kredensial lama beralamat rekening biasa (SQL simulasi) → `409 ACCOUNT_NOT_CONFIGURED` pada pembayaran, lalu "Proses ulang" berhasil setelah dipulihkan; (iv) kredensial R (hanya baca) dan B (tulis) terhadap pesanan A: `GET` status dan PDF → `404 INVOICE_NOT_FOUND` dengan badan **identik** dengan pesanan yang tidak ada, A tetap `200`; B `POST` `externalId` milik A → `EXTERNAL_ID_REUSED`, event baru atas `orderId` milik A → `REGISTRATION_MISMATCH` (keduanya masuk Pengecualian atas nama B), R `POST` → `403`; (v) jatuh tempo DP = tanggal terbit + termin: kredensial kosong → +4 (bawaan Pengaturan perusahaan; tidak terlambat sampai lewat 26 Des), termin kredensial 10 → +10, termin 0 dihormati (terlambat esok harinya, sebagai pembanding v1.1); termin dibaca **saat invoice dibuat**, bukan saat pesanan dibuat di web; (vi) event kedua dengan jadwal berbeda, tanpa jadwal, atau `scheduleId` berbeda → `REGISTRATION_MISMATCH` (+`differences`), jadwal sama → `201`, `externalId` sama dengan jadwal berbeda → `REGISTRATION_MISMATCH` (bukan `200`); (vii) CSV settlement sintetis lewat service impor yang sama dengan layar: pembayaran cocok → `COCOK`, nominal beda (nominal program tanpa biaya layanan) → `SELISIH` `NOMINAL_BERBEDA`, belum muncul → `BELUM_DICOCOKKAN`, satu baris tak dikenal dihitung informasi; `capture` + `accept` → `COCOK`, baris `refund` → `SELISIH` `REFUND_CHARGEBACK`; berkas yang sama diimpor lagi oleh Finance Manager → `409`; berkas koreksi membalik `SELISIH` → `COCOK` (audit `status-changed`); `payment-checks`: web belum terbukti sampai `COCOK`; lonceng "belum dicocokkan lebih dari 2 hari" (tepat 2 hari tidak dihitung) dan "selisih belum ditinjau" muncul untuk Administrator **dan** Finance Manager serta hilang saat bersih; ringkasan harian (waktu dimajukan lewat argumen `now` fungsi `enqueueSettlementDigest`): hanya Administrator dan Finance Manager menerima, Staf dan pengguna sistem integrasi tidak, panggilan ulang tidak menggandakan, akhir pekan tidak mengirim; halaman `/integration-settlement` dan API melayani Administrator (`200`) dan menolak Staf (`404`/`403`); (viii) era akrual: `checkRunningAccrualBook` tanpa galat/diagnostik/bocor R10a, Σdebit = Σkredit akrual (106.650.000 per 22 Des 2026), buku kas seimbang 51.350.000 (akun Midtrans 40.350.000), `db:reconcile` bersih (26 invoice, 28 pembayaran); era kas: buku kas seimbang 42.250.000 (akun Midtrans 31.250.000 = 4-1100), `db:reconcile` bersih (18 invoice). Tambahan: "Proses ulang" menolak kredensial yang scope tulisnya dicabut (`409 CLIENT_SCOPE_MISSING`, tanpa efek samping, lalu dipulihkan) dan awalan `WEB-` ditolak untuk kode produk manusia (`WEBINAR-1` tetap diterima). **Tidak ada ketidakselarasan perilaku pada kabel; tidak ada perubahan kode.** Catatan lingkungan (bukan temuan): `TRUST_PROXY=true` dipasang pada FMS uji agar daftar IP melihat alamat soket lokal (tanpa itu `FORBIDDEN_IP`, sesuai desain); uji HTTP ini **tidak** membuktikan webhook server Midtrans (#105), format CSV nyata (§14c), maupun jalur "Bangun ulang" web yang mengambil `fraud_status` dari Midtrans (tanpa sandbox). Catatan web yang sudah dicakup §9 butir 13: kode web bawaan membaca `fraud_status` yang tidak ada sebagai `accept` saat membukukan uang, sehingga pesanan tampak lunas di web sementara FMS belum menerimanya; panel admin menampilkannya sebagai `NEEDS_ADMIN` sampai "Bangun ulang" | Bukti bahwa sisi web v1.2 dan FMS v1.2, yang diuji terpisah dengan tiruan, benar-benar selaras |

---

## 16. Yang BELUM dibangun (fase 2/3) dan batasan v1.1

> **[v1.1]** Butir "era buku akrual belum didukung" pada v1.0 **dihapus dari daftar ini**: era akrual kini dicakup oleh spesifikasi v1.1 (§5–§8). Butir bertanda **[v1.1]** sudah terimplementasi (§8.9, tahap FA1). Yang tercantum di bawah adalah hal yang **di luar cakupan** v1.1.

**Di FMS**
- **Pelunasan** otomatis (`kind = pelunasan` → `422 KIND_NOT_SUPPORTED`, masuk Pengecualian; Finance mencatat manual lalu menandai selesai), **refund**, **void**, dan **pembatalan pendaftaran** (§5.4).
- **Callback/webhook FMS → web** (mis. memberi tahu web setelah Proses ulang berhasil). Web memakai Kirim ulang atau `GET`.
- **Rekonsiliasi pencairan Midtrans → BCA** (pencocokan settlement report vs saldo akun Midtrans, penyesuaian residu fee): sekarang manual — Finance mencatat **Transfer** akun Midtrans → BCA dan entri kas untuk selisih (fase 3).
- **Laporan selisih web vs FMS** per `orderId`.
- **[v1.2, R7-C2] Pencocokan settlement — bagian yang belum ada** (§8.11 butir 10, §8.12 butir 3; layar, lonceng, dan ringkasan harian **sudah ada**, §8.12); yang belum: jalur tinjau manual SELISIH (tanda "ditinjau" + catatan), pencocokan ulang otomatis baris "tak dikenal", **filter "Sumber = Web" pada daftar Invoice** (usulan), dan **format CSV nyata belum diuji** (§14c).
- Pemberitahuan **email** untuk pengecualian (hanya lonceng dan notifikasi desktop), ekspor kotak masuk, dan pembersihan otomatis baris lama.
- **PPN** (kontrak mengasumsikan non-PKP; bila kelak PKP, kontrak naik versi). **[v1.2]** Sampai itu, pesanan baru ditolak `TAX_PROFILE_MISMATCH` selama profil pajak berstatus PKP (#110).
- **Batasan v1.1 — perubahan jadwal oleh web setelah invoice terbit (WI-8):** tidak disinkronkan; event berikutnya untuk `orderId` yang sama tidak mengubah invoice (**[v1.2, R7-C7(c)]** dan kini ditolak `REGISTRATION_MISMATCH` bila jadwalnya berbeda — tidak lagi diabaikan diam-diam; setelah Finance mengubah jadwal manual, cuplikan jadwal pembayaran pertama tidak ikut berubah, jadi event web berikutnya dengan jadwal baru tetap ditolak dan ditangani Finance di luar jalur otomatis). Finance mengubahnya **manual** lewat **Ubah jadwal** (izin `revenue:reschedule`). Sinkronisasi otomatis = fase 2.
- **Batasan v1.1 — Finance tidak mengisi periode saat Proses ulang (WI-5):** tidak ada layar "Proses ulang dengan Finance mengisi periode"; jalannya hanya web mengirim ulang dengan jadwal (kunci baru) atau produk ditandai "diakui saat terbit".
- **Batasan v1.1 — PDF invoice tidak diubah (WI-7):** tidak menampilkan nota kredit maupun periode program; "Sisa Tagihan" mengikuti ledger pembayaran. PDF nota kredit untuk jalur sistem dan perluasan DTO untuk refund/pembatalan otomatis adalah prasyarat fase 2.
- **Batasan v1.1 — nota kredit hanya terbaca, tidak diotomasi:** web melihat nota kredit lewat `credited`/`payable`/`settledByCreditNote`, dan pembayaran baru pada invoice yang sisanya sudah habis oleh nota kredit ditolak (`SETTLED_BY_CREDIT_NOTE`); pembuatan nota kredit dari refund/pembatalan yang dikirim web = fase 2.
- Respons PDF **biner** (hanya JSON base64).
- Endpoint **reimbursement** (scope terdaftar; endpoint belum ada).

**Di web utama (`web-trilogika-utama`)** — seluruh §9: outbox, pengirim terjadwal dengan retry, filter kelayakan, email peserta (belum ada infrastruktur email), status/tombol "Kirim ulang" di panel admin, dan konfigurasi `.env`.

---

## 17. Panduan uji sandbox untuk tim web

Uji di **FMS staging** (bukan produksi). Hasil uji dapat dilihat di FMS oleh Administrator/Finance (daftar Pelanggan dengan Sumber "Web utama", Invoice, Pembayaran, Kas & Bank, **Pengecualian integrasi**).

### 17.1 Yang disiapkan tim FMS

Administrator FMS menyiapkan sesuai §11 di staging: `APP_TIMEZONE=Asia/Jakarta` (atau kosong; zona lain membuat FMS menolak menyala, keputusan #99); `INTEGRATION_MASTER_KEY` terisi; akun Midtrans (saldo awal 0, tanggal saldo awal **sebelum** go-live); penomoran dikonfirmasi; **[v1.2] profil pajak non-PKP (Pajak → Ubah profil pajak: PKP tidak dicentang; bila dicentang pesanan baru ditolak `TAX_PROFILE_MISMATCH`)**; pengaturan perusahaan; kredensial dengan scope `participant-payments:write` **dan** `read`, akun penerima, dan **Tanggal go-live** (untuk uji, pakai tanggal kemarin atau hari ini; `paidAt` sebelum go-live ditolak). Tim web menerima `FMS_BASE_URL`, `FMS_KEY_ID`, `FMS_SECRET`.

**[v1.1] Staging berada di era kas sampai 2027-01-01.** `accrualStartDate` bawaan migrasi adalah 2027-01-01 (keputusan #68), sedangkan `paidAt` uji (hari ini) lebih awal dari itu, sehingga invoice uji bertanggal era kas: pesanan tanpa jadwal **tidak** ditolak karena periode. Untuk menguji aturan periode era akrual (§6, skenario §17.6b), operator FMS menyalakan buku akrual khusus di staging — caranya di §17.9.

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

Hasil yang diharapkan: `201`, `invoice.status = ISSUED`, `documentType = INVOICE`, `paymentStatus = PARTIAL`, `total 3250000`, `paid 1000000`, `balance 2250000`, `created` semua `true`. **[v1.1]** Tambahan pada `invoice`: `credited 0`, `payable 2250000`, `settledByCreditNote false`.

**[v1.1] Catatan jadwal pada contoh ini.** Contoh berjadwal 15–19 Feb 2027. Di staging era kas (tanggal bayar hari ini < 2027-01-01) jadwal itu **dipetakan ke periode baris** karena `scheduleEnd ≥ 2027-01-01` (tabel §6, baris 2), sehingga pesanan uji ikut tampil pada inventarisasi saldo awal akrual staging — wajar untuk data uji. Hasil HTTP-nya sama (`201`) pada kedua era. Untuk memastikan era kas **tidak** terpengaruh, kirim pesanan yang sama **tanpa** `scheduleStart`/`scheduleEnd` (hasil: `201`, tanpa periode).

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

**Kartu (`capture`) [v1.2].** Untuk pembayaran kartu yang dilaporkan sebagai `capture`, sertakan `fraudStatus` (nilai `fraud_status` Midtrans). Ubah blok `midtrans` pada payload di atas menjadi:

```json
"midtrans": { "orderId": "…", "transactionId": "…", "transactionStatus": "capture", "fraudStatus": "accept" }
```

`"fraudStatus": "accept"` → `201` seperti biasa; `challenge`/`deny`/tidak dikirim → `422 FRAUD_NOT_ACCEPTED` (§5.1, skenario 18a–18d di §17.6).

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
| 18a | **[v1.2]** Kartu `capture` + `challenge` | `dp.json` dengan `"transactionStatus": "capture"`, `"fraudStatus": "challenge"` | `422 FRAUD_NOT_ACCEPTED`; muncul di **Pengecualian integrasi** (tidak dapat di-Proses ulang); tidak ada invoice/pelanggan/pembayaran baru |
| 18b | **[v1.2]** `capture` tanpa `fraudStatus` | sama, field `fraudStatus` dihapus | `422 FRAUD_NOT_ACCEPTED` (bukan `400`, bukan diterima) |
| 18c | **[v1.2]** `capture` + `accept` | sama, `"fraudStatus": "accept"` | `201`; invoice terbit, pembayaran tercatat |
| 18d | **[v1.2]** Challenge lalu disetujui | kirim 18a, lalu kirim `settlement` (atau `capture` + `accept`) dengan `externalId` sama dan kunci `wp:<externalId>:r2` | yang kedua `201`; baris Pengecualian dari 18a menutup sendiri (*Sudah diproses*) |
| 18e | **[v1.2]** Pengaman PKP | Administrator mencentang **PKP** di Pajak → Ubah profil pajak, lalu kirim `dp.json` (pesanan **baru**) | `422 TAX_PROFILE_MISMATCH`; muncul di **Pengecualian integrasi**; tidak ada invoice/pelanggan/produk/pembayaran baru. Hilangkan centang PKP → **Proses ulang** → invoice terbit tanpa PPN. **Kembalikan profil ke non-PKP setelah uji** |
| 18f | **[v1.2]** Akun penampung (#108) | Di **staging**, Administrator mencoba memilih rekening bank biasa (mis. BCA) sebagai **Akun penerima pembayaran** kredensial uji; lalu menetapkan akun "Midtrans (dalam penyelesaian)" sebagai akun penampung dan memilihnya | Rekening biasa ditolak di layar (`422`, "bukan akun penampung payment gateway"); akun penampung diterima. Kiriman `dp.json` ke kredensial **lama** yang beralamat rekening biasa → `409 ACCOUNT_NOT_CONFIGURED` (muncul di Pengecualian; **Proses ulang** berhasil setelah akun penampung dipilih) |

`NUMBERING_NOT_CONFIRMED` hanya dapat diuji sebelum Administrator mengonfirmasi penomoran; `ACCOUNT_OPENING_DATE` baru terjadi bila saldo awal akun penerima diubah sesudah kredensial diatur; `CONCURRENT_DUPLICATE` timbul dari dua pengiriman identik yang benar-benar bersamaan (jawab: kirim ulang dengan kunci baru).

#### 17.6b Skenario era akrual [v1.1]

Jalankan **setelah** buku akrual dinyalakan di staging (§17.9) dan dengan `paidAt` ≥ `accrualStartDate` dan ≥ go-live. Tiap skenario memakai `orderId` dan `externalId` baru, kecuali disebut lain.

| # | Skenario | Cara memicu | Hasil yang diharapkan |
|---|----------|-------------|-----------------------|
| 19 | Jadwal sah | `dp.json` dengan `scheduleStart 2027-02-15` dan `scheduleEnd 2027-02-19` | `201`; baris invoice berperiode 15–19 Feb 2027 (terlihat di detail invoice); audit mesin `programPeriod = web` |
| 20 | Tanpa jadwal | hapus kedua field jadwal; produk `WEB-<id>` belum bertanda | `422 PROGRAM_PERIOD_REQUIRED`; muncul di **Pengecualian integrasi**; produk `WEB-<id>` ada di daftar **Produk** |
| 21 | Tandai produk, Proses ulang | Administrator/Finance Manager mengubah **Pengakuan pendapatan** produk menjadi "diakui saat terbit", lalu **Proses ulang** | pengecualian `RESOLVED`; invoice terbit **tanpa periode** (baris tampil "Diakui saat terbit"); web kirim ulang dengan kunci `…:r2` → `200` |
| 22 | Jadwal satu sisi | hanya `scheduleStart` | `422 PROGRAM_PERIOD_REQUIRED` (bukan "satu hari") |
| 23 | Jadwal terbalik | `scheduleEnd` lebih awal dari `scheduleStart` | `422 PROGRAM_PERIOD_INVALID` (**tidak** dapat diperbaiki lewat Proses ulang) |
| 24 | Rentang terlalu panjang | `2027-01-01` s.d. `2028-01-02` (367 hari inklusif); bandingkan `2027-01-01` s.d. `2028-01-01` (366 hari inklusif) | yang pertama `422 PROGRAM_PERIOD_REQUIRED`; yang kedua `201` |
| 25 | Jadwal sah menang atas "diakui saat terbit" | produk sudah bertanda "diakui saat terbit", kirim jadwal sah | `201`; baris berperiode (`programPeriod = web`) |
| 26 | Pembayaran sesudah nota kredit | Finance Manager menerbitkan nota kredit sebesar sisa tagihan pada invoice DP (di FMS), lalu web kirim DP kedua pesanan yang sama | `409 SETTLED_BY_CREDIT_NOTE`, masuk Pengecualian; `GET` menunjukkan `credited > 0`, `payable = 0`, `settledByCreditNote = true` |
| 27 | Buku ditutup | Finance menutup periode yang memuat tanggal bayar (kas dan akrual), lalu kirim | `409 BOOKS_CLOSED`; buka periode, **Proses ulang** |
| 28 | Era kas tidak menolak karena periode | kembalikan `accrualStartDate` ke bawaan 2027-01-01 (§17.9), `paidAt` hari ini, tanpa jadwal | `201`, tanpa periode (tidak pernah `PROGRAM_PERIOD_*`) |

### 17.7 Ringkasan `reason` dan tindakan web

Rincian lengkap di §7. Ringkasnya, yang dilakukan web ketika `POST` ditolak:

| `reason` | HTTP | Tindakan web |
|----------|:----:|--------------|
| `IDEMPOTENCY_IN_PROGRESS`, `429`, `5xx`, timeout | 409 / 429 / 5xx | Retry otomatis, backoff, **kunci SAMA** |
| `CONCURRENT_DUPLICATE` | 409 | Tunggu beberapa detik, kirim ulang **sekali** dengan kunci **baru** (`…:r<n>`) |
| `ACCOUNT_NOT_CONFIGURED`, `NUMBERING_NOT_CONFIRMED`, `BOOKS_CLOSED`, `ACCOUNT_OPENING_DATE`, `PAID_AT_IN_FUTURE`, `INVOICE_NUMBER_COLLISION` | 409 / 422 | Event `GAGAL`; Finance/Administrator memperbaiki di FMS lalu **Proses ulang**; web **Kirim ulang** (kunci baru → `200`) |
| `PRICE_MISMATCH`, `REGISTRATION_MISMATCH`, `KIND_MISMATCH`, `OVERPAYMENT`, `EXTERNAL_ID_REUSED`, `INVOICE_CANCELLED` | 422 / 409 | Event `GAGAL`; periksa data/ledger di web (kemungkinan bug); koreksi lalu **Kirim ulang** dengan kunci baru, atau Finance menangani manual |
| `FRAUD_NOT_ACCEPTED` **[v1.2]** | 422 | Event `GAGAL` (permanen, **tanpa** retry otomatis); jangan mengirim `capture` yang belum `accept`. Setelah Midtrans menyetujui: **Kirim ulang** dengan `externalId` sama, **kunci baru** (`…:r<n>`), status terbaru (`capture` + `accept` atau `settlement`). Bila ditolak/batal: Finance **Tandai selesai** (Proses ulang tidak membantu) |
| `TAX_PROFILE_MISMATCH` **[v1.2]** | 422 | Event `GAGAL` (permanen, **tanpa** retry otomatis); tidak ada yang perlu diubah di web — profil pajak **di FMS** berstatus PKP. Finance/Administrator mengoreksi lalu **Proses ulang**; web **Kirim ulang** (kunci baru → `200`). Bila lembaga memang PKP: hentikan pengiriman sampai ada keputusan baru (PPN) |
| `KIND_NOT_SUPPORTED` | 422 | Pelunasan belum otomatis: Finance mencatat manual di FMS; web tidak mengirim `pelunasan` sampai fase 2 |
| `PROGRAM_PERIOD_REQUIRED` **[v1.1]** | 422 | Event `GAGAL` (permanen, **tanpa** retry otomatis). Program berjadwal: perbaiki jadwal di web lalu **Kirim ulang** dengan kunci baru. Program tanpa jadwal/belajar mandiri: Finance memutuskan pengakuan per produk → tandai produk "diakui saat terbit" lalu **Proses ulang**; web **Kirim ulang** (kunci baru → `200`) |
| `PROGRAM_PERIOD_INVALID` **[v1.1]** | 422 | Event `GAGAL`; data jadwal di web terbalik — perbaiki lalu **Kirim ulang** dengan kunci baru (Proses ulang tidak membantu) |
| `SETTLED_BY_CREDIT_NOTE` **[v1.1]** | 409 | Event `GAGAL`; Finance menangani nota kredit/refund di FMS (§7), web tidak mengirim ulang otomatis |
| `reason` yang tidak dikenal **[v1.1]** | 4xx | Perlakukan sebagai permanen: `GAGAL`, berhenti retry otomatis, tampilkan `reason` ke admin web |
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
| **[v1.1]** Pesanan era akrual selalu `PROGRAM_PERIOD_REQUIRED` | Jadwal tidak terkirim, satu sisi, terbalik, atau lebih dari 366 hari inklusif (mis. jadwal belajar mandiri); `start_time`/`end_time` dipotong dengan zona UTC, bukan WIB; produk belum ditandai "diakui saat terbit" |
| **[v1.1]** `PROGRAM_PERIOD_REQUIRED` berulang setelah produk ditandai | Mengirim ulang dengan kunci yang sama (memutar galat lama) — pakai `…:r<n>`, atau Finance menekan **Proses ulang** |
| **[v1.2]** Semua pembayaran kartu `capture` ditolak `FRAUD_NOT_ACCEPTED` | Web tidak mengisi `payment.midtrans.fraudStatus` (kode web masih memperlakukan `fraud_status` kosong sebagai `accept`) atau mengirim `challenge`; kirim nilai `fraud_status` Midtrans apa adanya dan jangan mengirim `capture` yang belum `accept` (§9 butir 13) |
| **[v1.2]** Semua pesanan baru ditolak `TAX_PROFILE_MISMATCH` | Profil pajak perusahaan di FMS tercentang PKP (sengaja atau keliru); cek Pajak → Ubah profil pajak (hanya Administrator). Pesanan yang invoicenya sudah terbit tidak terpengaruh |
| **[v1.1]** Saldo di web "belum lunas" padahal Finance sudah menerbitkan nota kredit | Web membaca `balance`/`paymentStatus`; pakai `payable` dan `settledByCreditNote` (§5.1) |

### 17.9 Menguji era akrual di staging [v1.1]

Staging berada di **era kas** sampai 2027-01-01 (§17.1). Untuk menguji aturan periode program, **operator FMS** — yang memegang akses basis data staging; tidak ada layar maupun API untuk ini — menyalakan buku akrual dengan tanggal mulai di masa lampau:

```sql
-- HANYA di staging, dan HANYA sebelum saldo awal akrual dikunci.
-- Pilih tanggal yang <= tanggal bayar uji (paidAt) supaya invoice uji masuk era akrual:
UPDATE company_settings SET "accrualStartDate" = DATE '2026-12-01';

-- Kembali ke era kas (buku akrual belum aktif):
UPDATE company_settings SET "accrualStartDate" = NULL;
-- Atau kembali ke bawaan (keputusan #68):
UPDATE company_settings SET "accrualStartDate" = DATE '2027-01-01';
```

- **Jangan di produksi.** Produksi memakai 2027-01-01 (keputusan #68) dan tidak diubah lewat SQL.
- Trigger basis data menolak mengubah `accrualStartDate` bila saldo awal akrual sudah dikunci atau sudah ada foto penutupan akrual; staging yang dipakai untuk uji paralel buku akrual (UAT) sebaiknya memakai basis data uji terpisah.
- Pastikan `paidAt` uji ≥ `accrualStartDate` **dan** ≥ tanggal go-live kredensial; jangan mengunci saldo awal akrual atau menutup periode akrual di staging ini.
- Payload contoh §17.3 sudah berjadwal; skenario §17.6b menggeser jadwal/produk untuk tiap kasus. Hasil dapat dicocokkan dengan §10.1 (saldo 1-1300, 2-1300, 4-1100 pada buku besar/neraca basis akrual untuk tanggal yang sudah lewat).
- Setelah selesai, kembalikan nilainya (skenario 28 memerlukan bawaan 2027-01-01).

---

_Dokumen ini dibuat dari pembacaan kode FMS dan pembacaan read-only repositori web utama (commit `dd449f0`); v1.0 menyesuaikannya dengan implementasi FMS fase 1; v1.1 (2026-12-20) menambahkan spesifikasi era buku akrual (kemudian diimplementasikan pada tahap FA1; deviasi di §15b) berdasarkan pembacaan kode FMS sesudah penggabungan dengan `main` (commit merge `567e810`) dan pembacaan read-only model jadwal program di repositori web utama. v1.2 (2026-12-21) menambahkan pengaman dan pencocokan dari keputusan CEO #104–#117 dan temuan audit PR #7 (paket R7-C1 … R7-C8); perubahan sisi web untuk v1.2 ada di repositori web (commit `f2e5581`, `f7b49cf`) dan tidak termasuk PR ini. PR #7 tidak mengubah repositori web utama._
