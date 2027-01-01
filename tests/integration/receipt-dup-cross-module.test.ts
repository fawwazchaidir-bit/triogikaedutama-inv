import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, makeProof, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, reversePayment } from "@/server/services/payments";
import { createEntry } from "@/server/services/cash-entries";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * PENGAMAN GANDA LINTAS MODUL — uang yang sama tidak boleh lolos tanpa peringatan lewat tiga pintu: DP saat invoice terbit, pembayaran invoice biasa, dan penerimaan lain
 * (entri kas masuk), pada SEMUA urutan, termasuk dua pengguna hampir bersamaan. Lanjut tetap boleh bila memang dua penerimaan berbeda (konfirmasi + alasan).
 */
const TODAY = todayIso("Asia/Jakarta");
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const D = (n: number) => addDays(TODAY, -n);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const outcome = (p: Promise<unknown>) => p.then(() => "OK" as const, (e: unknown) => ((e as AppError).code === "DUPLICATE_SUSPECTED" ? "DUP" as const : `ERR:${(e as AppError).message}` as const));

let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: `${testYear(TODAY)}-01-01` });
});
afterAll(async () => { await prisma.$disconnect(); });

const post = (actor: Fixtures["finance"], over: Record<string, unknown> = {}) =>
  createEntry(actor, { requestKey: randomUUID(), entryDate: D(1), cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 5_000_000, description: "Setoran pelanggan", ...over }, { requireKey: true });
const invoice = async (note: string, extra: Record<string, unknown> = {}) =>
  createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(20), paymentTermDays: 30, lines: [{ ...demiChefInput(fx).lines[0]!, description: note }], ...extra }));
const dpDraft = (amount: number, over: Record<string, unknown> = {}) => invoice(`DP ${amount}`, { downPayment: amount, dpReceivedDate: D(2), dpCashAccountId: fx.bankAcctId, dpMethod: "Transfer", dpReference: `DP-${amount}`, ...over });
const pay = (invoiceId: string, over: Record<string, unknown> = {}) =>
  recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate: D(1), amount: 5_000_000, method: "Transfer", reference: "TRF-1", requestKey: randomUUID(), ...over });

describe("urutan 1: DP / pembayaran invoice DICATAT LEBIH DULU → penerimaan lain yang sama ditahan", () => {
  it("DP lebih dulu: entri kas masuk serupa → 409 DUPLICATE_SUSPECTED dengan rincian DP; tanpa alasan ditolak; dengan konfirmasi + alasan tercatat", async () => {
    const d = await dpDraft(5_000_000);
    const inv = await issueInvoice(fx.finance, d.id);
    const e = await err(post(fx.finance));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra).toMatchObject({ reason: "SIMILAR_INVOICE_PAYMENT", similarPayment: { type: "PAYMENT", isDownPayment: true, amount: 5_000_000, invoiceNumber: inv.number } });
    expect(e?.message).toMatch(/invoice/i);
    expect(await prisma.cashEntry.count()).toBe(0); // tidak ada entri yang terbentuk
    expect((await err(post(fx.finance, { confirmDuplicate: true })))?.fieldErrors).toHaveProperty("duplicateReason");
    expect(await prisma.cashEntry.count()).toBe(0);
    const ok = await post(fx.finance, { confirmDuplicate: true, duplicateReason: "Dua setoran berbeda: DP program A dan setoran sponsor B (mutasi terpisah)" });
    expect(ok.entryType).toBe("ENTRY");
    const row = await prisma.cashEntry.findUniqueOrThrow({ where: { id: ok.id } });
    expect(row.duplicateOverrideReason).toMatch(/sponsor B/);
  });

  it("pembayaran invoice BIASA (bukan DP) lebih dulu: entri kas masuk serupa juga ditahan; dilihat dari invoice mana saja pada akun yang sama", async () => {
    const d = await invoice("Biasa");
    const inv = await issueInvoice(fx.finance, d.id);
    await pay(inv.id);
    const e = await err(post(fx.finance));
    expect(e?.extra).toMatchObject({ reason: "SIMILAR_INVOICE_PAYMENT", similarPayment: { type: "PAYMENT", isDownPayment: false, invoiceNumber: inv.number } });
  });

  it("bukan serupa → tidak ditahan: nominal beda, akun beda, di luar ±7 hari, arah keluar, pembayaran yang sudah DIBALIK", async () => {
    const inv = await issueInvoice(fx.finance, (await invoice("Cek bukan serupa")).id);
    const p = await pay(inv.id, { amount: 5_000_000, paymentDate: D(1) });
    await post(fx.finance, { amount: 5_000_001 }); // nominal beda
    await post(fx.finance, { cashAccountId: fx.cashAcctId }); // akun beda
    await post(fx.finance, { entryDate: D(9) }); // 8 hari dari pembayaran (D(1)) → di luar ±7 hari
    await post(fx.finance, { direction: "OUT", counterAccountId: fx.coa["6-1800"], amount: 5_000_000, description: "Biaya", payee: "Toko", proofFileId: await makeProof(fx.finance) }); // pengeluaran tidak dibandingkan dengan uang masuk
    await reversePayment(fx.finance, p.id, { reason: "Salah catat (dibalik)" });
    const afterReverse = await post(fx.finance, { amount: 5_000_000, entryDate: D(0) }); // pembayaran dibalik tidak dihitung
    expect(afterReverse.entryType).toBe("ENTRY");
  });
});

