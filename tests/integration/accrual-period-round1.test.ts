import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { AppError } from "@/server/errors";
import { errorResponse as toResponse } from "@/server/http";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { approveVendorBill, createVendor, createVendorBill, linkVendorBillPayment } from "@/server/services/vendor-bills";
import { createEntryWithPrepaid, setPrepaidSchedule } from "@/server/services/prepaid";
import { createEntry } from "@/server/services/cash-entries";
import { rescheduleInvoice } from "@/server/services/revenue-plans";
import { closePeriod, getPeriodChecklist, listPeriods, reopenPeriod } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening, reopenAccrualOpening } from "@/server/services/accrual-opening";
import { freezeAccrualPeriod, getAccrualFreezeChecklist, verifyAccrualSnapshots, type AccrualPeriodSnapshot } from "@/server/services/accrual-periods";
import { getAccrualLockedThrough } from "@/server/services/accrual-period-lock";
import { loadGl } from "@/server/services/finance-ledger";
import { deriveLines, trialBalance } from "@/lib/accounting/ledger";

/**
 * TUTUP BUKU AKRUAL (WP-10) — putaran 1: hitung tangan, satu tombol tutup buku (kas + akrual), aksi "Bekukan buku akrual" untuk bulan yang kasnya
 * ditutup lebih dulu, buka kembali → foto akrual tidak berlaku, pagar layanan pada periode beku, peran.
 * Trigger penutupan memakai jam database (8 Des 2026), jadi S sintetis = 1 Okt 2026 (S−1 = September) agar Oktober & November dapat ditutup.
 * Hitung tangan:
 *   invoice 5 Okt 3.000.000 (tanpa PPN), program 16 Okt–14 Nov (30 hari = 100.000/hari)   → Okt diakui 16 hari 1.600.000; 2-1300 per 31 Okt 1.400.000
 *   sewa dibayar 1 Okt 9.000.000, manfaat 1 Okt–29 Des (90 hari = 100.000/hari)            → 1-1500 per 31 Okt 9.000.000 − 31 × 100.000 = 5.900.000
 *   Laba Oktober (akrual) = pendapatan 1.600.000 − beban sewa 3.100.000 = −1.500.000.
 */
const S = "2026-10-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;

