import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import type { Actor } from "@/server/actor";
import {
  approveVendorBill, cancelVendorBill, countOverdueVendorBills, countPendingVendorBills, createVendor, createVendorBill, getVendorBill, getVendorBillByRequestKey,
  linkVendorBillPayment, listLinkableEntries, listVendorBills, listVendors, payVendorBill, rejectVendorBill, setVendorActive, updateVendor, withdrawVendorBill,
} from "@/server/services/vendor-bills";
import { accrualCrossChecks, loadAccrualGl } from "@/server/services/accrual-ledger";
import { loadGl } from "@/server/services/finance-ledger";
import { approveEntry, cancelPendingEntry, createEntry, rejectEntry, reverseEntry } from "@/server/services/cash-entries";
import { correctEntryForLine, createEntryForLine, createStatement, getStatementWorkspace } from "@/server/services/bank-reconciliation";
import { runStatement } from "@/server/services/finance-statements";
import { getNotifications } from "@/server/services/notifications";
import { checkAccrualInvariants, netBalance } from "@/lib/accounting/accrual/invariants";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { deriveLines, glIncome, trialBalance } from "@/lib/accounting/ledger";
import { AppError } from "@/server/errors";
import { todayIso } from "@/lib/format";

/**
 * TAGIHAN PEMASOK & UTANG USAHA (WP-07) — service + trigger database. Jam uji dibekukan (10 Feb 2027), S = 1 Jan 2027.
 *   • hitung tangan lewat buku akrual nyata (loadAccrualGl): R7, R8, pembalikan entri, pembatalan, tagihan pembuka (R0 + PPN pro-rata);
 *     buku kas TIDAK berubah oleh tagihan/tautan; I-1…I-6 & jembatan laba;
 *   • aturan: validasi, maker ≠ checker, tarik/batal, cadangan sisa (entri menunggu), anti-ganda, balapan tautan ganda, blok Koreksi bank;
 *   • SQL langsung: setiap pagar trigger diuji dengan sisipan/ubahan mentah.
 */
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const setAccrualStart = (d: string | null) => prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: d ? new Date(`${d}T00:00:00.000Z`) : null } });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const txErr = async (stmts: string[]) => ((await prisma.$transaction(async (tx) => { for (const s of stmts) await tx.$executeRawUnsafe(s); }).then(() => null, (e: Error) => e)) as Error | null)?.message ?? "";
const sqlErr = (q: string) => txErr([q]);

async function setup(openingDate = "2027-01-01") {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-02-10");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate });
  await setAccrualStart("2027-01-01");
}
beforeEach(async () => { await setup(); });
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
const vendor = async (name = "CV Sumber Rejeki", over: Record<string, unknown> = {}) => (await createVendor(fx.finance, { name, ...over })).id;
const billBody = async (vendorId: string, actor: Actor, over: Record<string, unknown> = {}) => {
  const lines = (over.lines as { amount: number }[] | undefined) ?? [{ accountId: c("5-1100"), amount: 10_000_000 }];
  const total = lines.reduce((s, l) => s + l.amount, 0) + ((over.vatAmount as number | undefined) ?? 1_100_000);
  return {
    requestKey: randomUUID(), vendorId, billNumber: `INV-${randomUUID().slice(0, 8)}`, billDate: "2027-01-10", dueDate: "2027-02-09", description: "Honor asesor Januari",
    vatAmount: 1_100_000, lines, ...(total > 1_000_000 ? { proofFileId: await proof(actor) } : {}), ...over,
  };
};
const newBill = async (actor: Actor, over: Record<string, unknown> = {}, vendorId?: string) =>
  createVendorBill(actor, await billBody(vendorId ?? (await vendor(`Pemasok ${randomUUID().slice(0, 6)}`)), actor, over), { requireKey: true });
const payBody = async (actor: Actor, amount: number, over: Record<string, unknown> = {}) => ({
  requestKey: randomUUID(), entryDate: "2027-02-05", cashAccountId: fx.bankAcctId, counterAccountId: c("5-1100"), amount, description: "Bayar honor asesor",
  reference: `TRF-${randomUUID().slice(0, 6)}`, ...(amount > 1_000_000 ? { proofFileId: await proof(actor) } : {}), ...over,
});
const pay = async (actor: Actor, billId: string, amount: number, over: Record<string, unknown> = {}) => payVendorBill(actor, billId, await payBody(actor, amount, over), { requireKey: true });
const cashTb = async (upTo = "2027-12-31") => { const { input, coa } = await loadGl(upTo); return trialBalance(deriveLines(input), coa, upTo).rows; };
const bal = (gl: Awaited<ReturnType<typeof loadAccrualGl>>, code: string, d: string) => netBalance(gl.result.lines, c(code), d);
const invariantsOk = (gl: Awaited<ReturnType<typeof loadAccrualGl>>, dates: string[]) => expect(checkAccrualInvariants(gl.input, gl.result, dates)).toEqual([]);
const bridgeOk = (gl: Awaited<ReturnType<typeof loadAccrualGl>>, from: string, to: string) => {
  const b = profitBridge({ coa: gl.coa, cashLines: gl.result.cashLines, accrualLines: gl.result.lines, from, to });
  expect([b.unexplained, b.otherAccounts]).toEqual([0, []]);
};

