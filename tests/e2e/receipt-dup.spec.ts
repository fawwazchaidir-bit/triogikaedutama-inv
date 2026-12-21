import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { login, moneyAccounts, withProgramPeriod } from "./helpers";

/**
 * Pengaman ganda LINTAS MODUL untuk uang masuk (DP saat invoice terbit · pembayaran invoice · penerimaan lain) pada build produksi:
 * kedua urutan, dua pengguna serentak, dan opsi tetap melanjutkan dengan alasan bila memang dua penerimaan berbeda.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

async function ids(page: Page) {
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  const prod = (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string;
  const cat = ((await (await page.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[]).find((c) => c.code === "4-2200")!.id;
  return { cust, prod, cat };
}
const draft = async (page: Page, note: string, extra: Record<string, unknown> = {}) => {
  const { cust, prod } = await ids(page);
  const d = await page.request.post("/api/invoices", { headers: ORIGIN, data: withProgramPeriod({
    customerId: cust, invoiceDate: wib(), paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS",
    lines: [{ productId: prod, description: note, quantity: 1, unit: "Pax", unitPrice: 10_000_000, discount: 0, taxConfigId: null }], ...extra,
  }) });
  expect(d.status(), await d.text()).toBe(201);
  return (await d.json()).data.id as string;
};
const issue = (page: Page, id: string, body: Record<string, unknown> = {}) => page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: body });
const dpProof = async (page: Page) => {
  const up = await page.request.post("/api/payments/proof", { headers: ORIGIN, multipart: { file: { name: "bukti-dp.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") } } });
  expect(up.status(), await up.text()).toBe(201);
  return (await up.json()).data.id as string;
};
const dpDraft = async (page: Page, bank: string, amount: number, note: string) =>
  draft(page, note, { downPayment: amount, dpReceivedDate: wib(), dpCashAccountId: bank, dpMethod: "Transfer", dpReference: `DP-${amount}`, dpProofFileId: await dpProof(page) });
const entry = async (page: Page, bank: string, amount: number, over: Record<string, unknown> = {}) =>
  page.request.post("/api/finance/entries", { headers: ORIGIN, data: { requestKey: randomUUID(), entryDate: wib(), cashAccountId: bank, counterAccountId: (await ids(page)).cat, direction: "IN", amount, description: `Setoran E2E ${amount}`, ...over } });
const pay = (page: Page, invoiceId: string, bank: string, amount: number, over: Record<string, unknown> = {}) =>
  page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId, paymentDate: wib(), amount, method: "Transfer", reference: `E2E-${amount}`, cashAccountId: bank, requestKey: randomUUID(), ...over } });

test("API urutan 1: DP lebih dulu → penerimaan lain yang sama ditahan (409), lanjut hanya dengan konfirmasi + alasan", async ({ page }) => {
  await login(page, "finance");
  const { bank } = await moneyAccounts(page);
  const inv = await issue(page, await dpDraft(page, bank, 6_123_000, "E2E DP lebih dulu"));
  expect(inv.status(), await inv.text()).toBe(200);
  const a = await entry(page, bank, 6_123_000);
  expect(a.status()).toBe(409);
  const e = (await a.json()).error;
  expect(e).toMatchObject({ code: "DUPLICATE_SUSPECTED", reason: "SIMILAR_INVOICE_PAYMENT", similarPayment: { type: "PAYMENT", isDownPayment: true, amount: 6_123_000 } });
  expect((await entry(page, bank, 6_123_000, { confirmDuplicate: true })).status()).toBe(422); // alasan wajib
  const ok = await entry(page, bank, 6_123_000, { confirmDuplicate: true, duplicateReason: "Setoran sponsor berbeda dari DP peserta (mutasi terpisah)" });
  expect(ok.status(), await ok.text()).toBe(201);
});

test("API urutan 2: penerimaan lain lebih dulu → pembayaran invoice dan DP yang sama ditahan, lanjut dengan alasan", async ({ page }) => {
  await login(page, "finance");
  const { bank } = await moneyAccounts(page);
  expect((await entry(page, bank, 7_234_000)).status()).toBe(201);
  const inv = await issue(page, await draft(page, "E2E pembayaran setelah entri"));
  const id = (await inv.json()).data.id as string;
  const a = await pay(page, id, bank, 7_234_000);
  expect(a.status()).toBe(409);
  expect((await a.json()).error).toMatchObject({ code: "DUPLICATE_SUSPECTED", reason: "SIMILAR_CASH_ENTRY", similarReceipt: { type: "CASH_ENTRY", amount: 7_234_000 } });
  expect((await pay(page, id, bank, 7_234_000, { confirmDuplicate: true })).status()).toBe(422);
  expect((await pay(page, id, bank, 7_234_000, { confirmDuplicate: true, duplicateReason: "Setoran lain itu program berbeda; ini pelunasan invoice" })).status()).toBe(201);
  // DP setelah penerimaan lain (sudah ada sejak sebelumnya)
  const dp = await issue(page, await dpDraft(page, bank, 7_234_000, "E2E DP setelah entri"));
  expect(dp.status()).toBe(409);
  expect((await dp.json()).error).toMatchObject({ reason: "DP_SIMILAR_BOOK_ITEM" });
});

test("API serentak: DP diterbitkan bersamaan dengan penerimaan lain yang sama → tepat satu lolos, satu ditahan", async ({ page }) => {
  await login(page, "finance");
  const { bank } = await moneyAccounts(page);
  for (let i = 0; i < 3; i++) {
    const amount = 8_345_000 + i * 1_000;
    const d = await dpDraft(page, bank, amount, `E2E serentak ${i}`);
    const [x, y] = await Promise.all([issue(page, d), entry(page, bank, amount)]);
    const codes = [x.status(), y.status()];
    expect(codes.filter((c) => c === 409), `putaran ${i}: ${codes}`).toHaveLength(1); // yang kedua selalu mendapat peringatan
    expect(codes.filter((c) => c === 200 || c === 201), `putaran ${i}: ${codes}`).toHaveLength(1); // dan yang pertama lolos
  }
});

test("UI: penerimaan lain yang sama dengan DP → panel peringatan dengan rincian DP; alasan wajib; tersimpan terpisah", async ({ page, browser }) => {
  await login(page, "finance");
  const { bank } = await moneyAccounts(page);
  const dpInv = await issue(page, await dpDraft(page, bank, 6_456_000, "E2E UI DP lebih dulu"));
  const dpNumber = (await dpInv.json()).data.number as string;
  const sctx = await browser.newContext();
  const s = await sctx.newPage();
  await login(s, "staff");
  await s.goto("/cash");
  await s.getByRole("button", { name: "Catat penerimaan lain" }).click();
  const d = s.getByRole("dialog", { name: "Catat penerimaan lain" });
  await d.getByLabel("Kategori").selectOption({ index: 1 });
  await d.getByLabel("Nominal").fill("6456000");
  await d.getByLabel("Keterangan").fill("E2E UI setoran sama dengan DP");
  await d.getByRole("button", { name: "Simpan", exact: true }).click();
  const warn = d.getByTestId("entry-similar-payment");
  await expect(warn).toContainText("sudah dibukukan sebagai DP invoice");
  await expect(warn).toContainText(dpNumber);
  await expect(d.getByRole("button", { name: "Simpan", exact: true })).toBeDisabled();
  await warn.getByRole("button", { name: "Tetap catat sebagai penerimaan terpisah" }).click();
  const save = d.getByRole("button", { name: "Simpan sebagai entri terpisah" });
  await expect(save).toBeDisabled(); // alasan wajib
  await d.getByLabel("Alasan pencatatan terpisah").fill("Setoran sponsor berbeda dari DP peserta");
  await save.click();
  await expect(s.getByRole("dialog")).toHaveCount(0);
  await sctx.close();
});

test("UI: pembayaran invoice yang sama dengan penerimaan lain (menunggu persetujuan) → panel peringatan; lanjut dengan alasan", async ({ page, browser }) => {
  await login(page, "finance");
  const { bank } = await moneyAccounts(page);
  const sctx = await browser.newContext();
  const s = await sctx.newPage();
  await login(s, "staff");
  const staffEntry = await s.request.post("/api/finance/entries", { headers: ORIGIN, data: { requestKey: randomUUID(), entryDate: wib(), cashAccountId: bank, counterAccountId: (await ids(page)).cat, direction: "IN", amount: 4_567_000, description: "E2E setoran staf" } });
  expect(staffEntry.status(), await staffEntry.text()).toBe(201);
  await sctx.close();
  const id = (await (await issue(page, await draft(page, "E2E UI pembayaran setelah entri"))).json()).data.id as string;
  await page.goto(`/invoices/${id}`);
  await page.getByRole("button", { name: "Catat pembayaran" }).click();
  const dlg = page.getByRole("dialog", { name: /Catat pembayaran/ });
  await dlg.getByLabel(/^Nominal/).fill("4567000");
  await dlg.getByLabel("Referensi transfer").fill("E2E-UI-ENTRI");
  await dlg.getByLabel(/^Diterima di/).selectOption(bank);
  await dlg.getByRole("button", { name: "Simpan pembayaran" }).click();
  const warn = dlg.getByTestId("payment-similar-entry");
  await expect(warn).toContainText("Penerimaan lain dengan uang yang sama sudah tercatat");
  await expect(warn).toContainText("menunggu persetujuan");
  await expect(dlg.getByRole("button", { name: "Simpan pembayaran" })).toBeDisabled();
  await warn.getByRole("button", { name: "Tetap catat sebagai pembayaran terpisah" }).click();
  const submit = dlg.getByRole("button", { name: "Simpan sebagai pembayaran terpisah" });
  await expect(submit).toBeDisabled();
  await dlg.getByLabel(/^Alasan pencatatan terpisah/).fill("Setoran staf itu program lain; ini pelunasan invoice");
  await submit.click();
  await expect(dlg).toBeHidden();
  const list = ((await (await page.request.get(`/api/payments?invoiceId=${id}&type=PAYMENT&pageSize=50`)).json()).data.items ?? []) as { amount: number }[];
  expect(list).toHaveLength(1);
});
