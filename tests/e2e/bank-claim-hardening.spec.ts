import { expect, test, type APIRequestContext, type Browser } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { login } from "./helpers";

/**
 * Rekonsiliasi · pengerasan lanjutan (UI + API pada build produksi):
 * pengajuan tertunda menghalangi, peringatan transaksi serupa, arsip draft, dan Koreksi atomik.
 * Setiap tes membersihkan rekening koran drafnya (hapus/arsip) agar tidak mengganggu spesifikasi lain pada akun yang sama.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const wib = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

interface Ws { statement: { status: string }; lines: { id: string; description: string; amount: number; matched: number; claim: { status: string; entryId: string } | null; matches: { itemKey: string }[] }[];
  summary: { canFinalize: boolean; problems: string[]; difference: number; bound: { pending: number; approved: number } } }

async function bankAccount(req: APIRequestContext) {
  const accts = (await (await req.get("/api/finance/cash-accounts/options")).json()).data as { id: string; name: string }[];
  return accts.find((a) => a.name === "Bank Mandiri IDR")!;
}
/** Rekening koran DRAFT (periode: awal tersedia → hari ini) dengan baris-baris uang keluar bertanggal hari ini. */
async function draft(req: APIRequestContext, rows: { desc: string; out: number }[], label: string) {
  const bank = await bankAccount(req);
  const mine = ((await (await req.get("/api/finance/bank/overview")).json()).data as { accountId: string; nextStart: string; suggestedOpening: number | null }[]).find((o) => o.accountId === bank.id)!;
  const [y, m, d] = wib().split("-");
  const opening = mine.suggestedOpening ?? 1_000_000;
  const total = rows.reduce((s, r) => s + r.out, 0);
  const res = await req.post("/api/finance/bank/statements", { headers: ORIGIN, data: {
    cashAccountId: bank.id, periodStart: mine.nextStart, periodEnd: wib(), openingBalance: opening, closingBalance: opening - total, label,
    csv: { text: `Tanggal;Keterangan;Debet;Kredit\n${rows.map((r) => `${d}/${m}/${y};${r.desc};${String(r.out).replace(/\B(?=(\d{3})+(?!\d))/g, ".")};`).join("\n")}\n` },
  } });
  expect(res.status(), await res.text()).toBe(201);
  return { id: (await res.json()).data.id as string, bankId: bank.id };
}
const workspace = async (req: APIRequestContext, id: string) => (await (await req.get(`/api/finance/bank/statements/${id}`)).json()).data as Ws;
const coaId = async (req: APIRequestContext, code: string) => ((await (await req.get("/api/finance/coa")).json()).data as { id: string; code: string }[]).find((c) => c.code === code)!.id;
async function asRole(browser: Browser, who: "finance" | "staff") {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, who);
  return { ctx, page };
}

