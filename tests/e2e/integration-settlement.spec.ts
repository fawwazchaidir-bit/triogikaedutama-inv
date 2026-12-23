import { expect, test, type APIRequestContext, type APIResponse, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { login, USERS } from "./helpers";
import { createClearingCoa } from "./clearing-coa";
import { worstContrast } from "./contrast";
import { HEADER, signedHeaders } from "../../src/lib/integration/signing";

/**
 * PENCOCOKAN SETTLEMENT MIDTRANS (R7-C2 bagian 2; keputusan #113, #107(1), #117) pada build produksi, dari sisi Administrator (pelaksana), Finance Manager (cadangan) dan Staf.
 *
 * Alur yang dibuktikan: tiga pembayaran peserta dari web (panggilan mesin bertanda tangan HMAC sungguhan, seperti integration-exceptions.spec) → halaman "Pencocokan settlement"
 * → unggah CSV SINTETIS (bukan berkas nyata Midtrans) → PRATINJAU (cocok / selisih / tak dikenal / baris ditolak) → konfirmasi → hasil tercatat → daftar berfilter dengan umur →
 * detail selisih → riwayat impor + rincian → berkas yang sama ditolak → berkas koreksi membalik SELISIH → COCOK (perlu dikonfirmasi) → lonceng → izin.
 *
 * CATATAN TINJAUAN (R7-E8; keputusan #121): pembayaran keempat (O4) ditinjau lewat dialog (alasan ≥ 5 karakter) → badge "Ditinjau", tab tetap menampilkan semuanya, lonceng turun tepat 1;
 * laporan yang mengubah keadaannya membuka kembali (lonceng "selisih belum ditinjau" menyala lagi), ditinjau lagi oleh Administrator, lalu dikoreksi menjadi COCOK (tidak ada selisih tersisa).
 * Kontras teks halaman dan dialog diperiksa pada tema terang dan gelap.
 *
 * Penutupan (hygiene): kredensial & turunannya dikosongkan (TRUNCATE api_clients CASCADE, seperti integration-exceptions.spec; `integration.spec.ts` berjalan sesudahnya dan
 * mensyaratkan daftar kredensial kosong). Selisih yang dibuat spesifikasi ini DIKOREKSI di tengah skenario (SELISIH → COCOK), jadi tidak ada temuan "selisih settlement" tersisa
 * untuk spesifikasi pemeriksaan pembayaran. Invoice/pembayaran/baris pencocokan web yang dihasilkan sengaja dibiarkan (data sah; seluruh E2E berbagi satu DB).
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const BASE = "/api/integration/v1/participant-payments";
const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
const TAG = randomUUID().slice(0, 6).toUpperCase();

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
    await db.$executeRawUnsafe("TRUNCATE TABLE api_clients CASCADE");
  } finally {
    await db.$disconnect();
  }
});

// ───────────────────────────── Pembantu ─────────────────────────────

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
type Creds = { keyId: string; secret: string };

async function machine(request: APIRequestContext, c: Creds, payload: unknown): Promise<APIResponse> {
  const body = JSON.stringify(payload);
  const headers = signedHeaders({ keyId: c.keyId, secret: c.secret, method: "POST", path: BASE, body });
  headers["content-type"] = "application/json";
  headers[HEADER.idempotency] = `wp:${randomUUID()}`;
  return request.fetch(BASE, { method: "POST", headers, data: body });
}

/** Pembayaran DP Rp1.000.000 + biaya layanan Rp4.440 = bruto Rp1.004.440; `mid` = order id Midtrans yang dikirim web (sasaran pencocokan). */
function order(label: string, paidAt: string) {
  const orderId = randomUUID();
  const mid = `E2E-${TAG}-${label}`;
  const trx = `trx-${mid.toLowerCase()}`;
  return {
    orderId, mid, trx, name: `Peserta ${label} ${TAG}`,
    payload: {
      registration: {
        orderId, registeredAt: paidAt,
        participant: { name: `Peserta ${label} ${TAG}`, email: `e2e-set-${label.toLowerCase()}-${TAG.toLowerCase()}@peserta.example`, phone: "08123456789", institution: "PT Uji E2E" },
        program: { id: 17, title: `Training of Trainers E2E ${TAG}`, scheduleId: 42, scheduleStart: "2027-02-15", scheduleEnd: "2027-02-19" },
        pricing: { programPrice: 3_500_000, discountAmount: 250_000, promoCode: "ALUMNI25", totalBill: 3_250_000 },
      },
      payment: {
        externalId: `midtrans:${orderId}`, kind: "dp", amount: 1_000_000, serviceFee: 4_440, grossAmount: 1_004_440, method: "bank_transfer", paidAt, source: "midtrans",
        midtrans: { orderId: mid, transactionId: trx, transactionStatus: "settlement" },
      },
    },
  };
}

const HEADER_ROW = "Order ID,Transaction ID,Payment Type,Settlement Time,Gross Amount,Status";
const line = (mid: string, trx: string, gross: string, status = "settlement") => `${mid},${trx},bank_transfer,2027-02-02 03:00:00,${gross},${status}`;
const upload = (page: Page, name: string, text: string) => page.getByTestId("settlement-file").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text, "utf8") });
const matchRow = (page: Page, mid: string) => page.locator(`[data-testid="match-row"][data-order="${mid}"]`);

