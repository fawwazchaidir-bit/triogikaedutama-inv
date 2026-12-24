# Lampiran A — Alur Kerja End-to-End

<!--role:STAFF-->
Contoh satu siklus lengkap. **Anda** = Staf Administrasi Keuangan, **FM** = Finance Manager. Kolom *Bab* menunjuk bagian panduan ini (— = langkah Finance Manager yang tidak dibahas rinci di panduan ini).

| # | Langkah | Siapa | Bab |
|---|---|---|---|
| 1 | Pelanggan baru? Cari dulu, tambah bila belum ada | Anda | {{ref:3}} |
| 2 | Buat invoice → simpan draft → periksa PDF draft | Anda | {{ref:5.3}}–{{ref:5.4}} |
| 3 | Ajukan untuk verifikasi | Anda | {{ref:5.4}} |
| 4 | Periksa; setujui & terbitkan **atau** kembalikan dengan catatan | FM | {{ref:5.5}} |
| 5 | (Bila dikembalikan) perbaiki dan ajukan ulang | Anda | {{ref:5.5}} |
| 6 | Kirim PDF invoice terbit ke pelanggan | Anda/FM | {{ref:5.6}} |
| 7 | Uang masuk → catat pembayaran (DP/termin/pelunasan), isi referensi dan PPh dipotong bila ada | Anda | {{ref:6}} |
| 8 | Invoice lunas → unduh kwitansi | Anda/FM | {{ref:6.4}} |
| 9 | Pengeluaran operasional: catat + lampirkan bukti | Anda | {{ref:7}} |
| 10 | Setujui atau tolak pengeluaran | FM | — |
| 11 | Isi kas kecil / pindah dana antar akun | Anda | {{ref:8.2}} |
| 12 | Bunga bank, jasa giro: catat penerimaan lain | Anda (diajukan) / FM | {{ref:8.3}} |
| 13 | Akhir bulan: impor rekening koran, cocokkan, catat biaya admin/bunga | Anda | {{ref:10}} |
| 14 | Finalisasi rekonsiliasi | FM | {{ref:10.5}} |
| 15 | Isi nomor bukti potong PPh yang masuk | Anda | {{ref:13.3}} |
| 16 | Jurnal penyesuaian (mis. penyusutan) dan setoran pajak | FM | — |
| 17 | Periksa laporan keuangan (arus kas = neraca) | FM (Anda melihat) | {{ref:12}} |
| 18 | Tutup buku bulan itu | FM | {{ref:14}} |

## Skenario koreksi

| Kesalahan | Penanganan |
|---|---|
| Invoice draft salah | Anda ubah (atau hapus) draft |
| Invoice diajukan, salah | Anda **tarik kembali**, perbaiki, ajukan ulang |
| Invoice terbit, salah | FM **membatalkan** (membalikkan pembayaran dulu bila ada) → Anda duplikasi → ajukan baru |
| Pembayaran salah catat | FM **membalikkan** → Anda catat ulang yang benar |
| Uang dikembalikan ke pelanggan (program batal / peserta berkurang) | FM mencatat **Refund** pada pembayarannya — **bukan** pengeluaran biasa dan bukan pembalikan |
| Pengeluaran salah, belum disetujui | Anda **batalkan** pengajuan, catat ulang |
| Pengeluaran salah, sudah berlaku | FM **membalikkan** → Anda catat ulang |
| Transfer salah | FM **membalikkan** → Anda catat ulang |
| Pencocokan bank salah (draft) | Anda **Lepas** pencocokan, cocokkan ulang |
| Rekonsiliasi final tapi ada koreksi | FM **membuka kembali** (periode terakhir) |
| Bulan sudah ditutup | FM **membuka kembali** periode terakhir, atau koreksi bertanggal hari ini |
<!--/role-->
<!--role:FINANCE-->
Contoh satu siklus lengkap. **SAK** = Staf Administrasi Keuangan, **Anda** = Finance Manager.

| # | Langkah | Siapa | Bab |
|---|---|---|---|
| 1 | Pelanggan baru? Cari dulu, tambah bila belum ada | SAK | {{ref:3}} |
| 2 | Buat invoice → simpan draft → periksa PDF draft | SAK | {{ref:5.3}}–{{ref:5.4}} |
| 3 | Ajukan untuk verifikasi | SAK | {{ref:5.4}} |
| 4 | Periksa; setujui & terbitkan **atau** kembalikan dengan catatan | Anda | {{ref:5.5}} |
| 5 | (Bila dikembalikan) perbaiki dan ajukan ulang | SAK | {{ref:5.5}} |
| 6 | Kirim PDF invoice terbit ke pelanggan | SAK/Anda | {{ref:5.6}} |
| 7 | Uang masuk → catat pembayaran (DP/termin/pelunasan), isi referensi dan PPh dipotong bila ada | SAK | {{ref:6}} |
| 8 | Invoice lunas → unduh kwitansi | SAK/Anda | {{ref:6.4}} |
| 9 | Pengeluaran operasional: catat + lampirkan bukti | SAK | {{ref:7}} |
| 10 | Setujui atau tolak pengeluaran | Anda | {{ref:7.4}} |
| 11 | Isi kas kecil / pindah dana antar akun | SAK | {{ref:8.2}} |
| 12 | Bunga bank, jasa giro: catat penerimaan lain | SAK (diajukan) / Anda | {{ref:8.3}} |
| 13 | Akhir bulan: impor rekening koran, cocokkan, catat biaya admin/bunga | SAK | {{ref:10}} |
| 14 | Finalisasi rekonsiliasi | Anda | {{ref:10.5}} |
| 15 | Isi nomor bukti potong PPh yang masuk | SAK | {{ref:13.3}} |
| 16 | Jurnal penyesuaian (mis. penyusutan) | Anda | {{ref:9.2}} |
| 17 | Setoran pajak bila ada | Anda | {{ref:13.5}} |
| 18 | Periksa laporan keuangan & arus kas = neraca | Anda (SAK melihat) | {{ref:12}} |
| 19 | Tutup buku bulan itu | Anda | {{ref:14}} |

## Skenario koreksi

| Kesalahan | Penanganan |
|---|---|
| Invoice draft salah | SAK ubah (atau hapus) draft |
| Invoice diajukan, salah | SAK **tarik kembali**, perbaiki, ajukan ulang |
| Invoice terbit, salah | Anda **batalkan** (balikkan pembayaran dulu bila ada) → duplikasi → ajukan baru |
| Pembayaran salah catat | Anda **balikkan** → SAK catat ulang yang benar |
| Uang dikembalikan ke pelanggan (program batal / peserta berkurang) | Anda **Refund** pada pembayarannya (penuh/sebagian; opsional batalkan invoice) — **bukan** pengeluaran biasa dan bukan pembalikan |
| Refund salah catat (nominal/akun/PPh keliru atau uang belum keluar) | Anda **Batalkan refund** (alasan wajib; dilepas dari rekonsiliasi dulu bila sudah tercocok) → catat ulang refund yang benar |
| Bukti potong PPh dibatalkan pelanggan | Anda **Refund → Batalkan PPh dipotong saja** (tanpa uang keluar) |
| Pengeluaran salah, belum disetujui | SAK **batalkan** pengajuan, catat ulang |
| Pengeluaran salah, sudah berlaku | Anda **balikkan** → SAK catat ulang |
| Transfer salah | Anda **balikkan** → SAK catat ulang |
| Jurnal manual salah | Anda **balikkan** → catat ulang |
| Pembalikan atas pembayaran sebelum saldo awal | Anda **klasifikasikan** (salah catat / uang nyata) — Bab {{ref:8.7}} |
| Pembayaran lama tanpa akun / rekening diragukan | Anda **kaitkan/konfirmasi** dengan bukti — Bab {{ref:8.8}} |
| Rekonsiliasi final tapi ada koreksi | Anda **buka kembali** (periode terakhir) |
| Bulan sudah ditutup | Anda **buka kembali** periode terakhir, atau koreksi bertanggal hari ini |
| Pembayaran peserta dari website ditolak (butir di lonceng: *pengecualian integrasi*) | Perbaiki penyebabnya lalu **Proses ulang**, atau **Tandai selesai** beserta alasan — Bab {{ref:29}} |
<!--/role-->
<!--role:ADMIN-->
Siklus operasional dilakukan Staf Administrasi Keuangan dan Finance Manager; Administrator **menyiapkan dan menjaga** fondasinya. Ringkasnya:

