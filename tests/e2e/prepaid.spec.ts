import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { login, purgePrepaidSchedules, setAccrualStartDate } from "./helpers";

/**
 * BEBAN DIBAYAR DI MUKA (WP-08, build produksi). S = hari ini (WIB).
 * Staf: pengeluaran ≥ Rp500.000 wajib menjawab "manfaat > 1 bulan?" → Ya + periode → menunggu (lencana Prabayar).
 * Finance: setujui (dialog menyebut jadwal ikut disetujui) → aksi baris "Jadwal prabayar": riwayat + rencana → ubah (alasan wajib) → seq 2;
 * laporan Beban Dibayar di Muka cocok dengan 1-1500. API: penyetuju dengan seq usang → 409.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const plusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const DESC = `E2E sewa gudang ${randomUUID().slice(0, 4)}`;
test.beforeAll(() => setAccrualStartDate(wib()));
test.afterAll(async () => { await purgePrepaidSchedules(); await setAccrualStartDate(null); });

test("Staf jawab Ya + periode → menunggu; Finance setujui → ubah jadwal (alasan) → laporan cocok", async ({ page, browser }) => {
  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  await sp.goto("/expenses");
  await sp.getByRole("button", { name: "Catat pengeluaran" }).click();
  const dlg = sp.getByRole("dialog", { name: "Catat pengeluaran" });
  await dlg.getByLabel("Kategori").selectOption({ label: "6-1200 — Sewa Kantor" });
  await dlg.getByLabel("Keterangan").fill(DESC);
  await dlg.getByLabel("Nominal").fill("400000");
  await expect(dlg.getByTestId("prepaid-question")).toHaveCount(0); // di bawah batas materialitas
  await dlg.getByLabel("Nominal").fill("900000");
  const q = dlg.getByTestId("prepaid-question");
  await expect(q).toBeVisible();
  await dlg.getByRole("button", { name: "Simpan" }).click();
  await expect(q.getByRole("alert")).toHaveText("Pilih Ya atau Tidak");
  await q.getByLabel(/^Ya/).check();
  await q.getByLabel("Awal manfaat").fill(wib());
  await q.getByLabel("Akhir manfaat").fill(plusDays(wib(), 365));
  await dlg.getByRole("button", { name: "Simpan" }).click();
  await expect(dlg).toBeHidden();
  const srow = sp.getByRole("row", { name: new RegExp(DESC) });
  await expect(srow).toContainText("Menunggu persetujuan");
  await expect(srow).toContainText("Prabayar");
  await expect(srow.getByRole("button", { name: "Jadwal prabayar" })).toBeVisible(); // staf: entri sendiri yang menunggu
  await sctx.close();

  await login(page, "finance");
  await page.goto("/expenses");
  const row = page.getByRole("row", { name: new RegExp(DESC) });
  await row.getByRole("button", { name: "Setujui" }).click();
  const ap = page.getByRole("dialog", { name: /Setujui/ });
  await expect(ap).toContainText("Jadwal prabayar");
  await ap.getByRole("button", { name: "Setujui" }).click();
  await expect(row).not.toContainText("Menunggu persetujuan");

  await row.getByRole("button", { name: "Jadwal prabayar" }).click();
  const pd = page.getByRole("dialog", { name: "Jadwal beban dibayar di muka" });
  await expect(pd.getByTestId("prepaid-dialog")).toContainText("Riwayat jadwal");
  await expect(pd).toContainText("Rencana amortisasi");
  await pd.getByLabel("Akhir manfaat").fill(plusDays(wib(), 180));
  await expect(pd.getByRole("button", { name: "Simpan perubahan" })).toBeDisabled(); // alasan wajib
  await pd.getByLabel("Alasan perubahan").fill("Kontrak dipersingkat 6 bulan");
  await pd.getByRole("button", { name: "Simpan perubahan" }).click();
  await expect(pd).toBeHidden();
  await expect(page.getByText("Jadwal prabayar diubah.")).toBeVisible();
  await row.getByRole("button", { name: "Jadwal prabayar" }).click(); // buka ulang: riwayat 2 versi
  await expect(pd.getByRole("cell", { name: "Kontrak dipersingkat 6 bulan" })).toBeVisible();
  await pd.getByRole("button", { name: "Tutup", exact: true }).last().click();

  await page.goto(`/statements?type=prepaid-expenses&basis=accrual&to=${wib()}`);
  await expect(page.getByText(new RegExp(DESC)).first()).toBeVisible();
  await expect(page.getByText(/Selisih.*\(harus 0\) ✓ cocok/)).toBeVisible();
});

test("API: penyetuju dengan seq jadwal usang → 409; staf tidak dapat mengubah jadwal entri yang sudah disetujui", async ({ page, browser }) => {
  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  const coa = (await (await sp.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[];
  const accts = (await (await sp.request.get("/api/finance/cash-accounts/options")).json()).data as { id: string }[];
  const created = await sp.request.post("/api/finance/entries", { headers: ORIGIN, data: {
    requestKey: randomUUID(), entryDate: wib(), cashAccountId: accts[0]!.id, counterAccountId: coa.find((c) => c.code === "6-1200")!.id, direction: "OUT",
    amount: 700_000, description: `${DESC} API`, prepaid: { coverageStart: wib(), coverageEnd: plusDays(wib(), 200) },
  } });
  expect(created.status(), await created.text()).toBe(201);
  const id = (await created.json()).data.id as string;
  const ch = await sp.request.post(`/api/finance/entries/${id}/prepaid`, { headers: ORIGIN, data: { coverageStart: wib(), coverageEnd: plusDays(wib(), 100), expectedSeq: 1, reason: "Periode dikoreksi" } });
  expect(ch.status(), await ch.text()).toBe(200);

  await login(page, "finance");
  const stale = await page.request.post(`/api/finance/entries/${id}/approve`, { headers: ORIGIN, data: { prepaidSeq: 1 } });
  expect(stale.status()).toBe(409);
  const ok = await page.request.post(`/api/finance/entries/${id}/approve`, { headers: ORIGIN, data: { prepaidSeq: 2 } });
  expect(ok.status(), await ok.text()).toBe(200);
  const forbidden = await sp.request.post(`/api/finance/entries/${id}/prepaid`, { headers: ORIGIN, data: { coverageStart: wib(), coverageEnd: plusDays(wib(), 60), expectedSeq: 2, reason: "Coba ubah lagi" } });
  expect(forbidden.status()).toBe(403);
  await sctx.close();
});
