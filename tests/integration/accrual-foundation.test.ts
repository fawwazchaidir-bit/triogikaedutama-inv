import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createJournal, reverseJournal } from "@/server/services/journals";
import { approveEntry, createEntry } from "@/server/services/cash-entries";
import { getAccrualStartDate } from "@/server/services/accrual-settings";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { COA_SEED } from "@/lib/accounting/coa-seed";
import { ACCRUAL_ONLY_CODES, ACCRUAL_START_DATE_DEFAULT } from "@/lib/accounting/accrual/accounts";
import { AppError } from "@/server/errors";

/**
 * BUKU AKRUAL WP-01 — fondasi & pengetatan pagar buku kas (docs/RENCANA-AKRUAL.md §4, keputusan #68–#75).
 *  • akun 1-1310, 1-1500, 2-1300, 2-1310, 2-1400, 4-1900 ada (migrasi + bagan akun usulan) sebagai akun sistem yang tidak dapat dipilih pada entri kas;
 *  • akun tersebut DITOLAK pada jurnal manual kas dan sebagai akun lawan entri kas — di service DAN trigger (SQL langsung);
 *  • mulai `accrualStartDate`, 1-1300 dan 2-1100 juga ditolak pada jurnal manual kas; sebelum tanggal itu tetap boleh; jurnal lama & pembaliknya tidak terpengaruh.
 */
let fx: Fixtures;
const c = (code: string) => fx.coa[code]!;
const sql = (q: string) => prisma.$executeRawUnsafe(q);
const setAccrualStart = (d: string | null) => sql(`UPDATE company_settings SET "accrualStartDate" = ${d ? `'${d}'` : "NULL"} WHERE id = 1`);

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
});
afterAll(async () => { await prisma.$disconnect(); });

const journal = (debitCode: string, creditCode: string, date = "2026-03-10", amount = 250_000) => createJournal(fx.finance, {
  journalDate: date, description: `Uji ${debitCode}/${creditCode}`, lines: [{ accountId: c(debitCode), debit: amount, credit: 0 }, { accountId: c(creditCode), debit: 0, credit: amount }],
});
async function rejection(p: Promise<unknown>): Promise<AppError> {
  try { await p; } catch (e) { if (e instanceof AppError) return e; throw e; }
  throw new Error("seharusnya ditolak");
}
/** Jurnal mentah (header + baris) dalam satu transaksi agar pemicu tertunda dievaluasi saat commit. */
async function rawJournal(lines: { acct: string; dr?: number; cr?: number }[], o: { date?: string; type?: "ENTRY" | "REVERSAL"; reverses?: string } = {}) {
  const id = randomUUID();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`INSERT INTO journal_entries (id,kind,"entryType","reversesJournalId","journalDate",description,reason,"createdById")
      VALUES ('${id}','GENERAL','${o.type ?? "ENTRY"}',${o.reverses ? `'${o.reverses}'` : "NULL"},'${o.date ?? "2026-03-10"}','Uji mentah',${o.type === "REVERSAL" ? "'koreksi uji'" : "NULL"},'${fx.finance.userId}')`);
    for (const [i, l] of lines.entries()) {
      await tx.$executeRawUnsafe(`INSERT INTO journal_lines (id,"journalId","lineNo","accountId",debit,credit) VALUES (gen_random_uuid(),'${id}',${i + 1},'${l.acct}',${l.dr ?? 0},${l.cr ?? 0})`);
    }
  });
  return id;
}
const rawEntry = (counterCode: string, direction: "IN" | "OUT" = "OUT") => sql(`INSERT INTO cash_entries (id,"entryType","entryDate",direction,amount,"cashAccountId","counterAccountId",description,status,"createdById","approvedById","approvedAt")
  VALUES ('${randomUUID()}','ENTRY','2026-03-10','${direction}',100000,'${fx.bankAcctId}','${c(counterCode)}','Uji mentah','APPROVED','${fx.finance.userId}','${fx.finance.userId}',now())`);

