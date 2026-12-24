import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { markClearing } from "../helpers/clearing";
import { D, GO_LIVE, OPENING, makeCallers, merge, payloadAhead as payload, type Json } from "../helpers/participant-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { importSettlementCsv } from "@/server/services/integration-settlement";
import { listPaymentChecks, loadPaymentChecks, summarizeChecks } from "@/server/services/payment-checks";
import { recordPayment } from "@/server/services/payments";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { demiChefInput } from "../helpers/db";
import type { PaymentCheckItemDto } from "@/lib/finance-types";

/**
 * R7-C2 (d), keputusan #113: pemeriksaan pembayaran TIDAK menganggap pembayaran asal web "terbukti" sebelum COCOK dengan laporan settlement Midtrans.
 *   BELUM_DICOCOKKAN → "belum terbukti (menunggu settlement)": PERINGATAN (bendera, bukan temuan terbuka; tidak membuat `needsAttention`)
 *   COCOK            → terbukti (EXTERNAL)
 *   SELISIH          → temuan yang harus ditinjau (needsAttention)
 * Pembayaran non-web (manual) tidak berubah sama sekali. Jalur tutup buku TIDAK memakai mesin pemeriksaan ini (dibuktikan di bawah), jadi peringatan tidak dapat menggagalkan tutup buku.
 */
let fx: Fixtures;
let creds: MachineCreds & { id: string };
const { post } = makeCallers(() => creds);

const csv = (...rows: string[]) => ["Order ID,Transaction ID,Gross Amount,Status", ...rows].join("\n");
async function web(mid: string, over: Json = {}) {
  const p = payload(merge({ payment: { midtrans: { orderId: mid, transactionId: `${mid}-trx` } } }, over));
  const r = await post(p);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (r.body.data as { payment: { id: string }; invoice: { id: string } });
}
const item = async (paymentId: string): Promise<PaymentCheckItemDto> => (await loadPaymentChecks(prisma, { paymentId }))[0]!;

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const acct = await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  });
  await markClearing(fx.admin, acct.id);
  const { client, secret } = await createApiClient(fx.admin, { name: "Web utama", scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acct.id, goLiveDate: GO_LIVE });
  creds = { keyId: client.keyId, secret, id: client.id };
});

