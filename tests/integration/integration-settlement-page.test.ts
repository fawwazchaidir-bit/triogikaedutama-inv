import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Halaman Pencocokan settlement Midtrans (R7-C2 bagian 2) dirender di server terhadap DB uji sungguhan: ringkasan, tab, umur, detail selisih, riwayat impor,
 * rincian satu impor, pembatasan akses. Aksi klien (dialog impor: pilih berkas → pratinjau → impor) berada di komponen "use client" dan dicakup E2E.
 */
const session = vi.hoisted(() => ({ user: null as null | { role: "ADMIN" | "FINANCE" | "STAFF" } }));
vi.mock("@/server/auth/current", async () => {
  const nav = await import("next/navigation");
  const { can } = await import("@/lib/permissions");
  return {
    // Sama dengan perilaku asli: tanpa izin → notFound (404), bukan 403.
    requirePagePermission: async (permission: Parameters<typeof can>[1]) => {
      if (!session.user || !can(session.user.role, permission)) nav.notFound();
      return session.user;
    },
  };
});
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));

import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { csv, csvLine, importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { ToastProvider } from "@/components/ui/toast";
import SettlementPage from "@/app/(app)/integration-settlement/page";
import SettlementBatchPage from "@/app/(app)/integration-settlement/imports/[id]/page";

let w: SettlementWorld;
const count = (html: string, needle: string) => html.split(needle).length - 1;
async function render(sp: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(createElement(ToastProvider, null, await SettlementPage({ searchParams: Promise.resolve(sp) })));
}
async function renderBatch(id: string, sp: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(createElement(ToastProvider, null, await SettlementBatchPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) })));
}
/** notFound() Next.js melempar galat ber-`digest` 404 (bukan 403 dan bukan isi halaman). */
const is404 = async (p: Promise<unknown>) => ((await p.then(() => null, (x: unknown) => x as { digest?: string }))?.digest ?? "");
const rows = (html: string) => [...html.matchAll(/data-testid="match-row" data-status="(\w+)" data-order="([^"]+)" data-stale="(\d)"/g)].map((m) => ({ status: m[1], order: m[2], stale: m[3] === "1" }));

/**
 * Skenario baku (waktu bayar relatif terhadap hari ini WIB):
 *   PG-1 COCOK  (1.004.440 = laporan 1.004.440)   dibayar D(9)
 *   PG-2 SELISIH nominal (dicharge 3.250.000, laporan 3.240.000 → −Rp10.000)   dibayar D(9)
 *   PG-3 BELUM, dibayar D(5) 12:00 → 5 hari, TERLAMBAT
 *   PG-4 BELUM, dibayar D(1) 12:00 → 1 hari, belum terlambat
 *   PG-5 BELUM, dibayar D(2) 23:59 → 2 hari, tepat di ambang: belum terlambat
 * Laporan memuat juga satu order yang tak dikenal (SIM-9999).
 */
async function scenario() {
  await w.web("PG-1", {}, "pg-trx-1");
  await w.web("PG-2", { payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } }, "pg-trx-2");
  await w.web("PG-3", {}, "pg-trx-3");
  await w.web("PG-4", {}, "pg-trx-4");
  await w.web("PG-5", {}, "pg-trx-5");
  await setPaidAt("PG-1", `${D(9)}T10:00:00+07:00`); await setPaidAt("PG-2", `${D(9)}T11:00:00+07:00`);
  await setPaidAt("PG-3", `${D(5)}T12:00:00+07:00`); await setPaidAt("PG-4", `${D(1)}T12:00:00+07:00`); await setPaidAt("PG-5", `${D(2)}T23:59:00+07:00`);
  return importCsv(w.fx.admin, csv(csvLine("PG-1", "pg-trx-1", "1004440.00"), csvLine("PG-2", "pg-trx-2", "3240000.00"), csvLine("SIM-9999", "sim-trx-9999", "500000.00")), "laporan-pertama.csv");
}

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
  session.user = { ...w.fx.admin };
});