describe("bagan akun buku akrual", () => {
  it("enam akun baru ada di bagan akun usulan & database: akun sistem, tidak dapat dipilih pada entri kas, jenis & kelompok sesuai §4", async () => {
    const expected: Record<string, [string, string]> = {
      "1-1310": ["Pendapatan Masih Harus Diterima", "ASET"], "1-1500": ["Beban Dibayar di Muka", "ASET"],
      "2-1300": ["Pendapatan Diterima di Muka", "KEWAJIBAN"], "2-1310": ["Uang Muka Pelanggan", "KEWAJIBAN"],
      "2-1400": ["Beban Masih Harus Dibayar", "KEWAJIBAN"], "4-1900": ["Pengurang Pendapatan (Nota Kredit & Pembatalan)", "PENDAPATAN"],
    };
    expect([...ACCRUAL_ONLY_CODES].sort()).toEqual(Object.keys(expected).sort());
    for (const [code, [name, type]] of Object.entries(expected)) {
      const seed = COA_SEED.find((a) => a.code === code)!;
      expect(seed, code).toMatchObject({ name, type, section: "OPERASI", isSystem: true, manualEntry: false });
      const row = await prisma.coaAccount.findUniqueOrThrow({ where: { code } });
      expect(row, code).toMatchObject({ name, type, section: "OPERASI", isSystem: true, manualEntry: false, isActive: true });
    }
  });

  it("migrasi menyisipkan akun yang sama (INSERT … ON CONFLICT DO NOTHING): idempoten terhadap bagan akun yang sudah ada", async () => {
    const sqlText = (await import("node:fs")).readFileSync(new URL("../../prisma/migrations/20261206000000_accrual_foundation/migration.sql", import.meta.url), "utf8");
    const insert = sqlText.slice(sqlText.indexOf(`INSERT INTO "coa_accounts"`), sqlText.indexOf("ON CONFLICT"));
    const before = await prisma.coaAccount.count();
    await sql(`${insert} ON CONFLICT ("code") DO NOTHING`);
    expect(await prisma.coaAccount.count()).toBe(before);
    for (const code of ACCRUAL_ONLY_CODES) expect(insert, code).toContain(`'${code}'`);
  });

  it("accrualStartDate: kolom baru, kosong = buku akrual belum aktif; nilai bawaan 2027-01-01", async () => {
    expect(ACCRUAL_START_DATE_DEFAULT).toBe("2027-01-01");
    expect(await getAccrualStartDate()).toBeNull(); // fixture tes tidak mengisinya
    await setAccrualStart(ACCRUAL_START_DATE_DEFAULT);
    expect(await getAccrualStartDate()).toBe("2027-01-01");
  });
});

describe("jurnal manual kas: akun khusus akrual SELALU ditolak", () => {
  it.each(["1-1310", "1-1500", "2-1300", "2-1310", "2-1400", "4-1900"])("service menolak %s (debit maupun kredit), tanpa sisa data", async (code) => {
    const other = code.startsWith("4") ? "1-2100" : "3-2100";
    for (const [dr, cr] of [[code, other], [other, code]] as const) {
      const e = await rejection(journal(dr, cr));
      expect(e.code).toBe("VALIDATION");
      expect(e.message).toMatch(new RegExp(`akun ${code} khusus buku akrual`));
    }
    expect(await prisma.journalEntry.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "journal.create" } })).toBe(0);
  });

  it.each(["1-1310", "1-1500", "2-1300", "2-1310", "2-1400", "4-1900"])("trigger database menolak INSERT langsung baris %s", async (code) => {
    await expect(rawJournal([{ acct: c(code), dr: 1_000 }, { acct: c("3-2100"), cr: 1_000 }])).rejects.toThrow(new RegExp(`Akun ${code} khusus buku akrual`));
    await expect(rawJournal([{ acct: c("3-2100"), dr: 1_000 }, { acct: c(code), cr: 1_000 }])).rejects.toThrow(/khusus buku akrual/);
    expect(await prisma.journalEntry.count()).toBe(0);
  });

  it("ditolak juga pada jurnal saldo awal (OPENING) dan saat buku akrual belum diaktifkan", async () => {
    expect(await getAccrualStartDate()).toBeNull();
    const e = await rejection(createJournal(fx.finance, { kind: "OPENING", journalDate: "2026-01-01", description: "Saldo awal", lines: [{ accountId: c("1-1500"), debit: 1_000, credit: 0 }, { accountId: c("3-1100"), debit: 0, credit: 1_000 }] }));
    expect(e.message).toMatch(/1-1500 khusus buku akrual/);
  });
});