test("Pengajuan menunggu: pencocokan otomatis melewati baris, Cocokkan hilang, Finalisasi terhalang; setelah ditolak baris bebas lagi", async ({ browser }) => {
  const f = await asRole(browser, "finance");
  const s = await asRole(browser, "staff");
  const { id } = await draft(f.page.request, [{ desc: "BIAYA E2E TUNDA", out: 33_333 }], "E2E tertunda");

  await s.page.goto(`/reconciliation/${id}`);
  const srow = s.page.getByTestId("bank-line").filter({ hasText: "BIAYA E2E TUNDA" });
  await srow.getByRole("button", { name: "Catat dari mutasi" }).click();
  const dlg = s.page.getByRole("dialog", { name: "Catat dari mutasi bank" });
  await dlg.getByLabel("Kategori").selectOption({ label: "6-1800 — Administrasi & Biaya Bank" });
  await dlg.getByRole("button", { name: /^Catat/ }).click();
  await expect(srow.getByTestId("line-claim-pending")).toBeVisible();

  // Finance Manager: pencocokan otomatis tidak menyentuh baris itu; tidak ada tombol Cocokkan; Finalisasi nonaktif + alasan jelas
  await f.page.goto(`/reconciliation/${id}`);
  const frow = f.page.getByTestId("bank-line").filter({ hasText: "BIAYA E2E TUNDA" });
  await expect(frow.getByTestId("line-claim-pending")).toBeVisible();
  await expect(frow.getByRole("button", { name: "Cocokkan" })).toHaveCount(0);
  await f.page.getByRole("button", { name: "Pencocokan otomatis" }).click();
  await expect(f.page.getByText("Pencocokan otomatis selesai.")).toBeVisible();
  await expect(frow.getByTestId("line-claim-pending")).toBeVisible();
  await expect(f.page.getByRole("button", { name: "Finalisasi" })).toBeDisabled();
  await expect(f.page.getByText(/masih menunggu persetujuan/).first()).toBeVisible();
  // hapus/arsip draft pun terhalang selama pengajuan menunggu
  const del = await f.page.request.delete(`/api/finance/bank/statements/${id}`, { headers: ORIGIN });
  expect(del.status()).toBe(409);
  expect((await del.json()).error.reason).toBe("STATEMENT_HAS_PENDING_ENTRIES");
  // API: mencocokkan baris itu dengan transaksi buku lain ditolak selama pengajuan menunggu
  const w0 = await workspace(f.page.request, id);
  const other = await f.page.request.post("/api/finance/entries", { headers: ORIGIN, data: { requestKey: randomUUID(), entryDate: wib(), cashAccountId: (await bankAccount(f.page.request)).id, counterAccountId: await coaId(f.page.request, "6-1800"), amount: 33_333, description: "Biaya lama E2E tunda", confirmDuplicate: true, duplicateReason: "Uji: entri sengaja dibuat serupa dengan pengajuan dari mutasi" } });
  expect(other.status(), await other.text()).toBe(201);
  const blocked = await f.page.request.post(`/api/finance/bank/lines/${w0.lines[0]!.id}/match`, { headers: ORIGIN, data: { items: [{ type: "CASH_ENTRY", id: (await other.json()).data.id }] } });
  expect(blocked.status()).toBe(409);
  expect((await blocked.json()).error.reason).toBe("LINE_HAS_PENDING_CLAIM");

  // tolak pengajuan (alasan wajib) → baris kembali bebas; Staf dapat mencatat/mencocokkan lagi
  await f.page.goto("/expenses?status=PENDING");
  await f.page.getByRole("row", { name: /BIAYA E2E TUNDA/ }).getByRole("button", { name: "Tolak" }).click();
  await f.page.getByLabel("Alasan penolakan").fill("Biaya ini sudah tercatat sebelumnya");
  await f.page.getByRole("button", { name: "Tolak pengeluaran" }).click();
  await expect(f.page.getByText("Pengeluaran ditolak.")).toBeVisible();
  await f.page.goto(`/reconciliation/${id}`);
  await expect(f.page.getByTestId("bank-line").filter({ hasText: "BIAYA E2E TUNDA" }).getByRole("button", { name: "Cocokkan" })).toBeVisible();

  expect((await f.page.request.delete(`/api/finance/bank/statements/${id}`, { headers: ORIGIN })).status()).toBe(200); // entri ditolak tidak menghalangi hapus
  await f.ctx.close(); await s.ctx.close();
});

