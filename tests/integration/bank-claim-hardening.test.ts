import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { testYear } from "../helpers/dates";
import { approveEntry, createEntry, rejectEntry, reverseEntry } from "@/server/services/cash-entries";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { recordPayment } from "@/server/services/payments";
import { listCashAccounts } from "@/server/services/cash-accounts";
import {
  archiveStatement, autoMatchStatement, correctEntryForLine, createEntryForLine, createStatement, deleteStatement, finalizeStatement,
  getReconOverview, getStatementWorkspace, matchLine, unmatchLine,
} from "@/server/services/bank-reconciliation";
import { todayIso } from "@/lib/format";
import { AppError } from "@/server/errors";

/**
 * REKONSILIASI · PENGERASAN LANJUTAN: pengajuan tertunda menghalangi, persetujuan atomik ketat, hapus diblokir + arsip draft,
 * peringatan transaksi serupa, trigger keunikan entri aktif per baris, entri hanya ke baris asal, pembalikan entri tercocok, dan Koreksi atomik.
 */
const TODAY = todayIso("Asia/Jakarta");
const YEAR = testYear(TODAY);
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;

/** Koreksi dengan tampilan TERBARU (entri aktif saat ini): meniru pengguna yang baru memuat ulang halaman. */
const currentClaimId = async (lineId: string) => (await prisma.cashEntry.findFirst({ where: { bankLineId: lineId, entryType: "ENTRY", status: "APPROVED", reversal: { is: null } }, select: { id: true } }))?.id ?? randomUUID();
const correct = async (actor: Parameters<typeof correctEntryForLine>[0], lineId: string, body: Record<string, unknown>) =>
  correctEntryForLine(actor, lineId, { expectedEntryId: await currentClaimId(lineId), ...body });
let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: `${YEAR}-01-01` });
});
afterAll(async () => { await prisma.$disconnect(); });

