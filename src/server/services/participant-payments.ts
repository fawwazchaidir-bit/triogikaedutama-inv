import "server-only";
import { createHash } from "node:crypto";
import { z, ZodError } from "zod";
import { Prisma, type ApiClient, type Customer, type Invoice, type Payment, type PrismaClient } from "@prisma/client";
import { prisma, type Tx } from "../db";
import { env } from "../env";
import { AppError } from "../errors";
import { parseInput, zodFieldErrors } from "../validate";
import type { Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate, toJson } from "../json";
import type { MachinePrincipal } from "../integration/machine-route";
import { writeMachineAudit } from "../integration/audit";
import { actorForSystemUser, systemUserForActingTx } from "./integration-system-user";
import { lockInvoice } from "./invoice-lock";
import { findSimilarReceipts, lockReceiptDup } from "./receipt-dup";
import { requireMoneyAccount, shareLockCashAccount } from "./cash-accounts";
import { assertPayableAfterCredit, creditedAmountOf, insertPaymentRowTx } from "./payments";
import { getBooksLock } from "./books-lock";
import { getAccrualStartDate } from "./accrual-settings";
import { loadSettingsRow } from "./settings";
import { isClearingAccount, notClearingMessage } from "./integration-clearing-accounts";
import { createDraftTx, issueInvoiceTx } from "./invoices";
import { peekNextInvoiceNumber } from "./numbering";
import { closeOpenExceptionsTx, recordIntegrationException } from "./integration-events";
import { createSettlementMatchTx } from "./integration-settlement";
import { isPkpForIntegration } from "./pkp-status";
import { derivePaymentStatus } from "@/lib/finance/calculate";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateCompact, todayIso } from "@/lib/format";
import { invoiceInputSchema } from "@/lib/validation/invoice";
import { programPeriodErrors } from "@/lib/accounting/accrual/program-period";
import { PROGRAM_MAX_DAYS } from "@/lib/accounting/accrual/recognition";
import { isoDate, normalizeName, rupiah, uuid } from "@/lib/validation/common";
import { webProductCode } from "@/lib/integration/web-product";

/**
 * ═══════════ PEMBAYARAN PESERTA DARI WEB UTAMA → INVOICE OTOMATIS ═══════════
 * Satu pembayaran Midtrans yang sudah TERVERIFIKASI di web dilaporkan sebagai fakta; FMS memutuskan pembukuannya, dalam SATU transaksi:
 *   pelanggan (kunci email) → produk (WEB-<id>) → invoice dibuat & diterbitkan (event pertama per pesanan) → pembayaran ke akun penerima kredensial.
 * Pembukuan — FMS tidak menyimpan jurnal kejadian; kedua buku DITURUNKAN dari baris yang sama (invoice, baris, rencana pengakuan, pembayaran):
 *   • buku KAS: pembayaran → Dr akun penerima / Cr 4-1100; invoice terbit tidak menjurnal apa pun (kalimat ini hanya benar untuk buku kas);
 *   • buku AKRUAL (laporan resmi, invoice bertanggal ≥ accrualStartDate): terbit Dr 1-1300 / Cr 2-1300 (porsi hari program ≤ tanggal invoice langsung Cr 4-1100),
 *     pembayaran Dr akun penerima / Cr 1-1300, pendapatan diakui per hari program (Dr 2-1300 / Cr 4-1100). Pembayaran asal-web otomatis masuk keduanya karena
 *     memakai baris `payments` biasa lewat fungsi sisip yang sama dengan pembayaran manual (`insertPaymentRowTx`).
 * Kontrak: docs/INTEGRASI-WEB-UTAMA.md (v1.2). Semua penolakan bisnis berupa AppError ber-`reason` stabil (katalog di spec); kondisi apa pun yang akan menjadi
 * galat Prisma/trigger DIPERIKSA DI MUKA di sini, karena lapisan mesin tidak menerjemahkannya (jadi 500 dan web mengulang tanpa akhir) — dan galat trigger yang
 * tetap kalah balapan diterjemahkan (`translateKnownError`).
 */

export const WEB_SOURCE = "web-utama";
/** Scope yang wajib dimiliki kredensial untuk melaporkan pembayaran peserta (lapisan mesin) dan untuk "Proses ulang" Finance (R7-C7(a)). */
export const PAYMENT_WRITE_SCOPE = "participant-payments:write";
/**
 * [R7-C7(a), audit P7-6] "Proses ulang" menjalankan pemrosesan atas nama kredensial pengirim, jadi kredensial itu harus MASIH berhak melaporkan pembayaran: scope
 * `participant-payments:write` diperiksa ulang saat Proses ulang (bukan hanya saat event pertama). Dilempar sebelum ada yang diubah (pemanggil: `reprocessIntegrationException`,
 * tanpa menaikkan percobaan) dan di dalam transaksi pemrosesan sebagai pagar balapan.
 */
export const scopeMissingError = (clientName: string): AppError =>
  new AppError(
    "CONFLICT",
    `Kredensial integrasi "${clientName}" sudah tidak memiliki izin (scope) ${PAYMENT_WRITE_SCOPE}, sehingga pembayaran ini tidak dapat diproses ulang atas namanya. Administrator dapat mengembalikan izin itu di Pengaturan → Integrasi lalu Proses ulang; bila sudah ditangani di luar jalur otomatis, klik Tandai selesai beserta alasannya.`,
    undefined, { reason: "CLIENT_SCOPE_MISSING" },
  );
const PRODUCT_CATEGORY = "Web Utama";
const PRODUCT_UNIT = "Peserta";
/** Toleransi selisih jam server pengirim: paidAt boleh paling jauh sekian di depan jam FMS. */
const FUTURE_TOLERANCE_MS = 5 * 60_000;
/** Batas karakter bawaan kolom/aturan master (nama pelanggan 160, nama produk 160, referensi 120, deskripsi baris 3000, catatan internal 1000). */
const MAX_NAME = 160;
const MAX_REFERENCE = 120;
const MAX_DESCRIPTION = 3000;
const MAX_INTERNAL_NOTE = 1000;
const PHONE_PATTERN = /^[0-9+()\-\s./]{5,30}$/;

// ───────────────────────────── Skema permintaan (kontrak §5.1) ─────────────────────────────

const NUL = /\u0000/; // Postgres menolak NUL pada teks/JSONB → akan menjadi 500; tolak di muka sebagai galat bentuk
/**
 * Surrogate TUNGGAL (separuh pasangan emoji yang terpotong, mis. JSON "\ud83d"): lolos JSON.parse tetapi bukan teks UTF-8 yang sah — driver Prisma menolaknya
 * saat menulis (galat tak terduga → 500 yang diulang web tanpa akhir). Pasangan surrogate yang utuh (emoji) tidak terpengaruh.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LONE_SURROGATE_ALL = new RegExp(LONE_SURROGATE.source, "g");
const validChars = (v: string) => !NUL.test(v) && !LONE_SURROGATE.test(v);
const text = (min: number, max: number, label: string) =>
  z.string({ error: `${label} wajib diisi` }).trim().min(min, `${label} wajib diisi${min > 1 ? ` (minimal ${min} karakter)` : ""}`).max(max, `${label} maksimal ${max} karakter`)
    .refine(validChars, { message: `${label} memuat karakter tidak valid` });
/**
 * Teks opsional bebas bentuk: kosong/spasi/null → null. Tidak pernah menggagalkan pesanan berbayar karena isinya aneh (hanya batas panjang & NUL);
 * surrogate tunggal diganti U+FFFD (bukan ditolak) agar isi opsional yang rusak tidak menahan pesanan yang sudah dibayar.
 */
const looseText = (max: number, label: string) =>
  z.string({ error: `${label} harus berupa teks` }).max(max, `${label} maksimal ${max} karakter`).refine((v) => !NUL.test(v), { message: `${label} memuat karakter tidak valid` })
    .nullish().transform((v) => v?.replace(LONE_SURROGATE_ALL, "\uFFFD").trim() || null);

/** Satu baris: spasi/baris baru/tab berurutan di dalam teks dilipat menjadi satu spasi (nama & judul tampil di satu baris deskripsi dan nama berkas). */
const oneLine = (v: string) => v.replace(/\s+/g, " ").trim();

const scheduleDate = isoDate.refine(isValidIsoDate, "Tanggal tidak valid");
const rupiahInt = (label: string) => rupiah(label);

const participantSchema = z.object({
  name: text(2, 150, "Nama peserta").transform(oneLine),
  email: z.string({ error: "Email peserta wajib diisi" }).trim().toLowerCase().max(200, "Email maksimal 200 karakter").email("Format email tidak valid"),
  /** Dibuang diam-diam bila bentuknya tidak lolos aturan telepon FMS (jangan menggagalkan pesanan berbayar). */
  phone: looseText(200, "Telepon"),
  institution: looseText(300, "Instansi"),
});

const programSchema = z.object({
  id: z.number({ error: "ID program harus berupa angka" }).int("ID program harus bilangan bulat").positive("ID program harus positif").max(Number.MAX_SAFE_INTEGER),
  title: text(1, 1000, "Judul program").transform(oneLine),
  scheduleId: z.number().int().positive().nullish(),
  scheduleStart: scheduleDate.nullish(),
  scheduleEnd: scheduleDate.nullish(),
});

const pricingSchema = z.object({
  programPrice: rupiahInt("Harga program"),
  discountAmount: rupiahInt("Diskon"),
  promoCode: looseText(100, "Kode promo"),
  totalBill: rupiahInt("Total tagihan").min(1, "Total tagihan harus lebih dari 0"),
});

const paymentSchema = z.object({
  externalId: z.string({ error: "ID pembayaran wajib diisi" }).trim().min(1, "ID pembayaran wajib diisi").max(200, "ID pembayaran maksimal 200 karakter")
    .regex(/^\S+$/, "ID pembayaran tidak boleh memuat spasi").refine(validChars, { message: "ID pembayaran memuat karakter tidak valid" }),
  kind: z.enum(["dp", "penuh", "pelunasan"], { error: "Jenis pembayaran harus dp, penuh, atau pelunasan" }),
  /** Nominal PROGRAM yang diterima, tanpa biaya layanan. */
  amount: rupiahInt("Nominal pembayaran").min(1, "Nominal pembayaran harus lebih dari 0"),
  serviceFee: rupiahInt("Biaya layanan"),
  grossAmount: rupiahInt("Jumlah dicharge"),
  /** `payment_type` Midtrans; jenis yang belum dikenal tetap diterima (pesanan berbayar tidak boleh gagal karena label). */
  method: z.string({ error: "Metode pembayaran wajib diisi" }).trim().regex(/^[A-Za-z0-9_.-]{1,40}$/, "Metode pembayaran tidak valid (huruf/angka/_.- maks 40 karakter)"),
  paidAt: z.iso.datetime({ offset: true, error: "paidAt harus berformat ISO-8601 dengan offset, mis. 2027-01-10T14:03:22+07:00" }),
  source: z.enum(["midtrans"], { error: "Sumber pembayaran harus midtrans" }),
  midtrans: z.object({
    orderId: text(1, 100, "ID order Midtrans"),
    transactionId: text(1, 100, "ID transaksi Midtrans"),
    transactionStatus: z.enum(["settlement", "capture"], { error: "Status transaksi harus settlement atau capture" }),
    /**
     * [v1.2, #113] `fraud_status` Midtrans, diteruskan apa adanya. Opsional di bentuk (web v1.1 tanpa field ini tetap lolos skema), tetapi WAJIB `accept` untuk
     * `transactionStatus = capture` — pemeriksaannya penolakan BISNIS (`FRAUD_NOT_ACCEPTED`, masuk kotak Pengecualian), bukan galat bentuk. Untuk `settlement` nilainya
     * hanya disimpan sebagai informasi. Nilai di luar tiga status resmi Midtrans = galat bentuk (bug klien). `null` dianggap tidak dikirim.
     */
    fraudStatus: z.enum(["accept", "challenge", "deny"], { error: "fraudStatus harus accept, challenge, atau deny" }).nullish(),
  }),
}).refine((p) => p.grossAmount === p.amount + p.serviceFee, { message: "grossAmount harus sama dengan amount + serviceFee", path: ["grossAmount"] });

