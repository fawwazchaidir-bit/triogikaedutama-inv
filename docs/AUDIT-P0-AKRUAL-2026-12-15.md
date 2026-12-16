# Laporan Audit P0 — Perbaikan Hasil Audit Buku Akrual

| | |
|---|---|
| **Tanggal audit** | 15 Desember 2026 |
| **Branch / commit** | `claude/wonderful-archimedes-hj018u` @ `b9e0c4f` (PR #5 → `main`, terbuka) |
| **Yang diaudit** | 12 commit P0 (`e0de6b2..b9e0c4f`): 57 file, +2.808 / −189 baris, 4 migrasi baru |
| **Acuan** | [`INSTRUKSI-P0-AUDIT-AKRUAL.md`](INSTRUKSI-P0-AUDIT-AKRUAL.md), keputusan K-9…K-14 ([`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §1b, [`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md) #76–#81), laporan audit awal [`AUDIT-BUKU-AKRUAL-2026-12-08.md`](AUDIT-BUKU-AKRUAL-2026-12-08.md), catatan rilis developer [`CATATAN-RILIS-AKRUAL-P0.md`](CATATAN-RILIS-AKRUAL-P0.md) |
| **Sifat** | **Hanya audit.** Tidak ada kode yang diubah. Satu-satunya file baru adalah laporan ini. |

---

## 1. Ringkasan eksekutif

**Kesimpulan:** pekerjaan P0 **berkualitas baik dan sebagian besar tuntas**. Temuan TINGGI A-01 dari audit awal **benar-benar tertutup**: angkanya terbukti benar di lima skenario reproduksi independen. Buku kas tetap tidak bergeser satu rupiah pun, dan semua test lulus.

Namun PR #5 **belum layak di-merge apa adanya**. Ada **4 perbaikan teknis kecil** dan **4 urusan tata kelola** yang harus beres dulu. Estimasi perbaikan teknisnya **±1 hari developer**, jadi target merge ≤ 18 Des (K-10) masih realistis.

| Paket | Status audit | Catatan singkat |
|---|---|---|
| P0-1 Pembalik jurnal kas pra-S (K-9) | ✅ **Lulus** (kode) | Angka benar di 5 skenario. Menunggu pengesahan akuntan saat UAT. |
| P0-2 Mesin tidak `throw` + 2 aturan ke trigger | ⚠️ **Belum tuntas** | 1 jalur `throw` atas data bisnis masih tersisa (P-01). |
| P0-3 Celah pintas nota kredit | ✅ Lulus | Test kurang tajam; jalur pembatalan belum diuji (P-09). |
| P0-4 `db:reconcile` butir 12 | ✅ Lulus, ⚠️ belum berguna di gerbang rilis | Diam sebelum 1 Jan 2027 → perlu langkah staging (P-02). |
| P0-5 Lonceng nota kredit | ✅ Lulus | Catatan: ajuan FM sendiri tidak dihitung (P-07). |
| P0-6 PPN inklusif | ✅ Lulus teknis, ⚠️ melampaui keputusan | Diblokir tanpa menunggu hasil cek produksi, padahal cek itu belum dilakukan (G-03). |
| P0-7 Pesan galat | ✅ Lulus | — |
| P0-8 Runbook, lembar ringkas, dokumen | ⚠️ Sebagian | Prosedur rollback di lembar Administrator keliru (P-03); pernyataan "aktif otomatis 1 Jan" tidak tepat (P-04). |

**Yang perlu Bapak lakukan** (detail di §6):

1. Konfirmasi **tiga persetujuan** yang tercatat atas nama Bapak tertanggal 15 Des (G-02).
2. Putuskan kebijakan PPN inklusif tahun 2027 bila hasil cek ternyata cabang B (G-03).
3. Perbaiki **billing GitHub Actions** supaya CI kembali berjalan (G-01).

---

## 2. Hasil verifikasi otomatis (diulang independen, lingkungan bersih)

Database uji dibuat ulang dari nol; seluruh 51 migrasi (termasuk 12 migrasi akrual + 4 migrasi P0) diterapkan dengan `prisma migrate deploy` tanpa galat.

| Pemeriksaan | Hasil audit | Klaim developer |
|---|---|---|
| Typecheck (`tsc --noEmit`) | ✅ lulus | lulus |
| Lint | ✅ 0 error | 0 galat |
| Unit | ✅ **32 file, 371 test** | — |
| Integrasi (PostgreSQL asli) | ✅ **75 file, 1.014 test** (unit + integrasi = 107 file / 1.385 test, sama persis dengan klaim developer) | 107 file / 1.385 test (unit + integrasi) |
| Build produksi | ✅ lulus | berhasil |
| E2E akrual (8 spesifikasi) | ✅ **17 test** lulus (8 spesifikasi akrual; `invoice-flow` & `smoke` tidak dijalankan audit) | 24 lulus (termasuk `invoice-flow`, `smoke`) |
| Buku kas tidak berubah | ✅ `ledger.ts`, `finance-ledger.ts`, `statements.ts`, `payment-cash.ts`, `tests/fixtures/*`: **0 baris diff** | sama |
| Test lama pra-akrual | ✅ tidak ada yang diubah oleh P0 (6 file yang sama seperti sebelum P0) | sama |
| Reproduksi angka P0-1 | ✅ lima skenario (lampiran A) | sama |
| CI GitHub Actions | ❌ **tidak pernah berjalan** (billing akun) | "CI lokal lulus" |

---

## 3. Koreksi atas laporan audit awal

Ada dua hal di laporan/instruksi saya yang ternyata keliru. Developer benar mengoreksinya.

1. **Kriteria P0-1 "3-2100 bertambah 500.000" keliru; yang benar adalah bersih 0.** Saldo awal akrual (R0) sudah menetralkan jurnal keliru tahun 2026. Karena itu pembaliknya di 2027, yang kedua kakinya dialihkan ke 3-2100 sesuai K-9, memang harus berdampak nol: Db 500.000 dan Kr 500.000. Reproduksi audit ini mengonfirmasi angka developer: 1-1300 = 1.000.000 (sama dengan sub-buku), laba Januari 2027 di buku akrual = 0, dan selisih jembatan laba yang tidak terjelaskan = 0. **Isi keputusan K-9 tidak berubah**; yang salah hanya contoh angka di instruksi.
2. **Jumlah migrasi akrual adalah 12, bukan 13.** Ditambah 4 migrasi P0, total 16.

---

## 4. Temuan teknis

### 4.1 Wajib sebelum merge

#### P-01 · P0-2 belum tuntas: jurnal akrual tidak seimbang masih menjatuhkan seluruh buku akrual — SEDANG (gerbang)

- **Bukti:** `src/lib/accounting/accrual/derive.ts:130` masih berbunyi `if (legs.reduce(...) !== 0) throw new Error("Jurnal akrual tidak seimbang …")`. Pemeriksa `invalidAccrualJournal` (`adjustments.ts`) belum memeriksa debit = kredit.
- **Reproduksi** (mode `{ diagnose: true }`, jurnal Dr 5-1100 100 / Cr 2-1400 90): `THROWS in diagnose mode: Jurnal akrual tidak seimbang (ACCRUAL_JOURNAL JA-1)`.
- **Dampak:** gejalanya sama persis dengan temuan B-04. Bila satu baris data seperti ini lolos, semua laporan akrual, tutup buku, wizard saldo awal, dan `db:reconcile` butir 12 ikut gagal. Instruksi P0-2 mewajibkan **inventaris seluruh `throw`** yang dipicu data bisnis; yang satu ini terlewat. Peluang kejadiannya kecil karena trigger keseimbangan di database tetap aktif, tetapi ini tetap kriteria gerbang.
- **Celah terkait:** baris jurnal akrual pada akun kas/bank, 1-1300, atau 2-1100 tidak menghasilkan diagnostik. Pemeriksaan invarian I-1/I-3 saat tutup buku tetap menangkapnya; fuzz adversarial reviewer menemukan 48 kasus seperti ini dari 3.000 skenario.
- **Perbaikan:** tambahkan pemeriksaan keseimbangan dan akun yang diizinkan ke `invalidAccrualJournal`, keduanya sebagai diagnostik `ACCRUAL_JOURNAL_INVALID`. Tambahkan kasus unitnya, lalu ulangi inventaris `grep "throw new Error" src/lib/accounting/accrual/`. Estimasi 0,5 hari.
- **Status:** ditutup — PA-1 (`89789e8`): keseimbangan & akun di `invalidAccrualJournal`, unit + fuzz 600 + integrasi + uji mutasi; inventaris `throw` di catatan rilis §5a.

#### P-02 · `db:reconcile` butir 12 diam di semua gerbang rilis — SEDANG

- **Bukti:** `accrual-integrity.ts:47` berisi `if (!S || today < S) return null`, dan `reconcile.ts:523` hanya mencetak bila hasilnya ada.
- **Dampak:** staging (16 Des), produksi (22 Des), dan seluruh masa pembekuan jatuh sebelum 1 Jan 2027. Artinya "reconcile bersih" di semua gerbang itu **tidak memeriksa buku akrual sama sekali**, dan tidak ada pesan yang memberitahukannya. Butir 10 dan 11 juga kosong selama saldo awal belum dikunci. Lembar ringkas Administrator malah menyebut baris "Buku akrual berjalan per …" sebagai keluaran normal yang akan dilihat saat deploy.
- **Perbaikan:**
  1. Cetak `butir 12 dilewati (hari ini < tanggal mulai buku akrual)`.
  2. Tambahkan langkah wajib di staging: pada salinan data produksi, mundurkan `accrualStartDate` (**hanya di staging**), jalankan `db:reconcile`, dan pastikan butir 12 bersih.
  3. Perbaiki contoh keluaran di lembar Administrator.

  Estimasi 0,25 hari.
- **Status:** ditutup (kode & dokumen) — PA-2 (`ee77f07`): baris "dilewati" + langkah 4a staging di runbook. **Eksekusi langkah staging menunggu** (16–17 Des).

#### P-03 · Prosedur rollback di lembar ringkas Administrator keliru dan akan gagal saat darurat — SEDANG

- **Bukti:**
  - `docs/panduan/ringkas-akrual-administrator.md:17` menulis `CONFIRM_RESTORE=yes TARGET_URL=... npm run db:restore -- <arsip>`, yaitu menimpa database yang sedang dipakai.
  - Runbook `DEPLOYMENT.md` §7.6 justru menyatakan restore yang menimpa database yang sudah dimigrasi **gagal**: tabel akrual baru ber-FK ke tabel lama. Pemulihan harus ke **database baru yang kosong**.
- **Dampak:** dalam keadaan darurat, Administrator biasanya membuka lembar ringkas, bukan runbook. Rollback akan gagal tepat ketika paling dibutuhkan.
- **Perbaikan:** salin prosedur §7.6 apa adanya ke lembar ringkas (`createdb …_rollback`, lalu restore tanpa `CONFIRM_RESTORE`, lalu arahkan `DATABASE_URL`). Lakukan latihan restore sekali di staging. Estimasi 0,25 hari.
- **Status:** ditutup (dokumen) — PA-3 (`ba7ef87`). **Latihan rollback di staging menunggu** (16–17 Des).

#### P-04 · "Aturan aktif otomatis 1 Jan 2027" tidak tepat untuk invoice bertanggal ke depan — SEDANG

- **Bukti:** kewajiban periode program (WP-03) dan blokir PPN inklusif (P0-6) memakai acuan **tanggal invoice ≥ S**, bukan tanggal hari ini. Validasi masih mengizinkan tanggal invoice di masa depan (`validation/invoice.ts`).
- **Dampak:** sejak deploy 22 Des, invoice bertanggal Januari 2027 langsung wajib berperiode program dan tidak boleh berpajak inklusif. Invoice semacam itu yang sudah berstatus SUBMITTED akan ditolak saat terbit. Pernyataan "aktif otomatis 1 Jan 00.00 WIB" di `DEPLOYMENT.md`, lembar Administrator, dan catatan rilis §4.3 bisa menyesatkan staf.
- **Perbaikan:** ubah redaksinya menjadi "berlaku untuk invoice bertanggal ≥ 1 Jan 2027, **segera setelah deploy**". Tambahkan satu baris di lembar Staf dan Finance Manager, plus langkah pra-deploy: daftar invoice SUBMITTED bertanggal ≥ 2027. Estimasi 0,25 hari.
- **Status:** ditutup — PA-4 (`1b4fa96`): redaksi + `scripts/sql/pra-deploy-invoice-2027.sql`.

### 4.2 Boleh menyusul (P1/P2)

| ID | Temuan | Bukti | Rekomendasi | Status |
|---|---|---|---|---|
| P-05 | Pemeriksaan kebocoran R10a di reconcile tidak independen: daftar jurnal pembalik diambil dari pemuat yang sama. Bila pemuat melewatkan satu jurnal, kaki laba rugi yang bocor tidak terdeteksi (kaki 1-1300/2-1100 tetap tertangkap I-3/I-6). | `invariants.ts` `preStartReversalLeaks` | Reconcile mengambil daftar pembalik pra-S lewat SQL terpisah dan membandingkannya. | ~~terbuka (P1)~~ selesai 16 Des 2026 (P1-P05) |
| P-06 | P0-6: trigger memeriksa konfigurasi pajak **atau** snapshot baris, sedangkan service hanya konfigurasi. INSERT langsung invoice ISSUED tidak dijaga (masih dalam lingkup instruksi). | migrasi `20261215000200` | Samakan kriteria; dokumentasikan. | ~~terbuka (P1)~~ selesai 16 Des 2026: kesetaraan didokumentasikan + dikunci test (P1-P06) |
| P-07 | Lonceng P0-5 tidak menghitung nota kredit yang diajukan FM sendiri. Padahal nota kredit **tidak** mensyaratkan maker ≠ checker, sehingga FM tunggal tidak diberi tahu tentang ajuannya sendiri yang memblokir tutup buku. Ini sesuai instruksi literal ("pola sama dengan `bill-pending`"); kelirunya ada di instruksi saya. | `notifications.ts`, `credit-notes.ts` | Hitung juga ajuan sendiri untuk nota kredit (lihat §6 butir 4). | ditutup — PB-2 (`991f52c`), keputusan #87 |
| P-08 | Fungsi SQL amortisasi prabayar diuji terhadap mesin TS (bukan oracle independen) dan mengabaikan pembalikan entri. Sifatnya konservatif: lebih ketat daripada mesin. Logikanya sudah dicocokkan baris per baris oleh reviewer. | migrasi `20261215000000`, `accrual-diagnostics.test.ts` | Tambahkan beberapa kasus SQL hitung tangan; dokumentasikan sifat konservatifnya. | ~~terbuka (P1)~~ selesai 16 Des 2026: 9 kasus hitung tangan + sifat konservatif (P1-P08) |
| P-09 | Test P0-3 kasus "tanggal berbeda" juga lulus dengan kode lama (tidak tajam). Jalur **pembatalan** nota kredit manual/refund dengan flag menyala belum diuji. | `creditnote-backfill-gate.test.ts` | Assertion hanya pada pesan kunci buku; tambahkan dua test negatif jalur batal. | ~~terbuka (P1)~~ selesai 16 Des 2026: test tajam + 2 test negatif jalur batal (P1-P09) |
| P-10 | Model ancaman P0-3: role pemilik tabel tetap dapat mematikan trigger di transaksi terpisah. Ini wajar, tetapi belum dicatat. | — | Catat di `DEPLOYMENT.md`: SQL ad-hoc di produksi jangan memakai role pemilik. | ~~terbuka (P1)~~ selesai 16 Des 2026: DEPLOYMENT 7.7 (pembuatan role baca-saja menunggu keputusan Administrator) |
| P-11 | Uji mutasi yang diklaim di catatan rilis tidak dapat direproduksi (tidak ada skrip/patch). Assertion yang dibaca reviewer memang akan gagal di bawah mutasi yang disebut. | catatan rilis §5 | Commit skrip mutasi kecil atau catat patch + nama test yang gagal. | ~~sebagian~~ selesai 16 Des 2026: `npm run test:mutation`, 7/7 mutan mati |
| P-12 | Teks SOP K-9 di wizard tidak beruji dan berbunyi "sesudah 1 Januari 2027" (seharusnya "pada atau sesudah"). | `accrual-opening.ts` `k9SopText` | Perbaiki redaksi + satu assertion. | ~~terbuka (P1)~~ selesai 16 Des 2026 |
| P-13 | Kosmetik: konstanta `K11_SOP` menyela JSDoc `vatForNewPayment`; test P0-4 belum mencakup peringatan I-4/I-5 (harus keluar dengan kode 0). | `payments.ts`, `accrual-reconcile-running.test.ts` | Rapikan + satu kasus test. | ~~sebagian~~ selesai 16 Des 2026: K11_SOP dirapikan |

---

## 5. Temuan tata kelola

| ID | Temuan | Bukti | Rekomendasi | Wajib sebelum merge | Status |
|---|---|---|---|---|---|
| **G-01** | **CI GitHub Actions tidak pernah berjalan** untuk PR #5. Penyebabnya billing akun ("recent account payments have failed or your spending limit needs to be increased"). PR berstatus `unstable`; satu-satunya bukti hijau adalah run lokal developer, ditambah audit ini. | komentar PR #5 tertanggal 15 Des | Perbaiki billing (Settings → Billing di akun GitHub), jalankan ulang CI, dan jadikan CI hijau syarat merge. Bila tidak sempat sebelum 18 Des, Bapak perlu **menyetujui secara tertulis** bahwa merge didasarkan pada run lokal developer + run audit ini. | Ya | terbuka — billing Actions belum pulih; keputusan #86 mengizinkan merge berdasarkan CI lokal (replika `ci.yml`) dengan syarat CI GitHub dijalankan ulang setelah billing pulih |
| **G-02** | **Tiga persetujuan atas nama CEO tertanggal 15 Des** tercatat di catatan rilis dan komentar PR #5 (diposting dari akun GitHub Bapak oleh sesi developer): (a) pengecualian §2.4 untuk 2 test akrual yang diubah; (b) ralat kriteria 3-2100; (c) pemeriksaan PPN inklusif dijalankan **Administrator sebelum staging 16 Des**. Audit tidak menemukan catatan persetujuan itu di daftar keputusan resmi (`BUSINESS-DECISIONS.md` tidak berubah sejak 8 Des). | catatan rilis §2–§4; komentar PR #5 | Bapak konfirmasi ketiganya. Bila benar, catat sebagai keputusan #82+; bila tidak, ubah redaksinya menjadi "diajukan, menunggu persetujuan". | Ya | ditutup — dicatat sebagai keputusan #82–#84 (plus #85–#87 untuk §6 butir 2–4) atas instruksi tertulis CEO 15 Des 2026 (PB-3) |
| **G-03** | **K-13 dilampaui.** (a) Tenggat cek PPN inklusif di **produksi** (12 Des) terlewat dan hasilnya masih kosong. (b) Blokir PPN inklusif sudah dipasang tanpa syarat, sementara skrip pemeriksaan menyatakan kebijakan baru, *"Cabang A (P0-6) tetap berlaku untuk 2027"* walau hasilnya cabang B, yang tidak ada di keputusan mana pun. (c) Pemilik tugas berbeda antardokumen (Administrator vs Finance Manager; sebelum staging vs sebelum produksi). | `scripts/audit-ppn-inklusif.ts:48`, catatan rilis §2, `DEPLOYMENT.md` §7.5 | Jalankan `npm run db:audit-ppn-inklusif` pada produksi **sebelum 16 Des**. Bapak memutuskan kebijakan cabang B (rekomendasi di §6). Samakan pemilik dan tenggat di semua dokumen. | Ya | ditutup (dokumen) — PA-5 (`4f5e474`), keputusan #84/#85. **Cek produksi oleh Administrator menunggu** (≤ 16 Des pagi) |
| **G-04** | **A-01 ditandai "ditutup"** di laporan audit awal, padahal catatan rilis sendiri menyatakan "menunggu pengesahan akuntan". Kriteria instruksi juga **ditimpa**, tidak dicoret, sehingga jejak perubahannya hilang. | `AUDIT-BUKU-AKRUAL-2026-12-08.md:107`, `INSTRUKSI-P0-AUDIT-AKRUAL.md` P0-1 | Ubah status menjadi "ditutup (kode); menunggu pengesahan akuntan saat UAT". Tampilkan kriteria lama sebagai coretan dengan rujukan ke §3 laporan ini. | Ya (dokumen) | ditutup — PA-5 (`4f5e474`) |

---

## 6. Keputusan yang dibutuhkan dari CEO

> **Status (15 Des 2026): keempat butir diputuskan CEO sesuai rekomendasi** — dicatat sebagai **K-15 … K-18** ([`RENCANA-AKRUAL.md`](RENCANA-AKRUAL.md) §1c) dan **#82 … #87** ([`BUSINESS-DECISIONS.md`](BUSINESS-DECISIONS.md)), dikonfirmasi langsung oleh CEO di sesi audit. Temuan G-02 ditutup.

| # | Pertanyaan | Rekomendasi auditor | Keputusan |
|---|---|---|---|
| 1 | Benarkah tiga persetujuan 15 Des di G-02 berasal dari Bapak? | Bila ya, catat resmi sebagai #82–#84. | **K-15 / #82–#84** — disahkan |
| 2 | Bila hasil cek produksi = cabang B (ada invoice 2026 berpajak inklusif), apakah blokir PPN inklusif tetap berlaku untuk 2027? | **Ya, tetap blokir.** Invoice "harga sudah termasuk PPN" tetap bisa dibuat dengan pajak eksklusif: DPP = harga ÷ 1,11 (selisih pembulatan maksimal Rp1, staf menyesuaikan baris). Hasilnya laporan resmi langsung benar tanpa menunggu P1. Pemisahan PPN inklusif di mesin (cabang B) tetap dikerjakan untuk membenahi invoice 2026 di saldo awal. | **K-16 / #85** — tetap blokir + SOP DPP = harga ÷ 1,11 |
| 3 | Merge tanpa CI GitHub bila billing belum beres sebelum 18 Des? | Perbaiki billing dulu (5 menit). Bila tidak sempat, izinkan merge berdasarkan run lokal + run audit ini, dengan syarat CI dijalankan ulang segera setelah billing beres. | **K-17 / #86** — boleh, CI wajib dijalankan ulang setelah billing pulih |
| 4 | Lonceng nota kredit: ikut menghitung ajuan FM sendiri? | **Ya.** Nota kredit tidak mensyaratkan maker ≠ checker, dan ajuan yang tertunda memblokir tutup buku. Perubahannya satu baris. | **K-18 / #87** — ya, ajuan sendiri dihitung |

---

## 7. Hal yang terverifikasi benar

- **P0-1, angka:** lima skenario reproduksi (pembalik 1-1300/4-2100; 1-2100/2-1100; tiga kaki 1-2100 + 1-1300 + 4-2100; 1-1300/bank; beban/bank) menghasilkan 1-1300 = sub-buku, laba Januari akrual = 0, baris jembatan "Koreksi periode lalu" = selisih laba kas, selisih tidak terjelaskan = 0, dan I-1…I-6 lulus.
- **P0-1, pemuat:** memakai `entryType = REVERSAL`, tanggal ≥ S, jurnal asli < S, dalam snapshot yang sama. Akun dikenali dari **jenis** COA, bukan awalan kode. Jurnal ENTRY dan pembalik atas jurnal ≥ S tidak dialihkan. Pembalik tidak dapat dibalik lagi.
- **P0-2:**
  - Semua pemanggil mesin di produksi memakai `{ diagnose: true }`, dan ada test struktural yang menjaganya.
  - Diagnostik bertanggal dan disaring konsisten di tutup buku (`accrual-diagnostics` WAJIB), wizard, spanduk laporan (termasuk ekspor), dan reconcile.
  - Pada 3.000 skenario adversarial, mesin tidak melempar selain kasus P-01.
  - Trigger kapasitas tautan tagihan cocok dengan `linkCapacity`.
  - Galat trigger baru dipetakan ke 422 dengan kunci kolom yang benar.
- **P0-3:** migrasi hanya mengganti fungsi milik modul akrual. Nota kredit manual tidak pernah bisa memakai pintas. Refund yang disisipkan di transaksi atau SAVEPOINT yang sama ditolak. `backfill_refund_credit_notes()` tetap berfungsi.
- **P0-4:** buku dimuat sekali. Tanggal yang diperiksa adalah setiap akhir bulan dari S + hari ini. I-1/2/3/6 = galat, I-4/5 = peringatan. Kode keluar benar. Tambahan waktu ±70 ms.
- **P0-5 / P0-7:** sesuai instruksi. Kode `reason` tidak berubah; pesan tanpa nota kredit identik byte per byte.
- **P0-6:** trigger hanya menolak, hanya pada transisi ke SUBMITTED/ISSUED dengan tanggal ≥ S, dan sudah masuk daftar K-12. Draft, invoice < S, dan duplikasi tidak terganggu. Skrip audit benar-benar hanya-baca.
- **P0-8:**
  - Daftar migrasi di runbook cocok dengan `prisma/migrations`.
  - Smoke test basis akrual sudah ada.
  - README, `API.md`, dan ARCHITECTURE sudah sinkron.
  - Label UI dan hak akses di lembar ringkas cocok dengan kode.
  - Angka "bersih 0" konsisten di semua dokumen.
- **Integritas dokumen:** teks temuan asli di laporan audit awal tidak diubah; developer hanya menambah kolom status. Keputusan K-9…K-14 dan #76–#81 tidak diubah.

---

## 8. Rencana tindak lanjut sampai merge

> Instruksi pengerjaan untuk developer: [`INSTRUKSI-PERBAIKAN-AUDIT-P0.md`](INSTRUKSI-PERBAIKAN-AUDIT-P0.md) (bagian A wajib sebelum merge, bagian B setelah keputusan CEO, bagian C ikut P1).

| Tanggal | Langkah | Penanggung jawab |
|---|---|---|
| 15–16 Des | P-01, P-02, P-03, P-04 + perbaikan dokumen G-03/G-04 (±1 hari) | Developer |
| ≤ 16 Des pagi | Cek PPN inklusif di produksi (`npm run db:audit-ppn-inklusif`); keputusan §6 butir 1–4 | Administrator + Finance Manager; CEO |
| 16 Des | Perbaiki billing GitHub; CI hijau di PR #5 | CEO / pemilik akun |
| 16–17 Des | Staging dengan salinan produksi, **termasuk langkah P-02** (mundurkan S hanya di staging → reconcile butir 12 bersih), latihan rollback P-03, UAT, pengesahan akuntan P0-1 | Administrator, Finance Manager, akuntan |
| ≤ 18 Des | Merge PR #5 | Developer, setelah syarat di atas terpenuhi |
| ≤ 22 Des | Deploy produksi + persetujuan go-live CEO (K-10) | Administrator, CEO |

P-05 … P-13 dikerjakan bersama paket P1 (≤ 31 Jan 2027).

---

## Lampiran A — Reproduksi

Skrip dijalankan di luar repo dengan mesin akrual murni (`deriveAccrual(…, { diagnose: true })`) dan pembangun masukan `tests/helpers/accrual.ts`.

**P0-1 (lima skenario):**

```
[lampiran A]               1-1300=1000000 3-2100=11000000 | P&L akrual Jan=0 kas Jan=-500000  | jembatan: tak terjelaskan=0 koreksi periode lalu=500000  | invarian: ok
[1-2100 / 2-1100]          1-2100=0 2-1100=0               | P&L akrual Jan=0 kas Jan=0        | tak terjelaskan=0                                          | ok
[1-2100 + 1-1300 + 4-2100] 1-1300=1000000 3-2100=11000000 | P&L akrual Jan=0 kas Jan=-1500000 | tak terjelaskan=0 koreksi periode lalu=1500000             | ok
[1-1300 / bank]            1-1300=1000000                  | P&L akrual Jan=0 kas Jan=0        | tak terjelaskan=0                                          | ok
[beban / bank]             —                               | P&L akrual Jan=0 kas Jan=300000   | tak terjelaskan=0 koreksi periode lalu=-300000             | ok
```

**P-01 (jurnal akrual Dr 5-1100 100 / Cr 2-1400 90, 10 Jan 2027, mode diagnostik):**

```
THROWS in diagnose mode: Jurnal akrual tidak seimbang (ACCRUAL_JOURNAL JA-1)
```
