import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, withoutCreditNoteGate, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import { createDraft, duplicateInvoice, getInvoice, issueInvoice, submitInvoice, updateDraft } from "@/server/services/invoices";
import { listPayments, recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { createEntry } from "@/server/services/cash-entries";
import { listCashAccountOptions } from "@/server/services/cash-accounts";
import { storeFile } from "@/server/services/files";
import { renderInvoicePdf } from "@/server/pdf/render";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * TAHAP 1 — akun kas/bank WAJIB untuk uang masuk/keluar baru, tanggal terhadap saldo awal, rincian DP di draft invoice (terbit + DP atomik, pengaman DP serupa),
 * dan "Catatan pembayaran (dicetak)". Dijaga di aplikasi DAN di basis data (SQL langsung pun ditolak).
 */
const TODAY = todayIso("Asia/Jakarta");
const YEAR = testYear(TODAY);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const OPEN = `${YEAR}-01-01`;
const D = (n: number) => addDays(TODAY, -n);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const tmp = mkdtempSync(path.join(tmpdir(), "dp-pdf-"));
const pdfText = (buf: Buffer, name: string) => { const f = path.join(tmp, `${name}.pdf`); writeFileSync(f, buf); return execFileSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" }).replace(/[ \t]+/g, " "); };

let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPEN });
});
afterAll(async () => { await prisma.$disconnect(); });

const issued = async (extra: Record<string, unknown> = {}) => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(20), ...extra }))).id);
const pay = (invoiceId: string, over: Record<string, unknown> = {}) =>
  recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate: D(5), amount: 1_000_000, method: "Transfer", reference: "IN-001", requestKey: randomUUID(), ...over });
