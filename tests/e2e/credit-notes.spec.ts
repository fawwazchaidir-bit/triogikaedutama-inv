import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { login, moneyAccounts, setAccrualStartDate } from "./helpers";

/**
 * BUKU AKRUAL WP-05 — nota kredit (build produksi). Buku akrual dinyalakan dengan S = hari ini (WIB) agar tanggal nota kredit valid (≥ S, ≤ hari ini).
 * Staf membuat & mengajukan draft; Finance menerbitkan (nomor NK/YYYY/0001…); invoice menampilkan "Nota kredit" & "Sisa setelah nota kredit"
 * tanpa mengubah dibayar/sisa tagihan; PDF; refund ≥ S membuat nota kredit otomatis.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
test.beforeAll(() => setAccrualStartDate(wib()));
test.afterAll(() => setAccrualStartDate(null));

async function issuedInvoice(page: Page, note: string, amount = 10_000_000): Promise<{ id: string; number: string }> {
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  const prod = (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string;
  const d = wib();
  const draft = await page.request.post("/api/invoices", { headers: ORIGIN, data: {
    customerId: cust, invoiceDate: d, paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS",
    lines: [{ productId: prod, description: note, quantity: 1, unit: "Pax", unitPrice: amount, discount: 0, taxConfigId: null, programStart: d, programEnd: d }],
  } });
  expect(draft.status(), await draft.text()).toBe(201);
  const id = (await draft.json()).data.id as string;
  const issued = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} });
  expect(issued.status(), await issued.text()).toBe(200);
  return { id, number: (await issued.json()).data.number as string };
}

test("staf buat & ajukan nota kredit → Finance terbitkan → tampilan invoice + PDF; melebihi sisa ditolak", async ({ browser }) => {
  const finCtx = await browser.newContext();
  const staffCtx = await browser.newContext();
  const fin = await finCtx.newPage();
  const staff = await staffCtx.newPage();
  await login(fin, "finance");
  await login(staff, "staff");
  const inv = await issuedInvoice(fin, "E2E nota kredit");

  await staff.goto(`/invoices/${inv.id}`);
  await staff.getByTestId("credit-note-new").click();
  const dlg = staff.getByRole("dialog", { name: "Buat nota kredit" });
  await dlg.getByLabel("Nilai nota kredit (termasuk PPN)").fill("12000000");
  await dlg.getByLabel("Alasan").fill("Potongan harga E2E");
  await dlg.getByTestId("credit-note-save").click();
  await expect(dlg.getByText(/melebihi sisa tagihan/)).toBeVisible(); // > Rp10.000.000
  await dlg.getByLabel("Nilai nota kredit (termasuk PPN)").fill("2500000");
  await dlg.getByTestId("credit-note-save").click();
  await expect(dlg).toBeHidden();
  await staff.getByRole("button", { name: "Ajukan", exact: true }).click();
  await staff.getByRole("dialog").getByRole("button", { name: "Ajukan" }).click();
  await expect(staff.getByText("Menunggu persetujuan").first()).toBeVisible();
  await expect(staff.getByTestId("credit-note-issue")).toHaveCount(0); // staf tidak dapat menerbitkan

  await fin.goto(`/invoices/${inv.id}`);
  await fin.getByTestId("credit-note-issue").click();
  await fin.getByRole("dialog").getByRole("button", { name: "Terbitkan" }).click();
  await expect(fin.getByText(/^NK\/\d{4}\/\d{4}$/).first()).toBeVisible();
  await expect(fin.getByText("Sisa setelah nota kredit").first()).toBeVisible();
  await expect(fin.getByText("Rp 7.500.000").first()).toBeVisible();

  // Kas tidak berubah: dibayar 0, sisa tagihan tetap 10 juta, status pembayaran tetap UNPAID
  const a = (await (await fin.request.get(`/api/invoices/${inv.id}`)).json()).data;
  expect(a).toMatchObject({ paymentStatus: "UNPAID", creditNoteAmount: 2_500_000, balanceAfterCreditNote: 7_500_000, settledByCreditNote: false });
  expect(a.amounts).toMatchObject({ paid: 0, balance: 10_000_000 });

  // PDF
  const list = (await (await fin.request.get(`/api/invoices/${inv.id}/credit-notes`)).json()).data;
  const cn = list.items[0] as { id: string; number: string };
  const pdf = await fin.request.get(`/api/credit-notes/${cn.id}/pdf`);
  expect(pdf.status()).toBe(200);
  const dir = mkdtempSync(path.join(tmpdir(), "e2e-wp05-"));
  const f = path.join(dir, "nk.pdf");
  writeFileSync(f, await pdf.body());
  const text = execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" });
  expect(text).toContain(cn.number);
  expect(text).toContain(inv.number);
  expect(text).toContain("Potongan harga E2E");

  // Daftar nota kredit
  await fin.goto("/credit-notes");
  await expect(fin.getByText(cn.number).first()).toBeVisible();

  await finCtx.close();
  await staffCtx.close();
});

test("refund pembayaran (≥ tanggal mulai buku akrual) membuat nota kredit otomatis; pembalikan refund membatalkannya", async ({ page }) => {
  await login(page, "finance");
  const BANK = (await moneyAccounts(page)).bank;
  const inv = await issuedInvoice(page, "E2E refund NK", 5_000_000);
  const pay = await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: inv.id, paymentDate: wib(), amount: 5_000_000, method: "Transfer", reference: `E2E-NK-${randomUUID().slice(0, 8)}`, cashAccountId: BANK, requestKey: randomUUID() } });
  expect(pay.status(), await pay.text()).toBe(201);
  const paymentId = (await pay.json()).data.id as string;
  const r = await page.request.post(`/api/payments/${paymentId}/refund`, { headers: ORIGIN, data: { amount: 1_000_000, refundDate: wib(), method: "Transfer", cashAccountId: BANK, reason: "Peserta batal (E2E)", requestKey: randomUUID() } });
  expect(r.status(), await r.text()).toBe(201);
  const rj = (await r.json()).data;
  expect(rj.creditNoteNumber).toMatch(/^NK\/\d{4}\/\d{4}$/);

  await page.goto(`/invoices/${inv.id}`);
  await expect(page.getByText(rj.creditNoteNumber).first()).toBeVisible();
  await expect(page.getByText("Dari refund").first()).toBeVisible();

  const rev = await page.request.post(`/api/payments/${rj.id}/reverse`, { headers: ORIGIN, data: { reason: "Salah catat refund (E2E)" } });
  expect(rev.status(), await rev.text()).toBe(200);
  const items = (await (await page.request.get(`/api/invoices/${inv.id}/credit-notes`)).json()).data.items as { number: string; status: string }[];
  expect(items.find((x) => x.number === rj.creditNoteNumber)?.status).toBe("CANCELLED");
});