| # | Langkah | Siapa | Bab |
|---|---|---|---|
| 1 | Pasang sistem, buat akun Administrator, aktifkan 2FA, simpan kode pemulihan | Administrator | {{ref:1}} |
| 2 | Tambah pengguna dan tetapkan peran (least privilege) | Administrator | {{ref:16}} |
| 3 | Isi identitas lembaga, logo, cap, tanda tangan, rekening bank, format nomor | Administrator | {{ref:17}} |
| 4 | Siapkan bagan akun, akun kas/bank, dan **saldo awal** | Administrator | {{ref:18}} |
| 5 | Atur profil pajak (rezim, tarif) dan periksa saklar status PKP | Administrator | {{ref:19}} |
| 6 | (Bila ada) siapkan penerimaan pembayaran peserta dari website — akun "Midtrans (dalam penyelesaian)", penomoran terkonfirmasi, logo/cap/tanda tangan tersimpan — lalu buat kredensial integrasi, akun penerima, dan tanggal go-live | Administrator | {{ref:20.6}} |
| 7 | Siklus bulanan: invoice → pembayaran → pengeluaran → rekonsiliasi → laporan → tutup buku | Staf Administrasi Keuangan + Finance Manager | {{ref:22}} |
| 8 | Pantau audit log, "Foto berubah!", "KAS TIDAK COCOK", dan keamanan akun | Administrator | {{ref:21}} |

## Skenario yang menjadi tugas Administrator

| Kejadian | Penanganan |
|---|---|
| Pengguna lupa password / akun terkunci | Pengaturan → Pengguna → **Reset password** (pengguna wajib menggantinya saat masuk) |
| Pengguna kehilangan ponsel dan kode pemulihan | **Reset 2FA** (Administrator lain bila yang terkunci adalah Administrator) |
| Karyawan keluar | **Nonaktifkan** pengguna (sesi berakhir); jangan menghapus — riwayat tetap utuh |
| Salah saldo awal / akun kas baru | Pengaturan → Keuangan (sebelum ada transaksi atau pada periode yang belum ditutup) |
| Format nomor invoice perlu diubah | Pengaturan → Penomoran invoice |
| Kredensial integrasi bocor | Pengaturan → Integrasi → **Cabut** / rotasi rahasia |
| Pembayaran peserta dari website ditolak (akun penerima, go-live, penomoran, atau saldo awal akun belum benar) | Perbaiki di Pengaturan → Integrasi / Penomoran / Keuangan, lalu **Proses ulang** di Pengecualian integrasi (Bab {{ref:29}}) |
| "Foto berubah!" atau "KAS TIDAK COCOK" | Periksa Audit Log segera; jangan menutup buku sebelum jelas |
<!--/role-->

---

# Lampiran B — Rutinitas Kerja

<!--role:STAFF-->
| Kapan | Kegiatan |
|---|---|
| **Harian** | Cek lonceng dan pop-up notifikasi desktop bila diaktifkan (invoice dikembalikan, jatuh tempo). Input invoice baru & ajukan. Catat pembayaran yang masuk (isi referensi). Catat pengeluaran dengan bukti. Tindak lanjuti draft yang dikembalikan. |
| **Mingguan** | Tinjau *Daftar Piutang* dan *Invoice Jatuh Tempo*; tagih pelanggan. Pastikan tidak ada pengajuan menggantung. Rapikan pelanggan duplikat/arsip. |
| **Bulanan** | Impor rekening koran tiap akun bank; cocokkan otomatis lalu manual; catat biaya admin/bunga. Lengkapi nomor bukti potong PPh. Siapkan bahan penutupan bulan bagi Finance Manager. |
<!--/role-->
<!--role:FINANCE-->
| Kapan | Kegiatan |
|---|---|
| **Harian** | Lonceng, pop-up notifikasi desktop & Dashboard. Verifikasi/terbitkan atau kembalikan invoice. Setujui/tolak pengeluaran & penerimaan lain. Tangani **Pengecualian integrasi** bila ada (pembayaran peserta dari website yang ditolak). |
| **Mingguan** | Tinjau piutang & jatuh tempo; evaluasi arus kas; cek pengajuan yang tertunda; tinjau *Pembalikan perlu klasifikasi* dan *Pemeriksaan pembayaran* bila ada. |
| **Bulanan** | Finalisasi rekonsiliasi. Jurnal penyesuaian. Setoran pajak. Periksa Laba Rugi, Arus Kas, Neraca (arus kas = neraca). **Tutup buku**. |
| **Tahunan** | Masukan tahun PPh badan bersama akuntan; cetak laporan tahunan (PDF/Excel). |
<!--/role-->
<!--role:ADMIN-->
| Kapan | Kegiatan |
|---|---|
| **Harian** | Tangani permintaan reset password/2FA. Periksa lonceng, pop-up *Akun terkunci*, dan peringatan sistem ("Foto berubah!", "KAS TIDAK COCOK"). |
| **Mingguan** | Tinjau Audit Log: login gagal berulang, perubahan peran, reset 2FA, perubahan pengaturan. Pastikan tidak ada akun yang tidak seharusnya aktif. |
| **Bulanan** | Pastikan bulan yang sudah selesai ditutup Finance Manager. Tinjau daftar pengguna (peran masih sesuai, akun mantan karyawan nonaktif). Uji bahwa cadangan basis data dapat dipulihkan (lihat runbook staging/produksi). |
| **Berkala** | Putar rahasia integrasi sesuai kebijakan; pastikan checklist kesiapan penerimaan pembayaran peserta (Pengaturan → Integrasi) tetap hijau. Pastikan ada minimal **dua** Administrator dan semua Administrator & Finance Manager memakai 2FA dengan kode pemulihan tersimpan. Tinjau profil pajak bila ada perubahan regulasi. |
<!--/role-->

---

# Lampiran C — Matriks Hak Akses

✔ = boleh · ✘ = tidak ada tombol/ditolak sistem.