describe("hitung tangan lewat buku akrual nyata (R7/R8)", () => {
  it("tagihan Rp10 jt + PPN 1,1 jt (10 Jan), dibayar 6 jt (FM, 5 Feb) + 5,1 jt (staf, menunggu → disetujui): 2-1100, 1-1410, laba per bulan, buku kas tak berubah", async () => {
    const before = await cashTb();
    const b = await newBill(fx.finance);
    expect(b).toMatchObject({ number: "TP-000001", status: "APPROVED", isOpening: false, total: 11_100_000, vatAmount: 1_100_000, subtotal: 10_000_000, remaining: 11_100_000, approvedDirectly: true });
    expect(await cashTb()).toEqual(before); // tagihan saja tidak menyentuh buku kas

    let gl = await loadAccrualGl("2027-01-31");
    expect([bal(gl, "2-1100", "2027-01-09"), bal(gl, "2-1100", "2027-01-10"), bal(gl, "1-1410", "2027-01-31"), bal(gl, "5-1100", "2027-01-31")]).toEqual([0, -11_100_000, 1_100_000, 10_000_000]);
    expect(glIncome(gl.lines, gl.coa, "2027-01-01", "2027-01-31").netProfit).toBe(-10_000_000);
    expect(glIncome(gl.result.cashLines, gl.coa, "2027-01-01", "2027-01-31").netProfit).toBe(0);
    invariantsOk(gl, ["2027-01-01", "2027-01-10", "2027-01-31"]);

    const p1 = await pay(fx.finance, b.id, 6_000_000);
    expect([p1.entry.status, p1.bill.paid, p1.bill.remaining, p1.entry.counterCode]).toEqual(["APPROVED", 6_000_000, 5_100_000, "5-1100"]);
    const p2 = await pay(fx.staff, b.id, 5_100_000, { entryDate: "2027-02-06" });
    expect([p2.entry.status, p2.bill.paid, p2.bill.pendingPayment, p2.bill.remaining, p2.bill.available]).toEqual(["PENDING", 6_000_000, 5_100_000, 5_100_000, 0]);
    gl = await loadAccrualGl("2027-02-28");
    expect(bal(gl, "2-1100", "2027-02-28")).toBe(-5_100_000); // entri menunggu belum dibukukan
    invariantsOk(gl, ["2027-02-05", "2027-02-06", "2027-02-28"]);

    await approveEntry(fx.finance, p2.entry.id);
    gl = await loadAccrualGl("2027-02-28");
    expect([bal(gl, "2-1100", "2027-02-05"), bal(gl, "2-1100", "2027-02-06"), bal(gl, "5-1100", "2027-02-28")]).toEqual([-5_100_000, 0, 10_000_000]);
    // Februari: buku kas membebankan 11,1 jt (beban + PPN), buku akrual 0 (pelunasan utang)
    expect(glIncome(gl.result.cashLines, gl.coa, "2027-02-01", "2027-02-28").netProfit).toBe(-11_100_000);
    expect(glIncome(gl.lines, gl.coa, "2027-02-01", "2027-02-28").netProfit).toBe(0);
    invariantsOk(gl, ["2027-01-01", "2027-01-10", "2027-01-31", "2027-02-05", "2027-02-06", "2027-02-28"]);
    bridgeOk(gl, "2027-01-01", "2027-02-28");
    expect(accrualCrossChecks(gl, "2027-02-28").payable).toEqual({ ledger: 0, subledger: 0, difference: 0, ok: true });
    // buku kas = entri kasnya saja (kategori beban 5-1100), tagihan & tautan tidak terbaca
    const after = await cashTb();
    const row = (rows: typeof before, code: string) => rows.find((r) => r.code === code);
    expect(row(after, "5-1100")?.debit).toBe(11_100_000);
    expect(after.filter((r) => !["5-1100", "1-1200"].includes(r.code))).toEqual(before.filter((r) => !["5-1100", "1-1200"].includes(r.code)));
    expect(await getVendorBill(fx.finance, b.id)).toMatchObject({ paid: 11_100_000, remaining: 0, pendingPayment: 0, overdue: false });
  });

  it("laporan Utang Usaha & umur utang + pemeriksaan silang I-6 (neraca)", async () => {
    const v = await vendor("PT Ruang Kelas");
    const a = await newBill(fx.finance, { billDate: "2027-01-05", dueDate: "2027-01-05", billNumber: "SW-01", lines: [{ accountId: c("5-1300"), amount: 4_000_000 }], vatAmount: 0, description: "Sewa ruang" }, v);
    await newBill(fx.finance, { billDate: "2027-02-01", dueDate: "2027-03-01", billNumber: "SW-02", lines: [{ accountId: c("5-1300"), amount: 2_000_000 }], vatAmount: 0, description: "Sewa ruang Feb" }, v);
    await pay(fx.finance, a.id, 1_500_000, { counterAccountId: c("5-1300"), entryDate: "2027-02-01" });
    const r = await runStatement(fx.finance, "payables", { to: "2027-02-10" });
    expect(r.rows.map((x) => [x.number, x.vendor, x.remaining, x.paid, x.daysOverdue, x.aging])).toEqual([
      ["TP-000001", "PT Ruang Kelas", 2_500_000, 1_500_000, 36, "31–60 hari"],
      ["TP-000002", "PT Ruang Kelas", 2_000_000, 0, 0, "Belum jatuh tempo"],
    ]);
    expect(r.totals).toMatchObject({ remaining: 4_500_000 });
    expect(r.summary!.lines.at(-1)).toMatchObject({ amount: 0 });
    expect(String(r.summary!.lines.at(-1)!.label)).toContain("✓ cocok");
    // per tanggal lampau: sebelum pembayaran
    const early = await runStatement(fx.finance, "payables", { to: "2027-01-31" });
    expect(early.rows.map((x) => x.remaining)).toEqual([4_000_000]);
    const bs = await runStatement(fx.finance, "balance-sheet", { to: "2027-02-10", basis: "accrual" });
    expect(bs.rows.some((x) => String(x.item).includes("Selisih utang usaha (harus 0) ✓ cocok"))).toBe(true);
  });
});

