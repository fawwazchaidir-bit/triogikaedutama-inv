import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createVendor, createVendorBill } from "@/server/services/vendor-bills";
import { createEntryWithPrepaid, setPrepaidSchedule } from "@/server/services/prepaid";
import { createEntry } from "@/server/services/cash-entries";
import { rescheduleInvoice } from "@/server/services/revenue-plans";
import { closePeriod, getPeriodChecklist, reopenPeriod } from "@/server/services/periods";
import { getAccrualOpeningWizard, lockAccrualOpening } from "@/server/services/accrual-opening";
import { freezeAccrualPeriod, getAccrualFreezeChecklist, verifyAccrualSnapshots } from "@/server/services/accrual-periods";

/**
 * TUTUP BUKU AKRUAL (WP-10) — putaran 2 (adversarial): SQL langsung ke setiap pagar trigger pembekuan & foto akrual, lalu balapan tutup buku /
 * pembekuan melawan pencatat. S sintetis = 1 Okt 2026 (lihat putaran 1).
 */
const S = "2026-10-01";
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const msgOf = async (p: Promise<unknown>) => ((await p.then(() => null, (e: unknown) => e)) as Error | null)?.message ?? "";
const sql = (s: string) => msgOf(prisma.$executeRawUnsafe(s));
let fileN = 0;
const proof = async (a: Actor) => (await prisma.storedFile.create({
  data: { kind: "EXPENSE_PROOF", originalName: `bukti-${++fileN}.pdf`, mimeType: "application/pdf", size: 3, sha256: randomUUID(), data: Buffer.from("pdf"), uploadedById: a.userId },
})).id;
const D = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const FROZEN = /Buku akrual sudah ditutup sampai 2026-10-31: .* ditolak \(angka periode akrual itu sudah dibekukan\)/;
const ANY_LOCK = /Buku (akrual )?sudah ditutup sampai 2026-1[01]-3[01]/;

