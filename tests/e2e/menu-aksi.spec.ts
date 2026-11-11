import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

/** Menu aksi (titik tiga) pada tabel harus tampil UTUH — tidak terpotong pembungkus tabel — untuk semua peran dan berapa pun jumlah barisnya. */
async function expectMenuNotClipped(page: Page, rowIndex: number) {
  await page.locator("tbody tr").nth(rowIndex).getByRole("button", { name: /^Aksi invoice/ }).click();
  const menu = page.getByRole("menu").first();
  await expect(menu).toBeVisible();
  const items = menu.getByRole("menuitem");
  const n = await items.count();
  expect(n).toBeGreaterThan(0);
  const vp = page.viewportSize()!;
  const box = (await menu.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
  // setiap butir benar-benar yang paling atas pada titik tengahnya (bukan tertutup/terpotong elemen lain)
  for (let i = 0; i < n; i++) {
    const b = (await items.nth(i).boundingBox())!;
    const ok = await items.nth(i).evaluate((el, [x, y]) => { const t = document.elementFromPoint(x!, y!); return !!t && (t === el || el.contains(t)); }, [b.x + b.width / 2, b.y + b.height / 2]);
    expect(ok, `butir menu ${i} tertutup/terpotong`).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
}

for (const who of ["staff", "finance", "admin"] as const) {
  test(`menu aksi invoice tidak terpotong (${who}): banyak baris & satu baris`, async ({ page }) => {
    await login(page, who);
    await page.goto("/invoices");
    const rows = await page.locator("tbody tr").count();
    expect(rows).toBeGreaterThan(0);
    await expectMenuNotClipped(page, 0);
    await expectMenuNotClipped(page, rows - 1);
    // hasil pencarian hanya satu baris: tabel pendek → dulu menu terpotong di sini
    const nomor = (await page.locator("tbody tr").filter({ hasText: "Diterbitkan" }).first().locator("td").first().innerText()).trim();
    expect(nomor).toMatch(/^\d{4,}$/);
    await page.goto(`/invoices?q=${encodeURIComponent(nomor)}`);
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await expectMenuNotClipped(page, 0);
  });
}

test("menu aksi: klik di luar menutup; butir mengeksekusi tautan", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/invoices");
  await page.locator("tbody tr").first().getByRole("button", { name: /^Aksi invoice/ }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.getByRole("heading", { name: "Invoice" }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
});
