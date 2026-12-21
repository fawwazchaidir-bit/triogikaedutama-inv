import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice, submitInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment } from "@/server/services/payments";
import { createCreditNote } from "@/server/services/credit-notes";
import { createJournal } from "@/server/services/journals";
import { getPeriodChecklist } from "@/server/services/periods";
import { AppError } from "@/server/errors";

/**
 * R6-B1 (audit PR #6, B-18(c)): keadaan "S terisi, hari ini < S" — sesudah deploy tetapi sebelum buku akrual berlaku.
 * Test ini menyematkan S = 1 Jan 2027 dan jam Date uji sendiri, sehingga berjalan identik di semua mode (biasa, S aktif, prestart).
 * Yang diperiksa: aturan ≥ S hanya mengenai transaksi bertanggal ≥ S; transaksi pra-S berperilaku seperti buku kas lama.
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const c = (code: string) => fx.coa[code]!;
/** Draft invoice dengan periode program eksplisit (null = tanpa periode, tidak diisi helper di mode mana pun). */
const draft = (date: string, period: [string, string] | null, extra: Record<string, unknown> = {}, actor = fx.finance) => {
  const base = demiChefInput(fx, { invoiceDate: date, paymentTermDays: 30 });
  return createDraft(actor, { ...base, lines: [{ ...base.lines[0]!, programStart: period?.[0] ?? null, programEnd: period?.[1] ?? null, ...extra }] });
};
const pay = (invoiceId: string, date: string, amount: number) =>
  recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate: date, amount, method: "Transfer", reference: `TRF-${tick}` });
const refund = (paymentId: string, date: string, amount: number) =>
  refundPayment(fx.finance, paymentId, { amount, cashAccountId: fx.bankAcctId, refundDate: date, method: "Transfer", reason: "Peserta batal ikut program", requestKey: randomUUID() });
