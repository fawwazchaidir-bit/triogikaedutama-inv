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
import { applyLedger, vatForNewPayment } from "./payments";
import { getBooksLock } from "./books-lock";
import { loadSettingsRow } from "./settings";
import { createDraftTx, issueInvoiceTx } from "./invoices";
import { peekNextInvoiceNumber } from "./numbering";
import { closeOpenExceptionsTx, recordIntegrationException } from "./integration-events";
import { derivePaymentStatus } from "@/lib/finance/calculate";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateCompact, todayIso } from "@/lib/format";
import { invoiceInputSchema } from "@/lib/validation/invoice";
import { isoDate, normalizeName, rupiah, uuid } from "@/lib/validation/common";

/**
 * ═══════════ PEMBAYARAN PESERTA DARI WEB UTAMA → INVOICE OTOMATIS ═══════════
 * Satu pembayaran Midtrans yang sudah TERVERIFIKASI di web dilaporkan sebagai fakta; FMS memutuskan pembukuannya, dalam SATU transaksi:
 *   pelanggan (kunci email) → produk (WEB-<id>) → invoice dibuat & diterbitkan (event pertama per pesanan) → pembayaran ke akun penerima kredensial.
 * Pembukuan basis kas: pembayaran → Dr akun penerima / Cr 4-1100; invoice terbit tidak menjurnal apa pun.
 * Kontrak: docs/INTEGRASI-WEB-UTAMA.md. Semua penolakan bisnis berupa AppError ber-`reason` stabil (katalog di spec); kondisi apa pun yang akan menjadi
 * galat Prisma/trigger DIPERIKSA DI MUKA di sini, karena lapisan mesin tidak menerjemahkannya (jadi 500 dan web mengulang tanpa akhir).
 */

export const WEB_SOURCE = "web-utama";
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
  balance: number;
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

function toContractInvoice(inv: Invoice): ParticipantInvoiceDto {
  const paid = inv.status === "ISSUED" && inv.paymentStatus === "PAID";
  return {
    id: inv.id, number: inv.number, status: inv.status, documentType: paid ? "KWITANSI" : "INVOICE", paymentStatus: contractStatus(inv.paymentStatus),
    issuedAt: dateToIso(inv.invoiceDate), dueDate: dateToIso(inv.dueDate),
    total: Number(inv.totalAmount), paid: Number(inv.paidAmount), balance: inv.status === "CANCELLED" ? 0 : Number(inv.balanceAmount),
  };
}

// ───────────────────────────── Galat bisnis (katalog spec §2) ─────────────────────────────

const conflict = (reason: string, message: string, extra: Record<string, unknown> = {}) => new AppError("CONFLICT", message, undefined, { reason, ...extra });
const invalid = (reason: string, message: string, fieldErrors?: Record<string, string>, extra: Record<string, unknown> = {}) =>
  new AppError("VALIDATION", message, fieldErrors, { reason, ...extra });
const rp = (n: number) => formatRupiah(n, "PLAIN");
const numberCollision = (number?: string) =>
  conflict(
    "INVOICE_NUMBER_COLLISION",
    `Nomor invoice berikutnya${number ? ` (${number})` : ""} sudah dipakai invoice lain, sehingga invoice pesanan ini tidak dapat diterbitkan. Administrator perlu menaikkan nomor berikutnya atau mengubah format penomoran di Pengaturan → Penomoran, lalu Finance klik Proses ulang.`,
  );

/** Trigger/guard DB yang kalah balapan dengan pra-cek → galat bisnis yang tepat (bukan 500 yang diulang tanpa akhir oleh web). */
function translateKnownError(e: unknown): AppError | null {
  if (e instanceof AppError) {
    if (e.code === "VALIDATION" && !e.extra?.reason && /^Buku sudah ditutup sampai/.test(e.message)) return conflict("BOOKS_CLOSED", e.message);
    return null;
  }
  const m = /Buku sudah ditutup sampai (\d{4}-\d{2}-\d{2})/.exec(e instanceof Error ? e.message : "");
  return m ? conflict("BOOKS_CLOSED", `Buku sudah ditutup sampai ${m[1]}: pembayaran peserta pada tanggal itu tidak dapat dicatat. Buka kembali periodenya di halaman Tutup Buku.`) : null;
}

