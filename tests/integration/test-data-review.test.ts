import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { env } from "@/server/env";
import { todayIso } from "@/lib/format";
import { legacyPayment, resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { reversePayment } from "@/server/services/payments";
import { createEntry } from "@/server/services/cash-entries";
import { buildAllocationPreview, listPaymentChecks, loadPaymentChecks, summarizeChecks } from "@/server/services/payment-checks";
import { getTestDataStatus, markPaymentAsTestData, reopenTestDataReview } from "@/server/services/test-data-review";
import { getCashFlow, getFinanceWarnings, getIncomeStatement } from "@/server/services/finance-statements";
import { getBalanceSheet, getTrialBalance } from "@/server/services/finance-ledger";
import { getVatSummary, getWithholdingRegister } from "@/server/services/finance-tax";
import { TEST_DATA_CONFIRMATION, evaluateTestDataEligibility, type TestDataFacts } from "@/lib/accounting/test-data-review";

/**
 * PENANDAAN "DATA UJI — SUDAH DIPERIKSA" (kasus invoice 00434 – Nila Assyifa CONTOH): pembayaran Rp2.000.000 tanggal 7 Nov, dibalik −Rp2.000.000 pada hari yang sama,
 * invoice dibatalkan "CONTOH SAJA", tidak ada uang bergerak, tetapi tanpa akun sehingga terus tampil "perlu tindakan". Yang dibuktikan:
 *  1. tandai → keluar dari daftar perlu tindakan (hanya yang benar-benar tertutup berkurang), fakta tetap terlihat; 2. tampil di "Sudah ditinjau" dengan alasan/pengguna/waktu;
 *  3. SEBELUM vs SESUDAH: tidak ada tabel pembukuan yang berubah dan semua laporan identik; 4. invoice dibatalkan atau pembayaran terbalik SAJA bukan data uji otomatis;
 *  5. ditolak bila syarat tidak terpenuhi (pembalik berakun, refund aktif, pencocokan bank); 6. flag lain tetap perlu tindakan; 7. izin; 8. klik ganda / buka kembali / konsistensi
 *  dengan db:audit-payments; 9. keputusan yang syaratnya berubah tidak diam-diam dianggap selesai. Migrasi + pagar DB diuji langsung (tanpa service).
 */
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
});
afterAll(async () => { await prisma.$disconnect(); });