let creds: Creds = { keyId: "", secret: "" };
let O1: ReturnType<typeof order>, O2: ReturnType<typeof order>, O3: ReturnType<typeof order>, O4: ReturnType<typeof order>;
let stalePaidAt = "";
let reportV1 = "";

// ───────────────────────────── Skenario ─────────────────────────────

test("siapkan: akun penampung Midtrans + kredensial web, tiga pembayaran peserta diterima (201) dan masing-masing mendapat baris pencocokan BELUM_DICOCOKKAN", async ({ page, browser, request }) => {
  await login(page, "finance");
  const periods = (await (await page.request.get("/api/finance/periods")).json()).data as { lockedThrough: string | null; periods: { key: string; start: string; end: string }[] };
  expect(periods.lockedThrough, "buku harus terbuka sebelum spesifikasi ini").toBeNull();
  const first = periods.periods.at(-1)!; // bulan mulai pembukuan (paling tua)
  const goLive = addDays(first.start, 1);
  const paidAt = `${addDays(first.start, 3)}T12:00:00+07:00`; // jauh di masa lalu: umur >> 2 hari (tampil "Terlambat")

  const actx = await browser.newContext();
  const ap = await actx.newPage();
  await login(ap, "admin");
  const coaId = await createClearingCoa(ap.request, `Midtrans (dalam penyelesaian) E2E-SET ${TAG}`); // R7-F4 (T2-4): akun penampung wajib akun bagan aset lancar BARU khusus, bukan 1-1200 milik rekening bank
  const acct = await ap.request.post("/api/finance/cash-accounts", { headers: ORIGIN, data: { name: `Midtrans (dalam penyelesaian) E2E-SET ${TAG}`, kind: "BANK", coaAccountId: coaId, openingBalance: 0, openingDate: first.start, isDefault: false } });
  expect(acct.status(), await acct.text()).toBe(201);
  const acctId = (await acct.json()).data.id as string;
  const mark = await ap.request.post("/api/integration/clearing-accounts", { headers: ORIGIN, data: { cashAccountId: acctId } });
  expect(mark.status(), await mark.text()).toBe(201);
  const cl = await ap.request.post("/api/integration/clients", {
    headers: ORIGIN, data: { name: `Web utama E2E-SET ${TAG}`, scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acctId, goLiveDate: goLive },
  });
  expect(cl.status(), await cl.text()).toBe(201);
  const created = (await cl.json()).data as { client: { keyId: string }; secret: string };
  creds = { keyId: created.client.keyId, secret: created.secret };
  await actx.close();

  stalePaidAt = paidAt;
  O1 = order("1", paidAt); O2 = order("2", paidAt); O3 = order("3", paidAt);
  for (const o of [O1, O2, O3]) {
    const r = await machine(request, creds, o.payload);
    expect(r.status(), await r.text()).toBe(201);
  }
  const rows = await db.integrationSettlementMatch.findMany({ where: { midtransOrderId: { in: [O1.mid, O2.mid, O3.mid] } }, orderBy: { midtransOrderId: "asc" } });
  expect(rows.map((r) => [r.midtransOrderId, r.status, Number(r.expectedAmount)])).toEqual([[O1.mid, "BELUM_DICOCOKKAN", 1_004_440], [O2.mid, "BELUM_DICOCOKKAN", 1_004_440], [O3.mid, "BELUM_DICOCOKKAN", 1_004_440]]);
});

