# Instruksi Kerja — Keputusan #137: Saklar PKP sebagai satu-satunya sumber status PKP

> **Dasar:** keputusan **#137** (saklar = satu-satunya sumber), #110 (non-PKP; pengaman integrasi), #129 (saklar manual bertanggal berlaku, indikator omzet hanya informasi), #138 (acuan pengaman = tanggal bayar), #119 (pengecualian tabel/test lama wajib usulan bernomor), #98a, #140. Temuan terkait: audit PR #15 (T15-4, T15-11) dan audit PR #13 (P13-1).
> **Branch:** `claude/pkp-single-source`, ditumpuk di atas `claude/lms-sales-receiver` (PR #15), karena saklar (`pkp_status_changes`, `pkp-status.ts`) baru ada di sana. PR draft diarahkan ke branch PR #15, bukan `main`. Bila PR #15 sudah masuk `main`, arahkan ke `main`.
> **Pembekuan:** 23 Des 2026 – 5 Jan 2027 hanya melarang merge/deploy produksi; kerja di branch boleh.
> **Estimasi:** ±2–3 hari.

---

## 1. Masalah yang diselesaikan

Status PKP saat ini ada di **dua tempat**:

| Sumber | Dipakai oleh | Riwayat & tanggal berlaku |
|---|---|---|
| `company_settings.isPkp` (profil pajak lama, centang di **Pajak → Profil**) | Rekap PPN keluaran (`finance-tax.ts`), tampilan profil, pengaman integrasi (OR) | Tidak ada; perubahan langsung berlaku |
| Saklar `pkp_status_changes` (#129, PR #15) | Pengaman integrasi web/LMS (OR), spanduk ketidaksesuaian | Ada (append-only, tanggal berlaku, alasan, audit) |

Akibatnya, bila Administrator menyalakan saklar tetapi lupa mengubah profil, **invoice manual B2B dan rekap PPN tetap mengikuti profil lama**. Selain itu, **tidak ada pagar** yang mencegah baris invoice manual berpajak PPN saat lembaga non-PKP, dan PPN masukan tagihan pemasok selalu dicatat ke aset 1-1410 tanpa memeriksa status PKP (P13-1).

## 2. Hasil yang diinginkan

**Satu fungsi** `pkpStatusAt(db, date)` di `pkp-status.ts` menjadi satu-satunya cara membaca status PKP pada tanggal tertentu. Fungsi ini membaca saklar dengan kunci baca (T15-4). Semua pembaca status PKP memakai fungsi ini. `company_settings.isPkp` tidak lagi dibaca untuk keputusan apa pun dan tidak lagi dapat diubah dari layar.

---

## 3. Paket kerja

Satu commit per paket, awalan `PKP-<n>:`. Masing-masing dengan test hitung-tangan, test adversarial/SQL langsung, dan mutan untuk aturan yang menyentuh pajak.

### PKP-1 · Garis dasar saklar dari profil lama
- Migrasi **data** (tabel baru saja, aditif): bila `pkp_status_changes` kosong, sisipkan satu baris garis dasar `isPkp = company_settings.isPkp`, `effectiveDate` = tanggal saldo awal perusahaan (atau 2026-01-01 bila tidak ada), alasan "Garis dasar dari profil pajak lama (#137)", pelaku = pengguna sistem atau Administrator pertama. Idempoten.
- Perbaiki T15-11: entri pertama "Bukan PKP" **boleh** (garis dasar), dan aturan "status tidak berubah" hanya berlaku sesudah ada riwayat.
- Test: database kosong, profil PKP, dan profil non-PKP menghasilkan garis dasar yang benar. Menjalankan dua kali tidak menggandakan.

### PKP-2 · Satu fungsi baca, dengan kunci
- `pkpStatusAt(db, date): boolean`: perubahan terakhir dengan `effectiveDate ≤ date`, `seq` tertinggi bila sama. Membaca dengan `LOCK pkp_status_changes IN SHARE MODE` (atau `FOR SHARE`) di dalam transaksi pemanggil.
- `isPkpForIntegration` = `pkpStatusAt` saja (tanpa OR profil), karena garis dasar PKP-1 menjamin selalu ada baris. Acuan tanggal = **tanggal bayar** (#138).
- Test balapan: perubahan saklar yang ter-commit di tengah transaksi pesanan tidak menghasilkan invoice tanpa PPN pada atau sesudah tanggal berlaku.

### PKP-3 · Semua pembaca beralih ke saklar
- `getTaxProfile` (`finance-tax.ts`): `isPkp` diturunkan dari `pkpStatusAt(today)`. Regime dan tarif PPh badan tetap dari `company_settings`.
- Rekap PPN keluaran: status PKP **per bulan** dari saklar pada tanggal akhir bulan itu, bukan status hari ini.
- Halaman Pajak: kartu "Status PKP" hanya dari saklar; spanduk ketidaksesuaian dihapus karena sumbernya sudah satu.
- `git grep -n "isPkp"` di `src/` hanya menemukan saklar, DTO, dan tampilan. Tidak boleh ada pembacaan `companySettings.isPkp` untuk keputusan.

### PKP-4 · Profil pajak tidak lagi mengubah status PKP
- Formulir **Pajak → Profil** (`tax-forms.tsx`, `updateTaxProfile`): centang PKP dihapus dan diganti teks "Status PKP diatur lewat saklar PKP (riwayat di bawah)". Regime dan tarif tetap dapat diubah.
- Layanan menolak field `isPkp` pada pembaruan profil (422 dengan pesan yang mengarahkan ke saklar). Kolom `company_settings.isPkp` **tidak dihapus** dan tidak diubah lagi (tanpa ALTER pada tabel lama).
- Test lama tentang profil pajak yang berubah karena ini **wajib dicatat sebagai usulan** di `USULAN-KEPUTUSAN.md` (pola W-3/#119) sebelum diubah, beserta bukti bahwa assertion lain tidak dilonggarkan.

### PKP-5 · Pagar PPN keluaran pada invoice manual
- Saat **mengajukan/menerbitkan** invoice (bukan saat draft): bila ada baris dengan pajak PPN dan `pkpStatusAt(invoiceDate) = false`, tolak 422 dengan pesan "Lembaga bukan PKP pada {tanggal}: baris tidak boleh memungut PPN (#110/#137)". Bila PKP dan tidak ada PPN, cukup peringatan (bukan blokir), karena tidak semua jasa kena PPN.
- Invoice yang **sudah terbit** tidak disentuh.
- Bila pagar ini memerlukan trigger baru pada tabel lama `invoices`, jangan dibuat langsung: ajukan dulu sebagai usulan (#119). Pagar di layanan sudah cukup untuk paket ini.
- Test: non-PKP + PPN ditolak; PKP + PPN lolos; PKP berlaku di tengah bulan menggunakan tanggal invoice; invoice terbit lama tidak berubah.

### PKP-6 · (BERSYARAT) PPN masukan tagihan pemasok
- **Jangan dikerjakan** sebelum ada keputusan bernomor atas temuan P13-1 (pengesahan akuntan Alfina Nur Atika dan konsultan pajak Nur Sahbir Khan). Siapkan hanya rancangan di catatan rilis: saat `pkpStatusAt(billDate) = false`, kolom PPN masukan ditolak atau dijadikan bagian dari beban (bukan 1-1410).

---

## 4. Yang tidak boleh berubah

- Buku kas (`deriveLines`, `loadGl`, `statements.ts`, `payment-cash.ts`, `buildCashFlow`); test emas kas lulus tanpa memperbarui baseline.
- Invoice, pembayaran, dan jurnal yang sudah ada; hash foto periode tertutup.
- Saklar tidak pernah berubah otomatis berdasarkan omzet (#129).
- Tidak ada ALTER/DROP pada `company_settings` atau tabel lama lain.

## 5. Selesai bila

- Paket PKP-1 sampai PKP-5 selesai; PKP-6 hanya rancangan.
- Seluruh suite lulus: lint, typecheck, `test:coverage`, build, `test:e2e`, `test:prod-config`, `test:prod-config:prestart`, `test:e2e:prod-config`.
- CI GitHub (CI + Uji mutasi) hijau di head terakhir.
- Panduan Bab Pajak dan catatan rilis diperbarui (layar Profil berubah; cara mengubah status PKP hanya lewat saklar).
- PR draft dibuka; developer **berhenti** menunggu audit.

## 6. Template perintah

```
Kamu developer FMS. Kerjakan docs/INSTRUKSI-137-SUMBER-TUNGGAL-PKP.md (di branch audit claude/wonderful-archimedes-hj018u;
baca saja, jangan gabungkan) beserta docs/BUSINESS-DECISIONS.md #110, #129, #137, #138, #119.
Buat branch claude/pkp-single-source di atas origin/claude/lms-sales-receiver (PR #15); gabungkan branch itu secara berkala.
Kerjakan PKP-1…PKP-5 (PKP-6 hanya rancangan), satu commit per paket, awalan "PKP-<n>:", dengan test + mutan.
JANGAN menulis ke BUSINESS-DECISIONS.md atau RENCANA §1–§2; perubahan test/tabel lama → USULAN-KEPUTUSAN.md lalu tanya.
Jangan mengubah buku kas, jangan merge, jangan menyentuh produksi. Selesai: seluruh suite lulus, CI GitHub hijau,
PR draft ke branch PR #15, lalu BERHENTI menunggu audit.
```
