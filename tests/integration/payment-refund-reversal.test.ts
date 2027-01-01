import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, accrualAppliesTo, withoutCreditNoteGate, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { listPayments, recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { createStatement, finalizeStatement, getStatementWorkspace, matchLine, reopenStatement, unmatchLine } from "@/server/services/bank-reconciliation";
import { getAccountLedger, getIncomeStatement } from "@/server/services/finance-statements";
import { getJournalBook } from "@/server/services/finance-ledger";
import { getVatSummary, getWithholdingRegister } from "@/server/services/finance-tax";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * (1) BALIKKAN REFUND yang salah catat: baris REFUND_REVERSAL = cermin persis refund (bertanggal hari ini, tepat satu kali) → refund neto pembayaran turun,
 *     sisa tagihan/PPN/PPh pulih, pembayaran dapat di-refund lagi dengan nilai yang benar.
 * (2) REFUND KHUSUS PPh: bukti potong dibatalkan pelanggan tanpa uang keluar (amount 0, PPh negatif); tidak menyentuh kas/bank.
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
  const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: `${YEAR}-01-01`, periodEnd: TODAY, openingBalance: 10_000_000, closingBalance: 10_000_000 + sum, label: "uji pembalikan refund", csv: { text: csv } });
  const w = await getStatementWorkspace(fx.finance, st.id);
  return { st, lines: w.lines.map((x) => x.id) };
}
const ppnLines = () => [{ productId: fx.productId, description: "Biaya Diklat & Uji Kompetensi", quantity: 7, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: fx.ppnId }];
const invoice = async (extra: Record<string, unknown> = {}) => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: `${YEAR}-01-02`, ...extra }))).id);
const pay = (invoiceId: string, over: Record<string, unknown> = {}) => recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate: OLD, amount: 14_000_000, method: "Transfer", reference: "IN-001", requestKey: randomUUID(), ...over });
const refund = (paymentId: string, over: Record<string, unknown> = {}) =>
  refundPayment(fx.finance, paymentId, { amount: 14_000_000, cashAccountId: fx.bankAcctId, refundDate: TODAY, method: "Transfer", reason: "Program dibatalkan pelanggan", requestKey: randomUUID(), ...over }, { requireKey: true });
const undo = (id: string, reason = "Refund salah catat (nominal keliru)") => reversePayment(fx.finance, id, { reason });
const inv = (id: string) => prisma.invoice.findUniqueOrThrow({ where: { id } });
const state = async (id: string) => { const i = await inv(id); return { paid: Number(i.paidAmount), balance: Number(i.balanceAmount), pay: i.paymentStatus, status: i.status }; };
const bank = async () => (await listCashAccounts(fx.finance)).find((a) => a.name === "Bank Mandiri")!.balance;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const wh = async () => (await getWithholdingRegister(fx.finance, { from: `${YEAR}-01-01`, to: TODAY })).net;
const vat = async () => (await getVatSummary(fx.finance, { from: `${YEAR}-01-01`, to: TODAY })).liabilityNow;

