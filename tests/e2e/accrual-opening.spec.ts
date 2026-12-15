import { expect, test } from "@playwright/test";
import { login, setAccrualStartDate } from "./helpers";

/**
 * SALDO AWAL AKRUAL (WP-09, build produksi). S = hari ini (WIB) → periode kas bulan sebelumnya belum ditutup di DB E2E,
 * sehingga syarat "cash-closed" gagal dan tombol kunci nonaktif. Finance: wizard tampil (ringkasan, ekuitas, syarat),
 * pratinjau impor G0-4 memvalidasi baris tanpa menulis apa pun. Staf: hanya-baca, tanpa tombol aksi.
 */
test.describe.configure({ mode: "serial" });
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
test.beforeAll(() => setAccrualStartDate(wib()));
test.afterAll(() => setAccrualStartDate(null));

test("Finance: wizard tampil, syarat belum terpenuhi → tombol kunci nonaktif; pratinjau impor G0-4", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/accruals/opening");
  await expect(page.getByRole("heading", { name: "Saldo Awal Akrual", exact: true })).toBeVisible();
  await expect(page.getByTestId("opening-status")).toContainText("Pratinjau");
  await expect(page.getByTestId("summary-row").first()).toBeVisible();
  await expect(page.getByTestId("equity-parts")).toBeVisible();
  const cashClosed = page.locator('[data-testid="opening-checks"] [data-check="cash-closed"]');
  await expect(cashClosed).toHaveAttribute("data-ok", "false");
  await expect(page.getByRole("button", { name: "Kunci saldo awal akrual" })).toBeDisabled();

  await page.getByRole("button", { name: "Impor G0-4" }).click();
  const box = page.getByTestId("opening-import-accrued");
  await box.getByLabel("Isi CSV").fill("kode_akun;nominal;keterangan\n6-1200;750000;Sewa terutang Nov\n9-9999;100;Akun tidak ada\n");
  await page.getByRole("button", { name: "Pratinjau" }).click();
  await expect(box.getByTestId("import-row")).toHaveCount(2);
  await expect(box).toContainText("1 baris belum valid");
  await expect(page.getByRole("button", { name: "Terapkan impor" })).toBeDisabled();
});

test("Staf: wizard hanya-baca tanpa tombol aksi", async ({ page }) => {
  await login(page, "staff");
  await page.goto("/accruals/opening");
  await expect(page.getByTestId("opening-status")).toContainText("hanya-baca");
  await expect(page.getByRole("button", { name: "Kunci saldo awal akrual" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Impor G0/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Isi periode|Koreksi/ })).toHaveCount(0);
});
