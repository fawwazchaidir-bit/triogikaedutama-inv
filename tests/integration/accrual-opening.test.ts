import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { AppError } from "@/server/errors";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { createJournal } from "@/server/services/journals";
import { approveVendorBill, cancelVendorBill, createVendor, createVendorBill } from "@/server/services/vendor-bills";
import { createAccrualJournal, reverseAccrualJournal } from "@/server/services/accrual-journals";
import { createEntryWithPrepaid, setPrepaidSchedule } from "@/server/services/prepaid";
import { closePeriod, getPeriodChecklist, reopenPeriod } from "@/server/services/periods";
import {
  commitOpeningImport, getAccrualOpeningWizard, lockAccrualOpening, previewOpeningImport, reopenAccrualOpening, saveInventory, verifyAccrualOpening,
} from "@/server/services/accrual-opening";
import { loadGl } from "@/server/services/finance-ledger";
import { deriveLines, trialBalance } from "@/lib/accounting/ledger";

/**
 * SALDO AWAL AKRUAL (WP-09) — wizard, inventarisasi, impor, kunci/buka, pembekuan. Agar periode kas S−1 benar-benar dapat DITUTUP lewat
 * service (trigger penutupan memakai jam database), S sintetis = 1 Des 2026 dengan November 2026 sebagai bulan S−1; jam aplikasi 8 Des 2026.
 * Skenario hitung tangan (mirip kasus produksi 01151: invoice dibayar sebagian, program melewati S, tagihan & beban terutang pembuka, prabayar):
 *   A 10 Nov: 7 × 2.000.000 = 14.000.000 tanpa periode, dibayar 4.000.000 (20 Nov)            → piutang 10.000.000
 *   B 15 Nov: 1 × 3.000.000, program 16 Nov–15 Des (30 hari), belum dibayar                    → piutang 3.000.000; ditangguhkan 15/30 = 1.500.000
 *   jurnal manual kas 5 Nov Dr 1-1300 500.000 / Cr 4-2200                                      → saldo kas 1-1300 500.000 diganti sub-buku (penyesuaian 12.500.000)
 *   tagihan pemasok pembuka 20 Nov 2.500.000 (5-1100)                                          → utang usaha 2.500.000
 *   jurnal akrual pembuka Dr 6-1300 700.000 / Cr 2-1400                                        → beban masih harus dibayar 700.000
 *   sewa dibayar 1 Nov 12.000.000, manfaat 1 Nov 2026–28 Feb 2027 (120 hari = 100.000/hari)     → amortisasi Nov 3.000.000, sisa 9.000.000
 * Pengaruh 3-2100: piutang +12.500.000, ditangguhkan −1.500.000, utang usaha −2.500.000, prabayar +9.000.000, beban terutang −700.000.
 */
