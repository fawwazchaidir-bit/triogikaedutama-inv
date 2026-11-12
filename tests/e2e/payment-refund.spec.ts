import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { login } from "./helpers";

/**
 * REFUND pembayaran invoice (UI + API pada build produksi): uang dikembalikan kepada pelanggan tercatat SEKALI di ledger pembayaran, terhubung ke
 * pembayaran asal, memperbarui sisa tagihan, dapat membatalkan invoice dalam langkah yang sama, dan dicocokkan ke mutasi pengembalian di rekonsiliasi.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

/** Invoice terbit Rp10.000.000 + satu pembayaran penuh (dibuat lewat API) → { id, number, paymentId }. */
async function paidInvoice(page: Page, note: string, amount = 10_000_000): Promise<{ id: string; number: string; paymentId: string }> {
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  const prod = (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string;
  const draft = await page.request.post("/api/invoices", { headers: ORIGIN, data: {
    customerId: cust, invoiceDate: wib(), paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS",
    lines: [{ productId: prod, description: note, quantity: 1, unit: "Pax", unitPrice: amount, discount: 0, taxConfigId: null }],
  } });
  const id = (await draft.json()).data.id as string;
  const issued = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} });
  expect(issued.status()).toBe(200);
  const pay = await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: id, paymentDate: wib(), amount, method: "Transfer", reference: `E2E-REF-${randomUUID().slice(0, 8)}`, requestKey: randomUUID() } });
  expect(pay.status()).toBe(201);
  return { id, number: (await issued.json()).data.number as string, paymentId: (await pay.json()).data.id as string };
}
const invoiceState = async (req: APIRequestContext, id: string) => {
  const i = (await (await req.get(`/api/invoices/${id}`)).json()).data as { status: string; paymentStatus: string; amounts: { paid: number; balance: number } };
  return { status: i.status, pay: i.paymentStatus, paid: i.amounts.paid, balance: i.amounts.balance };
};
const refundBody = (over: Record<string, unknown> = {}) => ({ amount: 4_321_000, refundDate: wib(), method: "Transfer", reason: "Program dibatalkan sebagian (E2E)", requestKey: randomUUID(), ...over });

test("API refund: ID wajib; kirim ulang → 200 sama; ID sama isi beda → 409; serupa → 409; melebihi → 422; pembalikan setelah refund → 409; staf → 403", async ({ page, browser }) => {
  await login(page, "finance");
  const inv = await paidInvoice(page, "E2E refund API");
  const url = `/api/payments/${inv.paymentId}/refund`;
  const body = refundBody({ reference: "E2E-REFUND-API" });
  expect((await page.request.post(url, { headers: ORIGIN, data: { ...body, requestKey: undefined } })).status()).toBe(422); // tanpa ID
  expect((await page.request.post(url, { headers: ORIGIN, data: refundBody({ amount: 10_000_001 }) })).status()).toBe(422); // melebihi pembayaran asal

  const a = await page.request.post(url, { headers: ORIGIN, data: body });
  expect(a.status(), await a.text()).toBe(201);
  const aj = (await a.json()).data;
  expect(aj).toMatchObject({ entryType: "REFUND", refundsPaymentId: inv.paymentId, amount: -4_321_000 });
  expect(await invoiceState(page.request, inv.id)).toMatchObject({ status: "ISSUED", pay: "PARTIALLY_PAID", paid: 5_679_000, balance: 4_321_000 });

  const b = await page.request.post(url, { headers: ORIGIN, data: body });
  expect(b.status()).toBe(200);
  expect((await b.json()).data).toMatchObject({ id: aj.id, replayed: true });
  expect((await invoiceState(page.request, inv.id)).paid).toBe(5_679_000); // dampak hanya sekali

  const c = await page.request.post(url, { headers: ORIGIN, data: { ...body, amount: 1_000_000 } });
  expect(c.status()).toBe(409);
  expect((await c.json()).error.reason).toBe("REQUEST_KEY_MISMATCH");

  const d = await page.request.post(url, { headers: ORIGIN, data: { ...body, requestKey: randomUUID() } });
  expect(d.status()).toBe(409);
  const dj = (await d.json()).error;
  expect(dj.code).toBe("DUPLICATE_SUSPECTED");
  expect(dj.similar).toMatchObject({ amount: 4_321_000 });
  expect((await page.request.post(url, { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), confirmDuplicate: true } })).status()).toBe(422); // alasan wajib

  const rev = await page.request.post(`/api/payments/${inv.paymentId}/reverse`, { headers: ORIGIN, data: { reason: "Coba balikkan setelah refund" } });
  expect(rev.status()).toBe(409);
  expect((await rev.json()).error.reason).toBe("PAYMENT_ALREADY_REFUNDED");

  // pemulihan & daftar
  expect((await (await page.request.get(`/api/payments/request/${body.requestKey}`)).json()).data.id).toBe(aj.id);
  const list = (await (await page.request.get(`/api/payments?invoiceId=${inv.id}&type=REFUND`)).json()).data.items as { id: string }[];
  expect(list.map((x) => x.id)).toEqual([aj.id]);

  // staf tidak berhak
  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  expect((await sp.request.post(url, { headers: ORIGIN, data: refundBody({ amount: 1_000 }) })).status()).toBe(403);
  await sctx.close();
});

