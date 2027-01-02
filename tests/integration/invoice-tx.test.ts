import { beforeEach, describe, expect, it } from "vitest";
import { prisma, transaction } from "@/server/db";
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import {
  createDraft, createDraftTx, getInvoice, getInvoiceDtoSystem, issueInvoice, issueInvoiceTx,
} from "@/server/services/invoices";
import { invoiceInputSchema } from "@/lib/validation/invoice";
import { AppError } from "@/server/errors";

/**
 * Varian TRANSAKSI pembuatan draft & penerbitan invoice (`createDraftTx`, `issueInvoiceTx`) — dasar penerbitan otomatis integrasi:
 * keduanya dapat dijalankan di dalam SATU transaksi pemanggil, berhasil bersama atau batal bersama (tak ada nomor terpakai, tak ada draft sisa).
 * Pembungkus publik (`createDraft`/`issueInvoice`) tetap berperilaku seperti semula (dicakup invoice-flow dkk.).
 */
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
});

const parsed = (over: Record<string, unknown> = {}) => invoiceInputSchema.parse(demiChefInput(fx, over));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;
const nextSeq = async () => (await prisma.invoiceNumberSequence.findUniqueOrThrow({ where: { scopeKey: "ALL" } })).nextValue;
const counts = async () => ({
  invoices: await prisma.invoice.count(), items: await prisma.invoiceItem.count(), payments: await prisma.payment.count(),
  audits: await prisma.auditLog.count({ where: { entityType: "Invoice" } }),
});

describe("satu transaksi: createDraftTx + issueInvoiceTx", () => {
  it("berhasil bersama: draft + nomor + audit tersimpan; hasil ringkas dari hitungan server; asal eksternal terisi", async () => {
    const out = await transaction(async (tx) => {
      const d = await createDraftTx(tx, fx.finance, parsed(), { externalSource: "web-utama", externalRef: "order-1", auditAfter: { orderId: "order-1" } });
      const i = await issueInvoiceTx(tx, fx.finance, d.id);
      return { d, i };
    });
    expect(out.d).toMatchObject({ customerName: "CV Bima Satria Jaya", totalAmount: 14_000_000 });
    expect(out.i).toMatchObject({ invoiceId: out.d.id, number: "00434", totalAmount: 14_000_000, taxAmount: 0, dueDate: "2026-01-17", customerName: "CV Bima Satria Jaya", scope: "ALL", seq: 434 });

    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: out.d.id } });
    expect(row).toMatchObject({ status: "ISSUED", number: "00434", externalSource: "web-utama", externalRef: "order-1", createdById: fx.finance.userId, issuedById: fx.finance.userId });
    expect(await nextSeq()).toBe(435);

    const created = await prisma.auditLog.findFirstOrThrow({ where: { action: "invoice.create_draft", entityId: out.d.id } });
    expect(created.after).toMatchObject({ externalSource: "web-utama", externalRef: "order-1", orderId: "order-1", totalAmount: 14_000_000 });
    const issued = await prisma.auditLog.findFirstOrThrow({ where: { action: "invoice.issue", entityId: out.d.id } });
    expect(issued.actorId).toBe(fx.finance.userId);
    expect(issued.summary).toContain("00434");
  });

  it("pembungkus publik createDraft TIDAK menulis kolom/asal eksternal ke invoice maupun audit", async () => {
    const d = await createDraft(fx.finance, demiChefInput(fx));
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({ externalSource: null, externalRef: null });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "invoice.create_draft", entityId: d.id } });
    expect(Object.keys(audit.after as object)).not.toContain("externalSource");
  });

  it("langkah akhir pemanggil gagal sesudah draft + terbit → SEMUA batal: tak ada invoice, tak ada nomor terpakai, tak ada audit; nomor berikutnya tetap 00434", async () => {
    const before = await counts();
    const e = await transaction(async (tx) => {
      const d = await createDraftTx(tx, fx.finance, parsed(), { externalSource: "web-utama", externalRef: "order-1" });
      await issueInvoiceTx(tx, fx.finance, d.id);
      throw new Error("langkah akhir (mis. pembayaran) gagal");
    }).then(() => null, (x: unknown) => x as Error);
    expect(e?.message).toMatch(/langkah akhir/);

    expect(await counts()).toEqual(before);
    expect(await nextSeq()).toBe(434);
    expect(await prisma.invoice.count({ where: { externalSource: "web-utama" } })).toBe(0);
    // dan pasangan eksternal yang sama bisa dipakai lagi (tidak ada baris sisa yang menahannya)
    const again = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx))).id);
    expect(again.number).toBe("00434");
  });

  it("penerbitan gagal DI TENGAH (nomor sudah dialokasikan, lalu DP mirip terdeteksi) → draft pada transaksi yang sama ikut batal; nomor tidak hangus", async () => {
    const first = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { downPayment: 1_000_000 }))).id);
    expect(first.number).toBe("00434");
    const before = await counts();

    const e = await err(transaction(async (tx) => {
      const d = await createDraftTx(tx, fx.finance, parsed({ downPayment: 1_000_000 }));
      return issueInvoiceTx(tx, fx.finance, d.id); // DP 1.000.000 pada akun & tanggal yang sama → DUPLICATE_SUSPECTED setelah nomor dialokasikan
    }));
    expect(e).toBeInstanceOf(AppError);
    expect(e).toMatchObject({ code: "DUPLICATE_SUSPECTED", extra: { reason: "DP_SIMILAR_BOOK_ITEM" } });
    expect(await counts()).toEqual(before);
    expect(await nextSeq()).toBe(435); // hanya milik invoice pertama
  });

  it("nomor awal belum dikonfirmasi: error membawa reason NUMBERING_NOT_CONFIRMED (pesan tetap) di varian tx maupun pembungkus; tidak ada draft sisa", async () => {
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberConfirmedAt: null } });
    const MSG = /^Nomor awal invoice belum dikonfirmasi\. Administrator harus mengonfirmasinya di Pengaturan → Penomoran sebelum invoice dapat diterbitkan\.$/;

    const viaTx = await err(transaction(async (tx) => {
      const d = await createDraftTx(tx, fx.finance, parsed());
      return issueInvoiceTx(tx, fx.finance, d.id);
    }));
    expect(viaTx).toMatchObject({ code: "CONFLICT", status: 409, extra: { reason: "NUMBERING_NOT_CONFIRMED" } });
    expect(viaTx.message).toMatch(MSG);
    expect(await prisma.invoice.count()).toBe(0);

    const draft = await createDraft(fx.finance, demiChefInput(fx));
    const viaWrapper = await err(issueInvoice(fx.finance, draft.id));
    expect(viaWrapper).toMatchObject({ code: "CONFLICT", extra: { reason: "NUMBERING_NOT_CONFIRMED" } });
    expect(viaWrapper.message).toMatch(MSG);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
  });
});

