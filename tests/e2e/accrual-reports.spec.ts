import { expect, test, type Page } from "@playwright/test";
import { accrualStartForDemoData, login, setAccrualStartDate } from "./helpers";

/**
 * BUKU AKRUAL WP-04 — halaman Laporan Keuangan, Jurnal, dan Pajak dengan buku akrual aktif (accrualStartDate = 1 Januari tahun berjalan,
 * dinyalakan di beforeAll; bawaan E2E = null). Laporan basis akrual di layar = tabel API yang sama dengan ekspor (JSON/CSV).
 */
test.describe.configure({ mode: "serial" });
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const S = accrualStartForDemoData(); // bukan "1 Januari tahun berjalan": data demo seed bertanggal relatif (lihat helpers)
// Periode BAWAAN layar Laporan Keuangan = 1 Januari tahun berjalan s.d. hari ini (bukan S): perbandingan layar = API memakai periode itu.
const YEAR_START = `${wib().slice(0, 4)}-01-01`;
const ACCRUAL = "Laporan Keuangan — Basis Akrual (SAK EMKM). Belum dilengkapi Catatan atas Laporan Keuangan.";
test.beforeAll(() => setAccrualStartDate(S));
test.afterAll(() => setAccrualStartDate(null));

const N = (n: number) => new Intl.NumberFormat("id-ID").format(n);
type Row = Record<string, string | number | null>;
async function api(page: Page, type: string, q: Record<string, string>) {
  const res = await page.request.get(`/api/finance/statements/${type}?${new URLSearchParams({ ...q, basis: "accrual" })}`);
  expect(res.status(), type).toBe(200);
  return (await res.json()).data as { title: string; disclaimer: string; rows: Row[]; columns: { key: string }[] };
}
/** Setiap baris laporan berstruktur di layar = baris JSON (uraian + angka, urutan sama). */
async function screenEqualsApi(page: Page, t: { rows: Row[] }) {
  const cells = await page.getByTestId("report-table").locator("tr").allInnerTexts();
  expect(cells.length).toBe(t.rows.length);
  t.rows.forEach((r, i) => {
    const text = cells[i]!.replace(/\s+/g, " ").trim();
    expect(text).toContain(String(r.item).trim());
    if (typeof r.amount === "number") expect(text.endsWith(N(r.amount))).toBe(true);
  });
}

