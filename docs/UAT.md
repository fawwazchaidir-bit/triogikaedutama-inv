# Lembar UAT (uji penerimaan pengguna) — uji paralel

Dipakai bersama [STAGING.md](STAGING.md) §8–§9. **P0** = wajib lulus untuk go-live; **P1** = harus lulus atau diterima tertulis oleh pemilik. Isi kolom *Hasil*
(✔ lulus / ✘ gagal + nomor temuan) beserta tanggal dan penguji. Satu skenario = satu pelaku; catat **bukti** (tangkapan layar/nomor invoice) untuk yang gagal.

> **Buku akrual (mulai 1 Januari 2027):** uji paralel bulan Januari 2027 — hitungan manual akuntan vs laporan sistem, kriteria go-live selisih 0 — ada di lembar terpisah [UAT-AKRUAL-JANUARI-2027.md](UAT-AKRUAL-JANUARI-2027.md).

## A. Akses & keamanan — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| A1 | Admin | Login pertama dengan password sementara | Dipaksa ganti password, lalu diarahkan ke **Keamanan** (wajib 2FA) | |
| A2 | Admin | Aktifkan 2FA (QR di aplikasi autentikator) → simpan kode pemulihan | Aktif; kode pemulihan tampil sekali; "Selesai" terkunci sampai dicentang | |
| A3 | Admin | Logout → login: password + kode | Tanpa kode tidak bisa masuk; kode salah ditolak; kode benar masuk | |
| A4 | Admin | Login memakai **kode pemulihan** | Berhasil sekali; dipakai lagi ditolak; sisa kode berkurang | |
| A5 | Admin #1 | Reset 2FA Admin #2 (Pengaturan → Pengguna) | Sesi Admin #2 berakhir; ia mengaktifkan 2FA lagi saat login | |
| A6 | Finance | Coba **mematikan** 2FA | Ditolak (peran wajib 2FA) | |
| A7 | Staf | Coba buka Pengaturan → Pengguna / Integrasi / Audit Log | 404/tidak terlihat; API menolak (403) | |
| A8 | Staf | Coba menyetujui/terbitkan invoice, membalikkan pembayaran, menutup buku | Tombol tidak ada; tindakan lewat URL/API ditolak | |
| A9 | Siapa saja | 5× password salah | Akun diblokir sementara (pesan menit tunggu), tercatat di Audit Log | |
| A10 | Siapa saja | Tinggalkan sesi idle > 8 jam / buka dari perangkat lain setelah ganti password | Sesi berakhir; sesi lama tidak berlaku setelah ganti password | |

## B. Invoice — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| B1 | Staf | Buat draft invoice lengkap (pelanggan, produk, diskon, DP) lalu **Ajukan** | Status "Menunggu verifikasi"; terkunci; nomor **belum** ada | |
| B2 | Finance | Tinjau → **Kembalikan** dengan catatan | Kembali ke staf berstatus draft + alasan terlihat | |
| B3 | Finance | Setujui & terbitkan | Nomor berikutnya sesuai konfirmasi (mis. 00435), cap & tanda tangan muncul; tidak ada lompatan/duplikat nomor | |
| B4 | Finance | Unduh PDF dan **cetak**; bandingkan dengan dokumen Word referensi | Tata letak, terbilang, Remark/Description, rekening sesuai; **disetujui pemilik** | |
| B5 | Finance | Dua tab menerbitkan draft yang sama bersamaan | Hanya satu berhasil; satu nomor terpakai | |
| B6 | Finance | Batalkan invoice terbit (alasan wajib) | Nomor tetap tercatat; PDF berwatermark DIBATALKAN; tidak masuk nilai invoice dashboard | |
| B7 | Staf | Duplikasi invoice | Draft baru tanpa nomor/pembayaran | |
| B8 | Finance | Invoice lunas → unduh PDF | Berjudul **KWITANSI** + LUNAS + tanggal pelunasan | |

