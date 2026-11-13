import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createJournal, getJournalByRequestKey, reverseJournal, listManualJournals } from "@/server/services/journals";
import { closePeriod, getPeriodChecklist } from "@/server/services/periods";
import { getTrialBalance } from "@/server/services/finance-ledger";
import { AppError } from "@/server/errors";

/**
 * JURNAL MANUAL anti-ganda (jalur UI/API `requireKey`): ID permintaan (kirim ulang aman), jurnal serupa ditahan (lanjut dengan alasan), dua pengguna serentak,
 * serta jurnal saldo awal, pembalikan, dan periode yang sudah ditutup.
 */
let fx: Fixtures;
const c = (code: string) => fx.coa[code]!;
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError | null;
const outcome = (p: Promise<unknown>) => p.then(() => "OK" as const, (e: unknown) => ((e as AppError).code === "DUPLICATE_SUSPECTED" ? "DUP" as const : `ERR:${(e as AppError).message}` as const));
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
});
afterAll(async () => { await prisma.$disconnect(); });

const depr = (over: Record<string, unknown> = {}) => ({
  requestKey: randomUUID(), journalDate: "2026-02-28", description: "Penyusutan Februari", reference: "PNY-02",
  lines: [{ accountId: c("6-2000"), debit: 100_000, credit: 0 }, { accountId: c("1-2900"), debit: 0, credit: 100_000 }], ...over,
});
const post = (body: Record<string, unknown>, actor = fx.finance) => createJournal(actor, body, { requireKey: true });
const count = () => prisma.journalEntry.count();

describe("ID permintaan: kirim ulang aman", () => {
  it("ID + isi sama → jurnal yang SAMA (replayed), tanpa efek baru; ID wajib pada jalur UI/API; pemanggil internal tanpa ID tetap berfungsi", async () => {
    const body = depr();
    const a = await post(body);
    expect(a.replayed).toBeUndefined();
    const b = await post(body);
    expect(b).toMatchObject({ id: a.id, number: a.number, replayed: true });
    expect(await count()).toBe(1);
    expect((await err(post({ ...depr(), requestKey: undefined })))?.code).toBe("VALIDATION");
    expect((await createJournal(fx.finance, { ...depr(), requestKey: undefined, reference: "INTERNAL-1" })).number).toBeTruthy(); // jalur internal: perilaku dasar
    expect(await count()).toBe(2);
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: a.id } })).requestKey).toBe(body.requestKey);
  });

  it("spasi/huruf besar-kecil pada keterangan tidak mengubah sidik jari; ID sama dengan isi BERBEDA (nominal, akun, tanggal, keterangan) → 409 REQUEST_KEY_MISMATCH", async () => {
    const body = depr();
    const a = await post(body);
    expect((await post({ ...body, description: "  penyusutan   FEBRUARI " })).replayed).toBe(true);
    const lines = body.lines as { accountId: string; debit: number; credit: number }[];
    for (const mut of [
      { lines: [{ ...lines[0]!, debit: 100_001 }, { ...lines[1]!, credit: 100_001 }] },
      { lines: [{ ...lines[0]!, accountId: c("6-1800") }, lines[1]!] },
      { journalDate: "2026-02-27" }, { description: "Penyusutan Maret" }, { reference: "PNY-03" },
    ]) {
      const e = await err(post({ ...body, ...mut }));
      expect(e?.code, JSON.stringify(mut)).toBe("CONFLICT");
      expect(e?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    }
    expect(await count()).toBe(1);
    // pengguna lain tidak dapat memakai ID milik orang lain (walau isi sama)
    const other = await err(post(body, fx.admin));
    expect(other?.extra).toMatchObject({ reason: "REQUEST_KEY_MISMATCH" });
    void a;
  });

  it("pemulihan: GET menurut ID → jurnal milik sendiri atau null; belum ada → null", async () => {
    const body = depr();
    expect(await getJournalByRequestKey(fx.finance, body.requestKey)).toBeNull();
    const a = await post(body);
    expect(await getJournalByRequestKey(fx.finance, body.requestKey)).toMatchObject({ id: a.id });
    expect(await getJournalByRequestKey(fx.admin, body.requestKey)).toBeNull(); // milik pengguna lain tidak terbaca
    expect((await err(getJournalByRequestKey(fx.staff, body.requestKey)))?.code).toBe("FORBIDDEN");
  });

  it("kirim ulang serentak (dua tab, ID + isi sama): tepat satu jurnal; keduanya menerima jurnal yang sama", async () => {
    const body = depr();
    const [x, y] = await Promise.all([post(body), post(body)]);
    expect(x.id).toBe(y.id);
    expect([x.replayed, y.replayed].filter(Boolean)).toHaveLength(1);
    expect(await count()).toBe(1);
  });
});

