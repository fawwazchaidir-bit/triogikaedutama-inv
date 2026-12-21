import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Tanggal "buku akrual ditutup sampai" (fungsi SQL accrual_locked_through dari foto akrual) disimulasikan; null = pakai nilai sebenarnya.
const lock = vi.hoisted(() => ({ through: null as string | null }));
vi.mock("@/server/services/accrual-period-lock", async (orig) => {
  const m = await orig<typeof import("@/server/services/accrual-period-lock")>();
  return { ...m, getAccrualLockedThrough: async (...a: Parameters<typeof m.getAccrualLockedThrough>) => lock.through ?? m.getAccrualLockedThrough(...a) };
});
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { cancelInvoice, createDraft, issueInvoice, listInvoices, listInvoicesForExport } from "@/server/services/invoices";
import { rescheduleInvoice } from "@/server/services/revenue-plans";
import { getNotifications } from "@/server/services/notifications";
import { programBellMonth, programsEnding } from "@/server/services/program-bell";
import { formatRupiah } from "@/lib/finance/money";
import type { AppError } from "@/server/errors";

/**
 * Keputusan #95 (WP-11): lonceng "program berakhir" — baris invoice TERBIT, rencana terkini PROGRAM berakhir di bulan terlama yang belum ditutup
 * buku akrualnya, DPP baris ≥ Rp500.000 (K-7); invoice batal tidak dihitung; Admin & Finance Manager (revenue:reschedule); tautan ke daftar Invoice.
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const bell = async (a: Actor) => (await getNotifications(a)).find((n) => n.id === "program-ending") ?? null;
const inv = async (date: string, price: number, start: string, end: string) => {
  setDay(date);
  const base = demiChefInput(fx, { invoiceDate: date });
  return issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, quantity: 1, unitPrice: price, programStart: start, programEnd: end }] })).id);
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-02");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("#95 lonceng program berakhir", () => {
  it("hanya program terbit ≥ Rp500.000 yang jadwal TERBARU-nya berakhir di bulan terlama yang belum ditutup; tautan menyaring daftar invoice", async () => {
    const a = await inv("2027-01-05", 2_000_000, "2027-01-10", "2027-01-31"); // dihitung (hari terakhir bulan)
    const first = await inv("2027-01-05", 600_000, "2027-01-01", "2027-01-01"); // dihitung (hari pertama bulan)
    await inv("2027-01-05", 2_000_000, "2027-01-10", "2027-02-01"); // berakhir Februari
    await inv("2027-01-05", 499_999, "2027-01-10", "2027-01-15"); // di bawah batas materialitas
    const batal = await inv("2027-01-06", 2_000_000, "2027-01-10", "2027-01-20");
    await cancelInvoice(fx.finance, batal.id, { reason: "Program dibatalkan pelanggan" });
    const geser = await inv("2027-01-06", 2_000_000, "2027-01-10", "2027-01-25");
    const item = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: geser.id } })).id;
    setDay("2027-01-08");
    await rescheduleInvoice(fx.finance, geser.id, { reason: "Program diundur klien", lines: [{ itemId: item, programStart: "2027-01-10", programEnd: "2027-02-05" }] });
    setDay("2027-01-20");

    expect(await programBellMonth("2027-01-20")).toEqual({ from: "2027-01-01", to: "2027-01-31" });
    const p = await programsEnding("2027-01-01", "2027-01-31");
    expect([p.count, p.invoiceIds]).toEqual([2, [a.id, first.id].sort()]);
    const b = await bell(fx.finance);
    expect(b).toMatchObject({ count: 2, tone: "blue", href: "/invoices?programEndFrom=2027-01-01&programEndTo=2027-01-31", detail: formatRupiah(p.dpp, "PLAIN") });
    expect(b!.label).toMatch(/^program berakhir Januari 2027/);
    expect(await bell(fx.admin)).not.toBeNull();
    expect(await bell(fx.staff)).toBeNull(); // tanpa revenue:reschedule

    const list = await listInvoices(fx.finance, { programEndFrom: "2027-01-01", programEndTo: "2027-01-31" });
    expect(list.items.map((i) => i.id).sort()).toEqual([a.id, first.id].sort());
    expect((await listInvoicesForExport(fx.finance, { programEndFrom: "2027-01-01", programEndTo: "2027-01-31" })).map((i) => i.id).sort()).toEqual([a.id, first.id].sort());
    expect((await err(listInvoices(fx.finance, { programEndFrom: "2027-01-31", programEndTo: "2027-01-01" })))?.code).toBe("VALIDATION");
    expect((await listInvoices(fx.finance, {})).total).toBe(6); // tanpa saringan: perilaku lama
  });

  it("buku akrual belum aktif / bulan terlama belum dimulai → tanpa butir; setelah bulan ditutup, lonceng pindah ke bulan berikutnya", async () => {
    await inv("2027-01-05", 2_000_000, "2027-01-10", "2027-01-31");
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: null } });
    setDay("2027-01-20");
    expect(await programBellMonth("2027-01-20")).toBeNull();
    expect(await bell(fx.finance)).toBeNull();
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
    expect(await programBellMonth("2026-12-31")).toBeNull(); // bulan S belum dimulai
    lock.through = "2027-01-31";
    try {
      expect(await programBellMonth("2027-02-10")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
      expect(await programBellMonth("2027-01-31")).toBeNull(); // Februari belum dimulai
      setDay("2027-02-10");
      expect(await bell(fx.finance)).toBeNull(); // program yang berakhir Januari tidak lagi dihitung
    } finally { lock.through = null; }
  });
});