describe("jurnal manual kas: 1-1300 & 2-1100 mulai accrualStartDate", () => {
  it("accrualStartDate kosong → 1-1300/2-1100 tetap boleh dijurnal (perilaku lama)", async () => {
    await journal("1-1300", "4-2100", "2026-05-02");
    await journal("6-1100", "2-1100", "2026-05-02");
    expect(await prisma.journalEntry.count()).toBe(2);
  });

  it("bertanggal ≥ accrualStartDate ditolak (service + trigger); sebelum tanggal itu tetap boleh; tepat pada tanggal itu ditolak", async () => {
    await setAccrualStart("2026-04-01"); // tanggal lampau agar jurnal bertanggal ≥ tanggal mulai dapat diuji hari ini
    await journal("1-1300", "4-2100", "2026-03-31");
    await journal("6-1100", "2-1100", "2026-03-31");
    for (const [dr, cr, code] of [["1-1300", "4-2100", "1-1300"], ["6-1100", "2-1100", "2-1100"]] as const) {
      for (const date of ["2026-04-01", "2026-04-02"]) {
        const e = await rejection(journal(dr, cr, date));
        expect(e.message).toMatch(new RegExp(`akun ${code} dikelola otomatis oleh sub-buku .* mulai 2026-04-01`));
      }
    }
    await expect(rawJournal([{ acct: c("1-1300"), dr: 1_000 }, { acct: c("4-2100"), cr: 1_000 }], { date: "2026-04-01" })).rejects.toThrow(/Akun 1-1300 dikelola otomatis oleh sub-buku mulai 2026-04-01/);
    await expect(rawJournal([{ acct: c("6-1100"), dr: 1_000 }, { acct: c("2-1100"), cr: 1_000 }], { date: "2026-05-15" })).rejects.toThrow(/Akun 2-1100 dikelola otomatis/);
    await rawJournal([{ acct: c("1-1300"), dr: 1_000 }, { acct: c("4-2100"), cr: 1_000 }], { date: "2026-03-31" });
    expect(await prisma.journalEntry.count()).toBe(3);
    // akun lain pada tanggal yang sama tidak terpengaruh
    await journal("6-2000", "1-2900", "2026-04-02");
  });

  it("jurnal lama tidak terpengaruh: pembalik (bertanggal hari ini ≥ accrualStartDate) atas jurnal 1-1300 lama tetap dapat dicatat", async () => {
    const old = await journal("1-1300", "4-2100", "2026-03-15");
    await setAccrualStart("2026-04-01");
    const rev = await reverseJournal(fx.finance, old.id, { reason: "Koreksi jurnal lama" });
    expect(rev.entryType).toBe("REVERSAL");
    expect(rev.journalDate >= "2026-04-01").toBe(true);
    const tb = await getTrialBalance(fx.finance, {});
    expect(tb.rows.find((r) => r.code === "1-1300")).toBeUndefined(); // netral bersama aslinya
  });
});