const c = (code: string) => fx.coa[code]!;
const BIAYA = (extra: Record<string, unknown> = {}) => ({ counterAccountId: c("6-1800"), ...extra });
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const rp = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
type L = { date: string; desc: string; out?: number; in?: number };
/** Rekening koran DRAFT Bank Mandiri (saldo awal 10.000.000) dari baris-baris yang diberikan; mengembalikan id statement & id baris. */
async function stmt(lines: L[], periodEnd = `${YEAR}-01-31`, label = "uji") {
  const sum = lines.reduce((s, l) => s + (l.in ?? 0) - (l.out ?? 0), 0);
  const csv = `Tanggal;Keterangan;Referensi;Debet;Kredit\n${lines.map((l) => `${dmy(l.date)};${l.desc};;${l.out ? rp(l.out) : ""};${l.in ? rp(l.in) : ""}`).join("\n")}\n`;
  const st = await createStatement(fx.finance, { cashAccountId: fx.bankAcctId, periodStart: `${YEAR}-01-01`, periodEnd, openingBalance: 10_000_000, closingBalance: 10_000_000 + sum, label, csv: { text: csv } });
  const w = await getStatementWorkspace(fx.finance, st.id);
  return { st, lines: w.lines.map((x) => x.id) };
}
const one = (amount = 15_000, desc = "BIAYA ADM", date = `${YEAR}-01-31`) => stmt([{ date, desc, out: amount }], date);
const ws = (id: string) => getStatementWorkspace(fx.finance, id);
const manual = (amount: number, date = `${YEAR}-01-31`, desc = "Biaya lama") => createEntry(fx.finance, { entryDate: date, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1800"), amount, description: desc });
const bankBal = async () => (await listCashAccounts(fx.finance)).find((a) => a.name === "Bank Mandiri")!.balance;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
async function withoutTriggers<T>(tables: string[], fn: () => Promise<T>): Promise<T> {
  for (const t of tables) await sql(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  try { return await fn(); } finally { for (const t of tables) await sql(`ALTER TABLE ${t} ENABLE TRIGGER USER`); }
}

describe("1. pengajuan tertunda menghalangi pencocokan lain dan finalisasi", () => {
  it("skenario lengkap: transaksi lama ada, staf mengajukan, pencocokan otomatis melewati baris, finalisasi terhalang; tolak → cocokkan transaksi lama → final", async () => {
    const old = await manual(100_000);
    const { st, lines } = await one(100_000, "BIAYA BANK");
    const line = lines[0]!;
    // Staf tidak menyadari biaya itu sudah tercatat: sistem kini memperingatkan; untuk menguji jalur berikutnya, staf melanjutkan dengan alasan
    const warn = await err(createEntryForLine(fx.staff, line, BIAYA()));
    expect(warn?.code).toBe("DUPLICATE_SUSPECTED");
    await createEntryForLine(fx.staff, line, BIAYA({ confirmSimilar: true, similarReason: "Dikira biaya berbeda" }));
    const am = await autoMatchStatement(fx.finance, st.id);
    expect(am.matched).toBe(0); // baris dengan pengajuan tertunda DILEWATI
    const w = await ws(st.id);
    expect(w.lines[0]!.matched).toBe(0);
    expect(w.summary.problems.join(" ")).toMatch(/1 pengajuan dari mutasi \(baris 1\) masih menunggu persetujuan/);
    expect(w.summary.canFinalize).toBe(false);
    expect((await err(finalizeStatement(fx.finance, st.id)))?.code).toBe("CONFLICT");
    expect((await err(matchLine(fx.finance, line, { items: [{ type: "CASH_ENTRY", id: old.id }] })))?.extra).toMatchObject({ reason: "LINE_HAS_PENDING_CLAIM" });
    // jalur keluar: tolak pengajuan (alasan) → baris bebas → cocokkan transaksi lama → final
    const pending = await prisma.cashEntry.findFirstOrThrow({ where: { status: "PENDING" } });
    await rejectEntry(fx.finance, pending.id, { reason: "Biaya ini sudah tercatat sebelumnya" });
    expect((await autoMatchStatement(fx.finance, st.id)).matched).toBe(1);
    expect((await ws(st.id)).lines[0]!.matches[0]!.itemKey).toBe(`CASH_ENTRY:${old.id}`);
    await finalizeStatement(fx.finance, st.id);
    expect(await prisma.cashEntry.count({ where: { amount: 100_000n, status: "APPROVED" } })).toBe(1); // tidak ada biaya ganda di buku
  });

  it("DB menolak finalisasi bila masih ada pengajuan menunggu (walau service dilewati)", async () => {
    const { st, lines } = await one();
    await createEntryForLine(fx.staff, lines[0]!, BIAYA());
    // cocokkan baris dengan transaksi lain lewat SQL (melewati pengaman service) lalu coba finalisasi langsung di database
    const other = await manual(15_000);
    await withoutTriggers(["bank_matches"], () => prisma.bankMatch.create({ data: { statementId: st.id, lineId: lines[0]!, cashAccountId: fx.bankAcctId, sourceType: "CASH_ENTRY", sourceId: other.id, amount: -15_000n, method: "MANUAL", matchedById: fx.finance.userId } }));
    await expect(prisma.bankStatement.update({ where: { id: st.id }, data: { status: "FINALIZED", finalizedAt: new Date(), finalizedById: fx.finance.userId } })).rejects.toThrow(/menunggu persetujuan/);
  });
});

describe("2. persetujuan dan pencocokan berhasil bersama", () => {
  it("rekening koran asal sudah final (keadaan lama): persetujuan DIBATALKAN, pengajuan tetap menunggu, saldo kas tidak berubah", async () => {
    const { st, lines } = await one();
    await createEntryForLine(fx.staff, lines[0]!, BIAYA());
    const pending = await prisma.cashEntry.findFirstOrThrow({ where: { status: "PENDING" } });
    await withoutTriggers(["bank_statements"], () => sql(`UPDATE bank_statements SET status = 'FINALIZED', "finalizedAt" = now(), "finalizedById" = '${fx.finance.userId}' WHERE id = '${st.id}'`));
    const before = await bankBal();
    const e = await err(approveEntry(fx.finance, pending.id));
    expect(e?.code).toBe("CONFLICT");
    expect(e?.message).toBe("Pengajuan belum dapat disetujui karena rekening koran asalnya sudah difinalisasi. Periksa rekonsiliasi atau tolak pengajuan ini.");
    expect(e?.extra).toMatchObject({ reason: "APPROVAL_MATCH_FAILED" });
    expect((await prisma.cashEntry.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("PENDING");
    expect(await bankBal()).toBe(before);
    // pengajuan itu masih dapat ditolak dengan alasan
    expect((await rejectEntry(fx.finance, pending.id, { reason: "Rekening koran sudah final" })).status).toBe("REJECTED");
  });

  it("baris sudah dicocokkan dengan transaksi lain / baris sudah tidak ada: persetujuan ditolak dengan alasan yang jelas", async () => {
    const a = await one();
    await createEntryForLine(fx.staff, a.lines[0]!, BIAYA());
    const pendA = await prisma.cashEntry.findFirstOrThrow({ where: { status: "PENDING" } });
    const other = await manual(15_000, `${YEAR}-01-30`, "Biaya adm manual");
    await withoutTriggers(["bank_matches"], () => prisma.bankMatch.create({ data: { statementId: a.st.id, lineId: a.lines[0]!, cashAccountId: fx.bankAcctId, sourceType: "CASH_ENTRY", sourceId: other.id, amount: -15_000n, method: "MANUAL", matchedById: fx.finance.userId } }));
    const e = await err(approveEntry(fx.finance, pendA.id));
    expect(e?.message).toMatch(/karena baris mutasi sudah dicocokkan dengan transaksi lain\. Periksa rekonsiliasi atau tolak pengajuan ini\.$/);
    expect((await prisma.cashEntry.findUniqueOrThrow({ where: { id: pendA.id } })).status).toBe("PENDING");
  });

  it("baris asal sudah tidak ada (keadaan lama): persetujuan ditolak", async () => {
    const { st, lines } = await one();
    await createEntryForLine(fx.staff, lines[0]!, BIAYA());
    const pending = await prisma.cashEntry.findFirstOrThrow({ where: { status: "PENDING" } });
    await withoutTriggers(["bank_statements", "bank_statement_lines", "bank_matches"], () => sql(`DELETE FROM bank_statements WHERE id = '${st.id}'`));
    const e = await err(approveEntry(fx.finance, pending.id));
    expect(e?.message).toMatch(/karena baris mutasi asalnya sudah tidak ada/);
    expect((await prisma.cashEntry.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe("PENDING");
  });
});

describe("3. hapus draft diblokir; arsip draft menjaga riwayat dan memungkinkan impor ulang", () => {
  it("pengajuan menunggu → hapus dan arsip ditolak (selesaikan dulu)", async () => {
    const { st, lines } = await one();
    await createEntryForLine(fx.staff, lines[0]!, BIAYA());
    expect((await err(deleteStatement(fx.finance, st.id)))?.extra).toMatchObject({ reason: "STATEMENT_HAS_PENDING_ENTRIES" });
    expect((await err(archiveStatement(fx.finance, st.id, { reason: "Salah impor" })))?.extra).toMatchObject({ reason: "STATEMENT_HAS_PENDING_ENTRIES" });
    expect((await ws(st.id)).summary.bound).toEqual({ pending: 1, approved: 0 });
  });

  it("entri berlaku terikat → hapus ditolak (juga oleh database); arsip berhasil: pencocokan dilepas, entri utuh; impor ulang memakai entri lama", async () => {
    const { st, lines } = await one();
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    const e1 = await err(deleteStatement(fx.finance, st.id));
    expect(e1?.extra).toMatchObject({ reason: "STATEMENT_HAS_BOUND_ENTRIES" });
    expect(e1?.message).toMatch(/Arsipkan draft/);
    await expect(prisma.bankStatement.delete({ where: { id: st.id } })).rejects.toThrow(/terikat ke baris rekening koran ini/); // pagar database
    expect((await err(archiveStatement(fx.finance, st.id, { reason: "x" })))?.code).toBe("VALIDATION");

    const entry = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: lines[0]! } });
    await archiveStatement(fx.finance, st.id, { reason: "Salah mengunggah berkas bulan lain" });
    const arch = await ws(st.id);
    expect(arch.statement).toMatchObject({ status: "ARCHIVED", archiveReason: "Salah mengunggah berkas bulan lain" });
    expect(await prisma.bankMatch.count({ where: { statementId: st.id } })).toBe(0);
    const still = await prisma.cashEntry.findUniqueOrThrow({ where: { id: entry.id } });
    expect([still.status, still.bankLineId]).toEqual(["APPROVED", lines[0]!]); // entri & tautan riwayat tidak disentuh
    expect(await prisma.cashEntry.count({ where: { reversesEntryId: entry.id } })).toBe(0); // tidak dibalik
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "bank.statement_archive" } })).reason).toBe("Salah mengunggah berkas bulan lain");

    // arsip tidak menghalangi periode yang sama diimpor ulang; entri lama kini 'beredar' tanpa pengikat baris aktif
    expect((await getReconOverview(fx.finance)).find((o) => o.accountId === fx.bankAcctId)!.nextStart).toBe(`${YEAR}-01-01`);
    const again = await one();
    const w = await ws(again.st.id);
    expect(w.outstanding.find((i) => i.id === entry.id)).toMatchObject({ matchedIn: null });
    expect(w.outstanding.find((i) => i.id === entry.id)!.originLineId).toBeUndefined();
    // mencatat ulang ditahan oleh peringatan serupa (entri lama terdeteksi); pencocokan otomatis memakainya
    expect((await err(createEntryForLine(fx.finance, again.lines[0]!, BIAYA())))?.extra).toMatchObject({ reason: "SIMILAR_BOOK_ITEM" });
    expect((await autoMatchStatement(fx.finance, again.st.id)).matched).toBe(1);
    expect((await ws(again.st.id)).summary).toMatchObject({ difference: 0, canFinalize: true });
    expect(await prisma.cashEntry.count({ where: { amount: 15_000n, entryType: "ENTRY", status: "APPROVED" } })).toBe(1);
  });

  it("rekening koran yang diarsipkan bersifat riwayat: tidak dapat diubah, dicocokkan, difinalisasi, dihapus (service maupun database)", async () => {
    const { st, lines } = await one();
    await archiveStatement(fx.finance, st.id, { reason: "Salah impor" });
    const entryId = (await manual(15_000)).id;
    // Pemanggilan dibungkus fungsi dan dijalankan SATU PER SATU: menyusun janji lebih dulu membuat penolakan yang lebih cepat menjadi "unhandled rejection".
    const attempts: (() => Promise<unknown>)[] = [
      () => finalizeStatement(fx.finance, st.id), () => autoMatchStatement(fx.finance, st.id), () => deleteStatement(fx.finance, st.id), () => archiveStatement(fx.finance, st.id, { reason: "Dua kali" }),
      () => createEntryForLine(fx.finance, lines[0]!, BIAYA()), () => matchLine(fx.finance, lines[0]!, { items: [{ type: "CASH_ENTRY", id: entryId }] }),
    ];
    for (const attempt of attempts) expect((await err(attempt()))?.message).toMatch(/diarsipkan/);
    await expect(prisma.bankStatement.update({ where: { id: st.id }, data: { status: "DRAFT" } })).rejects.toThrow(/diarsipkan tidak dapat diubah/);
    await expect(prisma.bankStatement.delete({ where: { id: st.id } })).rejects.toThrow(/tidak dapat dihapus/);
  });

  it("draft tanpa entri terikat tetap dapat dihapus", async () => {
    const { st } = await one();
    await deleteStatement(fx.finance, st.id);
    expect(await prisma.bankStatement.count({ where: { id: st.id } })).toBe(0);
  });
});

