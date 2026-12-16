import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { login, moneyAccounts, withProgramPeriod } from "./helpers";

/**
 * PENANDAAN "DATA UJI — SUDAH DIPERIKSA" pada build produksi (kasus invoice 00434): tombol hanya pada transaksi yang memenuhi syarat; dialog menampilkan fakta + syarat + pernyataan;
 * tersimpan beraudit; keluar dari "perlu tindakan" tetapi tetap tampil di "Sudah ditinjau"; pembukuan TIDAK berubah; buka kembali dengan alasan; Staf tidak dapat memutuskan.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
test.afterAll(async () => { await db.$disconnect(); });
const REASON = "Transaksi uji coba awal. Tidak ada uang yang benar-benar diterima atau dikeluarkan. Pembayaran telah dibalik dan invoice dibatalkan dengan alasan contoh.";
const CONFIRM = "Saya memastikan transaksi ini hanya data uji dan tidak ada uang yang benar-benar berpindah.";
const TAG = randomUUID().slice(0, 6);

const legacy = async (q: string) => {
  await db.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try { await db.$executeRawUnsafe(q); } finally { await db.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); }
};
const ago = (n: number) => new Date(Date.now() + 7 * 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);

interface Case { invoiceId: string; number: string; paymentId: string; reversalId: string }
/** Meniru 00434: bayar (via API) → hapus akun (data lama) → balikkan (via API) → batalkan invoice "CONTOH SAJA" → kedua baris digeser ke sebelum saldo awal semua akun. */
async function build(page: Page, note: string, o: { cancel?: boolean } = {}): Promise<Case> {
  const bank = (await moneyAccounts(page)).bank;
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  const prod = (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string;
  const draft = await page.request.post("/api/invoices", { headers: ORIGIN, data: withProgramPeriod({ customerId: cust, invoiceDate: wib(), paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS", lines: [{ productId: prod, description: note, quantity: 1, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: null }] }) });
  expect(draft.status(), await draft.text()).toBe(201);
  const id = (await draft.json()).data.id as string;
  const issued = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} });
  expect(issued.status(), await issued.text()).toBe(200);
  const number = (await issued.json()).data.number as string;
  const pay = await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: id, paymentDate: wib(), amount: 2_000_000, method: "Transfer", reference: `UJI-${TAG}-${note.slice(-3)}`, cashAccountId: bank, requestKey: randomUUID() } });
  expect(pay.status(), await pay.text()).toBe(201);
  const paymentId = (await pay.json()).data.id as string;
  await legacy(`UPDATE payments SET "cashAccountId" = NULL WHERE id = '${paymentId}'`);
  const rev = await page.request.post(`/api/payments/${paymentId}/reverse`, { headers: ORIGIN, data: { reason: "Transaksi uji coba awal: dibalik" } });
  expect(rev.status(), await rev.text()).toBe(200);
  const reversalId = (await rev.json()).data.id as string;
  if (o.cancel !== false) {
    const c = await page.request.post(`/api/invoices/${id}/cancel`, { headers: ORIGIN, data: { reason: "CONTOH SAJA" } });
    expect(c.status(), await c.text()).toBe(200);
  }
  await legacy(`UPDATE payments SET "paymentDate" = '${ago(120)}' WHERE id IN ('${paymentId}', '${reversalId}')`); // sebelum saldo awal semua akun (data demo: 90 hari lalu)
  return { invoiceId: id, number, paymentId, reversalId };
}
const num = async (page: Page, id: string) => Number(await page.getByTestId(id).innerText());
const bookState = async (page: Page, c: Case) => {
  const accounts = (await (await page.request.get("/api/finance/cash-accounts")).json()).data as { id: string; balance: number }[];
  const inv = (await (await page.request.get(`/api/invoices/${c.invoiceId}`)).json()).data as { status: string; amounts: unknown };
  const rows = await db.$queryRaw<{ h: string }[]>`SELECT md5(string_agg(p::text, '|' ORDER BY p.id)) AS h FROM payments p WHERE p."invoiceId" = ${c.invoiceId}::uuid`;
  const counts = await db.$queryRaw<{ t: string; n: number }[]>`SELECT 'je' AS t, count(*)::int AS n FROM journal_entries UNION ALL SELECT 'ce', count(*)::int FROM cash_entries UNION ALL SELECT 'pay', count(*)::int FROM payments UNION ALL SELECT 'chk', count(*)::int FROM payment_account_checks`;
  return JSON.stringify({ balances: accounts.map((a) => [a.id, a.balance]).sort(), invoice: inv, payments: rows[0]?.h, counts });
};