export const participantPaymentSchema = z.object({
  registration: z.object({
    orderId: z.string({ error: "ID pesanan wajib diisi" }).trim().toLowerCase().pipe(uuid),
    registeredAt: z.iso.datetime({ offset: true }).nullish(),
    participant: participantSchema,
    program: programSchema,
    pricing: pricingSchema,
  }),
  payment: paymentSchema,
});

export type ParticipantPaymentInput = z.infer<typeof participantPaymentSchema>;

// ───────────────────────────── Bentuk respons (kontrak §5.1–5.3, keputusan D11) ─────────────────────────────

export type ContractPaymentStatus = "UNPAID" | "PARTIAL" | "PAID";
export type ContractDocumentType = "INVOICE" | "KWITANSI";

export interface ParticipantInvoiceDto {
  id: string;
  number: string | null;
  status: Invoice["status"];
  /** KWITANSI bila lunas (aturan dokumen), selain itu INVOICE. */
  documentType: ContractDocumentType;
  paymentStatus: ContractPaymentStatus;
  /** Tanggal invoice (YYYY-MM-DD). */
  issuedAt: string;
  dueDate: string;
  total: number;
  paid: number;
  /** total − dibayar bersih (ledger pembayaran). TIDAK memperhitungkan nota kredit; untuk itu pakai `payable` dan `settledByCreditNote`. */
  balance: number;
  /** [v1.1] Σ nota kredit terbit atas invoice ini (0 bila tidak ada). */
  credited: number;
  /** [v1.1] Yang masih dapat dibayar = max(balance − credited, 0); 0 bila invoice tidak berstatus ISSUED. */
  payable: number;
  /** [v1.1] Invoice terbit, ada nota kredit, dan sisa tagihan habis olehnya ("selesai (nota kredit)"). */
  settledByCreditNote: boolean;
}

export interface ParticipantPaymentData {
  invoice: ParticipantInvoiceDto;
  payment: { id: string; externalId: string; amount: number; paidAt: string };
  customer: { id: string; name: string; email: string | null };
  created: { invoice: boolean; payment: boolean; customer: boolean; product: boolean };
}

export interface ParticipantPaymentResult { status: 200 | 201; data: ParticipantPaymentData }

const STATUS_MAP = { UNPAID: "UNPAID", PARTIALLY_PAID: "PARTIAL", PAID: "PAID" } as const;
const contractStatus = (s: Invoice["paymentStatus"]): ContractPaymentStatus => STATUS_MAP[s];

/** `credited` = Σ nota kredit terbit invoice ini (satu agregat per permintaan, dari `creditedAmountOf`). Bidang lama tidak berubah (aditif). */
function toContractInvoice(inv: Invoice, credited: number): ParticipantInvoiceDto {
  const paid = inv.status === "ISSUED" && inv.paymentStatus === "PAID";
  const balance = inv.status === "CANCELLED" ? 0 : Number(inv.balanceAmount);
  const issued = inv.status === "ISSUED";
  return {
    id: inv.id, number: inv.number, status: inv.status, documentType: paid ? "KWITANSI" : "INVOICE", paymentStatus: contractStatus(inv.paymentStatus),
    issuedAt: dateToIso(inv.invoiceDate), dueDate: dateToIso(inv.dueDate),
    total: Number(inv.totalAmount), paid: Number(inv.paidAmount), balance,
    credited, payable: issued ? Math.max(balance - credited, 0) : 0, settledByCreditNote: issued && credited > 0 && balance - credited <= 0,
  };
}

// ───────────────────────────── Galat bisnis (katalog spec §2) ─────────────────────────────

const conflict = (reason: string, message: string, extra: Record<string, unknown> = {}) => new AppError("CONFLICT", message, undefined, { reason, ...extra });
const invalid = (reason: string, message: string, fieldErrors?: Record<string, string>, extra: Record<string, unknown> = {}) =>
  new AppError("VALIDATION", message, fieldErrors, { reason, ...extra });
const rp = (n: number) => formatRupiah(n, "PLAIN");
export const numberCollision = (number?: string) =>
  conflict(
    "INVOICE_NUMBER_COLLISION",
    `Nomor invoice berikutnya${number ? ` (${number})` : ""} sudah dipakai invoice lain, sehingga invoice pesanan ini tidak dapat diterbitkan. Administrator perlu menaikkan nomor berikutnya atau mengubah format penomoran di Pengaturan → Penomoran, lalu Finance klik Proses ulang.`,
  );

/**
 * Pesan trigger/guard DB (string PERSIS dari migrasi) yang bisa kalah balapan dengan pra-cek. Urutan penting: yang lebih khusus lebih dulu.
 *   • "Buku sudah ditutup sampai X"            — buku KAS (20261026104000_books_lock, 20261123000000_freeze_guards)
 *   • "Buku akrual sudah ditutup sampai X: …"  — penutupan buku akrual (20261214000000_accrual_period_close, accrual_freeze_guard)
 *   • "Saldo awal akrual sudah dikunci …"      — saldo awal akrual terkunci (20261213000000_accrual_opening, accrual_opening_frozen)
 *   • "Nota kredit: pembayaran melebihi sisa tagihan setelah nota kredit" — trigger payments_credit_notes (20261209000000_credit_note_fixes)
 *   • "Periode pelaksanaan program wajib diisi untuk invoice bertanggal mulai …" — trigger invoices_recognition_plans (20261207000000_revenue_recognition_plans)
 *   • R7-B2 — pagar rencana pengakuan pendapatan (satu keluarga dengan butir di atas; hanya yang dapat tersentuh jalur POST, yakni rencana seq 1 pada penerbitan):
 *       "Rencana pengakuan pendapatan (seq 1) tidak dibuat/tidak sama dengan periode baris …"  — invoices_recognition_plans, saat COMMIT (20261207000000)
 *       "Rencana pengakuan pendapatan hanya untuk invoice terbit (status …)"                   — revenue_recognition_plans_check (20261207000000, 20261217000000)
 *       "Rencana pengakuan pertama harus berlaku sejak tanggal invoice (…)"                     — C-04, revenue_recognition_plans_check (20261217000000_p2_db_guards)
 *       "Urutan rencana pengakuan harus …, bukan …"                                              — revenue_recognition_plans_check (20261207000000, 20261217000000)
 *     Keempatnya → 422 PROGRAM_PERIOD_REQUIRED (alasan katalog terdekat: periode program tersimpan tidak konsisten dengan rencana pengakuannya). Pesan seq > 1
 *     ("Perubahan jadwal tidak boleh berlaku sebelum …", "Buku akrual belum diaktifkan: jadwal program …") TIDAK diterjemahkan: jalur POST tidak pernah
 *     membuat rencana selain seq 1. Pagar tabel yang tidak ditulis jalur POST (bagan akun B-16, tagihan pemasok K-14, nota kredit C-03/C-04) juga tidak
 *     diterjemahkan — tes `participant-payments-trigger-translation` menegaskan jalur POST tidak menulis tabel itu.
 * Tidak ada `ACCRUAL_PERIOD_CLOSED`: kunci akrual selalu bagian dari kunci kas, jadi `BOOKS_CLOSED` sudah mencakup keduanya.
 */
const BOOKS_CLOSED_ISO = /Buku sudah ditutup sampai (\d{4}-\d{2}-\d{2})/;
const ACCRUAL_CLOSED = /Buku akrual sudah ditutup sampai (\d{4}-\d{2}-\d{2})/;
const OPENING_LOCKED = /Saldo awal akrual sudah dikunci/;
const CREDIT_OVER = /Nota kredit: pembayaran melebihi sisa tagihan setelah nota kredit/;
const PERIOD_REQUIRED = /Periode pelaksanaan program wajib diisi untuk invoice bertanggal mulai/;
/** R7-B2: pagar rencana pengakuan pendapatan (teks persis dari migrasi; lihat komentar di atas). Tanpa jangkar awal: pesan Prisma membungkus teks trigger. */
const PLAN_ROWS_MISMATCH = /Rencana pengakuan pendapatan \(seq 1\) tidak dibuat\/tidak sama dengan periode baris [\d, ]+ saat invoice diterbitkan/;
const PLAN_NOT_ISSUED = /Rencana pengakuan pendapatan hanya untuk invoice terbit \(status [^)\n]*\)/;
const PLAN_FIRST_DATE = /Rencana pengakuan pertama harus berlaku sejak tanggal invoice \([^)\n]*\)/;
const PLAN_SEQUENCE = /Urutan rencana pengakuan harus \d+, bukan \d+/;

const periodRequiredError = (message: string) =>
  invalid("PROGRAM_PERIOD_REQUIRED", message, { "registration.program.scheduleStart": "Jadwal pelaksanaan program wajib dan harus lengkap" });

/**
 * Trigger/guard DB yang kalah balapan dengan pra-cek → galat bisnis yang tepat (bukan 500 yang diulang tanpa akhir oleh web). Menerima `AppError` (guard di
 * lapisan layanan, tanpa reason) maupun galat Prisma mentah yang membawa teks trigger. `null` = bukan galat yang dikenal (dilempar apa adanya).
 */
export function translateKnownError(e: unknown): AppError | null {
  if (e instanceof AppError) {
    if (e.extra?.reason) return null; // sudah ber-reason: tidak disentuh
    // Guard lapisan layanan (assertBooksOpen / assertAccrualPeriodOpen): pesan manusia dengan tanggal panjang, tanpa reason.
    if (e.code === "VALIDATION" && /^Buku (akrual )?sudah ditutup sampai/.test(e.message)) return conflict("BOOKS_CLOSED", e.message);
    return translateTriggerMessage(e.message);
  }
  return translateTriggerMessage(e instanceof Error ? e.message : "");
}

function translateTriggerMessage(msg: string): AppError | null {
  const books = BOOKS_CLOSED_ISO.exec(msg);
  if (books) return conflict("BOOKS_CLOSED", `Buku sudah ditutup sampai ${books[1]}: pembayaran peserta pada tanggal itu tidak dapat dicatat. Buka kembali periodenya di halaman Tutup Buku.`);
  const accrual = ACCRUAL_CLOSED.exec(msg);
  if (accrual) {
    return conflict("BOOKS_CLOSED", `Buku akrual sudah ditutup sampai ${accrual[1]}: invoice dan pembayaran peserta pada tanggal itu tidak dapat dicatat. Buka kembali periodenya di halaman Tutup Buku (buku akrual dibekukan bersama buku kas).`);
  }
  if (OPENING_LOCKED.test(msg)) {
    return conflict("BOOKS_CLOSED", "Saldo awal akrual sudah dikunci: invoice bertanggal sebelum tanggal mulai buku akrual yang programnya menyentuh periode akrual tidak dapat ditambahkan. Buka kunci saldo awal akrual (Tutup Buku) atau tangani manual.");
  }
  if (CREDIT_OVER.test(msg)) {
    return conflict("SETTLED_BY_CREDIT_NOTE", "Pembayaran ini melebihi sisa tagihan setelah nota kredit (nota kredit terbit lebih dulu atau bersamaan). Bila nota kredit keliru, Finance Manager membatalkannya lalu Proses ulang; bila benar, kembalikan uang peserta (refund) lalu Tandai selesai beserta alasannya.");
  }
  if (PERIOD_REQUIRED.test(msg)) {
    return periodRequiredError("Invoice bertanggal pada era buku akrual wajib berperiode pelaksanaan program, tetapi periode yang tersimpan tidak lengkap (mis. produk berubah di sela pemrosesan). Kirim ulang dengan jadwal lengkap, atau tandai produk \"diakui saat terbit\" lalu Proses ulang.");
  }
  const plan = (PLAN_ROWS_MISMATCH.exec(msg) ?? PLAN_NOT_ISSUED.exec(msg) ?? PLAN_FIRST_DATE.exec(msg) ?? PLAN_SEQUENCE.exec(msg))?.[0];
  if (plan) {
    // Pesan trigger dibawa utuh agar Finance/pengembang melihat sebabnya; jalur ini hanya jaring pengaman (rencana seq 1 dibuat dari baris yang sama dalam transaksi yang sama).
    return periodRequiredError(`Rencana pengakuan pendapatan untuk invoice pesanan ini ditolak aturan basis data (${plan}): periode program yang tersimpan tidak konsisten dengan rencana pengakuannya (mis. produk berubah di sela pemrosesan). Kirim ulang dengan jadwal lengkap, atau tandai produk "diakui saat terbit" lalu Proses ulang; bila berulang, laporkan ke pengembang.`);
  }
  return null;
}

