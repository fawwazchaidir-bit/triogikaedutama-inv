import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { prisma } from "@/server/db";
import { demiChefInput, legacyPayment, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, refundPayment, reversePayment } from "@/server/services/payments";
import { createEntry, createTransfer } from "@/server/services/cash-entries";
import { createJournal } from "@/server/services/journals";
import { runStatement, statementQuerySchema, getAccountLedger, ledgerQuerySchema } from "@/server/services/finance-statements";
import { getJournalBook } from "@/server/services/finance-ledger";
import { parseQuery } from "@/server/query";
import { TABLE_FORMATS } from "@/server/export-response";
import { toCsv, toXlsx } from "@/server/export";
import { renderReportPdf } from "@/server/pdf/render";
import { isoDate } from "@/lib/validation/common";

/**
 * ═══════════ LAPORAN AKRUAL · PUTARAN 2 — API TANPA `basis` = RESPONS LAMA BYTE PER BYTE (docs/RENCANA-AKRUAL.md §2.6, WP-04) ═══════════
 *
 * Baseline `tests/fixtures/statements-nobasis-golden.json` DIREKAM dari kode SEBELUM WP-04 (commit buku akrual WP-03 + perbaikan E2E), lalu dibandingkan
 * dengan kode sesudahnya:
 *   • `GET /api/finance/statements/:type` — kelima jenis laporan × rentang bawaan/eksplisit × pembanding, dalam format JSON (badan `{ data }` persis),
 *     CSV (byte), Excel & PDF (sha256 byte, jam dibekukan); kueri diurai dengan skema rute yang sama (`statementQuerySchema` + `format`).
 *   • `GET /api/finance/ledger` (buku kas per akun) dan `GET /api/finance/journal-book` (JSON).
 * Setiap permintaan juga diulang dengan `accrualStartDate` TERISI: tanpa `basis` keluaran tidak boleh bergantung pada buku akrual.
 * UUID dan cap waktu basis data diganti alias berurutan (berbeda tiap kali basis data diisi); selebihnya dibandingkan apa adanya.
 *
 * Merekam ulang HANYA bila perubahan laporan basis kas memang disengaja dan disetujui: `UPDATE_NOBASIS_GOLDEN=1 npx vitest run --project integration report-accrual-round2-nobasis`.
 */
const BASELINE = path.resolve(import.meta.dirname, "../fixtures/statements-nobasis-golden.json");
const NOW = "2026-04-01T05:00:00.000Z"; // 1 Apr 2026 12:00 WIB

let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

/** Buku kas kecil tetapi beragam: PPN, PPh dipotong, DP saat terbit, pembalikan, refund, pembayaran tanpa akun, entri masuk/keluar, transfer, jurnal manual. */
async function books() {
  const c = (code: string) => fx.coa[code]!;
  setDay("2026-01-13");
  const inv1 = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
    invoiceDate: "2026-01-13", lines: [{ productId: fx.productId, description: "Diklat Demi Chef", quantity: 7, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: fx.ppnId }],
  }))).id);
  setDay("2026-01-20");
  await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv1.id, paymentDate: "2026-01-20", amount: 5_000_000, withholdingAmount: 100_000, method: "Transfer" });
  setDay("2026-01-25");
  await createEntry(fx.finance, { entryDate: "2026-01-25", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1300"), amount: 400_000, description: "Listrik Januari" });
  setDay("2026-02-02");
  const inv2 = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-02-02", transport: 150_000, admin: 50_000, downPayment: 3_000_000 }))).id);
  setDay("2026-02-10");
  const p2 = await recordPayment(fx.finance, { cashAccountId: fx.cashAcctId, invoiceId: inv2.id, paymentDate: "2026-02-10", amount: 2_000_000, method: "Tunai" });
  setDay("2026-02-11");
  await reversePayment(fx.finance, p2.id, { reason: "Salah catat — dibalik" });
  setDay("2026-02-12");
  const p3 = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv2.id, paymentDate: "2026-02-12", amount: 4_000_000, method: "Transfer" });
  setDay("2026-02-15");
  await createEntry(fx.finance, { entryDate: "2026-02-15", cashAccountId: fx.bankAcctId, counterAccountId: c("4-2200"), direction: "IN", amount: 50_000, description: "Bunga bank" });
  setDay("2026-02-20");
  await createTransfer(fx.finance, { transferDate: "2026-02-20", fromAccountId: fx.bankAcctId, toAccountId: fx.cashAcctId, amount: 500_000, description: "Isi kas kecil" });
  setDay("2026-03-03");
  await refundPayment(fx.finance, p3.id, { amount: 300_000, withholdingAmount: 0, refundDate: "2026-03-03", method: "Transfer", cashAccountId: fx.bankAcctId, reason: "Refund sebagian peserta batal" });
  setDay("2026-03-05");
  const inv3 = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: "2026-03-05" }))).id);
  setDay("2026-03-06");
  await legacyPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv3.id, paymentDate: "2026-03-06", amount: 1_000_000, method: "Transfer" }, { unallocated: true });
  setDay("2026-03-10");
  await createJournal(fx.finance, {
    journalDate: "2026-03-10", description: "Pembelian peralatan dibayar pemilik", reference: "JM-UJI",
    lines: [{ accountId: c("1-2100"), debit: 2_500_000, credit: 0 }, { accountId: c("3-1100"), debit: 0, credit: 2_500_000 }],
  });
  setDay("2026-03-28");
  await createEntry(fx.finance, { entryDate: "2026-03-28", cashAccountId: fx.cashAcctId, counterAccountId: c("6-1600"), amount: 120_000, description: "ATK" });
}

