/**
 * Alasan penolakan bisnis pembayaran peserta yang MASUK kotak pengecualian integrasi (`integration_events`) untuk ditangani Finance.
 * Murni (tanpa DB/server) agar dipakai bersama layanan, notifikasi, dan UI.
 *
 * Katalog v1.2: 18 alasan — 13 dari v1.0, ditambah v1.1 (era buku akrual) PROGRAM_PERIOD_REQUIRED, PROGRAM_PERIOD_INVALID,
 * SETTLED_BY_CREDIT_NOTE, dan v1.2 FRAUD_NOT_ACCEPTED (keputusan CEO #113) serta TAX_PROFILE_MISMATCH (#110). TIDAK ada ACCRUAL_PERIOD_CLOSED: kunci
 * akrual selalu bagian dari kunci kas, jadi BOOKS_CLOSED sudah mencakup.
 *
 * Yang TIDAK masuk kotak (cukup tercatat di audit log mesin): `BEFORE_GO_LIVE` (web seharusnya sudah menyaring), `CONCURRENT_DUPLICATE`
 * (sementara), kegagalan bentuk skema (bug klien), dan semua kegagalan autentikasi/idempotensi (ditolak sebelum sampai ke layanan).
 */
export interface ExceptionReasonInfo {
  /** Judul singkat (daftar, notifikasi). */
  label: string;
  /** PENYEBAB: mengapa FMS menolak pembayaran ini. */
  cause: string;
  /** CARA MEMPERBAIKI: langkah untuk Finance/Administrator. */
  fix: string;
  /** Gabungan penyebab + cara memperbaiki (satu paragraf). */
  hint: string;
  /**
   * true = "Proses ulang" dapat berhasil setelah penyebabnya diperbaiki DI FMS (buka periode, atur akun, konfirmasi penomoran, ...).
   * false = isi kiriman itu sendiri bermasalah/berubah: memproses ulang isi yang sama akan ditolak lagi kecuali keadaan di FMS ikut berubah;
   * perbaikannya di web utama (kirim ulang) atau ditangani manual lalu ditandai selesai.
   */
  fixableInFms: boolean;
}

const reason = (label: string, cause: string, fix: string, fixableInFms: boolean): ExceptionReasonInfo => ({ label, cause, fix, hint: `${cause} ${fix}`, fixableInFms });