/** Pelanggaran kunci unik (P2002) beserta model & kolom/indeks yang bentrok (Prisma: `meta.modelName`; `meta.target` = daftar kolom atau nama indeks). */
export function uniqueViolationOf(e: unknown): { model: string | null; target: string } | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return null;
  const t = e.meta?.target;
  return { model: typeof e.meta?.modelName === "string" ? e.meta.modelName : null, target: Array.isArray(t) ? t.map(String).join(",") : typeof t === "string" ? t : "" };
}
/** Kunci alami integrasi (externalSource+externalRef pada invoice/pembayaran/pelanggan) atau kode produk WEB-<id>: kalah balapan → baca ulang, bukan galat. */
const isNaturalKeyRace = (u: { model: string | null; target: string }): boolean =>
  (/externalSource/.test(u.target) && /externalRef/.test(u.target)) || (u.model === "Product" && /\bcode\b|products_code_key/.test(u.target));
/** Nomor invoice yang dialokasikan sudah dipakai invoice lain (UNIQUE invoices.number) — masalah penomoran di FMS, bukan balapan. */
const isInvoiceNumberClash = (u: { model: string | null; target: string }): boolean =>
  (u.model === null || u.model === "Invoice") && (/\bnumber\b/.test(u.target) || /invoices_number_key/.test(u.target));

// ───────────────────────────── Pemetaan data ─────────────────────────────

const METHOD_LABELS: Record<string, string> = {
  bank_transfer: "Transfer Bank", echannel: "Transfer Bank", qris: "QRIS", gopay: "GoPay", shopeepay: "ShopeePay", credit_card: "Kartu Kredit",
  cstore: "Gerai Retail", akulaku: "Akulaku", dana: "DANA", kredivo: "Kredivo",
};
/** Label metode di FMS (invoice.paymentMethod & payments.method; 2–40 karakter), mis. "Midtrans – Transfer Bank". Jenis tak dikenal tetap diterima apa adanya. */
export function paymentMethodLabel(method: string): string {
  const key = method.toLowerCase();
  // hasOwn: `method` datang dari klien — "constructor"/"__proto__" tidak boleh terbaca sebagai anggota prototipe objek.
  return `Midtrans – ${Object.hasOwn(METHOD_LABELS, key) ? METHOD_LABELS[key] : method}`.slice(0, 40);
}

/**
 * Potong teks ke paling banyak `n` unit UTF-16 tanpa membelah pasangan surrogate (emoji): separuh pasangan bukan teks UTF-8 yang sah dan ditolak driver Prisma
 * (galat tak terduga → 500 yang diulang web tanpa akhir). Spasi di ujung hasil potongan dibuang.
 */
export const clip = (s: string, n: number): string => {
  if (s.length <= n) return s;
  let end = n;
  const last = s.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // separuh depan pasangan: pasangannya jatuh di luar batas → buang juga
  return s.slice(0, end).trimEnd();
};

/** Telepon dari web dipakai hanya bila lolos aturan telepon FMS; selain itu dibuang diam-diam. */
export const sanitizePhone = (raw: string | null | undefined): string | null => (raw && PHONE_PATTERN.test(raw) ? raw : null);

function scheduleText(start: string | null | undefined, end: string | null | undefined): string | null {
  if (start && end) return start === end ? formatDateCompact(start) : `${formatDateCompact(start)}–${formatDateCompact(end)}`;
  const one = start ?? end;
  return one ? formatDateCompact(one) : null;
}

/** Deskripsi baris invoice: `<judul> — Peserta: <nama> — Jadwal: <mulai>–<selesai>` (bagian jadwal dihilangkan bila tidak ada). */
export function invoiceLineDescription(title: string, name: string, start: string | null | undefined, end: string | null | undefined): string {
  const schedule = scheduleText(start, end);
  return clip(`${title} — Peserta: ${name}${schedule ? ` — Jadwal: ${schedule}` : ""}`, MAX_DESCRIPTION);
}

// ───────────────────────────── Pelanggan & produk (D4, D5) ─────────────────────────────
// [LMS-F2] numberCollision, uniqueViolationOf, assertNonPkp, precheckAccount, dan mapIssueError diekspor (tanpa perubahan perilaku) agar penerima penjualan LMS
// (`lms-sales.ts`) memakai pra-cek mesin yang SAMA (#133: mesin PR #7 di belakang endpoint lms-sales).

const advisoryLock = (tx: Tx, key: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

interface WebCustomerResult { customer: Customer; created: boolean; reactivated: boolean; nameDiffers: { stored: string; received: string } | null }

/**
 * Pelanggan asal web: kunci (web-utama, email huruf kecil). Dipakai kembali bila ada — NAMA TIDAK DITIMPA (selisihnya dicatat di audit); pelanggan arsip
 * diaktifkan kembali otomatis. Dibuat lewat jalur integrasi (bukan `createCustomer`: tanpa izin manusia dan tanpa cek duplikat nama+kota).
 */
async function upsertWebCustomer(tx: Tx, actor: Actor, p: ParticipantPaymentInput["registration"]["participant"]): Promise<WebCustomerResult> {
  const email = p.email;
  await advisoryLock(tx, `web-customer:${email}`);
  const found = await tx.customer.findUnique({ where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: email } } });
  if (found) {
    let customer = found;
    if (!found.isActive) {
      customer = await tx.customer.update({ where: { id: found.id }, data: { isActive: true, archivedAt: null } });
      await writeAudit(tx, actor, {
        action: "customer.unarchive", entityType: "Customer", entityId: found.id,
        summary: `Pelanggan ${found.name} diaktifkan kembali otomatis oleh integrasi web utama`, before: { isActive: false }, after: { isActive: true },
      });
    }
    const name = clip(p.name, MAX_NAME);
    return { customer, created: false, reactivated: !found.isActive, nameDiffers: found.name === name ? null : { stored: found.name, received: name } };
  }
  const name = clip(p.name, MAX_NAME);
  const customer = await tx.customer.create({
    data: {
      name, normalizedName: normalizeName(name), cityKey: "", email, phone: sanitizePhone(p.phone),
      internalNote: p.institution ? clip(`Instansi: ${p.institution}`, MAX_INTERNAL_NOTE) : null,
      externalSource: WEB_SOURCE, externalRef: email, createdById: actor.userId,
    },
  });
  await writeAudit(tx, actor, {
    action: "customer.create", entityType: "Customer", entityId: customer.id, summary: `Pelanggan ${customer.name} dibuat dari pendaftaran web utama`,
    after: { name: customer.name, email, source: WEB_SOURCE },
  });
  return { customer, created: true, reactivated: false, nameDiffers: null };
}

/**
 * Produk `WEB-<program.id>`: dibuat bila belum ada; bila sudah ada hanya NAMA dan HARGA DEFAULT yang mengikuti web (invoice lama tidak berubah — snapshot),
 * dan produk arsip diaktifkan kembali. Bukan `createProduct`/`updateProduct` (butuh izin manusia dan PUT penuh).
 */
async function upsertWebProduct(tx: Tx, actor: Actor, program: ParticipantPaymentInput["registration"]["program"], programPrice: number): Promise<{ productId: string; created: boolean }> {
  const code = webProductCode(program.id);
  await advisoryLock(tx, `web-product:${program.id}`);
  const name = clip(program.title, MAX_NAME);
  const found = await tx.product.findUnique({ where: { code } });
  if (!found) {
    const p = await tx.product.create({
      data: { code, name, descriptionTemplate: "{name}", unit: PRODUCT_UNIT, defaultPrice: BigInt(programPrice), category: PRODUCT_CATEGORY, taxConfigId: null },
    });
    await writeAudit(tx, actor, { action: "product.create", entityType: "Product", entityId: p.id, summary: `Produk ${code} dibuat dari pendaftaran web utama`, after: { code, name, defaultPrice: programPrice } });
    return { productId: p.id, created: true };
  }
  const data: Prisma.ProductUpdateInput = {};
  const before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
  if (found.name !== name) { data.name = name; before.name = found.name; after.name = name; }
  if (found.defaultPrice !== BigInt(programPrice)) { data.defaultPrice = BigInt(programPrice); before.defaultPrice = Number(found.defaultPrice); after.defaultPrice = programPrice; }
  if (!found.isActive) { data.isActive = true; data.archivedAt = null; before.isActive = false; after.isActive = true; }
  if (Object.keys(data).length > 0) {
    await tx.product.update({ where: { id: found.id }, data });
    await writeAudit(tx, actor, { action: "product.update", entityType: "Product", entityId: found.id, summary: `Produk ${code} diperbarui otomatis oleh integrasi web utama: ${Object.keys(after).join(", ")}`, before, after });
  }
  return { productId: found.id, created: false };
}

// ───────────────────────────── Periode program (v1.1: WI-1, WI-3, WI-4) ─────────────────────────────

export type ProgramPeriodSource = "web" | "AT_ISSUE" | "none";
export interface ProgramPeriodDecision {
  programStart: string | null;
  programEnd: string | null;
  /** `web` = jadwal dari web dipetakan ke periode baris; `AT_ISSUE` = tanpa periode karena produk diakui saat terbit; `none` = tanpa periode. */
  source: ProgramPeriodSource;
}

const periodRequired = (invoiceDate: string, accrualStart: string, why: string) =>
  invalid(
    "PROGRAM_PERIOD_REQUIRED",
    `Invoice bertanggal ${invoiceDate} wajib berperiode pelaksanaan program (buku akrual berlaku sejak ${accrualStart}), tetapi jadwal yang dikirim ${why}. Kirim ulang dengan jadwal lengkap (kunci idempotensi baru), atau Administrator/Finance Manager menandai produk ini "diakui saat terbit" lalu klik Proses ulang. FMS tidak memilih tanggal sendiri.`,
    { "registration.program.scheduleStart": "Jadwal pelaksanaan program wajib dan harus lengkap" },
  );

/**
 * TABEL KEPUTUSAN periode program (kontrak §6; fungsi MURNI, tanpa DB). `invoiceDate` = tanggal `paidAt` WIB event pertama (dijepit ke hari ini),
 * `S` = `accrualStartDate`. "Dapat dipakai" = kedua tanggal ada, selesai ≥ mulai, ≤ 366 hari inklusif (validasi yang SAMA dengan form invoice manual).
 *   1. S kosong                                     → tanpa periode (perilaku v1.0).
 *   2. tanggal invoice < S                          → petakan HANYA bila dapat dipakai dan selesai ≥ S (menyentuh era akrual → ikut inventarisasi saldo awal);
 *                                                     selain itu tanpa periode. TIDAK PERNAH menolak karena periode.
 *   3. tanggal invoice ≥ S, jadwal dapat dipakai    → petakan (menang atas bendera AT_ISSUE; scheduleStart boleh sebelum tanggal invoice = catch-up).
 *      tidak dapat dipakai, produk AT_ISSUE         → tanpa periode (diakui penuh saat terbit).
 *      selesai < mulai                              → 422 PROGRAM_PERIOD_INVALID.
 *      kosong / satu sisi / > 366 hari              → 422 PROGRAM_PERIOD_REQUIRED.
 * FMS tidak pernah memilih tanggal sendiri (WI-1). Rentang > 366 hari dianggap TIDAK ADA jadwal, tidak dipotong (WI-3); satu sisi = tidak lengkap (WI-4).
 */
export function decideProgramPeriod(a: {
  invoiceDate: string; accrualStartDate: string | null; scheduleStart: string | null | undefined; scheduleEnd: string | null | undefined; atIssueProduct: boolean;
}): ProgramPeriodDecision {
  const start = a.scheduleStart ?? null, end = a.scheduleEnd ?? null;
  const S = a.accrualStartDate;
  const web: ProgramPeriodDecision = { programStart: start, programEnd: end, source: "web" };
  // Tanpa periode: baris diakui saat terbit bila produknya bertanda AT_ISSUE (lineRecognition), selain itu tidak ada rencana pengakuan (era kas).
  const none: ProgramPeriodDecision = { programStart: null, programEnd: null, source: a.atIssueProduct ? "AT_ISSUE" : "none" };
  if (S === null) return none;
  const both = start !== null && end !== null;
  const usable = both && Object.keys(programPeriodErrors({ programStart: start, programEnd: end })).length === 0;
  if (a.invoiceDate < S) return usable && end >= S ? web : none;
  if (usable) return web;
  if (a.atIssueProduct) return { programStart: null, programEnd: null, source: "AT_ISSUE" };
  if (both && end < start) {
    throw invalid(
      "PROGRAM_PERIOD_INVALID",
      `Jadwal program terbalik: tanggal selesai ${end} sebelum tanggal mulai ${start}, padahal invoice bertanggal ${a.invoiceDate} wajib berperiode pelaksanaan program. Perbaiki jadwal di web utama lalu kirim ulang dengan kunci idempotensi baru.`,
      { "registration.program.scheduleEnd": "Tanggal selesai sebelum tanggal mulai" },
    );
  }
  throw periodRequired(a.invoiceDate, S, !start && !end ? "kosong" : !both ? "tidak lengkap (hanya salah satu tanggal terisi)" : `terlalu panjang (lebih dari ${PROGRAM_MAX_DAYS} hari; jadwal belajar mandiri dianggap tanpa jadwal)`);
}

