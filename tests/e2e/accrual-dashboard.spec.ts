import { expect, test } from "@playwright/test";
import { accrualStartForDemoData, login, setAccrualStartDate } from "./helpers";

/**
 * Keputusan #94 (WP-11): dashboard — section "Ringkasan buku akrual" (Pendapatan diakui & Pendapatan diterima di muka) dan garis tren ketiga,
 * angka = Laporan Keuangan basis akrual. Section lama "Ringkasan keuangan" tetap tiga tile. Buku akrual belum aktif → tidak ada section.
 */
test.describe.configure({ mode: "serial" });
const S = accrualStartForDemoData(); // bukan "1 Januari tahun berjalan": data demo seed bertanggal relatif (lihat helpers)
test.afterAll(() => setAccrualStartDate(null));
const num = (s: string) => Number(s.replace(/[^\d-]/g, ""));

test("buku akrual aktif: dua tile akrual = laporan resmi; garis tren ketiga; section lama tetap tiga tile", async ({ page }) => {
  await setAccrualStartDate(S);
  await login(page, "finance");
  await page.goto("/dashboard");
  const sec = page.getByRole("region", { name: "Ringkasan buku akrual" });
  await expect(sec.getByTestId("accrual-recognized")).toBeVisible();
  await expect(sec.getByTestId("accrual-deferred")).toContainText("Pendapatan Diterima di Muka");
  await expect(page.getByRole("region", { name: "Ringkasan keuangan" }).getByText(/^Rp /)).toHaveCount(3);
  await expect(page.getByTestId("legend-accrual")).toHaveText("Pendapatan Diakui (akrual)");

  const recognized = num((await sec.getByTestId("accrual-recognized").locator("span.tabular").innerText()));
  const href = await sec.getByTestId("accrual-recognized").getAttribute("href");
  const p = new URLSearchParams(href!.split("?")[1]);
  const pl = (await (await page.request.get(`/api/finance/statements/income-statement?${new URLSearchParams({ from: p.get("from")!, to: p.get("to")!, basis: "accrual" })}`)).json()).data as { rows: { item: string; amount: number | null }[] };
  expect(recognized).toBe(pl.rows.find((r) => r.item.trim() === "Jumlah pendapatan usaha")?.amount ?? 0);

  await page.getByRole("button", { name: "Tampilkan tabel" }).click();
  await expect(page.getByRole("columnheader", { name: "Pendapatan Diakui (akrual)" })).toBeVisible();
});

test("filter pelanggan aktif → keterangan 'tidak tersedia'; buku akrual belum aktif → tanpa section", async ({ page }) => {
  await setAccrualStartDate(S);
  await login(page, "finance");
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  await page.goto(`/dashboard?customerId=${cust}`);
  await expect(page.getByRole("region", { name: "Ringkasan buku akrual" })).toContainText("tidak tersedia saat filter pelanggan");
  await expect(page.getByTestId("legend-accrual")).toHaveCount(0);
  await setAccrualStartDate(null);
  await page.goto("/dashboard");
  await expect(page.getByRole("region", { name: "Ringkasan keuangan" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Ringkasan buku akrual" })).toHaveCount(0);
});