## C. Pembayaran & piutang — P0

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| C1 | Staf | Catat pembayaran sebagian (Transfer, akun bank dipilih) | Saldo invoice turun; status "Sebagian"; masuk buku kas akun itu | |
| C2 | Staf | Catat pelunasan | Status Lunas; saldo 0; dashboard "Pembayaran Invoice" (riwayat) dan baris "Dihitung sebagai kas di buku" naik tepat sekali (DP tidak terhitung ganda) | |
| C3 | Staf | Bayar melebihi sisa tagihan | Ditolak dengan pesan jelas | |
| C4 | Finance | Balikkan pembayaran (alasan) | Entri pembalik tercatat; status invoice kembali; kas/bank terkoreksi | |
| C5 | Finance | Invoice lewat jatuh tempo | Muncul "Jatuh tempo" di dashboard, lonceng, dan daftar; angka sama di ketiganya | |
| C6 | Finance | Dashboard: jumlah baris "Ringkasan Status" = seluruh invoice periode | Total baris = jumlah invoice (tanpa hitung ganda) | |
| C7 | Staf | Catat pembayaran, lalu catat lagi dengan nominal/metode/referensi yang sama pada invoice yang sama | Muncul "Pembayaran serupa sudah tercatat" beserta pencatat & jam; tombol simpan biasa tertahan; "Tetap catat" meminta alasan | |
| C8 | Staf | Pada C7 pilih "Tetap catat sebagai pembayaran terpisah" + alasan | Tersimpan; alasan tampil di audit log; sisa invoice turun dua kali | |
| C9 | Staf | Catat pembayaran sambil memutus jaringan sesaat (mode pesawat/DevTools offline) lalu klik Simpan lagi setelah tersambung | Hanya **1** pembayaran; sisa invoice turun sekali | |
| C10 | Staf | Pada C9, muat ulang halaman sebelum menyimpan ulang, buka kembali "Catat pembayaran" | Muncul pemberitahuan pengiriman belum terkonfirmasi; **Periksa status** menunjukkan sudah/ belum tersimpan | |
| C11 | Finance | Balikkan pembayaran lalu catat pembayaran pengganti yang sama | Tidak ada peringatan serupa; pembayaran pengganti tersimpan | |
| C12 | Finance | Unduh PDF invoice bersaldo sebagian dan yang lunas | Blok "Status Pembayaran per <tanggal>" benar; kwitansi lunas: Sisa Tagihan Rp 0 | |
| C13 | Staf | Buka "Catat pembayaran" | Kolom **Diterima di** KOSONG ("Pilih akun…"); tombol Simpan tertahan; ada saran bank/kas default dengan tombol "Pakai saran" — tidak terpilih sendiri | |
| C14 | Staf | Pilih akun yang **saldo awalnya setelah** tanggal pembayaran | Pesan merah "mendahului saldo awal"; tidak bisa disimpan (API 422). Tanggal terima **lebih awal dari tanggal invoice** tetap diterima selama ≥ saldo awal | |
| C15 | Staf | Tanggal = tanggal saldo awal akun | Muncul kotak konfirmasi "saldo awal belum memuat transaksi hari itu"; Simpan hanya aktif setelah dicentang | |
| C16 | Finance | Draft invoice dengan **DP > 0**: isi kartu "Down Payment diterima" (tanggal uang masuk, rekening, metode, referensi); isi juga **Catatan pembayaran (dicetak)** "DP Rp500.000; pelunasan sebelum pelaksanaan." lalu terbitkan | Invoice terbit **dan** pembayaran DP muncul (tanggal & rekening sesuai isian, bukan tanggal invoice); catatan tercetak di PDF; status pembayaran tidak ikut berubah karena catatan | |
| C17 | Staf | Ajukan draft ber-DP **tanpa** tanggal/rekening | Ditolak dengan pesan per kolom; draft tetap draft | |
| C18 | Finance | Setujui invoice yang DP-nya **mirip** pembayaran/entri kas masuk lain (rekening & nominal sama, ±7 hari) | Muncul panel "DP mirip"; terbit hanya dengan centang konfirmasi + alasan; bila Batal, **tidak ada** nomor/DP yang terbentuk | |
| C19 | Finance | Terbitkan invoice **tanpa** DP | Terbit normal, tidak ada rincian DP yang diminta | |
| C20 | Finance | Setelah terbit, coba ubah Catatan pembayaran / rincian DP (UI & API) | Ditolak (dibekukan); PDF invoice lama tidak berubah | |
| C21 | Finance | **Kasus 01151:** pembayaran lama bertanggal SEBELUM saldo awal akun (mis. 8 Nov; saldo awal 9 Nov) sudah dibalik 11 Nov dan penerimaan nyata dicatat ulang 9 Nov. Buka **Kas & Bank → Pembalikan perlu klasifikasi** | Pembalikan tampil dengan pembayaran asli, pembalik, pengganti, bukti bank, dampak angka, dan SARAN; saldo akun belum berubah (masih kurang sebesar pembayaran) | |
| C22 | Finance | Pada C21 klik **Klasifikasikan → Salah catat** + alasan | Saldo akun = saldo menurut mutasi bank pada tanggal 9, 10, 11, 12; buku besar, laba rugi, arus kas, dan rekonsiliasi (tanpa "transaksi beredar" palsu) ikut cocok; baris pembayaran/pembalikan di invoice TIDAK berubah; muncul di audit log | |
| C23 | Finance | Pembalikan atas pembayaran sebelum saldo awal yang uangnya **nyata** (mis. dana dikembalikan ke pelanggan lewat bank 11 Nov, ada mutasi keluar): klasifikasikan **Uang nyata** | Tetap dihitung; saldo = bank. Mencoba **Salah catat** pada pembalik yang sudah tercocok mutasi bank → ditolak | |
| C24 | Finance | Setelah rekonsiliasi FINAL memuat 11 Nov, ubah keputusan yang mengubah status dihitung/dilewati | Ditolak (dikunci: buka kembali rekonsiliasi terakhir lebih dulu); keputusan yang tidak mengubah status tetap boleh | |
| C25 | Finance | Balikkan pembayaran yang bertanggal sebelum saldo awal akunnya (tombol Balikkan di invoice) | Dialog meminta sifat pembalikan; "Uang memang sudah masuk lalu dikembalikan" → diarahkan ke **Refund** (tombol Balikkan tertahan); "Salah catat" + alasan → pembalik dibuat dan langsung netral | |
| C26 | Finance | Buka **Kas & Bank → Pemeriksaan pembayaran** pada salinan data riil; bandingkan ringkasan lima kelompok dengan `npm run db:audit-payments` | Angka sama; setiap pembayaran dinilai (bukan hanya yang tanpa akun); ada hitungan jujur "rekening terbukti / belum terbukti" | |
| C27 | Finance | Pembayaran **tanpa akun** → Alokasikan… → pilih akun yang sebelum saldo awalnya melewati tanggal pembayaran | Dialog menampilkan **Ditahan (BEFORE_OPENING)**, tombol Simpan mati, **tidak ada** tombol/centang timpa | |
| C28 | Finance | Pada C27 pilih akun yang sah, baca dampak, isi alasan + bukti mutasi, Simpan | Akun terisi (pembayaran dan pembaliknya bila ada); saldo akun naik sebesar pembayaran; akun penampung 1-1450 turun; pendapatan tidak berubah; jejak ALLOCATE + audit log tercatat; `db:reconcile` bersih | |
| C29 | Finance | Alokasikan pembayaran yang tanggalnya masuk **periode ditutup** atau **rekonsiliasi FINAL** akun tujuan | Ditahan (PERIOD_CLOSED / RECON_FINAL); buka kembali periode/rekonsiliasi lewat jalur resmi dulu; tidak ada jalan pintas | |
| C30 | Finance | Alokasikan pembayaran yang **tepat pada tanggal saldo awal** atau **mirip penerimaan lain** | Perlu centang konfirmasi saldo awal / alasan "bukan ganda" (jejak CONFIRM_NOT_DUPLICATE ikut tercatat) | |
| C31 | Finance | Pembayaran **sudah berakun** tetapi rekening belum terbukti: klik Konfirmasi rekening benar (alasan + bukti) | Butir tertutup, "bukti rekening" menjadi dikonfirmasi Finance; **saldo/laporan tidak bergeser**; akun tidak dapat dipindah lewat jalur ini | |
| C32 | Finance | **DP invoice 01151:** buka `Periksa rekening & DP` di invoice (atau `db:audit-payments -- --invoice 01151`) | Terlihat akun yang tercatat menerima DP, hubungannya dengan saldo awal akun itu, dan mutasi bank bernominal sama di akun mana pun. DP sebelum saldo awal → **"sebelum saldo awal — PERLU PEMERIKSAAN"** (bukan "sudah termasuk"); "Jangan dibalik atau dicatat ulang otomatis"; "Dampak buku: tidak dihitung di saldo rekening". Setelah Finance menekan **Konfirmasi sudah termasuk saldo awal** (dengan alasan & bukti) barulah tampil "DIKONFIRMASI Finance". Tidak ada uang masuk baru yang terbentuk | |
| C33 | Staf | Buka Pemeriksaan pembayaran; coba pengaitan atau konfirmasi (API) | Staf dapat **melihat** daftar (seperti Kas & Bank) tetapi tidak ada tombol Alokasikan/Konfirmasi; API aksi → 403. Hanya Finance Manager/Admin yang mengaitkan/mengonfirmasi | |
| C34 | Finance + Staf | Terbitkan invoice ber-DP (mis. Rp5.000.000 ke Mandiri), lalu minta Staf mencatat **penerimaan lain** Rp5.000.000 pada akun & hari yang sama | Staf mendapat panel "Uang yang sama sudah dibukukan sebagai DP invoice …" dengan nomor invoice; Simpan tertahan; lanjut hanya dengan "Tetap catat sebagai penerimaan terpisah" + alasan (tercatat di audit log) | |
| C35 | Staf + Finance | Staf mencatat penerimaan lain Rp4.000.000 (menunggu persetujuan); Finance mencatat **pembayaran invoice** Rp4.000.000 pada akun yang sama | Dialog pembayaran menampilkan "Penerimaan lain dengan uang yang sama sudah tercatat … menunggu persetujuan"; lanjut hanya dengan alasan | |
| C36 | Finance + Staf | Dua orang menyimpan hampir bersamaan: Finance menerbitkan invoice ber-DP Rp3.000.000 sementara Staf mencatat penerimaan lain Rp3.000.000 (akun sama) — ulangi beberapa kali | Tepat satu tersimpan tanpa peringatan; yang kedua mendapat peringatan. Tidak pernah dua-duanya lolos diam-diam | |
| C37 | Finance | Pengeluaran bernominal sama dengan DP pada akun yang sama; pembayaran yang sudah **dibalik** lalu penerimaan lain yang sama | Pengeluaran tidak diperingatkan; pembayaran yang sudah dibalik tidak dihitung (pencatatan ulang yang sah lolos) | |
| C38 | Finance | Buat invoice bertanggal **bulan depan** dan **tahun depan**, terbitkan; buka Dashboard | "Nilai invoice bulan berjalan" dan "tahun berjalan" (label "s.d. hari ini") **tidak** memuat invoice bertanggal masa depan; angka berpindah tepat saat tanggal tiba (pergantian bulan/tahun mengikuti Asia/Jakarta) | |
| C39 | Finance | Catat jurnal penyusutan; tekan **Simpan dua kali cepat** (atau putuskan koneksi lalu Simpan lagi) | Hanya satu jurnal terbentuk; pengiriman ulang menampilkan "sudah tercatat sebelumnya"; tombol **Periksa status** menemukan jurnalnya | |
| C40 | Finance | Catat jurnal dengan isi baris yang sama persis (±7 hari) atau referensi + nilai yang sama dengan jurnal lain | Panel peringatan menunjukkan nomor jurnal sebelumnya; Simpan tertahan; lanjut hanya dengan "Tetap catat sebagai jurnal terpisah" + alasan (tercatat di audit log) | |
| C41 | Finance + Admin | Dua orang menyimpan jurnal yang sama hampir bersamaan — ulangi beberapa kali | Tepat satu lolos; yang kedua mendapat peringatan; tidak pernah dua-duanya lolos diam-diam | |
| C42 | Finance | Catat jurnal **saldo awal** untuk akun yang sudah dijurnal saldo awalnya | Ditahan ("terhitung ganda"); akun berbeda boleh; lanjut dengan alasan; neraca saldo mengikuti | |
| C43 | Finance | Balikkan sebuah jurnal lalu catat ulang isi yang sama; catat jurnal bertanggal periode yang sudah ditutup | Pencatatan ulang setelah dibalik lolos tanpa peringatan; periode tertutup ditolak oleh kunci buku (bukan peringatan serupa); pembalikan (tanggal hari ini) tetap berjalan | |
| C44 | Staf + Finance | Buat draft ber-DP dengan tanggal, rekening, dan metode lengkap tetapi **tanpa bukti penerimaan**; coba Ajukan (Staf) lalu Setujui & terbitkan (Finance) | Draft bisa disimpan; ajukan dan terbitkan ditolak dengan pesan pada kolom bukti; draft tetap draft (tanpa nomor/DP). Setelah bukti dilampirkan (referensi boleh kosong) → lolos dan DP dibukukan dengan bukti | |
| C45 | Finance | Buka Kas & Bank → Pemeriksaan pembayaran: lihat kartu **Pembalikan/refund** pada data yang memiliki pembayaran dibalik atau di-refund | Kartu menampilkan jumlah **pembayaran berbendera** (bukan 0 bila ada), bertanda "hanya informasi". Pembayaran yang refund-nya sudah dibatalkan menampilkan "refund neto Rp0" dengan catatan "sudah DIBATALKAN"; refund aktif tampil "Di-refund neto Rp…" | |
| C46 | Finance | Pada pembayaran berakun yang **belum terbukti** tanpa petunjuk keliru (mis. tepat pada saldo awal, tanpa mutasi bank) | Tombol **Konfirmasi rekening benar** tersedia (bukan hanya pada yang berpetunjuk keliru); setelah dikonfirmasi bukti rekening = "dikonfirmasi Finance", angka tidak bergeser | |
| C47 | Finance + Admin | Salin data riil ke lingkungan uji. Jalankan `db:diagnose-reversals --account BNI --from … --to … --bank <csv>` dan `db:audit-payments -- --amount 8400` | Tabel saldo per tanggal vs mutasi bank; pasangan pembayaran→pembalik **beda hari** (keduanya sesudah saldo awal, mis. 10→12 Nov) tercantum dengan catatan "memuat pembayaran…" pada tanggal di antaranya dan sebagai kandidat penyimpangan; pencarian nominal menampilkan pembayaran, refund, entri kas, transfer, mutasi bank, dan jurnal bernominal itu. **Tidak ada data yang berubah** | |
| C48 | Finance + Admin | Uji balapan: (a) mulai **Tutup Buku** Januari sementara rekan mengaitkan akun pada pembayaran bertanggal Januari; (b) mulai **Finalisasi** rekonsiliasi sementara rekan mengaitkan/mengklasifikasikan pada tanggal yang dimuatnya — ulangi dengan urutan terbalik | Tidak ada hasil setengah jadi: yang kedua **menunggu**, lalu ditolak (periode tertutup / rekonsiliasi FINAL) atau — bila pengaitan/klasifikasi lebih dulu — penutupan/finalisasi memuat hasilnya. Angka yang sudah dibekukan tidak bergeser | |
| C49 | Finance | **Data uji (kasus seperti invoice 00434).** Pada salinan data, buka Pemeriksaan pembayaran → cari invoice yang dibatalkan "CONTOH SAJA" dengan pembayaran tanpa akun yang sudah dibalik pada hari yang sama. Catat angka kartu **Tanpa akun** dan **Sebelum/tepat saldo awal**, jalankan `npm run db:audit-payments -- --invoice <nomor>` | Baris tampil dengan tombol **Tandai sebagai data uji — selesai diperiksa**; skrip menyebut "akun pembalik: BELUM BERAKUN" dan "MEMENUHI semua syarat server" |
| C50 | Finance | Klik tombol itu: periksa dialog (nomor & status invoice, tanggal/nominal pembayaran dan pembalik, status akun keduanya, keterangan hanya menutup pemeriksaan, alasan wajib, kotak pernyataan). Isi alasan contoh, centang, klik **dua kali** Simpan | Tersimpan **sekali**; baris bertanda **Data uji — sudah diperiksa**, tetap bertanda *Tanpa akun* dan *Ada pembalikan* (tidak tampak dialokasikan); kartu Tanpa akun dan Sebelum/tepat saldo awal **berkurang tepat satu**; kartu Pembalikan/refund tidak berubah; skrip audit menampilkan angka yang **sama** dengan halaman |
| C51 | Finance | Buka **Sudah ditinjau (data uji)** dan pilihan **Semua** | Keputusan, alasan, pengguna, dan waktu terlihat; **Semua** juga menampilkan yang sudah ditinjau (dijelaskan di layar); **Hanya yang perlu tindakan** menyembunyikannya |
| C52 | Finance | Bandingkan **sebelum vs sesudah** menandai: saldo semua rekening, akun penampung 1-1450, Laba Rugi, rekap PPN/PPh, status invoice, PDF invoice, baris pembayaran dan pembaliknya | **Semua identik**; tidak ada pembayaran/refund/jurnal/pembalikan baru; periode tutup buku dan rekonsiliasi final tidak berubah |
| C53 | Finance | Coba tandai transaksi yang syaratnya tidak terpenuhi: invoice masih terbit; pembalik/pembayaran sudah berakun; ada refund aktif; ada pencocokan mutasi bank | Tombol tidak muncul (rincian syarat yang belum terpenuhi tampil) dan API menolak `409` dengan alasan jelas; tidak ada keputusan tersimpan. Penanda lain (mis. *Mungkin ganda*) pada transaksi yang ditandai **tetap perlu tindakan** |
| C54 | Staf | Buka transaksi yang sudah ditandai; coba menandai/membuka kembali lewat API | Staf dapat melihat; tidak ada tombol; API `403` |
| C55 | Admin | **Buka kembali pemeriksaan** dengan alasan pendek (<10 karakter), lalu alasan yang cukup | Alasan pendek ditolak; setelah dibuka kembali transaksi kembali perlu tindakan, **riwayat** (ditandai + dibuka kembali, siapa/kapan/alasan) tetap tampil, audit log memuat `payment.test_data_reopen`; dapat ditandai lagi |
| C56 | Finance + Admin | Uji migrasi `20261125000000` pada **salinan data riil** di lingkungan uji **sebelum produksi**: `prisma migrate deploy`, lalu `db:audit-payments` | Migrasi sukses; tidak ada transaksi yang otomatis ditandai (`Data uji … sudah ditinjau 0`); angka audit sebelum = sesudah migrasi |