const journal = (code: string, date: string) => createJournal(fx.finance, {
  journalDate: date, description: `Uji ${code}`, lines: [{ accountId: c(code), debit: 500_000, credit: 0 }, { accountId: c("4-2200"), debit: 0, credit: 500_000 }],
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-12-28");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("S = 1 Jan 2027, hari ini 28 Des 2026", () => {
  it("invoice ≥ S tanpa periode program: draft boleh, diajukan dan diterbitkan ditolak per kolom", async () => {
    const d = await draft("2027-01-05", null, {}, fx.staff);
    expect(d.status).toBe("DRAFT");
    expect((await err(submitInvoice(fx.staff, d.id)))?.code).toBe("VALIDATION");
    const e = await err(issueInvoice(fx.finance, d.id));
    expect(e?.code).toBe("VALIDATION");
    expect(Object.keys(e?.fieldErrors ?? {}).some((k) => k.startsWith("lines.0.program"))).toBe(true);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: d.id } })).status).toBe("DRAFT");
  });

  it("invoice ≥ S berperiode terbit dengan rencana pengakuan seq 1; invoice pra-S tanpa periode terbit tanpa rencana", async () => {
    const a = await issueInvoice(fx.finance, (await draft("2027-01-05", ["2027-01-20", "2027-02-18"])).id);
    expect(a.status).toBe("ISSUED");
    const plans = await prisma.revenueRecognitionPlan.findMany({ where: { invoiceItem: { invoiceId: a.id } } });
    expect(plans.map((p) => p.seq)).toEqual([1]);
    const b = await issueInvoice(fx.finance, (await draft("2026-12-28", null)).id);
    expect(b.status).toBe("ISSUED");
    expect(await prisma.revenueRecognitionPlan.count({ where: { invoiceItem: { invoiceId: b.id } } })).toBe(0);
  });

  it("pajak INCLUSIVE: ditolak pada invoice ≥ S, diterima pada invoice pra-S", async () => {
    const inc = (await prisma.taxConfiguration.create({ data: { code: "PPN-INC", name: "PPN 11% (termasuk)", rateBps: 1100, method: "INCLUSIVE" } })).id;
    expect((await err(issueInvoice(fx.finance, (await draft("2027-01-05", ["2027-01-20", "2027-01-20"], { taxConfigId: inc })).id)))?.code).toBe("VALIDATION");
    expect((await issueInvoice(fx.finance, (await draft("2026-12-28", null, { taxConfigId: inc })).id)).status).toBe("ISSUED");
  });

  it("menerbitkan invoice ≥ S lewat SQL tanpa rencana pengakuan ditolak trigger; invoice pra-S lewat jalur yang sama diterima", async () => {
    const hi = await draft("2027-01-05", ["2027-01-20", "2027-01-20"]);
    const lo = await draft("2026-12-28", null);
    const issueRaw = async (id: string, no: string) => {
      await prisma.$executeRaw`ALTER TABLE invoices DISABLE TRIGGER invoices_guard`;
      try {
        return await prisma.$executeRaw`UPDATE invoices SET status='ISSUED', number=${no}, "issuedAt"=now(), "issuedById"=${fx.finance.userId}::uuid WHERE id=${id}::uuid`;
      } finally {
        await prisma.$executeRaw`ALTER TABLE invoices ENABLE TRIGGER invoices_guard`;
      }
    };
    expect(String(await issueRaw(hi.id, "09901").then(() => "", (e: Error) => e.message))).toMatch(/rencana pengakuan|recognition/i);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: hi.id } })).status).toBe("DRAFT");
    await issueRaw(lo.id, "09902");
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: lo.id } })).status).toBe("ISSUED");
  });

  it("refund hari ini (< S) tidak membuat nota kredit, dan pembayaran ulang sesudahnya diterima seperti buku kas lama", async () => {
    const i = await issueInvoice(fx.finance, (await draft("2026-12-28", null)).id);
    const p = await pay(i.id, "2026-12-28", 14_000_000);
    await refund(p.id, "2026-12-28", 4_000_000);
    expect(await prisma.creditNote.count()).toBe(0);
    await pay(i.id, "2026-12-28", 4_000_000);
    const rows = await prisma.payment.findMany({ where: { invoiceId: i.id }, select: { amount: true } });
    expect(rows.reduce((s, r) => s + Number(r.amount), 0)).toBe(14_000_000);
  });

  it("nota kredit manual mustahil sebelum S: tanggal < S ditolak, tanggal ≥ S ditolak sebagai tanggal masa depan", async () => {
    const i = await issueInvoice(fx.finance, (await draft("2026-12-28", null)).id);
    expect((await err(createCreditNote(fx.finance, { invoiceId: i.id, creditNoteDate: "2026-12-28", amount: 1_000_000, reason: "Potongan harga peserta" })))?.code).toBe("VALIDATION");
    expect((await err(createCreditNote(fx.finance, { invoiceId: i.id, creditNoteDate: "2027-01-02", amount: 1_000_000, reason: "Potongan harga peserta" })))?.code).toBe("VALIDATION");
    expect(await prisma.creditNote.count()).toBe(0);
  });

  it("jurnal 1-1300 bertanggal hari ini diterima; akun khusus akrual 1-1310 selalu ditolak; tanggal ≥ S ditolak sebagai masa depan", async () => {
    expect((await journal("1-1300", "2026-12-28")).id).toBeTruthy();
    expect((await err(journal("1-1310", "2026-12-28")))?.code).toBe("VALIDATION");
    expect((await err(journal("1-1300", "2027-01-02")))?.code).toBe("VALIDATION");
  });

  it("checklist tutup buku November 2026 (< S) tidak memuat peringatan saldo awal akrual", async () => {
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 11 });
    expect(list.checks.map((x) => x.id)).not.toContain("accrual-opening");
  });
});

describe("jam bergeser melewati S (4 Jan 2027)", () => {
  it("jurnal 1-1300 bertanggal ≥ S ditolak; bertanggal pra-S tetap diterima", async () => {
    setDay("2027-01-04");
    expect((await err(journal("1-1300", "2027-01-04")))?.code).toBe("VALIDATION");
    expect((await journal("1-1300", "2026-12-28")).id).toBeTruthy();
  });

  it("refund ≥ S atas invoice pra-S membuat nota kredit; refund pra-S yang sudah ada tetap tanpa nota kredit", async () => {
    const i = await issueInvoice(fx.finance, (await draft("2026-12-28", null)).id);
    const p = await pay(i.id, "2026-12-28", 14_000_000);
    await refund(p.id, "2026-12-28", 1_000_000);
    expect(await prisma.creditNote.count()).toBe(0);
    setDay("2027-01-04");
    await refund(p.id, "2027-01-04", 2_000_000);
    const notes = await prisma.creditNote.findMany({ where: { invoiceId: i.id } });
    expect(notes).toHaveLength(1);
    expect(Number(notes[0]!.amount)).toBe(2_000_000);
  });

  it("checklist tutup buku Desember 2026 (< S) tetap tanpa peringatan saldo awal akrual sesudah S berlaku", async () => {
    setDay("2027-01-04");
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 12 });
    expect(list.checks.map((x) => x.id)).not.toContain("accrual-opening");
  });
});
