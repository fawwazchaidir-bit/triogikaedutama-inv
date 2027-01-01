import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, makeProof, accrualAppliesTo, withoutCreditNoteGate, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { getPaymentByRequestKey, listPayments, recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { autoMatchStatement, createStatement, finalizeStatement, getStatementWorkspace, matchLine } from "@/server/services/bank-reconciliation";
import { getCashFlow, getIncomeStatement } from "@/server/services/finance-statements";
import { getVatSummary, getWithholdingRegister } from "@/server/services/finance-tax";
import { createEntry } from "@/server/services/cash-entries";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * REFUND pembayaran invoice (uang dikembalikan kepada pelanggan). Skenario pengguna: invoice Rp14.000.000 lunas, pembayaran masuk sudah dicocokkan dengan
 * mutasi bank, program batal dan Rp14.000.000 dikembalikan lewat bank. Refund = SATU baris ledger negatif terhubung ke pembayaran asal; uang keluar hanya
 * tercatat sekali; pencocokan pembayaran masuk tetap menjadi riwayat; refund-nya yang dicocokkan ke mutasi pengembalian.
 */
const TODAY = todayIso("Asia/Jakarta");
const YEAR = testYear(TODAY);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const OLD = addDays(TODAY, -10) < `${YEAR}-01-02` ? `${YEAR}-01-02` : addDays(TODAY, -10);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: `${YEAR}-01-01` });
});
afterAll(async () => { await prisma.$disconnect(); });

const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const rp = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
type L = { date: string; desc: string; ref?: string; out?: number; in?: number };
async function stmt(lines: L[]) {
  const sum = lines.reduce((s, l) => s + (l.in ?? 0) - (l.out ?? 0), 0);
  const csv = `Tanggal;Keterangan;Referensi;Debet;Kredit\n${lines.map((l) => `${dmy(l.date)};${l.desc};${l.ref ?? ""};${l.out ? rp(l.out) : ""};${l.in ? rp(l.in) : ""}`).join("\n")}\n`;
  const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: `${YEAR}-01-01`, periodEnd: TODAY, openingBalance: 10_000_000, closingBalance: 10_000_000 + sum, label: "uji refund", csv: { text: csv } });
  const w = await getStatementWorkspace(fx.finance, st.id);
  return { st, lines: w.lines.map((x) => x.id) };
}
const ws = (id: string) => getStatementWorkspace(fx.finance, id);

const ppnLines = (fx2: Fixtures) => [{ productId: fx2.productId, description: "Biaya Diklat & Uji Kompetensi", quantity: 7, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: fx2.ppnId }];
const invoice = async (extra: Record<string, unknown> = {}) => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: `${YEAR}-01-02`, ...extra }))).id);
const pay = (invoiceId: string, over: Record<string, unknown> = {}) => recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate: OLD, amount: 14_000_000, method: "Transfer", reference: "IN-001", requestKey: randomUUID(), ...over });
const refund = (paymentId: string, over: Record<string, unknown> = {}) =>
  refundPayment(fx.finance, paymentId, { amount: 14_000_000, cashAccountId: fx.bankAcctId, refundDate: TODAY, method: "Transfer", reason: "Program dibatalkan pelanggan", requestKey: randomUUID(), ...over }, { requireKey: true });
const inv = (id: string) => prisma.invoice.findUniqueOrThrow({ where: { id } });
const rows = (invoiceId: string) => prisma.payment.findMany({ where: { invoiceId }, orderBy: { createdAt: "asc" } });
const bank = async () => (await listCashAccounts(fx.finance)).find((a) => a.name === "Bank Mandiri")!.balance;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const state = async (id: string) => { const i = await inv(id); return { paid: Number(i.paidAmount), balance: Number(i.balanceAmount), pay: i.paymentStatus, status: i.status }; };

