import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, legacyPayment, makeProof, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { createCashAccount } from "@/server/services/cash-accounts";
import { createEntry } from "@/server/services/cash-entries";
import { createCoaAccount } from "@/server/services/finance-coa";
import { loadStmtData } from "@/server/services/finance-data";
import { accountBalance } from "@/lib/accounting/statements";
import { autoMatchStatement, createStatement, finalizeStatement } from "@/server/services/bank-reconciliation";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { allocatePayment, checkInvoiceDp, confirmPaymentCheck, listPaymentChecks, previewPaymentAllocation } from "@/server/services/payment-checks";
import { AppError } from "@/server/errors";

/**
 * TAHAP 2 — pemeriksaan & pengaitan pembayaran lama: lima kelompok pada SEMUA pembayaran, pratinjau dampak, pengaitan beraudit (isi-sekali), pemeriksaan ulang terhadap
 * rekening tujuan / periode tertutup / rekonsiliasi final, tanpa tombol timpa; pemeriksaan DP (kasus invoice 01151).
 */
let fx: Fixtures;
let bniId = "";
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const dbErr = async (q: string) => (await sql(q).then(() => null, (e: unknown) => e)) as Error | null;
afterAll(async () => { await prisma.$disconnect(); });

const invoice = async (note: string, o: Record<string, unknown> = {}) =>
  issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-01-05", paymentTermDays: 30, lines: [{ ...demiChefInput(fx).lines[0]!, description: note }], ...o }))).id);
const pay = (invoiceId: string, accountId: string, amount: number, date: string, extra: Record<string, unknown> = {}) =>
  recordPayment(fx.finance, { invoiceId, cashAccountId: accountId, method: "Transfer", amount, paymentDate: date, reference: `R-${date}-${amount}`, confirmOpeningDate: true, requestKey: randomUUID(), ...extra });
const unalloc = async (invoiceId: string, amount: number, date: string, accountId = fx.bankAcctId) => legacyPayment(fx.finance, { invoiceId, cashAccountId: accountId, method: "Transfer", amount, paymentDate: date, reference: `U-${date}-${amount}`, confirmOpeningDate: true }, { unallocated: true });
const shift = async (id: string, date: string) => { await sql(`ALTER TABLE payments DISABLE TRIGGER USER`); try { await sql(`UPDATE payments SET "paymentDate" = '${date}' WHERE id = '${id}'`); } finally { await sql(`ALTER TABLE payments ENABLE TRIGGER USER`); } };
const balance = async (accountId: string) => { const d = await loadStmtData("2099-01-01"); return accountBalance(d.accounts.find((a) => a.id === accountId)!, d, "2099-01-01"); };
const gl = async (code: string) => (await getTrialBalance(fx.finance, {})).rows.find((r) => r.code === code)?.net ?? 0;
const checks = async (q: Record<string, unknown> = {}) => (await listPaymentChecks(fx.finance, { pageSize: 100, ...q }));
const item = async (paymentId: string) => (await checks()).items.find((i) => i.paymentId === paymentId)!;
const reconcile = () => {
  try { return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }; }
  catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
};
const audit = (...args: string[]) => execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/audit-payments.ts", ...args], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8" });
async function setup() {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  const coa = await createCoaAccount(fx.admin, { code: "1-1120", name: "Bank BNI", type: "ASET", section: "OPERASI", manualEntry: false });
  bniId = (await createCashAccount(fx.admin, { name: "Bank BNI", kind: "BANK", coaAccountId: coa.id, openingBalance: 10_000_000, openingDate: "2026-11-09" })).id;
}