test("UI refund PENUH + batalkan invoice: dialog terisi penuh, opsi batalkan hanya muncul saat refund mengosongkan pembayaran; invoice menjadi Dibatalkan", async ({ page }) => {
  await login(page, "finance");
  const inv = await paidInvoice(page, "E2E refund penuh");
  await page.goto(`/invoices/${inv.id}`);
  await page.getByRole("button", { name: "Refund", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: /Refund pembayaran/ });
  await expect(dlg.getByText(/Jangan mencatatnya lagi sebagai pengeluaran biasa/)).toBeVisible();
  await expect(dlg.getByLabel(/^Uang dikembalikan/)).toHaveValue(/10\.000\.000/);
  await expect(dlg.getByLabel(/^Uang dikembalikan/)).toBeDisabled(); // refund penuh: nominal terkunci
  await expect(dlg.getByLabel(/Program dibatalkan/)).toBeVisible();
  await dlg.getByLabel(/^Alasan refund/).fill("Program dibatalkan pelanggan; dana dikembalikan penuh");
  await dlg.getByLabel(/Program dibatalkan/).check();
  // alasan pembatalan wajib
  await dlg.getByRole("button", { name: "Simpan refund & batalkan invoice" }).click();
  await expect(dlg.getByText(/Alasan pembatalan wajib diisi/)).toBeVisible();
  await dlg.getByLabel(/^Alasan pembatalan invoice/).fill("Program dibatalkan pelanggan");
  await dlg.getByRole("button", { name: "Simpan refund & batalkan invoice" }).click();
  await expect(page.getByText("Refund dicatat dan invoice dibatalkan.")).toBeVisible();
  await expect(page.getByRole("dialog", { name: /Refund pembayaran/ })).toHaveCount(0);
  expect(await invoiceState(page.request, inv.id)).toMatchObject({ status: "CANCELLED", paid: 0 });
  // riwayat tetap utuh: pembayaran asal + refund
  const rows = (await (await page.request.get(`/api/payments?invoiceId=${inv.id}&pageSize=50`)).json()).data.items as { entryType: string }[];
  expect(rows.map((r) => r.entryType).sort()).toEqual(["PAYMENT", "REFUND"]);
  await page.reload();
  await expect(page.getByText("Refund", { exact: true }).first()).toBeVisible();
});

