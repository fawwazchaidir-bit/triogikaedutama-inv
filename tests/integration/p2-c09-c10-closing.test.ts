import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening } from "@/server/services/accrual-opening";
import { approveVendorBill, createVendor, createVendorBill, getVendorBill } from "@/server/services/vendor-bills";
import { runAccrualStatement } from "@/server/services/accrual-ledger";
import { ACCRUAL_MATERIALITY } from "@/lib/accounting/limits";
import { formatRupiah } from "@/lib/finance/money";
import { isPastDue } from "@/lib/finance/due-date";

/**
 * P2 C-09 (materialitas K-7 untuk butir "tagihan pemasok lewat jatuh tempo") dan C-10 (satu aturan jatuh tempo: `dueDate < acuan`, acuan daftar
 * periksa = akhir bulan yang ditutup; sama dengan lonceng, invoice, dan laporan umur utang).
 */
const S = "2026-10-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
const R = (n: number) => formatRupiah(n, "PLAIN");

async function lockedOpening() {
  setDay("2026-09-20");
  await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2026-09-05", paymentTermDays: 30,
    lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: null, programStart: "2026-09-05", programEnd: "2026-09-05" }],
  }))).id);
  setDay("2026-10-02");
  const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 9 });
  await closePeriod(fx.finance, { year: 2026, month: 9, acknowledge: list.checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id), note: "Tutup September (uji C-09/C-10)" });
  const w = await getAccrualOpeningWizard(fx.finance);
  await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual uji C-09/C-10", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });
}

async function bill(amount: number, dueDate: string) {
  const vendorId = (await createVendor(fx.finance, { name: `Pemasok ${randomUUID().slice(0, 6)}` })).id;
  const b = await createVendorBill(fx.finance, {
    requestKey: randomUUID(), vendorId, billNumber: `TP-${randomUUID().slice(0, 8)}`, billDate: "2026-10-05", dueDate, description: "Honor asesor Oktober",
    vatAmount: 0, lines: [{ accountId: c("5-1100"), amount }], ...(amount > 1_000_000 ? { proofFileId: await proof(fx.finance) } : {}),
  }, { requireKey: true });
  return (await getVendorBill(fx.finance, b.id)).status === "APPROVED" ? b : approveVendorBill(fx.admin, b.id);
}
const billsDue = async () => (await getPeriodChecklist(fx.finance, { year: 2026, month: 10 })).checks.find((x) => x.id === "accrual-bills-due")!;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-09-01");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
  await lockedOpening();
  setDay("2026-10-05");
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("C-10: satu aturan jatuh tempo", () => {
  it("isPastDue: jatuh tempo PADA tanggal acuan belum lewat; sehari sebelumnya lewat", () => {
    expect(isPastDue("2027-01-31", "2027-01-31")).toBe(false);
    expect(isPastDue("2027-01-30", "2027-01-31")).toBe(true);
    expect(isPastDue("2027-02-01", "2027-01-31")).toBe(false);
  });

  it("tagihan ≥ batas jatuh tempo tepat di akhir bulan tidak ditandai; laporan umur utang per akhir bulan = belum jatuh tempo", async () => {
    await bill(600_000, "2026-10-31");
    setDay("2026-11-02");
    const x = await billsDue();
    expect([x.severity, x.ok, x.detail]).toEqual(["SOFT", true, "Bersih"]);
    const aging = await runAccrualStatement(fx.finance, "payables", { from: "2026-10-01", to: "2026-10-31", compare: "none" });
    expect(aging.rows.filter((r) => r.number != null && r.number !== "").map((r) => r.aging)).toEqual(["Belum jatuh tempo"]);
  });

  it("jatuh tempo sehari sebelum akhir bulan → ditandai 'sebelum <akhir bulan>'", async () => {
    await bill(600_000, "2026-10-30");
    setDay("2026-11-02");
    const x = await billsDue();
    expect(x.ok).toBe(false);
    expect(x.detail).toBe(`1 tagihan jatuh tempo sebelum 31 Oktober 2026 masih bersisa ${R(600_000)}`);
  });
});

describe("C-09: materialitas K-7 pada butir tagihan lewat jatuh tempo", () => {
  it("di bawah batas tidak ditandai (disebut di rincian); tepat di batas ditandai; label memakai ACCRUAL_MATERIALITY", async () => {
    await bill(ACCRUAL_MATERIALITY - 1, "2026-10-20");
    setDay("2026-11-02");
    let x = await billsDue();
    expect([x.ok, x.detail]).toEqual([true, `Bersih (1 tagihan di bawah ${R(ACCRUAL_MATERIALITY)} tidak ditandai)`]);
    expect(x.label).toBe(`Tidak ada tagihan pemasok ≥ ${R(ACCRUAL_MATERIALITY)} lewat jatuh tempo yang belum dibayar`);

    setDay("2026-10-06");
    await bill(ACCRUAL_MATERIALITY, "2026-10-20");
    setDay("2026-11-02");
    x = await billsDue();
    expect(x.ok).toBe(false);
    expect(x.detail).toBe(`1 tagihan jatuh tempo sebelum 31 Oktober 2026 masih bersisa ${R(ACCRUAL_MATERIALITY)} (1 tagihan di bawah ${R(ACCRUAL_MATERIALITY)} tidak ditandai)`);
  });

  it("label & rincian butir program/pernyataan tidak lagi memakai literal Rp500.000", async () => {
    setDay("2026-11-02");
    const checks = (await getPeriodChecklist(fx.finance, { year: 2026, month: 10 })).checks.filter((x) => ["accrual-programs", "accrual-uninvoiced"].includes(x.id));
    expect(checks).toHaveLength(2);
    for (const k of checks) {
      expect(`${k.label} ${k.detail}`).not.toContain("Rp500.000");
      expect(`${k.label} ${k.detail}`).toContain(R(ACCRUAL_MATERIALITY));
    }
  });
});
