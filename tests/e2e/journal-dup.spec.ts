import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { login } from "./helpers";

/** Jurnal manual anti-ganda pada build produksi: ID permintaan (kirim ulang aman), jurnal serupa ditahan + lanjut beralasan, dan izin. */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const coaId = async (page: Page, code: string) => ((await (await page.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[]).find((c) => c.code === code)!.id;

test("API: ID wajib; kirim ulang → 200 jurnal yang sama; ID sama isi beda → 409; serupa → 409 SIMILAR_JOURNAL; alasan wajib; staf 403", async ({ page, browser }) => {
  await login(page, "finance");
  const [dr, cr] = [await coaId(page, "6-2000"), await coaId(page, "1-2900")];
  const body = { requestKey: randomUUID(), journalDate: wib(), description: "E2E penyusutan API", reference: "E2E-PNY-1", lines: [{ accountId: dr, debit: 111_000, credit: 0 }, { accountId: cr, debit: 0, credit: 111_000 }] };
  expect((await page.request.post("/api/finance/journals", { headers: ORIGIN, data: { ...body, requestKey: undefined } })).status()).toBe(422);
  const a = await page.request.post("/api/finance/journals", { headers: ORIGIN, data: body });
  expect(a.status(), await a.text()).toBe(201);
  const id = (await a.json()).data.id as string;
  const b = await page.request.post("/api/finance/journals", { headers: ORIGIN, data: body });
  expect(b.status()).toBe(200);
  expect((await b.json()).data).toMatchObject({ id, replayed: true });
  const c = await page.request.post("/api/finance/journals", { headers: ORIGIN, data: { ...body, description: "Isi lain" } });
  expect(c.status()).toBe(409);
  expect((await c.json()).error.reason).toBe("REQUEST_KEY_MISMATCH");
  // pemulihan
  expect((await (await page.request.get(`/api/finance/journals/request/${body.requestKey}`)).json()).data).toMatchObject({ id });
  expect((await (await page.request.get(`/api/finance/journals/request/${randomUUID()}`)).json()).data).toBeNull();
  // serupa (ID berbeda)
  const again = { ...body, requestKey: randomUUID(), reference: null, description: "E2E diinput ulang" };
  const d = await page.request.post("/api/finance/journals", { headers: ORIGIN, data: again });
  expect(d.status()).toBe(409);
  expect((await d.json()).error).toMatchObject({ code: "DUPLICATE_SUSPECTED", reason: "SIMILAR_JOURNAL", similar: { id, matchedBy: "ISI_SAMA", total: 111_000 } });
  expect((await page.request.post("/api/finance/journals", { headers: ORIGIN, data: { ...again, confirmDuplicate: true } })).status()).toBe(422);
  const ok = await page.request.post("/api/finance/journals", { headers: ORIGIN, data: { ...again, confirmDuplicate: true, duplicateReason: "Dua aset berbeda dengan penyusutan sama" } });
  expect(ok.status(), await ok.text()).toBe(201);
  // staf tidak berwenang
  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  expect((await sp.request.post("/api/finance/journals", { headers: ORIGIN, data: { ...body, requestKey: randomUUID() } })).status()).toBe(403);
  await sctx.close();
});

test("UI: jurnal serupa → panel peringatan dengan rincian; Simpan tertahan; alasan wajib; tersimpan terpisah", async ({ page }) => {
  await login(page, "finance");
  const fill = async () => {
    await page.getByRole("button", { name: "Catat jurnal" }).click();
    const d = page.getByRole("dialog", { name: "Catat jurnal manual" });
    const pick = async (label: string, code: string) => {
      const sel = d.getByLabel(label);
      const opts = await sel.locator("option").allTextContents();
      await sel.selectOption({ label: opts.find((t) => t.startsWith(code))! });
    };
    await d.getByLabel("Keterangan").fill("E2E UI penyusutan");
    await pick("Akun baris 1", "6-2000"); await d.getByLabel("Debit baris 1").fill("222000");
    await pick("Akun baris 2", "1-2900"); await d.getByLabel("Kredit baris 2").fill("222000");
    return d;
  };
  await page.goto("/journals");
  let d = await fill();
  await d.getByRole("button", { name: "Simpan jurnal" }).click();
  await expect(page.getByText("Jurnal dicatat.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  d = await fill();
  await d.getByRole("button", { name: "Simpan jurnal" }).click();
  const warn = d.getByTestId("journal-similar");
  await expect(warn).toContainText("Jurnal dengan isi yang sama sudah tercatat");
  await expect(warn).toContainText("JU-");
  await expect(d.getByRole("button", { name: "Simpan jurnal" })).toBeDisabled();
  await warn.getByRole("button", { name: "Tetap catat sebagai jurnal terpisah" }).click();
  const save = d.getByRole("button", { name: "Simpan sebagai jurnal terpisah" });
  await expect(save).toBeDisabled(); // alasan wajib
  await d.getByLabel("Alasan pencatatan terpisah").fill("Dua aset berbeda dengan nilai penyusutan sama");
  await save.click();
  await expect(page.getByText("Jurnal dicatat.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
