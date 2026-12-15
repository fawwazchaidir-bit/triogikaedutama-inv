import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { errorResponse } from "@/server/http";
import { createEntry } from "@/server/services/cash-entries";
import { createEntryWithPrepaid, setPrepaidSchedule } from "@/server/services/prepaid";
import { approveVendorBill, createVendor, createVendorBill, linkVendorBillPayment } from "@/server/services/vendor-bills";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening } from "@/server/services/accrual-opening";
import { loadAccrualGl, runAccrualStatement } from "@/server/services/accrual-ledger";
import { toCsv } from "@/server/export";
import { planPrepaid, prepaidRemainingAt } from "@/lib/accounting/accrual/prepaid";
import { planTimeline, prevDay } from "@/lib/accounting/accrual/recognition";
import { issueSink } from "@/lib/accounting/accrual/types";
import type { GlEntry } from "@/lib/accounting/ledger";
import { add, rng } from "../helpers/accrual-scenario";

/**
 * P0-2 (audit B-04) di DB NYATA. S sintetis = 1 Okt 2026 (jam database Desember 2026).
 *   1. Fuzz oracle: fungsi SQL `prepaid_amortized_calc` (dipakai trigger) = mesin TypeScript (planPrepaid/LineRecognizer) untuk 300 jadwal acak.
 *   2. Trigger baru: jadwal prabayar seq > 1 di bawah bagian yang sudah dibebankan & tautan bayar tagihan yang melampaui total pada suatu tanggal
 *      → ditolak; galat terpetakan 422 (bukan 500) dengan kunci kolom prepaidAmount / amount.
 *   3. Trigger dimatikan (session_replication_role = replica), baris pelanggar disisipkan → laporan akrual TETAP tampil dengan spanduk
 *      "Data perlu ditinjau", tutup buku gagal pada `accrual-diagnostics`, `db:reconcile` keluar dengan galat.
 */
const S = "2026-10-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
const msgOf = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e; } };
const ackAll = (checks: { id: string; ok: boolean; severity: string }[]) => checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id);
const reconcile = () => {
  try { return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
  catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-12-08");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date(`${S}T00:00:00.000Z`) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("fuzz oracle: prepaid_amortized_calc (SQL) = mesin", () => {
  it("300 jadwal acak × tanggal acak", async () => {
    vi.useRealTimers();
    const r = rng(20_261_215);
    const cover = { clamp: 0, multi: 0, preS: 0, nonzero: 0, nullS: 0 };
    for (let k = 0; k < 300; k++) {
      const start = r.chance(0.1) ? null : r.pick(["2027-01-01", "2026-10-01", add("2026-11-01", r.int(0, 90))]);
      const anchor = start ?? "2027-01-01";
      const entryDate = add(anchor, r.int(-100, 120));
      const amount = r.int(1, 50_000_000);
      const nv = r.int(1, 4);
      const versions: { seq: number; coverageStart: string; coverageEnd: string; amount: number; effectiveFrom: string }[] = [];
      let eff = entryDate;
      for (let i = 1; i <= nv; i++) {
        const cs = add(entryDate, r.int(-40, 60)), ce = add(cs, r.int(0, 400));
        if (i > 1) eff = r.chance(0.8) ? add(eff, r.int(0, 120)) : add(entryDate, r.int(0, 200));
        versions.push({ seq: i, coverageStart: cs, coverageEnd: ce, amount: r.chance(0.3) ? r.int(1, Math.max(1, Math.floor(amount / 20))) : r.int(1, amount), effectiveFrom: i === 1 ? entryDate : eff });
      }
      const at = add(entryDate, r.int(1, 500));
      const entry: GlEntry = { id: "e", date: entryDate, createdAt: "", direction: "OUT", amount, accountId: "", counterAccountId: "", description: "", entryType: "ENTRY" };
      const diags: Parameters<typeof issueSink>[1] = [];
      const plan = planPrepaid({ schedules: [{ cashEntryId: "e", label: "x", versions, reversal: null }], entries: [entry], startDate: start ?? "9999-12-31", isExpense: () => true, ids: { prepaid: () => "p" }, issue: issueSink(true, diags) });
      const tl = planTimeline(versions.map((v) => ({ seq: v.seq, recognition: "PROGRAM" as const, programStart: v.coverageStart, programEnd: v.coverageEnd, effectiveFrom: v.effectiveFrom })), entryDate);
      const active = tl.filter((t) => t.from < at).at(-1)!;
      const baseAmt = versions.find((v) => v.seq === active.plan.seq)!.amount;
      const expected = baseAmt - prepaidRemainingAt(plan.tracks[0]!, prevDay(at));
      const [{ v }] = await prisma.$queryRawUnsafe<[{ v: bigint }]>(
        `SELECT prepaid_amortized_calc($1::date, $2::date, $3::jsonb, $4::date) AS v`, entryDate, start, JSON.stringify(versions), at);
      expect(Number(v), `kasus ${k}: ${JSON.stringify({ start, entryDate, amount, versions, at })}`).toBe(expected);
      if (diags.some((d) => d.code === "PREPAID_BELOW_AMORTIZED" && d.date < at)) cover.clamp++;
      if (tl.filter((t) => t.from < at).length > 1) cover.multi++;
      if (start && entryDate < start) cover.preS++;
      if (expected > 0) cover.nonzero++;
      if (!start) cover.nullS++;
    }
    for (const [k, v] of Object.entries(cover)) expect(v, `cakupan ${k}`).toBeGreaterThan(5);
  }, 120_000);
});

