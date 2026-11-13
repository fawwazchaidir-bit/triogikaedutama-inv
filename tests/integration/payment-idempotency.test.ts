import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { getPaymentByRequestKey, recordPayment, reversePayment } from "@/server/services/payments";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { storeFile } from "@/server/services/files";
import { AppError } from "@/server/errors";

/**
 * PEMBAYARAN ANTI-GANDA: ID permintaan (idempotency) + deteksi pembayaran serupa. Invoice Rp14.000.000 (demiChefInput), bank awal Rp10.000.000.
 */
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
});

const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const invoice = async (extra: Record<string, unknown> = {}) => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, extra))).id);
const body = (invoiceId: string, over: Record<string, unknown> = {}) => ({ invoiceId, cashAccountId: fx.bankAcctId, paymentDate: "2026-01-20", amount: 3_000_000, method: "Transfer", reference: "TRX-0001", requestKey: randomUUID(), ...over });
const payments = (invoiceId: string) => prisma.payment.findMany({ where: { invoiceId, entryType: "PAYMENT" }, orderBy: { createdAt: "asc" } });
const balance = async (invoiceId: string) => Number((await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).balanceAmount);
const bank = async () => (await listCashAccounts(fx.finance)).find((a) => a.name === "Bank Mandiri")!.balance;

describe("ID permintaan (idempotency)", () => {
  it("permintaan berhasil lalu dikirim ulang dengan ID sama: hanya 1 pembayaran, 1 dampak pada sisa dan kas", async () => {
    const inv = await invoice();
    const kasAwal = await bank();
    const b = body(inv.id);
    const a1 = await recordPayment(fx.finance, b);
    const a2 = await recordPayment(fx.finance, b);
    expect(a1.replayed).toBeUndefined();
    expect(a2.replayed).toBe(true);
    expect(a2.id).toBe(a1.id);
    expect(await payments(inv.id)).toHaveLength(1);
    expect(await balance(inv.id)).toBe(11_000_000); // dulu: 8.000.000
    expect((await bank()) - kasAwal).toBe(3_000_000); // dampak kas hanya sekali
  });

  it("pembayaran terakhir melunasi invoice lalu permintaan diulang: pembayaran asli ditemukan (bukan 'sudah lunas')", async () => {
    const inv = await invoice();
    const b = body(inv.id, { amount: 14_000_000 });
    const first = await recordPayment(fx.finance, b);
    expect(await balance(inv.id)).toBe(0);
    const again = await recordPayment(fx.finance, b);
    expect(again.replayed).toBe(true);
    expect(again.id).toBe(first.id);
    // ID BARU pada invoice lunas tetap ditolak
    const e = await err(recordPayment(fx.finance, body(inv.id, { amount: 1_000 })));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.message).toMatch(/sudah lunas/);
  });

  it("buku periode ditutup setelah pembayaran tersimpan: pengiriman ulang tetap mengembalikan pembayaran asli; ID baru ditolak", async () => {
    const inv = await invoice();
    const b = body(inv.id);
    const first = await recordPayment(fx.finance, b);
    // Kunci buku dipelihara trigger dari periode tertutup; untuk uji ini kolomnya diisi langsung lewat SQL oleh superuser tes.
    await prisma.$executeRaw`ALTER TABLE "company_settings" DISABLE TRIGGER USER`;
    await prisma.companySettings.update({ where: { id: 1 }, data: { booksLockedThrough: new Date("2026-01-31T00:00:00Z") } });
    await prisma.$executeRaw`ALTER TABLE "company_settings" ENABLE TRIGGER USER`;
    expect((await recordPayment(fx.finance, b)).id).toBe(first.id); // replay lebih dulu daripada pemeriksaan kunci buku
    const e = await err(recordPayment(fx.finance, body(inv.id, { reference: "TRX-9999" })));
    expect(e?.code).toBeTruthy(); // ID baru bertanggal di periode tertutup ditolak
    expect(await payments(inv.id)).toHaveLength(1);
  });

  it("ID sama tetapi isi berbeda (nominal / invoice / pengguna lain): ditolak 409 dan tidak ada yang tercatat", async () => {
    const inv = await invoice();
    const other = await invoice();
    const b = body(inv.id);
    await recordPayment(fx.finance, b);
    const diffAmount = await err(recordPayment(fx.finance, { ...b, amount: 5_000_000 }));
    expect(diffAmount?.code).toBe("CONFLICT");
    expect(diffAmount?.message).toMatch(/ID permintaan ini sudah dipakai/);
    expect(diffAmount?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect((await err(recordPayment(fx.finance, { ...b, invoiceId: other.id })))?.code).toBe("CONFLICT");
    expect((await err(recordPayment(fx.staff, b)))?.code).toBe("CONFLICT"); // ID milik pengguna lain
    expect(await payments(inv.id)).toHaveLength(1);
    expect(await payments(other.id)).toHaveLength(0);
    expect(await balance(inv.id)).toBe(11_000_000);
  });

  it("serentak: 6 permintaan dengan ID yang sama → tepat 1 pembayaran, 5 sisanya replay", async () => {
    const inv = await invoice();
    const b = body(inv.id);
    const r = await Promise.all(Array.from({ length: 6 }, () => recordPayment(fx.finance, b)));
    expect(new Set(r.map((x) => x.id)).size).toBe(1);
    expect(r.filter((x) => x.replayed).length).toBe(5);
    expect(await payments(inv.id)).toHaveLength(1);
    expect(await balance(inv.id)).toBe(11_000_000);
  });

  it("ID wajib pada jalur UI/API (requireKey); pemanggil internal tanpa ID tetap berfungsi", async () => {
    const inv = await invoice();
    const { requestKey: _k, ...tanpaId } = body(inv.id);
    void _k;
    const e = await err(recordPayment(fx.finance, tanpaId, { requireKey: true }));
    expect(e?.code).toBe("VALIDATION");
    expect(e?.fieldErrors).toHaveProperty("requestKey");
    expect((await recordPayment(fx.finance, tanpaId)).replayed).toBeUndefined();
    const row = (await payments(inv.id))[0]!;
    expect(row.requestKey).toBeNull(); // pembayaran tanpa ID: kolom kosong (banyak NULL diperbolehkan oleh indeks unik)
  });

  it("DP otomatis saat terbit dan pembalikannya tidak terganggu (tanpa ID permintaan)", async () => {
    const inv = await invoice({ downPayment: 4_000_000 });
    const dp = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id, isDownPayment: true } });
    expect(dp.requestKey).toBeNull();
    await reversePayment(fx.finance, dp.id, { reason: "DP batal" });
    expect(await balance(inv.id)).toBe(14_000_000);
    const inv2 = await invoice({ downPayment: 4_000_000 }); // dua DP berturut-turut: dua NULL pada indeks unik
    expect(await balance(inv2.id)).toBe(10_000_000);
  });

  it("pemulihan: getPaymentByRequestKey hanya mengembalikan pembayaran milik pengguna itu; status pembalikan ikut", async () => {
    const inv = await invoice();
    const b = body(inv.id);
    expect(await getPaymentByRequestKey(fx.finance, b.requestKey)).toBeNull(); // belum tersimpan
    const p = await recordPayment(fx.finance, b);
    expect((await getPaymentByRequestKey(fx.finance, b.requestKey))?.id).toBe(p.id);
    expect(await getPaymentByRequestKey(fx.staff, b.requestKey)).toBeNull(); // bukan miliknya
    await reversePayment(fx.finance, p.id, { reason: "Salah rekening" });
    const after = await getPaymentByRequestKey(fx.finance, b.requestKey);
    expect(after?.reversedByPaymentId).toBeTruthy();
    // pengiriman ulang permintaan lama: mengembalikan transaksi lama (beserta status pembalikan), BUKAN membuat pembayaran baru
    const replay = await recordPayment(fx.finance, b);
    expect(replay).toMatchObject({ id: p.id, replayed: true });
    expect(replay.reversedByPaymentId).toBeTruthy();
    expect(await payments(inv.id)).toHaveLength(1);
  });
});