test("Peringatan transaksi serupa: kandidat tampil; cocokkan ke transaksi lama = tanpa entri ganda; lanjut hanya dengan alasan", async ({ browser }) => {
  const f = await asRole(browser, "finance");
  const s = await asRole(browser, "staff");
  const cat = await coaId(f.page.request, "6-1800");
  const bank = await bankAccount(f.page.request);
  // transaksi lama yang sudah ada di buku (Finance Manager, berlaku langsung) bernominal sama
  const old = await f.page.request.post("/api/finance/entries", { headers: ORIGIN, data: { requestKey: randomUUID(), entryDate: wib(), cashAccountId: bank.id, counterAccountId: cat, amount: 44_444, description: "Biaya admin lama E2E" } });
  expect(old.status(), await old.text()).toBe(201);
  const oldId = (await old.json()).data.id as string;
  const { id } = await draft(f.page.request, [{ desc: "BIAYA E2E SERUPA", out: 44_444 }], "E2E serupa");

  await s.page.goto(`/reconciliation/${id}`);
  const row = s.page.getByTestId("bank-line").filter({ hasText: "BIAYA E2E SERUPA" });
  await row.getByRole("button", { name: "Catat dari mutasi" }).click();
  const dlg = s.page.getByRole("dialog", { name: "Catat dari mutasi bank" });
  await dlg.getByLabel("Kategori").selectOption({ label: "6-1800 — Administrasi & Biaya Bank" });
  await dlg.getByRole("button", { name: /^Catat/ }).click();
  const panel = dlg.getByTestId("similar-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Biaya admin lama E2E");
  await expect(panel).toContainText("Bank Mandiri IDR");
  await expect(panel.getByRole("link", { name: /Lihat di Kas/ })).toBeVisible();
  // belum ada entri baru
  expect((await workspace(f.page.request, id)).summary.bound).toEqual({ pending: 0, approved: 0 });
  // jalur benar: cocokkan baris ke transaksi lama (Staf dapat mencocokkan pada draft)
  await panel.getByRole("button", { name: "Cocokkan baris ini ke transaksi tersebut" }).click();
  await expect(s.page.getByText("Pencocokan disimpan.")).toBeVisible();
  const w = await workspace(f.page.request, id);
  expect(w.lines[0]!.matches.map((m) => m.itemKey)).toEqual([`CASH_ENTRY:${oldId}`]);
  expect(w.lines[0]!.matched).toBe(-44_444);
  expect(w.summary.problems.join(" ")).not.toMatch(/menunggu persetujuan|belum dicocokkan ke barisnya/); // tidak ada masalah klaim

  // lepas pencocokan, lalu uji "tetap catat": alasan wajib, tercatat di audit
  const un = await f.page.request.post(`/api/finance/bank/lines/${w.lines[0]!.id}/unmatch`, { headers: ORIGIN, data: {} });
  expect(un.status()).toBe(200);
  await s.page.reload();
  const row2 = s.page.getByTestId("bank-line").filter({ hasText: "BIAYA E2E SERUPA" });
  await row2.getByRole("button", { name: "Catat dari mutasi" }).click();
  const d2 = s.page.getByRole("dialog", { name: "Catat dari mutasi bank" });
  await d2.getByLabel("Kategori").selectOption({ label: "6-1800 — Administrasi & Biaya Bank" });
  await d2.getByRole("button", { name: /^Catat/ }).click();
  await d2.getByRole("button", { name: "Tetap catat sebagai transaksi berbeda" }).click();
  await expect(d2.getByRole("button", { name: /^Catat sebagai transaksi berbeda/ })).toBeDisabled(); // alasan wajib
  await d2.getByLabel("Alasan mencatat transaksi baru").fill("Biaya admin bulan berbeda, nominal kebetulan sama");
  await d2.getByRole("button", { name: /^Catat sebagai transaksi berbeda/ }).click();
  await expect(s.page.getByRole("dialog")).toHaveCount(0); // dialog tertutup = permintaan berhasil (teks "menunggu persetujuan" juga ada di deskripsi dialog)
  await expect(s.page.getByTestId("bank-line").filter({ hasText: "BIAYA E2E SERUPA" }).getByTestId("line-claim-pending")).toBeVisible();
  expect((await workspace(f.page.request, id)).summary.bound).toEqual({ pending: 1, approved: 0 });

  // bersihkan: tolak pengajuan, hapus draft
  await f.page.goto("/expenses?status=PENDING");
  await f.page.getByRole("row", { name: /BIAYA E2E SERUPA/ }).getByRole("button", { name: "Tolak" }).click();
  await f.page.getByLabel("Alasan penolakan").fill("Uji selesai, dibersihkan");
  await f.page.getByRole("button", { name: "Tolak pengeluaran" }).click();
  await expect(f.page.getByText("Pengeluaran ditolak.")).toBeVisible();
  expect((await f.page.request.delete(`/api/finance/bank/statements/${id}`, { headers: ORIGIN })).status()).toBe(200);
  await f.ctx.close(); await s.ctx.close();
});