let c1: Case, c2: Case;

test("siapkan: dua transaksi mirip 00434 — satu memenuhi semua syarat (invoice dibatalkan), satu invoice-nya masih terbit", async ({ page }) => {
  await login(page, "finance");
  c1 = await build(page, `E2E data uji ${TAG} A`);
  c2 = await build(page, `E2E data uji ${TAG} B`, { cancel: false });
  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c1.number)}`);
  const item = page.getByTestId("payment-check-item");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("Tanpa akun");
  await expect(item).toContainText("Ada pembalikan");
  await expect(item.getByTestId("test-data-open")).toHaveText("Tandai sebagai data uji — selesai diperiksa");
  // invoice yang belum dibatalkan: TIDAK ada tombol; alasan syarat yang belum terpenuhi ditampilkan
  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c2.number)}`);
  await expect(page.getByTestId("test-data-open")).toHaveCount(0);
  await expect(page.getByTestId("test-data-unmet")).toContainText("Belum memenuhi syarat data uji");
  await page.getByTestId("test-data-unmet").locator("summary").click();
  await expect(page.getByTestId("test-data-unmet")).toContainText("Status invoice: Diterbitkan");
});

test("dialog: fakta (invoice, pembayaran, pembalik, status akun), syarat, pernyataan; tombol nonaktif sampai alasan + centang; klik ganda hanya menyimpan SATU keputusan; hitungan turun tepat satu; pembukuan tidak berubah", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/cash/payment-checks");
  const [noAcct0, opening0, revRef0, reviewed0] = [await num(page, "sum-NO_ACCOUNT"), await num(page, "sum-OPENING"), await num(page, "sum-REVERSAL_REFUND"), await num(page, "sum-TEST_DATA")];
  const before = await bookState(page, c1);

  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c1.number)}`);
  await page.getByTestId("test-data-open").click();
  const dlg = page.getByTestId("test-data-dialog");
  await expect(dlg).toBeVisible();
  const facts = dlg.getByTestId("test-data-facts");
  await expect(facts).toContainText(`${c1.number} · status Dibatalkan`);
  await expect(facts).toContainText(/Rp\s?2\.000\.000/);
  await expect(facts).toContainText(/-Rp\s?2\.000\.000/);
  await expect(facts.getByText("belum berakun kas/bank")).toHaveCount(2);              // pembayaran asli DAN pembalik
  await expect(dlg.getByTestId("test-data-scope")).toContainText("HANYA menutup pemeriksaan");
  await expect(dlg.getByTestId("test-data-scope")).toContainText(/tidak ada angka pembukuan yang berubah/i);
  for (const code of ["INVOICE_CANCELLED", "HAS_REVERSAL", "NEUTRAL", "SAME_DATE", "PAYMENT_NO_ACCOUNT", "REVERSAL_NO_ACCOUNT", "NO_ACTIVE_REFUND", "NO_BANK_MATCH"]) await expect(dlg.getByTestId(`check-${code}`)).toContainText("Terpenuhi");
  await expect(dlg.getByTestId("test-data-blocked")).toHaveCount(0);
  await expect(dlg.getByTestId("test-data-confirm")).toContainText(CONFIRM);

  const submit = page.getByTestId("test-data-submit");
  await expect(submit).toBeDisabled();                                                  // belum ada alasan dan centang
  await dlg.getByLabel(/Alasan/).fill("uji");
  await dlg.getByRole("checkbox").check();
  await expect(submit).toBeDisabled();                                                  // alasan < 10 karakter
  await dlg.getByLabel(/Alasan/).fill(REASON);
  await dlg.getByRole("checkbox").uncheck();
  await expect(submit).toBeDisabled();                                                  // tanpa pernyataan
  await dlg.getByRole("checkbox").check();
  await expect(submit).toBeEnabled();
  await submit.dblclick();                                                              // klik ganda
  await expect(page.getByTestId("test-data-dialog")).toBeHidden();
  await expect(page.getByTestId("badge-test-data")).toHaveText("Data uji — sudah diperiksa");
  await expect(page.getByTestId("test-data-open")).toHaveCount(0);

  // tepat SATU keputusan + SATU audit log
  expect(await db.paymentTestDataReview.count({ where: { paymentId: c1.paymentId } })).toBe(1);
  expect(await db.auditLog.count({ where: { entityId: c1.invoiceId, action: "payment.test_data_review" } })).toBe(1);
  const row = await db.paymentTestDataReview.findFirstOrThrow({ where: { paymentId: c1.paymentId } });
  expect(row).toMatchObject({ reversalId: c1.reversalId, action: "MARK", confirmed: true, reason: REASON });

  // fakta tetap terlihat; keputusan tampil dengan alasan, pengguna, waktu
  const item = page.getByTestId("payment-check-item");
  await expect(item).toContainText("Tanpa akun");                                       // tidak disembunyikan, tidak tampak dialokasikan
  await expect(item).toContainText("Ada pembalikan");
  await expect(page.getByTestId("test-data-current")).toContainText(REASON);
  await expect(page.getByTestId("test-data-current")).toContainText("Finance");
  await expect(page.getByTestId("test-data-current")).toContainText("tidak ada angka pembukuan yang berubah");
  await expect(item.getByRole("button", { name: /Alokasikan/ })).toHaveCount(0);

  // hitungan: tepat satu turun pada kelompok yang benar-benar tertutup; kartu pembalikan/refund (riwayat) tetap
  await page.goto("/cash/payment-checks");
  expect(await num(page, "sum-NO_ACCOUNT")).toBe(noAcct0 - 1);
  expect(await num(page, "sum-OPENING")).toBe(opening0 - 1);
  expect(await num(page, "sum-REVERSAL_REFUND")).toBe(revRef0);
  expect(await num(page, "sum-TEST_DATA")).toBe(reviewed0 + 1);

  // daftar "perlu tindakan" tidak memuatnya; "Sudah ditinjau" memuatnya; "Semua" juga memuatnya (dijelaskan di layar)
  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c1.number)}&open=1`);
  await expect(page.getByTestId("payment-check-item")).toHaveCount(0);
  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c1.number)}&reviewed=1`);
  await expect(page.getByTestId("view-explainer")).toContainText("Sudah ditinjau");
  await expect(page.getByTestId("payment-check-item")).toHaveCount(1);
  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c1.number)}`);
  await expect(page.getByTestId("payment-check-item")).toHaveCount(1);
  await expect(page.getByTestId("view-explainer")).toContainText("“Semua” menampilkan juga transaksi yang sudah ditinjau");

  // pembukuan identik (saldo semua akun, status invoice, baris pembayaran, jumlah jurnal/entri kas/pembayaran/alokasi)
  expect(await bookState(page, c1)).toBe(before);
});

