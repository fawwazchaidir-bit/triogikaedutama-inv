/**
 * Penjualan checkout LMS (`POST /api/integration/v1/lms-sales`). MURNI (tanpa DB/server): konstanta, skema payload, dan aturan yang bisa diputuskan
 * dari isi permintaan saja. Kontrak: docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md (repo LMS); keputusan dan selisih: docs/USULAN-KEPUTUSAN-LMS-SALES.md.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { addCalendarDays } from "@/lib/finance/due-date";
import { daysInclusive, PROGRAM_MAX_DAYS } from "@/lib/accounting/accrual/recognition";
import { todayIso } from "@/lib/format";

export const LMS_SOURCE = "lms-sales";
export const LMS_SCOPE = "lms-sales:write";
/** Awalan kode produk e-learning (#131). Kode lain tidak diterima: kiriman LMS tidak boleh membukukan ke produk non e-learning. */
export const LMS_PRODUCT_PREFIX = "EL-";
/** Pembayaran sebelum tanggal ini (00:00 WIB) tidak diterima. */
export const LMS_START_DATE = "2027-01-01";
/** Di atas nominal ini kwitansi ditandai "perlu e-meterai" (C1: TIDAK ditolak). */
export const EMETERAI_THRESHOLD = 5_000_000;
export const PAID_AT_FUTURE_TOLERANCE_MS = 5 * 60_000;

/**
 * Seri nomor kwitansi LMS, terpisah dari invoice B2B (K-U7; usulan S1). Penghitungnya satu baris per tahun di `invoice_number_sequences`
 * dengan awalan cakupan `LMS:`, sehingga tidak pernah berbagi penghitung dengan seri invoice.
 */
export const LMS_NUMBER_SERIES = {
  invoiceNumberFormat: "KW-LMS-{YYYY}-{SEQ:6}",
  invoiceNumberPrefix: "",
  invoiceNumberReset: "YEARLY",
  invoiceNumberStart: 1,
  scopePrefix: "LMS:",
} as const;

/** `payment_type` Midtrans yang dikenal. Nilai lain TIDAK ditolak (C5), hanya ditandai "metode tidak dikenal". */
const KNOWN_METHODS = new Set([
  "bank_transfer", "echannel", "permata", "qris", "gopay", "shopeepay", "credit_card", "cstore", "indomaret", "alfamart", "akulaku", "kredivo", "dana",
  "bca_klikpay", "bca_klikbca", "bri_epay", "cimb_clicks", "danamon_online", "uob_ezpay", "manual",
]);

export type LmsFlag = "EMETERAI" | "METODE_TIDAK_DIKENAL" | "PELUNASAN_MANUAL";
export const LMS_FLAG_LABELS: Record<LmsFlag, string> = {
  EMETERAI: "Perlu e-meterai",
  METODE_TIDAK_DIKENAL: "Metode tidak dikenal",
  PELUNASAN_MANUAL: "Pelunasan manual: pastikan dana",
};

// ───────────────────────────── Skema ─────────────────────────────

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** Postgres menolak NUL dan separuh surrogate pada teks/JSONB (jadi 500 yang diulang tanpa akhir) → ditolak di muka sebagai galat bentuk. */
const validChars = (v: string) => !v.includes("\u0000") && !LONE_SURROGATE.test(v);
const text = (max: number) => z.string().trim().min(1).max(max).refine(validChars, "Karakter tidak sah");
/** Teks opsional: kosong/null/tidak dikirim = null. */
const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v ?? null), text(max).nullable());
const money = z.number().int().min(0).max(1_000_000_000_000);
const instant = z.iso.datetime({ offset: true });
const optionalInstant = z.preprocess((v) => (v === "" ? null : v ?? null), instant.nullable());

const itemSchema = z.object({
  /** null → PRODUCT_CODE_UNKNOWN (bukan galat bentuk). */
  product_code: optionalText(60),
  lms_course_id: z.number().int().min(1),
  title: text(500),
  list_price: money,
  discount: money,
  net_amount: money,
  /** null → ACCESS_PERIOD_INVALID (kontrak: "periode kosong"). */
  access_start: optionalInstant,
  access_end: optionalInstant,
});

export const lmsSaleSchema = z.object({
  event: z.literal("sale.paid"),
  source: z.literal("lms_checkout"),
  lms_transaction_id: z.number().int().min(1),
  order_id: text(120),
  midtrans_transaction_id: optionalText(120),
  paid_at: instant,
  payment_method: optionalText(100),
  gross_amount: money.min(1),
  voucher_code: optionalText(100),
  buyer: z.object({
    name: text(300),
    email: text(200).transform((v) => v.toLowerCase()).refine((v) => /^[^@\s]+@[^@\s]+$/.test(v), "Email tidak valid"),
  }),
  company: z.object({ is_company_paid: z.boolean(), name: optionalText(300), npwp: optionalText(60) }).nullish().transform((v) => v ?? null),
  items: z.array(itemSchema).min(1).max(100),
});

export type LmsSaleInput = z.infer<typeof lmsSaleSchema>;

// ───────────────────────────── Aturan tanpa DB ─────────────────────────────

