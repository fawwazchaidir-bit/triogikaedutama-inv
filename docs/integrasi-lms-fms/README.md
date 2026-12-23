# Integrasi LMS → FMS: salinan kontrak final dan fixture bersama

Salinan **apa adanya** (tidak diubah) dari branch `claude/jolly-brown-k2zgu0` @ `bd235c9` (PR #12, ditutup tanpa merge; atas instruksi sesi audit, laporan `docs/AUDIT-PR12-2026-12-23.md` di branch audit). Kontrak identik dengan `docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md` di `main` repo LMS (`fawwazchaidir-bit/new-lms.trilogikaedutama` @ `c6300d5`).

| Berkas | SHA-256 |
|---|---|
| `KONTRAK-INTEGRASI-LMS-FMS-v1.md` | `07e5f756d15831d9a990cf924c0d5038914010739212d03164ebf243d89f9455` |
| `kontrak-fixtures-lms-fms-v1.json` | `3b788023fabfd1c24d6423dcb976d3637ddfc3cce9cbbf922aa507ed7bbb4185` |

Periksa: `sha256sum docs/integrasi-lms-fms/KONTRAK-INTEGRASI-LMS-FMS-v1.md docs/integrasi-lms-fms/kontrak-fixtures-lms-fms-v1.json`.

**Yang berlaku di FMS** bila kontrak ini bertentangan dengan keputusan FMS: keputusan FMS (#104–#136; #133, #136). Selisihnya — termasuk penyesuaian fixture C04, C17, C18 dan kasus tambahan C18-M — ada di [`SELISIH-FIXTURE-FMS.md`](SELISIH-FIXTURE-FMS.md). Kontrak FMS: `docs/INTEGRASI-WEB-UTAMA.md` §18 (v1.3).

Tidak disalin (bertentangan dengan #125/#132/#136): INSTRUKSI-00/02/04, RENCANA-PERCEPATAN, CATATAN-KEPUTUSAN-PEMILIK, dan prompt sesi A/B dari branch itu.

Fixture dijalankan sebagai test penerima FMS di `tests/integration/lms-sales-fixtures.test.ts` (membaca berkas JSON di folder ini).