| Fitur | Staf Administrasi Keuangan | Finance Manager | Administrator |
|---|:-:|:-:|:-:|
| Dashboard | ✘ | ✔ | ✔ |
| Lihat daftar & detail invoice | ✔ | ✔ | ✔ |
| Buat / ubah / hapus draft | ✔ (milik sendiri) | ✔ | ✔ |
| Harga satuan, baris bebas, diskon | ✔ | ✔ | ✔ |
| Ajukan / tarik kembali pengajuan | ✔ (milik sendiri) | — | ✔ |
| Setujui & terbitkan, kembalikan | ✘ | ✔ | ✔ |
| Batalkan invoice terbit | ✘ | ✔ | ✔ |
| Duplikasi invoice | ✔ | ✔ | ✔ |
| PDF draft / PDF invoice terbit / riwayat | ✔ | ✔ | ✔ |
| Catat pembayaran | ✔ | ✔ | ✔ |
| Balikkan pembayaran | ✘ | ✔ | ✔ |
| Refund pembayaran (uang dikembalikan ke pelanggan) | ✘ | ✔ | ✔ |
| Pelanggan: lihat, tambah, ubah, arsipkan | ✔ | ✔ | ✔ |
| Produk: lihat, tambah, ubah, arsipkan | ✔ | ✔ | ✔ |
| Catat pengeluaran | ✔ (diajukan) | ✔ (langsung berlaku) | ✔ (langsung berlaku) |
| Lihat pengeluaran | milik sendiri | semua | semua |
| Setujui / tolak pengeluaran | ✘ | ✔ | ✔ |
| Balikkan pengeluaran, transfer, jurnal | ✘ | ✔ | ✔ |
| Kas & Bank: lihat saldo & buku kas | ✔ | ✔ | ✔ |
| Transfer antar akun | ✔ | ✔ | ✔ |
| Penerimaan lain | ✔ (diajukan) | ✔ (langsung berlaku) | ✔ (langsung berlaku) |
| Penerimaan non-operasional (modal, prive, pinjaman, aset) | ✘ | ✔ | ✔ |
| Pemeriksaan pembayaran lama: lihat | ✔ | ✔ | ✔ |
| Pemeriksaan pembayaran lama: kaitkan akun, konfirmasi; klasifikasi pembalikan | ✘ | ✔ | ✔ |
| Pemeriksaan pembayaran lama: tandai **data uji**, buka kembali penandaan | ✘ | ✔ | ✔ |
| Jurnal: lihat | ✔ | ✔ | ✔ |
| Jurnal manual | ✘ | ✔ | ✔ |
| Rekonsiliasi: impor, cocokkan, hapus draft | ✔ | ✔ | ✔ |
| Rekonsiliasi: catat dari mutasi | ✔ (diajukan) | ✔ (langsung) | ✔ (langsung) |
| Rekonsiliasi: finalisasi / buka kembali | ✘ | ✔ | ✔ |
| Laporan operasional | ✔ | ✔ | ✔ |
| Laporan keuangan (lihat & ekspor) | ✔ | ✔ | ✔ |
| Pajak: lihat; isi nomor bukti potong | ✔ | ✔ | ✔ |
| Pajak: setoran, masukan tahun, jurnal PPh | ✘ | ✔ | ✔ |
| Pajak: profil | ✘ | ✘ | ✔ |
| Tutup buku / buka kembali | ✘ | ✔ | ✔ |
| Pengaturan: lihat | ✔ | ✔ | ✔ |
| Pengaturan: ubah (perusahaan, rekening, penomoran, pajak), bagan akun, akun kas & saldo awal | ✘ | ✘ | ✔ |
| Pengguna (tambah, peran, reset password/2FA, nonaktifkan) | ✘ | ✘ | ✔ |
| Integrasi (kredensial mesin-ke-mesin; akun penerima & go-live) | ✘ | ✘ | ✔ |
| Pengecualian integrasi: lihat, **Proses ulang**, **Tandai selesai** | ✘ | ✔ | ✔ |
| Audit log | ✘ | ✘ | ✔ |
| 2FA | sukarela | **wajib** | **wajib** |
| Notifikasi desktop: aktifkan di perangkat sendiri, pilih jenis | ✔ | ✔ | ✔ |
| Jenis notifikasi yang tersedia | dikembalikan/terbit, disetujui/ditolak, jatuh tempo | invoice menunggu verifikasi, pengeluaran menunggu persetujuan, pengecualian integrasi, jatuh tempo | semua jenis + akun terkunci |
| Mengaktifkan fitur di server (kunci VAPID) | ✘ | ✘ | ✔ (di server) |

> Sumber kebenaran: matriks ini mengikuti `src/lib/permissions.ts`. Bila ada perbedaan antara panduan dan layar, layar (pengaturan terbaru) yang benar; laporkan agar panduan diperbarui.

---

# Lampiran D — Pesan Galat, Penyebab, dan Solusi

