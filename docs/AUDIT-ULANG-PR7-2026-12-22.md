# Audit Ulang PR #7: Integrasi Website → FMS (22 Desember 2026)

> **Untuk:** Fawwaz Chaidir, S.Psi. (CEO). Tembusan untuk reviewer #98(b): Elva Aditya (FM) dan Alfina Nur Atika (Admin).
> **Objek:** PR #7, branch `claude/invoice-management-system-ypdl2e`, head **`7b0ed45`**, 67 commit, 155 file (+21.918 / −649). `main` (`05961e0`) sudah digabung ke branch ini.
> **Dasar:** [`INSTRUKSI-PERBAIKAN-PR7.md`](INSTRUKSI-PERBAIKAN-PR7.md), [`AUDIT-PR6-PR7-PR8-2026-12-21.md`](AUDIT-PR6-PR7-PR8-2026-12-21.md) §4, keputusan #97–#117.
> **Metode:** pemeriksaan tata kelola dan dokumen oleh auditor; review kode adversarial (dua penelaah paralel, semua temuan penting diverifikasi ulang di kode oleh auditor); replika CI penuh (§5).
> **Sifat:** audit saja. Tidak ada kode yang diubah.

---

## 1. Kesimpulan

**PR #7 belum boleh di-merge, tetapi sudah dekat.** Pekerjaan developer lengkap dan rapi: semua paket A, B, C1–C8, dan D sudah dikerjakan. Tidak ada temuan *blocker* di kode.

Yang masih mengganjal:

