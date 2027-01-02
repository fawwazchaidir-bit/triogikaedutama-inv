import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * R7-E8 (keputusan #121): halaman Pencocokan settlement menampilkan CATATAN TINJAUAN — badge "Ditinjau oleh X pada tanggal (alasan)", tombol Tinjau pada baris SELISIH / belum dicocokkan,
 * riwayat (append-only, terbaru di atas), saringan Tinjauan, dan kartu ringkasan "N belum ditinjau (angka lonceng)". Tab status tetap menampilkan SEMUANYA. Dialog (komponen klien)
 * dicakup E2E; di sini hanya markup server terhadap DB uji sungguhan.
 */
const session = vi.hoisted(() => ({ user: null as null | { role: "ADMIN" | "FINANCE" | "STAFF" } }));
vi.mock("@/server/auth/current", async () => {
  const nav = await import("next/navigation");
  const { can } = await import("@/lib/permissions");
  return {
    requirePagePermission: async (permission: Parameters<typeof can>[1]) => {
      if (!session.user || !can(session.user.role, permission)) nav.notFound();
      return session.user;
    },
  };
});
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));

import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { csv, csvLine, importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";
import { ToastProvider } from "@/components/ui/toast";
import SettlementPage from "@/app/(app)/integration-settlement/page";

let w: SettlementWorld;
async function render(sp: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(createElement(ToastProvider, null, await SettlementPage({ searchParams: Promise.resolve(sp) })));
}
const rowOf = (html: string, mid: string): string => {
  const i = html.indexOf(`data-order="${mid}"`);
  expect(i, `baris ${mid} tidak ada`).toBeGreaterThan(-1);
  const end = html.indexOf("</tr>", i);
  return html.slice(i, end);
};
const orders = (html: string) => [...html.matchAll(/data-testid="match-row" data-status="\w+" data-order="([^"]+)"/g)].map((m) => m[1]!);
const trx = (m: string) => `${m.toLowerCase()}-trx`;
const wrong = (m: string) => csvLine(m, trx(m), "1000000.00");

/** PR-S1 SELISIH (belum ditinjau) · PR-S2 SELISIH (ditinjau Finance) · PR-U1 BELUM 5 hari (ditinjau Admin) · PR-U2 BELUM 6 hari (belum) · PR-C COCOK. */
async function scenario() {
  for (const [m, d, h] of [["PR-S1", 9, 9], ["PR-S2", 9, 10], ["PR-U1", 5, 9], ["PR-U2", 6, 9], ["PR-C", 9, 11]] as const) { await w.web(m); await setPaidAt(m, `${D(d)}T${String(h).padStart(2, "0")}:00:00+07:00`); }
  await importCsv(w.fx.admin, csv(wrong("PR-S1"), wrong("PR-S2"), csvLine("PR-C", trx("PR-C"), "1004440.00")));
  const id = async (m: string) => (await (await import("@/server/db")).prisma.integrationSettlementMatch.findFirstOrThrow({ where: { midtransOrderId: m } })).paymentId;
  await reviewSettlementMatch(w.fx.finance, await id("PR-S2"), { reason: "Selisih biaya layanan sudah dibereskan Finance", reasonAtReview: "NOMINAL_BERBEDA" });
  await reviewSettlementMatch(w.fx.admin, await id("PR-U1"), { reason: "Dicek di dashboard Midtrans: belum cair", reasonAtReview: "BELUM_DICOCOKKAN" });
  return { s2: await id("PR-S2"), u1: await id("PR-U1") };
}

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
  session.user = { ...w.fx.admin };
});

