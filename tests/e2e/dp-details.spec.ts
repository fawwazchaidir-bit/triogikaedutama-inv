import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { login, moneyAccounts, withProgramPeriod } from "./helpers";

/**
 * Rincian DP di draft invoice + akun kas/bank WAJIB + tanggal saldo awal (UI + API pada build produksi).
 * Aturan: DP diterima disimpan di draft & diperiksa Finance Manager; tanggal+akun+metode wajib jelas sebelum DP dibukukan; invoice tanpa DP tetap boleh terbit;
 * terbit + DP dibukukan berhasil/gagal bersama; penerimaan uang baru tanpa akun / sebelum saldo awal ditolak; pada tanggal saldo awal perlu konfirmasi.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wibDate = (offsetDays = 0) => new Date(Date.now() + 7 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

/** Bukti penerimaan DP contoh (PDF) diunggah lewat API; DP yang diajukan/diterbitkan WAJIB berbukti (keputusan pemilik). */
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");
async function ids(page: Page) {
  const up = await page.request.post("/api/payments/proof", { headers: ORIGIN, multipart: { file: { name: "bukti-dp.pdf", mimeType: "application/pdf", buffer: PDF } } });
  expect(up.status(), await up.text()).toBe(201);
  return {
    cust: (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string,
    prod: (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string,
    proof: (await up.json()).data.id as string,
  };
}
const draftBody = (c: { cust: string; prod: string; proof: string }, note: string, extra: Record<string, unknown> = {}) => withProgramPeriod({
  customerId: c.cust, invoiceDate: wibDate(), paymentMethod: "Transfer", paymentTermDays: 7, dueDateBasis: "CALENDAR_DAYS",
  lines: [{ productId: c.prod, description: note, quantity: 1, unit: "Pax", unitPrice: 10_000_000, discount: 0, taxConfigId: null }],
  ...(Number(extra.downPayment ?? 0) > 0 && !("dpProofFileId" in extra) ? { dpProofFileId: c.proof } : {}), ...extra,
} as Record<string, unknown>);
const payments = async (page: Page, invoiceId: string) => ((await (await page.request.get(`/api/payments?invoiceId=${invoiceId}&type=PAYMENT&pageSize=50`)).json()).data.items ?? []) as { id: string; amount: number; reference: string | null; isDownPayment: boolean; cashAccountName: string | null; paymentDate: string }[];

test("API: bukti penerimaan DP WAJIB — tanpa bukti diajukan/diterbitkan ditolak (hanya dpProofFileId), referensi tetap opsional; dengan bukti lolos", async ({ page }) => {
  await login(page, "finance");
  const c = await ids(page);
  const { bank } = await moneyAccounts(page);
  const full = { downPayment: 1_200_000, dpReceivedDate: wibDate(-1), dpCashAccountId: bank, dpMethod: "Transfer" }; // tanggal + akun + metode lengkap, tanpa referensi
  const d = await page.request.post("/api/invoices", { headers: ORIGIN, data: draftBody(c, "E2E DP tanpa bukti", { ...full, dpProofFileId: null }) });
  expect(d.status(), await d.text()).toBe(201);
  const id = (await d.json()).data.id as string;
  const bad = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} });
  expect(bad.status()).toBe(422);
  expect(Object.keys((await bad.json()).error.fieldErrors ?? {})).toEqual(["dpProofFileId"]);
  expect((await page.request.get(`/api/invoices/${id}`).then((r) => r.json())).data.status).toBe("DRAFT");
  const put = await page.request.put(`/api/invoices/${id}`, { headers: ORIGIN, data: draftBody(c, "E2E DP tanpa bukti", { ...full }) }); // kini berbukti
  expect(put.status(), await put.text()).toBe(200);
  const ok = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} });
  expect(ok.status(), await ok.text()).toBe(200);
});