test("Arsip draft: entri berlaku terikat → Hapus diganti Arsipkan; alasan wajib; riwayat dan entri utuh; periode dapat diimpor ulang", async ({ browser }) => {
  const f = await asRole(browser, "finance");
  const { id } = await draft(f.page.request, [{ desc: "BIAYA E2E ARSIP", out: 22_222 }], "E2E arsip");
  await f.page.goto(`/reconciliation/${id}`);
  const row = f.page.getByTestId("bank-line").filter({ hasText: "BIAYA E2E ARSIP" });
  await row.getByRole("button", { name: "Catat dari mutasi" }).click();
  const dlg = f.page.getByRole("dialog", { name: "Catat dari mutasi bank" });
  await dlg.getByLabel("Kategori").selectOption({ label: "6-1800 — Administrasi & Biaya Bank" });
  await dlg.getByRole("button", { name: "Catat & cocokkan" }).click();
  await expect(f.page.getByText("Entri kas dicatat dan dicocokkan.")).toBeVisible();

  await expect(f.page.getByRole("button", { name: "Hapus draft" })).toHaveCount(0);
  await expect(f.page.getByTestId("bound-note")).toContainText("1 entri kas terikat");
  const del = await f.page.request.delete(`/api/finance/bank/statements/${id}`, { headers: ORIGIN });
  expect(del.status()).toBe(409);
  expect((await del.json()).error.reason).toBe("STATEMENT_HAS_BOUND_ENTRIES");

  await f.page.getByRole("button", { name: "Arsipkan draft" }).click();
  const ad = f.page.getByRole("dialog");
  await ad.getByRole("button", { name: "Arsipkan draft" }).click();
  await expect(ad.getByText(/Alasan/).first()).toBeVisible(); // alasan wajib
  await ad.getByLabel("Alasan pengarsipan").fill("Salah mengunggah berkas bulan lain");
  await ad.getByRole("button", { name: "Arsipkan draft" }).click();
  await expect(f.page.getByText("Rekening koran diarsipkan.")).toBeVisible();
  await expect(f.page.getByText("Diarsipkan").first()).toBeVisible();
  expect((await workspace(f.page.request, id)).statement.status).toBe("ARCHIVED");

  // entri kas tetap ada di buku (tidak dibalik); periode yang sama dapat diimpor ulang
  const entries = (await (await f.page.request.get("/api/finance/entries?q=BIAYA E2E ARSIP")).json()).data as { items: { status: string }[] };
  expect(entries.items.map((e) => e.status)).toEqual(["APPROVED"]);
  const again = await draft(f.page.request, [{ desc: "BIAYA E2E ARSIP", out: 22_222 }], "E2E arsip impor ulang");
  // mencatat ulang ditahan oleh peringatan serupa; pencocokan otomatis memakai entri lama
  await f.page.goto(`/reconciliation/${again.id}`);
  await f.page.getByRole("button", { name: "Pencocokan otomatis" }).click();
  await expect(f.page.getByText("Pencocokan otomatis selesai.")).toBeVisible();
  const w = await workspace(f.page.request, again.id);
  expect(w.lines[0]!.matched).toBe(-22_222);
  expect(w.summary.problems.join(" ")).not.toMatch(/menunggu persetujuan|belum dicocokkan ke barisnya/);
  expect((await f.page.request.delete(`/api/finance/bank/statements/${again.id}`, { headers: ORIGIN })).status()).toBe(200);
  await f.ctx.close();
});