describe("pembalikan entri, pembatalan, tarik", () => {
  it("entri pembayaran dibalik → tagihan terbuka lagi sejak tanggal pembalikan; batal ditolak selama ada pembayaran hidup; batal = cermin R7", async () => {
    setDay("2027-02-01");
    const b = await newBill(fx.finance, { billDate: "2027-01-20", dueDate: "2027-02-20", lines: [{ accountId: c("6-1200"), amount: 1_000_000 }], vatAmount: 0 });
    const p = await pay(fx.finance, b.id, 1_000_000, { counterAccountId: c("6-1200"), entryDate: "2027-02-01" });
    setDay("2027-02-10");
    expect((await err(cancelVendorBill(fx.finance, b.id, { reason: "Tagihan dobel" })))?.extra).toMatchObject({ reason: "BILL_HAS_PAYMENTS" });
    await reverseEntry(fx.finance, p.entry.id, { reason: "Salah transfer" });
    const dto = await getVendorBill(fx.finance, b.id);
    expect([dto.paid, dto.remaining, dto.payments[0]!.state, dto.payments[0]!.reversedOn]).toEqual([0, 1_000_000, "VOID", "2027-02-10"]);
    let gl = await loadAccrualGl("2027-02-28");
    expect([bal(gl, "2-1100", "2027-02-01"), bal(gl, "2-1100", "2027-02-09"), bal(gl, "2-1100", "2027-02-10")]).toEqual([0, 0, -1_000_000]);
    invariantsOk(gl, ["2027-01-20", "2027-02-01", "2027-02-09", "2027-02-10"]);
    bridgeOk(gl, "2027-01-01", "2027-02-28");

    const cancelled = await cancelVendorBill(fx.finance, b.id, { reason: "Tagihan dobel dari pemasok" });
    expect([cancelled.status, cancelled.cancelDate, cancelled.remaining]).toEqual(["CANCELLED", "2027-02-10", 0]);
    gl = await loadAccrualGl("2027-02-28");
    expect([bal(gl, "2-1100", "2027-02-10"), bal(gl, "6-1200", "2027-01-31"), bal(gl, "6-1200", "2027-02-28")]).toEqual([0, 1_000_000, 0]);
    invariantsOk(gl, ["2027-02-10", "2027-02-28"]);
    bridgeOk(gl, "2027-01-01", "2027-02-28");
    // per tanggal sebelum pembatalan, tagihan masih tampil sebagai utang
    expect((await loadAccrualGl("2027-02-09")).input.vendorBills[0]!.cancelDate).toBeNull();
    // tidak dapat dibayar/dibatalkan lagi
    expect((await err(pay(fx.finance, b.id, 1_000_000, { counterAccountId: c("6-1200") })))?.code).toBe("CONFLICT");
  });

  it("staf menarik tagihannya sendiri yang menunggu; orang lain tidak dapat menarik; tagihan ditolak / ditarik tidak masuk buku akrual", async () => {
    const v = await vendor();
    const s1 = await newBill(fx.staff, { billNumber: "A-1" }, v);
    const s2 = await newBill(fx.staff, { billNumber: "A-2", vatAmount: 0 }, v);
    expect([s1.status, s2.status]).toEqual(["PENDING", "PENDING"]);
    expect((await err(withdrawVendorBill(fx.staff2, s1.id)))?.code).toBe("FORBIDDEN");
    expect((await err(rejectVendorBill(fx.staff, s1.id, { reason: "Tidak jadi" })))?.code).toBe("FORBIDDEN");
    const w = await withdrawVendorBill(fx.staff, s1.id);
    expect([w.status, w.cancelReason, w.cancelDate, w.approvedByName]).toEqual(["CANCELLED", "Ditarik oleh pencatat", "2027-02-10", null]);
    const r = await rejectVendorBill(fx.finance, s2.id, { reason: "Nominal tidak sesuai PO" });
    expect([r.status, r.rejectionReason]).toEqual(["REJECTED", "Nominal tidak sesuai PO"]);
    expect((await err(withdrawVendorBill(fx.staff, s2.id)))?.code).toBe("CONFLICT");
    const gl = await loadAccrualGl("2027-02-28");
    expect([gl.input.vendorBills.length, bal(gl, "2-1100", "2027-02-28")]).toEqual([0, 0]);
    // nomor yang sama boleh dicatat ulang setelah ditarik / ditolak
    expect((await newBill(fx.staff, { billNumber: "A-1" }, v)).status).toBe("PENDING");
    expect((await newBill(fx.staff, { billNumber: "a 2", vatAmount: 0 }, v)).status).toBe("PENDING");
  });

  it("maker ≠ checker: pencatat FM langsung berlaku; staf menunggu; FM tidak menyetujui tagihannya sendiri (yang ditarik dari jalur menunggu); staf tidak dapat menyetujui", async () => {
    const s = await newBill(fx.staff);
    expect((await err(approveVendorBill(fx.staff, s.id)))?.code).toBe("FORBIDDEN");
    expect((await err(approveVendorBill(fx.staff2, s.id)))?.code).toBe("FORBIDDEN");
    const a = await approveVendorBill(fx.finance, s.id);
    expect([a.status, a.approvedByName, a.approvedDirectly]).toEqual(["APPROVED", fx.finance.name, false]);
    expect((await err(approveVendorBill(fx.admin, s.id)))?.code).toBe("CONFLICT");
    // tagihan FM yang menunggu hanya mungkin lewat SQL; trigger menolak persetujuan oleh pembuatnya (lihat SQL langsung)
    expect((await newBill(fx.admin)).status).toBe("APPROVED");
  });
});

describe("tagihan pembuka (R0, billDate < S)", () => {
  beforeEach(async () => { await setup("2026-12-01"); });

  it("sisa per S−1 menjadi saldo awal 2-1100 (+ PPN pro-rata 1-1410, lawan 3-2100); pelunasan Januari = pelunasan utang; batal ≥ S = cermin saldo awal", async () => {
    setDay("2026-12-20");
    await setAccrualStart("2027-01-01");
    const a = await newBill(fx.finance, { billDate: "2026-12-15", dueDate: "2027-01-15", lines: [{ accountId: c("5-1300"), amount: 2_000_000 }], vatAmount: 220_000, description: "Sewa aula Desember" });
    const b = await newBill(fx.finance, { billDate: "2026-12-18", dueDate: "2027-01-18", lines: [{ accountId: c("6-1300"), amount: 800_000 }], vatAmount: 0, description: "Internet Desember" });
    expect([a.isOpening, b.isOpening]).toEqual([true, true]);
    await pay(fx.finance, a.id, 1_110_000, { counterAccountId: c("5-1300"), entryDate: "2026-12-20" });
    setDay("2027-01-15");
    await pay(fx.finance, a.id, 1_110_000, { counterAccountId: c("5-1300"), entryDate: "2027-01-15" });
    setDay("2027-02-10");
    await cancelVendorBill(fx.finance, b.id, { reason: "Tagihan sudah dibayar kantor pusat" });

    const gl = await loadAccrualGl("2027-02-28");
    expect(gl.result.opening.payableBills).toEqual({
      rows: [
        { billId: a.id, label: a.number, billDate: "2026-12-15", total: 2_220_000, paidBefore: 1_110_000, remaining: 1_110_000, vat: 110_000 },
        { billId: b.id, label: b.number, billDate: "2026-12-18", total: 800_000, paidBefore: 0, remaining: 800_000, vat: 0 },
      ],
      total: 1_910_000, vat: 110_000,
    });
    expect([bal(gl, "2-1100", "2027-01-01"), bal(gl, "1-1410", "2027-01-01"), bal(gl, "2-1100", "2027-01-15"), bal(gl, "2-1100", "2027-02-10"), bal(gl, "1-1410", "2027-02-10")])
      .toEqual([-1_910_000, 110_000, -800_000, 0, 110_000]);
    // pelunasan 15 Jan = pelunasan utang (bukan beban Januari) di buku akrual; buku kas tetap membebankannya
    expect(bal(gl, "5-1300", "2027-01-31")).toBe(0);
    expect(netBalance(gl.result.cashLines, c("5-1300"), "2027-01-31") - netBalance(gl.result.cashLines, c("5-1300"), "2026-12-31")).toBe(1_110_000);
    invariantsOk(gl, ["2027-01-01", "2027-01-15", "2027-02-09", "2027-02-10", "2027-02-28"]);
    bridgeOk(gl, "2027-01-01", "2027-02-28");
  });

  it("tagihan pembuka boleh dibayar entri bertanggal sebelum tagihan; tagihan biasa tidak", async () => {
    setDay("2026-12-20");
    const op = await newBill(fx.finance, { billDate: "2026-12-15", lines: [{ accountId: c("6-1200"), amount: 900_000 }], vatAmount: 0, dueDate: "2026-12-15" });
    const e = await createEntry(fx.finance, { entryDate: "2026-12-10", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 900_000, description: "Sewa dibayar di muka" });
    await linkVendorBillPayment(fx.finance, op.id, { cashEntryId: e.id, amount: 900_000 });
    setDay("2027-02-10");
    const nb = await newBill(fx.finance, { billDate: "2027-02-01", lines: [{ accountId: c("6-1200"), amount: 900_000 }], vatAmount: 0, dueDate: "2027-02-01" });
    const e2 = await createEntry(fx.finance, { entryDate: "2027-01-31", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 900_000, description: "Sewa Feb" });
    expect((await err(linkVendorBillPayment(fx.finance, nb.id, { cashEntryId: e2.id, amount: 900_000 })))?.fieldErrors).toHaveProperty("entryDate");
    const gl = await loadAccrualGl("2027-02-28");
    expect(gl.result.opening.payableBills.total).toBe(0);
    invariantsOk(gl, ["2027-01-01", "2027-02-28"]);
  });
});