async function octoberBase() {
  setDay("2026-10-25");
  const rent = await createEntryWithPrepaid(fx.finance, {
    requestKey: randomUUID(), entryDate: "2026-10-01", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 9_000_000, description: "Sewa ruang kelas 3 bulan",
    payee: "PT Gedung", reference: "SW-10", proofFileId: await proof(fx.finance), prepaid: { coverageStart: "2026-10-01", coverageEnd: "2026-12-29" },
  });
  const v = await createVendor(fx.finance, { name: "CV Mitra Diklat" });
  const b = await createVendorBill(fx.staff, { vendorId: v.id, billNumber: "MD-10", billDate: "2026-10-05", description: "Honor instruktur", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 1_000_000 }], proofFileId: await proof(fx.staff) });
  await approveVendorBill(fx.finance, b.id);
  const pay1 = await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-10-10", cashAccountId: fx.bankAcctId, counterAccountId: c("5-1100"), direction: "OUT", amount: 800_000, description: "Bayar honor 1", proofFileId: await proof(fx.finance) });
  await linkVendorBillPayment(fx.finance, b.id, { cashEntryId: pay1.id, amount: 800_000 });
  const pay2 = await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-10-20", cashAccountId: fx.bankAcctId, counterAccountId: c("5-1100"), direction: "OUT", amount: 800_000, description: "Bayar honor 2", proofFileId: await proof(fx.finance) });
  setDay("2026-12-08");
  return { rent: rent.id, bill: b.id, pay2: pay2.id };
}