/** Pelanggaran kunci unik (P2002) beserta model & kolom/indeks yang bentrok (Prisma: `meta.modelName`; `meta.target` = daftar kolom atau nama indeks). */
function uniqueViolationOf(e: unknown): { model: string | null; target: string } | null {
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
  const code = `WEB-${program.id}`;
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

// ───────────────────────────── Dedupe kunci alami (D9 langkah 7) ─────────────────────────────

type PaymentWithOrder = Payment & { invoice: { externalRef: string | null } };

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
 *   skema (di luar fungsi) → harga (PRICE_MISMATCH) → jenis (KIND_NOT_SUPPORTED) → [dedupe ID pembayaran] → akun penerima & go-live (ACCOUNT_NOT_CONFIGURED)
 *   → paidAt ≥ go-live (BEFORE_GO_LIVE) → paidAt tidak di masa depan (PAID_AT_IN_FUTURE) → penomoran terkonfirmasi → buku terbuka → tanggal > saldo awal akun
 *   → kecocokan registrasi (bila invoice sudah ada) → jenis/nominal vs sisa (OVERPAYMENT, KIND_MISMATCH).
 * Dedupe diletakkan di depan pra-cek konfigurasi: kiriman ulang untuk pembayaran yang SUDAH tercatat harus tetap 200 walau, mis., buku baru ditutup sesudahnya.
 */
export async function processParticipantPayment(db: PrismaClient, input: ParticipantPaymentInput, ctx: ProcessContext): Promise<ParticipantPaymentResult> {
  const { pricing } = input.registration;
  // Pemeriksaan tanpa DB lebih dulu. Selisih total ≠ harga − diskon adalah penolakan bisnis (masuk kotak pengecualian), bukan galat bentuk.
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
    const translated = translateKnownError(e);
    if (translated) throw translated;
    throw e;
  }
}

/**
 * P2002 pada kunci alami (invoice/pembayaran/pelanggan) di tengah transaksi — balapan yang lolos dari kunci penasihat. Transaksi yang gagal sudah di-rollback;
 * baca ulang kunci alami pembayaran DI LUAR transaksi itu: sudah ada & cocok → 200 (yang menang sudah mencatatnya); ada tetapi berbeda → EXTERNAL_ID_REUSED;
 * tidak ada → CONCURRENT_DUPLICATE (409, sementara).
 */