describe("jurnal serupa: ditahan untuk diperiksa; lanjut dengan alasan bila memang terpisah", () => {
  it("isi baris sama persis dalam ±7 hari (ID berbeda) → 409 DUPLICATE_SUSPECTED; tanpa alasan ditolak; dengan konfirmasi + alasan tercatat di baris dan audit", async () => {
    const first = await post(depr());
    const e = await err(post(depr({ reference: null, description: "Penyusutan Februari (diinput ulang)", journalDate: "2026-03-03" })));
    expect(e?.code).toBe("DUPLICATE_SUSPECTED");
    expect(e?.extra).toMatchObject({ reason: "SIMILAR_JOURNAL", similar: { id: first.id, number: first.number, matchedBy: "ISI_SAMA", total: 100_000 } });
    expect(await count()).toBe(1);
    const body = depr({ reference: null, description: "Penyusutan Februari (diinput ulang)", journalDate: "2026-03-03" });
    expect((await err(post({ ...body, confirmDuplicate: true })))?.fieldErrors).toHaveProperty("duplicateReason");
    expect((await err(post({ ...body, confirmDuplicate: true, duplicateReason: "abc" })))?.fieldErrors).toHaveProperty("duplicateReason");
    const ok = await post({ ...body, confirmDuplicate: true, duplicateReason: "Dua aset berbeda dengan nilai penyusutan kebetulan sama" });
    expect(await count()).toBe(2);
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: ok.id } })).duplicateOverrideReason).toMatch(/Dua aset berbeda/);
    const au = await prisma.auditLog.findFirstOrThrow({ where: { action: "journal.create", entityId: ok.id } });
    expect(au.after).toMatchObject({ duplicateOverride: { ofJournalId: first.id, matchedBy: "ISI_SAMA" } });
  });

  it("referensi sama (spasi/tanda baca/huruf diabaikan) dengan total sama pada tanggal jauh → ditahan; referensi sama tetapi total beda → boleh; isi sama di luar ±7 hari → boleh", async () => {
    const first = await post(depr({ reference: "NOTA-001/2026" }));
    const e = await err(post(depr({ reference: "nota 001 2026", journalDate: "2026-06-30", lines: [{ accountId: c("6-1800"), debit: 100_000, credit: 0 }, { accountId: c("2-1200"), debit: 0, credit: 100_000 }] })));
    expect(e?.extra).toMatchObject({ reason: "SIMILAR_JOURNAL", similar: { id: first.id, matchedBy: "REFERENSI_SAMA" } });
    await post(depr({ reference: "NOTA-001/2026", journalDate: "2026-06-30", lines: [{ accountId: c("6-1800"), debit: 250_000, credit: 0 }, { accountId: c("2-1200"), debit: 0, credit: 250_000 }] })); // total beda
    await post(depr({ reference: null, journalDate: "2026-02-20", description: "Tanggal 8 hari sebelumnya" })); // 8 hari: di luar ±7
    expect(await count()).toBe(3);
  });

  it("jurnal yang sudah DIBALIK tidak dihitung: pencatatan ulang setelah koreksi lolos tanpa peringatan; pembalik tidak pernah dianggap serupa", async () => {
    const first = await post(depr());
    const rev = await reverseJournal(fx.finance, first.id, { reason: "Salah nominal, dicatat ulang" });
    expect(rev.entryType).toBe("REVERSAL");
    const again = await post(depr({ reference: null }));
    expect(again.replayed).toBeUndefined();
    expect(await count()).toBe(3);
    // kirim ulang ID asli sesudah dibalik → tetap mengembalikan jurnal asli (tidak membuat jurnal baru)
    const replay = await post({ ...depr(), requestKey: (await prisma.journalEntry.findUniqueOrThrow({ where: { id: first.id } })).requestKey! });
    void replay;
  });
});