describe("3b. peringatan transaksi buku serupa saat 'Catat dari mutasi'", () => {
  it("kandidat ditampilkan lengkap; lanjut hanya dengan alasan (tercatat di audit); mencocokkan ke kandidat adalah jalur yang benar", async () => {
    const old = await manual(15_000, `${YEAR}-01-29`, "Biaya adm sudah dicatat");
    const { st, lines } = await one();
    const warn = await err(createEntryForLine(fx.finance, lines[0]!, BIAYA()));
    expect(warn?.code).toBe("DUPLICATE_SUSPECTED");
    expect(warn?.extra?.reason).toBe("SIMILAR_BOOK_ITEM");
    const sim = (warn!.extra!.similar as { id: string; type: string; date: string; amount: number; label: string; accountName: string; recordedByName: string }[]);
    expect(sim).toHaveLength(1);
    expect(sim[0]).toMatchObject({ id: old.id, type: "CASH_ENTRY", date: `${YEAR}-01-29`, amount: -15_000, label: "Biaya adm sudah dicatat", accountName: "Bank Mandiri" });
    expect(sim[0]!.recordedByName.length).toBeGreaterThan(0);
    expect(await prisma.cashEntry.count()).toBe(1); // belum ada entri baru

    expect((await err(createEntryForLine(fx.finance, lines[0]!, BIAYA({ confirmSimilar: true }))))?.code).toBe("VALIDATION"); // alasan wajib
    expect((await err(createEntryForLine(fx.finance, lines[0]!, BIAYA({ confirmSimilar: true, similarReason: "abc" }))))?.code).toBe("VALIDATION");
    expect((await createEntryForLine(fx.finance, lines[0]!, BIAYA({ confirmSimilar: true, similarReason: "Biaya admin bulan berbeda, nominal sama" }))).status).toBe("MATCHED");
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: "bank.line_entry_similar_override" } })).reason).toBe("Biaya admin bulan berbeda, nominal sama");
    expect((await ws(st.id)).outstanding.map((i) => i.id)).toContain(old.id); // transaksi lama kini 'beredar' → terlihat dan dapat ditangani
  });

  it("jalur benar: cocokkan baris ke transaksi kandidat; baris yang sudah punya pengajuan/entri aktif tetap ditolak walau dikonfirmasi", async () => {
    const old = await manual(15_000, `${YEAR}-01-30`);
    const { st, lines } = await stmt([{ date: `${YEAR}-01-31`, desc: "BIAYA ADM", out: 15_000 }, { date: `${YEAR}-01-31`, desc: "BIAYA B", out: 20_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "CASH_ENTRY", id: old.id }] });
    await createEntryForLine(fx.staff, lines[1]!, BIAYA());
    const again = await err(createEntryForLine(fx.finance, lines[1]!, BIAYA({ confirmSimilar: true, similarReason: "Tetap catat saja" })));
    expect(again?.extra).toMatchObject({ reason: "LINE_ENTRY_EXISTS" });
    expect((await ws(st.id)).lines[0]!.matched).toBe(-15_000);
  });

  it("bukan serupa: nominal berbeda, tanggal di luar ±7 hari, sudah tercocok, atau terikat ke baris lain", async () => {
    await manual(16_000, `${YEAR}-01-30`); // nominal berbeda
    await manual(15_000, `${YEAR}-01-10`); // tanggal jauh
    const { lines } = await one(15_000, "BIAYA ADM", `${YEAR}-01-31`);
    expect((await createEntryForLine(fx.finance, lines[0]!, BIAYA())).status).toBe("MATCHED");
  });
});