async function resolveUniqueRace(db: PrismaClient, input: ParticipantPaymentInput, ctx: ProcessContext): Promise<ParticipantPaymentResult> {
  const row = await db.payment.findUnique({
    where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: input.payment.externalId } }, include: { invoice: { select: { externalRef: true } } },
  });
  if (!row) {
    throw conflict("CONCURRENT_DUPLICATE", "Permintaan untuk pesanan/pembayaran ini sedang diproses bersamaan oleh permintaan lain. Kirim ulang beberapa saat lagi; pembayaran yang sama tidak akan tercatat dua kali.");
  }
  assertSamePayment(row, input);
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
  const systemUser = await systemUserForActingTx(tx, client);
  const actor = actorForSystemUser(systemUser, { ip: ctx.principal.ip, userAgent: ctx.principal.userAgent });

  // ── Dedupe kunci alami: externalId sudah tercatat ──
  const existing = await tx.payment.findUnique({
    where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: externalId } }, include: { invoice: { select: { externalRef: true } } },
  });
  if (existing) {
    assertSamePayment(existing, input);
    await closeOpenExceptionsTx(tx, { clientId: client.id, externalId, invoiceId: existing.invoiceId, resolvedById: ctx.resolvedById });
    await writeMachineAudit(tx, ctx.principal, auditEntry("integration.participant-payment.duplicate", input, ctx, { invoiceId: existing.invoiceId, paymentId: existing.id }));
    const dup: ParticipantPaymentResult = { status: 200, data: await buildResult(tx, existing.invoiceId, existing, { invoice: false, payment: false, customer: false, product: false }) };
    await ctx.afterSuccess?.(tx, dup);
    return dup;
  }

  // ── Pra-cek konfigurasi & pembukuan ──
  const account = await precheckAccount(tx, client, { paidDate, paidAt, now, date });

  // ── Invoice pesanan ini sudah ada? ──
  const invoiceRef = await tx.invoice.findUnique({ where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: orderId } }, select: { id: true } });

  let invoiceId: string;
  let invoiceNumber: string | null;
  let created = { invoice: false, payment: true, customer: false, product: false };
  let customerInfo: Pick<WebCustomerResult, "reactivated" | "nameDiffers"> = { reactivated: false, nameDiffers: null };

  if (invoiceRef) {
    await lockInvoice(tx, invoiceRef.id);
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceRef.id }, include: { customer: true, items: { orderBy: { lineNo: "asc" } } } });
    assertRegistrationMatches(inv, input);
    if (inv.status === "CANCELLED") {
      throw conflict("INVOICE_CANCELLED", `Invoice ${inv.number ?? ""} untuk pesanan ini sudah dibatalkan; pembayaran baru tidak dapat dicatat otomatis.`.replace("  ", " "));
    }
    if (inv.status !== "ISSUED") throw conflict("INVOICE_NOT_ISSUED", "Invoice pesanan ini belum diterbitkan; pembayaran tidak dapat dicatat.");
    assertKindFits(kind, pay.amount, { total: Number(inv.totalAmount), paid: Number(inv.paidAmount), balance: Number(inv.balanceAmount) });
    invoiceId = inv.id;
    invoiceNumber = inv.number;
  } else {
    // Event pertama pesanan ini: nominal diperiksa terhadap totalBill SEBELUM ada yang dibuat.
    assertKindFits(kind, pay.amount, { total: reg.pricing.totalBill, paid: 0, balance: reg.pricing.totalBill });
    // Invoice baru butuh nomor baru: nomor berikutnya yang sudah dipakai invoice lain (penghitung mulai lagi dari 1 pada pergantian periode tanpa token tahun/bulan,
    // atau nomor diatur mundur) akan menggagalkan penerbitan — tolak di muka dengan alasan yang jelas, bukan lewat pelanggaran kunci unik di tengah transaksi.
    const nextNumber = await peekNextInvoiceNumber(tx, await loadSettingsRow(tx), date);
    if (nextNumber.taken) throw numberCollision(nextNumber.number);
    const cust = await upsertWebCustomer(tx, actor, reg.participant);
    const prod = await upsertWebProduct(tx, actor, reg.program, reg.pricing.programPrice);
    const methodLabel = paymentMethodLabel(pay.method);
    const invoiceInput = invoiceInputSchema.parse({
      customerId: cust.customer.id, invoiceDate: date, paymentMethod: methodLabel, paymentTermDays: 0, dueDateBasis: "CALENDAR_DAYS",
      reference: clip(orderId, MAX_REFERENCE), remark: null, internalNote: null, bankAccountId: null,
      lines: [{
        productId: prod.productId, description: invoiceLineDescription(reg.program.title, clip(reg.participant.name, MAX_NAME), reg.program.scheduleStart, reg.program.scheduleEnd),
        quantity: 1, unit: PRODUCT_UNIT, unitPrice: reg.pricing.programPrice, discount: reg.pricing.discountAmount, taxConfigId: null,
      }],
      extraDiscount: 0, transport: 0, admin: 0, downPayment: 0,
    });
    let draft;
    try {
      draft = await createDraftTx(tx, actor, invoiceInput, { externalSource: WEB_SOURCE, externalRef: orderId, auditAfter: { orderId, externalId, via: ctx.via ?? "machine" } });
    } catch (e) {
      // Hitungan baris tak valid (mis. diskon melebihi harga) = data harga web tidak konsisten.
      if (e instanceof AppError && e.code === "VALIDATION" && !e.extra?.reason) throw invalid("PRICE_MISMATCH", e.message, e.fieldErrors);
      throw e;
    }
    if (draft.totalAmount !== reg.pricing.totalBill) {
      throw invalid("PRICE_MISMATCH", `Total hasil hitung FMS ${rp(draft.totalAmount)} berbeda dari totalBill ${rp(reg.pricing.totalBill)}.`, { "registration.pricing.totalBill": "Tidak sama dengan hasil hitung FMS" });
    }
    const issued = await issueInvoiceTx(tx, actor, draft.id);
    invoiceId = draft.id;
    invoiceNumber = issued.number;
    created = { invoice: true, payment: true, customer: cust.created, product: prod.created };
    customerInfo = { reactivated: cust.reactivated, nameDiffers: cust.nameDiffers };
  }

  // ── Pembayaran ──
  const { payment, after, overrideReason } = await recordWebPayment(tx, actor, { invoiceId, invoiceNumber, account, date, input, userId: systemUser.id });

  await closeOpenExceptionsTx(tx, { clientId: client.id, externalId, invoiceId, resolvedById: ctx.resolvedById });
  await writeMachineAudit(tx, ctx.principal, auditEntry("integration.participant-payment.recorded", input, ctx, {
    invoiceId, paymentId: payment.id, invoiceNumber, kind, amount: pay.amount, created, paid: after.paid, balance: after.balance, paymentStatus: after.status,
    ...(overrideReason ? { duplicateOverrideReason: overrideReason } : {}),
    ...(customerInfo.nameDiffers ? { customerNameDiffers: customerInfo.nameDiffers } : {}),
    ...(customerInfo.reactivated ? { customerReactivated: true } : {}),
  }));
  const recorded: ParticipantPaymentResult = { status: 201, data: await buildResult(tx, invoiceId, payment, created) };
  await ctx.afterSuccess?.(tx, recorded);
  return recorded;
}

