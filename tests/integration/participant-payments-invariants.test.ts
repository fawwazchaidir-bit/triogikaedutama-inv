import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { D, GO_LIVE, OPENING, TODAY, addDays, makeCallers, merge, next, orderOf, payloadAhead as payload, type Json } from "../helpers/participant-payload";
import { setAccrualStart } from "../helpers/accrual-era";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";
import { cancelInvoice, createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment } from "@/server/services/payments";
import { createCreditNote, issueCreditNote } from "@/server/services/credit-notes";
import { listCashAccounts } from "@/server/services/cash-accounts";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { loadAccrualGl } from "@/server/services/accrual-ledger";
import { checkRunningAccrualBook, monthEndsThrough } from "@/server/services/accrual-integrity";
import { checkConservation, checkCrossInvariants, checkProfitBridge, checkSubledgers, checkVatSubledger, crossViolations, vatSubledger } from "@/lib/accounting/accrual/invariants";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { isVatRounding, vatRoundingResiduals } from "@/lib/accounting/accrual/vat-residual";

/**
 * R7-B2 (INSTRUKSI §3 butir 3, audit P7-7): invarian buku akrual PR #6 (I-1 … I-8) dan `db:reconcile` atas ALUR WEB LENGKAP — bukan satu pembayaran, melainkan
 * seluruh kehidupan pesanan seperti yang akan terjadi sesudah go-live, dicampur dengan pekerjaan manual Finance di buku yang sama:
 *   • pesanan A  : DP, DP kedua (web), lalu pelunasan MANUAL Finance (pelunasan web = fase 2) → KWITANSI lunas;
 *   • pesanan B  : pembayaran penuh;
 *   • pesanan C  : DP → nota kredit SEBAGIAN (manual) → DP kedua yang memakai sisa SETELAH nota kredit;
 *   • pesanan D  : penuh → refund sebagian (nota kredit otomatis pada era akrual);
 *   • pesanan E  : DP → refund penuh → invoice dibatalkan (pembatalan; pembayaran baru ditolak);
 *   • invoice manual ber-PPN 11%: dibayar sebagian lalu nota kredit sisanya (membuat sub-buku PPN 2-1210, I-8, bermakna — invoice web sendiri tanpa PPN, WI/#110).
 * Tiga keadaan buku: era KAS (S kosong: buku akrual tidak berjalan, `db:reconcile` butir 12 dilewati), era AKRUAL (S = D(45): semua invoice ≥ S) dan era CAMPURAN
 * (S = D(7): invoice A/B/invoice PPN... bertanggal sebelum S, lainnya sesudah; pembayaran sesudah S pada invoice era kas).
 * Pemeriksa yang dipakai SAMA dengan `db:reconcile`/tutup buku akrual (fungsi murni di `lib/accounting/accrual/invariants` atas buku besar yang dimuat dari DB nyata)
 * dan skrip `scripts/reconcile.ts` dijalankan sebagai proses terpisah terhadap DB uji. Angka kas dihitung tangan (komentar di tiap langkah).
 */
interface World { name: string; start: string | null; taxedDate: string }
const WORLDS: World[] = [
  { name: "era kas (S kosong)", start: null, taxedDate: D(6) },
  { name: "era akrual (S = D(45))", start: D(45), taxedDate: D(6) },
  { name: "era campuran (S = D(7): sebagian invoice sebelum S, pembayaran sesudahnya)", start: D(7), taxedDate: D(6) },
];

let fx: Fixtures;
let midtransAcct: string;
let creds: MachineCreds & { id: string; systemUserId: string | null };
const { post, getStatus } = makeCallers(() => creds);
type Body = { data?: { invoice?: Record<string, unknown>; payment?: { id: string } }; error?: { reason?: string; message?: string } };

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  midtransAcct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, midtransAcct);
  const { client, secret } = await createApiClient(fx.admin, {
    name: "Web utama — pembayaran peserta", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: midtransAcct, goLiveDate: GO_LIVE,
  });
  creds = { keyId: client.keyId, secret, id: client.id, systemUserId: (await prisma.apiClient.findUniqueOrThrow({ where: { id: client.id } })).systemUserId };
});
afterAll(async () => { await prisma.$disconnect(); });

