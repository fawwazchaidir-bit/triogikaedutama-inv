import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import {
  accrualTemplatesNotRecorded, createAccrualJournal, createAccrualTemplate, getAccrualJournalByRequestKey, listAccrualJournals, listPendingAccrualTemplates,
  reverseAccrualJournal, updateAccrualTemplate,
} from "@/server/services/accrual-journals";
import { loadAccrualGl } from "@/server/services/accrual-ledger";
import { loadGl } from "@/server/services/finance-ledger";
import { createEntry } from "@/server/services/cash-entries";
import { checkAccrualInvariants, netBalance } from "@/lib/accounting/accrual/invariants";
import { profitBridge } from "@/lib/accounting/accrual/bridge";
import { deriveLines, glIncome, trialBalance } from "@/lib/accounting/ledger";
import { AppError } from "@/server/errors";

/**
 * JURNAL PENYESUAIAN AKRUAL (WP-06) — service + trigger database. Jam uji dibekukan (10 Feb 2027), S = 1 Jan 2027.
 *   • hitung tangan lewat buku akrual nyata (loadAccrualGl) + buku kas tidak berubah 1 rupiah;
 *   • anti-ganda (ID permintaan, jurnal serupa, templat bulan yang sama), pembalikan (bulan yang sama, OPENING, sekali saja), periode tertutup;
 *   • SQL langsung: setiap pagar trigger diuji dengan sisipan/ubahan mentah.
 */
let fx: Fixtures;
let tick = 0;
const c = (code: string) => fx.coa[code]!;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const setAccrualStart = (d: string | null) => prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: d ? new Date(`${d}T00:00:00.000Z`) : null } });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const sqlErr = async (q: string) => ((await prisma.$executeRawUnsafe(q).then(() => null, (e: Error) => e)) as Error | null)?.message ?? "";
/** Satu transaksi SQL mentah (pagar COMMIT/tertunda ikut diuji). */
const withoutTriggers = async <T>(tables: string[], fn: () => Promise<T>): Promise<T> => {
  for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  try { return await fn(); } finally { for (const t of tables) await prisma.$executeRawUnsafe(`ALTER TABLE ${t} ENABLE TRIGGER USER`); }
};
const txErr = async (stmts: string[]) => ((await prisma.$transaction(async (tx) => { for (const s of stmts) await tx.$executeRawUnsafe(s); }).then(() => null, (e: Error) => e)) as Error | null)?.message ?? "";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-02-10");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2027-01-01" });
  await setAccrualStart("2027-01-01");
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

const L = (code: string, debit: number, credit: number) => ({ accountId: c(code), debit, credit });
const salary = (over: Record<string, unknown> = {}) => ({
  requestKey: randomUUID(), kind: "ACCRUED_EXPENSE", journalDate: "2027-01-31", description: "Gaji Januari dibayar Februari",
  lines: [L("6-1100", 1_000_000, 0), L("2-1400", 0, 1_000_000)], ...over,
});
const post = (body: Record<string, unknown>, actor = fx.finance) => createAccrualJournal(actor, body, { requireKey: true });
const cashSnapshot = async (upTo = "2027-12-31") => { const { input, coa } = await loadGl(upTo); return trialBalance(deriveLines(input), coa, upTo).rows; };