## D. Pengeluaran & kas — P0/P1

| ID | Pelaku | Skenario | Hasil yang diharapkan | Prioritas | Hasil |
|---|---|---|---|---|---|
| D1 | Staf | Catat pengeluaran ≤ Rp1 juta tanpa bukti | Tersimpan **menunggu persetujuan**; belum masuk saldo | P0 | |
| D2 | Staf | Pengeluaran > Rp1 juta tanpa bukti | Ditolak (bukti wajib) | P0 | |
| D3 | Finance | Setujui / tolak (alasan) | Berlaku → saldo & laba rugi berubah; ditolak → tidak | P0 | |
| D4 | Staf | Transfer antar akun kas/bank | Saldo satu akun turun, lainnya naik, total tetap | P1 | |
| D5 | Finance | Penerimaan non-operasional; jurnal manual seimbang | Tercatat; jurnal tak seimbang ditolak | P1 | |
| D6 | Finance | Balikkan entri kas yang sudah berlaku | Entri pembalik; saldo kembali | P0 | |
| D7 | Staf/Finance | **Transfer**: klik "Simpan transfer" dua kali cepat; lalu kirim ulang setelah memutus jaringan (DevTools → Offline sesaat saat menyimpan) | Hanya **satu** transfer; setelah koneksi pulih "Periksa status"/Simpan lagi tidak menambah transfer; saldo kedua akun berubah sekali | P0 | |
| D8 | Dua pengguna | **Transfer serupa**: dua orang (dua peramban) memasukkan transfer yang sama (akun, nominal, tanggal) hampir bersamaan | Hanya satu tercatat; yang lain mendapat peringatan "Transfer serupa sudah tercatat" dengan ringkasan; "Tetap catat…" wajib beralasan dan tercatat di audit | P0 | |
| D9 | Finance | **Setoran pajak** (catat hanya setelah uang benar-benar dibayarkan dan NTPN terbit — kode billing saja belum bukti bayar): simpan dua kali cepat / respons hilang; lalu masukkan **NTPN yang sama** dari tab lain (nominal boleh beda; coba juga dengan spasi di tengah, mis. `ABC123` vs `ABC 123`, dan tanda hubung) | Satu setoran; NTPN sama ditahan dengan ringkasan setoran sebelumnya; "Tetap catat…" wajib beralasan | P0 | |
| D10 | Finance | Setoran serupa tanpa NTPN sama: jenis + masa + nominal + tanggal sama, NTPN beda | Ditahan sebagai "Setoran serupa"; ubah masa/nominal/tanggal → lolos | P1 | |
| D11 | Finance | Balikkan transfer/setoran yang tercatat, lalu catat ulang dengan isi sama | Pengganti sah tanpa peringatan (yang sudah dibalik tidak dihitung) | P1 | |
| D12 | Finance | Muat ulang halaman setelah pengiriman terputus; buka kembali dialog | Isian dipulihkan, pemberitahuan "belum terkonfirmasi" + "Periksa status" menemukan data tersimpan; tidak perlu mencatat ulang | P1 | |
| D13 | Finance | **Banyak transaksi sejenis**: catat >50 transfer (atau setoran) dengan akun/nominal sama tetapi referensi berbeda, lalu masukkan lagi yang paling awal (referensi sama) | Tetap ditahan sebagai serupa (pencarian tidak terbatas pada 50 terbaru) | P1 | |
| D14 | Staf | **Pengeluaran**: klik "Simpan" dua kali cepat; lalu kirim ulang setelah memutus jaringan sesaat saat menyimpan | Satu pengajuan "Menunggu persetujuan"; kirim ulang/"Periksa status" tidak menambah pengajuan | P0 | |
| D15 | Dua pengguna | Dua orang (dua peramban) memasukkan nota yang sama (nomor bukti sama, atau tanggal+kategori+penerima+nominal sama) hampir bersamaan | Satu tercatat; yang lain mendapat peringatan dengan ringkasan; "Tetap catat…" wajib beralasan dan tercatat di audit | P0 | |
| D16 | Staf | **Pengajuan dibatalkan lalu dikirim ulang**: kirim pengajuan dengan jaringan diputus saat menyimpan; batalkan pengajuannya dari tab lain; kembali ke dialog pertama dan klik Simpan | Dijawab "Pengajuan ini sudah dibatalkan"; **tidak ada** pengajuan baru; "Ajukan lagi dengan isian ini" membuat pengajuan baru | P0 | |
| D17 | Staf + Finance | Pengajuan disetujui/ditolak Finance saat dialog staf masih menunggu respons; staf kirim ulang | Dijawab dengan entri yang sudah ada (status Berlaku/Ditolak), tanpa entri baru | P1 | |
| D18 | Finance | Nomor bukti sama dengan ejaan beda (`KW-0012` vs `kw 0012` vs `K.W/0012`), tanggal/kategori/penerima berbeda | Ditahan sebagai serupa; dua nomor bukti berbeda (nominal sama) tidak ditahan | P1 | |
| D19 | Finance | Entri serupa yang sudah **ditolak** atau **dibalik**, lalu dicatat ulang dengan isi sama | Sah tanpa peringatan | P1 | |