test("API: DP tanpa rincian → tidak bisa diajukan/diterbitkan; rincian lengkap → terbit + DP dibukukan SEKALI (akun, tanggal, referensi) dalam satu langkah", async ({ page, browser }) => {
  await login(page, "finance");
  const c = await ids(page);
  const { bank } = await moneyAccounts(page);
  // draft boleh disimpan dengan DP tanpa rincian, tetapi diajukan/diterbitkan → ditolak
  const d1 = await page.request.post("/api/invoices", { headers: ORIGIN, data: draftBody(c, "E2E DP tanpa rincian", { downPayment: 2_000_000 }) });
  expect(d1.status(), await d1.text()).toBe(201);
  const id1 = (await d1.json()).data.id as string;
  const bad = await page.request.post(`/api/invoices/${id1}/issue`, { headers: ORIGIN, data: {} });
  expect(bad.status()).toBe(422);
  const fe = (await bad.json()).error.fieldErrors ?? {};
  expect(Object.keys(fe).join(",")).toMatch(/dpReceivedDate|dpCashAccountId|dpMethod/);
  expect((await page.request.get(`/api/invoices/${id1}`).then((r) => r.json())).data.status).toBe("DRAFT"); // tidak ada yang terbit sebagian
  expect(await payments(page, id1)).toHaveLength(0);
  // Staf (pengaju) pun tidak dapat mengajukan draft ber-DP tanpa rincian penerimaan
  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  const sd = await sp.request.post("/api/invoices", { headers: ORIGIN, data: draftBody(c, "E2E DP staf tanpa rincian", { downPayment: 1_000_000 }) });
  expect(sd.status(), await sd.text()).toBe(201);
  const sub = await sp.request.post(`/api/invoices/${(await sd.json()).data.id}/submit`, { headers: ORIGIN, data: {} });
  expect(sub.status()).toBe(422);
  expect(Object.keys((await sub.json()).error.fieldErrors ?? {}).join(",")).toMatch(/dpReceivedDate|dpCashAccountId|dpMethod/);
  await sctx.close();

  // lengkapi rincian lewat edit draft → terbit → DP dibukukan sekali, dengan akun & tanggal yang dipilih
  const upd = await page.request.put(`/api/invoices/${id1}`, { headers: ORIGIN, data: draftBody(c, "E2E DP tanpa rincian", {
    downPayment: 2_000_000, dpReceivedDate: wibDate(-1), dpCashAccountId: bank, dpMethod: "Transfer", dpReference: "DP-E2E-001",
    paymentNote: "DP Rp2.000.000 sudah diterima; pelunasan sebelum pelaksanaan.",
  }) });
  expect(upd.status(), await upd.text()).toBe(200);
  const ok = await page.request.post(`/api/invoices/${id1}/issue`, { headers: ORIGIN, data: {} });
  expect(ok.status(), await ok.text()).toBe(200);
  const pays = await payments(page, id1);
  expect(pays).toHaveLength(1);
  expect(pays[0]).toMatchObject({ amount: 2_000_000, reference: "DP-E2E-001", isDownPayment: true, paymentDate: wibDate(-1) });
  expect(pays[0]!.cashAccountName).toBeTruthy();
  const inv = (await (await page.request.get(`/api/invoices/${id1}`)).json()).data;
  expect(inv.paymentNote).toBe("DP Rp2.000.000 sudah diterima; pelunasan sebelum pelaksanaan.");
  expect(inv.amounts.paid).toBe(2_000_000);
  expect(inv.amounts.balance).toBe(8_000_000);
  // catatan pembayaran dibekukan: invoice terbit tidak dapat diubah
  expect((await page.request.put(`/api/invoices/${id1}`, { headers: ORIGIN, data: draftBody(c, "x", { paymentNote: "ubah" }) })).status()).toBeGreaterThanOrEqual(400);
});