export const EXCEPTION_REASONS = {
  ACCOUNT_NOT_CONFIGURED: reason(
    "Akun penerima / go-live belum diatur",
    "Kredensial integrasi belum punya akun penerima pembayaran atau tanggal go-live, atau akun penerimanya bukan akun penampung payment gateway (keputusan CEO #108), sehingga FMS tidak tahu ke akun kas/bank mana uang peserta boleh dicatat.",
    "Administrator mengisi Akun penerima pembayaran (harus akun penampung, mis. Midtrans (dalam penyelesaian)) dan Tanggal go-live pada kredensial (Pengaturan → Integrasi); bila akunnya belum bertanda, tetapkan dulu di bagian Akun penampung payment gateway. Lalu klik Proses ulang.",
    true,
  ),
  NUMBERING_NOT_CONFIRMED: reason(
    "Penomoran invoice belum dikonfirmasi",
    "Penomoran invoice belum dikonfirmasi Administrator, sehingga FMS belum boleh menerbitkan nomor resmi.",
    "Administrator mengonfirmasi format dan nomor awal invoice (Pengaturan → Penomoran), lalu klik Proses ulang.",
    true,
  ),
  BOOKS_CLOSED: reason(
    "Buku periode sudah ditutup",
    "Tanggal pembayaran jatuh pada periode yang bukunya sudah ditutup, sehingga invoice dan pembayaran tidak boleh ditambahkan ke periode itu.",
    "Buka kembali periode yang bersangkutan di halaman Tutup Buku, lalu klik Proses ulang (tutup lagi setelah selesai). Bila periode tidak boleh dibuka, tangani manual lalu klik Tandai selesai beserta alasannya.",
    true,
  ),
  ACCOUNT_OPENING_DATE: reason(
    "Tanggal pembayaran tidak setelah saldo awal akun",
    "Tanggal pembayaran sama dengan atau lebih awal dari tanggal saldo awal akun penerima; pembayaran sebelum saldo awal tidak dihitung di buku akun itu.",
    "Periksa tanggal saldo awal akun penerima di Kas & Bank; bila keliru, koreksi lalu klik Proses ulang. Bila tanggalnya memang benar, tangani manual lalu klik Tandai selesai beserta alasannya.",
    true,
  ),
  PRICE_MISMATCH: reason(
    "Total tagihan tidak sama dengan harga dikurangi diskon",
    "Harga program, diskon, dan total tagihan dari web tidak konsisten (total tidak sama dengan harga dikurangi diskon, atau hasil hitung FMS berbeda).",
    "Periksa pendaftaran di web utama, perbaiki datanya di sana, lalu minta web mengirim ulang pembayaran ini. Bila uang sudah diterima dan pesanannya sah, tangani manual di FMS lalu klik Tandai selesai.",
    false,
  ),
  REGISTRATION_MISMATCH: reason(
    "Data pendaftaran berbeda dari pembayaran pertama",
    "Harga, diskon, program, jadwal program, atau email peserta pada kiriman ini berbeda dari yang tersimpan pada invoice pesanan yang sama (kiriman ulang ID pembayaran yang sama dengan isi pendaftaran berbeda pun ditolak, bukan diabaikan); atau ID pesanan ini sudah dibuat oleh kredensial integrasi lain (satu pesanan hanya dapat dilanjutkan oleh kredensial yang pertama kali melaporkannya).",
    "Bandingkan invoice pesanan di FMS dengan data di web utama, samakan di web, lalu minta web mengirim ulang. Bila yang berbeda jadwalnya: jadwal yang diubah setelah invoice terbit tidak disinkronkan otomatis — ubah manual lewat Ubah jadwal pada invoice (Finance Manager/Administrator), lalu tangani pembayaran ini di luar jalur otomatis dan Tandai selesai. Bila yang berbeda kredensialnya: pastikan web memakai satu kredensial (rotasi rahasia, bukan membuat kredensial baru); pembayaran yang sudah diterima ditangani manual lalu Tandai selesai. Bila kiriman ini yang keliru dan pembayaran pertama sudah benar, klik Tandai selesai beserta alasannya.",
    false,
  ),
  OVERPAYMENT: reason(
    "Pembayaran melebihi sisa tagihan",
    "Nominal yang dilaporkan melebihi sisa tagihan invoice pesanan ini (mis. pembayaran ganda atau pesanan yang berubah).",
    "Periksa riwayat pembayaran pesanan di web utama dan Midtrans. Kelebihan bayar tidak dibukukan otomatis: lakukan refund atau penyesuaian manual, lalu klik Tandai selesai beserta alasannya.",
    false,
  ),
  EXTERNAL_ID_REUSED: reason(
    "ID pembayaran dipakai ulang dengan isi berbeda",
    "ID pembayaran yang sama dikirim lagi dengan nominal, waktu, atau pesanan yang berbeda dari yang sudah tercatat, atau ID itu sudah tercatat pada pesanan kredensial integrasi lain. Ini tidak seharusnya terjadi.",
    "Periksa kiriman web utama (kemungkinan kesalahan program, atau dua kredensial yang bercampur). Pembayaran asli tetap tercatat apa adanya; klik Tandai selesai beserta alasan setelah diperiksa.",
    false,
  ),
  KIND_MISMATCH: reason(
    "Jenis pembayaran tidak sesuai nominal",
    "Jenis pembayaran tidak cocok dengan nominal dan sisa tagihan (pembayaran penuh harus sebesar total tagihan; DP harus kurang dari sisa tagihan).",
    "Periksa pembayaran di web utama dan minta web mengirim ulang dengan jenis yang benar. Bila uang sudah diterima, tangani manual lalu klik Tandai selesai.",
    false,
  ),
  KIND_NOT_SUPPORTED: reason(
    "Jenis pembayaran belum didukung",
    "Pelunasan DP belum didukung integrasi (fase 2); hanya DP dan pembayaran penuh yang diproses otomatis.",
    "Catat pelunasan secara manual di FMS pada invoice pesanan ini (menu Pembayaran), lalu klik Tandai selesai beserta alasannya.",
    false,
  ),
  PAID_AT_IN_FUTURE: reason(
    "Waktu pembayaran di masa depan",
    "Waktu pembayaran yang dilaporkan lebih dari 5 menit di depan jam server FMS.",
    "Periksa jam server web utama. Begitu waktu pembayaran sudah terlewati menurut jam FMS, klik Proses ulang.",
    true,
  ),
  INVOICE_NUMBER_COLLISION: reason(
    "Nomor invoice berikutnya sudah dipakai",
    "Nomor invoice berikutnya menurut pengaturan penomoran sama dengan nomor invoice yang sudah ada (mis. penghitung mulai lagi dari 1 di pergantian tahun/bulan pada format tanpa tahun/bulan, atau nomor berikutnya diatur ke nomor lama), sehingga invoice pesanan ini tidak dapat diterbitkan. Uang peserta sudah diterima web.",
    "Administrator menaikkan nomor berikutnya (Pengaturan → Penomoran) ke nomor yang belum dipakai, atau mengubah format penomoran agar nomor tidak berulang, lalu klik Proses ulang.",
    true,
  ),
  INVOICE_CANCELLED: reason(
    "Invoice pesanan ini sudah dibatalkan",
    "Ada pembayaran baru untuk pesanan yang invoicenya sudah dibatalkan di FMS.",
    "Periksa dengan web utama dan tangani manual (mis. terbitkan invoice baru dan catat pembayarannya, atau refund), lalu klik Tandai selesai beserta alasannya.",
    false,
  ),
  PROGRAM_PERIOD_REQUIRED: reason(
    "Jadwal program tidak ada/tidak lengkap (era buku akrual)",
    "Invoice bertanggal pada era buku akrual wajib berperiode pelaksanaan program (pendapatan diakui saat program berjalan), tetapi kiriman tidak membawa jadwal yang dapat dipakai (kosong, hanya satu tanggal, atau lebih dari 366 hari seperti program belajar mandiri) dan produk WEB-<id> belum ditandai \"diakui saat terbit\". FMS tidak memilih tanggal sendiri.",
    "Bila program berjadwal: perbaiki jadwal di web utama lalu minta web mengirim ulang dengan kunci idempotensi baru. Bila pendapatan produk ini memang diakui saat terbit (mis. belajar mandiri): Administrator atau Finance Manager membuka Produk → WEB-<id>, mengubah Pengakuan pendapatan (buku akrual) menjadi \"diakui saat terbit\" (keputusan akuntan), lalu klik Proses ulang.",
    true,
  ),
  PROGRAM_PERIOD_INVALID: reason(
    "Jadwal program terbalik (selesai sebelum mulai)",
    "Tanggal selesai program pada kiriman ini lebih awal daripada tanggal mulainya, padahal invoice pada era buku akrual wajib berperiode pelaksanaan program yang sah.",
    "Perbaiki data jadwal program di web utama (tanggal kalender WIB, selesai tidak sebelum mulai), lalu minta web mengirim ulang dengan kunci idempotensi baru. Bila uang sudah diterima dan perlu ditangani manual, klik Tandai selesai beserta alasannya.",
    false,
  ),
  SETTLED_BY_CREDIT_NOTE: reason(
    "Sisa tagihan sudah habis oleh nota kredit",
    "Invoice pesanan ini sudah punya nota kredit terbit sehingga sisa yang masih dapat dibayar (sisa tagihan dikurangi nota kredit) nol atau lebih kecil daripada pembayaran ini. Pembayaran web ini tidak dapat dicatat otomatis.",
    "Bila nota kredit keliru, Finance Manager membatalkannya lalu klik Proses ulang. Bila nota kredit benar, kembalikan uang peserta (refund) lalu klik Tandai selesai beserta alasannya.",
    true,
  ),
  FRAUD_NOT_ACCEPTED: reason(
    "Pembayaran kartu belum berstatus accept (fraud status)",
    "Pembayaran kartu dilaporkan berstatus capture, tetapi fraudStatus dari Midtrans bukan accept (challenge atau deny) atau tidak dikirim web. Uang belum pasti diterima, sehingga FMS tidak menerbitkan invoice dan tidak mencatat pembayarannya (keputusan #113).",
    "Jangan dicatat manual dulu. Periksa transaksinya di dasbor Midtrans: bila sudah accept atau settlement, minta web mengirim ulang dengan status terbaru dan kunci idempotensi baru (pengecualian ini menutup sendiri). Bila ditolak (deny) atau tidak jadi dibayar, klik Tandai selesai beserta alasannya.",
    false,
  ),
  TAX_PROFILE_MISMATCH: reason(
    "Perusahaan berstatus PKP, invoice web diterbitkan tanpa PPN",
    "Pengaturan perusahaan menandai lembaga sebagai PKP (Pengusaha Kena Pajak), padahal invoice dari web diterbitkan tanpa PPN (keputusan #110: lembaga non-PKP). Pesanan ini tidak diterbitkan agar tidak ada invoice tanpa PPN pada perusahaan PKP; tidak ada invoice, pelanggan, produk, atau pembayaran yang dibuat.",
    "Administrator memeriksa saklar status PKP di menu Pajak → Penjualan & PKP (sejak #137/#149 status PKP tidak lagi diubah lewat Pajak → Ubah profil pajak). Bila lembaga memang bukan PKP, catat koreksinya lewat saklar (tanggal berlaku ≤ tanggal bayar) lalu klik Proses ulang. Bila lembaga sudah PKP, jangan ubah saklar: integrasi belum mendukung PPN — tangani pesanan manual (invoice dengan PPN dan catat pembayarannya), klik Tandai selesai beserta alasannya, dan laporkan ke CEO/pengembang untuk keputusan baru.",
    true,
  ),
} satisfies Record<string, ExceptionReasonInfo>;