describe("pembayaran serupa (ID berbeda)", () => {
  it("dua pengguna mengirim pembayaran serupa bersamaan: satu tersimpan, yang lain diperingatkan dengan ringkasan pembayaran sebelumnya", async () => {
    const inv = await invoice();
    const r = await Promise.allSettled([recordPayment(fx.finance, body(inv.id)), recordPayment(fx.staff, body(inv.id))]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const rejected = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
    const e = rejected.reason as AppError;
    expect(e.code).toBe("DUPLICATE_SUSPECTED");
    expect(e.status).toBe(409);
    expect(e.extra?.similar).toMatchObject({ amount: 3_000_000, method: "Transfer", paymentDate: "2026-01-20", reference: "TRX-0001" });
    expect(String((e.extra?.similar as { recordedByName: string }).recordedByName).length).toBeGreaterThan(0);
    expect(await payments(inv.id)).toHaveLength(1);
    expect(await balance(inv.id)).toBe(11_000_000);
  });

  it("konfirmasi 'tetap catat' wajib beralasan; tersimpan beserta alasan di baris pembayaran dan audit log", async () => {
    const inv = await invoice();
    const first = await recordPayment(fx.finance, body(inv.id));
    const second = body(inv.id);
    expect((await err(recordPayment(fx.finance, second)))?.code).toBe("DUPLICATE_SUSPECTED");
    const noReason = await err(recordPayment(fx.finance, { ...second, confirmDuplicate: true }));
    expect(noReason?.code).toBe("VALIDATION");
    expect(noReason?.fieldErrors).toHaveProperty("duplicateReason");
    expect((await err(recordPayment(fx.finance, { ...second, confirmDuplicate: true, duplicateReason: "abc" })))?.code).toBe("VALIDATION");
    expect(await payments(inv.id)).toHaveLength(1);

    const ok = await recordPayment(fx.finance, { ...second, confirmDuplicate: true, duplicateReason: "Cicilan kedua, nominal sama" });
    expect(ok.id).not.toBe(first.id);
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: ok.id } });
    expect(row.duplicateOverrideReason).toBe("Cicilan kedua, nominal sama");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "payment.record", entityId: inv.id }, orderBy: { id: "desc" } });
    expect((log.after as { duplicateOverride: { ofPaymentId: string; reason: string } }).duplicateOverride).toEqual({ ofPaymentId: first.id, reason: "Cicilan kedua, nominal sama" });
    expect(await balance(inv.id)).toBe(8_000_000);
    // pengiriman ulang permintaan terkonfirmasi yang sama → replay, tidak menambah lagi
    expect((await recordPayment(fx.finance, { ...second, confirmDuplicate: true, duplicateReason: "Cicilan kedua, nominal sama" })).replayed).toBe(true);
    expect(await balance(inv.id)).toBe(8_000_000);
  });

  it("pembayaran sebelumnya sudah dibalik: pembayaran pengganti sah tanpa peringatan", async () => {
    const inv = await invoice();
    const first = await recordPayment(fx.finance, body(inv.id));
    await reversePayment(fx.finance, first.id, { reason: "Salah akun penerima" });
    const pengganti = await recordPayment(fx.finance, body(inv.id));
    expect(pengganti.replayed).toBeUndefined();
    expect(await balance(inv.id)).toBe(11_000_000);
  });

  it("aturan kemiripan: referensi/tanggal/metode/nominal", async () => {
    const inv = await invoice({ downPayment: 0 });
    await recordPayment(fx.finance, body(inv.id)); // 3jt, Transfer, TRX-0001, 20 Jan
    const dup = (over: Record<string, unknown>) => err(recordPayment(fx.finance, body(inv.id, over)));
    expect((await dup({ reference: "trx-0001 " }))?.code).toBe("DUPLICATE_SUSPECTED"); // referensi sama (beda huruf/spasi)
    expect((await dup({ reference: "TRX-0001", paymentDate: "2026-01-25" }))?.code).toBe("DUPLICATE_SUSPECTED"); // referensi sama, tanggal beda
    expect((await dup({ reference: "TRX-0002" }))).toBeNull(); // transfer berbeda (referensi berbeda) pada hari yang sama → sah
    expect((await dup({ reference: "TRX-0003", amount: 2_000_000 }))).toBeNull(); // nominal berbeda
    expect((await dup({ reference: "TRX-0004", method: "QRIS" }))).toBeNull(); // metode berbeda
    // tanpa referensi: serupa hanya bila tanggal sama
    const noRef = await invoice();
    await recordPayment(fx.finance, body(noRef.id, { reference: "" }));
    expect((await err(recordPayment(fx.finance, body(noRef.id, { reference: "" }))))?.code).toBe("DUPLICATE_SUSPECTED");
    expect(await err(recordPayment(fx.finance, body(noRef.id, { reference: "", paymentDate: "2026-01-21" })))).toBeNull();
  });

  it("PPh dipotong + bukti transfer: sisa, kas, PPh, dan bukti konsisten; kirim ulang tidak menggandakan", async () => {
    const inv = await invoice();
    const proof = (await storeFile(fx.finance, "PAYMENT_PROOF", { name: "bukti.pdf", bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x0a]) })).id;
    const kasAwal = await bank();
    const b = body(inv.id, { amount: 5_000_000, withholdingAmount: 100_000, withholdingRef: "BP-1", proofFileId: proof });
    const p = await recordPayment(fx.finance, b);
    await recordPayment(fx.finance, b); // kirim ulang
    expect(await payments(inv.id)).toHaveLength(1);
    expect(await balance(inv.id)).toBe(14_000_000 - 5_100_000);
    expect((await bank()) - kasAwal).toBe(5_000_000); // PPh bukan uang masuk
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    expect([Number(row.withholdingAmount), row.proofFileId]).toEqual([100_000, proof]);
  });
});

describe("unggah bukti idempoten", () => {
  it("bukti yang sama oleh pengguna yang sama dipakai ulang (tidak menumpuk); pengguna lain mendapat berkas sendiri", async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x0a, 0x41]);
    // fixture (bukti DP) dan tes lain sudah menyimpan berkas bukti → hitung SELISIH, bukan total
    const before = await prisma.storedFile.count({ where: { kind: "PAYMENT_PROOF" } });
    const a = await storeFile(fx.finance, "PAYMENT_PROOF", { name: "bukti.pdf", bytes });
    const b = await storeFile(fx.finance, "PAYMENT_PROOF", { name: "salinan.pdf", bytes });
    const c = await storeFile(fx.staff, "PAYMENT_PROOF", { name: "bukti.pdf", bytes });
    expect(b.id).toBe(a.id);
    expect(c.id).not.toBe(a.id);
    expect((await prisma.storedFile.count({ where: { kind: "PAYMENT_PROOF" } })) - before).toBe(2);
    // berkas berbeda tetap berkas baru
    const d = await storeFile(fx.finance, "PAYMENT_PROOF", { name: "lain.pdf", bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x32, 0x0a]) });
    expect(d.id).not.toBe(a.id);
  });
});
