import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import { createEntry, createTransfer, reverseEntry, reverseTransfer } from "@/server/services/cash-entries";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, reversePayment } from "@/server/services/payments";
import { autoMatchStatement, createStatement, getStatementWorkspace, matchLine } from "@/server/services/bank-reconciliation";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * Pencocokan bank vs pembalikan yang SERENTAK pada item yang sama (entri kas, pembayaran, transfer). Kedua jalur dulu memakai kunci berbeda
 * (kunci rekening koran vs kunci entri/invoice) sehingga dapat sama-sama lolos: transaksi tercocok sekaligus dibalik (kas palsu).
 * Kini keduanya memakai kunci penasihat per item yang SAMA dan membaca keadaan terbaru setelah kunci.
 */
const TODAY = todayIso("Asia/Jakarta");
const YEAR = testYear(TODAY);
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: `${YEAR}-01-01` });
});
afterAll(async () => { await prisma.$disconnect(); });

const c = (code: string) => fx.coa[code]!;
type L = { desc: string; out?: number; in?: number };
async function stmt(lines: L[]) {
  const sum = lines.reduce((s, l) => s + (l.in ?? 0) - (l.out ?? 0), 0);
  const d = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  const n = (v: number) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const csv = `Tanggal;Keterangan;Referensi;Debet;Kredit\n${lines.map((l) => `${d(TODAY)};${l.desc};;${l.out ? n(l.out) : ""};${l.in ? n(l.in) : ""}`).join("\n")}\n`;
  const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: `${YEAR}-01-01`, periodEnd: TODAY, openingBalance: 10_000_000, closingBalance: 10_000_000 + sum, label: "serentak", csv: { text: csv } });
  const w = await getStatementWorkspace(fx.finance, st.id);
  return { st, lineIds: w.lines.map((x) => x.id) };
}
const entry = (amount: number) => createEntry(fx.finance, { entryDate: TODAY, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1800"), amount, description: `Biaya ${amount}` });
type ItemType = "CASH_ENTRY" | "PAYMENT" | "TRANSFER";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Tahan kunci penasihat item pada koneksi LAIN sampai `release()`; layanan yang memakai kunci yang sama harus menunggu. */
async function holdItemLock(type: ItemType, id: string) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let ready!: () => void;
  const acquired = new Promise<void>((r) => { ready = r; });
  const tx = prisma.$transaction(async (t) => {
    await t.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`bank-item:${type}:${id}`}, 0))`;
    ready();
    await gate;
  }, { timeout: 20_000 });
  await acquired;
  return { release: async () => { release(); await tx; } };
}
async function blocksUntilReleased(start: () => Promise<unknown>, lock: { release: () => Promise<void> }) {
  let settled = false;
  const p = start().then(() => { settled = true; }, () => { settled = true; });
  await sleep(400);
  expect(settled, "layanan harus menunggu kunci item yang ditahan").toBe(false);
  await lock.release();
  await p;
  expect(settled).toBe(true);
}

describe("kunci item bersama: jalur pencocokan dan jalur pembalikan saling menunggu", () => {
  it("entri kas: pembalikan, pencocokan manual, dan pencocokan otomatis menunggu kunci item yang ditahan", async () => {
    const e = await entry(100_000);
    const { st, lineIds } = await stmt([{ desc: "BIAYA", out: 100_000 }]);
    let lock = await holdItemLock("CASH_ENTRY", e.id);
    await blocksUntilReleased(() => reverseEntry(fx.finance, e.id, { reason: "Salah catat" }), lock);
    const e2 = await entry(100_000);
    lock = await holdItemLock("CASH_ENTRY", e2.id);
    await blocksUntilReleased(() => matchLine(fx.finance, lineIds[0]!, { items: [{ type: "CASH_ENTRY", id: e2.id }] }), lock);
    // otomatis: lepas pencocokan lalu uji
    await prisma.bankMatch.deleteMany({ where: { statementId: st.id } });
    lock = await holdItemLock("CASH_ENTRY", e2.id);
    await blocksUntilReleased(() => autoMatchStatement(fx.finance, st.id), lock);
  });

  it("pembayaran invoice dan transfer: pembalikan dan pencocokan menunggu kunci item", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: `${YEAR}-01-02` }))).id);
    const p = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: TODAY, amount: 1_000_000, method: "Transfer", reference: "KUNCI-1" });
    const p2 = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: TODAY, amount: 2_000_000, method: "Transfer", reference: "KUNCI-2" });
    const t = await createTransfer(fx.finance, { transferDate: TODAY, fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 300_000 });
    const t2 = await createTransfer(fx.finance, { transferDate: TODAY, fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 400_000 });
    const { lineIds } = await stmt([{ desc: "SETORAN", in: 2_000_000 }, { desc: "TRF", out: 400_000 }]);
    let lock = await holdItemLock("PAYMENT", p.id);
    await blocksUntilReleased(() => reversePayment(fx.finance, p.id, { reason: "Salah invoice" }), lock);
    lock = await holdItemLock("PAYMENT", p2.id);
    await blocksUntilReleased(() => matchLine(fx.finance, lineIds[0]!, { items: [{ type: "PAYMENT", id: p2.id }] }), lock);
    lock = await holdItemLock("TRANSFER", t.id);
    await blocksUntilReleased(() => reverseTransfer(fx.finance, t.id, { reason: "Salah akun" }), lock);
    lock = await holdItemLock("TRANSFER", t2.id);
    await blocksUntilReleased(() => matchLine(fx.finance, lineIds[1]!, { items: [{ type: "TRANSFER", id: t2.id }] }), lock);
  });
});

describe("urutan pencocokan vs pembalikan atas item yang sama (ditentukan tepat lewat antrean kunci)", () => {
  const outcome = (r: PromiseSettledResult<unknown>[]) => r.map((x) => (x.status === "fulfilled" ? "OK" : (((x as PromiseRejectedResult).reason as AppError).extra?.reason as string | undefined) ?? ((x as PromiseRejectedResult).reason as AppError).code));
  /** Kedua jalur diantre pada kunci item yang ditahan; `first` mengantre lebih dulu sehingga mendapat giliran pertama saat kunci dilepas. */
  async function inOrder(type: ItemType, id: string, first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const lock = await holdItemLock(type, id);
    const p1 = Promise.allSettled([first()]);
    await sleep(300);
    const p2 = Promise.allSettled([second()]);
    await sleep(300);
    await lock.release();
    const [r1, r2] = await Promise.all([p1, p2]);
    return [outcome(r1)[0], outcome(r2)[0]] as const;
  }

  it("entri kas: pencocokan antre lebih dulu → pembalikan ditolak (tidak pernah dibalik SETELAH tercocok)", async () => {
    const e = await entry(100_000);
    const { lineIds } = await stmt([{ desc: "BIAYA", out: 100_000 }]);
    const [m, v] = await inOrder("CASH_ENTRY", e.id, () => matchLine(fx.finance, lineIds[0]!, { items: [{ type: "CASH_ENTRY", id: e.id }] }), () => reverseEntry(fx.finance, e.id, { reason: "Salah catat" }));
    expect([m, v]).toEqual(["OK", "ITEM_MATCHED_IN_STATEMENT"]);
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(0);
    expect(await prisma.bankMatch.count()).toBe(1);
  });

  it("entri kas: pembalikan antre lebih dulu → pencocokan membaca keadaan terbaru, tetap sah, dan pembalik yang belum tercocok DITANDAI peringatan", async () => {
    const e = await entry(100_000);
    const { st, lineIds } = await stmt([{ desc: "BIAYA", out: 100_000 }]);
    const [v, m] = await inOrder("CASH_ENTRY", e.id, () => reverseEntry(fx.finance, e.id, { reason: "Salah catat" }), () => matchLine(fx.finance, lineIds[0]!, { items: [{ type: "CASH_ENTRY", id: e.id }] }));
    expect([v, m]).toEqual(["OK", "OK"]);
    const w = await getStatementWorkspace(fx.finance, st.id);
    const rev = w.outstanding.find((i) => i.reversesMatched);
    expect(rev, "pembalik atas transaksi tercocok ditandai").toBeTruthy();
    expect(w.summary.warnings.join(" ")).toMatch(/pembalik|membalik/i);
  });

  it("pembayaran invoice dan transfer: pola yang sama (pencocokan lebih dulu → pembalikan ditolak)", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: `${YEAR}-01-02` }))).id);
    const p = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: TODAY, amount: 1_000_000, method: "Transfer", reference: "URUT-1" });
    const t = await createTransfer(fx.finance, { transferDate: TODAY, fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 300_000 });
    const { lineIds } = await stmt([{ desc: "SETORAN", in: 1_000_000 }, { desc: "TRF", out: 300_000 }]);
    expect(await inOrder("PAYMENT", p.id, () => matchLine(fx.finance, lineIds[0]!, { items: [{ type: "PAYMENT", id: p.id }] }), () => reversePayment(fx.finance, p.id, { reason: "Salah invoice" }))).toEqual(["OK", "ITEM_MATCHED_IN_STATEMENT"]);
    expect(await inOrder("TRANSFER", t.id, () => matchLine(fx.finance, lineIds[1]!, { items: [{ type: "TRANSFER", id: t.id }] }), () => reverseTransfer(fx.finance, t.id, { reason: "Salah akun" }))).toEqual(["OK", "ITEM_MATCHED_IN_STATEMENT"]);
    expect(await prisma.payment.count({ where: { entryType: "REVERSAL" } })).toBe(0);
    expect(await prisma.cashTransfer.count({ where: { entryType: "REVERSAL" } })).toBe(0);
  });

  it("pencocokan OTOMATIS vs pembalikan: otomatis antre lebih dulu → pembalikan ditolak; pembalikan antre lebih dulu → otomatis tetap sah dan pembalik ditandai", async () => {
    const e1 = await entry(100_000);
    const e2 = await entry(200_000);
    const { st } = await stmt([{ desc: "BIAYA A", out: 100_000 }, { desc: "BIAYA B", out: 200_000 }]);
    // otomatis lebih dulu
    const [a1, r1] = await inOrder("CASH_ENTRY", e1.id, () => autoMatchStatement(fx.finance, st.id), () => reverseEntry(fx.finance, e1.id, { reason: "Salah catat" }));
    expect([a1, r1]).toEqual(["OK", "ITEM_MATCHED_IN_STATEMENT"]);
    expect(await prisma.bankMatch.count({ where: { sourceId: e1.id } })).toBe(1);
    expect(await prisma.cashEntry.count({ where: { reversesEntryId: e1.id } })).toBe(0);
    // pembalikan lebih dulu: otomatis tetap sah (urutan: dibalik lalu dicocokkan) dan pembalik yang belum tercocok ditandai peringatan
    await prisma.bankMatch.deleteMany();
    const [r2, a2] = await inOrder("CASH_ENTRY", e2.id, () => reverseEntry(fx.finance, e2.id, { reason: "Salah catat" }), () => autoMatchStatement(fx.finance, st.id));
    expect([r2, a2]).toEqual(["OK", "OK"]);
    expect(await prisma.bankMatch.count({ where: { sourceId: e2.id } })).toBe(1);
    const w = await getStatementWorkspace(fx.finance, st.id);
    expect(w.outstanding.filter((i) => i.reversesMatched)).toHaveLength(1);
  });

  it("balapan acak (entri kas, 20×): tanpa kebuntuan/galat tak terduga; hasil selalu salah satu urutan sah (pencocokan menang, atau dibalik lebih dulu lalu dicocokkan + ditandai)", async () => {
    const amounts = Array.from({ length: 20 }, (_, i) => 100_000 + i * 1_000);
    const items = await Promise.all(amounts.map((a) => entry(a)));
    const { st, lineIds } = await stmt(amounts.map((a) => ({ desc: `BIAYA ${a}`, out: a })));
    for (let i = 0; i < items.length; i++) {
      const r = await Promise.allSettled([
        matchLine(fx.finance, lineIds[i]!, { items: [{ type: "CASH_ENTRY", id: items[i]!.id }] }),
        reverseEntry(fx.finance, items[i]!.id, { reason: "Salah catat" }),
      ]);
      const [m, v] = outcome(r);
      expect(m, `balapan #${i}`).toBe("OK"); // pencocokan selalu berhasil (dibalik lebih dulu pun tetap sah)
      expect(["OK", "ITEM_MATCHED_IN_STATEMENT"], `balapan #${i}: ${m}/${v}`).toContain(v);
    }
    const w = await getStatementWorkspace(fx.finance, st.id);
    const reversed = await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } });
    expect(w.outstanding.filter((i) => i.reversesMatched)).toHaveLength(reversed); // setiap pembalik atas transaksi tercocok tertandai
  }, 180_000);
});

