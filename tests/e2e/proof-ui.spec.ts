import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe.configure({ mode: "serial" });

const PDF = { name: "nota-e2e.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n") };

test.describe("bukti dokumen: lihat/unduh, kolom berkas, batal pilih berkas", () => {
  test("membatalkan pemilih berkas TIDAK menutup dialog pencatatan; kolom berkas berborder", async ({ page }) => {
    await login(page, "staff");
    await page.goto("/expenses");
    await page.getByRole("button", { name: "Catat pengeluaran" }).click();
    const dlg = page.getByRole("dialog", { name: "Catat pengeluaran" });
    const input = dlg.locator('input[type="file"]');
    // border kolom berkas terlihat (bukan 0px)
    expect(await input.evaluate((el) => getComputedStyle(el).borderTopWidth)).not.toBe("0px");
    expect(await input.evaluate((el) => getComputedStyle(el, "::file-selector-button").borderTopWidth)).not.toBe("0px");
    // Peramban menembakkan event "cancel" pada <input type=file> saat pengguna menutup pemilih berkas; event ini menggelembung ke <dialog>.
    await input.evaluate((el) => el.dispatchEvent(new Event("cancel", { bubbles: true })));
    await expect(dlg).toBeVisible();
    // Esc pada dialog tetap menutupnya
    await dlg.press("Escape");
    await expect(dlg).toBeHidden();
  });

  test("pengeluaran berbukti: ada tautan Lihat (inline, tab baru) dan Unduh (attachment)", async ({ page, request }) => {
    await login(page, "staff");
    await page.goto("/expenses");
    await page.getByRole("button", { name: "Catat pengeluaran" }).click();
    const dlg = page.getByRole("dialog", { name: "Catat pengeluaran" });
    await dlg.getByLabel("Kategori").selectOption({ label: "6-1600 — ATK & Perlengkapan Kantor" });
    await dlg.getByLabel("Nominal").fill("120000");
    await dlg.getByLabel("Keterangan").fill("ATK bukti lihat E2E");
    await dlg.locator('input[type="file"]').setInputFiles(PDF);
    await dlg.getByRole("button", { name: "Simpan" }).click();
    const row = page.getByRole("row", { name: /ATK bukti lihat E2E/ });
    await expect(row).toBeVisible();
    const lihat = row.getByRole("link", { name: "Lihat" });
    const unduh = row.getByRole("link", { name: "Unduh" });
    await expect(lihat).toHaveAttribute("target", "_blank");
    const viewHref = (await lihat.getAttribute("href"))!;
    const dlHref = (await unduh.getAttribute("href"))!;
    expect(viewHref).toMatch(/^\/api\/files\/[0-9a-f-]+\?view=1$/);
    expect(dlHref).not.toContain("view=1");
    const v = await page.request.get(viewHref);
    expect(v.status()).toBe(200);
    expect(v.headers()["content-disposition"]).toMatch(/^inline/);
    expect(v.headers()["content-type"]).toBe("application/pdf");
    expect(v.headers()["x-content-type-options"]).toBe("nosniff");
    const d = await page.request.get(dlHref);
    expect(d.headers()["content-disposition"]).toMatch(/^attachment/);
    // tanpa sesi → tidak bisa dibuka
    const anon = await request.get(viewHref);
    expect(anon.status()).toBeGreaterThanOrEqual(401);
  });
});
