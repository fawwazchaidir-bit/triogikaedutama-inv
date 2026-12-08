import { expect, test } from "@playwright/test";
import { login, setAccrualStartDate } from "./helpers";

/**
 * TUTUP BUKU AKRUAL (WP-10, build produksi). S = hari ini (WIB): belum ada bulan ≥ S yang dapat ditutup di DB E2E, sehingga halaman Tutup Buku
 * menampilkan panel buku akrual (mulai S, belum ada bulan beku, saldo awal belum dikunci) dan kolom "Buku akrual": bulan sebelum S "—",
 * bulan berjalan "Belum dibekukan"; tidak ada tombol "Bekukan buku akrual". Tanpa buku akrual: kolom & panel tidak tampil (perilaku lama).
 */
test.describe.configure({ mode: "serial" });
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
test.afterAll(() => setAccrualStartDate(null));

test("tanpa buku akrual: halaman Tutup Buku seperti sebelum WP-10", async ({ page }) => {
  await setAccrualStartDate(null);
  await login(page, "finance");
  await page.goto("/closing");
  await expect(page.getByRole("heading", { name: "Tutup Buku", exact: true })).toBeVisible();
  await expect(page.getByTestId("accrual-lock-panel")).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: "Buku akrual" })).toHaveCount(0);
});

test("Finance: panel & kolom buku akrual; belum ada tombol bekukan", async ({ page }) => {
  await setAccrualStartDate(wib());
  await login(page, "finance");
  await page.goto("/closing");
  const panel = page.getByTestId("accrual-lock-panel");
  await expect(panel).toContainText("Buku akrual dimulai");
  await expect(panel).toContainText("Belum ada bulan yang dibekukan");
  await expect(panel).toContainText("Saldo awal akrual belum dikunci");
  await expect(panel.getByRole("link", { name: "Saldo Awal Akrual" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Buku akrual" })).toBeVisible();
  const current = page.locator('[data-testid="period-row"][data-state="CURRENT"]');
  await expect(current.getByTestId("accrual-cell")).toContainText("Belum dibekukan");
  await expect(page.getByRole("button", { name: "Bekukan buku akrual" })).toHaveCount(0);
});

test("Staf: hanya-baca (panel tampil, tanpa tombol aksi)", async ({ page }) => {
  await setAccrualStartDate(wib());
  await login(page, "staff");
  await page.goto("/closing");
  await expect(page.getByTestId("accrual-lock-panel")).toBeVisible();
  await expect(page.getByRole("button", { name: /Tutup bulan|Bekukan buku akrual|Buka kembali/ })).toHaveCount(0);
});
