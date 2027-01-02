<!--roles:ADMIN-->
# Bab 19 — Konfigurasi Pajak dan Profil Pajak

> **Peran:** hanya **Administrator** mengubah. Rekap pajak, register PPh, dan setoran dikerjakan Finance Manager dan Staf Administrasi Keuangan.

Sistem **tidak mengasumsikan tarif atau aturan pajak apa pun**. Semuanya diatur di sini sesuai arahan konsultan pajak lembaga.

## 19.1 Konfigurasi pajak untuk baris invoice

Pengaturan → **Pajak** berisi daftar konfigurasi yang dapat dipilih **per baris invoice** (mis. PPN). Invoice terbit menyimpan **salinan tarif** yang dipakai, sehingga mengubah konfigurasi tidak mengubah invoice lama.

{{fig:adm-tax-config}}

Klik **Tambah pajak**, lalu isi:

| Isian | Arti |
|---|---|
| **Kode** dan **Nama** | Pengenal pajak yang tampil di pilihan baris invoice |
| **Tarif (%)** | Maksimal 2 desimal |
| **Metode** | *Ditambahkan ke harga* atau *Sudah termasuk harga* (pajak diekstrak dari harga; tidak menambah total) |
| **Faktor DPP — pembilang/penyebut** | Dasar pengenaan pajak sebagai pecahan; `1/1` = DPP sama dengan harga, `11/12` = DPP Nilai Lain |
| **Catatan** | Opsional |

Lembaga **non-PKP** umumnya tidak memiliki konfigurasi pajak: semua baris invoice bebas pajak.

## 19.2 Profil pajak

Di menu **Pajak**, tombol **Ubah profil pajak** (hanya Administrator) membuka dialog *Profil pajak*:

- **Perusahaan adalah Pengusaha Kena Pajak (PKP)** — menentukan apakah PPN dihitung.
- **Rezim PPh badan** — *Tidak dihitung*, *Tarif umum (tahunan)*, atau *PPh final (peredaran bruto bulanan)*; untuk dua yang terakhir isi **Tarif (%)** sesuai ketentuan.

{{fig:tax-profile-admin}}

Selama profil belum diaktifkan, halaman Pajak tidak menghitung estimasi PPh badan dan tidak menyarankan jurnal penyesuaian. Setelah diaktifkan, Finance Manager dapat mencatat jurnal penyesuaian yang disarankan dan, untuk tarif umum, menginput masukan tahun dari akuntan.

> Angka pada halaman Pajak adalah **estimasi manajemen** dari pembukuan basis kas, **bukan SPT**.

> **Pengaman integrasi website (keputusan CEO #110).** Invoice dari website diterbitkan **tanpa PPN** karena lembaga non-PKP. Karena itu kotak **PKP** harus **tidak tercentang**: bila tercentang, setiap pesanan website **baru** ditolak dengan alasan *Perusahaan berstatus PKP* (`TAX_PROFILE_MISMATCH`) dan masuk **Pengecualian integrasi** (Bab {{ref:29}}), tanpa membuat invoice. Bila centang itu keliru, hilangkan lalu minta Finance menekan **Proses ulang**. Bila lembaga memang sudah PKP, **jangan** menghilangkan centang hanya untuk meloloskan pesanan: integrasi belum mendukung PPN dan butuh keputusan baru.

## Tips & Kesalahan Umum

- Konsultasikan tarif, rezim, dan DPP dengan konsultan pajak **sebelum** mengaktifkannya.
- Jangan mengedit konfigurasi yang sudah dipakai invoice terbit untuk "memperbaiki" invoice lama; invoice terbit dibekukan.
- Ubah profil pajak di awal tahun buku, bukan di tengah periode yang sudah ditutup.