/** Akun penerima, go-live, waktu, penomoran, buku, saldo awal — urutan D9 (dedupe sudah dilakukan lebih dulu). */
async function precheckAccount(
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

/** Event berikutnya untuk pesanan yang sama tidak mengubah invoice: data harga/program/peserta harus sama dengan yang tersimpan. */
function assertRegistrationMatches(inv: Invoice & { customer: Customer; items: { productCode: string | null; unitPrice: bigint; discountAmount: bigint }[] }, input: ParticipantPaymentInput): void {
  const { pricing, program, participant } = input.registration;
  const line = inv.items[0];
  const diffs: string[] = [];
  if (Number(inv.totalAmount) !== pricing.totalBill) diffs.push("pricing.totalBill");
  if (!line || Number(line.unitPrice) !== pricing.programPrice) diffs.push("pricing.programPrice");
  if (!line || Number(line.discountAmount) !== pricing.discountAmount) diffs.push("pricing.discountAmount");
  if (!line || line.productCode !== `WEB-${program.id}`) diffs.push("program.id");
  if (inv.customer.externalRef !== participant.email) diffs.push("participant.email");
  if (diffs.length > 0) {
    throw invalid(
      "REGISTRATION_MISMATCH", `Data pendaftaran berbeda dari pembayaran pertama pesanan ini (invoice ${inv.number ?? ""}): ${diffs.join(", ")}. Invoice yang sudah terbit tidak diubah.`.replace("  ", " "),
      Object.fromEntries(diffs.map((d) => [`registration.${d}`, "Berbeda dari data tersimpan"])), { differences: diffs },
    );
  }
}

/** Jenis & nominal vs keadaan invoice (D8): kelebihan bayar dulu, lalu kecocokan jenis. */
function assertKindFits(kind: "dp" | "penuh", amount: number, s: { total: number; paid: number; balance: number }): void {
  if (amount > s.balance) {
    throw invalid(
      "OVERPAYMENT", s.balance <= 0 ? `Invoice pesanan ini sudah lunas; pembayaran ${rp(amount)} tidak dapat dicatat.` : `Pembayaran ${rp(amount)} melebihi sisa tagihan ${rp(s.balance)}.`,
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
    throw invalid("KIND_MISMATCH", `Jenis 'dp' harus lebih kecil dari sisa tagihan ${rp(s.balance)}; untuk pembayaran seluruh sisa gunakan jenis 'penuh' (pembayaran pertama) atau 'pelunasan' (fase 2).`, { "payment.kind": "Tidak sesuai nominal" });
  }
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
  const vatAmount = await vatForNewPayment(tx, a.invoiceId, pay.amount);
  const payment = await tx.payment.create({
    data: {
      invoiceId: a.invoiceId, entryType: "PAYMENT", paymentDate: isoToDate(a.date), amount: BigInt(pay.amount), withholdingAmount: 0n, vatAmount: BigInt(vatAmount),
      method, reference, note: `Pembayaran peserta via Midtrans (${pay.kind === "dp" ? "DP" : "penuh"}) — pesanan ${reg.orderId}`,
      isDownPayment: false, proofFileId: null, requestKey: null, requestHash: null, duplicateOverrideReason: overrideReason,
      cashAccountId: acct.id, recordedById: a.userId,
      externalSource: WEB_SOURCE, externalRef: pay.externalId,
      externalMeta: toJson({
        paidAt: pay.paidAt, serviceFee: pay.serviceFee, grossAmount: pay.grossAmount, kind: pay.kind, method: pay.method, source: pay.source,
        midtrans: { orderId: pay.midtrans.orderId, transactionId: pay.midtrans.transactionId, transactionStatus: pay.midtrans.transactionStatus },
        ...(reg.pricing.promoCode ? { promoCode: reg.pricing.promoCode } : {}),
      }),
    },
  });
  const after = await applyLedger(tx, a.invoiceId);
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
  db: Pick<PrismaClient, "invoice">, invoiceId: string, payment: Payment, created: ParticipantPaymentData["created"],
): Promise<ParticipantPaymentData> {
  const inv = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { customer: { select: { id: true, name: true, email: true } } } });
  const meta = (payment.externalMeta ?? null) as { paidAt?: string } | null;
  return {
    invoice: toContractInvoice(inv),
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

const notFoundInvoice = () => new AppError("NOT_FOUND", "Invoice untuk pesanan ini belum ada.", undefined, { reason: "INVOICE_NOT_FOUND" });

export interface ParticipantPaymentStatusData {
  invoice: ParticipantInvoiceDto;
  payments: { id: string; externalId: string | null; amount: number; paymentDate: string; paidAt: string | null; reversed: boolean }[];
  lastChangedAt: string;
}

/** Status ringkas satu pesanan: invoice + pembayaran (PAYMENT) beserta status dibalik. 404 INVOICE_NOT_FOUND bila belum ada invoice. */
export async function getParticipantPaymentStatus(db: Pick<PrismaClient, "invoice" | "payment">, orderIdRaw: string): Promise<ParticipantPaymentStatusData> {
  const { orderId } = parseInput(orderIdParam, { orderId: orderIdRaw });
  const inv = await db.invoice.findUnique({ where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: orderId } } });
  if (!inv) throw notFoundInvoice();
  const rows = await db.payment.findMany({
    where: { invoiceId: inv.id, entryType: "PAYMENT" }, include: { reversal: { select: { id: true } } }, orderBy: [{ createdAt: "asc" }],
  });
  const lastPayment = rows.reduce((m, p) => (p.createdAt > m ? p.createdAt : m), inv.updatedAt);
  return {
    invoice: toContractInvoice(inv),
    payments: rows.map((p) => ({
      id: p.id, externalId: p.externalRef, amount: Number(p.amount), paymentDate: dateToIso(p.paymentDate),
      paidAt: ((p.externalMeta ?? null) as { paidAt?: string } | null)?.paidAt ?? null, reversed: p.reversal !== null,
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

/** PDF TERKINI (INVOICE bila belum lunas, KWITANSI + LUNAS bila lunas) sebagai JSON base64 — mesin hanya menjawab JSON. */
export async function getParticipantPaymentPdf(db: Pick<PrismaClient, "invoice">, orderIdRaw: string): Promise<ParticipantPaymentPdfData> {
  const { orderId } = parseInput(orderIdParam, { orderId: orderIdRaw });
  const inv = await db.invoice.findUnique({ where: { externalSource_externalRef: { externalSource: WEB_SOURCE, externalRef: orderId } }, select: { id: true } });
  if (!inv) throw notFoundInvoice();
  const { renderInvoicePdfSystem } = await import("../pdf/render"); // dimuat saat dipakai: jalur POST tidak perlu memuat pustaka PDF
  const { buffer, doc } = await renderInvoicePdfSystem(inv.id);
  return {
    filename: doc.filename, contentType: "application/pdf", documentType: doc.paid ? "KWITANSI" : "INVOICE", invoiceNumber: doc.number,
    paymentStatus: contractStatus(derivePaymentStatus(doc.total, doc.settled)), sha256: createHash("sha256").update(buffer).digest("hex"), paidAsOf: doc.settled,
    contentBase64: buffer.toString("base64"),
  };
}
