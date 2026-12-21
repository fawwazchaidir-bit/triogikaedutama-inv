# Memo Keputusan CEO #97 dan #98 — Jadwal Rilis & Aturan Kerja Pengembangan

| | |
|---|---|
| **Dari** | Fawwaz Chaidir, S.Psi. — CEO Trilogika Edutama |
| **Kepada** | Elva Aditya (Finance Manager) · Alfina Nur Atika (Administrator & akuntan pengesah) · Tim developer FMS |
| **Tembusan** | Nur Sahbir Khan (konsultan pajak) |
| **Tanggal** | 21 Desember 2026 |
| **Perihal** | Jadwal rilis buku akrual dan aturan kerja pengembangan FMS |
| **Sumber resmi** | `docs/BUSINESS-DECISIONS.md` #97 dan #98; `docs/RENCANA-AKRUAL.md` §1d (K-20, K-21) |

---

## Ringkasan

1. **Tidak ada perubahan sistem selama 23 Desember 2026 – 5 Januari 2027**, kecuali perbaikan darurat (hotfix).
2. **6 Januari 2027:** pembaruan buku akrual tahap pertama (PR #5) dipasang di sistem produksi, **setelah** tiga syarat terpenuhi.
3. **6–20 Januari 2027:** pembaruan tahap kedua (PR #6) diuji, direview, lalu dipasang, dan wajib selesai **sebelum tutup buku Januari** dibekukan.
4. **Tidak ada perubahan yang masuk ke sistem tanpa review manusia:** Elva Aditya untuk alur & angka, Alfina Nur Atika untuk pemasangan (deploy).
5. **Hanya CEO yang memutuskan.** Developer mengajukan usulan dan menunggu jawaban.

---

## Teks resmi keputusan

### #97 — Revisi jadwal rilis (menggantikan tanggal deploy #77)

> PR #5 **belum** terpasang di produksi (per 21 Des 2026). **Deploy PR #5: 6 Jan 2027**, setelah gerbangnya tercatat (cek PPN inklusif produksi #84, UAT ditandatangani FM + Administrator, pengesahan akuntan P0-1). **PR #6 (P1, P2, WP-11, WP-12): merge & deploy 6–20 Jan 2027** dengan staging & UAT sendiri, wajib live sebelum foto akrual Januari 2027 pertama dibekukan. Pembekuan perubahan 23 Des 2026 – 5 Jan 2027 tetap berlaku. Cek PPN inklusif produksi **belum dijalankan** per 21 Des — wajib sebelum deploy 6 Jan. Laporan Januari tetap dapat disusun mundur (buku akrual diturunkan dari data).

### #98 — Aturan kerja pengembangan

> (a) **Hanya CEO atau sesi audit** yang mencatat keputusan di dokumen ini; sesi developer menulis **"usulan keputusan"** di dokumen terpisah lalu berhenti menunggu jawaban. (b) **Wajib satu reviewer manusia** sebelum merge: **Elva Aditya** (Finance Manager) untuk alur & angka, **Alfina Nur Atika** (Administrator) untuk deploy. (c) Developer **tidak menambah fitur** ke PR yang sedang diaudit.

---

## Jadwal

| Tanggal | Kegiatan | Penanggung jawab |
|---|---|---|
| **≤ 5 Jan 2027** | Cek PPN inklusif di database produksi (`npm run db:audit-ppn-inklusif`) dan catat hasilnya | Alfina Nur Atika (jalankan) · Elva Aditya (baca & catat) |
| 23 Des 2026 – 5 Jan 2027 | **Masa pembekuan:** tidak ada merge, tidak ada deploy (kecuali hotfix) | Semua |
| 23 Des 2026 – 5 Jan 2027 | Developer boleh memperbaiki temuan audit **di branch**, tanpa merge | Tim developer |
| **6 Jan 2027** | Deploy PR #5, bila ketiga syaratnya sudah tercatat (lihat di bawah) | Alfina Nur Atika |
| **≤ 15 Jan 2027** | Pengesahan tertulis akuntan & konsultan pajak atas perlakuan akuntansi/PPN (keputusan #96) | Alfina Nur Atika · Nur Sahbir Khan |
| Setelah tutup buku Januari | Pencocokan laporan akrual Januari (UAT paralel, kriteria selisih 0) | Alfina Nur Atika |
| **6–20 Jan 2027** | PR #6: staging, UAT, review, merge, deploy | Tim developer · Elva Aditya · Alfina Nur Atika |
| Sebelum tutup buku Januari dibekukan | PR #6 harus sudah terpasang di produksi | Alfina Nur Atika |

**Tiga syarat deploy PR #5 (6 Jan):**

1. Cek PPN inklusif produksi sudah dijalankan dan hasilnya dicatat.
2. UAT ditandatangani **Elva Aditya** (Finance Manager) dan **Alfina Nur Atika** (Administrator).
3. Pengesahan akuntan atas angka P0-1 (Alfina Nur Atika).

Bila salah satu syarat belum terpenuhi pada 6 Jan, deploy **ditunda** sampai terpenuhi. Laporan Januari tetap bisa disusun mundur.

---

## Apa artinya bagi masing-masing

### Elva Aditya — Finance Manager

- **Reviewer wajib untuk alur & angka** sebelum setiap merge (#98b). Tanpa persetujuan Ibu, perubahan tidak boleh masuk sistem.
- Menandatangani **UAT** PR #5 (sebelum 6 Jan) dan PR #6 (6–20 Jan).
- Membaca dan mencatat hasil **cek PPN inklusif produksi** (≤ 5 Jan).
- Lembar kerja: `docs/GERBANG-RILIS-JANUARI-2027.md` (kolom paraf) dan `docs/UAT-AKRUAL-JANUARI-2027.md`.

### Alfina Nur Atika — Administrator & akuntan pengesah

- **Reviewer wajib untuk deploy** sebelum setiap merge (#98b).
- Menjalankan **cek PPN inklusif produksi** (≤ 5 Jan) dan **deploy** sesuai runbook `docs/DEPLOYMENT.md` §7.
- Menandatangani **UAT** bersama Finance Manager.
- Sebagai akuntan pengesah (#96):
  - mengesahkan angka P0-1 **sebelum deploy 6 Jan** (syarat #97);
  - pengesahan tertulis atas perlakuan akuntansi buku akrual **≤ 15 Jan**;
  - mencocokkan laporan akrual Januari 2027 (UAT paralel) **setelah tutup buku Januari**.
- **Tidak ada deploy** selama 23 Des – 5 Jan kecuali hotfix.

### Tim developer

- **Tidak merge dan tidak deploy** selama 23 Des 2026 – 5 Jan 2027. Perbaikan boleh dikerjakan di branch.
- **Tidak mencatat keputusan** (#98a). Jangan menulis ke `docs/BUSINESS-DECISIONS.md` atau `docs/RENCANA-AKRUAL.md` §1. Bila butuh keputusan, tulis di `docs/USULAN-KEPUTUSAN.md` (pertanyaan, opsi, rekomendasi, dampak), lalu **berhenti dan tunggu jawaban CEO**.
- **Tidak menambah fitur** ke PR yang sedang diaudit (#98c). Fitur baru = branch & PR baru setelah PR yang diaudit selesai.
- **Tidak merge tanpa review manusia** (#98b): Elva Aditya dan Alfina Nur Atika. Review oleh sesi AI tidak menggantikan review manusia.
- Tidak menulis "disetujui CEO" kecuali merujuk nomor keputusan resmi.
- PR yang tidak tercantum di #97 (misalnya PR #7, integrasi web → FMS) **tidak dijadwalkan** dan tidak di-merge sampai ada keputusan CEO.

### Nur Sahbir Khan — konsultan pajak (tembusan)

- Pengesahan tertulis atas perlakuan PPN di buku akrual (keputusan #85, #89, #91) paling lambat **15 Januari 2027** (keputusan #96).

---

## Catatan

- **CI otomatis GitHub belum berjalan** karena masalah billing akun. Sampai diperbaiki, setiap merge bergantung pada pengujian lokal dan audit.
- Pertanyaan tentang memo ini disampaikan ke CEO.

*Fawwaz Chaidir, S.Psi.*
*CEO Trilogika Edutama*
