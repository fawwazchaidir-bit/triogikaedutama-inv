import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { login } from "./helpers";

/** Anti-ganda entri kas biasa (pengeluaran / penerimaan lain): API + UI pada build produksi. */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

async function ids(page: Page) {
  const a = (await (await page.request.get("/api/finance/cash-accounts/options")).json()).data as { id: string; name: string }[];
  const c = (await (await page.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[];
  return { bank: a.find((x) => x.name === "Bank Mandiri IDR")!.id, cat: (code: string) => c.find((x) => x.code === code)!.id };
}
const entries = async (page: Page, q: string) => ((await (await page.request.get(`/api/finance/entries?q=${encodeURIComponent(q)}&pageSize=100`)).json()).data.items as { id: string; status: string; entryType: string }[]).filter((e) => e.entryType === "ENTRY");

test("API: ID wajib; kirim ulang → 200 sama; ID sama isi beda → 409; serupa → 409 DUPLICATE_SUSPECTED; konfirmasi beralasan → 201; pengajuan dibatalkan → ID tidak bisa dipakai lagi (REQUEST_CANCELLED)", async ({ page, browser }) => {
  const sctx = await browser.newContext();
  const s = await sctx.newPage();
  await login(s, "staff");
  const { bank, cat } = await ids(s);
  const key = randomUUID();
  const body = { entryDate: wib(), cashAccountId: bank, counterAccountId: cat("6-1600"), amount: 41_000, description: "E2E API entri", payee: "Toko E2E", requestKey: key };
  expect((await s.request.post("/api/finance/entries", { headers: ORIGIN, data: { ...body, requestKey: undefined } })).status()).toBe(422);
  const a = await s.request.post("/api/finance/entries", { headers: ORIGIN, data: body });
  expect(a.status()).toBe(201);
  const aId = (await a.json()).data.id as string;
  const b = await s.request.post("/api/finance/entries", { headers: ORIGIN, data: body });
  expect(b.status()).toBe(200);
  expect((await b.json()).data).toMatchObject({ id: aId, replayed: true });
  const c = await s.request.post("/api/finance/entries", { headers: ORIGIN, data: { ...body, amount: 42_000 } });
  expect(c.status()).toBe(409);
  expect((await c.json()).error.reason).toBe("REQUEST_KEY_MISMATCH");
  expect(await entries(s, "E2E API entri")).toHaveLength(1);
  // serupa
  const d = await s.request.post("/api/finance/entries", { headers: ORIGIN, data: { ...body, requestKey: randomUUID() } });
  expect(d.status()).toBe(409);
  const dj = (await d.json()).error;
  expect(dj.code).toBe("DUPLICATE_SUSPECTED");
  expect(dj.similar).toMatchObject({ id: aId, matchedBy: "TANGGAL_KATEGORI", amount: 41_000, status: "PENDING" });
  expect((await s.request.post("/api/finance/entries", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), confirmDuplicate: true } })).status()).toBe(422);
  const f = await s.request.post("/api/finance/entries", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), confirmDuplicate: true, duplicateReason: "Dua kali beli ATK pada hari yang sama" } });
  expect(f.status()).toBe(201);
  expect(await entries(s, "E2E API entri")).toHaveLength(2);
  // pemulihan + pembatalan: ID dijaga setelah barisnya dihapus
  expect((await (await s.request.get(`/api/finance/entries/request/${key}`)).json()).data).toMatchObject({ state: "SAVED", entry: { id: aId } });
  expect((await s.request.delete(`/api/finance/entries/${aId}`, { headers: ORIGIN })).status()).toBe(200);
  expect((await (await s.request.get(`/api/finance/entries/request/${key}`)).json()).data).toMatchObject({ state: "CANCELLED" });
  const g = await s.request.post("/api/finance/entries", { headers: ORIGIN, data: body });
  expect(g.status()).toBe(409);
  expect((await g.json()).error.reason).toBe("REQUEST_CANCELLED");
  expect(await entries(s, "E2E API entri")).toHaveLength(1); // tidak ada pengajuan baru
  expect((await (await s.request.get(`/api/finance/entries/request/${randomUUID()}`)).json()).data).toBeNull();
  await sctx.close();
  void page;
});

