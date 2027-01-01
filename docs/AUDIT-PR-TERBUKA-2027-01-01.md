# Audit PR terbuka dan branch tanpa PR, 1 Januari 2027

> Sesudah deploy produksi buku akrual (31 Des 2026, #164). `main` = `07084f5` (sama dengan produksi). Audit saja.

## 1. Ringkasan

| Objek | Head | Status audit | CI | Konflik | Layak merge? |
|---|---|---|---|---|---|
| PR #21 (`claude/focused-dirac-v7r264` → `main`) | `31186a3` | ✅ layak, dengan satu pembaruan dokumen (§2) | hijau | tidak | Ya, setelah R21-1; hanya dokumen + alat deploy (`671550a`, #158) |
| PR #7 (integrasi website → `main`) | `e986738` | ✅ bersih (audit tahap 5 + susulan, 24 Des) | hijau | tidak | Ya. Jadwal: §4 |
| PR #15 (penerima LMS + #137 → branch PR #7) | `9fc7018` | ✅ bersih (#153; verifikasi 24 Des) | hijau | tidak | Sesudah PR #7 (base dialihkan ke `main`, CI ulang) |
| Branch audit `claude/wonderful-archimedes-hj018u` (tanpa PR) | 22 commit | — (dokumen sesi audit) | — | — | Perlu PR dokumen: keputusan #145–#164 belum ada di `main` |
| Branch `claude/inspiring-wozniak-7fubl7` (tanpa PR) | `3326f2e` | ✅ `90d40f5` (audit 27 Des) dan `3326f2e` (runbook: `accrual:backfill-credit-notes` sesudah S staging dimundurkan; skrip ada di `main`; khusus staging) | — | — | Perlu PR; alat staging `07084f5` di `main` masih GAGAL palsu pada penyamaran ulang |

Head PR #7 dan PR #15 tidak berubah sejak audit terakhir, dan `main` tidak berubah sejak itu. Hasil audit dan CI masih berlaku.

## 2. PR #21: temuan

- **R21-1 (dokumen, wajib sebelum merge):** status di `SERAH-TERIMA-SESI-STAGING-2026-12-31.md`, `HASIL-STAGING-UAT.md`, dan `UAT-INTI-DEPLOY-6-JAN-2027.md` berhenti di 31 Des siang. Isinya masih menyebut: deploy 5 Jan (berlaku #164: **sudah dideploy 31 Des malam**, hasil di `AUDIT-DEPLOY-GABUNGAN-2026-12-28.md` §8); #83 "belum ada pernyataan" (**sudah disahkan Alfina 31 Des**, baris #83); UAT inti "belum diparaf" (**paraf fisik ada, dikonfirmasi CEO**, unggahan menyusul). Tambahkan satu catatan status 1 Jan 2027, tanpa menulis ulang riwayat. Tambahkan juga tindak lanjut pasca-deploy: dua peringatan rekonsiliasi langkah 5 dan daftar invoice 2027.
- **Catatan keamanan (di luar PR, tidak memblokir):** `HASIL-STAGING-UAT.md` A8 mencatat `ufw` tidak aktif di server staging (perlindungan hanya dari port yang dipublikasikan Docker). Sebaiknya firewall diaktifkan di staging, dan hal yang sama diperiksa di produksi.
- Tidak ditemukan rahasia, IP, saldo, atau data pelanggan. Dokumen sendiri mengingatkan bahwa repo ini publik.

## 3. Temuan tata kelola: repo publik

Repositori `fawwazchaidir-bit/triogikaedutama-inv` berstatus **publik**. Isinya memuat nama staf, struktur keputusan bisnis, skema keuangan, domain staging, dan catatan postur keamanan (mis. `ufw` staging). Tidak ada rahasia yang ditemukan, tetapi informasi ini berguna bagi penyerang dan pesaing. **Rekomendasi:** CEO mempertimbangkan mengubah repo menjadi privat. Periksa dulu dampaknya pada kuota GitHub Actions (menit CI repo privat berbayar) dan pada server yang menarik kode lewat `git fetch` (perlu kredensial baca).

## 4. Usulan jadwal merge

1. **Sekarang** (pengecualian dokumen di masa pembekuan, perlu persetujuan CEO): PR #21 setelah R21-1, PR dokumen branch audit, dan PR `inspiring-wozniak`.
2. **Sekitar 11–12 Jan 2027** (setelah pembekuan #97 selesai 5 Jan dan satu minggu rekonsiliasi harian produksi bersih): PR #7, lalu PR #15. Alternatif lebih cepat: tag rilis produksi `07084f5` agar hotfix dibuat dari tag, sehingga PR #7 dapat di-merge sejak 6 Jan.
3. Merge ≠ produksi: UAT integrasi di staging (#140) → deploy akhir Januari → go-live sesudah tutup buku Januari (#122, #125).

## 5. Susulan 1 Jan 2027 (malam): merge dokumen dan temuan CI

- **PR #24** (`3326f2e`, merge `e5f8925`) dan **PR #23** (`a36f93c`, merge `f706ddd`) di-merge ke `main` atas instruksi CEO ("merge juga kalau tidak ada konflik", #165), **walau CI merah**. Keduanya hanya dokumen dan alat staging, dan merahnya tidak berasal dari isi PR (lihat T-1).
- **T-1 (penting, CI): "bom waktu" tanggal di suite test.** Sejak 1 Jan 2027 CI gagal di **semua** branch, termasuk commit yang lulus sebelumnya: `3326f2e` lulus 25 Des dan gagal 1 Jan tanpa perubahan. 17 berkas test gagal di kedua mode. Sebab yang terlihat di log: fixture memakai tanggal tetap akhir Desember 2026 / awal Januari 2027 dan akun kas bersaldo awal 2027-01-01, sehingga ditolak "tanggal di masa depan", "mendahului saldo awal akun", atau "akhir periode di masa depan", tergantung jam CI. **Produksi tidak terdampak**: deploy 31 Des lulus smoke test, dan perilaku yang ditolak adalah validasi aplikasi yang benar. Akibatnya CI tidak lagi bisa membuktikan apa pun sampai fixture diperbaiki. Perbaikan = **hanya berkas test** (fixture relatif terhadap tanggal hari ini / jam tetap lewat `vi.setSystemTime`), tanpa kode produksi. Diperlukan sebelum merge PR #7, PR #15, dan PR #21 berikutnya yang mengandalkan CI.

## 6. Susulan: perbaikan T-1 (PR #26) dan PR duplikat (PR #27)

- **PR #26** (`96f4669`, merge `09d5bce`; #166): hanya `tests/` (25 berkas), berbasis `main` pasca-#167 (tanpa `7bec016`). Helper `testYear` beserta test unitnya; tidak ada assertion dilonggarkan (5 baris diganti 33, termasuk perbandingan laba rugi yang sejak 2027 hampa kini dikunci Rp9.000.000). Ikut menjinakkan bom waktu berikutnya (kabisat 2028, rentang 36 bulan Jan 2028). CI GitHub `test` dan `test-prod-config` **hijau**. Uji mutasi tidak terpicu (hanya berkas test; `mutants.json` tidak berubah).
- **PR #27** (`1623ef3`, sesi developer lain): perbaikan yang sama, juga hanya `tests/` dan bersih. **Ditutup atas keputusan CEO** karena duplikat; PR #26 dipilih (cakupan lebih luas).
- Sisa risiko yang dicatat developer: `scripts/test-prod-config.sh` mengunci S=2026-01-01 pada mode `active`; perlu dipantau pada Februari 2027.
- Berikutnya: PR #7 menggabungkan `main` baru (bukan riwayat lama), lalu PR #15 oleh sesi LMS; PR #22 (workflow CI) perlu audit tersendiri.
