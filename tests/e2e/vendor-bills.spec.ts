import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { login, purgeVendorBills, setAccrualStartDate } from "./helpers";

/**
 * TAGIHAN PEMASOK & UTANG USAHA (WP-07, build produksi). S = hari ini (WIB).
 * Staf: catat tagihan (peringatan materialitas) → menunggu; tidak dapat menyetujui. Finance: setujui → bayar dari halaman tagihan → lunas;
 * laporan Utang Usaha & Umur Utang cocok dengan 2-1100. API: ID permintaan wajib & kirim ulang aman; staf 403 untuk setujui.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const coaId = async (page: Page, code: string) => ((await (await page.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[]).find((c) => c.code === code)!.id;
const VENDOR = `CV E2E Sinar ${randomUUID().slice(0, 4)}`;
test.beforeAll(() => setAccrualStartDate(wib()));
test.afterAll(async () => { await purgeVendorBills(); await setAccrualStartDate(null); });

test("Staf catat → menunggu; Finance setujui → bayar → lunas; laporan utang usaha cocok", async ({ page, browser }) => {
  await login(page, "finance");
  const v = await page.request.post("/api/finance/vendors", { headers: ORIGIN, data: { name: VENDOR } });
  expect(v.status(), await v.text()).toBe(201);

  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  await sp.goto("/bills");
  await expect(sp.getByRole("heading", { name: "Tagihan Pemasok" })).toBeVisible();
  await sp.getByRole("button", { name: "Catat tagihan" }).click();
  const d = sp.getByRole("dialog", { name: "Catat tagihan pemasok" });
  await d.getByRole("combobox", { name: /^Pemasok/ }).selectOption({ label: VENDOR });
  await d.getByRole("textbox", { name: "No. tagihan pemasok" }).fill("E2E/001");
  await d.getByRole("textbox", { name: "Keterangan", exact: true }).fill("E2E sewa proyektor");
  const acct = d.getByLabel("Akun baris 1");
  await acct.selectOption({ label: (await acct.locator("option").allTextContents()).find((x) => x.startsWith("6-1300"))! });
  await d.getByLabel("Nominal baris 1").fill("450000");
  await d.getByLabel("PPN masukan").fill("49500");
  await expect(d.getByTestId("bill-total")).toContainText("499.500");
  await expect(d.getByTestId("materiality-warning")).toBeVisible();
  await d.getByRole("button", { name: "Simpan tagihan" }).click();
  await expect(d).toBeHidden();
  await expect(sp.getByText("Menunggu persetujuan").first()).toBeVisible();
  await expect(sp.getByRole("button", { name: "Setujui" })).toHaveCount(0);
  const billUrl = sp.url();
  await sctx.close();

  // Finance: lonceng/daftar menunggu → setujui
  await page.goto("/bills?status=PENDING");
  await page.getByTestId("bill-row").filter({ hasText: VENDOR }).getByRole("link").first().click();
  await expect(page).toHaveURL(billUrl);
  await page.getByRole("button", { name: "Setujui" }).click();
  await page.getByRole("dialog", { name: /Setujui tagihan/ }).getByRole("button", { name: "Setujui" }).click();
  await expect(page.getByText("Belum dibayar").first()).toBeVisible();
  await expect(page.getByTestId("bill-remaining")).toContainText("499.500");

  // bayar penuh dari halaman tagihan (nominal & kategori terisi otomatis)
  await page.getByRole("button", { name: "Bayar tagihan" }).click();
  const p = page.getByRole("dialog", { name: /Bayar tagihan/ });
  await p.getByLabel("No. bukti transfer / kuitansi").fill(`E2E-TRF-${randomUUID().slice(0, 4)}`);
  await p.getByRole("button", { name: "Simpan pembayaran" }).click();
  await expect(p).toBeHidden();
  await expect(page.getByTestId("bill-remaining")).toContainText(/Rp\s?0\b/);
  await expect(page.getByTestId("bill-payments").getByText("Berlaku")).toBeVisible();
  await expect(page.getByText("Lunas").first()).toBeVisible();

  // laporan utang usaha: tagihan lunas tidak muncul; selisih 2-1100 = 0 ✓
  await page.goto(`/statements?type=payables&basis=accrual&to=${wib()}`);
  await expect(page.getByText(/Selisih \(harus 0\) ✓ cocok/)).toBeVisible();
});

test("API: ID wajib & kirim ulang aman; akun non-beban ditolak; staf tidak dapat menyetujui", async ({ page, browser }) => {
  await login(page, "finance");
  const vendorId = ((await (await page.request.get("/api/finance/vendors")).json()).data.items as { id: string; name: string }[]).find((x) => x.name === VENDOR)!.id;
  const [exp, bank] = [await coaId(page, "6-1600"), await coaId(page, "1-1200")];
  const body = { requestKey: randomUUID(), vendorId, billNumber: "E2E/API-1", billDate: wib(), description: "E2E ATK kredit", lines: [{ accountId: exp, amount: 300_000 }] };
  expect((await page.request.post("/api/finance/bills", { headers: ORIGIN, data: { ...body, requestKey: undefined } })).status()).toBe(422);
  const a = await page.request.post("/api/finance/bills", { headers: ORIGIN, data: body });
  expect(a.status(), await a.text()).toBe(201);
  const b = await page.request.post("/api/finance/bills", { headers: ORIGIN, data: body });
  expect([b.status(), (await b.json()).data.replayed]).toEqual([200, true]);
  const bad = await page.request.post("/api/finance/bills", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), billNumber: "E2E/API-2", lines: [{ accountId: bank, amount: 1 }] } });
  expect(bad.status()).toBe(422);

  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  const s = await sp.request.post("/api/finance/bills", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), billNumber: "E2E/API-3", description: "E2E ATK staf", lines: [{ accountId: exp, amount: 120_000 }] } });
  expect(s.status(), await s.text()).toBe(201);
  const sid = (await s.json()).data.id as string;
  expect((await sp.request.post(`/api/finance/bills/${sid}/approve`, { headers: ORIGIN, data: {} })).status()).toBe(403);
  expect((await sp.request.post(`/api/finance/bills/${sid}/withdraw`, { headers: ORIGIN, data: {} })).status()).toBe(200);
  await sctx.close();
});