## E. Rekonsiliasi bank — P1

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| E1 | Staf | Impor rekening koran CSV bank sungguhan | Kolom terpetakan; format angka/tanggal Indonesia dikenali | |
| E2 | Staf | Pencocokan otomatis + manual; catat biaya/bunga dari mutasi | Selisih menuju 0 | |
| E3 | Finance | Finalisasi dengan selisih 0 | Terkunci; staf tidak bisa membuka | |
| E4 | Staf | "Catat dari mutasi" pada satu baris, lalu coba lagi (klik ganda / tab kedua / muat ulang) | Baris menampilkan "Menunggu persetujuan"; pengajuan kedua ditolak; hanya 1 entri di daftar Pengeluaran | |
| E5 | Finance | Setujui pengajuan E4 | Baris otomatis dicocokkan; selisih 0; dapat difinalisasi | |
| E6 | Finance | "Catat dari mutasi" sebagai Finance Manager lalu "Lepas" pencocokan barisnya | Rekonsiliasi menandai masalah "entri kas dari mutasi belum dicocokkan"; finalisasi ditolak sampai dicocokkan/dibalikkan | |
| E7 | Staf | Pengajuan E4 ditolak Finance Manager | Baris bebas; dapat diajukan lagi | |
| E8 | Staf + Finance | Biaya sudah ada di buku (Finance). Staf "Catat dari mutasi" untuk biaya yang sama | Peringatan **transaksi serupa** menampilkan kandidat; belum ada entri baru. "Cocokkan baris ini ke transaksi tersebut" → baris tercocok, **tidak ada biaya ganda** | |
| E9 | Staf | Pada peringatan E8 pilih "Tetap catat sebagai transaksi berbeda" tanpa/dengan alasan | Tanpa alasan: tombol nonaktif. Dengan alasan: pengajuan masuk; alasan tercatat di Audit Log | |
| E10 | Staf + Finance | **Skenario Rp100.000:** transaksi lama Rp100.000 ada; Staf mengajukan dari mutasi; Finance klik "Pencocokan otomatis", lalu coba cocokkan manual dan finalisasi | Baris **dilewati** otomatis; tombol Cocokkan hilang / API menolak; Finalisasi nonaktif dengan alasan "menunggu persetujuan". Setelah **tolak** pengajuan → cocokkan transaksi lama → finalisasi → di buku hanya **satu** biaya Rp100.000 | |
| E11 | **Dua pengguna bersamaan** | (a) Dua Staf (dua peramban) menekan "Catat dari mutasi" pada baris yang sama pada detik yang sama. (b) Dua Finance membuka **tampilan yang sama** lalu keduanya menekan "Koreksi" (kategori berbeda) hampir bersamaan | (a) Tepat **satu** berhasil; yang lain mendapat pesan jelas; daftar Pengeluaran hanya memuat satu entri. (b) Tepat **satu** Koreksi berhasil (satu pembalik + satu pengganti); pengguna kedua mendapat pesan **"Baris ini sudah berubah sejak Anda membukanya … Muat ulang halaman"** (`STALE_VIEW`) dan tidak ada yang berubah. Setelah memuat ulang, pengguna kedua boleh memutuskan Koreksi berikutnya (keputusan baru atas data terkini) | |
| E12 | Finance | Entri dari mutasi sudah tercocok (kategori salah, **tanggal transaksi lebih lama dari hari ini**) → klik **Koreksi** (kategori benar + alasan). Lalu coba "Balikkan" langsung pada entri lain yang tercocok | Entri dibalik + pengganti + cocok ulang sekaligus; selisih tetap 0; dapat difinalisasi. **Saldo kas pada setiap tanggal sebelum hari koreksi tidak berubah** (cek Buku Kas/Arus Kas per tanggal sebelum & sesudah). Pembalikan langsung ditolak dengan arahan memakai Koreksi. Staf tidak melihat tombol Koreksi | |
| E13 | Finance | Draft dengan entri berlaku terikat: coba hapus; lalu **Arsipkan draft** (alasan) dan impor ulang periode yang sama → Pencocokan otomatis | Hapus ditolak (tombol diganti Arsipkan). Setelah arsip: status "Diarsipkan", entri kas tetap ada, pencocokan lepas. Rekening koran baru: entri lama otomatis cocok; **tidak ada biaya ganda** | |
| E14 | Finance | Koreksi saat **hari koreksi** sudah ditutup bukunya; lalu Koreksi atas transaksi yang **tanggal aslinya** di bulan yang sudah ditutup | Hari koreksi tertutup: ditolak, **tidak ada** pembalik/pengganti yang tersisa. Tanggal asli tertutup: Koreksi **berhasil** (bertanggal hari ini), laporan bulan tertutup tidak berubah | |
| E15 | Finance | Setoran gabungan: satu mutasi masuk = dua pembayaran invoice; cocokkan keduanya sekaligus | Baris tercocok, selisih 0 | |
| E16 | Finance | Persetujuan yang gagal dicocokkan (mis. rekening koran asal sudah final): setujui pengajuan | Persetujuan **dibatalkan**, pengajuan tetap menunggu, pesan "Pengajuan belum dapat disetujui karena …"; saldo kas tidak berubah | |
| E17 | Finance | Bandingkan **Laba Rugi dan Arus Kas** sampai kemarin, serta sampai hari ini, sebelum dan sesudah Koreksi (E12) | Sampai kemarin: identik (kategori lama tetap). Sampai hari ini: total beban sama, kategori berpindah | |
| E18 | Finance | Koreksi **berulang** pada baris yang sama (2–3 kali, kategori berbeda); lalu "Lepas" dan "Pencocokan otomatis" | Setiap koreksi berhasil; hanya satu entri aktif; selisih 0; setelah Lepas baris terbuka lalu pulih lewat pencocokan otomatis | |
| E19 | Finance | Coba balikkan **entri kas, pembayaran invoice, dan transfer** yang sudah tercocok — pada rekening koran draft dan final | Semua ditolak dengan arahan (Koreksi / transaksi baru / **Refund pada invoice** / Lepas / Buka kembali). Setelah Lepas (final: Buka kembali dulu) pembalikan berhasil | |
| E20 | Finance | Data lama: pembalik atas transaksi yang sudah tercocok muncul di rekonsiliasi | Peringatan kuning + penanda di "Transaksi buku yang beredar"; finalisasi tidak terhalang | |
| E21 | Finance | **Batasan yang diketahui:** Koreksi pada rekening koran periode lampau (tidak mencakup hari ini) / rekening koran final | Tombol diganti keterangan "Koreksi belum tersedia"; API menolak `CORRECTION_OUT_OF_PERIOD`. **Catat sebagai temuan; jangan membalik manual.** Penanganan menyusul setelah UAT | |