const S = "2026-12-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const txErr = async (stmts: string[]) => ((await prisma.$transaction(async (tx) => { for (const s of stmts) await tx.$executeRawUnsafe(s); }).then(() => null, (e: Error) => e)) as Error | null)?.message ?? "";
const withoutTriggers = async <T>(tables: string[], fn: () => Promise<T>): Promise<T> => {
  for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  try { return await fn(); } finally { for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} ENABLE TRIGGER USER`); }
};
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;

const ids: Record<string, string> = {};
async function scenario() {
  const a = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-11-10", paymentTermDays: 30 }))).id);
  await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: a.id, paymentDate: "2026-11-20", amount: 4_000_000, method: "Transfer", requestKey: randomUUID() });
  const b = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2026-11-15", paymentTermDays: 30,
    lines: [{ productId: fx.productId, description: "Diklat B", quantity: 1, unit: "Pax", unitPrice: 3_000_000, discount: 0, taxConfigId: null, programStart: "2026-11-16", programEnd: "2026-12-15" }],
  }))).id);
  ids.a = a.id; ids.b = b.id;
  ids.journal = (await createJournal(fx.finance, { journalDate: "2026-11-05", description: "Piutang lain-lain lama", lines: [{ accountId: c("1-1300"), debit: 500_000, credit: 0 }, { accountId: c("4-2200"), debit: 0, credit: 500_000 }] })).id;
  const v = await createVendor(fx.finance, { name: "CV Sumber Rejeki" });
  ids.vendor = v.id;
  ids.bill = (await createVendorBill(fx.finance, { vendorId: v.id, billNumber: "SR-11/26", billDate: "2026-11-20", description: "Honor asesor November", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 2_500_000 }], proofFileId: await proof(fx.finance) })).id;
  ids.accrued = (await createAccrualJournal(fx.finance, { requestKey: randomUUID(), kind: "OPENING", description: "Listrik November", lines: [{ accountId: c("6-1300"), debit: 700_000, credit: 0 }, { accountId: c("2-1400"), debit: 0, credit: 700_000 }] }, { requireKey: true })).id;
  ids.rent = (await createEntryWithPrepaid(fx.finance, {
    requestKey: randomUUID(), entryDate: "2026-11-01", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 12_000_000, description: "Sewa kantor 4 bulan",
    payee: "PT Gedung", reference: "SW-1", proofFileId: await proof(fx.finance), prepaid: { coverageStart: "2026-11-01", coverageEnd: "2027-02-28" },
  })).id;
}
async function closeNovember() {
  const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 11 });
  const hard = list.checks.filter((x) => x.severity === "HARD" && !x.ok);
  expect(hard, JSON.stringify(hard)).toEqual([]);
  await closePeriod(fx.finance, { year: 2026, month: 11, acknowledge: list.checks.filter((x) => !x.ok).map((x) => x.id), note: "Tutup November (uji saldo awal)" });
}
const lockBody = async (o: Record<string, unknown> = {}) => {
  const w = await getAccrualOpeningWizard(fx.finance);
  return { reason: "Saldo awal sesuai daftar G0 bertanda tangan", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, ...o };
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-12-08");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-11-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("wizard saldo awal akrual — hitung tangan", () => {
  it("bagian 1–8 sesuai hitungan tangan; buku kas tidak berubah; syarat kunci belum terpenuhi sebelum November ditutup", async () => {
    await scenario();
    const { input, coa } = await loadGl("2026-12-31");
    const cashBefore = trialBalance(deriveLines(input), coa, "2026-12-31").rows;
    const w = await getAccrualOpeningWizard(fx.finance);
    expect(w.unavailable).toBeNull();
    expect(w.eve).toBe("2026-11-30");
    expect(w.receivable).toMatchObject({ total: 13_000_000, cashBookBalance: 500_000, adjustment: 12_500_000, vatUnpaid: 0 });
    expect(w.receivable!.rows.map((r) => r.receivable).sort()).toEqual([10_000_000, 3_000_000].sort());
    expect(w.subledgerJournals).toHaveLength(1);
    expect(w.subledgerJournals[0]).toMatchObject({ receivableNet: 500_000, payableNet: 0 });
    expect(w.inventory!.deferredTotal).toBe(1_500_000);
    expect(w.inventory!.lines.find((l) => l.invoiceId === ids.b)).toMatchObject({ deferredAtStart: 1_500_000, group: "PRE", editable: true, plan: { seq: 1, programStart: "2026-11-16", programEnd: "2026-12-15" } });
    expect(w.inventory!.lines.find((l) => l.invoiceId === ids.a)).toMatchObject({ plan: null, deferredAtStart: 0 });
    expect(w.inventory!.withoutPlan).toBe(1);
    expect(w.payables).toMatchObject({ total: 2_500_000, vat: 0, cashBookBalance: 0, pending: 0 });
    expect(w.accrued!.total).toBe(700_000);
    expect(w.prepaid).toMatchObject({ total: 9_000_000, pending: 0 });
    // hari bayar (1 Nov, 100.000) langsung dibebankan saat entri; 2–30 Nov diamortisasi (2.900.000); sisa per S 9.000.000
    expect(w.prepaid!.rows[0]).toMatchObject({ amount: 12_000_000, amortizedBefore: 2_900_000, remaining: 9_000_000 });
    expect(Object.fromEntries(w.summary!.equityParts.map((p) => [p.part, p.amount]))).toEqual({
      receivable: 12_500_000, deferred: -1_500_000, advance: 0, payable: -2_500_000, prepaid: 9_000_000, accrued: -700_000,
    });
    // ringkasan: 3-2100 selisih = Σ penyesuaian; 1-1300 kas 500.000 → akrual 13.000.000; neraca saldo awal seimbang
    const row = (code: string) => w.summary!.rows.find((r) => r.code === code)!;
    expect(row("1-1300")).toMatchObject({ cash: 500_000, accrual: 13_000_000, difference: 12_500_000 });
    expect(row("2-1300")).toMatchObject({ cash: 0, accrual: -1_500_000 });
    expect(row("1-1500")).toMatchObject({ accrual: 9_000_000 });
    expect(row("3-2100").difference).toBe(-(12_500_000 - 1_500_000 - 2_500_000 + 9_000_000 - 700_000));
    expect(w.summary!.accrual.balanced).toBe(true);
    expect(w.summary!.accrual.assets - w.summary!.cash.assets).toBe(12_500_000 + 9_000_000);
    // syarat: November belum ditutup → tidak dapat dikunci
    expect(w.checks.find((x) => x.id === "cash-closed")!.ok).toBe(false);
    expect(w.checks.filter((x) => x.id.startsWith("cross-")).every((x) => x.ok)).toBe(true);
    expect(w.canLock).toBe(false);
    const e = await err(lockAccrualOpening(fx.finance, await lockBody()));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.extra).toMatchObject({ reason: "CHECKS_FAILED" });
    // pratinjau tidak mengubah buku kas
    const after = await loadGl("2026-12-31");
    expect(trialBalance(deriveLines(after.input), after.coa, "2026-12-31").rows).toEqual(cashBefore);
  });

  it("Staf hanya-baca: dapat membuka wizard, tidak dapat mengunci/inventarisasi/impor; buku akrual belum aktif → pesan", async () => {
    await scenario();
    const w = await getAccrualOpeningWizard(fx.staff);
    expect(w.can).toEqual({ prepare: false, inventory: false });
    expect(w.canLock).toBe(false);
    expect(w.inventory!.lines.every((l) => !l.editable)).toBe(true);
    expect((await err(lockAccrualOpening(fx.staff, await lockBody())))?.code).toBe("FORBIDDEN");
    expect((await err(reopenAccrualOpening(fx.staff, { reason: "coba buka" })))?.code).toBe("FORBIDDEN");
    const item = w.inventory!.lines.find((l) => l.invoiceId === ids.a)!;
    expect((await err(saveInventory(fx.staff, { lines: [{ itemId: item.itemId, programStart: "2026-11-10", programEnd: "2026-12-09" }] })))?.code).toBe("FORBIDDEN");
    expect((await err(previewOpeningImport(fx.staff, { kind: "accrued", csv: "kode_akun;nominal;keterangan\n6-1300;1000;Air" })))?.code).toBe("FORBIDDEN");
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: null } });
    expect((await getAccrualOpeningWizard(fx.staff)).unavailable).toMatch(/belum diaktifkan/);
  });
});

describe("inventarisasi periode program (sebelum kunci)", () => {
  it("seq 1 untuk baris tanpa periode; koreksi mundur seq 2 berlaku sejak tanggal invoice (alasan wajib) mengubah pendapatan ditangguhkan", async () => {
    await scenario();
    const w = await getAccrualOpeningWizard(fx.finance);
    const a = w.inventory!.lines.find((l) => l.invoiceId === ids.a)!, b = w.inventory!.lines.find((l) => l.invoiceId === ids.b)!;
    // A: 14.000.000 program 10 Nov–9 Des (30 hari). Pembulatan segmen §5.1 (⌊sisa × hari / sisa hari⌋): tangkap-susul saat terbit 1 hari = 466.666,
    //    11–30 Nov = ⌊13.533.334 × 20/29⌋ = 9.333.333 → diakui sebelum S 9.799.999, ditangguhkan 4.200.001 (bukan 4.200.000 proporsional murni)
    expect(await saveInventory(fx.finance, { lines: [{ itemId: a.itemId, programStart: "2026-11-10", programEnd: "2026-12-09" }] })).toEqual({ created: 1, corrected: 0, unchanged: 0 });
    // B dikoreksi: program 1 Des–30 Des (30 hari) → seluruh 3.000.000 ditangguhkan; tanpa alasan ditolak
    const noReason = await err(saveInventory(fx.finance, { lines: [{ itemId: b.itemId, programStart: "2026-12-01", programEnd: "2026-12-30" }] }));
    expect(noReason?.code).toBe("VALIDATION");
    expect(await saveInventory(fx.finance, { lines: [{ itemId: b.itemId, programStart: "2026-12-01", programEnd: "2026-12-30" }], reason: "Jadwal kelas mundur ke Desember" })).toEqual({ created: 0, corrected: 1, unchanged: 0 });
    expect(await saveInventory(fx.finance, { lines: [{ itemId: b.itemId, programStart: "2026-12-01", programEnd: "2026-12-30" }], reason: "Sama" })).toEqual({ created: 0, corrected: 0, unchanged: 1 });
    const plans = await prisma.revenueRecognitionPlan.findMany({ where: { invoiceItemId: b.itemId }, orderBy: { seq: "asc" } });
    expect(plans.map((p) => [p.seq, p.effectiveFrom.toISOString().slice(0, 10), p.reason])).toEqual([[1, "2026-11-15", null], [2, "2026-11-15", "Jadwal kelas mundur ke Desember"]]);
    const w2 = await getAccrualOpeningWizard(fx.finance);
    expect(w2.inventory!.deferredTotal).toBe(4_200_001 + 3_000_000);
    expect(w2.summary!.equityParts.find((p) => p.part === "deferred")!.amount).toBe(-7_200_001);
    expect(w2.checks.filter((x) => x.id.startsWith("cross-") || x.id === "balanced").every((x) => x.ok)).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: "revenue.inventory" } })).toBe(2);
    // invalid: rentang terbalik, baris ganda
    expect((await err(saveInventory(fx.finance, { lines: [{ itemId: a.itemId, programStart: "2026-12-09", programEnd: "2026-11-10" }], reason: "salah urut" })))?.fieldErrors).toHaveProperty("lines.0.programEnd");
    expect((await err(saveInventory(fx.finance, { lines: [{ itemId: a.itemId, programStart: "2026-11-10", programEnd: "2026-12-09" }, { itemId: a.itemId, programStart: "2026-11-10", programEnd: "2026-12-09" }] })))?.code).toBe("VALIDATION");
  });

  it("invoice < S yang dibatalkan pada/setelah S boleh diinventarisasi; yang batal sebelum S tidak; SQL: koreksi mundur selain tanggal invoice ditolak", async () => {
    await scenario();
    const cancelled = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-11-25", paymentTermDays: 30 }))).id);
    await cancelInvoice(fx.finance, cancelled.id, { reason: "Peserta batal ikut" }); // batal 8 Des (≥ S)
    const item = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: cancelled.id } })).id;
    expect(await saveInventory(fx.finance, { lines: [{ itemId: item, programStart: "2026-11-25", programEnd: "2026-12-24" }] })).toMatchObject({ created: 1 });
    const early = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-11-02", paymentTermDays: 30 }))).id);
    await withoutTriggers(["invoices"], () => prisma.invoice.update({ where: { id: early.id }, data: { status: "CANCELLED", cancelledAt: new Date("2026-11-20T03:00:00Z"), cancelReason: "batal lama" } }));
    const earlyItem = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: early.id } })).id;
    expect((await err(saveInventory(fx.finance, { lines: [{ itemId: earlyItem, programStart: "2026-11-02", programEnd: "2026-12-01" }] })))?.code).toBe("CONFLICT");
    const bItem = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: ids.b } })).id;
    const u = fx.finance.userId;
    expect(await txErr([`INSERT INTO revenue_recognition_plans (id, "invoiceItemId", seq, recognition, "programStart", "programEnd", "effectiveFrom", reason, "createdById") VALUES ('${randomUUID()}', '${bItem}', 2, 'PROGRAM', '2026-12-01', '2026-12-10', '2026-11-20', 'mundur salah', '${u}')`]))
      .toMatch(/tidak boleh berlaku sebelum buku akrual dimulai/);
    expect(await txErr([`INSERT INTO revenue_recognition_plans (id, "invoiceItemId", seq, recognition, "programStart", "programEnd", "effectiveFrom", reason, "createdById") VALUES ('${randomUUID()}', '${bItem}', 2, 'PROGRAM', '2026-12-01', '2026-12-10', '2026-11-15', 'mundur tepat', '${u}')`]))
      .toBe("");
  });
});

describe("kunci saldo awal akrual", () => {
  it("alur lengkap: syarat → kunci (foto+hash+audit) → beku (service & trigger) → buka kembali → kunci ulang", async () => {
    await scenario();
    // tagihan pembuka dari Staf menunggu persetujuan → syarat gagal
    const pending = await createVendorBill(fx.staff, { vendorId: ids.vendor, billNumber: "SR-11B/26", billDate: "2026-11-25", description: "Honor tambahan", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 600_000 }] });
    await closeNovember();
    let w = await getAccrualOpeningWizard(fx.finance);
    expect(w.checks.find((x) => x.id === "cash-closed")!.ok).toBe(true);
    expect(w.checks.find((x) => x.id === "cash-snapshot")!.ok).toBe(true);
    expect(w.checks.find((x) => x.id === "pending-bills")!.ok).toBe(false);
    await approveVendorBill(fx.finance, pending.id);
    w = await getAccrualOpeningWizard(fx.finance);
    expect(w.checks.filter((x) => !x.ok)).toEqual([]);
    expect(w.canLock).toBe(true);

    // pernyataan FM wajib
    expect((await err(lockAccrualOpening(fx.finance, await lockBody({ confirmedJournals: [] }))))?.fieldErrors).toHaveProperty("confirmedJournals");
    expect((await err(lockAccrualOpening(fx.finance, await lockBody({ inventoryComplete: false }))))?.code).toBe("VALIDATION");
    expect((await err(lockAccrualOpening(fx.finance, await lockBody({ expectedHash: "0".repeat(64) }))))?.extra).toMatchObject({ reason: "OPENING_CHANGED" });

    const locked = await lockAccrualOpening(fx.finance, await lockBody());
    expect(locked.lock).toMatchObject({ lockedByName: "Finance Uji", startDate: S });
    expect(locked.lockVerified).toBe(true);
    expect(locked.canLock).toBe(false);
    const row = await prisma.accrualOpening.findFirstOrThrow();
    expect(row.snapshotHash).toBe(w.previewHash);
    expect((row.snapshot as { equity: Record<string, number> }).equity).toMatchObject({ receivable: 12_500_000, payable: -3_100_000, prepaid: 9_000_000, accrued: -700_000, deferred: -1_500_000 });
    expect((row.statement as { confirmedJournals: unknown[] }).confirmedJournals).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { action: "accrual.opening.lock" } })).toBe(1);
    expect(await verifyAccrualOpening()).toMatchObject({ ok: true });
    expect((await err(lockAccrualOpening(fx.finance, await lockBody())))?.code).toBe("CONFLICT");

    // ── beku: service ──
    const frozen = /saldo awal akrual sudah dikunci/i;
    expect((await err(createAccrualJournal(fx.finance, { requestKey: randomUUID(), kind: "OPENING", description: "Telat", lines: [{ accountId: c("6-1300"), debit: 1_000, credit: 0 }, { accountId: c("2-1400"), debit: 0, credit: 1_000 }] }, { requireKey: true })))?.message).toMatch(frozen);
    expect((await err(reverseAccrualJournal(fx.finance, ids.accrued!, { reason: "Salah nominal" })))?.message).toMatch(frozen);
    expect((await err(createVendorBill(fx.finance, { vendorId: ids.vendor, billNumber: "SR-LAT", billDate: "2026-11-28", description: "Telat", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 600_000 }] })))?.message).toMatch(frozen);
    expect((await err(setPrepaidSchedule(fx.finance, ids.rent!, { coverageStart: "2026-11-01", coverageEnd: "2027-03-31", reason: "Diperpanjang", expectedSeq: 1 })))?.message).toMatch(frozen);
    const bItem = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: ids.b } })).id;
    expect((await err(saveInventory(fx.finance, { lines: [{ itemId: bItem, programStart: "2026-12-01", programEnd: "2026-12-30" }], reason: "Koreksi telat" })))?.message).toMatch(frozen);
    expect((await err(reopenPeriod(fx.finance, { year: 2026, month: 11, reason: "Koreksi November" })))?.message).toMatch(/periode kas sebelum .* tidak dapat dibuka kembali/);
    expect((await previewOpeningImport(fx.finance, { kind: "accrued", csv: "kode_akun;nominal;keterangan\n6-1300;1000;Air" })).rows[0]).toMatchObject({ ok: false, message: "Saldo awal akrual sudah dikunci" });
    // tagihan pembuka yang sudah disetujui tetap boleh dibatalkan (dicatat pada tanggal batal ≥ S; foto saldo awal tidak berubah)
    await cancelVendorBill(fx.finance, pending.id, { reason: "Tagihan ganda dari pemasok" });
    expect(await verifyAccrualOpening()).toMatchObject({ ok: true });

    // ── beku: trigger (SQL langsung) ──
    const u = fx.finance.userId;
    expect(await txErr([`UPDATE company_settings SET "accrualStartDate" = '2026-11-01' WHERE id = 1`])).toMatch(frozen);
    expect(await txErr([`INSERT INTO revenue_recognition_plans (id, "invoiceItemId", seq, recognition, "programStart", "programEnd", "effectiveFrom", reason, "createdById") VALUES ('${randomUUID()}', '${bItem}', 2, 'PROGRAM', '2026-12-01', '2026-12-10', '2026-11-15', 'mundur tepat', '${u}')`])).toMatch(frozen);
    expect(await txErr([`INSERT INTO accrual_journals (id, kind, "journalDate", "autoReverse", description, "createdById") VALUES ('${randomUUID()}', 'OPENING', '${S}', true, 'sql', '${u}')`])).toMatch(frozen);
    expect(await txErr([`INSERT INTO prepaid_schedules (id, "cashEntryId", seq, "coverageStart", "coverageEnd", amount, "effectiveFrom", reason, "createdById") VALUES ('${randomUUID()}', '${ids.rent}', 2, '2026-11-01', '2027-03-31', 12000000, '2026-11-01', 'sql langsung', '${u}')`])).toMatch(frozen);
    expect(await txErr([`UPDATE accrual_openings SET "snapshotHash" = '${"1".repeat(64)}'`])).toMatch(/tidak dapat diubah/);
    expect(await txErr([`DELETE FROM accrual_openings`])).toMatch(/tidak dapat dihapus/);
    expect(await txErr([`INSERT INTO accrual_openings (id, "startDate", snapshot, "snapshotHash", statement, reason, "lockedById") VALUES ('${randomUUID()}', '${S}', '{}', '${"2".repeat(64)}', '{}', 'kunci ganda', '${u}')`])).toMatch(/23505|already exists/);

    // ── buka kembali → perubahan boleh lagi → kunci ulang (baris baru, riwayat 2) ──
    expect((await err(reopenAccrualOpening(fx.finance, { reason: "x" })))?.code).toBe("VALIDATION");
    const reopened = await reopenAccrualOpening(fx.finance, { reason: "Ada tagihan pembuka tertinggal" });
    expect(reopened.lock).toBeNull();
    expect(reopened.history[0]).toMatchObject({ reopenedByName: "Finance Uji", reopenReason: "Ada tagihan pembuka tertinggal" });
    expect(await txErr([`UPDATE accrual_openings SET "reopenedAt" = now(), "reopenedById" = '${u}', "reopenReason" = 'kedua kali'`])).toMatch(/sudah dibuka kembali/);
    expect(await verifyAccrualOpening()).toBeNull();
    await createVendorBill(fx.finance, { vendorId: ids.vendor, billNumber: "SR-LAT", billDate: "2026-11-28", description: "Tertinggal", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 400_000 }] });
    const w2 = await getAccrualOpeningWizard(fx.finance);
    expect(w2.payables!.total).toBe(2_500_000 + 600_000 + 400_000); // tagihan yang dibatalkan ≥ S tetap bagian saldo awal (pembatalannya pada tanggal batal)
    const relocked = await lockAccrualOpening(fx.finance, await lockBody({ reason: "Kunci ulang setelah tagihan tertinggal" }));
    expect(relocked.history).toHaveLength(2);
    expect(relocked.lockVerified).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: { in: ["accrual.opening.lock", "accrual.opening.reopen"] } } })).toBe(3);
  });

  it("bagian kosong wajib dinyatakan \"tidak ada\"; pengeluaran < S berjadwal prabayar yang menunggu menghalangi kunci", async () => {
    await closeNovember();
    const body = await lockBody();
    const e = await err(lockAccrualOpening(fx.finance, body));
    expect(Object.keys(e?.fieldErrors ?? {}).sort()).toEqual(["none.accrued", "none.bills", "none.prepaid"]);
    // entri menunggu bertanggal < S dengan jadwal: S−1 sudah ditutup → tidak dapat dibuat lewat service; disisipkan langsung tanpa trigger
    const entry = await withoutTriggers(["cash_entries", "prepaid_schedules"], async () => {
      const e = await prisma.cashEntry.create({ data: { entryDate: new Date("2026-11-03T00:00:00Z"), cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 2_000_000n, description: "Sewa gudang", status: "PENDING", createdById: fx.staff.userId } });
      await prisma.prepaidSchedule.create({ data: { cashEntryId: e.id, seq: 1, coverageStart: new Date("2026-11-03T00:00:00Z"), coverageEnd: new Date("2027-01-31T00:00:00Z"), amount: 2_000_000n, effectiveFrom: new Date("2026-11-03T00:00:00Z"), createdById: fx.staff.userId } });
      return e;
    });
    const w = await getAccrualOpeningWizard(fx.finance);
    expect(w.checks.find((x) => x.id === "pending-prepaid")!.ok).toBe(false);
    const all = { none: { bills: true, accrued: true, prepaid: true } };
    expect((await err(lockAccrualOpening(fx.finance, await lockBody(all))))?.extra).toMatchObject({ reason: "CHECKS_FAILED" });
    // pagar trigger yang sama untuk sisipan langsung
    expect(await txErr([`INSERT INTO accrual_openings (id, "startDate", snapshot, "snapshotHash", statement, reason, "lockedById") VALUES ('${randomUUID()}', '${S}', '{}', '${"3".repeat(64)}', '{}', 'kunci lewat SQL', '${fx.finance.userId}')`]))
      .toMatch(/Masih ada pengeluaran sebelum/);
    await withoutTriggers(["cash_entries"], () => prisma.cashEntry.update({ where: { id: entry.id }, data: { status: "REJECTED", rejectionReason: "Bukan sewa", rejectedById: fx.finance.userId, rejectedAt: new Date() } }));
    const locked = await lockAccrualOpening(fx.finance, await lockBody(all));
    expect(locked.lock).not.toBeNull();
    expect((locked.lock!.statement as { none: unknown }).none).toEqual({ bills: true, accrued: true, prepaid: true });
  });

  it("foto berubah diam-diam (SQL tanpa trigger) → wizard & verifikasi & db:reconcile melapor", async () => {
    await scenario();
    await closeNovember();
    await lockAccrualOpening(fx.finance, await lockBody());
    const run = () => {
      try { return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
      catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
    };
    const clean = run();
    expect(clean.code, clean.text).toBe(0);
    expect(clean.text).toMatch(/Saldo awal akrual terkunci: foto .* cocok/);
    // tagihan pembuka diubah nominalnya langsung di database (melewati semua pagar)
    await withoutTriggers(["vendor_bills", "vendor_bill_lines"], async () => {
      await prisma.vendorBill.update({ where: { id: ids.bill }, data: { total: 2_000_000n } });
      await prisma.vendorBillLine.updateMany({ where: { billId: ids.bill }, data: { amount: 2_000_000n } });
    });
    expect((await getAccrualOpeningWizard(fx.finance)).lockVerified).toBe(false);
    expect(await verifyAccrualOpening()).toMatchObject({ ok: false });
    const dirty = run();
    expect(dirty.code).toBe(1);
    expect(dirty.text).toMatch(/saldo awal akrual: utang usaha pada foto/);
    expect(dirty.text).toMatch(/saldo awal akrual: foto ≠ hitung ulang mesin akrual/);
  }, 120_000);

  it("balapan: dua kunci bersamaan → tepat satu berhasil; kunci vs jurnal pembuka diserialkan", async () => {
    await scenario();
    await closeNovember();
    const body = await lockBody();
    const [r1, r2, j] = await Promise.allSettled([
      lockAccrualOpening(fx.finance, body), lockAccrualOpening(fx.admin, body),
      createAccrualJournal(fx.finance, { requestKey: randomUUID(), kind: "OPENING", description: "Balapan", lines: [{ accountId: c("6-1300"), debit: 1_000, credit: 0 }, { accountId: c("2-1400"), debit: 0, credit: 1_000 }] }, { requireKey: true }),
    ]);
    expect([r1, r2].filter((r) => r.status === "fulfilled")).toHaveLength(j.status === "fulfilled" ? [r1, r2].filter((r) => r.status === "fulfilled").length : 1);
    expect(await prisma.accrualOpening.count({ where: { reopenedAt: null } })).toBeLessThanOrEqual(1);
    // apa pun urutannya, foto yang terkunci (bila ada) cocok dengan hitung ulang
    const v = await verifyAccrualOpening();
    if (v) expect(v.ok).toBe(true);
  });
});

describe("impor CSV (format §10)", () => {
  it("G0-1: pratinjau → terapkan (seq 1 & koreksi) → kirim ulang = hasil pertama; ID dipakai isi lain ditolak; galat per baris", async () => {
    await scenario();
    const a = (await prisma.invoice.findUniqueOrThrow({ where: { id: ids.a } })).number!, b = (await prisma.invoice.findUniqueOrThrow({ where: { id: ids.b } })).number!;
    const csv = `nomor_invoice;no_baris;tanggal_mulai;tanggal_selesai;catatan\n${a};1;2026-11-10;2026-12-09;\n${b};1;2026-12-01;2026-12-30;Jadwal mundur\nX-999;1;2026-11-01;2026-11-30;`;
    const p = await previewOpeningImport(fx.finance, { kind: "programs", csv });
    expect(p.rows.map((r) => [r.rowNo, r.ok, r.action ?? null])).toEqual([[2, true, "BARU"], [3, true, "KOREKSI"], [4, false, null]]);
    expect(p.ready).toBe(false);
    expect((await err(commitOpeningImport(fx.finance, { kind: "programs", csv, requestKey: randomUUID() })))?.code).toBe("VALIDATION");
    const good = csv.split("\n").slice(0, 3).join("\n");
    const key = randomUUID();
    const r = await commitOpeningImport(fx.finance, { kind: "programs", csv: good, requestKey: key });
    expect(r).toMatchObject({ result: { created: 1, corrected: 1, unchanged: 0 }, replayed: false });
    expect((await commitOpeningImport(fx.finance, { kind: "programs", csv: good, requestKey: key })).replayed).toBe(true);
    expect((await err(commitOpeningImport(fx.finance, { kind: "programs", csv: `${good}\n`, requestKey: key })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" }); // §2.4 keputusan #93 (C-03): satu kode galat idempotensi
    expect((await getAccrualOpeningWizard(fx.finance)).inventory!.deferredTotal).toBe(7_200_001);
    expect((await err(previewOpeningImport(fx.finance, { kind: "programs", csv: "invoice;baris\nA;1" })))?.code).toBe("VALIDATION");
  });

  it("G0-3: baris digabung per pemasok+nomor, pemasok baru wajib dikonfirmasi, bukti wajib; duplikat & tanggal ≥ S ditolak", async () => {
    await scenario();
    const csv = [
      "pemasok;npwp;no_tagihan;tanggal_tagihan;jatuh_tempo;kode_akun;nominal;ppn_masukan;keterangan",
      "PT Baru Jaya;;BJ-01;2026-11-12;2026-12-12;5-1100;1500000;165000;Honor asesor",
      "PT Baru Jaya;;BJ-01;2026-11-12;2026-12-12;6-1300;500000;0;Konsumsi",
      "CV Sumber Rejeki;;SR-11/26;2026-11-20;;5-1100;2500000;0;Sudah tercatat",
      "CV Sumber Rejeki;;SR-12/26;2026-12-02;;5-1100;100000;0;Tanggal setelah S",
    ].join("\n");
    const p = await previewOpeningImport(fx.finance, { kind: "bills", csv });
    expect(p.groups).toBe(2);
    expect(p.newVendors).toEqual([{ name: "PT Baru Jaya", npwp: null }]);
    expect(p.rows.map((r) => r.ok)).toEqual([true, true, false, false]);
    const good = csv.split("\n").slice(0, 3).join("\n");
    const pv = await previewOpeningImport(fx.finance, { kind: "bills", csv: good });
    expect(pv.ready).toBe(false); // belum ada bukti & konfirmasi pemasok
    expect((await err(commitOpeningImport(fx.finance, { kind: "bills", csv: good, requestKey: randomUUID() })))?.code).toBe("VALIDATION");
    const proofFileId = await proof(fx.finance);
    expect((await err(commitOpeningImport(fx.finance, { kind: "bills", csv: good, proofFileId, requestKey: randomUUID() })))?.code).toBe("VALIDATION");
    const r = await commitOpeningImport(fx.finance, { kind: "bills", csv: good, proofFileId, confirmNewVendors: true, requestKey: randomUUID() });
    expect(r.result).toEqual({ bills: 1, vendorsCreated: 1 });
    const bill = await prisma.vendorBill.findFirstOrThrow({ where: { billNumber: "BJ-01" }, include: { lines: true } });
    expect(bill).toMatchObject({ isOpening: true, status: "APPROVED", total: 2_165_000n, vatAmount: 165_000n, proofFileId });
    expect(bill.lines).toHaveLength(2);
    const w = await getAccrualOpeningWizard(fx.finance);
    expect(w.payables).toMatchObject({ total: 2_500_000 + 2_165_000, vat: 165_000 });
    expect(w.checks.find((x) => x.id === "cross-payable")!.ok).toBe(true);
  });

  it("G0-4 → satu jurnal pembuka per baris (ganda dikonfirmasi otomatis); G0-5 cocok tunggal otomatis, ganda wajib dipilih", async () => {
    await scenario();
    const acc = await commitOpeningImport(fx.finance, { kind: "accrued", csv: "kode_akun;nominal;keterangan\n6-1300;300000;Air November\n6-1300;300000;Air November gedung 2\n4-1100;1000;Bukan beban", requestKey: randomUUID() }).catch((e: AppError) => e);
    expect((acc as AppError).code).toBe("VALIDATION");
    const ok = await commitOpeningImport(fx.finance, { kind: "accrued", csv: "kode_akun;nominal;keterangan\n6-1300;300000;Air November\n6-1300;300000;Air November gedung 2", requestKey: randomUUID() });
    expect(ok.result).toEqual({ journals: 2 });
    expect((await getAccrualOpeningWizard(fx.finance)).accrued!.total).toBe(700_000 + 600_000);

    // dua pengeluaran identik (tanggal, nominal, akun) → calon ganda
    for (const n of [1, 2]) {
      await createEntryWithPrepaid(fx.finance, {
        requestKey: randomUUID(), entryDate: "2026-11-15", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1400"), direction: "OUT", amount: 900_000,
        description: `Lisensi ${n}`, reference: `LS-${n}`, confirmDuplicate: true, duplicateReason: "Dua lisensi berbeda",
      });
    }
    const entries = await prisma.cashEntry.findMany({ where: { entryDate: new Date("2026-11-15T00:00:00Z"), amount: 900_000n } });
    const csv = "tanggal_bayar;nominal;kode_akun;manfaat_mulai;manfaat_selesai;keterangan\n2026-11-15;900000;6-1400;2026-11-15;2027-02-12;Lisensi";
    const p = await previewOpeningImport(fx.finance, { kind: "prepaid", csv });
    expect(entries).toHaveLength(2);
    expect(p.rows[0]).toMatchObject({ ok: false, needsPick: true });
    expect((await err(commitOpeningImport(fx.finance, { kind: "prepaid", csv, requestKey: randomUUID() })))?.code).toBe("VALIDATION");
    const r = await commitOpeningImport(fx.finance, { kind: "prepaid", csv, picks: { "2": entries[1]!.id }, requestKey: randomUUID() });
    expect(r.result).toEqual({ schedules: 1 });
    expect(await prisma.prepaidSchedule.count({ where: { cashEntryId: entries[1]!.id } })).toBe(1);
    // entri yang sudah berjadwal bukan calon lagi → baris lain dengan isi sama cocok tunggal otomatis
    expect((await previewOpeningImport(fx.finance, { kind: "prepaid", csv })).rows[0]).toMatchObject({ ok: true, entryId: entries[0]!.id });
    const none = await previewOpeningImport(fx.finance, { kind: "prepaid", csv: "tanggal_bayar;nominal;kode_akun;manfaat_mulai;manfaat_selesai;keterangan\n2026-11-16;1;6-1400;2026-11-16;2027-01-31;Tidak ada" });
    expect(none.rows[0]).toMatchObject({ ok: false, message: expect.stringMatching(/Tidak ada pengeluaran/) });
  });
});