const ids = {} as Record<string, string> & { inv: string; item: string; rent: string; pay: string; vendor: string; bill: string; cn: string };
const ackAll = (checks: { id: string; ok: boolean; severity: string }[]) => checks.filter((x) => !x.ok && x.severity === "SOFT").map((x) => x.id);
async function close(month: number) {
  const list = await getPeriodChecklist(fx.finance, { year: 2026, month });
  expect(list.checks.filter((x) => x.severity === "HARD" && !x.ok)).toEqual([]);
  return closePeriod(fx.finance, { year: 2026, month, acknowledge: ackAll(list.checks), note: `Tutup bulan ${month}` });
}
async function lockOpening() {
  const w = await getAccrualOpeningWizard(fx.finance);
  await lockAccrualOpening(fx.finance, { reason: "Saldo awal akrual Oktober sesuai G0", expectedHash: w.previewHash, confirmedJournals: w.subledgerJournals.map((j) => j.sourceId), inventoryComplete: true, none: { bills: true, accrued: true, prepaid: true } });
}
/** Oktober berisi invoice program, entri sewa berjadwal prabayar, entri honor (tanpa tautan), tagihan disetujui; September & Oktober ditutup (satu tombol). */
async function frozenOctober() {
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
  ids.pay = (await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-10-22", cashAccountId: fx.bankAcctId, counterAccountId: c("5-1100"), direction: "OUT", amount: 1_000_000, description: "Bayar honor", proofFileId: await proof(fx.finance) })).id;
  ids.vendor = (await createVendor(fx.finance, { name: "CV Mitra" })).id;
  ids.bill = (await createVendorBill(fx.finance, { vendorId: ids.vendor, billNumber: "M-10", billDate: "2026-10-20", description: "Honor instruktur", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 1_000_000 }], proofFileId: await proof(fx.finance) })).id;
  await close(9);
  await lockOpening();
  await close(10);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2026-12-08");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-09-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: D(S) } });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("SQL langsung: pagar pembekuan per tabel", () => {
  it("jadwal program, tagihan, tautan, prabayar, nota kredit, jurnal akrual bertanggal ≤ 31 Okt ditolak; November lolos", async () => {
    await frozenOctober();
    const u = fx.finance.userId;
    // jadwal program: perubahan berlaku sejak 20 Okt → ditolak; sejak 1 Nov → lolos
    const plan = (from: string) => prisma.revenueRecognitionPlan.create({ data: { invoiceItemId: ids.item, seq: 2, recognition: "PROGRAM", programStart: D("2026-10-16"), programEnd: D("2026-12-14"), effectiveFrom: D(from), reason: "Uji SQL langsung", createdById: u } });
    expect(await msgOf(plan("2026-10-20"))).toMatch(FROZEN);
    expect(await msgOf(plan("2026-11-01"))).toBe("");
    // tagihan disetujui bertanggal Oktober (langsung, tanpa service)
    const bill = (date: string, n: string) => prisma.vendorBill.create({ data: {
      vendorId: ids.vendor, billNumber: n, billNumberKey: n.toLowerCase(), billDate: D(date), dueDate: D(date), description: "Uji SQL", status: "APPROVED", isOpening: false,
      total: 100_000n, createdById: u, approvedById: u, approvedAt: new Date(), lines: { create: [{ lineNo: 1, coaAccountId: c("5-1100"), amount: 100_000n, description: null }] },
    } });
    expect(await msgOf(bill("2026-10-30", "SQL-1"))).toMatch(FROZEN);
    expect(await msgOf(bill("2026-11-03", "SQL-2"))).toBe("");
    // tagihan menunggu (November) → setujui lewat SQL setelah tanggalnya dimundurkan? tanggal tagihan tidak berubah; menyetujui tagihan Oktober yang menunggu:
    const pend = await createVendorBill(fx.staff, { vendorId: ids.vendor, billNumber: "S-11", billDate: "2026-11-05", description: "Staf", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 50_000 }], proofFileId: await proof(fx.staff) });
    await prisma.$executeRawUnsafe(`ALTER TABLE vendor_bills DISABLE TRIGGER USER`);
    try { await prisma.vendorBill.update({ where: { id: pend.id }, data: { billDate: D("2026-10-15"), dueDate: D("2026-10-15") } }); }
    finally { await prisma.$executeRawUnsafe(`ALTER TABLE vendor_bills ENABLE TRIGGER USER`); }
    expect(await sql(`UPDATE vendor_bills SET "status" = 'APPROVED', "approvedById" = '${u}', "approvedAt" = now() WHERE "id" = '${pend.id}'`)).toMatch(FROZEN);
    // batalkan tagihan Oktober yang disetujui dengan tanggal batal Oktober → ditolak
    expect(await sql(`UPDATE vendor_bills SET "status" = 'CANCELLED', "cancelledById" = '${u}', "cancelledAt" = now(), "cancelDate" = '2026-10-31', "cancelReason" = 'Uji SQL' WHERE "id" = '${ids.bill}'`)).toMatch(FROZEN);
    // tautan pembayaran ke entri Oktober → ditolak
    expect(await msgOf(prisma.vendorBillPayment.create({ data: { billId: ids.bill, cashEntryId: ids.pay, amount: 1_000_000n, createdById: u } }))).toMatch(FROZEN);
    // jadwal prabayar berlaku sejak 15 Okt → ditolak; jadwal pertama pada entri Oktober → ditolak
    expect(await msgOf(prisma.prepaidSchedule.create({ data: { cashEntryId: ids.rent, seq: 2, coverageStart: D("2026-10-01"), coverageEnd: D("2026-11-30"), amount: 9_000_000n, effectiveFrom: D("2026-10-15"), reason: "Uji SQL", createdById: u } }))).toMatch(FROZEN);
    expect(await msgOf(prisma.prepaidSchedule.create({ data: { cashEntryId: ids.pay, seq: 1, coverageStart: D("2026-10-22"), coverageEnd: D("2027-01-31"), amount: 1_000_000n, effectiveFrom: D("2026-10-22"), reason: null, createdById: u } }))).toMatch(FROZEN);
    // nota kredit terbit bertanggal Oktober (kunci kas atau kunci akrual — keduanya menolak)
    const draftMsg = await msgOf(prisma.creditNote.create({ data: { id: (ids.cn = randomUUID()), invoiceId: ids.inv, creditNoteDate: D("2026-10-25"), amount: 100_000n, vatAmount: 0n, reason: "Uji SQL", status: "DRAFT", createdById: u } }));
    if (draftMsg === "") {
      expect(await sql(`UPDATE credit_notes SET "status" = 'ISSUED', "number" = 'NK-SQL-1', "numberScope" = 'x', "numberSeq" = 999, "issuedAt" = now(), "issuedById" = '${u}' WHERE "id" = '${ids.cn}'`)).toMatch(ANY_LOCK);
    } else expect(draftMsg).toMatch(/Nota kredit|sudah ditutup/);
    // jurnal akrual penyesuaian bertanggal Oktober
    expect(await sql(`INSERT INTO accrual_journals ("id","kind","journalDate","autoReverse","description","createdById") VALUES (gen_random_uuid(), 'ACCRUED_EXPENSE', '2026-10-31', true, 'Uji SQL', '${u}')`)).toMatch(ANY_LOCK);
    // pembatalan invoice terbit bertanggal Oktober (SQL langsung / balapan tengah malam) → ditolak; buku kas tidak menjaga jalur ini
    expect(await sql(`UPDATE invoices SET "status" = 'CANCELLED', "cancelledAt" = '2026-10-30 03:00:00', "cancelledById" = '${u}', "cancelReason" = 'Uji SQL langsung' WHERE "id" = '${ids.inv}'`)).toMatch(/Buku akrual sudah ditutup sampai 2026-10-31: pembatalan invoice bertanggal 2026-10-30/);
    expect((await verifyAccrualSnapshots())!.every((r) => r.ok)).toBe(true);
  });

  it("foto akrual: hapus/ubah/sisip tidak berurutan/sisip bulan kas terbuka/nonaktifkan saat kas tertutup → ditolak; mulai buku akrual & saldo awal terkunci", async () => {
    await frozenOctober();
    const snap = await prisma.accountingPeriodAccrualSnapshot.findFirstOrThrow({ where: { supersededAt: null } });
    expect(await sql(`DELETE FROM accounting_period_accrual_snapshots`)).toMatch(/Foto buku akrual tidak dapat dihapus/);
    expect(await sql(`UPDATE accounting_period_accrual_snapshots SET "note" = 'diubah diam-diam'`)).toMatch(/Foto buku akrual tidak dapat diubah/);
    expect(await sql(`UPDATE accounting_period_accrual_snapshots SET "supersededAt" = now(), "supersededById" = '${fx.finance.userId}'`)).toMatch(/hanya tidak berlaku bila periode kasnya dibuka kembali/);
    const ins = (month: number) => sql(`INSERT INTO accounting_period_accrual_snapshots ("id","year","month","source","openingId","snapshot","snapshotHash","acknowledged","note","createdById")
      VALUES (gen_random_uuid(), 2026, ${month}, 'FREEZE', '${snap.openingId}', '{}'::jsonb, '${"a".repeat(64)}', '[]'::jsonb, 'Uji SQL langsung', '${fx.finance.userId}')`);
    expect(await ins(11)).toMatch(/Periode kas 2026-11 belum ditutup: buku akrualnya belum dapat dibekukan/);
    expect(await ins(9)).toMatch(/Buku akrual dimulai 2026-10-01: bulan 2026-09 tidak dapat dibekukan/);
    expect(await ins(10)).toMatch(/23505|already exists/); // satu foto aktif per bulan (indeks unik parsial)
    expect(await sql(`UPDATE company_settings SET "accrualStartDate" = '2026-11-01'`)).toMatch(/tanggal mulai buku akrual tidak dapat diubah/);
    expect(await sql(`UPDATE accrual_openings SET "reopenedAt" = now(), "reopenedById" = '${fx.finance.userId}', "reopenReason" = 'Uji SQL langsung'`)).toMatch(/Saldo awal akrual tidak dapat dibuka kembali: buku akrual sudah ditutup sampai 2026-10-31/);
    // menutup November lewat SQL tanpa foto akrual: pagar tertunda menolak saat COMMIT (atau pagar kas lebih dulu)
    const m = await msgOf(prisma.$transaction(async (tx) => {
      const p = await tx.accountingPeriod.findFirstOrThrow({ where: { year: 2026, month: 10 } });
      await tx.$executeRawUnsafe(`INSERT INTO accounting_periods ("id","year","month","status","snapshot","snapshotHash","acknowledged","note","closedById","closedAt")
        VALUES (gen_random_uuid(), 2026, 11, 'CLOSED', '${JSON.stringify(p.snapshot).replace(/'/g, "''")}'::jsonb, '${p.snapshotHash}', '[]'::jsonb, 'Uji SQL tanpa foto akrual', '${fx.finance.userId}', now())`);
    }));
    expect(m).toMatch(/Saldo awal akrual sudah dikunci: menutup 2026-11 wajib disertai foto buku akrual/);
    expect(await prisma.accountingPeriod.count({ where: { year: 2026, month: 11, status: "CLOSED" } })).toBe(0);
  });
});

