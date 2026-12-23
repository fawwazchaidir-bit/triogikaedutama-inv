# Catatan Rilis — Saklar PKP sebagai satu-satunya sumber status PKP (#137)

> **Dasar:** keputusan **#137** (saklar = satu-satunya sumber), **#149** (jawaban usulan P-1: PKP-4 opsi A), **#150** (jawaban usulan P-2: PKP-5 **ditunda**, opsi C), #110 (lembaga non-PKP; pengaman integrasi), #129 (saklar manual bertanggal berlaku; indikator omzet hanya informasi), #138 (acuan pengaman = tanggal bayar), #119 (perubahan tabel/test lama wajib usulan). Instruksi: `docs/INSTRUKSI-137-SUMBER-TUNGGAL-PKP.md`.
> **Branch:** `claude/pkp-single-source`, ditumpuk di atas `claude/lms-sales-receiver` (PR #15); PR draft diarahkan ke branch PR #15.
> **Pembekuan 23 Des 2026 – 5 Jan 2027:** tidak ada merge atau deploy.

## 1. Paket

| Paket | Commit | Isi |
|---|---|---|
| PKP-1 | `f445b82` | Migrasi data aditif `20261227000000_pkp_baseline`: fungsi SQL `pkp_seed_baseline()` mengisi satu baris garis dasar bila riwayat saklar kosong (`isPkp` = profil lama, berlaku sejak saldo awal akun kas/bank paling awal atau 2026-01-01, pelaku Administrator pertama manusia). Idempoten, aman dipanggil bersamaan (kunci tabel). `npm run db:seed` memanggilnya lagi sesudah Administrator pertama dibuat. Entri pertama "Bukan PKP" boleh; "status tidak berubah" hanya ditolak sesudah ada riwayat (T15-11) |
| PKP-2 | `a79cc8e` | `pkpStatusAt(db, date)` di `pkp-status.ts` = satu-satunya pembaca: perubahan terakhir dengan tanggal berlaku ≤ tanggal (seq terbesar bila sama), dibaca di bawah `LOCK pkp_status_changes IN SHARE MODE` di dalam transaksi pemanggil (T15-4). Sebelum garis dasar = bukan PKP. `isPkpForIntegration` = saklar saja (tanpa OR profil), acuan tanggal bayar (#138) |
| PKP-3 | `7488f28` | `getTaxProfile.isPkp` dari saklar hari ini (rezim/tarif tetap dari `company_settings`); rekap PPN keluaran: status PKP **per bulan** menurut saklar pada tanggal akhir bulan; halaman Pajak: kartu Status PKP dari saklar, kartu profil lama dan spanduk ketidaksesuaian (LMS-R6) dihapus |
| PKP-4 | `b93e5da` | Profil pajak menolak `isPkp` (422 `PKP_VIA_SWITCH_ONLY`) dan tidak lagi menulis `company_settings.isPkp` (kolom tidak dihapus, tanpa ALTER); centang PKP di dialog dihapus. Test lama diubah sesuai #149 |
| PKP-5 | — | **Ditunda (#150).** Rancangan di §4 |
| PKP-6 | — | **Ditunda (bersyarat P13-1).** Rancangan di §5 |

## 2. Perubahan yang terasa oleh pengguna

- **Administrator:** status PKP hanya diubah lewat **Pajak → Penjualan & PKP → Saklar status PKP** (bertanggal berlaku, beralasan, append-only). Dialog **Ubah profil pajak** kini hanya berisi rezim dan tarif PPh badan. Setelah pemasangan, periksa baris **garis dasar** yang dicatat otomatis.
- **Finance Manager:** rekap PPN keluaran menyebut status PKP per bulan menurut saklar. Petunjuk pengecualian `TAX_PROFILE_MISMATCH` merujuk ke saklar.
- **Integrasi web/LMS:** pengaman PKP membaca saklar saja. Profil lama tidak lagi di-OR-kan begitu garis dasar ada. Bentuk kabel dan kode alasan tidak berubah.
- Panduan Administrator Bab Pajak (bagian baru *Saklar status PKP*), Bab Pajak Finance/Staf, checklist go-live integrasi, dan lampiran sudah diperbarui (`docs/panduan/bab/19-admin-pajak.md`, `13-pajak.md`, `20-admin-integrasi.md`, `00-pendahuluan.md`, `90-lampiran.md`; `dist/` dibangun ulang). **Gambar `tax-profile-admin` masih memperlihatkan centang PKP lama**; diambil ulang saat pengambilan gambar berikutnya (butuh aplikasi berjalan dengan data seed).

## 3. Aturan main dan yang tidak berubah

- Tabel lama tidak diubah (tanpa ALTER/DROP). Migrasi baru hanya mengisi tabel `pkp_status_changes` (#129) dan menambah satu fungsi SQL.
- Buku kas, `deriveLines`/`loadGl`, invoice/pembayaran/jurnal yang ada, dan hash foto periode tidak disentuh.
- Saklar tidak pernah berubah otomatis (#129).
- **Garis dasar tersirat:** bila riwayat saklar benar-benar kosong (misalnya instalasi tanpa Administrator, sehingga garis dasar belum bisa dibuat), `pkpStatusAt` memakai `company_settings.isPkp`, yaitu nilai yang sama dengan yang akan ditulis `pkp_seed_baseline`. Begitu ada satu baris, profil lama tidak dibaca lagi. Untuk diaudit.
- Test lama yang berubah: hanya yang disetujui #149 (P-1), ditambah langkah e2e centang PKP yang tidak ada lagi. Rinciannya di `USULAN-KEPUTUSAN.md` P-1.

## 4. Rancangan PKP-5 — pagar PPN keluaran invoice manual (DITUNDA, #150)

Menunggu pendapat konsultan pajak (Nur Sahbir Khan), bersama PKP-6/P13-1. Kode yang sempat ditulis dan diukur **tidak di-commit**. Rancangan untuk dikerjakan sesudah ada keputusan:

1. **Titik pemeriksaan:** `submitInvoice` dan `issueInvoiceTx` (`invoices.ts`), tepat sesudah `assertNoInclusiveTax`; tidak saat draft. Invoice terbit tidak disentuh.
2. **Aturan:** baris dengan konfigurasi pajak bertarif > 0 → bila `pkpStatusAt(tx, tanggal invoice) = false` (dengan kunci baca di transaksi penerbitan), tolak 422 `VAT_NOT_ALLOWED_NON_PKP`, pesan "Lembaga bukan PKP pada {tanggal}: baris tidak boleh memungut PPN (#110/#137)", galat per kolom `lines.{i}.taxConfigId`. Pada invoice yang sudah diajukan (baris beku), galat tanpa kolom dengan arahan "kembalikan ke staf". PKP tanpa PPN tidak diblokir.
3. **Tanpa trigger baru** pada tabel `invoices`; bila kelak diperlukan, ajukan usulan (#119).
4. **Test lama:** fixture menyatakan PKP secara eksplisit (usulan P-2 opsi A: `seedFixtures({ pkp: true })` dan garis dasar PKP di `seed-dev.ts`). Ukuran dampak 23 Des: 75 test di 25 berkas, ditambah ±15 spesifikasi e2e.
5. **Sebelum deploy (bila diaktifkan):** Administrator menjalankan skrip hanya-baca `scripts/sql/pra-deploy-pkp5-ppn-non-pkp.sql` (riwayat saklar, konfigurasi pajak bertarif, invoice ber-PPN per status, rincian draft/diajukan yang akan tertahan). Analisis dampak ke alur Finance ada di `USULAN-KEPUTUSAN.md` P-2: bila Finance kini menerbitkan invoice manual ber-PPN sementara lembaga non-PKP, alur itu akan ditolak begitu PKP-5 diaktifkan.

## 5. Rancangan PKP-6 — PPN masukan tagihan pemasok (BERSYARAT P13-1)

Jangan dikerjakan sebelum ada keputusan bernomor atas P13-1 (pengesahan akuntan Alfina Nur Atika dan konsultan pajak Nur Sahbir Khan). Saat ini PPN masukan tagihan pemasok selalu dicatat ke aset **1-1410** tanpa memeriksa status PKP. Dua pilihan yang perlu diputuskan:

- **(a) Tolak:** bila `pkpStatusAt(tanggal tagihan) = false`, kolom PPN masukan pada tagihan pemasok ditolak 422 (pengguna memasukkan nilai bruto sebagai beban).
- **(b) Kapitalisasi ke beban:** bila non-PKP, PPN masukan otomatis menjadi bagian beban/aset baris (bukan 1-1410), dengan catatan di jurnal.

Untuk kedua pilihan berlaku: tagihan yang sudah dicatat tidak diubah; pemeriksaan memakai `pkpStatusAt` dengan kunci baca; test hitung tangan dan mutan seperti PKP-2 sampai PKP-4.

## 6. Sebelum go-live (sesudah pembekuan)

1. Jalankan `npx prisma migrate deploy`. Garis dasar dibuat otomatis bila riwayat saklar kosong dan sudah ada Administrator. Periksa di Pajak → Penjualan & PKP: lembaga non-PKP (#110) harus **Bukan PKP**.
2. Bila garis dasar keliru, Administrator mencatat koreksi lewat saklar (tanggal berlaku yang benar). Riwayat tidak dapat dihapus.
3. Klien yang memanggil `PUT /api/finance/taxes/profile` dengan `isPkp` akan menerima 422; layar FMS sudah tidak mengirimnya.

## 7. Bukti uji

- Test baru: `tests/integration/pkp-baseline.test.ts` (PKP-1, termasuk SQL langsung dan pemanggilan bersamaan) dan `tests/integration/pkp-single-source.test.ts` (PKP-2 sampai PKP-4: hitung tangan per tanggal, kunci baca, garis dasar tersirat, rekap PPN per bulan, penolakan `isPkp`, SQL langsung pada `company_settings`).
- Mutan: `PKP-2-*` (4), `PKP-3-*` (2), `PKP-4-*` (2); mutan LMS `LMS-F7-switch` dan `LMS-R4-lock` diarahkan ke kode PKP-2. Semua mati karena assertion.
- Suite lengkap, CI GitHub (CI dan Uji mutasi): lihat deskripsi PR.
