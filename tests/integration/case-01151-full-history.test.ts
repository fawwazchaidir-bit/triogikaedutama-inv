import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, makeProof, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, reversePayment } from "@/server/services/payments";
import { createCashAccount } from "@/server/services/cash-accounts";
import { createEntry } from "@/server/services/cash-entries";
import { createCoaAccount } from "@/server/services/finance-coa";
import { loadStmtData } from "@/server/services/finance-data";
import { accountBalance } from "@/lib/accounting/statements";
import { getFinanceWarnings } from "@/server/services/finance-statements";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { autoMatchStatement, createStatement, getStatementWorkspace } from "@/server/services/bank-reconciliation";
import { decideReversal, listReversalReviews } from "@/server/services/reversal-review";
import { checkInvoiceDp } from "@/server/services/payment-checks";
import { AppError } from "@/server/errors";

/**
 * KASUS INVOICE 01151 — RIWAYAT LENGKAP (bukan hanya pembalikan 8→11 Nov): DP Rp4.500.000 yang tercatat SEBELUM saldo awal BNI (9 Nov), pelunasan Rp15.000.000 yang
 * dicatat 10 Nov lalu DIBALIK 12 Nov (sebenarnya uang masuk 12 Nov), dan transaksi kecil BPJS Rp8.400. Pasangan 10→12 Nov KEDUANYA sesudah saldo awal, sehingga:
 *   • fitur klasifikasi pembalikan tidak berlaku padanya (asalnya dihitung buku);
 *   • saldo harian 10 dan 11 Nov memuat pembayaran itu padahal bank belum menerimanya (selisih +Rp15.000.000), lalu kembali cocok pada 12 Nov.
 * Yang diuji: angka PER TANGGAL vs bank, alat diagnosa baca-saja, pencarian nominal, dan bahwa TIDAK ADA data yang diubah otomatis.
 */
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const DAYS = ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12"] as const;
/** Saldo BNI menurut mutasi bank per akhir hari: saldo awal 10.000.000; BPJS −8.400 pada 10 Nov; pelunasan 01151 +15.000.000 pada 12 Nov. */
const BANK: Record<string, number> = { "2026-11-09": 10_000_000, "2026-11-10": 10_000_000 - 8_400, "2026-11-11": 10_000_000 - 8_400, "2026-11-12": 25_000_000 - 8_400 };
const BANK_LINES = [
  { txDate: "2026-11-10", description: "BPJS KESEHATAN", reference: "BPJS-11", amount: -8_400 },
  { txDate: "2026-11-12", description: "TRF CV BIMA SATRIA JAYA PELUNASAN 01151", reference: "TRF-01151", amount: 15_000_000 },
];
let fx: Fixtures;
let bniId = "";
let ids = { inv: "", invNo: "", dp: "", p10: "", r12: "", p12: "", bpjs: "" };

const invoice = async (note: string, o: Record<string, unknown> = {}) =>
  issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-11-02", paymentTermDays: 30, lines: [{ ...demiChefInput(fx).lines[0]!, description: note }], ...o }))).id);
const pay = (invoiceId: string, amount: number, date: string, reference: string) =>
  recordPayment(fx.finance, { invoiceId, cashAccountId: bniId, method: "Transfer", amount, paymentDate: date, reference, confirmOpeningDate: true, requestKey: randomUUID() });
