import { execFileSync } from "node:child_process";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { setAccrualStart } from "../helpers/accrual-era";
import { D } from "../helpers/participant-payload";
import { csv, csvLine, importCsv, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { checkRunningAccrualBook } from "@/server/services/accrual-integrity";

/**
 * Tahap R (review adversarial independen PR #7) — pencocokan settlement Midtrans.
 *
 * R-1: berkas CSV yang teksnya dipotong tepat di tengah pasangan surrogate (emoji) tidak boleh membuat impor gagal 500. Teks sel dipotong ke 60 karakter
 *      (`label`) dan kutipan pesan ke 40 karakter (`echo`); pemotongan polos membelah emoji sehingga tersisa separuh pasangan (bukan UTF-8 sah) yang ditolak driver
 *      saat menulis `integration_settlement_rows` / `integration_settlement_batches.errors`.
 * R-4: pencocokan settlement TIDAK menggeser buku akrual maupun kas — invarian akrual dan `db:reconcile` (skrip sungguhan) bersih SESUDAH alur web + impor yang
 *      membalik keputusan (cocok → selisih → cocok), dan sidik jari tabel buku (termasuk tabel akrual) identik sebelum/sesudah seluruh impor.
 */
let w: SettlementWorld;
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});

describe("R-1: teks berkas dipotong tanpa membelah emoji (impor tidak boleh 500)", () => {
  it("status 60+ karakter dengan emoji tepat di batas potong: impor sukses, tidak ada separuh pasangan surrogate yang tersimpan", async () => {
    await w.web("REV-1", {}, "rev-1-trx");
    const status = `${"a".repeat(59)}😀`; // karakter ke-60 = separuh depan emoji
    const r = await importCsv(w.fx.admin, csv(csvLine("REV-1", "rev-1-trx", "1004440.00", status)));
    expect(r.counts.rows).toBe(1);
    const rows = await prisma.$queryRaw<{ st: string | null; detail: string | null }[]>`SELECT "statusText" AS st, detail FROM integration_settlement_rows`;
    expect(rows).toHaveLength(1);
    expect(LONE.test(rows[0]!.st ?? "")).toBe(false);
    expect(LONE.test(rows[0]!.detail ?? "")).toBe(false);
  });

  it("baris ditolak yang kutipan nominalnya terpotong di tengah emoji: impor sukses dan pesan galat tersimpan utuh", async () => {
    await w.web("REV-2", {}, "rev-2-trx");
    const bad = `Rp${"1".repeat(37)}😀 sen`; // kutipan 40 karakter jatuh tepat di tengah emoji
    const r = await importCsv(w.fx.admin, csv(csvLine("REV-2", "rev-2-trx", "1004440.00"), csvLine("REV-X", "x-trx", bad)));
    expect(r.counts.rows).toBe(1);
    expect(r.counts.errors).toBe(1);
    const b = await prisma.integrationSettlementBatch.findFirstOrThrow();
    expect(LONE.test(JSON.stringify(b.errors))).toBe(false);
  });
});

describe("R-4: buku akrual tidak bergeser oleh pencocokan settlement (invarian + db:reconcile bersih sesudah impor dan pembalikan)", () => {
  const LEDGER = [
    "payments", "invoices", "invoice_items", "revenue_recognition_plans", "cash_accounts", "cash_entries", "cash_transfers", "journal_entries", "journal_lines", "coa_accounts",
    "accrual_journals", "accrual_journal_lines", "credit_notes", "accounting_periods", "accounting_period_accrual_snapshots", "accrual_openings",
  ];
  const fingerprint = async () => {
    const out: Record<string, string> = {};
    for (const t of LEDGER) out[t] = (await prisma.$queryRawUnsafe<{ h: string }[]>(`SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`))[0]!.h;
    return out;
  };
  const reconcile = () => {
    try {
      return { code: 0, out: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
    } catch (e) {
      const x = e as { status?: number; stdout?: string; stderr?: string };
      return { code: x.status ?? 99, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
    }
  };

  it("era akrual (S = D(45)): DP + pembayaran penuh web, impor COCOK/SELISIH lalu pembalikan keduanya → sidik jari buku identik, db:reconcile kode keluar 0, buku akrual berjalan tanpa galat", async () => {
    await setAccrualStart(D(45));
    await w.web("AKR-1", {}, "akr-1-trx");
    await w.web("AKR-2", { payment: { kind: "penuh", amount: 3_250_000, serviceFee: 0, grossAmount: 3_250_000 } }, "akr-2-trx");
    const before = await fingerprint();
    const base = reconcile();
    expect(base.code, base.out).toBe(0);

    const a = await importCsv(w.fx.admin, csv(csvLine("AKR-1", "akr-1-trx", "1004440.00"), csvLine("AKR-2", "akr-2-trx", "3240000.00")));
    expect([a.counts.matched, a.counts.mismatch]).toEqual([1, 1]);
    const b = await importCsv(w.fx.admin, csv(csvLine("AKR-1", "akr-1-trx", "1004440.00", "refund"), csvLine("AKR-2", "akr-2-trx", "3250000.00")));
    expect(b.counts.changed).toBe(2); // AKR-1 cocok → selisih (refund), AKR-2 selisih → cocok

    expect(await fingerprint()).toEqual(before);
    const run = await checkRunningAccrualBook();
    expect(run, "buku akrual berjalan (S ≤ hari ini)").not.toBeNull();
    expect(run!.diagnostics).toEqual([]);
    expect(run!.errors).toEqual([]);
    const after = reconcile();
    expect(after.code, after.out).toBe(0);
  }, 180_000);
});