test("Administrator: menu 'Pencocokan settlement', halaman termuat, ketiga pembayaran web tampil BELUM dicocokkan dengan umur dan penanda Terlambat", async ({ page }) => {
  await login(page, "admin");
  const nav = page.getByRole("navigation", { name: "Menu utama" });
  await expect(nav.getByRole("link", { name: "Pencocokan settlement" })).toBeVisible();
  await nav.getByRole("link", { name: "Pencocokan settlement" }).click();
  await expect(page).toHaveURL(/\/integration-settlement/);
  await expect(page.getByRole("heading", { name: "Pencocokan settlement Midtrans", level: 1 })).toBeVisible();
  await expect(page.getByTestId("settlement-import-open")).toBeVisible();
  await page.goto(`/integration-settlement?tab=BELUM_DICOCOKKAN&q=${encodeURIComponent(`E2E-${TAG}`)}`);
  await expect(page.getByTestId("match-row")).toHaveCount(3);
  for (const o of [O1, O2, O3]) {
    const row = matchRow(page, o.mid);
    await expect(row).toContainText("Belum dicocokkan");
    await expect(row).toContainText("Rp 1.004.440");
    await expect(row).toContainText("Terlambat"); // dibayar berbulan-bulan lalu (> 2 hari)
    expect(Number(await row.getByTestId("match-age").getAttribute("data-days"))).toBeGreaterThan(2);
  }
  // keadaan nyata di DB: belum ada bukti apa pun
  expect(await db.integrationSettlementBatch.count()).toBe(0);
});

test("Administrator: unggah CSV → PRATINJAU (cocok/selisih/tak dikenal/ditolak; belum menyimpan) → konfirmasi → hasil tercatat; berkas yang sama ditolak", async ({ page }) => {
  reportV1 = [
    HEADER_ROW,
    line(O1.mid, O1.trx, "1004440.00"),            // COCOK
    line(O2.mid, O2.trx, "1000000.00"),            // SELISIH: nominal berbeda (−Rp4.440)
    line(`E2E-${TAG}-9`, "trx-tak-dikenal", "500000.00"), // tak dikenal (informasi)
    line(`E2E-${TAG}-X`, "trx-rusak", "bukan-angka"),     // baris ditolak
  ].join("\n");
  await login(page, "admin");
  await page.goto("/integration-settlement");
  const batchesBefore = await db.integrationSettlementBatch.count();
  await page.getByTestId("settlement-import-open").click();
  const dlg = page.getByRole("dialog", { name: "Impor laporan settlement Midtrans" });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId("settlement-import-btn")).toBeDisabled(); // belum ada pratinjau
  await expect(dlg.getByTestId("settlement-preview-btn")).toBeDisabled(); // belum ada isi
  await upload(page, "settlement-uji-v1.csv", reportV1);
  await dlg.getByTestId("settlement-preview-btn").click();

  const prev = dlg.getByTestId("settlement-preview");
  await expect(prev).toBeVisible();
  await expect(prev.getByTestId("count-rows")).toHaveText("3"); // 3 baris sah (1 ditolak)
  await expect(prev.getByTestId("count-matched")).toHaveText("1");
  await expect(prev.getByTestId("count-mismatch")).toHaveText("1");
  await expect(prev.getByTestId("count-unknown")).toHaveText("1");
  await expect(prev.getByTestId("count-errors")).toHaveText("1");
  await expect(prev.getByTestId("count-changed")).toHaveText("0");
  await expect(prev).toContainText("1 baris ditolak");
  await expect(prev).toContainText("Nominal berbeda");
  await expect(prev).toContainText("Tak dikenal (informasi)");
  await expect(prev.locator(`[data-testid="settlement-row"][data-outcome="COCOK"]`)).toContainText(O1.mid);
  await expect(prev.locator(`[data-testid="settlement-row"][data-outcome="SELISIH"]`)).toContainText(O2.mid);
  await expect(prev.locator(`[data-testid="settlement-row"][data-outcome="TAK_DIKENAL"]`)).toContainText(`E2E-${TAG}-9`);
  await expect(dlg.getByTestId("settlement-import-btn")).toBeEnabled();
  // PRATINJAU tidak menyimpan apa pun
  expect(await db.integrationSettlementBatch.count()).toBe(batchesBefore);
  expect((await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O1.mid } })).status).toBe("BELUM_DICOCOKKAN");

  await dlg.getByTestId("settlement-import-btn").click();
  await expect(dlg.getByTestId("settlement-imported")).toContainText("settlement-uji-v1.csv");
  const result = dlg.getByTestId("settlement-result");
  await expect(result.getByTestId("count-matched")).toHaveText("1");
  await expect(result.getByTestId("count-mismatch")).toHaveText("1");
  await expect(dlg.getByTestId("settlement-result-link")).toBeVisible();
  // tersimpan di DB: status, alasan, audit
  const m1 = await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O1.mid } });
  const m2 = await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O2.mid } });
  const m3 = await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O3.mid } });
  expect([m1.status, m2.status, m2.reasonCode, Number(m2.reportAmount), m3.status]).toEqual(["COCOK", "SELISIH", "NOMINAL_BERBEDA", 1_000_000, "BELUM_DICOCOKKAN"]);
  expect(await db.integrationSettlementBatch.count()).toBe(batchesBefore + 1);
  expect(await db.auditLog.count({ where: { action: "integration.settlement.import", summary: { contains: "settlement-uji-v1.csv" } } })).toBe(1);
  await dlg.getByTestId("settlement-done").click();
  await expect(dlg).toHaveCount(0);

  // berkas yang sama persis: ditandai sejak pratinjau dan tidak dapat diimpor lagi
  await page.getByTestId("settlement-import-open").click();
  const again = page.getByRole("dialog", { name: "Impor laporan settlement Midtrans" });
  await upload(page, "salinan-berkas-sama.csv", reportV1);
  await again.getByTestId("settlement-preview-btn").click();
  await expect(again.getByTestId("settlement-already")).toContainText("sudah pernah diimpor");
  await expect(again.getByTestId("settlement-import-btn")).toBeDisabled();
  await again.getByRole("button", { name: "Batal" }).click();
  await expect(again).toHaveCount(0);
  expect(await db.integrationSettlementBatch.count()).toBe(batchesBefore + 1);
});

