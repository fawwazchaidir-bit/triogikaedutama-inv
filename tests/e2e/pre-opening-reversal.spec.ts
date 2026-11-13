import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { login } from "./helpers";

/**
 * Pembalikan atas pembayaran yang bertanggal SEBELUM saldo awal akunnya (kasus invoice 01151): daftar "Pembalikan perlu klasifikasi", keputusan per pembalikan (salah catat
 * vs uang nyata), dan dialog Balikkan yang meminta sifat pembalikan. Data lama dibentuk lewat SQL (aplikasi tidak lagi menerima pembayaran sebelum saldo awal).
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const day = (n = 0) => new Date(Date.now() + 7 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
test.afterAll(async () => { await db.$disconnect(); });
const shift = async (id: string, date: string) => {
  await db.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try { await db.$executeRawUnsafe(`UPDATE payments SET "paymentDate" = '${date}' WHERE id = '${id}'`); } finally { await db.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); }
};
const NAME = `BNI E2E ${randomUUID().slice(0, 4)}`;
let bniId = "";
let inv2Id = "";

test("siapkan: akun BNI (saldo awal 3 hari lalu) + invoice 01151-like: pembayaran salah tanggal sebelum saldo awal, dibalik, dicatat ulang", async ({ page, browser }) => {
  const actx = await browser.newContext();
  const ap = await actx.newPage();
  await login(ap, "admin");
  const coa = ((await (await ap.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[]).find((x) => x.code === "1-1200")!;
  const acct = await ap.request.post("/api/finance/cash-accounts", { headers: ORIGIN, data: { name: NAME, kind: "BANK", coaAccountId: coa.id, openingBalance: 1_000_000, openingDate: day(-3), isDefault: false } });
  expect(acct.status(), await acct.text()).toBe(201);
  bniId = (await acct.json()).data.id as string;
  await actx.close();

  await login(page, "finance");
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  const prod = (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string;
  const mkInvoice = async (note: string) => {
    const d = await page.request.post("/api/invoices", { headers: ORIGIN, data: { customerId: cust, invoiceDate: day(-6), paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS", lines: [{ productId: prod, description: note, quantity: 1, unit: "Pax", unitPrice: 10_000_000, discount: 0, taxConfigId: null }] } });
    const id = (await d.json()).data.id as string;
    expect((await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} })).status()).toBe(200);
    return id;
  };
  const pay = async (invoiceId: string, ref: string) => {
    const r = await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId, paymentDate: day(-3), amount: 10_000_000, method: "Transfer", reference: ref, cashAccountId: bniId, confirmOpeningDate: true, requestKey: randomUUID() } });
    expect(r.status(), await r.text()).toBe(201);
    return (await r.json()).data.id as string;
  };
  const inv = await mkInvoice("E2E 01151-like");
  const p1 = await pay(inv, "SALAH-TGL");
  const rev = await page.request.post(`/api/payments/${p1}/reverse`, { headers: ORIGIN, data: { reason: "Salah tanggal (E2E)" } });
  expect(rev.status(), await rev.text()).toBe(200);
  await shift(p1, day(-4)); await shift((await rev.json()).data.id, day(-1)); // keadaan DATA LAMA
  await pay(inv, "TRF-NYATA"); // pembayaran pengganti = uang nyata
  // satu pembayaran lama lagi (sebelum saldo awal) yang belum dibalik, untuk dialog Balikkan
  inv2Id = await mkInvoice("E2E pembayaran lama");
  const p7 = await pay(inv2Id, "LAMA-7");
  await shift(p7, day(-5)); // pembayaran lama sebelum saldo awal, belum dibalik
});

test("sebelum diputuskan: peringatan di Kas & Bank + daftar menampilkan bukti, saran, dan dampak; saldo BNI belum berubah (tidak ada perubahan diam-diam)", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/cash");
  await expect(page.getByText(/pembalikan atas pembayaran bertanggal sebelum saldo awal akun belum diklasifikasikan/)).toBeVisible();
  await page.goto(`/cash?account=${bniId}`);
  const card = page.getByRole("link", { name: new RegExp(NAME) }).first();
  await expect(card).toContainText("Rp 1.000.000"); // 1jt + 10jt (pengganti) − 10jt (pembalik tanpa pasangan)
  await page.goto("/cash/reversals");
  const item = page.getByTestId("reversal-review-item").filter({ hasText: NAME });
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("Belum diputuskan — dihitung");
  await expect(item).toContainText("belum tercocok dengan mutasi bank");
  await expect(item).toContainText("Bila dinyatakan salah catat: saldo akun Rp 10.000.000 lebih tinggi");
  await expect(item).toContainText(/Saran:.*salah catat/);
});

test("Finance menyatakan SALAH CATAT dengan alasan: saldo BNI = bank (11jt), peringatan hilang, riwayat & audit tercatat; tombol hanya untuk yang berwenang", async ({ page, browser }) => {
  await login(page, "finance");
  await page.goto("/cash/reversals");
  const item = page.getByTestId("reversal-review-item").filter({ hasText: NAME });
  await item.getByRole("button", { name: "Klasifikasikan" }).click();
  const dlg = page.getByRole("dialog", { name: /Klasifikasikan pembalikan/ });
  await expect(dlg.getByTestId("reversal-suggestion")).toContainText("salah catat");
  await expect(dlg.getByRole("button", { name: "Simpan keputusan" })).toBeDisabled(); // belum memilih + tanpa alasan
  await dlg.getByLabel(/Salah catat/).check();
  await dlg.getByLabel(/Alasan & bukti/).fill("Uang nyata masuk (mutasi TRF-NYATA); pembayaran SALAH-TGL salah tanggal");
  await dlg.getByRole("button", { name: "Simpan keputusan" }).click();
  await expect(page.getByText("Pembalikan dinyatakan salah catat: dilewati bersama pembayaran aslinya.")).toBeVisible();
  await page.goto(`/cash?account=${bniId}`);
  await expect(page.getByRole("link", { name: new RegExp(NAME) }).first()).toContainText("Rp 11.000.000");
  await page.goto("/cash/reversals?status=DECIDED");
  const done = page.getByTestId("reversal-review-item").filter({ hasText: NAME });
  await expect(done).toContainText("Salah catat — dilewati");
  await done.getByText(/Riwayat keputusan/).click();
  await expect(done).toContainText("mutasi TRF-NYATA");
  // staf tidak berwenang memutuskan (API 403)
  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  const list = (await (await page.request.get("/api/finance/reversal-reviews?status=ALL")).json()).data as { reversalId: string }[];
  const rid = list.find((x) => x.reversalId)!.reversalId;
  expect((await sp.request.post(`/api/finance/reversal-reviews/${rid}`, { headers: ORIGIN, data: { kind: "MONEY_MOVED", reason: "Uji izin staf" } })).status()).toBe(403);
  await sctx.close();
});

test("dialog Balikkan atas pembayaran sebelum saldo awal: wajib menyatakan sifat; 'uang nyata' diarahkan ke Refund; 'salah catat' membuat pembalik netral (saldo tidak bergeser)", async ({ page }) => {
  await login(page, "finance");
  await page.goto(`/invoices/${inv2Id}`);
  const row = page.getByRole("row", { name: /LAMA-7/ });
  await row.getByRole("button", { name: "Balikkan" }).click();
  const dlg = page.getByRole("dialog", { name: /Balikkan pembayaran/ });
  const confirm = dlg.getByRole("button", { name: "Balikkan pembayaran" });
  await expect(dlg.getByTestId("pre-opening-reversal")).toContainText("tidak pernah menghitungnya");
  await dlg.getByLabel(/Alasan pembalikan/).fill("Salah tanggal (E2E)");
  await expect(confirm).toBeDisabled(); // sifat belum dipilih
  await dlg.getByLabel(/Uang memang sudah masuk lalu dikembalikan/).check();
  await expect(dlg.getByTestId("pre-opening-reversal")).toContainText("gunakan tombol Refund");
  await expect(confirm).toBeDisabled();
  await dlg.getByLabel(/^Salah catat/).check();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByText("Pembayaran dibalikkan.")).toBeVisible();
  await page.goto(`/cash?account=${bniId}`);
  await expect(page.getByRole("link", { name: new RegExp(NAME) }).first()).toContainText("Rp 11.000.000"); // pembalik ikut dilewati
  await page.goto("/cash/reversals?status=DECIDED");
  await expect(page.getByTestId("reversal-review-item").filter({ hasText: NAME })).toHaveCount(2); // keputusan dibuat satu transaksi dengan pembalikannya
});