/** Keadaan DATA LAMA: tanggal baris digeser lewat SQL (aplikasi kini menolak pembayaran sebelum saldo awal; pembalik bertanggal hari pencatatan). */
const shift = async (id: string, date: string) => {
  await sql(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try { await sql(`UPDATE payments SET "paymentDate" = '${date}' WHERE id = '${id}'`); } finally { await sql(`ALTER TABLE payments ENABLE TRIGGER USER`); }
};
const bookBalance = async (d: string) => { const data = await loadStmtData(d); return accountBalance(data.accounts.find((a) => a.id === bniId)!, data, d); };
const glBalance = async (d: string) => (await getTrialBalance(fx.finance, { to: d })).rows.find((r) => r.code === "1-1120")?.net ?? 0;
const fingerprint = async () => JSON.stringify(await prisma.$queryRawUnsafe(`SELECT (SELECT count(*)::int FROM payments) AS p, (SELECT count(*)::int FROM cash_entries) AS e,
  (SELECT count(*)::int FROM payment_reversal_reviews) AS rv, (SELECT count(*)::int FROM payment_account_checks) AS c,
  (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x.id), '')) FROM payments x) AS h, (SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x.id), '')) FROM cash_entries x) AS he`));
const script = (name: string, ...args: string[]) =>
  execFileSync("npx", ["tsx", "--conditions=react-server", `scripts/${name}.ts`, ...args], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8" });
const bankCsv = () => {
  const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  const csv = `Tanggal;Keterangan;Referensi;Debet;Kredit\n${BANK_LINES.map((l) => `${dmy(l.txDate)};${l.description};${l.reference ?? ""};${l.amount < 0 ? -l.amount : ""};${l.amount > 0 ? l.amount : ""}`).join("\n")}\n`;
  const f = path.join(mkdtempSync(path.join(tmpdir(), "diag-")), "bni.csv");
  writeFileSync(f, csv);
  return f;
};

async function build() {
  const coa = await createCoaAccount(fx.admin, { code: "1-1120", name: "Bank BNI", type: "ASET", section: "OPERASI", manualEntry: false });
  bniId = (await createCashAccount(fx.admin, { name: "Bank BNI", kind: "BANK", coaAccountId: coa.id, openingBalance: 10_000_000, openingDate: "2026-11-09" })).id;
  // Invoice 01151 Rp19.500.000 dengan DP Rp4.500.000 (diterima pada tanggal saldo awal, lalu — keadaan data lama — digeser ke 7 Nov, SEBELUM saldo awal BNI)
  const inv = await invoice("Invoice 01151", { invoiceDate: "2026-11-06", transport: 5_500_000, downPayment: 4_500_000, dpReceivedDate: "2026-11-09", dpCashAccountId: bniId, dpMethod: "Transfer", dpReference: "DP-01151", dpOpeningConfirmed: true });
  expect(inv.amounts.total).toBe(19_500_000);
  const dp = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id, isDownPayment: true } });
  await shift(dp.id, "2026-11-07");
  // pelunasan Rp15.000.000 dicatat 10 Nov (sesudah saldo awal) lalu DIBALIK 12 Nov (uang sebenarnya baru masuk 12 Nov) dan dicatat ulang 12 Nov
  const p10 = await pay(inv.id, 15_000_000, "2026-11-10", "SALAH-TGL-10");
  const r12 = await reversePayment(fx.finance, p10.id, { reason: "Salah tanggal: uang masuk 12 Nov" });
  await shift(r12.id, "2026-11-12");
  const p12 = await pay(inv.id, 15_000_000, "2026-11-12", "TRF-01151");
  // BPJS Rp8.400 (pengeluaran 10 Nov; ada juga di mutasi bank)
  const bpjs = await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-11-10", cashAccountId: bniId, counterAccountId: fx.coa["6-1300"], amount: 8_400, description: "BPJS Kesehatan", proofFileId: await makeProof(fx.finance) });
  ids = { inv: inv.id, invNo: inv.number!, dp: dp.id, p10: p10.id, r12: r12.id, p12: p12.id, bpjs: bpjs.id };
}
beforeEach(async () => { await resetDb(); fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" }); await build(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("DP 01151 (sebelum saldo awal) — 'perlu pemeriksaan', bukan 'sudah termasuk'; tidak otomatis dibalik/dicatat ulang", () => {
  it("DP bertanggal 7 Nov pada BNI (saldo awal 9 Nov): dilewati buku, ditandai PERLU PEMERIKSAAN; invoice tidak terbayar ganda; tidak ada baris baru", async () => {
    const before = await fingerprint();
    const out = (await checkInvoiceDp(prisma, ids.invNo))!;
    expect(out.dpAmount).toBe(4_500_000);
    expect(out.payments).toHaveLength(1);
    const dp = out.payments[0]!;
    expect(dp).toMatchObject({ date: "2026-11-07", accountName: "Bank BNI", openingRelation: "BEFORE", bookEffect: "SKIPPED_BEFORE_OPENING", countedInBooks: false, confirmedInOpening: null, reversed: false });
    expect(dp.conclusion).toMatch(/PERLU PEMERIKSAAN/);
    expect(dp.conclusion).toMatch(/BELUM terbukti/);
    expect(dp.conclusion).toMatch(/Jangan dibalik atau dicatat ulang otomatis/);
    expect(dp.conclusion).not.toMatch(/DIKONFIRMASI|sudah termasuk saldo awal rekening itu/);
    expect(await fingerprint()).toBe(before); // pemeriksaan HANYA-BACA
  });
});