| E22 | Finance | **Koreksi di rincian arus kas:** pada hari yang sama catat entri Rp100.000, lakukan Koreksi kategori, lalu buka Laporan → Arus Kas (rincian per akun) | Kolom "Entri masuk"/"Entri keluar" **tidak** bertambah Rp100.000 akibat pasangan pembalik+pengganti; keterangan di bawah tabel menyebut koreksi kategori; Buku Besar menandai "(koreksi kategori)"; daftar Pengeluaran menampilkan lencana Koreksi. Saldo akhir dan total beban tidak berubah | |
| E23 | **Dua pengguna bersamaan** | Pengguna A mencocokkan transaksi (manual atau otomatis) pada saat yang sama pengguna B **membalikkan** transaksi yang sama (coba entri kas, pembayaran, dan transfer yang belum tercocok) | Hasilnya selalu salah satu urutan yang sah, **tidak pernah** "dibalik SETELAH tercocok": (1) pencocokan lebih dulu → pembalikan ditolak (`ITEM_MATCHED_IN_STATEMENT`) dan tidak ada pembalik tersisa; (2) pembalikan lebih dulu → pencocokan tetap sah (mutasi bank memang ada) dan pembaliknya yang belum tercocok **ditandai peringatan kuning** untuk diperiksa. Tidak ada galat tak terduga/kebuntuan; setelah memuat ulang, selisih rekonsiliasi benar | |

