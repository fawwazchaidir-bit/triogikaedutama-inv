import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";

/**
 * P-05 (audit P0): `db:reconcile` butir 12 mengambil daftar pembalik jurnal pra-S lewat SQL INDEPENDEN (bukan dari pemuat buku akrual) lalu
 * membandingkannya dan memakai daftar SQL untuk pemeriksaan kebocoran R10a. Kasus batas: jurnal asal tepat S (bukan pra-S) dan pembalik tepat S (masuk).
 * Bila pemuat melewatkan satu pembalik (disimulasikan), kaki laba rugi yang bocor tertangkap dan daftar berbeda dilaporkan.
 */
const S = "2026-10-01";
const fault = vi.hoisted(() => ({ dropLoaderIds: false }));
vi.mock("@/server/services/accrual-ledger", async (orig) => {
  const m = await orig<typeof import("@/server/services/accrual-ledger")>();
  const { deriveAccrual } = await import("@/lib/accounting/accrual/derive");
  // Simulasi pemuat yang melewatkan pembalik pra-S: daftar kosong DAN buku akrual disusun ulang tanpa daftar itu (kaki tidak dialihkan ke 3-2100).
  return { ...m, loadAccrualGl: async (upTo: string) => {
    const gl = await m.loadAccrualGl(upTo);
    if (!fault.dropLoaderIds) return gl;
    const input = { ...gl.input, preStartReversalIds: [] };
    return { ...gl, input, result: deriveAccrual(input, { diagnose: true }) };
  } };
});
// Diimpor SETELAH mock dipasang.
const { createJournal, reverseJournal } = await import("@/server/services/journals");
const { checkRunningAccrualBook } = await import("@/server/services/accrual-integrity");
const { loadAccrualGl } = await import("@/server/services/accrual-ledger");

let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const journal = (date: string, dr: string, cr: string, amount: number) => createJournal(fx.finance, {
  journalDate: date, description: `Uji ${dr}/${cr}`, lines: [{ accountId: c(dr), debit: amount, credit: 0 }, { accountId: c(cr), debit: 0, credit: amount }],
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-09-25");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); fault.dropLoaderIds = false; });
afterAll(async () => { await prisma.$disconnect(); });

describe("P-05 daftar pembalik pra-S independen", () => {
  it("batas: asal tepat S bukan pra-S; pembalik tepat S termasuk; SQL = pemuat, tanpa kebocoran", async () => {
    const pre = await journal("2026-09-15", "6-1600", "2-2100", 400_000); // asal pra-S
    setDay("2026-10-01");
    const atS = await journal("2026-10-01", "6-1600", "2-2100", 250_000); // asal TEPAT S → bukan pra-S
    const rPre = await reverseJournal(fx.finance, pre.id, { reason: "Koreksi beban September" }); // pembalik tepat S → termasuk
    setDay("2026-10-10");
    const rAtS = await reverseJournal(fx.finance, atS.id, { reason: "Koreksi beban Oktober" });
    setDay("2026-11-02");
    const gl = await loadAccrualGl("2026-11-02");
    expect(gl.input.preStartReversalIds).toEqual([rPre.id]);
    const r = (await checkRunningAccrualBook("2026-11-02"))!;
    expect([r.r10aListMismatch, r.r10aLeaks]).toEqual([[], []]);
    expect(gl.input.preStartReversalIds).not.toContain(rAtS.id);
  });

  it("pemuat melewatkan pembalik (disimulasikan): daftar berbeda dilaporkan DAN kaki laba rugi yang bocor tertangkap lewat daftar SQL", async () => {
    const pre = await journal("2026-09-15", "6-1600", "2-2100", 400_000);
    setDay("2026-10-05");
    const rev = await reverseJournal(fx.finance, pre.id, { reason: "Koreksi beban September" });
    setDay("2026-11-02");
    fault.dropLoaderIds = true; // pemuat tidak mengenali pembalik → mesin tidak mengalihkan kaki 6-1600 ke 3-2100
    const r = (await checkRunningAccrualBook("2026-11-02"))!;
    expect(r.r10aListMismatch).toEqual([`jurnal pembalik ${rev.id} (pra-S) tidak dimuat buku akrual`]);
    expect(r.r10aLeaks.join(" | ")).toMatch(/6-1600/);
  });
});
