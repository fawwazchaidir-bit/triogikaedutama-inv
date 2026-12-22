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
