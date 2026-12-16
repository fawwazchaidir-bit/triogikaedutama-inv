import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { backfillRefundCreditNotes } from "@/server/services/credit-notes";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";

/**
 * P-09 (audit P0): versi TAJAM dari test P0-3 + jalur PEMBATALAN nota kredit dengan flag `fms.credit_note_backfill` menyala.
 * Skenario sama dengan creditnote-backfill-gate.test.ts (file lama tidak diubah):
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

const CANCEL_LOCKED = /Buku sudah ditutup sampai 2026-10-31: pembatalan nota kredit bertanggal 2026-10-\d\d ditolak/;

describe("P-09 jalur terbit & batal nota kredit dengan flag backfill menyala", () => {
  it("NK refund bertanggal ≠ refund: flag TIDAK memberi pintas (tidak sama persis) → tepat pesan kunci buku untuk tanggal NK itu", async () => {
    const { inv, rA } = await scenario();
    const wrongDate = `INSERT INTO credit_notes ("id","number","numberScope","numberSeq","invoiceId","creditNoteDate","amount","vatAmount","reason","status","refundPaymentId","createdById","updatedAt","issuedAt","issuedById")
      VALUES (gen_random_uuid(), 'NK/2026/9102', '2026', 9102, $1::uuid, '2026-10-08', 300000, 0, 'refund', 'ISSUED', $2::uuid, $3::uuid, now(), now(), $3::uuid)`;
    const m = await msgOf(withFlag(wrongDate, inv, rA, fx.finance.userId));
    expect(m).toMatch(/Buku sudah ditutup sampai 2026-10-31: nota kredit bertanggal 2026-10-08 tidak dapat diterbitkan/);
    expect(await prisma.creditNote.count({ where: { number: "NK/2026/9102" } })).toBe(0);
  });

  it("batal NK MANUAL bertanggal di bulan tertutup (flag on) → ditolak kunci buku", async () => {
    const { inv } = await scenario();
    const id = randomUUID();
    // NK manual terbit di Oktober disiapkan tanpa pagar (replica) — kondisi yang hanya mungkin bila sudah ada sebelum Oktober ditutup.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRawUnsafe(`INSERT INTO credit_notes ("id","number","numberScope","numberSeq","invoiceId","creditNoteDate","amount","vatAmount","reason","status","createdById","updatedAt","issuedAt","issuedById")
        VALUES ($1::uuid, 'NK/2026/9101', '2026', 9101, $2::uuid, '2026-10-20', 100000, 0, 'Potongan harga uji P-09', 'ISSUED', $3::uuid, now(), now(), $3::uuid)`, id, inv, fx.finance.userId);
    });
    const cancel = `UPDATE credit_notes SET "status" = 'CANCELLED', "cancelledAt" = now(), "cancelledById" = '${fx.finance.userId}', "cancelDate" = '2026-10-25', "cancelReason" = 'uji P-09' WHERE "id" = '${id}'`;
    expect(await msgOf(withFlag(cancel))).toMatch(CANCEL_LOCKED);
    expect((await prisma.creditNote.findUniqueOrThrow({ where: { id } })).status).toBe("ISSUED");
  });

  it("batal NK REFUND tanpa pembalikan refund-nya (flag on) → ditolak; pembatalan tetap ISSUED", async () => {
    const { rA } = await scenario();
    expect(await backfillRefundCreditNotes(null)).toBe(2);
    const nk = await prisma.creditNote.findFirstOrThrow({ where: { refundPaymentId: rA } });
    const cancel = `UPDATE credit_notes SET "status" = 'CANCELLED', "cancelledAt" = now(), "cancelledById" = '${fx.finance.userId}', "cancelDate" = '2026-10-25', "cancelReason" = 'uji P-09' WHERE "id" = '${nk.id}'`;
    const m = await msgOf(withFlag(cancel));
    expect(m).toMatch(/Nota kredit dari refund hanya batal bersama pembalikan refund-nya \(refund masih aktif\)/);
    expect((await prisma.creditNote.findUniqueOrThrow({ where: { id: nk.id } })).status).toBe("ISSUED");
  });
});
