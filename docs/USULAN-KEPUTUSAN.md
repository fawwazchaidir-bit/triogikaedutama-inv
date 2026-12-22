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
| U-5 | 21 Des 2026 | P6-8: kolom nota kredit laporan Piutang/Jatuh Tempo pada paket PR #5 (`7a7d490`) — kolom CSV bergeser dua kali bila PR #5 di-deploy terpisah | ~~Menunggu CEO~~ **Disetujui CEO 22 Des 2026: opsi A** — belum dicatat di BUSINESS-DECISIONS (wewenang CEO/sesi audit, #98a) |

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