describe("izin & jalur bersama: varian tx tidak memanggil assertCan (tanggung jawab pemanggil), pembungkus memanggil", () => {
  it("issueInvoice(STAFF) ditolak 403, sedangkan issueInvoiceTx(STAFF) berjalan — pemanggil wajib memeriksa izin sendiri", async () => {
    const draft = await createDraft(fx.finance, demiChefInput(fx));
    expect((await err(issueInvoice(fx.staff, draft.id))).status).toBe(403);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
    const r = await transaction((tx) => issueInvoiceTx(tx, fx.staff, draft.id));
    expect(r.number).toBe("00434");
  });

  it("createDraftTx memakai jalur resolveInput yang sama dengan createDraft: pelanggan diarsipkan → 422 tanpa draft sisa; nominal dihitung ulang server", async () => {
    await prisma.customer.update({ where: { id: fx.customerId }, data: { isActive: false } });
    const e = await err(transaction((tx) => createDraftTx(tx, fx.finance, parsed())));
    expect(e).toMatchObject({ code: "VALIDATION", status: 422 });
    expect(e.message).toMatch(/diarsipkan/);
    expect(await prisma.invoice.count()).toBe(0);

    await prisma.customer.update({ where: { id: fx.customerId }, data: { isActive: true } });
    // total = qty × harga − diskon baris, dihitung server (3 × 1.500.000 − 500.000)
    const d = await transaction((tx) => createDraftTx(tx, fx.finance, parsed({ lines: [{ productId: fx.productId, description: "Baris", quantity: 3, unit: "Pax", unitPrice: 1_500_000, discount: 500_000, taxConfigId: null }] })));
    expect(d.totalAmount).toBe(4_000_000);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: d.id } })).totalAmount).toBe(4_000_000n);
  });
});

describe("getInvoiceDtoSystem: DTO tanpa Actor", () => {
  it("sama persis dengan getInvoice milik Administrator (setelah commit) dan terbaca di dalam transaksi yang sama sebelum commit", async () => {
    let inTx: Awaited<ReturnType<typeof getInvoiceDtoSystem>> | null = null;
    const id = await transaction(async (tx) => {
      const d = await createDraftTx(tx, fx.finance, parsed());
      await issueInvoiceTx(tx, fx.finance, d.id);
      inTx = await getInvoiceDtoSystem(tx, d.id);
      return d.id;
    });
    expect(inTx).toMatchObject({ id, number: "00434", status: "ISSUED" });
    const sys = await getInvoiceDtoSystem(prisma, id);
    expect(sys).toEqual(await getInvoice(fx.admin, id));
    expect(sys.amounts).toMatchObject({ total: 14_000_000, paid: 0, balance: 14_000_000 });
  });

  it("invoice tidak ada → NOT_FOUND", async () => {
    const e = await err(getInvoiceDtoSystem(prisma, "00000000-0000-4000-8000-000000000000"));
    expect(e).toMatchObject({ code: "NOT_FOUND", status: 404 });
  });
});
