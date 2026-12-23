import type { ExceptionReasonInfo } from "./exception-reasons";

/**
 * Alasan penolakan bisnis penjualan checkout LMS yang MASUK kotak Pengecualian integrasi (#107, #123; usulan L-6 = #136). Murni (tanpa DB/server).
 * Katalog TERPISAH dari katalog web utama (`exception-reasons.ts`, 18 alasan, tidak berubah): nama `reason` mengikuti kontrak final LMS (#133, usulan L-8) dan
 * teksnya ditulis untuk penjualan LMS. Semuanya dijawab `422` ke LMS (pengirim LMS menandai `perlu_ditinjau`, tidak mengulang), kecuali
 * `LMS_TRANSACTION_CONFLICT` (`409`, kontrak LMS §3).
 *
 * #136 L-6: SEMUA penolakan bisnis LMS masuk kotak — termasuk `BEFORE_START_DATE` (audit PR #15 T15-1: penjualan yang sudah dibayar tidak boleh hanya tercatat
 * di audit). Yang tidak masuk: `CONCURRENT_DUPLICATE` (sementara, diulang pengirim) dan galat autentikasi.
 */
const reason = (label: string, cause: string, fix: string, fixableInFms: boolean): ExceptionReasonInfo => ({ label, cause, fix, hint: `${cause} ${fix}`, fixableInFms });