## R. Refund pembayaran invoice — P0

Invoice **tidak dibalik** saat uang dikembalikan; gunakan **Refund** (halaman invoice → Pembayaran → Refund). Refund = satu baris ledger bernilai negatif yang terhubung ke pembayaran asal: uang keluar tercatat **sekali**, sisa tagihan/PPN/PPh ikut benar, dan baris itu yang dicocokkan ke mutasi pengembalian. **Jangan** mencatat refund sebagai pengeluaran biasa.

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| R1 | Finance | **Skenario inti:** invoice Rp14.000.000 lunas (tanpa PPh), pembayaran masuk sudah **dicocokkan** ke mutasi bank. Program batal; Rp14.000.000 dikembalikan lewat bank. Impor rekening koran yang memuat mutasi keluar itu → klik **Refund** pada pembayaran di invoice (Refund penuh) → Pencocokan otomatis | Pembayaran asal **tetap** dan pencocokannya dengan mutasi masuk **tidak berubah**; ada baris **Refund** (−Rp14.000.000) terhubung ke pembayaran asal; saldo bank turun **sekali**; baris mutasi keluar tercocok ke Refund; selisih 0 → dapat difinalisasi. Sisa tagihan muncul kembali Rp14.000.000 (status Belum Dibayar) | |
| R2 | Finance | Lanjutan R1: **batalkan invoice** | Berhasil (pembayaran aktif Rp0). Riwayat pembayaran + refund tetap terlihat. Laba rugi: pendapatan invoice itu Rp0 | |
| R3 | Finance | Refund penuh dengan centang **"Program dibatalkan — batalkan invoice sekaligus"** (opsional draft pengganti) | Satu langkah: refund tercatat + invoice berstatus Dibatalkan (+ draft pengganti bila dipilih). Bila refund belum mengosongkan pembayaran (mis. sebagian) opsi ini **tidak muncul**/API menolak dan **tidak ada** refund tersisa | |
| R4 | Finance | **Refund sebagian** (mis. Rp5.000.000 dari Rp14.000.000), lalu sisanya; coba lebih dari sisa | Sisa tagihan muncul sebesar yang di-refund (status Dibayar Sebagian); refund kedua menghabiskan; melebihi sisa ditolak dengan pesan jelas; setelah habis, "Refund" tidak tersedia lagi | |
| R5 | Finance | Pembayaran dengan **PPh dipotong** (mis. uang Rp13.720.000 + PPh Rp280.000). Refund **penuh termasuk PPh**; ulangi dengan refund **uang saja** (PPh tidak dibatalkan) | Penuh: pembayaran aktif Rp0, register PPh neto 0, invoice dapat dibatalkan. Uang saja: PPh tetap melunasi Rp280.000, sisa tagihan = uang yang dikembalikan, invoice belum dapat dibatalkan. Uang keluar = hanya uang yang benar-benar dibayarkan | |
| R6 | Finance | Invoice **ber-PPN**: refund sebagian lalu sisanya | PPN keluaran berkurang proporsional; setelah semua di-refund PPN pembayaran = 0 (tanpa sisa pembulatan); Rekap PPN dan Laba Rugi ikut | |
| R7 | Finance | Pembayaran yang **sudah di-refund** → coba "Balikkan"; pembayaran yang **sudah dibalik** → coba "Refund" | Keduanya ditolak dengan pesan jelas (tombol Balikkan hilang selama ada refund berlaku). Setelah **semua** refund-nya dibatalkan (R13), tombol Balikkan muncul lagi | |
| R8 | Finance | Klik **Simpan refund** dua kali cepat; putus jaringan saat menyimpan lalu simpan lagi / "Periksa status"; muat ulang halaman saat dialog terputus | Hanya **satu** refund; "Periksa status" menemukan yang tersimpan; isian dipulihkan; saldo/sisa tagihan berubah sekali | |
| R9 | Dua pengguna | Dua Finance memasukkan refund yang sama (nominal + referensi sama, atau tanggal sama bila referensi kosong) hampir bersamaan; coba juga dua refund **penuh** serentak | Satu tercatat; yang lain "Refund serupa sudah tercatat" (lanjut hanya dengan alasan, tercatat di audit). Dua refund penuh serentak: hanya satu berhasil | |
| R10 | Finance | Pada mutasi **uang keluar** yang belum cocok klik "Catat dari mutasi" | Muncul petunjuk: pengembalian dana ke pelanggan → gunakan Refund di invoice, jangan dicatat sebagai pengeluaran | |
| R11 | Staf | Cari tombol Refund di invoice/pembayaran | Tidak ada (izin sama dengan pembalikan: Finance Manager/Admin); API menolak 403 | |
| R12 | Finance | **Batasan yang diketahui:** tidak ada penyesuaian nilai invoice (credit note) — alternatifnya refund + batalkan + draft pengganti | Catat sebagai temuan jika menemui kasus ini; **jangan** mencatat manual sebagai pengeluaran | |
| R13 | Finance | **Batalkan refund yang salah catat:** catat refund Rp5.000.000 dengan nominal keliru (uang belum benar-benar keluar) → klik **Batalkan refund** (alasan wajib) → catat ulang refund yang benar dengan nominal & referensi yang sama | Pembalik (cermin persis, bertanggal hari ini) tercatat sekali; sisa tagihan, saldo kas, PPN, dan PPh **pulih**; refund asli tetap tampil "Sudah dibalik"; refund yang benar **tidak** ditahan sebagai "serupa". Batalkan refund kedua kali ditolak | |
| R14 | Finance | Batalkan refund yang **sudah dicocokkan ke mutasi bank**; refund pada invoice yang **sudah dibatalkan**; pelanggan **sudah membayar ulang** setelah refund | Ditolak dengan pesan jelas: lepaskan pencocokan dulu (final: buka kembali rekonsiliasi); invoice dibatalkan → terbitkan draft pengganti; pembayaran berlebih → ditolak (tidak ada yang berubah) | |
| R15 | Finance | **Batalkan PPh dipotong saja** (bukti potong dibatalkan pelanggan, tanpa uang keluar): pembayaran uang Rp13.720.000 + PPh Rp280.000 → refund uang dulu → Refund → "Batalkan PPh dipotong saja" | Dialog tanpa metode/akun/bukti; **tidak ada** uang keluar (saldo bank tak berubah), tidak muncul di rekonsiliasi maupun Buku Kas; register PPh neto 0; pendapatan & kredit pajak berkurang; sisa tagihan kembali; invoice dapat dibatalkan. Dapat pula dibatalkan (R13) | |
| R16 | Finance | Refund uang: buka dialog Refund | Kolom **Dibayar dari** kosong; saran = akun pembayaran asal; refund boleh dibayar dari rekening **lain**; tanpa akun tidak bisa disimpan. **Refund PPh saja** tidak meminta akun | |