describe("transaksi yang SUDAH dibalik dan pencocokan otomatis", () => {
  it("transaksi berlaku (pengganti) diutamakan atas yang sudah dibalik; pasangan + pengganti dalam satu kumpulan manual tetap sah", async () => {
    const orig = await entry(100_000);
    const rev = await reverseEntry(fx.finance, orig.id, { reason: "Salah catat" });
    const { st, lineIds } = await stmt([{ desc: "BIAYA", out: 100_000 }]);
    const replacement = await entry(100_000);
    expect((await autoMatchStatement(fx.finance, st.id)).matched).toBe(1);
    expect((await prisma.bankMatch.findFirstOrThrow()).sourceId).toBe(replacement.id); // pengganti berlaku dipilih, bukan yang sudah dibalik
    await prisma.bankMatch.deleteMany();
    await matchLine(fx.finance, lineIds[0]!, { items: [{ type: "CASH_ENTRY", id: orig.id }, { type: "CASH_ENTRY", id: rev.id }, { type: "CASH_ENTRY", id: replacement.id }] });
    expect(await prisma.bankMatch.count()).toBe(3);
    void randomUUID;
  });

  it("tanpa kandidat berlaku, yang sudah dibalik tetap dipakai (uang memang bergerak di bank) dan pembaliknya yang belum tercocok ditandai peringatan", async () => {
    const orig = await entry(100_000);
    await reverseEntry(fx.finance, orig.id, { reason: "Salah catat" });
    const { st } = await stmt([{ desc: "BIAYA", out: 100_000 }]);
    expect((await autoMatchStatement(fx.finance, st.id)).matched).toBe(1);
    expect((await prisma.bankMatch.findFirstOrThrow()).sourceId).toBe(orig.id);
    const w = await getStatementWorkspace(fx.finance, st.id);
    expect(w.outstanding.some((i) => i.reversesMatched)).toBe(true);
    expect(w.summary.warnings.join(" ")).toMatch(/pembalik|membalik/i);
  });

  it("PASANGAN: pembayaran dibalik padahal uang benar-benar masuk lalu keluar (dua mutasi bank) → otomatis mencocokkan asli ke mutasi masuk dan pembalik ke mutasi keluar", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: `${YEAR}-01-02` }))).id);
    const p = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: TODAY, amount: 4_000_000, method: "Transfer", reference: "PASANGAN-1" });
    const rev = await reversePayment(fx.finance, p.id, { reason: "Transfer ternyata milik pelanggan lain" });
    const { st } = await stmt([{ desc: "TRF MASUK", in: 4_000_000 }, { desc: "TRF KELUAR", out: 4_000_000 }]);
    expect((await autoMatchStatement(fx.finance, st.id)).matched).toBe(2);
    const w = await getStatementWorkspace(fx.finance, st.id);
    expect(w.lines[0]!.matches[0]).toMatchObject({ itemKey: `PAYMENT:${p.id}` });
    expect(w.lines[1]!.matches[0]).toMatchObject({ itemKey: `PAYMENT:${rev.id}` });
    expect(w.summary).toMatchObject({ unmatchedLines: 0, difference: 0 });
    expect(w.outstanding.filter((i) => i.reversesMatched)).toHaveLength(0); // pembalik ikut tercocok (pasangan sah): tidak ada yang beredar
  });
});