export const LMS_EXCEPTION_REASONS = {
  PRODUCT_CODE_UNKNOWN: reason(
    "Kode produk EL- belum ada di FMS",
    "Penjualan LMS memuat kursus yang kode produknya (EL-[program]-[level]) kosong atau belum dibuat/aktif di menu Produk FMS. Integrasi tidak membuat produk sendiri (#131).",
    "Administrator atau Finance Manager membuat (atau mengaktifkan kembali) produk dengan kode persis seperti di pesan, lalu klik Proses ulang. Bila kode di LMS yang keliru, perbaiki di admin LMS lalu kirim ulang dari LMS.",
    true,
  ),
  AMOUNT_OVER_LIMIT: reason(
    "Penjualan di atas Rp5.000.000 (e-meterai)",
    "Nilai pesanan LMS melebihi batas Rp5.000.000; kwitansi otomatis FMS tidak memuat e-meterai, sehingga pesanan ini tidak dicatat otomatis (#136, L-2).",
    "Finance mencatat penjualan ini manual (invoice + pembayaran, dengan e-meterai) dengan merujuk nomor pesanan LMS, lalu klik Tandai selesai beserta alasannya.",
    false,
  ),
  ACCESS_PERIOD_INVALID: reason(
    "Masa akses tidak sah",
    "Masa akses salah satu item kosong, berakhir tidak setelah mulai, atau lebih dari 366 hari kalender; pendapatan e-learning diakui selama masa akses (#128) dan FMS tidak menebak tanggal.",
    "Perbaiki masa akses kursus di LMS (365 hari) lalu kirim ulang dari LMS. Bila sudah ditangani manual, klik Tandai selesai beserta alasannya.",
    false,
  ),
  AMOUNT_MISMATCH: reason(
    "Nominal item tidak cocok",
    "Nilai bersih item tidak sama dengan harga dikurangi diskon, ada item bernilai negatif, atau jumlah nilai bersih item tidak sama dengan nominal yang ditagih Midtrans (gross_amount).",
    "Periksa transaksi di admin LMS dan dasbor Midtrans, perbaiki di LMS lalu kirim ulang. Bila uang sudah diterima dan penjualannya sah, catat manual lalu klik Tandai selesai.",
    false,
  ),
  MANUAL_PAYMENT_NOT_SUPPORTED: reason(
    "Pelunasan manual LMS tidak dicatat otomatis",
    "Penjualan ini dilunasi manual oleh admin LMS (atau tidak membawa ID transaksi Midtrans), sehingga tidak dapat dipastikan uangnya masuk lewat Midtrans dan dicocokkan dengan laporan settlement (#136, L-5).",
    "Finance memastikan di mana uangnya diterima, mencatat invoice dan pembayaran manual ke akun TEMPAT UANG DITERIMA (bukan akun penampung Midtrans) dengan merujuk nomor pesanan LMS, lalu klik Tandai selesai beserta alasannya.",
    false,
  ),
  LMS_TRANSACTION_CONFLICT: reason(
    "Transaksi LMS sudah tercatat dengan isi berbeda",
    "Transaksi LMS ini (atau order_id Midtrans-nya) sudah tercatat di FMS, tetapi kiriman ini berbeda isinya (nominal, waktu bayar, item, masa akses, atau email pembeli), atau tercatat oleh kredensial lain.",
    "Bandingkan invoice yang sudah ada dengan transaksi di admin LMS. Invoice yang sudah terbit tidak diubah otomatis: koreksi manual bila perlu (nota kredit/invoice baru), lalu klik Tandai selesai beserta alasannya.",
    false,
  ),
  PERIOD_CLOSED: reason(
    "Buku periode sudah ditutup",
    "Tanggal bayar penjualan LMS jatuh pada periode yang bukunya sudah ditutup (termasuk backfill bulan yang sudah ditutup, #125).",
    "Bila periode boleh dibuka, buka kembali di Tutup Buku lalu klik Proses ulang. Bila tidak, catat manual di periode berjalan sesuai SOP Finance lalu klik Tandai selesai beserta alasannya.",
    true,
  ),
  ACCOUNT_NOT_CONFIGURED: reason(
    "Akun penerima / tanggal mulai kredensial LMS belum diatur",
    "Kredensial LMS belum punya akun penerima (akun penampung Midtrans, #108/#130) atau tanggal mulai, atau akun penerimanya bukan akun penampung payment gateway.",
    "Administrator mengisi Akun penerima pembayaran (akun penampung Midtrans yang sama dengan web, #130) dan Tanggal go-live pada kredensial LMS (Pengaturan → Integrasi), lalu klik Proses ulang.",
    true,
  ),
  NUMBERING_NOT_CONFIRMED: reason(
    "Penomoran invoice belum dikonfirmasi",
    "Penomoran invoice perusahaan belum dikonfirmasi Administrator; FMS belum menerbitkan dokumen bernomor apa pun, termasuk seri KW-LMS-.",
    "Administrator mengonfirmasi penomoran (Pengaturan → Penomoran), lalu klik Proses ulang.",
    true,
  ),
  ACCOUNT_OPENING_DATE: reason(
    "Tanggal bayar tidak setelah saldo awal akun penampung",
    "Tanggal bayar sama dengan atau lebih awal dari tanggal saldo awal akun penampung Midtrans.",
    "Periksa tanggal saldo awal akun di Kas & Bank; bila keliru, koreksi lalu klik Proses ulang. Bila benar, tangani manual lalu klik Tandai selesai.",
    true,
  ),
  PAID_AT_IN_FUTURE: reason(
    "Waktu bayar di masa depan",
    "paid_at dari LMS lebih dari 5 menit di depan jam server FMS.",
    "Periksa jam server LMS. Setelah waktu itu terlewati menurut jam FMS, klik Proses ulang.",
    true,
  ),
  INVOICE_NUMBER_COLLISION: reason(
    "Nomor KW-LMS- berikutnya sudah dipakai",
    "Nomor berikutnya seri KW-LMS- tahun ini sudah dipakai dokumen lain, sehingga penjualan ini tidak dapat diterbitkan.",
    "Laporkan ke pengembang/Administrator untuk memeriksa penghitung seri KW-LMS- (invoice_number_sequences, cakupan LMS:<tahun>), lalu klik Proses ulang.",
    true,
  ),
  FRAUD_NOT_ACCEPTED: reason(
    "Pembayaran kartu belum berstatus accept",
    "LMS mengirim transaction_status capture tanpa fraud_status accept (#113).",
    "Periksa transaksinya di dasbor Midtrans: bila sudah accept/settlement, kirim ulang dari LMS dengan status terbaru. Bila ditolak, klik Tandai selesai beserta alasannya.",
    false,
  ),
  TAX_PROFILE_MISMATCH: reason(
    "Perusahaan berstatus PKP, kwitansi LMS diterbitkan tanpa PPN",
    "Profil pajak atau saklar status PKP menandai lembaga PKP pada tanggal bayar, padahal penjualan LMS dicatat tanpa PPN (#110, #129). Tidak ada yang dibuat di FMS.",
    "Bila status PKP keliru, Administrator mengoreksinya lalu klik Proses ulang. Bila lembaga memang sudah PKP, tangani manual (dengan PPN) lalu klik Tandai selesai dan laporkan ke CEO.",
    true,
  ),
  BEFORE_START_DATE: reason(
    "Penjualan sebelum tanggal mulai kredensial LMS",
    "Tanggal bayar penjualan LMS ini sebelum tanggal go-live kredensial LMS, sehingga tidak dicatat otomatis. Uangnya mungkin sudah ada di akun penampung Midtrans tanpa invoice.",
    "Periksa tanggal go-live kredensial LMS (Pengaturan → Integrasi): bila keliru (mis. backfill bulan yang belum ditutup, #125), Administrator mengoreksinya lalu klik Proses ulang. Bila benar (penjualan sebelum buku/integrasi berjalan), catat manual sesuai SOP Finance lalu klik Tandai selesai beserta alasannya.",
    true,
  ),
  PAYLOAD_INVALID: reason(
    "Kiriman LMS tidak terbaca (bentuk data)",
    "Kiriman penjualan dari LMS tidak sesuai bentuk kontrak (mis. email pembeli tidak lolos validasi, nama terlalu panjang, lebih dari 50 item, atau JSON rusak), sehingga tidak dapat diproses. Penjualannya mungkin sudah dibayar.",
    "Proses ulang tidak tersedia untuk jenis ini. Periksa isi kiriman di bawah dan transaksi di admin LMS/dasbor Midtrans; catat penjualan manual bila sah, lalu klik Tandai selesai beserta alasannya. Laporkan ke pengembang LMS bila berulang.",
    false,
  ),
  IDEMPOTENCY_KEY_REUSED: reason(
    "Kunci kiriman LMS dipakai ulang dengan isi berbeda",
    "LMS mengirim ulang dengan kunci idempotensi yang sama (lms-tx:<id> atau :r<n>) tetapi isinya berbeda dari kiriman pertama, sehingga FMS menolaknya tanpa memproses.",
    "Proses ulang tidak tersedia untuk jenis ini. Bandingkan dengan penjualan yang sudah tercatat (bila ada); bila perlu dicatat, catat manual atau minta LMS mengirim ulang dengan kunci :r<n> baru, lalu klik Tandai selesai beserta alasannya.",
    false,
  ),
  PAYLOAD_TOO_LARGE: reason(
    "Kiriman LMS terlalu besar",
    "Kiriman penjualan dari LMS melebihi batas ukuran FMS (1 MB), sehingga tidak diproses. Yang tersimpan hanya potongan awal kiriman.",
    "Proses ulang tidak tersedia untuk jenis ini. Periksa transaksi di admin LMS, catat manual bila sah, lalu klik Tandai selesai beserta alasannya; laporkan ke pengembang LMS.",
    false,
  ),
  PROCESSING_REJECTED: reason(
    "Ditolak aturan FMS lain",
    "Penjualan LMS ditolak oleh aturan FMS yang tidak punya alasan khusus (lihat pesan penolakan), sehingga tidak dicatat otomatis.",
    "Baca pesan penolakan, perbaiki penyebabnya di FMS lalu klik Proses ulang; bila tidak dapat diperbaiki, catat manual lalu klik Tandai selesai beserta alasannya.",
    true,
  ),
  CLIENT_INACTIVE: reason(
    "Kredensial LMS dicabut saat diproses",
    "Kredensial integrasi LMS dicabut atau tidak ditemukan saat penjualan ini diproses.",
    "Pastikan LMS memakai kredensial aktif (rotasi rahasia, bukan kredensial baru). Penjualan ini dicatat manual lalu Tandai selesai.",
    false,
  ),
  SETTLED_BY_CREDIT_NOTE: reason(
    "Sisa tagihan sudah habis oleh nota kredit",
    "Invoice penjualan ini sudah punya nota kredit sehingga pembayaran tidak dapat dicatat otomatis.",
    "Periksa nota kreditnya; bila keliru, batalkan lalu klik Proses ulang, bila benar klik Tandai selesai beserta alasannya.",
    true,
  ),
} satisfies Record<string, ExceptionReasonInfo>;

