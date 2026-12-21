import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Galat pemuat buku akrual disimulasikan (AppError / galat tak terduga); null = pemuat asli.
const boom = vi.hoisted(() => ({ err: null as Error | null }));
vi.mock("@/server/services/accrual-ledger", async (orig) => {
  const m = await orig<typeof import("@/server/services/accrual-ledger")>();
  return { ...m, loadAccrualGl: async (...a: Parameters<typeof m.loadAccrualGl>) => { if (boom.err) throw boom.err; return m.loadAccrualGl(...a); } };
});
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { getDashboard } from "@/server/services/dashboard";
import { getDashboardAccrual } from "@/server/services/dashboard-accrual";
import { runAccrualStatement } from "@/server/services/accrual-ledger";
import { AppError } from "@/server/errors";

/**
 * Keputusan #94 (WP-11): dashboard akrual — angka = Laporan Keuangan basis akrual (Laba Rugi "Pendapatan usaha" & saldo pendapatan diterima di
 * muka) untuk rentang yang sama; gerbang tanpa memuat buku; galat tidak merusak dashboard lama; izin.
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const amt = (t: { rows: Record<string, unknown>[] }, re: RegExp) => Number(t.rows.find((r) => re.test(String(r.item ?? "").trim()))?.amount ?? NaN);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
  const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
  const a = await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, quantity: 3, programStart: "2027-01-20", programEnd: "2027-03-20" }] })).id);
  await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: a.id, paymentDate: "2027-01-05", amount: 1_000_000, method: "Transfer", reference: "TRF-1" });
  setDay("2027-02-15");
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("#94 dashboard akrual", () => {
  it("angka = Laba Rugi & saldo pendapatan diterima di muka basis akrual; tren per bulan grafik dashboard; Σ tren = diakui", async () => {
    const q = { from: "2027-01-01", to: "2027-02-15" };
    const dash = await getDashboard(fx.finance, q);
    const d = await getDashboardAccrual(fx.finance, q, dash.trend.map((t) => t.month));
    expect(d.status).toBe("ok");
    if (d.status !== "ok") return;
    const pl = await runAccrualStatement(fx.finance, "income-statement", { ...q, compare: "none" });
    const def = await runAccrualStatement(fx.finance, "deferred-revenue", { from: q.from, to: q.to, compare: "none" });
    expect(d.recognized).toBe(amt(pl, /^Jumlah pendapatan usaha$/i));
    expect(d.recognized).toBeGreaterThan(0);
    expect(d.deferred).toBe(Number(def.totals!.remaining));
    expect(d.deferred).toBeGreaterThan(0);
    expect(d.trend.map((t) => t.month)).toEqual(dash.trend.map((t) => t.month));
    expect(d.trend.reduce((s, t) => s + (t.recognized ?? 0), 0)).toBe(d.recognized);
    expect(d.alert).toBeNull();
  });

  it("gerbang tanpa memuat buku: tidak aktif / sebelum S / masa depan / filter aktif; masa depan dibatasi hari ini", async () => {
    expect((await getDashboardAccrual(fx.finance, { from: "2026-01-01", to: "2026-12-31" }, [])).status).toBe("before-start");
    expect((await getDashboardAccrual(fx.finance, { from: "2027-03-01", to: "2027-03-31" }, [])).status).toBe("future");
    expect((await getDashboardAccrual(fx.finance, { customerId: fx.customerId }, [])).status).toBe("filtered");
    expect((await getDashboardAccrual(fx.finance, { q: "INV" }, [])).status).toBe("filtered");
    expect((await getDashboardAccrual(fx.finance, { q: " " }, [])).status).toBe("filtered"); // sama dengan getDashboard (q tidak dipangkas)
    const fut = await getDashboardAccrual(fx.finance, { from: "2027-01-01", to: "2027-12-31" }, []);
    expect(fut.status === "ok" && fut.to).toBe("2027-02-15");
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: null } });
    expect((await getDashboardAccrual(fx.finance, {}, [])).status).toBe("inactive");
  });

  it("izin: Staf ditolak; buku akrual gagal disusun → status error (pesan AppError / pesan umum), dashboard lama tetap utuh", async () => {
    // R6-B6: izin di dalam try — tanpa izin = status "error" pada section ini (tidak melempar, dashboard lain tetap tampil); tanpa data
    expect(await getDashboardAccrual(fx.staff, {}, [])).toEqual({ status: "error", message: expect.any(String) });
    // isian tidak sah juga menjadi status "error", bukan pengecualian
    expect((await getDashboardAccrual(fx.finance, { from: "bukan-tanggal" }, [])).status).toBe("error");
    try {
      boom.err = new AppError("CONFLICT", "Bagan akun belum siap untuk buku akrual (uji).");
      expect(await getDashboardAccrual(fx.finance, {}, [])).toEqual({ status: "error", message: "Bagan akun belum siap untuk buku akrual (uji)." });
      boom.err = new Error("koneksi putus (uji)");
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await getDashboardAccrual(fx.finance, {}, [])).toEqual({ status: "error", message: "Buku akrual tidak dapat dimuat; hubungi Administrator." });
      spy.mockRestore();
      expect((await getDashboard(fx.finance, {})).invoicedAmount).toBeGreaterThan(0);
    } finally { boom.err = null; }
  });
});