/** Memuat `accrualStartDate` dan bendera produk `WEB-<id>` (hanya baca — tanpa efek samping) lalu memutuskan periode. Dipanggil SEBELUM nomor invoice dialokasikan. */
async function resolveProgramPeriod(tx: Tx, program: ParticipantPaymentInput["registration"]["program"], invoiceDate: string): Promise<ProgramPeriodDecision> {
  const S = await getAccrualStartDate(tx);
  const flag = await tx.product.findUnique({ where: { code: webProductCode(program.id) }, select: { revenueRecognition: true } });
  return decideProgramPeriod({ invoiceDate, accrualStartDate: S, scheduleStart: program.scheduleStart, scheduleEnd: program.scheduleEnd, atIssueProduct: flag?.revenueRecognition === "AT_ISSUE" });
}

/** Sumber periode pada invoice yang SUDAH ada (event berikutnya tidak mengevaluasi jadwal): dibaca dari baris tersimpan. */
const periodSourceOf = (item: { programStart: Date | null; recognition: string } | undefined): ProgramPeriodSource =>
  item?.programStart ? "web" : item?.recognition === "AT_ISSUE" ? "AT_ISSUE" : "none";

const isPeriodRejection = (e: unknown): e is AppError =>
  e instanceof AppError && (e.extra?.reason === "PROGRAM_PERIOD_REQUIRED" || e.extra?.reason === "PROGRAM_PERIOD_INVALID");

// ───────────────────────────── Dedupe kunci alami (D9 langkah 7) ─────────────────────────────

type PaymentWithOrder = Payment & { invoice: { externalRef: string | null; createdById: string } };

/** externalId sama: isi harus sama (pesanan, nominal, waktu, transaksi) — selain itu ID dipakai ulang untuk pembayaran lain. */
function assertSamePayment(row: PaymentWithOrder, input: ParticipantPaymentInput): void {
  const meta = (row.externalMeta ?? null) as { paidAt?: string } | null;
  const differences: string[] = [];
  if (row.invoice.externalRef !== input.registration.orderId) differences.push("registration.orderId");
  if (Number(row.amount) !== input.payment.amount) differences.push("payment.amount");
  if (!meta?.paidAt || Date.parse(meta.paidAt) !== Date.parse(input.payment.paidAt)) differences.push("payment.paidAt");
  if ((row.reference ?? "") !== clip(input.payment.midtrans.transactionId, MAX_REFERENCE)) differences.push("payment.midtrans.transactionId");
  if (differences.length > 0) {
    throw invalid(
      "EXTERNAL_ID_REUSED", `ID pembayaran ${input.payment.externalId} sudah tercatat untuk pembayaran lain (berbeda pada: ${differences.join(", ")}). ID yang sama tidak boleh dipakai untuk pembayaran berbeda.`,
      { "payment.externalId": "Sudah dipakai untuk pembayaran lain" }, { differences },
    );
  }
}

// ───────────────────────────── Pesanan terikat kredensial (R7-C5, audit P7-3) ─────────────────────────────

/**
 * Pesanan web TERIKAT ke kredensial yang membuatnya. Tidak ada kolom/tabel baru: pengikatnya adalah pembuat invoice (`invoices.createdById`) = pengguna sistem
 * kredensial itu (`api_clients.systemUserId`). Andal karena (1) setiap kredensial punya SATU pengguna sistem dan sebaliknya (`systemUserId` unik; dibuat sekali oleh
 * `ensureSystemUserTx`, tidak pernah diganti; rotasi rahasia, ganti nama, dan pencabutan tidak mengubahnya), (2) `createdById` invoice terbit dibekukan trigger `trg_invoices_guard`
 * (invoice web dibuat dan diterbitkan dalam satu transaksi), (3) FK ke `users` bersifat RESTRICT (pengguna sistem tidak dapat terhapus selama invoicenya ada).
 * Konsekuensinya: kredensial BARU (bukan rotasi) tidak mewarisi pesanan kredensial lama.
 *
 * Penolakan seragam supaya keberadaan pesanan tidak bocor ke kredensial lain:
 *   • GET status / PDF pesanan milik kredensial lain → `404 INVOICE_NOT_FOUND`, PERSIS sama dengan pesanan yang memang belum ada;
 *   • POST dengan `externalId` yang tercatat pada pesanan kredensial lain → `422 EXTERNAL_ID_REUSED` (sama dengan ID yang dipakai untuk pembayaran lain);
 *   • POST event untuk `orderId` milik kredensial lain → `422 REGISTRATION_MISMATCH` (ID pesanan sudah dipakai pendaftaran lain). Tidak ada alasan baru di katalog.
 * Tidak ada data pesanan yang dikembalikan pada ketiga penolakan itu.
 */
const orderIdTaken = (orderId: string) =>
  invalid(
    "REGISTRATION_MISMATCH",
    `ID pesanan ${orderId} sudah dipakai pendaftaran lain yang tidak dapat diakses kredensial ini, sehingga pembayaran ini tidak dicatat. Satu pesanan hanya dapat dilaporkan oleh kredensial yang pertama kali melaporkannya (mis. kredensial lama yang sudah diganti): tangani manual di FMS bila uangnya sudah diterima.`,
    { "registration.orderId": "Sudah dipakai pendaftaran lain" }, { differences: ["registration.orderId"] },
  );
const externalIdTaken = (externalId: string) =>
  invalid(
    "EXTERNAL_ID_REUSED", `ID pembayaran ${externalId} sudah tercatat untuk pembayaran lain (berbeda pada: payment.externalId). ID yang sama tidak boleh dipakai untuk pembayaran berbeda.`,
    { "payment.externalId": "Sudah dipakai untuk pembayaran lain" }, { differences: ["payment.externalId"] },
  );

// ───────────────────────────── Isi pendaftaran sama dengan yang tersimpan (R7-C7(c)) ─────────────────────────────

/**
 * Jadwal program SEPERTI DIKIRIM web pada pembayaran pertama sebuah pesanan (bukan periode hasil pemetaan): disimpan di `payments.externalMeta.schedule` (JSON yang
 * sudah ada; tanpa kolom baru). Event berikutnya untuk pesanan yang sama, dan kiriman ulang `externalId` yang sama, harus membawa jadwal yang sama; yang berbeda
 * ditolak `REGISTRATION_MISMATCH` — dulu jadwal itu DIABAIKAN diam-diam sehingga web mengira jadwal barunya sudah dipakai padahal invoice tetap berjadwal lama (audit P7-6).
 */
export interface ScheduleSnapshot { scheduleId: number | null; start: string | null; end: string | null }

export const scheduleOf = (p: { scheduleId?: number | null; scheduleStart?: string | null; scheduleEnd?: string | null }): ScheduleSnapshot =>
  ({ scheduleId: p.scheduleId ?? null, start: p.scheduleStart ?? null, end: p.scheduleEnd ?? null });

/**
 * Jadwal tersimpan pesanan ini: dari pembayaran web mana pun yang memuatnya. Aman memakai "mana pun" karena setiap event yang diterima sejak R7-C7(c) sudah diperiksa
 * sama dengan yang tersimpan, sehingga semua cuplikan pada satu invoice identik. `null` = belum ada cuplikan (pembayaran dicatat sebelum R7-C7(c), atau hanya pembayaran
 * manual Finance) → jadwal tidak dibandingkan (tidak ada pembanding yang jujur).
 */
async function storedSchedule(db: Pick<PrismaClient, "payment">, invoiceId: string): Promise<ScheduleSnapshot | null> {
  const rows = await db.payment.findMany({ where: { invoiceId, externalSource: WEB_SOURCE }, select: { externalMeta: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  for (const r of rows) {
    const sch = (r.externalMeta as { schedule?: Partial<ScheduleSnapshot> } | null)?.schedule;
    if (sch && typeof sch === "object") return { scheduleId: sch.scheduleId ?? null, start: sch.start ?? null, end: sch.end ?? null };
  }
  return null;
}

export type InvoiceForRegistration = Invoice & { customer: Customer; items: { productCode: string | null; unitPrice: bigint; discountAmount: bigint }[] };

/**
 * Kiriman ulang `externalId` yang SUDAH tercatat dengan isi pembayaran identik (`assertSamePayment`): isi pendaftarannya juga harus sama dengan invoice pesanannya
 * (harga, diskon, program, email, jadwal). Identik penuh → duplikat sah (200, perilaku v1.1); selain itu `REGISTRATION_MISMATCH`, bukan diam-diam dijawab 200.
 */
async function assertDuplicateRegistration(db: Pick<PrismaClient, "invoice" | "payment">, invoiceId: string, input: ParticipantPaymentInput): Promise<void> {
  const inv = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { customer: true, items: { orderBy: { lineNo: "asc" } } } });
  assertRegistrationMatches(inv, input, await storedSchedule(db, invoiceId));
}

// ───────────────────────────── Status kartu & fraud (#113) ─────────────────────────────

/**
 * FMS tidak memercayai website begitu saja (#113): status kartu `capture` baru berarti uang diterima bila Midtrans juga menyatakan `fraud_status = accept`
 * (`challenge` = menunggu tinjauan fraud, `deny` = ditolak). `capture` tanpa `fraudStatus`, atau dengan nilai selain `accept`, ditolak `422 FRAUD_NOT_ACCEPTED`
 * dan masuk kotak Pengecualian. `settlement` tidak diperiksa (status akhir Midtrans; `fraudStatus` bila ada hanya disimpan). Pemeriksaan ini pada isi kiriman itu
 * sendiri, jadi sengaja di depan dedupe: kiriman `capture`+`accept` yang sama dikirim ulang tetap `200` (isinya lolos), sedangkan kiriman yang isinya tidak lolos tidak
 * pernah dianggap pembayaran. Perbaikannya di web/Midtrans (kirim ulang dengan status terbaru), bukan di FMS.
 */
export function assertFraudAccepted(m: { transactionStatus: "settlement" | "capture"; fraudStatus?: "accept" | "challenge" | "deny" | null }): void {
  if (m.transactionStatus !== "capture" || m.fraudStatus === "accept") return;
  throw invalid(
    "FRAUD_NOT_ACCEPTED",
    m.fraudStatus
      ? `Status transaksi capture dengan fraudStatus ${m.fraudStatus}: pembayaran kartu baru dianggap diterima bila fraudStatus = accept (atau statusnya settlement). Pembayaran ini tidak dicatat.`
      : "Status transaksi capture dikirim tanpa fraudStatus: pembayaran kartu baru dianggap diterima bila fraudStatus = accept (atau statusnya settlement). Pembayaran ini tidak dicatat.",
    { "payment.midtrans.fraudStatus": "Harus accept untuk status capture" },
  );
}

// ───────────────────────────── Pengaman profil pajak (#110) ─────────────────────────────

/**
 * Invoice dari web diterbitkan TANPA PPN (baris tanpa pajak, produk `WEB-<id>` tanpa konfigurasi pajak) karena lembaga non-PKP (keputusan CEO #110). Bila
 * lembaga berstatus PKP pada tanggal invoice — [#137] menurut saklar PKP (`pkpStatusAt`; dulu `company_settings.isPkp`) — invoice tanpa PPN akan salah pajak dan jurnal PPN buku akrual hilang — maka pesanan
 * BARU tidak diterbitkan: `422 TAX_PROFILE_MISMATCH`, masuk kotak Pengecualian, dapat diproses ulang setelah profil pajak dikoreksi (`fixableInFms`).
 * Pra-cek MURNI: hanya membaca `company_settings`; dipanggil pada event pertama per pesanan (invoice belum ada) SEBELUM pelanggan/produk dibuat dan sebelum
 * nomor invoice dicek/dialokasikan, jadi penolakan ini tidak meninggalkan apa pun (tidak ada invoice, pelanggan, produk `WEB-<id>`, nomor terpakai, pembayaran).
 * Event berikutnya untuk pesanan yang invoicenya SUDAH terbit tidak diperiksa (tidak ada invoice baru; uang yang diterima tetap harus dicatat), dan jalur
 * invoice manual tidak disentuh.
 */
export async function assertNonPkp(tx: Tx, invoiceDate: string): Promise<void> {
  // [LMS-F7, #129(c)] Selain profil pajak, saklar status PKP manual (tanggal berlaku ≤ tanggal invoice) juga menahan pesanan: gagal-aman, salah satu cukup.
  // [PKP-2, #137] Saklar saja (garis dasar tersirat = profil pajak lama selama riwayat saklar masih kosong).
  const { pkp, source } = await isPkpForIntegration(tx, invoiceDate);
  if (!pkp) return;
  if (source === "switch") throw pkpSwitchMismatch(invoiceDate);
  throw invalid(
    "TAX_PROFILE_MISMATCH",
    "Pengaturan perusahaan menandai lembaga sebagai PKP (Pengusaha Kena Pajak), padahal invoice dari web diterbitkan tanpa PPN (keputusan #110: lembaga non-PKP). Pesanan ini tidak diterbitkan agar tidak ada invoice tanpa PPN pada perusahaan PKP; tidak ada yang dibuat di FMS. Saklar status PKP belum punya garis dasar, sehingga status diambil dari profil pajak lama (#137). Administrator memeriksa saklar status PKP di Pajak → Penjualan & PKP (bukan lagi Pajak → Ubah profil pajak, #149): bila lembaga memang bukan PKP, catat “Bukan PKP” lewat saklar lalu Finance klik Proses ulang; bila sudah PKP, integrasi belum mendukung PPN dan perlu keputusan baru.",
  );
}

/** [LMS-F7, #129(c)] Penolakan karena saklar status PKP (bukan profil pajak) aktif pada tanggal invoice. Alasan yang sama (`TAX_PROFILE_MISMATCH`), pesan menyebut saklarnya. */
export const pkpSwitchMismatch = (invoiceDate: string): AppError =>
  invalid(
    "TAX_PROFILE_MISMATCH",
    `Saklar status PKP (Pajak → Penjualan & PKP) menandai lembaga sebagai PKP sejak tanggal berlaku ≤ ${invoiceDate}, padahal invoice integrasi diterbitkan tanpa PPN (keputusan #110, #129). Pesanan ini tidak diterbitkan; tidak ada yang dibuat di FMS. Bila status PKP dicatat keliru, Administrator mencatat koreksinya lalu Finance klik Proses ulang; bila lembaga memang sudah PKP, integrasi belum mendukung PPN — tangani manual lalu Tandai selesai.`,
  );

// ───────────────────────────── Pemrosesan ─────────────────────────────

export interface ProcessContext {
  /** Kredensial yang melaporkan (dari autentikasi mesin, atau dibentuk dari baris ApiClient oleh "Proses ulang"). */
  principal: MachinePrincipal;
  /** Jam acuan (bawaan: sekarang). Hanya untuk pengujian. */
  now?: Date;
  /** Sumber pemrosesan, tercatat di audit. */
  via?: "machine" | "reprocess";
  /** Pengguna manusia yang menjalankan "Proses ulang": mengisi `resolvedById` saat pengecualian OPEN ditutup. */
  resolvedById?: string | null;
  /**
   * Dijalankan DI DALAM transaksi pemrosesan begitu pembayaran tercatat (201) atau terbukti sudah tercatat (200), sebelum commit — agar jejak tambahan
   * pemanggil (mis. audit tindakan manusia pada "Proses ulang") atomik dengan pembayarannya. Galat di sini membatalkan seluruh pemrosesan.
   * Tidak dipanggil pada jalur balapan kunci unik (P2002), yang menjawab di luar transaksi.
   */
  afterSuccess?: (tx: Tx, result: ParticipantPaymentResult) => Promise<void>;
}

const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 } as const;