test("API: invoice TANPA DP tetap terbit; DP bertanggal sebelum saldo awal akun ditolak; pada tanggal saldo awal perlu konfirmasi", async ({ page, browser }) => {
  await login(page, "finance");
  const c = await ids(page);
  const d0 = await page.request.post("/api/invoices", { headers: ORIGIN, data: draftBody(c, "E2E tanpa DP") });
  expect((await page.request.post(`/api/invoices/${(await d0.json()).data.id}/issue`, { headers: ORIGIN, data: {} })).status()).toBe(200);

  // akun dengan saldo awal 10 hari lalu
  // (pembuatan akun = wewenang Administrator)
  const actx = await browser.newContext();
  const ap = await actx.newPage();
  await login(ap, "admin");
  const coa = ((await (await ap.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[]).find((x) => x.code === "1-1200")!;
  const acct = await ap.request.post("/api/finance/cash-accounts", { headers: ORIGIN, data: { name: `Bank E2E DP ${randomUUID().slice(0, 6)}`, kind: "BANK", coaAccountId: coa.id, openingBalance: 0, openingDate: wibDate(-10), isDefault: false } });
  expect(acct.status(), await acct.text()).toBe(201);
  const aid = (await acct.json()).data.id as string;
  await actx.close();

  const before = await page.request.post("/api/invoices", { headers: ORIGIN, data: draftBody(c, "E2E DP sebelum saldo awal", { downPayment: 1_000_000, dpReceivedDate: wibDate(-11), dpCashAccountId: aid, dpMethod: "Transfer" }) });
  const bid = (await before.json()).data.id as string;
  const rej = await page.request.post(`/api/invoices/${bid}/issue`, { headers: ORIGIN, data: {} });
  expect(rej.status()).toBe(422);
  expect(JSON.stringify((await rej.json()).error)).toMatch(/saldo awal/i);
  expect((await (await page.request.get(`/api/invoices/${bid}`)).json()).data.status).toBe("DRAFT");

  // tepat pada tanggal saldo awal → butuh konfirmasi pada draft
  expect((await page.request.put(`/api/invoices/${bid}`, { headers: ORIGIN, data: draftBody(c, "E2E DP sebelum saldo awal", { downPayment: 1_000_000, dpReceivedDate: wibDate(-10), dpCashAccountId: aid, dpMethod: "Transfer" }) })).status()).toBe(200);
  const need = await page.request.post(`/api/invoices/${bid}/issue`, { headers: ORIGIN, data: {} });
  expect(need.status()).toBe(409);
  expect((await need.json()).error.reason).toBe("OPENING_DATE_CONFIRM_REQUIRED");
  expect((await page.request.put(`/api/invoices/${bid}`, { headers: ORIGIN, data: draftBody(c, "E2E DP sebelum saldo awal", { downPayment: 1_000_000, dpReceivedDate: wibDate(-10), dpCashAccountId: aid, dpMethod: "Transfer", dpOpeningConfirmed: true }) })).status()).toBe(200);
  expect((await page.request.post(`/api/invoices/${bid}/issue`, { headers: ORIGIN, data: {} })).status()).toBe(200);
  expect(await payments(page, bid)).toHaveLength(1);

  // pembayaran manual: tanpa akun → 422; sebelum saldo awal → 422; pada tanggal saldo awal tanpa konfirmasi → 409; boleh sebelum tanggal invoice selama ≥ saldo awal
  const pay = (over: Record<string, unknown>) => page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: bid, paymentDate: wibDate(-5), amount: 500_000, method: "Transfer", cashAccountId: aid, requestKey: randomUUID(), ...over } });
  expect((await pay({ cashAccountId: null })).status()).toBe(422);
  expect((await pay({ paymentDate: wibDate(-11), reference: "PRE-OPEN" })).status()).toBe(422);
  const onOpen = await pay({ paymentDate: wibDate(-10), reference: "ON-OPEN" });
  expect(onOpen.status()).toBe(409);
  expect((await onOpen.json()).error.reason).toBe("OPENING_DATE_CONFIRM_REQUIRED");
  expect((await pay({ paymentDate: wibDate(-10), reference: "ON-OPEN", confirmOpeningDate: true })).status()).toBe(201);
  expect((await pay({ reference: "BEFORE-INVOICE-DATE" })).status()).toBe(201); // tanggal terima lebih awal dari tanggal invoice dibolehkan
});

test("API: DP serupa dengan entri kas masuk yang sudah ada → peringatan (409) pada penerbitan; lanjut hanya dengan konfirmasi + alasan; staf tidak bisa menerbitkan", async ({ page, browser }) => {
  await login(page, "finance");
  const c = await ids(page);
  const { bank } = await moneyAccounts(page);
  // pembayaran 3.333.000 sudah tercatat pada akun bank (mis. DP yang sama sudah dicatat manual pada invoice lain)
  const other = await page.request.post("/api/invoices", { headers: ORIGIN, data: draftBody(c, "E2E invoice lain") });
  const oid = (await other.json()).data.id as string;
  expect((await page.request.post(`/api/invoices/${oid}/issue`, { headers: ORIGIN, data: {} })).status()).toBe(200);
  expect((await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: oid, paymentDate: wibDate(-2), amount: 3_333_000, method: "Transfer", reference: "SETOR-E2E", cashAccountId: bank, requestKey: randomUUID() } })).status()).toBe(201);
  const d = await page.request.post("/api/invoices", { headers: ORIGIN, data: draftBody(c, "E2E DP serupa", { downPayment: 3_333_000, dpReceivedDate: wibDate(-1), dpCashAccountId: bank, dpMethod: "Transfer", dpReference: "DP-SERUPA" }) });
  const id = (await d.json()).data.id as string;
  const first = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} });
  expect(first.status(), await first.text()).toBe(409);
  const j = await first.json();
  expect(j.error.code).toBe("DUPLICATE_SUSPECTED");
  expect(j.error.reason).toBe("DP_SIMILAR_BOOK_ITEM");
  expect(await payments(page, id)).toHaveLength(0); // tidak ada yang terbit/dibukukan (atomik)
  expect((await (await page.request.get(`/api/invoices/${id}`)).json()).data.status).toBe("DRAFT");
  expect((await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: { confirmDuplicate: true } })).status()).toBe(422); // alasan wajib
  const ok = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: { confirmDuplicate: true, duplicateReason: "Setoran lain itu pembayaran program berbeda" } });
  expect(ok.status(), await ok.text()).toBe(200);
  expect(await payments(page, id)).toHaveLength(1);

  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  const sd = await sp.request.post("/api/invoices", { headers: ORIGIN, data: draftBody(c, "E2E DP staf", { downPayment: 1_000_000, dpReceivedDate: wibDate(-1), dpCashAccountId: bank, dpMethod: "Transfer" }) });
  expect(sd.status(), await sd.text()).toBe(201);
  expect((await sp.request.post(`/api/invoices/${(await sd.json()).data.id}/issue`, { headers: ORIGIN, data: {} })).status()).toBe(403);
  await sctx.close();
});

