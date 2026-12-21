# Usulan Keputusan (dari sesi developer)

> **Aturan (#98a):** sesi developer **tidak** mencatat keputusan di `BUSINESS-DECISIONS.md` atau `RENCANA-AKRUAL.md` §1. Usulan ditulis di sini,
> lalu developer berhenti dan menunggu jawaban CEO. Jawaban dicatat oleh CEO atau sesi audit. Kolom *Status* diperbarui setelah dijawab; teks usulan
> tidak diubah (koreksi dicoret dan diberi rujukan).

| No | Tanggal | Topik | Status |
|---|---|---|---|
| U-1 | 21 Des 2026 | #17 zona waktu bertentangan dengan B-17 | Menunggu CEO |
| U-2 | 21 Des 2026 | Urutan kode akun pada hash foto (C-18) — pengesahan perubahan `period-hash.ts` | Menunggu CEO |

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

**Jawaban CEO:** _(diisi CEO / sesi audit)_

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

**Jawaban CEO:** _(diisi CEO / sesi audit)_