/** Draft ber-DP dengan rincian lengkap; `over` menimpa. */
const dpInput = (over: Record<string, unknown> = {}) => demiChefInput(fx, { invoiceDate: D(20), downPayment: 2_000_000, dpReceivedDate: D(21), dpCashAccountId: fx.bankAcctId, dpMethod: "Transfer", dpReference: "DP-001", ...over });
const proof = async (actor = fx.finance) => (await storeFile(actor, "PAYMENT_PROOF", { name: "bukti-dp.pdf", bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]) })).id;
const setOpening = async (accountId: string, date: string) => {
  await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`);
  await sql(`UPDATE cash_accounts SET "openingDate" = '${date}' WHERE id = '${accountId}'`);
  await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
};
const dbErr = async (q: string) => (await sql(q).then(() => null, (e: unknown) => e)) as Error | null;

describe("AKUN WAJIB untuk penerimaan uang (aplikasi)", () => {
  it("pembayaran tanpa akun ditolak — meski ada akun default (default hanya saran di layar, tidak pernah dipilih diam-diam); tidak ada baris tersimpan", async () => {
    const i = await issued();
    for (const cashAccountId of [undefined, null, ""]) {
      const e = await err(pay(i.id, { cashAccountId }));
      expect(e?.code).toBe("VALIDATION");
      expect(e?.message).toMatch(/Pilih akun kas\/bank untuk penerimaan pembayaran \(wajib\)/);
    }
    expect(await prisma.payment.count({ where: { invoiceId: i.id } })).toBe(0);
    // akun bawaan tetap diinformasikan ke layar sebagai saran, lengkap dengan tanggal saldo awal
    const opts = await listCashAccountOptions(fx.finance);
    expect(opts.find((o) => o.id === fx.bankAcctId)).toMatchObject({ isDefault: true, openingDate: OPEN });
  });

  it("akun tidak ada / nonaktif ditolak; akun yang dipilih dipakai apa adanya (bukan akun default)", async () => {
    const i = await issued();
    expect((await err(pay(i.id, { cashAccountId: randomUUID() })))?.message).toMatch(/tidak ditemukan/);
    await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`);
    await sql(`UPDATE cash_accounts SET "isActive" = false, "isDefault" = false WHERE id = '${fx.cashAcctId}'`);
    await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
    expect((await err(pay(i.id, { cashAccountId: fx.cashAcctId })))?.message).toMatch(/tidak aktif/);
    await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`);
    await sql(`UPDATE cash_accounts SET "isActive" = true WHERE id = '${fx.cashAcctId}'`);
    await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
    const p = await pay(i.id, { cashAccountId: fx.cashAcctId, method: "Tunai" }); // Transfer-default = bank, tetapi pengguna memilih kas
    expect(p.cashAccountId).toBe(fx.cashAcctId);
  });

  it("tanggal terima SEBELUM saldo awal akun ditolak (tanpa tombol timpa, confirmOpeningDate tidak membantu); tidak ada baris tersimpan", async () => {
    const i = await issued();
    await setOpening(fx.bankAcctId, D(10));
    for (const confirmOpeningDate of [false, true]) {
      const e = await err(pay(i.id, { paymentDate: D(11), confirmOpeningDate }));
      expect(e?.code).toBe("VALIDATION");
      expect(e?.message).toMatch(/saldo awal/i);
      expect(e?.fieldErrors).toHaveProperty("cashAccountId");
      expect(e?.fieldErrors).toHaveProperty("paymentDate");
    }
    expect(await prisma.payment.count({ where: { invoiceId: i.id } })).toBe(0);
  });

  it("tepat pada tanggal saldo awal: wajib konfirmasi (409 OPENING_DATE_CONFIRM_REQUIRED); dengan konfirmasi tersimpan", async () => {
    const i = await issued();
    await setOpening(fx.bankAcctId, D(10));
    const e = await err(pay(i.id, { paymentDate: D(10) }));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.extra).toMatchObject({ reason: "OPENING_DATE_CONFIRM_REQUIRED", openingDate: D(10) });
    expect(await prisma.payment.count({ where: { invoiceId: i.id } })).toBe(0);
    const ok = await pay(i.id, { paymentDate: D(10), confirmOpeningDate: true });
    expect(ok.entryType).toBe("PAYMENT");
  });

  it("tanggal terima boleh lebih awal daripada tanggal invoice selama ≥ saldo awal akun", async () => {
    const i = await issued({ invoiceDate: D(5) });
    const p = await pay(i.id, { paymentDate: D(9) }); // 4 hari sebelum tanggal invoice
    expect(p.paymentDate).toBe(D(9));
  });

  it("refund uang: akun wajib + tanggal ≥ saldo awal; refund PPh saja tidak memerlukan akun", async () => {
    const i = await issued({ downPayment: 0 });
    const p = await pay(i.id, { amount: 13_860_000 - 140_000, withholdingAmount: 140_000, withholdingRef: "BP-1", paymentDate: D(15) });
    const body = (over: Record<string, unknown> = {}) => ({ amount: 500_000, refundDate: D(1), method: "Transfer", reason: "Peserta berkurang", requestKey: randomUUID(), ...over });
    expect((await err(refundPayment(fx.finance, p.id, body())))?.message).toMatch(/Pilih akun kas\/bank untuk refund \(wajib\)/);
    expect((await refundPayment(fx.finance, p.id, body({ cashAccountId: fx.cashAcctId, method: "Tunai" }))).cashAccountId).toBe(fx.cashAcctId); // tidak harus akun pembayaran asal
    // PPh saja: tanpa uang, tanpa akun
    const pph = await refundPayment(fx.finance, p.id, body({ amount: 0, withholdingAmount: 140_000, method: "Pembatalan bukti potong", reason: "Bukti potong dibatalkan" }));
    expect(pph).toMatchObject({ entryType: "REFUND", amount: 0, withholdingAmount: -140_000 });
  });

  it("pembalikan pembayaran mengikuti akun pembayaran yang dibalik (tidak meminta/menerima akun baru)", async () => {
    const i = await issued();
    const p = await pay(i.id, { cashAccountId: fx.cashAcctId, method: "Tunai" });
    const rev = await reversePayment(fx.finance, p.id, { reason: "Salah catat nominal" });
    expect(rev.cashAccountId).toBe(fx.cashAcctId);
  });
});

describe("AKUN WAJIB — penjaga BASIS DATA (memintas aplikasi)", () => {
  const insertPayment = (invoiceId: string, o: { account: string | null; date: string; amount?: number }) => sql(
    `INSERT INTO payments (id, "invoiceId", "entryType", "paymentDate", amount, "withholdingAmount", "vatAmount", method, "recordedById", "cashAccountId", "createdAt")
     VALUES ('${randomUUID()}', '${invoiceId}', 'PAYMENT', '${o.date}', ${o.amount ?? 1000}, 0, 0, 'Transfer', '${fx.finance.userId}', ${o.account ? `'${o.account}'` : "NULL"}, now())`);

  it("PAYMENT tanpa akun / akun nonaktif / bertanggal sebelum saldo awal ditolak trigger; yang sah diterima", async () => {
    const i = await issued();
    expect((await dbErr(`SELECT 1`))).toBeNull();
    const noAcct = await insertPayment(i.id, { account: null, date: D(5) }).then(() => null, (e: Error) => e);
    expect(noAcct?.message).toMatch(/akun kas\/bank/i);
    await setOpening(fx.bankAcctId, D(10));
    const pre = await insertPayment(i.id, { account: fx.bankAcctId, date: D(11) }).then(() => null, (e: Error) => e);
    expect(pre?.message).toMatch(/saldo awal/i);
    await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`);
    await sql(`UPDATE cash_accounts SET "isActive" = false, "isDefault" = false WHERE id = '${fx.cashAcctId}'`);
    await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
    const inactive = await insertPayment(i.id, { account: fx.cashAcctId, date: D(5) }).then(() => null, (e: Error) => e);
    expect(inactive?.message).toMatch(/aktif|akun/i);
    expect(await prisma.payment.count({ where: { invoiceId: i.id } })).toBe(0);
    await insertPayment(i.id, { account: fx.bankAcctId, date: D(5) }); // sah
    expect(await prisma.payment.count({ where: { invoiceId: i.id } })).toBe(1);
  });

  it("REFUND uang bertanggal sebelum saldo awal akun ditolak TRIGGER (SQL langsung, tanpa lewat aplikasi); yang sah diterima", async () => {
    const i = await issued();
    const p = await pay(i.id, { paymentDate: D(15), amount: 5_000_000 });
    const insertRefund = (date: string, account: string) => sql(
      `INSERT INTO payments (id, "invoiceId", "entryType", "paymentDate", amount, "withholdingAmount", "vatAmount", method, reason, "recordedById", "cashAccountId", "refundsPaymentId", "createdAt")
       VALUES ('${randomUUID()}', '${i.id}', 'REFUND', '${date}', -100000, 0, 0, 'Tunai', 'Uji refund SQL langsung', '${fx.finance.userId}', '${account}', '${p.id}', now())`);
    await setOpening(fx.cashAcctId, D(2));
    const pre = await insertRefund(D(3), fx.cashAcctId).then(() => null, (e: Error) => e);
    expect(pre?.message).toMatch(/saldo awal/i);
    expect(await prisma.payment.count({ where: { invoiceId: i.id, entryType: "REFUND" } })).toBe(0);
    // R6-B1 (U-4): di mode S aktif REFUND SQL ≥ S tanpa nota kredit ditolak gerbang nota kredit saat COMMIT — gerbang dimatikan hanya di sini.
    await withoutCreditNoteGate([D(2)], () => insertRefund(D(2), fx.cashAcctId)); // pada/ setelah saldo awal: sah
    expect(await prisma.payment.count({ where: { invoiceId: i.id, entryType: "REFUND" } })).toBe(1);
  });

  it("refund uang lewat APLIKASI bertanggal sebelum saldo awal akun ditolak dengan pesan jelas", async () => {
    const i = await issued();
    const p = await pay(i.id, { paymentDate: D(15), amount: 5_000_000 });
    await setOpening(fx.cashAcctId, D(2));
    const e = await err(refundPayment(fx.finance, p.id, { amount: 100_000, refundDate: D(3), method: "Tunai", cashAccountId: fx.cashAcctId, reason: "Uji sebelum saldo awal", requestKey: randomUUID() }));
    expect(e?.message).toMatch(/saldo awal/i);
    expect(e?.fieldErrors).toHaveProperty("refundDate");
    expect(await prisma.payment.count({ where: { invoiceId: i.id, entryType: "REFUND" } })).toBe(0);
  });
});

