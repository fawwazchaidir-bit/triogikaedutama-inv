import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { login, moneyAccounts, withProgramPeriod } from "./helpers";

/**
 * Dashboard → tile "Pembayaran Invoice": rincian kuning yang panjang diganti tautan "Lihat selisih". HITUNGAN TIDAK BERUBAH (sama dengan API), rincian per transaksi tetap di Rekap Pembayaran,
 * dan penjelasan lengkap tetap tersedia (tooltip & teks pembaca layar). Selisih dibentuk deterministik: pembayaran invoice yang akunnya kosong (keadaan data lama) pada periode berjalan.
 */
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
test.afterAll(async () => { await db.$disconnect(); });
const digits = (s: string) => Number(s.replace(/[^\d-]/g, ""));

test("selisih riwayat vs buku tampil sebagai tautan 'Lihat selisih' (bukan teks panjang); angka sama dengan API; menaut ke Rekap Pembayaran", async ({ page }) => {
  await login(page, "finance");
  const { bank } = await moneyAccounts(page);
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  const prod = (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string;
  const d = await page.request.post("/api/invoices", { headers: ORIGIN, data: withProgramPeriod({ customerId: cust, invoiceDate: wib(), paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS", lines: [{ productId: prod, description: "E2E selisih dashboard", quantity: 1, unit: "Pax", unitPrice: 3_000_000, discount: 0, taxConfigId: null }] }) });
  expect(d.status(), await d.text()).toBe(201);
  const id = (await d.json()).data.id as string;
  expect((await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} })).status()).toBe(200);
  const pay = await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: id, paymentDate: wib(), amount: 3_000_000, method: "Transfer", reference: `SELISIH-${randomUUID().slice(0, 6)}`, cashAccountId: bank, requestKey: randomUUID() } });
  expect(pay.status(), await pay.text()).toBe(201);
  const payId = (await pay.json()).data.id as string;
  await db.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try { await db.$executeRawUnsafe(`UPDATE payments SET "cashAccountId" = NULL WHERE id = '${payId}'`); } finally { await db.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); }

  await page.goto("/dashboard");
  const tile = page.getByRole("region", { name: "Ringkasan keuangan" }).getByRole("link").filter({ hasText: "Pembayaran Invoice" });
  const extras = tile.getByTestId("kpi-extra");
  await expect(extras).toHaveCount(2);
  await expect(extras.first()).toContainText("Dihitung sebagai kas di buku");               // angka buku tetap tampil
  const diff = extras.nth(1);
  await expect(diff).toHaveAttribute("data-kind", "diff-link");
  // teks yang TERLIHAT hanya "Lihat selisih →" (tanpa angka/sebab panjang)
  expect(await diff.evaluate((el) => Array.from(el.childNodes).filter((n) => !(n instanceof HTMLElement && n.classList.contains("sr-only"))).map((n) => n.textContent).join(""))).toBe("Lihat selisih→");
  // penjelasan lengkap tetap ada (tooltip) dan sama dengan hitungan server
  const title = (await diff.getAttribute("title"))!;
  expect(title).toMatch(/^Beda .+ dari riwayat .+: .*belum berakun .+\. Rincian di Rekap Pembayaran\.$/);
  const q = new URL(page.url()).searchParams;
  const from = q.get("from") ?? `${wib().slice(0, 4)}-01-01`, to = q.get("to") ?? wib();
  const api = (await (await page.request.get(`/api/dashboard?from=${from}&to=${to}`)).json()).data as { paymentCash: { difference: number; countedAmount: number; notCounted: { noAccount: number } }; receivedAmount: number };
  expect(api.paymentCash.difference).not.toBe(0);
  expect(digits(/^Beda (.+?) dari riwayat/.exec(title)![1]!)).toBe(api.paymentCash.difference);
  expect(digits(/dari riwayat (.+?):/.exec(title)![1]!)).toBe(api.receivedAmount);
  expect(digits(/belum berakun (Rp\s?-?[\d.]+)/.exec(title)![1]!)).toBe(api.paymentCash.notCounted.noAccount);
  expect(digits((await extras.first().innerText()).replace(/^.*?kas di buku:/, ""))).toBe(api.paymentCash.countedAmount);

  // klik → Rekap Pembayaran: rincian per transaksi + ringkasan pemisah tetap tersedia
  await diff.click();
  await expect(page).toHaveURL(/\/reports\?type=payments&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/);
  await expect(page.getByRole("columnheader", { name: "Di Buku Kas" })).toBeVisible();
  const summary = page.getByTestId("report-summary");
  await expect(summary.locator("dt").filter({ hasText: /Tidak dihitung — belum berakun/ })).toHaveCount(1);
  await expect(page.getByRole("link", { name: /SELISIH-/ }).or(page.getByText(/SELISIH-/)).first()).toBeVisible();

  // tema gelap: tautan tetap terbaca (skala amber dibalik otomatis)
  await page.goto("/dashboard");
  await page.getByTestId("theme-toggle").click();
  const color = await page.getByTestId("kpi-extra").and(page.locator('[data-kind="diff-link"]')).first().evaluate((el) => getComputedStyle(el).color);
  expect(color).toBe("rgb(252, 211, 77)");                                                  // amber-700 terbalik (#fcd34d) pada latar gelap
});
