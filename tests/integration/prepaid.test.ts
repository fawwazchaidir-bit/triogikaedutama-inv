import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import type { Actor } from "@/server/actor";
import { createEntryWithPrepaid, getPrepaidSchedule, setPrepaidSchedule } from "@/server/services/prepaid";
import { accrualCrossChecks, loadAccrualGl } from "@/server/services/accrual-ledger";
import { loadGl } from "@/server/services/finance-ledger";
import { approveEntry, cancelPendingEntry, createEntry, getEntryByRequestKey, reverseEntry } from "@/server/services/cash-entries";
import { correctEntryForLine, createEntryForLine, createStatement, getStatementWorkspace } from "@/server/services/bank-reconciliation";
import { createVendor, createVendorBill, linkVendorBillPayment, listLinkableEntries } from "@/server/services/vendor-bills";
import { runStatement } from "@/server/services/finance-statements";
import { checkAccrualInvariants, netBalance } from "@/lib/accounting/accrual/invariants";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { deriveLines, glIncome, trialBalance } from "@/lib/accounting/ledger";
import { AppError } from "@/server/errors";
import { todayIso } from "@/lib/format";

/**
 * BEBAN DIBAYAR DI MUKA (WP-08) — service + trigger database. Jam uji dibekukan (10 Feb 2027), S = 1 Jan 2027.
 *   • hitung tangan lewat buku akrual nyata (loadAccrualGl): R9 (catch-up, segmen §5.1), entri menunggu tidak dibukukan, pembalikan, entri < S (R0);
 *     buku kas TIDAK berubah oleh jadwal; I-1…I-6 & jembatan laba; laporan & pemeriksaan silang 1-1500;
 *   • aturan: validasi, hak akses (staf hanya entri sendiri yang menunggu), seq & alasan, penyetuju mengirim seq yang dilihatnya, anti-ganda,
 *     eksklusif dengan tautan tagihan, tarik pengajuan, blok Koreksi bank, balapan;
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
const body = async (actor: Actor, o: Record<string, unknown> = {}) => {
  const amount = (o.amount as number | undefined) ?? 12_000_000;
  return {
    requestKey: randomUUID(), entryDate: "2027-01-10", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount, description: "Sewa kantor 2027",
    payee: "PT Gedung", reference: `SW-${randomUUID().slice(0, 6)}`, ...(amount > 1_000_000 ? { proofFileId: await proof(actor) } : {}),
    prepaid: { coverageStart: "2027-01-10", coverageEnd: "2027-12-31" }, ...o,
  };
};
const record = async (actor: Actor, o: Record<string, unknown> = {}) => createEntryWithPrepaid(actor, await body(actor, o));
const cashTb = async (upTo = "2027-12-31") => { const { input, coa } = await loadGl(upTo); return trialBalance(deriveLines(input), coa, upTo).rows; };
type Gl = Awaited<ReturnType<typeof loadAccrualGl>>;
const bal = (gl: Gl, code: string, d: string) => netBalance(gl.result.lines, c(code), d);
const invariantsOk = (gl: Gl, dates: string[]) => expect(checkAccrualInvariants(gl.input, gl.result, dates)).toEqual([]);
const bridgeOk = (gl: Gl, from: string, to: string) => {
  const b = profitBridge({ coa: gl.coa, cashLines: gl.result.cashLines, accrualLines: gl.result.lines, from, to });
  expect([b.unexplained, b.otherAccounts]).toEqual([0, []]);
};
const set = (actor: Actor, id: string, o: Record<string, unknown>) => setPrepaidSchedule(actor, id, { coverageStart: "2027-01-10", coverageEnd: "2027-12-31", ...o });

describe("hitung tangan lewat buku akrual nyata (R9)", () => {
  it("FM: 12 jt sewa 10 Jan untuk 10 Jan–31 Des — catch-up, segmen bulanan, laporan & pemeriksaan silang, buku kas tak berubah", async () => {
    const before = await cashTb();
    const e = await record(fx.finance);
    expect([e.status, e.prepaid]).toEqual(["APPROVED", { seq: 1, coverageStart: "2027-01-10", coverageEnd: "2027-12-31", amount: 12_000_000 }]);
    const gl = await loadAccrualGl("2027-02-28");
    // 356 hari; catch-up ⌊12 jt × 1/356⌋ = 33.707; Jan ⌊11.966.293 × 21/355⌋ = 707.865; Feb ⌊11.258.428 × 28/334⌋ = 943.820
    expect([bal(gl, "1-1500", "2027-01-09"), bal(gl, "1-1500", "2027-01-10"), bal(gl, "1-1500", "2027-01-31"), bal(gl, "1-1500", "2027-02-28")])
      .toEqual([0, 11_966_293, 11_258_428, 10_314_608]);
    expect(glIncome(gl.lines, gl.coa, "2027-01-01", "2027-01-31").netProfit).toBe(-(33_707 + 707_865));
    expect(glIncome(gl.result.cashLines, gl.coa, "2027-01-01", "2027-01-31").netProfit).toBe(-12_000_000);
    invariantsOk(gl, ["2027-01-01", "2027-01-10", "2027-01-31", "2027-02-10", "2027-02-28"]);
    bridgeOk(gl, "2027-01-01", "2027-02-28");
    expect(accrualCrossChecks(gl, "2027-02-10").prepaid).toEqual({ ledger: 11_258_428, subledger: 11_258_428, difference: 0, ok: true });
    // buku kas: hanya entri kas (Dr 6-1200 12 jt)
    const after = await cashTb();
    expect(after.find((r) => r.code === "6-1200")?.debit).toBe(12_000_000);
    expect(after.filter((r) => !["6-1200", "1-1200"].includes(r.code))).toEqual(before.filter((r) => !["6-1200", "1-1200"].includes(r.code)));
    // laporan Beban Dibayar di Muka + neraca
    const r = await runStatement(fx.finance, "prepaid-expenses", { to: "2027-02-10" });
    expect(r.rows).toEqual([expect.objectContaining({ entryDate: "2027-01-10", payee: "PT Gedung", scheduled: 12_000_000, expensed: 741_572, remaining: 11_258_428, nextDate: "2027-02-28", nextAmount: 943_820 })]);
    expect(r.summary?.lines.at(-1)).toMatchObject({ amount: 0, label: expect.stringContaining("cocok") });
    const bs = await runStatement(fx.finance, "balance-sheet", { to: "2027-02-10", basis: "accrual" });
    expect(bs.rows.some((x) => String(x.item).includes("Selisih beban dibayar di muka (harus 0) ✓ cocok"))).toBe(true);
    // panel jadwal
    const panel = await getPrepaidSchedule(fx.finance, e.id);
    expect(panel.plan).toMatchObject({ expensedAtEntry: 33_707, remainingToday: 11_258_428 });
    expect(panel.plan!.segments.slice(0, 3).map((s) => [s.date, s.amount, s.booked])).toEqual([["2027-01-10", 11_966_293, true], ["2027-01-31", 707_865, true], ["2027-02-28", 943_820, false]]);
  });

  it("staf: jadwal ikut menunggu (tidak dibukukan) → disetujui bersama entri; penyetuju mengirim seq yang dilihatnya", async () => {
    const e = await record(fx.staff, { amount: 6_000_000, prepaid: { coverageStart: "2027-02-01", coverageEnd: "2027-07-31", amount: 5_000_000 } });
    expect([e.status, e.prepaid?.amount]).toEqual(["PENDING", 5_000_000]);
    let gl = await loadAccrualGl("2027-02-28");
    expect(bal(gl, "1-1500", "2027-02-28")).toBe(0);
    // staf mengubah jadwal pengajuannya sendiri (seq 2, alasan wajib)
    expect((await err(set(fx.staff, e.id, { coverageStart: "2027-02-01", coverageEnd: "2027-06-30", expectedSeq: 1 })))?.fieldErrors).toHaveProperty("reason");
    await set(fx.staff, e.id, { coverageStart: "2027-02-01", coverageEnd: "2027-06-30", amount: 5_000_000, expectedSeq: 1, reason: "Kontrak hanya 5 bulan" });
    expect((await err(approveEntry(fx.finance, e.id, { prepaidSeq: 1 })))?.extra).toMatchObject({ reason: "PREPAID_CHANGED" });
    expect((await err(approveEntry(fx.finance, e.id)))?.extra).toMatchObject({ reason: "PREPAID_CHANGED" }); // tanpa seq (klien lama) = tidak melihat jadwal
    await approveEntry(fx.finance, e.id, { prepaidSeq: 2 });
    gl = await loadAccrualGl("2027-06-30");
    // tanggal bayar 1 Feb? entri 10 Jan: manfaat mulai 1 Feb → tanpa catch-up; 1 jt tetap beban pada 10 Jan; Feb ⌊5 jt × 28/150⌋ = 933.333
    expect([bal(gl, "1-1500", "2027-01-10"), bal(gl, "6-1200", "2027-01-31"), bal(gl, "1-1500", "2027-02-28"), bal(gl, "1-1500", "2027-06-30")]).toEqual([5_000_000, 1_000_000, 4_066_667, 0]);
    invariantsOk(gl, ["2027-01-10", "2027-02-28", "2027-06-30"]);
    // staf tidak dapat mengubah entri yang sudah berlaku; FM dapat (langsung berlaku, jejak audit)
    expect((await err(set(fx.staff, e.id, { coverageStart: "2027-02-01", coverageEnd: "2027-03-31", expectedSeq: 2, reason: "Kontrak dihentikan" })))?.code).toBe("FORBIDDEN");
    await set(fx.finance, e.id, { coverageStart: "2027-02-01", coverageEnd: "2027-03-31", amount: 5_000_000, expectedSeq: 2, reason: "Kontrak dihentikan" });
    gl = await loadAccrualGl("2027-06-30");
    expect([bal(gl, "1-1500", "2027-02-28"), bal(gl, "1-1500", "2027-03-31")]).toEqual([5_000_000 - 2_372_881, 0]); // ⌊5 jt × 28/59⌋
    const audit = await prisma.auditLog.findMany({ where: { entityId: e.id, action: { startsWith: "prepaid." } }, orderBy: { createdAt: "asc" } });
    expect(audit.map((a) => [a.action, a.reason])).toEqual([["prepaid.create", null], ["prepaid.change", "Kontrak hanya 5 bulan"], ["prepaid.change", "Kontrak dihentikan"]]);
  });

  it("pembalikan entri (hari ini 10 Feb): amortisasi berhenti, sisa Cr 1-1500 + bagian teramortisasi Cr beban; jadwal baru ditolak", async () => {
    const e = await record(fx.finance);
    await reverseEntry(fx.finance, e.id, { reason: "Kontrak sewa dibatalkan" });
    const gl = await loadAccrualGl("2027-12-31");
    expect([bal(gl, "1-1500", "2027-02-09"), bal(gl, "1-1500", "2027-02-10"), bal(gl, "6-1200", "2027-02-10"), bal(gl, "6-1200", "2027-12-31")]).toEqual([11_258_428, 0, 0, 0]);
    expect(gl.result.lines.filter((l) => l.source === "PREPAID_AMORTIZATION").map((l) => l.date)).toEqual(["2027-01-31", "2027-01-31"]);
    invariantsOk(gl, ["2027-01-31", "2027-02-09", "2027-02-10", "2027-02-28", "2027-12-31"]);
    bridgeOk(gl, "2027-01-01", "2027-12-31");
    expect((await err(set(fx.finance, e.id, { expectedSeq: 1, reason: "Coba ubah lagi" })))?.extra).toMatchObject({ reason: "ENTRY_NOT_ELIGIBLE" });
    expect((await getPrepaidSchedule(fx.finance, e.id)).canEdit).toBe(false);
  });

  it("entri < S (Nov 2026): sisa per 31 Des menjadi saldo awal Dr 1-1500 / Cr 3-2100; amortisasi berlanjut", async () => {
    await setup("2026-01-01");
    setDay("2026-11-20");
    const e = await record(fx.finance, { entryDate: "2026-11-15", amount: 1_200_000, prepaid: { coverageStart: "2026-11-15", coverageEnd: "2027-04-30" } });
    setDay("2027-02-10");
    const gl = await loadAccrualGl("2027-04-30");
    expect(gl.result.opening.prepaid).toMatchObject({ total: 862_277, adjustment: 862_277, rows: [expect.objectContaining({ entryId: e.id, remaining: 862_277 })] });
    expect([bal(gl, "1-1500", "2027-01-01"), bal(gl, "1-1500", "2027-01-31"), bal(gl, "1-1500", "2027-04-30")]).toEqual([862_277, 862_277 - 222_754, 0]);
    invariantsOk(gl, ["2027-01-01", "2027-01-31", "2027-04-30"]);
    bridgeOk(gl, "2027-01-01", "2027-04-30");
    // akhir manfaat sebelum S ditolak (jadwal pertama)
    const e2 = await createEntry(fx.finance, { entryDate: "2026-10-05", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1300"), direction: "OUT", amount: 900_000, description: "Internet" });
    expect((await err(set(fx.finance, e2.id, { coverageStart: "2026-10-01", coverageEnd: "2026-12-31", expectedSeq: 0 })))?.fieldErrors).toHaveProperty("coverageEnd");
  });
});

describe("validasi, anti-ganda, eksklusif dengan tagihan", () => {
  it("aturan isian: akhir manfaat > akhir bulan bayar, ≤ 1.096 hari, nominal ≤ entri, akun beban, buku akrual aktif", async () => {
    const fe = async (o: Record<string, unknown>) => (await err(record(fx.finance, o)))?.fieldErrors ?? {};
    expect(await fe({ prepaid: { coverageStart: "2027-01-01", coverageEnd: "2027-01-31" } })).toHaveProperty("coverageEnd");
    expect(await fe({ prepaid: { coverageStart: "2027-01-01", coverageEnd: "2030-01-01" } })).toHaveProperty("coverageEnd");
    expect(await fe({ prepaid: { coverageStart: "2027-03-01", coverageEnd: "2027-02-01" } })).toHaveProperty("coverageEnd");
    expect(await fe({ prepaid: { coverageStart: "2027-01-10", coverageEnd: "2027-12-31", amount: 12_000_001 } })).toHaveProperty("prepaidAmount");
    expect(await fe({ prepaid: { coverageStart: "2027-02-30", coverageEnd: "2027-12-31" } })).toHaveProperty("coverageStart");
    expect(Object.keys(await fe({ prepaid: { coverageStart: "2027-01-10", coverageEnd: "2027-12-31", amount: 0 } }))).toEqual(["prepaidAmount"]); // bukan kolom nominal entri
    expect(await fe({ prepaid: { coverageStart: "2027-01-10", coverageEnd: "2027-12-31", extra: 1 } })).not.toEqual({});
    // tepat 1.096 hari boleh
    expect((await record(fx.finance, { prepaid: { coverageStart: "2027-01-01", coverageEnd: "2029-12-31" } })).prepaid?.coverageEnd).toBe("2029-12-31");
    // akun bukan beban (FM: entri keluar ke aset)
    expect((await err(record(fx.finance, { counterAccountId: c("1-2100") })))?.fieldErrors).toHaveProperty("counterAccountId");
    await setAccrualStart(null);
    expect((await err(record(fx.finance)))?.code).toBe("CONFLICT");
    expect(await prisma.prepaidSchedule.count()).toBe(1); // semua gagal tergulung bersama entrinya
    expect(await prisma.cashEntry.count()).toBe(1);
  });

  it("ID permintaan: isi sama → entri yang sama tanpa jadwal ganda; periode berbeda dengan ID sama → REQUEST_KEY_MISMATCH; tanpa jadwal = perilaku lama", async () => {
    const b = await body(fx.staff, { amount: 900_000 });
    const a = await createEntryWithPrepaid(fx.staff, b);
    const again = await createEntryWithPrepaid(fx.staff, b);
    expect([again.id, again.replayed]).toEqual([a.id, true]);
    expect(await prisma.prepaidSchedule.count()).toBe(1);
    expect((await err(createEntryWithPrepaid(fx.staff, { ...b, prepaid: { coverageStart: "2027-01-10", coverageEnd: "2027-11-30" } })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect((await err(createEntryWithPrepaid(fx.staff, { ...b, prepaid: null })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect((await getEntryByRequestKey(fx.staff, b.requestKey))?.state).toBe("SAVED");
    const plain = await createEntryWithPrepaid(fx.staff, { ...(await body(fx.staff, { amount: 700_000, description: "Tanpa jadwal" })), prepaid: null });
    expect([plain.prepaid, plain.status]).toEqual([null, "PENDING"]);
    // kirim ulang isi/ubah jadwal yang sudah tercatat (respons hilang) → tidak dobel; seq usang dari pengguna lain → 409
    await set(fx.staff, plain.id, { expectedSeq: 0 });
    await set(fx.staff, plain.id, { expectedSeq: 0 });
    expect(await prisma.prepaidSchedule.count({ where: { cashEntryId: plain.id } })).toBe(1);
    expect((await err(set(fx.finance, plain.id, { expectedSeq: 0 })))?.extra).toMatchObject({ reason: "PREPAID_CHANGED" });
  });

  it("tarik pengajuan: jadwal ikut terhapus; staf tidak boleh mengisi entri orang lain; entri ditolak tidak dapat dijadwalkan", async () => {
    const e = await record(fx.staff, { amount: 800_000 });
    await cancelPendingEntry(fx.staff, e.id);
    expect(await prisma.prepaidSchedule.count()).toBe(0);
    const other = await createEntry(fx.staff2 ?? fx.finance, { entryDate: "2027-01-10", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1300"), direction: "OUT", amount: 800_000, description: "Internet tahunan" });
    expect((await err(set(fx.staff, other.id, { expectedSeq: 0 })))?.code).toBe("FORBIDDEN");
    expect((await err(getPrepaidSchedule(fx.staff, randomUUID())))?.code).toBe("NOT_FOUND");
  });

  it("eksklusif dengan tagihan pemasok: entri berjadwal tidak dapat ditautkan (dan tidak tampil), entri tertaut tidak dapat dijadwalkan", async () => {
    const v = await createVendor(fx.finance, { name: "PT Gedung" });
    const bill = await createVendorBill(fx.finance, {
      requestKey: randomUUID(), vendorId: v.id, billNumber: "SW-1", billDate: "2027-01-05", description: "Sewa", lines: [{ accountId: c("6-1200"), amount: 800_000 }],
    }, { requireKey: true });
    const scheduled = await record(fx.finance, { amount: 800_000 });
    expect((await listLinkableEntries(fx.finance, bill.id)).map((x) => x.id)).not.toContain(scheduled.id);
    expect((await err(linkVendorBillPayment(fx.finance, bill.id, { cashEntryId: scheduled.id, amount: 800_000 })))?.extra).toMatchObject({ reason: "ENTRY_HAS_PREPAID" });
    const plain = await createEntry(fx.finance, { entryDate: "2027-01-12", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 800_000, description: "Sewa via tagihan" });
    await linkVendorBillPayment(fx.finance, bill.id, { cashEntryId: plain.id, amount: 800_000 });
    expect((await err(set(fx.finance, plain.id, { expectedSeq: 0 })))?.extra).toMatchObject({ reason: "ENTRY_LINKED_TO_BILL" });
    expect((await getPrepaidSchedule(fx.finance, plain.id)).blockedReason).toMatch(/tagihan pemasok/);
  });

  it("balapan: dua pengisian jadwal serentak dengan seq yang sama → tepat satu tercatat; tautan tagihan serentak dengan jadwal → tepat satu menang", async () => {
    const e = await createEntry(fx.finance, { entryDate: "2027-01-10", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 800_000, description: "Sewa gudang" });
    const rs = await Promise.allSettled([set(fx.finance, e.id, { expectedSeq: 0 }), set(fx.admin, e.id, { expectedSeq: 0, coverageEnd: "2027-11-30" })]);
    expect(rs.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.prepaidSchedule.count({ where: { cashEntryId: e.id } })).toBe(1);

    const v = await createVendor(fx.finance, { name: "PT Balap" });
    const bill = await createVendorBill(fx.finance, { requestKey: randomUUID(), vendorId: v.id, billNumber: "B-1", billDate: "2027-01-05", description: "Sewa", lines: [{ accountId: c("6-1200"), amount: 800_000 }] }, { requireKey: true });
    const f = await createEntry(fx.finance, { entryDate: "2027-01-11", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 800_000, description: "Sewa gudang 2" });
    const both = await Promise.allSettled([set(fx.finance, f.id, { expectedSeq: 0 }), linkVendorBillPayment(fx.admin, bill.id, { cashEntryId: f.id, amount: 800_000 })]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [p, l] = await Promise.all([prisma.prepaidSchedule.count({ where: { cashEntryId: f.id } }), prisma.vendorBillPayment.count({ where: { cashEntryId: f.id } })]);
    expect(p + l).toBe(1);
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

  it("entri dari mutasi bank dapat diberi jadwal (aksi baris); Koreksi kategori atas entri berjadwal ditolak", async () => {
    const dmy = `${TODAY.slice(8, 10)}/${TODAY.slice(5, 7)}/${TODAY.slice(0, 4)}`; // tahun HARI INI (YEAR bisa tahun lalu di awal tahun)
    const csv = `Tanggal;Keterangan;Referensi;Debet;Kredit\n${dmy};ASURANSI;;900.000;\n`;
    const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: `${YEAR}-01-01`, periodEnd: TODAY, openingBalance: 10_000_000, closingBalance: 9_100_000, label: "uji", csv: { text: csv } });
    const [l1] = (await getStatementWorkspace(fx.finance, st.id)).lines.map((x) => x.id);
    await createEntryForLine(fx.finance, l1!, { counterAccountId: c("6-1900") });
    const entry = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: l1 } });
    const end = `${Number(TODAY.slice(0, 4)) + 1}-${TODAY.slice(5, 7)}-01`; // setahun dari HARI INI (YEAR bisa tahun lalu di awal tahun)
    await setPrepaidSchedule(fx.finance, entry.id, { coverageStart: TODAY, coverageEnd: end, expectedSeq: 0 });
    const e = await err(correctEntryForLine(fx.finance, l1!, { expectedEntryId: entry.id, counterAccountId: c("6-1600"), reason: "Salah kategori" }));
    expect(e?.extra).toMatchObject({ reason: "ENTRY_HAS_PREPAID" });
    expect(await prisma.cashEntry.count()).toBe(1);
  });
});

describe("SQL langsung: pagar trigger", () => {
  const ins = (entryId: string, o: Record<string, string | number> = {}) => `INSERT INTO prepaid_schedules (id, "cashEntryId", seq, "coverageStart", "coverageEnd", amount, "effectiveFrom", reason, "createdById")
    VALUES (gen_random_uuid(), '${entryId}', ${o.seq ?? 1}, '${o.start ?? "2027-01-10"}', '${o.end ?? "2027-12-31"}', ${o.amount ?? 800000}, '${o.eff ?? "2027-01-10"}', ${o.reason ? `'${o.reason}'` : "NULL"}, '${fx.finance.userId}')`;
  const mk = (o: Record<string, unknown> = {}) => createEntry(fx.finance, { entryDate: "2027-01-10", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 800_000, description: "Sewa", ...o });

  it("penambahan jadwal", async () => {
    const e = await mk();
    expect(await sqlErr(ins(e.id, { seq: 2 }))).toMatch(/urutan harus 1/);
    expect(await sqlErr(ins(e.id, { eff: "2027-01-11" }))).toMatch(/berlaku sejak tanggal entri/);
    expect(await sqlErr(ins(e.id, { end: "2027-01-31" }))).toMatch(/setelah akhir bulan pembayaran/);
    expect(await sqlErr(ins(e.id, { amount: 800001 }))).toMatch(/melebihi nominal entri/);
    expect(await sqlErr(ins(e.id, { amount: 0 }))).toMatch(/prepaid_schedules_amount/);
    expect(await sqlErr(ins(e.id, { start: "2027-01-10", end: "2030-01-10" }))).toMatch(/prepaid_schedules_max_days/);
    expect(await sqlErr(ins(e.id, { start: "2027-12-31", end: "2027-02-01" }))).toMatch(/prepaid_schedules_period/);
    expect(await sqlErr(ins((await mk({ counterAccountId: c("1-2100") })).id))).toMatch(/harus akun beban/);
    expect(await sqlErr(ins((await createEntry(fx.finance, { entryDate: "2027-01-10", cashAccountId: fx.bankAcctId, counterAccountId: c("4-2200"), direction: "IN", amount: 800_000, description: "Masuk" })).id))).toMatch(/harus pengeluaran/);
    expect(await sqlErr(ins(e.id))).toBe("");
    expect(await sqlErr(ins(e.id, { seq: 2, eff: "2027-01-09", reason: "Ubah jadwal" }))).toMatch(/sebelum tanggal entri/);
    expect(await sqlErr(ins(e.id, { seq: 2 }))).toMatch(/prepaid_schedules_reason/);
    expect(await sqlErr(ins(e.id, { seq: 2, end: "2027-01-20", reason: "Hentikan jadwal" }))).toBe(""); // hentikan: akhir lebih awal boleh
    expect(await sqlErr(`UPDATE prepaid_schedules SET amount = 1 WHERE "cashEntryId" = '${e.id}'`)).toMatch(/append-only/);
    expect(await sqlErr(`DELETE FROM prepaid_schedules WHERE "cashEntryId" = '${e.id}'`)).toMatch(/append-only/);
    // pembalikan / tolak / S kosong
    await reverseEntry(fx.finance, e.id, { reason: "Salah catat" });
    expect(await sqlErr(ins(e.id, { seq: 3, reason: "Setelah dibalik" }))).toMatch(/belum dibalik/);
    const s = await createEntry(fx.staff, { entryDate: "2027-01-10", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 800_000, description: "Sewa staf" });
    await prisma.$executeRawUnsafe(`UPDATE cash_entries SET status = 'REJECTED', "rejectedById" = '${fx.finance.userId}', "rejectedAt" = now(), "rejectionReason" = 'Tidak sesuai' WHERE id = '${s.id}'`);
    expect(await sqlErr(ins(s.id))).toMatch(/menunggu\/disetujui/);
    await setAccrualStart(null);
    expect(await sqlErr(ins((await mk()).id))).toMatch(/buku akrual belum diaktifkan/);
  });

  it("pagar baru pada tabel lama: tautan tagihan ke entri berjadwal; perubahan jenis/kode akun lawan entri berjadwal", async () => {
    const v = await createVendor(fx.finance, { name: "PT Pagar" });
    const bill = await createVendorBill(fx.finance, { requestKey: randomUUID(), vendorId: v.id, billNumber: "P-1", billDate: "2027-01-05", description: "Sewa", lines: [{ accountId: c("6-1200"), amount: 800_000 }] }, { requireKey: true });
    const e = await mk();
    expect(await sqlErr(ins(e.id))).toBe("");
    expect(await sqlErr(`INSERT INTO vendor_bill_payments (id, "billId", "cashEntryId", amount, "createdById") VALUES (gen_random_uuid(), '${bill.id}', '${e.id}', 800000, '${fx.finance.userId}')`)).toMatch(/sudah memiliki jadwal prabayar/);
    const linked = await mk({ entryDate: "2027-01-11" });
    expect(await sqlErr(`INSERT INTO vendor_bill_payments (id, "billId", "cashEntryId", amount, "createdById") VALUES (gen_random_uuid(), '${bill.id}', '${linked.id}', 800000, '${fx.finance.userId}')`)).toBe("");
    expect(await sqlErr(ins(linked.id, { eff: "2027-01-11" }))).toMatch(/sudah tertaut tagihan pemasok/);
    expect(await sqlErr(`UPDATE coa_accounts SET type = 'ASET' WHERE id = '${c("6-1300")}'`)).toBe(""); // akun tanpa entri berjadwal bebas
    expect(await sqlErr(`UPDATE coa_accounts SET type = 'ASET' WHERE id = '${c("6-1200")}'`)).toMatch(/sudah dipakai/); // pagar umum (akun terpakai jurnal) lebih dulu; coa_zz_prepaid_freeze = lapis cadangan
    expect(await sqlErr(`UPDATE coa_accounts SET name = 'Sewa Kantor & Gudang' WHERE id = '${c("6-1200")}'`)).toBe("");
  });
});
