import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fail = vi.hoisted(() => ({ vat: false }));
vi.mock("@/lib/accounting/accrual/derive", async (orig) => {
  const m = await orig<typeof import("@/lib/accounting/accrual/derive")>();
  return {
    ...m,
    deriveAccrual: (...a: Parameters<typeof m.deriveAccrual>) => {
      const r = m.deriveAccrual(...a);
      if (!fail.vat) return r;
      const code = (c: string) => a[0].coa.find((x) => x.code === c)!.id;
      const vat = code("2-1210"), revenue = code("4-1100");
      return { ...r, lines: r.lines.map((l) => (l.source === "INVOICE_ISSUE" && l.accountId === vat ? { ...l, accountId: revenue } : l)) };
    },
  };
});
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { AppError } from "@/server/errors";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { createEntryWithPrepaid } from "@/server/services/prepaid";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening } from "@/server/services/accrual-opening";

/**
 * R6-A1 (audit PR #6 A-01): I-8 sub-buku PPN keluaran 2-1210 di buku NYATA. Salah posting PPN tidak dapat dibuat dari data sah (mesin dan ekspektasi
 * I-8 membaca masukan yang sama, dan data rusak lewat SQL dibaca keduanya), sehingga disimulasikan dengan merusak KELUARAN MESIN (kaki PPN R1 →
 * 4-1100, kasus (d) Lampiran A) — pemeriksa I-8 yang asli tetap berjalan. Akibatnya:
 *   • daftar periksa tutup buku: PERINGATAN `accrual-vat-subledger` (wajib diakui, tersimpan di foto akrual — pola #88);
 *   • `db:reconcile` butir 12 (`checkRunningAccrualBook`): GALAT I-8;
 *   • neraca akrual: baris pemeriksaan silang "Selisih PPN keluaran (harus 0) — TIDAK COCOK".
 */
const S = "2026-10-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
const ackAll = (checks: { id: string; ok: boolean; severity: string }[]) => checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id);
const invoice = async (date: string, price: number, programStart: string, programEnd: string) => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
  invoiceDate: date, paymentTermDays: 30,
  lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: price, discount: 0, taxConfigId: null, programStart, programEnd }],
}))).id);
const pay = (invoiceId: string, amount: number, date: string) =>
  recordPayment(fx.finance, { invoiceId, cashAccountId: fx.bankAcctId, method: "Transfer", amount, paymentDate: date, reference: `TRF-${randomUUID().slice(0, 6)}`, confirmOpeningDate: true, requestKey: randomUUID() });

async function closeMonth(month: number) {
  const list = await getPeriodChecklist(fx.finance, { year: 2026, month });
  const hard = list.checks.filter((x) => x.severity === "HARD" && !x.ok);
  expect(hard, JSON.stringify(hard)).toEqual([]);
  return closePeriod(fx.finance, { year: 2026, month, acknowledge: ackAll(list.checks), note: `Tutup bulan ${month} (uji B-08)` });
}

