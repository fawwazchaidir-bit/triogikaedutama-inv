import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import type { Actor } from "@/server/actor";
import { hashPassword } from "@/server/auth/password";
import { seedCoa } from "@/server/services/finance-coa";
import { storeFile } from "@/server/services/files";

/** Seluruh tabel aplikasi (TRUNCATE tidak memicu trigger baris, sehingga aman untuk reset test). */
const TABLES = [
  "notification_outbox", "notification_preferences", "push_subscriptions", "integration_settlement_reviews", "integration_settlement_rows", "integration_settlement_matches", "integration_settlement_batches", "integration_clearing_accounts", "integration_events", "api_idempotency", "api_nonces", "api_clients", "audit_logs", "request_tombstones", "payments", "cash_entries", "cash_transfers", "cash_accounts", "journal_lines", "journal_entries", "bank_matches", "bank_statement_lines", "bank_statements", "tax_year_inputs", "accounting_periods", "coa_accounts",
  "accounting_period_accrual_snapshots", "accrual_openings", "prepaid_schedules", "vendor_bill_payments", "vendor_bill_lines", "vendor_bills", "vendors",
  "accrual_journal_lines", "accrual_journals", "accrual_templates", "credit_notes", "credit_note_number_sequences", "invoice_items", "invoices", "invoice_number_sequences", "products", "tax_configurations",
  "customers", "bank_accounts", "company_settings", "stored_files", "sessions", "rate_limit_buckets", "users",
];

export async function resetDb(): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${TABLES.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
}

export interface Fixtures {
  admin: Actor; finance: Actor; staff: Actor; staff2: Actor;
  customerId: string; productId: string; bankId: string;
  ppnId: string;
  /** Terisi bila `seedFixtures({ finance: true })`: akun kas/bank + bagan akun usulan. */
  bankAcctId: string; cashAcctId: string;
  coa: Record<string, string>;
  /** Bukti penerimaan DP contoh (PAYMENT_PROOF): DP yang diajukan/diterbitkan WAJIB berbukti; `demiChefInput` memakainya bila DP > 0 dan pemanggil tidak menimpa. */
  dpProofId: string;
}

const PASSWORD = "Test-Password-123!";

async function makeUser(email: string, name: string, role: "ADMIN" | "FINANCE" | "STAFF"): Promise<Actor> {
  const u = await prisma.user.create({ data: { email, name, role, passwordHash: await hashPassword(PASSWORD) } });
  return { userId: u.id, email: u.email, name: u.name, role: u.role, ip: "127.0.0.1", userAgent: "vitest" };
}

export const TEST_PASSWORD = PASSWORD;

/** Data minimal yang meniru produksi: pengaturan, rekening, produk Demi Chef, pelanggan, pajak PPN 11%. */
/**
 * ID tetap untuk akun kas/bank fixture: buku besar mengurutkan jurnal saldo awal bertanggal sama menurut ID akun,
 * jadi ID acak membuat urutan Buku Jurnal berganti-ganti antar-run (golden test byte-identik menjadi tidak stabil).
 */
export const FIXTURE_BANK_ACCOUNT_ID = "00000000-0000-4000-8000-00000000b001";
export const FIXTURE_CASH_ACCOUNT_ID = "00000000-0000-4000-8000-00000000c001";

