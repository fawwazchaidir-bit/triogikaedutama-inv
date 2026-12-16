import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { login, moneyAccounts, withProgramPeriod } from "./helpers";

test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

/** Invoice terbit Rp10.000.000 baru (dibuat Finance Manager lewat API) → id + nomor. */
async function newInvoice(page: Page, note: string): Promise<{ id: string; number: string }> {
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  const prod = (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string;
  const draft = await page.request.post("/api/invoices", { headers: ORIGIN, data: withProgramPeriod({
    customerId: cust, invoiceDate: wib(), paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS",
    lines: [{ productId: prod, description: note, quantity: 1, unit: "Pax", unitPrice: 10_000_000, discount: 0, taxConfigId: null }],
  }) });
  const id = (await draft.json()).data.id as string;
  const issued = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} });
  expect(issued.status()).toBe(200);
  return { id, number: (await issued.json()).data.number as string };
}
const payments = async (page: Page, invoiceId: string) => ((await (await page.request.get(`/api/payments?invoiceId=${invoiceId}&type=PAYMENT&pageSize=50`)).json()).data.items ?? []) as { id: string; amount: number }[];

test.describe("pembayaran anti-ganda (UI + API)", () => {
  test("API: ID permintaan wajib; kirim ulang → 200 + pembayaran yang sama; ID sama isi beda → 409", async ({ page }) => {
    await login(page, "finance");
    const inv = await newInvoice(page, "API idempotent");
    const { bank } = await moneyAccounts(page);
    const key = randomUUID();
    const data = { invoiceId: inv.id, paymentDate: wib(), amount: 3_000_000, method: "Transfer", reference: "E2E-API-1", cashAccountId: bank };
    expect((await page.request.post("/api/payments", { headers: ORIGIN, data: { ...data, cashAccountId: null, requestKey: randomUUID() } })).status()).toBe(422); // akun wajib
    expect((await page.request.post("/api/payments", { headers: ORIGIN, data })).status()).toBe(422); // tanpa ID
    const a = await page.request.post("/api/payments", { headers: ORIGIN, data: { ...data, requestKey: key } });
    expect(a.status()).toBe(201);
    const b = await page.request.post("/api/payments", { headers: ORIGIN, data: { ...data, requestKey: key } });
    expect(b.status()).toBe(200);
    expect((await b.json()).data).toMatchObject({ id: (await a.json()).data.id, replayed: true });
    const c = await page.request.post("/api/payments", { headers: ORIGIN, data: { ...data, amount: 5_000_000, requestKey: key } });
    expect(c.status()).toBe(409);
    expect((await c.json()).error.reason).toBe("REQUEST_KEY_MISMATCH");
    expect(await payments(page, inv.id)).toHaveLength(1);
    // pemulihan
    const rec = await page.request.get(`/api/payments/request/${key}`);
    expect((await rec.json()).data.id).toBe((await a.json()).data.id);
    expect((await (await page.request.get(`/api/payments/request/${randomUUID()}`)).json()).data).toBeNull();
  });

  test("UI: pembayaran serupa → peringatan dengan ringkasan; 'Lihat pembayaran sebelumnya'; konfirmasi wajib beralasan; tersimpan", async ({ page }) => {
    await login(page, "finance");
    const inv = await newInvoice(page, "UI serupa");
    const { bank } = await moneyAccounts(page);
    await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: inv.id, paymentDate: wib(), amount: 3_000_000, method: "Transfer", reference: "E2E-UI-1", cashAccountId: bank, requestKey: randomUUID() } });
    await page.goto(`/invoices/${inv.id}`);
    await page.getByRole("button", { name: "Catat pembayaran" }).click();
    const dlg = page.getByRole("dialog", { name: /Catat pembayaran/ });
    await dlg.getByLabel(/^Nominal/).fill("3000000");
    await dlg.getByLabel("Referensi transfer").fill("E2E-UI-1");
    await expect(dlg.getByRole("button", { name: "Simpan pembayaran" })).toBeDisabled(); // akun belum dipilih → tidak bisa disimpan
    await dlg.getByLabel(/^Diterima di/).selectOption(bank);
    await dlg.getByRole("button", { name: "Simpan pembayaran" }).click();
    const warn = dlg.getByText("Pembayaran serupa sudah tercatat");
    await expect(warn).toBeVisible();
    await expect(dlg.getByText(/Rp\s?3\.000\.000 melalui transfer/)).toBeVisible();
    await expect(dlg.getByText("Periksa apakah ini transaksi yang sama sebelum melanjutkan.")).toBeVisible();
    await expect(dlg.getByRole("link", { name: "Lihat pembayaran sebelumnya" })).toHaveAttribute("target", "_blank");
    await expect(dlg.getByRole("button", { name: "Simpan pembayaran" })).toBeDisabled(); // tidak bisa melanjutkan tanpa memilih
    await dlg.getByRole("button", { name: "Tetap catat sebagai pembayaran terpisah" }).click();
    const submit = dlg.getByRole("button", { name: "Simpan sebagai pembayaran terpisah" });
    await expect(submit).toBeDisabled(); // alasan wajib
    await dlg.getByLabel(/^Alasan pencatatan terpisah/).fill("Cicilan kedua, nominal sama");
    await submit.click();
    await expect(dlg).toBeHidden();
    expect(await payments(page, inv.id)).toHaveLength(2);
    // mengubah isian membatalkan peringatan
  });

  test("UI: koneksi putus setelah server menyimpan → kirim ulang aman (ID sama) → hanya 1 pembayaran", async ({ page }) => {
    await login(page, "finance");
    const inv = await newInvoice(page, "UI putus");
    const { bank } = await moneyAccounts(page);
    await page.goto(`/invoices/${inv.id}`);
    await page.getByRole("button", { name: "Catat pembayaran" }).click();
    const dlg = page.getByRole("dialog", { name: /Catat pembayaran/ });
    await dlg.getByLabel(/^Nominal/).fill("2000000");
    await dlg.getByLabel("Referensi transfer").fill("E2E-NET-1");
    await dlg.getByLabel(/^Diterima di/).selectOption(bank);
    let dropped = false;
    await page.route("**/api/payments", async (route) => {
      if (route.request().method() !== "POST" || dropped) return route.continue();
      dropped = true;
      await route.fetch(); // permintaan SAMPAI ke server dan tersimpan …
      await route.abort("connectionreset"); // … tetapi jawabannya hilang di jalan
    });
    await dlg.getByRole("button", { name: "Simpan pembayaran" }).click();
    await expect(dlg.getByText(/Tidak dapat terhubung ke server/)).toBeVisible();
    await expect(dlg.getByText(/mungkin sudah tersimpan/)).toBeVisible();
    expect(await payments(page, inv.id)).toHaveLength(1); // sudah tersimpan di server
    await dlg.getByRole("button", { name: "Simpan pembayaran" }).click(); // kirim ulang dengan ID yang sama
    await expect(dlg).toBeHidden();
    expect(await payments(page, inv.id)).toHaveLength(1); // tetap 1
  });

  test("UI: halaman dimuat ulang setelah koneksi putus → dialog memulihkan isian dan 'Periksa status' menunjukkan sudah tersimpan", async ({ page }) => {
    await login(page, "finance");
    const inv = await newInvoice(page, "UI pulih");
    const { bank } = await moneyAccounts(page);
    await page.goto(`/invoices/${inv.id}`);
    await page.getByRole("button", { name: "Catat pembayaran" }).click();
    const dlg = page.getByRole("dialog", { name: /Catat pembayaran/ });
    await dlg.getByLabel(/^Nominal/).fill("1000000");
    await dlg.getByLabel("Referensi transfer").fill("E2E-REC-1");
    await dlg.getByLabel(/^Diterima di/).selectOption(bank);
    await page.route("**/api/payments", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fetch();
      await route.abort("connectionreset");
    });
    await dlg.getByRole("button", { name: "Simpan pembayaran" }).click();
    await expect(dlg.getByText(/Tidak dapat terhubung ke server/)).toBeVisible();
    await page.unroute("**/api/payments");
    await page.reload(); // pengguna memuat ulang halaman
    await page.getByRole("button", { name: "Catat pembayaran" }).click();
    const dlg2 = page.getByRole("dialog", { name: /Catat pembayaran/ });
    await expect(dlg2.getByText("Ada pengiriman pembayaran yang belum terkonfirmasi")).toBeVisible();
    await expect(dlg2.getByLabel("Referensi transfer")).toHaveValue("E2E-REC-1"); // isian dipulihkan
    await dlg2.getByRole("button", { name: "Periksa status" }).click();
    await expect(dlg2.getByText("Pembayaran ini sudah tersimpan")).toBeVisible();
    await dlg2.getByRole("button", { name: "Selesai" }).click();
    await expect(dlg2).toBeHidden();
    expect(await payments(page, inv.id)).toHaveLength(1);
    // pembukaan berikutnya bersih (tidak ada pemulihan lagi)
    await page.getByRole("button", { name: "Catat pembayaran" }).click();
    await expect(page.getByRole("dialog", { name: /Catat pembayaran/ }).getByText("Ada pengiriman pembayaran yang belum terkonfirmasi")).toHaveCount(0);
  });
});
