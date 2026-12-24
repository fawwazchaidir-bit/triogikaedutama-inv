import { expect, test, type APIRequestContext, type APIResponse, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { login } from "./helpers";
import { createClearingCoa } from "./clearing-coa";
import { HEADER, signedHeaders } from "../../src/lib/integration/signing";

/**
 * KOTAK MASUK PENGECUALIAN INTEGRASI (web utama → FMS, participant-payments) pada build produksi, dari sisi tiga peran.
 *
 * Cara pengecualian dibuat — DIPILIH: panggilan mesin bertanda tangan HMAC sungguhan ke server E2E (persis klien web utama) dengan buku periode ditutup lewat
 * API Tutup Buku. Alasan: yang diuji sebenarnya jalur lengkap (pra-cek → 409 BOOKS_CLOSED → baris pengecualian ditulis di luar transaksi yang di-rollback → lonceng),
 * dan menyisipkan baris langsung ke DB akan melewati semua itu. Buka kunci periode dilakukan Finance lewat UI Tutup Buku ("Buka kembali"), seperti di produksi.
 * Pembacaan/penegasan keadaan (baris pengecualian, invoice, pembayaran, pelanggan) memakai PrismaClient, seperti payment-checks.spec.
 *
 * Penutupan (hygiene): spesifikasi ini membuat akun kas, kredensial, dan pengecualian. Setelah selesai, kredensial & turunannya (pengecualian, nonce, idempotensi) dikosongkan
 * (TRUNCATE api_clients CASCADE — sama seperti global-setup) dan semua periode ditutup-kembali bila ada yang tersisa, karena `integration.spec.ts` (berjalan sesudahnya)
 * mensyaratkan daftar kredensial kosong dan spesifikasi lain mensyaratkan buku terbuka. Invoice, pembayaran, pelanggan web, dan akun kas yang dihasilkan sengaja dibiarkan
 * (data buku besar yang sah; seluruh E2E sudah berbagi satu DB).
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const BASE = "/api/integration/v1/participant-payments";
const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
const TAG = randomUUID().slice(0, 6);

// Pengaman PKP (#110, R7-C3): pesanan web TIDAK diterbitkan bila company_settings.isPkp = true (TAX_PROFILE_MISMATCH). `finance.spec` ("Pajak: Admin mengatur profil", berjalan sebelum
// spesifikasi ini di DB E2E bersama) menandai perusahaan PKP dan tidak memulihkannya, jadi spesifikasi ini menyatakan prasyaratnya sendiri (non-PKP) lalu mengembalikan nilai semula.
let pkpBefore = false;
test.beforeAll(async () => {
  pkpBefore = (await db.companySettings.findUniqueOrThrow({ where: { id: 1 }, select: { isPkp: true } })).isPkp;
  if (pkpBefore) await db.companySettings.update({ where: { id: 1 }, data: { isPkp: false } });
});

test.afterAll(async () => {
  try {
    if (pkpBefore) await db.companySettings.update({ where: { id: 1 }, data: { isPkp: true } });
    // jaring pengaman bila ada tes yang gagal di antara "tutup" dan "buka kembali": jangan wariskan buku terkunci ke spesifikasi lain (trigger memelihara tanggal kunci)
    const admin = await db.user.findUniqueOrThrow({ where: { email: "admin@trilogika.test" } });
    await db.accountingPeriod.updateMany({ where: { status: "CLOSED" }, data: { status: "OPEN", reopenedAt: new Date(), reopenedById: admin.id, reopenReason: "Pembersihan akhir uji E2E pengecualian integrasi" } });
    await db.$executeRawUnsafe("TRUNCATE TABLE api_clients CASCADE");
  } finally {
    await db.$disconnect();
  }
});

// ───────────────────────────── Pembantu ─────────────────────────────

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
type Creds = { keyId: string; secret: string };
interface Order { orderId: string; externalId: string; name: string; email: string; payload: Record<string, unknown> }

/** Permintaan bertanda tangan ke server SUNGGUHAN — badan yang ditandatangani = string yang dikirim. */
async function machine(request: APIRequestContext, c: Creds, method: "GET" | "POST", path: string, payload?: unknown, idem?: string): Promise<APIResponse> {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const headers = signedHeaders({ keyId: c.keyId, secret: c.secret, method, path, body });
  if (method === "POST") { headers["content-type"] = "application/json"; headers[HEADER.idempotency] = idem ?? `wp:${randomUUID()}`; }
  return request.fetch(path, { method, headers, ...(method === "POST" ? { data: body } : {}) });
}

/** Pembayaran DP Rp1.000.000 dari total Rp3.250.000 (harga 3.500.000 − diskon 250.000), dibayar pada `paidAt`. */
function order(label: string, paidAt: string): Order {
  const orderId = randomUUID();
  const name = `Peserta ${label} ${TAG}`;
  const email = `e2e-${label.toLowerCase()}-${TAG}@peserta.example`;
  return {
    orderId, externalId: `midtrans:${orderId}`, name, email,
    payload: {
      registration: {
        orderId, registeredAt: paidAt,
        participant: { name, email, phone: "08123456789", institution: "PT Uji E2E" },
        program: { id: 17, title: `Training of Trainers E2E ${TAG}`, scheduleId: 42, scheduleStart: "2027-02-15", scheduleEnd: "2027-02-19" },
        pricing: { programPrice: 3_500_000, discountAmount: 250_000, promoCode: "ALUMNI25", totalBill: 3_250_000 },
      },
      payment: {
        externalId: `midtrans:${orderId}`, kind: "dp", amount: 1_000_000, serviceFee: 4_440, grossAmount: 1_004_440, method: "bank_transfer", paidAt, source: "midtrans",
        midtrans: { orderId, transactionId: `trx-${orderId.slice(0, 8)}`, transactionStatus: "settlement" },
      },
    },
  };
}
const send = (request: APIRequestContext, c: Creds, o: Order, idem = `wp:${o.externalId}`) => machine(request, c, "POST", BASE, o.payload, idem);

const periodRow = (page: Page, key: string) => page.locator(`[data-testid="period-row"][data-period="${key}"]`);
const rowOf = (page: Page, name: string) => page.getByTestId("exception-row").filter({ hasText: name });

let creds: Creds = { keyId: "", secret: "" };
let clientId = "";
let acctId = "";
let monthKey = "";
let year = 0;
let month = 0;
let lastDay = "";
let A: Order, B: Order, C: Order; // A = diproses ulang (berhasil); B = ditandai selesai; C = dibiarkan OPEN untuk uji peran lalu pencabutan kredensial

// ───────────────────────────── Skenario ─────────────────────────────

test("siapkan: akun kas penerima + kredensial web (akun & go-live), bulan pembukuan pertama ditutup, tiga pembayaran peserta ditolak 409 BOOKS_CLOSED → tiga pengecualian OPEN dengan badan lengkap", async ({ page, browser, request }) => {
  await login(page, "finance");
  const periods = (await (await page.request.get("/api/finance/periods")).json()).data as { lockedThrough: string | null; periods: { key: string; year: number; month: number; start: string; end: string; canClose: boolean; state: string }[] };
  expect(periods.lockedThrough, "buku harus terbuka sebelum spesifikasi ini (finance.spec membuka kembali periodenya)").toBeNull();
  const first = periods.periods.at(-1)!; // bulan mulai pembukuan (paling tua)
  expect(first.canClose, `bulan ${first.key} harus dapat ditutup`).toBe(true);
  ({ key: monthKey, year, month } = first);
  lastDay = first.end;
  const goLive = addDays(first.start, 1);

  // Administrator: akun kas penerima (saldo awal tanggal 1 bulan itu, 0) + kredensial web ber-scope tulis & baca, akun & go-live diisi
  const actx = await browser.newContext();
  const ap = await actx.newPage();
  await login(ap, "admin");
  const coaId = await createClearingCoa(ap.request, `Midtrans (dalam penyelesaian) E2E ${TAG}`); // R7-F4 (T2-4): akun penampung wajib akun bagan aset lancar BARU khusus, bukan 1-1200 milik rekening bank
  const acct = await ap.request.post("/api/finance/cash-accounts", { headers: ORIGIN, data: { name: `Midtrans (dalam penyelesaian) E2E ${TAG}`, kind: "BANK", coaAccountId: coaId, openingBalance: 0, openingDate: first.start, isDefault: false } });
  expect(acct.status(), await acct.text()).toBe(201);
  acctId = (await acct.json()).data.id as string;
  // Akun penerima kredensial wajib akun penampung payment gateway (keputusan CEO #108): ditetapkan Administrator lewat API sebelum kredensial dibuat.
  const mark = await ap.request.post("/api/integration/clearing-accounts", { headers: ORIGIN, data: { cashAccountId: acctId } });
  expect(mark.status(), await mark.text()).toBe(201);
  const cl = await ap.request.post("/api/integration/clients", {
    headers: ORIGIN,
    data: { name: `Web utama E2E ${TAG}`, scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acctId, goLiveDate: goLive },
  });
  expect(cl.status(), await cl.text()).toBe(201);
  const created = (await cl.json()).data as { client: { id: string; keyId: string }; secret: string };
  clientId = created.client.id;
  creds = { keyId: created.client.keyId, secret: created.secret };
  await actx.close();

  // Finance: tutup bulan pembukuan pertama (peringatan lunak diakui, seperti di layar Tutup Buku)
  const checklist = (await (await page.request.get(`/api/finance/periods/checklist?year=${year}&month=${month}`)).json()).data as { closable: boolean; checks: { id: string; severity: string; ok: boolean }[] };
  expect(checklist.closable).toBe(true);
  const close = await page.request.post("/api/finance/periods/close", { headers: ORIGIN, data: { year, month, acknowledge: checklist.checks.filter((c) => c.severity === "SOFT" && !c.ok).map((c) => c.id), note: "Ditutup untuk uji E2E pengecualian integrasi" } });
  expect(close.status(), await close.text()).toBe(200);
  expect(((await (await page.request.get("/api/finance/periods")).json()).data as { lockedThrough: string }).lockedThrough).toBe(lastDay);

  // web utama mengirim tiga pembayaran terverifikasi bertanggal di bulan tertutup → semuanya ditolak karena buku ditutup
  const paidAt = `${lastDay}T12:00:00+07:00`;
  A = order("Alfa", paidAt); B = order("Beta", paidAt); C = order("Gama", paidAt);
  for (const o of [A, B, C]) {
    const r = await send(request, creds, o);
    expect(r.status(), await r.text()).toBe(409);
    const err = (await r.json()).error as { code: string; reason: string };
    expect([err.code, err.reason]).toEqual(["CONFLICT", "BOOKS_CLOSED"]);
  }

  // baris pengecualian: OPEN, alasan, percobaan 1, PAYLOAD LENGKAP tersimpan (agar "Proses ulang" dapat berjalan), tanpa invoice/pembayaran/pelanggan
  const events = await db.integrationEvent.findMany({ where: { clientId }, orderBy: { firstSeenAt: "asc" } });
  expect(events.map((e) => [e.orderId, e.status, e.reason, e.attempts])).toEqual([A, B, C].map((o) => [o.orderId, "OPEN", "BOOKS_CLOSED", 1]));
  expect(events[0]!.requestBody).toEqual(A.payload);
  expect(await db.invoice.count({ where: { externalSource: "web-utama", externalRef: { in: [A, B, C].map((o) => o.orderId) } } })).toBe(0);
  expect(await db.payment.count({ where: { externalSource: "web-utama", externalRef: { in: [A, B, C].map((o) => o.externalId) } } })).toBe(0);
  expect(await db.customer.count({ where: { externalSource: "web-utama", externalRef: { in: [A, B, C].map((o) => o.email) } } })).toBe(0);
  // tercatat di audit mesin (bukan hanya kotak masuk)
  expect(await db.auditLog.count({ where: { action: "integration.participant-payment.rejected", actorEmail: `api:${creds.keyId}` } })).toBe(3);
});

test("Finance: menu 'Pengecualian integrasi', lonceng menunjuk ke daftar, dan daftar memuat ketiga pengecualian dengan alasan & cara memperbaiki", async ({ page }) => {
  await login(page, "finance");
  const nav = page.getByRole("navigation", { name: "Menu utama" });
  await expect(nav.getByRole("link", { name: "Pengecualian integrasi" })).toBeVisible();

  const bell = page.getByTestId("bell");
  await bell.click();
  const menu = page.getByRole("menu", { name: "Notifikasi" });
  const item = menu.getByRole("menuitem", { name: /pengecualian integrasi menunggu penanganan/ });
  await expect(item).toContainText("3 pengecualian integrasi menunggu penanganan");
  await expect(item).toHaveAttribute("href", "/integration-exceptions?status=OPEN");
  await item.click();
  await expect(page).toHaveURL(/\/integration-exceptions\?status=OPEN/);

  await expect(page.getByRole("heading", { name: "Pengecualian integrasi", level: 1 })).toBeVisible();
  await expect(page.getByTestId("count-OPEN")).toHaveText("(3)");
  await expect(page.getByTestId("count-RESOLVED")).toHaveText("(0)");
  await expect(page.getByTestId("count-DISMISSED")).toHaveText("(0)");
  await expect(page.getByTestId("exception-row")).toHaveCount(3);
  for (const o of [A, B, C]) {
    const row = rowOf(page, o.name);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(o.email);
    await expect(row).toContainText(`Training of Trainers E2E ${TAG}`);
    await expect(row).toContainText("Buku periode sudah ditutup");
    await expect(row).toContainText("Buku sudah ditutup sampai");
    await expect(row).toContainText("Cara memperbaiki");
    await expect(row.getByTestId("exception-attempts")).toHaveText("1");
    await expect(row.getByTestId("reprocess-open")).toBeEnabled();
    await expect(row.getByTestId("resolve-open")).toBeVisible();
  }
  // data pribadi berlebih dan rahasia tidak tampil di daftar
  const body = await page.locator("main").innerText();
  for (const leak of ["08123456789", "PT Uji E2E", "ALUMNI25", `trx-${A.orderId.slice(0, 8)}`]) expect(body, leak).not.toContain(leak);

  // filter kata kunci & alasan
  await page.goto(`/integration-exceptions?status=OPEN&q=${encodeURIComponent(`Beta ${TAG}`)}`);
  await expect(page.getByTestId("exception-row")).toHaveCount(1);
  await expect(rowOf(page, B.name)).toHaveCount(1);
  await page.goto("/integration-exceptions?status=OPEN&reason=OVERPAYMENT");
  await expect(page.getByText("Tidak ada data pada filter ini")).toBeVisible();
});

test("Finance: 'Proses ulang' saat buku masih ditutup → gagal & alasan tampil, percobaan bertambah; buka kunci periode (Tutup Buku) → berhasil: invoice terbit, pembayaran tercatat, baris pindah ke 'Sudah diproses'", async ({ page, request }) => {
  await login(page, "finance");
  await page.goto("/integration-exceptions");
  const rowA = rowOf(page, A.name);
  await rowA.getByTestId("reprocess-open").click();
  const dlg = page.getByRole("dialog", { name: "Proses ulang pembayaran" });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId("reprocess-dialog")).toContainText("Alasan penolakan terakhir");
  await expect(dlg.getByTestId("reprocess-dialog")).toContainText("Buku periode sudah ditutup");
  await expect(dlg.getByTestId("reprocess-dialog")).toContainText("Buka kembali periode yang bersangkutan di halaman Tutup Buku");
  await dlg.getByTestId("reprocess-submit").click();
  await expect(dlg.getByTestId("reprocess-error")).toContainText("Belum berhasil (BOOKS_CLOSED)");
  await expect(dlg.getByTestId("reprocess-error")).toContainText("Buku sudah ditutup sampai");
  await dlg.getByRole("button", { name: "Tutup", exact: true }).last().click(); // tombol di footer (yang pertama = ikon silang di judul)
  await expect(dlg).toHaveCount(0);
  await expect(rowA.getByTestId("exception-attempts")).toHaveText("2"); // percobaan + 1; tetap OPEN
  await expect(page.getByTestId("count-OPEN")).toHaveText("(3)");
  const failed = await db.integrationEvent.findFirstOrThrow({ where: { orderId: A.orderId } });
  expect([failed.status, failed.attempts, failed.invoiceId]).toEqual(["OPEN", 2, null]);
  expect(await db.invoice.count({ where: { externalSource: "web-utama", externalRef: A.orderId } })).toBe(0);

  // Finance membuka kembali periode lewat halaman Tutup Buku (alasan wajib)
  await page.goto("/closing");
  const row = periodRow(page, monthKey);
  await expect(row).toHaveAttribute("data-state", "CLOSED");
  await row.getByRole("button", { name: "Buka kembali" }).click();
  const rd = page.getByRole("dialog", { name: /^Buka kembali / });
  await rd.getByLabel("Alasan").fill("Membuka untuk memproses ulang pembayaran peserta (uji E2E)");
  await rd.getByRole("button", { name: "Buka kembali" }).click();
  await expect(page.getByText(/dibuka kembali\.$/).first()).toBeVisible();
  await expect(row).toHaveAttribute("data-state", "REOPENED");
  expect(((await (await page.request.get("/api/finance/periods")).json()).data as { lockedThrough: string | null }).lockedThrough).toBeNull();

  // proses ulang kini berhasil
  await page.goto("/integration-exceptions");
  await rowOf(page, A.name).getByTestId("reprocess-open").click();
  const again = page.getByRole("dialog", { name: "Proses ulang pembayaran" });
  await again.getByTestId("reprocess-submit").click();
  await expect(page.getByText(/Pembayaran dicatat pada invoice .+; pengecualian selesai\./)).toBeVisible();
  await expect(again).toHaveCount(0);
  await expect(page.getByTestId("count-OPEN")).toHaveText("(2)");
  await expect(page.getByTestId("count-RESOLVED")).toHaveText("(1)");
  await expect(rowOf(page, A.name)).toHaveCount(0); // sudah pindah dari tab OPEN

  // invoice BENAR-BENAR terbit dan pembayaran tercatat di akun penerima oleh pengguna sistem kredensial
  const inv = await db.invoice.findFirstOrThrow({ where: { externalSource: "web-utama", externalRef: A.orderId } });
  expect([inv.status, inv.paymentStatus, Number(inv.totalAmount), Number(inv.paidAmount), Number(inv.balanceAmount)]).toEqual(["ISSUED", "PARTIALLY_PAID", 3_250_000, 1_000_000, 2_250_000]);
  expect(inv.number).toMatch(/\S/);
  expect(inv.invoiceDate.toISOString().slice(0, 10)).toBe(lastDay);
  const pays = await db.payment.findMany({ where: { invoiceId: inv.id } });
  expect(pays).toHaveLength(1);
  expect([pays[0]!.externalSource, pays[0]!.externalRef, pays[0]!.cashAccountId, Number(pays[0]!.amount), pays[0]!.isDownPayment, pays[0]!.proofFileId]).toEqual(["web-utama", A.externalId, acctId, 1_000_000, false, null]);
  const sys = await db.user.findUniqueOrThrow({ where: { id: pays[0]!.recordedById } });
  expect([sys.isSystem, sys.email]).toEqual([true, `api:${creds.keyId}`]);
  const cust = await db.customer.findFirstOrThrow({ where: { externalSource: "web-utama", externalRef: A.email } });
  expect([cust.name, cust.email, cust.isActive]).toEqual([A.name, A.email, true]);
  const ev = await db.integrationEvent.findFirstOrThrow({ where: { orderId: A.orderId }, include: { resolvedBy: true } });
  expect([ev.status, ev.resolution, ev.invoiceId, ev.resolvedBy?.email]).toEqual(["RESOLVED", "PROCESSED", inv.id, "finance@trilogika.test"]);

  // tab "Sudah diproses": baris dengan ringkasan penutupan & tautan ke invoice; tanpa tombol aksi
  await page.getByTestId("tab-RESOLVED").click();
  await expect(page).toHaveURL(/status=RESOLVED/);
  const done = rowOf(page, A.name);
  await expect(done).toHaveCount(1);
  await expect(done.getByTestId("exception-resolution")).toContainText("Diproses oleh");
  await expect(done.getByTestId("reprocess-open")).toHaveCount(0);
  await expect(done.getByTestId("resolve-open")).toHaveCount(0);
  await done.getByRole("link", { name: /^Invoice / }).click();
  await expect(page).toHaveURL(new RegExp(`/invoices/${inv.id}`));
  await expect(page.getByText(inv.number!).first()).toBeVisible();

  // peserta web yang dibuat alur ini muncul di Pelanggan → Sumber "Web utama" dengan lencana Web (tidak di daftar Manual bawaan)
  await page.goto(`/customers?q=${encodeURIComponent(A.email)}`);
  await expect(page.getByRole("link", { name: A.name })).toHaveCount(0);
  await page.goto(`/customers?source=web&q=${encodeURIComponent(A.email)}`);
  await expect(page.getByRole("link", { name: A.name })).toBeVisible();
  await expect(page.getByTestId("customer-web-badge")).toHaveText("Web");

  // sisi mesin: status & PDF terkini (INVOICE, sebagian) untuk web; kunci idempotensi lama memutar ulang galat lama, kunci baru (…:r2) → 200 tanpa pencatatan ganda
  const st = await machine(request, creds, "GET", `${BASE}/${A.orderId}`);
  expect(st.status(), await st.text()).toBe(200);
  expect((await st.json()).data.invoice).toMatchObject({ number: inv.number, status: "ISSUED", paymentStatus: "PARTIAL", documentType: "INVOICE", total: 3_250_000, paid: 1_000_000, balance: 2_250_000 });
  const pdf = await machine(request, creds, "GET", `${BASE}/${A.orderId}/pdf`);
  expect(pdf.status(), await pdf.text()).toBe(200);
  const pdfBody = (await pdf.json()).data as { documentType: string; paymentStatus: string; invoiceNumber: string; paidAsOf: number; contentBase64: string };
  expect([pdfBody.documentType, pdfBody.paymentStatus, pdfBody.invoiceNumber, pdfBody.paidAsOf]).toEqual(["INVOICE", "PARTIAL", inv.number, 1_000_000]);
  expect(Buffer.from(pdfBody.contentBase64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
  const replay = await send(request, creds, A); // kunci SAMA seperti kiriman pertama
  expect([replay.status(), replay.headers()["idempotent-replay"], (await replay.json()).error.reason]).toEqual([409, "true", "BOOKS_CLOSED"]);
  const resend = await send(request, creds, A, `wp:${A.externalId}:r2`);
  expect(resend.status(), await resend.text()).toBe(200);
  expect((await resend.json()).data.created).toMatchObject({ invoice: false, payment: false, customer: false });
  expect(await db.payment.count({ where: { externalRef: A.externalId } })).toBe(1);
});

test("Finance: 'Tandai selesai' wajib beralasan (≥ 5 karakter) → pengecualian pindah ke 'Ditandai selesai'; FMS tidak mencatat apa pun", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/integration-exceptions");
  await rowOf(page, B.name).getByTestId("resolve-open").click();
  const dlg = page.getByRole("dialog", { name: "Tandai selesai" });
  const submit = dlg.getByTestId("resolve-submit");
  await expect(submit).toBeDisabled(); // alasan kosong
  await dlg.getByLabel("Alasan").fill("abc");
  await expect(submit).toBeDisabled(); // < 5 karakter
  const reason = "Sudah dicatat manual pada invoice 00450; mutasi bank cocok (uji E2E)";
  await dlg.getByLabel("Alasan").fill(reason);
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByText("Pengecualian ditandai selesai. Tercatat di audit log.")).toBeVisible();
  await expect(dlg).toHaveCount(0);
  await expect(page.getByTestId("count-OPEN")).toHaveText("(1)"); // tinggal C
  await expect(page.getByTestId("count-RESOLVED")).toHaveText("(1)");
  await expect(page.getByTestId("count-DISMISSED")).toHaveText("(1)");

  await page.getByTestId("tab-DISMISSED").click();
  const row = rowOf(page, B.name);
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("exception-resolution")).toContainText("Ditandai selesai oleh");
  await expect(row.getByTestId("exception-resolution")).toContainText(reason);
  await expect(row.getByTestId("reprocess-open")).toHaveCount(0);

  const ev = await db.integrationEvent.findFirstOrThrow({ where: { orderId: B.orderId } });
  expect([ev.status, ev.resolution, ev.resolutionNote, ev.invoiceId]).toEqual(["DISMISSED", "DISMISSED", reason, null]);
  expect(await db.invoice.count({ where: { externalSource: "web-utama", externalRef: B.orderId } })).toBe(0);
  expect(await db.payment.count({ where: { externalSource: "web-utama", externalRef: B.externalId } })).toBe(0);
  // sudah tidak terbuka → aksi lanjutan ditolak server
  const list = (await (await page.request.get("/api/integration/exceptions?status=DISMISSED")).json()).data.items as { id: string; orderId: string }[];
  const idB = list.find((e) => e.orderId === B.orderId)!.id;
  const again = await page.request.post(`/api/integration/exceptions/${idB}/resolve`, { headers: ORIGIN, data: { reason: "Menandai dua kali (uji E2E)" } });
  expect([again.status(), (await again.json()).error.reason]).toEqual([409, "EXCEPTION_NOT_OPEN"]);
});