/** Data pra-S yang membentuk saldo awal (piutang, pendapatan diterima di muka, uang muka, prabayar), lalu kas September ditutup & saldo awal dikunci. */
async function lockedOpening() {
  setDay("2026-09-20");
  const a = await invoice("2026-09-05", 4_000_000, "2026-09-20", "2026-10-30"); // sebagian ditangguhkan di S
  await pay(a.id, 1_000_000, "2026-09-10"); // sisa piutang 3 jt
  const b = await invoice("2026-09-08", 2_000_000, "2026-11-02", "2026-11-20"); // program sesudah S, belum dibayar
  const later = await invoice("2026-09-12", 1_500_000, "2026-09-12", "2026-09-12");
  await createEntryWithPrepaid(fx.finance, {
    requestKey: randomUUID(), entryDate: "2026-09-15", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 6_000_000, description: "Sewa 6 bulan",
    payee: "PT Gedung", reference: "SW-09", proofFileId: await proof(fx.finance), prepaid: { coverageStart: "2026-09-15", coverageEnd: "2027-03-14" },
  });
  setDay("2026-10-02");
  await closeMonth(9);
  const w = await getAccrualOpeningWizard(fx.finance);
  await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual uji B-08", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: false } });
  return { a, b, later };
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-09-01");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

import { checkRunningAccrualBook } from "@/server/services/accrual-integrity";
import { runAccrualStatement } from "@/server/services/accrual-ledger";

describe("R6-A1 I-8 di buku nyata", () => {
  afterEach(() => { fail.vat = false; });
  it("bersih → butir I-8 cocok; kaki PPN terbit dirusak → PERINGATAN (wajib diakui, tersimpan di foto), GALAT reconcile butir 12, baris neraca TIDAK COCOK", async () => {
    await lockedOpening();
    setDay("2026-10-15");
    await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: "2026-10-15", paymentTermDays: 30,
      lines: [{ productId: fx.productId, description: "Diklat berpajak", quantity: 1, unit: "Pax", unitPrice: 1_000_000, discount: 0, taxConfigId: fx.ppnId, programStart: "2026-10-20", programEnd: "2026-10-25" }],
    }))).id);
    setDay("2026-11-02");
    const clean = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    expect(clean.checks.find((x) => x.id === "accrual-vat-subledger")).toMatchObject({ severity: "SOFT", ok: true });
    expect((await checkRunningAccrualBook("2026-11-02"))!.errors).toEqual([]);

    fail.vat = true;
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    const c8 = list.checks.find((x) => x.id === "accrual-vat-subledger")!;
    expect([c8.severity, c8.ok]).toEqual(["SOFT", false]);
    expect(c8.detail).toMatch(/^I-8: sub-buku PPN 2-1210 2026-10-01…2026-10-31 sumber INVOICE_ISSUE: buku akrual 0 ≠ ekspektasi -110000/);
    expect(list.checks.filter((x) => x.severity === "HARD" && !x.ok)).toEqual([]); // salah posting seimbang lolos semua butir WAJIB — hanya I-8 yang menangkap
    const running = (await checkRunningAccrualBook("2026-11-02"))!;
    expect(running.errors.map((v) => v.code)).toEqual(["I-8"]);
    // P6-5 (audit 21 Des): `db:reconcile` sendiri (skrip yang sama, di proses ini agar keluaran mesin yang dirusak ikut terpakai) → kode keluar 1
    // dengan baris galat I-8. Skrip memakai jam nyata (hari ini ≥ S sintetis 1 Okt 2026).
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...m: unknown[]) => { errors.push(m.map(String).join(" ")); });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useRealTimers();
    const prevExit = process.exitCode;
    try {
      const rec = await import("../../scripts/reconcile");
      process.exitCode = 0;
      await rec.main();
      expect(process.exitCode).toBe(1);
      expect(errors.join("\n")).toMatch(/buku akrual berjalan: invarian I-8 gagal.*sub-buku PPN 2-1210 .* sumber INVOICE_ISSUE/);
      await rec.disconnect();
    } finally {
      process.exitCode = prevExit;
      spy.mockRestore(); log.mockRestore(); warn.mockRestore();
      vi.useFakeTimers({ toFake: ["Date"] });
      setDay("2026-11-02");
    }
    const bs = await runAccrualStatement(fx.finance, "balance-sheet", { from: "2026-10-01", to: "2026-10-31", compare: "none" });
    expect(bs.rows.find((r) => String(r.item).startsWith("Selisih PPN keluaran"))).toMatchObject({ item: "Selisih PPN keluaran (harus 0) — TIDAK COCOK, hubungi Administrator", amount: -110_000 }); // buku besar 0 − sub-buku 110.000
    const without = ackAll(list.checks).filter((x) => x !== "accrual-vat-subledger");
    const e = await err(closePeriod(fx.finance, { year: 2026, month: 10, acknowledge: without, note: "Tutup tanpa akui I-8" }));
    expect(e?.code).toBe("VALIDATION");
    expect(e?.message).toMatch(/PPN keluaran 2-1210 cocok dengan sub-buku per sumber \(I-8\)/);
    await closePeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(list.checks), note: "I-8 diakui: ditinjau bersama akuntan (uji)" });
    const snap = await prisma.accountingPeriodAccrualSnapshot.findFirstOrThrow({ where: { year: 2026, month: 10, supersededAt: null } });
    expect((snap.acknowledged as { id: string }[]).map((a) => a.id)).toContain("accrual-vat-subledger");
  });
});