describe("halaman /integration-settlement dengan catatan tinjauan", () => {
  it("tab Selisih menampilkan SEMUA selisih: yang ditinjau diberi badge 'Ditinjau' + pelaku + alasan; yang belum diberi 'Belum ditinjau' dan tombol Tinjau; kartu memuat angka lonceng", async () => {
    await scenario();
    const html = await render({ tab: "SELISIH" });
    expect(orders(html)).toEqual(["PR-S1", "PR-S2"]); // semuanya tampil
    const s1 = rowOf(html, "PR-S1"), s2 = rowOf(html, "PR-S2");
    expect(s1).toContain('data-reviewed="0"');
    expect(s1).toContain("Belum ditinjau");
    expect(s1).toContain('data-testid="review-open"');
    expect(s1).toMatch(/>Tinjau</);
    expect(s1).not.toContain("match-review-badge");
    expect(s2).toContain('data-reviewed="1"');
    expect(s2).toContain('data-testid="match-review-badge"');
    expect(s2).toContain("Ditinjau");
    expect(s2).toContain(`oleh ${w.fx.finance.name}`);
    expect(s2).toContain("Selisih biaya layanan sudah dibereskan Finance");
    expect(s2).toMatch(/Tambah catatan/); // tombol pada baris yang sudah ditinjau
    expect(s2).toContain("Riwayat tinjauan (1)");
    expect(s2).toContain("(berlaku)");
    // status selisih sendiri tetap tampil di kedua baris (tinjauan tidak menyembunyikan apa pun)
    expect(s2).toContain("Nominal berbeda");
    expect(s2).toContain('data-testid="match-selisih-detail"');
    expect(html).toMatch(/data-testid="sum-selisih">2</);
    expect(html).toMatch(/data-testid="sum-selisih-unreviewed">1 belum ditinjau \(angka lonceng\)</);
    expect(html).toMatch(/data-testid="sum-stale-unreviewed">1 belum ditinjau \(angka lonceng\)</); // PR-U2 saja (PR-U1 ditinjau)
    expect(html).toMatch(/data-testid="sum-stale">2</); // kartu "lebih dari 2 hari" tetap menghitung semuanya
  });

  it("tab Belum dicocokkan: semua baris tampil (ditinjau atau tidak); saringan Tinjauan belum/sudah; baris COCOK tidak punya blok tinjauan", async () => {
    await scenario();
    const all = await render({ tab: "BELUM_DICOCOKKAN" });
    expect(orders(all)).toEqual(["PR-U2", "PR-U1"]); // terlama dibayar dulu
    expect(rowOf(all, "PR-U1")).toContain('data-reviewed="1"');
    expect(rowOf(all, "PR-U1")).toContain("Dicek di dashboard Midtrans: belum cair");
    expect(rowOf(all, "PR-U1")).toContain("Terlambat"); // ditinjau tidak berarti tidak terlambat
    expect(rowOf(all, "PR-U2")).toContain('data-reviewed="0"');
    expect(all).toContain('data-testid="filter-review"');
    expect(orders(await render({ tab: "BELUM_DICOCOKKAN", review: "belum" }))).toEqual(["PR-U2"]);
    expect(orders(await render({ tab: "BELUM_DICOCOKKAN", review: "sudah" }))).toEqual(["PR-U1"]);
    expect(orders(await render({ tab: "BELUM_DICOCOKKAN", review: "ngawur" }))).toEqual(["PR-U2", "PR-U1"]); // nilai asing = tanpa saringan
    const cocok = await render({ tab: "COCOK" });
    expect(orders(cocok)).toEqual(["PR-C"]);
    expect(cocok).not.toContain('data-testid="match-review"');
    expect(cocok).not.toContain("review-open");
    expect(cocok).not.toContain('data-testid="filter-review"'); // saringan hanya pada tab yang dapat ditinjau
  });

  it("keadaan berubah → 'Belum ditinjau' lagi, dengan keterangan bahwa catatan sebelumnya tidak berlaku; riwayat memuat catatan lama (terbaru di atas) dan tombol Tinjau muncul lagi", async () => {
    const { s2 } = await scenario();
    await importCsv(w.fx.admin, csv(csvLine("PR-S2", trx("PR-S2"), "1004440.00", "refund")), "refund.csv");
    const html = await render({ tab: "SELISIH" });
    const s2row = rowOf(html, "PR-S2");
    expect(s2row).toContain('data-reviewed="0"');
    expect(s2row).toContain("catatan sebelumnya tidak berlaku lagi");
    expect(s2row).toContain("Refund / chargeback");
    expect(s2row).toContain("Riwayat tinjauan (1)");
    expect(s2row).toContain("tidak berlaku lagi: keadaan berubah");
    expect(s2row).toMatch(/>Tinjau</);
    await reviewSettlementMatch(w.fx.admin, s2, { reason: "Refund sudah dicatat manual", reasonAtReview: "REFUND_CHARGEBACK" });
    const again = rowOf(await render({ tab: "SELISIH" }), "PR-S2");
    expect(again).toContain("Riwayat tinjauan (2)");
    expect(again.indexOf("Refund sudah dicatat manual")).toBeLessThan(again.indexOf("Selisih biaya layanan sudah dibereskan Finance")); // terbaru di atas
    expect(again).toContain("diganti catatan lebih baru");
    expect(again).toContain('data-reviewed="1"');
  });

  it("Staf tetap 404 (halaman tinjauan tidak terbuka untuk peran tanpa izin integration:settlement)", async () => {
    await scenario();
    session.user = { ...w.fx.staff };
    const is404 = async (p: Promise<unknown>) => ((await p.then(() => null, (x: unknown) => x as { digest?: string }))?.digest ?? "");
    expect(await is404(render({ tab: "SELISIH" }))).toContain("404");
  });
});
