import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { csv, csvLine, importCsv, settlementWorld, type SettlementWorld } from "../helpers/settlement";

/**
 * Tahap R (review adversarial independen PR #7) — pencocokan settlement Midtrans.
 *
 * R-1: berkas CSV yang teksnya dipotong tepat di tengah pasangan surrogate (emoji) tidak boleh membuat impor gagal 500. Teks sel dipotong ke 60 karakter
 *      (`label`) dan kutipan pesan ke 40 karakter (`echo`); pemotongan polos membelah emoji sehingga tersisa separuh pasangan (bukan UTF-8 sah) yang ditolak driver
 *      saat menulis `integration_settlement_rows` / `integration_settlement_batches.errors`.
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
