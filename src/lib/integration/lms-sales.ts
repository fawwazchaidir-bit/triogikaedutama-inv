import { z } from "zod";
import { PROGRAM_MAX_DAYS } from "@/lib/accounting/accrual/recognition";
import { normalizeElCode } from "./el-product";

/**
 * ═══════════ PENJUALAN CHECKOUT LMS → FMS: bentuk kiriman & aturan murni (tanpa DB) ═══════════
 * Bentuk kiriman, kode respons, dan `reason` MENGIKUTI kontrak final LMS (keputusan #133; `docs/KONTRAK-INTEGRASI-LMS-FMS-v1.md` di repo LMS, §3, dan
 * `app/Services/Fms/SalePayloadBuilder.php`), dengan mesin integrasi web utama (PR #7) di belakangnya. Selisih terhadap keputusan FMS: usulan L-1…L-9
 * (`docs/USULAN-KEPUTUSAN.md`). Kontrak FMS: `docs/INTEGRASI-WEB-UTAMA.md` §18 (v1.3).
 */

export const LMS_SALES_SCOPE = "lms-sales:write" as const;
/** Nilai `externalSource` invoice/pembayaran/pelanggan asal checkout LMS (dibedakan dari `web-utama`). */
export const LMS_SOURCE = "lms-checkout";

// ───────────────────────────── Idempotency-Key (kontrak LMS §3, usulan L-7) ─────────────────────────────

/** `lms-tx:<id>` (percobaan otomatis) atau `lms-tx:<id>:r<n>` (kirim ulang manual ke-n, n ≥ 1). */
const KEY_RE = /^lms-tx:([1-9][0-9]{0,17})(?::r([1-9][0-9]{0,5}))?$/;

export interface LmsIdempotencyKey { transactionId: string; resend: number | null }

/** Bentuk kunci sah dan id transaksi di dalamnya, atau null. `lms-tx:12:` (titik dua tanpa `r<n>`) dan `lms-tx:012` ditolak. */
export function parseLmsIdempotencyKey(key: string): LmsIdempotencyKey | null {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  return { transactionId: m[1]!, resend: m[2] === undefined ? null : Number(m[2]) };
}

// ───────────────────────────── Skema kiriman (kontrak LMS §3) ─────────────────────────────

const NUL = /\u0000/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LONE_SURROGATE_ALL = new RegExp(LONE_SURROGATE.source, "g");
const validChars = (v: string) => !NUL.test(v) && !LONE_SURROGATE.test(v);
const text = (min: number, max: number, label: string) =>
  z.string({ error: `${label} wajib diisi` }).trim().min(min, `${label} wajib diisi`).max(max, `${label} maksimal ${max} karakter`)
    .refine(validChars, { message: `${label} memuat karakter tidak valid` });
/** Teks opsional bebas bentuk: kosong/null → null; surrogate tunggal diganti U+FFFD (isi opsional yang rusak tidak menahan penjualan yang sudah dibayar). */
const looseText = (max: number, label: string) =>
  z.string({ error: `${label} harus berupa teks` }).max(max, `${label} maksimal ${max} karakter`).refine((v) => !NUL.test(v), { message: `${label} memuat karakter tidak valid` })
    .nullish().transform((v) => v?.replace(LONE_SURROGATE_ALL, "\uFFFD").replace(/\s+/g, " ").trim() || null);
const rupiahInt = (label: string) =>
  z.number({ error: `${label} harus berupa angka` }).int(`${label} harus bilangan bulat Rupiah`).min(-999_999_999_999, `${label} tidak wajar`).max(999_999_999_999, `${label} tidak wajar`);
const isoWithOffset = (label: string) => z.iso.datetime({ offset: true, error: `${label} harus ISO-8601 dengan offset, mis. 2027-01-12T14:03:22+07:00` });