export type ExceptionReason = keyof typeof EXCEPTION_REASONS;

export const EXCEPTION_REASON_IDS = Object.keys(EXCEPTION_REASONS) as ExceptionReason[];

export const isExceptionReason = (v: unknown): v is ExceptionReason => typeof v === "string" && Object.hasOwn(EXCEPTION_REASONS, v);

/**
 * Keterangan sebuah kode alasan untuk ditampilkan. Kode di luar daftar kotak masuk dapat muncul pada baris yang SUDAH ada: "Proses ulang" yang gagal
 * karena alasan lain (mis. go-live digeser melewati tanggal pembayaran) memperbarui alasan baris itu — jadi selalu ada keterangan, tidak pernah kosong.
 */
export function describeExceptionReason(code: string): ExceptionReasonInfo {
  if (isExceptionReason(code)) return EXCEPTION_REASONS[code];
  if (code === "BEFORE_GO_LIVE") {
    return reason(
      "Pembayaran sebelum tanggal go-live",
      "Tanggal go-live kredensial berada setelah waktu pembayaran ini; pembayaran sebelum go-live memang tidak dibuatkan invoice.",
      "Bila tanggal go-live keliru, Administrator mengoreksinya (Pengaturan → Integrasi) lalu klik Proses ulang. Bila benar, klik Tandai selesai beserta alasannya.",
      true,
    );
  }
  return reason(
    `Ditolak (${code})`,
    "FMS menolak pemrosesan ulang ini dengan alasan di luar daftar yang biasa; baca pesan penolakan di atas.",
    "Perbaiki penyebab yang disebut pada pesan, lalu klik Proses ulang. Bila tidak dapat diperbaiki, tangani manual lalu klik Tandai selesai beserta alasannya.",
    true,
  );
}