describe("entri kas: akun khusus akrual bukan akun lawan", () => {
  it.each(["1-1310", "1-1500", "2-1300", "2-1310", "2-1400", "4-1900"])("service & trigger menolak %s — bahkan bila pagar penanda manualEntry ditembus lewat SQL langsung", async (code) => {
    const dir = code.startsWith("4") || code.startsWith("2") ? "IN" : "OUT";
    const e = await rejection(createEntry(fx.finance, { entryDate: "2026-03-10", cashAccountId: fx.bankAcctId, counterAccountId: c(code), direction: dir, amount: 100_000, description: "Uji akun akrual" }));
    expect(e.code).toBe("VALIDATION");
    expect(e.message).toMatch(new RegExp(`Akun ${code} khusus buku akrual`));
    // Pagar lama (CHECK coa_system_not_manual + penanda manualEntry di cash_entries_insert_check) dilepas di dalam transaksi yang akhirnya batal:
    // trigger baru tetap menolak sisipan mentah.
    await expect(prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE coa_accounts DROP CONSTRAINT coa_system_not_manual`);
      await tx.$executeRawUnsafe(`UPDATE coa_accounts SET "manualEntry" = true WHERE code = '${code}'`);
      await tx.$executeRawUnsafe(`INSERT INTO cash_entries (id,"entryType","entryDate",direction,amount,"cashAccountId","counterAccountId",description,status,"createdById","approvedById","approvedAt")
        VALUES ('${randomUUID()}','ENTRY','2026-03-10','${dir}',100000,'${fx.bankAcctId}','${c(code)}','Uji mentah','APPROVED','${fx.finance.userId}','${fx.finance.userId}',now())`);
      throw new Error("LOLOS — sisipan mentah diterima"); // transaksi SELALU dibatalkan: pagar lama tidak pernah tertinggal terlepas
    })).rejects.toThrow(new RegExp(`Akun ${code} khusus buku akrual dan tidak dapat dipakai sebagai akun lawan entri kas`));
    // tanpa melepas pagar lama pun sisipan mentah ditolak
    await expect(rawEntry(code, dir)).rejects.toThrow(/khusus buku akrual|manual|kategori/i);
    expect(await prisma.cashEntry.count()).toBe(0);
    expect((await prisma.coaAccount.findUniqueOrThrow({ where: { code } })).manualEntry).toBe(false);
    expect(await prisma.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM pg_constraint WHERE conname = 'coa_system_not_manual'`)).toHaveLength(1);
  });

  it("akun lawan lain tetap berjalan seperti biasa (pengeluaran staf → persetujuan; setoran PPN 2-1210)", async () => {
    const e = await createEntry(fx.staff, { entryDate: "2026-03-10", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1600"), amount: 75_000, description: "ATK" });
    await approveEntry(fx.finance, e.id);
    await createEntry(fx.finance, { entryDate: "2026-03-11", cashAccountId: fx.bankAcctId, counterAccountId: c("2-1210"), direction: "OUT", amount: 50_000, description: "Setoran PPN" });
    await rawEntry("6-1300");
    expect(await prisma.cashEntry.count({ where: { status: "APPROVED" } })).toBe(3);
  });
});

describe("db:reconcile (SQL murni) mengenali pagar buku akrual", () => {
  const reconcile = () => {
    try {
      return { code: 0, out: execFileSync("npx", ["tsx", "--conditions=react-server", "scripts/reconcile.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
    } catch (e) { const x = e as { status?: number; stdout?: string; stderr?: string }; return { code: x.status ?? 99, out: `${x.stdout ?? ""}${x.stderr ?? ""}` }; }
  };
  /** Menyisipkan baris yang MELANGGAR pagar dengan mematikan pemicu pengguna sesaat (meniru perubahan diam-diam lewat SQL langsung). */
  const bypass = async (table: string, fn: () => Promise<unknown>) => {
    await sql(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    try { await fn(); } finally { await sql(`ALTER TABLE ${table} ENABLE TRIGGER USER`); }
  };

  it("bersih pada data sah (termasuk jurnal 1-1300 sebelum tanggal mulai); jurnal/entri kas ke akun akrual yang menembus trigger terdeteksi", async () => {
    await journal("1-1300", "4-2100", "2026-03-31");
    await createEntry(fx.finance, { entryDate: "2026-03-10", cashAccountId: fx.bankAcctId, counterAccountId: c("6-1300"), amount: 80_000, description: "Listrik" });
    await setAccrualStart("2026-04-01");
    const clean = reconcile();
    expect(clean.out).toMatch(/Rekonsiliasi bersih/);
    expect(clean.code).toBe(0);

    await bypass("journal_lines", () => rawJournal([{ acct: c("2-1300"), dr: 5_000 }, { acct: c("3-2100"), cr: 5_000 }]));
    await bypass("journal_lines", () => rawJournal([{ acct: c("1-1300"), dr: 7_000 }, { acct: c("4-2100"), cr: 7_000 }], { date: "2026-04-02" }));
    await bypass("cash_entries", () => rawEntry("4-1900", "IN"));
    const dirty = reconcile();
    expect(dirty.code).toBe(1);
    expect(dirty.out).toMatch(/jurnal manual kas menyentuh akun yang dikelola buku akrual\] JU-\d+: 2-1300/);
    expect(dirty.out).toMatch(/jurnal manual kas menyentuh akun yang dikelola buku akrual\] JU-\d+: 1-1300 .* tanggal=2026-04-02/);
    expect(dirty.out).toMatch(/akun lawan entri kas adalah akun khusus buku akrual\] .*: 4-1900/);
    expect(dirty.out).not.toMatch(/tanggal=2026-03-31/); // jurnal sebelum tanggal mulai tetap sah
  }, 120_000);
});