test("Administrator: daftar menurut status — Cocok, Selisih (detail alasan & tindak lanjut), Belum dicocokkan (masih terlambat); ringkasan dan riwayat impor + rincian per baris", async ({ page }) => {
  await login(page, "admin");
  const q = encodeURIComponent(`E2E-${TAG}`);
  await page.goto(`/integration-settlement?tab=COCOK&q=${q}`);
  await expect(page.getByTestId("match-row")).toHaveCount(1);
  await expect(matchRow(page, O1.mid)).toContainText("Cocok");
  await expect(matchRow(page, O1.mid).getByTestId("match-cocok-info")).toContainText("laporan Rp 1.004.440");

  await page.goto(`/integration-settlement?tab=SELISIH&q=${q}`);
  const sel = matchRow(page, O2.mid);
  await expect(sel).toHaveCount(1);
  await expect(sel.getByTestId("match-selisih-detail")).toContainText("Nominal berbeda");
  await expect(sel.getByTestId("match-reason-detail")).toContainText("Nominal di laporan Rp1.000.000, nominal yang dicharge menurut web Rp1.004.440, selisih Rp-4.440");
  await expect(sel).toContainText("Tindak lanjut:");

  await page.goto(`/integration-settlement?tab=BELUM_DICOCOKKAN&q=${q}`);
  await expect(page.getByTestId("match-row")).toHaveCount(1);
  await expect(matchRow(page, O3.mid)).toContainText("Terlambat");
  await expect(page.getByTestId("sum-selisih")).not.toHaveText("0");

  await page.goto("/integration-settlement?tab=RIWAYAT");
  const batch = page.getByTestId("batch-row").filter({ hasText: "settlement-uji-v1.csv" });
  await expect(batch).toHaveCount(1);
  await batch.getByTestId("batch-link").click();
  await expect(page.getByRole("heading", { name: "Impor settlement-uji-v1.csv", level: 1 })).toBeVisible();
  await expect(page.getByTestId("settlement-row")).toHaveCount(3);
  await page.getByTestId("outcome-SELISIH").click();
  await expect(page.getByTestId("settlement-row")).toHaveCount(1);
  await expect(page.getByTestId("settlement-row")).toContainText(O2.mid);
});

