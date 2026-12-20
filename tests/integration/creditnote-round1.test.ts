import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { cancelInvoice, createDraft, getInvoice, issueInvoice, listInvoices } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import {
  cancelCreditNote, createCreditNote, deleteCreditNote, getCreditNote, getInvoiceCreditSummary, issueCreditNote, listCreditNotes,
  recallCreditNote, returnCreditNote, submitCreditNote, updateCreditNote, backfillRefundCreditNotes,
} from "@/server/services/credit-notes";
import { loadAccrualGl } from "@/server/services/accrual-ledger";
import { getRevenueSchedule } from "@/server/services/revenue-plans";
import { runReport } from "@/server/services/reports";
import { getDashboard } from "@/server/services/dashboard";
import { renderCreditNotePdf } from "@/server/pdf/render";
import { checkAccrualInvariants } from "@/lib/accounting/accrual/invariants";
import type { AppError } from "@/server/errors";

/**
 * ═══════════ NOTA KREDIT · PUTARAN 1 — HITUNG TANGAN (docs/RENCANA-AKRUAL.md WP-05) ═══════════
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
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const sqlErr = async (q: string) => ((await sql(q).then(() => null, (e: Error) => e)) as Error | null)?.message ?? "";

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

describe("nota kredit manual — alur, angka, dan tampilan", () => {
  it("staff membuat & mengajukan; penyetuju menerbitkan; nomor NK/2027/0001; PPN kumulatif; paid/balance/status invoice TIDAK berubah", async () => {
    const inv = await ppnInvoice();
    expect(Number((await invRow(inv.id)).totalAmount)).toBe(15_540_000);
    const p = await pay(inv.id, "2027-01-10", 7_770_000);
    expect(p.vatAmount).toBe(770_000);

    setDay("2027-01-12");
    const d = await draft(fx.staff, inv.id, 1_554_000);
    expect(d).toMatchObject({ status: "DRAFT", number: null, amount: 1_554_000, vatAmount: 154_000 });
    expect((await err(issueCreditNote(fx.staff, d.id)))?.code).toBe("FORBIDDEN");
    const sub = await submitCreditNote(fx.staff, d.id);
    expect(sub.status).toBe("SUBMITTED");
    expect((await err(updateCreditNote(fx.staff, d.id, { creditNoteDate: "2027-01-12", amount: 1, reason: "ubah setelah diajukan" })))?.code).toBe("CONFLICT");

    const before = await invRow(inv.id);
    const nk = await issueCreditNote(fx.finance, d.id);
    expect(nk).toMatchObject({ status: "ISSUED", number: "NK/2027/0001", amount: 1_554_000, vatAmount: 154_000, issuedByName: "Finance Uji" });
    const after = await invRow(inv.id);
    expect([after.paidAmount, after.balanceAmount, after.paymentStatus]).toEqual([before.paidAmount, before.balanceAmount, before.paymentStatus]);

    const dto = await getInvoice(fx.finance, inv.id);
    expect(dto).toMatchObject({ creditNoteAmount: 1_554_000, balanceAfterCreditNote: 6_216_000, settledByCreditNote: false });
    const sum = await getInvoiceCreditSummary(fx.finance, inv.id);
    expect(sum).toMatchObject({ creditNoteAmount: 1_554_000, balanceAfterCreditNote: 6_216_000, room: 6_216_000 });
    expect(await prisma.auditLog.count({ where: { entityType: "CreditNote", entityId: d.id } })).toBe(3); // create, submit, issue

    // klik ganda "Terbitkan": yang kedua ditolak, nomor tidak bertambah
    expect((await err(issueCreditNote(fx.finance, d.id)))?.extra).toMatchObject({ reason: "CREDIT_NOTE_ALREADY_ISSUED" });
    expect(await prisma.creditNoteNumberSequence.findUnique({ where: { scopeKey: "2027" } })).toMatchObject({ nextValue: 2 });
    await invariants("2027-01-31", ["2027-01-10", "2027-01-12"]);
  });

  it("batas nota kredit = sisa tagihan setelah nota kredit; pembayaran dibatasi sisa setelah nota kredit; lunas oleh NK → 'Selesai (nota kredit)' keluar dari jatuh tempo", async () => {
    const inv = await ppnInvoice();
    await pay(inv.id, "2027-01-10", 7_770_000);
    setDay("2027-01-12");
    const over = await err(draft(fx.finance, inv.id, 7_770_001));
    expect(over?.code).toBe("VALIDATION");
    expect(over?.message).toMatch(/melebihi sisa tagihan setelah nota kredit \(Rp 7\.770\.000\)/);
    await issueCreditNote(fx.finance, (await draft(fx.finance, inv.id, 1_554_000)).id);

    const tooMuch = await err(pay(inv.id, "2027-01-13", 7_770_000));
    expect(tooMuch?.message).toMatch(/melebihi sisa tagihan setelah nota kredit \(Rp 6\.216\.000\)/);
    const last = await pay(inv.id, "2027-01-13", 6_216_000);
    // PPN pembayaran tidak berubah aturannya (buku kas): ⌊13.986.000 × 1.540.000 / 15.540.000⌋ − 770.000 = 616.000
    expect(last.vatAmount).toBe(616_000);
    const row = await invRow(inv.id);
    expect([Number(row.paidAmount), Number(row.balanceAmount), row.paymentStatus]).toEqual([13_986_000, 1_554_000, "PARTIALLY_PAID"]);
    expect((await err(pay(inv.id, "2027-01-13", 1)))?.extra).toMatchObject({ reason: "SETTLED_BY_CREDIT_NOTE" });

    // lewat jatuh tempo (9 Jan): bukan "jatuh tempo", tetapi "Selesai (nota kredit)"
    setDay("2027-01-20");
    const dto = await getInvoice(fx.finance, inv.id);
    expect(dto).toMatchObject({ isOverdue: false, settledByCreditNote: true, balanceAfterCreditNote: 0 });
    expect((await listInvoices(fx.finance, { paymentStatus: "OVERDUE" })).items).toHaveLength(0);
    const dash = await getDashboard(fx.finance, {});
    expect(dash.overdueCount).toBe(0);
    const rec = await runReport(fx.finance, "receivables", {});
    expect(rec.columns.map((c) => c.label)).toEqual(expect.arrayContaining(["Nota Kredit", "Sisa setelah Nota Kredit"]));
    expect(rec.rows[0]).toMatchObject({ balance: 1_554_000, credited: 1_554_000, afterCredit: 0, aging: "Selesai (nota kredit)" });
    expect((await runReport(fx.finance, "overdue", {})).rows).toHaveLength(0);
    // DB: pembayaran langsung yang melewati batas ditolak saat COMMIT (constraint trigger)
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`INSERT INTO payments (id, "invoiceId", "entryType", "paymentDate", amount, "withholdingAmount", "vatAmount", method, "cashAccountId", "recordedById")
        VALUES (gen_random_uuid(), '${inv.id}', 'PAYMENT', '2027-01-20', 1, 0, 0, 'Transfer', '${fx.bankAcctId}', '${fx.finance.userId}')`);
    })).rejects.toThrow(/Nota kredit: pembayaran melebihi sisa tagihan setelah nota kredit/);
    await invariants("2027-02-28", ["2027-01-10", "2027-01-12", "2027-01-13", "2027-01-20"]);
  });

  it("validasi tanggal & status: < S, < tanggal invoice, masa depan, buku akrual belum aktif, invoice draft/batal", async () => {
    const inv = await ppnInvoice("2027-01-05");
    setDay("2027-01-12");
    expect((await err(draft(fx.finance, inv.id, 1000, "2027-01-04")))?.message).toMatch(/sebelum tanggal invoice/);
    expect((await err(draft(fx.finance, inv.id, 1000, "2027-01-13")))?.message).toMatch(/masa depan/);
    await setAccrualStart("2027-01-10");
    expect((await err(draft(fx.finance, inv.id, 1000, "2027-01-09")))?.message).toMatch(/sebelum buku akrual dimulai/);
    await setAccrualStart(null);
    expect((await err(draft(fx.finance, inv.id, 1000)))?.extra).toMatchObject({ reason: "ACCRUAL_NOT_STARTED" });
    await setAccrualStart("2027-01-01");
    const dr = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2027-01-12" }));
    expect((await err(draft(fx.finance, dr.id, 1000)))?.message).toMatch(/sudah diterbitkan/);
    // requestKey: kirim ulang isi sama → draft yang sama; isi berbeda → ditolak
    const key = randomUUID();
    const a = await draft(fx.finance, inv.id, 1000, "2027-01-12", { requestKey: key });
    const b = await draft(fx.finance, inv.id, 1000, "2027-01-12", { requestKey: key });
    expect(b).toMatchObject({ id: a.id, replayed: true });
    expect((await err(draft(fx.finance, inv.id, 2000, "2027-01-12", { requestKey: key })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect(await prisma.creditNote.count()).toBe(1);
  });

  it("matriks peran: staff buat/ajukan/tarik draft miliknya; staff lain tidak melihatnya; hanya Admin/FM yang mengembalikan/menerbitkan/membatalkan", async () => {
    const inv = await ppnInvoice();
    setDay("2027-01-12");
    const d = await draft(fx.staff, inv.id, 1_000_000);
    expect((await err(updateCreditNote(fx.staff2, d.id, { creditNoteDate: "2027-01-12", amount: 5, reason: "punya orang lain" })))?.code).toBe("NOT_FOUND");
    expect((await err(deleteCreditNote(fx.staff2, d.id)))?.code).toBe("NOT_FOUND");
    expect((await updateCreditNote(fx.staff, d.id, { creditNoteDate: "2027-01-12", amount: 1_110_000, reason: "Potongan harga revisi", expectedVersion: 1 })).amount).toBe(1_110_000);
    expect((await err(updateCreditNote(fx.staff, d.id, { creditNoteDate: "2027-01-12", amount: 5, reason: "versi lama", expectedVersion: 1 })))?.extra).toMatchObject({ reason: "VERSION_MISMATCH" });
    await submitCreditNote(fx.staff, d.id);
    expect((await recallCreditNote(fx.staff, d.id)).status).toBe("DRAFT");
    await submitCreditNote(fx.staff, d.id);
    expect((await err(returnCreditNote(fx.staff, d.id, { reason: "staff tidak boleh" })))?.code).toBe("FORBIDDEN");
    const back = await returnCreditNote(fx.finance, d.id, { reason: "Lampirkan daftar hadir peserta" });
    expect(back).toMatchObject({ status: "DRAFT", returnReason: "Lampirkan daftar hadir peserta", returnedByName: "Finance Uji" });
    const nk = await issueCreditNote(fx.admin, d.id); // admin boleh menerbitkan langsung dari DRAFT
    expect(nk.number).toBe("NK/2027/0001");
    expect((await err(cancelCreditNote(fx.staff, nk.id, { reason: "staff tidak boleh" })))?.code).toBe("FORBIDDEN");
    expect((await err(deleteCreditNote(fx.finance, nk.id)))?.message).toMatch(/Hanya draft/);
    // semua peran yang melihat invoice dapat membaca nota kredit
    expect((await getCreditNote(fx.staff2, nk.id)).number).toBe("NK/2027/0001");
    expect((await listCreditNotes(fx.staff, {})).total).toBe(1);
  });
});

describe("pembatalan nota kredit manual & pembatalan invoice", () => {
  it("batal = jurnal balik bertanggal hari pembatalan; aslinya tetap di buku; sisa setelah NK naik kembali", async () => {
    const inv = await ppnInvoice();
    setDay("2027-01-12");
    const nk = await issueCreditNote(fx.finance, (await draft(fx.finance, inv.id, 1_554_000)).id);
    setDay("2027-01-25");
    const c = await cancelCreditNote(fx.finance, nk.id, { reason: "Peserta ternyata hadir" });
    expect(c).toMatchObject({ status: "CANCELLED", cancelDate: "2027-01-25", cancelReason: "Peserta ternyata hadir", number: "NK/2027/0001" });
    expect((await getInvoice(fx.finance, inv.id))).toMatchObject({ creditNoteAmount: 0, balanceAfterCreditNote: 15_540_000 });
    expect((await err(cancelCreditNote(fx.finance, nk.id, { reason: "kedua kali" })))?.message).toMatch(/sudah dibatalkan/);
    const gl = await invariants("2027-02-28", ["2027-01-12", "2027-01-25"]);
    const cnLines = gl.result.lines.filter((l) => l.source === "CREDIT_NOTE");
    expect(cnLines.filter((l) => l.sourceId === nk.id).every((l) => l.date === "2027-01-12")).toBe(true);
    expect(cnLines.filter((l) => l.sourceId === `${nk.id}:batal`).every((l) => l.date === "2027-01-25")).toBe(true);
    // jadwal pendapatan: NK lalu NK dibatalkan; dikurangi bersih 0
    const sched = await getRevenueSchedule(fx.finance, inv.id);
    expect(sched!.totals.reduced).toBe(0);
  });

  it("batal invoice setelah nota kredit: R5 hanya membalik sisa; NK tetap terbit, tidak dapat dibatalkan lagi", async () => {
    const inv = await ppnInvoice();
    setDay("2027-01-12");
    const nk = await issueCreditNote(fx.finance, (await draft(fx.finance, inv.id, 1_554_000)).id);
    setDay("2027-01-14");
    await cancelInvoice(fx.finance, inv.id, { reason: "Program dibatalkan pelanggan" });
    const gl = await invariants("2027-01-31", ["2027-01-12", "2027-01-14"]);
    const r5 = gl.result.lines.filter((l) => l.source === "INVOICE_CANCEL" && l.sourceId === inv.id);
    expect(r5.filter((l) => l.credit > 0).reduce((a, l) => a + l.credit, 0)).toBe(15_540_000 - 1_554_000); // Cr 1-1300 sisa piutang
    expect((await err(cancelCreditNote(fx.finance, nk.id, { reason: "invoice sudah batal" })))?.message).toMatch(/sudah dibatalkan/);
    expect((await err(draft(fx.finance, inv.id, 1000)))?.message).toMatch(/dibatalkan/);
  });
});

describe("refund ↔ nota kredit otomatis (satu transaksi)", () => {
  it("refund penuh membuat NK terbit (cermin refund); angka kas refund tidak berubah; pembalikan refund membatalkannya", async () => {
    const inv = await ppnInvoice();
    const p = await pay(inv.id, "2027-01-10", 15_540_000);
    expect(p.vatAmount).toBe(1_540_000);
    const r = await refund(p.id, "2027-01-15", 15_540_000);
    expect(r).toMatchObject({ entryType: "REFUND", amount: -15_540_000, vatAmount: -1_540_000, creditNoteNumber: "NK/2027/0001" });
    const nk = await prisma.creditNote.findUniqueOrThrow({ where: { refundPaymentId: r.id } });
    expect(nk).toMatchObject({ status: "ISSUED", amount: 15_540_000n, vatAmount: 1_540_000n, reason: "Peserta batal ikut program" });
    expect(nk.creditNoteDate.toISOString().slice(0, 10)).toBe("2027-01-15");
    const row = await invRow(inv.id);
    expect([Number(row.paidAmount), Number(row.balanceAmount), row.paymentStatus]).toEqual([0, 15_540_000, "UNPAID"]);
    expect(await getInvoice(fx.finance, inv.id)).toMatchObject({ settledByCreditNote: true, balanceAfterCreditNote: 0 });
    // nota kredit refund tidak dapat dibatalkan langsung
    expect((await err(cancelCreditNote(fx.finance, nk.id, { reason: "langsung" })))?.extra).toMatchObject({ reason: "CREDIT_NOTE_FROM_REFUND" });
    await invariants("2027-01-31", ["2027-01-10", "2027-01-15"]);

    setDay("2027-01-18");
    const rev = await reversePayment(fx.finance, r.id, { reason: "Refund salah catat, transfer belum dilakukan" });
    expect(rev).toMatchObject({ entryType: "REFUND_REVERSAL", creditNoteNumber: "NK/2027/0001" });
    const nk2 = await prisma.creditNote.findUniqueOrThrow({ where: { id: nk.id } });
    expect(nk2).toMatchObject({ status: "CANCELLED", cancelPaymentId: rev.id });
    expect(nk2.cancelDate!.toISOString().slice(0, 10)).toBe("2027-01-18");
    expect(await getInvoice(fx.finance, inv.id)).toMatchObject({ creditNoteAmount: 0, settledByCreditNote: false, paymentStatus: "PAID" });
    await invariants("2027-02-28", ["2027-01-10", "2027-01-15", "2027-01-18"]);
  });

  it("refund sebagian berulang → satu NK per refund; refund + batalkan invoice dalam satu langkah", async () => {
    const inv = await ppnInvoice();
    const p = await pay(inv.id, "2027-01-10", 15_540_000);
    const r1 = await refund(p.id, "2027-01-15", 5_000_000);
    const r2 = await refund(p.id, "2027-01-16", 5_000_000, { reference: "REF-2" });
    // PPN refund (payments.ts, tidak berubah): kumulatif ⌊1.540.000 × 5.000.000 × 2 + 15.540.000⌋/(2 × 15.540.000) = 495.495 lalu 990.991 − 495.495 = 495.496
    expect([r1.vatAmount, r2.vatAmount]).toEqual([-495_495, -495_496]);
    const nks = await prisma.creditNote.findMany({ where: { invoiceId: inv.id }, orderBy: { numberSeq: "asc" } });
    expect(nks.map((n) => [n.number, Number(n.amount), Number(n.vatAmount)])).toEqual([["NK/2027/0001", 5_000_000, 495_495], ["NK/2027/0002", 5_000_000, 495_496]]);
    const r3 = await refund(p.id, "2027-01-17", 5_540_000, { reference: "REF-3", cancelInvoice: { reason: "Program dibatalkan" } });
    expect(r3).toMatchObject({ invoiceCancelled: true, creditNoteNumber: "NK/2027/0003" });
    expect((await invRow(inv.id)).status).toBe("CANCELLED");
    expect(await prisma.creditNote.aggregate({ where: { invoiceId: inv.id, status: "ISSUED" }, _sum: { amount: true, vatAmount: true } })).toMatchObject({ _sum: { amount: 15_540_000n, vatAmount: 1_540_000n } });
    const gl = await invariants("2027-01-31", ["2027-01-10", "2027-01-15", "2027-01-16", "2027-01-17"]);
    expect(gl.result.lines.filter((l) => l.source === "INVOICE_CANCEL" && l.sourceId === inv.id)).toHaveLength(0); // piutang 0 → R5 tanpa baris
  });

  it("refund sebelum buku akrual dimulai atau sebelum tanggal invoice → tanpa nota kredit; backfill idempoten membuat NK yang tertinggal", async () => {
    const inv = await ppnInvoice();
    const p = await pay(inv.id, "2027-01-10", 15_540_000);
    await setAccrualStart("2027-02-01"); // refund 15 Jan < S
    const r = await refund(p.id, "2027-01-15", 1_000_000);
    expect(r.creditNoteNumber).toBeNull();
    expect(await prisma.creditNote.count()).toBe(0);
    // S dimajukan (mis. wizard saldo awal): backfill membuat NK yang tertinggal, sekali saja
    await setAccrualStart("2027-01-01");
    expect(await backfillRefundCreditNotes(fx.admin)).toBe(1);
    expect(await backfillRefundCreditNotes(fx.admin)).toBe(0);
    const nk = await prisma.creditNote.findFirstOrThrow({ where: { refundPaymentId: r.id } });
    expect(nk).toMatchObject({ status: "ISSUED", amount: 1_000_000n, number: "NK/2027/0001" });
  });
});

describe("pagar database (SQL langsung)", () => {
  it("terbit/batal hanya lewat aturan: insert ISSUED manual, ubah nilai terbit, hapus terbit, batalkan NK refund tanpa pembalikan — semua ditolak", async () => {
    const inv = await ppnInvoice();
    const p = await pay(inv.id, "2027-01-10", 15_540_000);
    const r = await refund(p.id, "2027-01-15", 1_000_000);
    const nk = await prisma.creditNote.findFirstOrThrow({ where: { refundPaymentId: r.id } });
    expect(await sqlErr(`INSERT INTO credit_notes (id, "invoiceId", "creditNoteDate", amount, "vatAmount", reason, status, number, "createdById", "updatedAt", "issuedAt", "issuedById")
      VALUES (gen_random_uuid(), '${inv.id}', '2027-01-15', 10, 0, 'langsung terbit', 'ISSUED', 'NK/2027/9999', '${fx.finance.userId}', now(), now(), '${fx.finance.userId}')`)).toMatch(/harus berstatus DRAFT/);
    expect(await sqlErr(`UPDATE credit_notes SET amount = 1 WHERE id = '${nk.id}'`)).toMatch(/isi tidak boleh diubah/);
    expect(await sqlErr(`UPDATE credit_notes SET "vatAmount" = 0 WHERE id = '${nk.id}'`)).toMatch(/nomor\/nilai\/riwayat tidak boleh diubah/);
    expect(await sqlErr(`DELETE FROM credit_notes WHERE id = '${nk.id}'`)).toMatch(/tidak boleh dihapus/);
    expect(await sqlErr(`UPDATE credit_notes SET status = 'CANCELLED', "cancelDate" = '2027-01-15', "cancelledAt" = now(), "cancelledById" = '${fx.finance.userId}', "cancelReason" = 'x' WHERE id = '${nk.id}'`))
      .toMatch(/hanya batal bersama pembalikan refund-nya/);
    expect(await sqlErr(`UPDATE credit_notes SET status = 'DRAFT' WHERE id = '${nk.id}'`)).toMatch(/tidak diizinkan/);
    // NK manual melebihi total invoice lewat SQL: draft boleh dibuat, tetapi terbit ditolak
    await sql(`INSERT INTO credit_notes (id, "invoiceId", "creditNoteDate", amount, "vatAmount", reason, status, "createdById", "updatedAt")
      VALUES ('00000000-0000-4000-8000-0000000000aa', '${inv.id}', '2027-01-15', 2000000, 0, 'melebihi sisa', 'DRAFT', '${fx.finance.userId}', now())`);
    expect(await sqlErr(`UPDATE credit_notes SET status = 'ISSUED', number = 'NK/2027/0099', "numberScope" = '2027', "numberSeq" = 99, "issuedAt" = now(), "issuedById" = '${fx.finance.userId}' WHERE id = '00000000-0000-4000-8000-0000000000aa'`))
      .toMatch(/melebihi sisa tagihan setelah nota kredit/);
    // REFUND tanpa NK (melewati aplikasi) ditolak saat COMMIT
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`INSERT INTO payments (id, "invoiceId", "entryType", "refundsPaymentId", "paymentDate", amount, "withholdingAmount", "vatAmount", method, reason, "cashAccountId", "recordedById")
        VALUES (gen_random_uuid(), '${inv.id}', 'REFUND', '${p.id}', '2027-01-15', -1000, 0, 0, 'Transfer', 'refund tanpa nk', '${fx.bankAcctId}', '${fx.finance.userId}')`);
    })).rejects.toThrow(/Nota kredit wajib dibuat bersama refund/);
  });

  it("dua penyetuju menerbitkan dua NK bersamaan yang jumlahnya melebihi sisa: satu terbit, satu ditolak; nomor tanpa lubang", async () => {
    const inv = await ppnInvoice();
    await pay(inv.id, "2027-01-10", 7_770_000);
    setDay("2027-01-12");
    const a = await draft(fx.finance, inv.id, 5_000_000);
    const b = await draft(fx.admin, inv.id, 5_000_000);
    const res = await Promise.allSettled([issueCreditNote(fx.finance, a.id), issueCreditNote(fx.admin, b.id)]);
    expect(res.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(((res.find((x) => x.status === "rejected") as PromiseRejectedResult).reason as Error).message).toMatch(/melebihi sisa tagihan setelah nota kredit/);
    expect((await prisma.creditNote.findMany({ where: { status: "ISSUED" } })).map((n) => n.number)).toEqual(["NK/2027/0001"]);
    expect(await prisma.creditNoteNumberSequence.findUnique({ where: { scopeKey: "2027" } })).toMatchObject({ nextValue: 2 });
  });
});

describe("PDF nota kredit", () => {
  it("draft berwatermark tanpa nomor; terbit bernomor; batal berwatermark DIBATALKAN", async () => {
    const inv = await ppnInvoice();
    setDay("2027-01-12");
    const d = await draft(fx.staff, inv.id, 1_554_000);
    const pd = await renderCreditNotePdf(fx.finance, d.id);
    expect(pd.buffer.subarray(0, 4).toString()).toBe("%PDF");
    expect(pd.doc).toMatchObject({ status: "DRAFT", number: null });
    expect(pd.doc.data).toMatchObject({ watermark: "DRAFT", approved: false, meta: { number: "DRAFT" } });
    expect(pd.doc.data.company.stamp).toBeNull();
    expect(pd.doc.filename).toMatch(/^NotaKredit_DRAFT_/);
    const nk = await issueCreditNote(fx.finance, d.id);
    const pi = await renderCreditNotePdf(fx.finance, nk.id);
    expect(pi.doc.data).toMatchObject({ watermark: null, approved: true, meta: { number: "NK/2027/0001", invoiceNumber: inv.number }, amount: "Rp. 1.554.000,-" }); // gaya rupiah dari displaySnapshot invoice (REFERENCE)
    expect(pi.doc.data.summary.map((s) => [s.label, s.value])).toEqual([["Nilai sebelum PPN", "Rp. 1.400.000,-"], ["PPN", "Rp. 154.000,-"], ["Total Nota Kredit", "Rp. 1.554.000,-"]]);
    expect(pi.doc.data.inword).toMatch(/satu juta lima ratus lima puluh empat ribu/i);
    expect(pi.doc.filename).toBe("NotaKredit_NK-2027-0001_CV_Bima_Satria_Jaya.pdf");
    setDay("2027-01-20");
    await cancelCreditNote(fx.finance, nk.id, { reason: "Salah input" });
    expect((await renderCreditNotePdf(fx.finance, nk.id)).doc.data.watermark).toBe("DIBATALKAN");
  });
});
