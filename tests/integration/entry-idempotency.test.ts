import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { approveEntry, cancelPendingEntry, createEntry, getEntryByRequestKey, rejectEntry, reverseEntry } from "@/server/services/cash-entries";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * ENTRI KAS BIASA (pengeluaran / penerimaan lain) — ANTI-GANDA jalur UI/API (`requireKey`): ID permintaan + jejak pembatalan + deteksi serupa.
 * Pola sama dengan pembayaran/transfer/setoran pajak; tambahan: pengajuan yang DIBATALKAN dihapus dari database, jadi ID-nya disimpan di
 * `request_tombstones` agar kirim ulang dijawab "sudah dibatalkan" (bukan membuat pengajuan baru).
 */
const TODAY = todayIso("Asia/Jakarta");
const YEAR = Number(TODAY.slice(0, 4));
const D_A = `${YEAR}-01-01`;
const D_B = TODAY;
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: `${YEAR}-01-01` });
});
afterAll(async () => { await prisma.$disconnect(); });

const c = (code: string) => fx.coa[code]!;
const bal = async () => (await listCashAccounts(fx.finance)).find((a) => a.name === "Bank Mandiri")!.balance;
const mk = (over: Record<string, unknown> = {}) => ({ entryDate: D_B, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1600"), amount: 50_000, description: "ATK kantor", requestKey: randomUUID(), ...over });
const post = (actor: Fixtures["finance"], body: Record<string, unknown>) => createEntry(actor, body, { requireKey: true });

describe("ENTRI KAS — ID permintaan (klik ganda, respons hilang, kirim ulang)", () => {
  it("Staf: klik ganda (ID sama, isi sama) → satu pengajuan; kirim ulang mengembalikan yang sama (replayed); saldo belum berubah", async () => {
    const body = mk();
    const bank0 = await bal();
    const a = await post(fx.staff, body);
    const b = await post(fx.staff, body);
    expect([a.status, a.replayed]).toEqual(["PENDING", undefined]);
    expect([b.id, b.replayed]).toEqual([a.id, true]);
    expect(await prisma.cashEntry.count()).toBe(1);
    expect(await bal()).toBe(bank0); // pengajuan belum masuk saldo
    expect(await prisma.auditLog.count({ where: { action: "expense.create" } })).toBe(1);
  });

  it("Finance: klik ganda → satu entri berlaku; saldo berkurang sekali", async () => {
    const body = mk({ counterAccountId: c("6-1800") });
    const bank0 = await bal();
    const a = await post(fx.finance, body);
    const b = await post(fx.finance, body);
    expect([a.status, b.id, b.replayed]).toEqual(["APPROVED", a.id, true]);
    expect(await prisma.cashEntry.count()).toBe(1);
    expect(await bal()).toBe(bank0 - 50_000);
  });

  it("ID sama tetapi isi berbeda, atau pengguna lain → REQUEST_KEY_MISMATCH; tidak ada entri baru", async () => {
    const body = mk();
    await post(fx.staff, body);
    for (const over of [{ amount: 60_000 }, { counterAccountId: c("6-1700") }, { description: "Beda keterangan" }, { payee: "Toko lain" }, { reference: "NOTA-9" }]) {
      expect((await err(post(fx.staff, { ...body, ...over })))?.extra, JSON.stringify(over)).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    }
    expect((await err(post(fx.staff2, body)))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" }); // ID milik pengguna lain
    expect(await prisma.cashEntry.count()).toBe(1);
  });

  it("lima pengiriman PARALEL ber-ID sama → tepat satu pengajuan", async () => {
    const body = mk();
    const r = await Promise.all([1, 2, 3, 4, 5].map(() => post(fx.staff, body)));
    expect(new Set(r.map((x) => x.id)).size).toBe(1);
    expect(r.filter((x) => x.replayed).length).toBe(4);
    expect(await prisma.cashEntry.count()).toBe(1);
  });

  it("kirim ulang tetap menemukan entri aslinya apa pun statusnya sekarang: disetujui, ditolak, atau sudah dibalik (tanpa entri baru)", async () => {
    const approvedBody = mk({ amount: 11_000 });
    const rejectedBody = mk({ amount: 22_000 });
    const reversedBody = mk({ amount: 33_000 });
    const a = await post(fx.staff, approvedBody), r = await post(fx.staff, rejectedBody), v = await post(fx.staff, reversedBody);
    await approveEntry(fx.finance, a.id);
    await rejectEntry(fx.finance, r.id, { reason: "Tanpa nota" });
    await approveEntry(fx.finance, v.id);
    await reverseEntry(fx.finance, v.id, { reason: "Salah input" });
    expect((await post(fx.staff, approvedBody))).toMatchObject({ id: a.id, status: "APPROVED", replayed: true });
    expect((await post(fx.staff, rejectedBody))).toMatchObject({ id: r.id, status: "REJECTED", replayed: true });
    expect((await post(fx.staff, reversedBody))).toMatchObject({ id: v.id, replayed: true });
    expect(await prisma.cashEntry.count({ where: { entryType: "ENTRY" } })).toBe(3);
  });

  it("jalur UI/API mewajibkan ID; pemanggil internal (tanpa requireKey) tetap perilaku dasar tanpa deteksi serupa", async () => {
    const { requestKey: _k, ...noKey } = mk();
    void _k;
    expect((await err(createEntry(fx.staff, noKey, { requireKey: true })))?.code).toBe("VALIDATION");
    await createEntry(fx.finance, noKey);
    expect((await createEntry(fx.finance, noKey)).id).toBeTruthy(); // dua entri identik lewat jalur internal: tidak ditahan
    expect(await prisma.cashEntry.count()).toBe(2);
  });
});

describe("ENTRI KAS — pengajuan yang DIBATALKAN (ID tidak hilang bersama barisnya)", () => {
  it("dibatalkan pencatat → kirim ulang dengan ID yang sama dijawab REQUEST_CANCELLED; tidak ada pengajuan baru", async () => {
    const body = mk();
    const a = await post(fx.staff, body);
    await cancelPendingEntry(fx.staff, a.id);
    expect(await prisma.cashEntry.count()).toBe(0); // baris sudah dihapus...
    expect(await prisma.requestTombstone.count({ where: { requestKey: body.requestKey, outcome: "CANCELLED", scope: "CASH_ENTRY" } })).toBe(1); // ...tetapi jejak ID tersimpan
    const e = await err(post(fx.staff, body));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.extra).toMatchObject({ reason: "REQUEST_CANCELLED" });
    expect(e?.message).toMatch(/sudah dibatalkan/);
    expect(await prisma.cashEntry.count()).toBe(0);
    // paralel: tetap tidak ada yang lolos
    const r = await Promise.allSettled([1, 2, 3].map(() => post(fx.staff, body)));
    expect(r.every((x) => x.status === "rejected")).toBe(true);
    expect(await prisma.cashEntry.count()).toBe(0);
  });

  it("pemulihan: status ID = CANCELLED (hanya untuk pembuatnya); pengguna lain tidak bisa memakai ID itu; ID BARU berhasil", async () => {
    const body = mk();
    const a = await post(fx.staff, body);
    expect(await getEntryByRequestKey(fx.staff, body.requestKey)).toMatchObject({ state: "SAVED" });
    await cancelPendingEntry(fx.staff, a.id);
    const st = await getEntryByRequestKey(fx.staff, body.requestKey);
    expect(st).toMatchObject({ state: "CANCELLED" });
    expect((st as { summary: string }).summary).toMatch(/ATK kantor/);
    expect(await getEntryByRequestKey(fx.staff2, body.requestKey)).toBeNull();
    expect((await err(post(fx.staff2, body)))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect((await err(post(fx.staff, { ...body, amount: 99_000 })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" }); // isi berbeda ≠ pengiriman ulang yang sama
    const again = await post(fx.staff, { ...body, requestKey: randomUUID() });
    expect(again.status).toBe("PENDING");
    expect(await prisma.cashEntry.count()).toBe(1);
  });

  it("jejak bersifat append-only (UPDATE/DELETE ditolak) dan DB menolak entri baru ber-ID yang pernah dibatalkan walau service dilewati", async () => {
    const body = mk();
    const a = await post(fx.staff, body);
    await cancelPendingEntry(fx.staff, a.id);
    await expect(prisma.requestTombstone.update({ where: { requestKey: body.requestKey }, data: { summary: "diubah" } })).rejects.toThrow(/append-only/);
    await expect(prisma.requestTombstone.delete({ where: { requestKey: body.requestKey } })).rejects.toThrow(/append-only/);
    await expect(prisma.cashEntry.create({ data: {
      entryDate: new Date(`${D_B}T00:00:00Z`), direction: "OUT", amount: 50_000n, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1600"), description: "lolos?", createdById: fx.staff.userId, status: "PENDING", requestKey: body.requestKey,
    } })).rejects.toMatchObject({ code: "P2002" });
    expect(await prisma.cashEntry.count()).toBe(0);
  });

  it("pengajuan lewat jalur internal (tanpa ID) yang dibatalkan tidak meninggalkan jejak", async () => {
    const a = await createEntry(fx.staff, { ...mk(), requestKey: undefined });
    await cancelPendingEntry(fx.staff, a.id);
    expect(await prisma.requestTombstone.count()).toBe(0);
  });
});

describe("ENTRI KAS — entri serupa (ID berbeda: dua tab / perangkat / pengguna)", () => {
  it("tanggal + kategori + nominal + penerima sama → DUPLICATE_SUSPECTED dengan ringkasan; lanjut hanya dengan konfirmasi + alasan; tercatat di baris dan audit", async () => {
    const first = await post(fx.staff, mk({ payee: "Toko Maju" }));
    const e = await err(post(fx.staff2, mk({ payee: " toko  maju " })));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra?.similar).toMatchObject({ id: first.id, matchedBy: "TANGGAL_KATEGORI", amount: 50_000, status: "PENDING", counterCode: "6-1600", createdByName: "Staff Uji" });
    expect(await prisma.cashEntry.count()).toBe(1);
    const body = mk({ payee: "Toko Maju" });
    expect((await err(post(fx.staff2, { ...body, confirmDuplicate: true })))?.code).toBe("VALIDATION"); // alasan wajib
    expect((await err(post(fx.staff2, { ...body, confirmDuplicate: true, duplicateReason: "abc" })))?.code).toBe("VALIDATION");
    const second = await post(fx.staff2, { ...body, confirmDuplicate: true, duplicateReason: "Dua kali beli ATK pada hari yang sama" });
    expect((await prisma.cashEntry.findUniqueOrThrow({ where: { id: second.id } })).duplicateOverrideReason).toBe("Dua kali beli ATK pada hari yang sama");
    expect(JSON.stringify((await prisma.auditLog.findFirstOrThrow({ where: { entityId: second.id } })).after)).toContain("duplicateOverride");
  });

  it("nomor bukti sama (spasi/tanda baca/huruf diabaikan) + akun + nominal sama → serupa walau tanggal, kategori, penerima beda; dua nomor bukti berbeda → bukan", async () => {
    const first = await post(fx.finance, mk({ reference: "KW-0012", payee: "Toko A" }));
    for (const ref of ["kw 0012", "KW-0012 ", "K.W/0012"]) {
      const e = await err(post(fx.finance, mk({ reference: ref, counterAccountId: c("6-1700"), entryDate: D_A, payee: "Toko B" })));
      expect(e?.extra?.similar, ref).toMatchObject({ id: first.id, matchedBy: "NO_BUKTI" });
    }
    expect((await post(fx.finance, mk({ reference: "KW-0013", payee: "Toko A" }))).id).toBeTruthy(); // nota berbeda, sisanya sama persis → entri terpisah
  });

  it("bukan serupa: nominal/akun/arah/kategori/tanggal/penerima berbeda; entri ditolak dan entri yang sudah dibalik tidak dihitung", async () => {
    const first = await post(fx.staff, mk({ payee: "Toko Maju" }));
    for (const over of [{ amount: 50_001 }, { counterAccountId: c("6-1700") }, { payee: "Toko Lain" }, { payee: "" }, ...(D_A !== D_B ? [{ entryDate: D_A }] : [])]) {
      expect((await post(fx.staff, mk({ payee: "Toko Maju", ...over }))).id, JSON.stringify(over)).toBeTruthy();
    }
    await rejectEntry(fx.finance, first.id, { reason: "Tanpa nota" });
    expect((await post(fx.staff, mk({ payee: "Toko Maju" }))).id).toBeTruthy(); // yang ditolak tidak dihitung
    const fin = await post(fx.finance, mk({ amount: 77_000, counterAccountId: c("6-1800") }));
    await reverseEntry(fx.finance, fin.id, { reason: "Salah input" });
    expect((await post(fx.finance, mk({ amount: 77_000, counterAccountId: c("6-1800") }))).id).toBeTruthy(); // yang dibalik tidak dihitung
    // akun berbeda tidak dianggap serupa
    expect((await post(fx.finance, mk({ cashAccountId: fx.cashAcctId, payee: "Toko Maju" }))).id).toBeTruthy();
  });

  it("dua tab PARALEL (ID berbeda, isi sama): tepat satu tercatat, sisanya DUPLICATE_SUSPECTED", async () => {
    const r = await Promise.allSettled([1, 2, 3, 4].map(() => post(fx.finance, mk({ counterAccountId: c("6-1800"), payee: "Bank" }))));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    for (const x of r.filter((y) => y.status === "rejected")) expect(((x as PromiseRejectedResult).reason as AppError).code).toBe("DUPLICATE_SUSPECTED");
    expect(await prisma.cashEntry.count()).toBe(1);
  });

  it("penerimaan lain (uang masuk) mengikuti aturan yang sama", async () => {
    const inc = (over: Record<string, unknown> = {}) => mk({ counterAccountId: c("4-2200"), direction: "IN", amount: 21_000, description: "Jasa giro", ...over });
    const first = await post(fx.finance, inc());
    const e = await err(post(fx.finance, inc()));
    expect(e?.extra?.similar).toMatchObject({ id: first.id, direction: "IN" });
    expect((await post(fx.finance, inc({ amount: 21_001 }))).id).toBeTruthy();
  });

  it("lebih dari 50 entri sejenis: yang paling awal tetap terdeteksi (lewat nomor bukti maupun tanggal+kategori+penerima)", async () => {
    const oldRef = await post(fx.finance, mk({ reference: "NOTA-PALING-LAMA", payee: "P-0", counterAccountId: c("6-1800") }));
    const oldPayee = await post(fx.finance, mk({ payee: "Pak Budi Lama", counterAccountId: c("6-1700"), entryDate: D_A === D_B ? D_B : D_A }));
    for (let i = 1; i <= 55; i++) await post(fx.finance, mk({ reference: `NOTA-${i}`, payee: `P-${i}`, counterAccountId: c("6-1900") }));
    const e1 = await err(post(fx.finance, mk({ reference: "nota paling-lama", payee: "Siapa saja", counterAccountId: c("6-1400") })));
    expect(e1?.extra?.similar).toMatchObject({ id: oldRef.id, matchedBy: "NO_BUKTI" });
    const e2 = await err(post(fx.finance, mk({ payee: "pak  budi lama", counterAccountId: c("6-1700"), entryDate: D_A === D_B ? D_B : D_A })));
    expect(e2?.extra?.similar).toMatchObject({ id: oldPayee.id });
  }, 180_000);

  it("entri lama tanpa ID (data lama) tetap menjadi acuan peringatan; kolom baru NULL", async () => {
    const old = await createEntry(fx.finance, { ...mk(), requestKey: undefined, payee: "Toko Lama" });
    const row = await prisma.cashEntry.findUniqueOrThrow({ where: { id: old.id } });
    expect([row.requestKey, row.requestHash, row.duplicateOverrideReason]).toEqual([null, null, null]);
    expect((await err(post(fx.finance, mk({ payee: "Toko Lama" }))))?.extra?.similar).toMatchObject({ id: old.id });
  });
});

describe("ENTRI KAS — izin tetap ditegakkan", () => {
  it("Staf tidak dapat mencatat modal/non-operasional walau memakai ID permintaan; pemulihan hanya untuk pembuatnya", async () => {
    const e = await err(post(fx.staff, mk({ counterAccountId: c("3-1100"), direction: "IN" })));
    expect(e?.code).toBe("FORBIDDEN");
    expect(await prisma.cashEntry.count()).toBe(0);
    const body = mk();
    const a = await post(fx.staff, body);
    expect((await getEntryByRequestKey(fx.staff, body.requestKey) as { entry: { id: string } }).entry.id).toBe(a.id);
    expect(await getEntryByRequestKey(fx.staff2, body.requestKey)).toBeNull();
  });
});