test("Administrator: berkas koreksi membalik SELISIH → COCOK — pratinjau menandai pembalikan dan menuntut konfirmasi; setelah impor tidak ada selisih tersisa", async ({ page }) => {
  const reportV2 = [HEADER_ROW, line(O2.mid, O2.trx, "1004440.00")].join("\n");
  await login(page, "admin");
  await page.goto("/integration-settlement");
  await page.getByTestId("settlement-import-open").click();
  const dlg = page.getByRole("dialog", { name: "Impor laporan settlement Midtrans" });
  await dlg.getByTestId("settlement-text").fill(reportV2); // tempel isi (tanpa berkas)
  await dlg.getByTestId("settlement-preview-btn").click();
  const prev = dlg.getByTestId("settlement-preview");
  await expect(prev.getByTestId("count-changed")).toHaveText("1");
  await expect(prev.getByTestId("settlement-change")).toHaveAttribute("data-change", "CHANGED_TO_COCOK");
  await expect(prev).toContainText("DIBALIK: selisih → cocok");
  await expect(dlg.getByTestId("settlement-import-btn")).toBeDisabled(); // butuh konfirmasi pembalikan
  await dlg.getByTestId("settlement-ack").check();
  await expect(dlg.getByTestId("settlement-import-btn")).toBeEnabled();
  await dlg.getByTestId("settlement-import-btn").click();
  await expect(dlg.getByTestId("settlement-imported")).toBeVisible();
  await dlg.getByTestId("settlement-done").click();
  const m2 = await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O2.mid } });
  expect([m2.status, m2.reasonCode]).toEqual(["COCOK", null]);
  expect(await db.auditLog.count({ where: { action: "integration.settlement.status-changed" } })).toBe(1); // pembalikan keputusan tercatat, tidak diam-diam
  expect(await db.integrationSettlementMatch.count({ where: { status: "SELISIH" } })).toBe(0);
});

test("Finance Manager (cadangan, #117): halaman terbuka; lonceng memuat 'pembayaran web belum dicocokkan lebih dari 2 hari' dan menuju daftar terlambat", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/dashboard");
  await page.getByTestId("bell").click();
  const menu = page.getByRole("menu", { name: "Notifikasi" });
  const item = menu.getByRole("menuitem", { name: /pembayaran web belum dicocokkan lebih dari 2 hari/ });
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute("href", "/integration-settlement?tab=BELUM_DICOCOKKAN&stale=1");
  await expect(menu.getByRole("menuitem", { name: /selisih settlement belum ditinjau/ })).toHaveCount(0); // tidak ada selisih tersisa
  await item.click();
  await expect(page).toHaveURL(/\/integration-settlement\?tab=BELUM_DICOCOKKAN&stale=1/);
  await expect(page.getByRole("heading", { name: "Pencocokan settlement Midtrans", level: 1 })).toBeVisible();
  await expect(page.getByTestId("settlement-import-open")).toBeVisible();
});

/** Jumlah pada butir lonceng settlement (0 bila butirnya tidak tampil). */
async function settlementBell(page: Page, pattern: RegExp): Promise<number> {
  await page.goto("/dashboard");
  await page.getByTestId("bell").click();
  const item = page.getByRole("menu", { name: "Notifikasi" }).getByRole("menuitem", { name: pattern });
  if ((await item.count()) === 0) return 0;
  return Number(/^\s*(\d+)/.exec(await item.first().innerText())![1]);
}
const UNMATCHED_BELL = /pembayaran web belum dicocokkan lebih dari 2 hari/;
const MISMATCH_BELL = /selisih settlement belum ditinjau/;
const REVIEW_DIALOG = { name: "Tinjau pembayaran web" };