describe("DP DI DRAFT — rincian wajib sebelum DP dibukukan; terbit + DP atomik", () => {
  it("draft boleh disimpan dengan DP tanpa rincian, tetapi DIAJUKAN/DITERBITKAN ditolak dengan pesan per kolom; draft tetap draft, nomor tidak terpakai", async () => {
    const d = await createDraft(fx.staff, demiChefInput(fx, { invoiceDate: D(20), downPayment: 2_000_000, dpReceivedDate: undefined, dpCashAccountId: null, dpMethod: undefined, dpReference: undefined }));
    expect(d.status).toBe("DRAFT");
    const seqBefore = await prisma.invoiceNumberSequence.findMany();
    for (const act of [() => submitInvoice(fx.staff, d.id), () => issueInvoice(fx.finance, d.id)]) {
      const e = await err(act());
      expect(e?.code).toBe("VALIDATION");
      expect(e?.fieldErrors).toMatchObject({ dpReceivedDate: expect.any(String), dpCashAccountId: expect.any(String) });
    }
    expect((await getInvoice(fx.finance, d.id)).status).toBe("DRAFT");
    expect(await prisma.payment.count({ where: { invoiceId: d.id } })).toBe(0);
    expect(await prisma.invoiceNumberSequence.findMany()).toEqual(seqBefore); // nomor tidak terpakai
  });

  it("BUKTI DP WAJIB (keputusan pemilik): draft boleh tanpa bukti, tetapi DIAJUKAN/DITERBITKAN ditolak (hanya dpProofFileId yang kurang — referensi tetap opsional); dengan bukti lolos tanpa referensi; invoice tanpa DP tidak terpengaruh", async () => {
    const d = await createDraft(fx.staff, dpInput({ dpProofFileId: null, dpReference: undefined })); // tanggal + akun + metode lengkap; tanpa bukti & tanpa referensi
    expect(d.status).toBe("DRAFT");
    const seqBefore = await prisma.invoiceNumberSequence.findMany();
    for (const act of [() => submitInvoice(fx.staff, d.id), () => issueInvoice(fx.finance, d.id)]) {
      const e = await err(act());
      expect(e?.code).toBe("VALIDATION");
      expect(Object.keys(e?.fieldErrors ?? {})).toEqual(["dpProofFileId"]); // hanya bukti: tanggal, akun, metode sudah lengkap; referensi tidak diwajibkan
      expect(e?.message).toMatch(/bukti penerimaan/);
    }
    expect((await getInvoice(fx.finance, d.id)).status).toBe("DRAFT");
    expect(await prisma.payment.count({ where: { invoiceId: d.id } })).toBe(0);
    expect(await prisma.invoiceNumberSequence.findMany()).toEqual(seqBefore);
    // dengan bukti (tanpa referensi) → diajukan Staf, diterbitkan Finance; DP dibukukan berbukti
    const ok = await createDraft(fx.staff, dpInput({ dpReference: undefined }));
    await submitInvoice(fx.staff, ok.id);
    await issueInvoice(fx.finance, ok.id);
    expect(await prisma.payment.findFirstOrThrow({ where: { invoiceId: ok.id, isDownPayment: true } })).toMatchObject({ proofFileId: fx.dpProofId, reference: null });
    // invoice TANPA DP tidak membutuhkan bukti DP
    expect((await issued({ downPayment: 0 })).status).toBe("ISSUED");
    // bukti yang bukan bukti pembayaran tetap ditolak saat disimpan
    const expenseProof = (await storeFile(fx.finance, "EXPENSE_PROOF", { name: "bukti-biaya.pdf", bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]) })).id;
    expect((await err(createDraft(fx.finance, dpInput({ dpProofFileId: expenseProof }))))?.fieldErrors).toHaveProperty("dpProofFileId");
  });

  it("rincian lengkap → terbit dan DP dibukukan SEKALI: tanggal uang diterima (bukan tanggal invoice), akun, metode, referensi, bukti; sisa tagihan benar", async () => {
    const proofId = await proof();
    const d = await createDraft(fx.finance, dpInput({ dpProofFileId: proofId, paymentNote: "DP Rp2.000.000 sudah diterima; pelunasan sebelum pelaksanaan." }));
    expect(d.downPaymentDetail).toMatchObject({ receivedDate: D(21), cashAccountId: fx.bankAcctId, method: "Transfer", reference: "DP-001", proofFileId: proofId });
    const inv = await issueInvoice(fx.finance, d.id);
    expect(inv.status).toBe("ISSUED");
    const pays = await prisma.payment.findMany({ where: { invoiceId: d.id } });
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({ entryType: "PAYMENT", isDownPayment: true, amount: 2_000_000n, method: "Transfer", reference: "DP-001", cashAccountId: fx.bankAcctId, proofFileId: proofId });
    expect(pays[0]!.paymentDate.toISOString().slice(0, 10)).toBe(D(21)); // tanggal uang diterima, lebih awal dari tanggal invoice
    expect(inv.amounts).toMatchObject({ downPayment: 2_000_000, paid: 2_000_000, balance: inv.amounts.total - 2_000_000 });
    expect(inv.paymentNote).toBe("DP Rp2.000.000 sudah diterima; pelunasan sebelum pelaksanaan.");
  });

  it("DP dengan PPh dipotong: uang masuk = DP − PPh; PPh + nomor bukti potong tercatat; PPh harus < DP", async () => {
    expect((await err(createDraft(fx.finance, dpInput({ dpWithholdingAmount: 2_000_000 }))))?.fieldErrors).toHaveProperty("dpWithholdingAmount");
    const d = await createDraft(fx.finance, dpInput({ dpWithholdingAmount: 40_000, dpWithholdingRef: "BP-DP-1" }));
    await issueInvoice(fx.finance, d.id);
    const p = await prisma.payment.findFirstOrThrow({ where: { invoiceId: d.id } });
    expect(p).toMatchObject({ amount: 1_960_000n, withholdingAmount: 40_000n, withholdingRef: "BP-DP-1", isDownPayment: true });
  });

  it("invoice TANPA DP tetap terbit; tidak ada rincian DP yang diminta/disimpan", async () => {
    const d = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(20), dpReceivedDate: D(21), dpCashAccountId: fx.bankAcctId, dpMethod: "Transfer" })); // DP 0: rincian diabaikan
    expect(d.downPaymentDetail).toBeNull();
    const inv = await issueInvoice(fx.finance, d.id);
    expect(inv.status).toBe("ISSUED");
    expect(await prisma.payment.count({ where: { invoiceId: d.id } })).toBe(0);
  });

  it("tanggal DP di masa depan, akun tidak aktif, atau SEBELUM saldo awal → ditolak; pada tanggal saldo awal wajib konfirmasi di draft", async () => {
    expect((await err(issueInvoice(fx.finance, (await createDraft(fx.finance, dpInput({ dpReceivedDate: addDays(TODAY, 1) }))).id)))?.message).toMatch(/masa depan/);
    await setOpening(fx.bankAcctId, D(15));
    const before = await createDraft(fx.finance, dpInput({ dpReceivedDate: D(16) }));
    const e = await err(issueInvoice(fx.finance, before.id));
    expect(e?.code).toBe("VALIDATION");
    expect(e?.message).toMatch(/saldo awal/i);
    expect((await getInvoice(fx.finance, before.id)).status).toBe("DRAFT");
    const on = await createDraft(fx.finance, dpInput({ dpReceivedDate: D(15) }));
    const need = await err(issueInvoice(fx.finance, on.id));
    expect(need?.extra).toMatchObject({ reason: "OPENING_DATE_CONFIRM_REQUIRED" });
    expect((await getInvoice(fx.finance, on.id)).status).toBe("DRAFT");
    await updateDraft(fx.finance, on.id, { ...dpInput({ dpReceivedDate: D(15), dpOpeningConfirmed: true }), expectedVersion: on.version });
    expect((await issueInvoice(fx.finance, on.id)).status).toBe("ISSUED");
    // akun nonaktif pada draft ditolak saat disimpan
    await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`);
    await sql(`UPDATE cash_accounts SET "isActive" = false, "isDefault" = false WHERE id = '${fx.cashAcctId}'`);
    await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
    expect((await err(createDraft(fx.finance, dpInput({ dpCashAccountId: fx.cashAcctId }))))?.fieldErrors).toHaveProperty("dpCashAccountId");
  });

  it("ATOMIK: kegagalan membukukan DP (DP serupa belum dikonfirmasi) membatalkan penerbitan — status tetap draft, tanpa nomor, tanpa pembayaran", async () => {
    const other = await issued();
    await pay(other.id, { amount: 2_000_000, paymentDate: D(21), reference: "SETOR-LAIN" }); // uang 2.000.000 pada akun bank yang sama, tanggal berdekatan
    const d = await createDraft(fx.finance, dpInput());
    const seqBefore = await prisma.invoiceNumberSequence.findMany();
    const e = await err(issueInvoice(fx.finance, d.id));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra).toMatchObject({ reason: "DP_SIMILAR_BOOK_ITEM" });
    expect((e?.extra as { similar: { type: string }[] }).similar[0]).toMatchObject({ type: "PAYMENT" });
    const cur = await prisma.invoice.findUniqueOrThrow({ where: { id: d.id } });
    expect(cur).toMatchObject({ status: "DRAFT", number: null });
    expect(await prisma.payment.count({ where: { invoiceId: d.id } })).toBe(0);
    expect(await prisma.invoiceNumberSequence.findMany()).toEqual(seqBefore);
  });

  it("DP serupa: lanjut hanya dengan konfirmasi + alasan (≥ 5 karakter); alasan tersimpan pada pembayaran DP; berlaku juga untuk entri kas masuk", async () => {
    const other = await issued();
    await pay(other.id, { amount: 2_000_000, paymentDate: D(22), reference: "SETOR-LAIN" });
    const d = await createDraft(fx.finance, dpInput());
    expect((await err(issueInvoice(fx.finance, d.id, { confirmDuplicate: true })))?.fieldErrors).toHaveProperty("duplicateReason");
    expect((await err(issueInvoice(fx.finance, d.id, { confirmDuplicate: true, duplicateReason: "x" })))?.fieldErrors).toHaveProperty("duplicateReason");
    expect((await getInvoice(fx.finance, d.id)).status).toBe("DRAFT");
    const inv = await issueInvoice(fx.finance, d.id, { confirmDuplicate: true, duplicateReason: "Itu pembayaran program lain" });
    expect(inv.status).toBe("ISSUED");
    const p = await prisma.payment.findFirstOrThrow({ where: { invoiceId: d.id } });
    expect(p.duplicateOverrideReason).toBe("Itu pembayaran program lain");

    // entri kas masuk (penerimaan lain) bernominal & akun sama, ±7 hari
    const coaIncome = await prisma.coaAccount.findFirstOrThrow({ where: { code: "4-2100" } }).catch(() => prisma.coaAccount.findFirstOrThrow({ where: { type: "PENDAPATAN" } }));
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: D(18), cashAccountId: fx.bankAcctId, counterAccountId: coaIncome.id, direction: "IN", amount: 3_000_000, description: "Setoran lama", reference: "SET-3JT" });
    const d2 = await createDraft(fx.finance, dpInput({ downPayment: 3_000_000, dpReceivedDate: D(19), dpReference: "DP-3JT" }));
    const e = await err(issueInvoice(fx.finance, d2.id));
    expect(e?.extra).toMatchObject({ reason: "DP_SIMILAR_BOOK_ITEM" });
    expect((e?.extra as { similar: { type: string }[] }).similar.map((s) => s.type)).toContain("CASH_ENTRY");
  });

  it("DP yang sudah dibukukan menahan pembayaran manual bernominal sama pada invoice itu (bukan sekadar tanggal/referensi sama); cicilan sah boleh dengan alasan", async () => {
    const d = await createDraft(fx.finance, dpInput());
    await issueInvoice(fx.finance, d.id);
    const e = await err(pay(d.id, { amount: 2_000_000, paymentDate: D(2), reference: "BEDA-REF" }));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra).toMatchObject({ similar: expect.objectContaining({ isDownPayment: true }) });
    const ok = await pay(d.id, { amount: 2_000_000, paymentDate: D(2), reference: "CICILAN-2", confirmDuplicate: true, duplicateReason: "Cicilan kedua nominal sama" });
    expect(ok.entryType).toBe("PAYMENT");
  });

  it("peran: Staf boleh membuat & mengajukan draft ber-DP berrincian, tetapi hanya Finance Manager yang menerbitkan; rincian DP dibaca penyetuju", async () => {
    const d = await createDraft(fx.staff, dpInput());
    const sub = await submitInvoice(fx.staff, d.id);
    expect(sub.status).toBe("SUBMITTED");
    expect(sub.downPaymentDetail).toMatchObject({ cashAccountId: fx.bankAcctId, reference: "DP-001" });
    expect((await err(issueInvoice(fx.staff, d.id)))?.code).toBe("FORBIDDEN");
    expect((await issueInvoice(fx.finance, d.id)).status).toBe("ISSUED");
    expect(await prisma.payment.count({ where: { invoiceId: d.id, isDownPayment: true } })).toBe(1);
  });

  it("DP dibukukan di akun yang dipilih; saldo buku kas akun itu naik tepat sekali (tidak ganda dengan pembayaran lain)", async () => {
    const d = await createDraft(fx.finance, dpInput({ dpCashAccountId: fx.cashAcctId, dpMethod: "Tunai" }));
    await issueInvoice(fx.finance, d.id);
    const rows = await listPayments(fx.finance, { invoiceId: d.id, type: "PAYMENT", pageSize: 20 });
    expect(rows.items).toHaveLength(1);
    expect(rows.items[0]).toMatchObject({ cashAccountId: fx.cashAcctId, isDownPayment: true });
  });
});

describe("CATATAN PEMBAYARAN (dicetak) + penjaga basis data rincian DP", () => {
  it("dicetak pada PDF invoice terbit; opsional; tidak mengubah status pembayaran; invoice tanpa catatan tidak berubah", async () => {
    const note = "DP Rp500.000; pelunasan sebelum pelaksanaan.";
    const d = await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(20), paymentNote: note }));
    expect(d.paymentNote).toBe(note);
    const inv = await issueInvoice(fx.finance, d.id);
    expect(inv.amounts).toMatchObject({ paid: 0, balance: inv.amounts.total });
    expect(inv.paymentStatus).toBe("UNPAID");
    const withNote = pdfText((await renderInvoicePdf(fx.finance, d.id)).buffer, "dengan-catatan");
    expect(withNote.replace(/\s+/g, " ")).toContain("DP Rp500.000; pelunasan sebelum pelaksanaan.");
    const plain = await issued();
    const without = pdfText((await renderInvoicePdf(fx.finance, plain.id)).buffer, "tanpa-catatan");
    expect(without).not.toContain("pelunasan sebelum pelaksanaan");
    expect((await getInvoice(fx.finance, plain.id)).paymentNote).toBeNull();
  });

  it("dibekukan saat terbit: ubah lewat aplikasi ditolak; SQL langsung pada invoice SUBMITTED/ISSUED ditolak trigger (catatan & seluruh rincian DP)", async () => {
    const d = await createDraft(fx.staff, dpInput({ paymentNote: "Catatan awal" }));
    const sub = await submitInvoice(fx.staff, d.id);
    const cols: [string, string][] = [
      ["paymentNote", `'diubah'`], ["dpReceivedDate", `'${D(3)}'`], ["dpCashAccountId", `'${fx.cashAcctId}'`], ["dpMethod", `'Tunai'`],
      ["dpReference", `'UBAH'`], ["dpWithholdingAmount", `1000`], ["dpWithholdingRef", `'UBAH'`], ["dpOpeningConfirmed", `true`],
    ];
    for (const [c, v] of cols) {
      const e = await dbErr(`UPDATE invoices SET "${c}" = ${v} WHERE id = '${d.id}'`);
      expect(e, `${c} saat SUBMITTED`).not.toBeNull();
    }
    expect((await err(updateDraft(fx.staff, d.id, { ...dpInput({ paymentNote: "diubah" }), expectedVersion: sub.version })))?.code).toBeDefined();
    await issueInvoice(fx.finance, d.id);
    for (const [c, v] of cols) {
      const e = await dbErr(`UPDATE invoices SET "${c}" = ${v} WHERE id = '${d.id}'`);
      expect(e, `${c} saat ISSUED`).not.toBeNull();
    }
    const cur = await getInvoice(fx.finance, d.id);
    expect(cur.paymentNote).toBe("Catatan awal");
    expect(cur.downPaymentDetail).toMatchObject({ reference: "DP-001", cashAccountId: fx.bankAcctId });
  });

  it("CHECK basis data: PPh DP tidak boleh negatif / melebihi DP; draft masih bebas diubah lewat SQL tetapi konsisten", async () => {
    const d = await createDraft(fx.finance, dpInput());
    expect(await dbErr(`UPDATE invoices SET "dpWithholdingAmount" = -1 WHERE id = '${d.id}'`)).not.toBeNull();
    expect(await dbErr(`UPDATE invoices SET "dpWithholdingAmount" = 2000001 WHERE id = '${d.id}'`)).not.toBeNull();
    expect(await dbErr(`UPDATE invoices SET "dpWithholdingAmount" = 100 WHERE id = '${d.id}'`)).toBeNull();
  });

  it("Duplikasi invoice: Catatan pembayaran ikut disalin; DP dan rincian DP TIDAK disalin (uang belum diterima untuk invoice baru)", async () => {
    const d = await createDraft(fx.finance, dpInput({ paymentNote: "DP 50%; sisanya H-3" }));
    await issueInvoice(fx.finance, d.id);
    const copy = await duplicateInvoice(fx.finance, d.id);
    expect(copy.paymentNote).toBe("DP 50%; sisanya H-3");
    expect(copy.amounts.downPayment).toBe(0);
    expect(copy.downPaymentDetail).toBeNull();
    expect(await prisma.payment.count({ where: { invoiceId: copy.id } })).toBe(0);
  });

  it("PDF invoice LAMA (tanpa catatan) tidak berubah oleh fitur ini: tidak memuat baris catatan; teks pembayaran perusahaan tetap", async () => {
    const i = await issued();
    const t = pdfText((await renderInvoicePdf(fx.finance, i.id)).buffer, "lama");
    expect(t).toContain("INVOICE");
    expect(t).not.toMatch(/Catatan pembayaran/i);
  });
});