| Pesan / gejala | Penyebab | Solusi |
|---|---|---|
| Akun terkunci setelah salah password | 5 kali salah berturut-turut | Tunggu 15 menit, atau minta Administrator |
| “Password tidak boleh memuat nama Anda” | Password mengandung nama/email | Pilih password lain ≥ 12 karakter |
| Kode 2FA selalu salah | Jam ponsel tidak akurat | Aktifkan waktu otomatis; atau pakai kode pemulihan |
| “Pelanggan … sudah ada” | Nama & kota sama persis | Pakai pelanggan yang sudah ada |
| “Ada pelanggan dengan identitas mirip” | Nama sama, kota beda | Konfirmasi bila memang berbeda; batal bila sama |
| Tombol **Simpan jurnal** nonaktif | Debit ≠ kredit | Samakan total debit dan kredit |
| “Anda tidak berwenang memberi diskon / mengubah harga” | Izin peran | Hubungi Finance Manager |
| “Invoice sedang menunggu verifikasi dan terkunci” | Sudah diajukan | **Tarik kembali** pengajuan bila perlu mengubah |
| “Draft ini baru saja diubah oleh pengguna/tab lain” | Dua tab membuka draft yang sama | Muat ulang halaman |
| “Hanya draft yang dapat dihapus. Invoice terbit harus dibatalkan.” | Invoice sudah bernomor | Finance Manager membatalkan |
| “Invoice ini memiliki pembayaran tercatat. Balikkan seluruh pembayaran …” | Membatalkan invoice yang sudah dibayar | Balikkan pembayaran dulu |
| “Invoice ini sudah lunas” | Tidak ada sisa tagihan | Periksa pembayaran ganda; balikkan bila salah |
| Pembayaran ditolak: melebihi sisa | Nominal > sisa tagihan | Isi sesuai sisa yang tertera |
| “Pembayaran serupa sudah tercatat” | Ada pembayaran aktif yang mirip pada invoice yang sama | Periksa lewat **Lihat pembayaran sebelumnya**; bila sama, batalkan; bila memang terpisah, pilih “Tetap catat…” dan isi alasan |
| “ID permintaan ini sudah dipakai untuk pembayaran lain” | Isian diubah setelah pengiriman yang terputus (mungkin sudah tersimpan) | Periksa daftar pembayaran invoice; bila belum ada, tutup dialog dan catat ulang dari awal |
| “Akun penampung "…": hanya kategori 4-2100 (uang masuk) atau 6-1800 (uang keluar) untuk selisih pencairan (keputusan CEO #145). Pilih kategori itu, atau pilih akun kas/bank lain.” (di bawah *Kategori*; di bawah *Dibayar dari* / *Akun kas/bank* tampil pesan pendamping: “"…" adalah akun penampung payment gateway: entri manual hanya untuk selisih pencairan (4-2100 masuk / 6-1800 keluar; keputusan CEO #145). Pilih akun kas/bank lain, atau catat uang antar-rekening lewat Transfer.”) | Entri kas (pengeluaran, penerimaan, setoran pajak, pembayaran tagihan pemasok, atau entri dari mutasi bank) dicatat pada akun Midtrans ("Midtrans (dalam penyelesaian)", akun penampung payment gateway) dengan kategori selain 4-2100 (masuk) atau 6-1800 (keluar) | Pilih kategori selisih pencairan (4-2100 uang masuk; 6-1800 uang keluar), atau pilih rekening bank/kas yang sebenarnya menerima atau membayar. Uang antar-rekening dicatat lewat **Transfer**, bukan entri kas. Salah catat: minta Finance Manager membalikkan entri itu, lalu catat ulang pada kategori yang benar (Koreksi kategori pada akun ini ditolak) |
| “Pada akun penampung 6-1800 hanya untuk uang keluar (keputusan CEO #145).” (di bawah *Arah*; 4-2100 hanya untuk uang masuk) | Kategori selisih pencairan dipilih dengan arah terbalik pada akun Midtrans | Samakan arah: 4-2100 = masuk (selisih lebih), 6-1800 = keluar (selisih kurang) |
| “"…" adalah akun penampung payment gateway: hanya invoice asal website yang boleh dicatat pembayarannya ke sini (keputusan CEO #145). Pilih rekening bank tempat uang benar-benar masuk.” (di bawah *Diterima di*) | Pembayaran manual pada invoice yang dibuat di sistem ini dicatat ke akun Midtrans; akun itu hanya untuk invoice asal website | Pilih rekening bank atau kas tempat uang benar-benar masuk. Pelunasan manual peserta **website** pada invoice pesanannya tetap boleh ke akun Midtrans |
| “"…" adalah akun penampung payment gateway: refund invoice yang dibuat di sistem ini tidak boleh dibayar dari sini (keputusan CEO #155, melengkapi #145). Pilih akun asal pembayaran ("…") atau rekening lain yang benar-benar mengeluarkan uang.” (di bawah *Dibayar dari* pada dialog Refund; bila akun asal pembayaran tidak diketahui, kalimat terakhirnya: “Pilih rekening kas/bank yang benar-benar mengeluarkan uang.”) | Refund invoice yang dibuat di sistem ini dibayar keluar dari akun Midtrans; refund dari akun itu hanya untuk invoice asal website (mis. refund peserta web yang dipotong Midtrans) | Ganti *Dibayar dari* dengan akun asal pembayaran atau rekening bank/kas lain yang benar-benar mengeluarkan uang, lalu **Simpan** lagi; tidak ada refund yang tersimpan sebelumnya. Refund invoice **website** dari akun Midtrans tetap boleh; refund **PPh saja**, Batalkan refund, dan pembalikan pembayaran tidak terkena |
| “Akun "…" adalah akun penampung payment gateway (keputusan CEO #108): Down Payment (DP) yang dibukukan saat invoice diterbitkan hanya boleh pada invoice asal website … Ganti akun penerima DP pada draft invoice: staf lewat Edit draft; bila invoice sedang diajukan, Finance Manager memakai Kembalikan ke staff agar staf menggantinya.” (di dalam dialog **Ajukan untuk verifikasi** atau **Setujui & terbitkan invoice**, atau toast saat menyimpan dan mengajukan; tanpa pesan di bawah kolom DP) | *Diterima di* pada DP draft invoice adalah akun Midtrans, padahal invoicenya dibuat di sistem ini | Staf: **Edit draft**, ganti akun penerima DP ke rekening bank tempat uang benar-benar masuk, lalu ajukan lagi. Finance Manager: **Kembalikan ke staff** agar staf menggantinya. Invoice tetap draft dan nomornya belum terpakai |
| Tombol **Aktifkan notifikasi desktop** nonaktif | Izin notifikasi diblokir di peramban, peramban tidak mendukung, alamat bukan HTTPS, atau fitur belum aktif di server | Ikon gembok → Pengaturan situs → Notifikasi → Izinkan, muat ulang; pakai Chrome/Edge/Firefox/Safari terbaru lewat HTTPS; bila halaman menyebut “belum diaktifkan di server”, minta Administrator |
| “Layanan push peramban ini tidak dikenali” | Peramban memakai layanan push yang tidak didukung | Pakai Chrome, Edge, Firefox, atau Safari |
| “Layanan push belum menerima kiriman” (uji kirim) | Layanan push peramban sedang tidak dapat dihubungi dari server | Tunggu; server mencoba ulang otomatis. Bila tetap tidak muncul, matikan lalu aktifkan ulang di perangkat ini |
| “Layanan push menyatakan perangkat ini sudah tidak berlaku, sehingga dihapus” | Izin dicabut atau data peramban dihapus | Klik **Aktifkan notifikasi desktop** untuk mendaftarkan ulang |
| “Terlalu sering mengirim uji” | Lebih dari 3 notifikasi uji dalam semenit | Tunggu sebentar lalu coba lagi |
| “Baris ini sudah punya pengajuan yang menunggu persetujuan” (Catat dari mutasi) | Baris mutasi itu sudah diajukan (oleh Anda atau rekan) | Tunggu keputusan Finance Manager; jangan mengajukan lagi. Bila salah, batalkan pengajuannya di menu Pengeluaran |
| “Baris ini sudah punya entri kas yang berlaku … belum dicocokkan” | Entri dari mutasi sudah berlaku tetapi pencocokannya dilepas | Klik **Cocokkan** untuk menautkannya (jangan mencatat ulang) atau minta pembalikan |
| Finalisasi ditahan: “entri kas yang dibuat dari mutasi … belum dicocokkan” | Ada entri berlaku dari mutasi yang belum tertaut ke barisnya | Cocokkan ke barisnya, atau Finance Manager membalikkan entri itu |
| “Ada transaksi buku serupa yang belum dicocokkan” (Catat dari mutasi) | Ada transaksi bernominal sama, tanggal ± 7 hari, belum tercocok | Periksa kandidat; bila sama, **Cocokkan baris ini ke transaksi tersebut**; bila memang berbeda, **Tetap catat…** dengan alasan |
| “Baris ini punya pengajuan yang menunggu persetujuan … Selesaikan dulu” (Cocokkan) | Pengajuan dari mutasi pada baris itu belum diputuskan | Finance Manager menyetujui/menolak, atau pencatat membatalkan; baru cocokkan baris dengan transaksi lain |
| Finalisasi ditahan: “… pengajuan dari mutasi … masih menunggu persetujuan” | Ada pengajuan menunggu pada baris rekening koran ini | Putuskan pengajuannya (setujui/tolak/batalkan) |
| “Pengajuan belum dapat disetujui karena … Periksa rekonsiliasi atau tolak pengajuan ini.” | Saat persetujuan, baris tidak dapat dicocokkan (sudah dicocokkan transaksi lain, rekening koran sudah final, atau barisnya sudah tidak ada) | Persetujuan **dibatalkan** dan pengajuan tetap menunggu: periksa rekonsiliasi lalu setujui ulang, atau **tolak** pengajuan |
| “Entri ini dibuat dari baris mutasi … dan hanya dapat dicocokkan ke baris asalnya” | Mencoba mencocokkan entri dari mutasi ke baris lain | Cocokkan ke baris asalnya |
| “Entri kas / Pembayaran / Transfer ini sudah dicocokkan dengan mutasi bank … Membaliknya langsung membuat saldo buku menyimpang” (Balikkan) | Mencoba membalik item yang sudah tercocok (draft maupun final) | Salah kategori → **Koreksi** (draft, periode mencakup hari ini); uang dikembalikan → **Refund** pada pembayaran invoice (entri kas/transfer: transaksi baru); salah cocok/catat → **Lepas** (final: **Buka kembali** dulu), baru balikkan |
| “Draft tidak dapat dihapus … Arsipkan draft” | Ada entri kas terikat ke barisnya | Klik **Arsipkan draft**, isi alasan |
| “Koreksi belum tersedia untuk rekening koran periode …” | Periode rekening koran tidak mencakup hari ini (pembalik & pengganti bertanggal hari ini) | Tidak ada yang berubah. **Jangan membalik manual**; catat sebagai temuan untuk Finance Manager (penanganan periode lampau menyusul) |
| “Koreksi tidak dapat dilakukan: Buku sudah ditutup …” | Tanggal entri/pembalikan jatuh pada periode tertutup | Tidak ada yang berubah. Buka kembali periode di Tutup Buku bila memang perlu, lalu ulangi |
| “Baris ini sudah berubah sejak Anda membukanya (mis. sudah dikoreksi pengguna lain). Muat ulang halaman …” (Koreksi) | Rekan Anda sudah mengoreksi baris yang sama sejak halaman Anda dimuat | Tidak ada yang berubah. Muat ulang, periksa kategori terkini, lalu putuskan apakah Koreksi masih diperlukan |
| “Refund melebihi uang yang dapat dikembalikan …” / “PPh dipotong yang dibatalkan melebihi sisa …” | Nominal refund (kumulatif) melebihi pembayaran asal | Isi nominal sesuai sisa yang ditampilkan di dialog |
| “Refund serupa sudah tercatat …” | Refund bernominal sama dengan referensi (atau tanggal) yang sama sudah ada pada pembayaran itu | Periksa daftar pembayaran invoice; bila berbeda (mis. tahap kedua), pilih “Tetap catat sebagai refund terpisah” dan isi alasan |
| “Pembayaran ini sudah di-refund … tidak dapat dibalikkan” / “Pembayaran ini sudah dibalikkan; tidak dapat di-refund” | Ada refund yang masih berlaku (atau pembayaran sudah dibalik): keduanya saling meniadakan untuk satu pembayaran | Refund sisanya, atau **Batalkan refund** yang salah catat lebih dulu; pembayaran yang sudah dibalik tidak perlu di-refund |
| “Refund ini sudah pernah dibalikkan.” | Refund itu sudah dibatalkan | Tidak ada tindakan; catat refund baru bila perlu |
| “Invoice … sudah dibatalkan; refund-nya tidak dapat dibalikkan …” | Refund penuh yang membatalkan invoice | Terbitkan draft pengganti bila program berlanjut |
| “Refund ini tidak dapat dibalikkan: total dibayar akan menjadi … melebihi tagihan …” | Pelanggan sudah membayar ulang setelah refund | Balikkan pembayaran yang berlebih lebih dulu |
| “Refund ini sudah dicocokkan dengan mutasi bank …” (Batalkan refund) | Refund tercocok ke mutasi pengembalian | **Lepas** pencocokan (final: **Buka kembali** dulu), lalu batalkan; bila pengembalian memang terjadi di bank, jangan dibatalkan |
| “Invoice belum dapat dibatalkan: setelah refund ini masih ada … yang tercatat dibayar” | Mencentang “batalkan invoice” tetapi refund belum mengosongkan pembayaran (mis. PPh dipotong belum ikut dibatalkan) | Tidak ada refund yang tersimpan. Refund penuh (uang + PPh) atau lepas centang pembatalan |
| “Invoice ini masih memiliki pembayaran tercatat. Refund atau balikkan seluruh pembayaran terlebih dahulu …” | Membatalkan invoice yang masih punya pembayaran aktif | Refund (uang dikembalikan) atau balikkan (salah catat) pembayaran lebih dulu |
| “Baris mutasi ini sudah diproses pengguna lain. Muat ulang …” / “… sudah dicocokkan penuh — kemungkinan sudah diproses pengguna lain” | Dua pengguna memproses baris yang sama hampir bersamaan; satu sudah menyelesaikannya | Muat ulang halaman dan periksa entri/pencocokan yang sudah ada; jangan mencatat ulang |
| Peringatan kuning “… pembalikan … membalik transaksi yang sudah dicocokkan dengan mutasi bank” | Ada pembalik atas transaksi yang sudah tercocok (data lama) | Periksa apakah uang benar-benar kembali (refund). Tidak menghalangi finalisasi |
| “Transfer serupa sudah tercatat …” | Ada transfer aktif dengan akun asal, tujuan, dan nominal sama (referensi sama, atau tanggal sama bila referensi kosong) | Periksa transfer sebelumnya; bila sama, tutup dialog. Bila memang terpisah, **Tetap catat sebagai transfer terpisah** + alasan |
| “NTPN / ID billing ini sudah tercatat …” / “Setoran serupa sudah tercatat …” | NTPN sama, atau jenis + masa + nominal + tanggal sama dengan setoran pajak aktif | Periksa setoran sebelumnya; bila sama, tutup dialog. Bila memang terpisah, **Tetap catat sebagai setoran terpisah** + alasan |
| “ID permintaan ini sudah dipakai untuk transfer/setoran lain” | Isian diubah setelah pengiriman yang terputus (mungkin sudah tersimpan) | Periksa daftar transfer/setoran; bila belum ada, tutup dialog dan catat ulang dari awal |
| “Entri serupa sudah tercatat …” / “Nomor bukti ini sudah tercatat …” (pengeluaran/penerimaan) | Ada entri aktif pada akun, arah, dan nominal sama dengan nomor bukti sama, atau tanggal + kategori + penerima sama | Periksa entri sebelumnya (status menunggu/berlaku); bila sama, tutup dialog. Bila memang terpisah, **Tetap catat sebagai entri terpisah** + alasan |
| “Pengajuan ini sudah dibatalkan oleh pencatat” | Dialog yang terputus mengirim ulang pengajuan yang sudah dibatalkan (di tab/perangkat lain) | Tidak ada entri baru yang dibuat. Bila masih diperlukan, klik **Ajukan lagi dengan isian ini** |
| “Koneksi terputus” saat menyimpan | Jaringan putus; pembayaran mungkin sudah tersimpan | Klik **Periksa status**, atau Simpan lagi (aman) |
| “Lampirkan bukti penerimaan DP (bukti transfer / kuitansi)” | DP diisi pada draft invoice tetapi buktinya belum dilampirkan | Unggah bukti transfer/kuitansi pada kartu rincian DP; draft boleh disimpan dulu tanpa bukti, tetapi tidak dapat diajukan/diterbitkan |
| “Penerimaan lain dengan uang yang sama sudah tercatat …” / “… sudah dibukukan sebagai DP invoice …” / “Pembayaran serupa … sudah ada pada penerimaan lain” | Uang yang sama (rekening, nominal setelah PPh, tanggal ±7 hari) sudah tercatat lewat pintu lain: DP, pembayaran invoice, atau penerimaan lain | Periksa catatan yang ditampilkan; bila sama, tutup dialog. Bila memang berbeda, pilih **Tetap catat sebagai … terpisah** dan tulis alasan |
| “Jurnal serupa sudah tercatat …” / “ID permintaan ini sudah dipakai untuk jurnal lain” | Jurnal dengan isi baris yang sama (±7 hari) atau referensi + nilai yang sama sudah ada; atau isian diubah setelah pengiriman terputus | Periksa jurnal sebelumnya; bila sama, tutup dialog. Bila memang terpisah, pilih **Tetap catat sebagai jurnal terpisah** dan tulis alasan |
| Bukti wajib | Pengeluaran > Rp 1.000.000 | Lampirkan nota |
| “Anda tidak dapat menyetujui entri yang Anda catat sendiri” | Pemisahan tugas | Minta Finance Manager lain |
| “Hanya entri yang sudah berlaku yang dapat dibalikkan” | Entri masih menunggu atau ditolak | Batalkan pengajuan / catat ulang |
| “Entri ini sudah pernah dibalikkan” | Pembalikan ganda | Tidak perlu tindakan |
| “Akun asal dan tujuan harus berbeda” | Transfer ke akun yang sama | Pilih akun lain |
| “Berkas CSV bermasalah” | Format tanggal/angka tidak cocok | Ubah **Format tanggal/angka**, **Terapkan pemetaan** |
| Impor nonaktif, “saldo awal + mutasi tidak sama” | CSV tidak lengkap atau saldo salah | Periksa periode, saldo awal/akhir, dan berkas |
| “baris bertanggal di luar periode …” | Mutasi di luar rentang yang dipilih | Perbaiki periode atau CSV |
| Finalisasi nonaktif, “Belum dapat difinalisasi” | Selisih ≠ 0 atau masih ada baris belum cocok | Selesaikan sesuai daftar masalah |
| “Buku sudah ditutup sampai …” | Transaksi bertanggal bulan tertutup | Finance Manager buka kembali periode, atau koreksi bertanggal hari ini |
| “Belum dapat ditutup: …” | Cek HARD gagal | Selesaikan butir bertanda ✘ |
| “Akui peringatan berikut sebelum menutup” | Butir ⚠ belum dicentang | Centang pengakuan bila memang wajar |
| “Foto berubah!” | Angka periode tertutup berubah di luar prosedur | Hubungi Administrator segera |
| “KAS TIDAK COCOK” | Arus kas ≠ neraca | Hubungi Administrator |
| Menu tidak muncul | Bukan wewenang peran Anda | Normal; lihat Lampiran C |
| Saldo kas negatif (banner merah) | Penerimaan belum dicatat / salah input | Periksa buku kas akun tersebut |
| “Belum ada akun kas/bank” | Administrator belum mengatur | Minta Administrator (Pengaturan → Keuangan) |

<!--role:FINANCE-->

Khusus Finance Manager (pemeriksaan pembayaran lama dan pembalikan):

| Pesan / gejala | Penyebab | Solusi |
|---|---|---|
| “Pengaitan ditahan: …” (Alokasikan) | Akun tujuan saldo awalnya sesudah tanggal pembayaran, periode sudah ditutup, rekonsiliasi FINAL memuat tanggal itu, akun nonaktif, sudah berakun, atau — untuk pembayaran invoice yang dibuat di sistem ini — akun tujuan adalah akun penampung payment gateway (keputusan CEO #145; penahan `CLEARING_ACCOUNT_PAYMENT_NOT_WEB`) | Tidak ada tombol timpa. Selesaikan lewat jalur resmi (buka kembali periode/rekonsiliasi, atau pilih akun tujuan lain), lalu ulangi |
| “Keadaan berubah sejak pratinjau …” | Bukti berubah (mis. rekening koran baru diimpor) atau rekan sudah mengaitkan | Muat ulang pratinjau, periksa lagi, lalu simpan |
| “Butir ini sudah dikonfirmasi.” / “… tidak berlaku” | Konfirmasi yang sama sudah ada, atau jenisnya tidak cocok dengan keadaan pembayaran | Tidak ada tindakan; pilih jenis konfirmasi yang sesuai |
| “Pembalikan ini tidak perlu diklasifikasikan …” | Pembayaran asalnya tidak mendahului saldo awal (buku menghitung keduanya), atau pembaliknya sendiri sebelum saldo awal | Tidak ada tindakan; bila angka harian menyimpang, bandingkan per tanggal dengan mutasi bank (alat diagnosa) |
| “Perubahan dikunci: buku sudah ditutup / rekonsiliasi FINAL memuat tanggal pembalik” | Mengubah klasifikasi pada periode yang sudah dibekukan | Buka kembali periode atau rekonsiliasi lewat jalur resminya, lalu ulangi |
<!--/role-->
<!--role:FINANCE,ADMIN-->

Khusus pembayaran peserta dari website (menu **Pengecualian integrasi**, Bab {{ref:29}}):

| Pesan / gejala | Penyebab | Solusi |
|---|---|---|
| “Belum berhasil (BOOKS_CLOSED): Buku sudah ditutup sampai …” | Tanggal bayar peserta jatuh pada periode yang sudah ditutup | Buka kembali periode terakhir di Tutup Buku, klik **Proses ulang**, lalu tutup lagi; atau tangani manual dan **Tandai selesai** |
| “… (NUMBERING_NOT_CONFIRMED): Nomor awal invoice belum dikonfirmasi …” | Administrator belum mengonfirmasi penomoran | Administrator: Pengaturan → Penomoran invoice; lalu **Proses ulang** |
| “… (INVOICE_NUMBER_COLLISION): Nomor invoice berikutnya (…) sudah dipakai invoice lain …” | Nomor berikutnya menurut pengaturan penomoran sama dengan nomor invoice yang sudah ada (mis. penghitung mulai lagi dari 1 di pergantian tahun/bulan pada format tanpa tahun/bulan) | Administrator: Pengaturan → Penomoran invoice, naikkan nomor berikutnya atau ubah format; lalu **Proses ulang** |
| “… (ACCOUNT_NOT_CONFIGURED): Akun penerima pembayaran … belum diatur / tidak aktif” | Kredensial belum punya akun penerima atau go-live, atau akunnya nonaktif | Administrator: Pengaturan → Integrasi (**Ubah**); lalu **Proses ulang** |
| “… (ACCOUNT_NOT_CONFIGURED): Akun "…" bukan akun penampung payment gateway …” | Akun penerima kredensial adalah rekening bank/kas biasa; pembayaran website wajib masuk akun penampung (keputusan CEO #108) | Administrator: Pengaturan → Integrasi → *Akun penampung payment gateway* → **Tetapkan akun penampung** (hanya bila akunnya memang akun Midtrans dalam penyelesaian), atau pilih akun penampung di kredensial (**Ubah**); lalu **Proses ulang** |
| “Akun "…" memakai akun bagan 1-1200 … yang juga dipakai akun kas/bank lain: … Saldo akun penampung akan bercampur …” (saat **Tetapkan akun penampung**, `409`) | Akun Midtrans dipetakan ke akun bagan yang sama dengan rekening bank/kas lain (aktif atau nonaktif); saldonya akan bercampur di buku besar dan neraca (keputusan CEO #108) | Administrator: buat **akun bagan aset lancar baru** (Pengaturan → Keuangan → Bagan akun; mis. `1-1210`, tanpa centang "Dapat dipilih pada pencatatan kas manual"), buat akun kas/bank baru yang memakainya (saldo awal 0), lalu tetapkan akun baru itu |
| “Dipakai akun penampung payment gateway "…": saldo akan bercampur (keputusan CEO #108). Buat akun bagan aset lancar BARU lalu pilih akun itu.” (di bawah pilihan **Akun bagan akun**, saat **Simpan** akun kas/bank baru, `422`) | Akun bagan yang dipilih untuk akun kas/bank baru sudah dipakai akun penampung payment gateway (aktif atau nonaktif); saldonya akan bercampur di buku besar dan neraca (keputusan CEO #108) | Administrator: tambahkan **akun bagan aset lancar baru** (Pengaturan → Keuangan → Bagan akun; tanpa centang "Dapat dipilih pada pencatatan kas manual"), lalu pilih akun bagan itu untuk akun kas/bank yang baru |
| “… (ACCOUNT_OPENING_DATE): Tanggal pembayaran … sama dengan atau sebelum saldo awal akun penerima …” | Saldo awal akun penerima bertanggal sama atau lebih akhir dari tanggal bayar | Administrator memeriksa tanggal saldo awal akun; koreksi bila keliru, lalu **Proses ulang** |
| “… (OVERPAYMENT): Pembayaran … melebihi sisa tagihan [setelah nota kredit] …” | Nominal melebihi sisa invoice setelah nota kredit (mis. pembayaran ganda) | Refund atau penyesuaian manual; lalu **Tandai selesai** beserta alasan |
| “… (PROGRAM_PERIOD_REQUIRED): Invoice bertanggal … wajib berperiode pelaksanaan program …” | Era buku akrual: pesanan tanpa jadwal yang dapat dipakai (kosong, satu tanggal, atau > 366 hari) dan produk belum "diakui saat terbit" | Website memperbaiki jadwal dan mengirim ulang; atau Administrator/Finance Manager menandai produk `WEB-<id>` "Bukan program — diakui saat invoice terbit" (Produk → Pengakuan pendapatan), lalu **Proses ulang** (Bab {{ref:29}}) |
| “… (PROGRAM_PERIOD_INVALID): Jadwal program terbalik …” | Tanggal selesai sebelum tanggal mulai | Website memperbaiki jadwal dan mengirim ulang; atau **Tandai selesai** beserta alasan |
| “… (SETTLED_BY_CREDIT_NOTE): Sisa tagihan invoice ini sudah habis oleh nota kredit …” | Nota kredit terbit menghabiskan sisa yang dapat dibayar | Finance Manager membatalkan nota kredit yang keliru lalu **Proses ulang**; bila benar, refund uang peserta lalu **Tandai selesai** |
| “… (FRAUD_NOT_ACCEPTED): Status transaksi capture dengan fraudStatus … tidak dicatat” | Pembayaran kartu berstatus *capture* tetapi fraud status dari Midtrans bukan *accept* (atau tidak dikirim); uang belum pasti diterima (keputusan CEO #113) | Jangan dicatat manual dulu. Periksa di dasbor Midtrans; bila sudah disetujui, minta website mengirim ulang dengan status terbaru (barisnya menutup sendiri); bila ditolak/batal, **Tandai selesai** beserta alasan. **Proses ulang** tidak membantu |
| “… (TAX_PROFILE_MISMATCH): Pengaturan perusahaan menandai lembaga sebagai PKP …” | Profil pajak perusahaan tercentang PKP, sedangkan invoice website diterbitkan tanpa PPN (keputusan CEO #110) | Administrator: Pajak → Ubah profil pajak; bila lembaga memang bukan PKP, hilangkan centang lalu **Proses ulang**. Bila sudah PKP: jangan ubah profil; tangani manual, **Tandai selesai**, dan minta keputusan baru |
| “Kredensial integrasi … sudah dicabut, sehingga pembayaran ini tidak dapat diproses ulang …” | Kredensial pengirim sudah dicabut | **Tandai selesai** beserta alasan (catat manual dulu bila uang perlu dibukukan) |
| “Pengecualian ini sudah diproses / ditandai selesai …” | Rekan lain sudah menanganinya | Muat ulang daftar; tidak ada tindakan |
| “Pembayaran ini ternyata sudah tercatat sebelumnya; pengecualian ditutup” | Website sempat mengirim ulang dan berhasil | Tidak ada tindakan; pembayaran tidak dicatat dua kali |
| “Isi permintaan yang tersimpan tidak lagi dapat dibaca …” | Data tersimpan tidak sesuai bentuk yang berlaku | Minta website mengirim ulang pembayaran itu, atau **Tandai selesai** beserta alasan |
| “Belum dapat ditutup: Tidak ada pengecualian integrasi menunggu penanganan bertanggal ≤ akhir bulan (N pengecualian integrasi OPEN …)” | Masih ada pengecualian terbuka bertanggal bayar sampai akhir bulan yang ditutup (butir wajib, keputusan #123); tidak dapat diakui | Buka **Pengecualian integrasi**: **Proses ulang**, atau **Tandai selesai** beserta alasan; lalu tutup buku lagi |
| “Akui peringatan berikut sebelum menutup: Tidak ada pembayaran web SELISIH atau belum dicocokkan > 2 hari yang belum ditinjau …” | Ada pembayaran web selisih / belum dicocokkan lebih dari 2 hari bertanggal bayar sampai akhir bulan yang belum diberi catatan tinjauan | Buka **Pencocokan settlement**, telusuri lalu beri **catatan tinjauan** (atau impor laporan terbaru); baru akui bila memang wajar |
<!--/role-->

<!--role:ADMIN-->

Khusus Administrator (akun penampung payment gateway):

| Pesan / gejala | Penyebab | Solusi |
|---|---|---|
| “Akun penampung payment gateway: saldo awal tidak dapat diubah (keputusan CEO #145). Kembalikan ke Rp …; nama, catatan, dan status aktif tetap boleh diubah.” (di bawah *Saldo awal*; untuk tanggal: “… tanggal saldo awal tidak dapat diubah … Kembalikan ke …”, di bawah *Tanggal saldo awal*) | Dialog *Edit akun kas/bank* menyimpan saldo awal atau tanggal saldo awal yang berbeda dari yang tersimpan pada akun Midtrans yang sudah ditetapkan sebagai akun penampung | Kembalikan isian ke nilai yang tertera; nama, catatan, default, dan status aktif tetap dapat disimpan. Bila saldo awal memang keliru: **Cabut penanda** lebih dulu (Pengaturan → Integrasi; ditolak selama kredensial aktif memakai akun itu; akun yang sudah berjejak tidak dapat ditetapkan ulang), putuskan bersama Finance Manager dan akuntan (Bab {{ref:18.2}}) |
<!--/role-->

## FAQ

**Mengapa pengeluaran saya belum mengurangi saldo?** Masih *Menunggu persetujuan*. Saldo berubah setelah Finance Manager menyetujui.

**Bolehkah mengedit pembayaran yang salah?** Tidak. Finance Manager membalikkannya, lalu Anda mencatat ulang.

**Kenapa nomor invoice meloncat?** Nomor dialokasikan saat diterbitkan, tidak pernah dipakai ulang; invoice batal tetap memakai nomornya.

**Apakah dashboard dan laporan boleh dijumlahkan (invoice + kas)?** Tidak. Penerbitan dan pembayaran adalah dua ukuran berbeda.

**Mengapa “Pembayaran Invoice” di dashboard berbeda dari “Dihitung sebagai kas” dan dari buku kas?** “Pembayaran Invoice” adalah **riwayat** (semua baris, termasuk pembalikan dan refund). “Dihitung sebagai kas” hanya bagian yang dihitung buku: pembayaran sebelum saldo awal akun, yang belum berakun, dan pembalikan salah catat **tidak** dihitung. Sebabnya tercantum di dashboard dan di ringkasan Rekap Pembayaran. Untuk membandingkan dengan buku kas, pakai baris *Penerimaan dari invoice* pada Arus Kas — bukan saldo atau seluruh mutasi rekening.

**Mengapa laporan keuangan tidak memasukkan piutang?** Sistem berbasis kas: pendapatan diakui saat uang masuk.

**Bagaimana jika pelanggan membayar dua kali?** Catat sesuai kenyataan hanya sampai sisa tagihan; kelebihan tidak dapat dicatat pada invoice. Bahas pengembalian dengan Finance Manager.

<!--role:STAFF,FINANCE-->
**Bagaimana jika pembayaran terlanjur tercatat dua kali?** Minta Finance Manager membalikkan salah satunya (Bab {{ref:6.6}}). Pembayaran yang dibalik tidak dihitung lagi sebagai “serupa”.
<!--/role-->
<!--role:ADMIN-->
**Bagaimana jika pembayaran terlanjur tercatat dua kali?** Finance Manager (atau Anda, karena Administrator memiliki seluruh izin operasional) membalikkan salah satunya. Pembayaran yang dibalik tidak dihitung lagi sebagai “serupa”.
<!--/role-->

**Bisakah saya menghapus pelanggan?** Tidak; arsipkan. Riwayat tetap utuh.

**Bagaimana melihat bukti tanpa mengunduh?** Klik **Lihat** pada baris pengeluaran atau pembayaran; bukti terbuka di tab baru. **Unduh** untuk menyimpannya.

**Formulir tertutup sendiri saat saya membatalkan pilih berkas?** Tidak lagi. Membatalkan jendela pilih berkas tidak menutup formulir; hanya tombol Batal, tanda silang, atau tombol Esc yang menutupnya.

**Mengapa pop-up notifikasi desktop tidak muncul?** Periksa berurutan: (1) halaman *Notifikasi desktop* menyatakan perangkat **Aktif**; (2) izin notifikasi situs di peramban = Izinkan; (3) mode "Jangan ganggu"/Fokus di Windows atau macOS tidak menyembunyikannya; (4) peramban masih berjalan; (5) klik **Kirim notifikasi uji**. Pop-up hanya pengingat — daftar pekerjaan yang pasti tetap ada di lonceng.

**Apakah isi pop-up memuat nominal atau alasan?** Tidak. Isinya sengaja singkat (nama pelanggan/pengaju) karena lewat layanan push peramban; rincian dibuka di aplikasi setelah masuk.

<!--role:FINANCE,ADMIN-->
**Pembayaran peserta dari website tidak muncul sebagai invoice. Mengapa?** Buka menu **Pengecualian integrasi** (atau butir merah di lonceng): bila FMS menolak pembayaran itu, alasan dan cara memperbaikinya tertulis di sana (Bab {{ref:29}}). Bila tidak ada di sana, kemungkinannya pembayaran dikirim sebelum tanggal go-live (memang tidak dibuatkan invoice), website belum mengirimnya, atau kiriman salah bentuk — periksa Audit Log (aksi `integration.participant-payment.rejected`) dan tanyakan ke tim website.
<!--/role-->

<!--role:FINANCE,ADMIN-->
**Peserta sudah membayar bulan ini, mengapa pendapatan laporan resmi bulan itu 0?** Laporan resmi memakai basis **akrual**: uang peserta masuk akun Midtrans dan mengurangi piutang, tetapi **pendapatan baru diakui saat program berjalan** (atau saat terbit bagi produk "diakui saat terbit"). Laporan manajemen basis kas menampilkan pendapatan saat uang diterima, sehingga **laba kas dan laba akrual berbeda** pada bulan yang sama. Total jangka panjangnya sama; ini bukan pembayaran yang hilang (Bab {{ref:29}}).
<!--/role-->

**Apakah gambar di panduan sama persis dengan layar saya?** Tata letak sama; data pada gambar adalah data contoh, dan menu/tombol mengikuti peran Anda.

**Mengapa nomor bab di panduan saya berbeda dari panduan peran lain?** Nomor bab disusun per panduan; bagian yang khusus peran lain tidak dimuat.

---

# Lampiran E — Glosarium

| Istilah | Arti |
|---|---|
| **Basis kas** | Pendapatan diakui saat uang diterima, beban saat dibayar |
| **Riwayat pembayaran** | Jumlah semua baris pembayaran invoice menurut tanggal (pembayaran +, pembalikan & refund −); bukan angka buku kas |
| **Data uji — sudah diperiksa** | Penandaan Finance Manager/Administrator bahwa pembayaran percobaan (dibayar → dibalik hari yang sama → invoice dibatalkan, tanpa akun, tanpa refund aktif/pencocokan bank) tidak memindahkan uang. Hanya menutup pemeriksaan; pembukuan tidak berubah; dapat dibuka kembali dengan alasan |
| **Dihitung sebagai kas** | Bagian riwayat pembayaran yang dihitung buku pada saldo rekening (berakun, pada/sesudah saldo awal akun, bukan pembalikan salah catat yang dilewati) |
| **Draft** | Invoice belum bernomor yang masih dapat diubah |
| **Nett Total** | Total akhir invoice setelah diskon, biaya, dan pajak |
| **DP** | Uang muka; dicatat sebagai pembayaran pertama saat invoice terbit |
| **Piutang** | Sisa tagihan invoice terbit yang belum dibayar |
| **Jatuh tempo** | Tanggal batas pembayaran (tanggal invoice + jangka waktu) |
| **Kwitansi** | PDF invoice yang sudah lunas, bertanda LUNAS |
| **Pembalikan** | Baris koreksi bernilai berlawanan; transaksi asli tetap tampil |
| **Berlaku** | Entri yang sudah disetujui dan dihitung dalam saldo/laporan |
| **Menunggu persetujuan** | Entri diajukan, belum memengaruhi saldo |
| **Transfer** | Pemindahan dana antar kas/bank; tidak memengaruhi laba rugi |
| **Jurnal manual** | Jurnal penyesuaian yang dicatat Finance Manager |
| **Rekonsiliasi** | Pencocokan rekening koran dengan buku; target selisih 0 |
| **Transaksi beredar** | Ada di buku tetapi belum muncul di rekening koran |
| **Finalisasi** | Mengunci hasil rekonsiliasi periode |
| **PPh 23 dipotong** | Pajak yang dipotong pelanggan; menjadi kredit pajak lembaga |
| **Bukti potong** | Dokumen pelanggan atas PPh yang dipotong |
| **NTPN** | Nomor Transaksi Penerimaan Negara (bukti setor pajak) |
| **PKP** | Pengusaha Kena Pajak |
| **Tutup buku** | Mengunci transaksi sampai akhir bulan dan menyimpan foto + hash |
| **Hash / foto** | Sidik jari digital neraca saldo penutupan untuk mendeteksi perubahan |
| **2FA / TOTP** | Autentikasi dua langkah dengan kode 6 digit berganti tiap 30 detik |
| **Kode pemulihan** | Kode sekali pakai untuk masuk bila ponsel hilang |
| **Audit log** | Catatan seluruh aksi penting (siapa, kapan, apa) |
| **Notifikasi desktop** | Pop-up di layar komputer (Web Push) saat ada pekerjaan menunggu; diaktifkan sendiri per perangkat, opsional |
| **Perangkat terdaftar** | Peramban di satu komputer yang diizinkan menerima notifikasi desktop; dapat dihapus kapan saja |
<!--role:FINANCE,ADMIN-->
| **Pengecualian integrasi** | Pembayaran peserta dari website yang ditolak aturan pembukuan (mis. buku ditutup) dan menunggu ditangani Finance Manager atau Administrator; datanya tersimpan penuh |
| **Proses ulang** | Menjalankan kembali pemrosesan sebuah pengecualian (invoice terbit dan pembayaran dicatat) setelah penyebabnya diperbaiki |
| **Tandai selesai** | Keputusan bahwa sebuah pengecualian ditangani di luar jalur otomatis; alasan wajib; tidak membukukan apa pun |
| **Akun penerima pembayaran** | Akun kas/bank FMS tempat pembayaran peserta dari website dicatat (mis. "Midtrans (dalam penyelesaian)"); diatur per kredensial integrasi |
| **Go-live** | Tanggal mulai integrasi: pembayaran peserta sebelum tanggal ini tidak dibuatkan invoice |
| **Pengguna sistem** | Pengguna tanpa login milik satu kredensial integrasi (`Integrasi: <nama>`); pelaku invoice dan pembayaran otomatis |
<!--/role-->
