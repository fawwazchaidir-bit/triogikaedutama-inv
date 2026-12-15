import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import type { Actor } from "@/server/actor";
import { resetDb } from "../helpers/db";
import { BENCH_DATA_VERSION, BENCH_START, seedVolume, ym as ymOf, type SeedReport } from "./accrual-volume";
import { loadGl } from "@/server/services/finance-ledger";
import { accrualCrossChecks, getAccrualVatBalanceToday, getAccrualVatSummary, loadAccrualGl, runAccrualStatement } from "@/server/services/accrual-ledger";
import { closePeriod, getPeriodChecklist, listPeriods, reopenPeriod } from "@/server/services/periods";
import { getTaxOverview, getVatSummary } from "@/server/services/finance-tax";
import { checkRunningAccrualBook } from "@/server/services/accrual-integrity";
import { deriveAccrual } from "@/lib/accounting/accrual/derive";
import { checkAccrualInvariants, checkProfitBridge } from "@/lib/accounting/accrual/invariants";
import { addCalendarDays } from "@/lib/finance/due-date";

/**
 * B-09 (P1) — BENCHMARK pemuat buku akrual & tutup buku pada volume 3 tahun buku akrual (+1 tahun pra-S). Lihat tests/bench/accrual-volume.ts untuk asumsi
 * volume. Data dibangun sekali (±puluhan menit) lalu dipakai ulang selama versi/skala/jumlah bulan sama (`COMMENT ON DATABASE`); BENCH_RESEED=1 memaksa ulang.
 *
 * Target (INSTRUKSI-P0 §6): tutup buku < 10 detik. Hasil ditulis ke BENCH_OUT (bawaan bench-results/accrual-bench.json).
 */
const SCALE = Number(process.env.BENCH_SCALE ?? 1);
const MONTHS = Number(process.env.BENCH_MONTHS ?? 48); // Des 2022 … Nov 2026
const RUNS = Number(process.env.BENCH_RUNS ?? 3);
const CLOSE_BUDGET_MS = Number(process.env.BENCH_CLOSE_BUDGET_MS ?? 10_000);
const OUT = process.env.BENCH_OUT ?? path.resolve("bench-results/accrual-bench.json");

const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };

async function timed<T>(runs: number, fn: () => Promise<T> | T): Promise<{ ms: number; all: number[]; last: T }> {
  const all: number[] = [];
  let last!: T;
  for (let k = 0; k < runs; k++) { const t = performance.now(); last = await fn(); all.push(Math.round(performance.now() - t)); }
  return { ms: median(all), all, last };
}

afterAll(async () => { vi.useRealTimers(); await prisma.$disconnect(); });