export const lmsItemSchema = z.object({
  /** `EL-[program]-[level]`; null/kosong = kursus belum berkode (ditolak `PRODUCT_CODE_UNKNOWN`, bukan galat bentuk). Dinormalkan huruf besar. */
  product_code: looseText(30, "Kode produk").transform((v) => (v === null ? null : normalizeElCode(v))),
  lms_course_id: z.number({ error: "lms_course_id harus berupa angka" }).int().positive().max(Number.MAX_SAFE_INTEGER).nullish(),
  title: text(1, 1000, "Judul kursus").transform((v) => v.replace(/\s+/g, " ")),
  list_price: rupiahInt("Harga daftar").min(0, "Harga daftar tidak boleh negatif"),
  discount: rupiahInt("Diskon").min(0, "Diskon tidak boleh negatif"),
  /** Boleh negatif secara bentuk: konsistensinya dinilai `AMOUNT_MISMATCH`. */
  net_amount: rupiahInt("Nilai bersih"),
  /** Null/kosong = periode tidak ada → `ACCESS_PERIOD_INVALID` (bukan galat bentuk). */
  access_start: isoWithOffset("access_start").nullish(),
  access_end: isoWithOffset("access_end").nullish(),
});

export const lmsSaleSchema = z.object({
  event: z.literal("sale.paid", { error: "event harus sale.paid" }),
  source: z.literal("lms_checkout", { error: "source harus lms_checkout" }),
  lms_transaction_id: z.number({ error: "lms_transaction_id harus berupa angka" }).int().positive().max(Number.MAX_SAFE_INTEGER),
  order_id: text(1, 100, "order_id").refine((v) => /^\S+$/.test(v), { message: "order_id tidak boleh memuat spasi" }),
  midtrans_transaction_id: looseText(100, "midtrans_transaction_id"),
  paid_at: isoWithOffset("paid_at"),
  /** `payment_type` Midtrans apa adanya; nilai tak dikenal TIDAK ditolak (kontrak LMS C5). */
  payment_method: looseText(100, "payment_method"),
  gross_amount: rupiahInt("gross_amount").min(1, "gross_amount harus lebih dari 0 (transaksi Rp0 tidak dikirim)"),
  voucher_code: looseText(100, "voucher_code"),
  buyer: z.object({
    name: text(1, 150, "Nama pembeli").transform((v) => v.replace(/\s+/g, " ")),
    email: z.string({ error: "Email pembeli wajib diisi" }).trim().toLowerCase().max(200, "Email maksimal 200 karakter").email("Format email pembeli tidak valid"),
  }),
  company: z.object({
    is_company_paid: z.boolean().nullish(),
    name: looseText(300, "Nama perusahaan"),
    npwp: looseText(40, "NPWP"),
  }).nullish(),
  items: z.array(lmsItemSchema, { error: "items wajib berupa daftar" }).min(1, "Minimal satu item").max(50, "Maksimal 50 item per pesanan"),
  /** Opsional/aditif (usulan L-3): bila LMS kelak mengirimnya, aturan #113 diterapkan seperti web. */
  transaction_status: z.enum(["settlement", "capture"], { error: "transaction_status harus settlement atau capture" }).nullish(),
  fraud_status: z.enum(["accept", "challenge", "deny"], { error: "fraud_status harus accept, challenge, atau deny" }).nullish(),
});

export type LmsSaleInput = z.infer<typeof lmsSaleSchema>;
export type LmsItemInput = z.infer<typeof lmsItemSchema>;

// ───────────────────────────── Masa akses → periode program (F-4) ─────────────────────────────

/** Tanggal kalender di zona Asia/Jakarta (UTC+7, tanpa musim panas) dari waktu ISO ber-offset. */
export function wibDate(iso: string): string {
  return new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(0, 10);
}
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Panjang inklusif dua tanggal kalender (`a` ≤ `b`). */
export const inclusiveDays = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;

export type AccessPeriod =
  | { ok: true; programStart: string; programEnd: string; days: number }
  | { ok: false; problem: "missing" | "not-after" | "too-long"; days?: number };

