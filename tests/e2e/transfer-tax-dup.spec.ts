import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { login } from "./helpers";

/** Anti-ganda transfer antar akun dan setoran pajak (API + UI pada build produksi). */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

async function accounts(page: import("@playwright/test").Page) {
  const a = (await (await page.request.get("/api/finance/cash-accounts/options")).json()).data as { id: string; name: string }[];
  return { bank: a.find((x) => x.name === "Bank Mandiri IDR")!.id, kas: a.find((x) => x.name === "Kas Kecil")!.id };
}
const transfers = async (page: import("@playwright/test").Page, q: string) =>
  ((await (await page.request.get("/api/finance/transfers?pageSize=100")).json()).data.items as { id: string; description: string | null; entryType: string }[]).filter((t) => t.description === q && t.entryType === "ENTRY");
const taxRows = async (page: import("@playwright/test").Page, ref: string) =>
  ((await (await page.request.get("/api/finance/taxes/payments")).json()).data as { reference: string | null; entryType: string }[]).filter((t) => t.reference === ref && t.entryType === "ENTRY");

test("API transfer: ID wajib; kirim ulang → 200 sama; ID sama isi beda → 409; transfer serupa → 409 DUPLICATE_SUSPECTED; konfirmasi beralasan → 201; pemulihan", async ({ page }) => {
  await login(page, "finance");
  const { bank, kas } = await accounts(page);
  const key = randomUUID();
  const body = { transferDate: wib(), fromAccountId: bank, toAccountId: kas, amount: 111_111, description: "E2E API transfer", requestKey: key };
  expect((await page.request.post("/api/finance/transfers", { headers: ORIGIN, data: { ...body, requestKey: undefined } })).status()).toBe(422); // tanpa ID
  const a = await page.request.post("/api/finance/transfers", { headers: ORIGIN, data: body });
  expect(a.status()).toBe(201);
  const b = await page.request.post("/api/finance/transfers", { headers: ORIGIN, data: body });
  expect(b.status()).toBe(200);
  expect((await b.json()).data).toMatchObject({ id: (await a.json()).data.id, replayed: true });
  const c = await page.request.post("/api/finance/transfers", { headers: ORIGIN, data: { ...body, amount: 222_222 } });
  expect(c.status()).toBe(409);
  expect((await c.json()).error.reason).toBe("REQUEST_KEY_MISMATCH");
  expect(await transfers(page, "E2E API transfer")).toHaveLength(1);
  // serupa (ID berbeda)
  const d = await page.request.post("/api/finance/transfers", { headers: ORIGIN, data: { ...body, requestKey: randomUUID() } });
  expect(d.status()).toBe(409);
  const dj = (await d.json()).error;
  expect(dj.code).toBe("DUPLICATE_SUSPECTED");
  expect(dj.similar).toMatchObject({ amount: 111_111, fromName: "Bank Mandiri IDR", toName: "Kas Kecil" });
  const e = await page.request.post("/api/finance/transfers", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), confirmDuplicate: true } });
  expect(e.status()).toBe(422); // alasan wajib
  const f = await page.request.post("/api/finance/transfers", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), confirmDuplicate: true, duplicateReason: "Dua isi ulang kas kecil pada hari yang sama" } });
  expect(f.status()).toBe(201);
  expect(await transfers(page, "E2E API transfer")).toHaveLength(2);
  // pemulihan
  expect((await (await page.request.get(`/api/finance/transfers/request/${key}`)).json()).data.id).toBe((await a.json()).data.id);
  expect((await (await page.request.get(`/api/finance/transfers/request/${randomUUID()}`)).json()).data).toBeNull();
});