describe("4. trigger keunikan entri aktif per baris (database)", () => {
  const raw = (line: string, status: "PENDING" | "APPROVED") => prisma.cashEntry.create({ data: {
    entryDate: new Date(`${YEAR}-01-31T00:00:00Z`), direction: "OUT", amount: 15_000n, cashAccountId: fx.bankAcctId, counterAccountId: c("6-1800"), description: "Uji trigger",
    createdById: fx.finance.userId, status, bankLineId: line, ...(status === "APPROVED" ? { approvedById: fx.finance.userId, approvedAt: new Date() } : {}),
  } });

  it("entri berlaku kedua untuk baris yang sama ditolak; setelah entri pertama dibalik, entri baru diizinkan", async () => {
    const { st, lines } = await one();
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    await expect(raw(lines[0]!, "APPROVED")).rejects.toMatchObject({ code: "P2002" }); // unique_violation dari trigger
    await expect(raw(lines[0]!, "PENDING")).rejects.toMatchObject({ code: "P2002" });
    // balikkan entri pertama (lepas pencocokan dulu) → klaim tidak lagi aktif → entri baru diizinkan
    await unmatchLine(fx.finance, lines[0]!);
    const first = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: lines[0]! } });
    await reverseEntry(fx.finance, first.id, { reason: "Salah kategori" });
    await expect(raw(lines[0]!, "APPROVED")).resolves.toBeTruthy();
    void st;
  });

  it("penyisipan bersamaan: tepat satu entri aktif yang lolos", async () => {
    const { lines } = await one();
    const r = await Promise.allSettled([raw(lines[0]!, "APPROVED"), raw(lines[0]!, "APPROVED"), raw(lines[0]!, "PENDING"), raw(lines[0]!, "APPROVED")]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.cashEntry.count({ where: { bankLineId: lines[0]! } })).toBe(1);
  });
});