## F. Laporan & pajak — P1

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| F1 | Finance | Laba rugi, neraca, arus kas bulan uji; ekspor CSV/Excel/PDF | Angka identik di layar & ketiga ekspor; neraca seimbang; kas arus kas = kas neraca | |
| F2 | Finance | Banding dengan periode sebelumnya | Kolom periode ini/pembanding/selisih benar | |
| F2a | Finance | Rekap Pembayaran Masuk pada rentang yang memuat pembayaran sebelum saldo awal akun, pembayaran belum berakun, dan pembalikan yang sudah diklasifikasikan salah catat | Kolom **Di Buku Kas** menandai tiap baris; total berlabel **Neto riwayat** (bukan penerimaan kas); ringkasan memisahkan riwayat, dihitung sebagai kas, dan tidak dihitung per sebab; **riwayat = dihitung + tidak dihitung** | |
| F2b | Finance | Bandingkan **Dihitung sebagai kas** (Rekap Pembayaran & Dashboard) dengan **Penerimaan dari invoice** di Arus Kas, rentang sama | Ketiganya **sama persis**; bila dibandingkan dengan seluruh mutasi rekening, selisihnya = penerimaan lain − pengeluaran (ruang lingkup berbeda) | |
| F2c | Finance | Dashboard: tile **Pembayaran Invoice** bila ada selisih riwayat vs buku | Tile menampilkan baris "Dihitung sebagai kas di buku (pembayaran invoice saja)" dan tautan kuning **Lihat selisih →** (selisih dan sebabnya sebagai keterangan/tooltip); klik membuka Rekap Pembayaran; ekspor CSV/Excel/PDF memuat ringkasan yang sama | |
| F3 | Finance + konsultan pajak | Pembayaran dengan PPh dipotong pelanggan → register & laporan pajak | Sesuai perhitungan konsultan; **non-PKP: tidak ada PPN** | |

