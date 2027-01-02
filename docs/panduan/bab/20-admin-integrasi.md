<!--roles:ADMIN-->
# Bab 20 — Integrasi dengan Sistem Lain

> **Peran:** hanya **Administrator** (Pengaturan → Integrasi). Pembayaran peserta yang ditolak ditangani Finance Manager **dan** Administrator di menu *Pengecualian integrasi* (Bab {{ref:29}}).

Tab **Integrasi** mengelola **kredensial mesin-ke-mesin** untuk sistem lain, misalnya website pendaftaran dan Trilogika Internal Portal/HRIS, yang memanggil FMS secara otomatis. Lapisan ini berupa **fondasi keamanan** — setiap permintaan ditandatangani HMAC, berlaku **sekali** (anti-replay), dibatasi per **scope**, dan tercatat di audit log — ditambah satu fitur bisnis yang sudah berjalan: **pembayaran peserta dari website menjadi invoice otomatis** (Midtrans). Spesifikasi teknis untuk pengembang ada di `docs/INTEGRATION.md`; kontrak pembayaran peserta (alur, aturan, katalog galat, panduan uji) di `docs/INTEGRASI-WEB-UTAMA.md`.

{{fig:adm-integration}}

## 20.1 Mengaktifkan

Fitur ini aktif bila **kunci induk integrasi** (`INTEGRATION_MASTER_KEY`) sudah diisi di server oleh tim teknis. Bila belum, halaman memberi tahu bahwa integrasi belum aktif dan pembuatan kredensial ditolak. **Kunci induk jangan diganti** setelah ada kredensial yang dipakai: semua rahasia diturunkan darinya, sehingga mengganti kunci berarti semua kredensial harus dirotasi.

## 20.2 Membuat kredensial

1. Klik **Buat kredensial**.
2. Isi **Nama** (mis. "Website pendaftaran") dan **Keterangan**.
3. Centang **scope** seperlunya (prinsip least privilege). Untuk website pendaftaran: `participant-payments:write` (mengirim pembayaran peserta yang sudah terverifikasi) **dan** `participant-payments:read` (membaca status dan PDF invoice/kwitansi). Scope `reimbursements:*` untuk Portal sudah terdaftar tetapi endpoint-nya belum tersedia.
4. (Opsional) isi **Daftar IP yang diizinkan**, satu IP per baris; kosong berarti semua IP (tanda tangan tetap wajib). Isi **Batas permintaan per menit**.
5. Untuk kredensial website, pilih juga **Akun penerima pembayaran** (hanya **akun penampung payment gateway** yang muncul sebagai pilihan; tetapkan dulu akun penampungnya, lihat bagian "Akun penampung payment gateway" di bawah) dan **Tanggal go-live** (lihat bagian berikut). Keduanya dapat diisi belakangan lewat **Ubah**.
6. Klik **Buat**. Muncul **Key ID** dan **Rahasia**.

{{fig:adm-integration-new}}

**Rahasia hanya tampil sekali.** Salin dan simpan **sekarang** di tempat aman milik sistem pengirim (mis. file `.env`-nya, bukan repository). Klik **Saya sudah menyimpannya** hanya setelah tersimpan. Jangan mengirim rahasia lewat chat atau email.

{{fig:adm-integration-secret}}

### Akun penampung payment gateway (keputusan CEO #108)

Pembayaran peserta dari website **wajib** masuk ke **akun penampung** "Midtrans (dalam penyelesaian)", bukan ke rekening bank biasa. Sebabnya: uang dari Midtrans baru masuk ke bank pada hari pencairan (T+n); bila langsung dicatat ke BCA, saldo FMS mendahului saldo bank dan rekonsiliasi bank tidak akan cocok. Pencairan dari Midtrans ke BCA dicatat Finance sebagai **Transfer** (menu Kas & Bank → Transfer); selisih pencairan: lebih → akun **4-2100**, kurang → **6-1800**.

Di bawah daftar kredensial ada bagian **Akun penampung payment gateway** (hanya Administrator):

