import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { login, purgeAccrualJournals, setAccrualStartDate } from "./helpers";

/**
 * BUKU AKRUAL WP-06 — jurnal penyesuaian akrual (build produksi). S = hari ini (WIB) agar tanggal jurnal valid (≥ S, ≤ hari ini).
 * Finance: templat berulang → "belum dicatat" → catat dari templat (peringatan materialitas) → tercatat + pembalik otomatis; balikkan; muncul di Buku Jurnal
 * basis akrual. Staf: halaman & API ditolak, tetapi tetap melihat barisnya di Buku Jurnal basis akrual.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const nextMonth1 = (d: string) => { const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`; };
const coaId = async (page: Page, code: string) => ((await (await page.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[]).find((c) => c.code === code)!.id;
test.beforeAll(() => setAccrualStartDate(wib()));
test.afterAll(async () => { await purgeAccrualJournals(); await setAccrualStartDate(null); });

test("Finance: templat → belum dicatat → catat dari templat (peringatan materialitas) → pembalik otomatis; balikkan; Buku Jurnal akrual", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/accruals");
  await expect(page.getByRole("heading", { name: "Jurnal Penyesuaian Akrual" })).toBeVisible();

  // templat baru (perkiraan di bawah materialitas → peringatan lunak)
  await page.getByRole("button", { name: "Templat baru" }).click();
  const t = page.getByRole("dialog", { name: "Templat jurnal akrual berulang" });
  await t.getByLabel("Nama").fill("E2E Listrik kantor");
  const acct = t.getByLabel("Akun beban");
  await acct.selectOption({ label: (await acct.locator("option").allTextContents()).find((x) => x.startsWith("6-1300"))! });
  await t.getByLabel("Perkiraan nominal per bulan").fill("450000");
  await expect(t.getByText(/Di bawah batas materialitas/)).toBeVisible();
  await t.getByRole("button", { name: "Simpan" }).click();
  await expect(t).toBeHidden();
  const row = page.getByTestId("accrual-template").filter({ hasText: "E2E Listrik kantor" });
  await expect(row.getByText(/Belum dicatat/)).toBeVisible();

  // catat dari templat
  await row.getByRole("button", { name: "Catat" }).click();
  const d = page.getByRole("dialog", { name: "Catat jurnal penyesuaian akrual" });
  await expect(d.getByTestId("materiality-warning")).toBeVisible();
  await expect(d.getByText("Seimbang ✓")).toBeVisible();
  await expect(d.getByText(`Balik otomatis pada ${nextMonth1(wib())}`)).toBeVisible();
  await d.getByLabel("Keterangan").fill("E2E listrik bulan ini (akrual)");
  await d.getByRole("button", { name: "Simpan jurnal" }).click();
  await expect(d).toBeHidden();
  await expect(row.getByText(/Sudah dicatat/)).toBeVisible();
  const item = page.getByTestId("accrual-journal-item").filter({ hasText: "E2E listrik bulan ini" });
  await expect(item.getByText(/Dibalik otomatis/)).toBeVisible();
  await expect(item.getByText("Di bawah materialitas")).toBeVisible();

  // catat lagi dari templat yang sama → ditahan (templat sudah dicatat bulan ini)
  await page.getByRole("button", { name: "Catat jurnal akrual" }).click();
  const d2 = page.getByRole("dialog", { name: "Catat jurnal penyesuaian akrual" });
  await d2.getByLabel("Templat berulang").selectOption({ label: "E2E Listrik kantor" });
  await d2.getByLabel("Keterangan").fill("E2E listrik dobel");
  await d2.getByRole("button", { name: "Simpan jurnal" }).click();
  await expect(d2.getByTestId("accrual-similar")).toContainText("Templat ini sudah dicatat bulan ini");
  await d2.getByRole("button", { name: "Batal" }).click();

  // Buku Jurnal basis akrual menampilkan jurnalnya (sumber "Jurnal penyesuaian akrual")
  await page.goto("/journals?basis=accrual&source=ACCRUAL_JOURNAL");
  await expect(page.getByTestId("journal-item").filter({ hasText: "E2E listrik bulan ini" }).first()).toBeVisible();

  // balikkan (bulan yang sama)
  await page.goto("/accruals");
  await page.getByTestId("accrual-journal-item").filter({ hasText: "E2E listrik bulan ini" }).getByRole("button", { name: "Balikkan" }).click();
  const c = page.getByRole("dialog", { name: "Balikkan jurnal akrual?" });
  await c.getByLabel("Alasan pembalikan").fill("Tagihan listrik ternyata sudah dibayar");
  await c.getByRole("button", { name: "Balikkan jurnal" }).click();
  await expect(c).toBeHidden();
  await expect(page.getByTestId("accrual-journal-item").filter({ hasText: "Pembalikan: E2E listrik bulan ini" })).toBeVisible();
  await expect(page.getByTestId("accrual-template").filter({ hasText: "E2E Listrik kantor" }).getByText(/Belum dicatat/)).toBeVisible();
});

test("API: ID wajib & kirim ulang aman; akun kas ditolak; staf 403 (halaman & API) tetapi melihat Buku Jurnal akrual", async ({ page, browser }) => {
  await login(page, "finance");
  const [exp, accrued, bank] = [await coaId(page, "6-1100"), await coaId(page, "2-1400"), await coaId(page, "1-1200")];
  const body = { requestKey: randomUUID(), kind: "ACCRUED_EXPENSE", journalDate: wib(), description: "E2E gaji akrual API", lines: [{ accountId: exp, debit: 2_000_000, credit: 0 }, { accountId: accrued, debit: 0, credit: 2_000_000 }] };
  expect((await page.request.post("/api/finance/accrual-journals", { headers: ORIGIN, data: { ...body, requestKey: undefined } })).status()).toBe(422);
  const a = await page.request.post("/api/finance/accrual-journals", { headers: ORIGIN, data: body });
  expect(a.status(), await a.text()).toBe(201);
  const b = await page.request.post("/api/finance/accrual-journals", { headers: ORIGIN, data: body });
  expect([b.status(), (await b.json()).data.replayed]).toEqual([200, true]);
  const bad = await page.request.post("/api/finance/accrual-journals", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), kind: "OTHER", lines: [{ accountId: exp, debit: 1, credit: 0 }, { accountId: bank, debit: 0, credit: 1 }] } });
  expect(bad.status()).toBe(422);

  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  expect((await sp.request.post("/api/finance/accrual-journals", { headers: ORIGIN, data: { ...body, requestKey: randomUUID() } })).status()).toBe(403);
  expect((await sp.request.get("/api/finance/accrual-journals")).status()).toBe(403);
  expect((await sp.request.get("/api/finance/accrual-templates")).status()).toBe(403);
  await sp.goto("/accruals");
  await expect(sp.getByRole("heading", { name: "Jurnal Penyesuaian Akrual" })).toHaveCount(0);
  await sp.goto("/journals?basis=accrual&source=ACCRUAL_JOURNAL");
  await expect(sp.getByTestId("journal-item").filter({ hasText: "E2E gaji akrual API" }).first()).toBeVisible();
  await sctx.close();
});
