import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

test("Catat dari mutasi: Staf mengajukan sekali; baris menunggu persetujuan; disetujui → otomatis cocok; tidak bisa diajukan ganda", async ({ browser }) => {
  const fctx = await browser.newContext();
  const f = await fctx.newPage();
  await login(f, "finance");
  const accts = (await (await f.request.get("/api/finance/cash-accounts/options")).json()).data as { id: string; name: string }[];
  const bank = accts.find((a) => a.name === "Bank Mandiri IDR")!;
  const ov = (await (await f.request.get("/api/finance/bank/overview")).json()).data as { accountId: string; nextStart: string; suggestedOpening: number | null }[];
  const mine = ov.find((o) => o.accountId === bank.id)!;
  const [y, m, dd] = wib().split("-");
  const opening = mine.suggestedOpening ?? 1_000_000;
  const created = await f.request.post("/api/finance/bank/statements", { headers: ORIGIN, data: {
    cashAccountId: bank.id, periodStart: mine.nextStart, periodEnd: wib(), openingBalance: opening, closingBalance: opening - 12_345, label: "E2E mutasi ganda",
    csv: { text: `Tanggal;Keterangan;Debet;Kredit\n${dd}/${m}/${y};BIAYA E2E MUTASI;12.345;\n` },
  } });
  expect(created.status()).toBe(201);
  const stId = (await created.json()).data.id as string;

  const sctx = await browser.newContext();
  const s = await sctx.newPage();
  await login(s, "staff");
  await s.goto(`/reconciliation/${stId}`);
  const row = s.getByTestId("bank-line").filter({ hasText: "BIAYA E2E MUTASI" });
  await row.getByRole("button", { name: "Catat dari mutasi" }).click();
  const dlg = s.getByRole("dialog", { name: "Catat dari mutasi bank" });
  await dlg.getByLabel("Kategori").selectOption({ label: "6-1800 — Administrasi & Biaya Bank" });
  await dlg.getByRole("button", { name: /^Catat/ }).click();
  await expect(s.getByText(/menunggu persetujuan Finance Manager/)).toBeVisible();
  // baris kini menunggu persetujuan: tombol pembuatnya hilang (tidak bisa mengajukan lagi)
  await expect(row.getByTestId("line-claim-pending")).toBeVisible();
  await expect(row.getByRole("button", { name: "Catat dari mutasi" })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Cocokkan" })).toHaveCount(0);
  // API langsung (klik ganda/tab lain) → ditolak 409
  const lineId = ((await (await s.request.get(`/api/finance/bank/statements/${stId}`)).json()).data.lines as { id: string; description: string }[]).find((l) => l.description === "BIAYA E2E MUTASI")!.id;
  const dup = await s.request.post(`/api/finance/bank/lines/${lineId}/entry`, { headers: ORIGIN, data: { counterAccountId: (await (await s.request.get("/api/finance/coa")).json()).data.find((c: { code: string }) => c.code === "6-1800").id } });
  expect(dup.status()).toBe(409);
  expect((await dup.json()).error.reason).toBe("LINE_ENTRY_EXISTS");

  // Finance Manager: melihat satu pengajuan, menyetujui → baris otomatis cocok
  await f.goto("/expenses?status=PENDING");
  const pend = f.getByRole("row", { name: /BIAYA E2E MUTASI/ });
  await expect(pend).toHaveCount(1);
  await pend.getByRole("button", { name: "Setujui" }).click();
  await f.getByRole("dialog").getByRole("button", { name: /^Ya, setujui/ }).click();
  await expect(f.getByRole("dialog")).toHaveCount(0);
  await f.goto(`/reconciliation/${stId}`);
  const frow = f.getByTestId("bank-line").filter({ hasText: "BIAYA E2E MUTASI" });
  await expect(frow).toContainText("(manual)"); // tercocokkan otomatis saat disetujui
  await expect(frow.getByRole("button", { name: "Catat dari mutasi" })).toHaveCount(0);
  await expect(frow).not.toContainText("Belum cocok");
});