export async function seedFixtures(opts: { confirmNumbering?: boolean; start?: number; finance?: boolean; openingDate?: string } = {}): Promise<Fixtures> {
  const admin = await makeUser("admin@test.local", "Admin Uji", "ADMIN");
  const finance = await makeUser("finance@test.local", "Finance Uji", "FINANCE");
  const staff = await makeUser("staff@test.local", "Staff Uji", "STAFF");
  const staff2 = await makeUser("staff2@test.local", "Staff Dua", "STAFF");

  await prisma.companySettings.create({
    data: {
      id: 1, name: "TRILOGIKA EDUTAMA", tagline: "Light & Insight", address: "Jambon 01/21, Trihanggo, Gamping, Sleman",
      phone: "0857-0124-6319", email: "info@trilogikaedutama.id", npwp: "65.472.603.3-542.000",
      signerName: "Elva Aditya Fawwaz, S.E.", signerTitle: "Finance Manager", closingText: "Sincerely,",
      defaultPaymentMethod: "Transfer", defaultPaymentTermDays: 4,
      invoiceNumberFormat: "{SEQ:5}", invoiceNumberReset: "NEVER", invoiceNumberStart: opts.start ?? 434,
      invoiceNumberConfirmedAt: opts.confirmNumbering === false ? null : new Date(),
      rupiahStyle: "REFERENCE", showLogo: false, showStamp: false, showSignature: false,
      // B-18: job CI "konfigurasi produksi" menjalankan suite lama dengan tanggal mulai buku akrual aktif (TEST_ACCRUAL_START=YYYY-MM-DD).
      // Bawaan (tanpa variabel): null seperti sebelumnya — test yang butuh S tetap mengaturnya sendiri.
      ...(process.env.TEST_ACCRUAL_START ? { accrualStartDate: new Date(`${process.env.TEST_ACCRUAL_START}T00:00:00.000Z`) } : {}),
    },
  });
  if (opts.confirmNumbering !== false) {
    await prisma.invoiceNumberSequence.create({ data: { scopeKey: "ALL", nextValue: opts.start ?? 434 } });
  }
  const bank = await prisma.bankAccount.create({ data: { label: "MANDIRI-IDR", accountNumber: "137-00-2072139-1", accountName: "Trilogika Edutama", isDefault: true } });
  const product = await prisma.product.create({
    data: {
      code: "DEMI-CHEF", name: "Biaya Diklat & Uji Kompetensi", category: "Diklat", fieldOfTraining: "Food Production",
      schemeName: "Demi Chef", descriptionTemplate: "{name}\nBidang {field}\n(Skema {scheme})", unit: "Pax", defaultPrice: 2_000_000n,
    },
  });
  const customer = await prisma.customer.create({
    data: {
      name: "CV Bima Satria Jaya", normalizedName: "bima satria jaya", cityKey: "sleman", city: "Sleman",
      address: "Jl. Kaliurang Km 7, Sleman", createdById: admin.userId,
    },
  });
  const ppn = await prisma.taxConfiguration.create({ data: { code: "PPN11", name: "PPN 11%", rateBps: 1100, method: "EXCLUSIVE" } });
  let bankAcctId = "", cashAcctId = "";
  const coa: Record<string, string> = {};
  if (opts.finance) {
    await seedCoa(prisma);
    for (const a of await prisma.coaAccount.findMany()) coa[a.code] = a.id;
    const openingDate = new Date(`${opts.openingDate ?? "2026-01-01"}T00:00:00.000Z`);
    bankAcctId = (await prisma.cashAccount.create({ data: { id: FIXTURE_BANK_ACCOUNT_ID, name: "Bank Mandiri", kind: "BANK", coaAccountId: coa["1-1200"]!, openingBalance: 10_000_000n, openingDate, isDefault: true } })).id;
    cashAcctId = (await prisma.cashAccount.create({ data: { id: FIXTURE_CASH_ACCOUNT_ID, name: "Kas Kecil", kind: "KAS", coaAccountId: coa["1-1100"]!, openingBalance: 1_000_000n, openingDate, isDefault: true } })).id;
  }
  const dpProofId = (await storeFile(finance, "PAYMENT_PROOF", { name: "bukti-dp-uji.pdf", bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]) })).id;
  return { admin, finance, staff, staff2, customerId: customer.id, productId: product.id, bankId: bank.id, ppnId: ppn.id, bankAcctId, cashAcctId, coa, dpProofId };
}

/**
 * R6-B1 (U-4, perluasan #90(b)): penyesuaian berbatas mode untuk test integrasi lama yang ikut dijalankan di job konfigurasi produksi
 * (`TEST_ACCRUAL_START` terisi). Tanpa variabel itu semua helper di bawah tidak mengubah apa pun — masukan dan assertion mode biasa identik.
 */
export const TEST_S: string | null = process.env.TEST_ACCRUAL_START || null;

/** Apakah tanggal (YYYY-MM-DD) jatuh pada/sesudah tanggal mulai akrual uji. */
export function accrualAppliesTo(date: string): boolean {
  return !!TEST_S && date >= TEST_S;
}

/** Peringatan SOFT tutup buku saat saldo awal akrual belum dikunci (accrual-periods.ts). */
export const ACCRUAL_OPENING_WARNING = "accrual-opening";

/** Daftar peringatan yang diakui + `accrual-opening` bila S uji terisi (id yang tidak relevan diabaikan layanan tutup buku). */
export function withAccrualAck(ack: string[]): string[] {
  return TEST_S && !ack.includes(ACCRUAL_OPENING_WARNING) ? [...ack, ACCRUAL_OPENING_WARNING] : ack;
}

/** Saring `accrual-opening` dari daftar `acknowledged` tersimpan agar assertion lama tetap persis. */
export function withoutAccrualAck<T>(list: T): T {
  if (!Array.isArray(list)) return list;
  return list.filter((x) => (typeof x === "string" ? x : (x as { id?: string })?.id) !== ACCRUAL_OPENING_WARNING) as T;
}