describe("pasangan pembayaran 10 Nov → pembalik 12 Nov (keduanya sesudah saldo awal): saldo harian vs bank, di luar fitur klasifikasi", () => {
  it("saldo buku BNI vs bank PER TANGGAL: cocok 9 Nov; LEBIH Rp15.000.000 pada 10 dan 11 Nov (pembayaran dihitung sebelum uangnya masuk); cocok kembali 12 Nov — modul kas dan buku besar sepakat", async () => {
    const GAP: Record<string, number> = { "2026-11-09": 0, "2026-11-10": 15_000_000, "2026-11-11": 15_000_000, "2026-11-12": 0 };
    expect(await bookBalance("2026-11-08")).toBe(0);
    for (const d of DAYS) {
      expect(await bookBalance(d), `saldo buku ${d}`).toBe(BANK[d]! + GAP[d]!);
      expect(await glBalance(d), `buku besar 1-1120 ${d}`).toBe(BANK[d]! + GAP[d]!);
    }
  });

  it("fitur klasifikasi TIDAK berlaku: tidak masuk daftar tinjauan, tidak dihitung sebagai 'perlu diputuskan', dan memutuskannya ditolak (REVIEW_NOT_APPLICABLE)", async () => {
    expect((await getFinanceWarnings(fx.finance)).unreviewedReversals).toBe(0);
    expect((await listReversalReviews(fx.finance, { status: "ALL" })).some((x) => x.reversalId === ids.r12)).toBe(false);
    const before = await fingerprint();
    const e = await err(decideReversal(fx.finance, ids.r12, { kind: "RECORDING_ERROR", reason: "Mencoba mengklasifikasikan pasangan beda hari" }));
    expect(e?.extra).toMatchObject({ reason: "REVIEW_NOT_APPLICABLE" });
    expect(await fingerprint()).toBe(before);
  });

  it("rekonsiliasi 9–12 Nov: pembayaran 10 Nov (+15 jt) dan pembaliknya (−15 jt) tampak sebagai transaksi beredar yang saling menghapus; saldo buku = saldo bank pada 12 Nov", async () => {
    const st = await createStatement(fx.finance, { cashAccountId: bniId, periodStart: "2026-11-09", periodEnd: "2026-11-12", openingBalance: 10_000_000, closingBalance: 25_000_000 - 8_400, label: "BNI 9-12 Nov", lines: BANK_LINES });
    await autoMatchStatement(fx.finance, st.id);
    const ws = await getStatementWorkspace(fx.finance, st.id);
    expect(ws.summary.bookBalance).toBe(25_000_000 - 8_400);
    expect(ws.outstanding.map((o) => o.amount).sort((a, b) => a - b)).toEqual([-15_000_000, 15_000_000]);
    expect(ws.summary.outstandingNet).toBe(0);
    expect(ws.summary.canFinalize).toBe(true);
  });
});