describe("halaman /integration-settlement", () => {
  it("bawaan = tab Belum dicocokkan: kartu ringkasan, hitungan tab, umur per baris (hitung tangan), penanda terlambat hanya > 2 hari, dan tombol impor", async () => {
    await scenario();
    const html = await render();
    expect(html).toContain("<h1");
    expect(html).toContain("Pencocokan settlement Midtrans");
    expect(html).toContain('data-testid="settlement-import-open"');
    // ringkasan: 3 belum (PG-3, PG-4, PG-5), 1 terlambat (PG-3 saja), 1 selisih, 1 cocok
    expect(html).toMatch(/data-testid="sum-belum">3</);
    expect(html).toMatch(/data-testid="sum-stale">1</);
    expect(html).toMatch(/data-testid="sum-selisih">1</);
    expect(html).toMatch(/data-testid="sum-cocok">1</);
    for (const [t, n] of [["BELUM_DICOCOKKAN", 3], ["SELISIH", 1], ["COCOK", 1], ["RIWAYAT", 1]] as const) expect(html).toMatch(new RegExp(`data-testid="count-${t}">\\(${n}\\)<`));
    // baris tab BELUM: PG-3 (5 hari, terlambat), PG-5 (2 hari), PG-4 (1 hari); urut terlama dibayar dahulu
    expect(rows(html)).toEqual([{ status: "BELUM_DICOCOKKAN", order: "PG-3", stale: true }, { status: "BELUM_DICOCOKKAN", order: "PG-5", stale: false }, { status: "BELUM_DICOCOKKAN", order: "PG-4", stale: false }]);
    expect([...html.matchAll(/data-testid="match-age" data-days="(\d*)">([^<]*)</g)].map((m) => [m[1], m[2]])).toEqual([["5", "5 hari"], ["2", "2 hari"], ["1", "1 hari"]]);
    expect(count(html, ">Terlambat<")).toBe(1);
    expect(html).toContain("Sudah lebih dari 2 hari belum muncul di laporan");
    expect(html).toContain("Rp 1.004.440"); // nominal bruto yang dicharge
    expect(html).toContain("program Rp 1.000.000");
    expect(html).toMatch(/Laporan terakhir diimpor .+ oleh Admin Uji \(laporan-pertama\.csv\)/);
  });

  it("filter umur 'lebih dari 2 hari' (stale=1) hanya memuat yang terlambat; kata kunci mencari order id / pelanggan; filter kosong → keterangan kosong", async () => {
    await scenario();
    const stale = await render({ tab: "BELUM_DICOCOKKAN", stale: "1" });
    expect(rows(stale).map((r) => r.order)).toEqual(["PG-3"]);
    const q = await render({ tab: "BELUM_DICOCOKKAN", q: "pg-4" });
    expect(rows(q).map((r) => r.order)).toEqual(["PG-4"]);
    const none = await render({ tab: "BELUM_DICOCOKKAN", q: "tidak-ada" });
    expect(none).toContain("Tidak ada data pada filter ini");
    expect(rows(none)).toEqual([]);
    expect(rows(await render({ tab: "tidak-sah" })).map((r) => r.order)).toEqual(["PG-3", "PG-5", "PG-4"]); // tab tidak sah kembali ke bawaan
  });

  it("tab Selisih: alasan, penjelasan, nominal dicharge vs laporan, selisih −Rp10.000, dan tindak lanjut; tab Cocok: waktu cocok, tanggal settlement, nominal laporan", async () => {
    await scenario();
    const s = await render({ tab: "SELISIH" });
    expect(rows(s)).toEqual([{ status: "SELISIH", order: "PG-2", stale: false }]);
    expect(s).toContain("Nominal berbeda");
    expect(s).toMatch(/data-testid="match-reason-detail">[^<]*Nominal di laporan Rp3\.240\.000, nominal yang dicharge menurut web Rp3\.250\.000, selisih Rp-10\.000/);
    expect(s).toContain("Dicharge menurut web");
    expect(s).toContain("Rp 3.250.000");
    expect(s).toContain("Rp 3.240.000");
    expect(s).toMatch(/<dt>Selisih<\/dt><dd class="tabular text-ink">-Rp 10\.000</);
    expect(s).toContain("Tindak lanjut:");
    expect(s).toContain("selisih pencairan akibat biaya diurus Finance saat pencairan (#109)");
    const c = await render({ tab: "COCOK" });
    expect(rows(c)).toEqual([{ status: "COCOK", order: "PG-1", stale: false }]);
    expect(c).toMatch(/data-testid="match-cocok-info">Cocok [^<]*settlement 02\/02\/2027[^<]*laporan Rp 1\.004\.440/);
  });

  it("tab Riwayat impor: baris per berkas dengan hitungan (hitung tangan) dan tautan ke rincian; tanpa impor → keterangan kosong", async () => {
    expect(await render({ tab: "RIWAYAT" })).toContain("Belum ada impor");
    expect(await render()).toContain("Belum pernah ada impor laporan settlement.");
    const imp = await scenario();
    const html = await render({ tab: "RIWAYAT" });
    expect(count(html, 'data-testid="batch-row"')).toBe(1);
    expect(html).toContain("laporan-pertama.csv");
    expect(html).toContain(`href="/integration-settlement/imports/${imp.batch.id}"`);
    // 3 baris sah, 1 baru cocok, 1 selisih, 1 tak dikenal, 0 dibalik, 0 ditolak
    const tr = html.match(/data-testid="batch-row".*?<\/tr>/s)![0];
    const cells = [...tr.matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((m) => m[1]!.replace(/<[^>]+>/g, ""));
    expect(cells.slice(3)).toEqual(["3", "1", "1", "1", "0", "0"]);
  });

  it("rincian satu impor: ringkasan, kolom terdeteksi, baris laporan dengan hasilnya, filter hasil; id tidak dikenal → 404", async () => {
    const imp = await scenario();
    const html = await renderBatch(imp.batch.id);
    expect(html).toContain("Impor laporan-pertama.csv");
    expect(count(html, 'data-testid="settlement-row"')).toBe(3);
    expect(html).toMatch(/data-outcome="COCOK"/);
    expect(html).toMatch(/data-outcome="SELISIH"/);
    expect(html).toMatch(/data-outcome="TAK_DIKENAL"/);
    expect(html).toContain("Order ID = “Order ID”");
    expect(html).toContain("Nominal bruto (gross_amount) = “Gross Amount”");
    const only = await renderBatch(imp.batch.id, { outcome: "TAK_DIKENAL" });
    expect(count(only, 'data-testid="settlement-row"')).toBe(1);
    expect(only).toContain("SIM-9999");
    expect(only).not.toContain(">PG-1<");
    expect(await is404(renderBatch("00000000-0000-4000-8000-000000000000"))).toMatch(/404/);
    expect(await is404(renderBatch("bukan-uuid"))).toMatch(/404/);
  });

  it("pembayaran web tanpa baris pencocokan (dicatat sebelum fitur ini): pemberitahuan jumlahnya; hilang setelah impor berikutnya membuatkan barisnya", async () => {
    await w.web("OLD-1", {}, "old-trx-1");
    await prisma.integrationSettlementMatch.deleteMany({ where: { midtransOrderId: "OLD-1" } });
    expect(await render()).toMatch(/data-testid="settlement-missing">1 pembayaran web belum punya baris pencocokan/);
    await importCsv(w.fx.admin, csv(csvLine("SIM-9999", "x", "1000.00")));
    expect(await render()).not.toContain("belum punya baris pencocokan");
    expect(rows(await render()).map((r) => r.order)).toEqual(["OLD-1"]);
  });

  it("izin: Finance Manager (cadangan) boleh; Staf Administrasi Keuangan dan tanpa sesi → 404; tidak memuat rahasia (kunci, SHA berkas penuh)", async () => {
    const imp = await scenario();
    session.user = { ...w.fx.finance };
    expect(await render()).toContain("Pencocokan settlement Midtrans");
    expect(await renderBatch(imp.batch.id)).toContain("Impor laporan-pertama.csv");
    for (const user of [{ ...w.fx.staff }, { ...w.fx.staff2 }, null]) {
      session.user = user;
      expect(await is404(render()), "halaman utama").toMatch(/404/);
      expect(await is404(renderBatch(imp.batch.id)), "rincian impor").toMatch(/404/);
    }
    session.user = { ...w.fx.admin };
    const html = await renderBatch(imp.batch.id);
    expect(html).not.toContain(imp.fileSha256); // hanya awalan SHA yang tampil
    expect(html).not.toContain(w.creds.secret);
  });

  it("paginasi: 30 per halaman; tautan halaman berikutnya mempertahankan tab dan kata kunci", async () => {
    for (let i = 0; i < 32; i++) {
      const mid = `PAG-${String(i).padStart(2, "0")}`;
      await w.web(mid, {}, `${mid.toLowerCase()}-trx`);
    }
    const p1 = await render({ tab: "BELUM_DICOCOKKAN", q: "pag-" });
    expect(count(p1, 'data-testid="match-row"')).toBe(30);
    expect(p1).toMatch(/href="\/integration-settlement\?tab=BELUM_DICOCOKKAN&amp;q=pag-&amp;page=2"/);
    expect(count(await render({ tab: "BELUM_DICOCOKKAN", q: "pag-", page: "2" }), 'data-testid="match-row"')).toBe(2);
  });
});
