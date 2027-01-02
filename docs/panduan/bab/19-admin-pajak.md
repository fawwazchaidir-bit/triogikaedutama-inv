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

- **Rezim PPh badan** — *Tidak dihitung*, *Tarif umum (tahunan)*, atau *PPh final (peredaran bruto bulanan)*; untuk dua yang terakhir isi **Tarif (%)** sesuai ketentuan.
- **Status PKP tidak lagi diubah di sini** (keputusan #137/#149). Dialog hanya menampilkan status saat ini dan merujuk ke **saklar status PKP** ({{ref:19.3}}).

{{fig:tax-profile-admin}}

Selama profil belum diaktifkan, halaman Pajak tidak menghitung estimasi PPh badan dan tidak menyarankan jurnal penyesuaian. Setelah diaktifkan, Finance Manager dapat mencatat jurnal penyesuaian yang disarankan dan, untuk tarif umum, menginput masukan tahun dari akuntan.

> Angka pada halaman Pajak adalah **estimasi manajemen** dari pembukuan basis kas, **bukan SPT**.

## 19.3 Saklar status PKP (satu-satunya sumber status PKP)

Status PKP lembaga dicatat di **Pajak → Penjualan & PKP → Saklar status PKP** (hanya Administrator), **beserta tanggal berlaku dan alasannya**. Riwayatnya tidak dapat diubah atau dihapus; koreksi dicatat sebagai perubahan baru. Sistem **tidak pernah** mengubah status PKP otomatis, termasuk saat omzet mendekati batas Rp4,8 M (indikator omzet hanya informasi, #129).

Status PKP pada suatu tanggal = perubahan terakhir yang tanggal berlakunya ≤ tanggal itu. Semua bagian FMS membaca saklar ini (#137):

- **Profil pajak** dan kartu *Status PKP* di halaman Pajak — status hari ini.
- **Rekap PPN keluaran** — status PKP **per bulan**, menurut tanggal akhir bulan itu.
- **Pesanan website dan checkout LMS** — selama PKP berlaku pada **tanggal bayar** (#138), pesanan baru tidak diterbitkan dan masuk **Pengecualian integrasi** (`TAX_PROFILE_MISMATCH`, Bab {{ref:29}}), karena invoice integrasi diterbitkan tanpa PPN (#110).

**Garis dasar.** Saat pembaruan ini dipasang, FMS mencatat satu baris awal otomatis dari profil pajak lama: status PKP lama, berlaku sejak saldo awal akun kas/bank paling awal (atau 1 Januari 2026), atas nama Administrator pertama. Periksa baris itu di riwayat saklar. Bila keliru, catat koreksi dengan tanggal berlaku yang tepat.

> **Pengaman integrasi (keputusan CEO #110).** Lembaga non-PKP: saklar harus **Bukan PKP**. Bila pesanan website/LMS tertahan `TAX_PROFILE_MISMATCH` karena status PKP dicatat keliru, catat koreksi **Bukan PKP** lewat saklar (tanggal berlaku ≤ tanggal bayar pesanan), lalu minta Finance menekan **Proses ulang**. Bila lembaga memang sudah PKP, **jangan** mengubah saklar hanya untuk meloloskan pesanan: integrasi belum mendukung PPN dan butuh keputusan baru.

## Tips & Kesalahan Umum

- Konsultasikan tarif, rezim, dan DPP dengan konsultan pajak **sebelum** mengaktifkannya.
- Jangan mengedit konfigurasi yang sudah dipakai invoice terbit untuk "memperbaiki" invoice lama; invoice terbit dibekukan.
- Ubah profil pajak di awal tahun buku, bukan di tengah periode yang sudah ditutup.
- Catat perubahan status PKP **segera setelah surat pengukuhan diterima**, dengan tanggal berlaku sesuai surat. Mencatatnya mundur tidak mengubah invoice yang sudah terbit; halaman Penjualan & PKP menghitung invoice integrasi tanpa PPN yang terbit sejak tanggal berlaku agar ditinjau bersama akuntan.
