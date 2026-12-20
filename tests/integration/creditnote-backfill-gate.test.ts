import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { backfillRefundCreditNotes } from "@/server/services/credit-notes";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";

/**
 * P0-3 (audit B-03): pintas kunci buku `fms.credit_note_backfill` tidak lagi cukup sendirian.
 * Skenario (S sintetis 1 Okt 2026; jam database Desember 2026 agar Oktober dapat ditutup):
 *   invoice 5 Okt Rp2.000.000 (tanpa PPN), bayar 6 Okt Rp1.000.000, refund A 7 Okt Rp300.000; bayar 8 Okt Rp200.000, refund B 9 Okt Rp200.000
 *   lalu refund B dibalik 10 Okt — semuanya SEBELUM buku akrual diaktifkan (tanpa nota kredit). September & Oktober ditutup, lalu S = 1 Okt.
 *   • backfill_refund_credit_notes() tetap berhasil: NK refund A terbit 7 Okt dan NK refund B terbit 9 Okt + batal 10 Okt — di bulan TERTUTUP.
 *   • dengan flag `on`: NK MANUAL bertanggal Oktober → ditolak kunci buku; NK refund bertanggal ≠ refund → ditolak;
 *     refund yang disisipkan BERSAMAAN dengan NK-nya untuk bulan tertutup → ditolak kunci buku.
 */
const S = "2026-10-01";
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const msgOf = async (p: Promise<unknown>) => { try { await p; return ""; } catch (e) { return e instanceof Error ? e.message : String(e); } };
const ackAll = (checks: { id: string; ok: boolean; severity: string }[]) => checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id);
const LOCKED = /Buku sudah ditutup sampai 2026-10-31: nota kredit bertanggal 2026-10-\d\d tidak dapat diterbitkan/;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-10-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

async function scenario() {
  const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2026-10-05", paymentTermDays: 30,
    lines: [{ productId: fx.productId, description: "Diklat Oktober", quantity: 1, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: null }],
  }))).id);
  const pay = (date: string, amount: number) => { setDay(date); return recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: date, amount, method: "Transfer", reference: `TRF-${tick}` }); };
  const refund = (paymentId: string, date: string, amount: number) => {
    setDay(date);
    return refundPayment(fx.finance, paymentId, { amount, cashAccountId: fx.bankAcctId, refundDate: date, method: "Transfer", reason: "Peserta batal ikut program", requestKey: randomUUID() });
  };
  const p1 = await pay("2026-10-06", 1_000_000);
  const rA = await refund(p1.id, "2026-10-07", 300_000);
  const p2 = await pay("2026-10-08", 200_000);
  const rB = await refund(p2.id, "2026-10-09", 200_000);
  setDay("2026-10-10");
  await reversePayment(fx.finance, rB.id, { reason: "Refund dibatalkan, transfer gagal" });
  setDay("2026-12-08");
  for (const month of [9, 10]) {
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month });
    await closePeriod(fx.finance, { year: 2026, month, acknowledge: ackAll(list.checks), note: `Tutup ${month}` });
  }
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
  return { inv: inv.id, rA: rA.id, rB: rB.id };
}
/** Satu transaksi dengan flag backfill menyala (seperti penyerang yang dapat menjalankan SQL). */
const withFlag = (sql: string, ...args: unknown[]) => prisma.$transaction(async (tx) => {
  await tx.$executeRawUnsafe(`SELECT set_config('fms.credit_note_backfill', 'on', true)`);
  await tx.$executeRawUnsafe(sql, ...args);
});