describe("5. entri dari mutasi hanya dicocokkan ke baris asalnya", () => {
  it("manual ke baris lain ditolak; pencocokan otomatis hanya ke baris asal; trigger database menolak SQL langsung", async () => {
    const { st, lines } = await stmt([{ date: `${YEAR}-01-10`, desc: "BIAYA A", out: 15_000 }, { date: `${YEAR}-01-11`, desc: "BIAYA B", out: 15_000 }]);
    await createEntryForLine(fx.finance, lines[0]!, BIAYA({ confirmSimilar: true, similarReason: "uji" }));
    const e = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: lines[0]! } });
    await unmatchLine(fx.finance, lines[0]!);
    const bad = await err(matchLine(fx.finance, lines[1]!, { items: [{ type: "CASH_ENTRY", id: e.id }] }));
    expect(bad?.extra).toMatchObject({ reason: "ENTRY_BOUND_TO_OTHER_LINE" });
    expect(bad?.message).toMatch(/baris mutasi #1 dan hanya dapat dicocokkan ke baris asalnya/);
    await expect(prisma.bankMatch.create({ data: { statementId: st.id, lineId: lines[1]!, cashAccountId: fx.bankAcctId, sourceType: "CASH_ENTRY", sourceId: e.id, amount: -15_000n, method: "MANUAL", matchedById: fx.finance.userId } })).rejects.toThrow(/hanya dapat dicocokkan ke baris asalnya/);
    // otomatis: jumlah sama dan tanggal berdekatan dengan baris B, tetapi entri hanya kembali ke baris A
    const am = await autoMatchStatement(fx.finance, st.id);
    expect(am.matched).toBe(1);
    const w = await ws(st.id);
    expect(w.lines[0]!.matches.map((m) => m.itemKey)).toEqual([`CASH_ENTRY:${e.id}`]);
    expect(w.lines[1]!.matched).toBe(0);
  });

  it("keadaan lama (entri tercocok ke baris lain): ditandai sebagai entri yatim, bukan 'tercocok'", async () => {
    const { st, lines } = await stmt([{ date: `${YEAR}-01-10`, desc: "BIAYA A", out: 15_000 }, { date: `${YEAR}-01-11`, desc: "BIAYA B", out: 15_000 }]);
    await createEntryForLine(fx.finance, lines[0]!, BIAYA({ confirmSimilar: true, similarReason: "uji" }));
    const e = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: lines[0]! } });
    await unmatchLine(fx.finance, lines[0]!);
    await withoutTriggers(["bank_matches"], () => prisma.bankMatch.create({ data: { statementId: st.id, lineId: lines[1]!, cashAccountId: fx.bankAcctId, sourceType: "CASH_ENTRY", sourceId: e.id, amount: -15_000n, method: "MANUAL", matchedById: fx.finance.userId } }));
    const w = await ws(st.id);
    expect(w.summary.problems.join(" ")).toMatch(/1 entri kas yang dibuat dari mutasi \(baris 1\) belum dicocokkan ke barisnya/);
    expect(w.summary.canFinalize).toBe(false);
  });
});

