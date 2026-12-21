import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice, listInvoices } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { createCreditNote, issueCreditNote, submitCreditNote } from "@/server/services/credit-notes";
import { getNotifications } from "@/server/services/notifications";
import { getDashboard } from "@/server/services/dashboard";
import { runReport } from "@/server/services/reports";
import { exportInvoiceList } from "@/server/services/export-invoices";

/**
 * B-13 (P1, WP-05): "sisa setelah nota kredit" DITAMBAHKAN (angka lama tetap) di lonceng jatuh tempo, dashboard, daftar invoice, laporan & ekspor
 * Daftar Invoice — sama dengan detail invoice dan laporan Daftar Piutang. Tanpa nota kredit: tampilan & angka lama tidak berubah.
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const invoice = async (date: string, price: number) => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
  invoiceDate: date, paymentTermDays: 7,
  lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: price, discount: 0, taxConfigId: null, programStart: date, programEnd: date }],
}))).id);
const credit = async (invoiceId: string, amount: number, date: string) => {
  const d = await createCreditNote(fx.staff, { invoiceId, creditNoteDate: date, amount, reason: "Peserta berkurang dua orang", requestKey: randomUUID() });
  await submitCreditNote(fx.staff, d.id);
  return issueCreditNote(fx.finance, d.id);
};
const overdueBell = async () => (await getNotifications(fx.finance)).find((n) => n.id === "invoice-overdue");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2027-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("B-13 sisa setelah nota kredit", () => {
  it("tanpa nota kredit: angka lama & teks lonceng tidak berubah; nilai baru = nilai lama", async () => {
    await invoice("2027-01-02", 10_000_000);
    setDay("2027-01-20");
    expect((await overdueBell())?.detail).toBe("Rp 10.000.000");
    const dash = await getDashboard(fx.finance, { from: "2027-01-01", to: "2027-01-20" });
    expect([dash.outstandingAmount, dash.outstandingAfterCreditNote, dash.overdueAmount, dash.overdueAmountAfterCreditNote]).toEqual([10_000_000, 10_000_000, 10_000_000, 10_000_000]);
  });

  it("invoice jatuh tempo bernota kredit sebagian: lonceng, dashboard, daftar, laporan, dan ekspor menambahkan sisa setelah nota kredit yang sama", async () => {
    const a = await invoice("2027-01-02", 8_000_000);
    await recordPayment(fx.finance, { invoiceId: a.id, cashAccountId: fx.bankAcctId, method: "Transfer", amount: 3_000_000, paymentDate: "2027-01-04", reference: "TRF-1", confirmOpeningDate: true, requestKey: randomUUID() });
    const b = await invoice("2027-01-03", 2_000_000); // selesai oleh nota kredit → keluar dari jatuh tempo
    setDay("2027-01-06");
    await credit(a.id, 1_200_000, "2027-01-06");
    await credit(b.id, 2_000_000, "2027-01-06");
    setDay("2027-01-20");

    const bell = await overdueBell();
    expect(bell).toMatchObject({ count: 1, detail: "Rp 5.000.000 · setelah nota kredit Rp 3.800.000" });

    const dash = await getDashboard(fx.finance, { from: "2027-01-01", to: "2027-01-20" });
    expect([dash.overdueAmount, dash.overdueAmountAfterCreditNote]).toEqual([5_000_000, 3_800_000]);
    expect([dash.outstandingAmount, dash.outstandingAfterCreditNote]).toEqual([7_000_000, 3_800_000]);
    const rec = await runReport(fx.finance, "receivables", {});
    expect(rec.totals).toMatchObject({ balance: dash.outstandingAmount, afterCredit: dash.outstandingAfterCreditNote });

    const list = await listInvoices(fx.finance, {});
    const rowA = list.items.find((i) => i.id === a.id)!;
    expect([rowA.balanceAmount, rowA.creditNoteAmount, rowA.balanceAfterCreditNote]).toEqual([5_000_000, 1_200_000, 3_800_000]);

    const report = await runReport(fx.finance, "invoices", { from: "2027-01-01", to: "2027-01-31" });
    expect(report.columns.map((c) => c.label)).toEqual(expect.arrayContaining(["Sisa Tagihan", "Nota Kredit", "Sisa setelah Nota Kredit"]));
    // R6-A3 (review): laporan "Daftar Invoice" (modul Laporan) juga menaruh kolom nota kredit di AKHIR; urutan lama = sebelum PR #5.
    expect(report.columns.map((c) => c.label)).toEqual(["Nomor", "Tanggal", "Pelanggan", "Total Invoice", "Dibayar", "Sisa Tagihan", "Jatuh Tempo", "Status Invoice", "Status Pembayaran", "Pembuat", "Nota Kredit", "Sisa setelah Nota Kredit"]);
    expect(report.totals).toMatchObject({ balance: 7_000_000, credited: 3_200_000, afterCredit: 3_800_000 });

    const csv = (await exportInvoiceList(fx.finance, {}, "csv")).body.toString("utf8");
    const header = csv.split(/\r?\n/).find((l) => l.includes("Sisa Tagihan"))!;
    // R6-A3 (A-03): urutan kolom lama identik dengan sebelum PR #5; dua kolom nota kredit ditambahkan di akhir.
    const LEGACY = ["Nomor", "Tanggal", "Pelanggan", "Total Invoice", "Total Dibayar", "Sisa Tagihan", "Jatuh Tempo", "Status Invoice", "Status Pembayaran", "Pembuat"];
    expect(header.split(",")).toEqual([...LEGACY, "Nota Kredit", "Sisa setelah Nota Kredit"]);
    expect(csv).toMatch(/,1200000,3800000\r?\n/);
  });
});
