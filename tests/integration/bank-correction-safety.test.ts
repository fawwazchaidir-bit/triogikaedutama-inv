import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { transaction } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import { createEntry, createEntryTx, createTransfer, parseEntryInput, reverseEntry, reverseEntryTx, reverseTransfer } from "@/server/services/cash-entries";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, reversePayment } from "@/server/services/payments";
import {
  archiveStatement, autoMatchStatement, correctEntryForLine, createEntryForLine, createStatement, finalizeStatement, getStatementWorkspace,
  matchLine, reopenStatement, unmatchLine,
} from "@/server/services/bank-reconciliation";
import { getCashFlow, getIncomeStatement } from "@/server/services/finance-statements";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * KOREKSI: saldo kas pada SETIAP tanggal tidak boleh berubah (pembalik & pengganti bertanggal hari koreksi), koreksi dapat diulang,
 * dan item yang sudah tercocok dengan bank tidak dibalik langsung (draft maupun final) — entri kas, pembayaran, dan transfer.
 */
const TODAY = todayIso("Asia/Jakarta");
const YEAR = testYear(TODAY);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Tanggal transaksi lama (< hari ini) agar perbedaan tanggal asli vs hari koreksi nyata; dijepit ke awal tahun. */
const OLD = addDays(TODAY, -10) < `${YEAR}-01-02` ? `${YEAR}-01-02` : addDays(TODAY, -10);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;

/** Koreksi dengan tampilan TERBARU (entri aktif saat ini): meniru pengguna yang baru memuat ulang halaman. */
const currentClaimId = async (lineId: string) => (await prisma.cashEntry.findFirst({ where: { bankLineId: lineId, entryType: "ENTRY", status: "APPROVED", reversal: { is: null } }, select: { id: true } }))?.id ?? randomUUID();
const correct = async (actor: Parameters<typeof correctEntryForLine>[0], lineId: string, body: Record<string, unknown>) =>
  correctEntryForLine(actor, lineId, { expectedEntryId: await currentClaimId(lineId), ...body });
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: `${YEAR}-01-01` });
});
afterAll(async () => { await prisma.$disconnect(); });

