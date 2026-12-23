# Integrasi LMS → FMS: dokumen kerja sisi FMS

> **Catatan 23 Des 2026 (baca dulu).** Kontrak di folder ini adalah **v1.1, DISETUJUI pemilik 23 Des 2026** (salinan identik LMS `main`). Dokumen lain di folder ini ditulis 21–22 Des dan **sebagian digantikan** keputusan resmi FMS #125, #132, #133, #136 (`docs/BUSINESS-DECISIONS.md`, branch audit): go-live LMS bukan 26–27 Jan melainkan setelah tutup buku akrual Januari; pesanan di atas Rp 5 juta dan pelunasan manual ditolak 422; pelanggan per email; penolakan 422 disimpan di kotak Pengecualian; fixture C04, C17, C18 berubah; prompt sesi A dan B di `INSTRUKSI-04` **tidak dipakai** (developer penerima `lms-sales` sudah ada). Catatan K-U7 sampai K-U9 dan CI-1 **bukan** keputusan FMS. Bila ada pertentangan, keputusan FMS dan kontrak v1.1 yang berlaku. Rujukan audit: `docs/AUDIT-PR12-2026-12-23.md` (branch `claude/wonderful-archimedes-hj018u`).

Folder ini dibuat 23 Des 2026 oleh sesi audit integrasi. **Bacalah berurutan:**

| Urutan | Berkas | Isi |
|---|---|---|
| 1 | `INSTRUKSI-04-FMS-PERCEPATAN-LMS-SALES.md` | **Instruksi kerja utama** untuk dua sesi developer FMS: tanggal, rancangan teknis, paket kerja, gerbang, prompt siap tempel. Berlaku di atas dokumen 02 bila bertentangan. |
| 2 | `KONTRAK-INTEGRASI-LMS-FMS-v1.md` | Kontrak LMS → FMS **v1.1, disetujui pemilik 23 Des 2026** (salinan identik, lihat asal di bawah). |
| 3 | `kontrak-fixtures-lms-fms-v1.json` | 18 kasus uji bersama LMS dan FMS (C01 sampai C18). Tiap kasus menjadi satu tes integrasi. |
| 4 | `INSTRUKSI-02-DEV-FMS.md` | Instruksi umum developer FMS (aturan main, paket F-1 sampai F-8). |
| 5 | `RENCANA-PERCEPATAN-INTEGRASI-LMS-FMS-2026-12-22.md` | Rencana percepatan dan jadwal M0 sampai M6. **Catatan:** pengungkit P2 sudah dikoreksi di dokumen 04 bagian 2 (tumpuk di atas PR #7). |
| 6 | `INSTRUKSI-00-KOORDINASI.md` | Koordinasi tiga repo (LMS, FMS, web utama): keputusan pemilik, temuan audit, gerbang. |
| 7 | `CATATAN-KEPUTUSAN-PEMILIK-2026-12-21.md` | Bahan catatan keputusan pemilik (K-U1 sampai K-U9, K-W, W2, CI-1). **Belum resmi** sampai dicatat di `docs/BUSINESS-DECISIONS.md` oleh CEO atau sesi audit (#98a). |

## Asal kontrak

`KONTRAK-INTEGRASI-LMS-FMS-v1.md` adalah salinan **persis** (byte demi byte) dari repo LMS `fawwazchaidir-bit/new-lms.trilogikaedutama`, `main`, berkas `docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md`, versi commit `6a2cfe8` (merge PR #59, 23 Des 2026), yaitu **kontrak v1.1 berstatus DISETUJUI pemilik 23 Des 2026** dengan dua syarat (LMS §8 butir 12 dan §10). SHA-256: `f08e5e988befeaae117571a056cc890071e2226091e6c4f75547d15e2f60a4fa`. Sumber kebenaran tetap di repo LMS; bila berbeda, repo LMS yang berlaku dan salinan ini diperbarui. Klausul #133: keputusan FMS berlaku untuk urusan sisi FMS (akuntansi, penomoran, penerimaan); perubahan yang menyentuh perilaku LMS dicatat di §10 kontrak dan diaudit.

## Catatan

- Folder ini hanya dokumen. Tidak ada perubahan kode dan tidak ada migrasi.
- Go-live jalur web mengikuti FMS #104 dan #122 (K-U9): syarat, bukan tanggal.
- Dokumen ada di branch `claude/jolly-brown-k2zgu0`; bila sesi developer bekerja dari branch lain, baca lewat `git fetch origin claude/jolly-brown-k2zgu0` lalu `git show origin/claude/jolly-brown-k2zgu0:docs/integrasi-lms-fms/<berkas>`.