test("dialog menolak jelas dari server bila keadaan berubah sesudah dibuka; transaksi yang belum memenuhi syarat ditolak 409 lewat API; kelompok lain tidak ikut tertutup", async ({ page }) => {
  await login(page, "finance");
  // API: invoice masih terbit → 409 NOT_ELIGIBLE dengan alasan jelas
  const r = await page.request.post(`/api/finance/payment-checks/${c2.paymentId}/test-data`, { headers: ORIGIN, data: { reason: REASON, confirmed: true, requestKey: randomUUID() } });
  expect(r.status()).toBe(409);
  const body = await r.json();
  expect(body.error.message).toContain("Status invoice: Diterbitkan");
  expect(body.error.reason).toBe("NOT_ELIGIBLE");
  // tanpa pernyataan → 422
  const r2 = await page.request.post(`/api/finance/payment-checks/${c1.paymentId}/test-data`, { headers: ORIGIN, data: { reason: REASON, confirmed: false } });
  expect(r2.status()).toBe(422);
  // sudah ditandai → 409 ALREADY_REVIEWED (bukan keputusan ganda)
  const r3 = await page.request.post(`/api/finance/payment-checks/${c1.paymentId}/test-data`, { headers: ORIGIN, data: { reason: REASON, confirmed: true, requestKey: randomUUID() } });
  expect(r3.status()).toBe(409);
  expect((await r3.json()).error.reason).toBe("ALREADY_REVIEWED");
  expect(await db.paymentTestDataReview.count({ where: { paymentId: c2.paymentId } })).toBe(0);
  expect(await db.paymentTestDataReview.count({ where: { paymentId: c1.paymentId } })).toBe(1);
  // transaksi lain (invoice terbit) tetap perlu tindakan
  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c2.number)}&open=1`);
  await expect(page.getByTestId("payment-check-item")).toHaveCount(1);
  await expect(page.getByTestId("badge-test-data")).toHaveCount(0);
});

test("izin: Staf melihat status tetapi tidak ada tombol dan API menjawab 403; tanpa login 401", async ({ page, browser }) => {
  await login(page, "staff");
  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c1.number)}&reviewed=1`);
  await expect(page.getByTestId("payment-check-item")).toHaveCount(1);
  await expect(page.getByTestId("badge-test-data")).toBeVisible();
  await expect(page.getByTestId("test-data-reopen")).toHaveCount(0);
  await expect(page.getByTestId("test-data-open")).toHaveCount(0);
  expect((await page.request.post(`/api/finance/payment-checks/${c2.paymentId}/test-data`, { headers: ORIGIN, data: { reason: REASON, confirmed: true } })).status()).toBe(403);
  expect((await page.request.post(`/api/finance/payment-checks/${c1.paymentId}/test-data/reopen`, { headers: ORIGIN, data: { reason: "Staf mencoba membuka kembali" } })).status()).toBe(403);
  const anon = await browser.newContext();
  const ap = await anon.newPage();
  expect((await ap.request.post(`/api/finance/payment-checks/${c1.paymentId}/test-data`, { headers: ORIGIN, data: { reason: REASON, confirmed: true } })).status()).toBe(401);
  expect((await ap.request.get(`/api/finance/payment-checks/${c1.paymentId}/test-data`)).status()).toBe(401);
  await anon.close();
});