/**
 * Proses SATU pembayaran peserta (dipakai endpoint mesin dan "Proses ulang" Finance). Seluruhnya satu transaksi: gagal di langkah mana pun → tak ada yang
 * tersimpan (pelanggan, produk, invoice, nomor, pembayaran, audit). Tidak mencatat pengecualian (itu tugas pemanggil — lihat `receiveParticipantPayment`).
 *
 * Urutan pra-cek (spec D9; galat berhenti di yang pertama):
 *   skema (di luar fungsi) → [v1.2] status kartu capture ≠ fraud accept (FRAUD_NOT_ACCEPTED) → harga (PRICE_MISMATCH) → jenis (KIND_NOT_SUPPORTED) → [dedupe ID pembayaran] → akun penerima & go-live (ACCOUNT_NOT_CONFIGURED)
 *   → paidAt ≥ go-live (BEFORE_GO_LIVE) → paidAt tidak di masa depan (PAID_AT_IN_FUTURE) → penomoran terkonfirmasi → buku terbuka → tanggal > saldo awal akun
 *   → kecocokan registrasi (bila invoice sudah ada) → jenis/nominal vs sisa SETELAH nota kredit (SETTLED_BY_CREDIT_NOTE, OVERPAYMENT, KIND_MISMATCH)
 *   → [invoice baru] [v1.2] profil pajak non-PKP (TAX_PROFILE_MISMATCH) → jenis/nominal terhadap totalBill → periode program (PROGRAM_PERIOD_REQUIRED/INVALID; pra-cek murni, SEBELUM nomor invoice dialokasikan/dicek) → nomor bentrok → buat+terbit → bayar.
 * Dedupe diletakkan di depan pra-cek konfigurasi: kiriman ulang untuk pembayaran yang SUDAH tercatat harus tetap 200 walau, mis., buku baru ditutup sesudahnya.
 */
export async function processParticipantPayment(db: PrismaClient, input: ParticipantPaymentInput, ctx: ProcessContext): Promise<ParticipantPaymentResult> {
  const { pricing } = input.registration;
  // Pemeriksaan tanpa DB lebih dulu. [v1.2, #113] Status kartu `capture` hanya sah bila Midtrans menyatakan fraud_status = accept: didahulukan atas pemeriksaan harga/jenis
  // karena pembayaran yang belum pasti diterima tidak boleh dikoreksi/dicatat manual oleh siapa pun sebelum statusnya jelas. Murni (tanpa DB, tanpa efek samping).
  assertFraudAccepted(input.payment.midtrans);
  // Selisih total ≠ harga − diskon adalah penolakan bisnis (masuk kotak pengecualian), bukan galat bentuk.
  if (pricing.totalBill !== pricing.programPrice - pricing.discountAmount) {
    throw invalid(
      "PRICE_MISMATCH", `Total tagihan ${rp(pricing.totalBill)} tidak sama dengan harga program ${rp(pricing.programPrice)} dikurangi diskon ${rp(pricing.discountAmount)}.`,
      { "registration.pricing.totalBill": "Harus sama dengan programPrice − discountAmount" },
    );
  }
  if (input.payment.kind === "pelunasan") {
    throw invalid("KIND_NOT_SUPPORTED", "Pelunasan DP belum didukung integrasi (fase 2). Catat pembayaran ini manual di FMS pada invoice pesanannya.", { "payment.kind": "Belum didukung" });
  }

  try {
    return await db.$transaction((tx) => processInTx(tx, input, ctx), TX_OPTIONS);
  } catch (e) {
    const unique = uniqueViolationOf(e);
    if (unique) {
      if (isNaturalKeyRace(unique)) return resolveUniqueRace(db, input, ctx);
      if (isInvoiceNumberClash(unique)) {
        // Lolos dari pra-cek (nomor berikutnya baru bentrok di sela proses): tetap penolakan bisnis yang tampil di kotak pengecualian — bukan "sedang diproses bersamaan".
        throw numberCollision();
      }
      throw e; // kunci unik lain di luar dugaan: jangan disamarkan sebagai balapan sementara — biarkan menjadi galat tak terduga yang tercatat di log
    }
    const final = translateKnownError(e) ?? e;
    // Produk WEB-<id> ikut batal bersama transaksi yang ditolak; Finance membutuhkannya untuk menandainya "diakui saat terbit" → simpan di luar transaksi.
    if (isPeriodRejection(final)) await keepWebProductAfterRejection(db, input, ctx);
    throw final;
  }
}

/**
 * Penolakan karena periode program (`PROGRAM_PERIOD_*`) me-rollback pembuatan produk `WEB-<id>`. Tanpa produk itu Administrator/Finance Manager tidak dapat
 * menandainya "diakui saat terbit" (WI-1) sebelum Proses ulang → dibuat/diperbarui di transaksi TERPISAH setelah rollback, atas nama pengguna sistem kredensial,
 * dengan audit `product.create`. Tidak menimpa bendera pengakuan yang sudah ada (hanya nama/harga/aktif, seperti jalur normal). Tidak pernah melempar:
 * kegagalan di sini tidak boleh menutupi galat penolakan aslinya.
 */
async function keepWebProductAfterRejection(db: PrismaClient, input: ParticipantPaymentInput, ctx: ProcessContext): Promise<void> {
  try {
    await db.$transaction(async (tx) => {
      const client = await tx.apiClient.findUnique({ where: { id: ctx.principal.clientId } });
      if (!client || !client.isActive) return;
      const systemUser = await systemUserForActingTx(tx, client);
      const actor = actorForSystemUser(systemUser, { ip: ctx.principal.ip, userAgent: ctx.principal.userAgent });
      await upsertWebProduct(tx, actor, input.registration.program, input.registration.pricing.programPrice);
    }, TX_OPTIONS);
  } catch (err) {
    console.error("[integration] gagal menyimpan produk WEB-<id> setelah penolakan periode:", err);
  }
}

/**
 * P2002 pada kunci alami (invoice/pembayaran/pelanggan) di tengah transaksi — balapan yang lolos dari kunci penasihat. Transaksi yang gagal sudah di-rollback;
 * baca ulang kunci alami pembayaran DI LUAR transaksi itu: sudah ada & cocok → 200 (yang menang sudah mencatatnya); ada tetapi berbeda → EXTERNAL_ID_REUSED;
 * tidak ada → CONCURRENT_DUPLICATE (409, sementara).
 */
async function resolveUniqueRace(db: PrismaClient, input: ParticipantPaymentInput, ctx: ProcessContext): Promise<ParticipantPaymentResult> {
  const row = await db.payment.findUnique({
    where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: input.payment.externalId } }, include: { invoice: { select: { externalRef: true, createdById: true } } },
  });
  if (!row) {
    throw conflict("CONCURRENT_DUPLICATE", "Permintaan untuk pesanan/pembayaran ini sedang diproses bersamaan oleh permintaan lain. Kirim ulang beberapa saat lagi; pembayaran yang sama tidak akan tercatat dua kali.");
  }
  // [R7-C5] Tidak perlu pemeriksaan pemilik di sini: `assertSamePayment` hanya meloloskan baris yang `orderId`-nya sama, sedangkan transaksi yang kalah ini sudah lolos
  // `orderIdTaken` untuk orderId itu (kunci penasihat `wp-order:<id>` menyerialkan semua event satu pesanan) — jadi baris yang cocok pasti milik kredensial yang sama.
  // Baris milik pesanan lain berbeda pada `registration.orderId` → EXTERNAL_ID_REUSED tanpa data.
  assertSamePayment(row, input);
  // Pembandingan isi pendaftaran/jadwal (R7-C7(c)) tidak diulang di sini: untuk pesanan yang sama kunci penasihat `wp-order:<id>` menyerialkan semua event, sehingga kiriman yang
  // berbeda isi pendaftarannya sudah ditolak oleh transaksi kita sendiri (`assertRegistrationMatches`) sebelum sempat menyisipkan; baris pemenang untuk pesanan lain gagal di atas.
  const data = await buildResult(db, row.invoiceId, row, { invoice: false, payment: false, customer: false, product: false });
  await writeMachineAudit(db, ctx.principal, auditEntry("integration.participant-payment.duplicate", input, ctx, { invoiceId: row.invoiceId, paymentId: row.id, note: "balapan kunci alami" })).catch(() => undefined);
  return { status: 200, data };
}