test("UI pengeluaran: entri serupa → peringatan dengan ringkasan; alasan wajib; tersimpan terpisah", async ({ browser }) => {
  const sctx = await browser.newContext();
  const page = await sctx.newPage();
  await login(page, "staff");
  await page.goto("/expenses");
  const open = async () => {
    await page.getByRole("button", { name: "Catat pengeluaran" }).click();
    const d = page.getByRole("dialog", { name: "Catat pengeluaran" });
    await d.getByLabel("Kategori").selectOption({ label: "6-1700 — Pemeliharaan & Perbaikan" });
    await d.getByLabel("Nominal").fill("63000");
    await d.getByLabel("Penerima").fill("Bengkel E2E");
    await d.getByLabel("Keterangan").fill("E2E UI serupa entri");
    return d;
  };
  let d = await open();
  await d.getByRole("button", { name: "Simpan" }).click();
  await expect(page.getByText(/diajukan; menunggu persetujuan/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  d = await open();
  await d.getByRole("button", { name: "Simpan" }).click();
  const warn = d.getByTestId("entry-similar");
  await expect(warn).toContainText("Entri serupa sudah tercatat");
  await expect(warn).toContainText("Pemeliharaan & Perbaikan");
  await expect(d.getByRole("button", { name: "Simpan", exact: true })).toBeDisabled();
  await warn.getByRole("button", { name: "Tetap catat sebagai entri terpisah" }).click();
  const save = d.getByRole("button", { name: "Simpan sebagai entri terpisah" });
  await expect(save).toBeDisabled(); // alasan wajib
  await d.getByLabel("Alasan pencatatan terpisah").fill("Dua kali servis pada hari yang sama");
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await entries(page, "E2E UI serupa entri")).toHaveLength(2);
  await sctx.close();
});

test("UI pengeluaran: respons hilang → muat ulang → isian dipulihkan → 'Periksa status' menemukan pengajuan; tidak tercatat dua kali", async ({ browser }) => {
  const sctx = await browser.newContext();
  const page = await sctx.newPage();
  await login(page, "staff");
  await page.goto("/expenses");
  let lost = false;
  await page.route("**/api/finance/entries", async (route) => {
    if (route.request().method() === "POST" && !lost) { lost = true; await route.fetch(); await route.abort("connectionreset"); } // server MENYIMPAN, jawabannya hilang
    else await route.continue();
  });
  await page.getByRole("button", { name: "Catat pengeluaran" }).click();
  let d = page.getByRole("dialog", { name: "Catat pengeluaran" });
  await d.getByLabel("Kategori").selectOption({ label: "6-1600 — ATK & Perlengkapan Kantor" });
  await d.getByLabel("Nominal").fill("87000");
  await d.getByLabel("Keterangan").fill("E2E respons hilang entri");
  await d.getByRole("button", { name: "Simpan" }).click();
  await expect(d.getByText(/Koneksi terputus: pengeluaran mungkin sudah tersimpan/)).toBeVisible();
  expect(await entries(page, "E2E respons hilang entri")).toHaveLength(1);
  await d.getByRole("button", { name: "Batal" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Catat pengeluaran" }).click();
  d = page.getByRole("dialog", { name: "Catat pengeluaran" });
  await expect(d.getByTestId("pending-restored")).toBeVisible();
  await expect(d.getByLabel("Keterangan")).toHaveValue("E2E respons hilang entri");
  await d.getByRole("button", { name: "Periksa status" }).click();
  await expect(d.getByTestId("pending-saved")).toContainText("E2E respons hilang entri");
  await d.getByRole("button", { name: "Selesai" }).click();
  expect(await entries(page, "E2E respons hilang entri")).toHaveLength(1);
  await sctx.close();
});

test("UI pengeluaran: pengajuan dibatalkan di tab lain, lalu dikirim ulang dari dialog yang terputus → 'sudah dibatalkan', tidak ada pengajuan baru; 'Ajukan lagi' memakai ID baru", async ({ browser }) => {
  const sctx = await browser.newContext();
  const page = await sctx.newPage();
  await login(page, "staff");
  await page.goto("/expenses");
  let lost = false;
  await page.route("**/api/finance/entries", async (route) => {
    if (route.request().method() === "POST" && !lost) { lost = true; await route.fetch(); await route.abort("connectionreset"); }
    else await route.continue();
  });
  await page.getByRole("button", { name: "Catat pengeluaran" }).click();
  const d = page.getByRole("dialog", { name: "Catat pengeluaran" });
  await d.getByLabel("Kategori").selectOption({ label: "6-1400 — Pemasaran & Iklan" });
  await d.getByLabel("Nominal").fill("91000");
  await d.getByLabel("Keterangan").fill("E2E batal lalu kirim ulang");
  await d.getByRole("button", { name: "Simpan" }).click();
  await expect(d.getByText(/Koneksi terputus: pengeluaran mungkin sudah tersimpan/)).toBeVisible();
  const saved = await entries(page, "E2E batal lalu kirim ulang");
  expect(saved).toHaveLength(1);
  // pengajuan dibatalkan dari tab/perangkat lain (API) sementara dialog ini masih terbuka dengan ID lama
  expect((await page.request.delete(`/api/finance/entries/${saved[0]!.id}`, { headers: ORIGIN })).status()).toBe(200);
  await d.getByRole("button", { name: "Simpan" }).click(); // klik Simpan lagi (aman) → harus dijawab "sudah dibatalkan"
  await expect(d.getByTestId("pending-cancelled")).toBeVisible();
  expect(await entries(page, "E2E batal lalu kirim ulang")).toHaveLength(0);
  await d.getByRole("button", { name: "Ajukan lagi dengan isian ini" }).click();
  await d.getByRole("button", { name: "Simpan" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await entries(page, "E2E batal lalu kirim ulang")).toHaveLength(1);
  await sctx.close();
});
