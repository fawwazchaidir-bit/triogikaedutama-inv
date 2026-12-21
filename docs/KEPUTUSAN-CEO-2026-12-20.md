# Lembar Keputusan CEO — Buku Akrual (20 Desember 2026)

> **Untuk:** Fawwaz Chaidir, S.Psi. (CEO)
> **Dasar:** [`AUDIT-PR6-AKRUAL-2026-12-20.md`](AUDIT-PR6-AKRUAL-2026-12-20.md) §3 dan §6.
> **Cara menjawab:** balas per nomor, misalnya *"1a setuju, 1b tunda, 2 setuju, 3: belum di produksi …"*. Jawaban Bapak dicatat di `BUSINESS-DECISIONS.md` sebagai **"dikonfirmasi langsung oleh CEO"**.
> **STATUS: DIJAWAB CEO 21 Des 2026** — dicatat sebagai #88–#95 (dikonfirmasi), #96–#98, RENCANA §1d (K-19 … K-21). Ringkasan jawaban di bagian akhir.
>
> **Batas waktu:** bagian 1–3 sebaiknya diputuskan **≤ 21 Des 2026**, sebelum pembekuan perubahan 23 Des.

---

## Bagian 1 — Konfirmasi 8 keputusan yang dicatat developer atas nama Bapak (#88–#95)

Kedelapan keputusan ini ditulis oleh sesi developer dengan label "Keputusan CEO", tanpa jejak konfirmasi dari Bapak. Fiturnya **sudah dibuat** sesuai isi keputusan, sehingga bila salah satunya ditolak, developer harus mengubah kode.

| No | Keputusan | Artinya secara bisnis | Rekomendasi auditor | Jawaban Bapak |
|---|---|---|---|---|
| **1a** | **#88** Pemeriksaan I-4, I-5, I-7 menjadi **peringatan** (bukan syarat wajib) saat tutup buku | Tutup buku tidak macet karena selisih kecil di uang muka pelanggan / pendapatan per baris / jembatan laba; FM tetap wajib mengakui dan memberi catatan | ✅ **Setuju** (sesuai rekomendasi audit) | ☐ setuju ☐ tolak |
| **1b** | **#89** PPN atas pembayaran 2026 yang tidak dihitung buku kas dianggap **selesai di saldo awal**; bila invoicenya dibatalkan, masuk akun **pengurang pendapatan** | Mengubah perlakuan **PPN** di laporan resmi. Buku kas dan buku akrual akan berbeda perlakuan untuk kasus ini | ⏸ **Tunda** sampai akuntan **dan** konsultan pajak setuju secara tertulis | ☐ setuju ☐ tolak ☐ tunda |
| **1c** | **#90** Pengecualian aturan: **14 file test lama** boleh disesuaikan | Developer boleh mengubah test lama agar sesuai aturan buku akrual; risikonya test lama tidak lagi menjadi pembanding yang murni | ✅ **Setuju dengan syarat** daftar pengecualian dilengkapi (`role-matrix.test.ts` belum tercantum) | ☐ setuju ☐ tolak |
| **1d** | **#91** Selisih PPN **≤ Rp1** antara buku kas dan buku akrual setelah nota kredit **diterima** sebagai pembulatan | Rekap PPN dua buku bisa selisih Rp1 per invoice | ⏸ **Tunda** sampai konsultan pajak setuju; plus syarat: selisih **> Rp1** wajib menjadi peringatan, bukan info | ☐ setuju ☐ tolak ☐ tunda |
| **1e** | **#92** Halaman **Jurnal** dibuka dengan **buku akrual** sebagai bawaan (≥ 1 Jan 2027) | Konsisten dengan keputusan laporan resmi = akrual (K-2); buku kas tetap bisa dipilih | ✅ **Setuju** (sesuai rekomendasi audit) | ☐ setuju ☐ tolak |
| **1f** | **#93** Penyeragaman kode galat + **ID permintaan wajib** saat membuat nota kredit | Mencegah nota kredit ganda akibat klik dua kali; sistem lain yang membuat nota kredit lewat API wajib menyesuaikan (saat ini tidak ada) | ✅ **Setuju dengan syarat** perubahan aturan tabel lama ikut dicatat | ☐ setuju ☐ tolak |
| **1g** | **#94** Dashboard menampilkan **Pendapatan Diakui (Akrual)** dan **Pendapatan Diterima di Muka** | Bapak & FM melihat pendapatan resmi langsung di dashboard, di samping angka lama | ✅ **Setuju** | ☐ setuju ☐ tolak |
| **1h** | **#95** Lonceng **"program berakhir"** menyasar program yang berakhir di **bulan terlama yang belum ditutup**, hanya baris **≥ Rp500.000** | Rencana awal: "program yang berakhir **bulan ini**". Versi ini mengingatkan program dari bulan yang belum ditutup bukunya, dan mengabaikan nilai kecil | ✅ **Setuju bila** Bapak menerima perubahan dari rencana awal | ☐ setuju ☐ kembali ke rencana awal |

---

## Bagian 2 — Pengesahan pajak & akuntansi (siapa dan kapan)