test("laporan keuangan: bawaan basis akrual (≥ S), layar = API, pengalih ke basis kas, laporan khusus akrual, ekspor", async ({ page }) => {
  await login(page, "finance");
  const today = wib();
  await page.goto("/statements");
  await expect(page.getByTestId("basis-switch").getByRole("link", { name: "Akrual (resmi)" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("basis-banner")).toContainText(ACCRUAL);
  await expect(page.getByRole("heading", { name: "Laporan Laba Rugi (Basis Akrual)" })).toBeVisible();
  await expect(page.getByTestId("statement-disclaimer")).toHaveText(ACCRUAL);
  await screenEqualsApi(page, await api(page, "income-statement", { from: YEAR_START, to: today }));

  // neraca + pemeriksaan silang
  await page.getByRole("link", { name: "Neraca", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Laporan Posisi Keuangan / Neraca (Basis Akrual)" })).toBeVisible();
  const bs = await api(page, "balance-sheet", { to: today });
  await screenEqualsApi(page, bs);
  await expect(page.getByTestId("report-table")).toContainText("Selisih kas (harus 0) ✓ cocok");
  await expect(page.getByTestId("report-table")).toContainText("Selisih piutang (harus 0) ✓ cocok");

  // laporan khusus akrual
  await page.getByRole("link", { name: "Rekonsiliasi Laba Kas ↔ Akrual" }).click();
  await expect(page.getByRole("heading", { name: "Rekonsiliasi Laba Kas ↔ Akrual" })).toBeVisible();
  await expect(page.getByTestId("report-table")).toContainText("Selisih tidak terjelaskan (harus 0) ✓ cocok");
  await screenEqualsApi(page, await api(page, "profit-bridge", { from: YEAR_START, to: today }));
  await page.getByRole("link", { name: "Pendapatan Diterima di Muka" }).click();
  await expect(page.getByRole("heading", { name: "Pendapatan Diterima di Muka (Basis Akrual)" })).toBeVisible();
  await expect(page.getByTestId("report-summary")).toContainText("Selisih (harus 0) ✓ cocok");
  await page.getByRole("link", { name: "Uang Muka Pelanggan" }).click();
  await expect(page.getByRole("heading", { name: "Uang Muka Pelanggan (Basis Akrual)" })).toBeVisible();
  await expect(page.getByTestId("report-summary")).toContainText("Selisih (harus 0) ✓ cocok");

  // ekspor membawa basis; CSV = judul & penafian akrual
  const href = await page.getByRole("link", { name: "CSV" }).getAttribute("href");
  expect(href).toContain("basis=accrual");
  const csv = (await (await page.request.get(href!)).body()).toString("utf8");
  expect(csv).toContain("Uang Muka Pelanggan (Basis Akrual)");
  expect(csv).toContain(ACCRUAL);

  // pembanding tahun lalu → sebelum S: "tidak tersedia"
  // (rentang seluruhnya di tahun S, berakhir paling jauh hari ini, supaya tahun sebelumnya utuh sebelum S)
  const sYearEnd = `${S.slice(0, 4)}-12-31`;
  await page.goto(`/statements?type=income-statement&basis=accrual&from=${S}&to=${today < sYearEnd ? today : sYearEnd}&compare=year`);
  await expect(page.getByTestId("compare-table")).toContainText("tidak tersedia");

  // pengalih ke basis kas: laporan manajemen internal; laporan khusus akrual tidak ditawarkan
  await page.goto("/statements?type=income-statement");
  await page.getByTestId("basis-switch").getByRole("link", { name: "Kas (internal)" }).click();
  await expect(page.getByRole("heading", { name: "Laporan Laba Rugi (Basis Kas)" })).toBeVisible();
  await expect(page.getByTestId("basis-banner")).toContainText("Laporan Manajemen — Basis Kas (internal).");
  await expect(page.getByTestId("statement-disclaimer")).toContainText("Laporan Manajemen — Basis Kas (internal). Laporan manajemen BASIS KAS");
  await expect(page.getByRole("link", { name: "Uang Muka Pelanggan" })).toHaveCount(0);
  const cashCsv = await page.getByRole("link", { name: "CSV" }).getAttribute("href");
  expect(cashCsv).toContain("basis=cash");
  expect((await (await page.request.get(cashCsv!)).body()).toString("utf8")).toContain("Laporan Manajemen — Basis Kas (internal).");

  // tanggal sebelum S pada basis akrual: pesan yang jelas
  const prevYear = `${Number(S.slice(0, 4)) - 1}-12-31`;
  await page.goto(`/statements?type=balance-sheet&basis=accrual&to=${prevYear}`);
  await expect(page.getByText(/Buku akrual dimulai 1 Januari \d{4}\./)).toBeVisible();
  // tanpa basis & sebelum S: bawaan basis kas
  await page.goto(`/statements?type=balance-sheet&to=${prevYear}`);
  await expect(page.getByRole("heading", { name: "Laporan Posisi Keuangan / Neraca (Basis Kas)" })).toBeVisible();
});

test("buku jurnal basis akrual; pajak: utang PPN menurut buku akrual; staf dapat melihat", async ({ page }) => {
  await login(page, "staff");
  await page.goto("/journals");
  await page.getByTestId("basis-switch").getByRole("link", { name: "Akrual (resmi)" }).click();
  await expect(page).toHaveURL(/basis=accrual/);
  await expect(page.getByTestId("journal-item").first()).toBeVisible();
  await page.getByLabel("Sumber").selectOption("INVOICE_ISSUE"); // data E2E dimulai setelah S → saldo awal akrual nol (tanpa jurnal)
  await page.getByRole("button", { name: "Terapkan" }).click();
  await expect(page).toHaveURL(/source=INVOICE_ISSUE/);
  await expect(page.getByTestId("journal-item").first()).toContainText("Invoice terbit");
  await expect(page.getByTestId("journal-item").first()).toContainText("1-1300");

  await page.goto("/taxes");
  await expect(page.getByTestId("accrual-vat-stat")).toContainText("Utang PPN — buku akrual (2-1210)");
  await page.goto("/taxes?tab=ppn");
  await expect(page.getByRole("heading", { name: "Utang PPN menurut buku akrual (2-1210)" })).toBeVisible();
  await expect(page.getByTestId("accrual-vat-table")).toBeVisible();
  // staf melihat laporan akrual (hanya-baca)
  await page.goto("/statements?type=profit-bridge");
  await expect(page.getByTestId("report-table")).toContainText("Selisih tidak terjelaskan (harus 0) ✓ cocok");
});

test("neraca saldo basis akrual: status Seimbang tampil seperti basis kas (total debit = total kredit, sama dengan API)", async ({ page }) => {
  await login(page, "finance");
  const t = (await (await page.request.get(`/api/finance/statements/trial-balance?${new URLSearchParams({ to: wib(), basis: "accrual" })}`)).json()).data as { balanced?: boolean; totals: { debit: number; credit: number } };
  expect(t.balanced).toBe(true);
  expect(t.totals.debit).toBe(t.totals.credit);
  await page.goto("/statements?type=trial-balance&basis=accrual");
  await expect(page.getByRole("heading", { name: "Neraca Saldo (Basis Akrual)" })).toBeVisible();
  await expect(page.getByTestId("tb-balance-status")).toHaveText("Seimbang ✓");
  await expect(page.getByRole("status").filter({ hasText: "Seimbang" })).toBeVisible();
});

test("halaman Jurnal: bawaan buku akrual untuk rentang ≥ S (keputusan #92), pengalih Akrual dulu, pemberitahuan jurnal sebelum S + tautan buku kas", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/journals");
  const sw = page.getByTestId("basis-switch");
  await expect(sw.getByRole("link", { name: "Akrual (resmi)" })).toHaveAttribute("aria-current", "page");
  expect(await sw.getByRole("link").allInnerTexts()).toEqual(["Akrual (resmi)", "Kas (internal)"]);
  const notice = page.getByTestId("pre-start-notice");
  await expect(notice).toContainText("Buku akrual dimulai");
  await notice.getByRole("link", { name: "Kas (internal)" }).click();
  await expect(page).toHaveURL(/basis=cash/);
  await expect(sw.getByRole("link", { name: "Kas (internal)" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("pre-start-notice")).toHaveCount(0);
  // rentang sebelum S tetap buku kas — juga lewat filter dari tampilan bawaan (basis tidak "terkunci" ke akrual)
  await page.goto("/journals");
  await page.getByLabel("Sampai tanggal").fill(`${Number(S.slice(0, 4)) - 1}-12-31`);
  await page.getByRole("button", { name: "Terapkan" }).click();
  await expect(page).not.toHaveURL(/basis=accrual/);
  await expect(sw.getByRole("link", { name: "Kas (internal)" })).toHaveAttribute("aria-current", "page");
});