const runReconcile = () => {
  try {
    return { code: 0, out: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string };
    return { code: x.status ?? 99, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
  }
};

/** Pesanan web: peserta unik (email), pembayaran pada hari `d` (WIB). */
const order = (who: string, kind: "dp" | "penuh", amount: number, d: string, over: Json = {}): Json =>
  payload(merge({
    registration: { participant: { name: `Peserta ${who}`, email: `${who.toLowerCase()}@example.com` }, registeredAt: `${d}T08:00:00+07:00` },
    payment: { kind, amount, serviceFee: 0, grossAmount: amount, paidAt: `${d}T10:00:00+07:00` },
  }, over));
const again = (p: Json, amount: number, d: string): Json => next(p, { payment: { kind: "dp", amount, serviceFee: 0, grossAmount: amount, paidAt: `${d}T10:00:00+07:00` } });
const ok = async (p: Json, status = 201): Promise<NonNullable<Body["data"]>> => {
  const r = await post(p);
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return (r.body as Body).data!;
};
const invoiceOf = (p: Json) => prisma.invoice.findUniqueOrThrow({ where: { externalSource_externalRef: { externalSource: "web-utama", externalRef: orderOf(p) } } });
const manualPay = (invoiceId: string, amount: number, date: string) =>
  recordPayment(fx.finance, { invoiceId, cashAccountId: fx.bankAcctId, method: "Transfer", amount, paymentDate: date, reference: `TRF-${randomUUID().slice(0, 6)}`, confirmOpeningDate: true, requestKey: randomUUID() });
const creditNote = async (invoiceId: string, amount: number, date: string) => {
  const cn = await createCreditNote(fx.finance, { invoiceId, creditNoteDate: date, amount, reason: "Penyesuaian harga uji invarian", requestKey: randomUUID() });
  return issueCreditNote(fx.finance, cn.id);
};

/**
 * Seluruh invarian buku akrual per akhir bulan S … hari ini (I-1, I-2, I-3, I-6 / I-4 / I-5 / I-7 per bulan / I-8) + selisih PPN pasca nota kredit (#101),
 * ditambah pemeriksa terpadu `db:reconcile` butir 12 (`checkRunningAccrualBook`). Mengembalikan buku yang diperiksa agar pemanggil dapat memastikan pemeriksaan TIDAK kosong.
 */
async function expectAllAccrualInvariantsClean(S: string) {
  const gl = await loadAccrualGl(TODAY);
  const dates = monthEndsThrough(S, TODAY);
  expect(dates, "tanggal periksa memuat hari ini (dan akhir tiap bulan sejak S)").toContain(TODAY);
  expect(crossViolations(checkCrossInvariants(gl.input, gl.result, dates)), "I-1 kas, I-2 seimbang, I-3 piutang, I-6 utang/prabayar").toEqual([]);
  expect(checkSubledgers(gl.input, gl.result, dates), "I-3/I-4 sub-buku piutang & uang muka").toEqual([]);
  expect(checkConservation(gl.input, gl.result, dates), "I-5 kekekalan pendapatan per baris invoice").toEqual([]);
  // I-7 per bulan (seperti daftar periksa akrual tutup buku): dari S atau awal bulan sampai akhir bulan / hari ini
  let from = S;
  for (const to of dates) {
    const br = profitBridge({ coa: gl.coa, cashLines: gl.result.cashLines, accrualLines: gl.result.lines, from, to, payments: gl.input.payments, ...(gl.input.preStartReversalIds ? { preStartReversalIds: gl.input.preStartReversalIds } : {}) });
    expect(checkProfitBridge(gl.input, gl.result, from, to, br), `I-7 jembatan laba ${from}…${to}`).toEqual([]);
    from = addDays(to, 1);
  }
  expect(checkVatSubledger(gl.input, gl.result, S, TODAY), "I-8 sub-buku PPN keluaran 2-1210 per sumber").toEqual([]);
  expect(vatRoundingResiduals(gl.input, TODAY, S).filter((r) => !isVatRounding(r)), "selisih PPN pasca nota kredit tidak melebihi pembulatan (#101)").toEqual([]);
  const run = await checkRunningAccrualBook();
  expect(run, "buku akrual berjalan (S ≤ hari ini)").not.toBeNull();
  expect(run!.diagnostics).toEqual([]);
  expect(run!.errors).toEqual([]);
  expect(run!.warnings).toEqual([]);
  expect(run!.r10aLeaks).toEqual([]);
  expect(run!.r10aListMismatch).toEqual([]);
  return gl;
}

describe.each(WORLDS)("alur web lengkap → seluruh invarian akrual & db:reconcile bersih — $name", (w) => {
  it("DP/DP/pelunasan manual, penuh, nota kredit sebagian, refund sebagian, refund penuh + pembatalan, invoice PPN manual", async () => {
    await setAccrualStart(w.start);
    const accrual = w.start !== null;

    // ── A: DP 1.000.000 (D9) + DP 750.000 (D6, web) + pelunasan manual 1.500.000 (D3) = 3.250.000 ──
    const a = order("Alfa", "dp", 1_000_000, D(9));
    await ok(a);
    await ok(again(a, 750_000, D(6)));
    const invA = await invoiceOf(a);
    await manualPay(invA.id, 1_500_000, D(3));
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: invA.id } })).toMatchObject({ paidAmount: 3_250_000n, balanceAmount: 0n, paymentStatus: "PAID" });

    // ── B: penuh 3.250.000 (D8) ──
    const b = order("Bravo", "penuh", 3_250_000, D(8));
    await ok(b);
    expect(await invoiceOf(b)).toMatchObject({ paidAmount: 3_250_000n, balanceAmount: 0n, paymentStatus: "PAID" });

    // ── C: DP 1.000.000 (D7) → nota kredit 500.000 (D3) → DP 1.000.000 (D2): sisa setelah nota kredit 2.250.000 − 500.000 = 1.750.000 > 1.000.000 ──
    const c = order("Charlie", "dp", 1_000_000, D(7));
    await ok(c);
    const invC = await invoiceOf(c);
    if (accrual) await creditNote(invC.id, 500_000, D(3));
    await ok(again(c, 1_000_000, D(2)));
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: invC.id } })).toMatchObject({ paidAmount: 2_000_000n, balanceAmount: 1_250_000n, paymentStatus: "PARTIALLY_PAID" });

    // ── D: penuh 3.250.000 (D5) → refund 1.000.000 (D1; era akrual: nota kredit otomatis) ──
    const d = order("Delta", "penuh", 3_250_000, D(5));
    const dRes = await ok(d);
    await refundPayment(fx.finance, dRes.payment!.id, { amount: 1_000_000, cashAccountId: midtransAcct, refundDate: D(1), method: "Transfer", reason: "Peserta pindah kelas (uji invarian)", requestKey: randomUUID() }, { requireKey: true });
    expect(await invoiceOf(d)).toMatchObject({ paidAmount: 2_250_000n });

    // ── E: DP 1.000.000 (D4) → refund penuh (D2) → invoice dibatalkan; pembayaran baru ditolak ──
    const eOrder = order("Echo", "dp", 1_000_000, D(4));
    const eRes = await ok(eOrder);
    await refundPayment(fx.finance, eRes.payment!.id, { amount: 1_000_000, cashAccountId: midtransAcct, refundDate: D(2), method: "Transfer", reason: "Pesanan batal (uji invarian)", requestKey: randomUUID() }, { requireKey: true });
    await cancelInvoice(fx.finance, (await invoiceOf(eOrder)).id, { reason: "Dibatalkan setelah refund penuh (uji invarian)", createReplacement: false });
    const late = await post(again(eOrder, 100_000, D(1)));
    expect(late.status).toBe(409);
    expect((late.body as Body).error?.reason).toBe("INVOICE_CANCELLED");
    expect((await getStatus(orderOf(eOrder))).status).toBe(200);

    // ── PPN: invoice manual 1.000.000 + PPN 11% = 1.110.000; dibayar 555.000 (PPN 55.000) lalu nota kredit 555.000 (era akrual) ──
    const taxed = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      invoiceDate: w.taxedDate, paymentTermDays: 30,
      lines: [{ productId: fx.productId, description: "Diklat berpajak (manual)", quantity: 1, unit: "Pax", unitPrice: 1_000_000, discount: 0, taxConfigId: fx.ppnId, programStart: addDays(TODAY, 20), programEnd: addDays(TODAY, 25) }],
    }))).id);
    await manualPay(taxed.id, 555_000, D(5));
    if (accrual) await creditNote(taxed.id, 555_000, D(4));
    expect(await prisma.invoice.findUniqueOrThrow({ where: { id: taxed.id } })).toMatchObject({ totalAmount: 1_110_000n, taxAmount: 110_000n, paidAmount: 555_000n });

    // ── angka kas dihitung tangan: Midtrans = A 1.750.000 + B 3.250.000 + C 2.000.000 + D (3.250.000 − 1.000.000) + E (1.000.000 − 1.000.000) = 9.250.000 ──
    expect((await listCashAccounts(fx.finance)).find((x) => x.id === midtransAcct)!.balance).toBe(9_250_000);
    expect((await getTrialBalance(fx.finance, { to: TODAY })).balanced).toBe(true);

    // ── invarian akrual (hanya bila buku akrual berjalan) ──
    if (accrual) {
      const gl = await expectAllAccrualInvariantsClean(w.start!);
      // pemeriksaan TIDAK kosong: ada mutasi nyata pada piutang, pendapatan diterima di muka, dan PPN keluaran; sub-buku PPN memuat invoice ber-PPN (kecuali ia bertanggal sebelum S)
      const sources = new Set(gl.result.lines.map((l) => l.source));
      for (const s of ["INVOICE_ISSUE", "INVOICE_PAYMENT", "CREDIT_NOTE"]) expect([...sources], `sumber ${s} ada di buku akrual`).toContain(s);
      const vat = vatSubledger(gl.input, gl.result, w.start!, TODAY);
      if (w.taxedDate >= w.start!) {
        expect(vat.rows.length, "sub-buku PPN memuat baris").toBeGreaterThan(0);
        expect(vat.book).toBe(vat.expected);
        expect(vat.book, "PPN keluaran 2-1210 berubah (diterbitkan 110.000, nota kredit mengurangi 55.000)").not.toBe(0);
      }
    } else {
      expect(await checkRunningAccrualBook(), "era kas: buku akrual belum berjalan, tidak ada yang diperiksa").toBeNull();
    }

    // ── db:reconcile (skrip sungguhan, proses terpisah) ──
    const rec = runReconcile();
    expect(rec.code, rec.out).toBe(0);
    expect(rec.out).toContain("Rekonsiliasi bersih");
    expect(rec.out).not.toMatch(/PERINGATAN/);
    expect(rec.out).toMatch(/Saldo kas\/bank.*Midtrans \(dalam penyelesaian\)=9250000/);
    if (accrual) expect(rec.out).toMatch(/Buku akrual berjalan per \d{4}-\d{2}-\d{2}: \d+ tanggal diperiksa .*, 0 diagnostik galat, 0 galat invarian, 0 peringatan/);
    else expect(rec.out).toMatch(/Buku akrual berjalan: dilewati/);
  }, 240_000);
});