| # | Pengganjal | Pemilik |
|---|---|---|
| 1 | **Satu temuan penting (P7R-1):** status SELISIH karena refund/chargeback bisa kembali menjadi COCOK bila laporan Midtrans yang lebih lama diimpor ulang | Developer (±½ hari) |
| 2 | **Empat keputusan CEO:** W-3 (pengecualian tabel/test lama), W-4 (retensi data pribadi), W-5 (tanda "sudah ditangani" di lonceng settlement), dan tanggal go-live (K-U1 versi web vs #104), serta satu klarifikasi #107(3) vs #116 | CEO |
| 3 | **Gerbang proses #98/#97:** review manusia Elva & Alfina, CI GitHub hijau (billing), pembekuan 23 Des – 5 Jan | Tim |

Rekomendasi urutan: CEO menjawab §4 → developer memperbaiki P7R-1 dan butir hasil jawaban → audit ulang singkat (hanya selisih) → review Elva & Alfina → **merge setelah PR #6 stabil di produksi** (sesudah jendela 6–20 Jan 2027) → go-live integrasi sesuai jawaban tanggal go-live.

---

## 2. Status instruksi perbaikan

| Paket | Status | Catatan auditor |
|---|---|---|
| R7-A1 | ✅ | #88/#89 versi PR #7 keluar dari `BUSINESS-DECISIONS.md`; rujukan diganti ke #104–#117. `BUSINESS-DECISIONS.md` dan RENCANA §1 **tidak** diubah developer (#98a dipatuhi) |
| R7-A2 | ✅ | Label integrasi → WI-1…WI-11. Sisa "K-11" di kontrak = keputusan buku akrual (#78), benar |
| R7-A3 | ✅ | Usulan W-3 lengkap: kolom baru di `invoices`, `payments`, `customers`, `users`, `api_clients`; 2 trigger; indeks parsial pelanggan; **14** test lama (bukan 6), masing-masing dengan bukti kesetaraan |
| R7-B1 | ✅ | `main` digabung; 4 migrasi integrasi berurutan setelah migrasi PR #6 (`20261223…`–`20261224…`) |
| R7-B2 | ✅ | Pesan trigger PR #6 diterjemahkan ke kotak Pengecualian; `APP_TIMEZONE = Asia/Jakarta`; test I-1…I-8 + `db:reconcile` atas alur web |
| R7-C1 | ✅ | `capture` hanya dengan `fraudStatus = accept`, di semua jalur termasuk Proses ulang |
| R7-C2 | ⚠️ | Lengkap (status, impor CSV, lonceng ke Alfina **dan** Elva, payment-checks tidak menganggap terbukti sebelum COCOK). Ada temuan P7R-1, P7R-3, P7R-4 |
| R7-C3 | ✅ | Pengaman PKP di dalam transaksi, juga saat Proses ulang; invoice web `taxConfigId = null` |
| R7-C4 | ⚠️ | Disimpan di tabel baru (tabel lama tidak disentuh). Lihat P7R-2: rekening bank pun bisa ditandai "penampung" |
| R7-C5 | ✅ | Pesanan terikat ke kredensial; GET status/PDF dan event lanjutan ditolak untuk kredensial lain |
| R7-C6 | ✅ | Termin dari kredensial; bawaan = pengaturan perusahaan. Lihat P7R-6 |
| R7-C7 | ✅ | (a) scope dicek ulang; (b) awalan `WEB-` dicadangkan; (c) `REGISTRATION_MISMATCH`; (d) W-4 hanya diusulkan |
| R7-C8 | ✅ | Checklist go-live merujuk #104, #105, #107, #110, #113, #117 |
| R7-D1–D4 | ✅ | Catatan rilis, hasil test, ringkasan reviewer 1 halaman, kontrak v1.2 |

Hal lain yang diperiksa dan **bersih**:

- Buku kas: `deriveLines`/`loadGl` tidak berubah, baseline test emas kas tidak diperbarui.
- Pengguna sistem integrasi tidak bisa masuk (login, sesi, 2FA, reset sandi semuanya menolak).
- Semua penulisan uang (invoice, pembayaran, baris pencocokan, audit) dalam satu transaksi.
- Galat trigger diterjemahkan ke alasan bisnis, sehingga website tidak mengulang tanpa akhir.
- Tabel bukti pencocokan settlement *append-only* (trigger menolak UPDATE/DELETE); tidak ada cara menandai COCOK secara manual.

---

## 3. Temuan

### P7R-1 · PENTING: status SELISIH refund bisa berubah kembali menjadi COCOK

**Lokasi:** `src/server/services/integration-settlement.ts:158-192`, `src/lib/integration/settlement-match.ts:76-84`.

Keputusan COCOK/SELISIH untuk satu pembayaran hanya melihat baris di **berkas yang sedang diimpor**. Baris dari impor sebelumnya (sudah tersimpan di `integration_settlement_rows`) tidak ikut dinilai.

**Skenario:**

1. Laporan 10 Jan: pembayaran `settlement` → **COCOK**.
2. Laporan 15 Jan: pembayaran yang sama `refund` → **SELISIH (REFUND_CHARGEBACK)**.
3. Seseorang mengimpor ulang laporan rentang 1–10 Jan (diunduh lagi, sidik berkas berbeda) → hanya berisi baris `settlement` → status **kembali COCOK**.
4. Bukti refund hilang dari lonceng dan dari pemeriksaan pembayaran, padahal uangnya sudah dikembalikan ke peserta.

Perubahannya diaudit, jadi tidak diam-diam. Masalahnya, karena belum ada cara "sudah ditangani" (W-5), mengimpor laporan lama justru menjadi satu-satunya cara mematikan lonceng. Ini dorongan yang salah.

**Perbaikan:** keputusan dihitung dari **semua** baris yang pernah tercatat untuk pembayaran itu. Minimal, alasan REFUND_CHARGEBACK dan FRAUD_BUKAN_ACCEPT bersifat lengket: hanya baris yang lebih baru yang dapat mengubahnya, bukan ketiadaan baris. Test: urutan impor 10 Jan → 15 Jan → 10 Jan tetap SELISIH.

### P7R-2 · Sedang: rekening bank biasa bisa ditandai "akun penampung" (#108)

**Lokasi:** `src/server/services/integration-clearing-accounts.ts:80-88`.

`designateClearingAccount` hanya memeriksa akun aktif dan belum ditandai. Administrator dapat menandai rekening BCA sebagai penampung, lalu memilihnya sebagai akun penerima. Pembayaran web pun langsung masuk BCA, dan rekonsiliasi bank BCA akan bercampur dengan uang yang belum cair dari Midtrans.

Keputusan #108 berbunyi "sistem **mewajibkan** akun penerima = akun penampung (bukan rekening bank)". Saat ini yang mewajibkan adalah label Admin, bukan sistem.

**Perbaikan:** tolak penandaan bila akun sudah punya transaksi atau impor rekening koran sebelumnya, sehingga hanya akun baru khusus Midtrans yang bisa ditandai. Test.

### P7R-3 · Rendah: sel status kosong dianggap bukti

`settlement-csv.ts:232,240`, `settlement-match.ts:51-54`. Bila berkas punya kolom status tetapi satu baris kosong, baris itu dapat menghasilkan COCOK. **Perbaikan:** sel kosong → SELISIH `STATUS_TIDAK_DIKENAL`.

### P7R-4 · Rendah: pengenal kolom nominal terlalu longgar

`settlement-csv.ts:127` menerima judul kolom umum (`amount`, `total`, `nominal`, `jumlah`). Gagal-aman (tidak pernah COCOK palsu), tetapi bisa membuat semua baris SELISIH bila format Midtrans asli berbeda. **UAT dengan berkas settlement asli oleh Alfina tetap syarat go-live** (sudah tercatat di catatan rilis §10 butir 1).

### P7R-5 · Rendah: produk lama berkode `WEB-<angka>` diambil alih integrasi

`participant-payments.ts:400-416`. Bila sebelum deploy sudah ada produk manual `WEB-17`, pesanan web pertama untuk program 17 menimpa nama dan harganya. **Perbaikan:** langkah pra-deploy: kueri produk berkode `WEB-<angka>`, wajib kosong atau diganti kodenya sebelum go-live.

### P7R-6 · Rendah: termin 0 hari masih boleh di kredensial

`client-schema.ts:27` dan CHECK migrasi `20261224000100` menerima 0–365. Bila Admin mengisi 0, invoice DP langsung terlambat lagi (temuan asal P7-5). **Perbaikan:** minimal 1 hari, atau peringatan di layar.

### P7R-7 · Rendah: pengecualian dari kredensial lain tertaut ke invoice milik kredensial asal

`integration-events.ts:50` mencari invoice dari `orderId` tanpa saringan kredensial. Hanya terlihat oleh Finance, tidak bocor ke website. **Perbaikan:** saring dengan kredensial.

### Catatan kecil (tidak wajib sebelum merge)

- Pembayaran tanpa `paidAt` (hanya hasil *backfill*) tidak pernah dihitung ">2 hari belum dicocokkan".
- Tanggal laporan berzona UTC dipotong tanpa konversi ke WIB (hanya tampilan).
- Nomor baris di pesan galat CSV bisa meleset bila ada baris kosong (hanya tampilan).

---

## 4. Yang perlu Bapak putuskan

> **✅ DIJAWAB CEO 22 Des 2026:** 4a setuju → **#119** · 4b opsi A → **#120** · 4c opsi C → **#121** · 4d tetap #104 → **#122** · 4e wajib bersih → **#123**.
> Instruksi perbaikan tahap 2: [`INSTRUKSI-PERBAIKAN-PR7.md`](INSTRUKSI-PERBAIKAN-PR7.md) §8.

| No | Pertanyaan | Rekomendasi auditor |
|---|---|---|
| **4a (W-3)** | Sahkan pengecualian aturan main: kolom baru di 5 tabel lama, 2 trigger "hanya menolak", indeks unik pelanggan parsial, dan 14 test lama yang diubah (daftar diperluas, tidak dilonggarkan) | ✅ **Setuju (opsi A).** Bukti kesetaraan data lama lengkap (checksum 50 tabel lama identik setelah migrasi, test emas kas tidak berubah) |
| **4b (W-4)** | Retensi data pribadi peserta di kotak Pengecualian | ✅ **Opsi A: dikaburkan 90 hari** setelah ditutup, **ditambah** pembersihan terjadwal harian untuk salinan jawaban idempotensi (7 hari) agar tidak bergantung lalu lintas. Dikerjakan sebelum go-live, bukan sebelum merge |
| **4c (W-5)** | Lonceng settlement tidak bisa dibersihkan setelah Finance menangani | ✅ **Opsi C: catatan tinjauan** atas nama manusia (alasan, pelaku, waktu; tabel baru). Ini juga menghilangkan dorongan mengimpor laporan lama (P7R-1). Wajib sebelum go-live |
| **4d** | **Tanggal go-live.** Dokumen repo website menulis go-live **1 Feb 2027** dan saldo awal akun Midtrans ≤ 31 Des 2026. Keputusan #104: go-live **setelah tutup buku Januari** (paling cepat ±20 Feb) dan saldo awal ≥ 1 Jan 2027 | ✅ **Tetap #104.** Go-live 1 Feb berarti pembayaran web masuk saat bulan pertama buku akrual belum ditutup, risiko yang sengaja dihindari #104. Bila Bapak memilih 1 Feb, itu keputusan baru yang perlu dicatat |
| **4e** | **Kotak Pengecualian saat tutup buku:** #107(3) berbunyi "wajib bersih", tetapi #116 (WI-9) berbunyi "peringatan". Developer memakai peringatan | ✅ **WAJIB** (blokir tutup buku) untuk pengecualian bertanggal ≤ akhir bulan. Finance tetap bisa menutup dengan "Tandai selesai" beralasan. Tambahkan **peringatan** untuk pembayaran web SELISIH atau belum dicocokkan > 2 hari |

---

## 5. Hasil replika CI audit (head `7b0ed45`)

Urutan sama dengan `ci.yml`, Postgres 16 lokal, database kosong.

| Langkah | Hasil |
|---|---|
| npm ci, migrate, lint, typecheck | lulus |
| `test:coverage` (unit + integrasi) | 193 file / **2.396** test lulus; cakupan akrual stmt 99,93 / cabang 99,49 / fungsi 100 / baris 100 |
| build | lulus |
| E2E | **157** lulus |
| `test:prod-config` | 124 file / 1.711 lulus, 2 skip |
| `test:prod-config:prestart` | 125 file / 1.714 lulus |
| E2E prod-config | **136** lulus |

Semua langkah lulus di head `7b0ed45`. Pesan `Unique constraint failed` di log = skenario uji balapan idempotensi yang memang diharapkan, bukan kegagalan. Hasil ini **tidak** menggantikan replika ulang pada head yang akan di-merge setelah tahap 2 (§6).

---

## 6. Gerbang sebelum merge dan go-live

**Sebelum merge:**

1. Jawaban CEO atas §4.
2. Perbaikan P7R-1 dan P7R-2 (wajib), P7R-3 dan P7R-5 (disarankan), serta butir yang lahir dari jawaban 4a dan 4e.
3. Audit ulang singkat atas selisih perbaikan, dengan replika CI pada head yang akan di-merge.
4. Review manusia: Elva Aditya (alur & angka), Alfina Nur Atika (deploy & pencocokan) (#98b).
5. CI GitHub hijau setelah billing pulih (#86 tidak berlaku untuk PR #7).
6. Tidak di dalam pembekuan 23 Des – 5 Jan, dan setelah PR #6 stabil di produksi.

**Sebelum go-live integrasi (bukan syarat merge):**

1. Tanggal sesuai jawaban 4d.
2. Bukti webhook server Midtrans di staging, disaksikan Alfina (#105). Penanggung jawab: CEO (#106).
3. UAT impor berkas settlement Midtrans **asli** oleh Alfina (P7R-4).
4. W-4 dan W-5 sudah dikerjakan.
5. Pengaturan perusahaan produksi `isPkp = false` (#110) dan akun penampung Midtrans baru dengan saldo awal ≥ 1 Jan 2027.
6. Pencocokan harian berjalan, dengan Alfina sebagai pelaksana dan Elva sebagai cadangan (#113, #117).

---

## Lampiran: replika CI PR #10 (P6-7/P6-8, U-5) — head `8765cea`

| Langkah | Hasil |
|---|---|
| lint, typecheck, build | lulus |
| `test:coverage` | 158 file / 1.621 lulus; cakupan akrual 99,93 / 99,49 / 100 / 100 |
| E2E | 140 lulus |
| `test:prod-config` / prestart | 1.059 lulus + 2 skip / 1.062 lulus |
| E2E prod-config | 119 lulus |

Catatan: run pertama gagal karena **pengaturan replika auditor** (dua replika paralel: satu test fuzz akrual melewati batas 5 detik; port E2E tidak cocok dengan `APP_URL`). Diulang berurutan: semua lulus. Head PR #10 kini `d2b9e1b`; selisih dari `8765cea` hanya dokumen keputusan (#118–#123). Test `accrual-prepaid.test.ts` (fuzz 600 skenario) berjalan ±3 detik dari batas 5 detik dan bisa gagal di mesin CI yang lambat. Disarankan diberi `timeout` eksplisit (di luar PR #10).

---

# Audit tahap 2 (23 Des 2026): head `89d28fc` → `2dd5d23`

> **Objek:** 27 commit tahap 2 (R7-E1…E8, R7-D, R7-CI dari PR #11), selisih `7b0ed45..89d28fc` (77 file, +6.469 / −340), lalu `2dd5d23` = `89d28fc` + gabungan `main` (PR #10; tanpa kode baru PR #7). PR #11 sudah dibawa ke PR #7 dan ditutup; konflik dengan `main` sudah selesai.
> **Metode:** tata kelola oleh auditor; dua review kode adversarial paralel; semua temuan penting diverifikasi ulang di kode oleh auditor; CI GitHub.

## T2.1 Kesimpulan

**Belum boleh merge.** Semua paket E1–E8 dikerjakan, CI GitHub hijau, tidak ada *blocker*. Tetapi ada **5 temuan penting** di logika pencocokan settlement, catatan tinjauan, dan akun penampung. Tidak ada yang merusak angka buku selama integrasi belum go-live, tetapi kelimanya membuat **sinyal pengawasan uang masuk bisa salah** (refund terhapus, selisih baru tersembunyi, saldo Midtrans bercampur bank). Perbaikan diperkirakan ±1–2 hari.

## T2.2 Tata kelola: bersih

- `BUSINESS-DECISIONS.md` dan RENCANA §1–§2 tidak disentuh developer (#98a). Status W-3/W-4/W-5 merujuk #119/#120/#121.
- Buku kas tidak berubah; `deriveLines`/`loadGl` tidak disentuh.
- Migrasi baru (`…settlement_review`) hanya tabel/enum/trigger baru; **tidak ada** ALTER atau trigger pada tabel lama.
- Test balapan tutup buku (`271f8f2`) hanya ditambah pengakuan butir `settlement-review`; invarian intinya tidak dilonggarkan.
- Usulan baru: **W-7** (dua celah sisa pencocokan) dan **W-8** (timeout test + batas job CI 90 menit). Keduanya menunggu CEO.

## T2.3 CI GitHub

| Head | CI (`test`, `test-prod-config`) | Uji mutasi |
|---|---|---|
| `cda17f4` | ❌ (test balapan tutup buku) | ❌ (1 mutan tidak sah) |
| `89d28fc` (PR #11) | ✅ `test` 32 mnt, `test-prod-config` 54 mnt | ✅ |
| `2dd5d23` (head PR #7) | berjalan saat laporan ini ditulis | berjalan |

## T2.4 Temuan penting (wajib sebelum merge)

**T2-1 · Refund bisa terhapus karena dua laporan memakai kolom tanggal berbeda** (`settlement-csv.ts:43`, `settlement-match.ts:141-146`). Aturan lengket membandingkan tanggal baris sebagai teks, padahal tanggal itu bisa `settlement_time` di satu berkas dan `transaction_time` di berkas lain (zona waktu juga dibuang). Contoh: berkas A (settlement 11 Jan, kolom `settlement_time`) dan berkas B (refund bertanggal transaksi asli 10 Jan, kolom `transaction_time`) → refund dianggap lebih tua, pembayaran **COCOK**, apa pun urutan impornya. **Perbaikan:** simpan peran kolom tanggal per batch (sudah ada di `mapping`); baris hanya boleh menggantikan baris lengket bila peran tanggalnya sama, selain itu tetap SELISIH. Test kombinasi peran tanggal dan zona.

**T2-2 · Saat baris lengket "digantikan", baris bermasalah lain di berkas baru diabaikan** (`settlement-match.ts:142-145`, diverifikasi auditor). Fungsi langsung mengembalikan COCOK dan membuang keputusan atas berkas baru (`base`). Contoh: riwayat refund 15 Jan; berkas baru berisi settlement 20 Jan (sah) **dan** baris `pending` tanpa tanggal atau `NOMINAL_BERBEDA` bertanggal 14 Jan → COCOK, padahal tanpa riwayat refund berkas yang sama menghasilkan SELISIH. **Perbaikan:** bila baris lengket digantikan, kembalikan `base` bila `base` SELISIH. Test.

**T2-3 · Catatan tinjauan lama menyembunyikan selisih baru beralasan sama** (`integration-settlement.ts:232`, `settlement-review.ts:53-57`, diverifikasi auditor). SELISIH→SELISIH dengan kode alasan sama dianggap `UNCHANGED` sehingga `batchId`, rincian, dan nominal laporan tidak diperbarui, dan tinjauan lama tetap berlaku. Contoh: selisih nominal Rp2.500 sudah ditinjau "selisih biaya"; laporan berikutnya menunjukkan selisih **Rp5.000.000** (alasan sama) → lonceng, ringkasan harian, dan butir tutup buku tetap 0; halaman masih menampilkan rincian lama. **Perbaikan:** tulis ulang baris pencocokan (batch baru) bila baris dasar atau nominal berubah, atau masukkan nominal laporan ke kunci tinjauan. Test.

**T2-4 · Akun penampung "baru" masih boleh memakai akun bagan yang sama dengan rekening bank** (`integration-clearing-accounts.ts:101-119`, `cash-accounts.ts:89-102`, diverifikasi auditor). Pemeriksaan jejak hanya melihat baris akun kas itu sendiri; akun kas baru boleh dipetakan ke 1-1200 Bank yang juga dipakai BCA (tidak ada keunikan `coaAccountId`). Akibatnya saldo Midtrans "dalam penyelesaian" **bercampur dengan saldo bank** di buku besar dan neraca, padahal tujuan #108 justru memisahkannya. **Perbaikan:** tolak penetapan bila akun kas lain memakai akun bagan yang sama; panduan Admin: buat akun bagan aset lancar baru (mis. 1-11xx "Midtrans dalam penyelesaian"). Test.

**T2-5 · Refund dengan ID transaksi berbeda dinilai `TRANSAKSI_BERBEDA`, tidak lengket** (`settlement-match.ts:75`; W-7 butir (a), sub-kasus). `judgeRow` memeriksa ID transaksi **sebelum** status, sehingga kabar refund tidak lengket dan dapat terhapus oleh impor ulang laporan lama. **Perbaikan (kecil):** periksa status refund/chargeback sebelum ID transaksi. Test.

## T2.5 Temuan rendah (disarankan)

- **T2-6** Baris bermasalah yang lebih baru dari baris lengket membuat SELISIH permanen walau berkas sah berikutnya datang (gagal-aman; dapat ditutup catatan tinjauan). Selaraskan dengan aturan "berkas lebih baru mengoreksi" untuk alasan non-lengket.
- **T2-7** Butir WAJIB pengecualian integrasi: pengecualian dapat tercatat **di antara** pemeriksaan dan komit tutup buku (`recordIntegrationException` tidak mengambil `books_lock`). Bulan bisa tertutup dengan pengecualian OPEN; akibatnya hanya perlu buka ulang. Pertimbangkan `books_lock` bersama saat mencatat pengecualian bertanggal di bulan yang sedang ditutup. Tambahkan juga ke panduan: penolakan `BOOKS_CLOSED` membuat pengecualian OPEN yang memblokir tutup buku bulan berikutnya sampai ditandai selesai.
- **T2-8** Setelah ditetapkan, akun penampung masih menerima entri kas manual, pembayaran invoice manual, dan ubah saldo awal. Sarankan pagar: hanya pembayaran web/LMS masuk dan transfer keluar (pencairan) yang diizinkan.
- **T2-9** Alasan tinjauan: karakter "kosong" tertentu (U+3164, U+2800) lolos hitungan 5 karakter; CHECK database lebih longgar daripada layanan.
- **T2-10** Jawaban idempotensi bernilai JSON-null (bukan SQL NULL) akan 409 selamanya (`machine-route.ts:207`); teoretis.

## T2.6 Yang diverifikasi benar

E5 (sel status kosong/NBSP/BOM/ZWSP/"-" bukan bukti) · E1 dasar (hasil tidak bergantung urutan impor; baris lengket tanpa tanggal tak dapat digantikan; riwayat dibaca di dalam transaksi impor di bawah kunci) · E3 (butir WAJIB ditolak sebelum daftar pengakuan dibaca, tak bisa dilewati `acknowledge`; dihitung di dalam transaksi tutup buku di bawah `books_lock`; batas tanggal WIB) · E2 jejak (pembayaran, entri kas termasuk tagihan pemasok & prabayar, transfer dua arah, saldo awal ≠ 0, rekening koran, invoice DP, pemeriksaan pembayaran) · E6 (SQL hanya-baca, `ROLLBACK`) · E7 (kaburkan nama/email/telepon/instansi hanya pada baris RESOLVED/DISMISSED > 90 hari; OPEN tak disentuh; idempoten; batch 500 `SKIP LOCKED`; jawaban idempotensi hanya DONE > 7 hari; satu audit per run; tidak menyentuh buku) · E8 (append-only via trigger; pola `seq`; hanya FM/Admin; pengguna sistem ditolak di layanan dan DB; dibuka kembali otomatis saat alasan berubah; satu definisi hitungan untuk lonceng, ringkasan, kartu, dan butir tutup buku) · `machine-route.ts` (perubahan setelah autentikasi; tidak melemahkan).

## T2.7 Yang perlu CEO putuskan

> **✅ DIJAWAB CEO 23 Des 2026:** W-7 → **#134** (opsi A + R7-F5) · W-8 → **#135** (opsi A). Instruksi tahap 3 dikirim ke developer PR #7.

| No | Usulan | Rekomendasi auditor |
|---|---|---|
| W-7(a) | Alasan selisih non-lengket tetap "berkas terakhir menentukan" | **Opsi A** (biarkan) **dengan** perbaikan T2-5 sekarang; tinjau ulang opsi B setelah UAT berkas settlement asli |
| W-7(b) | `capture` dengan sel fraud kosong dianggap sah | **Opsi A** sampai UAT berkas asli (sisi web sudah menolak `capture` tanpa `accept`, #113) |
| W-8 | Timeout test fuzz 30 detik; batas job CI 90 menit | **Opsi A** (sudah diterapkan); memecah job CI = paket terpisah bila lama CI mengganggu |

---

# Audit tahap 3 (23 Des 2026): `2dd5d23` → `8be13c4`

> 17 commit (R7-F1…F8, R7-CI, B5). CI GitHub (CI push & pull_request) dan Uji mutasi hijau di `8be13c4`. Tata kelola bersih: `BUSINESS-DECISIONS.md` dan RENCANA §1–§2 tidak disentuh; R7-F7 hanya usulan (W-9), tanpa kode.

| Paket | Hasil |
|---|---|
| R7-F1 (T2-1) | ✅ Peran kolom tanggal disimpan per batch; penggantian baris lengket hanya bila tanggal STRICT lebih akhir **dan** peran sama yang dikenal. Peran tak dikenal, campuran, atau tanpa tanggal mengunci (gagal-aman). Sisa rendah: batch lama menyimpan tanggal dengan zona dibuang tanpa konversi WIB; format zona tak lazim (`UTC-05:00`, nama zona) dianggap WIB |
| R7-F2 (T2-2) | ✅ |
| R7-F3 (T2-3) | ✅ Termasuk perbaikan nama berkas bertanda kurung. **Sisa rendah–sedang (T3-2):** rincian REFUND/FRAUD sengaja tanpa ID transaksi, sehingga refund transaksi Y dengan status dan nominal sama dianggap keadaan sama dengan refund transaksi X yang sudah ditinjau, dan tinjauan lama tetap berlaku |
| R7-F4 (T2-4) | ⚠️ **Belum lengkap (T3-1, sedang–tinggi; diverifikasi auditor).** Arah maju benar (penetapan menolak akun bagan yang dipakai akun kas lain, dengan kunci baris). **Arah balik terbuka:** `createCashAccount` (`cash-accounts.ts:85-103`) tidak memeriksa apakah akun bagan yang dipilih sudah dipakai akun penampung; tidak ada keunikan `cash_accounts.coaAccountId`. Skenario: Midtrans ditetapkan pada 1-1210, lalu pengguna `finance:manage` membuat "Kas Kecil 2" pada 1-1210, sehingga saldo bercampur lagi |
| R7-F5 (T2-5) | ✅ |
| R7-F6 (T2-7) | ✅ Pengecualian dicatat dalam transaksi pendek dengan `books_lock` bersama; tanpa siklus kebuntuan. Sisa rendah: saat tutup buku berlangsung (≤ 90 detik), webhook yang gagal menahan koneksi pool |
| R7-F8 | ✅ T2-9 dan T2-10. Sisa rendah: spasi di tengah alasan masih dihitung terlihat |
| R7-CI | ✅ Hanya test (batas dinding 10 detik; regresi kuadratik pada 1 juta kutip tetap tertangkap) |
| B5 | ✅ Dokumen dan jawaban tertulis; koreksi dokumen yang bertentangan dengan kode |

**Wajib sebelum merge (R7-G1):** `createCashAccount` menolak akun bagan yang sudah dipakai **akun penampung** (atau akun kas mana pun), dengan kunci baris akun bagan yang sama seperti arah maju. Test. Perubahan ini menyentuh layanan `main`: bila hanya menolak akun bagan milik akun penampung (tabel integrasi), perilaku data lama tidak berubah.

**Disarankan (R7-G2):** rincian/kunci tinjauan untuk alasan lengket memuat ID transaksi (T3-2).

**Usulan yang menunggu CEO:** W-9 (pagar akun penampung), W-10 (baris bermasalah lebih baru menahan SELISIH), W-11 (batas waktu test performa; CEO menjawab "A" di sesi developer, belum bernomor), W-12 (produk `WEB-<id>` pesanan pertama program tanpa jadwal).

---

# Audit tahap 4 (24 Des 2026): R7-G, head `85105c1`

> Commit R7-G1 (`34b85c4`), R7-G2 (`dbe63ce`, `0a4b9af`), gabungan `main` (`d469c79`), R7-G3 (`57d56b7`, `6a44425`, `c529b3f`, `ebfe634`) dan dokumen. Tata kelola bersih.

| Paket | Hasil |
|---|---|
| R7-G1 (T3-1) | ✅ `createCashAccount` menolak akun bagan milik akun penampung, dengan kunci baris akun bagan (`FOR KEY SHARE`, bertabrakan dengan `FOR UPDATE` arah maju sehingga tepat satu sisi menang); urutan kunci sama di kedua arah; akun non-penampung tidak berubah; `coaAccountId` tidak dapat diubah sesudah dibuat |
| R7-G2 (T3-2) | ✅ Rincian alasan lengket memuat ID transaksi; penanda `— LENGKET:` tidak dapat dipalsukan. **Sisa:** (a) **T4-1, dokumentasi:** batas residual W-13 **lebih lebar** dari kalimat #154: baris fraud/refund transaksi lain yang bertanggal **lebih baru**, atau tanpa tanggal, juga tidak menjadi baris dasar karena pengurutan menurut peringkat lebih dulu, sehingga tinjauan tidak dibuka ulang. Berkas tanpa kolom ID juga tidak dapat membedakan transaksi. (b) Rendah: tanda kutip pada ID/teks fraud tidak di-escape, sehingga dua pasangan berbeda dapat menghasilkan rincian sama. Hanya terjadi dengan CSV buatan tangan |
| R7-G3 (#145) | ✅ Pagar mencakup entri manual, entri dari baris rekening koran, bayar tagihan pemasok, setor pajak, prabayar, Koreksi kategori (dibatalkan bila ditolak), pembayaran invoice manual, DP saat ajukan/terbit, alokasi; saldo awal & tanggalnya terkunci; transfer, pembalikan, dan jalur mesin tidak dibatasi. 54 mutan. **Celah lingkup (T4-2, sedang; diverifikasi auditor):** `refundPayment` (`payments.ts:518`) **tidak dipagari**, sehingga refund invoice **lokal** dapat dicatat keluar **dari akun penampung** dan saldo bercampur. Pengecualian ini disengaja developer (mutan `R7-G3-blocks-refund` memastikan refund tidak diblokir), tetapi #145 tidak menyebut refund sebagai yang dikecualikan |

**Perlu keputusan CEO (T4-2):** apakah refund keluar dari akun penampung (a) dibatasi hanya untuk invoice asal website (sejalan dengan #145 butir b; refund peserta web yang dipotong Midtrans tetap boleh), atau (b) dibiarkan bebas seperti sekarang.

**Perbaikan dokumen (T4-1):** kalimat W-13 di `USULAN-KEPUTUSAN.md`/kepala `settlement-match.ts` disesuaikan dengan perilaku sebenarnya (baris lebih baru atau tanpa tanggal, dan berkas tanpa kolom ID). Opsi B (#154) bila kelak diperintahkan mencakup kasus-kasus itu.

---

# Audit tahap 5 (24 Des 2026): R7-H, head `9b111f3`

| Paket | Hasil |
|---|---|
| R7-H1 (T4-2, #155) | ✅ `refundPayment` (`payments.ts`) memanggil `assertClearingPaymentAllowed` jalur `REFUND` **sesudah** `requireMoneyAccount` (kunci akun FOR SHARE) dan di bawah kunci invoice. Yang diperiksa adalah akun **yang membayar** refund. Refund invoice lokal dari akun penampung ditolak, dan pesannya menyebut akun asal pembayaran bila ada. Refund invoice web tetap boleh. Refund khusus PPh (uang 0) tidak mengeluarkan uang, jadi tidak dipagari. Transfer, pembalikan, dan jalur mesin tidak berubah. Fungsi keputusan dan alasan baku sama dengan #145(b). 10 mutan R7-H, ditambah test unit dan integrasi untuk kedua sisi |
| R7-H2 (T4-1) | ✅ Kepala `settlement-match.ts`, `USULAN-KEPUTUSAN.md` W-13, dan kontrak §15f memuat batas yang sebenarnya, dikunci test "BATAS YANG DIPERLUAS". **Koreksi atas kalimat auditor tahap 4:** refund transaksi lain yang bertanggal **lebih baru** justru **menjadi** baris dasar baru dan membuka ulang tinjauan. Yang tidak membuka ulang: (i) refund/fraud bertanggal sama atau lebih lama, (ii) baris tanpa tanggal, (iii) fraud bukan accept selama masih ada baris refund (juga bila lebih baru), dan (iv) berkas tanpa kolom ID, yang tidak dapat ditutup opsi B mana pun |
| W-13 (#154) | ✅ Butir checklist go-live W-13 dicabut. Opsi B tidak wajib sebelum go-live dan baru dikerjakan bila CEO memerintahkan |

**Catatan (tidak memblokir):** pagar berlaku di layanan; dialog refund tidak menyaring pilihan akun (penolakan tampil sebagai galat kolom). Escape tanda kutip pada rincian lengket tidak dikerjakan (risiko rendah, CSV buatan tangan).

**Kesimpulan:** tidak ada temuan wajib. **Pekerjaan kode PR #7 selesai**, dengan syarat CI GitHub hijau di `9b111f3`. Sisa sebelum merge: review dan UAT Elva/Alfina di staging (#140) serta jendela merge setelah deploy PR #6 stabil. PR #15 perlu diselaraskan ulang dengan head ini.

**Susulan tahap 5 (24 Des 2026), head `e986738`:** Uji mutasi di `9b111f3` gagal karena satu mutan tidak valid (`R7-G3-fence-all-accounts-payment`): teks find-nya hilang setelah R7-H1 menulis ulang baris itu. Commit `e986738` hanya mengubah `mutants.json`. Mutan sekarang menyuntik "penanda selalu ada" pada `assertClearingPaymentAllowed`, sehingga tetap menguji pagar yang berlaku di semua akun. Teks find ditemukan tepat sekali (diverifikasi auditor). CI dan Uji mutasi GitHub **hijau** di `e986738`; tidak ada konflik dengan `main`. **Pekerjaan kode PR #7 selesai.**