describe("penutupan setelah saldo awal dikunci tanpa foto akrual", () => {
  it("bulan sebelumnya belum dibekukan: SQL menutup November ditolak trigger; bila trigger dilewati, db:reconcile melapor", async () => {
    await close(9);
    await close(10); // kas Oktober ditutup sebelum saldo awal dikunci (sah)
    await lockOpening();
    const oct = await prisma.accountingPeriod.findFirstOrThrow({ where: { year: 2026, month: 10 } });
    const insertNov = `INSERT INTO accounting_periods ("id","year","month","status","snapshot","snapshotHash","acknowledged","note","closedById","closedAt")
      VALUES (gen_random_uuid(), 2026, 11, 'CLOSED', '${JSON.stringify(oct.snapshot).replace(/'/g, "''")}'::jsonb, '${oct.snapshotHash}', '[]'::jsonb, 'Uji SQL tanpa foto akrual', '${fx.finance.userId}', now() + interval '1 hour')`;
    expect(await msgOf(prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(insertNov); }))).toMatch(/Saldo awal akrual sudah dikunci: menutup 2026-11 wajib disertai foto buku akrual/);
    const run = () => {
      try { return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
      catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
    };
    const clean = run();
    expect(clean.code, clean.text).toBe(0); // Oktober tertutup tanpa foto SAH (ditutup sebelum kunci)
    await prisma.$executeRawUnsafe(`ALTER TABLE accounting_periods DISABLE TRIGGER USER`);
    try { await prisma.$executeRawUnsafe(insertNov); } finally { await prisma.$executeRawUnsafe(`ALTER TABLE accounting_periods ENABLE TRIGGER USER`); }
    const dirty = run();
    expect(dirty.code).toBe(1);
    expect(dirty.text).toMatch(/buku akrual: bulan ≥ mulai buku akrual ditutup setelah saldo awal dikunci tanpa foto akrual/);
    expect(dirty.text).toMatch(/2026-11/);
    expect(dirty.text).toMatch(/\[buku akrual: bulan ≥ mulai buku akrual ditutup setelah saldo awal dikunci tanpa foto akrual\] 2026-11:/);
    expect(dirty.text).not.toMatch(/\[buku akrual: bulan ≥ mulai buku akrual ditutup setelah saldo awal dikunci tanpa foto akrual\] 2026-10:/);
  });
});