describe("alat diagnosa baca-saja: menunjuk pasangan beda hari sebagai KANDIDAT penyimpangan 10–11 Nov dan mencari nominal (BPJS Rp8.400); tidak mengubah data", () => {
  it("db:diagnose-reversals: pasangan beda hari tercantum, tabel harian diberi catatan, penyimpangan dimulai 10 Nov; klasifikasi tetap 0", async () => {
    const before = await fingerprint();
    const text = script("diagnose-reversals", "--account", "BNI", "--from", "2026-11-09", "--to", "2026-11-12", "--bank", bankCsv());
    expect(await fingerprint()).toBe(before);
    expect(text).toContain("Pembalikan atas pembayaran bertanggal SEBELUM saldo awal akunnya (asli dilewati buku, pembalik dihitung): 0");
    expect(text).toContain("Pasangan pembayaran → pembalik pada HARI BERBEDA (keduanya sesudah saldo awal; dihitung buku seutuhnya): 1");
    expect(text).toMatch(/pembayaran 2026-11-10 Rp15\.000\.000 → dibalik 2026-11-12 \(2 hari\)/);
    expect(text).toMatch(/2026-11-10 .*← memuat pembayaran Rp15\.000\.000/);
    expect(text).toMatch(/2026-11-11 .*← memuat pembayaran Rp15\.000\.000/);
    expect(text).not.toMatch(/2026-11-12 .*← memuat pembayaran/); // pada tanggal pembalik pasangan sudah netral
    expect(text).toMatch(/Menyimpang sejak 2026-11-10/);
    expect(text).toMatch(/kandidat penyebab: pembayaran 2026-11-10 Rp15\.000\.000 atas invoice .* tanpa mutasi bank, baru dibalik 2026-11-12/);
    expect(text).toContain("HANYA-BACA");
  });

  it("db:audit-payments --amount 8400 menemukan transaksi BPJS (entri kas + mutasi bank); --amount 15000000 menemukan pembayaran, pembalik, dan mutasi bank; --invoice memuat pemeriksaan DP", async () => {
    // mutasi bank diimpor lebih dulu agar ikut tercari
    const st = await createStatement(fx.finance, { cashAccountId: bniId, periodStart: "2026-11-09", periodEnd: "2026-11-12", openingBalance: 10_000_000, closingBalance: 25_000_000 - 8_400, label: "BNI 9-12 Nov", lines: BANK_LINES });
    await autoMatchStatement(fx.finance, st.id);
    const before = await fingerprint();
    const bpjs = script("audit-payments", "--amount", "8400");
    expect(bpjs).toContain("Pencarian nominal Rp8.400");
    expect(bpjs).toMatch(/Entri kas \(1\):[\s\S]*2026-11-10 KELUAR Rp8\.400 Bank BNI/);
    expect(bpjs).toMatch(/Mutasi bank yang diimpor \(1\):[\s\S]*2026-11-10 Bank BNI -Rp8\.400 “BPJS KESEHATAN” \(tercocok\)/);
    expect(bpjs).toMatch(/Pembayaran\/pembalik\/refund \(0\)/);
    const big = script("audit-payments", "--amount", "15000000");
    expect(big).toMatch(/Pembayaran\/pembalik\/refund \(3\):/);
    expect(big).toMatch(/2026-11-10 PAYMENT invoice .* uang Rp15\.000\.000/);
    expect(big).toMatch(/2026-11-12 REVERSAL invoice .* uang -Rp15\.000\.000/);
    expect(big).toMatch(/2026-11-12 PAYMENT invoice .* uang Rp15\.000\.000/);
    expect(big).toMatch(/Mutasi bank yang diimpor \(1\):[\s\S]*2026-11-12 Bank BNI Rp15\.000\.000/);
    const inv = script("audit-payments", "--invoice", ids.invNo);
    expect(inv).toContain("PEMERIKSAAN DP");
    expect(inv).toContain("DP SEBELUM saldo awal — PERLU PEMERIKSAAN");
    expect(await fingerprint()).toBe(before); // semuanya baca-saja
  });
});