describe("SKENARIO PENGGUNA — Rp14.000.000 lunas, tercocok bank, program batal, refund penuh lewat bank", () => {
  it("refund terhubung ke invoice & pembayaran asal; pencocokan masuk tetap; uang keluar sekali; refund dicocokkan ke mutasi pengembalian; invoice dapat dibatalkan", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    expect(await state(i.id)).toMatchObject({ paid: 14_000_000, balance: 0, pay: "PAID" });
    const { st, lines } = await stmt([{ date: OLD, desc: "TRF MASUK CV BIMA", ref: "IN-001", in: 14_000_000 }, { date: TODAY, desc: "TRF KELUAR PENGEMBALIAN", ref: "OUT-REF-1", out: 14_000_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "PAYMENT", id: p.id }] });
    expect(await bank()).toBe(10_000_000 + 14_000_000);

    // Akar masalah semula: pembalikan ditolak (sudah tercocok) dan pengeluaran biasa tidak menyentuh invoice. Pesan sekarang menunjuk Refund.
    const rev = await err(reversePayment(fx.finance, p.id, { reason: "Program batal" }));
    expect(rev?.extra).toMatchObject({ reason: "ITEM_MATCHED_IN_STATEMENT", sourceType: "PAYMENT" });
    expect(rev?.message).toMatch(/tombol Refund/);

    const r = await refund(p.id, { reference: "OUT-REF-1" });
    // — terhubung ke invoice & pembayaran asal
    expect(r).toMatchObject({ entryType: "REFUND", refundsPaymentId: p.id, invoiceId: i.id, amount: -14_000_000, withholdingAmount: 0, vatAmount: 0, cashAccountId: fx.bankAcctId });
    expect(r.reason).toMatch(/dibatalkan/);
    // — sisa tagihan muncul kembali (kewajiban pelanggan tetap ada sampai invoice dibatalkan)
    expect(await state(i.id)).toMatchObject({ paid: 0, balance: 14_000_000, pay: "UNPAID", status: "ISSUED" });
    // — pembayaran asal tidak dibalik; pencocokannya dengan mutasi masuk tetap menjadi riwayat
    const all = await rows(i.id);
    expect(all.map((x) => x.entryType)).toEqual(["PAYMENT", "REFUND"]);
    expect(await prisma.payment.count({ where: { entryType: "REVERSAL" } })).toBe(0);
    expect(await prisma.bankMatch.count({ where: { sourceType: "PAYMENT", sourceId: p.id } })).toBe(1);
    // — uang keluar tercatat SEKALI: tidak ada entri kas, saldo bank turun sekali
    expect(await prisma.cashEntry.count()).toBe(0);
    expect(await bank()).toBe(10_000_000);
    const cf = await getCashFlow(fx.finance, { from: `${YEAR}-01-01`, to: TODAY });
    expect(cf.operating.invoiceReceipts).toBe(0); // +14.000.000 − 14.000.000
    expect(cf.ending).toBe(10_000_000 + 1_000_000);
    // — refund muncul sebagai transaksi buku bernilai negatif dan dicocokkan ke mutasi keluar
    const w0 = await ws(st.id);
    const item = w0.outstanding.find((x) => x.type === "PAYMENT" && x.id === r.id)!;
    expect(item).toMatchObject({ amount: -14_000_000 });
    expect(item.label).toMatch(/^Refund pembayaran invoice/);
    expect((await autoMatchStatement(fx.finance, st.id)).matched).toBe(1);
    const w1 = await ws(st.id);
    expect(w1.summary).toMatchObject({ unmatchedLines: 0, difference: 0, canFinalize: true });
    expect(w1.lines[1]!.matches[0]).toMatchObject({ itemKey: `PAYMENT:${r.id}`, amount: -14_000_000 });
    await finalizeStatement(fx.finance, st.id);
    // — program dibatalkan: invoice sekarang dapat dibatalkan (pembayaran aktif = 0); riwayat tetap utuh
    const c = await cancelInvoice(fx.finance, i.id, { reason: "Program dibatalkan pelanggan", createReplacement: false });
    expect(c.invoice.status).toBe("CANCELLED");
    expect(await rows(i.id)).toHaveLength(2);
    // — setelah pembatalan, laba rugi bersih (pendapatan 14jt − refund 14jt)
    const is = await getIncomeStatement(fx.finance, { from: `${YEAR}-01-01`, to: TODAY });
    expect(is.revenue).toBe(0);
    expect(is.vatCollected).toBe(0);
  });

  it("cara lama (pengeluaran biasa + pembalikan) tetap TIDAK menyentuh invoice — alasan refund harus lewat ledger pembayaran", async () => {
    const i = await invoice();
    await pay(i.id);
    await createEntry(fx.finance, { entryDate: TODAY, cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["6-1800"]!, amount: 14_000_000, description: "Pengembalian dana", proofFileId: await makeProof(fx.finance) });
    expect(await prisma.cashEntry.count({ where: { entryType: "ENTRY" } })).toBe(1);
    expect(await state(i.id)).toMatchObject({ paid: 14_000_000, pay: "PAID" }); // invoice tidak berubah oleh pengeluaran biasa
    expect((await err(cancelInvoice(fx.finance, i.id, { reason: "Program batal", createReplacement: false })))?.message).toMatch(/Refund atau balikkan/);
  });

  it("batalkan invoice dalam LANGKAH YANG SAMA dengan refund penuh (opsional draft pengganti) — atomik", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r = await refund(p.id, { cancelInvoice: { reason: "Program batal, dana dikembalikan penuh", createReplacement: true } });
    expect(r.invoiceCancelled).toBe(true);
    expect(r.replacementId).toBeTruthy();
    expect(await state(i.id)).toMatchObject({ paid: 0, status: "CANCELLED" });
    const draft = await prisma.invoice.findUniqueOrThrow({ where: { id: r.replacementId! } });
    expect(draft.status).toBe("DRAFT");
    expect(await prisma.auditLog.count({ where: { action: "payment.refund" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "invoice.cancel" } })).toBe(1);
  });

  it("minta batalkan invoice tetapi refund belum mengosongkan pembayaran → ditolak dan SELURUH transaksi dibatalkan (tidak ada refund tersisa)", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const x = await err(refund(p.id, { amount: 5_000_000, cancelInvoice: { reason: "Program batal sebagian", createReplacement: false } }));
    expect(x?.extra).toMatchObject({ reason: "REFUND_INVOICE_NOT_CLEARED" });
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(0);
    expect(await state(i.id)).toMatchObject({ paid: 14_000_000, status: "ISSUED" });
  });

  it("staf (tanpa izin payment:reverse) tidak dapat me-refund", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const x = await err(refundPayment(fx.staff, p.id, { amount: 1_000_000, cashAccountId: fx.bankAcctId, refundDate: TODAY, method: "Transfer", reason: "Uji izin refund", requestKey: randomUUID() }));
    expect(x?.code).toBe("FORBIDDEN");
  });
});