describe("5b. pembalikan entri yang tercocok", () => {
  it("pada rekening koran DRAFT ditolak dengan arahan; pada rekening koran FINAL juga ditolak (aturan K2: tidak ada kas palsu)", async () => {
    const { st, lines } = await one();
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    const e = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: lines[0]! } });
    const blocked = await err(reverseEntry(fx.finance, e.id, { reason: "Salah kategori" }));
    expect(blocked?.extra).toMatchObject({ reason: "ITEM_MATCHED_IN_STATEMENT", statementStatus: "DRAFT" });
    expect(blocked?.message).toMatch(/gunakan Koreksi/);
    expect(blocked?.message).toMatch(/refund/);
    expect(await prisma.cashEntry.count({ where: { reversesEntryId: e.id } })).toBe(0);
    await finalizeStatement(fx.finance, st.id);
    expect((await err(reverseEntry(fx.finance, e.id, { reason: "Koreksi setelah final" })))?.extra).toMatchObject({ reason: "ITEM_MATCHED_IN_STATEMENT", statementStatus: "FINALIZED" });
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(0);
  });
});

describe("6. Koreksi atomik", () => {
  /** Rekening koran yang periodenya mencakup HARI INI dengan satu baris bertanggal hari ini. */
  const current = (date = TODAY) => stmt([{ date, desc: "BIAYA ADM", out: 15_000 }], TODAY);

  it("balik + pengganti + cocok ulang dalam satu transaksi: riwayat utuh, baris tercocok {asli, pembalik, pengganti}, selisih 0, dapat difinalisasi", async () => {
    const { st, lines } = await current();
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    const orig = await prisma.cashEntry.findFirstOrThrow({ where: { bankLineId: lines[0]! } });
    const res = await correct(fx.finance, lines[0]!, { counterAccountId: c("6-1600"), reason: "Biaya admin salah dikategorikan" });
    const rev = await prisma.cashEntry.findUniqueOrThrow({ where: { id: res.reversalId } });
    expect([rev.entryType, rev.reversesEntryId, rev.direction, rev.status]).toEqual(["REVERSAL", orig.id, "IN", "APPROVED"]);
    const rep = await prisma.cashEntry.findUniqueOrThrow({ where: { id: res.replacementId } });
    expect([rep.counterAccountId, rep.bankLineId, rep.status, Number(rep.amount), rep.direction]).toEqual([c("6-1600"), lines[0]!, "APPROVED", 15_000, "OUT"]);
    expect(rep.entryDate.toISOString().slice(0, 10)).toBe(TODAY);
    const w = await ws(st.id);
    expect(w.lines[0]!.matches.map((m) => m.itemKey).sort()).toEqual([`CASH_ENTRY:${orig.id}`, `CASH_ENTRY:${res.reversalId}`, `CASH_ENTRY:${res.replacementId}`].sort());
    expect(w.lines[0]!.claim).toMatchObject({ entryId: res.replacementId, status: "APPROVED" });
    expect(w.summary).toMatchObject({ difference: 0, unmatchedLines: 0, canFinalize: true, problems: [] });
    expect(w.outstanding).toHaveLength(0);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "bank.entry_correct" } });
    expect([log.reason, log.actorId]).toEqual(["Biaya admin salah dikategorikan", fx.finance.userId]);
    await finalizeStatement(fx.finance, st.id);
  });

  it("izin dan prasyarat: Staf ditolak; kategori harus berbeda; baris harus tercocok dengan entri dari baris itu; alasan wajib", async () => {
    const { lines } = await current();
    expect((await err(correct(fx.staff, lines[0]!, { counterAccountId: c("6-1600"), reason: "Salah kategori" })))?.code).toBe("FORBIDDEN");
    expect((await err(correct(fx.finance, lines[0]!, { counterAccountId: c("6-1600"), reason: "Salah kategori" })))?.extra).toMatchObject({ reason: "CORRECTION_NOT_APPLICABLE" }); // belum ada entri
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    expect((await err(correct(fx.finance, lines[0]!, { counterAccountId: c("6-1800"), reason: "Salah kategori" })))?.code).toBe("VALIDATION");
    expect((await err(correct(fx.finance, lines[0]!, { counterAccountId: c("6-1600"), reason: "x" })))?.code).toBe("VALIDATION");
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(0);
  });

  it("periode rekening koran tidak mencakup hari ini: ditolak dengan arahan, tidak ada yang berubah", async () => {
    const { lines } = await one(); // periode Januari (lampau)
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    const e = await err(correct(fx.finance, lines[0]!, { counterAccountId: c("6-1600"), reason: "Salah kategori" }));
    expect(e?.extra).toMatchObject({ reason: "CORRECTION_OUT_OF_PERIOD" });
    expect(e?.message).toMatch(/tanggal\/periode tidak diubah otomatis/);
    expect(await prisma.cashEntry.count()).toBe(1);
    expect(await prisma.bankMatch.count()).toBe(1);
  });

  it("buku ditutup untuk HARI KOREKSI: SELURUH koreksi dibatalkan (tidak ada pembalik, tidak ada pengganti, pencocokan utuh)", async () => {
    const { st, lines } = await current(`${YEAR}-01-15`);
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    await withoutTriggers(["company_settings"], () => prisma.companySettings.update({ where: { id: 1 }, data: { booksLockedThrough: new Date(`${TODAY}T00:00:00Z`) } }));
    const e = await err(correct(fx.finance, lines[0]!, { counterAccountId: c("6-1600"), reason: "Salah kategori" }));
    expect(e?.extra).toMatchObject({ reason: "CORRECTION_PERIOD_CLOSED" });
    expect(e?.message).toMatch(/kebijakan koreksi/);
    expect(await prisma.cashEntry.count()).toBe(1);
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(0);
    const w = await ws(st.id);
    expect(w.lines[0]!.matches).toHaveLength(1);
    expect(w.summary.canFinalize).toBe(true);
  });

  it("dua pengguna Koreksi dari TAMPILAN YANG SAMA (kategori berbeda): tepat satu berhasil; yang kedua ditolak STALE_VIEW dan diminta memuat ulang", async () => {
    const { st, lines } = await current();
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    const seen = await currentClaimId(lines[0]!); // kedua pengguna membuka dialog saat entri aktif = ini
    const r = await Promise.allSettled([
      correctEntryForLine(fx.finance, lines[0]!, { expectedEntryId: seen, counterAccountId: c("6-1600"), reason: "Koreksi pertama" }),
      correctEntryForLine(fx.finance, lines[0]!, { expectedEntryId: seen, counterAccountId: c("6-1700"), reason: "Koreksi kedua" }),
    ]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const lost = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect((lost.reason as AppError).extra).toMatchObject({ reason: "STALE_VIEW" });
    expect((lost.reason as AppError).message).toMatch(/Muat ulang halaman/);
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(1);
    expect(await prisma.cashEntry.count({ where: { bankLineId: lines[0]!, entryType: "ENTRY", status: "APPROVED", reversal: { is: null } } })).toBe(1);
    expect((await ws(st.id)).summary).toMatchObject({ difference: 0, canFinalize: true });
    // setelah memuat ulang (entri aktif terbaru), Koreksi berikutnya sah
    expect((await correct(fx.finance, lines[0]!, { counterAccountId: c("6-1800"), reason: "Koreksi setelah muat ulang" })).replacementId).toBeTruthy();
  });

  it("Koreksi dari tampilan lama secara BERURUTAN ditolak STALE_VIEW; tanpa expectedEntryId ditolak validasi", async () => {
    const { lines } = await current();
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    const seen = await currentClaimId(lines[0]!);
    await correctEntryForLine(fx.finance, lines[0]!, { expectedEntryId: seen, counterAccountId: c("6-1600"), reason: "Koreksi pertama" });
    const e = await err(correctEntryForLine(fx.finance, lines[0]!, { expectedEntryId: seen, counterAccountId: c("6-1700"), reason: "Dari tampilan lama" }));
    expect(e?.extra).toMatchObject({ reason: "STALE_VIEW" });
    expect((await err(correctEntryForLine(fx.finance, lines[0]!, { counterAccountId: c("6-1700"), reason: "Tanpa versi tampilan" })))?.code).toBe("VALIDATION");
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(1);
  });

  it("dua koreksi bersamaan ke kategori yang SAMA dari tampilan yang sama: tepat satu berhasil", async () => {
    const { lines } = await current();
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    const seen = await currentClaimId(lines[0]!);
    const r = await Promise.allSettled([
      correctEntryForLine(fx.finance, lines[0]!, { expectedEntryId: seen, counterAccountId: c("6-1600"), reason: "Koreksi pertama" }),
      correctEntryForLine(fx.finance, lines[0]!, { expectedEntryId: seen, counterAccountId: c("6-1600"), reason: "Koreksi kedua sama" }),
    ]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.cashEntry.count({ where: { entryType: "REVERSAL" } })).toBe(1);
  });

  it("rekening koran final: Koreksi ditolak", async () => {
    const { st, lines } = await current();
    await createEntryForLine(fx.finance, lines[0]!, BIAYA());
    await finalizeStatement(fx.finance, st.id);
    expect((await err(correct(fx.finance, lines[0]!, { counterAccountId: c("6-1600"), reason: "Salah kategori" })))?.message).toMatch(/sudah difinalisasi/);
  });
});