async function processInTx(tx: Tx, input: ParticipantPaymentInput, ctx: ProcessContext): Promise<ParticipantPaymentResult> {
  const { registration: reg, payment: pay } = input;
  const orderId = reg.orderId;
  const externalId = pay.externalId;
  const kind = pay.kind as "dp" | "penuh"; // "pelunasan" sudah ditolak di luar
  const now = ctx.now ?? new Date();
  const tz = env().APP_TIMEZONE;
  const paidAt = new Date(pay.paidAt);
  const paidDate = todayIso(tz, paidAt);
  const today = todayIso(tz, now);
  // Selisih jam ≤ 5 menit di sekitar tengah malam bisa menghasilkan tanggal esok; pembukuan tidak pernah bertanggal masa depan → dijepit ke hari ini.
  const date = paidDate > today ? today : paidDate;

  // Serialisasi semua event satu pesanan (DP + pelunasan, pengiriman ganda): yang kedua menunggu lalu melihat hasil yang pertama.
  await advisoryLock(tx, `wp-order:${orderId}`);

  const client = await tx.apiClient.findUnique({ where: { id: ctx.principal.clientId } });
  if (!client || !client.isActive) throw new AppError("CONFLICT", "Kredensial integrasi tidak ditemukan atau sudah dicabut.", undefined, { reason: "CLIENT_INACTIVE" });
  // [R7-C7(a)] Proses ulang memakai prinsipal bentukan (bukan hasil autentikasi mesin): hak tulis kredensial dibaca ULANG di sini, dalam transaksi yang sama.
  if (ctx.via === "reprocess" && !client.scopes.includes(PAYMENT_WRITE_SCOPE)) throw scopeMissingError(client.name);
  const systemUser = await systemUserForActingTx(tx, client);
  const actor = actorForSystemUser(systemUser, { ip: ctx.principal.ip, userAgent: ctx.principal.userAgent });

  // ── Dedupe kunci alami: externalId sudah tercatat ──
  const existing = await tx.payment.findUnique({
    where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: externalId } }, include: { invoice: { select: { externalRef: true, createdById: true } } },
  });
  if (existing) {
    if (existing.invoice.createdById !== systemUser.id) throw externalIdTaken(externalId); // [R7-C5] ID milik pesanan kredensial lain
    assertSamePayment(existing, input);
    await assertDuplicateRegistration(tx, existing.invoiceId, input); // [R7-C7(c)] jadwal/isi pendaftaran berbeda ≠ duplikat identik
    await closeOpenExceptionsTx(tx, { clientId: client.id, externalId, invoiceId: existing.invoiceId, resolvedById: ctx.resolvedById });
    await writeMachineAudit(tx, ctx.principal, auditEntry("integration.participant-payment.duplicate", input, ctx, { invoiceId: existing.invoiceId, paymentId: existing.id }));
    const dup: ParticipantPaymentResult = { status: 200, data: await buildResult(tx, existing.invoiceId, existing, { invoice: false, payment: false, customer: false, product: false }) };
    await ctx.afterSuccess?.(tx, dup);
    return dup;
  }

  // ── Pra-cek konfigurasi & pembukuan ──
  const account = await precheckAccount(tx, client, { paidDate, paidAt, now, date });

  // ── Invoice pesanan ini sudah ada? ──
  const invoiceRef = await tx.invoice.findUnique({ where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: orderId } }, select: { id: true, createdById: true } });
  if (invoiceRef && invoiceRef.createdById !== systemUser.id) throw orderIdTaken(orderId); // [R7-C5] event lanjutan hanya oleh kredensial pembuat pesanan

  let invoiceId: string;
  let invoiceNumber: string | null;
  let created = { invoice: false, payment: true, customer: false, product: false };
  let customerInfo: Pick<WebCustomerResult, "reactivated" | "nameDiffers"> = { reactivated: false, nameDiffers: null };
  let programPeriod: ProgramPeriodSource = "none";

  if (invoiceRef) {
    await lockInvoice(tx, invoiceRef.id);
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceRef.id }, include: { customer: true, items: { orderBy: { lineNo: "asc" } } } });
    assertRegistrationMatches(inv, input, await storedSchedule(tx, inv.id));
    if (inv.status === "CANCELLED") {
      throw conflict("INVOICE_CANCELLED", `Invoice ${inv.number ?? ""} untuk pesanan ini sudah dibatalkan; pembayaran baru tidak dapat dicatat otomatis.`.replace("  ", " "));
    }
    if (inv.status !== "ISSUED") throw conflict("INVOICE_NOT_ISSUED", "Invoice pesanan ini belum diterbitkan; pembayaran tidak dapat dicatat.");
    // Sisa yang menentukan adalah sisa SETELAH nota kredit (sama dengan pencatatan manual Finance): bukan cache balanceAmount.
    const payable = await assertWebPayable(tx, inv, pay.amount);
    assertKindFits(kind, pay.amount, { total: Number(inv.totalAmount), paid: Number(inv.paidAmount), balance: payable, afterCredit: payable < Number(inv.balanceAmount) });
    invoiceId = inv.id;
    invoiceNumber = inv.number;
    programPeriod = periodSourceOf(inv.items[0]);
  } else {
    // [v1.2, #110] Event pertama pesanan ini akan MENERBITKAN invoice tanpa PPN: tolak lebih dulu bila profil pajak perusahaan PKP (pra-cek murni, sebelum ada yang dibuat).
    await assertNonPkp(tx, date);
    // Event pertama pesanan ini: nominal diperiksa terhadap totalBill SEBELUM ada yang dibuat.
    assertKindFits(kind, pay.amount, { total: reg.pricing.totalBill, paid: 0, balance: reg.pricing.totalBill });
    // Periode program (v1.1): pra-cek MURNI (hanya membaca accrualStartDate dan bendera produk), setelah jenis/nominal dan SEBELUM nomor invoice dicek/dialokasikan.
    const period = await resolveProgramPeriod(tx, reg.program, date);
    programPeriod = period.source;
    // Invoice baru butuh nomor baru: nomor berikutnya yang sudah dipakai invoice lain (penghitung mulai lagi dari 1 pada pergantian periode tanpa token tahun/bulan,
    // atau nomor diatur mundur) akan menggagalkan penerbitan — tolak di muka dengan alasan yang jelas, bukan lewat pelanggaran kunci unik di tengah transaksi.
    const settingsRow = await loadSettingsRow(tx);
    const nextNumber = await peekNextInvoiceNumber(tx, settingsRow, date);
    if (nextNumber.taken) throw numberCollision(nextNumber.number);
    const cust = await upsertWebCustomer(tx, actor, reg.participant);
    const prod = await upsertWebProduct(tx, actor, reg.program, reg.pricing.programPrice);
    const methodLabel = paymentMethodLabel(pay.method);
    // [R7-C6, audit P7-5] Termin dari pengaturan kredensial (bawaan: Pengaturan perusahaan), BUKAN 0 hari: invoice DP tidak boleh langsung jatuh tempo dan tampil terlambat.
    const term = resolveWebInvoiceTerm(client, settingsRow);
    const invoiceInput = invoiceInputSchema.parse({
      customerId: cust.customer.id, invoiceDate: date, paymentMethod: methodLabel, paymentTermDays: term.days, dueDateBasis: term.basis,
      reference: clip(orderId, MAX_REFERENCE), remark: null, internalNote: null, bankAccountId: null,
      lines: [{
        productId: prod.productId, description: invoiceLineDescription(reg.program.title, clip(reg.participant.name, MAX_NAME), reg.program.scheduleStart, reg.program.scheduleEnd),
        quantity: 1, unit: PRODUCT_UNIT, unitPrice: reg.pricing.programPrice, discount: reg.pricing.discountAmount, taxConfigId: null,
        programStart: period.programStart, programEnd: period.programEnd,
      }],
      extraDiscount: 0, transport: 0, admin: 0, downPayment: 0,
    });
    let draft;
    try {
      draft = await createDraftTx(tx, actor, invoiceInput, { externalSource: WEB_SOURCE, externalRef: orderId, auditAfter: { orderId, externalId, via: ctx.via ?? "machine", programPeriod: period.source } });
    } catch (e) {
      throw mapDraftError(e);
    }
    if (draft.totalAmount !== reg.pricing.totalBill) {
      throw invalid("PRICE_MISMATCH", `Total hasil hitung FMS ${rp(draft.totalAmount)} berbeda dari totalBill ${rp(reg.pricing.totalBill)}.`, { "registration.pricing.totalBill": "Tidak sama dengan hasil hitung FMS" });
    }
    let issued;
    try {
      issued = await issueInvoiceTx(tx, actor, draft.id);
    } catch (e) {
      throw mapIssueError(e); // sabuk pengaman: galat periode tak ber-reason dari penerbitan → alasan yang benar (bukan 422 bisu)
    }
    invoiceId = draft.id;
    invoiceNumber = issued.number;
    created = { invoice: true, payment: true, customer: cust.created, product: prod.created };
    customerInfo = { reactivated: cust.reactivated, nameDiffers: cust.nameDiffers };
  }

  // ── Pembayaran ──
  const { payment, after, overrideReason } = await recordWebPayment(tx, actor, { invoiceId, invoiceNumber, account, date, input, userId: systemUser.id });

  await closeOpenExceptionsTx(tx, { clientId: client.id, externalId, invoiceId, resolvedById: ctx.resolvedById });
  await writeMachineAudit(tx, ctx.principal, auditEntry("integration.participant-payment.recorded", input, ctx, {
    invoiceId, paymentId: payment.id, invoiceNumber, kind, amount: pay.amount, created, paid: after.paid, balance: after.balance, paymentStatus: after.status, programPeriod,
    ...(overrideReason ? { duplicateOverrideReason: overrideReason } : {}),
    ...(customerInfo.nameDiffers ? { customerNameDiffers: customerInfo.nameDiffers } : {}),
    ...(customerInfo.reactivated ? { customerReactivated: true } : {}),
  }));
  const recorded: ParticipantPaymentResult = { status: 201, data: await buildResult(tx, invoiceId, payment, created) };
  await ctx.afterSuccess?.(tx, recorded);
  return recorded;
}

/**
 * Termin pembayaran invoice yang dibuat otomatis dari pesanan web (R7-C6, audit P7-5). Pengaturan kredensial (`api_clients.invoiceTermDays`, hari KALENDER) bila diisi;
 * bila kosong → bawaan Pengaturan perusahaan seperti invoice manual (`defaultPaymentTermDays` + `defaultDueDateBasis`), dibaca PADA SAAT invoice dibuat.
 * Murni (tanpa DB); dipakai untuk DP maupun pembayaran penuh — invoice yang langsung lunas tidak terpengaruh (jatuh tempo hanya dinilai bila sisa tagihan > 0).
 */
export function resolveWebInvoiceTerm(
  client: Pick<ApiClient, "invoiceTermDays">, company: { defaultPaymentTermDays: number; defaultDueDateBasis: "CALENDAR_DAYS" | "BUSINESS_DAYS" },
): { days: number; basis: "CALENDAR_DAYS" | "BUSINESS_DAYS"; source: "client" | "company-default" } {
  return client.invoiceTermDays !== null
    ? { days: client.invoiceTermDays, basis: "CALENDAR_DAYS", source: "client" }
    : { days: company.defaultPaymentTermDays, basis: company.defaultDueDateBasis, source: "company-default" };
}