describe("DAFTAR PEMERIKSAAN — lima kelompok pada SEMUA pembayaran (bukan hanya yang tanpa akun)", () => {
  const P: Record<string, string> = {};
  const build = async () => {
    await setup();
    const mk = async (k: string) => (await invoice(`Invoice ${k}`)).id;
    const [iA, iB, iB2, iC, iD, iE, iF, iG, iH] = await Promise.all(["A", "B", "B2", "C", "D", "E", "F", "G", "H"].map(mk));
    P.A = (await unalloc(iA!, 2_000_000, "2026-03-10")).id; // 1. tanpa akun
    P.B = (await pay(iB!, fx.bankAcctId, 1_000_000, "2026-03-11", { method: "Tunai" })).id; // 2. akun mungkin salah: Tunai pada akun Bank
    P.B2 = (await pay(iB2!, fx.bankAcctId, 1_500_000, "2026-03-12")).id; // akun terbukti (tercocok mutasi bank)
    P.C = (await pay(iC!, fx.cashAcctId, 3_000_000, "2026-03-13", { method: "Tunai" })).id; // 2. mutasi serupa ada di AKUN LAIN (Mandiri)
    P.D = (await pay(iD!, bniId, 4_000_000, "2026-11-09")).id; await shift(P.D, "2026-11-06"); // 3. SEBELUM saldo awal BNI
    P.E = (await pay(iE!, bniId, 1_111_000, "2026-11-09")).id; // 3. TEPAT pada saldo awal BNI
    P.F = (await pay(iF!, fx.bankAcctId, 800_000, "2026-03-15")).id; await reversePayment(fx.finance, P.F, { reason: "Salah nominal" }); // 4. dibalik
    P.G = (await pay(iG!, fx.bankAcctId, 2_500_000, "2026-03-16")).id; // 4. di-refund dari akun lain
    await refundPayment(fx.finance, P.G, { amount: 500_000, refundDate: "2026-03-20", method: "Tunai", cashAccountId: fx.cashAcctId, reason: "Peserta berkurang", requestKey: randomUUID() });
    P.H = (await pay(iH!, fx.bankAcctId, 5_000_000, "2026-03-17")).id; // 5. mungkin sudah dicatat sebagai penerimaan lain
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-03-18", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 5_000_000, description: "Setoran pelanggan (sama dengan pembayaran H?)" });
    const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: "2026-03-01", periodEnd: "2026-03-31", openingBalance: 10_000_000, closingBalance: 10_000_000 + 1_500_000 + 2_000_000 + 3_000_000, label: "Mandiri Maret",
      lines: [{ txDate: "2026-03-12", description: "TRF PELANGGAN B2", reference: null, amount: 1_500_000 }, { txDate: "2026-03-10", description: "TRF TERIMA (pembayaran A?)", reference: null, amount: 2_000_000 }, { txDate: "2026-03-14", description: "TRF TERIMA 3JT", reference: null, amount: 3_000_000 }] });
    await autoMatchStatement(fx.finance, st.id);
  };

  it("setiap pembayaran dinilai pada kelompok yang benar; ringkasan 'perlu tindakan' cocok; pembayaran berakun yang TERBUKTI bank tidak dibebani bendera", async () => {
    await build();
    const all = await checks();
    expect(all.summary.total).toBe(9);
    const by = Object.fromEntries(all.items.map((i) => [i.paymentId, i]));
    expect(by[P.A!]!.flags).toContain("NO_ACCOUNT");
    expect(by[P.A!]!.evidence.otherAccountLines.map((l) => l.accountName)).toContain("Bank Mandiri"); // kandidat rekening tujuan
    expect(by[P.B!]!).toMatchObject({ accountProof: "NONE" });
    expect(by[P.B!]!.flags).toContain("ACCOUNT_UNPROVEN");
    expect(by[P.B2!]!).toMatchObject({ accountProof: "BANK_MATCHED", flags: [], open: [] });
    expect(by[P.C!]!.flags).toContain("ACCOUNT_UNPROVEN");
    expect(by[P.C!]!.evidence.otherAccountLines.length).toBeGreaterThan(0);
    expect(by[P.D!]!.flags).toContain("BEFORE_OPENING");
    expect(by[P.E!]!.flags).toContain("AT_OPENING");
    expect(by[P.F!]!.flags).toContain("HAS_REVERSAL");
    expect(by[P.G!]!.flags).toContain("HAS_REFUND");
    expect(by[P.G!]!.evidence.refunds[0]).toMatchObject({ amount: 500_000, accountName: "Kas Kecil" });
    expect(by[P.H!]!.flags).toContain("POSSIBLE_DUPLICATE");
    expect(all.summary.openByCategory).toEqual({ NO_ACCOUNT: 1, ACCOUNT: 2, OPENING: 2, REVERSAL_REFUND: 0, DUPLICATE: 1 }); // pembalikan/refund = informasi, tidak pernah 'perlu tindakan' sendiri
    // kartu ringkasan "pembalikan/refund" menghitung pembayaran yang BERBENDERA (F dibalik, G di-refund) — bukan "perlu tindakan" (selalu 0) yang membuatnya tampil 0
    expect(all.summary.flaggedByCategory.REVERSAL_REFUND).toBe(2);
    expect(by[P.G!]!.evidence.refundNet).toEqual({ money: 500_000, withholding: 0 });
    // filter kelompok & 'rekening belum terbukti'
    expect((await checks({ category: "OPENING" })).items.map((i) => i.paymentId).sort()).toEqual([P.D, P.E].sort());
    expect((await checks({ category: "REVERSAL_REFUND" })).items.map((i) => i.paymentId).sort()).toEqual([P.F, P.G].sort());
    const unproven = (await checks({ proof: "NONE" })).items;
    expect(unproven.every((i) => i.accountProof === "NONE")).toBe(true);
    expect(unproven.map((i) => i.paymentId)).toContain(P.B);
    expect(unproven.map((i) => i.paymentId)).not.toContain(P.B2);
  });

  it("db:audit-payments memeriksa SEMUA baris (bukan hanya tanpa akun), jujur soal rekening yang belum terbukti, dan menyebut boleh/ditahan per akun tujuan; HANYA-BACA", async () => {
    await build();
    const fp = async () => JSON.stringify(await prisma.$queryRawUnsafe(`SELECT (SELECT count(*)::int FROM payments) AS p, (SELECT count(*)::int FROM payment_account_checks) AS c, (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x.id), '')) FROM payments x) AS h`));
    const before = await fp();
    const text = audit();
    expect(await fp()).toBe(before);
    expect(text).toContain("Baris pembayaran diperiksa (SEMUA): 9");
    expect(text).toMatch(/1\. tanpa akun\s+: 1/);
    expect(text).toMatch(/2\. rekening mungkin salah\s+: 2/);
    expect(text).toMatch(/3\. sebelum\/tepat saldo awal\s+: 2/);
    expect(text).toMatch(/5\. mungkin sudah dicatat sebagai penerimaan lain: 1/);
    expect(text).toMatch(/Rekening terisi: 8 pembayaran → TERBUKTI 1 cocok mutasi bank \+ 0 dikonfirmasi Finance; BELUM TERBUKTI 7/);
    expect(text).toContain("TIDAK membuktikan bahwa rekening yang belum terbukti sudah benar");
    expect(text).toMatch(/Bank BNI: DITAHAN \(BEFORE_OPENING\)/); // tanggal Maret < saldo awal BNI 9 Nov: tertahan, tanpa tombol timpa
    expect(text).toMatch(/Bank Mandiri: boleh/);
    expect(text).toContain("HANYA-BACA");
  });
});