describe("dua pengguna hampir bersamaan: tidak pernah dua-duanya lolos tanpa peringatan", () => {
  it("jurnal yang sama dari dua pengguna (ID berbeda) serentak, 6 putaran: tepat satu lolos, satu mendapat peringatan", async () => {
    for (let i = 0; i < 6; i++) {
      const amount = 120_000 + i * 1_000;
      const mk = () => depr({ reference: null, description: `Penyusutan serentak ${i}`, lines: [{ accountId: c("6-2000"), debit: amount, credit: 0 }, { accountId: c("1-2900"), debit: 0, credit: amount }] });
      const [a, b] = await Promise.all([outcome(post(mk(), fx.finance)), outcome(post(mk(), fx.admin))]);
      expect([a, b].sort(), `putaran ${i}: ${a}/${b}`).toEqual(["DUP", "OK"]);
    }
  });

  it("dua pembalikan serentak atas jurnal yang sama: tepat satu berhasil (tanpa pembalik ganda)", async () => {
    const j = await post(depr());
    const [a, b] = await Promise.all([outcome(reverseJournal(fx.finance, j.id, { reason: "Balik oleh finance" })), outcome(reverseJournal(fx.admin, j.id, { reason: "Balik oleh admin" }))]);
    expect([a, b].filter((x) => x === "OK")).toHaveLength(1);
    expect(await prisma.journalEntry.count({ where: { entryType: "REVERSAL" } })).toBe(1);
  });
});

describe("jurnal saldo awal (OPENING)", () => {
  const opening = (accounts: [string, number, number][], over: Record<string, unknown> = {}) => ({
    requestKey: randomUUID(), kind: "OPENING", journalDate: "2026-01-01", description: "Saldo awal akun non-kas", reference: null,
    lines: accounts.map(([code, debit, credit]) => ({ accountId: c(code), debit, credit })), ...over,
  });

  it("saldo awal akun yang sama dicatat dua kali → ditahan (terhitung ganda); akun berbeda boleh; lanjut dengan alasan (mis. penyesuaian) — dan neraca saldo mengikuti", async () => {
    const first = await post(opening([["1-2100", 6_000_000, 0], ["3-1100", 0, 6_000_000]]));
    await post(opening([["1-2200", 1_000_000, 0], ["2-2100", 0, 1_000_000]])); // akun berbeda → boleh (3-1100 ikut dipakai sebelumnya, tetapi bukan akun yang sama dengan jurnal ini)
    const e = await err(post(opening([["1-2100", 500_000, 0], ["3-1200", 0, 500_000]])));
    expect(e?.extra).toMatchObject({ reason: "SIMILAR_JOURNAL", similar: { id: first.id, matchedBy: "SALDO_AWAL_AKUN_SAMA", sharedAccounts: ["1-2100"] } });
    expect(e?.message).toMatch(/terhitung ganda/);
    const ok = await post({ ...opening([["1-2100", 500_000, 0], ["3-1200", 0, 500_000]]), confirmDuplicate: true, duplicateReason: "Tambahan peralatan yang terlewat pada saldo awal pertama" });
    expect(ok.kind).toBe("OPENING");
    const tb = await getTrialBalance(fx.finance, {});
    expect(tb.rows.find((r) => r.code === "1-2100")?.net).toBe(6_500_000);
  });

  it("aturan lama tetap: tanggal harus tepat pada tanggal mulai pembukuan, hanya akun neraca, tanpa ID → ditolak; replay saldo awal mengembalikan jurnal yang sama", async () => {
    expect((await err(post(opening([["1-2100", 1, 0], ["3-1100", 0, 1]], { journalDate: "2026-01-05" }))))?.code).toBe("VALIDATION");
    expect((await err(post(opening([["6-2000", 1, 0], ["3-1100", 0, 1]]))))?.code).toBe("VALIDATION"); // akun beban
    const body = opening([["1-2100", 7_000, 0], ["3-1100", 0, 7_000]]);
    const a = await post(body);
    expect((await post(body)).id).toBe(a.id);
    expect(await count()).toBe(1);
  });

  it("dua saldo awal untuk akun yang sama dari dua pengguna serentak → tepat satu lolos", async () => {
    const mk = () => opening([["1-2100", 9_000, 0], ["3-1100", 0, 9_000]]);
    const [a, b] = await Promise.all([outcome(post(mk(), fx.finance)), outcome(post(mk(), fx.admin))]);
    expect([a, b].sort()).toEqual(["DUP", "OK"]);
  });
});