/** Akun penerima (ada, aktif, akun penampung #108), go-live, waktu, penomoran, buku, saldo awal — urutan D9 (dedupe sudah dilakukan lebih dulu). */
export async function precheckAccount(
  tx: Tx, client: ApiClient, t: { paidDate: string; paidAt: Date; now: Date; date: string },
): Promise<{ id: string; name: string }> {
  if (!client.receivingCashAccountId) {
    throw conflict("ACCOUNT_NOT_CONFIGURED", "Akun penerima pembayaran untuk kredensial ini belum diatur. Finance perlu memilihnya di Pengaturan → Integrasi.");
  }
  if (!client.goLiveDate) {
    throw conflict("ACCOUNT_NOT_CONFIGURED", "Tanggal go-live untuk kredensial ini belum diatur. Finance perlu mengisinya di Pengaturan → Integrasi.");
  }
  await shareLockCashAccount(tx, client.receivingCashAccountId);
  const account = await tx.cashAccount.findUnique({ where: { id: client.receivingCashAccountId } });
  if (!account || !account.isActive) {
    throw conflict("ACCOUNT_NOT_CONFIGURED", `Akun penerima pembayaran${account ? ` "${account.name}"` : ""} tidak ditemukan atau tidak aktif. Finance perlu memilih akun aktif di Pengaturan → Integrasi.`);
  }
  // [#108] Akun penerima HARUS akun penampung payment gateway. Kredensial yang dibuat sebelum aturan ini (atau penandanya dicabut lewat jalur lain) ditolak di sini:
  // ACCOUNT_NOT_CONFIGURED → kotak Pengecualian; Administrator menetapkan penanda/akun penampung lalu Finance menekan Proses ulang. Akun sudah dikunci FOR SHARE di atas.
  if (!(await isClearingAccount(tx, account.id))) {
    throw conflict("ACCOUNT_NOT_CONFIGURED", notClearingMessage(account.name, "process"));
  }
  const goLive = dateToIso(client.goLiveDate);
  if (t.paidDate < goLive) {
    throw invalid("BEFORE_GO_LIVE", `Pembayaran bertanggal ${t.paidDate} sebelum tanggal go-live (${goLive}); tidak dibuatkan invoice.`, { "payment.paidAt": `Sebelum go-live (${goLive})` });
  }
  if (t.paidAt.getTime() > t.now.getTime() + FUTURE_TOLERANCE_MS) {
    throw invalid("PAID_AT_IN_FUTURE", "Waktu pembayaran (paidAt) lebih dari 5 menit di depan jam server FMS. Periksa jam server pengirim.", { "payment.paidAt": "Di masa depan" });
  }
  const settings = await loadSettingsRow(tx);
  if (!settings.invoiceNumberConfirmedAt) {
    throw conflict("NUMBERING_NOT_CONFIRMED", "Nomor awal invoice belum dikonfirmasi. Administrator harus mengonfirmasinya di Pengaturan → Penomoran sebelum invoice dapat diterbitkan.");
  }
  const lock = await getBooksLock(tx);
  if (lock && t.date <= lock) {
    throw conflict("BOOKS_CLOSED", `Buku sudah ditutup sampai ${lock}: pembayaran bertanggal ${t.date} tidak dapat dicatat. Buka kembali periodenya di halaman Tutup Buku (Finance Manager/Admin).`);
  }
  const opening = dateToIso(account.openingDate);
  if (t.date <= opening) {
    throw conflict("ACCOUNT_OPENING_DATE", `Tanggal pembayaran (${t.date}) sama dengan atau sebelum saldo awal akun penerima "${account.name}" (${opening}). Periksa saldo awal akun tersebut.`);
  }
  return { id: account.id, name: account.name };
}

/**
 * Event berikutnya untuk pesanan yang sama tidak mengubah invoice: data harga/program/peserta/JADWAL harus sama dengan yang tersimpan (R7-C7(c): jadwal ikut dibandingkan
 * bila ada cuplikan jadwal tersimpan — `stored`; `null` = tidak ada pembanding, jadwal dilewati). Yang berbeda → 422 REGISTRATION_MISMATCH (+`differences`).
 */
export function assertRegistrationMatches(inv: InvoiceForRegistration, input: ParticipantPaymentInput, stored: ScheduleSnapshot | null): void {
  const { pricing, program, participant } = input.registration;
  const line = inv.items[0];
  const diffs: string[] = [];
  if (Number(inv.totalAmount) !== pricing.totalBill) diffs.push("pricing.totalBill");
  if (!line || Number(line.unitPrice) !== pricing.programPrice) diffs.push("pricing.programPrice");
  if (!line || Number(line.discountAmount) !== pricing.discountAmount) diffs.push("pricing.discountAmount");
  if (!line || line.productCode !== webProductCode(program.id)) diffs.push("program.id");
  if (inv.customer.externalRef !== participant.email) diffs.push("participant.email");
  const scheduleDiffs: string[] = [];
  if (stored) {
    const sent = scheduleOf(program);
    if (sent.scheduleId !== stored.scheduleId) scheduleDiffs.push("program.scheduleId");
    if (sent.start !== stored.start) scheduleDiffs.push("program.scheduleStart");
    if (sent.end !== stored.end) scheduleDiffs.push("program.scheduleEnd");
  }
  diffs.push(...scheduleDiffs);
  if (diffs.length > 0) {
    throw invalid(
      "REGISTRATION_MISMATCH",
      `Data pendaftaran berbeda dari pembayaran pertama pesanan ini (invoice ${inv.number ?? ""}): ${diffs.join(", ")}. Invoice yang sudah terbit tidak diubah.${scheduleDiffs.length > 0 ? " Jadwal program yang diubah setelah invoice terbit tidak disinkronkan otomatis: Finance mengubahnya manual (Ubah jadwal) dan menangani pembayaran ini di luar jalur otomatis." : ""}`.replace("  ", " "),
      Object.fromEntries(diffs.map((d) => [`registration.${d}`, "Berbeda dari data tersimpan"])), { differences: diffs },
    );
  }
}

/**
 * Jenis & nominal vs keadaan invoice (D8): kelebihan bayar dulu, lalu kecocokan jenis. `balance` = sisa yang masih dapat dibayar (untuk invoice yang sudah ada:
 * SETELAH nota kredit — `afterCredit` hanya mengubah kata pada pesan).
 */
function assertKindFits(kind: "dp" | "penuh", amount: number, s: { total: number; paid: number; balance: number; afterCredit?: boolean }): void {
  const lbl = s.afterCredit ? "sisa tagihan setelah nota kredit" : "sisa tagihan";
  if (amount > s.balance) {
    throw invalid(
      "OVERPAYMENT", s.balance <= 0 && !s.afterCredit ? `Invoice pesanan ini sudah lunas; pembayaran ${rp(amount)} tidak dapat dicatat.` : `Pembayaran ${rp(amount)} melebihi ${lbl} ${rp(s.balance)}.`,
      { "payment.amount": `Maksimal ${rp(Math.max(s.balance, 0))}` },
    );
  }
  if (kind === "penuh") {
    if (s.paid !== 0 || amount !== s.total) {
      throw invalid(
        "KIND_MISMATCH", s.paid !== 0 ? "Jenis 'penuh' hanya untuk pembayaran pertama; pesanan ini sudah memiliki pembayaran." : `Jenis 'penuh' harus sama dengan total tagihan ${rp(s.total)}.`,
        { "payment.kind": "Tidak sesuai nominal" },
      );
    }
  } else if (amount >= s.balance) {
    throw invalid("KIND_MISMATCH", `Jenis 'dp' harus lebih kecil dari ${lbl} ${rp(s.balance)}; untuk pembayaran seluruh sisa gunakan jenis 'penuh' (pembayaran pertama) atau 'pelunasan' (fase 2).`, { "payment.kind": "Tidak sesuai nominal" });
  }
}

/**
 * Sisa yang masih dapat dibayar pada invoice web yang SUDAH ada, SETELAH nota kredit — memakai pemeriksaan yang SAMA dengan pencatatan manual Finance
 * (`assertPayableAfterCredit`, `payments.ts`), bukan cache `balanceAmount`:
 *  • sisa ledger sudah 0 (lunas oleh pembayaran) → 0, dijawab OVERPAYMENT "sudah lunas" oleh `assertKindFits` (sama seperti v1.0);
 *  • sisa ledger masih ada tetapi habis oleh nota kredit → 409 `SETTLED_BY_CREDIT_NOTE`;
 *  • nominal melebihi sisa setelah nota kredit → 422 `OVERPAYMENT`.
 * Pagar akhirnya trigger `payments_credit_notes` (terjemahannya ada di `translateKnownError`).
 */
async function assertWebPayable(tx: Tx, inv: Invoice, amount: number): Promise<number> {
  const balance = Number(inv.balanceAmount);
  if (balance <= 0) return 0;
  try {
    return (await assertPayableAfterCredit(tx, inv, { amount })).payable;
  } catch (e) {
    if (e instanceof AppError && e.code === "VALIDATION" && !e.extra?.reason) {
      const payable = balance - (await creditedAmountOf(tx, inv.id));
      throw invalid("OVERPAYMENT", `Pembayaran ${rp(amount)} melebihi ${payable < balance ? "sisa tagihan setelah nota kredit" : "sisa tagihan"} ${rp(payable)}.`, { "payment.amount": `Maksimal ${rp(Math.max(payable, 0))}` });
    }
    throw e;
  }
}

const PERIOD_FIELD = /^lines\.\d+\.program(Start|End)$/;
const CALC_FIELD = /^lines\.\d+$/;

/**
 * Galat dari `createDraftTx`. HANYA galat hitungan baris (mis. diskon melebihi harga) berarti data harga web tidak konsisten → PRICE_MISMATCH. Galat isian periode
 * TIDAK PERNAH dilabel PRICE_MISMATCH (label itu menyesatkan: "perbaiki harga di web"); pra-cek periode seharusnya sudah menangkapnya, jadi ini hanya pertahanan.
 */
function mapDraftError(e: unknown): unknown {
  if (!(e instanceof AppError) || e.code !== "VALIDATION" || e.extra?.reason) return e;
  const keys = Object.keys(e.fieldErrors ?? {});
  if (keys.some((k) => PERIOD_FIELD.test(k))) {
    return invalid("PROGRAM_PERIOD_INVALID", e.message, { "registration.program.scheduleEnd": "Jadwal pelaksanaan program tidak sah" });
  }
  if (keys.length === 0 || keys.every((k) => CALC_FIELD.test(k))) return invalid("PRICE_MISMATCH", e.message, e.fieldErrors);
  return e;
}

/**
 * Sabuk pengaman di sekitar `issueInvoiceTx`: kekurangan periode yang lolos pra-cek (mis. bendera produk berubah di sela proses) datang sebagai VALIDATION/CONFLICT
 * tanpa reason dari `assertProgramPeriods` — dijawab `PROGRAM_PERIOD_REQUIRED` (masuk Pengecualian), bukan 422 bisu. Galat lain (ber-reason, buku ditutup, dst.) tidak diubah.
 */
export function mapIssueError(e: unknown): unknown {
  if (!(e instanceof AppError) || (e.code !== "VALIDATION" && e.code !== "CONFLICT") || e.extra?.reason) return e;
  const keys = Object.keys(e.fieldErrors ?? {});
  if (keys.some((k) => PERIOD_FIELD.test(k)) || /Periode pelaksanaan program/.test(e.message)) return periodRequiredError(e.message);
  return e;
}

// ───────────────────────────── Pembayaran (D7) ─────────────────────────────

