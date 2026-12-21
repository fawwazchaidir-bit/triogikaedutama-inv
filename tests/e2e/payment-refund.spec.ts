import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { login, moneyAccounts, withProgramPeriod } from "./helpers";

/**
 * REFUND pembayaran invoice (UI + API pada build produksi): uang dikembalikan kepada pelanggan tercatat SEKALI di ledger pembayaran, terhubung ke
 * pembayaran asal, memperbarui sisa tagihan, dapat membatalkan invoice dalam langkah yang sama, dan dicocokkan ke mutasi pengembalian di rekonsiliasi.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
let BANK = ""; // akun bank (WAJIB dipilih untuk penerimaan & refund uang) — diisi oleh paidInvoice

/** Invoice terbit Rp10.000.000 + satu pembayaran penuh (dibuat lewat API) → { id, number, paymentId }. */
async function paidInvoice(page: Page, note: string, amount = 10_000_000, withholding = 0): Promise<{ id: string; number: string; paymentId: string }> {
  BANK = (await moneyAccounts(page)).bank;
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  const prod = (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string;
  const draft = await page.request.post("/api/invoices", { headers: ORIGIN, data: withProgramPeriod({
    customerId: cust, invoiceDate: wib(), paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS",
    lines: [{ productId: prod, description: note, quantity: 1, unit: "Pax", unitPrice: amount, discount: 0, taxConfigId: null }],
  }) });
  const id = (await draft.json()).data.id as string;
  const issued = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} });
  expect(issued.status()).toBe(200);
  const pay = await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: id, paymentDate: wib(), amount: amount - withholding, ...(withholding ? { withholdingAmount: withholding, withholdingRef: "BP-E2E" } : {}), method: "Transfer", reference: `E2E-REF-${randomUUID().slice(0, 8)}`, cashAccountId: BANK, requestKey: randomUUID() } });
  expect(pay.status()).toBe(201);
  return { id, number: (await issued.json()).data.number as string, paymentId: (await pay.json()).data.id as string };
}
const invoiceState = async (req: APIRequestContext, id: string) => {
  const i = (await (await req.get(`/api/invoices/${id}`)).json()).data as { status: string; paymentStatus: string; amounts: { paid: number; balance: number } };
  return { status: i.status, pay: i.paymentStatus, paid: i.amounts.paid, balance: i.amounts.balance };
};
const refundBody = (over: Record<string, unknown> = {}) => ({ amount: 4_321_000, refundDate: wib(), method: "Transfer", cashAccountId: BANK, reason: "Program dibatalkan sebagian (E2E)", requestKey: randomUUID(), ...over });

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
  // akun WAJIB dipilih (tidak dipilih diam-diam); saran = akun yang menerima pembayaran asal, dapat dipakai satu klik
  await expect(dlg.getByLabel(/^Dibayar dari/)).toHaveValue("");
  await expect(dlg.getByTestId("account-suggestion")).toContainText("akun yang menerima pembayaran asal");
  await expect(dlg.getByRole("button", { name: "Simpan refund" })).toBeDisabled(); // belum memilih akun
  await dlg.getByTestId("account-suggestion").getByRole("button", { name: "Pakai saran" }).click();
  await expect(dlg.getByLabel(/^Dibayar dari/)).toHaveValue(BANK);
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
  await dlg.getByLabel(/^Dibayar dari/).selectOption(BANK);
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

test("API: refund yang salah catat dibalik (cermin persis, sekali saja) lalu dicatat ulang; refund khusus PPh (uang 0) tanpa uang keluar", async ({ page }) => {
  await login(page, "finance");
  const inv = await paidInvoice(page, "E2E balikkan refund API");
  const url = `/api/payments/${inv.paymentId}/refund`;
  const wrong = await page.request.post(url, { headers: ORIGIN, data: refundBody({ amount: 4_000_000, reference: "E2E-SALAH-API" }) });
  expect(wrong.status(), await wrong.text()).toBe(201);
  const refundId = (await wrong.json()).data.id as string;
  expect((await invoiceState(page.request, inv.id)).paid).toBe(6_000_000);
  // alasan wajib
  expect((await page.request.post(`/api/payments/${refundId}/reverse`, { headers: ORIGIN, data: { reason: "" } })).status()).toBe(422);
  const rev = await page.request.post(`/api/payments/${refundId}/reverse`, { headers: ORIGIN, data: { reason: "Nominal refund salah ketik (E2E)" } });
  expect(rev.status(), await rev.text()).toBe(200);
  expect((await rev.json()).data).toMatchObject({ entryType: "REFUND_REVERSAL", reversesPaymentId: refundId, refundsPaymentId: inv.paymentId, amount: 4_000_000 });
  expect(await invoiceState(page.request, inv.id)).toMatchObject({ paid: 10_000_000, pay: "PAID" });
  const again = await page.request.post(`/api/payments/${refundId}/reverse`, { headers: ORIGIN, data: { reason: "Dobel balikkan (E2E)" } });
  expect(again.status()).toBe(409);
  expect((await again.json()).error.reason).toBe("REFUND_ALREADY_REVERSED");
  // refund yang benar (nominal & referensi sama dengan yang dibalik) tidak dianggap serupa
  const ok = await page.request.post(url, { headers: ORIGIN, data: refundBody({ amount: 4_000_000, reference: "E2E-SALAH-API" }) });
  expect(ok.status()).toBe(201);
  const list = (await (await page.request.get(`/api/payments?invoiceId=${inv.id}&type=REFUND_REVERSAL`)).json()).data.items as { id: string }[];
  expect(list).toHaveLength(1);

  // refund khusus PPh: pembayaran 9,8jt + PPh 200rb
  const j = await paidInvoice(page, "E2E refund PPh saja API", 10_000_000, 200_000);
  const urlJ = `/api/payments/${j.paymentId}/refund`;
  expect((await page.request.post(urlJ, { headers: ORIGIN, data: refundBody({ amount: 0, withholdingAmount: 0 }) })).status()).toBe(422); // uang & PPh sama-sama 0
  expect((await page.request.post(urlJ, { headers: ORIGIN, data: refundBody({ amount: 0, withholdingAmount: 200_001, method: "Pembatalan bukti potong" }) })).status()).toBe(422); // melebihi PPh
  const pph = await page.request.post(urlJ, { headers: ORIGIN, data: refundBody({ amount: 0, withholdingAmount: 200_000, method: "Pembatalan bukti potong", reason: "Bukti potong dibatalkan pelanggan (E2E)" }) });
  expect(pph.status(), await pph.text()).toBe(201);
  expect((await pph.json()).data).toMatchObject({ entryType: "REFUND", amount: 0, withholdingAmount: -200_000 });
  expect(await invoiceState(page.request, j.id)).toMatchObject({ paid: 9_800_000, balance: 200_000 });
});