describe("pintas kunci buku nota kredit hanya untuk nota kredit refund yang sah", () => {
  it("flag on: NK manual di bulan tertutup ditolak; NK refund bertanggal ≠ refund ditolak; backfill tetap berhasil di bulan tertutup", async () => {
    const { inv, rA, rB } = await scenario();
    // NK manual: draft (lewat SQL) lalu terbit dengan flag menyala
    const manual = randomUUID();
    await prisma.$executeRawUnsafe(`INSERT INTO credit_notes ("id","invoiceId","creditNoteDate","amount","vatAmount","reason","status","createdById","updatedAt")
      VALUES ($1::uuid, $2::uuid, '2026-10-20', 100000, 0, 'Potongan harga uji P0-3', 'DRAFT', $3::uuid, now())`, manual, inv, fx.finance.userId);
    const issueManual = `UPDATE credit_notes SET "status" = 'ISSUED', "number" = 'NK/2026/9001', "numberScope" = '2026', "numberSeq" = 9001, "issuedAt" = now(), "issuedById" = '${fx.finance.userId}' WHERE "id" = '${manual}'`;
    expect(await msgOf(withFlag(issueManual))).toMatch(LOCKED);
    expect(await msgOf(prisma.$executeRawUnsafe(issueManual))).toMatch(LOCKED); // tanpa flag: sama

    // NK refund bertanggal ≠ tanggal refund (flag on) → ditolak
    const wrongDate = `INSERT INTO credit_notes ("id","number","numberScope","numberSeq","invoiceId","creditNoteDate","amount","vatAmount","reason","status","refundPaymentId","createdById","updatedAt","issuedAt","issuedById")
      VALUES (gen_random_uuid(), 'NK/2026/9002', '2026', 9002, $1::uuid, '2026-10-08', 300000, 0, 'refund', 'ISSUED', $2::uuid, $3::uuid, now(), now(), $3::uuid)`;
    expect(await msgOf(withFlag(wrongDate, inv, rA, fx.finance.userId))).toMatch(/Nota kredit refund harus sama persis dengan refund-nya|Buku sudah ditutup/);

    // backfill resmi: tetap berhasil atas refund lama pada bulan tertutup (terbit 7 Okt; terbit 9 Okt + batal 10 Okt)
    expect(await backfillRefundCreditNotes(null)).toBe(2);
    const notes = await prisma.creditNote.findMany({ where: { invoiceId: inv }, orderBy: { creditNoteDate: "asc" } });
    expect(notes.map((n) => [n.refundPaymentId, n.status, n.creditNoteDate.toISOString().slice(0, 10), n.cancelDate?.toISOString().slice(0, 10) ?? null])).toEqual([
      [rA, "ISSUED", "2026-10-07", null], [rB, "CANCELLED", "2026-10-09", "2026-10-10"], [null, "DRAFT", "2026-10-20", null],
    ]);
    expect((await prisma.companySettings.findUniqueOrThrow({ where: { id: 1 } })).booksLockedThrough?.toISOString().slice(0, 10)).toBe("2026-10-31");
  });

  it("flag on: refund yang disisipkan bersamaan dengan NK-nya untuk bulan tertutup → ditolak (baris refund harus sudah ada sebelumnya)", async () => {
    const { inv } = await scenario();
    const base = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv, entryType: "PAYMENT" }, orderBy: { paymentDate: "asc" } });
    const payId = randomUUID(), refId = randomUUID();
    const err = await msgOf(prisma.$transaction(async (tx) => {
      // pagar tabel pembayaran dimatikan DI DALAM transaksi (DDL transaksional): yang diuji di sini hanya pagar nota kredit
      await tx.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`SELECT set_config('fms.credit_note_backfill', 'on', true)`);
      await tx.$executeRawUnsafe(`INSERT INTO payments SELECT (jsonb_populate_record(NULL::payments, to_jsonb(p) || jsonb_build_object(
        'id', $2::text, 'paymentDate', '2026-10-15', 'requestKey', NULL, 'requestHash', NULL))).* FROM payments p WHERE p."id" = $1::uuid`, base.id, payId);
      await tx.$executeRawUnsafe(`INSERT INTO payments SELECT (jsonb_populate_record(NULL::payments, to_jsonb(p) || jsonb_build_object(
        'id', $2::text, 'entryType', 'REFUND', 'refundsPaymentId', $3::text, 'paymentDate', '2026-10-15', 'amount', -100000, 'withholdingAmount', 0, 'vatAmount', 0,
        'requestKey', NULL, 'requestHash', NULL, 'reason', 'refund uji'))).* FROM payments p WHERE p."id" = $1::uuid`, base.id, refId, payId);
      await tx.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); // dinyalakan lagi di transaksi yang sama (juga bila transaksi lolos)
      await tx.$executeRawUnsafe(`INSERT INTO credit_notes ("id","number","numberScope","numberSeq","invoiceId","creditNoteDate","amount","vatAmount","reason","status","refundPaymentId","createdById","updatedAt","issuedAt","issuedById")
        VALUES (gen_random_uuid(), 'NK/2026/9003', '2026', 9003, $1::uuid, '2026-10-15', 100000, 0, 'refund uji', 'ISSUED', $2::uuid, $3::uuid, now(), now(), $3::uuid)`, inv, refId, fx.finance.userId);
    }));
    expect(err).toMatch(LOCKED);
    expect(await prisma.payment.count({ where: { id: { in: [payId, refId] } } })).toBe(0); // seluruh transaksi batal
  });

  it("flag on: refund yang disisipkan di SAVEPOINT transaksi yang sama (subtransaksi) → tetap ditolak", async () => {
    const { inv } = await scenario();
    const base = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv, entryType: "PAYMENT" }, orderBy: { paymentDate: "asc" } });
    const payId = randomUUID(), refId = randomUUID();
    const err = await msgOf(prisma.$transaction(async (tx) => {
      // pagar tabel pembayaran dimatikan DI DALAM transaksi (DDL transaksional): yang diuji di sini hanya pagar nota kredit
      await tx.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`SELECT set_config('fms.credit_note_backfill', 'on', true)`);
      await tx.$executeRawUnsafe(`SAVEPOINT sisip_refund`);
      await tx.$executeRawUnsafe(`INSERT INTO payments SELECT (jsonb_populate_record(NULL::payments, to_jsonb(p) || jsonb_build_object(
        'id', $2::text, 'paymentDate', '2026-10-15', 'requestKey', NULL, 'requestHash', NULL))).* FROM payments p WHERE p."id" = $1::uuid`, base.id, payId);
      await tx.$executeRawUnsafe(`INSERT INTO payments SELECT (jsonb_populate_record(NULL::payments, to_jsonb(p) || jsonb_build_object(
        'id', $2::text, 'entryType', 'REFUND', 'refundsPaymentId', $3::text, 'paymentDate', '2026-10-15', 'amount', -100000, 'withholdingAmount', 0, 'vatAmount', 0,
        'requestKey', NULL, 'requestHash', NULL, 'reason', 'refund uji'))).* FROM payments p WHERE p."id" = $1::uuid`, base.id, refId, payId);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT sisip_refund`);
      await tx.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); // dinyalakan lagi di transaksi yang sama (juga bila transaksi lolos)
      await tx.$executeRawUnsafe(`INSERT INTO credit_notes ("id","number","numberScope","numberSeq","invoiceId","creditNoteDate","amount","vatAmount","reason","status","refundPaymentId","createdById","updatedAt","issuedAt","issuedById")
        VALUES (gen_random_uuid(), 'NK/2026/9004', '2026', 9004, $1::uuid, '2026-10-15', 100000, 0, 'refund uji', 'ISSUED', $2::uuid, $3::uuid, now(), now(), $3::uuid)`, inv, refId, fx.finance.userId);
    }));
    expect(err).toMatch(LOCKED);
    expect(await prisma.payment.count({ where: { id: { in: [payId, refId] } } })).toBe(0); // seluruh transaksi batal
  });
});
