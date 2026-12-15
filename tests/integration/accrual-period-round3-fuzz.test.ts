import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createVendor, createVendorBill } from "@/server/services/vendor-bills";
import { createEntryWithPrepaid, setPrepaidSchedule } from "@/server/services/prepaid";
import { rescheduleInvoice } from "@/server/services/revenue-plans";
import { closePeriod, getPeriodChecklist, reopenPeriod } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening } from "@/server/services/accrual-opening";
import { freezeAccrualPeriod, getAccrualFreezeChecklist, verifyAccrualSnapshots } from "@/server/services/accrual-periods";
import { getAccrualLockedThrough } from "@/server/services/accrual-period-lock";
import { getBooksLock } from "@/server/services/books-lock";

/**
 * TUTUP BUKU AKRUAL (WP-10) — putaran 3 (fuzz): urutan acak (benih tetap) dari tutup/buka kembali kas, bekukan akrual, kunci saldo awal, dan
 * pencatatan bertanggal acak (tagihan, ubah jadwal program, ubah jadwal prabayar) pada September–November 2026. Setelah SETIAP langkah:
 *   • setiap foto akrual aktif cocok dengan hitung ulang (angka periode beku tidak pernah berubah);
 *   • kunci akrual ≤ kunci buku kas; foto aktif berurutan dari bulan S dan hanya pada bulan yang kasnya CLOSED;
 *   • pencatatan yang DITERIMA bertanggal (berlaku) setelah kunci akrual saat itu; penolakan memakai pesan pembekuan yang dapat dibaca.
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
const ackAll = (checks: { id: string; ok: boolean; severity: string }[]) => checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id);
const rng = (seed: number) => () => { seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff; return seed / 0x7fffffff; };

async function invariants(where: string) {
  const L = await getAccrualLockedThrough();
  const cash = await getBooksLock();
  if (L) expect(cash !== null && L <= cash, `${where}: kunci akrual ${L} > kunci kas ${cash}`).toBe(true);
  const active = await prisma.accountingPeriodAccrualSnapshot.findMany({ where: { supersededAt: null }, orderBy: [{ year: "asc" }, { month: "asc" }] });
  active.forEach((a, i) => expect(a.month, `${where}: foto tidak berurutan`).toBe(10 + i));
  for (const a of active) expect((await prisma.accountingPeriod.findFirst({ where: { year: a.year, month: a.month } }))?.status, `${where}: foto tanpa kas CLOSED`).toBe("CLOSED");
  const v = await verifyAccrualSnapshots();
  for (const r of v ?? []) expect(r.ok, `${where}: foto ${r.key} berubah`).toBe(true);
  return L;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-12-08");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

const frozenSeen: (string | null)[] = [];
describe("fuzz urutan tutup/buka/bekukan × pencatatan", () => {
  afterAll(() => { expect(frozenSeen.filter(Boolean).length, "fuzz harus melewati keadaan buku akrual beku").toBeGreaterThan(0); });
  for (const seed of [11, 29, 47]) {
    it(`benih ${seed}`, async () => {
      const rand = rng(seed);
      const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
      const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
        invoiceDate: "2026-10-05", paymentTermDays: 30,
        lines: [{ productId: fx.productId, description: "Diklat", quantity: 1, unit: "Pax", unitPrice: 6_000_000, discount: 0, taxConfigId: null, programStart: "2026-10-10", programEnd: "2026-11-28" }],
      }))).id);
      const item = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: inv.id } })).id;
      const rent = (await createEntryWithPrepaid(fx.finance, {
        requestKey: randomUUID(), entryDate: "2026-10-01", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 12_000_000, description: "Sewa",
        payee: "PT Gedung", reference: "SW", proofFileId: await proof(fx.finance), prepaid: { coverageStart: "2026-10-01", coverageEnd: "2027-01-28" },
      })).id;
      const vendor = (await createVendor(fx.finance, { name: `CV Fuzz ${seed}` })).id;
      const closed = new Set<number>();
      let openingLocked = false;
      let n = 0;
      let maxL: string | null = null;
      const days = ["2026-10-07", "2026-10-28", "2026-11-03", "2026-11-19", "2026-11-30"];
      for (let step = 0; step < 40; step++) {
        const L = await invariants(`benih ${seed} langkah ${step}`);
        if (L && (!maxL || L > maxL)) maxL = L;
        const op = pick(["close", "close", "close", "reopen", "freeze", "freeze", "lock", "lock", "bill", "bill", "bill", "resched", "resched", "prepaid", "prepaid"] as const);
        const last = Math.max(8, ...closed);
        try {
          if (op === "close" && last < 11) {
            const m = last + 1;
            const list = await getPeriodChecklist(fx.finance, { year: 2026, month: m });
            if (list.closable) { await closePeriod(fx.finance, { year: 2026, month: m, acknowledge: ackAll(list.checks), note: `Fuzz tutup ${m}` }); closed.add(m); }
          } else if (op === "reopen" && last >= 9) {
            await reopenPeriod(fx.finance, { year: 2026, month: last, reason: `Fuzz buka ${last}` });
            closed.delete(last);
          } else if (op === "freeze") {
            const m = pick([10, 11]);
            const fl = await getAccrualFreezeChecklist(fx.finance, { year: 2026, month: m });
            if (fl.freezable) await freezeAccrualPeriod(fx.finance, { year: 2026, month: m, acknowledge: ackAll(fl.checks), reason: `Fuzz bekukan ${m}` });
          } else if (op === "lock" && !openingLocked && closed.has(9)) {
            const w = await getAccrualOpeningWizard(fx.finance);
            await lockAccrualOpening(fx.finance, { reason: "Fuzz kunci saldo awal", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });
            openingLocked = true;
          } else if (op === "bill") {
            const d = pick(days);
            await createVendorBill(fx.finance, { vendorId: vendor, billNumber: `F-${seed}-${++n}`, billDate: d, description: "Fuzz", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 10_000 * n }], proofFileId: await proof(fx.finance) });
            if (L) expect(d > L, `tagihan ${d} diterima padahal akrual beku sampai ${L}`).toBe(true);
          } else if (op === "resched") {
            const end = pick(["2026-11-28", "2026-12-15", "2026-12-31", "2027-01-15"]);
            await rescheduleInvoice(fx.finance, inv.id, { reason: `Fuzz ubah ${++n}`, lines: [{ itemId: item, programStart: "2026-10-10", programEnd: end }] });
            const p = await prisma.revenueRecognitionPlan.findFirstOrThrow({ where: { invoiceItemId: item }, orderBy: { seq: "desc" } });
            if (L) expect(p.effectiveFrom.toISOString().slice(0, 10) > L).toBe(true);
          } else if (op === "prepaid") {
            const seq = await prisma.prepaidSchedule.count({ where: { cashEntryId: rent } });
            const end = pick(["2026-12-31", "2027-01-28", "2027-02-28"]);
            await setPrepaidSchedule(fx.finance, rent, { coverageStart: "2026-10-01", coverageEnd: end, amount: pick([12_000_000, 11_000_000, 6_000_000]), expectedSeq: seq, reason: `Fuzz prabayar ${++n}` });
            const p = await prisma.prepaidSchedule.findFirstOrThrow({ where: { cashEntryId: rent }, orderBy: { seq: "desc" } });
            if (L && p.seq > seq) expect(p.effectiveFrom.toISOString().slice(0, 10) > L).toBe(true);
          }
        } catch (e) {
          const msg = (e as Error).message;
          // penolakan yang sah: pembekuan, kunci kas, perubahan nihil, nominal < bagian yang sudah dibebankan, buka kembali tidak berurutan
          expect(msg, `${op}: ${msg}`).toMatch(/Buku akrual sudah ditutup|Buku sudah ditutup|Tidak ada perubahan|sudah dibebankan sebelum|bagian yang sudah diamortisasi|Buka kembali|dibuka|terakhir|belum ditutup|berurutan|Saldo awal akrual|nominal/i);
        }
      }
      await invariants(`benih ${seed} akhir`);
      frozenSeen.push(maxL);
    }, 120_000);
  }
});
