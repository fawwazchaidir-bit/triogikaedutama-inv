/**
 * Alasan penolakan bisnis pembayaran peserta yang MASUK kotak pengecualian integrasi (`integration_events`) untuk ditangani Finance.
 * Murni (tanpa DB/server) agar dipakai bersama layanan, notifikasi, dan UI.
 *
 * Yang TIDAK masuk kotak (cukup tercatat di audit log mesin): `BEFORE_GO_LIVE` (web seharusnya sudah menyaring), `CONCURRENT_DUPLICATE`
 * (sementara), kegagalan bentuk skema (bug klien), dan semua kegagalan autentikasi/idempotensi (ditolak sebelum sampai ke layanan).
 */
export const EXCEPTION_REASONS = {
  ACCOUNT_NOT_CONFIGURED: {
    label: "Akun penerima / go-live belum diatur",
    hint: "Atur akun penerima pembayaran dan tanggal go-live pada kredensial integrasi (Pengaturan → Integrasi), lalu proses ulang.",
  },
  NUMBERING_NOT_CONFIRMED: {
    label: "Penomoran invoice belum dikonfirmasi",
    hint: "Administrator perlu mengonfirmasi nomor awal invoice (Pengaturan → Penomoran), lalu proses ulang.",
  },
  BOOKS_CLOSED: {
    label: "Buku periode sudah ditutup",
    hint: "Buka kembali periode yang bersangkutan di halaman Tutup Buku (atau putuskan untuk mengabaikan), lalu proses ulang.",
  },
  ACCOUNT_OPENING_DATE: {
    label: "Tanggal pembayaran tidak setelah saldo awal akun",
    hint: "Tanggal pembayaran sama dengan atau lebih awal dari saldo awal akun penerima. Periksa saldo awal akun, atau abaikan bila memang tidak perlu dibukukan.",
  },
  PRICE_MISMATCH: {
    label: "Total tagihan tidak sama dengan harga dikurangi diskon",
    hint: "Data harga dari web tidak konsisten. Periksa pendaftaran di web utama; Finance dapat mengabaikan atau meminta web mengirim ulang setelah diperbaiki.",
  },
  REGISTRATION_MISMATCH: {
    label: "Data pendaftaran berbeda dari pembayaran pertama",
    hint: "Harga, diskon, program, atau email peserta berbeda dari yang tersimpan pada invoice pesanan ini. Periksa pesanan di web utama sebelum memutuskan.",
  },
  OVERPAYMENT: {
    label: "Pembayaran melebihi sisa tagihan",
    hint: "Jumlah yang dilaporkan melebihi sisa tagihan invoice. Periksa apakah ada pembayaran ganda atau pesanan yang berubah; kelebihan bayar tidak dibukukan otomatis.",
  },
  EXTERNAL_ID_REUSED: {
    label: "ID pembayaran dipakai ulang dengan isi berbeda",
    hint: "ID pembayaran yang sama dikirim dengan nominal, waktu, atau pesanan berbeda. Ini tidak seharusnya terjadi — periksa kiriman web.",
  },
  KIND_MISMATCH: {
    label: "Jenis pembayaran tidak sesuai nominal",
    hint: "Jenis (DP / penuh) tidak cocok dengan nominal dan sisa tagihan. Periksa pembayaran di web utama.",
  },
  KIND_NOT_SUPPORTED: {
    label: "Jenis pembayaran belum didukung",
    hint: "Pelunasan DP belum didukung integrasi (fase 2). Catat pembayarannya manual di FMS pada invoice terkait bila uang memang sudah diterima.",
  },
  PAID_AT_IN_FUTURE: {
    label: "Waktu pembayaran di masa depan",
    hint: "Waktu pembayaran yang dilaporkan lebih dari 5 menit di depan jam server. Periksa jam server web utama.",
  },
  INVOICE_CANCELLED: {
    label: "Invoice pesanan ini sudah dibatalkan",
    hint: "Ada pembayaran baru untuk pesanan yang invoicenya sudah dibatalkan. Periksa dengan web utama dan tangani manual (mis. terbitkan invoice baru atau refund).",
  },
} as const;

export type ExceptionReason = keyof typeof EXCEPTION_REASONS;

export const EXCEPTION_REASON_IDS = Object.keys(EXCEPTION_REASONS) as ExceptionReason[];

export const isExceptionReason = (v: unknown): v is ExceptionReason => typeof v === "string" && Object.hasOwn(EXCEPTION_REASONS, v);