const ids = {} as Record<string, string> & { inv: string; item: string; rent: string; pay: string; vendor: string; bill: string; cn: string };
async function scenario() {
  const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2026-10-05", paymentTermDays: 30,
    lines: [{ productId: fx.productId, description: "Diklat Oktober", quantity: 1, unit: "Pax", unitPrice: 3_000_000, discount: 0, taxConfigId: null, programStart: "2026-10-16", programEnd: "2026-11-14" }],
  }))).id);
  ids.inv = inv.id;
  ids.item = (await prisma.invoiceItem.findFirstOrThrow({ where: { invoiceId: inv.id } })).id;
  ids.rent = (await createEntryWithPrepaid(fx.finance, {
    requestKey: randomUUID(), entryDate: "2026-10-01", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 9_000_000, description: "Sewa ruang kelas 3 bulan",
    payee: "PT Gedung", reference: "SW-10", proofFileId: await proof(fx.finance), prepaid: { coverageStart: "2026-10-01", coverageEnd: "2026-12-29" },
  })).id;
}
const ackAll = (checks: { id: string; ok: boolean; severity: string }[]) => checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id);
async function close(month: number, note = `Tutup bulan ${month} (uji akrual)`) {
  const list = await getPeriodChecklist(fx.finance, { year: 2026, month });
  const hard = list.checks.filter((x) => x.severity === "HARD" && !x.ok);
  expect(hard, JSON.stringify(hard)).toEqual([]);
  return closePeriod(fx.finance, { year: 2026, month, acknowledge: ackAll(list.checks), note });
}
async function lockOpening() {
  const w = await getAccrualOpeningWizard(fx.finance);
  await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual Oktober sesuai G0", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });
}
const snapshotOf = async (month: number) => prisma.accountingPeriodAccrualSnapshot.findFirst({ where: { year: 2026, month, supersededAt: null } });
const net = (snap: AccrualPeriodSnapshot, code: string) => snap.trialBalance.find((r) => r.code === code)?.net ?? 0;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-12-08");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("satu tombol: tutup buku kas + buku akrual setelah saldo awal dikunci", () => {
  it("hitung tangan Oktober; foto kas tidak berubah oleh WP-10; kunci akrual = 31 Okt", async () => {
    await scenario();
    await close(9);
    await lockOpening();
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    const ids10 = list.checks.map((x) => x.id);
    expect(ids10).toEqual(expect.arrayContaining(["accrual-invariants", "accrual-snapshots", "accrual-pending", "accrual-uninvoiced"]));
    expect(list.checks.find((x) => x.id === "accrual-invariants")).toMatchObject({ ok: true, severity: "HARD" });
    // pembanding: foto kas yang akan dibuat = neraca saldo buku kas (WP-10 tidak mengubah buku kas)
    const { input, coa } = await loadGl("2026-10-31");
    const cashTb = trialBalance(deriveLines(input), coa, "2026-10-31");
    await close(10, "Oktober direview FM");
    const period = await prisma.accountingPeriod.findFirstOrThrow({ where: { year: 2026, month: 10 } });
    expect(period.status).toBe("CLOSED");
    expect((period.snapshot as { totalDebit: number }).totalDebit).toBe(cashTb.totalDebit);
    const snapRow = (await snapshotOf(10))!;
    expect(snapRow).toMatchObject({ source: "CLOSE", note: "Oktober direview FM" });
    const snap = snapRow.snapshot as unknown as AccrualPeriodSnapshot;
    expect(snap.asOf).toBe("2026-10-31");
    expect(Math.abs(net(snap, "1-1500"))).toBe(5_900_000);
    expect(Math.abs(net(snap, "2-1300"))).toBe(1_400_000);
    expect(net(snap, "1-1500") > 0).toBe(true);
    expect(snap.month).toEqual({ revenue: 1_600_000, profitBeforeTax: -1_500_000 });
    expect(snap.totalDebit).toBe(snap.totalCredit);
    // peringatan akrual tersimpan di foto akrual, bukan di periode kas
    expect((snapRow.acknowledged as { id: string }[]).every((a) => a.id.startsWith("accrual-"))).toBe(true);
    expect((period.acknowledged as { id: string }[]).some((a) => a.id.startsWith("accrual-"))).toBe(false);
    expect(await getAccrualLockedThrough()).toBe("2026-10-31");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "period.close" }, orderBy: { createdAt: "desc" } });
    expect(audit.summary).toMatch(/buku kas & buku akrual/);
    const lp = await listPeriods(fx.finance);
    expect(lp).toMatchObject({ accrualStartDate: S, accrualLockedThrough: "2026-10-31", accrualOpeningLocked: true });
    const oct = lp.periods.find((p) => p.key === "2026-10")!;
    expect(oct.accrual).toMatchObject({ frozen: true, source: "CLOSE", verified: true, canFreeze: false, snapshot: { profitBeforeTax: -1_500_000 } });
    expect(lp.periods.find((p) => p.key === "2026-09")!.accrual).toBeNull();
    expect(await verifyAccrualSnapshots()).toEqual([{ key: "2026-10", year: 2026, month: 10, ok: true, stored: true, recomputed: true }]);
  });

  it("pagar layanan pada periode beku: tagihan, persetujuan, tautan, jadwal prabayar, ubah jadwal program, buka kunci saldo awal", async () => {
    await scenario();
    const v = await createVendor(fx.finance, { name: "CV Mitra Diklat" });
    // tagihan Staf (menunggu) bertanggal Oktober, dicatat sebelum Oktober ditutup
    const pending = await createVendorBill(fx.staff, { vendorId: v.id, billNumber: "MD-10", billDate: "2026-10-20", description: "Honor instruktur", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 1_000_000 }], proofFileId: await proof(fx.staff) });
    const payEntry = await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-10-22", cashAccountId: fx.bankAcctId, counterAccountId: c("5-1100"), direction: "OUT", amount: 1_000_000, description: "Bayar honor instruktur", proofFileId: await proof(fx.finance) });
    await close(9);
    await lockOpening();
    // tagihan menunggu bertanggal ≤ akhir bulan = syarat wajib akrual (accrual-pending)
    const blocked = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    expect(blocked.checks.find((x) => x.id === "accrual-pending")).toMatchObject({ ok: false, severity: "HARD" });
    expect(blocked.closable).toBe(false);
    await approveVendorBill(fx.finance, pending.id);
    await close(10);

    const e1 = await err(createVendorBill(fx.finance, { vendorId: v.id, billNumber: "MD-10B", billDate: "2026-10-25", description: "Honor susulan", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 500_000 }], proofFileId: await proof(fx.finance) }));
    expect(e1?.code).toBe("VALIDATION");
    expect(e1?.message).toMatch(/^Buku akrual sudah ditutup sampai 31 Oktober 2026: tagihan pemasok bertanggal 25 Oktober 2026/);
    expect(e1?.fieldErrors?.billDate).toBeTruthy();
    // tagihan November tetap boleh
    await createVendorBill(fx.finance, { vendorId: v.id, billNumber: "MD-11", billDate: "2026-11-02", description: "Honor November", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 500_000 }], proofFileId: await proof(fx.finance) });

    // tautan pembayaran tagihan ke entri kas Oktober yang sudah ada → ditolak (angka Oktober berubah)
    const e2 = await err(linkVendorBillPayment(fx.finance, pending.id, { cashEntryId: payEntry.id, amount: 1_000_000 }));
    expect(e2?.code).toBe("VALIDATION");
    expect(e2?.message).toMatch(/^Buku akrual sudah ditutup sampai 31 Oktober 2026: tautan pembayaran tagihan untuk entri kas bertanggal 22 Oktober 2026/);

    // jadwal prabayar: perubahan berlaku mulai 1 Nov; nominal < bagian yang sudah dibebankan (3.100.000) ditolak
    const e3 = await err(setPrepaidSchedule(fx.finance, ids.rent, { coverageStart: "2026-10-01", coverageEnd: "2026-12-29", amount: 3_000_000, expectedSeq: 1, reason: "Sewa dikembalikan sebagian" }));
    expect(e3?.code).toBe("VALIDATION");
    expect(e3?.fieldErrors?.prepaidAmount).toMatch(/sudah dibebankan sebelum 1 November 2026/);
    await setPrepaidSchedule(fx.finance, ids.rent, { coverageStart: "2026-10-01", coverageEnd: "2026-11-30", expectedSeq: 1, reason: "Sewa dihentikan akhir November" });
    const seq2 = await prisma.prepaidSchedule.findFirstOrThrow({ where: { cashEntryId: ids.rent, seq: 2 } });
    expect(seq2.effectiveFrom.toISOString().slice(0, 10)).toBe("2026-11-01");
    // jadwal pertama untuk entri Oktober lain → ditolak
    const plain = await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-10-03", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 1_200_000, description: "Sewa proyektor", proofFileId: await proof(fx.finance) }).catch((x: unknown) => x);
    expect((plain as AppError).message).toMatch(/^Buku sudah ditutup sampai/); // kunci buku kas Oktober menolak entri baru bertanggal Oktober (sebelum pagar akrual)
    // jadwal PERTAMA pada entri Oktober yang sudah ada (tanpa jadwal) → ditolak pagar akrual
    const e5 = await err(setPrepaidSchedule(fx.finance, payEntry.id, { coverageStart: "2026-10-22", coverageEnd: "2027-01-31", expectedSeq: 0 }));
    expect(e5?.message).toMatch(/^Buku akrual sudah ditutup sampai 31 Oktober 2026: jadwal prabayar untuk entri bertanggal 22 Oktober 2026/);

    // ubah jadwal program: berlaku mulai 1 Nov (hari setelah kunci akrual), angka Oktober tetap
    const r = (await rescheduleInvoice(fx.finance, ids.inv, { reason: "Program diperpanjang klien", lines: [{ itemId: ids.item, programStart: "2026-10-16", programEnd: "2026-12-14" }] }))!;
    expect(r.rescheduleFrom).toBe("2026-11-01");
    const plan2 = await prisma.revenueRecognitionPlan.findFirstOrThrow({ where: { invoiceItemId: ids.item, seq: 2 } });
    expect(plan2.effectiveFrom.toISOString().slice(0, 10)).toBe("2026-11-01");
    expect(await verifyAccrualSnapshots()).toEqual([expect.objectContaining({ key: "2026-10", ok: true })]);

    // saldo awal akrual tidak dapat dibuka kembali selama ada bulan beku → 409
    const e4 = await err(reopenAccrualOpening(fx.finance, { reason: "Koreksi saldo awal" }));
    expect(e4?.code).toBe("CONFLICT");
    expect(e4?.message).toMatch(/^Saldo awal akrual tidak dapat dibuka kembali: buku akrual sudah ditutup sampai 31 Oktober 2026/);
    // pembatalan invoice Oktober lewat aplikasi = bertanggal hari ini (8 Des, setelah kunci akrual) → tetap boleh; angka Oktober tidak berubah
    await cancelInvoice(fx.finance, ids.inv, { reason: "Klien membatalkan sisa program" });
    expect(await verifyAccrualSnapshots()).toEqual([expect.objectContaining({ key: "2026-10", ok: true })]);
  });

  it("buka kembali Oktober → foto akrual tidak berlaku, kunci akrual hilang; tutup ulang membuat foto baru", async () => {
    await scenario();
    await close(9);
    await lockOpening();
    await close(10);
    const first = (await snapshotOf(10))!;
    await reopenPeriod(fx.finance, { year: 2026, month: 10, reason: "Koreksi akrual terlewat" });
    const old = await prisma.accountingPeriodAccrualSnapshot.findUniqueOrThrow({ where: { id: first.id } });
    expect(old.supersededAt).not.toBeNull();
    expect(old.supersededById).toBe(fx.finance.userId);
    expect(await getAccrualLockedThrough()).toBeNull();
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "period.reopen" }, orderBy: { createdAt: "desc" } });
    expect(JSON.stringify(audit.before)).toContain(first.snapshotHash);
    // Oktober terbuka lagi: tagihan Oktober diterima
    const v = await createVendor(fx.finance, { name: "CV Koreksi" });
    await createVendorBill(fx.finance, { vendorId: v.id, billNumber: "K-10", billDate: "2026-10-28", description: "Konsumsi terlewat", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 400_000 }], proofFileId: await proof(fx.finance) });
    await close(10, "Oktober ditutup ulang setelah koreksi");
    const second = (await snapshotOf(10))!;
    expect(second.id).not.toBe(first.id);
    expect(second.snapshotHash).not.toBe(first.snapshotHash);
    expect(await prisma.accountingPeriodAccrualSnapshot.count({ where: { year: 2026, month: 10 } })).toBe(2);
  });
});