describe("RINGKASAN & REFUND NETO & konfirmasi rekening", () => {
  it("refund yang sudah DIBATALKAN tidak dihitung (neto Rp0, dengan catatan), refund aktif dihitung neto; kartu ringkasan menghitung pembayaran berbendera; konfirmasi rekening tersedia untuk yang belum terbukti tanpa petunjuk keliru", async () => {
    await setup();
    const iR = await invoice("Refund dibatalkan"), iN = await invoice("Tanpa petunjuk keliru");
    const R1 = await pay(iR.id, fx.bankAcctId, 3_000_000, "2026-03-10");
    const rf1 = await refundPayment(fx.finance, R1.id, { amount: 1_000_000, refundDate: "2026-03-12", method: "Transfer", cashAccountId: fx.bankAcctId, reason: "Peserta mundur", requestKey: randomUUID() });
    let it1 = await item(R1.id);
    expect(it1.evidence.refundNet).toEqual({ money: 1_000_000, withholding: 0 });
    expect(it1.notes.join(" ")).toMatch(/Di-refund neto/);
    // refund salah catat dibatalkan → neto Rp0 dan dikatakan jelas (bukan "di-refund")
    await reversePayment(fx.finance, rf1.id, { reason: "Refund salah catat: uang belum pernah keluar" });
    it1 = await item(R1.id);
    expect(it1.evidence.refunds).toHaveLength(1);
    expect(it1.evidence.refunds[0]).toMatchObject({ amount: 1_000_000, reversed: true });
    expect(it1.evidence.refundNet).toEqual({ money: 0, withholding: 0 });
    expect(it1.notes.join(" ")).toMatch(/sudah DIBATALKAN.*refund neto Rp0/s);
    expect(it1.notes.join(" ")).not.toMatch(/Di-refund neto/);
    // refund baru yang aktif: neto = hanya yang aktif
    await refundPayment(fx.finance, R1.id, { amount: 400_000, refundDate: "2026-03-14", method: "Transfer", cashAccountId: fx.bankAcctId, reason: "Peserta berkurang", requestKey: randomUUID() });
    it1 = await item(R1.id);
    expect(it1.evidence.refundNet).toEqual({ money: 400_000, withholding: 0 });
    expect(it1.evidence.refunds.map((r) => r.reversed).sort()).toEqual([false, true]);
    expect(it1.notes.join(" ")).toMatch(/Di-refund neto.*400\.000/s);
    // kartu ringkasan: pembayaran berbendera dihitung; "perlu tindakan" tetap 0 (hanya informasi)
    const sum = (await checks()).summary;
    expect(sum.flaggedByCategory.REVERSAL_REFUND).toBe(1);
    expect(sum.openByCategory.REVERSAL_REFUND).toBe(0);
    // konfirmasi rekening untuk pembayaran berakun yang belum terbukti TANPA petunjuk keliru (tidak ada bendera ACCOUNT): tetap dapat dikonfirmasi; angka tidak bergeser
    const N = await pay(iN.id, bniId, 2_000_000, "2026-11-09");
    const n = await item(N.id);
    expect(n).toMatchObject({ accountProof: "NONE" });
    expect(n.flags).not.toContain("ACCOUNT_UNPROVEN");
    expect(n.open).not.toContain("ACCOUNT");
    const before = JSON.stringify([await balance(fx.bankAcctId), await balance(bniId), await gl("1-1450"), await gl("4-1100"), await prisma.payment.count()]);
    await confirmPaymentCheck(fx.finance, N.id, { kind: "CONFIRM_ACCOUNT", reason: "Rekening BNI diperiksa pada rekening koran" });
    expect((await item(N.id)).accountProof).toBe("CONFIRMED");
    expect(JSON.stringify([await balance(fx.bankAcctId), await balance(bniId), await gl("1-1450"), await gl("4-1100"), await prisma.payment.count()])).toBe(before);
  });
});