const TODAY = () => todayIso(env().APP_TIMEZONE);
const sqlWithoutTriggers = async (tables: string[], fn: () => Promise<unknown>) => {
  for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  try { await fn(); } finally { for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} ENABLE TRIGGER USER`); }
};
const rejected = async (p: Promise<unknown>): Promise<AppError> => {
  try { await p; } catch (e) { if (e instanceof AppError) return e; throw e; }
  throw new Error("seharusnya ditolak");
};
const details = (e: AppError) => (e.extra ?? {}) as { reason?: string; failures?: { code: string; detail: string }[] };
const REASON = "Transaksi uji coba awal. Tidak ada uang yang benar-benar diterima atau dikeluarkan. Pembayaran telah dibalik dan invoice dibatalkan dengan alasan contoh.";

interface Built { invoiceId: string; paymentId: string; reversalId: string }
/** Meniru invoice 00434: pembayaran TANPA akun → dibalik → invoice dibatalkan "CONTOH SAJA" → kedua baris bertanggal 7 Nov, saldo awal semua akun 10 Nov. */
async function build00434(o: { amount?: number; cancel?: boolean; reverse?: boolean; shift?: boolean; ref?: string } = {}): Promise<Built> {
  const issued = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-01-13", paymentTermDays: 30 }))).id);
  const pay = await legacyPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: issued.id, paymentDate: TODAY(), amount: o.amount ?? 2_000_000, method: "Transfer", reference: o.ref ?? "CONTOH-UJI" }, { unallocated: true });
  let reversalId = "";
  if (o.reverse !== false) {
    await reversePayment(fx.finance, pay.id, { reason: "Transaksi uji coba awal: dibalik" });
    reversalId = (await prisma.payment.findFirstOrThrow({ where: { reversesPaymentId: pay.id } })).id;
    if (o.cancel !== false) await cancelInvoice(fx.finance, issued.id, { reason: "CONTOH SAJA" });
  }
  if (o.shift !== false) {
    await sqlWithoutTriggers(["payments", "cash_accounts"], async () => {
      await prisma.$executeRawUnsafe(`UPDATE payments SET "paymentDate" = '2026-11-07' WHERE id IN ('${pay.id}'${reversalId ? `, '${reversalId}'` : ""})`);
      await prisma.$executeRawUnsafe(`UPDATE cash_accounts SET "openingDate" = '2026-11-10'`);
    });
  }
  return { invoiceId: issued.id, paymentId: pay.id, reversalId };
}
const itemOf = async (paymentId: string) => (await loadPaymentChecks(prisma, { paymentId }))[0]!;
const mark = (id: string, over: Record<string, unknown> = {}, actor = fx.finance) => markPaymentAsTestData(actor, id, { reason: REASON, confirmed: true, requestKey: randomUUID(), ...over });
const reopen = (id: string, over: Record<string, unknown> = {}, actor = fx.finance) => reopenTestDataReview(actor, id, { reason: "Ditinjau ulang oleh Finance Manager sebelum penutupan.", requestKey: randomUUID(), ...over });
const reviewRows = (paymentId?: string) => prisma.paymentTestDataReview.findMany({ where: paymentId ? { paymentId } : {}, orderBy: { seq: "asc" } });
const auditActions = async () => (await prisma.auditLog.findMany({ where: { action: { in: ["payment.test_data_review", "payment.test_data_reopen"] } }, orderBy: { id: "asc" } }));

/** Sidik jari SEMUA tabel (kecuali jejak keputusan + audit log): bukti bahwa tidak ada satu baris pun yang berubah. */
async function tableFingerprints() {
  const tables = (await prisma.$queryRawUnsafe<{ tablename: string }[]>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('audit_logs', 'payment_test_data_reviews', '_prisma_migrations') ORDER BY tablename`)).map((t) => t.tablename);
  const out: Record<string, string> = {};
  for (const t of tables) {
    const r = await prisma.$queryRawUnsafe<{ n: number; h: string }[]>(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x`);
    out[t] = `${r[0]!.n}:${r[0]!.h}`;
  }
  return out;
}
/** Semua laporan yang menyangkut uang/pajak/saldo, dalam rentang yang memuat 7 Nov dan hari ini. */
async function reports() {
  // Rentang laporan maksimal 36 bulan: dari 2026-01-01 (memuat data uji 7-9 Nov 2026) dan berakhir hari ini, paling jauh 2028-12-31.
  const q = { from: "2026-01-01", to: TODAY() < "2028-12-31" ? TODAY() : "2028-12-31" };
  return JSON.parse(JSON.stringify({
    cashFlow: await getCashFlow(fx.finance, q), income: await getIncomeStatement(fx.finance, q), trial: await getTrialBalance(fx.finance, q), balance: await getBalanceSheet(fx.finance, q),
    vat: await getVatSummary(fx.finance, q), pph: await getWithholdingRegister(fx.finance, q), warnings: await getFinanceWarnings(fx.finance),
    accounts: await prisma.cashAccount.findMany({ orderBy: { id: "asc" } }),
  }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

describe("aturan kelayakan murni (evaluateTestDataEligibility)", () => {
  const row = { entryType: "PAYMENT", date: "2026-11-07", amount: 2_000_000, withholding: 0, vat: 198_198, accountId: null };
  const base = (): TestDataFacts => ({
    invoiceStatus: "CANCELLED", payment: { ...row },
    reversal: { ...row, entryType: "REVERSAL", amount: -2_000_000, vat: -198_198 }, activeRefunds: 0, bankMatches: { payment: 0, reversal: 0 },
  });
  it("memenuhi semua syarat → layak; setiap syarat yang dilanggar menolak SENDIRIAN dan menyebut keadaan sebenarnya", () => {
    expect(evaluateTestDataEligibility(base()).eligible).toBe(true);
    const bad: [string, (f: TestDataFacts) => void][] = [
      ["INVOICE_CANCELLED", (f) => { f.invoiceStatus = "ISSUED"; }],
      ["HAS_REVERSAL", (f) => { f.reversal = null; }],
      ["NEUTRAL", (f) => { f.reversal!.amount = -1_900_000; }],
      ["NEUTRAL", (f) => { f.reversal!.withholding = -1; }],
      ["NEUTRAL", (f) => { f.reversal!.vat = 0; }],
      ["SAME_DATE", (f) => { f.reversal!.date = "2026-11-08"; }],
      ["PAYMENT_NO_ACCOUNT", (f) => { f.payment.accountId = "a"; }],
      ["REVERSAL_NO_ACCOUNT", (f) => { f.reversal!.accountId = "a"; }],
      ["NO_ACTIVE_REFUND", (f) => { f.activeRefunds = 1; }],
      ["NO_BANK_MATCH", (f) => { f.bankMatches.payment = 1; }],
      ["NO_BANK_MATCH", (f) => { f.bankMatches.reversal = 1; }],
      ["PAYMENT_ROW", (f) => { f.payment.entryType = "REFUND"; }],
    ];
    for (const [code, mutate] of bad) {
      const f = base(); mutate(f);
      const e = evaluateTestDataEligibility(f);
      expect(e.eligible, code).toBe(false);
      expect(e.failures.map((x) => x.code), code).toContain(code);
      expect(e.failures.every((x) => x.detail.length > 5 && x.label.length > 5)).toBe(true);
    }
    expect(evaluateTestDataEligibility({ ...base(), reversal: null }).failures.length).toBeGreaterThanOrEqual(4); // tanpa pembalik: netral/tanggal/akun pembalik ikut gagal, bukan lolos diam-diam
  });
});

describe("00434: tandai sebagai data uji yang sudah diperiksa", () => {
  it("(1,2) memenuhi syarat → ditandai → keluar dari perlu tindakan; hanya 'tanpa akun' dan 'sebelum saldo awal' berkurang; fakta tetap; tampil di Sudah ditinjau dengan alasan, pengguna, waktu", async () => {
    const b = await build00434();
    const other = await build00434({ ref: "LAIN", amount: 750_000, cancel: false }); // pembayaran tanpa akun LAIN yang dibalik tetapi invoicenya TIDAK dibatalkan: tetap perlu tindakan
    const before = await itemOf(b.paymentId);
    expect(before.flags).toEqual(expect.arrayContaining(["NO_ACCOUNT", "BEFORE_OPENING", "HAS_REVERSAL"]));
    expect(before.open).toEqual(expect.arrayContaining(["NO_ACCOUNT", "OPENING"]));
    expect(before.testData.eligibility.eligible).toBe(true);
    expect(before.testData.state).toBe("NONE");
    expect(before.testData.reversal).toMatchObject({ date: "2026-11-07", amount: -2_000_000, hasAccount: false });
    const sumBefore = summarizeChecks(await loadPaymentChecks(prisma));
    expect(sumBefore.openByCategory.NO_ACCOUNT).toBe(2);
    expect(sumBefore.openByCategory.OPENING).toBe(2);
    expect(sumBefore.testData.eligibleUnreviewed).toBe(1);

    const res = await mark(b.paymentId);
    expect(res.replayed).toBe(false);
    const after = res.item;
    expect(after.testData.state).toBe("REVIEWED");
    expect(after.open).toEqual([]);                      // 00434 tidak lagi perlu tindakan
    expect(after.needsAttention).toBe(false);
    expect(after.flags).toEqual(expect.arrayContaining(["NO_ACCOUNT", "BEFORE_OPENING", "HAS_REVERSAL"])); // FAKTA tidak disembunyikan: tetap tanpa akun, tetap punya pembalikan
    expect(after.accountId).toBeNull();
    expect(after.accountProof).toBe("N/A");
    expect(after.notes.join(" ")).toContain("DATA UJI — SUDAH DIPERIKSA");
    expect(after.notes.join(" ")).not.toContain("Tentukan rekening yang benar-benar menerima uang"); // petunjuk "alokasikan" tidak lagi tampil untuk yang sudah ditinjau
    expect(after.notes.join(" ")).toContain("TIDAK dialokasikan ke akun mana pun");

    const sum = summarizeChecks(await loadPaymentChecks(prisma));
    expect(sum.openByCategory.NO_ACCOUNT).toBe(1);       // turun tepat satu — milik invoice lain tetap
    expect(sum.openByCategory.OPENING).toBe(1);
    expect(sum.flaggedByCategory.NO_ACCOUNT).toBe(2);    // jumlah berbendera (riwayat) tidak berubah
    expect(sum.flaggedByCategory.REVERSAL_REFUND).toBe(2); // kartu "punya pembalikan/refund" tetap informasi historis
    expect(sum.open).toBe(1);
    expect(sum.testData).toMatchObject({ reviewed: 1, stale: 0, reopened: 0, eligibleUnreviewed: 0 });

    const open = await listPaymentChecks(fx.finance, { open: true });
    expect(open.items.map((i) => i.paymentId)).toEqual([other.paymentId]);
    expect((await listPaymentChecks(fx.finance, { open: true, category: "NO_ACCOUNT" })).items.map((i) => i.paymentId)).toEqual([other.paymentId]);
    expect((await listPaymentChecks(fx.finance, {})).items.map((i) => i.paymentId).sort()).toEqual([b.paymentId, other.paymentId].sort()); // "Semua" tetap memuat yang sudah ditinjau

    const reviewed = await listPaymentChecks(fx.finance, { reviewed: true });
    expect(reviewed.items.map((i) => i.paymentId)).toEqual([b.paymentId]);
    expect(reviewed.items[0]!.testData.current).toMatchObject({ action: "MARK", reason: REASON, byName: "Finance Uji", confirmed: true, confirmation: TEST_DATA_CONFIRMATION });
    expect(Date.parse(reviewed.items[0]!.testData.current!.at)).toBeGreaterThan(Date.now() - 60_000);

    // jejak keputusan + audit log, tepat satu masing-masing, dalam satu transaksi
    const rows = await reviewRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ paymentId: b.paymentId, reversalId: b.reversalId, action: "MARK", confirmed: true, decidedById: fx.finance.userId });
    expect((rows[0]!.evidence as { conditions: { ok: boolean }[] }).conditions.every((c) => c.ok)).toBe(true);
    expect((rows[0]!.evidence as { confirmation: string }).confirmation).toBe(TEST_DATA_CONFIRMATION);
    const audits = await auditActions();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "payment.test_data_review", entityType: "Invoice", entityId: b.invoiceId, actorId: fx.finance.userId, reason: REASON });
    expect(JSON.stringify(audits[0]!.after)).toContain("\"bookkeepingChanged\":false");
  });

  it("(3) SEBELUM vs SESUDAH: tidak ada baris di tabel mana pun yang berubah (pembayaran, pembalik, invoice, jurnal, kas, bank, periode) dan semua laporan identik — saldo bank, 1-1450, laba rugi, pajak", async () => {
    const b = await build00434();
    await build00434({ ref: "LAIN", amount: 750_000, cancel: false });
    const [fpBefore, repBefore, invBefore] = [await tableFingerprints(), await reports(), await prisma.invoice.findUniqueOrThrow({ where: { id: b.invoiceId } })];
    expect(invBefore.status).toBe("CANCELLED");
    await mark(b.paymentId);
    const [fpAfter, repAfter, invAfter] = [await tableFingerprints(), await reports(), await prisma.invoice.findUniqueOrThrow({ where: { id: b.invoiceId } })];
    expect(fpAfter).toEqual(fpBefore);
    expect(repAfter).toEqual(repBefore);
    expect(invAfter).toEqual(invBefore);
    // baris pembayaran & pembalik tetap persis (termasuk akun kosong)
    const pay = await prisma.payment.findMany({ where: { id: { in: [b.paymentId, b.reversalId] } }, orderBy: { amount: "asc" } });
    expect(pay.map((p) => [p.entryType, Number(p.amount), p.cashAccountId])).toEqual([["REVERSAL", -2_000_000, null], ["PAYMENT", 2_000_000, null]]);
    // tidak ada pembayaran/refund/jurnal/pembalikan baru dan tidak ada alokasi
    expect(await prisma.payment.count()).toBe(4);
    expect(await prisma.journalEntry.count()).toBe(0);
    expect(await prisma.paymentAccountCheck.count()).toBe(0);
    // membuka kembali pun tidak menggeser angka apa pun
    await reopen(b.paymentId);
    expect(await tableFingerprints()).toEqual(fpBefore);
    expect(await reports()).toEqual(repBefore);
  });

  it("(4) invoice dibatalkan SAJA atau pembayaran terbalik SAJA bukan data uji otomatis — tidak ada yang tertutup tanpa keputusan pengguna; kelayakan ≠ penandaan", async () => {
    const reversedOnly = await build00434({ cancel: false });                   // dibalik, invoice masih terbit
    const neutralCancelled = await build00434({ ref: "NETRAL-DIBATALKAN" });    // memenuhi semua syarat — tetap perlu keputusan manusia
    const rev = await itemOf(reversedOnly.paymentId);
    expect(rev.testData.eligibility.eligible).toBe(false);
    expect(rev.testData.eligibility.checks.find((c) => c.code === "INVOICE_CANCELLED")).toMatchObject({ ok: false });
    expect(rev.open).toEqual(expect.arrayContaining(["NO_ACCOUNT", "OPENING"]));
    const e1 = await rejected(mark(reversedOnly.paymentId));
    expect(e1.status).toBe(409);
    expect(details(e1).reason).toBe("NOT_ELIGIBLE");
    expect(details(e1).failures!.map((f) => f.code)).toEqual(["INVOICE_CANCELLED"]);
    expect(e1.message).toContain("Status invoice: Diterbitkan");

    const ok = await itemOf(neutralCancelled.paymentId);
    expect(ok.testData.eligibility.eligible).toBe(true);
    expect(ok.testData.state).toBe("NONE");                                     // layak, tetapi BELUM ditandai
    expect(ok.open).toEqual(expect.arrayContaining(["NO_ACCOUNT", "OPENING"])); // masih perlu tindakan sampai pengguna menyatakan
    expect((await listPaymentChecks(fx.finance, { open: true })).items).toHaveLength(2);
    expect(await reviewRows()).toHaveLength(0);
    expect(await auditActions()).toHaveLength(0);
  });

  it("(5) ditolak dengan alasan jelas bila syarat tidak terpenuhi: pembalik berakun, pembayaran berakun, refund aktif, pencocokan bank, tidak netral, tanggal beda — dan tidak ada yang tersimpan", async () => {
    // a. pembalik sudah berakun
    const a = await build00434({ ref: "A" });
    await sqlWithoutTriggers(["payments"], () => prisma.$executeRawUnsafe(`UPDATE payments SET "cashAccountId" = '${fx.bankAcctId}' WHERE id = '${a.reversalId}'`));
    const ea = await rejected(mark(a.paymentId));
    expect(details(ea).reason).toBe("NOT_ELIGIBLE");
    expect(details(ea).failures!.map((f) => f.code)).toEqual(["REVERSAL_NO_ACCOUNT"]);
    expect(ea.message).toContain("Pembalik sudah berakun kas/bank");

    // b. pembayaran asli berakun
    const bb = await build00434({ ref: "B" });
    await sqlWithoutTriggers(["payments"], () => prisma.$executeRawUnsafe(`UPDATE payments SET "cashAccountId" = '${fx.bankAcctId}' WHERE id = '${bb.paymentId}'`));
    expect(details(await rejected(mark(bb.paymentId))).failures!.map((f) => f.code)).toEqual(["PAYMENT_NO_ACCOUNT"]);

    // c. refund yang masih berlaku
    const c = await build00434({ ref: "C" });
    await sqlWithoutTriggers(["payments"], async () => {
      const orig = await prisma.payment.findUniqueOrThrow({ where: { id: c.paymentId } });
      await prisma.payment.create({ data: { invoiceId: orig.invoiceId, entryType: "REFUND", refundsPaymentId: orig.id, paymentDate: new Date("2026-11-07"), amount: -500_000n, method: "Transfer", reason: "refund uji", cashAccountId: fx.bankAcctId, recordedById: fx.finance.userId } });
    });
    const ec = await rejected(mark(c.paymentId));
    expect(details(ec).failures!.map((f) => f.code)).toEqual(["NO_ACTIVE_REFUND"]);
    expect(ec.message).toContain("1 refund masih berlaku");

    // d. pencocokan mutasi bank pada pembayaran
    const d = await build00434({ ref: "D" });
    await sqlWithoutTriggers(["bank_matches", "bank_statements", "bank_statement_lines"], async () => {
      const st = await prisma.bankStatement.create({ data: { cashAccountId: fx.bankAcctId, periodStart: new Date("2026-11-01"), periodEnd: new Date("2026-11-30"), openingBalance: 0n, closingBalance: 2_000_000n, status: "DRAFT", label: "Nov", createdById: fx.finance.userId } });
      const line = await prisma.bankStatementLine.create({ data: { statementId: st.id, lineNo: 1, txDate: new Date("2026-11-07"), description: "TRF masuk", amount: 2_000_000n } });
      await prisma.bankMatch.create({ data: { statementId: st.id, lineId: line.id, cashAccountId: fx.bankAcctId, sourceType: "PAYMENT", sourceId: d.paymentId, amount: 2_000_000n, method: "MANUAL", matchedById: fx.finance.userId } });
    });
    const ed = await rejected(mark(d.paymentId));
    expect(details(ed).failures!.map((f) => f.code)).toEqual(["NO_BANK_MATCH"]);
    expect(ed.message).toContain("pencocokan mutasi bank");

    // e. tidak netral (pembalik beda nilai) dan f. beda tanggal
    const e = await build00434({ ref: "E" });
    await sqlWithoutTriggers(["payments"], () => prisma.$executeRawUnsafe(`UPDATE payments SET amount = -1900000 WHERE id = '${e.reversalId}'`));
    expect(details(await rejected(mark(e.paymentId))).failures!.map((f) => f.code)).toEqual(["NEUTRAL"]);
    const f = await build00434({ ref: "F" });
    await sqlWithoutTriggers(["payments"], () => prisma.$executeRawUnsafe(`UPDATE payments SET "paymentDate" = '2026-11-08' WHERE id = '${f.reversalId}'`));
    expect(details(await rejected(mark(f.paymentId))).failures!.map((f2) => f2.code)).toEqual(["SAME_DATE"]);

    // tanpa pernyataan / alasan pendek → validasi (422), bukan konflik
    const g = await build00434({ ref: "G" });
    const noConfirm = await rejected(mark(g.paymentId, { confirmed: false }));
    expect(noConfirm.status).toBe(422);
    expect(noConfirm.fieldErrors?.confirmed).toBeTruthy();
    const shortReason = await rejected(mark(g.paymentId, { reason: "uji" }));
    expect(shortReason.status).toBe(422);
    expect(shortReason.fieldErrors?.reason).toBeTruthy();

    expect(await reviewRows()).toHaveLength(0);
    expect(await auditActions()).toHaveLength(0);
  });

  it("(6) flag lain yang belum selesai TIDAK ikut tertutup: 'mungkin ganda' tetap perlu tindakan; hanya tanpa-akun dan sebelum-saldo-awal yang tertutup", async () => {
    const b = await build00434();
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: TODAY(), cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 2_000_000, description: "Setoran bernominal sama", reference: "SET-2" });
    await sqlWithoutTriggers(["cash_entries"], () => prisma.$executeRawUnsafe(`UPDATE cash_entries SET "entryDate" = '2026-11-09'`));
    const before = await itemOf(b.paymentId);
    expect(before.open).toEqual(expect.arrayContaining(["NO_ACCOUNT", "OPENING", "DUPLICATE"]));
    const after = (await mark(b.paymentId)).item;
    expect(after.testData.state).toBe("REVIEWED");
    expect(after.open).toEqual(["DUPLICATE"]);
    expect(after.needsAttention).toBe(true);
    expect(after.flags).toEqual(expect.arrayContaining(["POSSIBLE_DUPLICATE"]));
    const sum = summarizeChecks(await loadPaymentChecks(prisma));
    expect(sum.openByCategory).toMatchObject({ NO_ACCOUNT: 0, OPENING: 0, DUPLICATE: 1 });
    expect(sum.open).toBe(1);
    expect((await listPaymentChecks(fx.finance, { open: true })).items.map((i) => i.paymentId)).toEqual([b.paymentId]);
    expect((await listPaymentChecks(fx.finance, { open: true, category: "DUPLICATE" })).items).toHaveLength(1);
    expect((await listPaymentChecks(fx.finance, { open: true, category: "NO_ACCOUNT" })).items).toHaveLength(0);
  });

  it("(7) izin: hanya Finance Manager dan Administrator yang dapat menandai/membuka kembali; Staf melihat tetapi tidak dapat memutuskan", async () => {
    const a = await build00434({ ref: "A" });
    const b = await build00434({ ref: "B" });
    for (const act of [fx.staff, fx.staff2]) {
      expect((await rejected(mark(a.paymentId, {}, act))).code).toBe("FORBIDDEN");
      expect((await rejected(reopen(a.paymentId, {}, act))).code).toBe("FORBIDDEN");
    }
    expect((await getTestDataStatus(fx.staff, a.paymentId)).testData.eligibility.eligible).toBe(true); // melihat boleh (finance:view)
    expect(await reviewRows()).toHaveLength(0);
    await mark(a.paymentId, {}, fx.admin);
    await mark(b.paymentId, {}, fx.finance);
    expect((await reviewRows(a.paymentId))[0]!.decidedById).toBe(fx.admin.userId);
    expect((await rejected(reopen(a.paymentId, {}, fx.staff))).code).toBe("FORBIDDEN");
    await reopen(a.paymentId, {}, fx.finance);              // Finance membuka yang ditandai Administrator
    await reopen(b.paymentId, {}, fx.admin);                // Administrator membuka yang ditandai Finance
    expect((await reviewRows()).map((r) => r.action)).toEqual(["MARK", "MARK", "REOPEN", "REOPEN"]);
    expect(await prisma.auditLog.count({ where: { action: "payment.test_data_reopen" } })).toBe(2);
  });

  it("(8) klik ganda / kirim ulang: ID permintaan sama → satu keputusan; dua ID berbeda serentak → satu menang, satu 409; ID sama dengan isi beda ditolak", async () => {
    const b = await build00434();
    const key = randomUUID();
    const [r1, r2] = await Promise.all([mark(b.paymentId, { requestKey: key }), mark(b.paymentId, { requestKey: key })]);
    expect([r1.replayed, r2.replayed].sort()).toEqual([false, true]);
    expect(await reviewRows()).toHaveLength(1);
    expect(await auditActions()).toHaveLength(1);
    const again = await mark(b.paymentId, { requestKey: key });                    // kirim ulang setelah selesai
    expect(again.replayed).toBe(true);
    expect(await reviewRows()).toHaveLength(1);
    expect(details(await rejected(mark(b.paymentId, { requestKey: key, reason: `${REASON} (beda)` }))).reason).toBe("REQUEST_KEY_MISMATCH");
    // dua klik dengan ID berbeda (dua tab) pada transaksi lain
    const c = await build00434({ ref: "C" });
    const res = await Promise.allSettled([mark(c.paymentId), mark(c.paymentId)]);
    expect(res.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const lost = res.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(details(lost.reason as AppError).reason).toBe("ALREADY_REVIEWED");
    expect(await reviewRows(c.paymentId)).toHaveLength(1);
    // sudah ditandai → menandai lagi (tanpa ID) ditolak jelas
    expect(details(await rejected(mark(b.paymentId))).reason).toBe("ALREADY_REVIEWED");
    expect(await auditActions()).toHaveLength(2);
  });

  it("(8) buka kembali dengan alasan: pemeriksaan terbuka lagi, keputusan lama tetap sebagai riwayat, dapat ditandai lagi; alasan wajib; tanpa penandaan → ditolak; semua tercatat di audit", async () => {
    const b = await build00434();
    expect(details(await rejected(reopen(b.paymentId))).reason).toBe("NOT_REVIEWED"); // belum ditandai
    await mark(b.paymentId);
    const short = await rejected(reopen(b.paymentId, { reason: "ulang" }));
    expect(short.status).toBe(422);
    expect(short.fieldErrors?.reason).toBeTruthy();
    const rk = randomUUID();
    const reopened = await reopen(b.paymentId, { requestKey: rk, reason: "Perlu dicek ulang: ada pertanyaan auditor." });
    expect(reopened.item.testData.state).toBe("REOPENED");
    expect(reopened.item.open).toEqual(expect.arrayContaining(["NO_ACCOUNT", "OPENING"]));   // kembali menjadi pekerjaan
    expect(reopened.item.testData.current).toBeNull();
    expect(reopened.item.testData.decisions.map((d) => d.action)).toEqual(["MARK", "REOPEN"]); // riwayat lama TIDAK hilang
    expect(reopened.item.testData.decisions[0]).toMatchObject({ reason: REASON, byName: "Finance Uji" });
    expect((await listPaymentChecks(fx.finance, { reviewed: true })).items).toHaveLength(0);
    expect((await reopen(b.paymentId, { requestKey: rk, reason: "Perlu dicek ulang: ada pertanyaan auditor." })).replayed).toBe(true); // kirim ulang tidak menggandakan
    expect(details(await rejected(reopen(b.paymentId))).reason).toBe("NOT_REVIEWED");        // sudah terbuka
    const remark = await mark(b.paymentId, { reason: "Setelah ditinjau ulang: memang data uji, tidak ada uang berpindah (konfirmasi pemilik)." });
    expect(remark.item.testData.state).toBe("REVIEWED");
    expect(remark.item.testData.decisions.map((d) => d.action)).toEqual(["MARK", "REOPEN", "MARK"]);
    expect((await auditActions()).map((a) => a.action)).toEqual(["payment.test_data_review", "payment.test_data_reopen", "payment.test_data_review"]);
    const audit = (await auditActions())[1]!;
    expect(audit.reason).toBe("Perlu dicek ulang: ada pertanyaan auditor.");
    expect(JSON.stringify(audit.before)).toContain(REASON.slice(0, 20));
  });

  it("(8) halaman dan skrip db:audit-payments memakai aturan yang SAMA: angka ringkasan identik sebelum & sesudah, tidak ada baris yang hanya disembunyikan; skrip tidak mengubah data", async () => {
    const run = (...args: string[]) => {
      try { return execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/audit-payments.ts", ...args], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
      catch (x) { const y = x as { stdout?: string; stderr?: string }; return `${y.stdout ?? ""}${y.stderr ?? ""}`; }
    };
    const num = (text: string, label: RegExp) => Number(label.exec(text)?.[1] ?? NaN);
    const b = await build00434();
    await build00434({ ref: "LAIN", amount: 750_000, cancel: false });
    const compare = async (text: string) => {
      const s = summarizeChecks(await loadPaymentChecks(prisma));
      expect(num(text, /1\. tanpa akun\s*:\s*(\d+)/)).toBe(s.openByCategory.NO_ACCOUNT);
      expect(num(text, /3\. sebelum\/tepat saldo awal\s*:\s*(\d+)/)).toBe(s.openByCategory.OPENING);
      expect(num(text, /4\. ada pembalikan\/refund \(informasi\)\s*:\s*(\d+)/)).toBe(s.flaggedByCategory.REVERSAL_REFUND);
      expect(num(text, /Perlu perhatian \(total pembayaran\)\s*:\s*(\d+)/)).toBe(s.open);
      const page = await listPaymentChecks(fx.finance, { open: true });
      expect(page.summary.openByCategory).toEqual(s.openByCategory);
      expect(page.filtered).toBe(s.open);
      return s;
    };
    const t0 = run();
    const s0 = await compare(t0);
    expect(s0.openByCategory.NO_ACCOUNT).toBe(2);
    expect(t0).toContain("memenuhi syarat tetapi BELUM ditandai 1");
    expect(t0).toContain("akun pembalik: BELUM BERAKUN");                       // kondisi pembalik dibaca dari baris pembaliknya
    expect(t0).toContain("MEMENUHI semua syarat server");
    expect(t0).toContain("TIDAK memenuhi syarat — Status invoice: Diterbitkan"); // pembayaran lain: invoice belum dibatalkan
    const fp = await tableFingerprints();
    await mark(b.paymentId);
    const t1 = run();
    const s1 = await compare(t1);
    expect(s1.openByCategory.NO_ACCOUNT).toBe(1);
    expect(t1).toContain("sudah ditinjau & syarat masih terpenuhi 1");
    expect(t1).toContain("[DATA-UJI:SUDAH-DITINJAU]");                            // baris yang sudah ditinjau tetap dicetak (tidak disembunyikan) dan ditandai
    expect(t1).toContain("DITANDAI oleh Finance Uji");
    expect(t1).toContain("tanpa akun");
    const after = await tableFingerprints();
    expect(after).toEqual(fp);                                                    // skrip hanya membaca
    await reopen(b.paymentId);
    const t2 = run();
    const s2 = await compare(t2);
    expect(s2.openByCategory.NO_ACCOUNT).toBe(2);
    expect(t2).toContain("[DATA-UJI:DIBUKA-KEMBALI]");
    const per = run("--invoice", (await prisma.invoice.findUniqueOrThrow({ where: { id: b.invoiceId } })).number!);
    expect(per).toContain("akun pembalik: BELUM BERAKUN");
  }, 120_000);

  it("(9) keputusan yang syaratnya KEMUDIAN berubah tidak diam-diam dianggap selesai: STALE, perlu perhatian, tidak dapat ditandai ulang sebelum dibuka kembali, dan tetap tidak lolos bila syarat belum pulih", async () => {
    const b = await build00434();
    await mark(b.paymentId);
    expect((await itemOf(b.paymentId)).open).toEqual([]);
    // keadaan berubah di luar jalur resmi (mis. suntikan data): pembalik tiba-tiba berakun
    await sqlWithoutTriggers(["payments"], () => prisma.$executeRawUnsafe(`UPDATE payments SET "cashAccountId" = '${fx.bankAcctId}' WHERE id = '${b.reversalId}'`));
    const stale = await itemOf(b.paymentId);
    expect(stale.testData.state).toBe("STALE");
    expect(stale.testData.eligibility.eligible).toBe(false);
    expect(stale.needsAttention).toBe(true);
    expect(stale.open).toEqual(expect.arrayContaining(["NO_ACCOUNT"]));            // TIDAK lagi tertutup
    expect(stale.notes[0]).toContain("PENANDAAN DATA UJI TIDAK BERLAKU LAGI");
    const sum = summarizeChecks(await loadPaymentChecks(prisma));
    expect(sum.testData).toMatchObject({ reviewed: 0, stale: 1 });
    expect(sum.open).toBe(1);
    expect((await listPaymentChecks(fx.finance, { open: true })).items).toHaveLength(1);
    expect((await listPaymentChecks(fx.finance, { reviewed: true })).items[0]!.testData.state).toBe("STALE");  // tampil jujur di Sudah ditinjau dengan peringatan
    expect(details(await rejected(mark(b.paymentId))).reason).toBe("STALE_REVIEW");
    await reopen(b.paymentId);
    expect(details(await rejected(mark(b.paymentId))).reason).toBe("NOT_ELIGIBLE"); // syarat belum pulih → tetap ditolak
    // keadaan pulih → dapat ditandai lagi
    await sqlWithoutTriggers(["payments"], () => prisma.$executeRawUnsafe(`UPDATE payments SET "cashAccountId" = NULL WHERE id = '${b.reversalId}'`));
    expect((await mark(b.paymentId)).item.testData.state).toBe("REVIEWED");
  });

  it("selama penandaan berlaku, pembayaran TIDAK dapat dialokasikan ke akun (itu mengarang pergerakan uang); setelah dibuka kembali penahan itu hilang", async () => {
    const b = await build00434({ shift: false });
    expect((await buildAllocationPreview(prisma, b.paymentId, fx.bankAcctId)).holds.map((h) => h.code)).not.toContain("TEST_DATA_REVIEWED");
    await mark(b.paymentId);
    const pv = await buildAllocationPreview(prisma, b.paymentId, fx.bankAcctId);
    expect(pv.holds.map((h) => h.code)).toContain("TEST_DATA_REVIEWED");
    expect(pv.allowed).toBe(false);
    // pagar basis data: baris jejak ALLOCATE juga ditolak walau service dilewati
    await expect(prisma.paymentAccountCheck.create({ data: { paymentId: b.paymentId, kind: "ALLOCATE", accountId: fx.bankAcctId, reason: "paksa alokasi", decidedById: fx.finance.userId } })).rejects.toThrow(/ditandai sebagai data uji/);
    await reopen(b.paymentId);
    expect((await buildAllocationPreview(prisma, b.paymentId, fx.bankAcctId)).holds.map((h) => h.code)).not.toContain("TEST_DATA_REVIEWED");
  });
});

describe("pagar basis data (migrasi 20261125000000) — berlaku walau service dilewati", () => {
  const insert = (data: Record<string, unknown>) => prisma.paymentTestDataReview.create({ data: { reason: REASON, confirmed: true, decidedById: fx.finance.userId, action: "MARK", ...data } as never });

  it("append-only (tidak dapat diubah/dihapus); MARK wajib pernyataan dan alasan ≥10 karakter; pasangan harus pembalik langsung; urutan MARK → REOPEN → MARK; REOPEN tanpa MARK ditolak", async () => {
    const b = await build00434();
    const other = await build00434({ ref: "X" });
    await expect(insert({ paymentId: b.paymentId, reversalId: b.reversalId, confirmed: false })).rejects.toThrow(/mark_confirmed|check/i);
    await expect(insert({ paymentId: b.paymentId, reversalId: b.reversalId, reason: "singkat" })).rejects.toThrow(/reason/i);
    await expect(insert({ paymentId: b.paymentId, reversalId: other.reversalId })).rejects.toThrow(/pembalik/i);          // pembalik milik pembayaran lain
    await expect(insert({ paymentId: b.reversalId, reversalId: b.reversalId })).rejects.toThrow(/hanya untuk baris pembayaran/);
    await expect(insert({ paymentId: b.paymentId, reversalId: b.reversalId, action: "REOPEN" })).rejects.toThrow(/tidak ada penandaan/i);
    const first = await insert({ paymentId: b.paymentId, reversalId: b.reversalId });
    await expect(insert({ paymentId: b.paymentId, reversalId: b.reversalId })).rejects.toThrow(/sudah ditandai/i);          // MARK ganda
    await expect(prisma.paymentTestDataReview.update({ where: { id: first.id }, data: { reason: "diubah diam-diam oleh siapa pun" } })).rejects.toThrow(/append-only/i);
    await expect(prisma.paymentTestDataReview.delete({ where: { id: first.id } })).rejects.toThrow(/append-only/i);
    await insert({ paymentId: b.paymentId, reversalId: b.reversalId, action: "REOPEN", confirmed: false });
    await insert({ paymentId: b.paymentId, reversalId: b.reversalId });                                                      // MARK lagi setelah REOPEN
    await insert({ paymentId: b.paymentId, reversalId: b.reversalId, action: "REOPEN", confirmed: false, requestKey: randomUUID() });
    expect((await reviewRows(b.paymentId)).map((r) => r.action)).toEqual(["MARK", "REOPEN", "MARK", "REOPEN"]);
  });

  it("MARK langsung ke tabel ditolak untuk SETIAP syarat yang tidak terpenuhi (invoice terbit, tidak netral, beda tanggal, berakun, refund aktif, cocok bank)", async () => {
    const notCancelled = await build00434({ cancel: false });
    await expect(insert({ paymentId: notCancelled.paymentId, reversalId: notCancelled.reversalId })).rejects.toThrow(/belum dibatalkan/);
    const nonNeutral = await build00434({ ref: "N" });
    await sqlWithoutTriggers(["payments"], () => prisma.$executeRawUnsafe(`UPDATE payments SET "amount" = -1900000 WHERE id = '${nonNeutral.reversalId}'`));
    await expect(insert({ paymentId: nonNeutral.paymentId, reversalId: nonNeutral.reversalId })).rejects.toThrow(/tidak saling meniadakan/);
    const diffDate = await build00434({ ref: "D" });
    await sqlWithoutTriggers(["payments"], () => prisma.$executeRawUnsafe(`UPDATE payments SET "paymentDate" = '2026-11-08' WHERE id = '${diffDate.reversalId}'`));
    await expect(insert({ paymentId: diffDate.paymentId, reversalId: diffDate.reversalId })).rejects.toThrow(/tanggal pembayaran dan pembalik berbeda/i);
    const accounted = await build00434({ ref: "A" });
    await sqlWithoutTriggers(["payments"], () => prisma.$executeRawUnsafe(`UPDATE payments SET "cashAccountId" = '${fx.bankAcctId}' WHERE id = '${accounted.paymentId}'`));
    await expect(insert({ paymentId: accounted.paymentId, reversalId: accounted.reversalId })).rejects.toThrow(/sudah berakun/);
    const refunded = await build00434({ ref: "R" });
    await sqlWithoutTriggers(["payments"], async () => {
      const o = await prisma.payment.findUniqueOrThrow({ where: { id: refunded.paymentId } });
      await prisma.payment.create({ data: { invoiceId: o.invoiceId, entryType: "REFUND", refundsPaymentId: o.id, paymentDate: new Date("2026-11-07"), amount: -1n, method: "Transfer", reason: "refund uji", cashAccountId: fx.bankAcctId, recordedById: fx.finance.userId } });
    });
    await expect(insert({ paymentId: refunded.paymentId, reversalId: refunded.reversalId })).rejects.toThrow(/refund yang masih berlaku/);
    expect(await reviewRows()).toHaveLength(0);
  });

  it("atomik: bila audit log gagal ditulis, keputusan ikut dibatalkan (tidak ada keputusan tanpa jejak audit, tidak ada jejak tanpa keputusan)", async () => {
    const b = await build00434();
    await prisma.$executeRawUnsafe(`CREATE FUNCTION trg_test_block_audit() RETURNS trigger AS $$ BEGIN IF NEW.action = 'payment.test_data_review' THEN RAISE EXCEPTION 'audit diblokir uji'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER trg_test_block_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION trg_test_block_audit()`);
    try {
      await expect(mark(b.paymentId)).rejects.toThrow();
      expect(await reviewRows()).toHaveLength(0);
      expect((await itemOf(b.paymentId)).testData.state).toBe("NONE");
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER trg_test_block_audit ON audit_logs`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION trg_test_block_audit()`);
    }
    expect((await mark(b.paymentId)).item.testData.state).toBe("REVIEWED");
    expect(await reviewRows()).toHaveLength(1);
    expect(await auditActions()).toHaveLength(1);
  });
});
