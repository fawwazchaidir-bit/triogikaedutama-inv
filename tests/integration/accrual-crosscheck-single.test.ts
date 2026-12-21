import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { createEntryWithPrepaid } from "@/server/services/prepaid";
import { accrualCrossChecks, loadAccrualGl } from "@/server/services/accrual-ledger";
import { checkAccrualInvariants, checkCrossInvariants, crossViolations, netBalance } from "@/lib/accounting/accrual/invariants";

/**
 * B-06 (P1): neraca akrual, syarat kunci saldo awal, dan daftar periksa tutup buku memakai SATU pemeriksa silang (`checkCrossInvariants`).
 * Kasus temuan audit: total 1-1500 = Σ sisa jadwal (pemeriksaan total lama "✓ cocok"), tetapi saldo per entri salah atribusi — sekarang neraca
 * menyatakan TIDAK COCOK, sama seperti tutup buku. Data asli (tanpa perusakan) tetap cocok di ketiga tempat.
 */
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
const rent = async (amount: number, payee: string) => createEntryWithPrepaid(fx.finance, {
  requestKey: randomUUID(), entryDate: "2027-01-10", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount, description: `Sewa ${payee}`,
  payee, reference: `SW-${randomUUID().slice(0, 6)}`, proofFileId: await proof(fx.finance), prepaid: { coverageStart: "2027-01-10", coverageEnd: "2027-12-31" },
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-03-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2027-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("B-06 satu pemeriksa silang", () => {
  it("data asli: cocok di neraca (semua butir) dan sama dengan pemeriksa tutup buku", async () => {
    await rent(12_000_000, "PT Gedung A");
    await rent(6_000_000, "PT Gedung B");
    const gl = await loadAccrualGl("2027-02-28");
    const x = accrualCrossChecks(gl, "2027-02-28");
    expect([x.ok, x.cash.ok, x.receivable.ok, x.payable.ok, x.prepaid.ok, x.balanced.ok]).toEqual([true, true, true, true, true, true]);
    expect(crossViolations(x.violations)).toEqual([]);
    expect(crossViolations(checkCrossInvariants(gl.input, gl.result, ["2027-02-28"]))).toEqual(
      checkAccrualInvariants(gl.input, gl.result, ["2027-02-28"]).filter((v) => ["I-1", "I-2", "I-3", "I-6"].includes(v.code)));
  });

  it("total 1-1500 cocok tetapi atribusi per entri salah: dulu ✓ cocok, sekarang TIDAK COCOK — sama dengan daftar periksa tutup buku", async () => {
    const a = await rent(12_000_000, "PT Gedung A");
    const b = await rent(6_000_000, "PT Gedung B");
    const gl = await loadAccrualGl("2027-02-28");
    // Pindahkan satu baris amortisasi entri A ke entri B: total akun 1-1500 tidak berubah.
    const k = gl.result.lines.findIndex((l) => l.source === "PREPAID_AMORTIZATION" && l.sourceId.startsWith(`${a.id}@`) && l.accountId === c("1-1500"));
    expect(k).toBeGreaterThanOrEqual(0);
    const lines = gl.result.lines.map((l, i) => (i === k ? { ...l, sourceId: l.sourceId.replace(a.id, b.id) } : l));
    const bad = { ...gl, result: { ...gl.result, lines } };
    const x = accrualCrossChecks(bad, "2027-02-28");
    // angka total tetap sama (pemeriksaan lama hanya membandingkan ini) …
    expect(x.prepaid.ledger).toBe(netBalance(gl.result.lines, c("1-1500"), "2027-02-28"));
    expect([x.prepaid.difference, x.prepaid.ledger === x.prepaid.subledger]).toEqual([0, true]);
    // … tetapi status sekarang mengikuti pemeriksa per entri (I-6), seperti tutup buku
    expect([x.prepaid.ok, x.ok]).toEqual([false, false]);
    expect(x.violations.prepaid.map((v) => v.message).join(" | ")).toMatch(/1-1500 entri .*: buku .* ≠ jejak/);
    const closeView = crossViolations(checkCrossInvariants(bad.input, bad.result, ["2027-02-28"]));
    expect(closeView).toEqual(crossViolations(x.violations));
    expect(closeView.length).toBeGreaterThan(0);
  });

  it("tanggal sebelum mulai buku akrual adalah galat pemrograman (bukan angka diam-diam)", async () => {
    const gl = await loadAccrualGl("2027-01-31");
    expect(() => accrualCrossChecks(gl, "2026-12-31")).toThrow(/sebelum mulai buku akrual/);
  });
});