/**
 * Jalankan `fn` dengan constraint trigger `payments_credit_notes` dimatikan — HANYA bila salah satu `dates` ≥ S uji.
 * Dipakai untuk INSERT REFUND/REFUND_REVERSAL lewat SQL yang di mode biasa SAH (tujuan test: trigger lain, mis. batas kumulatif),
 * tetapi sesudah S wajib berpasangan nota kredit (K-5/#72). Aman karena berkas integrasi berjalan serial (fileParallelism: false).
 */
export async function withoutCreditNoteGate<T>(dates: string[], fn: () => Promise<T>): Promise<T> {
  if (!dates.some(accrualAppliesTo)) return fn();
  await prisma.$executeRawUnsafe("ALTER TABLE payments DISABLE TRIGGER payments_credit_notes");
  try {
    return await fn();
  } finally {
    await prisma.$executeRawUnsafe("ALTER TABLE payments ENABLE TRIGGER payments_credit_notes");
  }
}

/** Input invoice contoh dari brief: 7 Pax × Rp2.000.000. */
export function demiChefInput(fx: Fixtures, overrides: Record<string, unknown> = {}) {
  // DP yang "diterima" kini wajib berrincian (tanggal uang diterima + akun penerima + metode + bukti): helper tes melengkapi bagian yang tidak diberikan pemanggil
  // (isian yang diberikan — termasuk `undefined`/`null` yang disengaja — tetap menang karena `overrides` disebar terakhir).
  const dp = Number(overrides.downPayment ?? 0) > 0
    ? { dpReceivedDate: (overrides.invoiceDate as string | undefined) ?? "2026-01-13", dpCashAccountId: fx.bankAcctId, dpMethod: "Transfer", dpReference: "DP-UJI", dpProofFileId: fx.dpProofId }
    : {};
  const input = {
    customerId: fx.customerId,
    invoiceDate: "2026-01-13",
    paymentMethod: "Transfer",
    paymentTermDays: 4,
    dueDateBasis: "CALENDAR_DAYS",
    reference: null,
    remark: null,
    internalNote: null,
    bankAccountId: null,
    lines: [{
      productId: fx.productId,
      description: "Biaya Diklat & Uji Kompetensi\nBidang Food Production\n(Skema Demi Chef)",
      quantity: 7, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: null,
    }],
    extraDiscount: 0, transport: 0, admin: 0, downPayment: 0,
    ...dp,
    ...overrides,
  };
  // B-18 (job CI konfigurasi produksi, TEST_ACCRUAL_START): invoice ≥ S wajib berperiode program (WP-03) — pengguna nyata mengisinya; helper mengisi
  // periode 1 hari = tanggal invoice untuk baris yang belum berperiode. Tanpa variabel: masukan tidak diubah (perilaku lama).
  // R6-B1 (mode ketiga, S di masa depan): hanya invoice ≥ S yang wajib berperiode — invoice pra-S tetap tanpa periode seperti pengguna nyata.
  if (accrualAppliesTo(input.invoiceDate as string) && Array.isArray(input.lines)) {
    const d = input.invoiceDate as string;
    const lines = (input.lines as Record<string, unknown>[]).map((l) => (l.programStart === undefined && l.programEnd === undefined ? { ...l, programStart: d, programEnd: d } : l));
    return { ...input, lines: lines as unknown as typeof input.lines };
  }
  return input;
}

/** Unggah satu bukti pengeluaran (PDF minimal yang lolos pemeriksaan magic bytes) atas nama `actor`; dipakai untuk pengeluaran > Rp1 juta. */
export async function makeProof(actor: Actor, name = "bukti.pdf"): Promise<string> {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]);
  return (await storeFile(actor, "EXPENSE_PROOF", { name, bytes })).id;
}

/**
 * Pembayaran "LAMA" yang tidak dapat lagi dibuat lewat aplikasi (akun kas/bank kini WAJIB dan tanggal ≥ saldo awal): dicatat sah lebih dulu, lalu dibelokkan
 * lewat SQL (pemicu pengguna dimatikan sesaat) ke keadaan data lama — tanpa akun ("belum dialokasikan") dan/atau bertanggal sebelum saldo awal.
 */
export async function legacyPayment(
  actor: Actor, input: Record<string, unknown>, legacy: { unallocated?: boolean; date?: string },
): Promise<{ id: string }> {
  const { recordPayment } = await import("@/server/services/payments");
  const p = await recordPayment(actor, { requestKey: randomUUID(), ...input });
  const sets: string[] = [];
  if (legacy.unallocated) sets.push(`"cashAccountId" = NULL`);
  if (legacy.date) sets.push(`"paymentDate" = '${legacy.date}'`);
  if (sets.length > 0) {
    await prisma.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
    try { await prisma.$executeRawUnsafe(`UPDATE payments SET ${sets.join(", ")} WHERE id = '${p.id}'`); }
    finally { await prisma.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); }
  }
  return { id: p.id };
}