test("Finance Manager meninjau pembayaran belum dicocokkan lewat dialog (alasan ≥ 5 karakter): badge Ditinjau, tab tetap menampilkan semuanya, lonceng turun tepat 1, audit tercatat", async ({ page, request }) => {
  O4 = order("4", stalePaidAt);
  const posted = await machine(request, creds, O4.payload);
  expect(posted.status(), await posted.text()).toBe(201);
  const me = await db.user.findFirstOrThrow({ where: { email: USERS.finance } });
  await login(page, "finance");
  const before = await settlementBell(page, UNMATCHED_BELL);
  expect(before).toBeGreaterThanOrEqual(2); // O3 dan O4 (belum dicocokkan berbulan-bulan, belum ditinjau)

  await page.goto(`/integration-settlement?tab=BELUM_DICOCOKKAN&q=${encodeURIComponent(`E2E-${TAG}`)}`);
  await expect(page.getByTestId("match-row")).toHaveCount(2); // O3 dan O4
  const row = matchRow(page, O4.mid);
  await expect(row).toHaveAttribute("data-status", "BELUM_DICOCOKKAN");
  await expect(row.getByTestId("match-review")).toHaveAttribute("data-reviewed", "0");
  await expect(row).toContainText("Belum ditinjau");
  await expect(page.getByTestId("sum-stale-unreviewed")).toContainText(/\d+ belum ditinjau \(angka lonceng\)/);

  await row.getByTestId("review-open").click();
  const dlg = page.getByRole("dialog", REVIEW_DIALOG);
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId("review-state")).toHaveText("Belum dicocokkan");
  await expect(dlg).toContainText("tidak mengubah"); // penjelasan: status, invoice, pembayaran, dan buku tidak berubah
  await expect(dlg.getByTestId("review-submit")).toBeDisabled(); // belum ada alasan
  await dlg.getByTestId("review-reason").fill("abcd");
  await expect(dlg.getByTestId("review-submit")).toBeDisabled(); // 4 karakter belum cukup
  await dlg.getByTestId("review-reason").fill("Dicek di dashboard Midtrans: transaksi belum cair, menunggu H+2");
  await expect(dlg.getByTestId("review-submit")).toBeEnabled();
  await dlg.getByTestId("review-submit").click();
  await expect(dlg).toHaveCount(0);

  // badge, pelaku, alasan; baris tetap di tab (tab menampilkan semuanya) dengan statusnya yang sama
  await expect(page.getByTestId("match-row")).toHaveCount(2);
  const after = matchRow(page, O4.mid);
  await expect(after.getByTestId("match-review")).toHaveAttribute("data-reviewed", "1");
  await expect(after.getByTestId("match-review-badge")).toContainText(`Ditinjau oleh ${me.name}`);
  await expect(after.getByTestId("match-review-reason")).toContainText("transaksi belum cair, menunggu H+2");
  await expect(after).toContainText("Belum dicocokkan");
  await expect(after).toContainText("Terlambat"); // ditinjau tidak berarti tidak terlambat
  await expect(after.getByTestId("review-open")).toHaveText("Tambah catatan");
  await expect(after.getByTestId("match-review-history")).toContainText("Riwayat tinjauan (1)");
  await expect(matchRow(page, O3.mid).getByTestId("match-review")).toHaveAttribute("data-reviewed", "0"); // O3 tidak ikut tertutup
  // saringan Tinjauan
  await page.goto(`/integration-settlement?tab=BELUM_DICOCOKKAN&review=belum&q=${encodeURIComponent(`E2E-${TAG}`)}`);
  await expect(page.getByTestId("match-row")).toHaveCount(1);
  await expect(matchRow(page, O3.mid)).toHaveCount(1);
  await page.goto(`/integration-settlement?tab=BELUM_DICOCOKKAN&review=sudah&q=${encodeURIComponent(`E2E-${TAG}`)}`);
  await expect(page.getByTestId("match-row")).toHaveCount(1);
  await expect(matchRow(page, O4.mid)).toHaveCount(1);

  // keadaan di basis data: satu catatan, status pencocokan TIDAK berubah, audit atas nama Finance Manager
  const m4 = await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O4.mid } });
  expect(m4.status).toBe("BELUM_DICOCOKKAN");
  const rv = await db.integrationSettlementReview.findMany({ where: { paymentId: m4.paymentId } });
  expect(rv.map((r) => [r.seq, r.status, r.reasonAtReview, r.batchIdAtReview, r.reviewedById, r.reason.startsWith("Dicek di dashboard")])).toEqual([[1, "REVIEWED", "BELUM_DICOCOKKAN", null, me.id, true]]);
  expect(await db.auditLog.count({ where: { action: "integration.settlement.review", entityId: m4.paymentId, actorId: me.id } })).toBe(1);
  // lonceng turun tepat 1 (hanya O3 yang tersisa dari keduanya)
  expect(await settlementBell(page, UNMATCHED_BELL)).toBe(before - 1);
});

