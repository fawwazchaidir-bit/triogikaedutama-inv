import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { createTransfer, getTransferByRequestKey, reverseEntry, reverseTransfer } from "@/server/services/cash-entries";
import { getTaxPaymentByRequestKey, recordTaxPayment } from "@/server/services/finance-tax";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * ANTI-GANDA transfer antar akun dan setoran pajak: ID permintaan (idempotency) + deteksi serupa + konfirmasi beralasan + serialisasi paralel.
 * Pola sama dengan pembayaran invoice (lihat payment-idempotency.test.ts).
 */
const TODAY = todayIso("Asia/Jakarta");
const YEAR = testYear(TODAY);
const D_A = `${YEAR}-01-01`; // = tanggal saldo awal akun (selalu sah)
const D_B = TODAY;
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: `${YEAR}-01-01` });
});
afterAll(async () => { await prisma.$disconnect(); });

const bal = async (name: string) => (await listCashAccounts(fx.finance)).find((a) => a.name === name)!.balance;
const withoutTriggers = async <T>(tables: string[], fn: () => Promise<T>): Promise<T> => {
  for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  try { return await fn(); } finally { for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} ENABLE TRIGGER USER`); }
};

describe("TRANSFER — ID permintaan (klik ganda, respons hilang, kirim ulang)", () => {
  const mk = (over: Record<string, unknown> = {}) => ({ transferDate: D_B, fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 500_000, requestKey: randomUUID(), ...over });

  it("klik ganda (ID sama, isi sama): satu transfer; pengiriman ulang mengembalikan yang sama (replayed) dan saldo berubah sekali", async () => {
    const body = mk();
    const bank0 = await bal("Bank Mandiri"), kas0 = await bal("Kas Kecil");
    const a = await createTransfer(fx.finance, body, { requireKey: true });
    const b = await createTransfer(fx.finance, body, { requireKey: true });
    expect(a.replayed).toBeUndefined();
    expect(b.replayed).toBe(true);
    expect(b.id).toBe(a.id);
    expect(await prisma.cashTransfer.count()).toBe(1);
    expect(await bal("Bank Mandiri")).toBe(bank0 - 500_000);
    expect(await bal("Kas Kecil")).toBe(kas0 + 500_000);
    expect(await prisma.auditLog.count({ where: { action: "cash.transfer" } })).toBe(1);
  });

  it("ID sama tetapi isi berbeda (nominal/akun/tanggal) atau pengguna lain → REQUEST_KEY_MISMATCH; tidak ada transfer baru", async () => {
    const body = mk();
    await createTransfer(fx.finance, body);
    const variants: Record<string, unknown>[] = [{ amount: 600_000 }, { toAccountId: fx.bankAcctId, fromAccountId: fx.cashAcctId }, { description: "Beda keterangan" }];
    if (D_A !== D_B) variants.push({ transferDate: D_A });
    for (const over of variants) {
      expect((await err(createTransfer(fx.finance, { ...body, ...over })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    }
    expect((await err(createTransfer(fx.admin, body)))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" }); // ID milik pengguna lain tidak dapat dipakai
    expect(await prisma.cashTransfer.count()).toBe(1);
  });

  it("lima pengiriman PARALEL ber-ID sama: tepat satu transfer; semuanya menunjuk id yang sama", async () => {
    const body = mk();
    const r = await Promise.all([1, 2, 3, 4, 5].map(() => createTransfer(fx.finance, body)));
    expect(new Set(r.map((x) => x.id)).size).toBe(1);
    expect(r.filter((x) => x.replayed).length).toBe(4);
    expect(await prisma.cashTransfer.count()).toBe(1);
  });

  it("pengiriman ulang tetap menemukan transfer asli walau sudah DIBALIK atau buku ditutup sesudahnya (tanpa efek baru)", async () => {
    const body = mk();
    const a = await createTransfer(fx.finance, body);
    await reverseTransfer(fx.finance, a.id, { reason: "Salah akun" });
    const again = await createTransfer(fx.finance, body);
    expect([again.id, again.replayed]).toEqual([a.id, true]);
    expect(await prisma.cashTransfer.count()).toBe(2); // asli + pembalik, tidak ada yang baru
    await withoutTriggers(["company_settings"], () => prisma.companySettings.update({ where: { id: 1 }, data: { booksLockedThrough: new Date(`${D_B}T00:00:00Z`) } }));
    expect((await createTransfer(fx.finance, body)).replayed).toBe(true);
    expect(await prisma.cashTransfer.count()).toBe(2);
  });

  it("jalur UI/API mewajibkan ID; pemanggil internal boleh tanpa ID", async () => {
    const { requestKey: _k, ...noKey } = mk();
    void _k;
    expect((await err(createTransfer(fx.finance, noKey, { requireKey: true })))?.code).toBe("VALIDATION");
    expect((await createTransfer(fx.finance, noKey)).id).toBeTruthy();
  });

  it("pemulihan: hanya pembuat yang menemukan transfernya menurut ID; belum tersimpan → null", async () => {
    const body = mk();
    expect(await getTransferByRequestKey(fx.finance, body.requestKey)).toBeNull();
    const a = await createTransfer(fx.finance, body);
    expect((await getTransferByRequestKey(fx.finance, body.requestKey))?.id).toBe(a.id);
    expect(await getTransferByRequestKey(fx.admin, body.requestKey)).toBeNull();
  });
});

describe("TRANSFER — transfer serupa (dua tab/perangkat/pengguna, ID berbeda)", () => {
  const mk = (over: Record<string, unknown> = {}) => ({ transferDate: D_B, fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 500_000, requestKey: randomUUID(), ...over });

  it("ID berbeda, isi sama → DUPLICATE_SUSPECTED + ringkasan; lanjut hanya dengan konfirmasi + alasan; alasan tercatat di baris dan audit", async () => {
    const first = await createTransfer(fx.finance, mk({ description: "Isi kas kecil" }));
    const e = await err(createTransfer(fx.admin, mk()));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    const sim = e?.extra?.similar as { id: string; amount: number; fromName: string; toName: string; createdByName: string };
    expect(sim).toMatchObject({ id: first.id, amount: 500_000, fromName: "Bank Mandiri", toName: "Kas Kecil", createdByName: "Finance Uji" });
    expect(await prisma.cashTransfer.count()).toBe(1);
    expect((await err(createTransfer(fx.admin, mk({ confirmDuplicate: true }))))?.code).toBe("VALIDATION"); // alasan wajib
    expect((await err(createTransfer(fx.admin, mk({ confirmDuplicate: true, duplicateReason: "abc" }))))?.code).toBe("VALIDATION");
    const second = await createTransfer(fx.admin, mk({ confirmDuplicate: true, duplicateReason: "Isi ulang kas kecil kedua pada hari yang sama" }));
    expect(await prisma.cashTransfer.count()).toBe(2);
    expect((await prisma.cashTransfer.findUniqueOrThrow({ where: { id: second.id } })).duplicateOverrideReason).toBe("Isi ulang kas kecil kedua pada hari yang sama");
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "cash.transfer", entityId: second.id } });
    expect(JSON.stringify(log.after)).toContain("duplicateOverride");
  });

  it("dua tab PARALEL (ID berbeda, isi sama): tepat satu tercatat, sisanya DUPLICATE_SUSPECTED", async () => {
    const r = await Promise.allSettled([1, 2, 3, 4].map(() => createTransfer(fx.finance, mk())));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    for (const x of r.filter((y) => y.status === "rejected")) expect(((x as PromiseRejectedResult).reason as AppError).code).toBe("DUPLICATE_SUSPECTED");
    expect(await prisma.cashTransfer.count()).toBe(1);
  });

  it("aturan serupa: referensi sama (tanggal beda) = serupa; referensi kosong + tanggal beda = bukan; nominal/arah/akun beda = bukan", async () => {
    await createTransfer(fx.finance, mk({ reference: "TRF-777" }));
    expect((await err(createTransfer(fx.finance, mk({ reference: "trf-777 ", transferDate: D_A }))))?.code).toBe("DUPLICATE_SUSPECTED"); // referensi sama (tanpa peduli huruf/spasi/tanggal)
    if (D_A !== D_B) {
      expect((await createTransfer(fx.finance, mk({ transferDate: D_A }))).id).toBeTruthy(); // referensi kosong + tanggal beda → bukan serupa
    }
    expect((await createTransfer(fx.finance, mk({ amount: 500_001, reference: "TRF-778" }))).id).toBeTruthy(); // nominal berbeda
    expect((await createTransfer(fx.finance, mk({ fromAccountId: fx.cashAcctId, toAccountId: fx.bankAcctId, reference: "TRF-779" }))).id).toBeTruthy(); // arah terbalik
  });

  it("transfer yang sudah DIBALIK tidak dihitung: transfer pengganti dengan isi sama sah tanpa konfirmasi", async () => {
    const a = await createTransfer(fx.finance, mk());
    await reverseTransfer(fx.finance, a.id, { reason: "Salah akun" });
    expect((await createTransfer(fx.finance, mk())).id).toBeTruthy();
    expect(await prisma.cashTransfer.count({ where: { entryType: "ENTRY" } })).toBe(2);
  });

  it("transfer lama tanpa ID tidak terpengaruh dan tetap menjadi acuan peringatan", async () => {
    const old = await prisma.cashTransfer.create({ data: { transferDate: new Date(`${D_B}T00:00:00Z`), fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 500_000n, createdById: fx.finance.userId } });
    expect(old.requestKey).toBeNull();
    const e = await err(createTransfer(fx.finance, mk()));
    expect((e?.extra?.similar as { id: string }).id).toBe(old.id);
  });
});

describe("SETORAN PAJAK — ID permintaan", () => {
  const mk = (over: Record<string, unknown> = {}) => ({ kind: "PPN", taxPeriod: `${YEAR}-01`, entryDate: D_B, cashAccountId: fx.bankAcctId, amount: 500_000, reference: "NTPN-A1", requestKey: randomUUID(), ...over });
  const payments = () => prisma.cashEntry.findMany({ where: { counterAccount: { code: { in: ["2-1210", "2-1230"] } }, entryType: "ENTRY" } });

  it("klik ganda (ID sama, isi sama): satu setoran; kirim ulang mengembalikan yang sama (replayed); kas berkurang sekali", async () => {
    const body = mk();
    const bank0 = await bal("Bank Mandiri");
    const a = await recordTaxPayment(fx.finance, body, { requireKey: true });
    const b = await recordTaxPayment(fx.finance, body, { requireKey: true });
    expect(a.replayed).toBeUndefined();
    expect([b.id, b.replayed]).toEqual([a.id, true]);
    expect(await payments()).toHaveLength(1);
    expect(await bal("Bank Mandiri")).toBe(bank0 - 500_000);
    expect(await prisma.auditLog.count({ where: { action: "cash.entry_create" } })).toBe(1);
  });

  it("ID sama tetapi isi berbeda, atau pengguna lain → REQUEST_KEY_MISMATCH", async () => {
    const body = mk();
    await recordTaxPayment(fx.finance, body);
    for (const over of [{ amount: 600_000 }, { taxPeriod: `${YEAR}-02` }, { kind: "PPH_BADAN" }, { reference: "NTPN-B2" }]) {
      expect((await err(recordTaxPayment(fx.finance, { ...body, ...over })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    }
    expect((await err(recordTaxPayment(fx.admin, body)))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect(await payments()).toHaveLength(1);
  });

  it("lima pengiriman PARALEL ber-ID sama: tepat satu setoran", async () => {
    const body = mk();
    const r = await Promise.all([1, 2, 3, 4, 5].map(() => recordTaxPayment(fx.finance, body)));
    expect(new Set(r.map((x) => x.id)).size).toBe(1);
    expect(await payments()).toHaveLength(1);
  });

  it("kirim ulang tetap menemukan setoran asli walau sudah dibalik (tanpa entri baru)", async () => {
    const body = mk();
    const a = await recordTaxPayment(fx.finance, body);
    await reverseEntry(fx.finance, a.id, { reason: "Salah nominal" });
    const again = await recordTaxPayment(fx.finance, body);
    expect([again.id, again.replayed]).toEqual([a.id, true]);
    expect(await prisma.cashEntry.count({ where: { entryType: "ENTRY" } })).toBe(1);
  });

  it("jalur UI/API mewajibkan ID; Staf ditolak; pemulihan hanya untuk pembuat", async () => {
    const { requestKey: key, ...noKey } = mk();
    expect((await err(recordTaxPayment(fx.finance, noKey, { requireKey: true })))?.code).toBe("VALIDATION");
    expect((await err(recordTaxPayment(fx.staff, mk())))?.code).toBe("FORBIDDEN");
    expect(await getTaxPaymentByRequestKey(fx.finance, key)).toBeNull();
    const a = await recordTaxPayment(fx.finance, { ...noKey, requestKey: key });
    expect((await getTaxPaymentByRequestKey(fx.finance, key))?.id).toBe(a.id);
    expect(await getTaxPaymentByRequestKey(fx.admin, key)).toBeNull();
  });
});

describe("SETORAN PAJAK — setoran serupa", () => {
  const mk = (over: Record<string, unknown> = {}) => ({ kind: "PPN", taxPeriod: `${YEAR}-01`, entryDate: D_B, cashAccountId: fx.bankAcctId, amount: 500_000, reference: "NTPN-A1", requestKey: randomUUID(), ...over });

  it("NTPN sama (huruf/spasi diabaikan), nominal/tanggal/jenis berbeda → DUPLICATE_SUSPECTED (matchedBy NTPN); lanjut dengan alasan; tercatat", async () => {
    const first = await recordTaxPayment(fx.finance, mk());
    const e = await err(recordTaxPayment(fx.finance, mk({ reference: " ntpn-a1 ", amount: 321_000, kind: "PPH_BADAN", taxPeriod: String(YEAR) })));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra?.similar).toMatchObject({ id: first.id, matchedBy: "NTPN", kind: "PPN", amount: 500_000, createdByName: "Finance Uji" });
    expect(e?.message).toMatch(/NTPN/);
    const body = mk({ reference: "NTPN-A1", amount: 321_000, taxPeriod: `${YEAR}-02` });
    expect((await err(recordTaxPayment(fx.finance, { ...body, confirmDuplicate: true })))?.code).toBe("VALIDATION");
    const second = await recordTaxPayment(fx.finance, { ...body, confirmDuplicate: true, duplicateReason: "NTPN dipakai ulang oleh bank untuk dua setoran" });
    const row = await prisma.cashEntry.findUniqueOrThrow({ where: { id: second.id } });
    expect(row.duplicateOverrideReason).toBe("NTPN dipakai ulang oleh bank untuk dua setoran");
    expect(JSON.stringify((await prisma.auditLog.findFirstOrThrow({ where: { entityId: second.id } })).after)).toContain("duplicateOverride");
  });

  it("jenis + masa + nominal + tanggal sama (NTPN berbeda/salah ketik) → serupa; beda masa/nominal/tanggal/jenis → bukan", async () => {
    const first = await recordTaxPayment(fx.finance, mk());
    const e = await err(recordTaxPayment(fx.finance, mk({ reference: "NTPN-ZZ9" })));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra?.similar).toMatchObject({ id: first.id, matchedBy: "MASA_NOMINAL_TANGGAL" });
    expect((await recordTaxPayment(fx.finance, mk({ reference: "NTPN-B1", taxPeriod: `${YEAR}-02` }))).id).toBeTruthy();
    expect((await recordTaxPayment(fx.finance, mk({ reference: "NTPN-B2", amount: 500_001 }))).id).toBeTruthy();
    expect((await recordTaxPayment(fx.finance, mk({ reference: "NTPN-B3", kind: "PPH_BADAN", taxPeriod: String(YEAR) }))).id).toBeTruthy();
    if (D_A !== D_B) expect((await recordTaxPayment(fx.finance, mk({ reference: "NTPN-B4", entryDate: D_A }))).id).toBeTruthy();
  });

  it("dua tab PARALEL (ID berbeda, NTPN sama): tepat satu tercatat", async () => {
    const r = await Promise.allSettled([1, 2, 3, 4].map(() => recordTaxPayment(fx.finance, mk())));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    for (const x of r.filter((y) => y.status === "rejected")) expect(((x as PromiseRejectedResult).reason as AppError).code).toBe("DUPLICATE_SUSPECTED");
    expect(await prisma.cashEntry.count({ where: { entryType: "ENTRY" } })).toBe(1);
  });

  it("setoran yang sudah DIBALIK tidak dihitung: dicatat ulang dengan NTPN yang sama tanpa konfirmasi", async () => {
    const a = await recordTaxPayment(fx.finance, mk());
    await reverseEntry(fx.finance, a.id, { reason: "Salah nominal" });
    expect((await recordTaxPayment(fx.finance, mk({ amount: 400_000 }))).id).toBeTruthy();
    expect(await prisma.cashEntry.count({ where: { entryType: "ENTRY" } })).toBe(2);
  });

  it("entri lama tanpa ID (data lama) tetap menjadi acuan peringatan; kolom baru NULL", async () => {
    const old = await recordTaxPayment(fx.finance, { ...mk(), requestKey: undefined });
    const row = await prisma.cashEntry.findUniqueOrThrow({ where: { id: old.id } });
    expect([row.requestKey, row.requestHash, row.duplicateOverrideReason]).toEqual([null, null, null]);
    expect((await err(recordTaxPayment(fx.finance, mk())))?.extra?.similar).toMatchObject({ id: old.id });
  });
});

describe("guard database: ID permintaan tidak dapat diubah / dipakai ganda", () => {
  it("indeks unik requestKey menolak penyisipan langsung dengan ID yang sama (transfer dan entri kas)", async () => {
    const key = randomUUID();
    const t = { transferDate: new Date(`${D_B}T00:00:00Z`), fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 1_000n, createdById: fx.finance.userId, requestKey: key };
    await prisma.cashTransfer.create({ data: t });
    await expect(prisma.cashTransfer.create({ data: t })).rejects.toMatchObject({ code: "P2002" });
    const a = await recordTaxPayment(fx.finance, { kind: "PPN", taxPeriod: `${YEAR}-01`, entryDate: D_B, cashAccountId: fx.bankAcctId, amount: 10_000, reference: "NTPN-DB1", requestKey: key });
    expect(a.id).toBeTruthy(); // ID yang sama pada tabel LAIN tidak bentrok
    await expect(prisma.cashEntry.update({ where: { id: a.id }, data: { requestKey: randomUUID() } })).rejects.toThrow(/append-only|tidak boleh diubah/);
  });
});

describe("serupa tidak boleh terlewat: spasi/tanda baca di tengah referensi, dan lebih dari 50 transaksi sejenis", () => {
  const tr = (over: Record<string, unknown> = {}) => ({ transferDate: D_B, fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 500_000, requestKey: randomUUID(), ...over });
  const tax = (over: Record<string, unknown> = {}) => ({ kind: "PPN", taxPeriod: `${YEAR}-01`, entryDate: D_B, cashAccountId: fx.bankAcctId, amount: 500_000, reference: "ABC123", requestKey: randomUUID(), ...over });

  it("NTPN: 'ABC123' ≡ 'ABC 123' ≡ 'abc-123' ≡ ' A B C 1 2 3 ' ≡ 'A.B.C/123' walau nominal, tanggal, dan jenis pajak berbeda", async () => {
    const first = await recordTaxPayment(fx.finance, tax());
    let n = 0;
    for (const ref of ["ABC 123", "abc-123", " A B C 1 2 3 ", "A.B.C/123", "abc\t123"]) {
      const e = await err(recordTaxPayment(fx.finance, tax({ reference: ref, amount: 310_000 + ++n, kind: "PPH_BADAN", taxPeriod: String(YEAR), entryDate: D_A })));
      expect(e?.code, ref).toBe("DUPLICATE_SUSPECTED");
      expect(e?.extra?.similar, ref).toMatchObject({ id: first.id, matchedBy: "NTPN" });
    }
    expect((await recordTaxPayment(fx.finance, tax({ reference: "ABC124", amount: 410_000, taxPeriod: `${YEAR}-02` }))).id).toBeTruthy(); // angka berbeda = bukan
    expect(await prisma.cashEntry.count({ where: { entryType: "ENTRY" } })).toBe(2);
  });

  it("transfer: referensi dengan spasi/tanda baca berbeda tetap serupa ('TRF777' ≡ 'trf 777' ≡ 'TRF-777' ≡ 'T.R.F 777')", async () => {
    const first = await createTransfer(fx.finance, tr({ reference: "TRF777" }));
    for (const ref of ["trf 777", "TRF-777", "T.R.F 777", " trf777 "]) {
      const e = await err(createTransfer(fx.finance, tr({ reference: ref, transferDate: D_A })));
      expect(e?.code, ref).toBe("DUPLICATE_SUSPECTED");
      expect((e?.extra?.similar as { id: string }).id, ref).toBe(first.id);
    }
    expect(await prisma.cashTransfer.count()).toBe(1);
  });

  it("setoran pajak: transaksi yang sama di urutan ke-61 dari yang terbaru (lebih dari 50) tetap terdeteksi — lewat NTPN maupun lewat masa+nominal+tanggal", async () => {
    const oldest = await recordTaxPayment(fx.finance, tax({ reference: "NTPN-PALING-LAMA", amount: 777_000, taxPeriod: `${YEAR}-12` }));
    for (let i = 0; i < 60; i++) await recordTaxPayment(fx.finance, tax({ reference: `NTPN-LAIN-${i}`, amount: 100_000 + i, taxPeriod: `${YEAR}-06` }));
    expect(await prisma.cashEntry.count({ where: { entryType: "ENTRY" } })).toBe(61);
    const byNtpn = await err(recordTaxPayment(fx.finance, tax({ reference: "ntpn paling lama", amount: 1, taxPeriod: `${YEAR}-02` })));
    expect(byNtpn?.extra?.similar).toMatchObject({ id: oldest.id, matchedBy: "NTPN" });
    const bySame = await err(recordTaxPayment(fx.finance, tax({ reference: "NTPN-BEDA-TOTAL", amount: 777_000, taxPeriod: `${YEAR}-12` })));
    expect(bySame?.extra?.similar).toMatchObject({ id: oldest.id, matchedBy: "MASA_NOMINAL_TANGGAL" });
  }, 120_000);

  it("transfer: transaksi yang sama di urutan ke-56 dari yang terbaru (lebih dari 50) tetap terdeteksi — lewat referensi maupun lewat tanggal+referensi kosong", async () => {
    const oldRef = await createTransfer(fx.finance, tr({ reference: "REF-PALING-LAMA" }));
    const oldNoRef = D_A === D_B ? null : await createTransfer(fx.finance, tr({ transferDate: D_A }));
    for (let i = 0; i < 55; i++) await createTransfer(fx.finance, tr({ reference: `REF-${i}` }));
    expect(await prisma.cashTransfer.count()).toBe(57 - (D_A === D_B ? 1 : 0));
    const e1 = await err(createTransfer(fx.finance, tr({ reference: "ref paling-lama", transferDate: D_A })));
    expect((e1?.extra?.similar as { id: string }).id).toBe(oldRef.id);
    if (oldNoRef) {
      const e2 = await err(createTransfer(fx.finance, tr({ transferDate: D_A })));
      expect((e2?.extra?.similar as { id: string }).id).toBe(oldNoRef.id);
    }
  }, 120_000);

  it("pembayaran invoice: referensi dengan spasi/tanda baca berbeda tetap serupa, dan terdeteksi walau sudah lebih dari 50 pembayaran sejenis", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: `${YEAR}-01-02` }))).id);
    const pay = (over: Record<string, unknown>) => recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: D_B, amount: 1_000, method: "Transfer", ...over });
    const first = await pay({ reference: "BI-FAST 0001" });
    for (let i = 0; i < 55; i++) await pay({ reference: `BI-${i + 10}` });
    for (const ref of ["bifast0001", "BI-FAST-0001", " bi fast 0001 "]) {
      const e = await err(pay({ reference: ref }));
      expect(e?.code, ref).toBe("DUPLICATE_SUSPECTED");
      expect((e?.extra?.similar as { id: string }).id, ref).toBe(first.id);
    }
  }, 120_000);
});