describe("hitung tangan lewat buku akrual nyata", () => {
  it("beban masih harus dibayar Januari + pembayaran kas Februari: beban Januari 1 jt, Februari 0; 2-1400 nol mulai 1 Feb; buku kas tidak berubah; I-1…I-5 & jembatan laba", async () => {
    const before = await cashSnapshot();
    const j = await post(salary());
    expect(j).toMatchObject({ number: "JA-000001", kind: "ACCRUED_EXPENSE", autoReverse: true, autoReverseOn: "2027-02-01", total: 1_000_000, belowMateriality: false });
    await createEntry(fx.finance, { entryDate: "2027-02-05", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1100"), direction: "OUT", amount: 1_000_000, description: "Gaji Januari" });
    const after = await cashSnapshot();
    const accrualFree = (rows: typeof before) => rows.filter((r) => r.code !== "6-1100" && !r.code.startsWith("1-1"));
    expect(accrualFree(after)).toEqual(accrualFree(before)); // satu-satunya perubahan buku kas adalah entri kasnya sendiri
    const gl = await loadAccrualGl("2027-02-28");
    expect(checkAccrualInvariants(gl.input, gl.result, ["2027-01-01", "2027-01-31", "2027-02-01", "2027-02-28"])).toEqual([]);
    expect([netBalance(gl.result.lines, c("2-1400"), "2027-01-31"), netBalance(gl.result.lines, c("2-1400"), "2027-02-01")]).toEqual([-1_000_000, 0]);
    expect(glIncome(gl.lines, gl.coa, "2027-01-01", "2027-01-31").netProfit).toBe(-1_000_000);
    expect(glIncome(gl.lines, gl.coa, "2027-02-01", "2027-02-28").netProfit).toBe(glIncome(gl.result.cashLines, gl.coa, "2027-02-01", "2027-02-28").netProfit + 1_000_000);
    const b = profitBridge({ coa: gl.coa, cashLines: gl.result.cashLines, accrualLines: gl.result.lines, from: "2027-01-01", to: "2027-02-28" });
    expect([b.unexplained, b.otherAccounts]).toEqual([0, []]);
    // buku kas tidak membaca tabel jurnal akrual sama sekali
    expect((await loadGl("2027-12-31")).input.manual).toEqual([]);
  });

  it("OPENING (§5.3) bertanggal S otomatis; Dr 3-2100 / Cr 2-1400 + pembalik pada S; dibalik → hilang dari buku", async () => {
    const j = await post({ requestKey: randomUUID(), kind: "OPENING", description: "Gaji Desember 2026 dibayar Januari", lines: [L("6-1100", 3_000_000, 0), L("2-1400", 0, 3_000_000)] });
    expect(j).toMatchObject({ journalDate: "2027-01-01", autoReverse: true, autoReverseOn: "2027-01-01" });
    let gl = await loadAccrualGl("2027-01-31");
    expect(gl.result.opening.accruedExpenses.total).toBe(3_000_000);
    expect(netBalance(gl.result.lines, c("2-1400"), "2027-01-01")).toBe(0);
    expect(glIncome(gl.lines, gl.coa, "2027-01-01", "2027-01-31").netProfit - glIncome(gl.result.cashLines, gl.coa, "2027-01-01", "2027-01-31").netProfit).toBe(3_000_000);
    const r = await reverseAccrualJournal(fx.finance, j.id, { reason: "Ternyata sudah dibayar Desember" });
    expect(r).toMatchObject({ entryType: "REVERSAL", journalDate: "2027-01-01" });
    gl = await loadAccrualGl("2027-01-31");
    expect(gl.result.opening.accruedExpenses.total).toBe(0);
    expect(gl.result.lines.filter((l) => l.source === "ACCRUAL_JOURNAL")).toEqual([]);
    expect(checkAccrualInvariants(gl.input, gl.result, ["2027-01-01", "2027-01-31"])).toEqual([]);
  });
});

describe("validasi service", () => {
  it("akun: hanya akun penyesuaian (kas/bank, piutang, utang, ditangguhkan, uang muka, 4-1900, ekuitas ditolak); bentuk per jenis; seimbang; tanggal", async () => {
    for (const code of ["1-1200", "1-1100", "1-1300", "1-1450", "2-1100", "2-1300", "2-1310", "3-2100", "3-2200", "4-1900", "1-1500"]) {
      const e = await err(post(salary({ lines: [L("6-1100", 1_000, 0), L(code, 0, 1_000)], kind: "OTHER" })));
      expect(e?.code, code).toBe("VALIDATION");
    }
    expect((await err(post(salary({ lines: [L("6-1100", 1_000, 0), L("4-2100", 0, 1_000)] }))))?.message).toMatch(/kredit 2-1400/);
    expect((await err(post(salary({ kind: "ACCRUED_REVENUE", lines: [L("6-1100", 1_000, 0), L("4-1100", 0, 1_000)] }))))?.message).toMatch(/debit 1-1310/);
    expect((await err(post(salary({ lines: [L("6-1100", 1_000, 0), L("2-1400", 0, 999)] }))))?.message).toMatch(/tidak seimbang/);
    expect((await err(post(salary({ journalDate: "2027-02-11" }))))?.fieldErrors).toHaveProperty("journalDate");
    expect((await err(post(salary({ journalDate: "2026-12-31" }))))?.fieldErrors).toHaveProperty("journalDate");
    expect((await err(post(salary({ kind: "OPENING", journalDate: "2027-01-02" }))))?.fieldErrors).toHaveProperty("journalDate");
    expect((await err(post(salary({ kind: "OPENING", journalDate: undefined, autoReverse: false }))))?.fieldErrors).toHaveProperty("autoReverse");
    expect((await err(post(salary({ kind: "OPENING", journalDate: undefined, lines: [L("1-1310", 1_000, 0), L("2-1400", 0, 1_000)] }))))?.message).toMatch(/pembuka hanya boleh/);
    expect((await err(post(salary({ journalDate: undefined }))))?.fieldErrors).toHaveProperty("journalDate");
    expect((await err(post(salary({ extra: 1 }))))?.code).toBe("VALIDATION"); // skema ketat
    await setAccrualStart(null);
    expect((await err(post(salary())))?.code).toBe("CONFLICT");
    expect(await prisma.accrualJournal.count()).toBe(0);
  });

  it("pendapatan masih harus diterima & 4-1100 boleh; OTHER tanpa pembalik otomatis; materialitas hanya peringatan", async () => {
    const r = await post(salary({ kind: "ACCRUED_REVENUE", description: "Program selesai, invoice Februari", lines: [L("1-1310", 300_000, 0), L("4-1100", 0, 300_000)] }));
    expect(r).toMatchObject({ autoReverse: true, belowMateriality: true });
    const o = await post(salary({ kind: "OTHER", description: "Koreksi akrual", lines: [L("6-1300", 600_000, 0), L("2-1400", 0, 600_000)] }));
    expect(o).toMatchObject({ autoReverse: false, autoReverseOn: null, belowMateriality: false });
  });
});

describe("anti-ganda", () => {
  it("ID + isi sama → replay; isi beda / pengguna lain → REQUEST_KEY_MISMATCH; pemulihan menurut ID; serentak → tepat satu", async () => {
    const body = salary();
    const a = await post(body);
    expect(await post(body)).toMatchObject({ id: a.id, replayed: true });
    expect((await err(post({ ...body, description: "Gaji lain" })))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect((await err(post(body, fx.admin)))?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    expect((await err(post({ ...body, requestKey: undefined })))?.code).toBe("VALIDATION");
    expect(await getAccrualJournalByRequestKey(fx.finance, body.requestKey)).toMatchObject({ id: a.id });
    expect(await getAccrualJournalByRequestKey(fx.admin, body.requestKey)).toBeNull();
    const twin = salary({ journalDate: "2027-02-03", description: "Gaji serentak", lines: [L("6-1200", 5_000_000, 0), L("2-1400", 0, 5_000_000)] });
    const [x, y] = await Promise.all([post(twin), post(twin)]);
    expect(x.id).toBe(y.id);
    expect(await prisma.accrualJournal.count()).toBe(2);
  });

  it("jurnal serupa (isi sama ±7 hari) ditahan; lanjut dengan alasan; templat yang sama pada bulan yang sama ditahan", async () => {
    await post(salary());
    const e = await err(post(salary({ journalDate: "2027-01-28", description: "Gaji lagi" })));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra).toMatchObject({ reason: "SIMILAR_JOURNAL", similar: { matchedBy: "ISI_SAMA", number: "JA-000001" } });
    expect((await err(post(salary({ journalDate: "2027-01-28", confirmDuplicate: true, duplicateReason: "x" }))))?.code).toBe("VALIDATION");
    expect((await post(salary({ journalDate: "2027-01-28", confirmDuplicate: true, duplicateReason: "Gaji karyawan kontrak terpisah" }))).number).toBe("JA-000002");
    const t = await createAccrualTemplate(fx.finance, { kind: "ACCRUED_EXPENSE", name: "Honor asesor", accountId: c("5-1100"), estimatedAmount: 2_000_000 });
    await post(salary({ templateId: t.id, journalDate: "2027-02-05", description: "Honor asesor Februari", lines: [L("5-1100", 2_000_000, 0), L("2-1400", 0, 2_100_000), L("6-1300", 100_000, 0)] }));
    const dup = await err(post(salary({ templateId: t.id, journalDate: "2027-02-09", description: "Honor asesor Februari (2)", lines: [L("5-1100", 2_500_000, 0), L("2-1400", 0, 2_500_000)] })));
    expect(dup?.extra).toMatchObject({ similar: { matchedBy: "TEMPLAT_SUDAH_DICATAT" } });
  });
});

describe("pembalikan", () => {
  it("bulan yang sama: dibalik hari ini, pembalik otomatis batal; sekali saja; setelah tanggal 1 bulan berikutnya ditolak; OTHER kapan saja", async () => {
    const feb = await post(salary({ journalDate: "2027-02-05", description: "Sewa Februari", lines: [L("6-1200", 4_000_000, 0), L("2-1400", 0, 4_000_000)] }));
    const r = await reverseAccrualJournal(fx.finance, feb.id, { reason: "Salah bulan" });
    expect(r).toMatchObject({ entryType: "REVERSAL", journalDate: "2027-02-10", reversesId: feb.id });
    expect((await err(reverseAccrualJournal(fx.finance, feb.id, { reason: "Dibalik lagi" })))?.code).toBe("CONFLICT");
    expect((await err(reverseAccrualJournal(fx.finance, r.id, { reason: "Balik pembalik" })))?.code).toBe("CONFLICT");
    const jan = await post(salary());
    const late = await err(reverseAccrualJournal(fx.finance, jan.id, { reason: "Terlambat" }));
    expect(late?.extra).toMatchObject({ reason: "ALREADY_AUTO_REVERSED" });
    const other = await post(salary({ kind: "OTHER", description: "Penyesuaian tetap", lines: [L("6-1300", 700_000, 0), L("2-1400", 0, 700_000)] }));
    expect((await reverseAccrualJournal(fx.finance, other.id, { reason: "Koreksi tahunan" })).journalDate).toBe("2027-02-10");
    const gl = await loadAccrualGl("2027-03-31");
    expect(gl.result.lines.filter((l) => l.sourceId === `${feb.id}:balik`)).toEqual([]);
    expect(netBalance(gl.result.lines, c("2-1400"), "2027-03-31")).toBe(0);
    expect(checkAccrualInvariants(gl.input, gl.result, ["2027-01-31", "2027-02-10", "2027-02-28", "2027-03-31"])).toEqual([]);
    const list = await listAccrualJournals(fx.finance, {});
    expect(list.items.find((x) => x.id === feb.id)).toMatchObject({ reversedById: r.id, autoReverseOn: null });
  });

  it("periode tertutup: jurnal & pembalikan bertanggal ≤ tanggal tutup ditolak service DAN trigger", async () => {
    const jan = await post(salary({ kind: "OTHER", description: "OTHER Januari", lines: [L("6-1300", 700_000, 0), L("2-1400", 0, 700_000)] }));
    const opening = await post({ requestKey: randomUUID(), kind: "OPENING", description: "Honor Desember", lines: [L("5-1100", 1_000_000, 0), L("2-1400", 0, 1_000_000)] });
    // Penutupan lewat halaman Tutup Buku butuh jam database (bulan harus sudah berakhir) — tanggal tutup diisi langsung seperti test kunci buku lain.
    await withoutTriggers(["company_settings"], () => prisma.companySettings.update({ where: { id: 1 }, data: { booksLockedThrough: new Date("2027-01-31T00:00:00Z") } }));
    expect((await err(post(salary({ journalDate: "2027-01-20", description: "Telat" }))))?.fieldErrors).toHaveProperty("journalDate");
    // Jurnal pembuka bagian saldo awal akrual (keputusan 8 Des 2026): tetap boleh dicatat/dibalik setelah Januari kas ditutup, sampai saldo awal dikunci (WP-09).
    const late = await post({ requestKey: randomUUID(), kind: "OPENING", description: "Pembuka telat", lines: [L("6-1100", 1_000, 0), L("2-1400", 0, 1_000)] });
    expect(late.journalDate).toBe("2027-01-01");
    expect((await reverseAccrualJournal(fx.finance, opening.id, { reason: "Periode sudah tutup" })).journalDate).toBe("2027-01-01");
    expect((await reverseAccrualJournal(fx.finance, jan.id, { reason: "Koreksi di Februari" })).journalDate).toBe("2027-02-10");
    const user = fx.finance.userId;
    expect(await txErr([
      `INSERT INTO accrual_journals (id, kind, "journalDate", "autoReverse", description, "createdById") VALUES ('${randomUUID()}', 'OTHER', '2027-01-15', false, 'sql', '${user}')`,
    ])).toMatch(/Buku sudah ditutup/);
  });
});

describe("templat berulang", () => {
  it("buat, nama unik (abaikan huruf besar/spasi), akun sesuai jenis, ubah dengan versi, nonaktif; belum dicatat bulan ini", async () => {
    const t = await createAccrualTemplate(fx.finance, { kind: "ACCRUED_EXPENSE", name: "Gaji karyawan", accountId: c("6-1100"), estimatedAmount: 10_000_000 });
    expect((await err(createAccrualTemplate(fx.finance, { kind: "ACCRUED_EXPENSE", name: "  GAJI KARYAWAN ", accountId: c("6-1100"), estimatedAmount: 1 })))?.fieldErrors).toHaveProperty("name");
    expect((await err(createAccrualTemplate(fx.finance, { kind: "ACCRUED_EXPENSE", name: "Salah akun", accountId: c("4-2100"), estimatedAmount: 1 })))?.fieldErrors).toHaveProperty("accountId");
    expect((await err(createAccrualTemplate(fx.finance, { kind: "ACCRUED_REVENUE", name: "Salah akun 2", accountId: c("4-1900"), estimatedAmount: 1 })))?.fieldErrors).toHaveProperty("accountId");
    const u = await createAccrualTemplate(fx.finance, { kind: "ACCRUED_EXPENSE", name: "Listrik & internet", accountId: c("6-1300"), estimatedAmount: 400_000 });
    expect(u.belowMateriality).toBe(true);
    expect((await listPendingAccrualTemplates(fx.finance, "2027-02")).map((x) => x.name)).toEqual(["Gaji karyawan", "Listrik & internet"]);
    const j = await post(salary({ templateId: t.id, journalDate: "2027-02-08", description: "Gaji Februari (akrual)" }));
    expect((await listPendingAccrualTemplates(fx.finance, "2027-02")).map((x) => x.name)).toEqual(["Listrik & internet"]);
    expect((await listPendingAccrualTemplates(fx.finance, "2027-01")).map((x) => x.name)).toEqual(["Gaji karyawan", "Listrik & internet"]);
    await reverseAccrualJournal(fx.finance, j.id, { reason: "Salah nominal" });
    expect((await accrualTemplatesNotRecorded(prisma, "2027-02")).map((x) => x.name)).toEqual(["Gaji karyawan", "Listrik & internet"]);
    const v2 = await updateAccrualTemplate(fx.finance, u.id, { expectedVersion: 1, estimatedAmount: 450_000, active: false });
    expect(v2).toMatchObject({ version: 2, estimatedAmount: 450_000, active: false });
    expect((await err(updateAccrualTemplate(fx.finance, u.id, { expectedVersion: 1, active: true })))?.extra).toMatchObject({ reason: "VERSION_MISMATCH" });
    expect((await listPendingAccrualTemplates(fx.finance, "2027-02")).map((x) => x.name)).toEqual(["Gaji karyawan"]);
    expect((await err(post(salary({ templateId: u.id, description: "Pakai templat nonaktif", lines: [L("6-1300", 450_000, 0), L("2-1400", 0, 450_000)] }))))?.fieldErrors).toHaveProperty("templateId");
    expect((await err(listPendingAccrualTemplates(fx.finance, "2027-13")))?.code).toBe("VALIDATION");
    expect(await prisma.auditLog.count({ where: { action: { in: ["accrualtemplate.create", "accrualtemplate.update", "accrualjournal.create", "accrualjournal.reverse"] } } })).toBe(5);
    // Ubah sebagian tanpa kunci description tidak menghapus keterangan; mengirim string kosong menghapusnya.
    const d = await createAccrualTemplate(fx.finance, { kind: "ACCRUED_REVENUE", name: "Retainer bulanan", accountId: c("4-2100"), estimatedAmount: 5_000_000, description: "Klien A" });
    expect(await updateAccrualTemplate(fx.finance, d.id, { expectedVersion: 1, active: false })).toMatchObject({ version: 2, active: false, description: "Klien A" });
    expect(await updateAccrualTemplate(fx.finance, d.id, { expectedVersion: 2, description: "" })).toMatchObject({ version: 3, description: null });
  });
});

describe("SQL langsung: pagar trigger database", () => {
  const hdr = (o: { id?: string; kind?: string; date?: string; auto?: boolean; type?: string; rev?: string; reason?: string; template?: string } = {}) =>
    `INSERT INTO accrual_journals (id, kind, "entryType", "reversesId", "journalDate", "autoReverse", description, reason, "templateId", "createdById") VALUES ('${o.id ?? randomUUID()}', '${o.kind ?? "OTHER"}', '${o.type ?? "ENTRY"}', ${o.rev ? `'${o.rev}'` : "NULL"}, '${o.date ?? "2027-01-31"}', ${o.auto ?? false}, 'sql', ${o.reason ? `'${o.reason}'` : "NULL"}, ${o.template ? `'${o.template}'` : "NULL"}, '${fx.finance.userId}')`;
  const line = (jid: string, no: number, code: string, d: number, cr: number) =>
    `INSERT INTO accrual_journal_lines (id, "journalId", "lineNo", "accountId", debit, credit) VALUES ('${randomUUID()}', '${jid}', ${no}, '${c(code)}', ${d}, ${cr})`;
  const journal = async (o: Parameters<typeof hdr>[0] & { lines?: [string, number, number][] } = {}) => {
    const id = o.id ?? randomUUID();
    const ls = o.lines ?? [["6-1300", 1000, 0], ["2-1400", 0, 1000]];
    return { id, msg: await txErr([hdr({ ...o, id }), ...ls.map(([code, d, cr], i) => line(id, i + 1, code, d, cr))]) };
  };

  it("sah lewat SQL; append-only; tanpa baris; tidak seimbang; satu baris; akun terlarang; kas/bank; akun nonaktif", async () => {
    const ok = await journal();
    expect(ok.msg).toBe("");
    expect(await sqlErr(`UPDATE accrual_journals SET description = 'x' WHERE id = '${ok.id}'`)).toMatch(/append-only/);
    expect(await sqlErr(`DELETE FROM accrual_journal_lines WHERE "journalId" = '${ok.id}'`)).toMatch(/append-only/);
    // Baris seimbang yang ditambahkan belakangan (transaksi lain) ke jurnal yang sudah ada ditolak (WP-09 cek ulang).
    expect(await txErr([line(ok.id, 3, "6-1300", 500, 0), line(ok.id, 4, "2-1400", 0, 500)])).toMatch(/hanya dapat ditambahkan bersama jurnalnya/);
    expect(await txErr([hdr()])).toMatch(/harus memiliki baris/);
    expect((await journal({ lines: [["6-1300", 1000, 0], ["2-1400", 0, 999]] })).msg).toMatch(/tidak seimbang/);
    expect((await journal({ lines: [["6-1300", 0, 0], ["2-1400", 0, 0]] })).msg).toMatch(/one_side/);
    for (const code of ["1-1300", "2-1300", "2-1310", "4-1900", "3-2100", "1-1450", "2-1100", "1-1500"]) {
      expect((await journal({ lines: [["6-1300", 1000, 0], [code, 0, 1000]] })).msg, code).toMatch(/tidak boleh dipakai pada jurnal penyesuaian akrual/);
    }
    expect((await journal({ lines: [["6-1300", 1000, 0], ["1-1200", 0, 1000]] })).msg).toMatch(/Akun kas\/bank/);
    await prisma.coaAccount.update({ where: { id: c("6-1600") }, data: { isActive: false } });
    expect((await journal({ lines: [["6-1600", 1000, 0], ["2-1400", 0, 1000]] })).msg).toMatch(/tidak aktif/);
  });

  it("jenis & tanggal: S kosong, < S, OPENING ≠ S, OPENING tanpa pembalik otomatis, bentuk OPENING/ACCRUED_*; templat beda jenis", async () => {
    expect((await journal({ date: "2026-12-31" })).msg).toMatch(/mendahului tanggal mulai buku akrual/);
    expect((await journal({ kind: "OPENING", date: "2027-01-02", auto: true, lines: [["6-1300", 1000, 0], ["2-1400", 0, 1000]] })).msg).toMatch(/tepat pada tanggal mulai/);
    expect((await journal({ kind: "OPENING", date: "2027-01-01", auto: false })).msg).toMatch(/opening_autoreverse/);
    expect((await journal({ kind: "OPENING", date: "2027-01-01", auto: true, lines: [["1-1310", 1000, 0], ["2-1400", 0, 1000]] })).msg).toMatch(/pembuka hanya boleh/);
    expect((await journal({ kind: "ACCRUED_EXPENSE", auto: true, lines: [["6-1300", 1000, 0], ["4-2100", 0, 1000]] })).msg).toMatch(/wajib memuat kredit 2-1400/);
    expect((await journal({ kind: "ACCRUED_REVENUE", auto: true, lines: [["6-1300", 1000, 0], ["4-2100", 0, 1000]] })).msg).toMatch(/wajib memuat debit 1-1310/);
    const t = await createAccrualTemplate(fx.finance, { kind: "ACCRUED_REVENUE", name: "Pendapatan program", accountId: c("4-1100"), estimatedAmount: 1_000_000 });
    expect((await journal({ kind: "ACCRUED_EXPENSE", template: t.id, lines: [["6-1300", 1000, 0], ["2-1400", 0, 1000]] })).msg).toMatch(/Templat tidak sejenis/);
    await setAccrualStart(null);
    expect((await journal()).msg).toMatch(/belum diaktifkan/);
  });

  it("pembalikan: harus cermin persis, merujuk ENTRY sejenis, sekali saja, tidak mendahului asal, sebelum pembalik otomatis; OPENING pada S", async () => {
    const auto = await journal({ kind: "ACCRUED_EXPENSE", date: "2027-01-20", auto: true });
    const rev = (o: { rev: string; date?: string; kind?: string; lines?: [string, number, number][]; auto?: boolean }) =>
      journal({ type: "REVERSAL", reason: "koreksi sql", rev: o.rev, date: o.date ?? "2027-01-25", kind: o.kind ?? "ACCRUED_EXPENSE", auto: o.auto ?? false, lines: o.lines ?? [["6-1300", 0, 1000], ["2-1400", 1000, 0]] });
    expect((await rev({ rev: auto.id, lines: [["6-1300", 0, 999], ["2-1400", 999, 0]] })).msg).toMatch(/persis kebalikan/);
    expect((await rev({ rev: auto.id, kind: "OTHER" })).msg).toMatch(/Jenis jurnal pembalik/);
    expect((await rev({ rev: auto.id, date: "2027-01-19" })).msg).toMatch(/tidak boleh mendahului/);
    expect((await rev({ rev: auto.id, date: "2027-02-01" })).msg).toMatch(/sudah dibalik otomatis/);
    expect((await rev({ rev: auto.id, auto: true })).msg).toMatch(/accrual_journals_shape/);
    const good = await rev({ rev: auto.id, date: "2027-01-31" });
    expect(good.msg).toBe("");
    expect((await rev({ rev: auto.id })).msg).toMatch(/reversesId|unique|Unique/i);
    expect((await rev({ rev: good.id, kind: "ACCRUED_EXPENSE" })).msg).toMatch(/merujuk jurnal akrual ENTRY/);
    const open = await journal({ kind: "OPENING", date: "2027-01-01", auto: true });
    expect((await rev({ rev: open.id, kind: "OPENING", date: "2027-01-05" })).msg).toMatch(/pembuka harus bertanggal/);
    expect((await rev({ rev: open.id, kind: "OPENING", date: "2027-01-01" })).msg).toBe("");
    const other = await journal({ date: "2027-01-10" });
    expect((await rev({ rev: other.id, kind: "OTHER", date: "2027-06-30" })).msg).toBe(""); // OTHER tanpa pembalik otomatis: kapan saja
    const gl = await loadAccrualGl("2027-06-30");
    expect(checkAccrualInvariants(gl.input, gl.result, ["2027-01-01", "2027-01-31", "2027-06-30"])).toEqual([]);
  });

  it("templat: tidak dihapus, jenis tetap, akun sesuai jenis; akun yang dipakai dibekukan; akun yang dipakai tidak dapat dipetakan ke kas/bank", async () => {
    const t = await createAccrualTemplate(fx.finance, { kind: "ACCRUED_EXPENSE", name: "Sewa kantor", accountId: c("6-1200"), estimatedAmount: 5_000_000 });
    expect(await sqlErr(`DELETE FROM accrual_templates WHERE id = '${t.id}'`)).toMatch(/tidak boleh dihapus/);
    expect(await sqlErr(`UPDATE accrual_templates SET kind = 'ACCRUED_REVENUE' WHERE id = '${t.id}'`)).toMatch(/tidak dapat diubah/);
    expect(await sqlErr(`UPDATE accrual_templates SET "accountId" = '${c("4-2100")}' WHERE id = '${t.id}'`)).toMatch(/akun beban/);
    expect(await sqlErr(`UPDATE accrual_templates SET "estimatedAmount" = 0 WHERE id = '${t.id}'`)).toMatch(/amount_pos/);
    expect(await sqlErr(`UPDATE coa_accounts SET type = 'ASET' WHERE id = '${c("6-1200")}'`)).toMatch(/penyesuaian akrual/);
    expect((await journal({ lines: [["6-1700", 1000, 0], ["1-1310", 0, 1000]] })).msg).toBe("");
    expect(await sqlErr(`UPDATE coa_accounts SET section = 'INVESTASI' WHERE id = '${c("6-1700")}'`)).toMatch(/penyesuaian akrual/);
    const used = c("1-1310");
    expect(await sqlErr(`INSERT INTO cash_accounts (id, name, kind, "coaAccountId", "openingBalance", "openingDate", "updatedAt") VALUES ('${randomUUID()}', 'Kas palsu', 'KAS', '${used}', 0, '2026-01-01', now())`))
      .toMatch(/tidak dapat dipetakan ke akun kas\/bank/); // akun sistem: pagar lama; pagar baru menjaga akun non-sistem (lapis kedua)
  });
});