describe("trigger baru menolak; galat terpetakan 422", () => {
  it("jadwal prabayar seq 2 di bawah bagian yang sudah dibebankan & tautan melebihi total pada suatu tanggal", async () => {
    const { rent, bill, pay2 } = await octoberBase();
    // Bagian yang sudah dibebankan sebelum 1 Des 2026 (61 hari × 100.000)
    const [{ done }] = await prisma.$queryRawUnsafe<[{ done: bigint }]>(`SELECT prepaid_amortized_before($1::uuid, '2026-12-01'::date) AS done`, rent);
    expect(Number(done)).toBe(6_100_000);
    const insertSeq2 = (amount: number) => prisma.$executeRawUnsafe(
      `INSERT INTO prepaid_schedules ("id","cashEntryId","seq","coverageStart","coverageEnd","amount","effectiveFrom","reason","createdById")
       VALUES (gen_random_uuid(), $1::uuid, 2, '2026-10-01', '2026-12-29', $2, '2026-12-01', 'uji SQL', $3::uuid)`, rent, amount, fx.finance.userId);
    const e1 = await msgOf(insertSeq2(6_099_999));
    expect(String(e1)).toMatch(/Jadwal prabayar: nominal baru \(6099999\) lebih kecil daripada bagian yang sudah dibebankan sebelum 2026-12-01 \(6100000\)/);
    const r1 = errorResponse(e1);
    expect(r1.status).toBe(422);
    expect((await r1.json()).error.fieldErrors.prepaidAmount).toMatch(/nominal baru/);
    await insertSeq2(6_100_000); // tepat sama: sah

    const e2 = await msgOf(prisma.$executeRawUnsafe(
      `INSERT INTO vendor_bill_payments ("id","billId","cashEntryId","amount","createdById") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 800000, $3::uuid)`, bill, pay2, fx.finance.userId));
    // insert_check (sisa hidup) menolak lebih dulu dengan pesan lamanya; uji kapasitas per tanggal memakai tautan yang entrinya dibalik di bawah
    expect(String(e2)).toMatch(/Tautan pembayaran tagihan: melebihi sisa tagihan/);
  });

  it("kapasitas per tanggal: tautan yang entrinya dibalik kemudian tetap berlaku pada [tanggal entri, tanggal pembalikan)", async () => {
    const { bill, pay2 } = await octoberBase();
    // balik entri pembayaran 1 (10 Okt) pada 25 Okt → sisa hidup kembali 1.000.000, tetapi pada 20 Okt tautan 1 masih berlaku (800.000)
    const link1 = await prisma.vendorBillPayment.findFirstOrThrow({ where: { billId: bill } });
    const e = await prisma.cashEntry.findUniqueOrThrow({ where: { id: link1.cashEntryId } });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.cashEntry.create({ data: {
        entryType: "REVERSAL", reversesEntryId: e.id, status: "APPROVED", entryDate: new Date("2026-10-25T00:00:00Z"), cashAccountId: e.cashAccountId, counterAccountId: e.counterAccountId,
        direction: "IN", amount: e.amount, description: "Pembalikan uji", reason: "uji kapasitas", createdById: fx.finance.userId, approvedById: fx.finance.userId, approvedAt: new Date(),
      } });
    });
    const err = await msgOf(prisma.$executeRawUnsafe(
      `INSERT INTO vendor_bill_payments ("id","billId","cashEntryId","amount","createdById") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 800000, $3::uuid)`, bill, pay2, fx.finance.userId));
    expect(String(err)).toMatch(/Tautan pembayaran tagihan: Σ pembayaran tertaut pada 2026-10-20 menjadi 1600000 \(melebihi total tagihan 1000000\)/);
    const res = errorResponse(err);
    expect(res.status).toBe(422);
    expect((await res.json()).error.fieldErrors.amount).toMatch(/melebihi total tagihan/);
    // service menolak dengan pesan yang sama artinya (kapasitas per tanggal entri = 200.000)
    const svc = await msgOf(linkVendorBillPayment(fx.finance, bill, { cashEntryId: pay2, amount: 800_000 }));
    expect((svc as { fieldErrors?: Record<string, string> }).fieldErrors?.amount).toMatch(/Maksimal/);
    await linkVendorBillPayment(fx.finance, bill, { cashEntryId: pay2, amount: 200_000 }); // tepat kapasitas: sah
  });

  it("service ubah jadwal tetap menolak lebih dulu (pesan service), trigger menjadi jaring terakhir", async () => {
    const { rent } = await octoberBase();
    await closePeriod(fx.finance, { year: 2026, month: 9, acknowledge: ackAll((await getPeriodChecklist(fx.finance, { year: 2026, month: 9 })).checks), note: "Tutup September" });
    const w = await getAccrualOpeningWizard(fx.finance);
    await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual uji P0-2", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });
    const oct = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    await closePeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(oct.checks), note: "Tutup Oktober" });
    const e = await msgOf(setPrepaidSchedule(fx.finance, rent, { coverageStart: "2026-10-01", coverageEnd: "2026-10-31", amount: 1_000, expectedSeq: 1, reason: "Sewa dipersingkat" }));
    expect((e as { fieldErrors?: Record<string, string> }).fieldErrors?.prepaidAmount).toMatch(/Nominal baru lebih kecil daripada bagian yang sudah dibebankan sebelum 1 November 2026/);
  });
});

