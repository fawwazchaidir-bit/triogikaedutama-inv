import { expect, test } from "@playwright/test";
import { login } from "./helpers";

/**
 * P2 C-16 (§7): Staf melihat daftar periksa tutup buku HANYA-BACA — tanpa pengakuan peringatan, catatan, atau tombol aksi. Penutupan tetap
 * Finance Manager/Administrator (API tutup buku → 403 untuk Staf).
 */
const ORIGIN = { Origin: "http://127.0.0.1:3100" };

test("Staf: tombol 'Lihat daftar periksa' membuka daftar periksa hanya-baca; menutup buku tetap ditolak", async ({ page }) => {
  await login(page, "staff");
  await page.goto("/closing");
  const view = page.getByRole("button", { name: "Lihat daftar periksa", exact: true }).first();
  await expect(view).toBeVisible();
  await expect(page.getByRole("button", { name: /Tutup bulan|Bekukan buku akrual|Buka kembali/ })).toHaveCount(0);
  await view.click();
  const dlg = page.getByRole("dialog", { name: /Daftar periksa penutupan/ });
  await expect(dlg).toBeVisible();
  const ro = dlg.getByTestId("checklist-readonly");
  await expect(ro.locator("[data-check]").first()).toBeVisible();
  await expect(ro.locator('input[name^="ack-"]')).toHaveCount(0);
  await expect(dlg.getByRole("textbox")).toHaveCount(0);
  await expect(dlg.getByRole("button", { name: /^Tutup (?!dialog)/ })).toHaveCount(0);
  await expect(dlg.getByText(/Syarat wajib (terpenuhi|yang belum terpenuhi)|Ada syarat wajib/)).toBeVisible();
  await dlg.getByRole("button", { name: "Tutup dialog" }).click();
  await expect(dlg).toHaveCount(0);
  const res = await page.request.post("/api/finance/periods/close", { headers: ORIGIN, data: { year: 2020, month: 1, acknowledge: [], note: "uji staf" } });
  expect(res.status()).toBe(403);
});

test("Finance: tombol tutup bulan tetap ada; tombol hanya-baca tidak tampil", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/closing");
  await expect(page.getByRole("button", { name: "Tutup bulan" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Lihat daftar periksa", exact: true })).toHaveCount(0);
});
