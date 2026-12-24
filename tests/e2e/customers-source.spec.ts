import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { login } from "./helpers";

/**
 * Pelanggan asal web utama (integrasi participant-payments) pada build produksi: filter "Sumber" di halaman Pelanggan (bawaan Manual; Web utama; Semua), lencana "Web",
 * dan pemisahan dari pelanggan manual — autocomplete form invoice TIDAK menawarkan peserta web, sedangkan pencarian global tetap menemukannya.
 * Baris dibuat langsung lewat PrismaClient (seperti payment-checks.spec): spesifikasi ini tidak bergantung pada alur mesin; pelanggan yang dibuat alur mesin
 * ikut diperiksa di integration-exceptions.spec.ts. Semua baris milik spesifikasi ini dihapus kembali di akhir agar spesifikasi lain tidak terpengaruh.
 */
test.describe.configure({ mode: "serial" });
const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
test.afterAll(async () => {
  await db.customer.deleteMany({ where: { externalSource: "web-utama", externalRef: { startsWith: `e2e-sumber-${TAG}` } } });
  await db.$disconnect();
});
const TAG = randomUUID().slice(0, 6);
const WEB_NAME = `Peserta Web Sumber ${TAG}`;
const WEB_EMAIL = `e2e-sumber-${TAG}@peserta.example`;
const MANUAL_NAME = `Pelanggan Manual Sumber ${TAG}`;

test("siapkan: satu peserta asal web utama (kunci email) dan satu pelanggan manual dengan awalan nama yang sama", async () => {
  const admin = await db.user.findUniqueOrThrow({ where: { email: "admin@trilogika.test" } });
  await db.customer.create({
    data: { name: WEB_NAME, normalizedName: `peserta web sumber ${TAG.toLowerCase()}`, cityKey: "", email: WEB_EMAIL, externalSource: "web-utama", externalRef: WEB_EMAIL, createdById: admin.id },
  });
  await db.customer.create({ data: { name: MANUAL_NAME, normalizedName: `pelanggan manual sumber ${TAG.toLowerCase()}`, cityKey: "", createdById: admin.id } });
  expect(await db.customer.count({ where: { name: { contains: TAG } } })).toBe(2);
});

test("daftar Pelanggan: bawaan 'Manual' tidak memuat peserta web; 'Web utama' memuatnya dengan lencana Web; 'Semua' memuat keduanya", async ({ page }) => {
  await login(page, "finance");
  await page.goto(`/customers?q=${TAG}`);
  const source = page.getByTestId("customer-source");
  await expect(source).toHaveValue("manual"); // bawaan
  await expect(page.getByRole("link", { name: MANUAL_NAME })).toBeVisible();
  await expect(page.getByRole("link", { name: WEB_NAME })).toHaveCount(0);
  await expect(page.getByTestId("customer-web-badge")).toHaveCount(0);

  // pilihan lewat form filter (bukan mengetik URL)
  await source.selectOption("web");
  await page.getByRole("button", { name: "Terapkan" }).click();
  await expect(page).toHaveURL(/source=web/);
  const web = page.getByRole("link", { name: WEB_NAME });
  await expect(web).toBeVisible();
  await expect(page.getByRole("link", { name: MANUAL_NAME })).toHaveCount(0);
  const badge = page.getByTestId("customer-web-badge");
  await expect(badge).toHaveCount(1);
  await expect(badge).toHaveText("Web");

  await source.selectOption("all");
  await page.getByRole("button", { name: "Terapkan" }).click();
  await expect(page).toHaveURL(/source=all/);
  await expect(page.getByRole("link", { name: WEB_NAME })).toBeVisible();
  await expect(page.getByRole("link", { name: MANUAL_NAME })).toBeVisible();
  await expect(page.getByTestId("customer-web-badge")).toHaveCount(1); // lencana hanya pada baris web

  // keterangan kosong khusus sumber web
  await page.goto(`/customers?source=web&q=tidak-ada-${TAG}`);
  await expect(page.getByText("Tidak ada pelanggan yang cocok dengan pencarian.")).toBeVisible();
});

test("autocomplete invoice tidak menawarkan peserta web; pencarian global tetap menemukannya; Staf juga melihat pemisahan yang sama", async ({ page, browser }) => {
  await login(page, "finance");
  const auto = async (q: string) => ((await (await page.request.get(`/api/customers/search?q=${encodeURIComponent(q)}`)).json()).data as { name: string }[]).map((c) => c.name);
  expect(await auto(`Pelanggan Manual Sumber ${TAG}`)).toEqual([MANUAL_NAME]);
  expect(await auto(`Peserta Web Sumber ${TAG}`)).toEqual([]); // dikecualikan dari autocomplete invoice (keputusan D3)
  const global = (await (await page.request.get(`/api/search?q=${encodeURIComponent(`Sumber ${TAG}`)}`)).json()).data.customers.items as { name: string }[];
  expect(global.map((c) => c.name).sort()).toEqual([MANUAL_NAME, WEB_NAME].sort()); // pencarian global menyertakan keduanya

  // form invoice baru: kombobox Pelanggan tidak memunculkan peserta web
  await page.goto("/invoices/new");
  await page.getByRole("combobox", { name: "Pelanggan" }).fill(`Sumber ${TAG}`);
  await expect(page.getByRole("option", { name: new RegExp(MANUAL_NAME) })).toBeVisible();
  await expect(page.getByRole("option", { name: new RegExp(WEB_NAME) })).toHaveCount(0);

  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  await sp.goto(`/customers?source=web&q=${TAG}`);
  await expect(sp.getByRole("link", { name: WEB_NAME })).toBeVisible();
  await expect(sp.getByTestId("customer-web-badge")).toHaveCount(1);
  await sp.goto(`/customers?q=${TAG}`);
  await expect(sp.getByRole("link", { name: WEB_NAME })).toHaveCount(0);
  await sctx.close();
});