describe("urutan 2: PENERIMAAN LAIN lebih dulu → DP dan pembayaran invoice yang sama ditahan", () => {
  it("DP diterbitkan setelah penerimaan lain: ditahan (DP_SIMILAR_BOOK_ITEM) dan lanjut dengan alasan; ATOMIK — tanpa konfirmasi tidak ada nomor/DP", async () => {
    await post(fx.finance);
    const d = await dpDraft(5_000_000);
    const e = await err(issueInvoice(fx.finance, d.id));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra).toMatchObject({ reason: "DP_SIMILAR_BOOK_ITEM" });
    expect((e?.extra as { similar: { type: string }[] }).similar.map((s) => s.type)).toContain("CASH_ENTRY");
    expect(await prisma.payment.count()).toBe(0);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: d.id } })).status).toBe("DRAFT");
    const ok = await issueInvoice(fx.finance, d.id, { confirmDuplicate: true, duplicateReason: "DP program A berbeda dari setoran sponsor B" });
    expect(ok.status).toBe("ISSUED");
    expect((await prisma.payment.findFirstOrThrow({ where: { invoiceId: d.id } })).duplicateOverrideReason).toMatch(/sponsor B/);
  });

  it("pembayaran invoice biasa dicatat setelah penerimaan lain (menunggu persetujuan pun dihitung): 409 SIMILAR_CASH_ENTRY; lanjut dengan konfirmasi + alasan tersimpan pada pembayaran", async () => {
    const inv = await issueInvoice(fx.finance, (await invoice("Biasa 2")).id);
    await createEntry(fx.staff, { requestKey: randomUUID(), entryDate: D(1), cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 5_000_000, description: "Setoran dicatat staf" }, { requireKey: true }); // staf → menunggu persetujuan
    const e = await err(pay(inv.id));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra).toMatchObject({ reason: "SIMILAR_CASH_ENTRY", similarReceipt: { type: "CASH_ENTRY", amount: 5_000_000, status: "PENDING" } });
    expect(await prisma.payment.count()).toBe(0);
    expect((await err(pay(inv.id, { confirmDuplicate: true })))?.fieldErrors).toHaveProperty("duplicateReason");
    const ok = await pay(inv.id, { confirmDuplicate: true, duplicateReason: "Setoran staf itu program lain; ini pelunasan invoice (mutasi terpisah)" });
    expect(ok.entryType).toBe("PAYMENT");
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: ok.id } })).duplicateOverrideReason).toMatch(/pelunasan invoice/);
  });

  it("pembayaran yang TIDAK serupa dengan entri mana pun tetap tidak mendapat peringatan baru (tanpa gesekan tambahan)", async () => {
    await post(fx.finance, { amount: 4_000_000 });
    const inv = await issueInvoice(fx.finance, (await invoice("Biasa 3")).id);
    expect((await pay(inv.id)).entryType).toBe("PAYMENT");
  });
});

describe("dua pengguna hampir bersamaan: tidak pernah dua-duanya lolos tanpa peringatan", () => {
  it("DP diterbitkan SERENTAK dengan penerimaan lain yang sama (6 putaran): tepat satu lolos, yang kedua mendapat peringatan", async () => {
    for (let i = 0; i < 6; i++) {
      const amount = 5_000_000 + (i + 1) * 1_000; // nominal unik per putaran
      const d = await dpDraft(amount, { dpReference: `DP-RACE-${i}` });
      const [a, b] = await Promise.all([outcome(issueInvoice(fx.finance, d.id)), outcome(post(fx.finance, { amount, description: `Setoran serentak ${i}` }))]);
      expect([a, b].sort(), `putaran ${i}: ${a}/${b}`).toEqual(["DUP", "OK"]);
    }
  });

  it("pembayaran invoice biasa SERENTAK dengan penerimaan lain yang sama (6 putaran): tepat satu lolos", async () => {
    for (let i = 0; i < 6; i++) {
      const amount = 3_000_000 + (i + 1) * 1_000;
      const inv = await issueInvoice(fx.finance, (await invoice(`Race ${i}`)).id);
      const [a, b] = await Promise.all([outcome(pay(inv.id, { amount })), outcome(post(fx.finance, { amount, description: `Setoran serentak ${i}` }))]);
      expect([a, b].sort(), `putaran ${i}: ${a}/${b}`).toEqual(["DUP", "OK"]);
    }
  });

  it("dua DP berbeda invoice dengan nominal+akun sama diterbitkan serentak: tepat satu lolos; dua penerimaan lain serentak: tepat satu lolos (kunci yang sama, tanpa kebuntuan)", async () => {
    const amount = 7_000_000;
    const d1 = await dpDraft(amount, { dpReference: "DP-X1" }), d2 = await dpDraft(amount, { dpReference: "DP-X2" });
    const dp = await Promise.all([outcome(issueInvoice(fx.finance, d1.id)), outcome(issueInvoice(fx.finance, d2.id))]);
    expect(dp.sort()).toEqual(["DUP", "OK"]);
    const amount2 = 8_000_000;
    const en = await Promise.all([outcome(post(fx.finance, { amount: amount2 })), outcome(post(fx.finance, { amount: amount2 }))]);
    expect(en.sort()).toEqual(["DUP", "OK"]);
  });
});
