# Usulan Keputusan (dari sesi developer)

> **Aturan (#98a):** sesi developer **tidak** mencatat keputusan di `BUSINESS-DECISIONS.md` atau `RENCANA-AKRUAL.md` §1. Usulan ditulis di sini,
> lalu developer berhenti dan menunggu jawaban CEO. Jawaban dicatat oleh CEO atau sesi audit. Kolom *Status* diperbarui setelah dijawab; teks usulan
> tidak diubah (koreksi dicoret dan diberi rujukan).

| No | Tanggal | Topik | Status |
|---|---|---|---|
| U-1 | 21 Des 2026 | #17 zona waktu bertentangan dengan B-17 | ~~Menunggu CEO~~ **Disetujui CEO 21 Des 2026: opsi A (#17: "Tidak dapat diubah (B-17)")** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) → **dicatat sebagai #99 oleh sesi audit, 21 Des 2026** |
| U-2 | 21 Des 2026 | Urutan kode akun pada hash foto (C-18) — pengesahan perubahan `period-hash.ts` | ~~Menunggu CEO~~ **Disetujui CEO 21 Des 2026: opsi A (sahkan urutan hash code unit C-18)** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) → **dicatat sebagai #100 oleh sesi audit, 21 Des 2026** |
| U-3 | 21 Des 2026 | Selisih PPN > Rp1 setelah nota kredit pada invoice berpembayaran lama: galat atau peringatan `db:reconcile` | ~~Menunggu CEO~~ **Dijawab CEO 21 Des 2026: opsi A (tetap GALAT)** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) → **dicatat sebagai #101 oleh sesi audit, 21 Des 2026** |
| U-4 | 21 Des 2026 | R6-B1: penyesuaian berbatas mode pada 7 berkas test integrasi lama + 2 skip beralasan (perluasan pengecualian §2.4 #90(b)) | **Disetujui CEO 21 Des 2026: opsi A** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) |
| W-1 | 21 Des 2026 | Integrasi web utama → FMS fase 1: enam butir keputusan integrasi + sembilan pertanyaan terbuka kontrak §14 (isi yang sebelumnya ditulis sebagai baris bernomor 88 versi PR #7; audit P7-G1/P7-G2) | **Menunggu CEO** — lembar keputusan [`KEPUTUSAN-CEO-PR7-2026-12-21.md`](KEPUTUSAN-CEO-PR7-2026-12-21.md) butir 2a–2g dan 3.1–3.9; belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) |
| W-2 | 21 Des 2026 | Integrasi web utama → FMS di era buku akrual: ketetapan WI-1…WI-11 (isi yang sebelumnya ditulis sebagai baris bernomor 89 versi PR #7; audit P7-G1/P7-G2/P7-G3) | **Menunggu CEO** — lembar keputusan [`KEPUTUSAN-CEO-PR7-2026-12-21.md`](KEPUTUSAN-CEO-PR7-2026-12-21.md) butir 1a, 4a–4d, 5a; belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) |
| W-3 | 21 Des 2026 | Pengecualian aturan main RENCANA-AKRUAL §2 oleh PR #7: kolom baru pada tabel lama `invoices` dan `payments` (§2.3), trigger baru pada tabel lama (`invoices_external_immutable`, `customers_external_immutable`; K-12), penggantian indeks unik pelanggan dengan indeks parsial, dan perubahan 14 berkas test lama (§2.4) (audit P7-G5) | **Menunggu CEO** — setelah dijawab, sesi audit menambahkannya ke RENCANA §2 dengan nomor keputusan |
| W-4 | 21 Des 2026 | Retensi data pribadi pada `integration_events.requestBody` (audit P7-6; INSTRUKSI-PERBAIKAN-PR7 R7-C7(d)) | **Menunggu CEO** — pengerjaan menunggu keputusan |

---

## U-1 · #17 "Ubah `APP_TIMEZONE`" bertentangan dengan B-17 (R6-A3, temuan A-03)

**Pertanyaan.** Keputusan #17 (zona waktu) menulis di kolom *Cara mengubah*: "Ubah `APP_TIMEZONE`". Sejak P1 B-17 (PR #6), aplikasi **menolak
start** bila `APP_TIMEZONE` diisi selain `Asia/Jakarta` (`src/server/env.ts`), karena trigger buku akrual di database meng-hard-code
`Asia/Jakarta` untuk tanggal batal invoice (migrasi `20261213000000`, `20261214000100`). Petunjuk #17 kini tidak dapat diikuti.

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Kolom *Cara mengubah* #17 menjadi: *"Tidak dapat diubah (B-17); aturan buku akrual di database memakai Asia/Jakarta."* | Dokumen keputusan sesuai perilaku aplikasi; tidak ada perubahan kode |
| B | Biarkan #17; B-17 dicabut | Trigger akrual harus dibuat mengikuti zona aplikasi (migrasi baru) — pekerjaan baru, tidak boleh masuk PR #6 (#98c) |

**Rekomendasi developer:** opsi A. Perusahaan hanya beroperasi di WIB; mengubah zona waktu setelah buku akrual berjalan akan menggeser tanggal batal
invoice di sekitar tengah malam ke bulan lain.

**Jawaban CEO:** "U-1 dan U-2 setuju" — disampaikan langsung oleh CEO di sesi developer, 21 Des 2026 → **opsi A (#17: "Tidak dapat diubah (B-17)")**. Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit.

---

## U-2 · Pengesahan perubahan urutan hash foto C-18 (R6-A4, temuan A-05(c))

**Pertanyaan.** P2 C-18 (PR #6) mengganti cara mengurutkan kode akun saat menghitung hash foto penutupan (buku kas & buku akrual) dan foto saldo
awal akrual: dari `localeCompare` (bergantung locale server) menjadi urutan *code unit* (`byCode` di `src/server/services/period-hash.ts`).
Fungsi ini juga dipakai foto **buku kas**, sehingga menyentuh aturan main RENCANA §2 butir 4 ("hash foto semua periode tertutup tetap cocok").
Perubahan ini belum punya nomor keputusan.

**Bukti hash tersimpan tetap cocok** (laporan audit PR #6 §5, "C-18 (urutan hash)"):
- untuk kode berformat `d-dddd`, urutan baru identik dengan `localeCompare` ~~(diuji 600 ribu pasang acak; `tests/unit/p2-c18-hash-order.test.ts`)~~ (koreksi: diuji **auditor** 600 ribu pasang acak — laporan audit §5; test repo `tests/unit/p2-c18-hash-order.test.ts` memakai sampel ±2.400 kode);
- validasi bagan akun memaksa format `d-dddd`, sehingga semua kode yang ada mengikuti format itu;
- skrip `scripts/sql/pra-deploy-c18-kode-akun.sql` menjadi **penghenti keras** bila ada kode di luar format itu (DEPLOYMENT §7.4 blok 0.2 (4));
- sesudah deploy, `npm run db:reconcile` memverifikasi semua foto kas, saldo awal, dan foto akrual.

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Sahkan C-18 sebagai keputusan baru: urutan hash = code unit; syarat: skrip pra-deploy C-18 kosong dan `db:reconcile` cocok setelah deploy | Hash tidak lagi bergantung locale server/Node; tidak ada hash tersimpan yang berubah |
| B | Tolak; kembalikan `localeCompare` | Hash tetap bergantung locale (risiko foto tidak cocok bila server/Node berganti locale); perubahan kode di PR #6 |

**Rekomendasi developer:** opsi A.

**Jawaban CEO:** "U-1 dan U-2 setuju" — disampaikan langsung oleh CEO di sesi developer, 21 Des 2026 → **opsi A (sahkan urutan hash code unit C-18)**. Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit.

---

## U-3 · Selisih PPN > Rp1 setelah nota kredit pada invoice yang punya pembayaran sebelum buku akrual (P6-2, temuan A-09)

**Pertanyaan.** R6-A5 menetapkan: selisih PPN setelah nota kredit > Rp1 per invoice = **GALAT** `db:reconcile` (menghentikan rilis/rollback).
Pada invoice yang punya **pembayaran sebelum tanggal mulai buku akrual**, selisih itu dapat berasal dari PPN pembayaran lama (pembulatan /
pencatatan buku kas sebelum 2027), bukan dari nota kredit. Contoh: refund ≥ 1 Jan 2027 menerbitkan nota kredit otomatis pada invoice lama, dan
selisih PPN lama ikut terhitung. Saat ini (setelah P6-2) kasus itu **tetap GALAT**, dengan keterangan "periksa juga PPN pembayaran lama".

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (berlaku sekarang)** | Selalu GALAT | `db:reconcile` gagal sampai selisih ditinjau & diperbaiki (data lama perlu koreksi oleh Administrator bersama akuntan); risiko rilis tertahan oleh data 2026 |
| B | PERINGATAN bila invoice punya pembayaran < tanggal mulai buku akrual **dan** selisih ≤ selisih PPN pembayaran lama yang sudah tercatat di peringatan "invoice lunas … pembayaran lama"; selain itu GALAT | Data lama tidak menahan rilis; perlu aturan hitung "selisih PPN pembayaran lama" yang disahkan konsultan pajak |
| C | PERINGATAN untuk semua invoice berpembayaran lama, tanpa batas nominal (yang sempat dipakai di `d1a43f6`, dicabut P6-2) | Paling longgar — selisih besar pun hanya peringatan (alasan temuan P6-2) |

**Rekomendasi developer:** A sampai ada data nyata. Jalankan `db:reconcile` di staging (salinan produksi, S dimundurkan) sebelum 6 Jan: bila
tidak ada kasus, A cukup; bila ada, putuskan B bersama konsultan pajak (Nur Sahbir Khan, #96).

**Jawaban CEO:** "U-3 tetap galat" — disampaikan langsung oleh CEO di sesi developer, 21 Des 2026 → **opsi A**. Kode sudah sesuai (P6-2, `69c17ea`); tidak ada perubahan kode. Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit.

---

## U-4 · R6-B1: perluasan pengecualian §2.4 (#90(b)) ke 7 berkas test integrasi lama (temuan A-04)

**Pertanyaan.** Agar ±151 test alur lama berjalan di mode "buku akrual aktif" (`TEST_ACCRUAL_START`, `npm run test:prod-config`), tujuh berkas
test integrasi LAMA — `invoice-flow`, `payment-refund`, `payment-refund-reversal`, `dp-money-account`, `period-round1-closing`,
`period-round2-adversarial`, `period-round3-fuzz` — perlu penyesuaian kecil yang **hanya aktif di mode itu** (di mode biasa masukan & assertion
identik), ditambah dua test yang di-skip di mode itu dengan alasan (bayar ulang setelah refund ≥ 1 Jan memang ditolak K-11/#72, dicakup test nota
kredit), serta jam palsu opsional (`TEST_FAKE_TODAY`) di `tests/helpers/integration-env.ts` untuk mode ketiga (S = 2027-01-01, hari ini < S).

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Perluas #90(b) ke 7 berkas + helper; 2 skip beralasan | ±149/151 test berjalan di mode S aktif (target audit ≥ 90%) |
| B | Tidak mengubah test lama | 7 berkas tetap dikecualikan; target A-04 tidak tercapai |

**Jawaban CEO:** "Opsi A: setuju" — disampaikan langsung oleh CEO di sesi developer, 21 Des 2026 → **opsi A**. Pencatatan sebagai keputusan
bernomor di `BUSINESS-DECISIONS.md` dan baris pengecualian di RENCANA §2 mengikuti nomor itu (CEO/sesi audit).


---

## W-1 · Integrasi web utama → FMS fase 1: enam butir keputusan integrasi dan sembilan pertanyaan terbuka kontrak (R7-A1; audit PR #7, temuan P7-G1 dan P7-G2)

**Asal-usul (fakta; tidak dilebih-lebihkan dan tidak dikurangi).**

- Enam butir di bawah **disampaikan langsung oleh CEO di sesi developer** pada brief integrasi, 19 Des 2026, bersama permintaan: *"Catat keputusan ini dan susun kontrak API nya untuk saya review dulu"*. Kontrak [`INTEGRASI-WEB-UTAMA.md`](INTEGRASI-WEB-UTAMA.md) disusun sesudahnya, untuk di-review CEO.
- Sembilan pertanyaan terbuka kontrak (§14) **dijawab CEO di sesi developer 20 Des 2026** dengan kalimat *"1-9 saya setuju semua sesuai usulan"*.
- Sesi developer lalu mencatat keduanya di `BUSINESS-DECISIONS.md` (mula-mula sebagai "#68" pada 15 Des, nomor yang bentrok, lalu diberi nomor ulang 88 pada 20 Des tanpa memeriksa PR #6) dan menandai kontrak "disetujui pemilik". Itu **bukan** pencatatan resmi: pencatatan keputusan adalah wewenang CEO/sesi audit (#98a), dan nomor 88 versi PR #7 bertabrakan dengan keputusan buku akrual bernomor sama (I-4/I-5/I-7) yang sudah dikonfirmasi CEO 21 Des 2026 (audit PR #6/#7/#8 §4, P7-G1/P7-G2).
- R7-A1 mengeluarkan baris itu dari `BUSINESS-DECISIONS.md` di branch PR #7 (versi `main` dipakai seluruhnya) dan memindahkan isinya ke sini. **Belum ada satu pun butir di bawah yang tercatat sebagai keputusan bernomor.** Nomor resmi (#103 dst.) diberikan sesi audit setelah CEO menjawab lembar keputusan (jawaban paling lambat 8 Jan 2027).

**Pertanyaan.** Apakah CEO mengonfirmasi (atau mengubah) enam butir integrasi fase 1 berikut dan jawaban atas sembilan pertanyaan terbuka kontrak, agar dicatat resmi? Kode fase 1 sudah dibuat mengikuti butir-butir ini, tetapi PR #7 belum di-merge dan belum ada di produksi.

**Isi usulan (dari kontrak §1).**

| # | Butir | Konsekuensi teknis (sebagaimana terimplementasi) |
|---|---|---|
| 1 | Invoice **terbit otomatis** tanpa persetujuan Finance; pengamannya laporan/kotak **Pengecualian integrasi** | Endpoint membuat dan menerbitkan invoice dalam satu transaksi, oleh pengguna sistem berperan Finance Manager. Penolakan bisnis masuk kotak Pengecualian (lonceng + notifikasi desktop). Ini pengecualian atas pola Staf-ajukan / Finance-Manager-setujui (#23, #75) — lihat juga W-2 (WI-10) |
| 2 | Dibuat akun kas **"Midtrans (dalam penyelesaian)"**; pembayaran masuk ke sana, pencairan ke BCA dicatat Finance sebagai **Transfer** | Kredensial integrasi punya pengaturan *Akun penerima pembayaran* dan *Tanggal go-live*. Pencairan = fase 3 (di luar PR ini) |
| 3 | **Biaya layanan Midtrans tidak dicatat** per transaksi; selisih kecil dibereskan saat pencairan | `payment.amount` = nominal program; `serviceFee`/`grossAmount` hanya informasi di `payments.externalMeta` |
| 4 | **Tanpa PPN** (asumsi non-PKP) | Produk dan baris invoice tanpa konfigurasi pajak. Bila Trilogika PKP atau kelak PKP → kontrak versi baru (lihat pertanyaan 5a di lembar keputusan) |
| 5 | **Satu pelanggan per peserta**, kunci unik = **email** (huruf kecil) | Pelanggan asal web diidentifikasi `(web-utama, email)`, bukan nama+kota |
| 6 | **Hanya pesanan online berbayar setelah tanggal go-live** yang dibuatkan invoice; gratis, manual, dan data lama tidak | Filter di web dan di FMS (`BEFORE_GO_LIVE`) |

Mekanisme: web mencatat pembayaran terverifikasi → outbox → `POST /api/integration/v1/participant-payments` (HMAC + `Idempotency-Key` + kunci alami `externalId`) → FMS membuat dan menerbitkan invoice serta mencatat pembayaran dalam satu transaksi → web menarik PDF dan mengirim email. Pendaftaran/pembayaran peserta tidak pernah menunggu FMS.

**Sembilan pertanyaan terbuka kontrak (§14) dan usulannya.**

| # | Pertanyaan | Usulan |
|---|---|---|
| 3.1 | Satuan baris invoice | "Peserta" |
| 3.2 | Pengguna sistem | Satu pengguna sistem non-login per kredensial |
| 3.3 | Email peserta kosong/tidak sah | Tidak dikirim ke FMS; ditandai "perlu tindakan admin" di web |
| 3.4 | Rekening di invoice DP | Rekening BCA lembaga |
| 3.5 | Pengirim & isi email | Templat disetujui pemilik (dikirim web; sakelar email bawaan mati) |
| 3.6 | Residu pembulatan saat pencairan | Lebih → 4-2100 Pendapatan Lain-lain; kurang → 6-1800 Administrasi & Biaya Bank (manual Finance) |
| 3.7 | Nama program berubah setelah invoice terbit | Invoice lama tidak berubah (snapshot) |
| 3.8 | Kegagalan permanen lalu diperbaiki | Web mengirim ulang dengan `Idempotency-Key` baru; anti-ganda tetap terjaga oleh `externalId` |
| 3.9 | Pesanan dengan promo/referral | Hanya potongan harga yang dicatat; kode promo sebagai informasi |

**Catatan implementasi v1.0** (tidak mengubah enam butir; daftar lengkap deviasi dari draf v0.1 ada di kontrak §15): (a) akun penerima dan go-live diatur per kredensial; tanggal saldo awal akun harus sebelum go-live dan pembayaran sesudah saldo awal akun (`ACCOUNT_OPENING_DATE`); akun Midtrans dibuat Administrator; (b) pelaku invoice/pembayaran = pengguna sistem non-login per kredensial (peran Finance Manager); (c) pembayaran web dicatat sebagai pembayaran biasa (bukan DP-saat-terbit, tanpa bukti file) dan penerimaan kas serupa tidak pernah menolaknya (penanda `AUTO:` + audit); (d) kiriman ulang untuk `externalId` yang sudah tercatat selalu dijawab `200` meski buku kemudian ditutup, dan setelah perbaikan di FMS web memakai `Idempotency-Key` baru; (e) kotak **Pengecualian integrasi** (izin `integration:exceptions`) menyimpan payload lengkap agar **Proses ulang** dapat dijalankan Finance; **Tandai selesai** wajib beralasan dan tidak membukukan apa pun; (f) pelanggan asal web tidak muncul di pilihan invoice, nama pelanggan lama tidak ditimpa; (g) pelunasan, refund, void, dan pembatalan pendaftaran belum diotomasi (fase 2 = PR terpisah, #98c).

**Rekomendasi auditor** (lembar keputusan CEO, bagian 2–3; bukan jawaban CEO): 2a setuju **bersyarat** (pencocokan harian dengan laporan settlement Midtrans; FM meninjau daftar invoice otomatis mingguan; kotak Pengecualian bersih sebelum tutup buku); 2b setuju, dengan sistem **mewajibkan** akun penerima = akun penampung; 2c setuju; 2d setuju bila lembaga memang non-PKP, **dengan pengaman** (pengaturan PKP → pesanan ditolak ke Pengecualian); 2e dan 2f setuju; 2g (usulan auditor: `fraud_status` wajib untuk `capture`, pencocokan harian settlement) belum ada di kode — pekerjaan Bagian C INSTRUKSI-PERBAIKAN-PR7, menunggu jawaban CEO; sembilan pertanyaan: setujui sesuai usulan. Bagian C **tidak** dikerjakan sebelum CEO menjawab.

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Catat enam butir dan sembilan jawaban seperti di atas (dengan syarat/pengaman rekomendasi auditor) sebagai keputusan bernomor #103 dst. | Kontrak v1.x diberi rujukan nomor resmi (INSTRUKSI D4); kode fase 1 tetap |
| B | Ubah atau tolak butir tertentu (mis. 1: FM tetap menyetujui; 4: invoice berpajak) | Kontrak direvisi (versi) lebih dulu, baru kode; perubahan dapat berarti pekerjaan baru di PR #7 |

**Jawaban CEO:** belum ada jawaban pada lembar keputusan. Yang sudah disampaikan langsung oleh CEO di sesi developer: enam butir (brief integrasi 19 Des 2026, lihat Asal-usul) dan *"1-9 saya setuju semua sesuai usulan"* atas sembilan pertanyaan (20 Des 2026). Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit (#98a); status W-1 tetap **Menunggu CEO** sampai itu.

---

## W-2 · Integrasi web utama → FMS di era buku akrual: ketetapan WI-1…WI-11 (R7-A1/R7-A2; audit PR #7, temuan P7-G1, P7-G2, P7-G3)

**Asal-usul (fakta; tidak dilebih-lebihkan dan tidak dikurangi).**

- Isi ini ditulis sesi developer pada 20 Des 2026 sebagai kontrak v1.1 dan dicatat di `BUSINESS-DECISIONS.md` sebagai baris bernomor 89 versi PR #7 — nomor yang bentrok dengan keputusan buku akrual bernomor sama (PPN B-11, sudah dikonfirmasi CEO 21 Des 2026). Sesudah buku akrual digabung, integrasi fase 1 memerlukan penyesuaian untuk invoice bertanggal ≥ `accrualStartDate`, karena penerbitan invoice mensyaratkan periode pelaksanaan program per baris (#70).
- **Ketetapan era akrual ini tidak pernah dijawab CEO.** Dua di antaranya, WI-1 dan WI-2, sudah tertulis di kontrak dan di baris lama sebagai "default yang dipakai, perlu persetujuan pemilik". Tidak ada yang tercatat resmi bernomor di `BUSINESS-DECISIONS.md` (wewenang CEO/sesi audit, #98a). WI-10 (pengecualian maker ≠ checker) bergantung pada butir 1 di W-1.
- Label **WI-1…WI-11** menggantikan label berawalan "K" yang sebelumnya dipakai kontrak v1.1 (R7-A2), agar tidak tertukar dengan kode K di `RENCANA-AKRUAL.md` §1 yang milik buku akrual.
- Lembar keputusan CEO: [`KEPUTUSAN-CEO-PR7-2026-12-21.md`](KEPUTUSAN-CEO-PR7-2026-12-21.md) (butir 1a, 4a–4d, 5a); nomor resmi #103 dst. diberikan sesi audit setelah CEO menjawab (jawaban paling lambat 8 Jan 2027).

**Pertanyaan.** Apakah CEO mengonfirmasi (atau mengubah) ketetapan WI-1…WI-11 berikut untuk invoice integrasi bertanggal ≥ 1 Jan 2027, agar dicatat resmi?

**Aturan umum (era kas tidak berubah).** Era kas (tanggal invoice < `accrualStartDate`, atau tanggal itu kosong) tidak berubah dan tidak pernah ditolak karena periode. Kontrak dinaikkan ke v1.1 secara **aditif** (web v1.0 yang mengabaikan field tak dikenal tetap jalan). Pemetaan jadwal → periode baris (tanggal invoice = tanggal `paidAt` WIB event pertama yang diproses; S = `accrualStartDate`): S kosong → tanpa periode; tanggal invoice < S → petakan `scheduleStart/End` hanya bila lengkap, sah (selesai ≥ mulai, ≤ 366 hari inklusif) **dan** `scheduleEnd` ≥ S, selain itu tanpa periode dan tidak pernah menolak; tanggal invoice ≥ S → petakan bila lengkap dan sah; bila tidak ada jadwal yang dapat dipakai dan produk `WEB-<id>` bertanda "diakui saat terbit" (`AT_ISSUE`) → tanpa periode; selain itu tolak `422` `PROGRAM_PERIOD_INVALID` (selesai < mulai) atau `PROGRAM_PERIOD_REQUIRED` (kosong, satu sisi, atau > 366 hari). Pra-cek ini murni dan dijalankan sebelum nomor invoice dialokasikan.

**Isi usulan.**

| Label | Butir | Ketetapan | Catatan |
|---|---|---|---|
| **WI-1** | Pesanan web tanpa jadwal sah pada invoice ≥ S | **Ditolak ke kotak Pengecualian** (`PROGRAM_PERIOD_REQUIRED`); FMS **tidak pernah diam-diam memilih tanggal** (pengakuan pendapatan = kebijakan akuntansi, #70). Akuntan memutuskan **per produk**; bila memang diakui saat terbit, Administrator/Finance Manager menandai produk `WEB-<id>` "diakui saat terbit" lalu **Proses ulang**. Produk `WEB-<id>` tetap tersimpan walau permintaan ditolak supaya dapat ditandai | Default yang dipakai |
| **WI-2** | Tanggal go-live dan pembuatan akun Midtrans | Rekomendasi dokumen/checklist (**bukan** perubahan kode): go-live ≥ 2027-01-01; akun kas Midtrans dibuat sebelum Desember 2026 ditutup dengan tanggal saldo awal ≤ 2026-12-31, atau bila dibuat sesudahnya tanggal saldo awal ≥ 2027-01-01 dan go-live ≥ 2027-01-02 | Default yang dipakai. Auditor menyarankan **diganti** oleh jawaban 1a: go-live setelah tutup buku Januari 2027; akun Midtrans dengan tanggal saldo awal ≥ 1 Jan 2027, di luar masa pembekuan 23 Des 2026 – 5 Jan 2027 |
| **WI-3** | Rentang jadwal > 366 hari | Dianggap **tidak ada jadwal** (tidak dipotong) | Ketetapan teknis |
| **WI-4** | Jadwal satu sisi (hanya mulai atau hanya selesai) | **Tidak lengkap** (bukan "satu hari") | Ketetapan teknis |
| **WI-5** | "Proses ulang dengan Finance mengisi periode" | **Tidak ada layar**: cukup web kirim ulang (`wp:<externalId>:r<n>`) atau produk ditandai `AT_ISSUE` | Ketetapan teknis |
| **WI-6** | Nota kredit pada DTO invoice | Bidang aditif `credited`, `payable`, `settledByCreditNote` (invoice) dan `refunded` (`payments[]`); `balance` dan `paymentStatus` tetap dari ledger pembayaran. Alasan pengecualian `SETTLED_BY_CREDIT_NOTE` (409; kelanjutan #78) | Ketetapan teknis |
| **WI-7** | PDF invoice menampilkan nota kredit/periode | **Tidak diubah** (ditunda) | Ketetapan teknis |
| **WI-8** | Perubahan jadwal oleh web setelah invoice terbit | **Manual oleh Finance** (**Ubah jadwal**, `revenue:reschedule`) pada fase 1 | Ketetapan teknis |
| **WI-9** | Pemeriksaan tutup periode | Butir **PERINGATAN** "pengecualian integrasi OPEN bertanggal ≤ akhir bulan" (membuka kembali bulan akrual yang beku itu mahal) | Ketetapan teknis |
| **WI-10** | Terbit otomatis oleh pengguna sistem vs pola Staf-ajukan / FM-setujui (#23, #75) | **Pengecualian terdokumentasi** (maker ≠ checker): pengguna sistem berperan Finance Manager menerbitkan draftnya sendiri; tidak ada aturan kode maker ≠ checker pada invoice. Kontrol pengganti: kotak Pengecualian, audit mesin dan layanan, pra-cek harga, idempotensi | Bergantung pada W-1 butir 1; auditor: ikuti jawaban 2a |
| **WI-11** | Komunikasi ke Finance | Panduan dan checklist go-live menjelaskan bahwa laporan resmi = akrual (#69): pembayaran web tidak menjadi pendapatan sampai program berjalan; **laba kas ≠ laba akrual** | Ketetapan teknis |

Alasan pengecualian baru (katalog 13 → 16): `PROGRAM_PERIOD_REQUIRED` (422), `PROGRAM_PERIOD_INVALID` (422), `SETTLED_BY_CREDIT_NOTE` (409). Tidak ada `ACCRUAL_PERIOD_CLOSED` (kunci akrual selalu bagian dari kunci kas); pesan trigger akrual yang kalah balapan diterjemahkan ke `BOOKS_CLOSED`. Contoh hitung tangan (harga 3.500.000 − diskon 250.000, DP 1.000.000, program 15–19 Feb 2027): terbit `Dr 1-1300 3.250.000 / Cr 2-1300 3.250.000`; bayar `Dr akun Midtrans 1.000.000 / Cr 1-1300 1.000.000`; 19 Feb `Dr 2-1300 / Cr 4-1100 3.250.000`. Seluruh aturan: kontrak §5–§7, §10, §14b; tes: `participant-payments-eras.test.ts`, `participant-payments-accrual-race.test.ts`, `period-integration-exceptions.test.ts`.

**Rekomendasi auditor** (lembar keputusan CEO, bagian 4; bukan jawaban CEO): 4a (WI-1) setuju; 4b (WI-2) diganti oleh 1a; 4c (WI-3…WI-9 dan WI-11) setuju; 4d (WI-10) ikut jawaban 2a. Pertanyaan 5a (status PKP Trilogika Edutama) memengaruhi W-1 butir 4.

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Catat WI-1, WI-3…WI-9, WI-11 sesuai usulan, WI-2 mengikuti jawaban 1a, WI-10 mengikuti jawaban 2a | Kontrak v1.x mengacu nomor keputusan resmi (INSTRUKSI D4); kode era akrual tetap |
| B | Ubah WI-1 (mis. pesanan tanpa jadwal otomatis diakui saat terbit, atau Finance mengisi periode saat Proses ulang) atau WI-2 (go-live lebih awal) | Kontrak direvisi (versi) lebih dulu, baru kode |

**Jawaban CEO:** belum ada. Ketetapan era akrual tidak pernah dijawab CEO (lembar keputusan 21 Des 2026 menunggu jawaban paling lambat 8 Jan 2027). Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit (#98a); status W-2 tetap **Menunggu CEO**.

---

## W-3 · Pengecualian aturan main RENCANA-AKRUAL §2 oleh PR #7 (R7-A3; audit PR #7, temuan P7-G5)

**Asal-usul.** RENCANA-AKRUAL §2 mensyaratkan migrasi aditif tanpa mengubah tabel lama (§2.3), trigger baru pada tabel lama hanya dengan keputusan + test + hanya menolak (§2.2, K-12), dan test lama tidak diubah (§2.4). PR #7 menyimpang dari ketiganya tanpa catatan keputusan (audit P7-G5: "perilakunya setara dan beruji, tetapi tidak tercatat"). Karena RENCANA §2 hanya diubah dengan nomor keputusan, pengecualiannya dicatat di sini sebagai **usulan** (bukan di RENCANA §2); setelah CEO menjawab, sesi audit menambahkannya ke RENCANA §2. Semua perubahan skema ada di satu migrasi, `20261223000000_integration_participant_payments` (sebelumnya bernomor `20261220000000`; diganti nama pada R7-B1 agar berurutan setelah migrasi main terbaru `20261222000000_r6b3_program_end_index`; isi SQL tidak diubah). Migrasi tidak berisi `INSERT`/`UPDATE` data: baris lama tidak diubah dan tidak dipindahkan.

**Pertanyaan.** Apakah CEO mengesahkan keempat pengecualian di bawah (dengan bukti kesetaraan perilaku data lama) sebagai pengecualian RENCANA §2 bernomor?

**Butir 1 — kolom baru pada tabel lama (§2.3).**

| Tabel lama | Kolom baru (semuanya nullable / berbawaan netral) | Pagar baru |
|---|---|---|
| `invoices` | `externalSource TEXT`, `externalRef TEXT` | CHECK `invoices_external_pair` (keduanya NULL atau keduanya terisi tak kosong); indeks unik `(externalSource, externalRef)` |
| `payments` | `externalSource TEXT`, `externalRef TEXT`, `externalMeta JSONB` | CHECK `payments_external_pair`; indeks unik `(externalSource, externalRef)`; tabel tetap append-only (`payments_append_only` membandingkan seluruh baris, jadi kolom baru otomatis tak berubah) |
| `customers` *(tidak tercantum di §2.3, dicatat demi kelengkapan)* | `externalSource TEXT`, `externalRef TEXT` | CHECK `customers_external_pair`; indeks unik `(externalSource, externalRef)` |
| `users` *(idem)* | `isSystem BOOLEAN NOT NULL DEFAULT false` | — |
| `api_clients` *(idem; tabel integrasi sejak migrasi 20261105)* | `goLiveDate DATE`, `receivingCashAccountId UUID`, `systemUserId UUID` | FK `RESTRICT`; indeks unik `systemUserId` |

Tabel baru: `integration_events` (+ enum `IntegrationEventStatus`). Tidak ada kolom lama yang berubah arti, tidak ada `ALTER` atas kolom lama.

*Bukti perilaku data lama setara.* Baris lama mendapat `NULL`/`NULL` (atau `false`): CHECK pasangan meloloskan `NULL`/`NULL`, dan indeks unik tidak membuat dua baris `NULL` bentrok. Test: `integration-schema.test.ts` — "invoices: asal eksternal › (sumber, ref) unik: invoice kedua dengan pasangan sama ditolak; invoice biasa (NULL) tidak pernah bentrok" dan "payments: asal eksternal › (sumber, ref) unik; pembayaran biasa (NULL) tak bentrok; externalMeta menyimpan JSON apa adanya"; `invoice-tx.test.ts` — "pembungkus publik createDraft TIDAK menulis kolom/asal eksternal ke invoice maupun audit" dan "getInvoiceDtoSystem › sama persis dengan getInvoice milik Administrator"; `cash-golden.test.ts` — "test emas buku kas (identik byte per byte dengan baseline)" (baseline kas **tidak diperbarui**). Bukti migrasi pada data (R7-B1, 21 Des 2026): database scratch diisi kode `main` dengan 7 invoice (terbit, batal, draft, diajukan; sebagian berpajak), 8 pembayaran (termasuk pembalikan dan refund), 2 nota kredit, 6 rencana pengakuan (termasuk perubahan jadwal), 2 entri kas; sesudah migrasi integrasi diterapkan **jumlah baris dan checksum md5 atas kolom lama di ke-50 tabel lama identik** dengan sebelumnya, `prisma migrate diff` menyatakan tidak ada drift, dan `npm run db:reconcile` bersih.

**Butir 2 — trigger baru pada tabel lama (K-12).** `invoices_external_immutable` dan `customers_external_immutable` (keduanya `BEFORE UPDATE`, fungsi `trg_external_origin_immutable()`): **hanya menolak** (`RAISE EXCEPTION`, `restrict_violation`), dan hanya bila baris **sudah** berasal dari sumber eksternal (`externalSource`/`externalRef` terisi) lalu nilainya diubah atau dikosongkan. Baris lama (NULL) tidak pernah ditolak; mengisi baris NULL satu kali diperbolehkan; fungsi pagar invoices yang besar (`trg_invoices_guard`) tidak ditulis ulang; trigger tidak mengubah `NEW`. Berbeda dari trigger K-12 lain, pembatasnya bukan tanggal ≥ `S` melainkan **data bertanda asal eksternal** (hanya ada pada data hasil integrasi). Interaksi dengan trigger `main` (R7-B1): urutan `BEFORE UPDATE` pada `invoices` = `invoices_external_immutable` → `invoices_guard` → `invoices_yy_accrual_period` → `invoices_zz_inclusive_tax` → `invoices_zz_issue_lock` (`AFTER`: `invoices_recognition_plans`); migrasi `20261216`–`20261222` milik `main` tidak menyentuh `invoices`, `customers`, `payments`, maupun objek bernama sama. Test: `integration-schema.test.ts` — "invoices: asal eksternal › trigger: setelah terisi tidak boleh diubah atau dikosongkan (draft maupun terbit); mengisi baris NULL sekali boleh"; `web-customers.test.ts` — "skema › trigger: asal eksternal pelanggan tidak boleh diubah/dikosongkan setelah terisi; kolom lain bebas; baris manual boleh diisi sekali".

**Butir 3 — penggantian indeks unik pelanggan (pelonggaran terbatas).** `customers_normalizedName_cityKey_key` (unik atas semua baris) diganti indeks unik **parsial** `customers_identity_manual_key` pada `(normalizedName, cityKey) WHERE externalSource IS NULL`. Alasan: dua peserta web bernama sama (email berbeda) harus boleh ada (W-1 butir 5). Semua pelanggan lama `externalSource IS NULL`, sehingga himpunan baris dan aturan keunikan untuk data lama **persis sama**; yang longgar hanya pelanggan asal web. Test: `integration-schema.test.ts` — "pembersihan tes & katalog › indeks pelanggan manual bersifat unik PARSIAL (WHERE externalSource IS NULL) dan indeks lama sudah tidak ada"; `web-customers.test.ts` — "pelanggan MANUAL dengan nama+kota sama ditolak di DB (indeks parsial), juga untuk kota kosong" dan "pelanggan manual kembar tetap DITOLAK KERAS (tak dapat ditimpa confirmDistinct) — walau ada banyak peserta web bernama sama"; test lama yang **tidak diubah** `master-data.test.ts` — "pelanggan › pencegahan duplikasi: identik ditolak; mirip butuh konfirmasi; NPWP/email sama terdeteksi".

**Butir 4 — test lama yang diubah (§2.4).** Daftar sebenarnya dari `git diff 7a7d490..625ef01` pada berkas `tests/` berstatus **M** adalah **14 berkas** (bukan hanya enam): enam berkas mengubah **assertion lama**, delapan berkas hanya **menambah** isi. Tidak ada assertion peran Staf yang dilonggarkan.

| Berkas | Isi perubahan | Assertion lama berubah? |
|---|---|---|
| `tests/unit/finance-misc.test.ts` | (a) daftar izin selisih Finance Manager − Staf bertambah `integration:exceptions` (judul test ikut diperluas); (b) daftar menu sidebar ADMIN dan FINANCE bertambah "Pengecualian integrasi" (STAF tetap) | **Ya** |
| `tests/unit/ui-helpers.test.ts` | urutan menu FINANCE bertambah "Pengecualian integrasi" | **Ya** |
| `tests/unit/push.test.ts` | Finance Manager: daftar kategori yang dimuat bertambah `integration.exception`; Staf: daftar kategori terlarang bertambah `integration.exception`; satu test baru (izin kategori) | **Ya** (daftar diperluas) |
| `tests/e2e/rbac.spec.ts` | daftar menu FINANCE bertambah "Pengecualian integrasi"; daftar URL yang harus 403 bagi Staf bertambah `/api/integration/exceptions`; halaman `/integration-exceptions` 404 bagi Staf | **Ya** (daftar diperluas) |
| `tests/e2e/finance.spec.ts` | daftar menu FINANCE bertambah "Pengecualian integrasi" | **Ya** |
| `tests/e2e/ui-theme-dashboard.spec.ts` | jumlah tautan menu ponsel (laci) 14 → 15 dan tautan "Pengecualian integrasi" tampak | **Ya** |
| `tests/e2e/integration.spec.ts` | blok baru: pengaturan akun penerima + go-live + checklist kesiapan; tolak go-live tidak sesudah saldo awal | Tidak (tambahan) |
| `tests/e2e/push-notifications.spec.ts` | assertion kategori `integration.exception` untuk Finance/Administrator (ada) dan Staf (tidak ada, 403) | Tidak (tambahan) |
| `tests/e2e/global-setup.ts`, `tests/helpers/db.ts` | `integration_events` ditambahkan ke daftar `TRUNCATE` | Tidak (daftar tabel) |
| `tests/integration/push-notifications.test.ts` | impor + test baru: pengguna sistem tak pernah penerima; kategori `integration.exception` | Tidak (tambahan) |
| `tests/integration/role-matrix.test.ts` | impor + lima kasus baru (kredensial dan pengecualian integrasi) | Tidak (tambahan) |
| `tests/integration/ui-dashboard-search.test.ts` | impor + satu test lonceng "pengecualian integrasi" | Tidak (tambahan) |
| `tests/unit/integration-signing.test.ts` | satu test baru: scope pembayaran peserta | Tidak (tambahan) |

Penyebab semua perubahan assertion lama sama: **satu izin baru** (`integration:exceptions`, Finance Manager dan Administrator), **satu menu baru** ("Pengecualian integrasi") dan **satu kategori notifikasi baru** (`integration.exception`). Tidak ada assertion dilonggarkan atau dihapus; perilaku Staf dan perilaku yang ada sebelumnya tidak berubah. *Bukti:* empat berkas unit di atas (`finance-misc`, `ui-helpers`, `push`, `integration-signing`) dan tiga test integrasi (`role-matrix`, `push-notifications`, `ui-dashboard-search`) dijalankan pada R7-A3 (21 Des 2026, database uji dibangun ulang dari seluruh migrasi termasuk migrasi `main`) bersama lima berkas bukti butir 1–3 (`integration-schema`, `web-customers`, `invoice-tx`, `master-data`, `cash-golden`): **12 berkas, 237 test lulus**. Spesifikasi E2E di tabel (rbac, finance, ui-theme-dashboard, integration, push-notifications) **tidak dijalankan pada tahap ini**; E2E dijalankan pada tahap verifikasi tersendiri.

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Sahkan keempat butir sebagai pengecualian RENCANA §2 bernomor, dengan syarat test bukti di atas tetap lulus; sesi audit menambahkannya ke §2 | PR #7 dapat diaudit ulang tanpa temuan P7-G5 |
| B | Tolak sebagian (mis. kolom pada `customers`/`users`/`api_clients` dipindah ke tabel pendamping, atau indeks parsial diganti pendekatan lain) | Migrasi dan kode integrasi diubah dan diuji ulang — pekerjaan baru di PR #7 |

**Rekomendasi developer:** opsi A. Perilaku data lama terbukti setara (bukti di atas); semua pagar baru hanya menolak atau hanya berlaku untuk data bertanda eksternal.

**Jawaban CEO:** belum ada. Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dan baris pengecualian di RENCANA §2 mengikuti nomor itu (CEO/sesi audit, #98a). Status W-3 tetap **Menunggu CEO**.

---

## W-4 · Retensi data pribadi `integration_events.requestBody` (R7-A3; audit PR #7, temuan P7-6; INSTRUKSI-PERBAIKAN-PR7 R7-C7(d))

**Pertanyaan.** Kotak **Pengecualian integrasi** menyimpan **badan permintaan lengkap** (`integration_events.requestBody`, JSONB) agar Finance dapat menekan **Proses ulang**. Badan itu memuat data pribadi peserta (nama, email, telepon, instansi) dan **tidak dibuang** (audit P7-6: "data pribadi disimpan tanpa batas waktu"). Berapa lama data itu boleh disimpan dalam bentuk utuh?

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Sesudah baris ditutup (RESOLVED atau DISMISSED) lebih dari **90 hari**, kolom pribadi dalam `requestBody` (nama, email, telepon, instansi) **dikaburkan**; bagian non-pribadi (`orderId`, `payment.paidAt`, nominal, program) dipertahankan | Proses ulang atas baris tertutup yang sudah dikaburkan tidak mungkin lagi; baris OPEN tidak disentuh |
| B | Tetap disimpan tanpa batas waktu | Risiko data pribadi tertahan selamanya; perlu kebijakan perlindungan data tersendiri |
| C | Angka lain (mis. 30/180 hari) atau baris OPEN pun dikaburkan setelah batas | Ditentukan CEO |

**Rekomendasi developer:** opsi A, dengan pekerja pembersih terjadwal (mengubah baris `integration_events` saja; bukan buku kas) dan test. **Pengerjaan menunggu keputusan** (#98c: tidak menambah fitur sebelum diputuskan); sampai itu perilaku tetap seperti sekarang.

**Jawaban CEO:** belum ada. Status W-4 **Menunggu CEO**; pencatatan oleh CEO/sesi audit (#98a).