describe("kas boleh tutup dulu: bekukan buku akrual menyusul", () => {
  it("Oktober ditutup sebelum saldo awal dikunci → bekukan menyusul (berurutan, alasan & pengakuan wajib), lalu November satu tombol", async () => {
    await scenario();
    await close(9);
    // saldo awal belum dikunci: daftar periksa akrual hanya peringatan "accrual-opening"; tutup kas Oktober tanpa foto akrual
    const pre = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    expect(pre.checks.filter((x) => x.id.startsWith("accrual-")).map((x) => [x.id, x.severity])).toEqual([["accrual-opening", "SOFT"]]);
    await close(10);
    expect(await snapshotOf(10)).toBeNull();
    let oct = (await listPeriods(fx.finance)).periods.find((p) => p.key === "2026-10")!;
    expect(oct.accrual).toMatchObject({ frozen: false, canFreeze: false });

    // alasan jelas untuk panggilan API langsung yang tidak memenuhi syarat (bukan 409 tanpa keterangan)
    expect((await err(freezeAccrualPeriod(fx.finance, { year: 2026, month: 10, acknowledge: [], reason: "Bekukan terlalu awal" })))?.message).toMatch(/^Saldo awal akrual belum dikunci: buku akrual belum dapat dibekukan/);
    expect((await getAccrualFreezeChecklist(fx.finance, { year: 2026, month: 9 })).blockedReason).toMatch(/^Buku akrual belum aktif untuk September 2026/);
    await lockOpening();
    oct = (await listPeriods(fx.finance)).periods.find((p) => p.key === "2026-10")!;
    expect(oct.accrual).toMatchObject({ frozen: false, canFreeze: true });
    // November tidak dapat ditutup sebelum Oktober dibekukan (syarat wajib akrual)
    const nov = await getPeriodChecklist(fx.finance, { year: 2026, month: 11 });
    expect(nov.checks.find((x) => x.id === "accrual-previous")).toMatchObject({ ok: false, severity: "HARD" });
    expect(nov.closable).toBe(false);
    expect((await err(closePeriod(fx.finance, { year: 2026, month: 11, acknowledge: ackAll(nov.checks), note: "Coba tutup November" })))?.code).toBeTruthy();

    const fl = await getAccrualFreezeChecklist(fx.finance, { year: 2026, month: 10 });
    expect(fl).toMatchObject({ freezable: true, blockedReason: null });
    expect((await err(freezeAccrualPeriod(fx.staff, { year: 2026, month: 10, acknowledge: ackAll(fl.checks), reason: "Bekukan Oktober" })))?.code).toBe("FORBIDDEN");
    if (ackAll(fl.checks).length) {
      expect((await err(freezeAccrualPeriod(fx.finance, { year: 2026, month: 10, acknowledge: [], reason: "Bekukan Oktober" })))?.code).toBeTruthy();
    }
    expect((await err(freezeAccrualPeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(fl.checks), reason: "ok" })))?.code).toBe("VALIDATION");
    expect((await err(freezeAccrualPeriod(fx.finance, { year: 2026, month: 11, acknowledge: [], reason: "Bekukan November" })))?.code).toBeTruthy(); // kas November belum ditutup
    await freezeAccrualPeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(fl.checks), reason: "Oktober ditutup sebelum saldo awal dikunci" });
    const snap = (await snapshotOf(10))!;
    expect(snap).toMatchObject({ source: "FREEZE", note: "Oktober ditutup sebelum saldo awal dikunci" });
    expect((snap.snapshot as unknown as AccrualPeriodSnapshot).month).toEqual({ revenue: 1_600_000, profitBeforeTax: -1_500_000 });
    expect(await prisma.auditLog.count({ where: { action: "period.accrual_freeze" } })).toBe(1);
    // bekukan dua kali → ditolak
    expect((await err(freezeAccrualPeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(fl.checks), reason: "Bekukan lagi" })))?.code).toBeTruthy();
    // buka kembali kas Oktober tetap mungkin (November belum ditutup) dan menonaktifkan foto FREEZE
    await close(11);
    expect((await snapshotOf(11))!.source).toBe("CLOSE");
    expect(await getAccrualLockedThrough()).toBe("2026-11-30");
    expect((await verifyAccrualSnapshots())!.map((r) => r.ok)).toEqual([true, true]);
  });

  it("Staf hanya membaca: tidak dapat menutup, membekukan, atau melihat daftar periksa membuka celah", async () => {
    await close(9);
    await lockOpening();
    expect((await err(closePeriod(fx.staff, { year: 2026, month: 10, acknowledge: [], note: "Staf coba tutup" })))?.code).toBe("FORBIDDEN");
    expect((await err(freezeAccrualPeriod(fx.staff, { year: 2026, month: 10, acknowledge: [], reason: "Staf coba bekukan" })))?.code).toBe("FORBIDDEN");
  });
});