for (const t of ["light", "dark"] as const) {
  test(`tema ${t}: halaman Pencocokan settlement (baris ditinjau dan belum, badge, tombol) dan dialog catatan tinjauan terbaca (kontras ≥ 3:1)`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: t });
    await login(page, "finance");
    const setTheme = async () => { await page.evaluate((v) => document.documentElement.setAttribute("data-theme", v), t); await page.waitForTimeout(250); };
    await page.goto(`/integration-settlement?tab=BELUM_DICOCOKKAN&q=${encodeURIComponent(`E2E-${TAG}`)}`);
    await setTheme();
    await expect(page.getByTestId("match-review")).toHaveCount(2); // satu ditinjau (O4), satu belum (O3): kedua keadaan tampil
    await matchRow(page, O4.mid).getByTestId("match-review-history").locator("summary").click(); // riwayat terbuka agar ikut diukur
    const worstPage = await worstContrast(page, "main");
    expect(worstPage?.ratio ?? 99, `halaman (${t}): teks "${worstPage?.text}" kontras terendah`).toBeGreaterThan(3);
    await matchRow(page, O3.mid).getByTestId("review-open").click();
    const dlg = page.getByRole("dialog", REVIEW_DIALOG);
    await expect(dlg).toBeVisible();
    await dlg.getByTestId("review-reason").fill("Teks uji kontras");
    await page.waitForTimeout(250);
    const worstDialog = await worstContrast(page, "dialog[open]");
    expect(worstDialog?.ratio ?? 99, `dialog (${t}): teks "${worstDialog?.text}" kontras terendah`).toBeGreaterThan(3);
    await dlg.getByRole("button", { name: "Batal" }).click();
    await expect(dlg).toHaveCount(0);
  });
}