1. Buat **lebih dulu akun bagan aset lancar BARU khusus Midtrans** (mis. `1-1210` "Midtrans (dalam penyelesaian)"), lalu akun kas/bank **BARU khusus** "Midtrans (dalam penyelesaian)" yang memakai akun bagan itu (langkah 2–3 pada Bagian 20.6): **saldo awal 0** dan **belum ada transaksi apa pun**. Jangan mencatat transaksi ke akun itu sebelum langkah berikutnya. **Jangan** memilih akun bagan `1-1100 Kas`, `1-1200 Bank`, atau akun bagan rekening mana pun yang sudah ada (lihat kotak di bawah).
2. Klik **Tetapkan akun penampung**, pilih akunnya, lalu **Tetapkan**. Tetapkan **hanya** akun yang menampung dana dalam penyelesaian payment gateway — **jangan** rekening bank operasional. Tindakan Anda dicatat di Audit Log (`integration.clearing-account.designate`).

   **Sistem menolak akun yang sudah dipakai (keputusan CEO #108).** Penandaan **ditolak** bila akun itu sudah punya pembayaran invoice, entri kas masuk/keluar, transfer antar akun, saldo awal yang bukan nol, atau rekening koran hasil impor (termasuk yang sudah diarsipkan), atau menjadi akun DP sebuah invoice. Pesannya menyebut jenis dan jumlah yang menghalangi, misalnya: *"Akun "BCA" sudah dipakai: ada 3 pembayaran invoice dan saldo awal tidak nol (Rp 10.000.000). Hanya akun BARU khusus payment gateway (saldo awal nol, belum ada transaksi maupun impor rekening koran) yang dapat menjadi akun penampung."* Artinya rekening bank operasional (mis. BCA) **tidak bisa** dijadikan akun penampung. Tidak ada jalan pintas: bukan Anda yang perlu "membersihkan" akunnya — buat akun baru. Saldo awal **0** pada akun yang baru dibuat **bukan** transaksi, jadi akun baru boleh langsung ditandai.

   **Sistem juga menolak akun yang berbagi akun bagan dengan akun kas/bank lain.** Buku besar dan neraca menghitung saldo **per akun bagan**. Bila akun Midtrans dipetakan ke akun bagan yang sama dengan rekening bank (mis. `1-1200 Bank`), saldo uang Midtrans yang belum dicairkan **bercampur** dengan saldo bank di laporan — padahal tujuan akun penampung adalah memisahkannya. Penandaan karena itu **ditolak** bila akun kas/bank **lain** — kas atau bank, **aktif atau sudah dinonaktifkan** — memakai akun bagan yang sama. Pesannya menyebut akun bagannya dan semua akun yang berbagi, misalnya: *"Akun "Midtrans (dalam penyelesaian)" memakai akun bagan 1-1200 (Bank) yang juga dipakai akun kas/bank lain: "BCA". Saldo akun penampung akan bercampur dengan saldo akun itu di buku besar dan neraca …"*. Jalan keluarnya: buat **akun bagan aset lancar baru** (Pengaturan → Keuangan → Bagan akun → **Tambah akun**: kode aset yang belum dipakai, mis. `1-1210`; nama "Midtrans (dalam penyelesaian)"; jenis **Aset**; **hilangkan centang** "Dapat dipilih pada pencatatan kas manual"), buat akun kas/bank baru yang memakainya, lalu tetapkan akun baru itu. **Sesudah ditandai, akun bagan Midtrans itu tidak dapat dipakai akun kas/bank lain.** Di Pengaturan → Keuangan → Akun kas & bank, bila Anda memilih akun bagan Midtrans itu untuk akun baru, **Simpan** ditolak dan pesan merah muncul di bawah pilihan **Akun bagan akun**: *"Dipakai akun penampung payment gateway "Midtrans (dalam penyelesaian)": saldo akan bercampur (keputusan CEO #108). Buat akun bagan aset lancar BARU lalu pilih akun itu."* Jalan keluarnya sama dengan di atas: buat akun bagan aset lancar baru lalu pilih akun bagan itu untuk akun kas/bank Anda. Akun penampung yang sudah dinonaktifkan tetap dihitung selama penandanya belum dicabut; akun bagan yang hanya dipakai akun kas biasa tetap boleh dipakai akun baru seperti biasa.
3. Baru setelah itu akun tersebut muncul sebagai pilihan **Akun penerima pembayaran** pada kredensial. Rekening bank atau kas biasa **tidak muncul** dan, bila dipaksakan lewat jalur lain, ditolak dengan pesan "bukan akun penampung payment gateway".

**Mencabut penanda.** **Cabut penanda** (alasan wajib, tercatat di Audit Log) **ditolak selama masih ada kredensial aktif yang memakai akun itu** — ganti dulu akun penerima kredensialnya atau cabut kredensialnya. Mencabut penanda tidak mengubah saldo atau transaksi akun.

**Apa yang masih boleh dicatat pada akun penampung (keputusan CEO #145 dan #155).** Sesudah akun ditetapkan, pencatatan **manual** pada akun itu dan **refund yang dibayar keluar** darinya dibatasi (keputusan #155 melengkapi #145) supaya saldo Midtrans "dalam penyelesaian" tidak bercampur dengan uang lain: uang peserta masuk lewat integrasi dan keluar lewat **Transfer** ke rekening bank. Aturan ini berlaku pada akun penampung **aktif maupun nonaktif**; akun kas/bank biasa dan akun yang penandanya sudah dicabut tidak terpengaruh.

| Pekerjaan pada akun penampung | Hasil |
|---|---|
| Pembayaran peserta dari website (otomatis, lewat integrasi) | **Boleh** — cara akun ini terisi |
| Pelunasan **manual** pada invoice **asal website** (menu Pembayaran; pelunasan yang belum otomatis) | **Boleh** |
| Pembayaran manual pada invoice yang **dibuat di sistem ini** — termasuk DP saat invoice diajukan atau diterbitkan, dan mengaitkan pembayaran lama ke akun ini | **Ditolak** |
| Entri kas **uang masuk** berkategori **4-2100** Pendapatan Lain-lain (selisih pencairan **lebih**, keputusan #109) | **Boleh** |
| Entri kas **uang keluar** berkategori **6-1800** Administrasi & Biaya Bank (selisih pencairan **kurang**, #109) | **Boleh** |
| Entri kas dengan kategori lain, atau 4-2100 sebagai uang keluar dan 6-1800 sebagai uang masuk — termasuk setoran pajak, pembayaran tagihan pemasok, dan entri dari mutasi bank berkategori lain | **Ditolak** |
| **Transfer** antar akun (keluar maupun masuk) dan pembalikannya, mis. pencairan Midtrans → BCA | **Boleh** |
| **Refund** yang dibayar keluar dari akun ini untuk invoice **asal website** (mis. refund peserta web yang dipotong Midtrans) | **Boleh** |
| **Refund** yang dibayar keluar dari akun ini untuk invoice yang **dibuat di sistem ini** (keputusan #155) | **Ditolak**; refund **PPh saja** (tanpa uang keluar) tidak terkena |
| Pembalikan pembayaran, pembalikan refund, dan pembalikan entri kas | **Boleh** |
| Mengubah **Saldo awal** atau **Tanggal saldo awal** akun (Bab {{ref:18.2}}) | **Ditolak** |
| Mengubah nama, catatan, akun default, atau status aktif akun | **Boleh** |

Penolakan muncul saat **Simpan** sebagai pesan merah di bawah isian yang bersangkutan (kategori, akun, *Dibayar dari* pada dialog Refund, atau saldo awal); teks lengkapnya ada di Lampiran D. Jalan keluarnya salah satu dari: pilih rekening bank atau kas tempat uang benar-benar masuk; pilih kategori selisih pencairan; catat uang antar-rekening lewat **Transfer**; atau, untuk refund invoice yang dibuat di sistem ini, bayarkan dari akun asal pembayaran atau rekening kas/bank lain yang benar-benar mengeluarkan uang (Finance Manager yang mencatat refund). **Salah catat** pada akun penampung diperbaiki dengan **membalikkan** entrinya lalu mencatat ulang — **Koreksi kategori** pada akun ini ditolak seluruhnya. Pilihan kategori dan akun tetap tampil di formulir (layar tidak menyaringnya); aturannya dijaga saat menyimpan. Pastikan **saldo awal (0) dan tanggalnya benar sebelum** menetapkan akun penampung, karena sesudahnya keduanya terkunci (Bab {{ref:18.2}}).

**Kredensial lama.** Kredensial yang dibuat sebelum aturan ini dan masih beralamat rekening bank biasa **tidak berubah sendiri**, tetapi pembayaran peserta yang masuk lewatnya **ditolak** (*Akun penerima / go-live belum diatur*, masuk Pengecualian integrasi) dan butir kesiapan **Akun penerima = akun penampung** berwarna kuning. Perbaiki dengan **membuat akun kas/bank baru** "Midtrans (dalam penyelesaian)", **menetapkannya** sebagai akun penampung, memilihnya di kredensial (**Ubah**), lalu minta Finance menekan **Proses ulang**. Rekening bank lama yang masih dipakai kredensial itu **tidak dapat** ditandai sebagai akun penampung bila sudah berisi transaksi (sistem menolaknya dengan pesan "sudah dipakai").

### Pengaturan penerimaan pembayaran (kredensial website)

Untuk kredensial ber-scope `participant-payments:write` (website pendaftaran), isian tambahan menentukan ke mana dan sejak kapan pembayaran peserta dibukukan (serta berapa lama invoice-nya jatuh tempo). **Tanpa akun penerima dan go-live, setiap pembayaran peserta ditolak** (*Akun penerima / go-live belum diatur*) dan masuk Pengecualian integrasi.

- **Akun penerima pembayaran** — akun kas/bank FMS tempat pembayaran peserta dicatat, yaitu **akun penampung "Midtrans (dalam penyelesaian)"** (keputusan CEO #108). Akun ini **Anda buat sendiri** di Pengaturan → **Keuangan** (Bab {{ref:18}}), bukan oleh Finance, lalu **Anda tetapkan sebagai akun penampung** (bagian berikut). Syaratnya: **akun penampung**, **aktif**, dan **tanggal saldo awalnya harus lebih awal** dari tanggal go-live (tidak boleh sama). **Rekening bank biasa (mis. BCA) ditolak** — uang Midtrans baru masuk bank saat pencairan, dan pencairan itu dicatat Finance sebagai Transfer. Hanya akun penampung yang aktif muncul di pilihan.
- **Tanggal go-live** — pembayaran sebelum tanggal ini (00:00 WIB) **tidak** dibuatkan invoice. Kosongkan untuk menghapus.
- **Termin pembayaran invoice (hari kalender)** — opsional. **Jatuh tempo** invoice yang dibuat otomatis = tanggal terbit + termin ini, supaya invoice DP tidak langsung tampil *terlambat* di piutang, dashboard, dan lonceng (sebelumnya jatuh tempo = hari terbit). **Kosong = ikut Pengaturan → Perusahaan & dokumen → Ketentuan pembayaran default** (jangka waktu dan hitungan hari kalender/kerja yang berlaku saat invoice dibuat; tampil pada keterangan isian). Diisi = tepat sekian hari **kalender** (0–365; **0** berarti jatuh tempo pada hari terbit). Perubahan hanya berlaku untuk invoice yang dibuat sesudahnya; invoice yang sudah terbit tidak berubah. Termin yang diisi tampil di daftar kredensial ("Termin invoice: N hari") dan perubahannya tercatat di Audit Log.

Ketiga isian boleh diisi saat membuat atau mengubah kredensial; mengubah isian lain (nama, scope, daftar IP, batas laju) tidak menyentuhnya. Perubahan tercatat di Audit Log (nilai lama dan baru). Setiap perubahan divalidasi: akun harus ada, aktif, **akun penampung**, dan saldo awalnya harus sebelum go-live — bila tidak, penyimpanan ditolak dengan penjelasan.

Di bawah baris kredensial seperti ini tampil **Kesiapan penerimaan pembayaran**, lima butir yang hijau (✔) bila siap dan kuning (!) bila belum:

| Butir | Hijau bila |
|---|---|
| **Akun penerima pembayaran dipilih** | Akun dipilih, aktif, dan saldo awalnya sebelum go-live |
| **Akun penerima = akun penampung payment gateway** | Akun penerima sudah ditetapkan Administrator sebagai akun penampung (kuning pada kredensial lama yang masih beralamat rekening bank biasa — pembayarannya ditolak sampai dibereskan) |
| **Tanggal go-live terisi** | Go-live sudah diisi |
| **Penomoran invoice terkonfirmasi** | Administrator sudah mengonfirmasi penomoran (Pengaturan → Penomoran, Bab {{ref:17.3}}) |
| **Buku belum ditutup sejak go-live** | Tanggal tutup buku terakhir sebelum go-live |

Tanda kuning berarti pembayaran peserta akan ditolak (atau, untuk butir terakhir, pembayaran bertanggal pada periode tertutup ditolak) sampai dibereskan. Checklist hanya **menyarankan**; yang menegakkan aturan adalah pemrosesan pembayaran itu sendiri.

**Pengguna sistem.** Setiap kredensial otomatis punya satu **pengguna sistem** (peran Finance Manager, tanpa login) yang menjadi pelaku di invoice, pembayaran, dan audit hasil integrasi; tertulis sebagai `Integrasi: <nama kredensial>`. Ia tidak tampil di daftar Pengguna, tidak dapat masuk, namanya mengikuti nama kredensial, dan ikut nonaktif saat kredensial dicabut (riwayat yang dibuatnya tetap utuh).

**Pesanan terikat ke kredensial pembuatnya.** Pengguna sistem itu juga yang mengikat pesanan website ke kredensialnya: status, PDF, dan pembayaran lanjutan sebuah pesanan **hanya** dapat dibaca dan dilanjutkan oleh kredensial yang pertama kali melaporkannya. Kredensial lain — sekalipun diberi izin baca — mendapat jawaban "invoice belum ada" yang sama persis dengan pesanan yang memang tidak ada, sehingga data pribadi peserta tidak terbaca dan keberadaan pesanan tidak bocor. Percobaan kredensial lain mengirim pembayaran untuk pesanan itu ditolak dan tampil di **Pengecualian integrasi** (alasan *Data pendaftaran berbeda* atau *ID pembayaran dipakai ulang*) atas nama kredensial pengirimnya. Keterikatan tidak berubah karena **rotasi rahasia**, ganti nama, atau ubah izin (kredensialnya sama).

## 20.3 Rotasi rahasia

Lakukan rotasi berkala atau bila rahasia diduga bocor. Pilih **Rotasi rahasia** pada kredensial; opsi **Rahasia lama tetap berlaku** (untuk jangka waktu tertentu) memberi sistem pengirim waktu memasang rahasia baru tanpa henti layanan. Rahasia **tidak disimpan** di database: kebocoran database saja tidak membocorkannya. Untuk mengganti rahasia website, **selalu pakai Rotasi** (dengan *Rahasia lama tetap berlaku* bila perlu) — jangan membuat kredensial baru: pesanan yang sudah dibuat terikat ke kredensial lama, sehingga kredensial baru tidak dapat membaca atau melanjutkannya.

## 20.4 Mencabut

**Cabut** kredensial yang tidak dipakai lagi atau yang bocor. Seluruh permintaan dengan kredensial itu **langsung ditolak** dan tindakannya **tidak dapat dibatalkan**; untuk memakai lagi, buat kredensial baru. Alasan wajib dan tercatat. **Kredensial baru tidak mewarisi pesanan kredensial yang dicabut**: pembayaran lanjutan atas pesanan lama (mis. DP yang belum lunas) tidak dapat dikirim website lewat kredensial baru dan harus ditangani Finance manual di FMS.

Akibat bagi pembayaran peserta: pengecualian yang masih *Menunggu penanganan* atas nama kredensial itu **tidak dapat lagi diproses ulang** (tombol **Proses ulang** nonaktif); Finance hanya dapat **Tandai selesai** beserta alasan. Tangani dulu pengecualian yang terbuka **sebelum** mencabut bila pembayarannya masih perlu dibukukan otomatis.

## 20.5 Memantau

Daftar kredensial menampilkan **Nama**, **Key ID**, **Scope** (beserta akun penerima dan go-live bila diatur), **Batas** permintaan per menit, **Terakhir dipakai**, dan **Status**; tombol **Ubah**, **Rotasi rahasia**, dan **Cabut** ada pada kolom Aksi. Pembuatan, perubahan (termasuk akun penerima dan go-live), rotasi, dan pencabutan tercatat di Audit Log dengan aksi berawalan `integration.` (termasuk `integration.clearing-account.designate` dan `.revoke` untuk akun penampung) (Bab {{ref:21}}); pembayaran peserta yang diproses atau ditolak tercatat dengan aksi `integration.participant-payment.*` atas nama `api:<Key ID>`.

Pantau juga **lonceng** dan menu **Pengecualian integrasi** (Bab {{ref:29}}): setiap penolakan pembayaran peserta muncul di sana.

## 20.6 Menyiapkan penerimaan pembayaran peserta (go-live)

Urutan kerja Administrator sebelum website mulai mengirim pembayaran sungguhan. Uji dulu di **lingkungan staging** — invoice yang sudah terbit tidak dapat dihapus dan nomornya tidak dipakai ulang.

> **Langkah 0 — pra-deploy: tidak boleh ada produk `WEB-<angka>` buatan manusia (audit ulang P7R-5).** Website membuat produk `WEB-<id program>` sendiri. Bila di produksi sudah ada produk buatan manusia berkode `WEB-17`, pesanan web pertama untuk program 17 **menimpa nama dan harganya**. **Sebelum PR #7 dipasang** dan lagi sebelum go-live, jalankan skrip hanya-baca `scripts/sql/pra-deploy-produk-web.sql` pada produksi (bersama tim teknis: `psql "<DATABASE_URL tanpa ?schema=…>" -f scripts/sql/pra-deploy-produk-web.sql`). **Daftar bagian 1 harus kosong.** Bila ada produk yang tercantum, ubah kodenya di **Produk → Edit** (mis. `WEB-17` menjadi `PRG-17`; invoice lama tidak berubah) **sebelum** deploy — setelahnya aplikasi mengunci kode `WEB-<angka>` — lalu jalankan skrip lagi sampai kosong.

| # | Langkah | Di mana |
|---|---|---|
| 1 | Pastikan kunci induk integrasi sudah terpasang di server | Bagian 20.1 |
| 2 | Tambah akun bagan akun **aset lancar BARU khusus Midtrans**: "Midtrans (dalam penyelesaian)" dengan kode aset yang belum dipakai (mis. `1-1210`); **hilangkan centang** "Dapat dipilih pada pencatatan kas manual" (akun yang dapat dipilih manual ditolak sebagai akun kas/bank). **Wajib akun bagan baru**: jangan memakai `1-1100`/`1-1200` atau akun bagan rekening yang sudah ada — saldo Midtrans akan bercampur dengan saldo bank, dan sistem menolak menetapkan akun penampung yang berbagi akun bagan | Pengaturan → Keuangan → Bagan akun (Bab {{ref:18.3}}) |
| 3 | Tambah **akun kas/bank BARU KHUSUS Midtrans**: nama "Midtrans (dalam penyelesaian)", jenis **Bank**, **akun bagan baru khusus dari langkah 2 (bukan 1-1200)**, **saldo awal 0** bertanggal **1 Januari 2027 atau sesudahnya** (#104) dan **sebelum** tanggal go-live; **jangan mencatat transaksi apa pun ke akun itu**; **baru kemudian tetapkan sebagai akun penampung payment gateway** (#108) — sistem menolak akun yang sudah punya transaksi, saldo awal ≠ 0, atau impor rekening koran (rekening bank operasional seperti BCA tidak bisa ditandai), dan akun yang akun bagannya dipakai akun kas/bank lain; sesudah ditandai, akun bagan itu juga tidak dapat dipilih untuk akun kas/bank baru (Simpan ditolak), dan saldo awal serta tanggal saldo awal akun itu **terkunci** (keputusan #145) — pastikan keduanya benar sebelum menandai | Pengaturan → Keuangan → Akun kas & bank (Bab {{ref:18.2}}); Pengaturan → Integrasi → Akun penampung payment gateway (Bagian 20.2) |
| 4 | **Konfirmasi penomoran invoice** (aktivasi penomoran) | Pengaturan → Penomoran invoice (Bab {{ref:17.3}}) |
| 5 | **Simpan** identitas lembaga, penandatangan, **logo, cap, dan tanda tangan**, catatan pembayaran default | Pengaturan → Perusahaan & dokumen (Bab {{ref:17.1}}) |
| 6 | Pastikan rekening bank **default yang aktif** adalah rekening lembaga yang benar (BCA) — itulah yang tercetak di blok "Transfer Via" pada invoice otomatis | Pengaturan → Rekening bank (Bab {{ref:17.2}}) |
| 7 | **Buat kredensial** website (kedua scope, IP server website) dan pilih **Akun penerima pembayaran**; **biarkan Tanggal go-live kosong** sampai langkah 17 (selama kosong, pembayaran dari website ditolak sehingga tidak ada yang tercatat); serahkan Key ID dan Rahasia kepada tim website secara aman | Bagian 20.2 |
| 8 | Pastikan butir **Kesiapan penerimaan pembayaran** hijau, kecuali **Tanggal go-live terisi** yang sengaja kuning sampai langkah 18; minta Finance Manager **tidak menutup buku melewati tanggal go-live** sebelum kotak pengecualian bersih | Bagian 20.2 |
| 9 | Uji ujung ke ujung bersama tim website di staging (DP, pembayaran penuh, kegagalan lalu pemulihan) | `docs/INTEGRASI-WEB-UTAMA.md` §17 |
| 10 | **Putuskan bersama akuntan kebijakan pengakuan pendapatan per program** yang dijual online: program **berjadwal** → website wajib mengirim jadwalnya; program **tanpa jadwal / belajar mandiri** → putuskan sebelum go-live apakah pendapatannya diakui saat terbit. **Jangan membuat produk `WEB-<id program>` sendiri** (awalan `WEB-` dicadangkan, lihat Langkah 0): produk itu lahir otomatis dari pesanan pertama program tersebut. Bila diakui saat terbit, **tandai produk itu "Bukan program — diakui saat invoice terbit" SESUDAH pesanan pertama program tanpa jadwal ditolak ke Pengecualian** *Jadwal program tidak ada/tidak lengkap*, lalu **Proses ulang** (satu kali per program; pesanan pertama itu menunggu sampai ini dikerjakan). Bila program itu sudah pernah punya pesanan yang lolos pada era kas (tanggal invoice sebelum tanggal mulai buku akrual, mis. saat uji di staging), produknya sudah ada dan dapat ditandai **sebelum** pesanan era akrual pertama. Prosedur ini adalah keputusan CEO #148 (alasannya tercatat sebagai `PROGRAM_PERIOD_REQUIRED`). Yang tertahan adalah pesanan yang sudah dibayar peserta, jadi kebijakan per program harus sudah diputuskan akuntan **sebelum go-live** dan peninjau harian (Anda; cadangan Elva Aditya) menanganinya pada hari itu juga. Fitur "siapkan produk lebih awal" dapat diajukan setelah masa pembekuan (23 Des 2026 – 5 Jan 2027) bila prosedur ini memberatkan | Menu Produk → **Edit** → Pengakuan pendapatan; Bab {{ref:29}} |
| 11 | Pastikan Finance Manager memahami bahwa **laporan resmi = akrual**: pembayaran peserta **tidak menjadi pendapatan sampai program berjalan**, jadi laba kas dan laba akrual berbeda | Bab {{ref:29}} (bagian "mengapa pendapatan belum muncul") |
| 12 | Pastikan Finance Manager dan Anda tahu cara menangani pengecualian | Bab {{ref:29}} |
| 13 | **Pencocokan settlement harian siap (#113, #107):** halaman *Pencocokan settlement* tersedia; uji di staging dengan **berkas settlement NYATA** dari dashboard Midtrans (format CSV di FMS masih asumsi — **syarat go-live**). Pelaksana harian **Alfina Nur Atika**, cadangan **Elva Aditya** (#117) — kedua peran memegang izin dan menerima lonceng serta ringkasan harian | Bab {{ref:29.8}} |
| 14 | **Bukti webhook server Midtrans (#105):** di staging, **disaksikan Administrator (Alfina Nur Atika)**, tim website membuktikan bahwa status bayar berasal dari webhook server Midtrans (bukan hanya callback browser): transaksi sandbox dengan browser ditutup sebelum redirect tetap sampai ke FMS; kartu `capture` dengan fraud status selain accept ditolak. Penanggung jawab sisi website: **CEO** (#106). Hasil dicatat tertulis; **paraf diisi oleh yang bersangkutan sendiri** | `docs/INTEGRASI-WEB-UTAMA.md` §11 |
| 15 | **Status PKP (#110, #137):** pastikan **saklar status PKP** produksi berstatus **Bukan PKP** (periksa baris garis dasar yang dicatat otomatis dari profil lama). Bila PKP, setiap pesanan web ditolak *Perusahaan berstatus PKP*. Bukti konfirmasi konsultan pajak dilampirkan tertulis bersama pengesahan 15 Jan 2027 | Pajak → Penjualan & PKP → Saklar status PKP (Bab {{ref:19.3}}) |
| 16 | **Tiga syarat #107 berjalan:** (1) pencocokan harian; (2) Finance Manager meninjau daftar invoice otomatis **mingguan**; (3) kotak *Pengecualian integrasi* **bersih sebelum tutup buku** (peninjau harian: Anda, cadangan Elva Aditya) — sistem **menolak** tutup buku bila masih ada pengecualian terbuka bertanggal bayar sampai akhir bulan (keputusan #123), sehingga kotak yang tidak ditinjau harian akan menghambat tutup buku. **Bila salah satu belum berjalan, integrasi tidak go-live** | Bab {{ref:29}} (bagian 29.8) |
| 17 | **Retensi data pribadi berjalan (keputusan #120) — wajib sebelum go-live:** tim teknis memasang jadwal harian `db:integration-retention` di server produksi (jam 02:30; `docs/DEPLOYMENT.md` bagian 5b). Anda memeriksanya di **Audit Log**: isi **Aksi (awalan)** dengan `integration.retention` — harus ada **satu baris per hari** (pelaku `cli:integration-retention`; jumlah pengecualian yang dikaburkan dan jawaban yang dikosongkan). Tim teknis juga menjalankan `-- --status` (kode 0 = OK) dan memasang pemantauan kegagalan | Bagian 20.8 |
| 18 | **Terakhir — isi Tanggal go-live** pada kredensial (**Ubah**) setelah langkah 1–17 dan seluruh checklist go-live (`docs/INTEGRASI-WEB-UTAMA.md` §11) terpenuhi. Tanggalnya ditetapkan CEO/Administrator (bukan oleh panduan ini), sesudah tutup buku akrual Januari 2027 (#104), dan **sama** dengan `FMS_GO_LIVE_DATE` di website. Kelima butir kesiapan kini hijau | Bagian 20.2 |

> **Jadwal go-live dan akun Midtrans pada era buku akrual (keputusan CEO #104).** Go-live integrasi dilakukan **setelah tutup buku akrual Januari 2027 selesai dan pembaruan buku akrual (PR #6) terpasang di produksi** — paling cepat **Februari 2027**, tidak bersamaan dengan bulan pertama buku akrual. Buat akun kas "Midtrans (dalam penyelesaian)" dengan **tanggal saldo awal 1 Januari 2027 atau sesudahnya**, di luar masa pembekuan perubahan 23 Des 2026 – 5 Jan 2027; aturan "saldo awal akun sebelum go-live" tidak berubah. ~~Buat akun sebelum Desember 2026 ditutup dengan tanggal saldo awal 31 Desember 2026 atau sebelumnya, go-live 1 Januari 2027 atau sesudahnya.~~ Ini jadwal operasional, bukan batasan sistem. **Dokumen ini tidak menetapkan tanggal go-live**: yang ada hanya **syarat** (urutan waktu #104, langkah 1–16 di atas, dan checklist di `docs/INTEGRASI-WEB-UTAMA.md` §11); tanggalnya ditetapkan CEO/Administrator setelah semua syarat terpenuhi dan merge pembaruan ini mengikuti keputusan #98 (review manusia, audit ulang, CI hijau).

> **Peringatan — snapshot logo, cap, dan tanda tangan.** Gambar dan teks perusahaan diambil sebagai *salinan beku* **pada saat invoice terbit**, dan invoice yang sudah terbit **tidak dapat diperbaiki**. Karena invoice otomatis terbit tanpa Anda melihatnya lebih dulu, **simpan langkah 5 sebelum pembayaran peserta pertama masuk** — invoice otomatis pertama yang terbit tanpa cap atau tanda tangan akan selamanya tanpa keduanya. Periksa PDF contoh (pratinjau draft) terlebih dahulu.

## 20.7 Pengecualian integrasi: bagian Administrator

Pembayaran peserta yang ditolak aturan pembukuan tidak hilang: ia masuk ke **Pengecualian integrasi** dan ditangani lewat **Proses ulang** atau **Tandai selesai** (Bab {{ref:29}}; Finance Manager dan Administrator sama-sama dapat melakukannya). Penyebab yang **memerlukan Anda**:

| Alasan di halaman | Yang Anda lakukan |
|---|---|
| **Akun penerima / go-live belum diatur** | Isi **Akun penerima pembayaran** (akun penampung; tetapkan dulu di bagian *Akun penampung payment gateway* bila pesannya "bukan akun penampung") dan **Tanggal go-live** pada kredensial (**Ubah**) |
| **Penomoran invoice belum dikonfirmasi** | Konfirmasi penomoran (Bab {{ref:17.3}}) |
| **Tanggal pembayaran tidak setelah saldo awal akun** | Periksa tanggal saldo awal akun penerima (Bab {{ref:18.2}}); koreksi bila keliru |
| **Jadwal program tidak ada/tidak lengkap (era buku akrual)** | Bersama akuntan putuskan pengakuan pendapatan produk itu; bila diakui saat terbit, **tandai produk `WEB-<id>`** (Produk → Edit → Pengakuan pendapatan) lalu Proses ulang (Bab {{ref:29}}); selain itu website memperbaiki jadwal dan mengirim ulang |
| **Sisa tagihan sudah habis oleh nota kredit** | Finance Manager membatalkan nota kredit yang keliru lalu Proses ulang; bila benar, refund lalu Tandai selesai |

Setelah diperbaiki, Finance Manager atau Anda menekan **Proses ulang** pada baris yang bersangkutan.

## 20.8 Retensi data pribadi integrasi (jadwal harian; keputusan CEO #120)

Kotak **Pengecualian integrasi** menyimpan **isi pembayaran peserta secara lengkap** (termasuk nama, email, telepon, dan instansi) agar Finance dapat menekan **Proses ulang**, dan sistem menyimpan salinan **jawaban** yang dikirim ke website agar kiriman ulang yang sama dapat dijawab sama. Keduanya tidak boleh menumpuk selamanya, jadi sistem menjalankan **pekerja pembersih harian** (dipasang tim teknis sebagai jadwal di server; tidak ada tombolnya di aplikasi):

| Yang dibersihkan | Kapan | Hasilnya |
|---|---|---|
| **Nama, email, telepon, instansi** pada pengecualian yang sudah **Diproses** atau **Ditandai selesai** | Lebih dari **90 hari** sesudah ditutup | Tertulis `[dikaburkan]`. ID pesanan, tanggal bayar, nominal, dan program **tetap** terlihat. Pengecualian yang masih **Menunggu penanganan** **tidak pernah** diubah, setua apa pun |
| **Salinan jawaban** untuk website (berisi nama dan email pelanggan) | Lebih dari **7 hari** | Salinannya dikosongkan; kuncinya tetap tercatat sehingga kiriman ulang dengan isi berbeda tetap ditolak |

Yang perlu Anda ketahui:

- **Tidak menyentuh buku.** Tidak ada invoice, pembayaran, jurnal, atau pelanggan yang berubah; yang diubah hanya dua tabel integrasi.
- **Tidak dapat dibatalkan dari aplikasi.** Nama dan email pada pengecualian lama yang sudah dikaburkan tidak dapat dipulihkan (kecuali dari backup lama). Pengecualian lama memang sudah tidak dapat **Proses ulang** (hanya yang Menunggu penanganan yang bisa). Bila website mengirim lagi pembayaran yang sama dan ditolak lagi, barisnya **dibuka kembali** dengan isi baru yang utuh.
- **Kiriman ulang website sesudah 7 hari** dengan kunci dan isi yang sama tidak membuat pembayaran ganda: pembayaran yang sudah tercatat dijawab "sudah tercatat" (`200`). Website tidak perlu mengubah apa pun.
- **Memeriksa bahwa pekerja berjalan:** buka **Audit Log** (Bab {{ref:21}}), isi **Aksi (awalan)** dengan `integration.retention`. Harus ada **satu baris per hari**; ringkasannya menyebut jumlah pengecualian yang dikaburkan dan jawaban yang dikosongkan (hari tanpa data kedaluwarsa bernilai 0 dan 0 — itu normal). Bila barisnya berhenti muncul lebih dari satu hari, minta tim teknis memeriksa jadwalnya (`npm run db:integration-retention -- --status` keluar kode 3 bila belum pernah berjalan, gagal, atau lebih tua dari 36 jam).
- **Wajib berjalan sebelum go-live.** Jangan mengisi **Tanggal go-live** (langkah 18 pada Bagian 20.6) sebelum jadwalnya terpasang dan satu baris audit pertamanya terlihat.
- **Di luar cakupan keputusan #120:** Audit Log, catatan penyelesaian yang diketik Finance, dan arsip backup lama masih memuat data peserta sampai umurnya melewati masa simpannya. Hindari mengetik nama atau email peserta pada **alasan** Tandai selesai.

## Tips & Kesalahan Umum

- Satu kredensial per sistem pengirim, dengan scope sesempit mungkin.
- Beri tahu pengembang bahwa tanda tangan harus dihitung atas **badan permintaan yang persis sama** dengan yang dikirim; contoh klien PHP tersedia di `docs/examples/`.
- Rahasia hilang? Tidak dapat ditampilkan lagi — lakukan rotasi.
- Pastikan jam server pengirim akurat (selisih waktu maksimal 5 menit).
- Jangan membiarkan produk lama berkode `WEB-<angka>` (buatan manusia) saat go-live: pesanan web pertama untuk program itu menimpa nama dan harganya. Periksa dengan skrip `scripts/sql/pra-deploy-produk-web.sql` (Langkah 0); hasilnya harus kosong.
- Jangan menonaktifkan **akun penerima pembayaran** atau mengosongkan pengaturannya selagi website masih mengirim: setiap pembayaran baru akan ditolak dan menumpuk di Pengecualian integrasi.
- Jangan mencoba menetapkan rekening bank operasional (mis. BCA) sebagai akun penampung hanya agar bisa dipilih: sistem **menolak** akun yang sudah punya transaksi, saldo awal bukan nol, atau impor rekening koran (keputusan CEO #108), karena uang Midtrans yang belum dicairkan akan tercatat seolah sudah masuk bank dan rekonsiliasi bank BCA bercampur. Buat akun baru khusus Midtrans.
- Jangan memetakan akun Midtrans ke akun bagan `1-1200 Bank` (atau akun bagan rekening mana pun) agar "lebih cepat": sistem **menolak** menetapkan akun penampung yang berbagi akun bagan dengan akun kas/bank lain, aktif atau tidak, karena saldo Midtrans dalam penyelesaian akan bercampur dengan saldo bank di buku besar dan neraca (keputusan CEO #108). Buat dulu akun bagan aset lancar baru (mis. `1-1210`). Sebaliknya, sesudah akun Midtrans ditandai, sistem juga **menolak** akun kas/bank baru yang memilih akun bagan Midtrans itu (pesan merah di bawah pilihan *Akun bagan akun*); jangan mencari cara memutarnya, pakai akun bagan baru lagi.
- Pastikan saldo awal dan tanggal saldo awal akun Midtrans **benar sebelum** Anda menetapkannya sebagai akun penampung: sesudahnya keduanya tidak dapat diubah (keputusan CEO #145). Entri kas pada akun itu hanya untuk selisih pencairan (4-2100 masuk, 6-1800 keluar), pembayaran manual dan refund yang dibayar keluar hanya pada invoice asal website (keputusan CEO #155); uang antar-rekening lewat Transfer.
- Jangan membuat produk `WEB-<id>` sendiri untuk "menyiapkan" program tanpa jadwal, termasuk lewat SQL oleh tim teknis: awalan `WEB-` dicadangkan dan produk itu lahir dari pesanan pertama program (keputusan #148; prosedur di langkah 10 Bagian 20.6).
- Pastikan **baris audit `integration.retention`** muncul setiap hari (Bagian 20.8): pekerja pembersih data pribadi yang berhenti membuat data peserta menumpuk di Pengecualian integrasi.
- Jangan mencatat transaksi ke akun Midtrans yang baru dibuat **sebelum** Anda menandainya sebagai akun penampung: begitu ada transaksi, akun itu tidak bisa lagi ditandai (dan, bila sudah dicabut penandanya, tidak bisa ditandai ulang).
- Mengubah **Tanggal go-live** ke tanggal yang lebih akhir membuat pembayaran sebelum tanggal itu ditolak (*sebelum go-live*) — termasuk pada **Proses ulang** pengecualian yang sudah ada.