test("Staf: tanpa menu & tanpa butir lonceng; halaman 404; semua API pengecualian 403", async ({ page }) => {
  await login(page, "staff");
  await expect(page.getByRole("navigation", { name: "Menu utama" }).getByRole("link", { name: "Pengecualian integrasi" })).toHaveCount(0);
  await page.getByTestId("bell").click();
  await expect(page.getByRole("menu", { name: "Notifikasi" }).getByText(/pengecualian integrasi/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect((await page.goto("/integration-exceptions"))!.status()).toBe(404);
  expect((await page.goto("/integration-exceptions?status=OPEN"))!.status()).toBe(404);

  const idC = (await db.integrationEvent.findFirstOrThrow({ where: { orderId: C.orderId } })).id;
  expect((await page.request.get("/api/integration/exceptions")).status()).toBe(403);
  expect((await page.request.post(`/api/integration/exceptions/${idC}/reprocess`, { headers: ORIGIN, data: {} })).status()).toBe(403);
  expect((await page.request.post(`/api/integration/exceptions/${idC}/resolve`, { headers: ORIGIN, data: { reason: "Staf mencoba menutup (uji E2E)" } })).status()).toBe(403);
  expect((await db.integrationEvent.findUniqueOrThrow({ where: { id: idC } })).status).toBe("OPEN"); // tidak berubah
});

test("Administrator: melihat menu, lonceng, dan daftar (termasuk tab lain); semua tindakan Finance tercatat di audit log", async ({ page }) => {
  await login(page, "admin");
  await expect(page.getByRole("navigation", { name: "Menu utama" }).getByRole("link", { name: "Pengecualian integrasi" })).toBeVisible();
  await page.getByTestId("bell").click();
  await expect(page.getByRole("menu", { name: "Notifikasi" }).getByRole("menuitem", { name: /1 pengecualian integrasi menunggu penanganan/ })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/integration-exceptions");
  await expect(page.getByTestId("count-OPEN")).toHaveText("(1)");
  await expect(page.getByTestId("exception-row")).toHaveCount(1);
  await expect(rowOf(page, C.name)).toContainText("Buku periode sudah ditutup");
  await expect(rowOf(page, C.name).getByTestId("reprocess-open")).toBeEnabled();
  await page.getByTestId("tab-RESOLVED").click();
  await expect(rowOf(page, A.name)).toHaveCount(1);
  await page.getByTestId("tab-DISMISSED").click();
  await expect(rowOf(page, B.name)).toHaveCount(1);
  const api = (await (await page.request.get("/api/integration/exceptions")).json()).data as { total: number; counts: Record<string, number> };
  expect([api.total, api.counts.OPEN, api.counts.RESOLVED, api.counts.DISMISSED]).toEqual([3, 1, 1, 1]);

  const audit = await (await page.request.get("/api/audit-logs?action=integration.&pageSize=100")).text();
  for (const a of ["integration.participant-payment.rejected", "integration.exception.reprocess_failed", "integration.exception.reprocess", "integration.exception.dismiss", "integration.participant-payment.recorded"]) expect(audit, a).toContain(a);
  expect(audit).not.toContain(creds.secret);
});

test("Administrator mencabut kredensial: pengecualian OPEN-nya tidak dapat diproses ulang (tombol nonaktif, API 409), tetapi tetap dapat ditandai selesai", async ({ page }) => {
  await login(page, "admin");
  const revoke = await page.request.post(`/api/integration/clients/${clientId}/revoke`, { headers: ORIGIN, data: { reason: "Selesai uji E2E pengecualian integrasi" } });
  expect(revoke.status(), await revoke.text()).toBe(200);

  await page.goto("/integration-exceptions");
  const row = rowOf(page, C.name);
  await expect(row).toContainText("Kredensial sudah dicabut: tidak dapat diproses ulang.");
  await expect(row.getByTestId("reprocess-open")).toBeDisabled();
  await expect(row.getByTestId("resolve-open")).toBeEnabled();
  const idC = (await db.integrationEvent.findFirstOrThrow({ where: { orderId: C.orderId } })).id;
  const r = await page.request.post(`/api/integration/exceptions/${idC}/reprocess`, { headers: ORIGIN, data: {} });
  expect([r.status(), (await r.json()).error.reason]).toEqual([409, "CLIENT_REVOKED"]);
  expect((await db.integrationEvent.findUniqueOrThrow({ where: { id: idC } })).status).toBe("OPEN");

  // menutup pengecualian terakhir → lonceng bersih dari butir ini
  await row.getByTestId("resolve-open").click();
  const dlg = page.getByRole("dialog", { name: "Tandai selesai" });
  await dlg.getByLabel("Alasan").fill("Kredensial dicabut; pembayaran ditangani manual (uji E2E)");
  await dlg.getByTestId("resolve-submit").click();
  await expect(page.getByText("Pengecualian ditandai selesai. Tercatat di audit log.")).toBeVisible();
  await expect(page.getByTestId("count-OPEN")).toHaveText("(0)");
  await expect(page.getByText("Tidak ada pengecualian yang menunggu penanganan")).toBeVisible();
  await page.getByTestId("bell").click();
  await expect(page.getByRole("menu", { name: "Notifikasi" }).getByText(/pengecualian integrasi/)).toHaveCount(0);
});
