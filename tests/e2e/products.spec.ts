import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe.configure({ mode: "serial" });

test.describe("Produk & Layanan: Staf Administrasi Keuangan dan Finance Manager dapat menambah produk", () => {
  for (const [who, kode, nama] of [["staff", "E2E-STAF-1", "Modul Uji Alfa (E2E Staf)"], ["finance", "E2E-FM-1", "Modul Uji Beta (E2E FM)"]] as const) {
    test(`${who}: tombol Tambah produk tampil dan produk tersimpan`, async ({ page }) => {
      await login(page, who);
      await page.goto("/products");
      await page.getByRole("button", { name: "Tambah produk" }).click();
      const dlg = page.getByRole("dialog", { name: "Tambah produk" });
      await dlg.getByLabel(/^Kode produk/).fill(kode);
      await dlg.getByLabel(/^Nama produk/).fill(nama);
      await dlg.getByLabel(/^Harga default/).fill("1250000");
      await dlg.getByRole("button", { name: "Simpan" }).click();
      await expect(page.getByText("Produk ditambahkan.")).toBeVisible();
      const row = page.getByRole("row", { name: new RegExp(nama.replace(/[()]/g, "\\$&")) });
      await expect(row).toBeVisible();
      await expect(row.getByRole("button", { name: "Edit" })).toBeVisible();
    });
  }

  test("API: staf dapat POST /api/products", async ({ page }) => {
    await login(page, "staff");
    const res = await page.request.post("/api/products", { headers: { Origin: "http://127.0.0.1:3100" }, data: { code: "E2E-API-1", name: "Modul Uji Gamma API", unit: "Pax", defaultPrice: 1000 } });
    expect(res.status()).toBe(201);
  });
});
