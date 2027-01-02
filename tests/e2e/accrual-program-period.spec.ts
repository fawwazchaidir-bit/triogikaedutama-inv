import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { login, setAccrualStartDate } from "./helpers";

/**
 * BUKU AKRUAL WP-03 — periode pelaksanaan program di form invoice (accrualStartDate = 2027-01-01 dinyalakan di beforeAll; bawaan E2E = null).
 * Staf mengisi periode per baris (+ "Terapkan ke semua baris"); invoice bertanggal ≥ 1 Jan 2027 tanpa periode tidak dapat diajukan;
 * penyetuju melihat periodenya saat verifikasi; setelah terbit tampil panel "Jadwal pengakuan pendapatan" dan Finance dapat mengubah jadwal;
 * PDF invoice tidak berubah (periode tidak tercetak).
 */
test.describe.configure({ mode: "serial" });
test.beforeAll(() => setAccrualStartDate("2027-01-01"));
test.afterAll(() => setAccrualStartDate(null));

test("staf mengisi periode → ajukan → Finance verifikasi & terbitkan → jadwal pengakuan → ubah jadwal; PDF tanpa periode", async ({ browser }) => {
  const staffCtx = await browser.newContext();
  const finCtx = await browser.newContext();
  const staff = await staffCtx.newPage();
  const fin = await finCtx.newPage();
  await login(staff, "staff");
  await login(fin, "finance");

  await staff.goto("/invoices/new");
  await staff.getByRole("combobox", { name: "Pelanggan" }).fill("Bima");
  await staff.getByRole("option", { name: /CV Bima Satria Jaya/ }).click();
  await staff.getByLabel("Tanggal invoice").fill("2027-01-15");
  await staff.getByRole("combobox", { name: "Produk baris 1" }).fill("Demi");
  await staff.getByRole("option", { name: /Demi Chef/ }).click();
  await staff.getByRole("button", { name: "Tambah baris" }).click();
  await staff.getByRole("combobox", { name: "Produk baris 2" }).fill("Demi");
  await staff.getByRole("option", { name: /Demi Chef/ }).click();
  await expect(staff.getByTestId("period-0")).toContainText("Wajib diisi untuk invoice bertanggal mulai 01/01/2027");

  // Tanpa periode → tidak dapat diajukan (pemeriksaan di browser; server memeriksa ulang)
  await staff.getByRole("button", { name: "Simpan & ajukan verifikasi" }).click();
  await expect(staff.getByText("Periksa periode pelaksanaan program pada rincian transaksi.")).toBeVisible();
  await expect(staff.getByTestId("period-0").getByText("Periode pelaksanaan program wajib diisi")).toBeVisible();
  await expect(staff).toHaveURL(/\/invoices\/new$/);

  // Isi baris 1, terapkan ke semua baris
  await staff.getByLabel("Mulai program baris 1").fill("2027-01-20");
  await staff.getByLabel("Selesai program baris 1").fill("2027-02-19");
  await expect(staff.getByTestId("period-0")).toContainText("31 hari");
  await staff.getByRole("button", { name: "Terapkan periode baris 1 ke semua baris" }).click();
  await expect(staff.getByLabel("Mulai program baris 2")).toHaveValue("2027-01-20");
  await expect(staff.getByLabel("Selesai program baris 2")).toHaveValue("2027-02-19");
  await staff.getByRole("button", { name: "Simpan & ajukan verifikasi" }).click();
  await expect(staff).toHaveURL(/\/invoices\/[0-9a-f-]{36}$/);
  const id = staff.url().split("/").pop()!;
  await expect(staff.getByRole("heading", { name: "Invoice menunggu verifikasi" })).toBeVisible();

  // Penyetuju melihat periode saat verifikasi, lalu menerbitkan
  await fin.goto(`/invoices/${id}`);
  await expect(fin.getByTestId("line-period-1")).toHaveText("20/01/2027 – 19/02/2027");
  await expect(fin.getByTestId("line-period-2")).toHaveText("20/01/2027 – 19/02/2027");
  await fin.getByRole("button", { name: "Setujui & terbitkan" }).click();
  await fin.getByRole("button", { name: "Ya, setujui & terbitkan" }).click();
  await expect(fin.getByRole("heading", { name: /^Invoice \d+$/ })).toBeVisible();

  // Panel jadwal pengakuan — Demi Chef 1 Pax × 2.000.000 per baris, program 31 hari: 31 Jan ⌊2.000.000 × 12/31⌋ = 774.193; 19 Feb sisanya 1.225.807
  const panel = fin.getByTestId("revenue-schedule");
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("row").filter({ hasText: /^Total/ })).toContainText("Rp 4.000.000");
  await panel.getByRole("button", { name: "Lihat" }).first().click();
  const seg = fin.getByTestId("schedule-line-1");
  // Segmen Januari bertanggal 31/01/2027: "(terjadwal)" selama tanggalnya belum tiba, lalu "Diakui" tanpa label (done = tanggal ≤ hari ini, jam nyata Asia/Jakarta = UTC+7).
  const todayJakarta = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  if (todayJakarta >= "2027-01-31") {
    await expect(seg).toContainText("31/01/2027 · Diakui");
    await expect(seg).not.toContainText("(terjadwal)");
  } else {
    await expect(seg).toContainText("31/01/2027 · Diakui (terjadwal)");
  }
  await expect(seg).toContainText("Rp 774.193");
  await expect(seg).toContainText("Rp 1.225.807");

  // Staf melihat panel tanpa tombol ubah jadwal
  await staff.reload();
  await expect(staff.getByTestId("revenue-schedule")).toBeVisible();
  await expect(staff.getByRole("button", { name: "Ubah jadwal" })).toHaveCount(0);

  // Finance mengubah jadwal baris 1 (alasan wajib)
  await fin.getByRole("button", { name: "Ubah jadwal" }).click();
  const dlg = fin.getByRole("dialog", { name: "Ubah jadwal program" });
  await dlg.getByLabel("Mulai baru baris 1").fill("2027-03-01");
  await dlg.getByLabel("Selesai baru baris 1").fill("2027-03-31");
  const save = dlg.getByRole("button", { name: "Simpan jadwal baru" });
  await expect(save).toBeDisabled(); // alasan belum diisi
  await dlg.getByLabel("Alasan perubahan").fill("Program diundur atas permintaan klien");
  await save.click();
  await expect(dlg).toBeHidden();
  await expect(panel.getByText("Diubah 1×")).toBeVisible();
  await expect(panel.getByRole("row").nth(1)).toContainText("01/03/2027 – 31/03/2027");
  await expect(fin.getByText("Jadwal program diubah").first()).toBeVisible(); // riwayat

  // PDF invoice tidak berubah: periode program tidak tercetak
  const pdf = await fin.request.get(`/api/invoices/${id}/pdf`);
  const dir = mkdtempSync(path.join(tmpdir(), "e2e-wp03-"));
  const f = path.join(dir, "inv.pdf");
  writeFileSync(f, await pdf.body());
  const text = execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" });
  expect(text).toContain("CV Bima Satria Jaya");
  for (const s of ["20/01/2027", "19/02/2027", "Periode pelaksanaan", "2027-01-20"]) expect(text).not.toContain(s);

  await staffCtx.close();
  await finCtx.close();
});

test("produk: bendera \"diakui saat terbit\" hanya dapat diubah Finance/Administrator", async ({ browser }) => {
  for (const [who, enabled] of [["staff", false], ["finance", true]] as const) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await login(page, who);
    await page.goto("/products");
    await page.getByRole("button", { name: "Edit" }).first().click();
    const field = page.getByLabel("Pengakuan pendapatan (buku akrual)");
    if (enabled) await expect(field).toBeEnabled(); else await expect(field).toBeDisabled();
    await ctx.close();
  }
});
