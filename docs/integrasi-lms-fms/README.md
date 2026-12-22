# Integrasi LMS → FMS: dokumen kerja sisi FMS

Folder ini dibuat 23 Des 2026 oleh sesi audit integrasi. **Bacalah berurutan:**

| Urutan | Berkas | Isi |
|---|---|---|
| 1 | `INSTRUKSI-04-FMS-PERCEPATAN-LMS-SALES.md` | **Instruksi kerja utama** untuk dua sesi developer FMS: tanggal, rancangan teknis, paket kerja, gerbang, prompt siap tempel. Berlaku di atas dokumen 02 bila bertentangan. |
| 2 | `KONTRAK-INTEGRASI-LMS-FMS-v1.md` | Kontrak final LMS → FMS (salinan, lihat asal di bawah). |
| 3 | `kontrak-fixtures-lms-fms-v1.json` | 18 kasus uji bersama LMS dan FMS (C01 sampai C18). Tiap kasus menjadi satu tes integrasi. |
| 4 | `INSTRUKSI-02-DEV-FMS.md` | Instruksi umum developer FMS (aturan main, paket F-1 sampai F-8). |
| 5 | `RENCANA-PERCEPATAN-INTEGRASI-LMS-FMS-2026-12-22.md` | Rencana percepatan dan jadwal M0 sampai M6. **Catatan:** pengungkit P2 sudah dikoreksi di dokumen 04 bagian 2 (tumpuk di atas PR #7). |
| 6 | `INSTRUKSI-00-KOORDINASI.md` | Koordinasi tiga repo (LMS, FMS, web utama): keputusan pemilik, temuan audit, gerbang. |
| 7 | `CATATAN-KEPUTUSAN-PEMILIK-2026-12-21.md` | Bahan catatan keputusan pemilik (K-U1 sampai K-U9, K-W, W2, CI-1). **Belum resmi** sampai dicatat di `docs/BUSINESS-DECISIONS.md` oleh CEO atau sesi audit (#98a). |

## Asal kontrak

`KONTRAK-INTEGRASI-LMS-FMS-v1.md` adalah salinan **persis** dari repo LMS `fawwazchaidir-bit/new-lms.trilogikaedutama`, `main`, berkas `docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md`, versi commit `945f770ff9591f0fd681c73a30028ed6485f08f7` (22 Des 2026). SHA-256: `07e5f756d15831d9a990cf924c0d5038914010739212d03164ebf243d89f9455`. Sumber kebenaran tetap di repo LMS; bila berbeda, repo LMS yang berlaku dan salinan ini diperbarui. Draf lama (20 Des) yang sebelumnya ada di `docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md` branch ini sudah dihapus karena usang.

## Catatan

- Folder ini hanya dokumen. Tidak ada perubahan kode dan tidak ada migrasi.
- Go-live jalur web mengikuti FMS #104 dan #122 (K-U9): syarat, bukan tanggal.
- Dokumen ada di branch `claude/jolly-brown-k2zgu0`; bila sesi developer bekerja dari branch lain, baca lewat `git fetch origin claude/jolly-brown-k2zgu0` lalu `git show origin/claude/jolly-brown-k2zgu0:docs/integrasi-lms-fms/<berkas>`.