describe("PENGAITAN beraudit (isi-sekali) + pemeriksaan ulang", () => {
  it("pratinjau → simpan: akun terisi, jejak ALLOCATE + audit log, saldo akun naik & 1-1450 turun, pendapatan tak berubah; baris lain tak tersentuh; db:reconcile bersih", async () => {
    await setup();
    const inv = await invoice("Alokasi");
    const p = await unalloc(inv.id, 2_000_000, "2026-03-10");
    const rev0 = await gl("4-1100");
    const bal0 = await balance(fx.bankAcctId), un0 = await gl("1-1450");
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    expect(pv).toMatchObject({ allowed: true, holds: [] });
    expect(pv.impact).toMatchObject({ accountBalanceDelta: 2_000_000, unallocatedDelta: -2_000_000, revenueDelta: 0 });
    const res = await allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Mutasi Mandiri 10 Mar Rp2.000.000 cocok", token: pv.token });
    expect(res.rows).toHaveLength(1);
    const row = await prisma.payment.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.cashAccountId).toBe(fx.bankAcctId);
    const log = await prisma.paymentAccountCheck.findFirstOrThrow({ where: { paymentId: p.id } });
    expect(log).toMatchObject({ kind: "ALLOCATE", accountId: fx.bankAcctId });
    expect(log.reason).toMatch(/Mandiri/);
    expect(log.evidence).toMatchObject({ impact: { accountBalanceDelta: 2_000_000 } });
    const au = await prisma.auditLog.findFirstOrThrow({ where: { action: "payment.allocate" } });
    expect(au.after).toMatchObject({ accountId: fx.bankAcctId, accountBalanceDelta: 2_000_000 });
    expect(await balance(fx.bankAcctId)).toBe(bal0 + 2_000_000);
    expect(await gl("1-1450")).toBe(un0 - 2_000_000);
    expect(await gl("4-1100")).toBe(rev0); // pendapatan tidak berubah: nilai sudah dibukukan, hanya sisi kas yang berpindah
    expect((await item(p.id)).flags).not.toContain("NO_ACCOUNT");
    const r = reconcile();
    expect(r.code, r.text).toBe(0);
  });

  it("pasangan: pembayaran + pembaliknya yang sama-sama tanpa akun dikaitkan BERSAMA (pembalik mengikuti akun aslinya), netto saldo 0, dua jejak", async () => {
    await setup();
    const inv = await invoice("Pasangan");
    const p = await pay(inv.id, fx.bankAcctId, 1_200_000, "2026-03-10");
    const rev = await reversePayment(fx.finance, p.id, { reason: "Salah nominal" });
    await sql(`ALTER TABLE payments DISABLE TRIGGER USER`); await sql(`UPDATE payments SET "cashAccountId" = NULL WHERE id IN ('${p.id}', '${rev.id}')`); await sql(`ALTER TABLE payments ENABLE TRIGGER USER`);
    const bal0 = await balance(fx.bankAcctId);
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    expect(pv.rows.map((r) => r.type)).toEqual(["PAYMENT", "REVERSAL"]);
    expect(pv.impact.accountBalanceDelta).toBe(0);
    await allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Pasangan salah nominal; keduanya milik Mandiri", token: pv.token });
    expect((await prisma.payment.findMany({ where: { id: { in: [p.id, rev.id] } } })).every((r) => r.cashAccountId === fx.bankAcctId)).toBe(true);
    expect(await prisma.paymentAccountCheck.count({ where: { kind: "ALLOCATE" } })).toBe(2);
    expect(await balance(fx.bankAcctId)).toBe(bal0);
  });

  it("PENAHAN KERAS tanpa tombol timpa: sebelum saldo awal akun tujuan, akun nonaktif, sudah berakun — parameter 'force' diabaikan; jalur SQL langsung pun ditolak trigger", async () => {
    await setup();
    const inv = await invoice("Tahan");
    const p = await unalloc(inv.id, 2_000_000, "2026-03-10");
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: bniId }); // BNI baru dibuka 9 Nov
    expect(pv.allowed).toBe(false);
    expect(pv.holds.map((h) => h.code)).toEqual(["BEFORE_OPENING"]);
    expect(pv.holds[0]!.message).toMatch(/tidak ada jalur timpa/);
    for (const extra of [{}, { force: true }, { override: true, ignoreHold: true, confirmOpeningDate: true }]) {
      const e = await err(allocatePayment(fx.finance, p.id, { accountId: bniId, reason: "Mencoba memaksa", token: pv.token, ...extra }));
      expect(e?.extra, JSON.stringify(extra)).toMatchObject({ reason: "ALLOCATION_HELD", holds: ["BEFORE_OPENING"] });
    }
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).cashAccountId).toBeNull();
    expect(await prisma.paymentAccountCheck.count()).toBe(0);
    // pagar basis data (service dilewati)
    expect((await dbErr(`INSERT INTO payment_account_checks (id, "paymentId", kind, "accountId", reason, "decidedById") VALUES ('${randomUUID()}', '${p.id}', 'ALLOCATE', '${bniId}', 'Lewat SQL langsung', '${fx.finance.userId}')`))?.message).toMatch(/mendahului saldo awal akun tujuan/);
    // akun nonaktif
    await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`); await sql(`UPDATE cash_accounts SET "isActive" = false, "isDefault" = false WHERE id = '${fx.cashAcctId}'`); await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
    expect((await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.cashAcctId })).holds.map((h) => h.code)).toContain("ACCOUNT_INACTIVE");
    // sudah berakun
    const q = await pay((await invoice("Sudah berakun")).id, fx.bankAcctId, 1_000_000, "2026-03-11");
    expect((await previewPaymentAllocation(fx.finance, q.id, { accountId: fx.bankAcctId })).holds.map((h) => h.code)).toContain("ALREADY_ALLOCATED");
  });

  it("pagar isi-sekali di basis data: tanpa jejak ALLOCATE ditolak; akun berbeda dari jejak ditolak; mengubah akun yang sudah terisi / kolom lain ditolak; jejak append-only", async () => {
    await setup();
    const inv = await invoice("Pagar DB");
    const p = await unalloc(inv.id, 2_000_000, "2026-03-10");
    expect((await dbErr(`UPDATE payments SET "cashAccountId" = '${fx.bankAcctId}' WHERE id = '${p.id}'`))?.message).toMatch(/append-only/); // tanpa jejak
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    await allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Alokasi sah", token: pv.token });
    expect((await dbErr(`UPDATE payments SET "cashAccountId" = '${fx.cashAcctId}' WHERE id = '${p.id}'`))?.message).toMatch(/append-only/); // sudah terisi: tidak dapat dipindah
    expect((await dbErr(`UPDATE payments SET "amount" = 1 WHERE id = '${p.id}'`))?.message).toMatch(/append-only/);
    const u2 = await unalloc((await invoice("Pagar 2")).id, 900_000, "2026-03-12");
    await sql(`INSERT INTO payment_account_checks (id, "paymentId", kind, "accountId", reason, "decidedById") VALUES ('${randomUUID()}', '${u2.id}', 'ALLOCATE', '${fx.bankAcctId}', 'Jejak untuk akun Mandiri', '${fx.finance.userId}')`);
    expect((await dbErr(`UPDATE payments SET "cashAccountId" = '${fx.cashAcctId}' WHERE id = '${u2.id}'`))?.message).toMatch(/append-only/); // akun berbeda dari jejak
    // jejak untuk akun yang benar ada, tetapi kolom LAIN ikut diubah bersamaan dengan pengisian akun → ditolak (hanya akun yang boleh berubah)
    expect((await dbErr(`UPDATE payments SET "cashAccountId" = '${fx.bankAcctId}', "amount" = 1 WHERE id = '${u2.id}'`))?.message).toMatch(/append-only/);
    expect((await dbErr(`UPDATE payments SET "cashAccountId" = '${fx.bankAcctId}', "paymentDate" = '2020-01-01' WHERE id = '${u2.id}'`))?.message).toMatch(/append-only/);
    expect((await dbErr(`UPDATE payments SET "cashAccountId" = '${fx.bankAcctId}', "reference" = 'DIUBAH' WHERE id = '${u2.id}'`))?.message).toMatch(/append-only/);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: u2.id } })).cashAccountId).toBeNull(); // tidak ada yang berubah
    expect(await dbErr(`UPDATE payments SET "cashAccountId" = '${fx.bankAcctId}' WHERE id = '${u2.id}'`)).toBeNull(); // hanya akun (dengan jejak yang cocok) → sah
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: u2.id } })).cashAccountId).toBe(fx.bankAcctId);
    const lg = await prisma.paymentAccountCheck.findFirstOrThrow({ where: { paymentId: p.id } });
    expect(await dbErr(`UPDATE payment_account_checks SET reason = 'diubah diam-diam' WHERE id = '${lg.id}'`)).not.toBeNull();
    expect(await dbErr(`DELETE FROM payment_account_checks WHERE id = '${lg.id}'`)).not.toBeNull();
    expect((await dbErr(`INSERT INTO payment_account_checks (id, "paymentId", kind, "accountId", reason, "decidedById") VALUES ('${randomUUID()}', '${p.id}', 'ALLOCATE', '${fx.bankAcctId}', 'Dobel alokasi', '${fx.finance.userId}')`))?.message).toMatch(/sudah berakun/);
  });

  it("periode TERTUTUP menahan (nilai akan berpindah dari 1-1450 ke kas); pratinjau lama kedaluwarsa bila periode ditutup sesudahnya", async () => {
    await setup();
    const inv = await invoice("Periode");
    const p = await unalloc(inv.id, 2_000_000, "2026-01-20");
    const pvOpen = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    expect(pvOpen.allowed).toBe(true);
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 1 });
    await closePeriod(fx.finance, { year: 2026, month: 1, acknowledge: list.checks.filter((c) => !c.ok).map((c) => c.id), note: "Tutup Januari (uji)" });
    const stale = await err(allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Pratinjau sebelum periode ditutup", token: pvOpen.token }));
    expect(stale?.extra).toMatchObject({ reason: "ALLOCATION_HELD", holds: ["PERIOD_CLOSED"] }); // pemeriksaan ulang di server: periode sudah ditutup
    expect((await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId })).holds[0]!.message).toMatch(/Buku sudah ditutup/);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).cashAccountId).toBeNull();
  });

  it("rekonsiliasi FINAL menahan bila akhir periodenya ≥ tanggal pembayaran — juga untuk periode yang MULAI sesudah tanggal itu", async () => {
    await setup();
    const inv = await invoice("Rekon final");
    const p = await unalloc(inv.id, 2_000_000, "2026-03-10");
    const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: "2026-04-01", periodEnd: "2026-04-30", openingBalance: 10_000_000, closingBalance: 10_000_000, label: "Mandiri April", lines: [] });
    await finalizeStatement(fx.finance, st.id);
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    expect(pv.holds.map((h) => h.code)).toEqual(["RECON_FINAL"]);
    expect(pv.holds[0]!.message).toMatch(/2026-04-01 s\.d\. 2026-04-30/);
    expect((await err(allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Mencoba setelah rekonsiliasi final", token: pv.token })))?.extra).toMatchObject({ reason: "ALLOCATION_HELD", holds: ["RECON_FINAL"] });
    // akun lain yang rekonsiliasinya belum final tidak tertahan
    expect((await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.cashAcctId })).allowed).toBe(true);
  });

  it("peringatan yang mensyaratkan: tepat pada saldo awal → konfirmasi; mungkin ganda → alasan 'bukan ganda' (jejak CONFIRM_NOT_DUPLICATE ikut dibuat)", async () => {
    await setup();
    const inv = await invoice("Tepat saldo awal");
    const p = await unalloc(inv.id, 1_111_000, "2026-11-09", bniId);
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: bniId });
    expect(pv.warnings.map((w) => w.code)).toContain("AT_OPENING");
    const e = await err(allocatePayment(fx.finance, p.id, { accountId: bniId, reason: "Mutasi BNI 9 Nov", token: pv.token }));
    expect(e?.extra).toMatchObject({ reason: "OPENING_DATE_CONFIRM_REQUIRED" });
    await allocatePayment(fx.finance, p.id, { accountId: bniId, reason: "Saldo awal BNI belum memuat transaksi 9 Nov (rekening koran)", token: pv.token, confirmOpeningDate: true });
    // ganda
    const inv2 = await invoice("Mungkin ganda");
    const q = await unalloc(inv2.id, 5_000_000, "2026-03-17");
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-03-18", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 5_000_000, description: "Setoran 5jt", proofFileId: await makeProof(fx.finance) });
    const pv2 = await previewPaymentAllocation(fx.finance, q.id, { accountId: fx.bankAcctId });
    expect(pv2.warnings.find((w) => w.code === "POSSIBLE_DUPLICATE")).toMatchObject({ requires: "notDuplicateReason" });
    expect((await err(allocatePayment(fx.finance, q.id, { accountId: fx.bankAcctId, reason: "Alokasi", token: pv2.token })))?.code).toBe("VALIDATION");
    await allocatePayment(fx.finance, q.id, { accountId: fx.bankAcctId, reason: "Alokasi ke Mandiri", token: pv2.token, notDuplicateReason: "Setoran 5jt itu pembayaran program lain (mutasi bank berbeda)" });
    expect((await prisma.paymentAccountCheck.findMany({ where: { paymentId: q.id }, orderBy: { seq: "asc" } })).map((c) => c.kind)).toEqual(["ALLOCATE", "CONFIRM_NOT_DUPLICATE"]);
  });

  it("pratinjau KEDALUWARSA bila bukti berubah sejak dilihat (mis. rekening koran baru diimpor); pratinjau baru berlaku", async () => {
    await setup();
    const inv = await invoice("Stale");
    const p = await unalloc(inv.id, 2_000_000, "2026-03-10");
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: "2026-03-01", periodEnd: "2026-03-31", openingBalance: 10_000_000, closingBalance: 12_000_000, label: "Mandiri Maret", lines: [{ txDate: "2026-03-10", description: "TRF TERIMA", reference: null, amount: 2_000_000 }] });
    const e = await err(allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Memakai pratinjau lama", token: pv.token }));
    expect(e?.extra).toMatchObject({ reason: "PREVIEW_STALE" });
    const fresh = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    expect(fresh.token).not.toBe(pv.token);
    expect(fresh.warnings.map((w) => w.code)).toContain("BANK_EVIDENCE");
    await allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Mutasi 10 Mar cocok", token: fresh.token });
  });

  it("balapan: dua pengaitan serentak ke akun berbeda → tepat satu berhasil, satu jejak; yang kalah ditolak jelas", async () => {
    await setup();
    const inv = await invoice("Balapan");
    const p = await unalloc(inv.id, 2_000_000, "2026-03-10");
    const [a, b] = await Promise.all([fx.bankAcctId, fx.cashAcctId].map(async (acc) => {
      const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: acc });
      return allocatePayment(fx.finance, p.id, { accountId: acc, reason: `Balapan ke ${acc.slice(0, 4)}`, token: pv.token }).then(() => "ok", (e: unknown) => e as AppError);
    }));
    const results = [a, b];
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    const loser = results.find((r) => r !== "ok") as AppError;
    expect(["CONFLICT", "VALIDATION"]).toContain(loser.code);
    expect(await prisma.paymentAccountCheck.count({ where: { kind: "ALLOCATE" } })).toBe(1);
  });

  it("hanya Finance Manager/Admin yang mengaitkan atau mengonfirmasi; staf ditolak", async () => {
    await setup();
    const inv = await invoice("Izin");
    const p = await unalloc(inv.id, 2_000_000, "2026-03-10");
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    expect((await err(allocatePayment(fx.staff, p.id, { accountId: fx.bankAcctId, reason: "Uji izin staf", token: pv.token })))?.code).toBe("FORBIDDEN");
    expect((await err(confirmPaymentCheck(fx.staff, p.id, { kind: "CONFIRM_NOT_DUPLICATE", reason: "Uji izin staf" })))?.code).toBe("FORBIDDEN");
    expect(await prisma.paymentAccountCheck.count()).toBe(0);
  });
});

describe("KONFIRMASI (tidak mengubah angka)", () => {
  it("rekening, 'sudah termasuk saldo awal', 'saldo awal belum memuatnya', 'bukan ganda': menutup butir tanpa menggeser saldo/laporan; berlaku hanya bila bendera ada; tidak ganda", async () => {
    await setup();
    const iB = await invoice("Konfirmasi B"), iD = await invoice("Konfirmasi D"), iE = await invoice("Konfirmasi E"), iH = await invoice("Konfirmasi H");
    const B = await pay(iB.id, fx.bankAcctId, 1_000_000, "2026-03-11", { method: "Tunai" });
    const D = await pay(iD.id, bniId, 4_000_000, "2026-11-09"); await shift(D.id, "2026-11-06");
    const E = await pay(iE.id, bniId, 1_111_000, "2026-11-09");
    const H = await pay(iH.id, fx.bankAcctId, 5_000_000, "2026-03-17");
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-03-18", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 5_000_000, description: "Setoran 5jt", proofFileId: await makeProof(fx.finance) });
    expect((await checks()).summary.open).toBe(4);
    const snapshot = async () => JSON.stringify([await balance(fx.bankAcctId), await balance(bniId), await gl("1-1450"), await gl("4-1100"), await prisma.payment.count()]);
    const before = await snapshot();
    await confirmPaymentCheck(fx.finance, B.id, { kind: "CONFIRM_ACCOUNT", reason: "Uang tunai disetor ke bank; slip setoran diperiksa" });
    await confirmPaymentCheck(fx.finance, D.id, { kind: "CONFIRM_IN_OPENING", reason: "Saldo awal BNI per rekening koran 9 Nov sudah memuat uang ini" });
    await confirmPaymentCheck(fx.finance, E.id, { kind: "CONFIRM_OPENING_EXCLUDES", reason: "Saldo awal BNI per akhir 8 Nov; uang masuk 9 Nov" });
    await confirmPaymentCheck(fx.finance, H.id, { kind: "CONFIRM_NOT_DUPLICATE", reason: "Setoran 5jt itu program lain" });
    expect(await snapshot()).toBe(before); // tidak ada angka yang bergeser
    expect((await checks()).summary.open).toBe(0);
    expect((await item(B.id)).accountProof).toBe("CONFIRMED");
    expect((await err(confirmPaymentCheck(fx.finance, B.id, { kind: "CONFIRM_ACCOUNT", reason: "Dobel konfirmasi" })))?.extra).toMatchObject({ reason: "CHECK_ALREADY_CONFIRMED" });
    expect((await err(confirmPaymentCheck(fx.finance, D.id, { kind: "CONFIRM_OPENING_EXCLUDES", reason: "Salah jenis konfirmasi" })))?.extra).toMatchObject({ reason: "CHECK_NOT_APPLICABLE" });
    expect((await err(confirmPaymentCheck(fx.finance, B.id, { kind: "CONFIRM_NOT_DUPLICATE", reason: "Tidak ada dugaan ganda" })))?.extra).toMatchObject({ reason: "CHECK_NOT_APPLICABLE" });
    expect((await err(confirmPaymentCheck(fx.finance, B.id, { kind: "CONFIRM_ACCOUNT", reason: "x" })))?.code).toBe("VALIDATION");
    expect(await prisma.paymentAccountCheck.count()).toBe(4);
  });
});

describe("PEMERIKSAAN DP — kasus invoice 01151: rekening yang benar-benar menerima & apakah sudah termasuk saldo awal", () => {
  it("DP bertanggal SEBELUM saldo awal rekeningnya: \"sebelum saldo awal — perlu pemeriksaan\" (BUKAN langsung \"sudah termasuk\"), tidak dibalik/dicatat ulang otomatis; \"sudah termasuk\" baru setelah Finance mengonfirmasi; mutasi bank di akun lain ditunjukkan sebagai petunjuk rekening", async () => {
    await setup();
    // invoice dengan DP 5jt diterbitkan (DP dibukukan dari rincian draft); data lama: tanggal DP digeser ke 7 Nov (BNI baru dibuka 9 Nov)
    const inv = await invoice("Invoice 01151", { invoiceDate: "2026-11-06", transport: 5_500_000, downPayment: 5_000_000, dpReceivedDate: "2026-11-09", dpCashAccountId: bniId, dpMethod: "Transfer", dpReference: "DP-01151", dpOpeningConfirmed: true });
    const dp = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id, isDownPayment: true } });
    await shift(dp.id, "2026-11-07");
    await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: "2026-11-01", periodEnd: "2026-11-12", openingBalance: 10_000_000, closingBalance: 15_000_000, label: "Mandiri Nov", lines: [{ txDate: "2026-11-07", description: "TRF DP INVOICE 01151", reference: "DP-01151", amount: 5_000_000 }] });
    const before = await prisma.payment.count();
    const out = (await checkInvoiceDp(prisma, inv.number!))!;
    expect(out).toMatchObject({ dpAmount: 5_000_000 });
    const p = out.payments[0]!;
    expect(p).toMatchObject({ accountName: "Bank BNI", openingRelation: "BEFORE", countedInBooks: false, reversed: false, bookEffect: "SKIPPED_BEFORE_OPENING", confirmedInOpening: null });
    // belum ada konfirmasi Finance → HANYA "perlu pemeriksaan"; tidak boleh sudah menyatakan "sudah termasuk saldo awal" sebagai kesimpulan
    expect(p.conclusion).toMatch(/sebelum saldo awal.*PERLU PEMERIKSAAN/is);
    expect(p.conclusion).toMatch(/BELUM terbukti/);
    expect(p.conclusion).toMatch(/Jangan dibalik atau dicatat ulang otomatis/);
    expect(p.conclusion).not.toMatch(/DIKONFIRMASI/);
    expect(p.conclusion).not.toMatch(/DP ini sudah termasuk saldo awal|tidak perlu dicatat kembali/i);
    expect(p.bankLines.map((l) => l.accountName)).toContain("Bank Mandiri"); // mutasi bernominal sama justru di akun lain → periksa rekening yang benar-benar menerima
    expect(out.notes.join(" ")).toMatch(/akun lain \(Bank Mandiri\)/);
    expect(out.declaredAtDraft).toMatchObject({ accountName: "Bank BNI", date: "2026-11-09" });
    expect(out.notes.join(" ")).toMatch(/berbeda dari pembayaran DP yang tercatat/); // draft 9 Nov vs pembayaran 7 Nov
    expect(await prisma.payment.count()).toBe(before); // pemeriksaan HANYA-BACA: tidak mencatat uang masuk baru
    const text = audit("--invoice", inv.number!);
    expect(text).toContain("PEMERIKSAAN DP");
    expect(text).toContain("DP SEBELUM saldo awal — PERLU PEMERIKSAAN");
    expect(text).toContain("Jangan dibalik atau dicatat ulang otomatis");
    expect(text).not.toMatch(/DIKONFIRMASI Finance/);
    expect(await prisma.payment.count()).toBe(before);
    // DP ini berakun (BNI) dan bertanggal sebelum saldo awal → butir 'sebelum saldo awal' dapat dikonfirmasi dengan bukti
    expect((await item(dp.id)).open).toContain("OPENING");
    await confirmPaymentCheck(fx.finance, dp.id, { kind: "CONFIRM_IN_OPENING", reason: "Per rekening koran BNI saldo awal 9 Nov sudah memuat DP 7 Nov" });
    expect((await item(dp.id)).open).not.toContain("OPENING");
    // SESUDAH konfirmasi Finance (rekening + bukti): barulah dinyatakan "sudah termasuk saldo awal", dengan nama pengonfirmasi & alasan; angka & jumlah baris tidak berubah
    const after = (await checkInvoiceDp(prisma, inv.number!))!.payments[0]!;
    expect(after.confirmedInOpening).toMatchObject({ reason: "Per rekening koran BNI saldo awal 9 Nov sudah memuat DP 7 Nov" });
    expect(after.conclusion).toMatch(/DIKONFIRMASI Finance.*sudah termasuk saldo awal rekening itu/s);
    expect(after).toMatchObject({ bookEffect: "SKIPPED_BEFORE_OPENING", countedInBooks: false });
    expect(audit("--invoice", inv.number!)).toContain("DIKONFIRMASI Finance");
    expect(await prisma.payment.count()).toBe(before);
  });

  it("DP tanpa akun: pengaitan ke akun yang sah dimungkinkan, ke rekening yang saldo awalnya sesudah tanggal DP DITAHAN; tidak ada tombol 'catat ulang sebagai uang masuk'", async () => {
    await setup();
    const inv = await invoice("Invoice DP tanpa akun", { invoiceDate: "2026-11-06", downPayment: 3_000_000, dpReceivedDate: "2026-11-09", dpCashAccountId: bniId, dpMethod: "Transfer", dpOpeningConfirmed: true });
    const dp = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id, isDownPayment: true } });
    await sql(`ALTER TABLE payments DISABLE TRIGGER USER`); await sql(`UPDATE payments SET "cashAccountId" = NULL, "paymentDate" = '2026-11-07' WHERE id = '${dp.id}'`); await sql(`ALTER TABLE payments ENABLE TRIGGER USER`);
    const out = (await checkInvoiceDp(prisma, inv.number!))!;
    expect(out.payments[0]!.conclusion).toMatch(/BELUM berakun/);
    // belum berakun ≠ dilewati buku: DP ini TETAP masuk buku besar lewat akun penampung 1-1450 (dihitung pendapatan), hanya belum di saldo rekening mana pun
    expect(out.payments[0]!).toMatchObject({ bookEffect: "UNALLOCATED_ONLY", countedInBooks: true });
    expect(out.payments[0]!.conclusion).toMatch(/akun penampung 1-1450/);
    expect(out.payments[0]!.conclusion).toMatch(/Jangan dibalik atau dicatat ulang otomatis/);
    expect((await previewPaymentAllocation(fx.finance, dp.id, { accountId: bniId })).holds.map((h) => h.code)).toEqual(["BEFORE_OPENING"]);
    const pv = await previewPaymentAllocation(fx.finance, dp.id, { accountId: fx.bankAcctId });
    expect(pv.allowed).toBe(true);
    expect(JSON.stringify(out)).not.toMatch(/catat ulang sebagai uang masuk"|recordPayment/i);
  });
});

describe("db:reconcile mengenali pelanggaran pengaitan", () => {
  it("akun pada baris pembayaran ≠ jejak ALLOCATE (dirusak lewat SQL) → terdeteksi", async () => {
    await setup();
    const inv = await invoice("Reconcile");
    const p = await unalloc(inv.id, 2_000_000, "2026-03-10");
    const pv = await previewPaymentAllocation(fx.finance, p.id, { accountId: fx.bankAcctId });
    await allocatePayment(fx.finance, p.id, { accountId: fx.bankAcctId, reason: "Alokasi sah untuk uji reconcile", token: pv.token });
    expect(reconcile().code).toBe(0);
    await sql(`ALTER TABLE payments DISABLE TRIGGER USER`); await sql(`UPDATE payments SET "cashAccountId" = '${fx.cashAcctId}' WHERE id = '${p.id}'`); await sql(`ALTER TABLE payments ENABLE TRIGGER USER`);
    const r = reconcile();
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/alokasi akun: akun pada baris pembayaran ≠ akun pada jejak ALLOCATE/);
  });
});

describe("pagar BASIS DATA untuk jejak pemeriksaan (SQL langsung, service dilewati)", () => {
  it("konfirmasi hanya sah bila syaratnya benar; alokasi pembalik mengikuti akun aslinya; refund bukan objek alokasi; alasan & akun wajib", async () => {
    await setup();
    const ins = (paymentId: string, kind: string, accountId: string | null, reason = "Jejak uji pagar DB") =>
      dbErr(`INSERT INTO payment_account_checks (id, "paymentId", kind, "accountId", reason, "decidedById") VALUES ('${randomUUID()}', '${paymentId}', '${kind}', ${accountId ? `'${accountId}'` : "NULL"}, '${reason}', '${fx.finance.userId}')`);
    const iA = await invoice("Pagar A"), iB = await invoice("Pagar B"), iC = await invoice("Pagar C");
    const unl = await unalloc(iA.id, 1_000_000, "2026-03-10");
    const acc = await pay(iB.id, fx.bankAcctId, 2_000_000, "2026-03-11"); // berakun, bertanggal sesudah saldo awal akunnya (bukan pada tanggal saldo awal)
    // konfirmasi
    expect((await ins(unl.id, "CONFIRM_ACCOUNT", fx.bankAcctId))?.message).toMatch(/belum berakun: alokasikan dulu/);
    expect((await ins(acc.id, "CONFIRM_ACCOUNT", fx.cashAcctId))?.message).toMatch(/harus menyebut akun yang tercatat/);
    expect((await ins(acc.id, "CONFIRM_IN_OPENING", null))?.message).toMatch(/tidak mendahului saldo awal/);
    expect((await ins(acc.id, "CONFIRM_OPENING_EXCLUDES", null))?.message).toMatch(/tidak tepat pada tanggal saldo awal/);
    expect(await ins(acc.id, "CONFIRM_ACCOUNT", fx.bankAcctId)).toBeNull(); // sah
    // konfirmasi pada baris pembalik ditolak; alokasi pembalik harus searah dengan pembayaran asalnya; refund bukan objek alokasi
    const pc = await pay(iC.id, fx.bankAcctId, 3_000_000, "2026-03-12");
    const rev = await reversePayment(fx.finance, pc.id, { reason: "Salah nominal" });
    expect((await ins(rev.id, "CONFIRM_NOT_DUPLICATE", null))?.message).toMatch(/Konfirmasi hanya untuk baris pembayaran/);
    const iD = await invoice("Pagar D");
    const pd = await pay(iD.id, fx.bankAcctId, 800_000, "2026-03-13");
    const rd = await reversePayment(fx.finance, pd.id, { reason: "Salah" });
    await sql(`ALTER TABLE payments DISABLE TRIGGER USER`); await sql(`UPDATE payments SET "cashAccountId" = NULL WHERE id = '${rd.id}'`); await sql(`ALTER TABLE payments ENABLE TRIGGER USER`);
    expect((await ins(rd.id, "ALLOCATE", fx.cashAcctId))?.message).toMatch(/Pembalik harus memakai akun yang sama/);
    const iE = await invoice("Pagar E");
    const pe = await pay(iE.id, fx.bankAcctId, 900_000, "2026-03-14");
    const rf = await refundPayment(fx.finance, pe.id, { amount: 100_000, refundDate: "2026-03-20", method: "Transfer", cashAccountId: fx.bankAcctId, reason: "Uji pagar refund", requestKey: randomUUID() });
    expect((await ins(rf.id, "ALLOCATE", fx.bankAcctId))?.message).toMatch(/Alokasi hanya untuk pembayaran atau pembaliknya/);
    // akun tujuan nonaktif / tidak ada → jejak ALLOCATE ditolak oleh trigger (pagar terakhir walau service dilewati)
    await sql(`ALTER TABLE cash_accounts DISABLE TRIGGER USER`); await sql(`UPDATE cash_accounts SET "isActive" = false, "isDefault" = false WHERE id = '${fx.cashAcctId}'`); await sql(`ALTER TABLE cash_accounts ENABLE TRIGGER USER`);
    expect((await ins(unl.id, "ALLOCATE", fx.cashAcctId))?.message).toMatch(/tidak ditemukan atau tidak aktif/);
    expect((await ins(unl.id, "ALLOCATE", randomUUID()))?.message).toMatch(/tidak ditemukan atau tidak aktif/);
    // alasan minimal 5 karakter, ALLOCATE wajib menyebut akun
    expect(await ins(unl.id, "ALLOCATE", fx.bankAcctId, "abc")).not.toBeNull();
    expect(await ins(unl.id, "ALLOCATE", null)).not.toBeNull();
    expect(await prisma.paymentAccountCheck.count({ where: { paymentId: unl.id } })).toBe(0);
  });
});