describe("balapan: tutup buku / bekukan melawan pencatat", () => {
  it("tagihan & ubah jadwal bertanggal November yang berlomba dengan penutupan November: ditolak 422 ATAU ikut dalam foto (tidak pernah lolos diam-diam)", async () => {
    await frozenOctober();
    for (let round = 0; round < 3; round++) {
      if (round > 0) {
        await reopenPeriod(fx.finance, { year: 2026, month: 11, reason: `Putaran balapan ${round}` });
      }
      const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 11 });
      const results = await Promise.allSettled([
        closePeriod(fx.finance, { year: 2026, month: 11, acknowledge: ackAll(list.checks), note: `Tutup November putaran ${round}` }),
        createVendorBill(fx.finance, { vendorId: ids.vendor, billNumber: `R-${round}`, billDate: "2026-11-25", description: "Balapan", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 10_000 * (round + 1) }], proofFileId: await proof(fx.finance) }),
        rescheduleInvoice(fx.finance, ids.inv, { reason: `Balapan ${round}`, lines: [{ itemId: ids.item, programStart: "2026-10-16", programEnd: `2026-12-${String(10 + round).padStart(2, "0")}` }] }),
      ]);
      const [cl, bill, resched] = results;
      for (const r of [bill, resched]) {
        if (r.status === "rejected") expect((r.reason as Error).message).toMatch(/Buku akrual sudah ditutup sampai|sudah ditutup|diubah orang lain|Tidak ada perubahan/);
      }
      if (cl.status === "rejected") {
        // tutup buku kalah (daftar periksa basi bila pencatat mengubah angka) — itu aman; tutup lagi
        await closePeriod(fx.finance, { year: 2026, month: 11, acknowledge: ackAll((await getPeriodChecklist(fx.finance, { year: 2026, month: 11 })).checks), note: `Tutup November ulang ${round}` });
      }
      // apa pun urutannya: foto November = buku akrual sekarang
      const v = await verifyAccrualSnapshots();
      expect(v!.map((r) => [r.key, r.ok])).toEqual([["2026-10", true], ["2026-11", true]]);
    }
  });

  it("bekukan Oktober berlomba dengan ubah jadwal prabayar & tagihan Oktober: hasil selalu konsisten", async () => {
    // Oktober ditutup kasnya SEBELUM saldo awal dikunci, lalu dibekukan menyusul sambil berlomba
    const v = await createVendor(fx.finance, { name: "CV Balap" });
    ids.rent = (await createEntryWithPrepaid(fx.finance, {
      requestKey: randomUUID(), entryDate: "2026-10-01", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1200"), direction: "OUT", amount: 9_000_000, description: "Sewa",
      payee: "PT Gedung", reference: "SW-B", proofFileId: await proof(fx.finance), prepaid: { coverageStart: "2026-10-01", coverageEnd: "2026-12-29" },
    })).id;
    await close(9);
    await close(10);
    await lockOpening();
    const fl = await getAccrualFreezeChecklist(fx.finance, { year: 2026, month: 10 });
    const [fr, bill, pre] = await Promise.allSettled([
      freezeAccrualPeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(fl.checks), reason: "Bekukan Oktober (balapan)" }),
      createVendorBill(fx.finance, { vendorId: v.id, billNumber: "B-10", billDate: "2026-10-30", description: "Balapan Oktober", vatAmount: 0, lines: [{ accountId: c("5-1100"), amount: 70_000 }], proofFileId: await proof(fx.finance) }),
      setPrepaidSchedule(fx.finance, ids.rent, { coverageStart: "2026-10-01", coverageEnd: "2026-11-30", expectedSeq: 1, reason: "Sewa dipersingkat (balapan)" }),
    ]);
    if (bill.status === "rejected") expect((bill.reason as Error).message).toMatch(/^Buku akrual sudah ditutup sampai 31 Oktober 2026/);
    if (pre.status === "fulfilled") {
      const s2 = await prisma.prepaidSchedule.findFirstOrThrow({ where: { cashEntryId: ids.rent, seq: 2 } });
      // sebelum pembekuan: berlaku sejak tanggal entri; sesudahnya: sejak 1 Nov
      expect(["2026-10-01", "2026-11-01"]).toContain(s2.effectiveFrom.toISOString().slice(0, 10));
    }
    if (fr.status === "rejected") {
      expect((fr.reason as Error).message).not.toMatch(/INTERNAL|deadlock/i);
      const again = await getAccrualFreezeChecklist(fx.finance, { year: 2026, month: 10 });
      await freezeAccrualPeriod(fx.finance, { year: 2026, month: 10, acknowledge: ackAll(again.checks), reason: "Bekukan Oktober ulang" });
    }
    expect((await verifyAccrualSnapshots())!.map((r) => r.ok)).toEqual([true]);
    // tagihan Oktober yang lolos (sebelum pembekuan) pasti tercakup foto: verifikasi di atas
  });
});