describe("baris pelanggar lewat SQL (trigger dimatikan): laporan tetap tampil, tutup buku & reconcile gagal", () => {
  it("jadwal prabayar di bawah amortisasi + tautan melebihi tagihan", async () => {
    const { rent, bill, pay2 } = await octoberBase();
    await closePeriod(fx.finance, { year: 2026, month: 9, acknowledge: ackAll((await getPeriodChecklist(fx.finance, { year: 2026, month: 9 })).checks), note: "Tutup September" });
    const w = await getAccrualOpeningWizard(fx.finance);
    await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual uji P0-2", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });
    const clean = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    expect(clean.checks.find((x) => x.id === "accrual-diagnostics")).toMatchObject({ ok: true, severity: "HARD" });
    const before = reconcile();
    expect(before.code, before.text).toBe(0);

    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRawUnsafe(`INSERT INTO prepaid_schedules ("id","cashEntryId","seq","coverageStart","coverageEnd","amount","effectiveFrom","reason","createdById")
        VALUES (gen_random_uuid(), $1::uuid, 2, '2026-10-01', '2026-12-29', 10, '2026-10-20', 'pelanggar', $2::uuid)`, rent, fx.finance.userId);
      await tx.$executeRawUnsafe(`INSERT INTO vendor_bill_payments ("id","billId","cashEntryId","amount","createdById") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 800000, $3::uuid)`, bill, pay2, fx.finance.userId);
    });

    const gl = await loadAccrualGl("2026-10-31");
    expect(gl.result.diagnostics.filter((d) => d.severity === "ERROR").map((d) => d.code).sort()).toEqual(["BILL_OVERPAID_ON_DATE", "PREPAID_BELOW_AMORTIZED"]);
    const bs = await runAccrualStatement(fx.finance, "balance-sheet", { from: S, to: "2026-10-31", compare: "none" });
    expect(bs.rows.length).toBeGreaterThan(5);
    expect(bs.alert).toMatch(/^Data perlu ditinjau: 2 masalah/);
    expect(bs.disclaimer).toMatch(/^PERHATIAN — Data perlu ditinjau: 2 masalah\./);
    expect(toCsv(bs)).toMatch(/PERHATIAN — Data perlu ditinjau: 2 masalah/);
    const pl = await runAccrualStatement(fx.finance, "income-statement", { from: S, to: "2026-10-31", compare: "none" });
    expect(pl.alert).toMatch(/Data perlu ditinjau/);
    // sebelum tanggal masalah: tanpa spanduk
    const early = await runAccrualStatement(fx.finance, "balance-sheet", { from: S, to: "2026-10-05", compare: "none" });
    expect(early.alert).toBeUndefined();

    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    const diag = list.checks.find((x) => x.id === "accrual-diagnostics")!;
    expect(diag).toMatchObject({ ok: false, severity: "HARD" });
    expect(diag.detail).toMatch(/Jadwal prabayar PT Gedung — Sewa ruang kelas 3 bulan: nominal baru \(10\) lebih kecil daripada bagian yang sudah diamortisasi \(2026-10-20\)/);
    expect(diag.detail).toMatch(/Tagihan TP-\S+: Σ pembayaran tertaut melebihi total pada 2026-10-20 \(2026-10-20\)/);
    expect(list.closable).toBe(false);

    const dirty = reconcile();
    expect(dirty.code).toBe(1);
    expect(dirty.text).toMatch(/\[buku akrual berjalan: data tidak sah \(PREPAID_BELOW_AMORTIZED\)\]/);
    expect(dirty.text).toMatch(/\[buku akrual berjalan: data tidak sah \(BILL_OVERPAID_ON_DATE\)\]/);
  }, 120_000);
});