describe("REFUND SEBAGIAN & berulang", () => {
  it("sebagian → sisa tagihan muncul sebesar refund; refund kedua menghabiskan; berikutnya ditolak", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    await refund(p.id, { amount: 5_000_000, reference: "R-1" });
    expect(await state(i.id)).toMatchObject({ paid: 9_000_000, balance: 5_000_000, pay: "PARTIALLY_PAID" });
    expect(await bank()).toBe(10_000_000 + 9_000_000);
    await refund(p.id, { amount: 9_000_000, reference: "R-2" });
    expect(await state(i.id)).toMatchObject({ paid: 0, balance: 14_000_000, pay: "UNPAID" });
    expect((await err(refund(p.id, { amount: 1, reference: "R-3" })))?.message).toMatch(/sudah di-refund seluruhnya/);
    const dto = (await listPayments(fx.finance, { invoiceId: i.id })).items.find((x) => x.id === p.id)!;
    expect(dto).toMatchObject({ refundedAmount: 14_000_000 });
  });

  it("melebihi sisa yang dapat di-refund ditolak (kumulatif), termasuk setelah refund sebagian", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    expect((await err(refund(p.id, { amount: 14_000_001 })))?.message).toMatch(/melebihi uang yang dapat dikembalikan/);
    await refund(p.id, { amount: 5_000_000, reference: "R-1" });
    expect((await err(refund(p.id, { amount: 9_000_001, reference: "R-2" })))?.extra).toBeUndefined();
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(1);
  });

  it("refund dari pembayaran yang sama tidak dapat melebihi pembayaran itu meski invoice punya pembayaran lain (cap per pembayaran, bukan per invoice)", async () => {
    const i = await invoice();
    const p1 = await pay(i.id, { amount: 4_000_000, reference: "IN-A" });
    await pay(i.id, { amount: 10_000_000, reference: "IN-B" });
    expect((await err(refund(p1.id, { amount: 5_000_000 })))?.message).toMatch(/melebihi uang yang dapat dikembalikan/);
    await refund(p1.id, { amount: 4_000_000 });
    expect(await state(i.id)).toMatchObject({ paid: 10_000_000, balance: 4_000_000, pay: "PARTIALLY_PAID" });
  });

  it("pembayaran yang sudah di-refund tidak dapat dibalikkan; pembayaran yang sudah dibalikkan tidak dapat di-refund; refund bukan sasaran refund", async () => {
    const i = await invoice();
    const p = await pay(i.id, { amount: 6_000_000, reference: "IN-A" });
    const q = await pay(i.id, { amount: 8_000_000, reference: "IN-B" });
    const r = await refund(p.id, { amount: 1_000_000 });
    expect((await err(reversePayment(fx.finance, p.id, { reason: "Salah catat" })))?.extra).toMatchObject({ reason: "PAYMENT_ALREADY_REFUNDED" });
    await reversePayment(fx.finance, q.id, { reason: "Salah catat pembayaran kedua" });
    expect((await err(refund(q.id, { amount: 1_000_000, reference: "R-Q" })))?.message).toMatch(/sudah dibalikkan/);
    expect((await err(refund(r.id, { amount: 1, reference: "R-R" })))?.message).toMatch(/Hanya pembayaran/);
    expect((await reversePayment(fx.finance, r.id, { reason: "Salah refund" })).entryType).toBe("REFUND_REVERSAL"); // refund yang salah catat dapat dibalik (lihat payment-refund-reversal.test.ts)
  });

  it("tanggal: tidak boleh di masa depan atau mendahului pembayaran asal; buku yang ditutup menolak", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    expect((await err(refund(p.id, { refundDate: addDays(TODAY, 1) })))?.extra).toBeUndefined();
    expect((await err(refund(p.id, { refundDate: addDays(TODAY, 1) })))?.message).toMatch(/masa depan/);
    expect((await err(refund(p.id, { refundDate: addDays(OLD, -1) })))?.message).toMatch(/mendahului tanggal pembayaran asal/);
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(0);
  });

  it("akun refund WAJIB dipilih (tidak ada default diam-diam) tetapi tidak harus sama dengan akun pembayaran asal; akun tidak aktif/tidak ada ditolak; pembayaran lama tanpa akun tetap bisa di-refund dengan akun terpilih", async () => {
    const i = await invoice();
    const p = await pay(i.id, { amount: 3_000_000 });
    const kas0 = (await listCashAccounts(fx.finance)).find((a) => a.name === "Kas Kecil")!.balance;
    await refund(p.id, { amount: 1_000_000, cashAccountId: fx.cashAcctId, method: "Tunai" });
    expect((await listCashAccounts(fx.finance)).find((a) => a.name === "Kas Kecil")!.balance).toBe(kas0 - 1_000_000);
    expect((await err(refund(p.id, { amount: 1_000_000, cashAccountId: randomUUID(), reference: "X" })))?.message).toMatch(/tidak ditemukan/);
    // pembayaran lama tanpa akun kas
    await sql(`ALTER TABLE payments DISABLE TRIGGER USER`);
    await sql(`UPDATE payments SET "cashAccountId" = NULL WHERE id = '${p.id}'`);
    await sql(`ALTER TABLE payments ENABLE TRIGGER USER`);
    const j = await invoice();
    const q = await pay(j.id, { amount: 2_000_000, reference: "IN-Q" });
    await sql(`ALTER TABLE payments DISABLE TRIGGER USER`);
    await sql(`UPDATE payments SET "cashAccountId" = NULL WHERE id = '${q.id}'`);
    await sql(`ALTER TABLE payments ENABLE TRIGGER USER`);
    expect((await err(refund(q.id, { amount: 500_000, reference: "R-Q", cashAccountId: undefined })))?.message).toMatch(/Pilih akun kas\/bank untuk refund \(wajib\)/);
    expect((await err(refund(q.id, { amount: 500_000, reference: "R-Q", cashAccountId: null })))?.message).toMatch(/Pilih akun kas\/bank untuk refund \(wajib\)/);
    expect((await refund(q.id, { amount: 500_000, reference: "R-Q", cashAccountId: fx.bankAcctId })).cashAccountId).toBe(fx.bankAcctId);
  });

  it("refund uang tanpa akun ditolak untuk pembayaran BERAKUN juga (akun asal hanya saran di layar, tidak dipakai diam-diam)", async () => {
    const i = await invoice();
    const p = await pay(i.id, { amount: 3_000_000 });
    const e = await err(refund(p.id, { amount: 1_000_000, cashAccountId: undefined }));
    expect(e?.code).toBe("VALIDATION");
    expect(e?.message).toMatch(/Pilih akun kas\/bank untuk refund \(wajib\)/);
    expect((await prisma.payment.count({ where: { refundsPaymentId: p.id } }))).toBe(0);
  });

  it("tanggal refund sebelum saldo awal akun ditolak; tepat pada tanggal saldo awal wajib konfirmasi (confirmOpeningDate)", async () => {
    const i = await invoice();
    const p = await pay(i.id, { amount: 3_000_000 });
    // refund tidak boleh mendahului pembayaran asal; geser saldo awal akun kas ke hari ini agar pengujian tanggal saldo awal terjangkau
    await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`);
    await sql(`UPDATE cash_accounts SET "openingDate" = '${TODAY}' WHERE id = '${fx.cashAcctId}'`);
    await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
    try {
      const need = await err(refund(p.id, { amount: 500_000, cashAccountId: fx.cashAcctId, method: "Tunai", reference: "R-OPEN" }));
      expect(need?.code).toBe("CONFLICT");
      expect(need?.extra).toMatchObject({ reason: "OPENING_DATE_CONFIRM_REQUIRED" });
      const ok = await refund(p.id, { amount: 500_000, cashAccountId: fx.cashAcctId, method: "Tunai", reference: "R-OPEN", confirmOpeningDate: true });
      expect(ok.entryType).toBe("REFUND");
      // sebelum saldo awal: tidak ada tombol timpa
      await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`);
      await sql(`UPDATE cash_accounts SET "openingDate" = '${addDays(TODAY, 1)}' WHERE id = '${fx.cashAcctId}'`);
      await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
      const before = await err(refund(p.id, { amount: 500_000, cashAccountId: fx.cashAcctId, method: "Tunai", reference: "R-PRE", confirmOpeningDate: true }));
      expect(before?.code).toBe("VALIDATION");
      expect(before?.message).toMatch(/saldo awal/i);
    } finally {
      await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`);
      await sql(`UPDATE cash_accounts SET "openingDate" = '${YEAR}-01-01' WHERE id = '${fx.cashAcctId}'`);
      await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
    }
  });
});

describe("REFUND dengan PPh dipotong pelanggan", () => {
  const mk = async () => {
    const i = await invoice();
    const p = await pay(i.id, { amount: 13_720_000, withholdingAmount: 280_000, withholdingRef: "BP-2026-1" });
    expect(await state(i.id)).toMatchObject({ paid: 14_000_000, balance: 0, pay: "PAID" });
    return { i, p };
  };
  const wh = async () => (await getWithholdingRegister(fx.finance, { from: `${YEAR}-01-01`, to: TODAY })).net;

  it("refund PENUH termasuk PPh (program batal): pembayaran aktif 0, register PPh neto 0, invoice dapat dibatalkan; uang keluar hanya yang benar-benar dibayar", async () => {
    const { i, p } = await mk();
    expect(await wh()).toBe(280_000);
    const r = await refund(p.id, { amount: 13_720_000, withholdingAmount: 280_000 });
    expect(r).toMatchObject({ amount: -13_720_000, withholdingAmount: -280_000 });
    expect(await state(i.id)).toMatchObject({ paid: 0, balance: 14_000_000, pay: "UNPAID" });
    expect(await wh()).toBe(0);
    expect(await bank()).toBe(10_000_000); // +13,72jt masuk, −13,72jt keluar
    const reg = await getWithholdingRegister(fx.finance, { from: `${YEAR}-01-01`, to: TODAY });
    expect(reg.rows.map((x) => x.entryType)).toEqual(["PAYMENT", "REFUND"]);
    expect(reg.missingRef).toBe(0); // refund tidak dihitung sebagai "belum ada bukti potong"
    expect((await cancelInvoice(fx.finance, i.id, { reason: "Program batal", createReplacement: false })).invoice.status).toBe("CANCELLED");
  });

  it("refund uang saja (PPh tidak dibatalkan): PPh tetap melunasi sebagian invoice, sisa tagihan = uang yang dikembalikan; invoice belum dapat dibatalkan", async () => {
    const { i, p } = await mk();
    await refund(p.id, { amount: 13_720_000, withholdingAmount: 0 });
    expect(await state(i.id)).toMatchObject({ paid: 280_000, balance: 13_720_000, pay: "PARTIALLY_PAID" });
    expect(await wh()).toBe(280_000);
    expect((await err(cancelInvoice(fx.finance, i.id, { reason: "Program batal", createReplacement: false })))?.message).toMatch(/Refund atau balikkan/);
  });

  it("refund sebagian dengan PPh proporsional, lalu sisanya; PPh melebihi sisa ditolak", async () => {
    const { i, p } = await mk();
    expect((await err(refund(p.id, { amount: 1_000_000, withholdingAmount: 280_001 })))?.message).toMatch(/PPh dipotong yang dibatalkan melebihi sisa/);
    await refund(p.id, { amount: 6_860_000, withholdingAmount: 140_000, reference: "R-1" });
    expect(await state(i.id)).toMatchObject({ paid: 7_000_000, balance: 7_000_000, pay: "PARTIALLY_PAID" });
    expect(await wh()).toBe(140_000);
    await refund(p.id, { amount: 6_860_000, withholdingAmount: 140_000, reference: "R-2" });
    expect(await state(i.id)).toMatchObject({ paid: 0, pay: "UNPAID" });
    expect(await wh()).toBe(0);
    expect((await err(refund(p.id, { amount: 1, reference: "R-3" })))?.message).toMatch(/sudah di-refund seluruhnya/);
  });
});

describe("REFUND dengan PPN (dibalik proporsional, pas pada refund terakhir)", () => {
  const mk = async () => {
    const i = await invoice({ lines: ppnLines(fx) });
    expect(Number(i.amounts.total)).toBe(15_540_000);
    const p = await pay(i.id, { amount: 15_540_000 });
    expect(p.vatAmount).toBe(1_540_000);
    return { i, p };
  };
  const vat = async () => (await getVatSummary(fx.finance, { from: `${YEAR}-01-01`, to: TODAY })).liabilityNow;

  it("sebagian lalu sisanya: PPN keluaran berkurang proporsional; total PPN refund = PPN pembayaran asal (tanpa sisa pembulatan)", async () => {
    const { i, p } = await mk();
    expect(await vat()).toBe(1_540_000);
    const r1 = await refund(p.id, { amount: 5_000_000, reference: "R-1" });
    expect(r1.vatAmount).toBe(-495_495); // round(1.540.000 × 5.000.000 / 15.540.000)
    expect(await vat()).toBe(1_540_000 - 495_495);
    const r2 = await refund(p.id, { amount: 10_540_000, reference: "R-2" });
    expect(r2.vatAmount).toBe(-(1_540_000 - 495_495));
    expect(await vat()).toBe(0);
    expect(await state(i.id)).toMatchObject({ paid: 0, balance: 15_540_000 });
    const sum = await prisma.payment.aggregate({ where: { invoiceId: i.id }, _sum: { vatAmount: true, amount: true } });
    expect(Number(sum._sum.vatAmount)).toBe(0);
    expect(Number(sum._sum.amount)).toBe(0);
  });

  // R6-B1 (U-4): di mode S aktif refund ≥ S membuat nota kredit yang mengurangi tagihan, sehingga bayar ulang ditolak (K-11/#72) —
  // skenario ini mustahil sesudah S; perilaku sesudah S dicakup creditnote-round1.test.ts.
  it.skipIf(accrualAppliesTo(TODAY))("setelah refund, pembayaran baru atas invoice yang sama memakai PPN yang tersisa (jumlah PPN invoice lunas = PPN invoice)", async () => {
    const { i, p } = await mk();
    await refund(p.id, { amount: 5_000_000 });
    const again = await pay(i.id, { amount: 5_000_000, reference: "IN-ULANG" }); // melunasi kembali
    expect(await state(i.id)).toMatchObject({ paid: 15_540_000, pay: "PAID" });
    const sum = await prisma.payment.aggregate({ where: { invoiceId: i.id }, _sum: { vatAmount: true } });
    expect(Number(sum._sum.vatAmount)).toBe(1_540_000);
    expect(again.vatAmount).toBe(495_495);
  });
});

describe("REFUND anti-ganda: ID permintaan + refund serupa", () => {
  it("klik ganda / respons hilang: ID sama + isi sama = refund yang sama (replayed), saldo & invoice berubah SEKALI; pemulihan lewat ID", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const body = { amount: 5_000_000, cashAccountId: fx.bankAcctId, refundDate: TODAY, method: "Transfer", reason: "Program batal sebagian", requestKey: randomUUID() };
    const a = await refundPayment(fx.finance, p.id, body, { requireKey: true });
    const b = await refundPayment(fx.finance, p.id, body, { requireKey: true });
    expect((a as { replayed?: boolean }).replayed).toBeUndefined();
    expect((b as { replayed?: boolean }).replayed).toBe(true);
    expect(b.id).toBe(a.id);
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(1);
    expect(await state(i.id)).toMatchObject({ paid: 9_000_000 });
    expect(await bank()).toBe(10_000_000 + 9_000_000);
    expect(await prisma.auditLog.count({ where: { action: "payment.refund" } })).toBe(1);
    const rec = await getPaymentByRequestKey(fx.finance, body.requestKey);
    expect(rec).toMatchObject({ id: a.id, entryType: "REFUND", amount: -5_000_000 });
    expect(await getPaymentByRequestKey(fx.finance, randomUUID())).toBeNull();
  });

  it("refund terakhir yang membatalkan invoice lalu diulang: refund asli ditemukan (bukan 'invoice batal')", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const body = { amount: 14_000_000, cashAccountId: fx.bankAcctId, refundDate: TODAY, method: "Transfer", reason: "Program batal total", requestKey: randomUUID(), cancelInvoice: { reason: "Program batal total", createReplacement: false } };
    const a = await refundPayment(fx.finance, p.id, body, { requireKey: true });
    const b = await refundPayment(fx.finance, p.id, body, { requireKey: true });
    expect(a.invoiceCancelled).toBe(true);
    expect((b as { replayed?: boolean }).replayed).toBe(true);
    expect(b.id).toBe(a.id);
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(1);
  });

  it("ID sama dengan isi berbeda (nominal/tanggal/akun/alasan), pembayaran lain, atau pengguna lain → REQUEST_KEY_MISMATCH; tidak ada refund baru", async () => {
    const i = await invoice();
    const p = await pay(i.id, { amount: 10_000_000, reference: "IN-A" });
    const q = await pay(i.id, { amount: 4_000_000, reference: "IN-B" });
    const body = { amount: 1_000_000, cashAccountId: fx.bankAcctId, refundDate: TODAY, method: "Transfer", reason: "Program batal sebagian", requestKey: randomUUID() };
    await refundPayment(fx.finance, p.id, body);
    for (const over of [{ amount: 1_100_000 }, { refundDate: OLD }, { reason: "Alasan lain yang berbeda" }, { cashAccountId: fx.cashAcctId }, { method: "Tunai" }]) {
      expect((await err(refundPayment(fx.finance, p.id, { ...body, ...over })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    }
    expect((await err(refundPayment(fx.finance, q.id, body)))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" }); // pembayaran berbeda
    expect((await err(refundPayment(fx.admin, p.id, body)))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" }); // pengguna lain
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(1);
  });

  it("ID permintaan wajib pada jalur UI/API; ID yang dipakai pembayaran/refund tidak dapat dipakai silang", async () => {
    const i = await invoice();
    const p = await pay(i.id, { amount: 10_000_000, reference: "IN-A" });
    expect((await err(refundPayment(fx.finance, p.id, { amount: 1_000_000, cashAccountId: fx.bankAcctId, refundDate: TODAY, method: "Transfer", reason: "Uji ID wajib" }, { requireKey: true })))?.message).toMatch(/ID permintaan wajib/);
    const key = randomUUID();
    await refundPayment(fx.finance, p.id, { amount: 1_000_000, cashAccountId: fx.bankAcctId, refundDate: TODAY, method: "Transfer", reason: "Uji pakai silang", requestKey: key });
    expect((await err(recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: i.id, paymentDate: OLD, amount: 1_000_000, method: "Transfer", requestKey: key })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
  });

  it("refund SERUPA (nominal sama + referensi sama, atau tanggal sama tanpa referensi) → DUPLICATE_SUSPECTED; dilanjutkan hanya dengan konfirmasi + alasan", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    await refund(p.id, { amount: 3_000_000, reference: "TRX-REF 77" });
    const dup = await err(refund(p.id, { amount: 3_000_000, reference: "trx ref-77" })); // referensi dinormalisasi
    expect(dup?.code).toBe("DUPLICATE_SUSPECTED");
    expect((dup?.extra as { similar: { amount: number } }).similar.amount).toBe(3_000_000);
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(1);
    expect((await err(refund(p.id, { amount: 3_000_000, reference: "trx ref-77", confirmDuplicate: true })))?.message).toMatch(/Alasan refund terpisah/);
    const ok = await refund(p.id, { amount: 3_000_000, reference: "trx ref-77", confirmDuplicate: true, duplicateReason: "Refund tahap kedua nominal sama" });
    expect(ok.entryType).toBe("REFUND");
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(2);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: ok.id } })).duplicateOverrideReason).toBe("Refund tahap kedua nominal sama");
    // nominal berbeda atau referensi berbeda bukan duplikat
    expect((await refund(p.id, { amount: 1_000_000, reference: "TRX-REF 77" })).entryType).toBe("REFUND");
    expect((await refund(p.id, { amount: 3_000_000, reference: "REF-LAIN-01" })).entryType).toBe("REFUND");
  });

  it("tanpa referensi: refund bernominal sama pada tanggal yang sama dianggap serupa; tanggal berbeda tidak", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    await refund(p.id, { amount: 2_000_000, refundDate: TODAY });
    expect((await err(refund(p.id, { amount: 2_000_000, refundDate: TODAY })))?.code).toBe("DUPLICATE_SUSPECTED");
    expect((await refund(p.id, { amount: 2_000_000, refundDate: OLD })).entryType).toBe("REFUND"); // tanggal berbeda → bukan duplikat
  });

  it("refund serentak (ID berbeda): hanya satu yang berhasil menghabiskan pembayaran; refund lain ditolak; saldo tidak ganda", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const results = await Promise.allSettled([1, 2, 3, 4].map((n) => refund(p.id, { reference: `PAR-${n}`, refundDate: n % 2 ? TODAY : OLD })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(1);
    expect(await state(i.id)).toMatchObject({ paid: 0 });
    expect(await bank()).toBe(10_000_000);
  });

  it("ID sama dikirim serentak 5×: tepat satu refund, sisanya replay", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const body = { amount: 2_000_000, cashAccountId: fx.bankAcctId, refundDate: TODAY, method: "Transfer", reason: "Uji kirim serentak", requestKey: randomUUID() };
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => refundPayment(fx.finance, p.id, body, { requireKey: true })));
    expect(new Set(rs.map((r) => r.id)).size).toBe(1);
    expect(rs.filter((r) => (r as { replayed?: boolean }).replayed)).toHaveLength(4);
    expect(await state(i.id)).toMatchObject({ paid: 12_000_000 });
  });

  it("refund vs pembalikan serentak atas pembayaran yang sama: tepat satu menang; keadaan akhir konsisten", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const [a, b] = await Promise.allSettled([refund(p.id, { amount: 14_000_000 }), reversePayment(fx.finance, p.id, { reason: "Salah catat pembayaran" })]);
    expect([a.status, b.status].filter((s) => s === "fulfilled")).toHaveLength(1);
    const types = (await rows(i.id)).map((r) => r.entryType).sort();
    expect(types).toHaveLength(2);
    expect(types[0]).toBe("PAYMENT");
    expect(["REFUND", "REVERSAL"]).toContain(types[1]);
    expect(await state(i.id)).toMatchObject({ paid: 0 });
  });
});

describe("REFUND — penjaga basis data (memintas aplikasi)", () => {
  const ins = (o: { invoiceId: string; of: string | null; amount: number; wh?: number; vat?: number; type?: string; reason?: string | null; date?: string }) =>
    sql(`INSERT INTO payments (id,"invoiceId","entryType","refundsPaymentId","paymentDate",amount,"withholdingAmount","vatAmount",method,reason,"cashAccountId","recordedById")
         VALUES (gen_random_uuid(),'${o.invoiceId}','${o.type ?? "REFUND"}',${o.of ? `'${o.of}'` : "NULL"},'${o.date ?? TODAY}',${o.amount},${o.wh ?? 0},${o.vat ?? 0},'Transfer',${o.reason === null ? "NULL" : `'${o.reason ?? "Uji penjaga"}'`},'${fx.bankAcctId}','${fx.finance.userId}')`);

  it("bentuk baris REFUND dijaga: nominal harus negatif, wajib menunjuk pembayaran asal & beralasan; PAYMENT/REVERSAL tidak boleh menunjuk refund", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    await expect(ins({ invoiceId: i.id, of: p.id, amount: 100 })).rejects.toThrow(/payments_entry_shape/);
    await expect(ins({ invoiceId: i.id, of: null, amount: -100 })).rejects.toThrow(/payments_entry_shape|Refund harus merujuk/);
    await expect(ins({ invoiceId: i.id, of: p.id, amount: -100, reason: null })).rejects.toThrow(/payments_entry_shape/);
    await expect(ins({ invoiceId: i.id, of: p.id, amount: -100, wh: 50 })).rejects.toThrow(/payments_entry_shape/);
    await expect(ins({ invoiceId: i.id, of: p.id, amount: 100, type: "PAYMENT" })).rejects.toThrow(/payments_entry_shape/);
    expect(await prisma.payment.count({ where: { entryType: "REFUND" } })).toBe(0);
  });

  it("jumlah refund tidak dapat melebihi pembayaran asal (kumulatif) — walau aplikasi dilewati", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    // R6-B1 (U-4): di mode S aktif REFUND lewat SQL tanpa nota kredit ditolak gerbang nota kredit saat COMMIT; gerbang itu dimatikan
    // hanya di sini agar yang diuji tetap trigger batas kumulatif. Mode biasa: tanpa perubahan.
    await withoutCreditNoteGate([TODAY], async () => {
      await ins({ invoiceId: i.id, of: p.id, amount: -9_000_000 });
      await expect(ins({ invoiceId: i.id, of: p.id, amount: -5_000_001 })).rejects.toThrow(/melebihi/);
      await ins({ invoiceId: i.id, of: p.id, amount: -5_000_000 });
      await expect(ins({ invoiceId: i.id, of: p.id, amount: -1 })).rejects.toThrow(/melebihi/);
    });
  });

  it("refund harus menunjuk PEMBAYARAN pada invoice yang sama, tidak sebelum tanggalnya, dan bukan yang sudah dibalik", async () => {
    const i = await invoice();
    const j = await invoice();
    const p = await pay(i.id, { amount: 5_000_000, reference: "IN-A" });
    const q = await pay(j.id, { amount: 5_000_000, reference: "IN-B" });
    await expect(ins({ invoiceId: j.id, of: p.id, amount: -100 })).rejects.toThrow(/invoice yang sama/);
    await expect(ins({ invoiceId: i.id, of: p.id, amount: -100, date: addDays(OLD, -1) })).rejects.toThrow(/mendahului/);
    await reversePayment(fx.finance, q.id, { reason: "Salah catat pembayaran" });
    await expect(ins({ invoiceId: j.id, of: q.id, amount: -100 })).rejects.toThrow(/sudah dibalik/);
    const rev = (await rows(j.id)).find((r) => r.entryType === "REVERSAL")!;
    await expect(ins({ invoiceId: j.id, of: rev.id, amount: -100 })).rejects.toThrow(/pembayaran/);
  });

  it("pembalikan atas pembayaran yang sudah di-refund ditolak basis data; baris refund tidak dapat diubah/dihapus", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r = await refund(p.id, { amount: 1_000_000 });
    await expect(sql(`INSERT INTO payments (id,"invoiceId","entryType","reversesPaymentId","paymentDate",amount,"withholdingAmount","vatAmount",method,reason,"cashAccountId","recordedById")
      VALUES (gen_random_uuid(),'${i.id}','REVERSAL','${p.id}','${TODAY}',-14000000,0,0,'Transfer','Uji penjaga','${fx.bankAcctId}','${fx.finance.userId}')`)).rejects.toThrow(/refund/i);
    await expect(sql(`UPDATE payments SET amount = -1 WHERE id = '${r.id}'`)).rejects.toThrow();
    await expect(sql(`DELETE FROM payments WHERE id = '${r.id}'`)).rejects.toThrow();
  });
});

describe("REFUND — laporan, PDF, rekonsiliasi (db:reconcile)", () => {
  it("laporan 'Pembayaran' memuat jenis Refund bertanda negatif", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    await refund(p.id, { amount: 2_000_000 });
    const list = await listPayments(fx.finance, { type: "REFUND" });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ entryType: "REFUND", amount: -2_000_000, refundsPaymentId: p.id });
    expect((await listPayments(fx.finance, { type: "PAYMENT" })).items).toHaveLength(1);
  });

  const runReconcile = (): { code: number; out: string } => {
    try {
      const out = execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { code: 0, out };
    } catch (e) {
      const x = e as { status?: number; stdout?: string; stderr?: string };
      return { code: x.status ?? 99, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
    }
  };

  it("data refund yang sah → rekonsiliasi bersih; refund yang dirusak lewat SQL (memintas pemicu) → terdeteksi", async () => {
    const i = await invoice({ lines: ppnLines(fx) });
    const p = await pay(i.id, { amount: 15_000_000, withholdingAmount: 540_000, withholdingRef: "BP-1" });
    await refund(p.id, { amount: 5_000_000, withholdingAmount: 100_000, reference: "R-1" });
    const clean = runReconcile();
    expect(clean.code, clean.out).toBe(0);
    expect(clean.out).toMatch(/Rekonsiliasi bersih/);

    await sql(`ALTER TABLE payments DISABLE TRIGGER USER`);
    try {
      await sql(`INSERT INTO payments (id,"invoiceId","entryType","refundsPaymentId","paymentDate",amount,"withholdingAmount","vatAmount",method,reason,"cashAccountId","recordedById")
        VALUES (gen_random_uuid(),'${i.id}','REFUND','${p.id}','${TODAY}',-11000000,0,0,'Transfer','Rusak','${fx.bankAcctId}','${fx.finance.userId}')`);
      const bad = runReconcile();
      expect(bad.code).not.toBe(0);
      expect(bad.out).toMatch(/refund NETO melebihi pembayaran asal/);
    } finally {
      await sql(`ALTER TABLE payments ENABLE TRIGGER USER`);
    }
  });
});