describe("validasi & anti-ganda", () => {
  it("menolak isian yang tidak sah", async () => {
    const v = await vendor();
    const bad = async (over: Record<string, unknown>, actor: Actor = fx.finance) => err(createVendorBill(actor, await billBody(v, actor, over), { requireKey: true }));
    expect((await bad({ billDate: "2027-02-11" }))?.fieldErrors).toHaveProperty("billDate");
    expect((await bad({ dueDate: "2027-01-09" }))?.fieldErrors).toHaveProperty("dueDate");
    expect((await bad({ lines: [{ accountId: c("4-1100"), amount: 10_000_000 }] }))?.fieldErrors).toHaveProperty("lines.0.accountId");
    expect((await bad({ lines: [{ accountId: c("1-1200"), amount: 10_000_000 }] }))?.fieldErrors).toHaveProperty("lines.0.accountId");
    expect((await bad({ lines: [{ accountId: c("1-2100"), amount: 10_000_000 }] }))?.fieldErrors).toHaveProperty("lines.0.accountId"); // aset: hanya beban (keputusan 7 Des 2026)
    expect((await bad({ lines: [{ accountId: c("6-2000"), amount: 10_000_000 }] }))?.fieldErrors).toHaveProperty("lines.0.accountId"); // akun sistem
    expect((await bad({ lines: [] }))?.code).toBe("VALIDATION");
    expect((await bad({ proofFileId: null }))?.fieldErrors).toHaveProperty("proofFileId");
    expect((await bad({ proofFileId: await proof(fx.staff) }))?.fieldErrors).toHaveProperty("proofFileId"); // bukti milik orang lain
    expect((await bad({ billNumber: "--" }))?.fieldErrors).toHaveProperty("billNumber");
    expect(await bad({ vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 1_000_000 }], proofFileId: null })).toBeNull(); // tepat Rp1 jt: bukti tidak wajib
    await setVendorActive(fx.finance, v, false);
    expect((await bad({}))?.fieldErrors).toHaveProperty("vendorId");
    await setAccrualStart(null);
    const v2 = await vendor("PT Lain");
    expect((await err(createVendorBill(fx.finance, await billBody(v2, fx.finance), { requireKey: true })))?.code).toBe("CONFLICT");
  });

  it("ID permintaan: kirim ulang → tagihan yang sama; isi berbeda → REQUEST_KEY_MISMATCH; pemulihan menurut ID", async () => {
    const v = await vendor();
    const body = await billBody(v, fx.finance);
    const a = await createVendorBill(fx.finance, body, { requireKey: true });
    const b = await createVendorBill(fx.finance, body, { requireKey: true });
    expect([b.id, b.replayed]).toEqual([a.id, true]);
    expect((await err(createVendorBill(fx.finance, { ...body, description: "Lain" }, { requireKey: true })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect((await err(createVendorBill(fx.admin, body, { requireKey: true })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect((await getVendorBillByRequestKey(fx.finance, body.requestKey))?.id).toBe(a.id);
    expect(await getVendorBillByRequestKey(fx.admin, body.requestKey)).toBeNull();
    expect((await err(createVendorBill(fx.finance, { ...body, requestKey: undefined }, { requireKey: true })))?.fieldErrors).toHaveProperty("requestKey");
  });

  it("nomor tagihan sama dari pemasok sama → ditolak keras (huruf/tanda baca diabaikan); nilai sama ±7 hari → peringatan, lanjut dengan alasan", async () => {
    const v = await vendor(), w = await vendor("PT Pemasok Lain");
    await newBill(fx.finance, { billNumber: "INV/2027/001" }, v);
    expect((await err(newBill(fx.finance, { billNumber: "inv 2027 001", billDate: "2027-01-30" }, v)))?.extra).toMatchObject({ reason: "BILL_NUMBER_EXISTS" });
    expect((await newBill(fx.finance, { billNumber: "INV/2027/001" }, w)).status).toBe("APPROVED"); // pemasok lain
    const similar = await err(newBill(fx.finance, { billNumber: "INV/2027/002", billDate: "2027-01-15" }, v));
    expect([similar?.code, (similar?.extra as { reason: string }).reason]).toEqual(["DUPLICATE_SUSPECTED", "SIMILAR_BILL"]);
    expect((await err(newBill(fx.finance, { billNumber: "INV/2027/002", billDate: "2027-01-15", confirmDuplicate: true }, v)))?.fieldErrors).toHaveProperty("duplicateReason");
    const ok = await newBill(fx.finance, { billNumber: "INV/2027/002", billDate: "2027-01-15", confirmDuplicate: true, duplicateReason: "Dua sesi honor berbeda" }, v);
    expect(ok.status).toBe("APPROVED");
    expect((await prisma.vendorBill.findUniqueOrThrow({ where: { id: ok.id } })).duplicateOverrideReason).toBe("Dua sesi honor berbeda");
    expect((await newBill(fx.finance, { billNumber: "INV/2027/003", billDate: "2027-01-25" }, v)).status).toBe("APPROVED"); // > 7 hari
  });

  it("pemasok: nama sama (badan usaha diabaikan) ditolak; NPWP/email sama minta konfirmasi; arsip hanya FM/Admin", async () => {
    await createVendor(fx.staff, { name: "PT Sumber Rejeki", npwp: "01.234.567.8-901.000", email: "a@x.id" });
    expect((await err(createVendor(fx.staff, { name: "Sumber Rejeki CV" })))?.code).toBe("CONFLICT");
    const dup = await err(createVendor(fx.staff, { name: "Toko Lain", npwp: "012345678901000" }));
    expect(dup?.extra).toMatchObject({ needsConfirmation: true });
    const other = await createVendor(fx.staff, { name: "Toko Lain", npwp: "012345678901000", confirmDistinct: true });
    expect((await err(updateVendor(fx.staff, other.id, { name: "Sumber Rejeki" })))?.code).toBe("CONFLICT");
    expect((await err(setVendorActive(fx.staff, other.id, false)))?.code).toBe("FORBIDDEN");
    expect((await setVendorActive(fx.finance, other.id, false)).isActive).toBe(false);
    expect((await listVendors(fx.staff, {})).items.map((x) => x.name)).toEqual(["PT Sumber Rejeki"]);
    expect((await err(sqlErr(`DELETE FROM vendors WHERE id = '${other.id}'`).then((m) => { if (m) throw new Error(m); })))?.message).toMatch(/Pemasok tidak boleh dihapus/);
  });
});

describe("tautan pembayaran: aturan, cadangan sisa, balapan", () => {
  it("bayar: tagihan harus disetujui; akun lawan ∈ akun baris; nominal ≤ sisa yang dapat dibayar; tanggal ≥ tanggal tagihan", async () => {
    const s = await newBill(fx.staff);
    expect((await err(pay(fx.finance, s.id, 1_000_000)))?.code).toBe("CONFLICT");
    await approveVendorBill(fx.finance, s.id);
    expect((await err(pay(fx.finance, s.id, 1_000_000, { counterAccountId: c("6-1200") })))?.fieldErrors).toHaveProperty("counterAccountId");
    expect((await err(pay(fx.finance, s.id, 11_100_001)))?.fieldErrors).toHaveProperty("amount");
    expect((await err(pay(fx.finance, s.id, 1_000_000, { entryDate: "2027-01-09" })))?.fieldErrors).toHaveProperty("entryDate");
    expect((await err(pay(fx.finance, s.id, 2_000_000, { proofFileId: undefined })))?.fieldErrors).toHaveProperty("proofFileId");
    // bukti tagihan TIDAK dapat dipakai ulang sebagai bukti pembayaran oleh orang lain (keputusan 7 Des 2026)
    const billProof = (await prisma.vendorBill.findUniqueOrThrow({ where: { id: s.id } })).proofFileId!;
    expect((await err(pay(fx.finance, s.id, 2_000_000, { proofFileId: billProof })))?.fieldErrors).toHaveProperty("proofFileId");
    // pencatat yang sama (unggah ulang berkas yang sama = berkas lama) juga ditolak, baik saat bayar maupun saat menautkan entri yang sudah ada
    const own = await newBill(fx.finance, { lines: [{ accountId: c("6-1300"), amount: 2_000_000 }], vatAmount: 0 });
    const ownProof = (await prisma.vendorBill.findUniqueOrThrow({ where: { id: own.id } })).proofFileId!;
    expect((await err(pay(fx.finance, own.id, 2_000_000, { counterAccountId: c("6-1300"), proofFileId: ownProof })))?.fieldErrors).toHaveProperty("proofFileId");
    const withBillProof = await createEntry(fx.finance, { entryDate: "2027-02-01", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1300"), direction: "OUT", amount: 2_000_000, description: "Internet", proofFileId: ownProof });
    expect((await err(linkVendorBillPayment(fx.finance, own.id, { cashEntryId: withBillProof.id, amount: 2_000_000 })))?.fieldErrors).toHaveProperty("proofFileId");
  });

  it("entri staf menunggu mencadangkan sisa; ditolak → cadangan lepas; ditarik pencatat → tautan ikut terhapus (cascade) & ID permintaan jadi tombstone", async () => {
    const b = await newBill(fx.finance, { lines: [{ accountId: c("6-1300"), amount: 3_000_000 }], vatAmount: 0 });
    const body = await payBody(fx.staff, 3_000_000, { counterAccountId: c("6-1300") });
    const p = await payVendorBill(fx.staff, b.id, body, { requireKey: true });
    expect((await payVendorBill(fx.staff, b.id, body, { requireKey: true })).replayed).toBe(true);
    expect(await prisma.vendorBillPayment.count()).toBe(1);
    expect((await err(pay(fx.finance, b.id, 1, { counterAccountId: c("6-1300") })))?.fieldErrors).toHaveProperty("amount");
    expect((await err(cancelVendorBill(fx.finance, b.id, { reason: "Tagihan dobel" })))?.extra).toMatchObject({ reason: "BILL_HAS_PAYMENTS" });
    await rejectEntry(fx.finance, p.entry.id, { reason: "Bukti kurang jelas" });
    expect((await getVendorBill(fx.finance, b.id)).available).toBe(3_000_000);
    const p2 = await pay(fx.staff, b.id, 3_000_000, { counterAccountId: c("6-1300") });
    await cancelPendingEntry(fx.staff, p2.entry.id);
    expect(await prisma.vendorBillPayment.count({ where: { cashEntryId: p2.entry.id } })).toBe(0);
    expect((await getVendorBill(fx.finance, b.id)).payments.map((x) => x.state)).toEqual(["VOID"]);
    // kirim ulang ID permintaan pengajuan yang sudah ditarik → REQUEST_CANCELLED (tidak membuat pengajuan baru)
    const again = await err(payVendorBill(fx.staff, b.id, { ...body, requestKey: (await prisma.requestTombstone.findFirstOrThrow()).requestKey }, { requireKey: true }));
    expect(again?.code).toBe("CONFLICT");
    const gl = await loadAccrualGl("2027-02-28");
    invariantsOk(gl, ["2027-02-05", "2027-02-28"]);
  });

  it("tautkan entri yang sudah ada: staf hanya entri miliknya yang menunggu; FM entri mana pun; satu tautan per pasangan; Σ per entri ≤ nominal", async () => {
    const b1 = await newBill(fx.finance, { lines: [{ accountId: c("6-1300"), amount: 700_000 }], vatAmount: 0 });
    const b2 = await newBill(fx.finance, { lines: [{ accountId: c("6-1300"), amount: 700_000 }], vatAmount: 0 });
    const fe = await createEntry(fx.finance, { entryDate: "2027-02-01", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1300"), direction: "OUT", amount: 1_000_000, description: "Internet Jan+Feb" });
    const se = await createEntry(fx.staff, { entryDate: "2027-02-02", cashAccountId: fx.cashAcctId, counterAccountId: c("6-1300"), direction: "OUT", amount: 200_000, description: "Internet sebagian" });
    expect((await err(linkVendorBillPayment(fx.staff, b1.id, { cashEntryId: fe.id, amount: 500_000 })))?.code).toBe("FORBIDDEN");
    expect((await listLinkableEntries(fx.staff, b1.id)).map((e) => e.id)).toEqual([se.id]);
    await linkVendorBillPayment(fx.staff, b1.id, { cashEntryId: se.id, amount: 200_000 });
    await linkVendorBillPayment(fx.finance, b1.id, { cashEntryId: fe.id, amount: 500_000 });
    expect((await err(linkVendorBillPayment(fx.finance, b1.id, { cashEntryId: fe.id, amount: 1 })))?.extra).toMatchObject({ reason: "ALREADY_LINKED" });
    expect((await err(linkVendorBillPayment(fx.finance, b2.id, { cashEntryId: fe.id, amount: 500_001 })))?.fieldErrors).toHaveProperty("amount");
    await linkVendorBillPayment(fx.finance, b2.id, { cashEntryId: fe.id, amount: 500_000 });
    expect(await listLinkableEntries(fx.finance, b2.id)).toEqual([]); // kedua entri sudah habis tertaut
    await approveEntry(fx.finance, se.id);
    const gl = await loadAccrualGl("2027-02-28");
    // entri 1 jt dipecah: 500 rb + 500 rb ke 2-1100 (dua tagihan), 0 sisa beban
    expect([bal(gl, "2-1100", "2027-02-28"), bal(gl, "6-1300", "2027-02-28")]).toEqual([-200_000, 1_400_000]);
    invariantsOk(gl, ["2027-02-01", "2027-02-02", "2027-02-28"]);
    bridgeOk(gl, "2027-01-01", "2027-02-28");
  });

  it("entri bertanggal mundur ke rentang tautan yang sudah dibalik ditolak (tagihan tak boleh 'terbayar dua kali' pada tanggal lampau)", async () => {
    const b = await newBill(fx.finance, { lines: [{ accountId: c("6-1200"), amount: 1_000_000 }], vatAmount: 0, billDate: "2027-01-20", dueDate: "2027-01-20" });
    const p = await pay(fx.finance, b.id, 1_000_000, { counterAccountId: c("6-1200"), entryDate: "2027-02-01" });
    await reverseEntry(fx.finance, p.entry.id, { reason: "Salah rekening" }); // pembalik bertanggal hari ini (10 Feb)
    expect((await getVendorBill(fx.finance, b.id)).available).toBe(1_000_000);
    expect((await err(pay(fx.finance, b.id, 1_000_000, { counterAccountId: c("6-1200"), entryDate: "2027-02-05", description: "Bayar ulang" })))?.fieldErrors).toHaveProperty("amount");
    const ok = await pay(fx.finance, b.id, 1_000_000, { counterAccountId: c("6-1200"), entryDate: "2027-01-25", description: "Bayar ulang (sebelum entri lama)" }).then(() => null, (e: AppError) => e);
    expect(ok?.fieldErrors).toHaveProperty("amount"); // 25 Jan s.d. 1 Feb tetap tumpang tindih pada 1 Feb
    await pay(fx.finance, b.id, 1_000_000, { counterAccountId: c("6-1200"), entryDate: "2027-02-10", description: "Bayar ulang" });
    const gl = await loadAccrualGl("2027-02-28");
    invariantsOk(gl, ["2027-02-01", "2027-02-05", "2027-02-10", "2027-02-28"]);
    expect(bal(gl, "2-1100", "2027-02-28")).toBe(0);
  });

  it("balapan tautan ganda: dua entri penuh ke satu tagihan serentak → tepat satu berhasil; satu entri ke dua tagihan serentak → tepat satu", async () => {
    const b = await newBill(fx.finance, { lines: [{ accountId: c("6-1200"), amount: 1_000_000 }], vatAmount: 0 });
    const mk = (d: string) => createEntry(fx.finance, { entryDate: d, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 1_000_000, description: `Sewa ${d}` });
    const [e1, e2] = [await mk("2027-02-01"), await mk("2027-02-02")];
    const r = await Promise.allSettled([e1, e2].map((e) => linkVendorBillPayment(fx.finance, b.id, { cashEntryId: e.id, amount: 1_000_000 })));
    expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await prisma.vendorBillPayment.count({ where: { billId: b.id } })).toBe(1);

    const [x, y] = [await newBill(fx.finance, { lines: [{ accountId: c("6-1200"), amount: 1_000_000 }], vatAmount: 0 }), await newBill(fx.finance, { lines: [{ accountId: c("6-1200"), amount: 1_000_000 }], vatAmount: 0 })];
    const e3 = await mk("2027-02-03");
    const r2 = await Promise.allSettled([x, y].map((bb) => linkVendorBillPayment(fx.finance, bb.id, { cashEntryId: e3.id, amount: 1_000_000 })));
    expect(r2.map((z) => z.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await prisma.vendorBillPayment.count({ where: { cashEntryId: e3.id } })).toBe(1);

    const z = await newBill(fx.finance, { lines: [{ accountId: c("6-1300"), amount: 1_234_000 }], vatAmount: 0 });
    const r3 = await Promise.allSettled([1, 2].map(async (i) => pay(fx.finance, z.id, 1_234_000, { counterAccountId: c("6-1300"), entryDate: `2027-02-0${i}`, description: `Internet ${i}` })));
    expect(r3.map((q) => q.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await prisma.vendorBillPayment.count({ where: { billId: z.id } })).toBe(1);
    const gl = await loadAccrualGl("2027-02-28");
    invariantsOk(gl, ["2027-02-28"]);
  });
});

describe("Koreksi rekonsiliasi bank (jam nyata: periode rekening koran tidak boleh di masa depan menurut database)", () => {
  // TODAY/YEAR dihitung di beforeEach SESUDAH useRealTimers: bila suite dijalankan dengan jam palsu (TEST_FAKE_TODAY, mode prestart), aplikasi di blok ini memakai jam nyata
  let TODAY = "", YEAR = "";
  beforeEach(async () => {
    vi.useRealTimers();
    TODAY = todayIso("Asia/Jakarta"); YEAR = String(testYear(TODAY));
    await resetDb();
    fx = await seedFixtures({ finance: true, openingDate: `${YEAR}-01-01` });
    await setAccrualStart(`${YEAR}-01-01`);
  });

  it("Koreksi kategori ditolak untuk entri yang tertaut ke tagihan; entri tak tertaut tetap dapat dikoreksi", async () => {
    const b = await createVendorBill(fx.finance, {
      requestKey: randomUUID(), vendorId: await vendor(), billNumber: "JS-1", billDate: `${YEAR}-01-02`, description: "Jasa bank", lines: [{ accountId: c("6-1800"), amount: 900_000 }],
    }, { requireKey: true });
    const dmy = `${TODAY.slice(8, 10)}/${TODAY.slice(5, 7)}/${TODAY.slice(0, 4)}`; // tahun HARI INI (YEAR bisa tahun lalu di awal tahun)
    const csv = `Tanggal;Keterangan;Referensi;Debet;Kredit\n${dmy};BIAYA JASA;;900.000;\n${dmy};BIAYA LAIN;;100.000;\n`;
    const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: `${YEAR}-01-01`, periodEnd: TODAY, openingBalance: 10_000_000, closingBalance: 9_000_000, label: "uji", csv: { text: csv } });
    const [l1, l2] = (await getStatementWorkspace(fx.finance, st.id)).lines.map((x) => x.id);
    for (const l of [l1!, l2!]) await createEntryForLine(fx.finance, l, { counterAccountId: c("6-1800") });
    const entry = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: l1 } });
    await linkVendorBillPayment(fx.finance, b.id, { cashEntryId: entry.id, amount: 900_000 });
    const e = await err(correctEntryForLine(fx.finance, l1!, { expectedEntryId: entry.id, counterAccountId: c("6-1600"), reason: "Salah kategori" }));
    expect(e?.extra).toMatchObject({ reason: "ENTRY_LINKED_TO_BILL" });
    expect(await prisma.cashEntry.count()).toBe(2);
    const other = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: l2 } });
    await correctEntryForLine(fx.finance, l2!, { expectedEntryId: other.id, counterAccountId: c("6-1600"), reason: "Salah kategori" });
    expect(await prisma.cashEntry.count()).toBe(4);
  });
});

describe("lonceng & daftar", () => {
  it("menunggu persetujuan (tanpa milik sendiri) & jatuh tempo belum lunas", async () => {
    const s = await newBill(fx.staff, { dueDate: "2027-02-01" });
    expect(await countPendingVendorBills(prisma, fx.staff.userId)).toBe(0);
    expect((await getNotifications(fx.finance)).find((n) => n.id === "bill-pending")).toMatchObject({ count: 1, href: "/bills?status=PENDING" });
    expect((await getNotifications(fx.staff)).map((n) => n.id)).not.toContain("bill-pending");
    expect((await getNotifications(fx.finance)).map((n) => n.id)).not.toContain("bill-overdue");
    await approveVendorBill(fx.finance, s.id);
    expect(await countOverdueVendorBills(prisma, "2027-02-10")).toEqual({ count: 1, outstanding: 11_100_000 });
    expect((await getNotifications(fx.staff)).find((n) => n.id === "bill-overdue")).toMatchObject({ count: 1, href: "/bills?view=OVERDUE" });
    expect((await listVendorBills(fx.staff, { view: "OVERDUE" })).items.map((b) => [b.number, b.overdue])).toEqual([[s.number, true]]);
    await pay(fx.finance, s.id, 11_100_000);
    expect(await countOverdueVendorBills(prisma, "2027-02-10")).toEqual({ count: 0, outstanding: 0 });
    expect((await listVendorBills(fx.finance, { view: "OPEN" })).total).toBe(0);
  });
});

describe("SQL langsung: pagar trigger", () => {
  const ids = async () => {
    const v = await vendor();
    const b = await newBill(fx.finance, { lines: [{ accountId: c("6-1200"), amount: 800_000 }], vatAmount: 0 }, v);
    return { v, b };
  };
  const hdr = (o: { id: string; vendorId: string } & Record<string, string>) => `INSERT INTO vendor_bills (id, "vendorId", "billNumber", "billNumberKey", "billDate", "dueDate", description, status, "isOpening", total, "vatAmount", "createdById"${o.approvedById ? `, "approvedById", "approvedAt"` : ""})
    VALUES ('${o.id}', '${o.vendorId}', 'X-${o.id.slice(0, 6)}', 'x${o.id.slice(0, 6)}', '${o.billDate ?? "2027-01-10"}', '${o.billDate ?? "2027-01-10"}', 'Uji', '${o.status ?? "PENDING"}', ${o.isOpening ?? "false"}, ${o.total ?? 800000}, 0, '${o.createdById ?? fx.staff.userId}'${o.approvedById ? `, '${o.approvedById}', now()` : ""})`;
  const ln = (billId: string, code: string, amount = 800000, no = 1) => `INSERT INTO vendor_bill_lines (id, "billId", "lineNo", "coaAccountId", amount) VALUES (gen_random_uuid(), '${billId}', ${no}, '${c(code)}', ${amount})`;

  it("kepala & baris tagihan", async () => {
    const { v, b } = await ids();
    const id = () => randomUUID();
    expect(await txErr([hdr({ id: id(), vendorId: v, isOpening: "true" })])).toMatch(/tanda pembuka/);
    expect(await txErr([hdr({ id: id(), vendorId: v, status: "APPROVED", approvedById: fx.finance.userId })])).toMatch(/langsung berlaku harus disetujui oleh pencatatnya/);
    expect(await txErr([hdr({ id: id(), vendorId: v, status: "REJECTED" })])).toMatch(/harus berstatus menunggu atau disetujui|vendor_bills_status_shape/);
    const x = id();
    expect(await txErr([hdr({ id: x, vendorId: v })])).toMatch(/harus memiliki baris/);
    const y = id();
    expect(await txErr([hdr({ id: y, vendorId: v }), ln(y, "6-1200", 700000)])).toMatch(/jumlah baris/);
    const z = id();
    expect(await txErr([hdr({ id: z, vendorId: v }), ln(z, "4-1100")])).toMatch(/hanya boleh memakai akun beban/);
    expect(await txErr([hdr({ id: z, vendorId: v }), ln(z, "1-2100")])).toMatch(/hanya boleh memakai akun beban/);
    expect(await txErr([hdr({ id: z, vendorId: v }), ln(z, "6-2000")])).toMatch(/tidak aktif \/ tidak dapat dipakai entri kas/);
    expect(await txErr([hdr({ id: z, vendorId: v, total: "2000000" }), ln(z, "6-1200", 2000000)])).toMatch(/vendor_bills_proof_required/);
    // baris tambahan setelah tagihan tersimpan
    expect(await sqlErr(ln(b.id, "6-1200", 1, 2))).toMatch(/hanya dapat ditambahkan bersama tagihannya/);
    expect(await sqlErr(`UPDATE vendor_bill_lines SET amount = 1 WHERE "billId" = '${b.id}'`)).toMatch(/append-only|tidak boleh diubah/i);
    expect(await sqlErr(`UPDATE vendor_bills SET total = 900000 WHERE id = '${b.id}'`)).toMatch(/tidak dapat diubah isinya/);
    expect(await sqlErr(`DELETE FROM vendor_bills WHERE id = '${b.id}'`)).toMatch(/tidak boleh dihapus/);
    expect(await sqlErr(`UPDATE vendor_bills SET status = 'PENDING', "approvedById" = NULL, "approvedAt" = NULL WHERE id = '${b.id}'`)).toMatch(/perubahan status APPROVED → PENDING/);
    // S kosong → tidak dapat dicatat
    await setAccrualStart(null);
    const w = id();
    expect(await txErr([hdr({ id: w, vendorId: v }), ln(w, "6-1200")])).toMatch(/buku akrual belum diaktifkan/);
  });

  it("transisi status: maker ≠ checker (setujui/tolak), tarik hanya pembuat, batal hanya tanpa pembayaran hidup", async () => {
    const v = await vendor();
    const s = await newBill(fx.staff, {}, v);
    expect(await sqlErr(`UPDATE vendor_bills SET status = 'APPROVED', "approvedById" = '${fx.staff.userId}', "approvedAt" = now() WHERE id = '${s.id}'`)).toMatch(/tidak dapat disetujui oleh pencatatnya/);
    expect(await sqlErr(`UPDATE vendor_bills SET status = 'REJECTED', "rejectedById" = '${fx.staff.userId}', "rejectedAt" = now(), "rejectionReason" = 'Tidak jadi' WHERE id = '${s.id}'`)).toMatch(/tidak dapat ditolak oleh pencatatnya/);
    expect(await sqlErr(`UPDATE vendor_bills SET status = 'CANCELLED', "cancelledById" = '${fx.finance.userId}', "cancelledAt" = now(), "cancelDate" = '2027-02-10', "cancelReason" = 'Tarik paksa' WHERE id = '${s.id}'`)).toMatch(/hanya dapat ditarik oleh pencatatnya/);
    expect(await sqlErr(`UPDATE vendor_bills SET status = 'CANCELLED', "approvedById" = '${fx.finance.userId}', "approvedAt" = now(), "cancelledById" = '${fx.staff.userId}', "cancelledAt" = now(), "cancelDate" = '2027-02-10', "cancelReason" = 'Ditarik' WHERE id = '${s.id}'`)).toMatch(/tidak boleh membawa data persetujuan|vendor_bills_status_shape/);
    // baris tambahan pada transaksi yang juga mengubah kepala tagihan (xmin sama) → Σ diperiksa ulang saat COMMIT
    expect(await txErr([`UPDATE vendor_bills SET status = 'APPROVED', "approvedById" = '${fx.finance.userId}', "approvedAt" = now() WHERE id = '${s.id}'`, `INSERT INTO vendor_bill_lines (id, "billId", "lineNo", "coaAccountId", amount) VALUES (gen_random_uuid(), '${s.id}', 9, '${c("6-1200")}', 1)`])).toMatch(/jumlah baris/);
    const b = await newBill(fx.finance, { lines: [{ accountId: c("6-1200"), amount: 800_000 }], vatAmount: 0 }, v);
    await pay(fx.staff, b.id, 800_000, { counterAccountId: c("6-1200") });
    expect(await sqlErr(`UPDATE vendor_bills SET status = 'CANCELLED', "cancelledById" = '${fx.finance.userId}', "cancelledAt" = now(), "cancelDate" = '2027-02-10', "cancelReason" = 'Batal paksa' WHERE id = '${b.id}'`)).toMatch(/sudah \(atau sedang\) dibayar/);
    expect(await sqlErr(`UPDATE vendor_bills SET status = 'CANCELLED', "approvedById" = '${fx.admin.userId}', "cancelledById" = '${fx.finance.userId}', "cancelledAt" = now(), "cancelDate" = '2027-02-10', "cancelReason" = 'Batal paksa' WHERE id = '${b.id}'`)).toMatch(/data persetujuan|sudah \(atau sedang\) dibayar/);
  });

  it("tautan pembayaran", async () => {
    const v = await vendor();
    const b = await newBill(fx.finance, { lines: [{ accountId: c("6-1200"), amount: 800_000 }], vatAmount: 0 }, v);
    const s = await newBill(fx.staff, { lines: [{ accountId: c("6-1200"), amount: 800_000 }], vatAmount: 0, confirmDuplicate: true, duplicateReason: "Dua bulan berbeda" }, v);
    const mk = (o: Record<string, unknown> = {}) => createEntry(fx.finance, { entryDate: "2027-02-01", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 800_000, description: "Sewa", ...o });
    const link = (billId: string, entryId: string, amount = 800000) => `INSERT INTO vendor_bill_payments (id, "billId", "cashEntryId", amount, "createdById") VALUES (gen_random_uuid(), '${billId}', '${entryId}', ${amount}, '${fx.finance.userId}')`;
    const e = await mk();
    expect(await sqlErr(link(s.id, e.id))).toMatch(/hanya tagihan yang sudah disetujui/);
    expect(await sqlErr(link(b.id, (await mk({ counterAccountId: c("6-1300") })).id))).toMatch(/salah satu akun baris tagihan/);
    expect(await sqlErr(link(b.id, (await mk({ entryDate: "2027-01-09" })).id))).toMatch(/bertanggal sebelum tagihan/);
    expect(await sqlErr(link(b.id, (await createEntry(fx.finance, { entryDate: "2027-02-01", cashAccountId: fx.bankAcctId, counterAccountId: c("4-2200"), direction: "IN", amount: 800_000, description: "Masuk" })).id))).toMatch(/harus pengeluaran|akun baris/);
    const rev = await mk();
    await reverseEntry(fx.finance, rev.id, { reason: "Salah catat" });
    expect(await sqlErr(link(b.id, rev.id))).toMatch(/belum dibalik/);
    const rejected = await createEntry(fx.staff, { entryDate: "2027-02-01", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 800_000, description: "Sewa staf" });
    await rejectEntry(fx.finance, rejected.id, { reason: "Tidak sesuai" });
    expect(await sqlErr(link(b.id, rejected.id))).toMatch(/menunggu\/disetujui/);
    expect(await sqlErr(link(b.id, e.id, 800001))).toMatch(/melebihi sisa tagihan|melebihi nominal entri/);
    expect(await sqlErr(link(b.id, e.id, 500000))).toBe("");
    expect(await sqlErr(link(b.id, (await mk()).id, 300001))).toMatch(/melebihi sisa tagihan/);
    expect(await sqlErr(link(b.id, e.id, 1))).toMatch(/already exists|duplicate key/i);
    expect(await sqlErr(`UPDATE vendor_bill_payments SET amount = 1 WHERE "cashEntryId" = '${e.id}'`)).toMatch(/append-only/);
    expect(await sqlErr(`DELETE FROM vendor_bill_payments WHERE "cashEntryId" = '${e.id}'`)).toMatch(/append-only/);
    // akun yang sudah dipakai baris tagihan tidak boleh berganti kode/jenis
    expect(await sqlErr(`UPDATE coa_accounts SET type = 'ASET' WHERE id = '${c("6-1200")}'`)).toMatch(/sudah dipakai tagihan pemasok|tidak boleh/);
  });
});