test("UI refund SEBAGIAN: tanpa opsi batalkan; sisa tagihan muncul; tombol Balikkan hilang; lencana 'Di-refund'", async ({ page }) => {
  await login(page, "finance");
  const inv = await paidInvoice(page, "E2E refund sebagian");
  await page.goto(`/invoices/${inv.id}`);
  await page.getByRole("button", { name: "Refund", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: /Refund pembayaran/ });
  await dlg.getByLabel(/^Jenis refund/).selectOption("PARTIAL");
  await dlg.getByLabel(/^Uang dikembalikan/).fill("2500000");
  await expect(dlg.getByLabel(/Program dibatalkan/)).toHaveCount(0); // belum mengosongkan pembayaran
  await dlg.getByLabel(/^Referensi transfer refund/).fill("E2E-UI-PARTIAL");
  await dlg.getByLabel(/^Alasan refund/).fill("Peserta berkurang dua orang");
  await dlg.getByRole("button", { name: "Simpan refund" }).click();
  await expect(page.getByText("Refund dicatat.")).toBeVisible();
  expect(await invoiceState(page.request, inv.id)).toMatchObject({ status: "ISSUED", pay: "PARTIALLY_PAID", paid: 7_500_000, balance: 2_500_000 });
  await page.reload();
  await expect(page.getByText(/Di-refund/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Balikkan" })).toHaveCount(0); // pembayaran yang sudah di-refund tidak dapat dibalik
  await expect(page.getByRole("button", { name: "Refund", exact: true })).toBeVisible(); // sisanya masih dapat di-refund
});

test("Rekonsiliasi: refund muncul sebagai transaksi buku negatif, dicocokkan otomatis ke mutasi keluar; petunjuk refund pada baris uang keluar yang belum cocok", async ({ page }) => {
  await login(page, "finance");
  const inv = await paidInvoice(page, "E2E refund bank", 10_000_000);
  const REF = 3_456_000;
  const r = await page.request.post(`/api/payments/${inv.paymentId}/refund`, { headers: ORIGIN, data: refundBody({ amount: REF, reference: "E2E-BANK-REF" }) });
  expect(r.status(), await r.text()).toBe(201);
  const refundId = (await r.json()).data.id as string;

  const accts = (await (await page.request.get("/api/finance/cash-accounts/options")).json()).data as { id: string; name: string }[];
  const bank = accts.find((a) => a.name === "Bank Mandiri IDR")!;
  const overview = async () => ((await (await page.request.get("/api/finance/bank/overview")).json()).data as { accountId: string; nextStart: string; suggestedOpening: number | null }[]).find((o) => o.accountId === bank.id)!;
  // Spesifikasi lain dapat meninggalkan rekening koran DRAFT yang periodenya berakhir hari ini (periode berikutnya jadi "besok"): arsipkan dulu agar jendela impor terbuka.
  let ov = await overview();
  if (ov.nextStart > wib()) {
    const sts = (await (await page.request.get(`/api/finance/bank/statements?cashAccountId=${bank.id}`)).json()).data as { id: string; status: string; periodEnd: string }[];
    for (const x of sts.filter((x) => x.status === "DRAFT" && x.periodEnd >= wib())) {
      const a = await page.request.post(`/api/finance/bank/statements/${x.id}/archive`, { headers: ORIGIN, data: { reason: "Pembersihan uji E2E refund" } });
      expect(a.status(), await a.text()).toBe(200);
    }
    ov = await overview();
  }
  expect(ov.nextStart <= wib(), `periode impor tersedia (nextStart=${ov.nextStart})`).toBe(true);
  const [y, m, d] = wib().split("-");
  const opening = ov.suggestedOpening ?? 1_000_000;
  const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const st = await page.request.post("/api/finance/bank/statements", { headers: ORIGIN, data: {
    cashAccountId: bank.id, periodStart: ov.nextStart, periodEnd: wib(), openingBalance: opening, closingBalance: opening - REF - 12_345, label: "E2E refund",
    csv: { text: `Tanggal;Keterangan;Debet;Kredit\n${d}/${m}/${y};TRF KELUAR PENGEMBALIAN E2E;${fmt(REF)};\n${d}/${m}/${y};BIAYA LAIN E2E;${fmt(12_345)};\n` },
  } });
  expect(st.status(), await st.text()).toBe(201);
  const stId = (await st.json()).data.id as string;
  try {
    await page.goto(`/reconciliation/${stId}`);
    // refund tampil sebagai transaksi buku yang beredar dengan label Refund
    await expect(page.getByText(/Refund pembayaran invoice/).first()).toBeVisible();
    // petunjuk pada baris uang keluar yang belum cocok
    const other = page.getByTestId("bank-line").filter({ hasText: "BIAYA LAIN E2E" });
    await other.getByRole("button", { name: "Catat dari mutasi" }).click();
    const dlg = page.getByRole("dialog", { name: "Catat dari mutasi bank" });
    await expect(dlg.getByTestId("refund-hint")).toContainText("Pengembalian dana ke pelanggan");
    await dlg.getByRole("button", { name: "Batal" }).click();
    // pencocokan otomatis: baris pengembalian ↔ refund (nominal + tanggal)
    await page.getByRole("button", { name: "Pencocokan otomatis" }).click();
    await expect(page.getByText("Pencocokan otomatis selesai.")).toBeVisible();
    const ws = (await (await page.request.get(`/api/finance/bank/statements/${stId}`)).json()).data as { lines: { description: string; matches: { itemKey: string }[] }[] };
    const line = ws.lines.find((l) => l.description.includes("PENGEMBALIAN"))!;
    expect(line.matches.map((x) => x.itemKey)).toEqual([`PAYMENT:${refundId}`]);
    // pembayaran asal tidak ikut terikat ke baris ini (riwayat pencocokan masuk tidak diubah)
    expect(ws.lines.flatMap((l) => l.matches.map((x) => x.itemKey))).not.toContain(`PAYMENT:${inv.paymentId}`);
  } finally {
    await page.request.post(`/api/finance/bank/statements/${stId}/archive`, { headers: ORIGIN, data: { reason: "Pembersihan uji E2E refund" } });
  }
});