test("UI: kartu 'Down Payment diterima' muncul saat DP diisi; akun tidak terpilih sendiri; saran 'Pakai saran'; ringkasan DP pada persetujuan; terbit membukukan DP", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/invoices/new");
  await expect(page.getByTestId("dp-details")).toHaveCount(0); // tanpa DP: tidak ada kartu rincian
  const c = await ids(page);
  const { bank } = await moneyAccounts(page);
  // dibuat lewat API lalu diperiksa di UI (form baru memerlukan banyak langkah pemilih)
  const d = await page.request.post("/api/invoices", { headers: ORIGIN, data: draftBody(c, "E2E DP UI", { downPayment: 1_500_000, dpProofFileId: null, paymentNote: "DP Rp1.500.000; pelunasan sebelum pelaksanaan." }) });
  const id = (await d.json()).data.id as string;
  await page.goto(`/invoices/${id}/edit`);
  const card = page.getByTestId("dp-details");
  await expect(card).toBeVisible();
  await expect(card.getByLabel(/^Diterima di/)).toHaveValue(""); // tidak dipilih diam-diam
  await expect(card.getByTestId("account-suggestion")).toContainText("Bank Mandiri IDR");
  await card.getByTestId("account-suggestion").getByRole("button", { name: "Pakai saran" }).click();
  await expect(card.getByLabel(/^Diterima di/)).toHaveValue(bank);
  await card.getByLabel(/^Tanggal uang diterima/).fill(wibDate(-1));
  await card.getByLabel(/^Referensi transfer/).fill("DP-UI-001");
  // bukti penerimaan DP WAJIB: petunjuk terlihat; diunggah lewat UI
  await expect(card.getByText(/Wajib sebelum invoice dapat diajukan\/diterbitkan/)).toBeVisible();
  await card.locator("#dp-proof").setInputFiles({ name: "bukti-dp-ui.pdf", mimeType: "application/pdf", buffer: PDF });
  await expect(card.getByText(/Bukti terlampir/)).toBeVisible();
  await expect(page.getByLabel(/Catatan pembayaran/)).toHaveValue("DP Rp1.500.000; pelunasan sebelum pelaksanaan.");
  await page.getByRole("button", { name: "Simpan draft" }).click();
  await page.waitForURL(new RegExp(`/invoices/${id}$`)); // setelah tersimpan, kembali ke halaman invoice
  await page.goto(`/invoices/${id}`);
  await expect(page.getByTestId("dp-detail-summary")).toContainText("DP-UI-001");
  await page.getByRole("button", { name: "Setujui & terbitkan", exact: true }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByTestId("approve-dp")).toContainText("Bank Mandiri IDR");
  await dlg.getByRole("button", { name: "Ya, setujui & terbitkan" }).click();
  await expect(page.getByText(/disetujui dan diterbitkan/).first()).toBeVisible();
  await expect(page.getByTestId("dp-detail-summary")).toHaveCount(0); // sudah terbit: ringkasan penerimaan DP digantikan daftar pembayaran
  const dpDate = wibDate(-1);
  await expect(page.getByRole("row", { name: /DP-UI-001/ })).toContainText(`${dpDate.slice(8, 10)}/${dpDate.slice(5, 7)}/${dpDate.slice(0, 4)}`); // tanggal uang diterima, bukan tanggal invoice
  const rows = await payments(page, id);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ isDownPayment: true, cashAccountName: "Bank Mandiri IDR", paymentDate: dpDate });
});
