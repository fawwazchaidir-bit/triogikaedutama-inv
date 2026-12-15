import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { createCreditNote, issueCreditNote } from "@/server/services/credit-notes";
import { getAccrualOpeningWizard } from "@/server/services/accrual-opening";
import type { AppError } from "@/server/errors";

/**
 * P0-7 (K-11, audit C-06): pesan galat menyebut sisa tagihan setelah nota kredit + langkah SOP K-11; pembalikan refund yang terhalang nota kredit
 * menyebut nomor nota kredit penghalang dan sisa ruang; wizard saldo awal tanpa tanggal mulai → "Hubungi Administrator". Kode `reason` tidak berubah.
 * Invoice 7 × 2.000.000 + PPN 11% = 15.540.000 (fixture sama dengan creditnote-round1/2).
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const setAccrualStart = (d: string | null) => prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: d ? new Date(`${d}T00:00:00.000Z`) : null } });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e) => e)) as AppError | null;
const SOP = "Bila pelanggan sudah mentransfer lebih: nota kredit keliru → minta Finance Manager membatalkannya lalu catat pembayarannya; nota kredit benar → kelebihan dikembalikan ke pelanggan.";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await setAccrualStart("2027-01-01");
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

const ppnInvoice = async () => {
  const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
  return issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, taxConfigId: fx.ppnId, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id);
};
const pay = (invoiceId: string, date: string, amount: number) => { setDay(date); return recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate: date, amount, method: "Transfer", reference: `TRF-${tick}` }); };
const note = (invoiceId: string, amount: number, date: string) => { setDay(date); return createCreditNote(fx.finance, { invoiceId, creditNoteDate: date, amount, reason: "Potongan harga 1 peserta tidak hadir" }); };

describe("pesan galat K-11 / C-06", () => {
  it("pembayaran melebihi sisa setelah nota kredit & sisa habis oleh nota kredit: sisa + langkah SOP K-11; reason tetap", async () => {
    const inv = await ppnInvoice();
    await pay(inv.id, "2027-01-10", 7_770_000);
    await issueCreditNote(fx.finance, (await note(inv.id, 1_554_000, "2027-01-12")).id);
    const tooMuch = await err(pay(inv.id, "2027-01-13", 7_770_000));
    expect(tooMuch?.code).toBe("VALIDATION");
    expect(tooMuch?.message).toBe(`Nominal melebihi sisa tagihan setelah nota kredit (Rp 6.216.000). ${SOP}`);
    await pay(inv.id, "2027-01-13", 6_216_000);
    const settled = await err(pay(inv.id, "2027-01-14", 1));
    expect(settled?.extra).toMatchObject({ reason: "SETTLED_BY_CREDIT_NOTE" });
    expect(settled?.message).toBe(`Sisa tagihan invoice ini sudah habis oleh nota kredit (Rp 1.554.000); tidak ada yang perlu dibayar. Sisa tagihan setelah nota kredit Rp 0. ${SOP}`);
  });

  it("tanpa nota kredit: pesan lama tanpa SOP", async () => {
    const inv = await ppnInvoice();
    const e = await err(pay(inv.id, "2027-01-10", 15_540_001));
    expect(e?.message).toBe("Nominal melebihi sisa tagihan (Rp 15.540.000).");
  });

  it("pembalikan refund terhalang nota kredit: nomor nota kredit penghalang + sisa ruang", async () => {
    await setAccrualStart("2027-01-08"); // refund 7 Jan (< S) → tanpa nota kredit
    const inv = await ppnInvoice();
    const p = await pay(inv.id, "2027-01-06", 15_540_000);
    setDay("2027-01-07");
    const r = await refundPayment(fx.finance, p.id, { amount: 15_540_000, cashAccountId: fx.bankAcctId, refundDate: "2027-01-07", method: "Transfer", reason: "Peserta batal ikut program", requestKey: randomUUID() });
    const nk = await issueCreditNote(fx.finance, (await note(inv.id, 15_540_000, "2027-01-10")).id);
    setDay("2027-01-11");
    const e = await err(reversePayment(fx.finance, r.id, { reason: "Refund ternyata salah catat" }));
    expect(e?.extra).toMatchObject({ reason: "REFUND_REVERSAL_OVER_CREDIT", paidAfter: 15_540_000, credited: 15_540_000, blocking: [nk.number], room: 0 });
    expect(e?.message).toContain(`Nota kredit yang menghalangi: ${nk.number} (Rp 15.540.000); sisa ruang nota kredit setelah pembalikan Rp 0.`);
  });

  it("wizard saldo awal tanpa tanggal mulai → hubungi Administrator", async () => {
    await setAccrualStart(null);
    const w = await getAccrualOpeningWizard(fx.finance);
    expect(JSON.stringify(w)).toContain("Buku akrual belum diaktifkan (tanggal mulai diisi migrasi). Hubungi Administrator.");
    expect(JSON.stringify(w)).not.toContain("Pengaturan → Keuangan");
  });
});
