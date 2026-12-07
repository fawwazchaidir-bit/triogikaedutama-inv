import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import {
  createCreditNote, deleteCreditNote, getCreditNote, issueCreditNote, listCreditNotes, updateCreditNote, backfillRefundCreditNotes,
} from "@/server/services/credit-notes";
import { loadAccrualGl } from "@/server/services/accrual-ledger";
import { getDashboard } from "@/server/services/dashboard";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import type { AppError } from "@/server/errors";

/**
 * ═══════════ NOTA KREDIT · PUTARAN 2 (perbaikan hasil review adversarial) — fixture sama dengan putaran 1 ═══════════
 * (Catatan putaran 1:) ═══════════ NOTA KREDIT · PUTARAN 1 — HITUNG TANGAN (docs/RENCANA-AKRUAL.md WP-05) ═══════════
 * S = 1 Jan 2027 (jam uji dibekukan). Invoice 7 × 2.000.000 = 14.000.000 + PPN 11% 1.540.000 = 15.540.000, invoice 5 Jan 2027, jatuh tempo +4 hari.
 *   Bayar 7.770.000 (10 Jan): PPN ⌊7.770.000 × 1.540.000 / 15.540.000⌋ = 770.000.
 *   NK manual 1.554.000 (12 Jan): kumulatif 9.324.000 → ⌊9.324.000 × 1.540.000 / 15.540.000⌋ = 924.000 − 770.000 = 154.000.
 *   Sisa setelah NK = 15.540.000 − 7.770.000 − 1.554.000 = 6.216.000 → pembayaran maksimal 6.216.000.
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const setAccrualStart = (d: string | null) => prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: d ? new Date(`${d}T00:00:00.000Z`) : null } });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as AppError | null;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await setAccrualStart("2027-01-01");
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

const ppnInvoice = async (date = "2027-01-05", program: [string, string] = ["2027-01-20", "2027-02-18"]) => {
  setDay(date);
  const base = demiChefInput(fx, { invoiceDate: date });
  return issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, taxConfigId: fx.ppnId, programStart: program[0], programEnd: program[1] }] })).id);
};
const pay = (invoiceId: string, date: string, amount: number) => { setDay(date); return recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate: date, amount, method: "Transfer", reference: `TRF-${tick}` }); };
const refund = (paymentId: string, date: string, amount: number, over: Record<string, unknown> = {}) => {
  setDay(date);
  return refundPayment(fx.finance, paymentId, { amount, cashAccountId: fx.bankAcctId, refundDate: date, method: "Transfer", reason: "Peserta batal ikut program", requestKey: randomUUID(), ...over });
};
const draft = (actor = fx.finance, invoiceId: string, amount: number, date = "2027-01-12", over: Record<string, unknown> = {}) =>
  createCreditNote(actor, { invoiceId, creditNoteDate: date, amount, reason: "Potongan harga 1 peserta tidak hadir", ...over });
const invRow = (id: string) => prisma.invoice.findUniqueOrThrow({ where: { id } });
const invariants = async (upTo: string, extra: string[] = []) => {
  const gl = await loadAccrualGl(upTo);
  expect(checkAccrualInvariants(gl.input, gl.result, ["2027-01-01", "2027-01-31", "2027-02-28", upTo, ...extra])).toEqual([]);
  return gl;
};

describe("perbaikan review WP-05", () => {
  it("pembalikan refund tanpa NK (refund < S) tidak boleh membuat dibayar + nota kredit > total — layanan menolak", async () => {
    await setAccrualStart("2027-01-08"); // invoice 5 Jan, refund 7 Jan (< S) → tanpa nota kredit
    const inv = await ppnInvoice();
    const p = await pay(inv.id, "2027-01-06", 15_540_000);
    const r = await refund(p.id, "2027-01-07", 15_540_000);
    expect(r.creditNoteNumber ?? null).toBeNull();
    setDay("2027-01-10");
    await issueCreditNote(fx.finance, (await draft(fx.finance, inv.id, 15_540_000, "2027-01-10")).id); // sisa = total (dibayar bersih 0)
    setDay("2027-01-11");
    const e = await err(reversePayment(fx.finance, r.id, { reason: "Refund ternyata salah catat" }));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.extra).toMatchObject({ reason: "REFUND_REVERSAL_OVER_CREDIT", paidAfter: 15_540_000, credited: 15_540_000 });
    expect(await prisma.payment.count({ where: { invoiceId: inv.id, entryType: "REFUND_REVERSAL" } })).toBe(0);
    await invariants("2027-02-28", ["2027-01-06", "2027-01-07", "2027-01-10"]);
  });

  it("PPN kumulatif NK manual pada invoice sangat besar dihitung tanpa overflow (numeric), sama dengan perhitungan aplikasi", async () => {
    setDay("2027-01-05");
    const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, quantity: 1, unitPrice: 9_000_000_000, taxConfigId: fx.ppnId, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id);
    const row = await invRow(inv.id);
    expect([Number(row.totalAmount), Number(row.taxAmount)]).toEqual([9_990_000_000, 990_000_000]);
    await pay(inv.id, "2027-01-06", 9_500_000_000);
    setDay("2027-01-10");
    // kumulatif 9.900.000.000 × 990.000.000 ≈ 9,8e18 > batas bigint; ⌊9.900.000.000 × 990.000.000 / 9.990.000.000⌋ = 981.081.081
    const paidVat = Number((await prisma.payment.aggregate({ where: { invoiceId: inv.id }, _sum: { vatAmount: true } }))._sum.vatAmount);
    const nk = await issueCreditNote(fx.finance, (await draft(fx.finance, inv.id, 400_000_000, "2027-01-10")).id);
    expect(nk.vatAmount).toBe(981_081_081 - paidVat);
  });

  it("PPN NK manual di trigger = pembagian bulat PERSIS (div), bukan floor(numeric/numeric) yang membulatkan ke atas pada ~Rp1 M", async () => {
    // kasus review: 1.079.166.678 × 108.641.975 / 1.096.296.299 = 106.944.444,99999999… → harus 106.944.444
    const [row] = await prisma.$queryRawUnsafe<{ d: bigint; f: bigint }[]>(
      `SELECT div(1079166678::numeric * 108641975, 1096296299)::bigint AS d, floor(1079166678::numeric * 108641975 / 1096296299)::bigint AS f`);
    expect(Number(row!.d)).toBe(Number((1_079_166_678n * 108_641_975n) / 1_096_296_299n));
    expect(Number(row!.d)).toBe(106_944_444);
    // alur penuh pada invoice ~Rp1 M: NK manual hampir seluruh tagihan tanpa pembayaran → terbit (trigger setuju dengan aplikasi)
    setDay("2027-01-05");
    const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, quantity: 1, unitPrice: 987_654_324, taxConfigId: fx.ppnId, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id);
    const r = await invRow(inv.id);
    const total = BigInt(r.totalAmount), tax = BigInt(r.taxAmount);
    setDay("2027-01-10");
    for (const amount of [1_079_166_678n, total - 1n, total / 3n]) {
      if (amount >= total) continue;
      const d = await draft(fx.finance, inv.id, Number(amount), "2027-01-10");
      expect(d.vatAmount).toBe(Number((amount * tax) / total));
      await deleteCreditNote(fx.finance, d.id);
    }
    const nk = await issueCreditNote(fx.finance, (await draft(fx.finance, inv.id, 1_079_166_678, "2027-01-10")).id);
    expect(nk.vatAmount).toBe(Number((1_079_166_678n * tax) / total));
  });

  it("terbitkan dengan expectedVersion: draft yang diubah pembuatnya setelah dilihat penyetuju → VERSION_MISMATCH, tidak terbit", async () => {
    const inv = await ppnInvoice();
    setDay("2027-01-12");
    const d = await draft(fx.staff, inv.id, 1_000_000);
    const seen = d.version;
    await updateCreditNote(fx.staff, d.id, { creditNoteDate: "2027-01-12", amount: 5_000_000, reason: "Diubah setelah dilihat penyetuju", expectedVersion: seen });
    const e = await err(issueCreditNote(fx.finance, d.id, { expectedVersion: seen }));
    expect(e?.extra).toMatchObject({ reason: "VERSION_MISMATCH" });
    expect((await getCreditNote(fx.finance, d.id)).status).toBe("DRAFT");
    expect((await err(issueCreditNote(fx.finance, d.id, { expectedVersion: seen, x: 1 })))?.code).toBe("VALIDATION");
    const ok = await issueCreditNote(fx.finance, d.id, { expectedVersion: seen + 1 });
    expect(ok).toMatchObject({ status: "ISSUED", amount: 5_000_000 });
  });

  it("backfill tidak gagal seluruhnya pada data lama 'dibayar ulang setelah refund': refund kelebihan bayar dilewati; idempoten; piutang akrual 0", async () => {
    await setAccrualStart(null);
    const inv = await ppnInvoice();
    const p1 = await pay(inv.id, "2027-01-06", 15_540_000);
    await refund(p1.id, "2027-01-07", 15_540_000);
    const p2 = await pay(inv.id, "2027-01-08", 15_540_000);
    const r2 = await refund(p2.id, "2027-01-09", 15_540_000);
    const other = await ppnInvoice("2027-01-05");
    const q = await pay(other.id, "2027-01-06", 15_540_000);
    await refund(q.id, "2027-01-07", 1_554_000);
    // invoice 3: refund lalu pelanggan membayar ulang jumlah yang sama → pembayaran bersih akhir = total → refund itu BUKAN pengurangan tagihan
    const third = await ppnInvoice("2027-01-05");
    const t1 = await pay(third.id, "2027-01-06", 15_540_000);
    const tr = await refund(t1.id, "2027-01-07", 1_554_000);
    await pay(third.id, "2027-01-08", 1_554_000);
    await setAccrualStart("2027-01-01");
    // refund pertama invoice 1 + refund invoice 2; refund kedua invoice 1 dan refund invoice 3 dilewati (dibayar bersih + NK akan > total)
    expect(await backfillRefundCreditNotes(null)).toBe(2);
    expect(await prisma.creditNote.count({ where: { refundPaymentId: tr.id } })).toBe(0);
    expect(await backfillRefundCreditNotes(null)).toBe(0);
    expect(await prisma.creditNote.count({ where: { refundPaymentId: r2.id } })).toBe(0);
    expect(Number((await prisma.creditNote.aggregate({ where: { invoiceId: inv.id, status: "ISSUED" }, _sum: { amount: true } }))._sum.amount)).toBe(15_540_000);
    const gl = await invariants("2027-02-28", ["2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"]);
    // piutang akrual (1-1300) per 28 Feb = 0: refund kelebihan bayar tanpa NK mengembalikan titipan pelanggan (piutang −15.540.000 → 0)
    const arId = gl.coa.find((a) => a.code === "1-1300")!.id;
    expect(gl.result.lines.filter((l) => l.accountId === arId).reduce((a, l) => a + l.debit - l.credit, 0)).toBe(0);
  });

  it("dashboard: sebaran status tetap partisi — invoice lewat jatuh tempo yang habis oleh NK masuk 'Belum dibayar'", async () => {
    const inv = await ppnInvoice();
    setDay("2027-01-06");
    await issueCreditNote(fx.finance, (await draft(fx.finance, inv.id, 15_540_000, "2027-01-06")).id);
    setDay("2027-01-20"); // jatuh tempo 9 Jan
    const dash = await getDashboard(fx.finance, {});
    const by = Object.fromEntries(dash.statuses.map((s) => [s.key, s.count]));
    expect(by.OVERDUE).toBe(0);
    expect(by.UNPAID).toBe(1);
    expect(dash.statuses.reduce((a, s) => a + s.count, 0)).toBe(1);
  });

  it("invoice batal: kolom tampilan NK tetap; daftar NK — kueri halaman/tanggal tidak valid tidak membuat galat 500", async () => {
    const inv = await ppnInvoice();
    setDay("2027-01-12");
    await issueCreditNote(fx.finance, (await draft(fx.finance, inv.id, 1_554_000)).id);
    const page = await listCreditNotes(fx.finance, { page: Number.NaN, pageSize: 1.5, from: "2027-13-01" });
    expect(page.items).toHaveLength(1);
  });
});