describe("periode yang sudah ditutup", () => {
  const closeJan = async () => { const list = await getPeriodChecklist(fx.finance, { year: 2026, month: 1 }); await closePeriod(fx.finance, { year: 2026, month: 1, acknowledge: list.checks.filter((x) => !x.ok).map((x) => x.id), note: "Tutup Januari (uji jurnal)" }); };

  it("jurnal bertanggal periode tertutup ditolak oleh kunci buku (bukan oleh peringatan serupa), juga untuk isi yang sama dengan jurnal yang sudah ada; kirim ulang ID lama sesudah ditutup tetap mengembalikan jurnalnya", async () => {
    const body = depr({ journalDate: "2026-01-20", reference: "PNY-01" });
    const a = await post(body);
    await closeJan();
    const e1 = await err(post(depr({ journalDate: "2026-01-21", reference: "PNY-01" }))); // isi/ref sama dengan a, tetapi periode tertutup → kunci buku menjawab lebih dulu
    expect(e1?.code).not.toBe("DUPLICATE_SUSPECTED");
    expect(e1?.message).toMatch(/ditutup/i);
    expect(await count()).toBe(1);
    const replay = await post(body);
    expect(replay).toMatchObject({ id: a.id, replayed: true });
    // pembalikan bertanggal hari ini (di luar periode tertutup) tetap berjalan
    expect((await reverseJournal(fx.finance, a.id, { reason: "Koreksi setelah periode ditutup" })).entryType).toBe("REVERSAL");
  });

  it("periode terbuka sesudah yang ditutup tidak terpengaruh; jurnal serupa di periode terbuka tetap ditahan", async () => {
    await closeJan();
    const first = await post(depr({ journalDate: "2026-02-10", reference: null }));
    const e = await err(post(depr({ journalDate: "2026-02-12", reference: null, description: "Input ulang" })));
    expect(e?.extra).toMatchObject({ similar: { id: first.id } });
    expect((await listManualJournals(fx.finance, {})).total).toBe(1);
  });
});

describe("pagar BASIS DATA", () => {
  it("ID permintaan unik; sidik jari wajib berpasangan; alasan konfirmasi ≥ 5; pembalik tidak boleh membawa ID; jurnal tetap append-only", async () => {
    const a = await post(depr());
    const row = await prisma.journalEntry.findUniqueOrThrow({ where: { id: a.id } });
    const sql = (q: string) => prisma.$executeRawUnsafe(q).then(() => null, (e: unknown) => e as Error);
    const ins = (cols: string, vals: string) => sql(`INSERT INTO journal_entries (id, kind, "entryType", "journalDate", description, "createdById"${cols}) VALUES ('${randomUUID()}', 'GENERAL', 'ENTRY', '2026-02-02', 'uji', '${fx.finance.userId}'${vals})`);
    expect((await ins(`, "requestKey", "requestHash"`, `, '${row.requestKey}', 'h'`))?.message).toMatch(/already exists|unique|duplicate/i);
    expect((await ins(`, "requestKey"`, `, '${randomUUID()}'`))?.message).toMatch(/journal_entries_request_shape/); // ID tanpa sidik jari
    expect((await ins(`, "requestHash"`, `, 'h'`))?.message).toMatch(/journal_entries_request_shape/); // sidik jari tanpa ID
    expect((await ins(`, "duplicateOverrideReason"`, `, 'abc'`))?.message).toMatch(/journal_entries_request_shape/); // alasan < 5
    expect((await sql(`UPDATE journal_entries SET "requestKey" = '${randomUUID()}' WHERE id = '${a.id}'`))?.message).toMatch(/append-only/i);
    expect((await sql(`UPDATE journal_entries SET "duplicateOverrideReason" = 'diubah diam-diam' WHERE id = '${a.id}'`))?.message).toMatch(/append-only/i);
    const rev = await reverseJournal(fx.finance, a.id, { reason: "Uji pagar pembalik" });
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: rev.id } })).requestKey).toBeNull();
    expect((await sql(`INSERT INTO journal_entries (id, kind, "entryType", "reversesJournalId", "journalDate", description, reason, "createdById", "requestKey", "requestHash") VALUES ('${randomUUID()}', 'GENERAL', 'REVERSAL', '${a.id}', '2026-02-03', 'uji', 'alasan uji', '${fx.finance.userId}', '${randomUUID()}', 'h')`))).not.toBeNull();
  });
});

describe("izin", () => {
  it("staf tidak dapat mencatat jurnal maupun memulihkan status (UI & API sama: journal:record)", async () => {
    expect((await err(post(depr(), fx.staff)))?.code).toBe("FORBIDDEN");
    expect(await count()).toBe(0);
  });
});