describe("pemeriksaan pembayaran: pembayaran web terbukti hanya setelah COCOK", () => {
  it("BELUM_DICOCOKKAN → belum terbukti (menunggu settlement): bendera peringatan, bukan temuan terbuka; ringkasan menghitungnya", async () => {
    const w = await web("SIM-1");
    const it0 = await item(w.payment.id);
    expect(it0.accountProof).toBe("EXTERNAL_PENDING");
    expect(it0.flags).toEqual(["SETTLEMENT_PENDING"]);
    expect(it0.settlement).toMatchObject({ status: "BELUM_DICOCOKKAN", reasonCode: null, matchedAt: null });
    expect(it0.open).toEqual([]);
    expect(it0.needsAttention).toBe(false); // peringatan, BUKAN galat/temuan yang harus ditindak (tidak menggagalkan apa pun)
    expect(it0.notes.join(" ")).toContain("BELUM TERBUKTI");
    expect(it0.notes.join(" ")).toContain("tidak menahan tutup buku");
    const sum = summarizeChecks([it0]);
    expect(sum.settlement).toEqual({ pending: 1, mismatch: 0, matched: 0 });
    expect(sum.open).toBe(0);
    expect(sum.openByCategory).toEqual({ NO_ACCOUNT: 0, ACCOUNT: 0, OPENING: 0, REVERSAL_REFUND: 0, DUPLICATE: 0 });
  });

  it("COCOK → terbukti (EXTERNAL), tanpa bendera settlement; SELISIH → EXTERNAL_MISMATCH + needsAttention + alasan terstruktur di catatan", async () => {
    const a = await web("SIM-1");
    const b = await web("SIM-2");
    const c = await web("SIM-3");
    await importSettlementCsv(fx.finance, { fileName: "x.csv", text: csv("SIM-1,SIM-1-trx,1004440,settlement", "SIM-2,SIM-2-trx,1004439,settlement") });
    const ia = await item(a.payment.id), ib = await item(b.payment.id), ic = await item(c.payment.id);
    expect(ia).toMatchObject({ accountProof: "EXTERNAL", flags: [], open: [], needsAttention: false });
    expect(ia.settlement).toMatchObject({ status: "COCOK", reasonCode: null });
    expect(ia.settlement!.matchedAt).not.toBeNull();
    expect(ib).toMatchObject({ accountProof: "EXTERNAL_MISMATCH", flags: ["SETTLEMENT_MISMATCH"], open: [], needsAttention: true });
    expect(ib.settlement).toMatchObject({ status: "SELISIH", reasonCode: "NOMINAL_BERBEDA", reasonLabel: "Nominal berbeda" });
    expect(ib.notes.join(" ")).toContain("SELISIH dengan laporan settlement Midtrans — Nominal berbeda");
    expect(ib.notes.join(" ")).toContain("Rp1.004.439");
    expect(ic).toMatchObject({ accountProof: "EXTERNAL_PENDING", needsAttention: false });
    const sum = summarizeChecks([ia, ib, ic]);
    expect(sum.settlement).toEqual({ pending: 1, mismatch: 1, matched: 1 });
    expect(sum.open).toBe(1); // hanya SELISIH yang perlu perhatian
  });

  it("pembayaran web yang barisnya belum ada dianggap BELUM_DICOCOKKAN (bukan terbukti)", async () => {
    const w = await web("SIM-1");
    await prisma.$executeRawUnsafe(`DELETE FROM integration_settlement_matches`);
    const it0 = await item(w.payment.id);
    expect(it0).toMatchObject({ accountProof: "EXTERNAL_PENDING", flags: ["SETTLEMENT_PENDING"] });
    expect(it0.settlement).toMatchObject({ status: "BELUM_DICOCOKKAN" });
  });

  it("daftar: filter 'open' memuat SELISIH tetapi tidak yang hanya menunggu; filter proof=SETTLEMENT memuat yang belum terbukti (menunggu + selisih), bukan yang COCOK maupun pembayaran manual", async () => {
    const a = await web("SIM-1"), b = await web("SIM-2"), c = await web("SIM-3");
    await importSettlementCsv(fx.admin, { fileName: "x.csv", text: csv("SIM-1,SIM-1-trx,1004440,settlement", "SIM-2,SIM-2-trx,1,settlement") });
    const manualInv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(10), paymentTermDays: 30 }))).id);
    const manual = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: manualInv.id, paymentDate: D(9), amount: 1_000_000, method: "Transfer" });
    const ids = (r: { items: PaymentCheckItemDto[] }) => r.items.map((i) => i.paymentId).sort();
    expect(ids(await listPaymentChecks(fx.finance, {}))).toEqual([a.payment.id, b.payment.id, c.payment.id, manual.id].sort());
    expect(ids(await listPaymentChecks(fx.finance, { open: true }))).toEqual([b.payment.id]);
    expect(ids(await listPaymentChecks(fx.finance, { proof: "SETTLEMENT" }))).toEqual([b.payment.id, c.payment.id].sort());
    expect(ids(await listPaymentChecks(fx.finance, { proof: "NONE" }))).toEqual([manual.id]); // semantik lama: rekening manual yang belum terbukti
    expect((await listPaymentChecks(fx.finance, {})).summary.settlement).toEqual({ pending: 1, mismatch: 1, matched: 1 });
    expect((await listPaymentChecks(fx.finance, {})).summary.open).toBe(1);
  });

  it("pembayaran NON-web tidak berubah: bukti rekening 'NONE', tanpa bendera settlement, settlement null, perilaku lama utuh", async () => {
    const manualInv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: D(10), paymentTermDays: 30 }))).id);
    const manual = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: manualInv.id, paymentDate: D(9), amount: 1_000_000, method: "Transfer" });
    const m = await item(manual.id);
    expect(m).toMatchObject({ accountProof: "NONE", flags: [], open: [], needsAttention: false, settlement: null });
    // pembayaran web berdampingan pada akun lain tidak memengaruhi manual (dan sebaliknya: bukan petunjuk "salah rekening")
    const w = await web("SIM-1");
    expect(await item(manual.id)).toEqual(m);
    expect((await item(w.payment.id)).flags).toEqual(["SETTLEMENT_PENDING"]);
  });

  it("pemeriksaan TIDAK mengubah data apa pun (hanya-baca) dan tidak mengubah angka buku", async () => {
    const a = await web("SIM-1");
    await importSettlementCsv(fx.admin, { fileName: "x.csv", text: csv("SIM-1,SIM-1-trx,1,settlement") });
    const snap = async () => (await prisma.$queryRawUnsafe<{ h: string }[]>(
      `SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS h FROM (
         SELECT p::text AS t FROM payments p UNION ALL SELECT m::text FROM integration_settlement_matches m UNION ALL SELECT i::text FROM invoices i UNION ALL SELECT l::text FROM audit_logs l) q(t)`))[0]!.h;
    const before = await snap();
    await loadPaymentChecks(prisma, {});
    await listPaymentChecks(fx.finance, { open: true });
    expect(await snap()).toBe(before);
    expect(a.payment.id).toBeTruthy();
  });
});