describe("7. setoran gabungan tetap berfungsi", () => {
  it("satu baris dicocokkan dengan beberapa pembayaran invoice (total persis); mutasi yang belum ada di buku dicatat sebagai SATU entri", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { invoiceDate: `${YEAR}-01-02` }))).id);
    const p1 = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: `${YEAR}-01-12`, amount: 5_000_000, method: "Transfer", reference: "SETOR-1" });
    const p2 = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: `${YEAR}-01-12`, amount: 3_000_000, method: "Transfer", reference: "SETOR-2" });
    const { st, lines } = await stmt([{ date: `${YEAR}-01-13`, desc: "SETORAN GABUNGAN", in: 8_000_000 }, { date: `${YEAR}-01-20`, desc: "SETORAN LAIN", in: 4_000_000 }]);
    await matchLine(fx.finance, lines[0]!, { items: [{ type: "PAYMENT", id: p1.id }, { type: "PAYMENT", id: p2.id }] });
    let w = await ws(st.id);
    expect(w.lines[0]).toMatchObject({ matched: 8_000_000, claim: null });
    // total yang tidak persis sama dengan sisa baris ditolak (tidak ada pencocokan sebagian)
    const p3 = await recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId: inv.id, paymentDate: `${YEAR}-01-20`, amount: 1_000_000, method: "Transfer", reference: "SETOR-3" });
    expect((await err(matchLine(fx.finance, lines[1]!, { items: [{ type: "PAYMENT", id: p3.id }] })))?.code).toBe("VALIDATION");
    w = await ws(st.id);
    expect(w.lines[1]!.matched).toBe(0);
    // mutasi yang belum ada di buku: dicatat dari mutasi sebagai SATU entri
    expect((await createEntryForLine(fx.finance, lines[1]!, { counterAccountId: c("4-2100") })).status).toBe("MATCHED");
    expect((await err(createEntryForLine(fx.finance, lines[1]!, { counterAccountId: c("4-2100") })))?.code).toBe("CONFLICT");
  });
});