describe("pemetaan galat trigger → HTTP", () => {
  it("pesan pembekuan akrual → 422; pesan foto akrual → 409", async () => {
    const r1 = toResponse(new Error("Buku akrual sudah ditutup sampai 2026-10-31: tagihan pemasok bertanggal 2026-10-20 ditolak (angka periode akrual itu sudah dibekukan)"));
    expect(r1.status).toBe(422);
    const r2 = toResponse(new Error("Buku akrual bulan sebelumnya belum dibekukan: bekukan berurutan"));
    expect(r2.status).toBe(409);
    const r3 = toResponse(new Error("Saldo awal akrual sudah dikunci: menutup 2026-11 wajib disertai foto buku akrual"));
    expect(r3.status).toBe(409);
  });
});

describe("foto berubah diam-diam → halaman & db:reconcile melapor", () => {
  it("isi foto diubah / buku akrual diubah tanpa trigger", async () => {
    await scenario();
    await close(9);
    await lockOpening();
    await close(10);
    const run = () => {
      try { return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
      catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
    };
    const clean = run();
    expect(clean.code, clean.text).toBe(0);
    expect(clean.text).toMatch(/Buku akrual dibekukan: 1 bulan \(1 foto cocok\)/);
    // jadwal program Oktober diubah langsung di database (melewati pagar) → hitung ulang ≠ hash
    await prisma.$executeRawUnsafe(`ALTER TABLE revenue_recognition_plans DISABLE TRIGGER USER`);
    try { await prisma.revenueRecognitionPlan.updateMany({ where: { invoiceItemId: ids.item }, data: { programEnd: new Date("2026-10-20T00:00:00.000Z") } }); }
    finally { await prisma.$executeRawUnsafe(`ALTER TABLE revenue_recognition_plans ENABLE TRIGGER USER`); }
    expect((await verifyAccrualSnapshots())![0]).toMatchObject({ ok: false, stored: true, recomputed: false });
    expect((await listPeriods(fx.finance)).periods.find((p) => p.key === "2026-10")!.accrual!.verified).toBe(false);
    const dirty = run();
    expect(dirty.code).toBe(1);
    expect(dirty.text).toMatch(/buku akrual: foto ≠ hitung ulang mesin akrual/);
    // isi foto diubah (hash tetap) → "isi foto tidak cocok dengan hash-nya"
    await prisma.$executeRawUnsafe(`ALTER TABLE accounting_period_accrual_snapshots DISABLE TRIGGER USER`);
    try { await prisma.$executeRawUnsafe(`UPDATE accounting_period_accrual_snapshots SET "snapshot" = jsonb_set("snapshot", '{trialBalance,0,net}', '1')`); }
    finally { await prisma.$executeRawUnsafe(`ALTER TABLE accounting_period_accrual_snapshots ENABLE TRIGGER USER`); }
    expect((await verifyAccrualSnapshots())![0]).toMatchObject({ stored: false });
    expect(run().text).toMatch(/buku akrual: isi foto tidak cocok dengan hash-nya/);
    // jadwal prabayar rusak lewat SQL tanpa trigger. PENGECUALIAN §2.4 (P0-2, audit B-04): sebelumnya buku akrual tidak dapat dihitung ulang
    // (verifyAccrualSnapshots melempar); kini mesin menyusun buku dengan diagnostik PREPAID_BELOW_AMORTIZED → foto tetap terverifikasi (ditandai berubah),
    // db:reconcile melaporkan diagnostiknya sebagai galat (butir 12).
    await prisma.$executeRawUnsafe(`ALTER TABLE prepaid_schedules DISABLE TRIGGER USER`);
    try { await prisma.prepaidSchedule.create({ data: { cashEntryId: ids.rent, seq: 2, coverageStart: new Date("2026-10-01T00:00:00.000Z"), coverageEnd: new Date("2026-12-29T00:00:00.000Z"), amount: 1n, effectiveFrom: new Date("2026-11-01T00:00:00.000Z"), reason: "Rusak lewat SQL", createdById: fx.finance.userId } }); }
    finally { await prisma.$executeRawUnsafe(`ALTER TABLE prepaid_schedules ENABLE TRIGGER USER`); }
    expect((await verifyAccrualSnapshots())![0]).toMatchObject({ ok: false, stored: false });
    expect((await listPeriods(fx.finance)).periods.find((p) => p.key === "2026-10")!.accrual!.verified).toBe(false);
    const broken = run();
    expect(broken.code, broken.text).toBe(1); // dilaporkan sebagai masalah, bukan mogok
    expect(broken.text).toMatch(/\[buku akrual berjalan: data tidak sah \(PREPAID_BELOW_AMORTIZED\)\]/);
  });
});
