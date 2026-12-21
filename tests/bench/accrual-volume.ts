/**
 * B-09 (P1) — generator data volume untuk benchmark buku akrual. Semua data dibangun lewat SERVICE aplikasi (trigger, nomor urut, rencana pengakuan,
 * pagar kunci buku ikut berjalan), berurutan menurut tanggal dengan jam sistem palsu, dan setiap bulan DITUTUP lewat `closePeriod` seperti di produksi.
 *
 * Asumsi volume (konservatif, setara omzet ±Rp10 miliar/tahun — target 2027+; omzet sekarang ±Rp3 miliar), per bulan pada BENCH_SCALE=1:
 *   85 invoice (1–3 baris, ±50% ber-PPN, periode program 0–90 hari) · 1–2 pembayaran per invoice · ±5% invoice dibatalkan
 *   210 pengeluaran kas (15% ≥ Rp1 juta dengan bukti) · 35 tagihan pemasok (disetujui, dibayar 10–40 hari kemudian)
 *   3 nota kredit · 2 jurnal akrual (dibalik otomatis) · 1 pengeluaran prabayar · 2 ubah jadwal program
 * Buku kas dibuka 1 Des 2022, S = 1 Des 2023, data s.d. Nov 2026 = 36 bulan buku akrual + 12 bulan pra-S. Linimasa sengaja di MASA LALU: trigger database
 * memakai jam database (mis. "Periode belum berakhir"), jadi jam palsu vitest hanya menggerakkan sisi aplikasi. Struktur data sama dengan konfigurasi produksi
 * (S = 1 Jan 2027); hanya tanggalnya bergeser. Saldo awal akrual dikunci setelah bulan terakhir pra-S ditutup; tagihan, jurnal akrual, prabayar, dan nota kredit
 * dimulai ≥ S.
 */
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { prisma } from "@/server/db";
import type { Actor } from "@/server/actor";
import { seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice, cancelInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { createEntry } from "@/server/services/cash-entries";
import { createVendor, createVendorBill, approveVendorBill, payVendorBill } from "@/server/services/vendor-bills";
import { createCreditNote, submitCreditNote, issueCreditNote, creditedByInvoice } from "@/server/services/credit-notes";
import { createAccrualJournal } from "@/server/services/accrual-journals";
import { createEntryWithPrepaid } from "@/server/services/prepaid";
import { rescheduleInvoice } from "@/server/services/revenue-plans";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening } from "@/server/services/accrual-opening";
import { storeFile } from "@/server/services/files";
import { addCalendarDays } from "@/lib/finance/due-date";

export const BENCH_START = "2022-12-01";
export const BENCH_S = "2023-12-01";
export const BENCH_DATA_VERSION = "b09-v1";

export interface VolumeOptions { scale: number; months: number; log: (m: string) => void }
export interface SeedReport { counts: Record<string, number>; closeMs: { month: string; ms: number }[]; seedMs: number; lastMonth: string }

const add = addCalendarDays;
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
/** Bulan ke-i sejak BENCH_START. */
export const ym = (i: number) => { const k = 2022 * 12 + 11 + i, y = Math.floor(k / 12), m = (k % 12) + 1; return { y, m, start: `${y}-${String(m).padStart(2, "0")}-01`, end: monthEnd(y, m) }; };

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}

type Event = { date: string; order: number; run: () => Promise<void> };

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]);

