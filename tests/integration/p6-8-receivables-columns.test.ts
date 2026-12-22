import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { runReport } from "@/server/services/reports";
import { toCsv } from "@/server/export";

/**
 * P6-8 (audit 21 Des): laporan Piutang dan Invoice Jatuh Tempo — urutan kolom lama (sebelum PR #5) tidak bergeser; kolom nota kredit (WP-05)
 * ditambahkan di AKHIR baris, sehingga pembaca CSV/Excel yang memakai posisi kolom tidak rusak saat deploy (pola R6-A3).
 */
const OLD = ["Nomor", "Pelanggan", "Tanggal", "Jatuh Tempo", "Total Invoice", "Dibayar", "Sisa Tagihan", "Hari Terlambat", "Umur Piutang"];
let fx: Fixtures;
beforeEach(async () => { await resetDb(); fx = await seedFixtures({ finance: true }); });
afterAll(async () => { await prisma.$disconnect(); });

describe("P6-8 urutan kolom laporan piutang", () => {
  for (const type of ["receivables", "overdue"]) {
    it(`${type}: kolom lama di posisi semula, Nota Kredit & Sisa setelah Nota Kredit di akhir (laporan & header CSV)`, async () => {
      const t = await runReport(fx.finance, type, {});
      const labels = t.columns.map((c) => c.label);
      expect(labels).toEqual([...OLD, "Nota Kredit", "Sisa setelah Nota Kredit"]);
      expect(t.columns.slice(-2).map((c) => c.key)).toEqual(["credited", "afterCredit"]);
      const header = toCsv(t).split(/\r?\n/).find((l) => l.includes("Sisa Tagihan"))!;
      expect(header.split(",").map((h) => h.replace(/^"|"$/g, ""))).toEqual([...OLD, "Nota Kredit", "Sisa setelah Nota Kredit"]);
    });
  }
});
