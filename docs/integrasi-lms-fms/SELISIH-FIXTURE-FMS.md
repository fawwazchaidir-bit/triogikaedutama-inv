# Selisih fixture kontrak LMS–FMS v1 terhadap penerima FMS (keputusan #136)

Fixture `kontrak-fixtures-lms-fms-v1.json` **tidak diubah**. Test FMS (`tests/integration/lms-sales-fixtures.test.ts`) menjalankan ke-18 kasus dengan penyesuaian berikut, yang mengikuti keputusan CEO **#136** (jawaban usulan L-1…L-9, 23 Des 2026):

| Kasus | Harapan di fixture | Perilaku FMS | Dasar |
|---|---|---|---|
| C04 | Pelanggan dicocokkan dengan NPWP perusahaan | Pelanggan = **pembeli**, kunci email (dipakai bersama pelanggan web utama berkunci email yang sama); nama perusahaan & NPWP masuk **catatan internal invoice**; invoice resmi perusahaan tetap dibuat manual merujuk nomor KW-LMS- | #111, #128, #136 L-4 |
| C17 | `201`, kwitansi ditandai "perlu e-meterai" | `422 AMOUNT_OVER_LIMIT` → kotak **Pengecualian integrasi**; Finance mencatat manual dengan e-meterai lalu Tandai selesai | #136 L-2 |
| C18 | `201`, metode disimpan, tampil "metode tidak dikenal" | Sama: diterima, `payment_method` disimpan apa adanya di data pembayaran, label "Midtrans – <metode>", dan tampil di bagian "Penjualan checkout LMS diterima dengan catatan" pada halaman Pengecualian integrasi (lencana **Metode tidak dikenal**) | kontrak LMS C5 |
| C18-M (tambahan) | — | `payment_method = manual` (atau tanpa `midtrans_transaction_id`) → `422 MANUAL_PAYMENT_NOT_SUPPORTED` → kotak Pengecualian; Finance mencatat manual ke akun **tempat uang diterima**, bukan akun penampung | #136 L-5 |
| C15 | `422 BEFORE_START_DATE` | Sama, **dan** masuk kotak Pengecualian (petunjuk: periksa tanggal go-live kredensial LMS, atau catat manual) | #136 L-6; audit PR #15 T15-1 |
| Semua 422 | (kontrak LMS §4: FMS tidak menyimpan 422) | Semua penolakan bisnis — termasuk `BEFORE_START_DATE` — masuk kotak **Pengecualian integrasi** (sumber LMS), wajib bersih sebelum tutup buku | #107, #123, #136 L-6 |
| C10 | `400 IDEMPOTENCY_KEY_INVALID` | Sama | — |
| (tambahan) | — | Galat bentuk (`422 VALIDATION`) dan `422 IDEMPOTENCY_KEY_REUSED` atas kiriman yang lolos autentikasi juga dicatat di kotak Pengecualian (`413` tidak; audit T15-12) (tanpa Proses ulang); jawaban ke LMS tidak berubah | #136 L-6; audit PR #15 T15-2 |
| C08/C09 | `:r1` isi sama → 200; isi beda → 409 | Sama; "isi" kini juga memuat `payment_method` dan `midtrans_transaction_id`, dan pemeriksaan "sudah tercatat" mendahului aturan penolakan (kirim ulang `manual`/> Rp5 jt atas penjualan berkwitansi = 409, bukan 422) | audit PR #15 T15-3 |
| Nomor | `KW-LMS-YYYY-NNNNNN` | Sama | #136 L-1 |

Kasus lain (C01–C03, C05–C09, C11–C14, C16) berjalan persis seperti fixture.

## Ringkasan untuk tim LMS (diteruskan sesi audit)

FMS menerima kiriman `lms-sales` persis menurut kontrak final dan fixture LMS (bentuk badan, kunci `lms-tx:<id>[:r<n>]`, 201/200/409/400/422, `reason`, nomor `KW-LMS-YYYY-NNNNNN` di `data.receipt_number`), sehingga **pengirim LMS tidak perlu diubah**. Ada empat perbedaan perilaku atas keputusan CEO #136: (1) pesanan di atas Rp5.000.000 yang dilepas admin LMS tetap ditolak FMS `422 AMOUNT_OVER_LIMIT` (baris LMS kembali `perlu_ditinjau`; Finance mencatatnya manual dengan e-meterai), (2) pelunasan manual (`payment_method = manual` atau tanpa `midtrans_transaction_id`) ditolak `422 MANUAL_PAYMENT_NOT_SUPPORTED` (juga `perlu_ditinjau`; Finance mencatat manual ke akun tempat uang diterima), (3) pelanggan di FMS adalah pembeli per email — data perusahaan dan NPWP hanya dicatat sebagai keterangan, dan (4) semua penolakan 422 — termasuk `BEFORE_START_DATE`, galat bentuk, dan kunci idempotensi yang dipakai ulang dengan isi beda — juga tersimpan di kotak Pengecualian FMS; kirim ulang `:r<n>` atas penjualan yang sudah berkwitansi dengan metode bayar atau ID transaksi Midtrans berbeda dijawab `409 LMS_TRANSACTION_CONFLICT`. Penolakan (409 maupun 422 bentuk/kunci ganda) atas transaksi yang **sudah berkwitansi** tidak membuka baris kotak — hanya catatan informasi di FMS; baris penolakan mentah suatu transaksi tertutup otomatis begitu transaksi itu tercatat (LMS-R8). Jawaban ke LMS tidak berubah. Bila kelak LMS mengirim `transaction_status`/`fraud_status` (opsional), FMS menerapkan aturan #113: `capture` tanpa `accept` ditolak `FRAUD_NOT_ACCEPTED`. Go-live tetap setelah tutup buku Januari 2027 (#125, #132); penjualan bertanggal di bulan yang sudah ditutup dijawab `PERIOD_CLOSED`.
