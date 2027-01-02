import { expect, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { E2E_PASSWORD, e2eAccrualStart } from "./global-setup";

export const USERS = { admin: "admin@trilogika.test", finance: "finance@trilogika.test", staff: "staff@trilogika.test" } as const;

export async function login(page: Page, who: keyof typeof USERS, password = E2E_PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(USERS[who]);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Masuk" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** Menu pengguna (nama perusahaan ⌄) di bilah atas: berisi identitas, peran, ganti password, dan Keluar. */
export async function openUserMenu(page: Page) {
  await page.getByTestId("user-menu").click();
  await expect(page.getByRole("menu", { name: "Menu pengguna" })).toBeVisible();
}

export async function logout(page: Page) {
  await openUserMenu(page);
  await page.getByRole("menuitem", { name: "Keluar" }).click();
  await expect(page).toHaveURL(/\/login/);
}

/** Akun kas/bank aktif untuk penerimaan/refund uang (WAJIB dipilih sejak Tahap 1) — id akun BANK / KAS dari daftar pilihan. */
export async function moneyAccounts(page: Page): Promise<{ bank: string; kas: string; all: { id: string; name: string; kind: string; openingDate: string; isDefault?: boolean }[] }> {
  const all = (await (await page.request.get("/api/finance/cash-accounts/options")).json()).data as { id: string; name: string; kind: string; openingDate: string; isDefault?: boolean }[];
  // Akun bawaan (isDefault) = Bank Mandiri IDR / Kas Kecil dari data demo (saldo awal 90 hari lalu); akun lain yang dibuat spesifikasi lain (mis. Bank E2E BCA, saldo awal HARI INI) sengaja dihindari.
  const pick = (kind: string) => (all.find((a) => a.kind === kind && a.isDefault) ?? all.find((a) => a.kind === kind))!.id;
  return { bank: pick("BANK"), kas: pick("KAS"), all };
}

/**
 * Tanggal mulai buku akrual di DB uji. E2E berjalan dengan `null` (perilaku buku kas lama, tidak bergantung tanggal hari ini — lihat global-setup);
 * spesifikasi buku akrual menyalakannya sendiri di beforeAll dan mengembalikannya ke `null` di afterAll (workers: 1, berurutan).
 */
/** Hapus bucket batas percobaan login (smoke test memakai satu login salah per jalan; beberapa jalan berturut-turut → 429). */
export async function clearLoginRateLimits() {
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
  try {
    await prisma.rateLimitBucket.deleteMany({ where: { key: { startsWith: "login:" } } });
  } finally {
    await prisma.$disconnect();
  }
}

/** Hapus jurnal & templat akrual sisa spec (sebelum S dikosongkan lagi), agar db:reconcile pada DB uji tetap bersih. */
export async function purgeAccrualJournals() {
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
  try {
    await prisma.$executeRawUnsafe(`TRUNCATE accrual_journal_lines, accrual_journals, accrual_templates`);
  } finally {
    await prisma.$disconnect();
  }
}

/** Kosongkan tagihan pemasok (WP-07) sebelum S dikembalikan — entri kas pembayarannya tetap (entri biasa). */
export async function purgeVendorBills() {
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
  try {
    await prisma.$executeRawUnsafe(`TRUNCATE vendor_bill_payments, vendor_bill_lines, vendor_bills, vendors`);
  } finally {
    await prisma.$disconnect();
  }
}

/** Kosongkan jadwal beban dibayar di muka (WP-08) sebelum S dikembalikan — entri kasnya tetap (entri biasa). */
export async function purgePrepaidSchedules() {
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
  try {
    await prisma.$executeRawUnsafe(`TRUNCATE prepaid_schedules`);
  } finally {
    await prisma.$disconnect();
  }
}

export async function setAccrualStartDate(iso: string | null) {
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
  try {
    // `null` = kembali ke keadaan dasar: kosong (mode biasa) atau S mode konfigurasi produksi (B-18).
    const v = iso ?? e2eAccrualStart();
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: v ? new Date(`${v}T00:00:00.000Z`) : null } });
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * B-18 (P1), mode E2E konfigurasi produksi: invoice ≥ S wajib berperiode program (WP-03). Sama seperti fixture integrasi, baris tanpa periode diisi
 * periode 1 hari = tanggal invoice. Mode biasa: badan permintaan dikembalikan apa adanya (perilaku lama tidak berubah).
 */
export function withProgramPeriod<T extends { invoiceDate?: unknown; lines?: unknown }>(body: T): T {
  if (!e2eAccrualStart() || !Array.isArray(body.lines)) return body;
  const d = body.invoiceDate as string;
  return { ...body, lines: (body.lines as Record<string, unknown>[]).map((l) => (l.programStart === undefined && l.programEnd === undefined ? { ...l, programStart: d, programEnd: d } : l)) };
}

/**
 * B-18 (P1), mode E2E konfigurasi produksi: sesudah S laporan keuangan default berbasis akrual (WP-04). Spesifikasi lama yang memeriksa buku KAS
 * menambahkan `basis=cash` lewat helper ini; mode biasa: URL tidak berubah.
 */
export const cashBasisUrl = (url: string) => (e2eAccrualStart() ? `${url}${url.includes("?") ? "&" : "?"}basis=cash` : url);

/**
 * Tanggal mulai buku akrual (S) untuk spesifikasi E2E yang menyalakannya sendiri di atas data demo `db:seed:dev`.
 * Seed bertanggal RELATIF ke hari ini (invoice sampai 75 hari, saldo awal akun 90 hari sebelum hari ini), sehingga S harus jatuh sebelum
 * seluruh data demo: 1 Januari dari tahun (hari ini − 90 hari). Memakai "1 Januari tahun berjalan" membuat seluruh data demo pra-S pada awal
 * tahun (jurnal "Invoice terbit" tidak ada → spek gagal sejak 1 Jan 2027); dari ±1 April hasilnya sama dengan tahun berjalan.
 * Waktu bisnis Asia/Jakarta (UTC+7), sama dengan `wib()` di spesifikasi.
 */
export function accrualStartForDemoData(): string {
  return `${new Date(Date.now() + 7 * 3_600_000 - 90 * 86_400_000).toISOString().slice(0, 4)}-01-01`;
}