test("API setoran pajak: ID wajib; kirim ulang → 200 sama; NTPN sama → 409 DUPLICATE_SUSPECTED; konfirmasi beralasan → 201; pemulihan", async ({ page }) => {
  await login(page, "finance");
  const { bank } = await accounts(page);
  const key = randomUUID();
  const body = { kind: "PPN", taxPeriod: `${wib().slice(0, 4)}-03`, entryDate: wib(), cashAccountId: bank, amount: 175_000, reference: "NTPN-E2E-API", requestKey: key };
  expect((await page.request.post("/api/finance/taxes/payments", { headers: ORIGIN, data: { ...body, requestKey: undefined } })).status()).toBe(422);
  const a = await page.request.post("/api/finance/taxes/payments", { headers: ORIGIN, data: body });
  expect(a.status()).toBe(201);
  const b = await page.request.post("/api/finance/taxes/payments", { headers: ORIGIN, data: body });
  expect(b.status()).toBe(200);
  expect((await b.json()).data).toMatchObject({ id: (await a.json()).data.id, replayed: true });
  expect((await page.request.post("/api/finance/taxes/payments", { headers: ORIGIN, data: { ...body, amount: 180_000 } })).status()).toBe(409);
  expect(await taxRows(page, "NTPN-E2E-API")).toHaveLength(1);
  const d = await page.request.post("/api/finance/taxes/payments", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), amount: 90_000, taxPeriod: `${wib().slice(0, 4)}-04` } });
  expect(d.status()).toBe(409);
  const dj = (await d.json()).error;
  expect(dj.code).toBe("DUPLICATE_SUSPECTED");
  expect(dj.similar).toMatchObject({ matchedBy: "NTPN", amount: 175_000, kind: "PPN" });
  expect((await page.request.post("/api/finance/taxes/payments", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), confirmDuplicate: true } })).status()).toBe(422);
  const f = await page.request.post("/api/finance/taxes/payments", { headers: ORIGIN, data: { ...body, requestKey: randomUUID(), amount: 90_000, confirmDuplicate: true, duplicateReason: "NTPN dipakai ulang oleh bank untuk dua setoran" } });
  expect(f.status()).toBe(201);
  expect(await taxRows(page, "NTPN-E2E-API")).toHaveLength(2);
  expect((await (await page.request.get(`/api/finance/taxes/payments/request/${key}`)).json()).data.id).toBe((await a.json()).data.id);
  // Staf tidak berwenang
  const sctx = await page.context().browser()!.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  expect((await sp.request.post("/api/finance/taxes/payments", { headers: ORIGIN, data: { ...body, requestKey: randomUUID() } })).status()).toBe(403);
  await sctx.close();
});

test("UI transfer: transfer serupa → peringatan dengan ringkasan; alasan wajib; tersimpan sebagai transfer terpisah", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/cash");
  const fill = async (desc: string) => {
    await page.getByRole("button", { name: "Transfer antar akun" }).click();
    const t = page.getByRole("dialog", { name: "Transfer antar akun" });
    await t.getByLabel("Dari akun").selectOption({ label: "Bank Mandiri IDR" });
    await t.getByLabel("Ke akun").selectOption({ label: "Kas Kecil" });
    await t.getByLabel("Nominal").fill("123456");
    await t.getByLabel("Keterangan").fill(desc);
    return t;
  };
  let t = await fill("E2E UI serupa");
  await t.getByRole("button", { name: "Simpan transfer" }).click();
  await expect(page.getByText("Transfer dicatat.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  t = await fill("E2E UI serupa");
  await t.getByRole("button", { name: "Simpan transfer" }).click();
  const warn = t.getByTestId("transfer-similar");
  await expect(warn).toContainText("Transfer serupa sudah tercatat");
  await expect(warn).toContainText("Bank Mandiri IDR");
  await expect(warn).toContainText("Kas Kecil");
  await expect(t.getByRole("button", { name: "Simpan transfer" })).toBeDisabled(); // tidak dapat langsung menyimpan
  await warn.getByRole("button", { name: "Tetap catat sebagai transfer terpisah" }).click();
  const save = t.getByRole("button", { name: "Simpan sebagai transfer terpisah" });
  await expect(save).toBeDisabled(); // alasan wajib
  await t.getByLabel("Alasan transfer terpisah").fill("Isi ulang kas kecil kedua hari ini");
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await transfers(page, "E2E UI serupa")).toHaveLength(2);
});

