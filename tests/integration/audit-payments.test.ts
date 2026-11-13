import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { legacyPayment, resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment, reversePayment } from "@/server/services/payments";
import { createEntry } from "@/server/services/cash-entries";
import { autoMatchStatement, createStatement, finalizeStatement } from "@/server/services/bank-reconciliation";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";

/**
 * `npm run db:audit-payments` — audit database lengkap atas SEMUA pembayaran, HANYA-BACA (bahan pemeriksaan Finance sebelum/ sesudah pengaitan Tahap 2).
 * Membuktikan: (1) kelima kelompok pemeriksaan + penahan per akun tujuan benar pada data campuran; (2) hasil jujur: rekening terisi yang belum terbukti DISEBUT belum terbukti;
 * (3) skrip tidak mengubah data apa pun.
 */
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
});
afterAll(async () => { await prisma.$disconnect(); });

const run = (...args: string[]) => {
  try {
    return { code: 0, text: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/audit-payments.ts", ...args], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (x) { const y = x as { status?: number; stdout?: string; stderr?: string }; return { code: y.status ?? 99, text: `${y.stdout ?? ""}${y.stderr ?? ""}` }; }
};
const inv = async (date = "2026-01-13") => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: date, paymentTermDays: 30 }))).id);
const fingerprint = async () => (await prisma.$queryRawUnsafe<{ t: string; n: number; h: string }[]>(
  `SELECT 'payments' AS t, count(*)::int AS n, md5(coalesce(string_agg(p::text, '|' ORDER BY p.id), '')) AS h FROM payments p
   UNION ALL SELECT 'audit_logs', count(*)::int, md5(coalesce(string_agg(a::text, '|' ORDER BY a.id), '')) FROM audit_logs a
   UNION ALL SELECT 'cash_entries', count(*)::int, md5(coalesce(string_agg(c::text, '|' ORDER BY c.id), '')) FROM cash_entries c
   UNION ALL SELECT 'payment_account_checks', count(*)::int, md5(coalesce(string_agg(k::text, '|' ORDER BY k.id), '')) FROM payment_account_checks k
   UNION ALL SELECT 'invoices', count(*)::int, md5(coalesce(string_agg(i::text, '|' ORDER BY i.id), '')) FROM invoices i`));