const c = (code: string) => fx.coa[code]!;
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const rp = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
type L = { date: string; desc: string; out?: number; in?: number };
async function stmt(lines: L[], periodEnd = TODAY, label = "uji") {
  const sum = lines.reduce((s, l) => s + (l.in ?? 0) - (l.out ?? 0), 0);
  const csv = `Tanggal;Keterangan;Referensi;Debet;Kredit\n${lines.map((l) => `${dmy(l.date)};${l.desc};;${l.out ? rp(l.out) : ""};${l.in ? rp(l.in) : ""}`).join("\n")}\n`;
  const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: `${YEAR}-01-01`, periodEnd, openingBalance: 10_000_000, closingBalance: 10_000_000 + sum, label, csv: { text: csv } });
  const w = await getStatementWorkspace(fx.finance, st.id);
  return { st, lines: w.lines.map((x) => x.id) };
}
const ws = (id: string) => getStatementWorkspace(fx.finance, id);
const BIAYA = { counterAccountId: "" };
const withoutTriggers = async <T>(tables: string[], fn: () => Promise<T>): Promise<T> => {
  for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  try { return await fn(); } finally { for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} ENABLE TRIGGER USER`); }
};
/** Saldo seluruh akun kas pada akhir hari `d` menurut mesin laporan (fungsi yang sama dengan layar Arus Kas). */
const balanceAt = async (d: string) => (await getCashFlow(fx.finance, { from: `${YEAR}-01-01`, to: d })).ending;
const DATES = () => [...new Set([`${YEAR}-01-01`, addDays(OLD, -1), OLD, addDays(OLD, 1), addDays(TODAY, -1), TODAY])].filter((d) => d <= TODAY).sort();
const snapshot = async () => Object.fromEntries(await Promise.all(DATES().map(async (d) => [d, await balanceAt(d)] as const)));
/** Total per kategori beban pada rentang (jumlah bertanda, uang keluar negatif). */
const expenseBy = async (from: string, to: string) => {
  const cf = await getCashFlow(fx.finance, { from, to });
  return Object.fromEntries(cf.operating.expenses.map((l) => [l.code, l.amount]));
};

describe("K1. Koreksi tidak mengubah saldo kas pada tanggal mana pun", () => {
  async function fee(amount = 100_000) {
    const { st, lines } = await stmt([{ date: OLD, desc: "BIAYA ADM LAMA", out: amount }]);
    BIAYA.counterAccountId = c("6-1800");
    await createEntryForLine(fx.finance, lines[0]!, BIAYA);
    return { st, line: lines[0]!, amount };
  }

  it("transaksi bertanggal LAMA dikoreksi hari ini: saldo setiap tanggal sebelum = sesudah; pembalik & pengganti bertanggal hari koreksi", async () => {
    const { line } = await fee();
    const before = await snapshot();
    expect(before[OLD]).toBe(10_000_000 + 1_000_000 - 100_000); // saldo awal bank + kas kecil − biaya
    const res = await correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Biaya admin salah dikategorikan" });
    const rows = await prisma.cashEntry.findMany({ orderBy: { createdAt: "asc" } });
    const date = (id: string) => rows.find((r) => r.id === id)!.entryDate.toISOString().slice(0, 10);
    expect(date(res.reversalId)).toBe(TODAY);
    expect(date(res.replacementId)).toBe(TODAY);
    expect(rows[0]!.entryDate.toISOString().slice(0, 10)).toBe(OLD); // yang asli tidak disentuh
    const after = await snapshot();
    expect(after).toEqual(before); // INVARIAN: tidak ada tanggal yang saldonya berubah
  });

  it("laporan periode lampau tidak ditulis ulang; periode yang memuat hari koreksi: total tetap, kategori berpindah", async () => {
    const { line } = await fee();
    const yesterday = addDays(TODAY, -1);
    const pastBefore = await expenseBy(`${YEAR}-01-01`, yesterday);
    const allBefore = await expenseBy(`${YEAR}-01-01`, TODAY);
    expect(pastBefore).toEqual({ "6-1800": -100_000 });
    await correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Biaya admin salah dikategorikan" });
    expect(await expenseBy(`${YEAR}-01-01`, yesterday)).toEqual(pastBefore); // laporan sampai kemarin tetap sama
    const allAfter = await expenseBy(`${YEAR}-01-01`, TODAY);
    expect(allAfter).toEqual({ "6-1600": -100_000 }); // 6-1800 nol (−100.000 + 100.000 dari pembalik) dan hilang dari daftar
    const total = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
    expect(total(allAfter)).toBe(total(allBefore));
    const is = await getIncomeStatement(fx.finance, { from: `${YEAR}-01-01`, to: TODAY });
    expect(is.totalOperatingCosts).toBe(100_000); // total beban tidak berubah (hanya kategori)
  });

  it("rekonsiliasi tetap selisih 0 dan dapat difinalisasi setelah Koreksi (baris bertanggal lama); pembuka-kembali dan koreksi lagi juga aman", async () => {
    const { st, line } = await fee();
    await correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Biaya admin salah dikategorikan" });
    const w = await ws(st.id);
    expect(w.lines[0]!.matches).toHaveLength(3);
    expect(w.summary).toMatchObject({ difference: 0, unmatchedLines: 0, canFinalize: true, problems: [], warnings: [] });
    expect(w.outstanding).toHaveLength(0);
    await finalizeStatement(fx.finance, st.id);
    await reopenStatement(fx.finance, st.id, { reason: "Ada koreksi lain" });
    expect((await ws(st.id)).summary.canFinalize).toBe(true);
    await finalizeStatement(fx.finance, st.id);
  });

  it("rincian arus kas: pasangan Koreksi TIDAK terbaca sebagai entri masuk/keluar (tidak ada uang bergerak); saldo, total, dan laporan kategori tetap benar; pembalikan biasa tetap dihitung", async () => {
    const { line } = await fee();
    const rangeFrom = `${YEAR}-01-01`;
    const cfBefore = await getCashFlow(fx.finance, { from: rangeFrom, to: TODAY });
    const bankBefore = cfBefore.accounts.find((a) => a.name === "Bank Mandiri")!;
    expect([bankBefore.otherOut, bankBefore.otherIn, bankBefore.correction]).toEqual([100_000, 0, 0]);
    await correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Biaya admin salah dikategorikan" });
    const cf = await getCashFlow(fx.finance, { from: rangeFrom, to: TODAY });
    const bank = cf.accounts.find((a) => a.name === "Bank Mandiri")!;
    expect([bank.otherOut, bank.otherIn]).toEqual([100_000, 0]); // sama seperti sebelum koreksi: tidak bertambah Rp100.000 masuk/keluar
    expect(bank.correction).toBe(100_000); // tercatat terpisah sebagai nilai koreksi
    expect(bank.ending).toBe(bankBefore.ending);
    expect(cf.netChange).toBe(cfBefore.netChange);
    expect(cf.operating.expenses.map((l) => [l.code, l.amount])).toEqual([["6-1600", -100_000]]); // kategori bergeser
    // hanya hari koreksi: rentang yang memuat pasangan itu saja
    const day = await getCashFlow(fx.finance, { from: TODAY, to: TODAY });
    const dayBank = day.accounts.find((a) => a.name === "Bank Mandiri")!;
    expect([dayBank.otherIn, dayBank.otherOut, dayBank.correction]).toEqual([0, 0, 100_000]);
    expect(day.netChange).toBe(0);
    // buku kas memberi label, dan daftar entri menandai pasangan koreksi
    const flagged = await prisma.cashEntry.findMany({ where: { correctionId: { not: null } } });
    expect(flagged).toHaveLength(2);
    expect(new Set(flagged.map((e) => e.correctionId)).size).toBe(1);
    expect(flagged.map((e) => e.entryType).sort()).toEqual(["ENTRY", "REVERSAL"]);
    // pembalikan BIASA (bukan Koreksi) tetap dihitung sebagai uang bergerak
    const plain = await createEntry(fx.finance, { entryDate: OLD, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1700"), amount: 40_000, description: "Biaya biasa" });
    await reverseEntry(fx.finance, plain.id, { reason: "Salah input" });
    const cf2 = await getCashFlow(fx.finance, { from: TODAY, to: TODAY });
    const plainDay = cf2.accounts.find((a) => a.name === "Bank Mandiri")!;
    expect([plainDay.otherIn, plainDay.otherOut]).toEqual([40_000, 0]);
  });

  it("koreksi KEDUA dan KETIGA: riwayat bertambah, saldo setiap tanggal tetap, hanya satu entri aktif, selalu dapat difinalisasi", async () => {
    const { st, line } = await fee();
    const before = await snapshot();
    await correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Koreksi pertama (ATK)" });
    await correct(fx.finance, line, { counterAccountId: c("6-1700"), reason: "Koreksi kedua (pemeliharaan)" });
    await correct(fx.finance, line, { counterAccountId: c("6-1400"), reason: "Koreksi ketiga (pemasaran)" });
    const w = await ws(st.id);
    expect(w.lines[0]!.matches).toHaveLength(7); // asli + 3 × (pembalik + pengganti)
    expect(w.lines[0]!.claim?.status).toBe("APPROVED");
    expect(w.summary).toMatchObject({ difference: 0, canFinalize: true });
    const active = await prisma.cashEntry.findMany({ where: { bankLineId: line, entryType: "ENTRY", status: "APPROVED", reversal: { is: null } } });
    expect(active.map((e) => e.counterAccountId)).toEqual([c("6-1400")]);
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(3);
    expect(await snapshot()).toEqual(before);
    expect(await prisma.auditLog.count({ where: { action: "bank.entry_correct" } })).toBe(3);
    await finalizeStatement(fx.finance, st.id);
  });

  it("koreksi dengan kategori yang sama dengan kategori aktif ditolak (termasuk setelah koreksi sebelumnya)", async () => {
    const { line } = await fee();
    await correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Koreksi pertama (ATK)" });
    expect((await err(correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Sama lagi" })))?.code).toBe("VALIDATION");
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(1);
  });

  it("Lepas setelah Koreksi: baris terbuka & entri aktif ditandai belum dicocokkan; pencocokan otomatis memulihkan; koreksi berikutnya tetap bisa", async () => {
    const { st, line } = await fee();
    const before = await snapshot();
    await correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Koreksi pertama (ATK)" });
    await unmatchLine(fx.finance, line);
    let w = await ws(st.id);
    expect(w.summary.canFinalize).toBe(false);
    expect(w.summary.problems.join(" ")).toMatch(/belum dicocokkan/);
    expect((await err(correct(fx.finance, line, { counterAccountId: c("6-1700"), reason: "Tanpa pencocokan" })))?.extra).toMatchObject({ reason: "CORRECTION_NOT_APPLICABLE" });
    expect((await autoMatchStatement(fx.finance, st.id)).matched).toBe(1); // entri aktif → baris asalnya
    w = await ws(st.id);
    expect(w.lines[0]!.matches).toHaveLength(1);
    expect(w.summary).toMatchObject({ difference: 0, canFinalize: true }); // asli + pembalik (selisih nol) tampil sebagai transaksi beredar
    expect(w.outstanding.map((o) => o.amount).sort((a, b) => a - b)).toEqual([-100_000, 100_000]);
    await correct(fx.finance, line, { counterAccountId: c("6-1700"), reason: "Koreksi lagi setelah lepas" });
    expect((await ws(st.id)).summary).toMatchObject({ difference: 0 });
    expect(await snapshot()).toEqual(before);
  });

  it("buku ditutup untuk TANGGAL ASLI transaksi tidak menghalangi (koreksi bertanggal hari ini, periode lampau tidak disentuh)", async () => {
    const { st, line } = await fee();
    const lockDay = addDays(OLD, 1);
    await withoutTriggers(["company_settings"], () => prisma.companySettings.update({ where: { id: 1 }, data: { booksLockedThrough: new Date(`${lockDay}T00:00:00Z`) } }));
    const before = await snapshot();
    await correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Koreksi di periode berjalan" });
    expect(await snapshot()).toEqual(before);
    expect((await prisma.cashEntry.findFirstOrThrow({ orderBy: { createdAt: "asc" } })).entryDate.toISOString().slice(0, 10)).toBe(OLD); // yang asli tetap
    expect((await ws(st.id)).summary.canFinalize).toBe(true);
  });

  it("hari koreksi sendiri tertutup → seluruh koreksi dibatalkan tanpa jejak", async () => {
    const { st, line } = await fee();
    await withoutTriggers(["company_settings"], () => prisma.companySettings.update({ where: { id: 1 }, data: { booksLockedThrough: new Date(`${TODAY}T00:00:00Z`) } }));
    const e = await err(correct(fx.finance, line, { counterAccountId: c("6-1600"), reason: "Koreksi di hari tertutup" }));
    expect(e?.extra).toMatchObject({ reason: "CORRECTION_PERIOD_CLOSED" });
    expect(await prisma.cashEntry.count()).toBe(1);
    expect(await prisma.bankMatch.count()).toBe(1);
    expect((await ws(st.id)).summary.canFinalize).toBe(true);
  });

  it("rekening koran yang periodenya TIDAK mencakup hari ini: ditolak dengan pesan jujur (jangan balikkan manual), tidak ada yang berubah", async () => {
    const end = addDays(TODAY, -1);
    const { st, lines } = await stmt([{ date: OLD > end ? end : OLD, desc: "BIAYA ADM", out: 100_000 }], end);
    BIAYA.counterAccountId = c("6-1800");
    await createEntryForLine(fx.finance, lines[0]!, BIAYA);
    const e = await err(correct(fx.finance, lines[0]!, { counterAccountId: c("6-1600"), reason: "Salah kategori" }));
    expect(e?.extra).toMatchObject({ reason: "CORRECTION_OUT_OF_PERIOD" });
    expect(e?.message).toMatch(/Jangan membalik entri ini secara manual/);
    expect(e?.message).toMatch(/catat sebagai temuan/);
    expect(await prisma.cashEntry.count()).toBe(1);
    expect((await ws(st.id)).lines[0]!.matches).toHaveLength(1);
  });

  it("baris yang dicocokkan dengan transaksi lain (mis. pembayaran invoice) tidak dapat dikoreksi di sini", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: `${YEAR}-01-02` }))).id);
    const p = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: OLD, amount: 1_000_000, method: "Transfer", reference: "PAY-K1" });
    const { lines } = await stmt([{ date: OLD, desc: "SETORAN", in: 1_000_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "PAYMENT", id: p.id }] });
    expect((await err(correct(fx.finance, lines[0]!, { counterAccountId: c("4-2100"), reason: "Coba koreksi pembayaran" })))?.extra).toMatchObject({ reason: "CORRECTION_NOT_APPLICABLE" });
  });
});

describe("K2. Item yang sudah tercocok dengan bank tidak dibalik langsung", () => {
  const manualEntry = (date = OLD, amount = 100_000) => createEntry(fx.finance, { entryDate: date, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1800"), amount, description: "Biaya bank manual" });

  it("entri kas tercocok pada rekening koran DRAFT: ditolak dengan arahan; setelah dilepas boleh dibalik", async () => {
    const e = await manualEntry();
    const { lines } = await stmt([{ date: OLD, desc: "BIAYA", out: 100_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "CASH_ENTRY", id: e.id }] });
    const x = await err(reverseEntry(fx.finance, e.id, { reason: "Salah kategori" }));
    expect(x?.extra).toMatchObject({ reason: "ITEM_MATCHED_IN_STATEMENT", statementStatus: "DRAFT" });
    expect(x?.message).toMatch(/gunakan Koreksi/);
    expect(x?.message).toMatch(/refund/);
    expect(x?.message).toMatch(/lepaskan pencocokannya/);
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(0);
    await unmatchLine(fx.finance, lines[0]!);
    expect((await reverseEntry(fx.finance, e.id, { reason: "Salah catat, bukan transaksi bank" })).entryType).toBe("REVERSAL");
  });

  it("entri kas tercocok pada rekening koran FINAL: ditolak; jalur yang benar = buka kembali, lepas, baru balik", async () => {
    const e = await manualEntry();
    const { st, lines } = await stmt([{ date: OLD, desc: "BIAYA", out: 100_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "CASH_ENTRY", id: e.id }] });
    await finalizeStatement(fx.finance, st.id);
    const x = await err(reverseEntry(fx.finance, e.id, { reason: "Salah kategori" }));
    expect(x?.extra).toMatchObject({ reason: "ITEM_MATCHED_IN_STATEMENT", statementStatus: "FINALIZED" });
    expect(x?.message).toMatch(/\(FINAL\)/);
    expect(x?.message).toMatch(/belum dapat dikoreksi di sistem/);
    expect(x?.message).toMatch(/membuka kembali rekonsiliasi/);
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(0);
    await reopenStatement(fx.finance, st.id, { reason: "Salah cocok, akan dilepas" });
    expect((await err(reverseEntry(fx.finance, e.id, { reason: "Masih tercocok di draft" })))?.extra).toMatchObject({ statementStatus: "DRAFT" });
    await unmatchLine(fx.finance, lines[0]!);
    expect((await reverseEntry(fx.finance, e.id, { reason: "Salah catat, bukan transaksi bank" })).entryType).toBe("REVERSAL");
  });

  it("pembayaran invoice tercocok: pembalikan ditolak (draft dan final); jalur pelepasan membuatnya dapat dibalik", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: `${YEAR}-01-02` }))).id);
    const p = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: OLD, amount: 1_000_000, method: "Transfer", reference: "PAY-K2" });
    const { st, lines } = await stmt([{ date: OLD, desc: "SETORAN", in: 1_000_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "PAYMENT", id: p.id }] });
    const d = await err(reversePayment(fx.finance, p.id, { reason: "Salah invoice" }));
    expect(d?.extra).toMatchObject({ reason: "ITEM_MATCHED_IN_STATEMENT", statementStatus: "DRAFT", sourceType: "PAYMENT" });
    expect(d?.message).toMatch(/Pembayaran ini sudah dicocokkan/);
    await finalizeStatement(fx.finance, st.id);
    expect((await err(reversePayment(fx.finance, p.id, { reason: "Salah invoice" })))?.extra).toMatchObject({ statementStatus: "FINALIZED" });
    expect(await prisma.payment.count({ where: { entryType: "REVERSAL" } })).toBe(0);
    await reopenStatement(fx.finance, st.id, { reason: "Pembayaran salah invoice" });
    await unmatchLine(fx.finance, lines[0]!);
    expect((await reversePayment(fx.finance, p.id, { reason: "Salah invoice" })).entryType).toBe("REVERSAL");
  });

  it("transfer tercocok: pembalikan ditolak; transfer yang tidak tercocok tetap dapat dibalik", async () => {
    const t = await createTransfer(fx.finance, { transferDate: OLD, fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 500_000 });
    const { lines } = await stmt([{ date: OLD, desc: "TRF KE KAS", out: 500_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "TRANSFER", id: t.id }] });
    expect((await err(reverseTransfer(fx.finance, t.id, { reason: "Salah transfer" })))?.extra).toMatchObject({ reason: "ITEM_MATCHED_IN_STATEMENT", sourceType: "TRANSFER" });
    const free = await createTransfer(fx.finance, { transferDate: OLD, fromAccountId: fx.cashAcctId, toAccountId: fx.bankAcctId, amount: 200_000 });
    expect((await reverseTransfer(fx.finance, free.id, { reason: "Salah transfer" })).entryType).toBe("REVERSAL");
  });

  it("item yang tidak tercocok tetap dapat dibalik seperti biasa; arsip draft melepas pencocokan sehingga dapat dibalik", async () => {
    const free = await manualEntry();
    expect((await reverseEntry(fx.finance, free.id, { reason: "Salah catat" })).entryType).toBe("REVERSAL");
    const e = await manualEntry(OLD, 120_000);
    const { st, lines } = await stmt([{ date: OLD, desc: "BIAYA", out: 120_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "CASH_ENTRY", id: e.id }] });
    expect((await err(reverseEntry(fx.finance, e.id, { reason: "Salah catat" })))?.code).toBe("CONFLICT");
    await archiveStatement(fx.finance, st.id, { reason: "Salah impor berkas" });
    expect((await reverseEntry(fx.finance, e.id, { reason: "Salah catat" })).entryType).toBe("REVERSAL");
  });

  it("jaring pengaman data lama: pembalik atas transaksi yang tercocok tampil sebagai PERINGATAN (tidak menghalangi), bukan lolos diam-diam", async () => {
    const e = await manualEntry();
    const { st, lines } = await stmt([{ date: OLD, desc: "BIAYA", out: 100_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "CASH_ENTRY", id: e.id }] });
    expect((await ws(st.id)).summary.warnings).toEqual([]);
    // keadaan lama (sebelum aturan ini): pembalik dicatat langsung — dilewati lewat jalur internal Koreksi
    await transaction((tx) => reverseEntryTx(tx, fx.finance, e.id, "Pembalikan lama", { allowMatchedInDraft: true }));
    const w = await ws(st.id);
    expect(w.summary.difference).toBe(0); // selisih 0 — itulah sebabnya tak terlihat tanpa peringatan
    expect(w.summary.canFinalize).toBe(true); // peringatan tidak menghalangi
    expect(w.summary.warnings).toHaveLength(1);
    expect(w.summary.warnings[0]).toMatch(/membalik transaksi yang sudah dicocokkan dengan mutasi bank/);
    expect(w.outstanding.filter((o) => o.reversesMatched)).toHaveLength(1);
  });
});

describe("K4. pesan jelas untuk pihak yang kalah balapan", () => {
  it("dua pembuatan entri dari baris yang sama tanpa melewati kunci service: satu lolos, yang lain mendapat pesan jelas (bukan 409 umum)", async () => {
    const { lines } = await stmt([{ date: OLD, desc: "BIAYA BERSAMAAN", out: 15_000 }]);
    const input = parseEntryInput(fx.finance, { entryDate: OLD, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1800"), direction: "OUT", amount: 15_000, description: "Biaya bersamaan" });
    const run = () => transaction((tx) => createEntryTx(tx, fx.finance, input, { bankLineId: lines[0]! }));
    const r = await Promise.allSettled([run(), run(), run()]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    for (const x of r.filter((y) => y.status === "rejected")) {
      const e = (x as PromiseRejectedResult).reason as AppError;
      expect(e.code).toBe("CONFLICT");
      expect(e.message).toMatch(/sudah diproses pengguna lain/);
      expect(e.extra).toMatchObject({ reason: "LINE_ENTRY_EXISTS" });
    }
    expect(await prisma.cashEntry.count({ where: { bankLineId: lines[0]! } })).toBe(1);
  });

  it("lewat service: dua Finance Manager bersamaan → satu entri; yang kalah mendapat LINE_ENTRY_EXISTS dengan pesan jelas", async () => {
    const { lines } = await stmt([{ date: OLD, desc: "BIAYA BERSAMAAN", out: 15_000 }]);
    BIAYA.counterAccountId = c("6-1800");
    const r = await Promise.allSettled([createEntryForLine(fx.finance, lines[0]!, BIAYA), createEntryForLine(fx.finance, lines[0]!, BIAYA), createEntryForLine(fx.staff, lines[0]!, BIAYA)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    for (const x of r.filter((y) => y.status === "rejected")) {
      const e = (x as PromiseRejectedResult).reason as AppError;
      // yang kalah: baris sudah punya entri aktif (LINE_ENTRY_EXISTS), atau pemenang sudah selesai dan baris sudah tercocok penuh (LINE_ALREADY_MATCHED)
      expect(["LINE_ENTRY_EXISTS", "LINE_ALREADY_MATCHED"]).toContain((e.extra as { reason?: string } | undefined)?.reason);
      expect(e.message.length).toBeGreaterThan(20);
      expect(e.message).not.toMatch(/Data dengan nilai yang sama/);
    }
    expect(await prisma.cashEntry.count({ where: { bankLineId: lines[0]! } })).toBe(1);
  });
});