async function recordWebPayment(
  tx: Tx, actor: Actor,
  a: { invoiceId: string; invoiceNumber: string | null; account: { id: string; name: string }; date: string; input: ParticipantPaymentInput; userId: string },
) {
  const { payment: pay, registration: reg } = a.input;
  const method = paymentMethodLabel(pay.method);
  const reference = clip(pay.midtrans.transactionId, MAX_REFERENCE);
  // Tanggal harus sesudah saldo awal akun (sudah dipra-cek; ini juga mengunci akun FOR SHARE dan memastikan akun masih aktif).
  const acct = await requireMoneyAccount(tx, a.account.id, a.date, { noun: "penerimaan pembayaran web utama" });
  // Kunci (akun, nominal) bersama semua pintu uang masuk. Penerimaan lain yang mirip TIDAK menolak pembayaran terverifikasi: tetap dicatat dengan penanda + audit.
  await lockReceiptDup(tx, acct.id, pay.amount);
  const similar = (await findSimilarReceipts(tx, { accountId: acct.id, date: a.date, cash: pay.amount, entries: true, payments: false }))[0] ?? null;
  const overrideReason = similar ? `AUTO: pembayaran web-utama terverifikasi ${reference}; mirip entri kas ${similar.id}` : null;
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: a.invoiceId }, select: { paidAmount: true, balanceAmount: true } });
  // Baris pembayaran + PPN + cache invoice lewat fungsi sisip yang SAMA dengan pencatatan manual (`recordPayment`): pembukuan kas dan akrual membaca baris yang sama.
  const { payment, vatAmount, after } = await insertPaymentRowTx(tx, {
    invoiceId: a.invoiceId, settled: pay.amount,
    data: {
      paymentDate: isoToDate(a.date), amount: BigInt(pay.amount), withholdingAmount: 0n,
      method, reference, note: `Pembayaran peserta via Midtrans (${pay.kind === "dp" ? "DP" : "penuh"}) — pesanan ${reg.orderId}`,
      isDownPayment: false, proofFileId: null, requestKey: null, requestHash: null, duplicateOverrideReason: overrideReason,
      cashAccountId: acct.id, recordedById: a.userId,
      externalSource: WEB_SOURCE, externalRef: pay.externalId,
      externalMeta: toJson({
        paidAt: pay.paidAt, serviceFee: pay.serviceFee, grossAmount: pay.grossAmount, kind: pay.kind, method: pay.method, source: pay.source,
        midtrans: {
          orderId: pay.midtrans.orderId, transactionId: pay.midtrans.transactionId, transactionStatus: pay.midtrans.transactionStatus,
          ...(pay.midtrans.fraudStatus ? { fraudStatus: pay.midtrans.fraudStatus } : {}),
        },
        ...(reg.pricing.promoCode ? { promoCode: reg.pricing.promoCode } : {}),
        schedule: scheduleOf(reg.program), // [R7-C7(c)] jadwal seperti dikirim web: pembanding event/kiriman ulang berikutnya
      }),
    },
  });
  // [R7-C2, #113] Pembayaran web "belum dicocokkan" sampai muncul di laporan settlement Midtrans: baris pencocokan dibuat di transaksi yang SAMA (tabel integrasi baru; tidak menyentuh
  // buku). Pembayaran, invoice, dan baris ini tercatat bersama atau tidak sama sekali.
  await createSettlementMatchTx(tx, {
    paymentId: payment.id, externalId: pay.externalId, midtransOrderId: pay.midtrans.orderId, midtransTransactionId: pay.midtrans.transactionId, grossAmount: pay.grossAmount, paidAt: new Date(pay.paidAt),
  });
  await writeAudit(tx, actor, {
    action: "payment.record", entityType: "Invoice", entityId: a.invoiceId,
    summary: `Pembayaran ${rp(pay.amount)} dicatat pada invoice ${a.invoiceNumber ?? ""} (web utama · ${method})`.replace("  ", " "),
    before: { paid: Number(inv.paidAmount), balance: Number(inv.balanceAmount) },
    after: {
      paymentId: payment.id, externalId: pay.externalId, amount: pay.amount, method, reference, cashAccountId: acct.id, vat: vatAmount, paid: after.paid, balance: after.balance, paymentStatus: after.status,
      ...(similar ? { duplicateOverride: { ofCashEntryId: similar.id, reason: overrideReason } } : {}),
    },
  });
  return { payment, after, overrideReason };
}

// ───────────────────────────── Respons & audit ─────────────────────────────

async function buildResult(
  db: Pick<PrismaClient, "invoice" | "creditNote">, invoiceId: string, payment: Payment, created: ParticipantPaymentData["created"],
): Promise<ParticipantPaymentData> {
  const inv = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { customer: { select: { id: true, name: true, email: true } } } });
  const credited = await creditedAmountOf(db, invoiceId); // satu agregat nota kredit terbit per permintaan
  const meta = (payment.externalMeta ?? null) as { paidAt?: string } | null;
  return {
    invoice: toContractInvoice(inv, credited),
    payment: { id: payment.id, externalId: payment.externalRef ?? "", amount: Number(payment.amount), paidAt: meta?.paidAt ?? `${dateToIso(payment.paymentDate)}T00:00:00Z` },
    customer: { id: inv.customer.id, name: inv.customer.name, email: inv.customer.email },
    created,
  };
}

function auditEntry(action: string, input: ParticipantPaymentInput, ctx: ProcessContext, extra: Record<string, unknown> & { invoiceId?: string }) {
  const { invoiceId, ...rest } = extra;
  return {
    action, entityType: "Invoice", entityId: invoiceId ?? null,
    summary: `Pembayaran peserta ${input.payment.externalId} (pesanan ${input.registration.orderId})${action.endsWith(".duplicate") ? " — kiriman ulang, tidak dicatat dua kali" : ""}`,
    after: { requestId: ctx.principal.requestId, orderId: input.registration.orderId, externalId: input.payment.externalId, invoiceId: invoiceId ?? null, via: ctx.via ?? "machine", ...rest },
  };
}

// ───────────────────────────── Pintu masuk mesin (POST) ─────────────────────────────

/** ID pesanan/pembayaran dari badan mentah (upaya terbaik) — agar penolakan bentuk skema pun dapat ditelusuri di audit. */
function idsFromRaw(raw: string): { orderId: string | null; externalId: string | null } {
  try {
    const j = JSON.parse(raw) as { registration?: { orderId?: unknown }; payment?: { externalId?: unknown } };
    const s = (v: unknown) => (typeof v === "string" ? clip(v, 200) : null); // aman surrogate: separuh emoji di JSONB audit akan menggagalkan penulisan
    return { orderId: s(j.registration?.orderId), externalId: s(j.payment?.externalId) };
  } catch {
    return { orderId: null, externalId: null };
  }
}

/** Catat penolakan di audit log mesin (di luar transaksi yang sudah di-rollback). Tidak pernah melempar. */
async function auditRejected(principal: MachinePrincipal, ids: { orderId: string | null; externalId: string | null }, e: unknown): Promise<void> {
  try {
    if (!(e instanceof AppError) && !(e instanceof ZodError)) return; // galat tak terduga: sudah dilog oleh lapisan mesin
    const fe = e instanceof ZodError ? zodFieldErrors(e) : e.fieldErrors;
    await writeMachineAudit(prisma, principal, {
      action: "integration.participant-payment.rejected", entityType: "Invoice", entityId: null,
      summary: `Pembayaran peserta ${ids.externalId ?? "(tanpa ID)"} ditolak: ${e instanceof AppError ? (typeof e.extra?.reason === "string" ? e.extra.reason : e.code) : "bentuk data tidak valid"}`,
      after: {
        requestId: principal.requestId, orderId: ids.orderId, externalId: ids.externalId,
        code: e instanceof AppError ? e.code : "VALIDATION", reason: e instanceof AppError ? e.extra?.reason ?? null : null,
        message: e instanceof AppError ? e.message : "Isi permintaan tidak sesuai skema", ...(fe ? { fieldErrors: fe } : {}),
      },
    });
  } catch (err) {
    console.error("[integration] gagal mencatat audit penolakan:", err);
  }
}

/**
 * Pintu masuk endpoint mesin: parse badan, proses, dan pada penolakan bisnis catat audit + (untuk alasan tertentu) pengecualian Finance, lalu lempar ulang
 * galat aslinya agar jawaban ke web tetap persis galat itu.
 */
export async function receiveParticipantPayment(
  principal: MachinePrincipal, req: { rawBody: string; parse: () => ParticipantPaymentInput },
): Promise<ParticipantPaymentResult> {
  let input: ParticipantPaymentInput;
  try {
    input = req.parse();
  } catch (e) {
    await auditRejected(principal, idsFromRaw(req.rawBody), e);
    throw e;
  }
  try {
    return await processParticipantPayment(prisma, input, { principal });
  } catch (e) {
    await auditRejected(principal, { orderId: input.registration.orderId, externalId: input.payment.externalId }, e);
    if (e instanceof AppError) {
      await recordIntegrationException(prisma, {
        clientId: principal.clientId, requestId: principal.requestId, externalId: input.payment.externalId, orderId: input.registration.orderId, requestBody: input, error: e,
      });
    }
    throw e;
  }
}

// ───────────────────────────── Baca: status & PDF (D10, D11) ─────────────────────────────

const orderIdParam = z.object({ orderId: z.string().trim().toLowerCase().pipe(uuid) });

/** Dipakai untuk pesanan yang memang belum ada DAN pesanan milik kredensial lain (R7-C5): jawabannya harus tak terbedakan. */
const notFoundInvoice = () => new AppError("NOT_FOUND", "Invoice untuk pesanan ini belum ada.", undefined, { reason: "INVOICE_NOT_FOUND" });

/** Saring pesanan ke kredensial pemanggil: pembuat invoice = pengguna sistem kredensial itu (R7-C5; lihat blok "Pesanan terikat kredensial"). */
const ownedBy = (clientId: string): Prisma.InvoiceWhereInput => ({ createdBy: { apiClient: { is: { id: clientId } } } });

export interface ParticipantPaymentStatusData {
  invoice: ParticipantInvoiceDto;
  /** `refunded` [v1.1] = uang yang sudah dikembalikan (refund neto, ≥ 0) atas baris pembayaran itu. */
  payments: { id: string; externalId: string | null; amount: number; paymentDate: string; paidAt: string | null; reversed: boolean; refunded: number }[];
  lastChangedAt: string;
}

/**
 * Status ringkas satu pesanan: invoice + pembayaran (PAYMENT) beserta status dibalik. 404 INVOICE_NOT_FOUND bila belum ada invoice ATAU pesanan itu dibuat kredensial
 * lain (`clientId` = kredensial pemanggil; R7-C5) — kedua keadaan dijawab sama persis.
 */
export async function getParticipantPaymentStatus(db: Pick<PrismaClient, "invoice" | "payment" | "creditNote">, orderIdRaw: string, clientId: string): Promise<ParticipantPaymentStatusData> {
  const { orderId } = parseInput(orderIdParam, { orderId: orderIdRaw });
  const inv = await db.invoice.findFirst({ where: { externalSource: WEB_SOURCE, externalRef: orderId, ...ownedBy(clientId) } });
  if (!inv) throw notFoundInvoice();
  const rows = await db.payment.findMany({
    where: { invoiceId: inv.id, entryType: "PAYMENT" }, include: { reversal: { select: { id: true } }, refunds: { select: { amount: true } } }, orderBy: [{ createdAt: "asc" }],
  });
  const credited = await creditedAmountOf(db, inv.id);
  const lastPayment = rows.reduce((m, p) => (p.createdAt > m ? p.createdAt : m), inv.updatedAt);
  return {
    invoice: toContractInvoice(inv, credited),
    payments: rows.map((p) => ({
      id: p.id, externalId: p.externalRef, amount: Number(p.amount), paymentDate: dateToIso(p.paymentDate),
      // refund bernilai negatif, pembalikan refund positif (satu `refundsPaymentId`): neto = −Σ; "0 −" menghindari -0.
      paidAt: ((p.externalMeta ?? null) as { paidAt?: string } | null)?.paidAt ?? null, reversed: p.reversal !== null, refunded: 0 - p.refunds.reduce((a, r) => a + Number(r.amount), 0),
    })),
    lastChangedAt: (lastPayment > inv.updatedAt ? lastPayment : inv.updatedAt).toISOString(),
  };
}

export interface ParticipantPaymentPdfData {
  filename: string;
  contentType: "application/pdf";
  documentType: ContractDocumentType;
  invoiceNumber: string | null;
  paymentStatus: ContractPaymentStatus;
  /** SHA-256 (hex) byte PDF. */
  sha256: string;
  /** Nilai terlunasi yang tercermin di PDF (dari ledger yang dipakai saat render). */
  paidAsOf: number;
  contentBase64: string;
}

/** PDF TERKINI (INVOICE bila belum lunas, KWITANSI + LUNAS bila lunas) sebagai JSON base64 — mesin hanya menjawab JSON. Hanya untuk kredensial pembuat pesanan (R7-C5; selain itu 404 seragam). */
export async function getParticipantPaymentPdf(db: Pick<PrismaClient, "invoice">, orderIdRaw: string, clientId: string): Promise<ParticipantPaymentPdfData> {
  const { orderId } = parseInput(orderIdParam, { orderId: orderIdRaw });
  const inv = await db.invoice.findFirst({ where: { externalSource: WEB_SOURCE, externalRef: orderId, ...ownedBy(clientId) }, select: { id: true } });
  if (!inv) throw notFoundInvoice();
  const { renderInvoicePdfSystem } = await import("../pdf/render"); // dimuat saat dipakai: jalur POST tidak perlu memuat pustaka PDF
  const { buffer, doc } = await renderInvoicePdfSystem(inv.id);
  return {
    filename: doc.filename, contentType: "application/pdf", documentType: doc.paid ? "KWITANSI" : "INVOICE", invoiceNumber: doc.number,
    paymentStatus: contractStatus(derivePaymentStatus(doc.total, doc.settled)), sha256: createHash("sha256").update(buffer).digest("hex"), paidAsOf: doc.settled,
    contentBase64: buffer.toString("base64"),
  };
}