describe("audit pembayaran (db:audit-payments)", () => {
  it("tanpa pembayaran → 0 baris; hanya pembayaran berakun yang TERBUKTI bank → tidak ada baris yang perlu diperhatikan, tetapi --all menampilkannya", async () => {
    const empty = run();
    expect(empty.code, empty.text).toBe(0);
    expect(empty.text).toContain("Baris pembayaran diperiksa (SEMUA): 0");

    const i = await inv();
    const p = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: i.id, paymentDate: "2026-02-01", amount: 1_000_000, method: "Transfer", requestKey: randomUUID(), reference: "TERBUKTI-1" });
    const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: "2026-02-01", periodEnd: "2026-02-28", openingBalance: 10_000_000, closingBalance: 11_000_000, label: "Feb", lines: [{ txDate: "2026-02-01", description: "TRF", reference: null, amount: 1_000_000 }] });
    await autoMatchStatement(fx.finance, st.id);
    const r = run();
    expect(r.code, r.text).toBe(0);
    expect(r.text).toContain("Baris pembayaran diperiksa (SEMUA): 1");
    expect(r.text).toMatch(/Rekening terisi: 1 pembayaran → TERBUKTI 1 cocok mutasi bank \+ 0 dikonfirmasi Finance; BELUM TERBUKTI 0/);
    expect(r.text).not.toContain("TERBUKTI-1"); // tidak berbendera & terbukti → tidak dicetak
    expect(run("--all").text).toContain(`2026-02-01`);
    expect(p.id).toBeTruthy();
  });

  it("kelima kelompok + penahan per akun tujuan benar pada data campuran (rekon FINAL, periode ditutup); jujur soal rekening belum terbukti; skrip TIDAK mengubah data", async () => {
    const base = { method: "Transfer", cashAccountId: fx.bankAcctId };
    // P1: lama, tanpa akun, Maret → boleh dikaitkan
    const i1 = await inv();
    await legacyPayment(fx.finance, { ...base, invoiceId: i1.id, paymentDate: "2026-03-10", amount: 1_000_000, reference: "P1" }, { unallocated: true });
    // P2: lama, tanpa akun, bertanggal SEBELUM saldo awal (20 Des 2025) → akun mana pun DITAHAN
    const i2 = await inv("2025-12-01");
    await legacyPayment(fx.finance, { ...base, invoiceId: i2.id, paymentDate: "2026-01-05", amount: 2_000_000, reference: "P2" }, { unallocated: true, date: "2025-12-20" });
    // P3: lama, tanpa akun, Februari, ada entri kas masuk bernominal sama ±7 hari → MUNGKIN-GANDA
    const i3 = await inv("2026-02-01");
    await legacyPayment(fx.finance, { ...base, invoiceId: i3.id, paymentDate: "2026-02-05", amount: 3_000_000, reference: "P3" }, { unallocated: true });
    await createEntry(fx.finance, { requestKey: randomUUID(), entryDate: "2026-02-03", cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["4-2200"], direction: "IN", amount: 3_000_000, description: "Setoran bernominal sama", reference: "SET-3" });
    // P4: lama, tanpa akun, lalu DIBALIK
    const i4 = await inv("2026-03-01");
    const p4 = await legacyPayment(fx.finance, { ...base, invoiceId: i4.id, paymentDate: "2026-03-12", amount: 500_000, reference: "P4" }, { unallocated: true });
    await reversePayment(fx.finance, p4.id, { reason: "Dicatat ulang" });
    // P5: pembayaran BERAKUN, Tunai pada akun Bank → rekening MUNGKIN SALAH
    const i5 = await inv("2026-03-01");
    await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: i5.id, paymentDate: "2026-03-15", amount: 700_000, method: "Tunai", requestKey: randomUUID(), reference: "P5" });
    // P6: pembayaran berakun biasa, tidak berbendera tetapi BELUM TERBUKTI (tak ada mutasi bank / konfirmasi)
    const i6 = await inv("2026-03-01");
    await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: i6.id, paymentDate: "2026-03-16", amount: 900_000, method: "Transfer", requestKey: randomUUID(), reference: "P6" });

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
    const row = (prefix: string) => lines.find((l) => l.startsWith(prefix)) ?? "";
    const l1 = row("2026-03-10"), l2 = row("2025-12-20"), l3 = row("2026-02-05"), l4 = row("2026-03-12"), l5 = row("2026-03-15"), l6 = row("2026-03-16");

    expect(r.text).toContain("Baris pembayaran diperiksa (SEMUA): 6"); // pembalik P4 ikut sebagai bukti pada P4, bukan baris sendiri
    expect(l1).toMatch(/TANPA-AKUN/);
    expect(l2).toMatch(/TANPA-AKUN/);
    expect(l2).toMatch(/SEBELUM-SALDO-AWAL/);
    expect(l3).toMatch(/MUNGKIN-GANDA/);
    expect(l4).toMatch(/ADA-PEMBALIKAN/);
    expect(l5).toMatch(/AKUN-MUNGKIN-SALAH/);
    expect(l6).toMatch(/bukti=NONE/);
    expect(l6).toContain("✓"); // tak ada bendera, tetapi tetap dicantumkan karena belum terbukti
    expect(l6).not.toMatch(/PERLU-TINDAKAN/);

    // penahan per akun tujuan untuk yang tanpa akun: tanggal P2 mendahului saldo awal SEMUA akun; Januari FINAL/ditutup menahan akun bank; Maret boleh
    const alloc = (prefix: string) => { const i = lines.findIndex((l) => l.startsWith(prefix)); return lines.slice(i + 1, i + 6).find((l) => l.includes("pengaitan per akun tujuan")) ?? ""; };
    expect(alloc("2026-03-10")).toMatch(/Bank Mandiri: boleh/);
    expect(alloc("2025-12-20")).toMatch(/Bank Mandiri: DITAHAN \(BEFORE_OPENING/);
    expect(alloc("2025-12-20")).not.toMatch(/boleh/);
    expect(alloc("2025-12-20")).toMatch(/Bank Mandiri: DITAHAN \(BEFORE_OPENING,PERIOD_CLOSED,RECON_FINAL\)/);
    expect(alloc("2025-12-20")).toMatch(/Kas Kecil: DITAHAN \(BEFORE_OPENING,PERIOD_CLOSED\)/);

    // ringkasan jujur
    expect(r.text).toMatch(/1\. tanpa akun\s+: 4/); // P1, P2, P3, P4
    expect(r.text).toMatch(/Rekening terisi: 2 pembayaran → TERBUKTI 0 cocok mutasi bank \+ 0 dikonfirmasi Finance; BELUM TERBUKTI 2 \(1 di antaranya ada petunjuk keliru\)/);
    expect(r.text).toContain("TIDAK membuktikan bahwa rekening yang belum terbukti sudah benar");
    expect(r.text).toContain("tanpa tombol timpa");
  });

  it("--invoice: hanya invoice itu + pemeriksaan DP; --all mencetak semua baris", async () => {
    const i1 = await inv(), i2 = await inv();
    await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: i1.id, paymentDate: "2026-02-01", amount: 1_000_000, method: "Transfer", requestKey: randomUUID(), reference: "A" });
    await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: i2.id, paymentDate: "2026-02-02", amount: 2_000_000, method: "Transfer", requestKey: randomUUID(), reference: "B" });
    const one = run("--invoice", i1.number!);
    expect(one.code, one.text).toBe(0);
    expect(one.text).toContain("Baris pembayaran diperiksa (invoice");
    expect(one.text).toMatch(/: 1\n/);
    expect(one.text).toContain("PEMERIKSAAN DP");
    const missing = run("--invoice", "99999");
    expect(missing.code, missing.text).toBe(0);
    expect(missing.text).toContain("tidak ditemukan");
    expect(run("--all").text.match(/^2026-02-0\d/gm)).toHaveLength(2);
  });
});