test("UI transfer: respons hilang di jalan → 'Periksa status' menemukan transfer yang sudah tersimpan; setelah muat ulang isian dipulihkan; tidak tercatat dua kali", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/cash");
  let lost = false;
  await page.route("**/api/finance/transfers", async (route) => {
    if (route.request().method() === "POST" && !lost) { lost = true; await route.fetch(); await route.abort("connectionreset"); } // server MENYIMPAN, tetapi jawabannya hilang
    else await route.continue();
  });
  await page.getByRole("button", { name: "Transfer antar akun" }).click();
  let t = page.getByRole("dialog", { name: "Transfer antar akun" });
  await t.getByLabel("Dari akun").selectOption({ label: "Bank Mandiri IDR" });
  await t.getByLabel("Ke akun").selectOption({ label: "Kas Kecil" });
  await t.getByLabel("Nominal").fill("234567");
  await t.getByLabel("Keterangan").fill("E2E respons hilang");
  await t.getByRole("button", { name: "Simpan transfer" }).click();
  await expect(t.getByText(/Koneksi terputus: transfer mungkin sudah tersimpan/)).toBeVisible();
  expect(await transfers(page, "E2E respons hilang")).toHaveLength(1);
  // tutup, muat ulang halaman, buka lagi → isian dipulihkan dengan ID yang sama
  await t.getByRole("button", { name: "Batal" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Transfer antar akun" }).click();
  t = page.getByRole("dialog", { name: "Transfer antar akun" });
  await expect(t.getByTestId("pending-restored")).toBeVisible();
  await expect(t.getByLabel("Keterangan")).toHaveValue("E2E respons hilang");
  await t.getByRole("button", { name: "Periksa status" }).click();
  await expect(t.getByTestId("pending-saved")).toContainText("Bank Mandiri IDR");
  await t.getByRole("button", { name: "Selesai" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await transfers(page, "E2E respons hilang")).toHaveLength(1); // tetap satu
});

test("UI setoran pajak: NTPN sama → peringatan; konfirmasi wajib beralasan; tersimpan terpisah; respons hilang → Periksa status", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/taxes?tab=setoran");
  const open = async (ref: string, amount: string) => {
    await page.getByRole("button", { name: "Catat setoran pajak" }).click();
    const d = page.getByRole("dialog", { name: "Catat setoran pajak" });
    await d.getByLabel("Masa / tahun pajak").fill(`${wib().slice(0, 4)}-05`);
    await d.getByLabel("Nominal").fill(amount);
    await d.getByLabel("NTPN / ID billing").fill(ref);
    return d;
  };
  let d = await open("NTPN-E2E-UI1", "130000");
  await d.getByRole("button", { name: "Simpan" }).click();
  await expect(page.getByText("Setoran pajak dicatat.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto("/taxes?tab=setoran");
  d = await open("ntpn-e2e-ui1", "140000"); // NTPN sama (huruf berbeda), nominal berbeda
  await d.getByRole("button", { name: "Simpan" }).click();
  const warn = d.getByTestId("tax-similar");
  await expect(warn).toContainText("NTPN / ID billing ini sudah tercatat");
  await expect(d.getByRole("button", { name: "Simpan", exact: true })).toBeDisabled();
  await warn.getByRole("button", { name: "Tetap catat sebagai setoran terpisah" }).click();
  const save = d.getByRole("button", { name: "Simpan sebagai setoran terpisah" });
  await expect(save).toBeDisabled();
  await d.getByLabel("Alasan setoran terpisah").fill("NTPN dipakai ulang oleh bank");
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await taxRows(page, "NTPN-E2E-UI1")).length + (await taxRows(page, "ntpn-e2e-ui1")).length).toBe(2);

  // respons hilang
  await page.goto("/taxes?tab=setoran");
  let lost = false;
  await page.route("**/api/finance/taxes/payments", async (route) => {
    if (route.request().method() === "POST" && !lost) { lost = true; await route.fetch(); await route.abort("connectionreset"); }
    else await route.continue();
  });
  d = await open("NTPN-E2E-UI2", "150000");
  await d.getByRole("button", { name: "Simpan" }).click();
  await expect(d.getByText(/Koneksi terputus: setoran mungkin sudah tersimpan/)).toBeVisible();
  await d.getByRole("button", { name: "Periksa status" }).click();
  await expect(d.getByTestId("pending-saved")).toContainText("NTPN-E2E-UI2");
  await d.getByRole("button", { name: "Selesai" }).click();
  expect(await taxRows(page, "NTPN-E2E-UI2")).toHaveLength(1);
});
