import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, makeProof, type Fixtures } from "../helpers/db";
import { createDraft, getInvoice, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { createCashAccount } from "@/server/services/cash-accounts";
import { createEntry } from "@/server/services/cash-entries";
import { createCoaAccount } from "@/server/services/finance-coa";
import { loadStmtData } from "@/server/services/finance-data";
import { accountBalance } from "@/lib/accounting/statements";
import { computeCashTieOut, getAccountLedger, getCashFlow, getFinanceWarnings, getIncomeStatement } from "@/server/services/finance-statements";
import { getGlIncomeStatement, getTrialBalance } from "@/server/services/finance-ledger";
import { autoMatchStatement, createStatement, finalizeStatement, getStatementWorkspace } from "@/server/services/bank-reconciliation";
import { decideReversal, listReversalReviews } from "@/server/services/reversal-review";
import { AppError } from "@/server/errors";
import { todayIso } from "@/lib/format";

/**
 * KASUS INVOICE 01151 (data riil): pembayaran salah tanggal 8 Nov berada SEBELUM saldo awal BNI (9 Nov) sehingga dilewati buku, tetapi pembaliknya (11 Nov) tetap dihitung →
 * uang keluar tanpa pasangan; penerimaan nyata Rp19.500.000 pada 9 Nov tidak menambah saldo bersih BNI. Rangkaian tanggal 8–12 Nov dibangun ulang pada salinan DB uji dan
 * saldo buku TIAP TANGGAL dibandingkan dengan saldo menurut mutasi bank.
 *
 * Disertai pembalikan yang berkaitan dengan UANG NYATA (pengembalian dana Rp4.000.000 pada 11 Nov atas penerimaan sebelum saldo awal) — pembuktian bahwa TIDAK ada aturan
 * umum "semua pembalikan setelah saldo awal diabaikan": yang itu harus tetap dihitung agar saldo buku = bank.
 */
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const TODAY = todayIso("Asia/Jakarta"); // pembalik yang dibuat lewat aplikasi bertanggal hari ini
const DAYS = ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12"] as const;
/** Saldo BNI menurut mutasi bank per akhir hari (saldo awal 10.000.000 pada 9 Nov). */
const BANK: Record<string, number> = { "2026-11-09": 29_500_000, "2026-11-10": 31_250_000, "2026-11-11": 27_250_000, "2026-11-12": 29_250_000 };
const BANK_LINES = [
  { txDate: "2026-11-09", description: "TRF CV BIMA SATRIA JAYA INV 01151", reference: "TRF-01151", amount: 19_500_000 },
  { txDate: "2026-11-10", description: "TRF DITERIMA PELANGGAN", reference: "TRF-02", amount: 3_000_000 },
  { txDate: "2026-11-10", description: "BIAYA ADMINISTRASI", reference: null, amount: -1_250_000 },
  { txDate: "2026-11-11", description: "PENGEMBALIAN DANA KE PELANGGAN", reference: "RTN-9", amount: -4_000_000 },
  { txDate: "2026-11-12", description: "TRF DITERIMA PELANGGAN", reference: "TRF-05", amount: 2_000_000 },
];

let fx: Fixtures;
let bniId = "";
let ids = { p1: "", r1: "", p2: "", p3: "", p6: "", r6: "", p4: "", r4: "", p5: "", inv01151: "" };
beforeEach(async () => { await resetDb(); fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" }); await build(); });
afterAll(async () => { await prisma.$disconnect(); });

const invoice = async (note: string, o: Record<string, unknown> = {}) =>
  issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-11-02", paymentTermDays: 30, lines: [{ ...demiChefInput(fx).lines[0]!, description: note }], ...o }))).id);
const pay = (invoiceId: string, accountId: string, amount: number, date: string, reference: string) =>
  recordPayment(fx.finance, { invoiceId, cashAccountId: accountId, method: "Transfer", amount, paymentDate: date, reference, confirmOpeningDate: true, requestKey: randomUUID() });
/** Keadaan DATA LAMA: tanggal baris digeser lewat SQL (aplikasi kini menolak pembayaran sebelum saldo awal; pembalik selalu bertanggal hari pencatatan). */
const shift = async (id: string, date: string) => {
  await sql(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try { await sql(`UPDATE payments SET "paymentDate" = '${date}' WHERE id = '${id}'`); } finally { await sql(`ALTER TABLE payments ENABLE TRIGGER USER`); }
};

async function build() {
  const coa = await createCoaAccount(fx.admin, { code: "1-1120", name: "Bank BNI", type: "ASET", section: "OPERASI", manualEntry: false });
  bniId = (await createCashAccount(fx.admin, { name: "Bank BNI", kind: "BANK", coaAccountId: coa.id, openingBalance: 10_000_000, openingDate: "2026-11-09" })).id;
  // Invoice 01151 Rp19.500.000 (14jt program + transport 5,5jt)
  const i1 = await invoice("Invoice 01151", { invoiceDate: "2026-11-06", transport: 5_500_000 });
  expect(i1.amounts.total).toBe(19_500_000);
  ids.inv01151 = i1.id;
  // 1) pembayaran SALAH TANGGAL 8 Nov (sebelum saldo awal BNI 9 Nov) → dibalik 11 Nov
  const p1 = await pay(i1.id, bniId, 19_500_000, "2026-11-09", "SALAH-TGL");
  const r1 = await reversePayment(fx.finance, p1.id, { reason: "Salah tanggal: uang masuk 9 Nov" });
  await shift(p1.id, "2026-11-08"); await shift(r1.id, "2026-11-11");
  // 2) pembayaran pengganti = penerimaan NYATA 9 Nov
  const p2 = await pay(i1.id, bniId, 19_500_000, "2026-11-09", "TRF-01151");
  // 3) penerimaan lain 10 Nov + biaya admin bank 10 Nov
  const i2 = await invoice("Invoice 2");
  const p3 = await pay(i2.id, bniId, 3_000_000, "2026-11-10", "TRF-02");
  await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-11-10", cashAccountId: bniId, counterAccountId: fx.coa["6-1300"], amount: 1_250_000, description: "Biaya administrasi bank", proofFileId: await makeProof(fx.finance) });
  // 4) UANG NYATA: Rp4.000.000 diterima 5 Nov (sebelum saldo awal → termasuk saldo awal bank), dikembalikan ke pelanggan lewat bank 11 Nov, dicatat sebagai PEMBALIKAN
  const i3 = await invoice("Invoice 3");
  const p6 = await pay(i3.id, bniId, 4_000_000, "2026-11-09", "TRF-LAMA");
  const r6 = await reversePayment(fx.finance, p6.id, { reason: "Dana dikembalikan ke pelanggan" });
  await shift(p6.id, "2026-11-05"); await shift(r6.id, "2026-11-11");
  // 5) koreksi biasa (yang DIHITUNG dengan benar): salah akun, dibalik & dicatat ulang di hari yang sama 12 Nov
  const i4 = await invoice("Invoice 4");
  const p4 = await pay(i4.id, fx.bankAcctId, 2_000_000, "2026-11-12", "SALAH-AKUN");
  const r4 = await reversePayment(fx.finance, p4.id, { reason: "Salah akun" });
  await shift(r4.id, "2026-11-12");
  const p5 = await pay(i4.id, bniId, 2_000_000, "2026-11-12", "TRF-05");
  ids = { ...ids, p1: p1.id, r1: r1.id, p2: p2.id, p3: p3.id, p6: p6.id, r6: r6.id, p4: p4.id, r4: r4.id, p5: p5.id };
}

const bookBalance = async (d: string) => { const data = await loadStmtData(d); return accountBalance(data.accounts.find((a) => a.id === bniId)!, data, d); };
const glBalance = async (d: string) => (await getTrialBalance(fx.finance, { to: d })).rows.find((r) => r.code === "1-1120")?.net ?? 0;
const ledgerClosing = async (d: string) => (await getAccountLedger(fx.finance, { accountId: bniId, from: "2026-11-09", to: d })).closing;
const decide = (id: string, kind: "RECORDING_ERROR" | "MONEY_MOVED", reason = "Dibuktikan dari mutasi bank") => decideReversal(fx.finance, id, { kind, reason });
const statement = async () => {
  const st = await createStatement(fx.finance, { cashAccountId: bniId, periodStart: "2026-11-09", periodEnd: "2026-11-12", openingBalance: 10_000_000, closingBalance: 29_250_000, label: "BNI 9-12 Nov", lines: BANK_LINES });
  await autoMatchStatement(fx.finance, st.id);
  return st;
};

describe("SEBELUM keputusan: perilaku lama dipertahankan (tidak ada angka yang berubah diam-diam) tetapi ditandai", () => {
  it("saldo buku BNI per tanggal vs bank: cocok 9–10 Nov, KURANG Rp19.500.000 sejak pembalik 11 Nov dihitung (kasus 01151)", async () => {
    expect(await bookBalance("2026-11-08")).toBe(0); // akun belum berlaku; pembayaran 8 Nov dilewati
    expect(await bookBalance("2026-11-09")).toBe(BANK["2026-11-09"]);
    expect(await bookBalance("2026-11-10")).toBe(BANK["2026-11-10"]);
    expect(await bookBalance("2026-11-11")).toBe(BANK["2026-11-11"]! - 19_500_000); // ← pembalik R1 dihitung tanpa pasangan
    expect(await bookBalance("2026-11-12")).toBe(BANK["2026-11-12"]! - 19_500_000);
    expect(await glBalance("2026-11-12")).toBe(BANK["2026-11-12"]! - 19_500_000);
  });

  it("pembalik yang pembayaran aslinya dilewati ditandai 'perlu klasifikasi' (peringatan Kas & Bank, daftar tinjauan) — tanpa mengubah satu pun angka", async () => {
    const w = await getFinanceWarnings(fx.finance);
    expect(w.unreviewedReversals).toBe(2); // R1 (salah catat) dan R6 (uang nyata): sistem tidak menebak
    const list = await listReversalReviews(fx.finance, { status: "PENDING" });
    expect(list.map((x) => x.reversalId).sort()).toEqual([ids.r1, ids.r6].sort());
    const r1 = list.find((x) => x.reversalId === ids.r1)!;
    expect(r1).toMatchObject({ accountName: "Bank BNI", openingDate: "2026-11-09", decision: null, excluded: false, matchedToBank: null });
    expect(r1.original).toMatchObject({ date: "2026-11-08", amount: 19_500_000 });
    expect(r1.reversal).toMatchObject({ date: "2026-11-11", amount: -19_500_000 });
    expect(r1.impactIfRecordingError).toEqual({ cash: 19_500_000, revenue: 19_500_000, vat: 0, withholding: 0 });
    expect(r1.replacements.map((x) => x.amount)).toContain(19_500_000); // pembayaran pengganti (kandidat)
    expect(r1.suggestion?.kind).toBe("RECORDING_ERROR"); // saran saja — tidak pernah diterapkan otomatis (angka di atas tidak berubah)
    expect(list.find((x) => x.reversalId === ids.r6)!.suggestion).toBeNull(); // tanpa pengganti & tanpa mutasi: sistem tidak menebak
    // pembalik yang aslinya DIHITUNG buku (R4) tidak pernah masuk daftar
    expect(list.some((x) => x.reversalId === ids.r4)).toBe(false);
  });

  it("rekonsiliasi: pembalik R1 tampak sebagai 'transaksi beredar' abadi (−19,5jt) tanpa mutasi bank; R6 tercocok ke pengembalian dana", async () => {
    const st = await statement();
    const ws = await getStatementWorkspace(fx.finance, st.id);
    expect(ws.outstanding.map((o) => o.amount)).toEqual([-19_500_000]);
    expect(ws.summary.bookBalance).toBe(29_250_000 - 19_500_000);
  });
});

describe("alat diagnosa db:diagnose-reversals (HANYA-BACA) untuk salinan data riil", () => {
  it("membandingkan mutasi buku vs CSV bank per tanggal: menunjuk 11 Nov sebagai awal penyimpangan dan pembalik 19,5jt sebagai KANDIDAT; tidak mengubah data", async () => {
    const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
    const csv = `Tanggal;Keterangan;Referensi;Debet;Kredit\n${BANK_LINES.map((l) => `${dmy(l.txDate)};${l.description};${l.reference ?? ""};${l.amount < 0 ? -l.amount : ""};${l.amount > 0 ? l.amount : ""}`).join("\n")}\n`;
    const f = path.join(mkdtempSync(path.join(tmpdir(), "diag-")), "bni.csv");
    writeFileSync(f, csv);
    const fp = async () => JSON.stringify(await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n, md5(coalesce(string_agg(p::text, '|' ORDER BY p.id), '')) AS h FROM payments p`));
    const before = await fp();
    const text = execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/diagnose-reversals.ts", "--account", "BNI", "--from", "2026-11-09", "--to", "2026-11-12", "--bank", f], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8" });
    expect(await fp()).toBe(before);
    expect(text).toContain("Pembalikan atas pembayaran bertanggal SEBELUM saldo awal akunnya (asli dilewati buku, pembalik dihitung): 2");
    expect(text).toMatch(/Menyimpang sejak 2026-11-11/);
    expect(text).toMatch(/kandidat penyebab: pembalik 2026-11-11 -Rp19\.500\.000 atas invoice/);
    expect(text).toMatch(/petunjuk: salah catat/); // R1: pengganti bernominal sama, tanpa mutasi bank
    expect(text).toContain("HANYA-BACA");
    // setelah keputusan: tidak ada lagi penyimpangan
    await decide(ids.r1, "RECORDING_ERROR"); await decide(ids.r6, "MONEY_MOVED");
    const after = execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/diagnose-reversals.ts", "--account", "BNI", "--from", "2026-11-09", "--to", "2026-11-12", "--bank", f], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8" });
    expect(after).toContain("Mutasi buku = mutasi bank pada semua tanggal di rentang.");
  });
});

describe("SESUDAH keputusan Finance per pembalikan: saldo, buku besar, laba rugi, arus kas, rekonsiliasi sepakat dengan bank", () => {
  beforeEach(async () => {
    await decide(ids.r1, "RECORDING_ERROR", "Salah tanggal 8 Nov; uang nyata masuk 9 Nov (mutasi bank TRF-01151) dan sudah dicatat ulang");
    await decide(ids.r6, "MONEY_MOVED", "Dana dikembalikan ke pelanggan lewat bank 11 Nov (mutasi RTN-9)");
  });

  it("saldo akun BNI = saldo bank PADA SETIAP TANGGAL 9–12 Nov (modul kas, buku kas akun, dan buku besar)", async () => {
    expect(await bookBalance("2026-11-08")).toBe(0);
    for (const d of DAYS) {
      expect(await bookBalance(d), `saldo akun ${d}`).toBe(BANK[d]);
      expect(await ledgerClosing(d), `buku kas ${d}`).toBe(BANK[d]);
      expect(await glBalance(d), `buku besar 1-1120 ${d}`).toBe(BANK[d]);
    }
  });

  it("penerimaan nyata 9 Nov Rp19.500.000 menambah saldo bersih BNI; riwayat tetap utuh (tidak ada baris pembayaran yang diubah/dihapus)", async () => {
    const rows = await prisma.payment.findMany({ where: { invoiceId: ids.inv01151 }, orderBy: { createdAt: "asc" }, select: { id: true, entryType: true, amount: true, paymentDate: true } });
    expect(rows.map((r) => [r.entryType, Number(r.amount), r.paymentDate.toISOString().slice(0, 10)])).toEqual([
      ["PAYMENT", 19_500_000, "2026-11-08"], ["REVERSAL", -19_500_000, "2026-11-11"], ["PAYMENT", 19_500_000, "2026-11-09"],
    ]);
    const inv = await getInvoice(fx.finance, ids.inv01151);
    expect(inv.amounts.paid).toBe(19_500_000); // status invoice tidak bergantung pada tanggal saldo awal
    expect(inv.paymentStatus).toBe("PAID");
  });

  it("laba rugi & buku besar: pendapatan 9–12 Nov = penerimaan nyata neto pengembalian dana (19,5 + 3 + 2 − 4 = Rp20,5jt); pembalik salah catat tidak mengurangi", async () => {
    const stage = await getIncomeStatement(fx.finance, { from: "2026-11-09", to: "2026-11-12" });
    const gl = await getGlIncomeStatement(fx.finance, { from: "2026-11-09", to: "2026-11-12" });
    expect(stage.revenue).toBe(20_500_000);
    expect(gl.totalRevenue).toBe(20_500_000);
  });

  it("arus kas: saldo akhir = bank; pembalik salah catat tercatat sebagai 'tidak masuk saldo' sepasang dengan aslinya; pengembalian dana nyata tetap mengurangi", async () => {
    const cf = await getCashFlow(fx.finance, { from: "2026-11-01", to: "2026-11-12" });
    const bni = cf.accounts.find((a) => a.id === bniId)!;
    expect(bni.ending).toBe(29_250_000);
    // tidak masuk saldo: P1 +19,5jt (8 Nov) + P6 +4jt (5 Nov, sudah dalam saldo awal) − R1 19,5jt (dilewati) = +4jt ; R6 (−4jt) masuk saldo sebagai uang keluar nyata
    expect(cf.notInBalances).toBe(4_000_000);
    expect((await computeCashTieOut("2026-11-01", "2026-11-12")).ok).toBe(true);
  });

  it("rekonsiliasi bank 9–12 Nov: semua mutasi tercocok, TIDAK ada transaksi beredar, selisih 0, saldo buku = saldo bank; dapat difinalkan", async () => {
    const st = await statement();
    const ws = await getStatementWorkspace(fx.finance, st.id);
    expect(ws.lines.every((l) => l.matched === l.amount)).toBe(true);
    expect(ws.outstanding).toHaveLength(0);
    expect(ws.summary).toMatchObject({ closing: 29_250_000, bookBalance: 29_250_000, difference: 0 });
    await finalizeStatement(fx.finance, st.id);
  });

  it("db:reconcile (SQL murni, independen dari aplikasi) bersih dan menghitung saldo BNI yang sama", async () => {
    await statement();
    let code = 0, text = "";
    try { text = execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
    catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; code = y.status ?? 99; text = `${y.stdout ?? ""}${y.stderr ?? ""}`; }
    expect(code, text).toBe(0);
    expect(text).toContain("Bank BNI=29250000");
    expect(text).not.toMatch(/BELUM diklasifikasikan/); // keduanya sudah diputuskan
  });

  it("jejak audit: keputusan tercatat dengan alasan & dampak; baris keputusan append-only (tidak dapat diubah/dihapus)", async () => {
    const logs = await prisma.auditLog.findMany({ where: { action: "payment.reversal_review" }, orderBy: { id: "asc" } });
    expect(logs).toHaveLength(2);
    expect(logs[0]!.after).toMatchObject({ decision: "RECORDING_ERROR", excluded: true, cashEffect: 19_500_000, revenueEffect: 19_500_000 });
    expect(logs[1]!.after).toMatchObject({ decision: "MONEY_MOVED", excluded: false, cashEffect: 0 });
    expect(logs[0]!.reason).toMatch(/Salah tanggal/);
    const rv = await prisma.paymentReversalReview.findFirstOrThrow({ where: { reversalPaymentId: ids.r1 } });
    expect(await sql(`UPDATE payment_reversal_reviews SET "reason" = 'diubah diam-diam' WHERE id = '${rv.id}'`).then(() => null, (e: Error) => e)).not.toBeNull();
    expect(await sql(`DELETE FROM payment_reversal_reviews WHERE id = '${rv.id}'`).then(() => null, (e: Error) => e)).not.toBeNull();
  });
});

describe("PENJAGA keputusan", () => {
  it("pembalik yang SUDAH tercocok dengan mutasi bank (uang nyata) tidak boleh dinyatakan salah catat; 'uang nyata' boleh", async () => {
    await statement();
    const e = await err(decide(ids.r6, "RECORDING_ERROR"));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.extra).toMatchObject({ reason: "REVERSAL_MATCHED_TO_BANK" });
    const r6 = (await listReversalReviews(fx.finance, { status: "ALL" })).find((x) => x.reversalId === ids.r6)!;
    expect(r6.matchedToBank).toMatchObject({ statementStatus: "DRAFT" });
    expect(r6.suggestion?.kind).toBe("MONEY_MOVED");
    await decide(ids.r6, "MONEY_MOVED"); // status dihitung tidak berubah → tetap boleh
    expect(await bookBalance("2026-11-12")).toBe(BANK["2026-11-12"]! - 19_500_000); // R1 belum diputuskan: tetap dihitung
  });

  it("keputusan sama diulang → ditolak; keputusan beralasan wajib (≥ 5 karakter); pembalik yang aslinya dihitung buku tidak perlu keputusan", async () => {
    await decide(ids.r1, "RECORDING_ERROR");
    expect((await err(decide(ids.r1, "RECORDING_ERROR")))?.extra).toMatchObject({ reason: "REVIEW_ALREADY_DECIDED" });
    expect((await err(decide(ids.r6, "MONEY_MOVED", "x")))?.code).toBe("VALIDATION");
    expect((await err(decide(ids.r4, "RECORDING_ERROR")))?.extra).toMatchObject({ reason: "REVIEW_NOT_APPLICABLE" });
    expect((await err(decide(ids.p2, "RECORDING_ERROR")))?.code).toBe("NOT_FOUND"); // bukan baris pembalikan
  });

  it("hanya Finance Manager/Admin yang memutuskan; staf ditolak", async () => {
    expect((await err(decideReversal(fx.staff, ids.r1, { kind: "RECORDING_ERROR", reason: "Uji izin staf" })))?.code).toBe("FORBIDDEN");
    expect(await prisma.paymentReversalReview.count()).toBe(0);
  });

  it("rekonsiliasi FINAL yang memuat tanggal pembalik MENGUNCI perubahan status dihitung/dilewati; keputusan tanpa perubahan status tetap boleh", async () => {
    await decide(ids.r1, "RECORDING_ERROR");
    await decide(ids.r6, "MONEY_MOVED");
    const st = await statement();
    await finalizeStatement(fx.finance, st.id);
    const e = await err(decide(ids.r1, "MONEY_MOVED", "Ternyata uang memang keluar"));
    expect(e?.extra).toMatchObject({ reason: "REVIEW_EFFECT_LOCKED" });
    expect(e?.message).toMatch(/FINAL/);
    expect((await listReversalReviews(fx.finance, { status: "ALL" })).find((x) => x.reversalId === ids.r1)!.effectLock.blocked).toBe(true);
    expect(await bookBalance("2026-11-12")).toBe(BANK["2026-11-12"]); // tidak berubah
  });

  it("pagar BASIS DATA: keputusan hanya untuk baris REVERSAL yang aslinya sebelum saldo awal akun; SQL langsung ditolak", async () => {
    const ins = (rid: string) => sql(`INSERT INTO payment_reversal_reviews (id, "reversalPaymentId", kind, reason, "decidedById") VALUES ('${randomUUID()}', '${rid}', 'RECORDING_ERROR', 'Uji SQL langsung', '${fx.finance.userId}')`).then(() => null, (e: Error) => e);
    expect((await ins(ids.p2))?.message).toMatch(/pembalikan pembayaran/i); // bukan REVERSAL
    expect((await ins(ids.r4))?.message).toMatch(/tidak mendahului saldo awal/i); // aslinya dihitung buku
    expect(await ins(ids.r1)).toBeNull(); // sah
    expect(await bookBalance("2026-11-12")).toBe(BANK["2026-11-12"]); // SQL langsung yang sah berlaku sama seperti lewat aplikasi
  });
});

describe("PEMBALIKAN BARU atas pembayaran sebelum saldo awal: wajib dinyatakan; uang nyata → Refund", () => {
  it("tanpa keterangan ditolak dengan arahan; 'salah catat' membuat pembalik + keputusan SATU transaksi; angka tidak bergeser", async () => {
    // pembayaran lama (sebelum saldo awal BNI) yang belum pernah dibalik
    const inv = await invoice("Invoice lama");
    const p = await pay(inv.id, bniId, 1_500_000, "2026-11-09", "LAMA-1");
    await shift(p.id, "2026-11-06");
    const before = await bookBalance(TODAY);
    const e = await err(reversePayment(fx.finance, p.id, { reason: "Salah catat tanggal" }));
    expect(e?.extra).toMatchObject({ reason: "PRE_OPENING_REVERSAL_KIND_REQUIRED", openingDate: "2026-11-09" });
    expect(e?.message).toMatch(/Refund/);
    expect(await prisma.payment.count({ where: { reversesPaymentId: p.id } })).toBe(0);
    const rev = await reversePayment(fx.finance, p.id, { reason: "Salah catat tanggal", preOpeningKind: "RECORDING_ERROR" });
    const rv = await prisma.paymentReversalReview.findFirstOrThrow({ where: { reversalPaymentId: rev.id } });
    expect(rv.kind).toBe("RECORDING_ERROR");
    expect(await bookBalance(TODAY)).toBe(before); // asli dilewati, pembalik ikut dilewati → netral
    expect((await getFinanceWarnings(fx.finance)).unreviewedReversals).toBe(2); // R1 & R6 lama; yang baru sudah diputuskan
  });

  it("pembayaran yang aslinya DIHITUNG buku dibalik seperti biasa (tidak diminta keterangan, tidak ada keputusan)", async () => {
    const inv = await invoice("Invoice biasa");
    const p = await pay(inv.id, bniId, 1_000_000, "2026-11-10", "BIASA-1");
    const before = await bookBalance(TODAY);
    const rev = await reversePayment(fx.finance, p.id, { reason: "Salah nominal" });
    expect(await prisma.paymentReversalReview.count({ where: { reversalPaymentId: rev.id } })).toBe(0);
    expect(await bookBalance(TODAY)).toBe(before - 1_000_000); // pembayaran yang dihitung buku, dibalik = uang keluar dari pembukuan (hari pembalikan)
  });

  it("REFUND atas pembayaran sebelum saldo awal tetap uang keluar nyata: dihitung (akun & tanggal sendiri), tanpa keputusan", async () => {
    const inv = await invoice("Invoice refund");
    const p = await pay(inv.id, bniId, 2_000_000, "2026-11-09", "RF-1");
    await shift(p.id, "2026-11-04");
    const before = await bookBalance(TODAY);
    await refundPayment(fx.finance, p.id, { amount: 2_000_000, refundDate: "2026-11-12", method: "Transfer", cashAccountId: bniId, reason: "Program dibatalkan", requestKey: randomUUID() });
    expect(await bookBalance(TODAY)).toBe(before - 2_000_000);
    expect(await prisma.paymentReversalReview.count()).toBe(0);
  });
});