const routeQuery = statementQuerySchema.extend({ format: z.enum(["json", ...TABLE_FORMATS]).default("json") });
const journalQuery = z.object({ from: isoDate.optional(), to: isoDate.optional(), source: z.enum(["OPENING_CASH", "INVOICE_PAYMENT", "CASH_ENTRY", "TRANSFER", "MANUAL"]).optional(), page: z.coerce.number().int().min(1).optional(), pageSize: z.coerce.number().int().min(1).max(100).optional() });
const req = (pathAndQuery: string) => new Request(`http://fms.test${pathAndQuery}`);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const STAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;
const sha = (b: Buffer | Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Permintaan rute laporan (sama dengan handler: parseQuery → runStatement → format). */
async function statementResponse(type: string, qs: string, alias: (s: string) => string): Promise<string> {
  vi.setSystemTime(new Date(NOW));
  const { format, ...filters } = parseQuery(req(`/api/finance/statements/${type}?${qs}`), routeQuery);
  const table = await runStatement(fx.finance, type, filters);
  if (format === "json") return alias(JSON.stringify({ data: table }));
  if (format === "csv") return alias(toCsv(table));
  if (format === "xlsx") return `sha256:${sha(await toXlsx(table))}`;
  return `sha256:${sha(await renderReportPdf(table, { companyName: "TRILOGIKA EDUTAMA", printedBy: fx.finance.name }))}`;
}

async function capture(): Promise<Record<string, string>> {
  const ids = new Map<string, string>(), stamps = new Map<string, string>();
  // createdAt diisi jam basis data (now()), bukan jam palsu: diganti alias berurutan seperti UUID (urutan & kesamaan tetap teruji).
  const alias = (s: string) => s
    .replace(UUID, (u) => { const k = u.toLowerCase(); if (!ids.has(k)) ids.set(k, `<id${ids.size + 1}>`); return ids.get(k)!; })
    .replace(STAMP, (t) => (t === NOW ? t : (stamps.get(t) ?? stamps.set(t, `<ts${stamps.size + 1}>`).get(t)!)));
  const bank = fx.coa["1-1200"]!, vat = fx.coa["2-1210"]!;
  const queries: [string, string][] = [];
  for (const t of ["income-statement", "balance-sheet", "cash-flow"]) {
    for (const range of ["", "from=2026-02-01&to=2026-03-31", "from=2026-03-01&to=2026-03-31"]) {
      for (const compare of ["", "compare=previous", "compare=year"]) queries.push([t, [range, compare].filter(Boolean).join("&")]);
    }
  }
  queries.push(["trial-balance", ""], ["trial-balance", "to=2026-02-28"], ["trial-balance", "to=2026-03-31&compare=previous"]);
  queries.push(["general-ledger", `accountId=${bank}`], ["general-ledger", `accountId=${vat}&from=2026-01-01&to=2026-03-31`], ["general-ledger", `accountId=${fx.coa["4-1100"]}&from=2026-02-01&to=2026-02-28`]);
  const out: Record<string, string> = {};
  for (const [type, qs] of queries) {
    for (const format of ["json", "csv", "xlsx", "pdf"]) {
      const q = [qs, format === "json" ? "" : `format=${format}`].filter(Boolean).join("&");
      out[`statements/${type}?${q.replace(UUID, (u) => (u === bank ? "<1-1200>" : u === vat ? "<2-1210>" : "<4-1100>"))}`] = await statementResponse(type, q, alias);
    }
  }
  vi.setSystemTime(new Date(NOW));
  for (const qs of [`accountId=${fx.bankAcctId}`, `accountId=${fx.cashAcctId}&from=2026-02-01&to=2026-03-31`]) {
    out[`ledger?${qs.replace(UUID, (u) => (u === fx.bankAcctId ? "<bank>" : "<kas>"))}`] = alias(JSON.stringify({ data: await getAccountLedger(fx.finance, parseQuery(req(`/api/finance/ledger?${qs}`), ledgerQuerySchema)) }));
  }
  for (const qs of ["", "from=2026-02-01&to=2026-03-31&pageSize=100", "source=INVOICE_PAYMENT&page=2&pageSize=3"]) {
    out[`journal-book?${qs}`] = alias(JSON.stringify({ data: await getJournalBook(fx.finance, parseQuery(req(`/api/finance/journal-book?${qs}`), journalQuery)) }));
  }
  return out;
}

describe("API laporan tanpa `basis` identik byte per byte dengan sebelum WP-04", () => {
  it("statements/:type (JSON, CSV, Excel, PDF), ledger, journal-book — dengan buku akrual nonaktif maupun aktif", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await resetDb();
    setDay("2026-01-02");
    fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
    await books();

    const off = await capture();
    // Buku akrual aktif sejak sebelum seluruh transaksi uji: tanpa `basis` keluaran tetap basis kas, tidak berubah sedikit pun.
    await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2026-02-01T00:00:00.000Z") } });
    const on = await capture();
    expect(Object.keys(on)).toEqual(Object.keys(off));
    for (const k of Object.keys(off)) expect(on[k], k).toBe(off[k]);

    const serialized = `${JSON.stringify(off, null, 1)}\n`;
    if (process.env.UPDATE_NOBASIS_GOLDEN === "1") {
      mkdirSync(path.dirname(BASELINE), { recursive: true });
      writeFileSync(BASELINE, serialized);
    }
    expect(existsSync(BASELINE), "baseline tidak ada — rekam dari kode SEBELUM perubahan (lihat komentar berkas)").toBe(true);
    const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as Record<string, string>;
    expect(Object.keys(off)).toEqual(Object.keys(baseline));
    for (const k of Object.keys(baseline)) expect(off[k], k).toBe(baseline[k]);
    expect(Object.keys(baseline).length).toBe(137); // 33 kueri laporan × 4 format + 2 buku kas + 3 buku jurnal
  }, 300_000);
});