export async function seedVolume(opts: VolumeOptions): Promise<SeedReport> {
  const t0 = performance.now();
  const r = rng(20270101);
  let tick = 0;
  const setDay = (d: string) => vi.setSystemTime(new Date(Date.parse(`${d}T03:00:00.000Z`) + (tick++ % 30_000) * 1000));
  setDay(BENCH_START);
  const fx: Fixtures = await seedFixtures({ finance: true, openingDate: BENCH_START });
  await prisma.cashAccount.update({ where: { id: fx.bankAcctId }, data: { openingBalance: 2_000_000_000n } });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${BENCH_S}T00:00:00.000Z`) } });
  const c = (code: string) => fx.coa[code]!;
  const counts: Record<string, number> = {};
  const inc = (k: string) => { counts[k] = (counts[k] ?? 0) + 1; };

  // Data induk: pelanggan & produk tambahan, pemasok.
  const customers = [fx.customerId];
  for (let i = 0; i < 149; i++) {
    customers.push((await prisma.customer.create({ data: { name: `Mitra Uji ${i + 1}`, normalizedName: `mitra uji ${i + 1}`, cityKey: "sleman", city: "Sleman", address: `Jl. Uji ${i + 1}`, createdById: fx.admin.userId } })).id);
  }
  const products = [fx.productId];
  for (let i = 0; i < 9; i++) {
    products.push((await prisma.product.create({ data: { code: `PRG-${i + 1}`, name: `Program ${i + 1}`, category: "Diklat", descriptionTemplate: "{name}", unit: "Pax", defaultPrice: 1_500_000n } })).id);
  }
  const vendors: string[] = [];
  for (let i = 0; i < 40; i++) vendors.push((await createVendor(fx.finance, { name: `CV Pemasok Uji ${i + 1}` })).id);
  const proof = async (a: Actor) => (await storeFile(a, "EXPENSE_PROOF", { name: "bukti.pdf", bytes: PDF })).id;

  const EXP = ["5-1100", "5-1200", "5-1300", "5-1400", "5-1500", "6-1100", "6-1300", "6-1400", "6-1500", "6-1600", "6-1700", "6-1800", "6-9000"];
  const n = (perMonth: number) => Math.max(0, Math.round(perMonth * opts.scale + (r.next() - 0.5)));
  const queue: Event[] = [];
  let order = 0;
  const at = (date: string, run: () => Promise<void>) => queue.push({ date, order: order++, run });
  const programInvoices: { id: string; date: string }[] = [];
  const closeMs: SeedReport["closeMs"] = [];
  let lastMonth = "";

  const balanceOf = async (invoiceId: string) => {
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { totalAmount: true, paidAmount: true, status: true } });
    if (inv.status !== "ISSUED") return 0;
    const credited = (await creditedByInvoice(prisma, [invoiceId])).get(invoiceId) ?? 0;
    return Number(inv.totalAmount) - Number(inv.paidAmount) - credited;
  };
  const day = (start: string, end: string) => add(start, r.int(0, Math.max(0, Number(end.slice(8, 10)) - 1)));

  const plan = (i: number) => {
    const { start, end } = ym(i);
    const afterS = start >= BENCH_S;
    for (let k = n(85); k > 0; k--) {
      const date = day(start, end);
      at(date, async () => {
        const lines = Array.from({ length: r.int(1, 3) }, () => {
          const ps = add(date, r.int(0, 60));
          return {
            productId: r.pick(products), description: "Diklat & Uji Kompetensi", quantity: r.int(1, 20), unit: "Pax", unitPrice: r.int(5, 50) * 100_000, discount: 0,
            taxConfigId: r.chance(0.5) ? fx.ppnId : null, programStart: ps, programEnd: add(ps, r.pick([0, 0, r.int(1, 10), r.int(10, 45), r.int(30, 90)])),
          };
        });
        const draft = await createDraft(fx.finance, {
          customerId: r.pick(customers), invoiceDate: date, paymentMethod: "Transfer", paymentTermDays: 30, dueDateBasis: "CALENDAR_DAYS", reference: null, remark: null,
          internalNote: null, bankAccountId: null, lines, extraDiscount: 0, transport: 0, admin: 0, downPayment: 0,
        });
        const inv = await issueInvoice(fx.finance, draft.id);
        inc("invoices");
        programInvoices.push({ id: inv.id, date });
        const roll = r.next();
        if (roll < 0.05) {
          at(add(date, r.int(1, 15)), async () => { if ((await balanceOf(inv.id)) > 0 && (await prisma.invoice.findUniqueOrThrow({ where: { id: inv.id } })).paidAmount === 0n) { await cancelInvoice(fx.finance, inv.id, { reason: "Peserta batal ikut" }); inc("cancelled"); } });
          return;
        }
        if (roll < 0.12) return; // belum dibayar
        const pay = (when: string, part: number) => at(when, async () => {
          const bal = await balanceOf(inv.id);
          if (bal <= 0) return;
          const amount = part >= 1 ? bal : Math.max(1, Math.round(bal * part));
          await recordPayment(fx.finance, { invoiceId: inv.id, cashAccountId: r.chance(0.9) ? fx.bankAcctId : fx.cashAcctId, method: "Transfer", amount, paymentDate: when, reference: `TRF-${(counts.payments ?? 0) + 1}`, confirmOpeningDate: true, requestKey: randomUUID() });
          inc("payments");
        });
        if (roll < 0.45) { const p1 = add(date, r.int(0, 20)); pay(p1, 0.5); pay(add(p1, r.int(5, 40)), 1); } else pay(add(date, r.int(3, 45)), 1);
      });
    }
    for (let k = n(210); k > 0; k--) {
      const date = day(start, end);
      at(date, async () => {
        const big = r.chance(0.15);
        const amount = big ? r.int(10, 200) * 100_000 : r.int(5, 90) * 10_000;
        await createEntry(fx.finance, {
          requestKey: randomUUID(), entryDate: date, cashAccountId: r.chance(0.8) ? fx.bankAcctId : fx.cashAcctId, counterAccountId: c(r.pick(EXP)), direction: "OUT", amount,
          description: "Beban operasional", reference: `BK-${randomUUID().slice(0, 8)}`, ...(big ? { proofFileId: await proof(fx.finance) } : {}),
        });
        inc("expenses");
      });
    }
    if (!afterS) return;
    for (let k = n(35); k > 0; k--) {
      const date = day(start, end);
      at(date, async () => {
        const amount = r.int(5, 150) * 100_000;
        const account = c(r.pick(["5-1100", "5-1200", "5-1400"]));
        const b = await createVendorBill(fx.staff, { vendorId: r.pick(vendors), billNumber: `TG-${randomUUID().slice(0, 8)}`, billDate: date, description: "Honor & bahan", vatAmount: 0, lines: [{ accountId: account, amount }], proofFileId: await proof(fx.staff) });
        await approveVendorBill(fx.finance, b.id);
        inc("vendorBills");
        const when = add(date, r.int(10, 40));
        at(when, async () => {
          await payVendorBill(fx.finance, b.id, { requestKey: randomUUID(), entryDate: when, cashAccountId: fx.bankAcctId, counterAccountId: account, amount, description: "Bayar tagihan pemasok", reference: `BYR-${randomUUID().slice(0, 8)}`, proofFileId: await proof(fx.finance) });
          inc("billPayments");
        });
      });
    }
    for (let k = n(3); k > 0; k--) {
      const date = day(start, end);
      at(date, async () => {
        const cand = programInvoices.filter((p) => p.date <= date && p.date >= add(date, -60));
        for (let tries = 0; tries < 5 && cand.length; tries++) {
          const p = r.pick(cand);
          const bal = await balanceOf(p.id);
          if (bal < 1_000_000) continue;
          const cn = await createCreditNote(fx.staff, { invoiceId: p.id, creditNoteDate: date, amount: Math.round(bal * 0.1), reason: "Potongan harga peserta berkurang", requestKey: randomUUID() });
          await submitCreditNote(fx.staff, cn.id);
          await issueCreditNote(fx.finance, cn.id);
          inc("creditNotes");
          return;
        }
      });
    }
    for (let k = n(2); k > 0; k--) {
      at(end, async () => {
        const amount = r.int(5, 40) * 100_000;
        await createAccrualJournal(fx.finance, { requestKey: randomUUID(), kind: "ACCRUED_EXPENSE", journalDate: end, description: "Beban masih harus dibayar", confirmDuplicate: true, duplicateReason: "Beban akrual terpisah (benchmark)", lines: [{ accountId: c("6-1300"), debit: amount, credit: 0 }, { accountId: c("2-1400"), debit: 0, credit: amount }] }, { requireKey: true });
        inc("accrualJournals");
      });
    }
    for (let k = n(1); k > 0; k--) {
      const date = day(start, end);
      at(date, async () => {
        await createEntryWithPrepaid(fx.finance, {
          requestKey: randomUUID(), entryDate: date, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: r.int(6, 60) * 1_000_000, description: "Sewa dibayar di muka",
          payee: "PT Gedung Uji", reference: `SW-${randomUUID().slice(0, 8)}`, proofFileId: await proof(fx.finance), prepaid: { coverageStart: date, coverageEnd: add(date, r.int(90, 365)) },
        });
        inc("prepaid");
      });
    }
    for (let k = n(2); k > 0; k--) {
      const date = day(start, end);
      at(date, async () => {
        const cand = programInvoices.filter((p) => p.date >= add(date, -20) && p.date <= date);
        if (!cand.length) return;
        const p = r.pick(cand);
        const items = await prisma.invoiceItem.findMany({ where: { invoiceId: p.id, invoice: { status: "ISSUED" } }, select: { id: true, programStart: true } });
        const it = items.find((x) => x.programStart && x.programStart.toISOString().slice(0, 10) > date);
        if (!it) return;
        const ps = add(date, r.int(5, 40));
        try {
          await rescheduleInvoice(fx.finance, p.id, { reason: "Jadwal program diundur", lines: [{ itemId: it.id, programStart: ps, programEnd: add(ps, r.int(0, 30)) }] });
          inc("reschedules");
        } catch { /* baris sudah mulai/ditutup: lewati */ }
      });
    }
  };

  const close = async (i: number) => {
    const { y, m } = ym(i);
    const list = await getPeriodChecklist(fx.finance, { year: y, month: m });
    const t = performance.now();
    await closePeriod(fx.finance, { year: y, month: m, acknowledge: list.checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id), note: `Tutup buku ${y}-${m}` });
    closeMs.push({ month: `${y}-${String(m).padStart(2, "0")}`, ms: Math.round(performance.now() - t) });
  };

  for (let i = 0; i < opts.months; i++) {
    const { end } = ym(i);
    plan(i);
    // Jalankan semua peristiwa bertanggal ≤ akhir bulan ini (pembayaran/pelunasan tagihan berikutnya ikut antre ke bulan-bulan sesudahnya).
    for (;;) {
      queue.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order));
      const ev = queue[0];
      if (!ev || ev.date > end) break;
      queue.shift();
      setDay(ev.date);
      await ev.run();
    }
    // Hari pertama bulan berikutnya: tutup bulan ini; setelah bulan terakhir pra-S ditutup, kunci saldo awal akrual (G0-8) sebelum transaksi bulan S.
    setDay(add(end, 1));
    lastMonth = `${ym(i).y}-${String(ym(i).m).padStart(2, "0")}`;
    if (i === opts.months - 1) { opts.log(`${lastMonth} dibiarkan TERBUKA (diukur benchmark) — ${JSON.stringify(counts)}`); break; }
    await close(i);
    opts.log(`${lastMonth} ditutup (${closeMs.at(-1)!.ms} ms) — ${JSON.stringify(counts)}`);
    if (add(end, 1) === BENCH_S) {
      const w = await getAccrualOpeningWizard(fx.finance);
      await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual benchmark", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });
      opts.log("saldo awal akrual dikunci");
    }
  }
  await prisma.$executeRawUnsafe(`COMMENT ON DATABASE "${new URL(process.env.DATABASE_URL!).pathname.slice(1)}" IS '${BENCH_DATA_VERSION} scale=${opts.scale} months=${opts.months}'`);
  return { counts, closeMs, seedMs: Math.round(performance.now() - t0), lastMonth };
}
