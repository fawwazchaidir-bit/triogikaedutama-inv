# Lembar UAT (uji penerimaan pengguna) — uji paralel

Dipakai bersama [STAGING.md](STAGING.md) §8–§9. **P0** = wajib lulus untuk go-live; **P1** = harus lulus atau diterima tertulis oleh pemilik. Isi kolom *Hasil*
(✔ lulus / ✘ gagal + nomor temuan) beserta tanggal dan penguji. Satu skenario = satu pelaku; catat **bukti** (tangkapan layar/nomor invoice) untuk yang gagal.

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
| C2 | Staf | Catat pelunasan | Status Lunas; saldo 0; dashboard "Penerimaan Kas" naik tepat sekali (DP tidak terhitung ganda) | |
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
| E11 | **Dua pengguna bersamaan** | Dua Staf (dua peramban) menekan "Catat dari mutasi" pada baris yang sama pada detik yang sama; juga dua Finance menekan "Koreksi" bersamaan | Tepat **satu** berhasil; yang lain mendapat pesan jelas; daftar Pengeluaran hanya memuat satu entri; Koreksi hanya satu pembalik | |
| E12 | Finance | Entri dari mutasi sudah tercocok (kategori salah, **tanggal transaksi lebih lama dari hari ini**) → klik **Koreksi** (kategori benar + alasan). Lalu coba "Balikkan" langsung pada entri lain yang tercocok | Entri dibalik + pengganti + cocok ulang sekaligus; selisih tetap 0; dapat difinalisasi. **Saldo kas pada setiap tanggal sebelum hari koreksi tidak berubah** (cek Buku Kas/Arus Kas per tanggal sebelum & sesudah). Pembalikan langsung ditolak dengan arahan memakai Koreksi. Staf tidak melihat tombol Koreksi | |
| E13 | Finance | Draft dengan entri berlaku terikat: coba hapus; lalu **Arsipkan draft** (alasan) dan impor ulang periode yang sama → Pencocokan otomatis | Hapus ditolak (tombol diganti Arsipkan). Setelah arsip: status "Diarsipkan", entri kas tetap ada, pencocokan lepas. Rekening koran baru: entri lama otomatis cocok; **tidak ada biaya ganda** | |
| E14 | Finance | Koreksi saat **hari koreksi** sudah ditutup bukunya; lalu Koreksi atas transaksi yang **tanggal aslinya** di bulan yang sudah ditutup | Hari koreksi tertutup: ditolak, **tidak ada** pembalik/pengganti yang tersisa. Tanggal asli tertutup: Koreksi **berhasil** (bertanggal hari ini), laporan bulan tertutup tidak berubah | |
| E15 | Finance | Setoran gabungan: satu mutasi masuk = dua pembayaran invoice; cocokkan keduanya sekaligus | Baris tercocok, selisih 0 | |
| E16 | Finance | Persetujuan yang gagal dicocokkan (mis. rekening koran asal sudah final): setujui pengajuan | Persetujuan **dibatalkan**, pengajuan tetap menunggu, pesan "Pengajuan belum dapat disetujui karena …"; saldo kas tidak berubah | |
| E17 | Finance | Bandingkan **Laba Rugi dan Arus Kas** sampai kemarin, serta sampai hari ini, sebelum dan sesudah Koreksi (E12) | Sampai kemarin: identik (kategori lama tetap). Sampai hari ini: total beban sama, kategori berpindah | |
| E18 | Finance | Koreksi **berulang** pada baris yang sama (2–3 kali, kategori berbeda); lalu "Lepas" dan "Pencocokan otomatis" | Setiap koreksi berhasil; hanya satu entri aktif; selisih 0; setelah Lepas baris terbuka lalu pulih lewat pencocokan otomatis | |
| E19 | Finance | Coba balikkan **entri kas, pembayaran invoice, dan transfer** yang sudah tercocok — pada rekening koran draft dan final | Semua ditolak dengan arahan (Koreksi / transaksi baru / Lepas / Buka kembali). Setelah Lepas (final: Buka kembali dulu) pembalikan berhasil | |
| E20 | Finance | Data lama: pembalik atas transaksi yang sudah tercocok muncul di rekonsiliasi | Peringatan kuning + penanda di "Transaksi buku yang beredar"; finalisasi tidak terhalang | |
| E21 | Finance | **Batasan yang diketahui:** Koreksi pada rekening koran periode lampau (tidak mencakup hari ini) / rekening koran final | Tombol diganti keterangan "Koreksi belum tersedia"; API menolak `CORRECTION_OUT_OF_PERIOD`. **Catat sebagai temuan; jangan membalik manual.** Penanganan menyusul setelah UAT | |

## F. Laporan & pajak — P1

| ID | Pelaku | Skenario | Hasil yang diharapkan | Hasil |
|---|---|---|---|---|
| F1 | Finance | Laba rugi, neraca, arus kas bulan uji; ekspor CSV/Excel/PDF | Angka identik di layar & ketiga ekspor; neraca seimbang; kas arus kas = kas neraca | |
| F2 | Finance | Banding dengan periode sebelumnya | Kolom periode ini/pembanding/selisih benar | |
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