/** `lms-tx:<id>` atau `lms-tx:<id>:r<n>` (kirim ulang manual), dan `<id>` = `lms_transaction_id` di badan. */
export function idempotencyKeyMatches(key: string, lmsTransactionId: number): boolean {
  const m = /^lms-tx:([1-9]\d*)(?::r[1-9]\d*)?$/.exec(key);
  return m !== null && m[1] === String(lmsTransactionId);
}

export interface RuleViolation { reason: "BEFORE_START_DATE" | "PAID_AT_IN_FUTURE" | "AMOUNT_MISMATCH" | "ACCESS_PERIOD_INVALID"; message: string }

export interface ItemPeriod { programStart: string; programEnd: string }

/** Periode pengakuan satu item: tanggal (zona bisnis) `access_start` sampai tanggal `access_end` − 1 hari, paling banyak 366 hari inklusif. */
export function itemPeriod(timeZone: string, accessStart: string | null, accessEnd: string | null): ItemPeriod | null {
  if (!accessStart || !accessEnd) return null;
  const start = new Date(accessStart), end = new Date(accessEnd);
  if (end.getTime() <= start.getTime()) return null;
  const programStart = todayIso(timeZone, start);
  const programEnd = addCalendarDays(todayIso(timeZone, end), -1);
  if (programEnd < programStart || daysInclusive(programStart, programEnd) > PROGRAM_MAX_DAYS) return null;
  return { programStart, programEnd };
}

export type LmsRuleResult =
  | { ok: false; violation: RuleViolation }
  | { ok: true; paidDate: string; periods: ItemPeriod[] };

/** Urutan menentukan `reason` yang muncul (INSTRUKSI-04 §4.2): tanggal mulai → nominal → periode akses. Penutupan buku diperiksa di transaksi. */
export function checkLmsSale(input: LmsSaleInput, timeZone: string, now: Date): LmsRuleResult {
  const paidAt = new Date(input.paid_at);
  const paidDate = todayIso(timeZone, paidAt);
  const fail = (reason: RuleViolation["reason"], message: string): LmsRuleResult => ({ ok: false, violation: { reason, message } });
  if (paidDate < LMS_START_DATE) return fail("BEFORE_START_DATE", `Pembayaran bertanggal ${paidDate}, sebelum ${LMS_START_DATE} (00.00 WIB).`);
  if (paidAt.getTime() > now.getTime() + PAID_AT_FUTURE_TOLERANCE_MS) {
    return fail("PAID_AT_IN_FUTURE", "Waktu pembayaran (paid_at) lebih dari 5 menit di depan jam server FMS. Periksa jam server pengirim.");
  }
  const bad = input.items.findIndex((i) => i.list_price - i.discount !== i.net_amount);
  if (bad >= 0) return fail("AMOUNT_MISMATCH", `Item ${bad + 1}: list_price − discount tidak sama dengan net_amount.`);
  const sum = input.items.reduce((s, i) => s + i.net_amount, 0);
  if (sum !== input.gross_amount) return fail("AMOUNT_MISMATCH", `Jumlah net_amount (${sum}) tidak sama dengan gross_amount (${input.gross_amount}).`);
  const periods: ItemPeriod[] = [];
  for (const [n, i] of input.items.entries()) {
    const p = itemPeriod(timeZone, i.access_start, i.access_end);
    if (!p) return fail("ACCESS_PERIOD_INVALID", `Item ${n + 1}: periode akses kosong, terbalik, atau lebih dari ${PROGRAM_MAX_DAYS} hari.`);
    periods.push(p);
  }
  return { ok: true, paidDate, periods };
}

// ───────────────────────────── Identitas & penanda ─────────────────────────────

/**
 * Sidik ISI UANG sebuah penjualan: pembeda "kiriman ulang penjualan yang sama" (200) dari "isi berbeda" (409). Memuat apa yang memengaruhi buku atau
 * pelanggan; TIDAK memuat nama, judul kursus, voucher, atau metode (boleh berubah bila LMS membangun ulang payload). Urutan item tidak berpengaruh.
 */
export function lmsFingerprint(input: LmsSaleInput, timeZone: string): string {
  const day = (v: string | null) => (v ? todayIso(timeZone, new Date(v)) : "");
  const items = input.items
    .map((i) => JSON.stringify([i.product_code?.toUpperCase() ?? "", i.list_price, i.discount, i.net_amount, day(i.access_start), day(i.access_end)]))
    .sort();
  const content = [
    input.lms_transaction_id, input.order_id, input.midtrans_transaction_id, new Date(input.paid_at).getTime(), input.gross_amount,
    input.buyer.email, npwpDigits(input.company?.npwp ?? null), items,
  ];
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

/** Angka NPWP (15 atau 16 digit) untuk pencocokan pelanggan perusahaan; null bila kosong/tidak lengkap. */
export function npwpDigits(npwp: string | null): string | null {
  const d = (npwp ?? "").replace(/\D/g, "");
  return d.length === 15 || d.length === 16 ? d : null;
}

export function lmsFlags(input: Pick<LmsSaleInput, "gross_amount" | "payment_method">): LmsFlag[] {
  const flags: LmsFlag[] = [];
  if (input.gross_amount > EMETERAI_THRESHOLD) flags.push("EMETERAI");
  const m = (input.payment_method ?? "").toLowerCase();
  if (!KNOWN_METHODS.has(m)) flags.push("METODE_TIDAK_DIKENAL");
  if (m === "manual") flags.push("PELUNASAN_MANUAL");
  return flags;
}
