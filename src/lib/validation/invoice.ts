import { z } from "zod";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { isoDate, optionalText, requiredText, rupiah, uuid } from "./common";

const optionalDate = (label: string) =>
  z.preprocess((v) => (v === "" ? null : v ?? null), isoDate.refine(isValidIsoDate, `${label} tidak valid`).nullable());

/** Skema input invoice — dipakai server (otoritatif) dan browser (validasi cepat). */
export const invoiceLineSchema = z.object({
  productId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  // Dinamis: boleh memuat nama peserta, dll (mis. daftar peserta batch). Lebih panjang dari template produk.
  description: requiredText(1, 3000, "Deskripsi"),
  /** Desimal maksimal 3 digit; string/number. Validasi mendalam ada di calculateInvoice. */
  quantity: z.union([z.string().trim().min(1, "Kuantitas wajib diisi"), z.number()]),
  unit: requiredText(1, 20, "Satuan"),
  unitPrice: rupiah("Harga satuan"),
  discount: rupiah("Diskon baris").default(0),
  taxConfigId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  /** Periode pelaksanaan program (buku akrual, WP-03): keduanya diisi atau keduanya kosong. Kelengkapan wajib dicek saat diajukan/diterbitkan. */
  programStart: optionalDate("Tanggal mulai program"),
  programEnd: optionalDate("Tanggal selesai program"),
});

export const invoiceInputSchema = z.object({
  customerId: uuid,
  invoiceDate: isoDate.refine(isValidIsoDate, "Tanggal invoice tidak valid").refine((d) => d >= "2000-01-01" && d <= "2100-12-31", "Tahun di luar jangkauan"),
  paymentMethod: requiredText(2, 40, "Metode pembayaran"),
  paymentTermDays: z.number({ error: "Jangka waktu wajib diisi" }).int().min(0, "Minimal 0 hari").max(365, "Maksimal 365 hari"),
  dueDateBasis: z.enum(["CALENDAR_DAYS", "BUSINESS_DAYS"]),
  reference: optionalText(120, "Referensi"),
  remark: optionalText(500, "Remark"),
  internalNote: optionalText(1000, "Catatan internal"),
  bankAccountId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  lines: z.array(invoiceLineSchema).min(1, "Tambahkan minimal satu baris produk/layanan").max(100, "Maksimal 100 baris"),
  extraDiscount: rupiah("Diskon tambahan").default(0),
  transport: rupiah("Transport").default(0),
  admin: rupiah("Administrasi").default(0),
  /** Down Payment yang benar-benar SUDAH DITERIMA (nilai terlunasi = uang + PPh dipotong). Dibukukan sekali saat invoice terbit dari rincian di bawah. */
  downPayment: rupiah("Down Payment").default(0),
  /** Rincian DP diterima (wajib lengkap — tanggal, akun, metode — saat diajukan/diterbitkan bila downPayment > 0; draft boleh belum lengkap). */
  dpReceivedDate: z.preprocess((v) => (v === "" ? null : v ?? null), isoDate.refine(isValidIsoDate, "Tanggal DP tidak valid").nullable()),
  dpCashAccountId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  dpMethod: optionalText(40, "Metode DP"),
  dpReference: optionalText(120, "Referensi DP"),
  dpProofFileId: z.preprocess((v) => (v === "" ? null : v ?? null), uuid.nullable()),
  /** PPh dipotong pelanggan pada DP (bagian dari nilai DP; bukan uang yang masuk ke rekening). */
  dpWithholdingAmount: z.preprocess((v) => (v === "" || v === undefined || v === null ? 0 : v), rupiah("PPh dipotong pada DP")),
  dpWithholdingRef: optionalText(60, "Nomor bukti potong DP"),
  /** Konfirmasi bahwa saldo awal akun belum memuat transaksi pada tanggal saldo awal (hanya bila tanggal DP = tanggal saldo awal akun). */
  dpOpeningConfirmed: z.boolean().optional().default(false),
  /** Catatan pembayaran yang DICETAK pada PDF (opsional; mis. "DP Rp500.000; pelunasan sebelum pelaksanaan"). Dibekukan saat terbit. */
  paymentNote: optionalText(500, "Catatan pembayaran"),
  /** Untuk update draft: versi yang dilihat pengguna (optimistic locking). */
  expectedVersion: z.number().int().min(1).optional(),
});

export type InvoiceInput = z.infer<typeof invoiceInputSchema>;
export type InvoiceLineInput = z.infer<typeof invoiceLineSchema>;

export const issueSchema = z.object({
  /** Total yang dilihat & dikonfirmasi pengguna. Bila berbeda dari hitungan server → ditolak. */
  expectedTotalAmount: z.number().int().min(0).optional(),
  /** DP pada invoice ini ternyata BUKAN duplikat penerimaan lain yang mirip (wajib disertai alasan; tercatat di pembayaran DP dan audit log). */
  confirmDuplicate: z.boolean().optional().default(false),
  duplicateReason: optionalText(300, "Alasan DP tetap dibukukan"),
});

export const cancelSchema = z.object({
  reason: z.string().trim().min(5, "Alasan pembatalan wajib diisi (minimal 5 karakter)").max(300),
  createReplacement: z.boolean().optional(),
});

export const rejectSchema = z.object({
  reason: z.string().trim().min(5, "Alasan pengembalian wajib diisi (minimal 5 karakter)").max(300),
});

/** Ubah jadwal program invoice terbit (`revenue:reschedule`): periode baru per baris + satu alasan. Hanya baris yang berubah yang dicatat. */
export const rescheduleSchema = z.object({
  reason: z.string().trim().min(5, "Alasan perubahan jadwal wajib diisi (minimal 5 karakter)").max(300),
  lines: z.array(z.object({
    itemId: uuid,
    programStart: isoDate.refine(isValidIsoDate, "Tanggal mulai program tidak valid"),
    programEnd: isoDate.refine(isValidIsoDate, "Tanggal selesai program tidak valid"),
  })).min(1, "Pilih minimal satu baris").max(100),
});