describe("B-09 benchmark buku akrual (volume 3 tahun)", () => {
  it("mengukur pemuat, daftar periksa, tutup buku, halaman Tutup Buku & Pajak, laporan, dan rekonsiliasi §12", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const log = (m: string) => process.stdout.write(`[bench] ${m}\n`);
    const db = new URL(process.env.DATABASE_URL!).pathname.slice(1);
    const tag = `${BENCH_DATA_VERSION} scale=${SCALE} months=${MONTHS}`;
    const comment = (await prisma.$queryRawUnsafe<{ c: string | null }[]>(`SELECT shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = $1`, db))[0]?.c ?? null;
    let seed: SeedReport | null = null;
    if (process.env.BENCH_RESEED === "1" || comment !== tag) {
      log(`membangun data volume (${tag}); data lama: ${comment ?? "tidak ada"}`);
      await resetDb();
      seed = await seedVolume({ scale: SCALE, months: MONTHS, log });
      log(`data selesai dalam ${(seed.seedMs / 60_000).toFixed(1)} menit`);
    } else log(`memakai data yang sudah ada (${tag})`);

    const last = ymOf(MONTHS - 1);
    const end = monthEnd(last.y, last.m);
    vi.setSystemTime(new Date(`${addCalendarDays(end, 3)}T03:00:00.000Z`));
    const u = await prisma.user.findUniqueOrThrow({ where: { email: "finance@test.local" } });
    const fin: Actor = { userId: u.id, email: u.email, name: u.name, role: u.role, ip: "127.0.0.1", userAgent: "bench" };
    const yearFrom = `${last.y}-01-01`;

    const volume = {
      invoices: await prisma.invoice.count({ where: { status: { in: ["ISSUED", "CANCELLED"] } } }),
      invoiceItems: await prisma.invoiceItem.count(),
      payments: await prisma.payment.count(),
      cashEntries: await prisma.cashEntry.count(),
      vendorBills: await prisma.vendorBill.count(),
      creditNotes: await prisma.creditNote.count(),
      accrualJournals: await prisma.accrualJournal.count(),
      prepaidSchedules: await prisma.prepaidSchedule.count(),
      closedPeriods: await prisma.accountingPeriod.count({ where: { status: "CLOSED" } }),
      accrualSnapshots: await prisma.accountingPeriodAccrualSnapshot.count({ where: { supersededAt: null } }),
    };
    log(`volume: ${JSON.stringify(volume)}`);

    const m: Record<string, { ms: number; all: number[] }> = {};
    const rec = async <T,>(name: string, fn: () => Promise<T> | T, runs = RUNS) => { const r = await timed(runs, fn); m[name] = { ms: r.ms, all: r.all }; log(`${name.padEnd(44)} ${String(r.ms).padStart(7)} ms  ${JSON.stringify(r.all)}`); return r.last; };

    // Pemuat
    await rec("loadGl (buku kas, s.d. akhir bulan)", () => loadGl(end));
    const gl = await rec("loadAccrualGl (s.d. akhir bulan)", () => loadAccrualGl(end));
    log(`baris buku kas ${gl.input.entries.length} entri; baris akrual ${gl.lines.length}; diagnostik ${gl.result.diagnostics.length}`);
    // Rincian CPU (tanpa DB) atas masukan yang sama
    await rec("  deriveAccrual (CPU saja)", () => deriveAccrual(gl.input, { diagnose: true }));
    await rec("  accrualCrossChecks (CPU saja)", () => accrualCrossChecks(gl, end));
    await rec("  checkAccrualInvariants 1 tanggal (CPU)", () => checkAccrualInvariants(gl.input, gl.result, [end]));
    const i7 = await rec("  checkProfitBridge S…akhir bulan (CPU)", () => checkProfitBridge(gl.input, gl.result, gl.startDate, end));
    expect(i7, "I-7 harus bersih pada data volume (B-07)").toEqual([]);

    // Tutup buku
    await rec("getPeriodChecklist (bulan terakhir)", () => getPeriodChecklist(fin, { year: last.y, month: last.m }));
    const list = await getPeriodChecklist(fin, { year: last.y, month: last.m });
    const hardFail = list.checks.filter((c) => c.severity === "HARD" && !c.ok);
    expect(hardFail, `daftar periksa ${last.y}-${last.m} harus lolos WAJIB`).toEqual([]);
    const ack = list.checks.filter((c) => !c.ok && c.severity === "SOFT").map((c) => c.id);
    const closeRuns: number[] = [];
    for (let k = 0; k < RUNS; k++) {
      const t = performance.now();
      await closePeriod(fin, { year: last.y, month: last.m, acknowledge: ack, note: `Benchmark tutup ${k + 1}` });
      closeRuns.push(Math.round(performance.now() - t));
      await reopenPeriod(fin, { year: last.y, month: last.m, reason: `Benchmark buka kembali ${k + 1}` });
    }
    m["closePeriod (bulan terakhir)"] = { ms: median(closeRuns), all: closeRuns };
    log(`${"closePeriod (bulan terakhir)".padEnd(44)} ${String(median(closeRuns)).padStart(7)} ms  ${JSON.stringify(closeRuns)}`);

    // Halaman
    await rec("halaman Tutup Buku (listPeriods)", () => listPeriods(fin));
    await rec("halaman Pajak (ringkasan + PPN akrual hari ini)", () => Promise.all([getTaxOverview(fin), getAccrualVatBalanceToday(fin)]));
    await rec("halaman Pajak tab PPN (kas + akrual, 1 bulan)", async () => { const v = await getVatSummary(fin, { from: `${end.slice(0, 7)}-01`, to: end }); return getAccrualVatSummary(fin, { from: v.from, to: v.to }); });
    for (const type of ["income-statement", "balance-sheet", "deferred-revenue", "profit-bridge", "payables", "prepaid-expenses", "customer-advances"] as const) {
      await rec(`laporan akrual ${type} (YTD)`, () => runAccrualStatement(fin, type, { from: yearFrom, to: end, compare: "none" }));
    }
    await rec("db:reconcile §12 (checkRunningAccrualBook)", () => checkRunningAccrualBook(addCalendarDays(end, 3)), 1);

    const result = {
      version: BENCH_DATA_VERSION, scale: SCALE, months: MONTHS, from: BENCH_START, to: end, measuredAt: new Date().toISOString(), node: process.version,
      volume, metricsMs: m, seed: seed ? { seedMinutes: +(seed.seedMs / 60_000).toFixed(1), counts: seed.counts, closeMsPerMonth: seed.closeMs } : null,
      closeBudgetMs: CLOSE_BUDGET_MS,
    };
    mkdirSync(path.dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(result, null, 2));
    log(`hasil ditulis ke ${OUT}`);
    expect(m["closePeriod (bulan terakhir)"]!.ms, `tutup buku harus < ${CLOSE_BUDGET_MS} ms`).toBeLessThan(CLOSE_BUDGET_MS);
  });
});