test("UI: Batalkan refund — alasan wajib, tombol hilang, baris refund 'Sudah dibalik' + baris 'Pembalikan refund'; sisa tagihan pulih", async ({ page }) => {
  await login(page, "finance");
  const inv = await paidInvoice(page, "E2E batalkan refund UI");
  const r = await page.request.post(`/api/payments/${inv.paymentId}/refund`, { headers: ORIGIN, data: refundBody({ amount: 2_500_000, reference: "E2E-UI-REV" }) });
  expect(r.status(), await r.text()).toBe(201);
  await page.goto(`/invoices/${inv.id}`);
  const row = page.getByRole("row", { name: /E2E-UI-REV/ });
  await row.getByRole("button", { name: "Batalkan refund" }).click();
  const dlg = page.getByRole("dialog", { name: /Batalkan refund yang salah catat/ });
  await expect(dlg.getByText(/Bila uang memang sudah dikembalikan ke pelanggan di bank, jangan dibatalkan/)).toBeVisible();
  await dlg.getByRole("button", { name: "Batalkan refund" }).click(); // tanpa alasan
  await expect(dlg.getByText(/Alasan pembalikan wajib diisi/).first()).toBeVisible();
  await dlg.getByLabel(/^Alasan pembatalan refund/).fill("Nominal salah ketik; transfer belum dilakukan");
  await dlg.getByRole("button", { name: "Batalkan refund" }).click();
  await expect(page.getByText("Refund dibatalkan (dibalikkan).")).toBeVisible();
  expect(await invoiceState(page.request, inv.id)).toMatchObject({ paid: 10_000_000, balance: 0, pay: "PAID" });
  await page.reload();
  await expect(page.getByText("Pembalikan refund").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /E2E-UI-REV/ }).first().getByText("Sudah dibalik")).toBeVisible();
  await expect(page.getByRole("button", { name: "Batalkan refund" })).toHaveCount(0);
  // pembayaran asal tidak lagi berstatus di-refund → dapat di-refund lagi / dibalik
  await expect(page.getByRole("button", { name: "Balikkan" })).toBeVisible();
});

test("UI: batalkan PPh dipotong saja — dialog tanpa uang keluar (tanpa metode/akun/bukti), menyimpan pembatalan PPh", async ({ page }) => {
  await login(page, "finance");
  const inv = await paidInvoice(page, "E2E refund PPh saja UI", 10_000_000, 200_000);
  // uang sudah dikembalikan lebih dulu (via API), tinggal bukti potong
  const cash = await page.request.post(`/api/payments/${inv.paymentId}/refund`, { headers: ORIGIN, data: refundBody({ amount: 9_800_000, reference: "E2E-UANG-DULU" }) });
  expect(cash.status(), await cash.text()).toBe(201);
  expect(await invoiceState(page.request, inv.id)).toMatchObject({ paid: 200_000 });
  await page.goto(`/invoices/${inv.id}`);
  await page.getByRole("button", { name: "Refund", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: /Refund pembayaran/ });
  await expect(dlg.getByTestId("refund-pph-only-note")).toContainText("tanpa uang keluar");
  await expect(dlg.getByLabel(/^Jenis refund/)).toHaveValue("WITHHOLDING_ONLY");
  await expect(dlg.getByLabel(/^Uang dikembalikan/)).toHaveCount(0);
  await expect(dlg.getByLabel(/^Metode/)).toHaveCount(0);
  await expect(dlg.getByLabel(/^Dibayar dari/)).toHaveCount(0);
  await expect(dlg.getByLabel(/^PPh dipotong yang dibatalkan/)).toHaveValue(/200\.000/);
  await dlg.getByLabel(/^Referensi pembatalan bukti potong/).fill("E2E-BATAL-BP");
  await dlg.getByLabel(/^Alasan refund/).fill("Bukti potong dibatalkan pelanggan");
  await dlg.getByRole("button", { name: "Simpan pembatalan PPh" }).click();
  await expect(page.getByText("Refund dicatat.")).toBeVisible();
  expect(await invoiceState(page.request, inv.id)).toMatchObject({ paid: 0, balance: 10_000_000 });
  await page.reload();
  await expect(page.getByText("Refund PPh").first()).toBeVisible();
  await expect(page.getByText("Pembatalan bukti potong").first()).toBeVisible();
});
