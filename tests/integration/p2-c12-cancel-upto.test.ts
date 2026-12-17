import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { loadAccrualGl, runAccrualStatement } from "@/server/services/accrual-ledger";
import { accrualInvoiceSelect, toAccrualInvoice } from "@/server/services/revenue-plans";

/**
 * P2 C-12: pembatalan invoice SETELAH tanggal laporan tidak terlihat di buku akrual "per tanggal" (sama dengan nota kredit/tagihan/jurnal yang
 * disaring ≤ upTo) — laporan per tanggal d dapat direproduksi persis setelah invoice dibatalkan kemudian.
 */
const S = "2027-01-01";
let fx: Fixtures;
const setDay = (day: string) => vi.setSystemTime(new Date(`${day}T05:00:00.000Z`));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-10");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("C-12 pembatalan setelah upTo", () => {
  it("laporan pendapatan diterima di muka & neraca saldo per 31 Jan identik sebelum/sesudah invoice dibatalkan 10 Feb; per 28 Feb pembatalan terlihat", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: "2027-01-10", paymentTermDays: 30,
      lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: 3_000_000, discount: 0, taxConfigId: null, programStart: "2027-02-01", programEnd: "2027-03-31" }],
    }))).id);
    const q = { from: "2027-01-01", to: "2027-01-31", compare: "none" as const };
    const before = [await runAccrualStatement(fx.finance, "deferred-revenue", q), await runAccrualStatement(fx.finance, "trial-balance", q)];
    setDay("2027-02-10");
    await cancelInvoice(fx.finance, inv.id, { reason: "Program dibatalkan pelanggan (uji C-12)" });
    const after = [await runAccrualStatement(fx.finance, "deferred-revenue", q), await runAccrualStatement(fx.finance, "trial-balance", q)];
    const strip = (t: { rows: unknown; totals: unknown }) => ({ rows: t.rows, totals: t.totals });
    expect(after.map(strip)).toEqual(before.map(strip));
    expect(JSON.stringify(before[0]!.rows)).toContain("2027-02"); // pengakuan berikutnya masih terjadwal per 31 Jan

    const gl = await loadAccrualGl("2027-02-28");
    expect(gl.input.invoices.find((i) => i.id === inv.id)!.cancelDate).toBe("2027-02-10");
    expect(gl.result.lines.some((l) => l.source === "INVOICE_CANCEL" && l.sourceId.startsWith(inv.id))).toBe(true);
    const jan = await loadAccrualGl("2027-01-31");
    expect(jan.input.invoices.find((i) => i.id === inv.id)!.cancelDate).toBeNull();
    expect(jan.invoices.get(inv.id)!.cancelDate).toBe("2027-02-10"); // info tampilan tetap tanggal batal nyata
  });

  it("toAccrualInvoice: batal < upTo / = upTo terlihat, > upTo tersembunyi, tanpa upTo terlihat, belum batal null", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: "2027-01-10", lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: 1_000_000, discount: 0, taxConfigId: null, programStart: "2027-01-10", programEnd: "2027-01-10" }],
    }))).id);
    const load = async () => prisma.invoice.findUniqueOrThrow({ where: { id: inv.id }, select: accrualInvoiceSelect });
    expect(toAccrualInvoice(await load(), "Asia/Jakarta", "2027-01-31").cancelDate).toBeNull();
    setDay("2027-01-20");
    await cancelInvoice(fx.finance, inv.id, { reason: "Salah pelanggan (uji C-12)" });
    const row = await load();
    expect(["2027-01-19", "2027-01-20", "2027-01-31", undefined].map((u) => toAccrualInvoice(row, "Asia/Jakarta", u).cancelDate)).toEqual([null, "2027-01-20", "2027-01-20", "2027-01-20"]);
  });
});