test("buka kembali (Administrator) dengan alasan: pemeriksaan terbuka lagi, riwayat tersimpan, dapat ditandai lagi; pembukuan tidak berubah", async ({ page }) => {
  await login(page, "admin");
  const before = await bookState(page, c1);
  await page.goto("/cash/payment-checks");
  const noAcct0 = await num(page, "sum-NO_ACCOUNT");
  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c1.number)}`);
  await page.getByTestId("test-data-reopen").click();
  const dlg = page.getByTestId("test-data-reopen-dialog");
  await expect(dlg).toContainText("Ditandai sebagai data uji oleh");
  await expect(dlg).toContainText(REASON);
  const submit = page.getByTestId("test-data-reopen-submit");
  await expect(submit).toBeDisabled();
  await dlg.getByLabel(/Alasan membuka kembali/).fill("ulang");
  await expect(submit).toBeDisabled();
  await dlg.getByLabel(/Alasan membuka kembali/).fill("Auditor meminta bukti tambahan sebelum penutupan tahun.");
  await submit.click();
  await expect(page.getByTestId("badge-test-data-reopened")).toBeVisible();
  await expect(page.getByTestId("test-data-open")).toBeVisible();                       // dapat ditandai lagi setelah ditinjau ulang
  await page.getByTestId("test-data-history").locator("summary").click();
  await expect(page.getByTestId("test-data-history")).toContainText("DITANDAI data uji");
  await expect(page.getByTestId("test-data-history")).toContainText("DIBUKA KEMBALI");
  await expect(page.getByTestId("test-data-history")).toContainText("Auditor meminta bukti tambahan");
  expect((await db.paymentTestDataReview.findMany({ where: { paymentId: c1.paymentId }, orderBy: { seq: "asc" } })).map((r) => r.action)).toEqual(["MARK", "REOPEN"]);
  expect(await db.auditLog.count({ where: { entityId: c1.invoiceId, action: "payment.test_data_reopen" } })).toBe(1);
  await page.goto("/cash/payment-checks");
  expect(await num(page, "sum-NO_ACCOUNT")).toBe(noAcct0 + 1);                          // kembali menjadi pekerjaan
  expect(await bookState(page, c1)).toBe(before);
  // tandai lagi lewat dialog
  await page.goto(`/cash/payment-checks?invoice=${encodeURIComponent(c1.number)}`);
  await page.getByTestId("test-data-open").click();
  await page.getByTestId("test-data-dialog").getByLabel(/Alasan/).fill("Setelah ditinjau ulang bersama auditor: memang data uji, tidak ada uang berpindah.");
  await page.getByTestId("test-data-dialog").getByRole("checkbox").check();
  await page.getByTestId("test-data-submit").click();
  await expect(page.getByTestId("badge-test-data")).toBeVisible();
  expect((await db.paymentTestDataReview.findMany({ where: { paymentId: c1.paymentId }, orderBy: { seq: "asc" } })).map((r) => r.action)).toEqual(["MARK", "REOPEN", "MARK"]);
});
