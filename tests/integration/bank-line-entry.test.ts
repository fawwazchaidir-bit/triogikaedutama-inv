import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { approveEntry, cancelPendingEntry, createEntry, rejectEntry, reverseEntry } from "@/server/services/cash-entries";
import {
  createEntryForLine, createStatement, deleteStatement, finalizeStatement, getStatementWorkspace, matchLine, unmatchLine,
} from "@/server/services/bank-reconciliation";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * "Catat dari mutasi" ANTI-GANDA: entri diikat ke baris rekening koran (bankLineId), pembuatan + pencocokan atomik,
 * satu baris hanya boleh punya satu entri aktif, disetujui → otomatis dicocokkan, dan entri yatim ditandai sebagai masalah.
 */
const YEAR = Number(todayIso("Asia/Jakarta").slice(0, 4));
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: `${YEAR}-01-01` });
});
afterAll(async () => { await prisma.$disconnect(); });

const BIAYA = () => ({ counterAccountId: fx.coa["6-1800"]! });
/** Rekening koran satu baris: BIAYA ADM Rp15.000 (keluar). Saldo bank awal 10.000.000 → akhir 9.985.000. */
async function oneLine() {
  const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: `${YEAR}-01-01`, periodEnd: `${YEAR}-01-31`, openingBalance: 10_000_000, closingBalance: 9_985_000, label: "uji", csv: { text: `Tanggal;Keterangan;Referensi;Debet;Kredit\n31/01/${YEAR};BIAYA ADM;;15.000;\n` } });
  const ws = await getStatementWorkspace(fx.finance, st.id);
  return { st, line: ws.lines[0]!.id };
}
const entries = () => prisma.cashEntry.findMany({ where: { amount: 15_000n, entryType: "ENTRY" }, orderBy: { createdAt: "asc" } });
const matchCount = () => prisma.bankMatch.count();
const ws = (id: string) => getStatementWorkspace(fx.finance, id);