/**
 * Periode program baris invoice = masa akses item (kontrak LMS §4; keputusan #128, WI-1/WI-3):
 *   `programStart` = tanggal WIB `access_start`; `programEnd` = tanggal WIB `access_end` DIKURANGI 1 HARI (akses berakhir pada saat `access_end`, jadi hari itu tidak
 *   termasuk; 365 hari akses = 365 hari kalender inklusif). Sah bila keduanya ada, `access_end` > `access_start`, `programEnd` ≥ `programStart`, dan panjang inklusif
 *   ≤ 366 hari. Selain itu `ACCESS_PERIOD_INVALID`. FMS tidak memotong atau menebak tanggal.
 */
export function accessPeriod(item: Pick<LmsItemInput, "access_start" | "access_end">): AccessPeriod {
  const s = item.access_start, e = item.access_end;
  if (!s || !e) return { ok: false, problem: "missing" };
  if (Date.parse(e) <= Date.parse(s)) return { ok: false, problem: "not-after" };
  const programStart = wibDate(s);
  const programEnd = addDays(wibDate(e), -1);
  if (programEnd < programStart) return { ok: false, problem: "not-after" };
  const days = inclusiveDays(programStart, programEnd);
  if (days > PROGRAM_MAX_DAYS) return { ok: false, problem: "too-long", days };
  return { ok: true, programStart, programEnd, days };
}

// ───────────────────────────── Konsistensi nominal (kontrak LMS §3) ─────────────────────────────

export type AmountProblem =
  | { kind: "item"; index: number; listPrice: number; discount: number; net: number }
  | { kind: "negative"; index: number; net: number }
  | { kind: "sum"; sum: number; gross: number };

/**
 * `AMOUNT_MISMATCH`: tiap item `net_amount` = `list_price` − `discount` dan ≥ 0, dan Σ `net_amount` = `gross_amount` (biaya layanan tidak ditanggung pembeli di LMS).
 * Mengembalikan masalah PERTAMA (urutan item), atau null bila konsisten.
 */
export function amountProblem(sale: Pick<LmsSaleInput, "gross_amount" | "items">): AmountProblem | null {
  let sum = 0;
  for (const [index, it] of sale.items.entries()) {
    if (it.net_amount !== it.list_price - it.discount) return { kind: "item", index, listPrice: it.list_price, discount: it.discount, net: it.net_amount };
    if (it.net_amount < 0) return { kind: "negative", index, net: it.net_amount };
    sum += it.net_amount;
  }
  if (sum !== sale.gross_amount) return { kind: "sum", sum, gross: sale.gross_amount };
  return null;
}

/**
 * Sidik isi penjualan untuk membedakan "kirim ulang isi sama" (200) dari "isi berbeda untuk transaksi yang sama" (409 `LMS_TRANSACTION_CONFLICT`). Hanya bidang yang
 * menentukan pembukuan/pencocokan: order_id, nominal, waktu bayar, metode bayar, ID transaksi Midtrans, dan per item (kode, harga, diskon, nilai bersih, masa akses) beserta email pembeli. Judul kursus dan nama
 * pembeli boleh berubah di antara kirim ulang manual (payload dibangun ulang, kontrak LMS §3) tanpa dianggap konflik.
 */
export function saleFingerprint(sale: LmsSaleInput): string {
  return JSON.stringify([
    sale.lms_transaction_id, sale.order_id, sale.gross_amount, Date.parse(sale.paid_at), sale.buyer.email,
    // [LMS-R3, T15-3] metode bayar (huruf kecil) dan ID transaksi Midtrans: kirim ulang "manual" atau dengan ID lain atas penjualan yang sudah tercatat = 409, bukan 200 diam-diam
    (sale.payment_method ?? "").toLowerCase(), sale.midtrans_transaction_id ?? null,
    sale.items.map((i) => [i.product_code, i.list_price, i.discount, i.net_amount, i.access_start ? Date.parse(i.access_start) : null, i.access_end ? Date.parse(i.access_end) : null]),
  ]);
}
