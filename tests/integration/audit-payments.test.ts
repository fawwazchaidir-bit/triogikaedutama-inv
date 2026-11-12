import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { legacyPayment, resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, reversePayment } from "@/server/services/payments";
import { createEntry } from "@/server/services/cash-entries";
import { createStatement, finalizeStatement } from "@/server/services/bank-reconciliation";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";

/**
 * `npm run db:audit-payments` — audit HANYA-BACA atas pembayaran lama tanpa akun kas/bank (bahan pemeriksaan Finance sebelum pengaitan Tahap 2).
 * Membuktikan: (1) penanda penahan benar (sebelum saldo awal, rekonsiliasi FINAL, periode ditutup, mirip entri kas, sudah dibalik); (2) tidak mengubah data apa pun.
 */
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
});
afterAll(async () => { await prisma.$disconnect(); });

const run = () => {
  try {
    return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/audit-payments.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
};
const inv = async (date = "2026-01-13") => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: date, paymentTermDays: 30 }))).id);
const fingerprint = async () => (await prisma.$queryRawUnsafe<{ t: string; n: number; h: string }[]>(
  `SELECT 'payments' AS t, count(*)::int AS n, md5(coalesce(string_agg(p::text, '|' ORDER BY p.id), '')) AS h FROM payments p
   UNION ALL SELECT 'audit_logs', count(*)::int, md5(coalesce(string_agg(a::text, '|' ORDER BY a.id), '')) FROM audit_logs a
   UNION ALL SELECT 'cash_entries', count(*)::int, md5(coalesce(string_agg(c::text, '|' ORDER BY c.id), '')) FROM cash_entries c
   UNION ALL SELECT 'invoices', count(*)::int, md5(coalesce(string_agg(i::text, '|' ORDER BY i.id), '')) FROM invoices i`));

describe("audit pembayaran lama tanpa akun (db:audit-payments)", () => {
  it("tanpa data lama → 'tidak ada yang perlu dikaitkan'; pembayaran berakun tidak dicantumkan", async () => {
    const i = await inv();
    await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: i.id, paymentDate: "2026-02-01", amount: 1_000_000, method: "Transfer", requestKey: randomUUID() });
    const r = run();
    expect(r.code, r.text).toBe(0);
    expect(r.text).toContain("Pembayaran invoice TANPA akun: 0");
    expect(r.text).toContain("Tidak ada data lama yang perlu dikaitkan");
  });

  it("penanda penahan benar per pembayaran + ringkasan; skrip TIDAK mengubah data apa pun", async () => {
    const base = { method: "Transfer", cashAccountId: fx.bankAcctId };
    // P1: lama, tanpa akun, tanggal biasa (Maret) → tanpa penanda
    const i1 = await inv();
    await legacyPayment(fx.finance, { ...base, invoiceId: i1.id, paymentDate: "2026-03-10", amount: 1_000_000, reference: "P1" }, { unallocated: true });
    // P2: lama, tanpa akun, bertanggal SEBELUM saldo awal (20 Des 2025)
    const i2 = await inv("2025-12-01");
    await legacyPayment(fx.finance, { ...base, invoiceId: i2.id, paymentDate: "2026-01-05", amount: 2_000_000, reference: "P2" }, { unallocated: true, date: "2025-12-20" });
    // P3: lama, tanpa akun, Februari, ada entri kas masuk bernominal sama ±7 hari → MIRIP-ENTRI
    const i3 = await inv("2026-02-01");
    await legacyPayment(fx.finance, { ...base, invoiceId: i3.id, paymentDate: "2026-02-05", amount: 3_000_000, reference: "P3" }, { unallocated: true });
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-02-03", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 3_000_000, description: "Setoran bernominal sama", reference: "SET-3" });
    // P4: lama, tanpa akun, lalu DIBALIK
    const i4 = await inv("2026-03-01");
    const p4 = await legacyPayment(fx.finance, { ...base, invoiceId: i4.id, paymentDate: "2026-03-12", amount: 500_000, reference: "P4" }, { unallocated: true });
    await reversePayment(fx.finance, p4.id, { reason: "Dicatat ulang" });
    // P5: pembayaran BERAKUN biasa — tidak boleh muncul
    const i5 = await inv("2026-03-01");
    await recordPayment(fx.finance, { ...base, invoiceId: i5.id, paymentDate: "2026-03-15", amount: 700_000, requestKey: randomUUID(), reference: "P5" });

    // rekonsiliasi FINAL bank Januari + periode Januari ditutup (akhir 31 Jan 2026 ≥ tanggal P2, < tanggal lainnya)
    const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: "2026-01-01", periodEnd: "2026-01-31", openingBalance: 10_000_000, closingBalance: 10_000_000, label: "Januari", lines: [] });
    await finalizeStatement(fx.finance, st.id);
    const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 1 });
    await closePeriod(fx.finance, { year: 2026, month: 1, acknowledge: list.checks.filter((c) => !c.ok).map((c) => c.id), note: "Tutup Januari (uji audit)" });

    const before = await fingerprint();
    const r = run();
    expect(r.code, r.text).toBe(0);
    expect(await fingerprint()).toEqual(before); // HANYA-BACA

    const lines = r.text.split("\n");
    const line = (ref: string) => lines.find((l) => l.includes(`${ref}`)) ?? "";
    expect(r.text).toContain("Pembayaran invoice TANPA akun: 4");
    // baris diurutkan menurut tanggal; identifikasi lewat tanggal+nominal
    const l1 = lines.find((l) => l.startsWith("2026-03-10"))!;
    const l2 = lines.find((l) => l.startsWith("2025-12-20"))!;
    const l3 = lines.find((l) => l.startsWith("2026-02-05"))!;
    const l4 = lines.find((l) => l.startsWith("2026-03-12"))!;
    expect(l1).toContain("tanpa penanda penahan");
    expect(l2).toMatch(/SEBELUM-SALDO-AWAL/);
    expect(l2).toMatch(/REKON-FINAL/);
    expect(l2).toMatch(/PERIODE-TUTUP/);
    expect(l3).toMatch(/MIRIP-ENTRI\(1\)/);
    expect(l3).not.toMatch(/REKON-FINAL|PERIODE-TUTUP|SEBELUM-SALDO-AWAL/); // Februari melewati akhir Januari
    expect(l4).toContain("sudah-dibalik");
    expect(r.text).not.toContain("P5");
    expect(line("Ringkasan")).toContain("1 tanpa penanda penahan");
    expect(r.text).toMatch(/1 sebelum saldo awal · 1 terdampak rekonsiliasi FINAL · 1 terdampak periode tutup · 1 mirip entri kas \(cek dobel catat\) · 1 sudah dibalik/);
    expect(r.text).toContain("Jangan membalik/mencatat ulang pembayaran ini secara manual sebelum Tahap 2");
  });
});