test("Koreksi atomik: kategori salah → balik + pengganti + cocok ulang; Staf tidak melihat tombol Koreksi; pembalikan langsung ditolak dengan arahan", async ({ browser }) => {
  const f = await asRole(browser, "finance");
  const s = await asRole(browser, "staff");
  const { id } = await draft(f.page.request, [{ desc: "BIAYA E2E KOREKSI", out: 11_111 }], "E2E koreksi");
  await f.page.goto(`/reconciliation/${id}`);
  const row = f.page.getByTestId("bank-line").filter({ hasText: "BIAYA E2E KOREKSI" });
  await row.getByRole("button", { name: "Catat dari mutasi" }).click();
  const dlg = f.page.getByRole("dialog", { name: "Catat dari mutasi bank" });
  await dlg.getByLabel("Kategori").selectOption({ label: "6-1800 — Administrasi & Biaya Bank" });
  await dlg.getByRole("button", { name: "Catat & cocokkan" }).click();
  await expect(f.page.getByText("Entri kas dicatat dan dicocokkan.")).toBeVisible();
  const before = await workspace(f.page.request, id);
  const origEntry = before.lines[0]!.claim!.entryId;

  // pembalikan langsung atas entri yang tercocok ditolak (409) dengan arahan memakai Koreksi
  const rev = await f.page.request.post(`/api/finance/entries/${origEntry}/reverse`, { headers: ORIGIN, data: { reason: "Salah kategori" } });
  expect(rev.status()).toBe(409);
  expect((await rev.json()).error.message).toMatch(/gunakan Koreksi/);

  // Staf tidak punya tombol Koreksi (dan API menolak 403)
  await s.page.goto(`/reconciliation/${id}`);
  await expect(s.page.getByRole("button", { name: "Koreksi" })).toHaveCount(0);
  const deny = await s.page.request.post(`/api/finance/bank/lines/${before.lines[0]!.id}/correct`, { headers: ORIGIN, data: { counterAccountId: await coaId(s.page.request, "6-1600"), reason: "Coba staf" } });
  expect(deny.status()).toBe(403);

  // Finance Manager: Koreksi → kategori benar + alasan
  await row.getByRole("button", { name: "Koreksi" }).click();
  const cd = f.page.getByRole("dialog", { name: "Koreksi entri dari mutasi" });
  await cd.getByLabel("Kategori yang benar").selectOption({ label: "6-1600 — ATK & Perlengkapan Kantor" });
  await cd.getByLabel("Alasan koreksi").fill("Biaya admin salah dikategorikan");
  await cd.getByRole("button", { name: "Koreksi", exact: true }).click();
  await expect(f.page.getByText("Koreksi disimpan: entri dibalik, diganti, dan dicocokkan ulang.")).toBeVisible();

  const after = await workspace(f.page.request, id);
  expect(after.lines[0]!.matches).toHaveLength(3); // asli + pembalik + pengganti
  expect(after.lines[0]!.claim!.entryId).not.toBe(origEntry);
  expect(after.summary.problems.join(" ")).not.toMatch(/menunggu persetujuan|belum dicocokkan ke barisnya/);
  expect(after.lines[0]!.matched).toBe(-11_111);
  // asli tetap tercatat (riwayat) — dibalik, bukan dihapus
  const all = (await (await f.page.request.get("/api/finance/entries?q=BIAYA E2E KOREKSI&pageSize=50")).json()).data as { items: { entryType: string; status: string }[] };
  expect(all.items.filter((e) => e.entryType === "REVERSAL")).toHaveLength(1);

  // bersihkan: arsipkan draft (entri terikat → tidak bisa dihapus)
  expect((await f.page.request.post(`/api/finance/bank/statements/${id}/archive`, { headers: ORIGIN, data: { reason: "Uji selesai, dibersihkan" } })).status()).toBe(200);
  await f.ctx.close(); await s.ctx.close();
});