export type LmsExceptionReason = keyof typeof LMS_EXCEPTION_REASONS;
export const LMS_EXCEPTION_REASON_IDS = Object.keys(LMS_EXCEPTION_REASONS) as LmsExceptionReason[];
/** Alasan yang dicatat dari badan MENTAH (sebelum/tanpa lolos skema): tidak dapat diproses ulang — Finance mencatat manual lalu Tandai selesai. */
export const LMS_RAW_REASONS: ReadonlySet<string> = new Set(["PAYLOAD_INVALID", "IDEMPOTENCY_KEY_REUSED", "PAYLOAD_TOO_LARGE"]);

export const isLmsExceptionReason = (v: unknown): v is LmsExceptionReason => typeof v === "string" && Object.hasOwn(LMS_EXCEPTION_REASONS, v);

/** Keterangan alasan untuk baris pengecualian LMS; kode di luar katalog (mis. Proses ulang yang gagal karena alasan lain) tetap punya keterangan. */
export function describeLmsExceptionReason(code: string): ExceptionReasonInfo {
  if (isLmsExceptionReason(code)) return LMS_EXCEPTION_REASONS[code];
  return reason(`Ditolak (${code})`, "FMS menolak pemrosesan ulang ini dengan alasan di luar daftar yang biasa; baca pesan penolakan di atas.",
    "Perbaiki penyebab yang disebut pada pesan, lalu klik Proses ulang. Bila tidak dapat diperbaiki, tangani manual lalu klik Tandai selesai beserta alasannya.", true);
}
