# Usulan Keputusan (dari sesi developer)

> **Aturan (#98a):** sesi developer **tidak** mencatat keputusan di `BUSINESS-DECISIONS.md` atau `RENCANA-AKRUAL.md` §1. Usulan ditulis di sini,
> lalu developer berhenti dan menunggu jawaban CEO. Jawaban dicatat oleh CEO atau sesi audit. Kolom *Status* diperbarui setelah dijawab; teks usulan
> tidak diubah (koreksi dicoret dan diberi rujukan).

| No | Tanggal | Topik | Status |
|---|---|---|---|
| U-1 | 21 Des 2026 | #17 zona waktu bertentangan dengan B-17 | ~~Menunggu CEO~~ **Disetujui CEO 21 Des 2026: opsi A (#17: "Tidak dapat diubah (B-17)")** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) → **dicatat sebagai #99 oleh sesi audit, 21 Des 2026** |
| U-2 | 21 Des 2026 | Urutan kode akun pada hash foto (C-18) — pengesahan perubahan `period-hash.ts` | ~~Menunggu CEO~~ **Disetujui CEO 21 Des 2026: opsi A (sahkan urutan hash code unit C-18)** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) → **dicatat sebagai #100 oleh sesi audit, 21 Des 2026** |
| U-3 | 21 Des 2026 | Selisih PPN > Rp1 setelah nota kredit pada invoice berpembayaran lama: galat atau peringatan `db:reconcile` | ~~Menunggu CEO~~ **Dijawab CEO 21 Des 2026: opsi A (tetap GALAT)** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) → **dicatat sebagai #101 oleh sesi audit, 21 Des 2026** |
| U-4 | 21 Des 2026 | R6-B1: penyesuaian berbatas mode pada 7 berkas test integrasi lama + 2 skip beralasan (perluasan pengecualian §2.4 #90(b)) | **Disetujui CEO 21 Des 2026: opsi A** — dicatat sesi audit sebagai **#103** |
| U-5 | 21 Des 2026 | P6-8: kolom nota kredit laporan Piutang/Jatuh Tempo pada paket PR #5 (`7a7d490`) — kolom CSV bergeser dua kali bila PR #5 di-deploy terpisah | ~~Menunggu CEO~~ **Disetujui CEO 22 Des 2026: opsi A** — dicatat sesi audit sebagai **#118** |
| W-3 | 21 Des 2026 | Pengecualian aturan main RENCANA-AKRUAL §2 oleh PR #7: kolom baru pada tabel lama `invoices` dan `payments` (§2.3), trigger baru pada tabel lama (`invoices_external_immutable`, `customers_external_immutable`; K-12), penggantian indeks unik pelanggan dengan indeks parsial, dan perubahan 14 berkas test lama (§2.4) (audit P7-G5) | ~~**Menunggu CEO** — setelah dijawab, sesi audit menambahkannya ke RENCANA §2 dengan nomor keputusan~~ **Dijawab CEO 22 Des 2026 → #119 (disahkan, opsi A)** — syarat #119: bukti kesetaraan (butir 1–4 di bawah) dan test emas kas tetap lulus tanpa memperbarui baseline; perubahan tabel/test lama berikutnya oleh integrasi wajib usulan baru. Pencatatan di BUSINESS-DECISIONS dan RENCANA §2 = wewenang sesi audit (#98a) |
| W-4 | 21 Des 2026 | Retensi data pribadi pada `integration_events.requestBody` (audit P7-6; INSTRUKSI-PERBAIKAN-PR7 R7-C7(d)) | ~~**Menunggu CEO** — pengerjaan menunggu keputusan~~ **Dijawab CEO 22 Des 2026 → #120 (opsi A)** — dikaburkan > 90 hari setelah ditutup + pembersihan terjadwal harian untuk jawaban idempotensi (7 hari); pengerjaan: paket R7-E7 (wajib sebelum go-live) — **terimplementasi pada 22 Des 2026** (kontrak §8.13; jadwal: DEPLOYMENT.md bagian 5b) |
| W-5 | 21 Des 2026 | Pembayaran web yang sudah dibalik atau direfund di FMS tidak dapat "dibersihkan" dari lonceng dan ringkasan harian pencocokan settlement (tinjauan adversarial tahap R; kontrak §8.12 butir 3) | ~~**Menunggu CEO** — pengerjaan menunggu keputusan~~ **Dijawab CEO 22 Des 2026 → #121 (opsi C)** — catatan tinjauan di tabel integrasi baru; **dikerjakan R7-E8** (terimplementasi; kontrak §8.12 butir 3a) |
| P-1 | 23 Des 2026 | #137 PKP-4: layanan profil pajak menolak field `isPkp` — 7 test lama memanggil `updateTaxProfile` dengan `isPkp` | ~~Menunggu CEO~~ **Dijawab CEO 23 Des 2026 → #149 (opsi A)** — dikerjakan paket PKP-4 |
| P-2 | 23 Des 2026 | #137 PKP-5: pagar PPN invoice manual — fixture test bawaan non-PKP, 75 test lama di 25 berkas (dan e2e) menerbitkan invoice ber-PPN | ~~Menunggu CEO~~ **Dijawab CEO 23 Des 2026 → #150 (opsi C: PKP-5 DITUNDA** sampai pendapat konsultan pajak, bersama PKP-6/P13-1) — kode PKP-5 tidak di-commit, 25 berkas test tidak diubah; rancangan di catatan rilis |

> **Catatan penomoran (R7-A1, revisi 21 Des 2026).** Usulan integrasi web utama dinomori mulai **W-3**: dua usulan awal sebelumnya (integrasi fase 1 beserta sembilan pertanyaan kontrak, dan ketetapan WI-1…WI-11 era buku akrual) sudah **dijawab CEO pada 21 Des 2026** dan dicatat sesi audit sebagai keputusan resmi **#104–#117** di [`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md), sehingga tidak ada lagi di daftar ini (lembar keputusan: [`KEPUTUSAN-CEO-PR7-2026-12-21.md`](KEPUTUSAN-CEO-PR7-2026-12-21.md); pemetaan label kontrak → nomor resmi: [`INTEGRASI-WEB-UTAMA.md`](INTEGRASI-WEB-UTAMA.md) §1.1). Nomor W-3 dan W-4 tidak diganti agar rujukan yang sudah beredar tetap berlaku.

> **Nomor keputusan W-3, W-4, W-5 (R7-E4, 22 Des 2026).** CEO menjawab ketiganya pada audit ulang PR #7 (`AUDIT-ULANG-PR7-2026-12-22.md` §4 butir 4a, 4b, 4c); sesi audit mencatatnya sebagai **W-3 = #119** (disahkan, opsi A), **W-4 = #120** (opsi A + pembersihan terjadwal harian), dan **W-5 = #121** (opsi C), bersama **#122** (tanggal go-live integrasi tetap #104) dan **#123** (kotak Pengecualian wajib bersih sebelum tutup buku; memperjelas #107(3) atas #116/WI-9). Nomor-nomor itu dicatat di `BUSINESS-DECISIONS.md` pada **branch audit PR #10** dan **belum ada** di salinan berkas itu pada branch PR #7 ini: developer tidak menulis ke `BUSINESS-DECISIONS.md` maupun `RENCANA-AKRUAL.md` §1–§2 (#98a), dan salinan versi branch harus tetap sama persis dengan `main`. Berkas dari PR #10 masuk `main` **sebelum PR #7 di-merge**, sehingga rujukan #119–#123 di dokumen PR #7 menjadi valid pada saat merge. Teks usulan di bawah tidak diubah (kalimat yang sudah tidak berlaku dicoret dan diberi rujukan).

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

## U-5 · P6-8: urutan kolom laporan Piutang / Invoice Jatuh Tempo pada paket PR #5 (deploy 6 Jan)

**Latar.** Laporan **Daftar Piutang** dan **Invoice Jatuh Tempo** (modul Laporan; CSV/Excel) di produksi saat ini berkolom: Nomor, Pelanggan,
Tanggal, Jatuh Tempo, Total Invoice, Dibayar, Sisa Tagihan, Hari Terlambat, Umur Piutang. PR #5 (WP-05) menyisipkan **Nota Kredit** dan **Sisa
setelah Nota Kredit** **di tengah** (sesudah Sisa Tagihan). Perbaikan P6-8 (branch `claude/wonderful-archimedes-hj018u`, sesudah PR #6) memindahkan
kedua kolom itu ke **akhir** baris. Namun paket rilis PR #5 yang ditetapkan #97 adalah `7a7d490` (tanpa perbaikan ini).

**Akibat per jalur deploy (#97):**
- **Deploy gabungan 6 Jan** (PR #5 + PR #6 sekaligus, termasuk perbaikan P6-8): urutan kolom lama **tidak bergeser**; dua kolom baru di akhir.
- **PR #5 sendiri 6 Jan (`7a7d490`), PR #6 menyusul 6–20 Jan:** kolom bergeser **dua kali** — 6 Jan (kolom ke-8/9 menjadi Nota Kredit/Sisa
  setelah Nota Kredit) dan lagi saat PR #6 (kembali ke urutan lama + dua kolom di akhir). Lembar/makro Excel yang membaca posisi kolom
  perlu disesuaikan dua kali.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Paket PR #5 tetap `7a7d490`. Catatan rilis & pengumuman ke pengguna ekspor (FM/Admin) menyebut pergeseran pada jalur terpisah; pada jalur gabungan tidak ada pergeseran | Tanpa perubahan paket yang sudah diuji; pengguna ekspor diberi tahu |
| B | Paket PR #5 baru = `7a7d490` + satu commit pemindahan kolom (SHA baru di gerbang PR #5) | Kolom tidak pernah bergeser; paket PR #5 harus diuji ulang (CI lokal + gerbang 1–2 PR #5 diisi ulang) dan runbook/gerbang diperbarui SHA-nya |
| C | Tetapkan deploy **gabungan** 6 Jan sebagai satu-satunya jalur | Kolom tidak bergeser; menghapus jalur cadangan "PR #5 sendiri" di #97 |

**Rekomendasi developer:** A — risikonya kosmetik (urutan kolom ekspor, angka tidak berubah) dan pengguna ekspor sedikit; B/C mengubah paket atau
jadwal rilis yang sudah disahkan. Bila FM memakai makro/lembar yang membaca posisi kolom laporan Piutang, pilih B.

**Jawaban CEO:** "U-5 opsi A setuju" — disampaikan langsung oleh CEO di sesi developer, 22 Des 2026 → **opsi A** (paket PR #5 tetap
`7a7d490`; pengguna ekspor diberi tahu). Pemberitahuan ditambahkan di catatan rilis PR #5 (`CATATAN-RILIS-AKRUAL-P0.md` §4) dan PR #6. Pencatatan
sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dilakukan CEO/sesi audit.

---

## W-3 · Pengecualian aturan main RENCANA-AKRUAL §2 oleh PR #7 (R7-A3; audit PR #7, temuan P7-G5)

**Asal-usul.** RENCANA-AKRUAL §2 mensyaratkan migrasi aditif tanpa mengubah tabel lama (§2.3), trigger baru pada tabel lama hanya dengan keputusan + test + hanya menolak (§2.2, K-12), dan test lama tidak diubah (§2.4). PR #7 menyimpang dari ketiganya tanpa catatan keputusan (audit P7-G5: "perilakunya setara dan beruji, tetapi tidak tercatat"). Karena RENCANA §2 hanya diubah dengan nomor keputusan, pengecualiannya dicatat di sini sebagai **usulan** (bukan di RENCANA §2); setelah CEO menjawab, sesi audit menambahkannya ke RENCANA §2. Semua perubahan skema **pada tabel lama** (butir 1–3 di bawah) ada di satu migrasi, `20261223000000_integration_participant_payments` (sebelumnya bernomor `20261220000000`; diganti nama pada R7-B1 agar berurutan setelah migrasi main terbaru `20261222000000_r6b3_program_end_index`; isi SQL tidak diubah). Migrasi tidak berisi `INSERT`/`UPDATE` data: baris lama tidak diubah dan tidak dipindahkan. Tahap C menambah tiga migrasi lain (`20261224000000_integration_clearing_account`, `20261224000100_integration_invoice_term`, `20261224000200_integration_settlement_matching`) yang hanya membuat **tabel integrasi baru** dan satu kolom opsional di `api_clients` (tabel integrasi; baris `api_clients` pada tabel di bawah); rinciannya di catatan tahap C di akhir butir 4.

**Pertanyaan.** Apakah CEO mengesahkan keempat pengecualian di bawah (dengan bukti kesetaraan perilaku data lama) sebagai pengecualian RENCANA §2 bernomor?

**Butir 1 — kolom baru pada tabel lama (§2.3).**

| Tabel lama | Kolom baru (semuanya nullable / berbawaan netral) | Pagar baru |
|---|---|---|
| `invoices` | `externalSource TEXT`, `externalRef TEXT` | CHECK `invoices_external_pair` (keduanya NULL atau keduanya terisi tak kosong); indeks unik `(externalSource, externalRef)` |
| `payments` | `externalSource TEXT`, `externalRef TEXT`, `externalMeta JSONB` | CHECK `payments_external_pair`; indeks unik `(externalSource, externalRef)`; tabel tetap append-only (`payments_append_only` membandingkan seluruh baris, jadi kolom baru otomatis tak berubah) |
| `customers` *(tidak tercantum di §2.3, dicatat demi kelengkapan)* | `externalSource TEXT`, `externalRef TEXT` | CHECK `customers_external_pair`; indeks unik `(externalSource, externalRef)` |
| `users` *(idem)* | `isSystem BOOLEAN NOT NULL DEFAULT false` | — |
| `api_clients` *(idem; tabel integrasi sejak migrasi 20261105)* | `goLiveDate DATE`, `receivingCashAccountId UUID`, `systemUserId UUID`; **[R7-C6, tahap C]** `invoiceTermDays INTEGER` (migrasi `20261224000100_integration_invoice_term`) | FK `RESTRICT`; indeks unik `systemUserId`; CHECK `api_clients_invoiceTermDays_range` (NULL atau 0–365) |

Tabel baru: `integration_events` (+ enum `IntegrationEventStatus`); **[tahap C]** `integration_clearing_accounts`, `integration_settlement_matches`, `integration_settlement_batches`, `integration_settlement_rows` (+ enum `SettlementMatchStatus`, `SettlementRowOutcome`). Tidak ada kolom lama yang berubah arti, tidak ada `ALTER` atas kolom lama.

*Bukti perilaku data lama setara.* Baris lama mendapat `NULL`/`NULL` (atau `false`): CHECK pasangan meloloskan `NULL`/`NULL`, dan indeks unik tidak membuat dua baris `NULL` bentrok. Test: `integration-schema.test.ts` — "invoices: asal eksternal › (sumber, ref) unik: invoice kedua dengan pasangan sama ditolak; invoice biasa (NULL) tidak pernah bentrok" dan "payments: asal eksternal › (sumber, ref) unik; pembayaran biasa (NULL) tak bentrok; externalMeta menyimpan JSON apa adanya"; `invoice-tx.test.ts` — "pembungkus publik createDraft TIDAK menulis kolom/asal eksternal ke invoice maupun audit" dan "getInvoiceDtoSystem › sama persis dengan getInvoice milik Administrator"; `cash-golden.test.ts` — "test emas buku kas (identik byte per byte dengan baseline)" (baseline kas **tidak diperbarui**). Bukti migrasi pada data (R7-B1, 21 Des 2026): database scratch diisi kode `main` dengan 7 invoice (terbit, batal, draft, diajukan; sebagian berpajak), 8 pembayaran (termasuk pembalikan dan refund), 2 nota kredit, 6 rencana pengakuan (termasuk perubahan jadwal), 2 entri kas; sesudah migrasi integrasi diterapkan **jumlah baris dan checksum md5 atas kolom lama di ke-50 tabel lama identik** dengan sebelumnya, `prisma migrate diff` menyatakan tidak ada drift, dan `npm run db:reconcile` bersih.

**Butir 2 — trigger baru pada tabel lama (K-12).** `invoices_external_immutable` dan `customers_external_immutable` (keduanya `BEFORE UPDATE`, fungsi `trg_external_origin_immutable()`): **hanya menolak** (`RAISE EXCEPTION`, `restrict_violation`), dan hanya bila baris **sudah** berasal dari sumber eksternal (`externalSource`/`externalRef` terisi) lalu nilainya diubah atau dikosongkan. Baris lama (NULL) tidak pernah ditolak; mengisi baris NULL satu kali diperbolehkan; fungsi pagar invoices yang besar (`trg_invoices_guard`) tidak ditulis ulang; trigger tidak mengubah `NEW`. Berbeda dari trigger K-12 lain, pembatasnya bukan tanggal ≥ `S` melainkan **data bertanda asal eksternal** (hanya ada pada data hasil integrasi). Interaksi dengan trigger `main` (R7-B1): urutan `BEFORE UPDATE` pada `invoices` = `invoices_external_immutable` → `invoices_guard` → `invoices_yy_accrual_period` → `invoices_zz_inclusive_tax` → `invoices_zz_issue_lock` (`AFTER`: `invoices_recognition_plans`); migrasi `20261216`–`20261222` milik `main` tidak menyentuh `invoices`, `customers`, `payments`, maupun objek bernama sama. Test: `integration-schema.test.ts` — "invoices: asal eksternal › trigger: setelah terisi tidak boleh diubah atau dikosongkan (draft maupun terbit); mengisi baris NULL sekali boleh"; `web-customers.test.ts` — "skema › trigger: asal eksternal pelanggan tidak boleh diubah/dikosongkan setelah terisi; kolom lain bebas; baris manual boleh diisi sekali".

**Butir 3 — penggantian indeks unik pelanggan (pelonggaran terbatas).** `customers_normalizedName_cityKey_key` (unik atas semua baris) diganti indeks unik **parsial** `customers_identity_manual_key` pada `(normalizedName, cityKey) WHERE externalSource IS NULL`. Alasan: dua peserta web bernama sama (email berbeda) harus boleh ada — satu pelanggan per peserta, dikenali dari email (keputusan CEO #111). Semua pelanggan lama `externalSource IS NULL`, sehingga himpunan baris dan aturan keunikan untuk data lama **persis sama**; yang longgar hanya pelanggan asal web. Test: `integration-schema.test.ts` — "pembersihan tes & katalog › indeks pelanggan manual bersifat unik PARSIAL (WHERE externalSource IS NULL) dan indeks lama sudah tidak ada"; `web-customers.test.ts` — "pelanggan MANUAL dengan nama+kota sama ditolak di DB (indeks parsial), juga untuk kota kosong" dan "pelanggan manual kembar tetap DITOLAK KERAS (tak dapat ditimpa confirmDistinct) — walau ada banyak peserta web bernama sama"; test lama yang **tidak diubah** `master-data.test.ts` — "pelanggan › pencegahan duplikasi: identik ditolak; mirip butuh konfirmasi; NPWP/email sama terdeteksi".

**Butir 4 — test lama yang diubah (§2.4).** Daftar sebenarnya dari `git diff --name-status 05961e0..HEAD -- tests` (`05961e0` = `main` yang sudah memuat PR #6 dan keputusan #104–#117) pada berkas berstatus **M** adalah **14 berkas** (bukan hanya enam): enam berkas mengubah **assertion lama**, delapan berkas hanya **menambah** isi. Tidak ada assertion peran Staf yang dilonggarkan.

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

Penyebab semua perubahan assertion lama sama: **satu izin baru** (`integration:exceptions`, Finance Manager dan Administrator), **satu menu baru** ("Pengecualian integrasi") dan **satu kategori notifikasi baru** (`integration.exception`). Tidak ada assertion dilonggarkan atau dihapus; perilaku Staf dan perilaku yang ada sebelumnya tidak berubah. *Bukti:* empat berkas unit di atas (`finance-misc`, `ui-helpers`, `push`, `integration-signing`) dan tiga test integrasi (`role-matrix`, `push-notifications`, `ui-dashboard-search`) dijalankan pada R7-A3 (21 Des 2026, database uji dibangun ulang dari seluruh migrasi termasuk migrasi `main`) dan **diulang setelah penggabungan `main` 05961e0** (R7-A3 revisi, 21 Des 2026; hanya dokumen yang berubah di `main`) bersama lima berkas bukti butir 1–3 (`integration-schema`, `web-customers`, `invoice-tx`, `master-data`, `cash-golden`): **12 berkas, 237 test lulus** pada kedua kali. Tahap C yang kelak menambah kolom/trigger pada tabel lama wajib menambahkannya sebagai butir W-3 tambahan beserta bukti kesetaraan. Spesifikasi E2E di tabel (rbac, finance, ui-theme-dashboard, integration, push-notifications) **tidak dijalankan pada tahap R7-A3**; E2E dijalankan pada tahap verifikasi tersendiri (hasil: `CATATAN-RILIS-INTEGRASI-WEB.md` §9).

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Sahkan keempat butir sebagai pengecualian RENCANA §2 bernomor, dengan syarat test bukti di atas tetap lulus; sesi audit menambahkannya ke §2 | PR #7 dapat diaudit ulang tanpa temuan P7-G5 |
| B | Tolak sebagian (mis. kolom pada `customers`/`users`/`api_clients` dipindah ke tabel pendamping, atau indeks parsial diganti pendekatan lain) | Migrasi dan kode integrasi diubah dan diuji ulang — pekerjaan baru di PR #7 |

**Rekomendasi developer:** opsi A. Perilaku data lama terbukti setara (bukti di atas); semua pagar baru hanya menolak atau hanya berlaku untuk data bertanda eksternal.

**Catatan tahap C (R7-C4 dan R7-C6, 21 Des 2026): tidak ada butir W-3 tambahan.** Akun penampung payment gateway (#108) disimpan di tabel **baru** milik integrasi `integration_clearing_accounts` (migrasi `20261224000000`), dan termin invoice web (temuan P7-5) di kolom **baru** `api_clients.invoiceTermDays` (migrasi `20261224000100`; `api_clients` adalah tabel integrasi, sudah tercakup di butir kolom `api_clients` di atas) — tidak ada kolom, trigger, atau indeks baru pada `cash_accounts`, `invoices`, `payments`, atau tabel lama lain. Test lama yang berubah karena tahap ini hanya dua jenis, keduanya milik PR #7 sendiri: tes integrasi yang kini menetapkan akun Midtrans sebagai akun penampung lebih dulu (`tests/helpers/clearing.ts`), dan `participant-payments*.test.ts` yang menegaskan jatuh tempo invoice web = tanggal terbit + termin (sebelumnya = tanggal terbit); tidak ada test `main` yang diubah. Kriteria yang tetap berlaku bagi tahap berikutnya: bila terpaksa menyentuh tabel lama, tambahkan butir di sini beserta bukti kesetaraan.

**Catatan tahap C-c (R7-C5, 21 Des 2026): tidak ada butir W-3 tambahan.** Pesanan web terikat ke kredensial pembuatnya (temuan P7-3) **tanpa kolom, tabel, atau trigger baru**: pengikatnya diturunkan dari `invoices.createdById` (= pengguna sistem kredensial; `api_clients.systemUserId` unik) yang pada invoice terbit sudah dibekukan trigger lama `trg_invoices_guard` — tidak ada perubahan skema. Test lama yang berubah hanya tiga test milik PR #7 sendiri yang semula mengandalkan kredensial lain dapat membaca pesanan (perilaku yang dikoreksi temuan P7-3): "TEMUAN" dan "scope kurang" di `participant-payments-adversarial.test.ts`, serta "scope read wajib" di `participant-payments.test.ts`; tidak ada test `main` yang diubah.

**Catatan tahap C-d (R7-C2 bagian 1, pencocokan settlement Midtrans, 21 Des 2026): tidak ada butir W-3 tambahan.** Pencocokan settlement (#113) memakai **tiga tabel integrasi baru** — `integration_settlement_matches`, `integration_settlement_batches`, `integration_settlement_rows` (migrasi `20261224000200_integration_settlement_matching`, hanya menambah, tanpa `INSERT`/`UPDATE` data) — dan **tidak ada kolom, trigger, atau indeks baru pada tabel lama** (`payments`, `invoices`, `cash_accounts`, dst.); dua trigger append-only dipasang hanya pada tabel **baru** itu. Rujukan ke tabel lama hanya berupa kunci asing `integration_settlement_matches.paymentId → payments.id` (RESTRICT; kolom di tabel baru; mengubah `schema.prisma` pada model `Payment` hanya menambah relasi balik, tanpa perubahan basis data). Buku kas dan akrual tidak bergeser: **sidik jari md5 atas tabel buku (`payments`, `invoices`, `cash_accounts`, entri kas, transfer, jurnal, bagan akun, rekonsiliasi bank) dan neraca saldo identik sebelum dan sesudah impor** (`integration-settlement.test.ts`), test emas kas lulus tanpa memperbarui baseline. Test lama yang berubah karena tahap ini (semuanya milik PR #7 atau penambahan daftar): (i) `tests/unit/finance-misc.test.ts` — daftar izin selisih Finance Manager − Staf bertambah `integration:settlement` (satu izin baru untuk Administrator dan Finance Manager; Staf tidak; tidak ada assertion dilonggarkan atau dihapus); (ii) `tests/integration/role-matrix.test.ts` — lima kasus baru (tambahan); (iii) `tests/helpers/db.ts` — tiga tabel baru ditambahkan ke daftar `TRUNCATE`; (iv) `tests/integration/participant-payments-adversarial.test.ts` (milik PR #7 sendiri) — satu assertion berubah karena keputusan #113: test "mesin pemeriksaan pembayaran TIDAK menandai pembayaran mesin sebagai bendera merah" semula menegaskan `flags = []` untuk pembayaran web yang baru diterima; kini `flags = ["SETTLEMENT_PENDING"]` dan bukti rekening `EXTERNAL_PENDING` (peringatan "menunggu settlement"), sedangkan `needsAttention = false`, `open = []`, dan ringkasan `open = 0` **tetap** (inti test — tidak ditandai merah — tidak dilonggarkan), plus hitungan `settlement`. Tidak ada test `main` yang assertion-nya dilonggarkan. Perilaku yang berubah bagi pembayaran web (bukan data lama): pemeriksaan pembayaran tidak lagi menganggap pembayaran asal web "terbukti" sebelum cocok dengan laporan settlement (keputusan #113); pembayaran non-web tidak berubah (`integration-settlement-payment-checks.test.ts`: "pembayaran NON-web tidak berubah").

**Catatan tahap C-e (R7-C2 bagian 2 dan R7-C8, 21 Des 2026): tidak ada butir W-3 tambahan.** Layar impor, lonceng, dan ringkasan harian pencocokan settlement **tanpa tabel, kolom, trigger, atau indeks baru** pada tabel mana pun: halaman membaca tabel integrasi yang sudah ada (bagian 1), lonceng dan ringkasan harian menghitung dari tabel yang sama, dan kategori notifikasi baru `integration.settlement` hanya satu baris di katalog kode (`outbox` dan preferensi pengguna memakai tabel lama `notification_outbox`/`notification_preferences` **tanpa perubahan skema**; kolom `category` sudah teks bebas). Test lama yang berubah karena tahap ini (semuanya karena **satu menu baru**, bukan perilaku data): (i) `tests/unit/finance-misc.test.ts` dan `tests/unit/ui-helpers.test.ts` — daftar label menu Administrator dan Finance Manager bertambah **"Pencocokan settlement"** tepat sesudah "Pengecualian integrasi"; urutan dan isi menu lama tidak berubah (assertion tidak dilonggarkan: tetap `toEqual` pada daftar penuh); (ii) `tests/e2e/rbac.spec.ts` — daftar menu Finance Manager bertambah butir yang sama, ditambah dua assertion baru (Staf: halaman `404`, API `403`); (iii) `tests/e2e/ui-theme-dashboard.spec.ts` — jumlah tautan laci menu 15 → 16 (menu baru) dengan assertion tautan baru, dan daftar halaman uji kontras tema terang/gelap bertambah `/integration-settlement` (penambahan; ambang kontras tidak diubah); (iv) `tests/unit/push.test.ts` — satu test **baru** untuk kategori baru (tidak ada assertion lama diubah; test "ADMIN melihat semua kategori" dan "kategori ↔ izin" otomatis mencakupnya). Tidak ada test `main` yang assertion-nya dilonggarkan; test emas kas lulus tanpa memperbarui baseline. Perilaku data lama: **identik** — pembayaran non-web, invoice, buku kas, dan buku akrual tidak disentuh (bukti: sidik jari tabel buku identik sebelum/sesudah impor pada `integration-settlement.test.ts`, bagian 1; bagian 2 hanya membaca).

**Catatan tahap C-a, C-b, dan C-f (R7-C1, R7-C3, R7-C7; ditinjau pada tahap D, 21 Des 2026): tidak ada kolom, tabel, atau trigger baru; satu perubahan aturan pada layanan Produk.** Status kartu `capture` (#113) disimpan di `payments.externalMeta.midtrans.fraudStatus` (JSON yang sudah ada sejak butir 1); pengaman PKP (#110) hanya **membaca** `company_settings.isPkp`; R7-C7(a) (Proses ulang memeriksa ulang scope) dan R7-C7(c) (jadwal berbeda → `REGISTRATION_MISMATCH`; cuplikan jadwal di `payments.externalMeta.schedule`) tanpa skema. **Satu perubahan aturan pada tabel lama di tingkat layanan, bukan skema (R7-C7(b)):** layanan Produk menolak `422` (`fieldErrors.code`) pembuatan produk manual berawalan `WEB-`, penggantian kode menjadi berawalan itu, dan penggantian kode produk asal web (`WEB-<angka>`); baris `products` tidak disentuh, kode yang tidak berubah selalu lolos, dan produk lama berawalan `WEB-` yang bukan buatan integrasi tetap dapat diubah. *Bukti perilaku data lama setara:* `web-product-reserved.test.ts` — "kode yang mirip tetapi bukan awalan WEB- tetap dapat dibuat (WEBINAR-1, XWEB-1, WEB1)", "produk lama berawalan WEB- yang BUKAN buatan integrasi (mis. WEB-DEV) tidak terkunci …" dan "Administrator DAN Finance Manager tetap dapat menandai WEB-17 'diakui saat terbit' …"; tidak ada test `main` pada daftar butir 4 yang berubah karena tahap ini (test `main` yang membuat produk tidak memakai awalan itu). Test lama yang berubah karena R7-C1, R7-C3, dan R7-C7 seluruhnya **milik PR #7 sendiri**: lima test di `participant-payments-eras.test.ts`/`participant-payments.test.ts` yang menegaskan "jadwal event kedua diabaikan" atau "dedupe `200` walau tanpa jadwal" kini menegaskan penolakan `REGISTRATION_MISMATCH`, dan penyesuaian kecil di `participant-payments-trigger-translation.test.ts` serta `exception-reasons.test.ts` untuk katalog 18 alasan. Tidak ada test `main` yang assertion-nya dilonggarkan; test emas kas lulus tanpa memperbarui baseline.

**Catatan tahap D (R7-D1, R7-D3, R7-D4): tidak ada butir W-3 tambahan** — tahap D hanya mengubah dokumen (catatan rilis, ringkasan reviewer, kontrak, usulan ini).

~~**Jawaban CEO:** belum ada. Pencatatan sebagai keputusan bernomor di `BUSINESS-DECISIONS.md` dan baris pengecualian di RENCANA §2 mengikuti nomor itu (CEO/sesi audit, #98a). Status W-3 tetap **Menunggu CEO**.~~

**Jawaban CEO (22 Des 2026): DISAHKAN, opsi A → keputusan #119** (audit ulang PR #7, `AUDIT-ULANG-PR7-2026-12-22.md` §4 butir 4a; dicatat sesi audit di `BUSINESS-DECISIONS.md` pada branch audit PR #10). Isi keputusan: (1) kolom baru nullable / berbawaan netral pada `invoices`, `payments`, `customers`, `users`, dan `api_clients` dengan CHECK pasangan dan indeks unik; (2) trigger `invoices_external_immutable` dan `customers_external_immutable` — hanya menolak, hanya atas data bertanda asal eksternal; (3) indeks unik pelanggan diganti indeks parsial `customers_identity_manual_key` (`WHERE externalSource IS NULL`), aturan keunikan pelanggan lama tidak berubah; (4) 14 test lama diubah tanpa melonggarkan assertion (daftar butir 4 di atas). **Syarat:** test bukti kesetaraan di atas dan test emas kas (tanpa memperbarui baseline) tetap lulus. **Perubahan tabel/test lama berikutnya oleh integrasi wajib usulan baru.**

**Catatan tahap 2 (R7-E1…E8, 22 Des 2026): tidak ada kolom, trigger, atau indeks baru pada tabel lama; satu tabel integrasi baru.** Pekerjaan tahap 2 hanya menambah tabel integrasi `integration_settlement_reviews` (R7-E8, #121; migrasi `20261224000300`; append-only lewat trigger pada tabel baru itu; rujukan ke tabel lama hanya kunci asing `paymentId → payments.id` dan `reviewedById → users.id` RESTRICT di tabel baru, tanpa kolom atau indeks baru pada `payments`/`users`). Tidak ada test `main` yang assertion-nya dilonggarkan; test emas kas lulus tanpa memperbarui baseline. Dua **penambahan murni** pada berkas test yang sudah ada di `main`, sejenis dengan butir 4(ii)–(iii) catatan tahap C-d: `tests/integration/role-matrix.test.ts` bertambah satu kasus (catatan tinjauan settlement; izin `integration:settlement` yang sama, tanpa assertion lama diubah) dan `tests/helpers/db.ts` bertambah satu nama tabel pada daftar `TRUNCATE`. Karena #119 menyatakan perubahan tabel/test lama berikutnya wajib usulan baru, kedua penambahan murni itu **dicatat di sini untuk dikonfirmasi sesi audit** (bila dinilai perlu usulan tersendiri, dijadikan W-6); selebihnya yang berubah adalah berkas milik PR #7 sendiri.

---

## W-4 · Retensi data pribadi `integration_events.requestBody` (R7-A3; audit PR #7, temuan P7-6; INSTRUKSI-PERBAIKAN-PR7 R7-C7(d))

**Pertanyaan.** Kotak **Pengecualian integrasi** menyimpan **badan permintaan lengkap** (`integration_events.requestBody`, JSONB) agar Finance dapat menekan **Proses ulang**. Badan itu memuat data pribadi peserta (nama, email, telepon, instansi) dan **tidak dibuang** (audit P7-6: "data pribadi disimpan tanpa batas waktu"). Berapa lama data itu boleh disimpan dalam bentuk utuh?

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Sesudah baris ditutup (RESOLVED atau DISMISSED) lebih dari **90 hari**, kolom pribadi dalam `requestBody` (nama, email, telepon, instansi) **dikaburkan**; bagian non-pribadi (`orderId`, `payment.paidAt`, nominal, program) dipertahankan | ~~Proses ulang atas baris tertutup yang sudah dikaburkan tidak mungkin lagi~~ (koreksi R7-C7(d): lihat "Koreksi akurasi" di bawah — Proses ulang atas baris tertutup sudah mustahil sekarang); baris OPEN tidak disentuh |
| B | Tetap disimpan tanpa batas waktu | Risiko data pribadi tertahan selamanya; perlu kebijakan perlindungan data tersendiri |
| C | Angka lain (mis. 30/180 hari) atau baris OPEN pun dikaburkan setelah batas | Ditentukan CEO |

**Koreksi akurasi (R7-C7(d), 21 Des 2026; diperiksa terhadap kode di branch ini).** Teks usulan di atas tidak diubah; kalimat yang kurang tepat dicoret dan dikoreksi di sini.

1. **Proses ulang atas baris tertutup sudah mustahil sekarang**, bukan dampak opsi A: `reprocessIntegrationException` menolak baris yang bukan `OPEN` dengan `409 EXCEPTION_NOT_OPEN`. Dampak sebenarnya mengaburkan baris tertutup: (a) daftar dan detail (`summarizeBody`: nama, email, judul program) menampilkan kosong untuk baris itu; (b) pencarian kata kunci (`idsMatching`: nama, email, judul program) tidak lagi menemukannya; (c) baris tertutup yang dibuka kembali oleh penolakan baru atas `externalId` yang sama **menimpa** `requestBody` dengan badan baru (data pribadi segar), jadi hitungan 90 hari mengikuti penutupan terakhir. Penyaring periode tutup buku membaca `requestBody` hanya untuk baris `OPEN` (`periods.ts`), jadi tidak terpengaruh.
2. **Cakupan data pribadi yang sebenarnya lebih lebar daripada kolom `requestBody`:** (a) `integration_events.requestBody` — nama, email, telepon, instansi (juga kode promo, nominal, judul program: bukan data pribadi); sejak R7-C5 baris yang lahir dari penolakan "pesanan milik kredensial lain" juga menyimpan badan kiriman itu (tabel dan kolom yang sama, bukan lokasi baru); (b) `api_idempotency.responseBody` — jawaban `201`/`200` yang dibekukan untuk diputar ulang memuat nama dan email peserta; dibersihkan setelah **7 hari** oleh `pruneIntegrationLogs`, yang dipanggil **oportunistik** (~0,5% permintaan mesin), bukan terjadwal, sehingga tanpa lalu lintas baris itu bertahan lebih lama dari 7 hari; (c) `audit_logs` — `customer.create` (nama, email) dan audit mesin `recorded` bila nama berbeda dari yang tersimpan (`customerNameDiffers`); ini jejak audit yang dipertahankan menurut kebijakan audit, **di luar cakupan usulan ini** dan tidak akan dikaburkan oleh opsi A. Keputusan opsi A/B/C hanya mengatur (a); CEO dapat memperluasnya ke (b) (mis. pembersihan terjadwal pada hari ke-7) bila dikehendaki.
3. **Hal yang sudah benar:** `requestBody` memang tidak pernah dibuang (tidak ada pembersih untuk `integration_events`), baris OPEN diperlukan utuh untuk Proses ulang, dan pesan penolakan di `integration_events.message` tidak memuat nama, email, atau telepon peserta (hanya ID, nomor invoice, nominal, tanggal, dan nama akun).

**Rekomendasi developer:** opsi A, dengan pekerja pembersih terjadwal (mengubah baris `integration_events` saja; bukan buku kas) dan test. **Pengerjaan menunggu keputusan** (#98c: tidak menambah fitur sebelum diputuskan); sampai itu perilaku tetap seperti sekarang.

~~**Jawaban CEO:** belum ada. Status W-4 **Menunggu CEO**; pencatatan oleh CEO/sesi audit (#98a).~~

**Jawaban CEO (22 Des 2026): opsi A → keputusan #120** (audit ulang PR #7 §4 butir 4b; dicatat sesi audit di branch audit PR #10). Isi: nama, email, telepon, dan instansi dalam `integration_events.requestBody` **dikaburkan** setelah baris ditutup (RESOLVED/DISMISSED) **lebih dari 90 hari**; bagian non-pribadi (`orderId`, tanggal bayar, nominal, program) dipertahankan; baris OPEN tidak disentuh. **Ditambah** (jawaban atas butir 2(b) "Koreksi akurasi"): `api_idempotency.responseBody` dibersihkan oleh **pekerja terjadwal harian** setelah 7 hari, tidak bergantung lalu lintas; `audit_logs` di luar cakupan. Wajib berjalan **sebelum go-live** integrasi. **Pengerjaan: paket R7-E7** (menggantikan "Pengerjaan menunggu keputusan" di atas; bukan syarat merge).


**Pelaksanaan (R7-E7, 22 Des 2026).** Terimplementasi sesuai #120 tanpa melebihi cakupannya: pekerja harian `db:integration-retention` (kontrak `INTEGRASI-WEB-UTAMA.md` §8.13; jadwal dan pemeriksaan di `DEPLOYMENT.md` bagian 5b). Tiga hal yang tidak ditetapkan jawaban CEO dan dipilih developer sebagai yang terkecil dan aman (bukan keputusan baru; tanpa kode atau bidang baru di kabel): (1) penanda pengganti `[dikaburkan]` yang bukan email sah, sehingga badan kabur tidak pernah lolos skema pengiriman ulang; (2) jawaban idempotensi dikosongkan (`NULL`), barisnya tidak dihapus, sehingga kunci yang sama dengan isi berbeda tetap ditolak; kunci yang sama dengan isi yang sama sesudah itu diperlakukan kedaluwarsa (dijalankan lagi; dedupe `externalId` menjaga agar tidak ada pembayaran ganda); (3) satu baris audit per run sebagai bukti berjalan. **Di luar cakupan #120 dan tetap menyimpan data peserta:** `audit_logs`, `integration_events.resolutionNote`, dan backup database (sampai umurnya melewati `BACKUP_KEEP_DAYS`) — bila CEO ingin cakupannya diperluas, itu usulan baru.
---

## W-5 · Lonceng/ringkasan settlement tidak punya cara "sudah ditangani" (tinjauan adversarial tahap R; kontrak §8.12 butir 3, catatan rilis §10 butir 4)

**Pertanyaan.** Lonceng "N pembayaran web belum dicocokkan lebih dari 2 hari" dan "N selisih settlement belum ditinjau", serta ringkasan notifikasi desktop harian ke Administrator (Alfina Nur Atika) dan Finance Manager (Elva Aditya) (#113, #117), menghitung **semua** pembayaran berstatus `BELUM_DICOCOKKAN` yang umurnya > 2 hari dan **semua** berstatus `SELISIH`. Butir itu hanya hilang bila laporan settlement berikutnya membalikkan statusnya menjadi `COCOK`. Akibatnya, pembayaran yang **sudah ditangani** Finance tetap menyala selamanya:

- *BELUM_DICOCOKKAN*: uang tidak pernah muncul di Midtrans, Finance membalik pembayarannya di FMS (Pembayaran → Balik) — pembayaran itu bukan lagi uang yang diharapkan, tetapi tetap dihitung "belum dicocokkan".
- *SELISIH* karena `REFUND_CHARGEBACK`: petunjuk sistem sendiri berbunyi "tangani manual di FMS" (catat refund / balik pembayaran). Setelah itu baris laporan Midtrans tetap berstatus refund, sehingga laporan berikutnya tidak pernah membalikkannya ke `COCOK`.

*Bukti (21 Des 2026, database uji, `countSettlementAttention`):* pembayaran web berumur 5 hari belum dicocokkan → `{ staleUnmatched: 1 }`; setelah `reversePayment` oleh Finance → tetap `{ staleUnmatched: 1 }`. Pembayaran web yang diimpor sebagai `refund` → `{ mismatch: 1 }`; setelah `reversePayment` → tetap `{ mismatch: 1 }`. Tidak ada tombol "tandai selesai/ditinjau" (sengaja tidak dibangun pada R7-C2 karena butuh keputusan dan tabel).

*Dampak.* Peringatan harian yang tidak dapat dibersihkan melatih pembacanya mengabaikannya, padahal pencocokan harian adalah syarat go-live #107(1) dan #113. Tidak ada angka buku yang salah (pencocokan hanya bukti); yang terkikis adalah nilai sinyalnya.

**Opsi.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (perilaku sekarang)** | Tidak diubah; Finance mencatat hasil tinjauan di catatan kerja di luar sistem (catatan rilis §10 butir 4) | Tidak ada pekerjaan baru; lonceng/ringkasan terus menghitung butir yang sudah ditangani |
| B | Pembayaran web yang **sudah dibalik** atau **sudah direfund penuh** di FMS tidak dihitung di lonceng, ringkasan harian, dan filter "lebih dari 2 hari" (hanya penyaring baca; tetap tampil di tab statusnya) | Tanpa tabel baru; mengurangi derau untuk dua kasus di atas, tetapi "sudah ditangani" ditebak sistem (mis. refund sebagian tidak tercakup) |
| C | **Catatan tinjauan** di tabel integrasi baru (status "ditinjau" + catatan ≥ 5 karakter + pelaku + waktu; append-only; dibuka kembali bila impor berikutnya mengubah alasan selisihnya); lonceng/ringkasan hanya menghitung yang belum ditinjau | Satu tabel baru (tidak menyentuh tabel lama) + layar + test + panduan; keputusan "sudah ditangani" dicatat manusia dengan alasan dan terlacak |
| D | B + C | Paling lengkap; pekerjaan terbesar |

**Rekomendasi developer:** opsi C (keputusan "sudah ditangani" sebaiknya tercatat atas nama manusia beserta alasannya, bukan ditebak sistem); B hanya bila CEO menghendaki otomatis. **Pengerjaan menunggu keputusan** (#98c: tidak menambah fitur sebelum diputuskan); sampai itu perilaku tetap seperti sekarang.

~~**Jawaban CEO:** belum ada. Status W-5 **Menunggu CEO**; pencatatan oleh CEO/sesi audit (#98a).~~

**Jawaban CEO (22 Des 2026): opsi C → keputusan #121** (audit ulang PR #7 §4 butir 4c; dicatat sesi audit di branch audit PR #10). Isi: pembayaran web SELISIH atau belum dicocokkan dapat diberi **catatan tinjauan** oleh Finance Manager/Administrator (status ditinjau, alasan ≥ 5 karakter, pelaku, waktu) di tabel integrasi baru, append-only; dibuka kembali otomatis bila impor berikutnya mengubah alasan selisihnya; lonceng dan ringkasan harian hanya menghitung yang belum ditinjau, tab status tetap menampilkan semuanya; mengimpor ulang laporan lama bukan cara membersihkan lonceng. Wajib sebelum go-live. **Dikerjakan R7-E8** (menggantikan "Pengerjaan menunggu keputusan" di atas; kontrak §8.12 butir 3a); butir tutup buku peringatan yang memakai hitungan yang sama: R7-E3 (#123).

---

## W-7 · Dua celah sisa pada aturan pencocokan settlement yang sengaja dibiarkan (tinjauan adversarial tahap 2 atas R7-E1/R7-E5; nomor W-6 tetap dicadangkan catatan rilis §6a/§10 butir 11)

> Status: **Menunggu CEO**. Bukan syarat merge (perilaku sekarang terdokumentasi, gagal-aman untuk uang yang dikembalikan, dan setiap pembalikan status tercatat di audit); keputusannya sebaiknya diambil bersama hasil UAT berkas settlement Midtrans **nyata** (kontrak §14c). Pencatatan oleh CEO/sesi audit (#98a).

**Butir (a) — alasan selisih non-lengket masih ditentukan oleh BERKAS TERAKHIR YANG DIIMPOR, bukan oleh tanggal baris.** Aturan lengket R7-E1 (perbaikan temuan P7R-1; INSTRUKSI-PERBAIKAN-PR7 §8a) hanya menjaga `REFUND_CHARGEBACK` dan `FRAUD_BUKAN_ACCEPT`. Alasan lain (`NOMINAL_BERBEDA`, `STATUS_BUKAN_SETTLEMENT`, `TRANSAKSI_BERBEDA`, `STATUS_TIDAK_DIKENAL`) tetap "berkas terakhir menentukan" sesuai desain yang tertulis (kontrak §8.11 butir 3a), sehingga **pola P7R-1 yang sama masih mungkin untuk alasan-alasan itu**.

*Bukti (22 Des 2026, database uji, pembayaran web nyata lewat route mesin, laporan sintetis):* tiga pembayaran dicocokkan **COCOK** oleh laporan 10 Jan; laporan 15 Jan memuat nominal berbeda (Rp950.000), status `deny`, dan status `sedang-diperiksa` → ketiganya **SELISIH** (`NOMINAL_BERBEDA`, `STATUS_BUKAN_SETTLEMENT`, `STATUS_TIDAK_DIKENAL`); mengimpor ulang laporan 1–10 Jan (sidik berkas berbeda) → ketiganya **kembali COCOK** dan lonceng bersih tanpa catatan tinjauan. Pembalikannya tercatat (`integration.settlement.status-changed`, dihitung di `changedCount`), jadi tidak diam-diam.

*Satu syarat tambahan untuk UAT:* `judgeRow` memeriksa ID transaksi SEBELUM status, jadi baris refund/chargeback yang membawa ID transaksi berbeda dari yang dikirim web dinilai `TRANSAKSI_BERBEDA` (non-lengket), bukan `REFUND_CHARGEBACK`. Bila berkas nyata memberi refund ID transaksi tersendiri, kabar refund itu tidak lengket dan dapat terhapus oleh impor ulang laporan lama — pada kasus itu opsi B (atau mendahulukan status refund di atas ID transaksi) menjadi perlu.

*Dampak.* Rendah menurut siklus hidup Midtrans: sesudah `settlement`, status susulan yang realistis adalah refund/chargeback (sudah lengket, selama ID transaksinya sama); `deny`/`expire`/`cancel` dan nominal berbeda lazimnya terjadi **sebelum** settlement, bukan sesudahnya. Risiko riil hanya bila berkas nyata ternyata memuat urutan lain.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (perilaku sekarang)** | Dibiarkan; alasan non-lengket dibereskan lewat berkas koreksi atau catatan tinjauan (#121); pembalikan tetap tercatat di audit | Tanpa pekerjaan baru; tetap bergantung disiplin impor |
| B | Semua alasan mengikuti baris **bertanggal paling akhir** (urutan impor tidak berpengaruh; tanpa tanggal: berkas terakhir) | Hasil tidak bergantung urutan impor untuk semua alasan; perlu mesin keputusan, uji properti (sudah ada kerangkanya: `integration-settlement-fuzz.test.ts`), mutan, dan dokumen; berkas koreksi yang tanggalnya lebih awal tidak lagi dapat membalik SELISIH |

**Rekomendasi reviewer:** opsi A sekarang; tinjau ulang sesudah UAT berkas nyata (bila berkas nyata menunjukkan status/nominal susulan sesudah settlement, kerjakan B sebagai paket terpisah).

**Butir (b) — baris `capture` dengan sel `fraud_status` KOSONG pada berkas yang punya kolom fraud dianggap sah.** R7-E5 menjadikan sel **status** kosong sebagai SELISIH, tetapi sel **fraud** kosong pada baris `capture` tetap dianggap "tidak ada informasi" (kode sudah menyebutnya: FMS menolak `capture` tanpa `accept` saat menerima kiriman web, jadi laporan hanya perlu membuktikan keberadaan dan nominal). *Bukti:* berkas `…,Status,Fraud Status` dengan `A1,…,capture,` (kosong) → COCOK; `A3,…,capture,-` → `FRAUD_BUKAN_ACCEPT`.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (perilaku sekarang)** | Sel fraud kosong = tidak ada informasi | Tidak ada pekerjaan; konsisten dengan pagar sisi web (#113) |
| B | Pada berkas yang punya kolom fraud, `capture` dengan sel fraud kosong = SELISIH `STATUS_TIDAK_DIKENAL` (atau `FRAUD_BUKAN_ACCEPT`, lengket) | Konsisten dengan R7-E5; berisiko banyak Selisih bila berkas nyata mengosongkan kolom itu untuk sebagian baris kartu |

**Rekomendasi reviewer:** opsi A sampai berkas nyata terlihat; bila UAT menunjukkan kolom fraud selalu terisi `accept` untuk `capture`, ambil B (gagal-aman).

**Jawaban CEO:** belum ada.

---

## W-8 · Batas waktu tes dan job CI agar CI GitHub hijau di PR #7: timeout tes fuzz unit lama dan batas 45 menit job `test-prod-config` (CI merah di `cda17f4`/`eca5e9a`; berkas milik `main` dan `ci.yml`; #119)

> Status: **Menunggu CEO**. Dikerjakan atas instruksi pemilik pada 22 Des 2026 agar CI GitHub hijau di head PR #7 (perintah sesi audit: "pastikan CI GitHub hijau"); usulan ini mencatatnya karena #119 mewajibkan perubahan pada tes lama dicatat. **Belum ada nomor keputusan resmi**; jangan dibaca sebagai "disetujui". Tidak ada perubahan perilaku produk, skema, atau assertion.

**Butir (a) — tes fuzz unit lama kena batas 5 detik.** Project `unit` memakai batas bawaan vitest 5 detik (project integrasi sudah 30 detik). `tests/unit/accrual-prepaid.test.ts` ("fuzz R9 + saldo awal 1-1500 … model bayangan = mesin") gagal "Test timed out in 5000ms" di CI GitHub pada run `50968371093` (PR #10; 7.062 ms) dan run `51177173556` (push, PR #11, `eca5e9a`). Pada run normal tes itu 3,8–4,0 detik (sekitar 80% batas); runner yang lambat terukur 1,8–2,2× lebih lambat, sehingga CI flaky. **Perubahan:** argumen ketiga `it()` = `30_000` ms pada empat tes fuzz unit yang belum punya timeout eksplisit dan puncak durasinya di GitHub ≥ 3.000 ms (`accrual-prepaid`, `b09-equivalence` "checkCrossInvariants", `accrual-journal-engine` "fuzz R6", `r6-a1-i8-fuzz` "buku bersih"). **Isinya identik dengan commit `e0c0740` pada branch PR #10** (CI hijau di sana); setelah PR #10 digabung ke `main`, bagian ini menjadi no-op di PR #7. Berkas-berkasnya milik `main`; logika dan assertion tidak diubah.

**Butir (b) — job `test-prod-config` melampaui `timeout-minutes: 45` di `.github/workflows/ci.yml`.** Dengan rangkaian tes PR #7 (default 2.580 tes; konfigurasi produksi 1.813 tes), GitHub **membatalkan** job itu (bukan gagal di tes) pada run `51177236101` dan `51177173556`: suite mode active 19 m 44 d dan mode prestart 19 m 56 d (keduanya lulus), lalu E2E konfigurasi produksi dibatalkan pada menit ke-3,7 dari sekitar 5 menit; pada run yang lebih lambat, suite mode active saja 29 m 20 d. Pada `main` (PR #10, suite lebih kecil) job yang sama 26 m 49 d–34 m 42 d. Job `test` 28 menit pada run yang lulus penuh (termasuk E2E). **Perubahan:** `timeout-minutes` job `test` dan `test-prod-config` menjadi 90; langkah workflow tidak diubah (hanya dua angka). Batas ini batas atas, bukan jatah menit. `ci.yml` tidak diubah PR #7 sebelum ini.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (diterapkan)** | Timeout tes fuzz 30 detik; batas job 90 menit | Perubahan minimal; waktu tunggu CI `test-prod-config` tetap sekitar 50–75 menit |
| B | Memecah `test-prod-config` menjadi job paralel (suite active, suite prestart, E2E konfigurasi produksi) dan/atau membagi vitest per shard | Waktu tunggu CI turun ke sekitar 20–25 menit dan tiap job di bawah 45 menit; struktur workflow berubah lebih besar dan perlu diuji ulang |
| C | Tanpa perubahan | CI PR #7 tidak dapat hijau secara andal (tes fuzz flaky; job dibatalkan karena batas waktu) |

**Rekomendasi reviewer:** A (sudah diterapkan di PR ini); B sebagai paket terpisah bila lamanya CI mengganggu.

**Jawaban CEO:** belum ada.

---

## L-1 … L-9 · Penerima penjualan checkout LMS (`POST /api/integration/v1/lms-sales`): selisih kontrak final LMS terhadap keputusan FMS

> Status: ~~Menunggu CEO~~ **Dijawab CEO 23 Des 2026 → #136** (dicatat sesi audit di branch audit `claude/wonderful-archimedes-hj018u`): **L-1 = B** (seri `KW-LMS-YYYY-NNNNNN`), **L-2 = A**, **L-3 = A**, **L-4 = A**, **L-5 = B** (pelunasan manual LMS ditolak `422 MANUAL_PAYMENT_NOT_SUPPORTED` → kotak Pengecualian; Finance mencatat manual ke akun tempat uang diterima, bukan akun penampung), **L-6 = A**; tafsiran L-7, L-8, L-9 diterima. (Diajukan 23 Des 2026, branch `claude/lms-sales-receiver`, ditumpuk di atas PR #7). Nomor `L-…` di sini adalah nomor **usulan FMS**, bukan tugas LMS L-1…L-7 di kontrak v2 §4.
> **Dasar:** #133 (bentuk kiriman, kode respons, dan `reason` mengikuti kontrak final LMS; bila bertentangan dengan keputusan FMS #104–#135, yang berlaku keputusan FMS dan selisihnya dicatat sebagai usulan). Kontrak final LMS = `docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md` di `main` repo LMS (status FINAL, dikunci 22 Des 2026) beserta kode pengirimnya (`app/Services/Fms/SalePayloadBuilder.php`, `FmsClient.php`, `main` @ `c6300d5`). Kontrak FMS: `KONTRAK-INTEGRASI-LMS-FMS-v2.md` (branch audit).
> **Aturan kerja:** bagian kode yang bergantung pada L-1…L-6 **tidak dikodekan** sampai dijawab. L-7…L-9 tidak bertentangan dengan keputusan bernomor; dicatat agar sesi audit melihat tafsirannya dan dapat dikoreksi.

### Ringkasan

| No | Selisih | Kontrak final LMS | Keputusan FMS | Usulan developer |
|---|---|---|---|---|
| **L-1** | Awalan seri nomor | `KW-LMS-YYYY-NNNNNN` (awalan `KW-` agar tidak tertukar dengan kode sertifikat LMS `LMS-YYYY-NNNNN`) | #128: seri terpisah, "mis. `LMS-2027-000123`"; v2 F-1 dan perintah CEO: seri `LMS-` | **A:** `LMS-YYYY-NNNNNN` sesuai #128. Pengirim LMS tidak terdampak (nomor hanya disimpan; pola nomor di `FmsClient::receipt` menerima keduanya) |
| **L-2** | Pesanan di atas Rp5.000.000 | FMS **tidak** menolak; LMS menahan pesanan itu sebagai `perlu_ditinjau` (`OVER_LIMIT`), Finance mengurus e-meterai lalu "Lepas ke antrean" | v2 §3/F-5 dan perintah CEO: `422 AMOUNT_OVER_LIMIT` | **A:** tolak `422 AMOUNT_OVER_LIMIT` (masuk kotak Pengecualian). Pesanan itu dicatat manual oleh Finance (dengan e-meterai) lalu Tandai selesai |
| **L-3** | Status transaksi & fraud (#113) | Payload **tidak** membawa `transaction_status` maupun `fraud_status`; LMS hanya membuat baris outbox saat status menjadi lunas (`capture` dianggap lunas bila `fraud_status = accept`, tetapi `fraud_status` yang tidak ada dianggap `accept`) | #113: `capture` hanya diterima bila `fraud_status = accept`; "tanpa kabar" ≠ `accept` (kontrak web v1.2 §5.1) | **A:** terima kiriman LMS tanpa kedua bidang; bila LMS kelak mengirim `transaction_status`/`fraud_status` (opsional, aditif), aturan #113 diterapkan persis seperti web. Pengaman pengganti: pembayaran LMS **belum dicocokkan** sampai muncul di laporan settlement Midtrans harian (#113, #121), dan pencocokan memeriksa fraud status per baris laporan |
| **L-4** | Kunci pelanggan | Pelanggan = perusahaan bila `company` diisi (dicocokkan NPWP), selain itu pembeli (email) | #111: satu pelanggan per peserta, kunci email; #128: invoice resmi perusahaan dibuat manual merujuk nomor LMS | **A:** pelanggan = **pembeli** (kunci email, #111); nama perusahaan & NPWP dicatat di catatan internal invoice (informasi untuk Admin yang membuat invoice perusahaan manual) |
| **L-5** | Pelunasan manual oleh admin LMS (`payment_method = manual`, `midtrans_transaction_id = null`) | Dikirim sesudah Finance "Lepas" (Finance memastikan uangnya ada di Midtrans) | #108: pembayaran wajib masuk akun penampung Midtrans; #113: dicocokkan dengan settlement | **A:** diterima ke akun penampung, ditandai "pelunasan manual LMS" di catatan pembayaran; pencocokan settlement memakai `order_id` (tanpa ID transaksi). Bila uang ternyata masuk ke rekening bank, Finance mencatat Transfer dari akun penampung (#108) |
| **L-6** | Penolakan 422 disimpan di FMS? | FMS **tidak** menyimpan permintaan yang ditolak 422; daftar penolakan hanya di outbox LMS | #107(3), #123: penolakan bisnis masuk kotak **Pengecualian integrasi**, wajib bersih sebelum tutup buku | **A:** penolakan bisnis LMS masuk kotak Pengecualian (sumber "LMS") dengan Proses ulang dan Tandai selesai seperti web. Pengirim LMS tidak terdampak |

### Rincian dan opsi

**L-1 — Awalan seri nomor.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | `LMS-YYYY-NNNNNN` (#128), penghitung terpisah per tahun | Sesuai keputusan FMS. Nomor invoice `LMS-2027-000123` (6 digit) dan kode sertifikat LMS `LMS-2027-00123` (5 digit) berbeda panjang tetapi mirip: Finance/CS perlu tahu bedanya |
| B | `KW-LMS-YYYY-NNNNNN` (kontrak LMS) | Perlu revisi #128; tidak ada risiko tertukar dengan sertifikat |

Awalan ditetapkan sebelum nomor pertama terbit; sesudah itu tidak dapat diganti tanpa seri baru.

**L-2 — Batas Rp5.000.000.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | `422 AMOUNT_OVER_LIMIT` bila `gross_amount` > 5.000.000 | Kwitansi otomatis FMS (tanpa e-meterai) tidak pernah terbit di atas batas bea meterai. Pesanan yang dilepas Finance di LMS tertolak lagi dan menjadi Pengecualian; Finance mencatatnya manual. Sesuai v2 dan perintah CEO |
| B | Terima, tandai "perlu e-meterai" (kontrak LMS C1) | Buku lengkap otomatis, tetapi kwitansi FMS di atas Rp5 jt terbit tanpa e-meterai; perlu daftar "perlu e-meterai" di FMS |

**L-3 — Fraud status.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Terima tanpa bidang status (penjualan LMS = lunas menurut LMS); bidang `transaction_status`/`fraud_status` opsional diperiksa bila ada | Pengirim LMS tidak diubah (#133). Risiko `capture` tanpa `fraud_status` di LMS (dianggap `accept`) ditangkap pencocokan settlement harian: pembayaran tetap "belum dicocokkan"/SELISIH dan masuk lonceng sampai ditinjau |
| B | Wajibkan LMS mengirim `transaction_status` + `fraud_status`; tanpa itu `422 FRAUD_NOT_ACCEPTED` | Sesuai huruf #113, tetapi pengirim LMS harus diubah (bertentangan dengan tujuan #133) dan semua kiriman LMS sekarang tertolak |

**L-4 — Kunci pelanggan.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Pembeli per email (#111); data perusahaan di catatan internal invoice | Konsisten dengan web; piutang/riwayat per pembeli; invoice perusahaan tetap manual (#128) |
| B | Perusahaan per NPWP bila diisi (kontrak LMS F-3) | Perlu aturan cocok NPWP dengan pelanggan manual dan perusahaan tanpa NPWP; bertentangan dengan #111 |

**L-5 — Pelunasan manual LMS.**

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Terima ke akun penampung; dicocokkan per `order_id` | Uang selalu lewat akun penampung (#108); bila tidak ada di laporan Midtrans, tetap "belum dicocokkan" dan ditinjau (#121) |
| B | Tolak `payment_method = manual` (alasan baru) | Pelunasan manual selalu dicatat manual oleh Finance; LMS menerima alasan yang tidak dikenalnya (tetap `perlu_ditinjau`) |

**L-6 — Penolakan disimpan di kotak Pengecualian.** Opsi **A (usulan):** ikut #107/#123 (kotak Pengecualian, wajib bersih sebelum tutup buku). Opsi B: tidak disimpan (kontrak LMS) — bertentangan dengan #123, tutup buku tidak melihat penjualan LMS yang tertolak.

### Tafsiran yang tidak bertentangan dengan keputusan bernomor (dicatat untuk audit; dikodekan kecuali dikoreksi)

- **L-7 — Kunci idempotensi dan keunikan (#133).** `Idempotency-Key` = `lms-tx:<lms_transaction_id>` atau `lms-tx:<id>:r<n>` (kirim ulang manual); awalan yang tidak cocok dengan `lms_transaction_id` di badan → `400`. Satu invoice per `lms_transaction_id` (kunci alami di FMS) **dan** per `order_id` Midtrans (pengaman kedua, karena pencocokan settlement memakai `order_id`). Kiriman ulang isi sama → `200` dengan `receipt_number` yang sama; isi berbeda → `409 LMS_TRANSACTION_CONFLICT` (`error.code` dan `error.reason` sama-sama `LMS_TRANSACTION_CONFLICT`, karena `FmsClient::interpret` membaca `error.code`). Draf v2 §2 (`midtrans:<order_id>`) digantikan bentuk LMS sesuai #133.
- **L-8 — Kode `reason` dan status HTTP mengikuti LMS (#133).** `PERIOD_CLOSED` (bukan `BOOKS_CLOSED`), `AMOUNT_MISMATCH` (bukan `ITEM_SUM_MISMATCH` draf v2), `PRODUCT_CODE_UNKNOWN`, `ACCESS_PERIOD_INVALID`, `BEFORE_START_DATE`; ditambah alasan FMS yang sudah ada (mis. `TAX_PROFILE_MISMATCH`, `ACCOUNT_NOT_CONFIGURED`, `NUMBERING_NOT_CONFIRMED`). **Semua penolakan bisnis dijawab `422`** (bukan 409): pengirim LMS mengulang otomatis setiap 409 selain `LMS_TRANSACTION_CONFLICT`, sedangkan FMS memutar ulang jawaban 4xx selama 7 hari — 409 bisnis akan berputar tanpa hasil. `BEFORE_START_DATE` = `paid_at` sebelum tanggal go-live kredensial LMS; untuk backfill bulan yang belum ditutup (#125) Administrator mengisi tanggal go-live kredensial LMS = 1 Jan 2027.
- **L-9 — Kode `EL-` "dicadangkan seperti `WEB-`" (#133) dan "dibuat Finance" (#131).** Tafsiran: produk berawalan `EL-` hanya dapat **dibuat dan diubah** oleh Finance Manager/Administrator (peran lain ditolak), integrasi **tidak pernah** membuat/mengubah produk (kode tak dikenal → `PRODUCT_CODE_UNKNOWN`), dan kode produk `EL-` yang sudah dipakai invoice tidak dapat diganti.

**Rekomendasi developer:** L-1…L-6 opsi A semuanya.

**Jawaban CEO:** 23 Des 2026, disampaikan lewat sesi audit → **#136**: L-1 = B, L-2 = A, L-3 = A, L-4 = A, L-5 = B, L-6 = A; L-7…L-9 diterima. Teks usulan di atas tidak diubah.

---

## L-10 · Test performa lama `tests/unit/settlement-csv-review.test.ts` (batas 2.000 ms) gagal di runner GitHub pada branch `claude/lms-sales-receiver`

> Status: **Menunggu CEO**. Diajukan 23 Des 2026 dari sesi developer `lms-sales` (atas instruksi sesi audit: catat sebagai usulan, jangan longgarkan diam-diam). Test milik PR #7 (R7-review); **tidak diubah** di branch ini.

**Fakta.** Test "pola patologis lain sepanjang batas … juga < 2 detik" (`expect(Date.now() - t).toBeLessThan(2000)`) gagal di CI GitHub: run `51207563877` (head `c9c11ee`) 2.229 ms dan run `51207218421` (head `b5c15d1`) 2.171 ms; sesi audit mencatat 2.084 ms di run lain. Dijalankan ulang, run `51207563877` lulus. Run `51205708622` (head `011cf67`, sebelum test LMS adversarial/fuzz ditambahkan) lulus. `src/lib/integration/settlement-csv.ts` tidak diubah branch ini; dugaan: beban CPU bersamaan bertambah karena test LMS baru (fuzz, `db:reconcile` sebagai proses terpisah) berjalan paralel dengan project `unit`.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Batas waktu test itu dinaikkan ke 5.000 ms (tetap jauh di bawah perilaku kuadratik yang hendak ditangkap — puluhan detik), dikerjakan di PR #7 sebagai pengecualian §2.4 seperti W-8 | CI stabil; daya tangkap regresi kuadratik tetap |
| B | Ukur waktu relatif (rasio terhadap berkas acuan berukuran kecil di mesin yang sama) | Tahan beban CPU; perubahan test lebih besar |
| C | Tanpa perubahan; jalankan ulang job bila gagal | CI kadang merah tanpa sebab di kode |

**Butir kedua (ditemukan di head `d140b23`, run `51225267481`): `tests/integration/integration-retention.test.ts` › "kunci sama + isi BERBEDA sesudah dibersihkan" gagal sekali** (`expected [422, 'VALIDATION'] to deeply equal [422, 'IDEMPOTENCY_KEY_REUSED']`); lulus 3× berturut-turut di lokal dan di run lain. Mekanisme yang cocok: test menggeser `createdAt` baris idempotensi ke 8 hari lalu, sedangkan `machine-route.ts` menjalankan `maybePrune()` secara ACAK (± 0,5% permintaan) yang MENGHAPUS baris `DONE` > 7 hari — bila kebetulan jalan, kunci itu hilang, kiriman berisi beda diproses sebagai kunci baru dan ditolak aturan bisnis (`VALIDATION`). Bukan dari kode LMS. Usul: test itu menstub `Math.random` (atau `maybePrune`) selama kasus kunci kedaluwarsa, oleh tim PR #7.

**Rekomendasi developer:** A untuk butir pertama dan stub acak untuk butir kedua, oleh tim PR #7 (pemilik test).

**Jawaban CEO:** belum ada.

## P-1 · #137 PKP-4: profil pajak tidak lagi mengubah status PKP — 7 test lama memanggil `updateTaxProfile` dengan `isPkp`

> Status: ~~**Menunggu CEO**~~ **Dijawab CEO 23 Des 2026 → #149 (opsi A)**; dicatat sesi audit (`BUSINESS-DECISIONS.md` branch audit, `fb866e9`). Diajukan 23 Des 2026 dari sesi developer `pkp-single-source` (instruksi #137 §3 PKP-4: "Test lama tentang profil pajak yang berubah karena ini wajib dicatat sebagai usulan … sebelum diubah"; #119). Kode PKP-4 sudah ditulis lokal dan **belum di-commit**; test lama **belum diubah**.

**Fakta.** Dengan PKP-4 (layanan menolak `isPkp` pada pembaruan profil, 422 `PKP_VIA_SWITCH_ONLY`), 7 test lama gagal karena mengirim `isPkp` sebagai bagian isian profil (bukan karena perilaku yang diuji):
- `tax-round2-reports.test.ts` (4): helper `profile()` mengirim `isPkp: true`; test hak akses/tarif/rezim GENERAL/FINAL/NONE.
- `tax-round3-adversarial.test.ts` (1), `period-round2-adversarial.test.ts` (1): mengatur rezim/tarif PPh badan dengan `isPkp` ikut terkirim.
- `participant-payments-pkp.test.ts` (1, milik PR #7): "isPkp dikoreksi lewat layanan profil pajak lalu Proses ulang" — skenario itu sendiri tidak ada lagi sesudah #137 (koreksi lewat saklar).

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | Hapus `isPkp` dari isian `updateTaxProfile` di 6 test (rezim/tarif tidak berubah); bila test butuh status PKP, dicatat lewat saklar (`recordPkpStatusChange`). Test hak akses ditambah satu assertion: `isPkp` pada isian → 422 `PKP_VIA_SWITCH_ONLY`. Test PR #7 diganti skenario setara: status PKP dikoreksi lewat **saklar** (Administrator) lalu Proses ulang → invoice terbit, baris RESOLVED | Tidak ada assertion yang dilonggarkan; satu assertion baru |
| B | Layanan mengabaikan `isPkp` diam-diam (tanpa 422) | Test lama lulus tanpa diubah; tetapi klien lama mengira status PKP tersimpan — bertentangan dengan PKP-4 ("menolak") |

**Rekomendasi developer:** A.

**Jawaban CEO:** #149, opsi A. **Pelaksanaan (PKP-4):** 7 test di atas diubah sesuai opsi A (assertion penolakan ditambah; tidak ada assertion yang dilonggarkan). Akibat langsung yang ikut diubah dan tidak terhitung di 7 test itu: (a) `tests/e2e/finance.spec.ts` — langkah mencentang PKP diganti pemeriksaan bahwa centang tidak ada dan dialog merujuk ke saklar; (b) teks petunjuk `TAX_PROFILE_MISMATCH` di `exception-reasons.ts` (PR #7) dan pesan penolakan di `participant-payments.ts` kini merujuk ke saklar (test lama yang mencocokkan potongan teks tetap lulus tanpa diubah).

## P-2 · #137 PKP-5: pagar PPN keluaran invoice manual — fixture test bawaan berstatus non-PKP

> Status: ~~**Menunggu CEO**~~ **Dijawab CEO 23 Des 2026 → #150 (opsi C: PKP-5 ditunda sampai pendapat konsultan pajak, bersama PKP-6/P13-1)**; dicatat sesi audit (`fb866e9`). Diajukan 23 Des 2026 dari sesi developer `pkp-single-source` (#119; instruksi #137 §3 PKP-5 dan §4 "test emas kas lulus tanpa memperbarui baseline"). Kode PKP-5 sudah ditulis lokal dan **belum di-commit**; test lama **belum diubah**.

**Fakta.** Fixture test (`tests/helpers/db.ts` `seedFixtures`, juga `prisma/seed-dev.ts` untuk e2e) membuat profil **non-PKP** dan konfigurasi pajak PPN 11%, lalu banyak test lama menerbitkan invoice manual **ber-PPN** (perhitungan PPN, nota kredit, refund, rekap PPN, laporan akrual, golden/fuzz). Pagar PKP-5 (baris berpajak ditolak saat diajukan/diterbitkan bila `pkpStatusAt(tanggal invoice) = false`) membuat **75 test lama di 25 berkas** gagal (dijalankan lokal 23 Des, 2.756 test): `creditnote-round1` (12), `creditnote-round2` (7), `report-accrual-round1` (7), `tax-round1-recording` (7), `tax-round3-adversarial` (6), `creditnote-messages` (3), `invoice-flow` (3), `participant-payments-invariants` (3), `payment-refund-reversal` (3), `payment-refund` (3), `r6-a5-vat-residual` (3), `invoice-inclusive-tax` (2), `master-data` (2), `p06-inclusive-tax-criteria` (2), `tax-round2-reports` (2), `cash-golden` (1), `ledger-round3-fuzz` (1), `ledger-round4-mistakes` (1), `lms-pkp-switch` (1, milik PR #15), `pdf` (1), `period-round2-adversarial` (1), `r6-a1-i8-real-book` (1), `r6-b1-prestart` (1), `report-accrual-round2-nobasis` (1), `report-round2-adversarial-fuzz` (1). Spesifikasi e2e yang menerbitkan invoice ber-PPN (±15 berkas) akan gagal dengan cara sama. Termasuk **test emas kas** (`cash-golden`, cakupan `invoice:ppn` = 0): perilaku kas tidak berubah, tetapi skenario PPN-nya tidak lagi terbentuk.

**Akar masalah:** fixture menyatakan lembaga non-PKP sambil menerbitkan invoice ber-PPN — keadaan yang justru hendak dicegah #137. Yang perlu diputuskan: di mana status PKP fixture dinyatakan.

| Opsi | Isi | Dampak |
|---|---|---|
| **A (usulan)** | `seedFixtures` mendapat opsi `pkp?: boolean` (bawaan `false`, seperti sekarang); bila `true`, fixture mencatat garis dasar saklar **PKP** (seq 1, sejak 2000-01-01, pelaku Admin fixture). 25 berkas di atas memanggil `seedFixtures({ …, pkp: true })` — satu baris per berkas/`beforeEach`, tanpa mengubah assertion. `seed-dev.ts` (e2e) mencatat garis dasar PKP. Test web/LMS tetap non-PKP (pengaman #110 tetap diuji). **Test emas kas tidak berubah baseline-nya** (angka sama; hanya status PKP fixture yang dinyatakan) | Jejak paling kecil di test integrasi PR #7/LMS; 25 berkas lama + seed e2e berubah satu baris |
| B | Fixture bawaan PKP; test web/LMS yang menguji jalur non-PKP memilih `pkp: false` | Lebih sedikit berkas akuntansi berubah, tetapi semua test integrasi web/LMS (PR #7, PR #15; puluhan berkas) harus diubah, dan bawaan fixture tidak lagi mencerminkan lembaga (non-PKP, #110) |
| C | PKP-5 hanya peringatan (tidak memblokir) | Tidak ada test lama berubah; bertentangan dengan #137 PKP-5 ("tolak 422") |

**Apakah PKP-5 menolak alur nyata Finance saat ini?** Tidak dapat dipastikan dari repositori (produksi tidak disentuh). Yang diketahui: (1) `prisma/seed.ts` produksi **tidak** membuat konfigurasi pajak apa pun — PPN 11% hanya ada di `seed-dev.ts` dan fixture test; (2) BUSINESS-DECISIONS #2: bawaan "semua baris bebas pajak", konfigurasi pajak ditambah Finance/Admin bila perlu; (3) #110: lembaga **non-PKP**, profil produksi wajib `isPkp = false`; (4) #84 meminta pemeriksaan PPN inklusif produksi sebelum deploy — tanda bahwa konfigurasi/invoice ber-PPN **mungkin** ada di produksi. Maka: **bila Finance sekarang menerbitkan invoice manual ber-PPN** (mis. atas permintaan klien B2B) sementara lembaga non-PKP, alur itu **akan ditolak** PKP-5 — itulah maksud #137/#110 (non-PKP tidak boleh memungut PPN), tetapi Finance perlu diberi tahu sebelum deploy dan memilih: hapus baris PPN, atau Administrator mencatat status PKP lewat saklar bila memang sudah dikukuhkan. Kueri hanya-baca untuk dijalankan Administrator sebelum deploy (bukan oleh developer): `SELECT status, count(*), min("invoiceDate"), max("invoiceDate") FROM invoices WHERE "taxAmount" > 0 OR EXISTS (SELECT 1 FROM invoice_items it JOIN tax_configurations t ON t.id = it."taxConfigId" WHERE it."invoiceId" = invoices.id AND t."rateBps" > 0) GROUP BY status;` — baris `ISSUED` = riwayat (tidak disentuh); baris `DRAFT`/`SUBMITTED` = akan tertahan sesudah PKP-5.

**Catatan produksi (tanpa menyentuh produksi):** sebelum deploy, Finance/Administrator perlu memeriksa apakah ada **draft/invoice diajukan ber-PPN** saat lembaga non-PKP — sesudah PKP-5 draft itu tidak dapat diterbitkan sampai pajaknya dihapus (atau status PKP dicatat lewat saklar). Invoice yang sudah terbit tidak disentuh. Kueri hanya-baca dapat disiapkan di catatan rilis.

**Rekomendasi developer:** A.

**Jawaban CEO:** #150, opsi C — PKP-5 ditunda; kode tidak di-commit, 25 berkas test tidak diubah. Rancangan disimpan di `docs/CATATAN-RILIS-PKP-SUMBER-TUNGGAL.md` §4.
