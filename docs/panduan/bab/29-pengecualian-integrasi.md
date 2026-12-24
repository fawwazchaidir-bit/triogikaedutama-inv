<!--roles:FINANCE,ADMIN-->
# Bab 29 — Pengecualian Integrasi: Pembayaran Peserta dari Website

> **Peran:** Finance Manager ✔ · Administrator ✔ (lihat, **Proses ulang**, **Tandai selesai**) · Staf Administrasi Keuangan: tidak ada menu maupun akses

Website pendaftaran program mengirim setiap **pembayaran peserta yang sudah terverifikasi** (Midtrans) ke FMS. FMS mengerjakannya **otomatis**: membuat atau memakai pelanggan peserta, menerbitkan invoice bernomor, lalu mencatat pembayarannya ke akun penerima (mis. "Midtrans (dalam penyelesaian)"). Pada keadaan normal **Anda tidak perlu berbuat apa-apa**.

Bab ini membahas yang terjadi bila FMS **menolak** sebuah pembayaran karena aturan pembukuan, dan apa yang Anda lakukan. Sejak buku akrual berlaku (1 Januari 2027) ada tiga alasan penolakan tambahan — jadwal program dan nota kredit — dan, atas keputusan CEO, dua alasan pengaman: **status kartu** (#113; pembayaran kartu yang belum lolos pemeriksaan fraud Midtrans) dan **profil pajak** (#110; perusahaan berstatus PKP). Bagian 29.8 membahas **pencocokan settlement Midtrans harian** (keputusan CEO #113): pembayaran web baru terbukti setelah cocok dengan laporan settlement. Ada juga satu hal yang perlu Anda pahami lebih dulu: **laporan resmi memakai basis akrual, sehingga pembayaran peserta tidak langsung menjadi pendapatan** (bagian 29.7).

## 29.1 Apa itu pengecualian integrasi?

Bila sebuah pembayaran peserta tidak dapat dibukukan (misalnya buku periodenya sudah ditutup, atau penomoran invoice belum dikonfirmasi), FMS **tidak membuat apa pun** — tidak ada invoice, tidak ada pembayaran, tidak ada nomor yang terpakai. Pembayaran itu masuk ke **Pengecualian integrasi**. **Uang peserta tidak hilang:** seluruh data kiriman tersimpan penuh di FMS sampai Anda menanganinya.

Anda diberi tahu lewat tiga cara:

- menu **Pengecualian integrasi** di sidebar (hanya Finance Manager dan Administrator);
- **lonceng** (titik merah) dengan butir "… pengecualian integrasi menunggu penanganan" — klik untuk langsung membuka tab *Menunggu penanganan*;
- **notifikasi desktop** "Pengecualian integrasi baru" bila Anda mengaktifkannya (Bab {{ref:1.5}}). Isinya singkat dan tidak memuat nama peserta maupun nominal.

Tidak semua penolakan masuk ke sini. **Yang tidak masuk** (cukup tercatat di audit log): pembayaran **sebelum tanggal go-live** (memang tidak dibuatkan invoice; website seharusnya sudah menyaringnya), dua kiriman yang bertabrakan bersamaan (website mengirim ulang dan berhasil), serta kiriman yang bentuk datanya salah (kesalahan program website, bukan masalah pembukuan).

## 29.2 Membaca halaman

Buka **Pengecualian integrasi**. Tiga tab menunjukkan jumlahnya:

| Tab | Isi |
|---|---|
| **Menunggu penanganan** | Pembayaran yang masih ditolak dan perlu Anda tangani. Inilah yang memicu lonceng. |
| **Sudah diproses** | Sudah berhasil dibukukan — lewat **Proses ulang** Anda, atau karena website mengirim ulang dan berhasil. |
| **Ditandai selesai** | Anda memutuskan menanganinya di luar jalur otomatis (disertai alasan). |

Gunakan **kotak pencarian** (nama peserta, email, program, atau ID pesanan/pembayaran) dan filter **Alasan** untuk mempersempit. Tiap baris menampilkan:

- **Terakhir ditolak** (dan kapan pertama kali), serta jumlah **Percobaan** — bertambah setiap kali website mengirim ulang atau **Proses ulang** gagal lagi;
- **Peserta** (nama dan email) dan **Program & pembayaran** (judul program, jenis *DP* atau *Pembayaran penuh*, nominal dari total, waktu bayar, delapan karakter pertama ID pesanan, dan nama kredensial pengirim). Bila invoice sudah ada, tersedia tautan ke invoicenya;
- **Alasan & cara memperbaiki**: lencana alasan, pesan penolakan dari FMS, dan lipatan *Penyebab & cara memperbaiki* (terbuka otomatis pada yang menunggu).

Nomor telepon, instansi, dan kode promo peserta **tidak** ditampilkan, meskipun tersimpan di server untuk keperluan Proses ulang.

## 29.3 Penyebab dan cara memperbaiki

Tabel ini sama dengan teks yang tampil di halaman. Kolom terakhir menunjukkan apakah **Proses ulang** dapat berhasil setelah penyebabnya diperbaiki **di FMS**; bila tidak, perbaikannya di website (mereka mengirim ulang) atau Anda menangani manual lalu **Tandai selesai**.

| Alasan | Penyebab | Cara memperbaiki | Proses ulang? |
|---|---|---|:-:|
| **Akun penerima / go-live belum diatur** (`ACCOUNT_NOT_CONFIGURED`) | Kredensial belum punya akun penerima pembayaran atau tanggal go-live, akunnya nonaktif, **atau akunnya bukan akun penampung payment gateway** (keputusan CEO #108: pembayaran website wajib masuk akun penampung "Midtrans (dalam penyelesaian)", bukan rekening bank biasa) | **Administrator** mengisi *Akun penerima pembayaran* (akun penampung) dan *Tanggal go-live* di Pengaturan → Integrasi; bila akunnya belum bertanda, menetapkannya dulu di bagian *Akun penampung payment gateway* (hanya akun **baru** yang masih kosong yang dapat ditandai; bila akun penerima lama adalah rekening bank yang sudah berisi transaksi, sistem menolaknya — buat akun kas/bank baru khusus Midtrans, tandai, ganti akun penerima kredensial, lalu Finance menekan Proses ulang) | ya |
| **Penomoran invoice belum dikonfirmasi** (`NUMBERING_NOT_CONFIRMED`) | Administrator belum mengonfirmasi format dan nomor awal invoice | **Administrator** mengonfirmasinya di Pengaturan → Penomoran | ya |
| **Nomor invoice berikutnya sudah dipakai** (`INVOICE_NUMBER_COLLISION`) | Nomor invoice berikutnya menurut pengaturan penomoran sama dengan nomor invoice yang sudah ada (mis. penghitung mulai lagi dari 1 di pergantian tahun/bulan pada format tanpa tahun/bulan, atau nomor berikutnya diatur ke nomor lama). Uang peserta sudah diterima website | **Administrator** menaikkan *nomor berikutnya* (atau mengubah format agar nomor tidak berulang) di Pengaturan → Penomoran, lalu Proses ulang | ya |
| **Buku periode sudah ditutup** (`BOOKS_CLOSED`) | Tanggal pembayaran jatuh pada bulan yang bukunya sudah ditutup | Buka kembali periode itu di Tutup Buku (hanya periode terakhir yang dapat dibuka), lalu Proses ulang, lalu tutup lagi. Bila periode tidak boleh dibuka: tangani manual, **Tandai selesai**. **Selama belum diselesaikan, baris ini memblokir tutup buku bulan-bulan berikutnya** (lihat "Penolakan `BOOKS_CLOSED` dan tutup buku bulan berikutnya" di 29.5) | ya |
| **Tanggal pembayaran tidak setelah saldo awal akun** (`ACCOUNT_OPENING_DATE`) | Tanggal pembayaran sama dengan atau sebelum tanggal saldo awal akun penerima | Periksa tanggal saldo awal akun penerima; bila keliru, koreksi lalu Proses ulang. Bila benar: tangani manual, Tandai selesai | ya |
| **Waktu pembayaran di masa depan** (`PAID_AT_IN_FUTURE`) | Waktu bayar yang dilaporkan lebih dari 5 menit di depan jam server FMS | Periksa jam server website. Begitu waktunya sudah lewat menurut jam FMS, Proses ulang | ya |
| **Total tagihan tidak sama dengan harga dikurangi diskon** (`PRICE_MISMATCH`) | Harga, diskon, dan total dari website tidak konsisten | Perbaiki pendaftaran di website, minta website mengirim ulang. Bila uang sudah diterima dan pesanan sah: tangani manual, Tandai selesai | tidak |
| **Data pendaftaran berbeda dari pembayaran pertama** (`REGISTRATION_MISMATCH`) | Harga, diskon, program, **jadwal program**, atau email pada kiriman ini berbeda dari invoice pesanan yang sama (kiriman ulang ID pembayaran yang sama dengan isi pendaftaran berbeda juga ditolak, tidak lagi diabaikan); **atau** ID pesanan itu milik pesanan **kredensial lain** (nama kredensial pengirim tertera di baris) | Bandingkan invoice di FMS dengan data website, samakan di website, minta kirim ulang. Bila yang berbeda **jadwalnya** (website mengubah jadwal setelah invoice terbit): FMS tidak menyinkronkannya otomatis — ubah manual lewat **Ubah jadwal** pada invoice (bab Periode Program & Jadwal Pengakuan Pendapatan), catat pembayaran yang ditolak secara manual pada invoice pesanan, lalu Tandai selesai. Bila yang tertera kredensial lain: pastikan website memakai satu kredensial (rotasi, bukan kredensial baru). Bila kiriman ini yang keliru: Tandai selesai | tidak |
| **Pembayaran melebihi sisa tagihan** (`OVERPAYMENT`) | Nominal melebihi sisa tagihan **setelah nota kredit** (mis. pembayaran ganda) | Periksa riwayat di website dan Midtrans. Kelebihan tidak dibukukan otomatis: lakukan refund/penyesuaian manual, lalu Tandai selesai | tidak |
| **ID pembayaran dipakai ulang dengan isi berbeda** (`EXTERNAL_ID_REUSED`) | ID pembayaran yang sama dikirim lagi dengan nominal, waktu, atau pesanan berbeda; **atau** ID itu sudah tercatat pada pesanan **kredensial lain** | Pembayaran asli tetap tercatat apa adanya. Periksa kiriman website (kemungkinan kesalahan program atau dua kredensial yang bercampur); Tandai selesai beserta alasan | tidak |
| **Jenis pembayaran tidak sesuai nominal** (`KIND_MISMATCH`) | Pembayaran *penuh* harus sebesar total (dan menjadi pembayaran pertama); *DP* harus kurang dari sisa tagihan | Periksa di website, minta kirim ulang dengan jenis yang benar; atau tangani manual lalu Tandai selesai | tidak |
| **Jenis pembayaran belum didukung** (`KIND_NOT_SUPPORTED`) | **Pelunasan** DP belum diotomasi | Catat pelunasan secara manual pada invoice pesanannya (menu Pembayaran; akun Midtrans boleh dipilih sebagai *Diterima di* karena invoice pesanan itu asal website, lihat bagian {{ref:29.9}}), lalu **Tandai selesai** beserta alasan | tidak |
| **Invoice pesanan ini sudah dibatalkan** (`INVOICE_CANCELLED`) | Ada pembayaran baru untuk pesanan yang invoicenya sudah Anda batalkan | Periksa dengan website; tangani manual (mis. terbitkan invoice baru dan catat pembayarannya, atau refund), lalu Tandai selesai | tidak |
| **Jadwal program tidak ada/tidak lengkap (era buku akrual)** (`PROGRAM_PERIOD_REQUIRED`) | Invoice bertanggal pada era buku akrual wajib berperiode pelaksanaan program (pendapatan diakui saat program berjalan), tetapi kiriman tidak membawa jadwal yang dapat dipakai: kosong, hanya satu tanggal, atau lebih dari 366 hari (mis. program belajar mandiri). FMS **tidak memilih tanggal sendiri** | Bila program memang berjadwal: perbaiki jadwal di website lalu minta website mengirim ulang (kunci idempotensi baru). Bila pendapatan produk ini memang diakui saat terbit: **Administrator atau Finance Manager menandai produk `WEB-<id>`** (Produk → **Edit** → ubah **Pengakuan pendapatan (buku akrual)** menjadi "Bukan program — diakui saat invoice terbit"), lalu **Proses ulang** — keputusan akuntansi per produk, lihat 29.4 | ya |
| **Jadwal program terbalik (selesai sebelum mulai)** (`PROGRAM_PERIOD_INVALID`) | Tanggal selesai lebih awal daripada tanggal mulai pada invoice era buku akrual | Perbaiki data jadwal di website (tanggal kalender WIB), minta kirim ulang. Bila uang sudah diterima dan perlu ditangani manual: Tandai selesai | tidak |
| **Sisa tagihan sudah habis oleh nota kredit** (`SETTLED_BY_CREDIT_NOTE`) | Invoice pesanan ini sudah punya nota kredit terbit sehingga sisa yang masih dapat dibayar (sisa tagihan dikurangi nota kredit) nol atau lebih kecil daripada pembayaran ini | Bila nota kredit **keliru**: Finance Manager membatalkannya (menu Nota Kredit), lalu **Proses ulang**. Bila nota kredit **benar**: kembalikan uang peserta (Refund), lalu **Tandai selesai** beserta alasan | ya |
| **Pembayaran kartu belum berstatus accept (fraud status)** (`FRAUD_NOT_ACCEPTED`) | Pembayaran kartu dilaporkan berstatus *capture*, tetapi `fraudStatus` dari Midtrans bukan *accept* (*challenge* atau *deny*) atau tidak dikirim website. Uang **belum pasti diterima**, jadi FMS tidak menerbitkan invoice dan tidak mencatat pembayarannya (keputusan CEO #113) | **Jangan dicatat manual dulu.** Periksa transaksinya di dasbor Midtrans. Bila Midtrans sudah menyetujuinya (*accept*/*settlement*): minta website mengirim ulang dengan status terbaru (kunci idempotensi baru) — barisnya menutup sendiri. Bila ditolak (*deny*) atau tidak jadi dibayar: **Tandai selesai** beserta alasan | tidak |
| **Perusahaan berstatus PKP, invoice web diterbitkan tanpa PPN** (`TAX_PROFILE_MISMATCH`) | Pengaturan perusahaan menandai lembaga sebagai PKP, padahal invoice dari website diterbitkan tanpa PPN (keputusan CEO #110: lembaga non-PKP). Pesanan **baru** ini tidak diterbitkan; tidak ada invoice, pelanggan, produk, atau pembayaran yang dibuat | **Administrator** memeriksa **Pajak → Ubah profil pajak** (hanya Administrator). Bila lembaga memang bukan PKP: hilangkan centang PKP, lalu **Proses ulang**. Bila lembaga sudah PKP: **jangan** mengubah profil; integrasi belum mendukung PPN — buat invoice (dengan PPN) dan catat pembayarannya manual, **Tandai selesai** beserta alasan, dan laporkan ke CEO untuk keputusan baru | ya |

<!--role:FINANCE-->
Langkah Finance Manager pada tabel di atas ada di: **Tutup Buku → Membuka kembali** (Bab {{ref:14.3}}), **Pembayaran** untuk mencatat manual (Bab {{ref:6.1}}), dan **Refund** (Bab {{ref:6.7}}). Hal yang menjadi wewenang **Administrator** (akun penerima, go-live, penomoran, saldo awal akun) Anda teruskan kepadanya.
<!--/role-->
<!--role:ADMIN-->
Langkah Administrator pada tabel di atas ada di: Pengaturan → **Integrasi** (Bab {{ref:20}}), Pengaturan → **Penomoran invoice** (Bab {{ref:17.3}}), dan Pengaturan → **Keuangan** untuk saldo awal akun (Bab {{ref:18.2}}). Membuka kembali periode, mencatat pembayaran manual, dan refund dapat Anda lakukan sendiri atau diteruskan ke Finance Manager.
<!--/role-->

Alasan di luar daftar ini kadang muncul pada baris yang sudah ada (mis. **Proses ulang** gagal karena tanggal go-live digeser ke setelah tanggal pembayaran — `BEFORE_GO_LIVE`). Halaman selalu menampilkan pesan penolakan FMS dan petunjuk umum untuk kasus itu.

## 29.4 Memperbaiki: Proses ulang

**Proses ulang** menjalankan **kembali pemrosesan yang sama persis** seperti saat kiriman asli datang: pelanggan, produk, invoice terbit, lalu pembayaran dicatat ke akun penerima. Datanya diambil dari kiriman yang tersimpan, atas nama kredensial pengirim (pelakunya tampil sebagai `Integrasi: <nama kredensial>`), dengan **pengaturan kredensial saat ini** (akun penerima dan go-live yang baru Anda perbaiki).

1. Pastikan penyebabnya sudah diperbaiki (tabel 29.3).
2. Pada baris yang bersangkutan klik **Proses ulang**. Dialog menampilkan peserta, alasan penolakan terakhir, dan cara memperbaikinya.
3. Klik **Proses ulang sekarang**.
4. Hasilnya:
   - **Berhasil** — muncul pemberitahuan "Pembayaran dicatat pada invoice …; pengecualian selesai." Baris pindah ke tab *Sudah diproses*; invoice terbit dan pembayaran tercatat di akun penerima. Bila ternyata pembayaran itu **sudah tercatat sebelumnya** (mis. website sempat mengirim ulang dan berhasil), muncul pemberitahuan bahwa pengecualian ditutup — pembayaran **tidak pernah dicatat dua kali**.
   - **Belum berhasil** — dialog tetap terbuka dengan alasan terbaru ("Belum berhasil (KODE): …"). Baris tetap *Menunggu penanganan* dan **Percobaan** bertambah. Perbaiki penyebab yang disebut, lalu coba lagi.

### Pesanan tanpa jadwal (era buku akrual): tandai produk, lalu Proses ulang

Mulai 1 Januari 2027 setiap invoice wajib berperiode pelaksanaan program, karena pendapatan pelatihan diakui **saat program berjalan** (bukan saat uang masuk). Bila website mengirim pesanan **tanpa jadwal yang dapat dipakai** (kosong, hanya satu tanggal, atau berentang lebih dari 366 hari seperti program belajar mandiri), FMS **menolaknya ke Pengecualian** dengan alasan *Jadwal program tidak ada/tidak lengkap* — FMS **tidak pernah memilih tanggal sendiri**, karena itu akan menggeser laba antar bulan. Yang Anda lakukan:

1. **Akuntan memutuskan per produk** bagaimana pendapatan produk itu diakui. Program yang sebenarnya berjadwal: minta website memperbaiki jadwalnya dan mengirim ulang.
2. Bila pendapatan produk itu **memang diakui saat invoice terbit** (mis. belajar mandiri): **Administrator atau Finance Manager** membuka **Produk**, mencari produk `WEB-<id program>` (produk ini **tetap tersimpan** walau pesanannya ditolak, jadi Anda dapat langsung menandainya; ia baru ada setelah pesanan pertama program itu tiba, dan Anda tidak dapat membuatnya lebih dulu karena awalan `WEB-` dicadangkan), memilih **Edit**, lalu pada **Pengakuan pendapatan (buku akrual)** pilih **Bukan program — diakui saat invoice terbit** dan simpan. Hanya Administrator dan Finance Manager yang dapat mengubah pilihan ini. **Kode produk `WEB-<id>` terkunci** (awalan `WEB-` dicadangkan untuk integrasi): jangan mencoba mengubah kodenya, cukup ubah **Pengakuan pendapatan**.
3. Kembali ke **Pengecualian integrasi** dan klik **Proses ulang**. FMS membaca ulang penandaan produk saat Proses ulang, sehingga pesanan kini diterbitkan dan pendapatannya diakui penuh pada tanggal invoice. Pesanan lain dari produk yang sama ikut berhasil begitu dikirim/diproses ulang.

Karena produk `WEB-<id>` baru ada sesudah pesanan pertama programnya tiba, **pesanan web pertama untuk tiap program tanpa jadwal berhenti sekali di Pengecualian** bila produknya belum pernah ditandai; langkah 2–3 di atas **cukup dilakukan sekali per program**, dan pesanan berikutnya program itu langsung terbit. Pesanan tanpa jadwal lain yang datang sebelum produk ditandai ikut tertahan sampai langkah itu dikerjakan. Akuntan memutuskan kebijakan pengakuan tiap program **sebelum go-live**, supaya pesanan pertama yang sudah dibayar peserta ini diselesaikan pada hari ia muncul (peninjau harian kotak ini: Alfina Nur Atika; cadangan Elva Aditya). Bila prosedur ini terasa memberatkan, fitur "siapkan produk lebih awal" dapat diajukan kepada CEO setelah masa pembekuan (23 Des 2026 – 5 Jan 2027).

Anda **tidak** mengisi tanggal program saat Proses ulang (tidak ada layar untuk itu): jalannya hanya dua — website memperbaiki jadwal dan mengirim ulang, atau produk ditandai. Jadwal yang sah **selalu dipakai** walau produknya bertanda "diakui saat terbit". Perubahan jadwal oleh website **sesudah** invoice terbit tidak otomatis: ubah manual lewat **Ubah jadwal** pada invoicenya (izin Administrator/Finance Manager).

> **Status keputusan:** perlakuan di atas (pesanan tanpa jadwal ditolak ke Pengecualian dan akuntan memutuskan per produk) adalah **keputusan CEO #115** (butir WI-1 kontrak integrasi v1.1; ~~usulan — menunggu keputusan CEO~~). FMS tidak menebak tanggal; akuntan memutuskan per produk, dan produk boleh ditandai "diakui saat terbit". Prosedur pesanan web **pertama** tiap program (tertahan sekali, tandai produk, Proses ulang, sekali per program) adalah **keputusan CEO #148**.

Hal yang perlu diketahui:

- Pada alasan yang **tidak dapat diperbaiki di FMS** (kolom terakhir tabel 29.3 "tidak"), dialog memberi peringatan: memproses ulang isi yang sama akan ditolak lagi kecuali keadaan di FMS ikut berubah. Pilihan yang benar biasanya website mengirim ulang data yang sudah dibetulkan, atau **Tandai selesai**. Satu catatan untuk *Jadwal program terbalik* (`PROGRAM_PERIOD_INVALID`): Proses ulang memang ditolak lagi selama produknya bukan "diakui saat terbit" (jadwal yang tersimpan tidak dapat diperbaiki di FMS); tetapi bila akuntan memutuskan produk itu diakui saat terbit dan Anda menandainya, Proses ulang **berhasil** karena penanda mengalahkan jadwal.
- Tombol **Proses ulang** **nonaktif** bila kredensial pengirim sudah **dicabut** (Pengaturan → Integrasi), atau bila kredensial itu **tidak lagi berizin mengirim pembayaran** (izin/scope *participant-payments:write* sudah dicabut — tampil keterangan di bawah baris). Hak kredensial diperiksa ulang pada saat Anda menekan Proses ulang, bukan hanya saat pembayaran pertama datang; penolakan karena ini **tidak mengubah apa pun** (percobaan tidak bertambah). Minta Administrator mengembalikan izinnya lalu Proses ulang, atau gunakan **Tandai selesai** beserta alasan.
- Bila dua orang menekan hampir bersamaan, yang kedua mendapat pemberitahuan bahwa pembayaran itu sudah tercatat atau pengecualiannya sudah ditangani; tidak pernah ada pencatatan ganda.
- Setiap Proses ulang — berhasil atau gagal — tercatat di **Audit Log** (siapa, kapan, hasil).
- **FMS tidak memberi tahu website** secara otomatis. Bila website menunggu untuk mengirim email invoice ke peserta, sampaikan kepada admin website bahwa pengecualian sudah diproses agar mereka menekan *Kirim ulang* (kiriman ulang itu dijawab "sudah tercatat" tanpa membuat apa pun yang baru).

## 29.5 Menangani di luar jalur: Tandai selesai

Pakai **Tandai selesai** bila pembayaran itu sudah Anda tangani **di luar** jalur otomatis, atau memang tidak perlu dibukukan — misalnya sudah dicatat manual pada invoice yang benar, pelunasan DP yang Anda catat sendiri, atau kiriman yang keliru sementara pembayaran pertamanya sudah benar.

1. Klik **Tandai selesai** pada barisnya.
2. Isi **Alasan** (minimal 5 karakter). Contoh: *Sudah dicatat manual pada invoice 00450 tanggal 12 Jan; bukti mutasi bank cocok.*
3. Klik **Tandai selesai**. Baris pindah ke tab *Ditandai selesai*, lengkap dengan nama Anda, waktu, dan alasan.

> **Penting:** **Tandai selesai tidak membukukan apa pun.** Bila uang peserta sudah masuk dan belum tercatat di FMS, catat dulu secara manual (invoice pesanan itu → **Pembayaran**), baru tandai selesai. Keputusan dan alasan Anda tercatat di Audit Log.

### Proses ulang atau Tandai selesai?

| | **Proses ulang** | **Tandai selesai** |
|---|---|---|
| Apa yang dilakukan FMS | Menjalankan ulang pemrosesan: invoice terbit dan pembayaran dicatat | Tidak mencatat apa pun |
| Kapan dipakai | Penyebab sudah diperbaiki **di FMS** (periode dibuka, akun/penomoran diatur) | Sudah ditangani manual, tidak perlu dibukukan, atau kiriman yang keliru |
| Alasan tertulis | Tidak perlu | **Wajib** (≥ 5 karakter) |
| Bila gagal | Tetap menunggu, percobaan bertambah | Tidak ada (satu keputusan) |
| Hasil | *Sudah diproses* | *Ditandai selesai* |

### Penolakan `BOOKS_CLOSED` dan tutup buku bulan berikutnya

Pembayaran yang ditolak karena **bulannya sudah ditutup** (`BOOKS_CLOSED`) tidak hilang: ia masuk kotak sebagai pengecualian *Menunggu penanganan* yang **bertanggal bayar di bulan yang sudah tertutup**. Bulan yang sudah tertutup itu **tetap tertutup**, tetapi baris tersebut **memblokir tutup buku bulan-bulan berikutnya**: butir wajib *pengecualian integrasi menunggu penanganan bertanggal ≤ akhir bulan* menghitung **semua** pengecualian terbuka yang bertanggal bayar sampai akhir bulan yang akan ditutup, termasuk yang berasal dari bulan lama. Jadi tutup buku bulan berikutnya **ditolak sampai baris itu selesai** — **Tandai selesai** beserta alasan (setelah pembayarannya Anda catat manual pada tanggal di periode yang masih terbuka, bila memang perlu dibukukan), atau buka kembali bulan yang tertutup, **Proses ulang**, lalu tutup lagi.

Hal yang sama berlaku bagi pengecualian apa pun (bukan hanya `BOOKS_CLOSED`) yang **tercatat sesudah** bulannya ditutup. Bila sebuah penolakan datang **tepat saat** tutup buku bulan itu sedang berjalan, FMS menahannya sampai penutupan selesai lalu mencatatnya — pengecualian tidak pernah terselip di antara pemeriksaan dan penyimpanan penutupan. Urutannya selalu jelas: tercatat lebih dulu ⇒ penutupan ditolak; penutupan lebih dulu ⇒ pengecualian tercatat sesudahnya dan berlaku seperti di atas.

## 29.6 Setelah itu: penutupan otomatis dan kiriman ulang website

- Bila website **mengirim ulang** pembayaran yang sama dan **berhasil** (mis. setelah Anda memperbaiki penyebabnya), baris *Menunggu penanganan* menutup **sendiri** menjadi *Sudah diproses* (tertulis "kiriman ulang web").
- Baris *Ditandai selesai* **tidak berubah** oleh kiriman yang berhasil — keputusan Anda dihormati.
- Bila website mengirim ulang pembayaran yang sama dan **ditolak lagi**, baris yang sudah ditutup **dibuka kembali** dan **Percobaan** bertambah.
- Satu pembayaran hanya satu baris, berapa pun kali dikirim ulang.
- **Data pribadi pada baris lama dikaburkan (keputusan #120).** Lebih dari **90 hari** sesudah sebuah baris ditutup (*Sudah diproses* atau *Ditandai selesai*), nama, email, telepon, dan instansi peserta di dalamnya diganti `[dikaburkan]` oleh pekerja harian; ID pesanan, nominal, tanggal bayar, dan program tetap terlihat, dan pencarian nama atau email tidak lagi menemukan baris itu. Baris yang masih *Menunggu penanganan* tidak pernah dikaburkan. Catat hal penting yang Anda perlukan (mis. nomor invoice) di **alasan** Tandai selesai **tanpa** menuliskan nama atau email peserta.

## 29.7 Hasil di menu lain — dan mengapa pendapatan belum muncul

Pembayaran peserta yang berhasil dibukukan tampil seperti biasa:

- **Pelanggan:** peserta dibuat otomatis. Daftar Pelanggan secara bawaan menampilkan pelanggan yang Anda input; pilih **Sumber → Web utama** (atau **Semua**) untuk melihat peserta, yang bertanda lencana **Web**. Satu email = satu pelanggan; nama pelanggan yang sudah ada tidak ditimpa.
- **Invoice:** terbit otomatis dengan satu baris (`<program> — Peserta: <nama> — Jadwal: …`), tanpa PPN, bertanggal sama dengan tanggal bayar, dengan **jatuh tempo = tanggal bayar + termin** (bawaan: *jangka waktu default* di Pengaturan → Perusahaan & dokumen, mis. 4 hari kalender; Administrator dapat menetapkan termin lain pada kredensial website). Dengan begitu invoice DP **tidak langsung tampil terlambat** di Daftar Piutang, dashboard, dan lonceng: baru terlambat setelah jatuh tempo lewat dan sisa tagihan belum dilunasi. DP menghasilkan invoice berstatus *Sebagian* (PDF: Pembayaran diterima dan Sisa Tagihan); pembayaran penuh langsung *Lunas* (PDF berjudul KWITANSI). Pembuatnya tertulis `Integrasi: <nama kredensial>`.
- **Pembayaran** dan **Kas & Bank:** pembayaran bermetode "Midtrans – …" masuk ke akun penerima sebesar **nominal program saja** — biaya layanan Midtrans tidak dibukukan di FMS.
- **Laporan akrual (resmi) dan laporan kas (manajemen) berbeda — itu wajar.** Laporan **resmi** memakai basis **akrual**: saat invoice terbit, nilainya dibukukan sebagai *Pendapatan Diterima di Muka* (2-1300) dan piutang (1-1300); pembayaran peserta hanya mengurangi piutang dan menambah saldo akun Midtrans; **pendapatan (4-1100) baru diakui hari demi hari saat program berjalan** (atau penuh saat terbit bila produknya "diakui saat terbit", atau bagian hari program yang sudah lewat saat invoice terbit). Karena itu pada bulan peserta membayar, **uang sudah masuk akun Midtrans tetapi pendapatan laporan resmi bulan itu masih 0** — itu **bukan** pembayaran yang hilang. Laporan manajemen **basis kas** tetap menampilkan pendapatan saat uang diterima. Contoh: pesanan 3.250.000, DP 1.000.000 pada 10 Jan 2027, program 15–19 Feb 2027 → laba kas Januari 1.000.000 tetapi laba akrual Januari 0; 3.250.000 diakui pada 19 Feb. Total keduanya sama, **waktunya berbeda**. Jangan menjumlahkan keduanya, dan jangan menganggap selisihnya sebagai kesalahan.
- **Nota kredit dan refund:** bila invoice pesanan sudah punya **nota kredit**, sisa yang masih dapat dibayar adalah sisa tagihan **dikurangi** nota kredit — pembayaran peserta yang melebihinya ditolak (*Pembayaran melebihi sisa tagihan* atau *Sisa tagihan sudah habis oleh nota kredit*). Status pesanan di website membaca nilai ini dari FMS (sisa yang dapat dibayar dan penanda "selesai (nota kredit)"); PDF invoice **tidak berubah** dan tetap menampilkan "Sisa Tagihan" menurut pembayaran.
<!--role:FINANCE-->
- **Pencairan ke bank:** saat Midtrans mencairkan dana, Anda mencatat **Transfer** dari akun Midtrans ke rekening bank (Bab {{ref:8.2}}). Selisih kecil antara biaya layanan dan jumlah cair dibereskan dengan **entri kas pada akun Midtrans** sebelum transfer: kategori **4-2100** (uang masuk) bila yang cair lebih, atau **6-1800** (uang keluar) bila kurang; kategori lain ditolak (bagian {{ref:29.9}}). Pelunasan DP, refund, dan pembatalan dari website **belum otomatis**: dicatat manual di FMS (pelunasan manual ke akun Midtrans, dan refund yang dibayar keluar dari akun itu, hanya pada invoice pesanan website itu, bagian {{ref:29.9}}).
<!--/role-->
<!--role:ADMIN-->
- **Pencairan ke bank:** saat Midtrans mencairkan dana, Finance Manager mencatat **Transfer** dari akun Midtrans ke rekening bank; selisih pencairan dicatat sebagai entri kas berkategori 4-2100 (lebih) atau 6-1800 (kurang). Pelunasan DP, refund, dan pembatalan dari website **belum otomatis**: dicatat manual di FMS. Apa yang masih boleh dicatat manual pada akun Midtrans: bagian {{ref:29.9}}.
<!--/role-->

## 29.8 Pencocokan settlement Midtrans (harian)

FMS **tidak memercayai website begitu saja** (keputusan CEO #113): pembayaran peserta dari website berstatus **Belum dicocokkan** sampai FMS melihatnya di **laporan settlement Midtrans** (CSV dari dashboard Midtrans) dengan **nominal bruto yang sama persis**. Pelaksana harian: **Alfina Nur Atika** (Administrator); cadangan: **Elva Aditya** (Finance Manager) saat Alfina berhalangan (#117). Menunya **Pencocokan settlement** (Administrator dan Finance Manager; Staf tidak melihatnya). Pencocokan hanya **bukti** — tidak membuat jurnal dan tidak mengubah invoice atau pembayaran; selisih pencairan ke BCA tetap Anda bereskan di luar halaman ini (Transfer; selisih menurut keputusan #109).

**Mengimpor laporan (setiap hari kerja):**

1. Di dashboard Midtrans, ekspor **laporan settlement (CSV)** sejak impor terakhir. Rentang boleh **tumpang tindih** — baris yang sudah cocok tidak berubah, dan **refund/chargeback atau fraud yang sudah tercatat tidak hilang** karena laporan yang lebih lama diunduh dan diimpor lagi (pembayaran itu tetap Selisih sampai ada baris yang **bertanggal lebih akhir** dan sah). Yang dibandingkan adalah **kolom tanggal yang sejenis**: tanggal *settlement* hanya dengan tanggal *settlement*, tanggal *transaksi* hanya dengan tanggal *transaksi* — laporan yang kolom tanggalnya berbeda jenis (mis. refund di laporan berkolom *Transaction Time*, settlement di laporan berkolom *Settlement Time*) **tidak saling menggantikan**, jadi refund tidak hilang walau tanggal settlement-nya tampak lebih baru. Kabar refund/chargeback juga **tetap dikenali walau ID transaksi di barisnya berbeda** dari yang dikirim web (alasannya tetap *Refund / chargeback*, bukan *ID transaksi berbeda*, dan sama lengketnya); baris biasa (mis. settlement) dengan ID transaksi berbeda tetap muncul sebagai *ID transaksi berbeda* dan dapat dikoreksi dengan berkas koreksi. Tanggal berzona (UTC atau offset) diubah ke WIB; tanggal tanpa zona dianggap sudah WIB. Bila refund sudah **tergantikan** oleh baris sah yang lebih baru, baris bermasalah lain di laporan yang sama (mis. status `pending`, nominal berbeda, ID transaksi lain) **tetap membuat pembayaran Selisih** dengan alasannya sendiri — refund yang sudah tergantikan tidak menyembunyikannya. **Jangan membuka lalu menyimpan ulang** berkas di spreadsheet (id dan angka rusak).
2. Buka **Pencocokan settlement** → **Impor laporan settlement** → pilih berkas (atau tempel isinya) → **Pratinjau**. Belum ada yang tersimpan. Periksa: kolom **Order ID** dan **Nominal bruto** terbaca benar; jumlah **baris ditolak**; **selisih**; dan **status dibalik** (pembayaran yang sebelumnya cocok kini selisih, atau sebaliknya — wajib dicentang bila ada).
3. Klik **Impor ke FMS**. Hasilnya tercatat di **Riwayat impor** dan Audit Log. Berkas yang **isinya sama persis** dengan yang pernah diimpor ditolak.

**Membaca hasilnya.** Kartu di atas dan tab memisahkan tiga keadaan:

| Status | Artinya | Yang Anda lakukan |
|---|---|---|
| **Belum dicocokkan** | Belum muncul di laporan yang pernah diimpor. **Belum terbukti.** Kolom **Umur** = hari sejak dibayar; **Terlambat** bila lebih dari 2 hari | Impor laporan yang lebih baru. Bila tetap tidak muncul, periksa di dashboard Midtrans; **jangan menganggap uangnya diterima**; laporkan ke penanggung jawab sisi website (CEO) |
| **Selisih** | Muncul di laporan tetapi ada yang berbeda — nominal, refund/chargeback, status bukan settlement, id transaksi berbeda, fraud status bukan accept, atau **status yang kosong/tidak dikenal** (sel status kosong pada berkas yang punya kolom status dianggap bukan bukti). Alasan dan **tindak lanjut** tertera pada barisnya. Untuk refund/chargeback dan fraud bukan accept, rincian baris juga menyebut **ID transaksi** pada baris laporan yang bermasalah (mis. `… ID transaksi "trx-X"`), sehingga refund transaksi yang berbeda dapat dibedakan | Periksa di dashboard Midtrans, selesaikan penyebabnya, lalu impor laporan koreksi (selisih menjadi Cocok bila bukti sah); bila sudah ditelusuri tetapi selisihnya memang tetap ada, beri **catatan tinjauan** (di bawah). **Selisih refund/chargeback dan fraud bersifat lengket:** hanya laporan dengan baris **bertanggal lebih akhir** yang sah yang membalikkannya; **mengimpor ulang laporan lama bukan cara membersihkan lonceng** |
| **Cocok** | Terbukti: order id dikenal dan nominal bruto sama persis | — |

Baris laporan yang order id-nya **tidak dikenal** hanya **informasi** (mungkin pesanan lain atau pembayaran web yang belum sampai ke FMS), bukan galat. FMS belum mendukung refund web: refund/chargeback di laporan tampil sebagai Selisih untuk ditangani manual.

**Lonceng dan notifikasi.** Lonceng menampilkan **"N pembayaran web belum dicocokkan lebih dari 2 hari"** dan **"N selisih settlement belum ditinjau"**; keduanya **hilang sendiri** saat sudah bersih. Bila notifikasi desktop aktif (Bab {{ref:1.5}}), Administrator **dan** Finance Manager menerima **satu ringkasan per hari kerja** (kategori *Pencocokan settlement Midtrans*), hanya bila ada yang perlu ditindaklanjuti. Kedua angka **hanya menghitung yang belum ditinjau**: pembayaran yang sudah diberi **catatan tinjauan** tidak dihitung lagi, tetapi tetap tampil di tabnya.

**Catatan tinjauan (keputusan #121).** Selisih dan pembayaran yang belum dicocokkan tidak dapat "dihapus" dari daftar, dan **mengimpor ulang laporan lama bukan cara membersihkan lonceng**. Bila Anda sudah **menelusurinya** (mis. refund yang sudah dicatat manual, atau pembayaran yang memang belum cair di Midtrans), klik **Tinjau** pada barisnya, tulis hasilnya (**minimal 5 karakter**: apa yang diperiksa dan hasilnya), lalu **Simpan catatan**. Akibatnya:

- baris itu diberi badge **Ditinjau** berikut nama Anda, tanggal, dan alasannya. **Statusnya tidak berubah**: Selisih tetap Selisih dan tetap tampil di tabnya; tidak ada jurnal, pembayaran, atau invoice yang berubah;
- pembayaran itu **tidak lagi dihitung** di lonceng dan ringkasan harian;
- catatan **tidak dapat diubah atau dihapus**. Semua catatan tersimpan di **Riwayat tinjauan** pada baris itu (terbaru di atas); untuk menambah keterangan, klik **Tambah catatan**;
- bila laporan berikutnya **mengubah alasan selisihnya** (mis. dari *Nominal berbeda* menjadi *Refund / chargeback*), atau pembayaran yang sempat Cocok **kembali Selisih**, baris itu **otomatis kembali "Belum ditinjau"** dan menyala lagi di lonceng: tinjau keadaan yang baru. Pembayaran yang menjadi Cocok keluar dari lonceng dengan sendirinya;

- hal yang sama berlaku bila alasannya **sama** tetapi **nominal di laporan atau isi barisnya berubah** — mis. selisih *Nominal berbeda* yang tadinya Rp2.500 (sudah Anda tinjau sebagai selisih biaya) di laporan berikutnya menjadi Rp5.000.000, atau status yang tadinya *pending* menjadi *deny*, atau baris refund/chargeback (atau fraud bukan accept) kini berasal dari **transaksi lain** (ID transaksi berbeda) walau status dan nominalnya sama — refund yang baru itu belum Anda tinjau. Rincian dan nominal laporan di halaman **diperbarui** ke yang terbaru dan catatan lama **tidak berlaku lagi** (tetap ada di Riwayat tinjauan): tinjau lagi keadaan yang baru. Sebaliknya, mengimpor laporan lain yang **memuat bukti yang sama** (nominal, status, dan ID transaksi yang sama, walau barisnya bergeser atau tanggalnya berbeda) **tidak** menggugurkan catatan Anda;
- saring daftar dengan **Tinjauan** (belum / sudah ditinjau). Hanya Administrator dan Finance Manager yang dapat meninjau; pembayaran yang sudah Cocok tidak dapat ditinjau.

**Tinjauan bukan cara menutup selisih:** selisih tetap dicatat dan tetap dilihat; catatan hanya menghentikan pengingat selama keadaannya sama. Jangan menulis catatan sebelum benar-benar menelusuri pembayarannya — alasan Anda dibaca Finance dan auditor.

<!--role:ADMIN-->
**Peran Anda (pelaksana harian).** Lakukan langkah impor setiap hari kerja, tinjau tab *Selisih* dan *Belum dicocokkan* (beri **catatan tinjauan** pada yang sudah ditelusuri), lalu **Pengecualian integrasi** (peninjau harian kotak itu juga Anda, #107). Bila Anda berhalangan, Finance Manager menggantikan — kedua peran dapat mengimpor dan tidak saling menimpa.
<!--/role-->
<!--role:FINANCE-->
**Peran Anda (cadangan, dan tinjauan mingguan).** Saat Administrator pelaksana berhalangan, Anda menjalankan langkah impor di atas dan meninjau **Pengecualian integrasi** harian. Selain itu, syarat integrasi (#107) meminta Finance Manager **meninjau daftar invoice otomatis setiap pekan**: buka **Pencocokan settlement** (setiap baris bertaut ke invoicenya) dan **Pelanggan → Sumber → Web utama**; periksa nominal, nama program, jatuh tempo, dan beberapa PDF; cocokkan jumlahnya dengan dashboard Midtrans. Tinjauan **invoice** mingguan ini tidak punya tanda di sistem — catat hasilnya di catatan kerja Finance (catatan tinjauan di atas hanya untuk selisih dan belum-dicocokkan per pembayaran). **Sebelum menutup buku**, kotak *Pengecualian integrasi* harus **bersih** (tab *Menunggu penanganan* nol), dan tidak ada *Selisih* yang belum dijelaskan atau *Belum dicocokkan* terlambat yang belum ditelusuri (Bab {{ref:14.2}}). Pemeriksaan tutup buku **menolak** penutupan selama masih ada pengecualian terbuka bertanggal bayar sampai akhir bulan itu (butir **wajib**, tidak dapat diakui; keputusan #123): selesaikan lewat **Proses ulang**, atau **Tandai selesai** beserta alasan. *Selisih* dan *Belum dicocokkan* lebih dari 2 hari yang **belum diberi catatan tinjauan** muncul sebagai butir **peringatan** — jangan diakui begitu saja: telusuri dulu, lalu beri catatan tinjauan.
<!--/role-->

> **Format CSV Midtrans belum teruji dengan berkas nyata.** Pembaca berkas memakai daftar nama kolom yang diasumsikan. Sebelum go-live, Alfina Nur Atika menguji dengan **berkas settlement nyata** di staging (syarat go-live, #113). Bila judul kolom tidak dikenali, FMS menolak berkas dengan pesan yang menyebut judul yang terbaca; kirim **hanya baris judul** (tanpa data peserta) ke tim teknis.

## 29.9 Akun Midtrans: yang boleh dicatat manual dan yang ditolak (keputusan CEO #145 dan #155)

Akun **Midtrans (dalam penyelesaian)** adalah **akun penampung payment gateway** (keputusan CEO #108): uang peserta masuk ke sana lewat integrasi dan keluar lewat **Transfer** ke rekening bank. Supaya saldonya tetap murni uang web yang belum cair, pencatatan **manual** pada akun itu dibatasi (keputusan CEO #145), begitu pula **refund yang dibayar keluar** darinya (keputusan CEO #155, melengkapi #145). Aturannya berlaku selama akun itu bertanda penampung — aktif atau nonaktif — dan tidak mengenai rekening bank atau kas biasa.

| Yang dicatat pada akun Midtrans | Hasil |
|---|---|
| **Pembayaran peserta dari website** (otomatis lewat integrasi) | Masuk seperti biasa |
| **Pelunasan manual** pada invoice **asal website** (invoice pesanan itu → **Catat pembayaran**, *Diterima di* = akun Midtrans) | **Boleh** |
| Pembayaran manual pada invoice yang **dibuat di sistem ini**, termasuk **DP** saat invoice diajukan atau diterbitkan | **Ditolak** — pilih rekening bank tempat uang benar-benar masuk |
| **Selisih pencairan lebih**: entri kas **uang masuk**, kategori **4-2100** Pendapatan Lain-lain | **Boleh** |
| **Selisih pencairan kurang**: entri kas **uang keluar**, kategori **6-1800** Administrasi & Biaya Bank | **Boleh** |
| Entri kas kategori **lain** (mis. biaya sewa, setoran pajak, pembayaran tagihan pemasok), atau 4-2100 sebagai uang keluar / 6-1800 sebagai uang masuk | **Ditolak** |
| **Transfer** akun Midtrans → rekening bank (pencairan) dan pembalikan transfer | **Boleh** |
| **Refund** yang dibayar keluar dari akun ini untuk invoice **asal website** (mis. refund peserta web yang dipotong Midtrans) | **Boleh** |
| **Refund** yang dibayar keluar dari akun ini untuk invoice yang **dibuat di sistem ini** | **Ditolak** — bayarkan dari akun asal pembayaran atau rekening lain yang benar-benar mengeluarkan uang (keputusan CEO #155). Refund **PPh saja** (tanpa uang keluar) tidak terkena |
| Pembalikan pembayaran, pembalikan refund, dan pembalikan entri kas | **Boleh** |
| Mengubah **saldo awal** atau **tanggal saldo awal** akun Midtrans | **Ditolak** (hanya Administrator yang dapat membuka dialog akun; nama, catatan, dan status aktif tetap boleh diubah) |

**Contoh pencairan** (angka contoh). Saldo akun Midtrans 1.000.000 (DP peserta). Midtrans mencairkan 995.000: (1) catat **pengeluaran** 5.000 dari akun Midtrans berkategori 6-1800 (selisih kurang), lalu (2) **Transfer** 995.000 dari akun Midtrans ke rekening bank. Saldo akun Midtrans kembali **0**. Bila yang cair lebih (mis. 1.003.000): catat **penerimaan** 3.000 berkategori 4-2100, lalu Transfer 1.003.000.

**Pesan yang akan Anda lihat.** Penolakan muncul saat **Simpan** sebagai pesan merah di bawah isian yang bersangkutan (teks lengkap di Lampiran D):

- entri kas, di bawah *Kategori* dan *Dibayar dari* / *Akun kas/bank*: *Akun penampung "…": hanya kategori 4-2100 (uang masuk) atau 6-1800 (uang keluar) untuk selisih pencairan (keputusan CEO #145). Pilih kategori itu, atau pilih akun kas/bank lain.*
- pembayaran invoice, di bawah *Diterima di*: *"…" adalah akun penampung payment gateway: hanya invoice asal website yang boleh dicatat pembayarannya ke sini (keputusan CEO #145). Pilih rekening bank tempat uang benar-benar masuk.*
- refund (Finance Manager), di bawah *Dibayar dari* pada dialog Refund: *"…" adalah akun penampung payment gateway: refund invoice yang dibuat di sistem ini tidak boleh dibayar dari sini (keputusan CEO #155, melengkapi #145). Pilih akun asal pembayaran ("…") atau rekening lain yang benar-benar mengeluarkan uang.* Nama akun asal pembayaran disebut bila diketahui dan bukan akun Midtrans itu sendiri; bila tidak, pesan hanya meminta rekening kas/bank yang benar-benar mengeluarkan uang.
- DP saat **Ajukan untuk verifikasi** atau **Setujui & terbitkan invoice**: pesan tampil di dalam dialog (tanpa pesan di bawah isian) dan memuat jalan keluarnya — staf mengganti akun penerima DP lewat **Edit draft**; Finance Manager memakai **Kembalikan ke staff** agar staf menggantinya. Invoice tetap draft dan nomornya belum terpakai.

**Pembayaran lama.** Pembayaran invoice yang dibuat di sistem ini yang sudah telanjur tercatat di akun Midtrans tidak diubah oleh aturan ini; refund atas pembayaran itu dibayar dari rekening bank atau kas lain, tidak dari akun Midtrans.

**Salah catat?** Balikkan entri atau pembayarannya lalu catat ulang pada kategori atau akun yang benar. **Koreksi kategori** (Kas & Bank → rekening koran) pada entri akun Midtrans ditolak seluruhnya, karena kategori penggantinya juga dipagari: pakai pembalikan, bukan Koreksi.

Layar tidak menyaring pilihan: kategori dan akun lain tetap tampil dan baru ditolak saat **Simpan**. Aturan ini dijaga di server, bukan di layar.

## Tips & Kesalahan Umum

- Biasakan membuka lonceng setiap hari; pengecualian yang dibiarkan membuat invoice dan penerimaan peserta tertunda.
<!--role:FINANCE-->
- **Jangan menutup buku melewati tanggal go-live** selagi masih ada pengecualian *Menunggu penanganan* bertanggal pada periode itu — semuanya akan ditolak `BOOKS_CLOSED` dan Anda harus membuka periode lagi. Bersihkan kotak ini lebih dulu (Bab {{ref:14.2}}). Penolakan `BOOKS_CLOSED` sendiri juga menjadi pengecualian terbuka yang memblokir tutup buku bulan berikutnya sampai ditandai selesai (29.5).
<!--/role-->
<!--role:ADMIN-->
- Pastikan **checklist kesiapan** di Pengaturan → Integrasi (Bab {{ref:20}}) selalu hijau: akun penerima aktif, go-live terisi, penomoran terkonfirmasi, buku belum ditutup sejak go-live.
<!--/role-->
- Jangan memakai **Tinjau** hanya untuk membersihkan lonceng: catatan tinjauan menyatakan pembayaran itu **sudah ditelusuri**, atas nama Anda, dan tidak dapat dihapus. Selisihnya sendiri tetap tercatat; impor ulang laporan lama tidak membersihkannya.
- Jangan memakai **Tandai selesai** hanya untuk membersihkan daftar: tanpa pencatatan manual, pembayaran peserta itu tidak ada di pembukuan.
- Jangan menonaktifkan akun penerima pembayaran selagi website masih mengirim; setiap pembayaran baru akan ditolak (*Akun penerima / go-live belum diatur*).
- **Putuskan kebijakan pengakuan pendapatan per produk SEBELUM go-live** (khususnya program belajar mandiri): tanpa keputusan, pesanannya menumpuk di Pengecualian dengan alasan *Jadwal program tidak ada/tidak lengkap*. Produk `WEB-<id>` tidak dapat dibuat lebih dulu (awalan `WEB-` dicadangkan): ia lahir dari pesanan pertama program itu, lalu Administrator atau Finance Manager menandainya dan menekan **Proses ulang** — sekali per program (keputusan CEO #148).
- Jangan mencatat entri kas atau pembayaran invoice lokal ke akun Midtrans "supaya cepat": sistem menolaknya (keputusan CEO #145). Catat selisih pencairan dengan kategori 4-2100/6-1800, dan uang antar-rekening lewat Transfer (bagian {{ref:29.9}}).
- Jangan mencatat **refund invoice yang dibuat di sistem ini** dengan *Dibayar dari* akun Midtrans: sistem menolaknya (keputusan CEO #155). Bayarkan dari akun asal pembayaran atau rekening yang benar-benar mengeluarkan uang; akun Midtrans hanya untuk refund invoice asal website (bagian {{ref:29.9}}).
- Selesaikan pengecualian **sebelum menutup bulan**: pemeriksaan Tutup Buku memuat butir **wajib** "pengecualian integrasi menunggu penanganan bertanggal ≤ akhir bulan" — selama ada, bulan itu **tidak dapat ditutup** (keputusan #123). Alasannya: menyelesaikannya sesudah bulan ditutup memaksa bulan itu dibuka kembali — dan membuka kembali bulan akrual yang sudah dibekukan itu mahal (foto penutupan dibatalkan dan harus dibekukan ulang berurutan). Pengecualian bertanggal bayar **sesudah** akhir bulan itu tidak menghalangi.
- Pencarian membantu mengaitkan pengecualian dengan pesan peserta: cari dengan email atau delapan karakter pertama ID pesanan.