| No | Yang perlu diputuskan | Rekomendasi | Jawaban Bapak |
|---|---|---|---|
| **2a** | **Siapa akuntan** yang mengesahkan angka P0-1 (#83) dan #89 | Akuntan eksternal yang juga akan mencocokkan laporan Januari | Nama: ______________ |
| **2b** | **Siapa konsultan pajak** yang meninjau #89, #91, dan kebijakan PPN inklusif (#85) | Konsultan pajak lembaga | Nama: ______________ |
| **2c** | **Tenggat pengesahan** | ≤ 15 Jan 2027 (sebelum tutup buku Januari) | Tanggal: ______________ |

---

## Bagian 3 — Rilis

| No | Yang perlu diputuskan / dijawab | Rekomendasi | Jawaban Bapak |
|---|---|---|---|
| **3a** | **Apakah PR #5 (buku akrual + P0) sudah terpasang di produksi?** | — (fakta, tanyakan Administrator) | ☐ sudah, tanggal ____ ☐ belum |
| **3b** | Bila belum: deploy PR #5 **≤ 22 Des** atau **geser ke 6 Jan**? | Deploy ≤ 22 Des **hanya bila** tiga gerbang ini sudah tercatat: (1) cek PPN inklusif produksi, (2) UAT ditandatangani FM + Administrator, (3) pengesahan akuntan P0-1. Bila tidak sempat → **6 Jan**. Laporan Januari tetap bisa disusun mundur | ☐ ≤ 22 Des ☐ 6 Jan |
| **3c** | **Kapan PR #6** (P1, P2, WP-11, WP-12) di-merge dan di-deploy? | **6–20 Jan 2027** dengan staging & UAT sendiri; **wajib live sebelum pembekuan foto akrual Januari** | ☐ setuju ☐ tanggal lain: ____ |
| **3d** | Hasil **cek PPN inklusif di produksi** (#84, tenggat 16 Des sudah lewat) | Administrator jalankan `npm run db:audit-ppn-inklusif` hari ini; FM mencatat hasil | ☐ cabang A (tidak ada) ☐ cabang B (ada ___ invoice) ☐ belum dijalankan |

---

## Bagian 4 — Aturan kerja ke depan

| No | Usulan aturan | Alasan | Jawaban Bapak |
|---|---|---|---|
| **4a** | **Hanya CEO atau sesi audit** yang boleh mencatat keputusan di `BUSINESS-DECISIONS.md`. Sesi developer menulis **"usulan keputusan"** di dokumen terpisah lalu **berhenti menunggu jawaban** | Sudah dua kali (15 Des dan 15–19 Des) keputusan tercatat atas nama Bapak tanpa jejak konfirmasi | ☐ setuju ☐ tolak |
| **4b** | **Wajib satu reviewer manusia** sebelum merge: **Finance Manager** untuk alur & angka, **Administrator** untuk deploy | PR #5 dan #6 di-merge/diajukan tanpa satu pun review manusia | ☐ setuju ☐ tolak · Nama FM: ______ · Nama Admin: ______ |
| **4c** | Developer **tidak menambah fitur baru** ke PR yang sedang diaudit (WP-12 ditambahkan ke PR #6 pada 20 Des, setelah audit dimulai) | Supaya yang diaudit sama dengan yang di-merge | ☐ setuju ☐ tolak |

---

## Bagian 5 — Tindakan Bapak (bukan keputusan)

| No | Tindakan | Kenapa |
|---|---|---|
| **5a** | Perbaiki **billing GitHub Actions** (github.com → Settings → Billing and plans) | CI otomatis gagal di semua run sejak 15 Des. Tanpa CI, setiap perubahan hanya diuji manual |
| **5b** | Minta Administrator menjalankan **cek PPN inklusif produksi** hari ini (3d) | Tenggat 16 Des sudah lewat; hasilnya menentukan kebijakan PPN 2027 |

---

**Setelah Bapak menjawab:** auditor mencatat jawaban di `BUSINESS-DECISIONS.md` (dengan keterangan "dikonfirmasi langsung oleh CEO, tanggal …"), memperbarui laporan audit PR #6 §6, dan menyiapkan instruksi perbaikan untuk developer yang mengikuti keputusan itu.

---

## Jawaban CEO (21 Desember 2026)

| No | Jawaban | Dicatat sebagai |
|---|---|---|
| 1a, 1c, 1e, 1f, 1g, 1h | setuju | #88, #90, #92, #93, #94, #95 dikonfirmasi |
| 1b, 1d | setuju — sudah dikonfirmasi pemilik dan konsultan pajak | #89, #91 dikonfirmasi |
| 2a | akuntan: Alfina Nur Atika | #96 |
| 2b | konsultan pajak: Nur Sahbir Khan | #96 |
| 2c | tenggat 15 Jan 2027 | #96 |
| 3a | PR #5 belum di produksi | #97 |
| 3b | deploy PR #5: 6 Jan 2027 | #97 |
| 3c | PR #6: 6–20 Jan 2027 | #97 |
| 3d | cek PPN produksi: belum dijalankan | #97 (wajib sebelum 6 Jan) |
| 4a, 4c | setuju | #98 |
| 4b | setuju — FM: Elva Aditya, Admin: Alfina Nur Atika | #98 |
