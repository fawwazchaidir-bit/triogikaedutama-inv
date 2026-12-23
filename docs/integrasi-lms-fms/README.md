# Integrasi LMS → FMS: salinan kontrak final dan fixture bersama

Salinan **apa adanya** (tidak diubah):
- **Kontrak v1.1** (revisi 23 Des 2026, disetujui pemilik 23 Des 2026) dari branch `claude/jolly-brown-k2zgu0` @ `d7a7ebc` (PR #16 ditutup tanpa merge; keputusan CEO #144, atas instruksi sesi audit). Identik dengan `docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md` di `main` repo LMS (`fawwazchaidir-bit/new-lms.trilogikaedutama` @ `6a2cfe8`). Menggantikan salinan v1 sebelumnya (`bd235c9`, SHA-256 `07e5f756…`; LMS `main` @ `c6300d5`).
- **Fixture** dari branch yang sama @ `bd235c9` (PR #12); tidak berubah di v1.1 (SHA-256 sama di `d7a7ebc`).

| Berkas | SHA-256 |
|---|---|
| `KONTRAK-INTEGRASI-LMS-FMS-v1.md` | `f08e5e988befeaae117571a056cc890071e2226091e6c4f75547d15e2f60a4fa` |
| `kontrak-fixtures-lms-fms-v1.json` | `3b788023fabfd1c24d6423dcb976d3637ddfc3cce9cbbf922aa507ed7bbb4185` |

Periksa: `sha256sum docs/integrasi-lms-fms/KONTRAK-INTEGRASI-LMS-FMS-v1.md docs/integrasi-lms-fms/kontrak-fixtures-lms-fms-v1.json`.

**Yang berlaku di FMS** bila kontrak ini bertentangan dengan keputusan FMS: keputusan FMS (#104–#136; #133, #136). Kontrak v1.1 sudah memuat sebagian besar keputusan itu (C04, C17, C18-M, penyimpanan 422); fixture v1 belum diperbarui, sehingga penyesuaian test tetap tercatat di [`SELISIH-FIXTURE-FMS.md`](SELISIH-FIXTURE-FMS.md). Kontrak FMS: `docs/INTEGRASI-WEB-UTAMA.md` §18 (v1.3).

Tidak disalin (bertentangan dengan #125/#132/#136): INSTRUKSI-00/02/04, RENCANA-PERCEPATAN, CATATAN-KEPUTUSAN-PEMILIK, dan prompt sesi A/B dari branch itu.

Fixture dijalankan sebagai test penerima FMS di `tests/integration/lms-sales-fixtures.test.ts` (membaca berkas JSON di folder ini).