describe("BALIKKAN REFUND yang salah catat", () => {
  it("refund sebagian lalu dibalik: sisa tagihan, kas, dan refund neto pulih; pembalik = cermin persis, bertanggal hari ini, tercatat di audit", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r = await refund(p.id, { amount: 5_000_000, refundDate: OLD, reference: "R-SALAH" });
    expect(await state(i.id)).toMatchObject({ paid: 9_000_000, balance: 5_000_000, pay: "PARTIALLY_PAID" });
    expect(await bank()).toBe(10_000_000 + 9_000_000);

    const v = await undo(r.id);
    expect(v).toMatchObject({ entryType: "REFUND_REVERSAL", reversesPaymentId: r.id, refundsPaymentId: p.id, amount: 5_000_000, withholdingAmount: 0, vatAmount: 0, cashAccountId: r.cashAccountId });
    expect(v.paymentDate).toBe(TODAY); // bertanggal hari pembalikan (kebijakan pembalik sama dengan pembalikan lain)
    expect(await state(i.id)).toMatchObject({ paid: 14_000_000, balance: 0, pay: "PAID" });
    expect(await bank()).toBe(10_000_000 + 14_000_000);
    // pembayaran asal: refund neto 0, refund ditandai sudah dibalik
    const list = (await listPayments(fx.finance, { invoiceId: i.id })).items;
    expect(list.find((x) => x.id === p.id)).toMatchObject({ refundedAmount: 0, refundedWithholding: 0 });
    expect(list.find((x) => x.id === r.id)).toMatchObject({ reversedByPaymentId: v.id });
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "payment.refund_reverse" } })).reason).toMatch(/nominal keliru/);
    expect(await prisma.payment.count({ where: { entryType: "REVERSAL" } })).toBe(0); // bukan pembalikan pembayaran
  });

  it("sekali saja: pembalikan kedua ditolak; pembalikan atas pembalikan refund / pembalikan pembayaran ditolak; refund asli tidak dapat dibalik lagi", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r = await refund(p.id, { amount: 5_000_000 });
    const v = await undo(r.id);
    expect((await err(undo(r.id)))?.extra).toMatchObject({ reason: "REFUND_ALREADY_REVERSED" });
    expect((await err(undo(v.id)))?.message).toMatch(/Hanya pembayaran atau refund/);
    expect(await prisma.payment.count({ where: { entryType: "REFUND_REVERSAL" } })).toBe(1);
  });

  it("5 pembalikan serentak atas refund yang sama: tepat satu berhasil, saldo pulih sekali", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r = await refund(p.id, { amount: 5_000_000 });
    const rs = await Promise.allSettled([1, 2, 3, 4, 5].map(() => undo(r.id)));
    expect(rs.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await state(i.id)).toMatchObject({ paid: 14_000_000 });
    expect(await bank()).toBe(10_000_000 + 14_000_000);
  });

  it("setelah dibalik, refund yang BENAR dapat dicatat tanpa peringatan 'serupa'; batas refund memakai nilai NETO", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const wrong = await refund(p.id, { reference: "R-1", amount: 14_000_000 }); // salah akun, uang belum benar-benar keluar
    expect((await err(refund(p.id, { reference: "R-1", amount: 14_000_000 })))?.message).toMatch(/sudah di-refund seluruhnya/);
    await undo(wrong.id);
    const right = await refund(p.id, { reference: "R-1", amount: 14_000_000 }); // nominal & referensi sama dengan yang dibalik → tidak dianggap serupa
    expect(right.entryType).toBe("REFUND");
    expect(await state(i.id)).toMatchObject({ paid: 0, balance: 14_000_000 });
    expect((await err(refund(p.id, { reference: "R-2", amount: 1 })))?.message).toMatch(/sudah di-refund seluruhnya/);
    expect(await bank()).toBe(10_000_000);
  });

  it("invoice yang sudah dibatalkan (refund + batalkan sekaligus): refund tidak dapat dibalik", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r = await refund(p.id, { cancelInvoice: { reason: "Program batal total", createReplacement: false } });
    const x = await err(undo(r.id));
    expect(x?.extra).toMatchObject({ reason: "REFUND_INVOICE_NOT_ISSUED" });
    expect(x?.message).toMatch(/draft pengganti/);
    expect(await prisma.payment.count({ where: { entryType: "REFUND_REVERSAL" } })).toBe(0);
  });

  // R6-B1 (U-4): di mode S aktif bayar ulang sesudah refund ≥ S ditolak (nota kredit mengurangi tagihan, K-11/#72) — skenario mustahil sesudah S.
  it.skipIf(accrualAppliesTo(TODAY))("pelanggan sudah membayar ulang setelah refund: pembalikan akan membuat pembayaran melebihi tagihan → ditolak, tidak ada yang berubah", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r = await refund(p.id); // paid 0
    await pay(i.id, { amount: 14_000_000, reference: "IN-ULANG" }); // dibayar ulang penuh
    const x = await err(undo(r.id));
    expect(x?.extra).toMatchObject({ reason: "REFUND_REVERSAL_OVERPAID" });
    expect(x?.message).toMatch(/melebihi tagihan/);
    expect(await state(i.id)).toMatchObject({ paid: 14_000_000, pay: "PAID" });
    expect(await prisma.payment.count({ where: { entryType: "REFUND_REVERSAL" } })).toBe(0);
  });

  it("refund yang sudah dicocokkan ke mutasi bank tidak dibalik langsung (draft & final); setelah dilepas boleh", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r = await refund(p.id, { amount: 3_000_000, reference: "OUT-1" });
    const { st, lines } = await stmt([{ date: OLD, desc: "TRF MASUK", in: 14_000_000 }, { date: TODAY, desc: "TRF KELUAR", out: 3_000_000 }]);
    await matchLine(fx.finance, lines[1]!, { items: [{ type: "PAYMENT", id: r.id }] });
    const d = await err(undo(r.id));
    expect(d?.extra).toMatchObject({ reason: "ITEM_MATCHED_IN_STATEMENT", statementStatus: "DRAFT" });
    expect(d?.message).toMatch(/Refund ini sudah dicocokkan/);
    expect(d?.message).toMatch(/lepaskan pencocokannya/);
    expect(d?.message).not.toMatch(/tombol Refund/); // bukan arahan "gunakan Refund" (ini refund-nya sendiri)
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "PAYMENT", id: p.id }] });
    await finalizeStatement(fx.finance, st.id);
    expect((await err(undo(r.id)))?.extra).toMatchObject({ statementStatus: "FINALIZED" });
    expect((await err(undo(r.id)))?.message).toMatch(/membuka kembali rekonsiliasi/);
    await reopenStatement(fx.finance, st.id, { reason: "Refund salah catat" });
    await unmatchLine(fx.finance, lines[1]!);
    expect((await undo(r.id)).entryType).toBe("REFUND_REVERSAL");
    expect(await prisma.bankMatch.count({ where: { sourceId: r.id } })).toBe(0);
  });

  it("pembayaran boleh dibalik setelah SEMUA refund-nya dibalik (neto 0); selama ada refund berlaku tetap ditolak", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r1 = await refund(p.id, { amount: 2_000_000, reference: "A" });
    const r2 = await refund(p.id, { amount: 3_000_000, reference: "B" });
    expect((await err(undo(p.id)))?.extra).toMatchObject({ reason: "PAYMENT_ALREADY_REFUNDED" });
    await undo(r1.id);
    expect((await err(undo(p.id)))?.extra).toMatchObject({ reason: "PAYMENT_ALREADY_REFUNDED" }); // r2 masih berlaku
    await undo(r2.id);
    expect((await undo(p.id, "Pembayaran ternyata salah invoice")).entryType).toBe("REVERSAL");
    expect(await state(i.id)).toMatchObject({ paid: 0 });
    expect((await err(refund(p.id, { amount: 1, reference: "C" })))?.message).toMatch(/sudah dibalikkan/); // pembayaran yang sudah dibalik tidak dapat di-refund
  });

  it("PPN dan PPh pulih persis; Rekap PPN, register PPh, laba rugi, dan buku jurnal konsisten", async () => {
    const i = await invoice({ lines: ppnLines() });
    const p = await pay(i.id, { amount: 15_000_000, withholdingAmount: 540_000, withholdingRef: "BP-1" });
    expect(await vat()).toBe(1_540_000);
    expect(await wh()).toBe(540_000);
    const r = await refund(p.id, { amount: 6_000_000, withholdingAmount: 200_000, reference: "R-PARSIAL" });
    const afterVat = await vat(), afterWh = await wh();
    expect(afterVat).toBeLessThan(1_540_000);
    expect(afterWh).toBe(340_000);
    const is1 = await getIncomeStatement(fx.finance, { from: `${YEAR}-01-01`, to: TODAY });
    const v = await undo(r.id);
    expect(v.vatAmount).toBe(-r.vatAmount);
    expect(await vat()).toBe(1_540_000);
    expect(await wh()).toBe(540_000);
    const is2 = await getIncomeStatement(fx.finance, { from: `${YEAR}-01-01`, to: TODAY });
    expect(is2.revenue).toBeGreaterThan(is1.revenue);
    expect(is2.revenue).toBe(15_000_000 + 540_000 - 1_540_000); // pendapatan = uang + PPh − PPN, kembali penuh
    const sum = await prisma.payment.aggregate({ where: { invoiceId: i.id }, _sum: { amount: true, withholdingAmount: true, vatAmount: true } });
    expect([Number(sum._sum.amount), Number(sum._sum.withholdingAmount), Number(sum._sum.vatAmount)]).toEqual([15_000_000, 540_000, 1_540_000]);
    const book = await getJournalBook(fx.finance, { from: `${YEAR}-01-01`, to: TODAY, pageSize: 100 });
    expect(book.items.map((j) => j.description).join("|")).toMatch(/Pembalikan refund/);
    expect(book.items.map((j) => j.description).join("|")).toMatch(/Refund pembayaran/);
  });

  it("hanya Finance Manager/Admin; staf ditolak", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const r = await refund(p.id, { amount: 1_000_000 });
    expect((await err(reversePayment(fx.staff, r.id, { reason: "Coba balikkan refund" })))?.code).toBe("FORBIDDEN");
    expect(await prisma.payment.count({ where: { entryType: "REFUND_REVERSAL" } })).toBe(0);
  });

  it("penjaga basis data: pembalikan refund harus cermin persis, menunjuk refund (bukan pembayaran) dan pembayaran asal yang sama; sekali saja; append-only", async () => {
    const i = await invoice();
    const p = await pay(i.id);
    const j = await invoice();
    const q = await pay(j.id, { amount: 1_000_000, reference: "IN-LAIN" }); // pembayaran LAIN (invoice lain) untuk uji penunjuk salah
    const r = await refund(p.id, { amount: 4_000_000 });
    const ins = (o: { of: string; refunds: string; amount: number; wh?: number; vat?: number; acct?: string | null }) =>
      sql(`INSERT INTO payments (id,"invoiceId","entryType","reversesPaymentId","refundsPaymentId","paymentDate",amount,"withholdingAmount","vatAmount",method,reason,"cashAccountId","recordedById")
           VALUES (gen_random_uuid(),'${i.id}','REFUND_REVERSAL','${o.of}','${o.refunds}','${TODAY}',${o.amount},${o.wh ?? 0},${o.vat ?? 0},'Transfer','Uji penjaga',${o.acct === null ? "NULL" : `'${o.acct ?? fx.bankAcctId}'`},'${fx.finance.userId}')`);
    await expect(ins({ of: r.id, refunds: p.id, amount: 3_999_999 })).rejects.toThrow(/sama persis/);
    await expect(ins({ of: r.id, refunds: p.id, amount: 4_000_000, acct: fx.cashAcctId })).rejects.toThrow(/akun kas\/bank yang sama/);
    await expect(ins({ of: r.id, refunds: q.id, amount: 4_000_000 })).rejects.toThrow(/pembayaran yang sama/); // refundsPaymentId ≠ pembayaran milik refund
    await expect(ins({ of: p.id, refunds: p.id, amount: 4_000_000 })).rejects.toThrow(/merujuk refund/); // menunjuk PEMBAYARAN, bukan refund
    await expect(ins({ of: r.id, refunds: p.id, amount: -4_000_000 })).rejects.toThrow(/payments_entry_shape|sama persis/); // harus positif (pemicu mencegat lebih dulu)
    // R6-B1 (U-4): di mode S aktif baris ini (sah di mode biasa) ditolak gerbang nota kredit saat COMMIT; gerbang dimatikan hanya di sini
    // agar yang diuji tetap trigger bentuk/cermin. Mode biasa: tanpa perubahan.
    await withoutCreditNoteGate([TODAY], async () => {
      await ins({ of: r.id, refunds: p.id, amount: 4_000_000 });
      await expect(ins({ of: r.id, refunds: p.id, amount: 4_000_000 })).rejects.toThrow(/already exists|payments_reversesPaymentId_key|unique|duplicate/i); // sekali saja
    });
    const v = await prisma.payment.findFirstOrThrow({ where: { entryType: "REFUND_REVERSAL" } });
    await expect(sql(`UPDATE payments SET amount = 1 WHERE id = '${v.id}'`)).rejects.toThrow();
    await expect(sql(`DELETE FROM payments WHERE id = '${v.id}'`)).rejects.toThrow();
  });

  it("db:reconcile bersih pada data sah (refund + pembalikan + refund ulang); pembalikan refund yang dirusak terdeteksi", async () => {
    const i = await invoice({ lines: ppnLines() });
    const p = await pay(i.id, { amount: 15_000_000, withholdingAmount: 540_000, withholdingRef: "BP-1" });
    const r = await refund(p.id, { amount: 6_000_000, withholdingAmount: 100_000, reference: "R-1" });
    await undo(r.id);
    await refund(p.id, { amount: 6_000_000, withholdingAmount: 100_000, reference: "R-1" });
    const run = (): { code: number; out: string } => {
      try {
        return { code: 0, out: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
      } catch (e) { const x = e as { status?: number; stdout?: string; stderr?: string }; return { code: x.status ?? 99, out: `${x.stdout ?? ""}${x.stderr ?? ""}` }; }
    };
    const clean = run();
    expect(clean.code, clean.out).toBe(0);
    expect(clean.out).toMatch(/Rekonsiliasi bersih/);
    // rusak: pembalikan refund bukan cermin persis (memintas pemicu)
    const j = await invoice();
    const q = await pay(j.id, { amount: 3_000_000, reference: "IN-J" });
    const rj = await refund(q.id, { amount: 1_000_000, reference: "R-J" });
    await sql(`ALTER TABLE payments DISABLE TRIGGER USER`);
    try {
      await sql(`INSERT INTO payments (id,"invoiceId","entryType","reversesPaymentId","refundsPaymentId","paymentDate",amount,"withholdingAmount","vatAmount",method,reason,"cashAccountId","recordedById")
        VALUES (gen_random_uuid(),'${j.id}','REFUND_REVERSAL','${rj.id}','${q.id}','${TODAY}',900000,0,0,'Transfer','Rusak','${fx.bankAcctId}','${fx.finance.userId}')`);
      const bad = run();
      expect(bad.code).not.toBe(0);
      expect(bad.out).toMatch(/pembalikan refund tidak valid/);
    } finally { await sql(`ALTER TABLE payments ENABLE TRIGGER USER`); }
  });
});