test("Administrator: laporan yang mengubah keadaan membuka kembali (lonceng 'selisih belum ditinjau' menyala), ditinjau lagi; koreksi menjadikannya COCOK dan tidak ada selisih tersisa", async ({ page }) => {
  await login(page, "admin");
  const me = await db.user.findFirstOrThrow({ where: { email: USERS.admin } });
  const importText = async (text: string, ack = false) => {
    await page.goto("/integration-settlement");
    await page.getByTestId("settlement-import-open").click();
    const dlg = page.getByRole("dialog", { name: "Impor laporan settlement Midtrans" });
    await dlg.getByTestId("settlement-text").fill(text);
    await dlg.getByTestId("settlement-preview-btn").click();
    await expect(dlg.getByTestId("settlement-preview")).toBeVisible();
    if (ack) await dlg.getByTestId("settlement-ack").check();
    await dlg.getByTestId("settlement-import-btn").click();
    await expect(dlg.getByTestId("settlement-imported")).toBeVisible();
    await dlg.getByTestId("settlement-done").click();
  };
  expect(await settlementBell(page, MISMATCH_BELL)).toBe(0);
  // O4 (belum dicocokkan, SUDAH ditinjau) muncul di laporan dengan nominal salah → keadaannya berubah: SELISIH, belum ditinjau
  await importText([HEADER_ROW, line(O4.mid, O4.trx, "1000000.00")].join("\n"));
  const m4 = await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O4.mid } });
  expect([m4.status, m4.reasonCode]).toEqual(["SELISIH", "NOMINAL_BERBEDA"]);
  expect(await settlementBell(page, MISMATCH_BELL)).toBe(1);
  await page.goto(`/integration-settlement?tab=SELISIH&q=${encodeURIComponent(`E2E-${TAG}`)}`);
  const row = matchRow(page, O4.mid);
  await expect(row.getByTestId("match-review")).toHaveAttribute("data-reviewed", "0");
  await expect(row).toContainText("Nominal berbeda"); // alasan selisih tetap tampil
  await expect(row.getByTestId("match-review-none")).toContainText("catatan sebelumnya tidak berlaku lagi");
  await row.getByTestId("match-review-history").locator("summary").click();
  await expect(row.getByTestId("match-review-entry")).toHaveCount(1);
  await expect(row.getByTestId("match-review-entry")).toHaveAttribute("data-current", "0");
  await expect(row.getByTestId("match-review-entry")).toContainText("tidak berlaku lagi: keadaan berubah");

  // Administrator meninjau selisihnya; selisih tetap tercatat dan tampil
  await row.getByTestId("review-open").click();
  const dlg = page.getByRole("dialog", REVIEW_DIALOG);
  await expect(dlg.getByTestId("review-state")).toHaveText("Nominal berbeda");
  await dlg.getByTestId("review-reason").fill("Selisih Rp4.440 = biaya layanan; dibereskan Finance saat pencairan");
  await dlg.getByTestId("review-submit").click();
  await expect(dlg).toHaveCount(0);
  const done = matchRow(page, O4.mid);
  await expect(done.getByTestId("match-review-badge")).toContainText(`Ditinjau oleh ${me.name}`);
  await expect(done).toContainText("Nominal berbeda");
  await expect(done.getByTestId("match-review-history")).toContainText("Riwayat tinjauan (2)");
  expect(await settlementBell(page, MISMATCH_BELL)).toBe(0); // ditinjau → hilang dari lonceng; status SELISIH tidak berubah
  expect((await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O4.mid } })).status).toBe("SELISIH");
  const rv = await db.integrationSettlementReview.findMany({ where: { paymentId: m4.paymentId }, orderBy: { seq: "asc" } });
  expect(rv.map((r) => [r.seq, r.reasonAtReview, r.reviewedById === me.id])).toEqual([[1, "BELUM_DICOCOKKAN", false], [2, "NOMINAL_BERBEDA", true]]);
  expect(await db.auditLog.count({ where: { action: "integration.settlement.review", entityId: m4.paymentId } })).toBe(2);

  // berkas koreksi (pembalikan: perlu konfirmasi) → COCOK: tidak ada selisih tersisa; baris COCOK tidak dapat ditinjau
  await importText([HEADER_ROW, line(O4.mid, O4.trx, "1004440.00")].join("\n"), true);
  expect((await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O4.mid } })).status).toBe("COCOK");
  expect(await db.integrationSettlementMatch.count({ where: { status: "SELISIH" } })).toBe(0);
  await page.goto(`/integration-settlement?tab=COCOK&q=${encodeURIComponent(O4.mid)}`);
  await expect(matchRow(page, O4.mid)).toHaveCount(1);
  await expect(matchRow(page, O4.mid).getByTestId("review-open")).toHaveCount(0);
  expect(await settlementBell(page, MISMATCH_BELL)).toBe(0);
});

test("Staf Administrasi Keuangan: tidak ada menu, halaman 404, API 403, dan tidak ada butir lonceng settlement", async ({ page }) => {
  await login(page, "staff");
  await expect(page.getByRole("navigation", { name: "Menu utama" }).getByRole("link", { name: "Pencocokan settlement" })).toHaveCount(0);
  expect((await page.goto("/integration-settlement"))!.status()).toBe(404);
  expect((await page.goto("/integration-settlement/imports/00000000-0000-4000-8000-000000000000"))!.status()).toBe(404);
  expect((await page.request.get("/api/integration/settlement/matches")).status()).toBe(403);
  expect((await page.request.post("/api/integration/settlement/preview", { headers: ORIGIN, data: { fileName: "x.csv", text: "a" } })).status()).toBe(403);
  const o3 = await db.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: O3.mid } }); // R7-E8: catatan tinjauan hanya Administrator / Finance Manager
  const before = await db.integrationSettlementReview.count();
  expect((await page.request.post(`/api/integration/settlement/matches/${o3.paymentId}/review`, { headers: ORIGIN, data: { reason: "Staf tidak berizin", reasonAtReview: "BELUM_DICOCOKKAN" } })).status()).toBe(403);
  expect(await db.integrationSettlementReview.count()).toBe(before);
  await page.goto("/payments");
  await page.getByTestId("bell").click();
  await expect(page.getByRole("menu", { name: "Notifikasi" }).getByRole("menuitem", { name: /settlement/ })).toHaveCount(0);
});