describe("review P0: diagnostik juga menghalangi kunci saldo awal & tampil di panel jadwal invoice", () => {
  it("jadwal prabayar entri < S rusak lewat SQL → wizard saldo awal: butir WAJIB diagnostics gagal, kunci ditolak", async () => {
    const { getAccrualOpeningWizard, lockAccrualOpening } = await import("@/server/services/accrual-opening");
    setDay("2026-09-25");
    const e = await createEntryWithPrepaid(fx.finance, {
      requestKey: randomUUID(), entryDate: "2026-09-05", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 3_000_000, description: "Sewa September–November",
      payee: "PT Gedung", reference: "SW-09", proofFileId: await proof(fx.finance), prepaid: { coverageStart: "2026-09-05", coverageEnd: "2026-12-03" },
    });
    setDay("2026-12-08");
    await closePeriod(fx.finance, { year: 2026, month: 9, acknowledge: ackAll((await getPeriodChecklist(fx.finance, { year: 2026, month: 9 })).checks), note: "Tutup September" });
    const clean = await getAccrualOpeningWizard(fx.finance);
    expect(clean.checks.find((x) => x.id === "diagnostics")).toMatchObject({ ok: true, severity: "HARD" });
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRawUnsafe(`INSERT INTO prepaid_schedules ("id","cashEntryId","seq","coverageStart","coverageEnd","amount","effectiveFrom","reason","createdById")
        VALUES (gen_random_uuid(), $1::uuid, 2, '2026-09-05', '2026-12-03', 1, '2026-09-25', 'pelanggar', $2::uuid)`, e.id, fx.finance.userId);
    });
    const w = await getAccrualOpeningWizard(fx.finance);
    const d = w.checks.find((x) => x.id === "diagnostics")!;
    expect(d).toMatchObject({ ok: false, severity: "HARD" });
    expect(d.detail).toMatch(/lebih kecil daripada bagian yang sudah diamortisasi \(2026-09-25\)/);
    const err = await msgOf(lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual uji", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: false } }));
    expect(err).toBeTruthy();
    expect(await prisma.accrualOpening.count()).toBe(0);
  });

  it("nota kredit tidak sah lewat SQL → panel jadwal invoice: 'Data perlu ditinjau', bukan 'dibatalkan sebelum buku akrual dimulai'", async () => {
    const { createDraft, issueInvoice } = await import("@/server/services/invoices");
    const { getRevenueSchedule } = await import("@/server/services/revenue-plans");
    const { demiChefInput } = await import("../helpers/db");
    setDay("2026-10-05");
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: "2026-10-05", paymentTermDays: 30,
      lines: [{ productId: fx.productId, description: "Diklat Oktober", quantity: 1, unit: "Pax", unitPrice: 1_000_000, discount: 0, taxConfigId: null, programStart: "2026-10-16", programEnd: "2026-11-14" }],
    }))).id);
    setDay("2026-12-08");
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRawUnsafe(`INSERT INTO credit_notes ("id","number","numberScope","numberSeq","invoiceId","creditNoteDate","amount","vatAmount","reason","status","createdById","updatedAt","issuedAt","issuedById")
        VALUES (gen_random_uuid(), 'NK/2026/9100', '2026', 9100, $1::uuid, '2026-10-01', 100000, 0, 'tanggal sebelum invoice', 'ISSUED', $2::uuid, now(), now(), $2::uuid)`, inv.id, fx.finance.userId);
    });
    const sched = (await getRevenueSchedule(fx.finance, inv.id))!;
    expect(sched.warnings.some((w) => /^Data perlu ditinjau: Nota kredit NK\/2026\/9100 bertanggal sebelum invoicenya/.test(w))).toBe(true);
    expect(sched.warnings.some((w) => /dibatalkan sebelum buku akrual dimulai/.test(w))).toBe(false);
  });
});

describe("PA-1 (audit P0, P-01): jurnal akrual tidak seimbang lewat SQL (trigger dimatikan)", () => {
  it("laporan tetap tampil dengan spanduk, tutup buku gagal pada accrual-diagnostics, db:reconcile keluar 1 (bukan crash)", async () => {
    const { createAccrualJournal } = await import("@/server/services/accrual-journals");
    await octoberBase();
    await closePeriod(fx.finance, { year: 2026, month: 9, acknowledge: ackAll((await getPeriodChecklist(fx.finance, { year: 2026, month: 9 })).checks), note: "Tutup September" });
    const w = await (await import("@/server/services/accrual-opening")).getAccrualOpeningWizard(fx.finance);
    await (await import("@/server/services/accrual-opening")).lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual uji PA-1", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });
    setDay("2026-10-31");
    const j = await createAccrualJournal(fx.finance, { requestKey: randomUUID(), kind: "ACCRUED_EXPENSE", journalDate: "2026-10-31", description: "Honor Oktober dibayar November",
      lines: [{ accountId: c("5-1100"), debit: 500_000, credit: 0 }, { accountId: c("2-1400"), debit: 0, credit: 500_000 }] }, { requireKey: true });
    setDay("2026-12-08");
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.$executeRawUnsafe(`UPDATE accrual_journal_lines SET credit = 450000 WHERE "journalId" = $1::uuid AND credit > 0`, j.id);
    });
    const gl = await loadAccrualGl("2026-10-31");
    expect(gl.result.diagnostics.filter((d) => d.severity === "ERROR").map((d) => d.code)).toContain("ACCRUAL_JOURNAL_INVALID");
    const bs = await runAccrualStatement(fx.finance, "balance-sheet", { from: S, to: "2026-10-31", compare: "none" });
    expect(bs.rows.length).toBeGreaterThan(5);
    expect(bs.alert).toMatch(/Data perlu ditinjau: \d+ masalah — .*tidak seimbang: debit Rp500\.000 ≠ kredit Rp450\.000/);
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 10 });
    expect(list.checks.find((x) => x.id === "accrual-diagnostics")).toMatchObject({ ok: false, severity: "HARD" });
    expect(list.closable).toBe(false);
    const r = reconcile();
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/\[buku akrual berjalan: data tidak sah \(ACCRUAL_JOURNAL_INVALID\)\]/);
    expect(r.text).not.toMatch(/buku akrual berjalan: tidak dapat disusun/);
  }, 120_000);
});