describe("tutup buku: jalur penutupan TIDAK memakai mesin pemeriksaan pembayaran/pencocokan settlement (peringatan tidak dapat menggagalkannya)", () => {
  it("tidak ada layanan tutup buku/kunci buku yang mengimpor payment-checks atau integration-settlement — kecuali periods.ts yang HANYA mengambil hitungan bersama untuk butir PERINGATAN (R7-E3)", () => {
    const dir = path.resolve(__dirname, "../../src/server/services");
    for (const f of ["accrual-periods.ts", "accrual-period-lock.ts", "accrual-opening.ts", "books-lock.ts", "period-hash.ts", "accrual-integrity.ts"]) {
      const src = readFileSync(path.join(dir, f), "utf8");
      expect(src, f).not.toMatch(/payment-checks|integration-settlement/);
    }
    // R7-E3 (#123 + #121): periods.ts menambah butir SOFT `settlement-review` dari SATU hitungan bersama (`countSettlementAttention`) — tidak pernah mesin pemeriksaan pembayaran, dan tidak ada
    // impor lain dari modul pencocokan (peringatan tidak boleh menjadi penghalang: butirnya SOFT, diuji di period-settlement-review.test.ts).
    const periods = readFileSync(path.join(dir, "periods.ts"), "utf8");
    expect(periods).not.toMatch(/payment-checks/);
    const settlementImports = periods.split("\n").filter((l) => /^import .*from ".*integration-settlement.*";?\s*$/.test(l));
    expect(settlementImports).toEqual(['import { STALE_UNMATCHED_DAYS, countSettlementAttention } from "./integration-settlement";']);
    expect(periods).toMatch(/add\("settlement-review", .*"SOFT"/);
  });
});

describe("db:audit-payments & db:settlement-backfill (skrip, hanya-baca / aman diulang)", () => {
  const sh = (script: string, ...args: string[]) => {
    try {
      return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", script, ...args], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
    } catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
  };

  it("audit-payments menyatakan JUJUR: terbukti hanya yang cocok laporan settlement; yang menunggu = belum terbukti; selisih = perlu ditinjau", async () => {
    await web("SIM-1"); await web("SIM-2"); await web("SIM-3");
    await importSettlementCsv(fx.admin, { fileName: "x.csv", text: csv("SIM-1,SIM-1-trx,1004440,settlement", "SIM-2,SIM-2-trx,5,settlement") });
    const r = sh("scripts/audit-payments.ts");
    expect(r.code, r.text).toBe(0);
    expect(r.text).toContain("Pembayaran web (settlement Midtrans): 3 → TERBUKTI (cocok laporan) 1; BELUM terbukti (menunggu settlement) 1; SELISIH (perlu ditinjau) 1.");
    expect(r.text).toContain("WEB-MENUNGGU-SETTLEMENT");
    expect(r.text).toContain("WEB-SELISIH-SETTLEMENT");
    expect(r.text).toMatch(/bukti=EXTERNAL_PENDING/);
    expect(r.text).toMatch(/bukti=EXTERNAL_MISMATCH/);
    expect(r.text).toMatch(/PERLU-TINDAKAN/); // hanya yang SELISIH
    expect(r.text.match(/PERLU-TINDAKAN/g)).toHaveLength(1);
  });

  it("settlement-backfill: tanpa --apply hanya melaporkan; --apply membuat baris yang belum ada (aman diulang); data lain tidak berubah", async () => {
    const w = await web("SIM-1");
    await prisma.$executeRawUnsafe(`DELETE FROM integration_settlement_matches`);
    const dry = sh("scripts/settlement-backfill.ts");
    expect(dry.code, dry.text).toBe(0);
    expect(dry.text).toContain("belum punya baris pencocokan settlement: 1");
    expect(dry.text).toContain("Hanya melaporkan");
    expect(await prisma.integrationSettlementMatch.count()).toBe(0);
    const applied = sh("scripts/settlement-backfill.ts", "--apply");
    expect(applied.code, applied.text).toBe(0);
    expect(applied.text).toContain("Dibuat: 1 baris BELUM_DICOCOKKAN");
    expect(await prisma.integrationSettlementMatch.findUniqueOrThrow({ where: { paymentId: w.payment.id } })).toMatchObject({ status: "BELUM_DICOCOKKAN", midtransOrderId: "SIM-1", expectedAmount: 1_004_440n });
    expect(sh("scripts/settlement-backfill.ts", "--apply").text).toContain("Dibuat: 0 baris");
  });
});
