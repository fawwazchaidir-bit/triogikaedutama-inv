# Lembar Ringkas Buku Akrual — Staf Administrasi Keuangan

> **Mulai hari deploy (≤ 22 Des 2026)**, invoice yang **bertanggal** Januari 2027 atau sesudahnya wajib diisi periode pelaksanaan program dan tidak boleh memakai pajak "harga sudah termasuk PPN".
> Buku akrual mulai **1 Januari 2027**. Buku kas tetap berjalan seperti biasa; yang berubah hanya beberapa isian di bawah.
> Rujukan: `docs/RENCANA-AKRUAL.md` §1, §7, §10.

## 1. Invoice: isi periode pelaksanaan program

- Setiap baris invoice punya kotak **Periode pelaksanaan** dengan kolom **Mulai** dan **Selesai**.
- Invoice bertanggal **1 Januari 2027 atau sesudahnya**: periode **wajib** diisi (tanda `*`). Pendapatan diakui per hari selama periode itu.
- Invoice bertanggal sebelum 1 Januari 2027: periode **opsional**; isi bila programnya berlangsung mulai 1 Januari 2027.
- Produk bertanda "diakui saat terbit" boleh tanpa periode (tertulis *"Produk ini diakui saat invoice terbit — periode boleh dikosongkan."*).
- Aturan isian: isi **keduanya** atau kosongkan keduanya; Selesai tidak boleh sebelum Mulai; rentang maksimal **366 hari**. Tanggal mulai boleh sebelum tanggal invoice.
- Beberapa baris untuk program yang sama (biaya pelatihan, transport, administrasi)? Isi periode di satu baris, lalu klik **Terapkan ke semua baris**.
- Periode tidak tercetak di PDF invoice; hanya dipakai untuk pengakuan pendapatan.
- Periode boleh kosong saat **Simpan draft**; kelengkapannya diperiksa saat **diajukan**.

## 2. Galat yang mungkin muncul dan apa yang dilakukan

| Pesan (ringkas) | Artinya / langkah |
|---|---|
| "Periode pelaksanaan program wajib diisi" | Isi Mulai & Selesai pada baris itu, lalu ajukan lagi. |
| "Periksa periode pelaksanaan program pada rincian transaksi." | Ada baris yang periodenya belum lengkap/tidak masuk akal; lihat pesan merah di bawah kolom. |
| "Pajak 'harga sudah termasuk PPN' tidak dapat dipakai mulai 1 Januari 2027 …" | Ganti pajak baris itu ke pajak eksklusif (PPN ditambahkan di atas harga). Harga dari pelanggan sudah termasuk PPN → DPP = harga ÷ 1,11 (lihat SOP di bawah tabel). |
| "Nominal melebihi sisa tagihan setelah nota kredit (Rp…)" atau "Sisa tagihan invoice ini sudah habis oleh nota kredit" | Jangan catat ulang. Ikuti SOP K-11: sampaikan ke Finance Manager. Nota kredit keliru → FM membatalkannya, lalu pembayaran dicatat. Nota kredit benar → kelebihan transfer dikembalikan ke pelanggan. |
| "Data perlu ditinjau: N masalah …" (spanduk laporan) | Bukan kesalahan Anda; laporkan ke Finance Manager/Administrator. |

**SOP harga sudah termasuk PPN (keputusan #85):** pakai pajak **eksklusif** dengan DPP = harga ÷ 1,11 (contoh: harga Rp1.110.000 termasuk PPN → harga satuan Rp1.000.000 + PPN 11% Rp110.000); selisih pembulatan (maksimal Rp1) disesuaikan pada baris.

## 3. Mengajukan nota kredit (pengurangan tagihan tanpa uang keluar)

1. Buka invoice yang sudah terbit → kartu **Nota kredit** → **Buat nota kredit**.
2. Isi **Tanggal nota kredit** (≥ 1 Jan 2027, tidak di masa depan), **Nilai nota kredit (termasuk PPN)** (maksimal sisa tagihan setelah nota kredit), dan **Alasan**.
3. **Simpan draft** → **Ajukan**. Finance Manager yang menerbitkan. Selama belum diputuskan, Anda boleh **Tarik kembali**.
4. Uang yang **sudah dibayar** pelanggan dikembalikan lewat **Refund** oleh Finance Manager (nota kredit dibuat otomatis), bukan lewat nota kredit manual.

## 4. Mencatat tagihan pemasok

1. **Pengeluaran** → **Tagihan pemasok** → **Catat tagihan**.
2. Pilih **Pemasok** (atau tambahkan baru), isi **No. tagihan pemasok**, **Tanggal tagihan** (*tanggal tagihan diterima, bukan tanggal bayar*), **Jatuh tempo**, **Keterangan**, baris akun beban, dan **PPN masukan** bila ada; lampirkan bukti.
3. **Simpan tagihan**. Tagihan Anda **menunggu persetujuan Finance Manager**; selama menunggu Anda boleh **Tarik pengajuan**.
4. Bila muncul "Tagihan serupa sudah tercatat", periksa dulu; catat terpisah hanya bila memang berbeda (alasan wajib).
5. Tagihan di bawah **Rp500.000** boleh langsung dicatat sebagai pengeluaran kas biasa (batas materialitas K-7).

## 5. Pengeluaran: "Apakah pembayaran ini untuk manfaat lebih dari 1 bulan?"

- Pertanyaan ini muncul (wajib dijawab) pada pengeluaran **≥ Rp500.000** mulai buku akrual aktif.
- **Tidak** → dicatat biasa. **Ya (mis. sewa, asuransi, langganan tahunan)** → isi **Awal manfaat**, **Akhir manfaat**, dan bila perlu **Nominal dijadwalkan** (kosong = seluruh nominal).
- Beban dibebankan bertahap per bulan di buku akrual; buku kas tidak berubah. Jadwal ikut disetujui bersama pengeluaran.

## 6. Yang tidak Anda kerjakan

Menerbitkan nota kredit, menyetujui tagihan, refund, jurnal (Anda hanya **membaca** jurnal di Buku Jurnal — K-14), tutup buku, dan saldo awal akrual (hanya lihat). Sampaikan ke Finance Manager.

**Tugas Gelombang 0 untuk Anda** (disusun Staf, diperiksa FM): daftar G0-1 … G0-6 — lihat lembar Finance Manager §6 untuk tenggatnya.