describe("pengajuan ganda dari satu baris mutasi", () => {
  it("Staf mengulang aksi yang sama: pengajuan kedua ditolak dengan penjelasan; hanya 1 pengajuan", async () => {
    const { st, line } = await oneLine();
    expect((await createEntryForLine(fx.staff, line, BIAYA())).status).toBe("PENDING_APPROVAL");
    const e = await err(createEntryForLine(fx.staff, line, BIAYA()));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.message).toMatch(/sudah punya pengajuan yang menunggu persetujuan \(dicatat oleh/);
    expect(e?.extra).toMatchObject({ reason: "LINE_ENTRY_EXISTS", entryStatus: "PENDING" });
    expect(await entries()).toHaveLength(1);
    // pengguna lain (Finance Manager) juga tidak dapat membuat entri kedua untuk baris yang sama
    expect((await err(createEntryForLine(fx.finance, line, BIAYA())))?.extra).toMatchObject({ reason: "LINE_ENTRY_EXISTS" });
    expect(await entries()).toHaveLength(1);
    const w = await ws(st.id);
    expect(w.lines[0]!.claim).toMatchObject({ status: "PENDING", createdByName: expect.any(String) });
  });

  it("Finance Manager klik dua kali / dua tab bersamaan: tepat 1 entri berlaku + 1 pencocokan; tidak ada entri yatim", async () => {
    const { st, line } = await oneLine();
    const r = await Promise.allSettled([createEntryForLine(fx.finance, line, BIAYA()), createEntryForLine(fx.finance, line, BIAYA())]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const rej = (r.find((x) => x.status === "rejected") as PromiseRejectedResult).reason as AppError;
    expect(rej.code).toBe("CONFLICT");
    const e = await entries();
    expect(e.filter((x) => x.status === "APPROVED")).toHaveLength(1);
    expect(e).toHaveLength(1); // dulu: 2 entri berlaku
    expect(await matchCount()).toBe(1);
    const w = await ws(st.id);
    expect(w.outstanding).toHaveLength(0);
    expect(w.summary).toMatchObject({ difference: 0, canFinalize: true });
  });

  it("Staf dan Finance Manager bersamaan pada baris yang sama: hanya satu yang berhasil", async () => {
    const { line } = await oneLine();
    const r = await Promise.allSettled([createEntryForLine(fx.staff, line, BIAYA()), createEntryForLine(fx.finance, line, BIAYA())]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await entries()).toHaveLength(1);
  });

  it("indeks unik di database: dua pengajuan menunggu untuk baris yang sama ditolak walau service dilewati", async () => {
    const { line } = await oneLine();
    await createEntryForLine(fx.staff, line, BIAYA());
    const dup = prisma.cashEntry.create({ data: {
      entryDate: new Date(`${YEAR}-01-31T00:00:00Z`), direction: "OUT", amount: 15_000n, cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["6-1800"]!,
      description: "Biaya adm ganda", createdById: fx.staff.userId, status: "PENDING", bankLineId: line,
    } });
    await expect(dup).rejects.toMatchObject({ code: "P2002" });
  });
});

describe("pembuatan entri + pencocokan atomik", () => {
  it("pencocokan gagal setelah entri dibuat → seluruh transaksi dibatalkan: tidak ada entri berlaku yang tertinggal", async () => {
    const { st, line } = await oneLine();
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_fail_match() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'uji: pencocokan gagal'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_fail_match BEFORE INSERT ON bank_matches FOR EACH ROW EXECUTE FUNCTION test_fail_match()`);
    try {
      expect(await err(createEntryForLine(fx.finance, line, BIAYA()))).toBeTruthy();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_fail_match ON bank_matches`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_fail_match()`);
    }
    expect(await entries()).toHaveLength(0); // dulu: entri tertinggal dan berlaku
    expect(await prisma.auditLog.count({ where: { action: { in: ["expense.create", "cash.entry_create"] } } })).toBe(0);
    expect((await ws(st.id)).summary.bookBalance).toBe(10_000_000);
    // setelah gangguan hilang, pencatatan normal
    expect((await createEntryForLine(fx.finance, line, BIAYA())).status).toBe("MATCHED");
    expect(await entries()).toHaveLength(1);
  });

  it("rekening koran sudah final → ditolak sebelum entri dibuat", async () => {
    const { st, line } = await oneLine();
    await createEntryForLine(fx.finance, line, BIAYA());
    await finalizeStatement(fx.finance, st.id);
    expect((await err(createEntryForLine(fx.finance, line, BIAYA())))?.message).toMatch(/sudah difinalisasi/);
    expect(await entries()).toHaveLength(1);
  });
});

describe("persetujuan → dicocokkan otomatis", () => {
  it("pengajuan Staf disetujui Finance Manager: baris otomatis dicocokkan, selisih 0, dapat difinalisasi", async () => {
    const { st, line } = await oneLine();
    await createEntryForLine(fx.staff, line, BIAYA());
    expect((await ws(st.id)).summary.canFinalize).toBe(false);
    const [e] = await entries();
    await approveEntry(fx.finance, e!.id);
    const w = await ws(st.id);
    expect(w.lines[0]).toMatchObject({ matched: -15_000, claim: { status: "APPROVED" } });
    expect(w.lines[0]!.matches[0]).toMatchObject({ itemKey: `CASH_ENTRY:${e!.id}` });
    expect(w.summary).toMatchObject({ difference: 0, unmatchedLines: 0, canFinalize: true, problems: [] });
    const m = await prisma.bankMatch.findFirstOrThrow({ where: { lineId: line } });
    expect(m.matchedById).toBe(fx.finance.userId);
    await finalizeStatement(fx.finance, st.id);
  });

  it("rekening koran dihapus sebelum disetujui: persetujuan tetap berhasil (tanpa pencocokan, tanpa galat)", async () => {
    const { st, line } = await oneLine();
    await createEntryForLine(fx.staff, line, BIAYA());
    await deleteStatement(fx.finance, st.id);
    const [e] = await entries();
    expect((await approveEntry(fx.finance, e!.id)).status).toBe("APPROVED");
    expect(await matchCount()).toBe(0);
  });

  it("baris sudah dicocokkan dengan transaksi lain sebelum persetujuan: persetujuan berhasil, entri ditandai sebagai masalah (bukan transaksi beredar biasa)", async () => {
    const { st, line } = await oneLine();
    await createEntryForLine(fx.staff, line, BIAYA());
    const other = await createEntry(fx.finance, { entryDate: `${YEAR}-01-31`, cashAccountId: fx.bankAcctId, counterAccountId: fx.coa["6-1800"]!, amount: 15_000, description: "Biaya adm dicatat manual" });
    await matchLine(fx.finance, line, { items: [{ type: "CASH_ENTRY", id: other.id }] });
    const staffEntry = (await entries()).find((x) => x.createdById === fx.staff.userId)!;
    await approveEntry(fx.finance, staffEntry.id);
    const w = await ws(st.id);
    expect(w.summary.problems.join(" ")).toMatch(/1 entri kas yang dibuat dari mutasi \(baris 1\) belum dicocokkan/);
    expect(w.summary.canFinalize).toBe(false);
    expect(w.outstanding.find((i) => i.id === staffEntry.id)?.fromLineNo).toBe(1);
  });
});

describe("pengaman finalisasi: entri berlaku dari mutasi yang belum dicocokkan", () => {
  it("setelah pencocokan dilepas: ditandai sebagai masalah, finalisasi ditolak, pencatatan ulang ditolak, 'Cocokkan' memperbaikinya", async () => {
    const { st, line } = await oneLine();
    await createEntryForLine(fx.finance, line, BIAYA());
    await unmatchLine(fx.finance, line);
    let w = await ws(st.id);
    expect(w.lines[0]!.claim).toMatchObject({ status: "APPROVED" });
    expect(w.summary.problems.join(" ")).toMatch(/entri kas yang dibuat dari mutasi \(baris 1\) belum dicocokkan ke barisnya — cocokkan atau balikkan/);
    expect(w.outstanding[0]).toMatchObject({ fromLineNo: 1 });
    expect(w.summary.canFinalize).toBe(false);
    expect((await err(finalizeStatement(fx.finance, st.id)))?.code).toBe("CONFLICT");
    const again = await err(createEntryForLine(fx.finance, line, BIAYA()));
    expect(again?.message).toMatch(/sudah punya entri kas yang berlaku/);
    expect(await entries()).toHaveLength(1);
    await matchLine(fx.finance, line, { items: [{ type: "CASH_ENTRY", id: w.outstanding[0]!.id }] });
    w = await ws(st.id);
    expect(w.summary).toMatchObject({ canFinalize: true, problems: [] });
  });
});

describe("baris dibebaskan kembali", () => {
  it("pengajuan ditolak, dibatalkan pencatat, atau entri berlaku dibalikkan → baris dapat diajukan lagi", async () => {
    const { st, line } = await oneLine();
    // ditolak
    await createEntryForLine(fx.staff, line, BIAYA());
    await rejectEntry(fx.finance, (await entries())[0]!.id, { reason: "Nota tidak jelas" });
    expect((await ws(st.id)).lines[0]!.claim).toBeNull();
    // dibatalkan oleh pencatat
    await createEntryForLine(fx.staff, line, BIAYA());
    await cancelPendingEntry(fx.staff, (await entries()).find((x) => x.status === "PENDING")!.id);
    expect((await ws(st.id)).lines[0]!.claim).toBeNull();
    // diajukan lagi → disetujui → otomatis cocok → dilepas → entri dibalikkan → baris bebas
    await createEntryForLine(fx.staff, line, BIAYA());
    const pending = (await entries()).find((x) => x.status === "PENDING")!;
    await approveEntry(fx.finance, pending.id);
    await unmatchLine(fx.finance, line);
    await reverseEntry(fx.finance, pending.id, { reason: "Salah kategori" });
    expect((await ws(st.id)).lines[0]!.claim).toBeNull();
    expect((await createEntryForLine(fx.finance, line, BIAYA())).status).toBe("MATCHED");
  });
});