describe("REFUND KHUSUS PPh (bukti potong dibatalkan, tanpa uang keluar)", () => {
  const mk = async () => {
    const i = await invoice();
    const p = await pay(i.id, { amount: 13_720_000, withholdingAmount: 280_000, withholdingRef: "BP-2026-1" });
    return { i, p };
  };
  const onlyWh = (paymentId: string, over: Record<string, unknown> = {}) => refund(paymentId, { amount: 0, withholdingAmount: 280_000, method: "Pembatalan bukti potong", reason: "Bukti potong dibatalkan pelanggan", reference: "BATAL-BP-1", ...over });

  it("uang dikembalikan lebih dulu, PPh dibatalkan kemudian → pembayaran aktif Rp0, invoice dapat dibatalkan; kas/bank tidak berubah oleh baris PPh", async () => {
    const { i, p } = await mk();
    await refund(p.id, { amount: 13_720_000, withholdingAmount: 0, reference: "R-UANG" });
    expect(await state(i.id)).toMatchObject({ paid: 280_000, balance: 13_720_000, pay: "PARTIALLY_PAID" });
    expect((await err(cancelInvoice(fx.finance, i.id, { reason: "Program batal", createReplacement: false })))?.message).toMatch(/Refund atau balikkan/);
    const bankBefore = await bank();
    const r = await onlyWh(p.id);
    expect(r).toMatchObject({ entryType: "REFUND", amount: 0, withholdingAmount: -280_000, refundsPaymentId: p.id, cashAccountId: p.cashAccountId });
    expect(await bank()).toBe(bankBefore); // tidak ada uang keluar
    expect(await state(i.id)).toMatchObject({ paid: 0, balance: 14_000_000, pay: "UNPAID" });
    expect(await wh()).toBe(0);
    expect((await cancelInvoice(fx.finance, i.id, { reason: "Program batal", createReplacement: false })).invoice.status).toBe("CANCELLED");
    // laporan: pendapatan dan PPh dipotong kembali 0 (tanda ledger mengikuti nilai terlunasi, bukan hanya uang)
    const is = await getIncomeStatement(fx.finance, { from: `${YEAR}-01-01`, to: TODAY });
    expect(is.revenue).toBe(0);
    expect(is.withheldByCustomers).toBe(0);
  });

  it("tidak tampil sebagai transaksi bank maupun mutasi Buku Kas (tanpa uang); tetap tampil di daftar pembayaran, register PPh, dan buku jurnal", async () => {
    const { i, p } = await mk();
    await refund(p.id, { amount: 13_720_000, reference: "R-UANG" });
    const r = await onlyWh(p.id);
    const { st } = await stmt([{ date: OLD, desc: "TRF MASUK", in: 13_720_000 }, { date: TODAY, desc: "TRF KELUAR", out: 13_720_000 }]);
    const w = await getStatementWorkspace(fx.finance, st.id);
    expect(w.outstanding.map((x) => x.id)).not.toContain(r.id);
    const ledger = await getAccountLedger(fx.finance, { accountId: fx.bankAcctId, from: `${YEAR}-01-01`, to: TODAY });
    expect(ledger.rows.some((x) => /Refund pembayaran/.test(x.description) && x.signed === 0)).toBe(false);
    expect((await listPayments(fx.finance, { invoiceId: i.id, type: "REFUND" })).items.map((x) => x.id)).toContain(r.id);
    const reg = await getWithholdingRegister(fx.finance, { from: `${YEAR}-01-01`, to: TODAY });
    expect(reg.rows.map((x) => x.entryType)).toEqual(["PAYMENT", "REFUND"]);
    expect((await getJournalBook(fx.finance, { from: `${YEAR}-01-01`, to: TODAY, pageSize: 100 })).items.some((j) => /Refund pembayaran/.test(j.description) && j.lines.some((l) => l.code === "1-1400" && l.credit === 280_000))).toBe(true); // kredit pajak (PPh) berkurang
  });

  it("validasi: uang 0 dan PPh 0 ditolak; PPh melebihi sisa ditolak; pembayaran tanpa PPh tidak dapat dibatalkan PPh-nya; sebagian lalu sisanya", async () => {
    const { i, p } = await mk();
    expect((await err(refund(p.id, { amount: 0, withholdingAmount: 0 })))?.fieldErrors).toBeTruthy();
    expect((await err(onlyWh(p.id, { withholdingAmount: 280_001 })))?.message).toMatch(/PPh dipotong yang dibatalkan melebihi sisa/);
    await onlyWh(p.id, { withholdingAmount: 100_000, reference: "B-1" });
    expect(await state(i.id)).toMatchObject({ paid: 13_900_000 });
    await onlyWh(p.id, { withholdingAmount: 180_000, reference: "B-2" });
    expect(await state(i.id)).toMatchObject({ paid: 13_720_000 });
    expect((await err(onlyWh(p.id, { withholdingAmount: 1, reference: "B-3" })))?.message).toMatch(/melebihi sisa/);
    const j = await invoice();
    const q = await pay(j.id, { amount: 1_000_000, reference: "TANPA-PPH" });
    expect((await err(onlyWh(q.id)))?.message).toMatch(/melebihi sisa/);
  });

  it("serupa (PPh dan referensi sama) ditahan; PPh berbeda tidak; akun kas yang dikirim diabaikan (tanpa uang keluar)", async () => {
    const { p } = await mk();
    await onlyWh(p.id, { withholdingAmount: 100_000, reference: "BATAL-1" });
    expect((await err(onlyWh(p.id, { withholdingAmount: 100_000, reference: "batal 1" })))?.code).toBe("DUPLICATE_SUSPECTED");
    const other = await onlyWh(p.id, { withholdingAmount: 90_000, reference: "BATAL-1", cashAccountId: fx.cashAcctId }); // PPh berbeda + akun diabaikan
    expect(other.cashAccountId).toBe(p.cashAccountId);
  });

  it("batalkan invoice dalam langkah yang sama dengan refund PPh terakhir (atomik)", async () => {
    const { i, p } = await mk();
    await refund(p.id, { amount: 13_720_000, reference: "R-UANG" });
    const r = await onlyWh(p.id, { cancelInvoice: { reason: "Program batal total", createReplacement: true } });
    expect(r.invoiceCancelled).toBe(true);
    expect(await state(i.id)).toMatchObject({ status: "CANCELLED", paid: 0 });
    expect(r.replacementId).toBeTruthy();
  });

  it("refund PPh dapat dibalik (salah catat): PPh dan sisa tagihan pulih, PPN ikut; tidak ada pergerakan kas", async () => {
    const i = await invoice({ lines: ppnLines() });
    const p = await pay(i.id, { amount: 15_000_000, withholdingAmount: 540_000, withholdingRef: "BP-9" });
    await refund(p.id, { amount: 15_000_000, reference: "R-UANG" });
    const bankBefore = await bank();
    const r = await refund(p.id, { amount: 0, withholdingAmount: 540_000, method: "Pembatalan bukti potong", reason: "Bukti potong dibatalkan", reference: "B-1" });
    expect(r.vatAmount).toBeLessThan(0); // PPN atas bagian yang dilunasi PPh ikut dibalik
    expect(await vat()).toBe(0);
    expect(await state(i.id)).toMatchObject({ paid: 0 });
    const v = await undo(r.id, "Bukti potong ternyata tidak jadi dibatalkan");
    expect(v).toMatchObject({ entryType: "REFUND_REVERSAL", amount: 0, withholdingAmount: 540_000 });
    expect(await state(i.id)).toMatchObject({ paid: 540_000 });
    expect(await wh()).toBe(540_000);
    expect(await bank()).toBe(bankBefore);
    expect(await vat()).toBe(r.vatAmount * -1); // PPN bagian PPh pulih
  });

  it("penjaga basis data: refund uang 0 + PPh 0 ditolak; uang < 0 tanpa akun ditolak; uang 0 + PPh < 0 tanpa akun diterima", async () => {
    const { i, p } = await mk();
    const ins = (o: { amount: number; wh: number; acct: string | null }) =>
      sql(`INSERT INTO payments (id,"invoiceId","entryType","refundsPaymentId","paymentDate",amount,"withholdingAmount","vatAmount",method,reason,"cashAccountId","recordedById")
           VALUES (gen_random_uuid(),'${i.id}','REFUND','${p.id}','${TODAY}',${o.amount},${o.wh},0,'Pembatalan','Uji penjaga',${o.acct ? `'${o.acct}'` : "NULL"},'${fx.finance.userId}')`);
    await expect(ins({ amount: 0, wh: 0, acct: fx.bankAcctId })).rejects.toThrow(/payments_entry_shape/);
    await expect(ins({ amount: -100, wh: 0, acct: null })).rejects.toThrow(/payments_entry_shape|Akun kas\/bank refund tidak aktif/);
    await expect(ins({ amount: 0, wh: -280_001, acct: null })).rejects.toThrow(/PPh dipotong yang dibatalkan melebihi/);
    // R6-B1 (U-4): di mode S aktif baris ini (sah di mode biasa) ditolak gerbang nota kredit saat COMMIT; gerbang dimatikan hanya di sini
    // agar yang diuji tetap trigger bentuk/cermin. Mode biasa: tanpa perubahan.
    await withoutCreditNoteGate([TODAY], async () => {
      await ins({ amount: 0, wh: -280_000, acct: null });
      await expect(ins({ amount: 0, wh: -1, acct: null })).rejects.toThrow(/PPh dipotong yang dibatalkan melebihi/);
    });
  });
});