## G. Tutup buku — P1

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| G1 | Finance | Tutup bulan uji lewat daftar periksa | Hanya bila syarat wajib terpenuhi; foto + hash tercatat | |
| G2 | Staf | Input transaksi bertanggal bulan tertutup | Ditolak | |
| G3 | Finance | Buka kembali bulan (alasan) | Tercatat di audit; setelah itu transaksi dapat diinput | |

## H. Penguji luar — mencoba memecahkan (P0)

| ID | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|
| H1 | Ubah ID di URL (`/invoices/<id lain>`, `/api/...`) tanpa hak akses | 404/403, tanpa data | |
| H2 | Kirim form dari halaman web lain (CSRF) | Ditolak 403 | |
| H3 | Masukkan `<script>`/`<img onerror>` di nama pelanggan, keterangan, pencarian | Tampil sebagai teks; tidak dieksekusi | |
| H4 | Unggah berkas bukan PDF/PNG/JPG (mis. `.exe`, SVG) sebagai bukti/logo | Ditolak | |
| H5 | Mulai ulang server (`docker compose restart app`) saat ada sesi | Data & sesi bertahan | |
| H6 | `nmap` dari luar: port 3000 dan 5432 | Tertutup | |
| H7 | Buka `http://` (tanpa TLS) | Dialihkan ke HTTPS | |

## I. Operasional — P0

| ID | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|
| I1 | `smoke.mjs` pada URL staging | SMOKE TEST LULUS | |
| I2 | Backup harian muncul di `./backups` **dan** tersalin keluar server | File `.dump` + `.sha256`, salinan luar ada | |
| I3 | Latihan restore ke database baru → `db:reconcile` | Bersih | |
| I4 | Simulasi ponsel hilang: pakai kode pemulihan; lalu Reset 2FA oleh Admin lain | Akses pulih; keduanya tercatat di audit | |
| I5 | `db:reconcile` harian | Kode keluar 0 setiap hari | |

## N. Notifikasi desktop — P1 (butuh HTTPS + kunci VAPID + internet keluar; uji di peramban sungguhan)

| ID | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|
| N1 | Finance Manager: menu pengguna → **Notifikasi desktop** → *Aktifkan* → izinkan di peramban | Lencana "Aktif di perangkat ini"; perangkat tampil di daftar dengan label "Chrome di Windows" dst. | |
| N2 | *Kirim notifikasi uji* (peramban terbuka, lalu **diminimalkan/di tab lain**) | Muncul pop-up desktop "Notifikasi uji" ≤ ±10 dtk; klik membuka halaman Notifikasi | |
| N3 | Staf mengajukan invoice (login di komputer/peramban lain) | Finance Manager **dan** Administrator menerima "Invoice menunggu verifikasi" (nama pelanggan + nama pengaju, **tanpa nominal**); staf pengaju tidak | |
| N4 | Klik notifikasi N3 saat FMS sudah terbuka / tertutup | Jendela yang ada difokuskan lalu membuka invoice / jendela baru terbuka (login bila sesi berakhir) | |
| N5 | Finance mengembalikan invoice dengan alasan; lalu menerbitkan yang lain | Staf pembuat menerima "Invoice dikembalikan" / "Invoice diterbitkan" (alasan **tidak** ada di isi pop-up); Finance sendiri tidak | |
| N6 | Staf mencatat pengeluaran → Finance setujui satu & tolak satu | Finance/Admin: "Pengeluaran menunggu persetujuan"; Staf: "Pengajuan disetujui" / "ditolak" | |
| N7 | Matikan satu kategori (mis. pengeluaran) lalu ulangi pemicunya | Tidak ada notifikasi kategori itu; kategori lain tetap | |
| N8 | Salah masuk 5× untuk satu akun staf | Administrator menerima "Akun terkunci sementara"; Finance Manager tidak | |
| N9 | Cabut izin notifikasi di pengaturan situs peramban, picu kejadian, lalu buka halaman Notifikasi | Tidak ada pop-up; halaman menjelaskan izin diblokir; perangkat mati dibersihkan otomatis setelah penolakan layanan push (404/410) | |
| N10 | Hari kerja setelah jam 08:00 dengan invoice jatuh tempo | Satu kali "Invoice jatuh tempo" per hari (jumlah invoice saja) | |
| N11 | Server tanpa kunci VAPID (staging lain) | Halaman menjelaskan "belum diaktifkan di server"; aplikasi lain normal | |
| N12 | Tutup peramban sepenuhnya lalu picu kejadian | Perilaku bergantung OS/peramban (Chrome/Edge biasanya tetap menerima bila proses latar belakang aktif); **catat hasilnya** untuk panduan pengguna | |

## J. Lembar rekonsiliasi mingguan (paralel dengan proses lama)

Isi tiap akhir pekan; **selisih harus nol atau terjelaskan satu per satu**. Dua minggu berturut-turut tanpa selisih tak terjelaskan = syarat go-live.

| Pemeriksaan | Sistem baru | Proses lama / bank | Selisih | Penjelasan | Paraf |
|---|---:|---:|---:|---|---|
| Jumlah invoice terbit minggu ini | | | | | |
| Total nilai invoice terbit | | | | | |
| Total pembayaran masuk | | | | | |
| Saldo akhir tiap rekening bank (vs rekening koran) | | | | | |
| Saldo kas tunai (vs hitung fisik) | | | | | |
| Total piutang berjalan (vs daftar manual) | | | | | |
| Total pengeluaran disetujui | | | | | |
| Nomor invoice terakhir (berurutan, tanpa lompatan) | | | | | |
| `db:reconcile` | bersih / ✘ | — | | | |

## K. Buku temuan

| No | Tanggal | Skenario | Deskripsi & bukti | Tingkat (P0/P1/P2) | Pemilik perbaikan | Status | Ditutup |
|---|---|---|---|---|---|---|---|

**Keputusan go/no-go** (pemilik): ☐ GO  ☐ NO-GO  ☐ GO bersyarat: ______ · Tanggal: ______ · Tanda tangan: ______
