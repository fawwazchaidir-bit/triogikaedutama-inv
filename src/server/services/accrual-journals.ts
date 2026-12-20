import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { assertBooksOpen } from "./books-lock";
import { assertAccrualOpeningOpen } from "./accrual-opening-lock";
import { getAccrualStartDate } from "./accrual-settings";
import { dateToIso, isoToDate } from "../json";
import { ACCRUAL_MATERIALITY, CASH_AMOUNT_MAX } from "@/lib/accounting/limits";
import {
  ACCRUAL_JOURNAL_KIND_LABEL, AUTO_REVERSE_DEFAULT, accrualJournalAccountBlock, accrualJournalShapeError, autoReverseDate,
} from "@/lib/accounting/accrual/adjustments";
import { CODE_ACCRUED_EXPENSE, CODE_ACCRUED_REVENUE } from "@/lib/accounting/accrual/accounts";
import type { AccrualJournal, AccrualJournalKind } from "@/lib/accounting/accrual/types";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { refKey } from "@/lib/finance/reference";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong, todayIso } from "@/lib/format";
import { isoDate, optionalText, requiredText, uuid } from "@/lib/validation/common";
import type { Paged } from "@/lib/types";

/**
 * ═══════════ JURNAL PENYESUAIAN AKRUAL (WP-06, R6) ═══════════
 * Disimpan TERPISAH dari jurnal manual kas (`accrual_journals`) sehingga buku kas tidak tersentuh; hanya buku akrual yang membacanya.
 *  • Hak akses: `journal:record` (Finance Manager/Administrator) — catat, balikkan, lihat, kelola templat. Staf tidak melihat (§7);
 *    barisnya tetap tampak di Buku Jurnal basis akrual (laporan, `finance:view`).
 *  • Akun: hanya AKUN PENYESUAIAN — pendapatan/beban (kecuali 4-1900), 1-1310, 2-1400; akun kas/bank selalu ditolak (keputusan 7 Des 2026).
 *  • Jenis: ACCRUED_EXPENSE (wajib Cr 2-1400), ACCRUED_REVENUE (wajib Dr 1-1310), OTHER, OPENING (§5.3: Dr beban / Cr 2-1400 bertanggal S,
 *    selalu dibalik otomatis pada S). Bawaan dibalik otomatis: ACCRUED_* & OPENING; OTHER tidak.
 *  • Pembalik otomatis diturunkan mesin (tanggal 1 bulan berikutnya), TIDAK disimpan. Koreksi = pembalikan manual bertanggal hari ini (OPENING: S),
 *    sekali saja; untuk jurnal yang dibalik otomatis hanya sebelum tanggal 1 bulan berikutnya.
 *  • Tanggal: ≥ S, tidak di masa depan (kecuali OPENING = S), periode belum ditutup. Pagar akhirnya trigger database (migrasi 20261210000000).
 *  • Nominal < ACCRUAL_MATERIALITY: peringatan lunak (tidak diblokir, K-7).
 */
export const accrualJournalLabel = (n: number) => `JA-${String(n).padStart(6, "0")}`;
export const MATERIALITY_WARNING = "Di bawah batas materialitas; boleh dicatat sebagai pengeluaran kas saat dibayar.";

const KINDS = ["ACCRUED_EXPENSE", "ACCRUED_REVENUE", "OPENING", "OTHER"] as const;
const amount = (label: string) =>
  z.number({ error: `${label} harus berupa angka` }).int(`${label} harus bilangan bulat Rupiah`).min(0, `${label} tidak boleh negatif`).max(CASH_AMOUNT_MAX, "Nominal melebihi batas wajar");

export const accrualJournalInputSchema = z.object({
  kind: z.enum(KINDS),
  /** Wajib kecuali OPENING (selalu tanggal mulai buku akrual). */
  journalDate: isoDate.refine(isValidIsoDate, "Tanggal tidak valid").optional(),
  /** Bawaan: ACCRUED_* & OPENING = true, OTHER = false. OPENING tidak dapat false. */
  autoReverse: z.boolean().optional(),
  description: requiredText(3, 300, "Keterangan"),
  reference: optionalText(120, "Referensi"),
  templateId: uuid.optional(),
  lines: z.array(z.object({ accountId: uuid, debit: amount("Debit"), credit: amount("Kredit"), memo: optionalText(200, "Catatan baris") }))
    .min(2, "Jurnal minimal dua baris").max(40, "Jurnal maksimal 40 baris"),
  requestKey: uuid.optional(),
  confirmDuplicate: z.boolean().optional(),
  duplicateReason: z.string().trim().max(400).optional(),
}).strict();
type Input = z.infer<typeof accrualJournalInputSchema>;
export type AccrualJournalInput = Input;

export interface AccrualJournalLineDto { accountId: string; code: string; name: string; debit: number; credit: number; memo: string | null }
export interface AccrualJournalDto {
  id: string; number: string; kind: AccrualJournalKind; kindLabel: string; entryType: "ENTRY" | "REVERSAL"; autoReverse: boolean;
  /** Tanggal pembalik otomatis (ENTRY yang dibalik otomatis dan belum dibalik manual), atau null. OPENING: tanggal mulai buku akrual. */
  autoReverseOn: string | null;
  reversesId: string | null; reversedById: string | null; reversedByNumber: string | null;
  journalDate: string; description: string; reference: string | null; reason: string | null;
  templateId: string | null; templateName: string | null;
  createdByName: string; createdAt: string; lines: AccrualJournalLineDto[]; total: number;
  /** Total < ACCRUAL_MATERIALITY (peringatan lunak). */
  belowMateriality: boolean;
}

const include = {
  createdBy: { select: { name: true } }, reversal: { select: { id: true, numberSeq: true } }, template: { select: { name: true } },
  lines: { orderBy: { lineNo: "asc" }, include: { account: { select: { code: true, name: true } } } },
} satisfies Prisma.AccrualJournalInclude;
type Row = Prisma.AccrualJournalGetPayload<{ include: typeof include }>;

export function toAccrualJournalDto(j: Row): AccrualJournalDto {
  const total = j.lines.reduce((s, l) => s + Number(l.debit), 0);
  const date = dateToIso(j.journalDate);
  return {
    id: j.id, number: accrualJournalLabel(j.numberSeq), kind: j.kind, kindLabel: ACCRUAL_JOURNAL_KIND_LABEL[j.kind], entryType: j.entryType, autoReverse: j.autoReverse,
    autoReverseOn: j.entryType === "ENTRY" && j.autoReverse && !j.reversal ? (j.kind === "OPENING" ? date : autoReverseDate(date)) : null,
    reversesId: j.reversesId, reversedById: j.reversal?.id ?? null, reversedByNumber: j.reversal ? accrualJournalLabel(j.reversal.numberSeq) : null,
    journalDate: date, description: j.description, reference: j.reference, reason: j.reason, templateId: j.templateId, templateName: j.template?.name ?? null,
    createdByName: j.createdBy.name, createdAt: j.createdAt.toISOString(),
    lines: j.lines.map((l) => ({ accountId: l.accountId, code: l.account.code, name: l.account.name, debit: Number(l.debit), credit: Number(l.credit), memo: l.memo })),
    total, belowMateriality: j.entryType === "ENTRY" && total < ACCRUAL_MATERIALITY,
  };
}

const getDto = async (id: string, db: Tx | typeof prisma = prisma) => toAccrualJournalDto(await db.accrualJournal.findUniqueOrThrow({ where: { id }, include }));

const norm = (v: string | null | undefined) => (v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
/** Sidik jari isi permintaan (tanpa ID dan tanpa konfirmasi). */
const inputHash = (i: Input) => createHash("sha256").update(JSON.stringify([
  i.kind, i.journalDate ?? null, i.autoReverse ?? null, norm(i.description), norm(i.reference), i.templateId ?? null, i.lines.map((l) => [l.accountId, l.debit, l.credit, norm(l.memo)]),
])).digest("hex");

const monthRange = (date: string) => ({ gte: isoToDate(`${date.slice(0, 7)}-01`), lt: isoToDate(autoReverseDate(date)) });
const shiftDate = (date: string, days: number) => isoToDate(new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10));
const DUP_WINDOW_DAYS = 7;

export interface SimilarAccrualJournalDto {
  id: string; number: string; kind: AccrualJournalKind; journalDate: string; description: string; reference: string | null; total: number; createdByName: string;
  matchedBy: "TEMPLAT_SUDAH_DICATAT" | "REFERENSI_SAMA" | "ISI_SAMA" | "SALDO_AWAL_AKUN_SAMA"; sharedAccounts?: string[];
}

/** Jurnal akrual ENTRY aktif (belum dibalik) yang mungkin sama: templat sama pada bulan yang sama; referensi + total sama; isi sama ±7 hari; OPENING akun sama. */
async function findSimilar(tx: Tx, i: Input, date: string, total: number): Promise<SimilarAccrualJournalDto | null> {
  const rows = await tx.accrualJournal.findMany({
    where: { entryType: "ENTRY", kind: i.kind, reversal: { is: null } }, orderBy: { numberSeq: "desc" },
    include: { createdBy: { select: { name: true } }, lines: { include: { account: { select: { code: true } } } } },
  });
  const sum = (j: (typeof rows)[number]) => j.lines.reduce((s, l) => s + Number(l.debit), 0);
  const hit = (j: (typeof rows)[number], matchedBy: SimilarAccrualJournalDto["matchedBy"], sharedAccounts?: string[]): SimilarAccrualJournalDto => ({
    id: j.id, number: accrualJournalLabel(j.numberSeq), kind: j.kind, journalDate: dateToIso(j.journalDate), description: j.description, reference: j.reference,
    total: sum(j), createdByName: j.createdBy.name, matchedBy, ...(sharedAccounts ? { sharedAccounts } : {}),
  });
  if (i.kind === "OPENING") {
    const mine = new Set(i.lines.filter((l) => l.debit > 0).map((l) => l.accountId));
    for (const j of rows) {
      const shared = j.lines.filter((l) => l.debit > 0 && mine.has(l.accountId)).map((l) => l.account.code);
      if (shared.length) return hit(j, "SALDO_AWAL_AKUN_SAMA", [...new Set(shared)]);
    }
    return null;
  }
  const month = date.slice(0, 7);
  if (i.templateId) {
    const t = rows.find((j) => j.templateId === i.templateId && dateToIso(j.journalDate).slice(0, 7) === month);
    if (t) return hit(t, "TEMPLAT_SUDAH_DICATAT");
  }
  const ref = refKey(i.reference);
  const byRef = ref ? rows.find((j) => refKey(j.reference) === ref && sum(j) === total) : undefined;
  if (byRef) return hit(byRef, "REFERENSI_SAMA");
  const key = (l: { accountId: string; debit: bigint | number; credit: bigint | number }) => `${l.accountId}|${Number(l.debit)}|${Number(l.credit)}`;
  const mine = i.lines.map(key).sort().join(";");
  const lo = dateToIso(shiftDate(date, -DUP_WINDOW_DAYS)), hi = dateToIso(shiftDate(date, DUP_WINDOW_DAYS));
  const byLines = rows.find((j) => { const d = dateToIso(j.journalDate); return d >= lo && d <= hi && j.lines.map(key).sort().join(";") === mine; });
  return byLines ? hit(byLines, "ISI_SAMA") : null;
}

/** Jurnal penyesuaian akrual baru. Jalur UI/API (`requireKey`): ID permintaan (kirim ulang aman) + deteksi jurnal serupa. */
export async function createAccrualJournal(actor: Actor, raw: unknown, opts: { requireKey?: boolean } = {}): Promise<AccrualJournalDto & { replayed?: boolean }> {
  assertCan(actor, "journal:record");
  const input = parseInput(accrualJournalInputSchema, raw);
  if (!opts.requireKey) return getDto(await transaction((tx) => createAccrualJournalTx(tx, actor, input)));
  if (!input.requestKey) throw Errors.validation("ID permintaan wajib disertakan.", { requestKey: "Muat ulang halaman lalu coba lagi" });
  const key = input.requestKey;
  const hash = inputHash(input);
  const res = await transaction(async (tx): Promise<{ id: string; replayed: boolean }> => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`accrual-journal-key:${key}`}, 0))`;
    const prev = await tx.accrualJournal.findUnique({ where: { requestKey: key }, select: { id: true, createdById: true, requestHash: true } });
    if (prev) {
      if (prev.createdById !== actor.userId || prev.requestHash !== hash) {
        throw Errors.conflict("ID permintaan ini sudah dipakai untuk jurnal akrual lain (isi berbeda). Periksa daftar jurnal sebelum mengirim ulang.", { reason: "REQUEST_KEY_MISMATCH" });
      }
      return { id: prev.id, replayed: true };
    }
    return { id: await createAccrualJournalTx(tx, actor, input, { requestKey: key, requestHash: hash, dedupe: true }), replayed: false };
  });
  return { ...(await getDto(res.id)), ...(res.replayed ? { replayed: true } : {}) };
}

/** Pemulihan setelah koneksi terputus: jurnal akrual milik pengguna ini menurut ID permintaannya, atau `null`. */
export async function getAccrualJournalByRequestKey(actor: Actor, key: string): Promise<AccrualJournalDto | null> {
  assertCan(actor, "journal:record");
  const k = parseInput(z.object({ key: uuid }), { key }).key;
  const j = await prisma.accrualJournal.findFirst({ where: { requestKey: k, createdById: actor.userId }, select: { id: true } });
  return j ? getDto(j.id) : null;
}

async function requireStart(db: Tx | typeof prisma): Promise<string> {
  const S = await getAccrualStartDate(db);
  if (!S) throw Errors.conflict("Buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi): jurnal penyesuaian akrual belum dapat dicatat.");
  return S;
}

/** Dipakai juga oleh impor G0-4 wizard saldo awal akrual (WP-09) di dalam transaksi impornya. */
export async function createAccrualJournalTx(tx: Tx, actor: Actor, input: Input, extra: { requestKey?: string; requestHash?: string; dedupe?: boolean } = {}): Promise<string> {
  assertCan(actor, "journal:record");
  const S = await requireStart(tx);
  const today = todayIso(env().APP_TIMEZONE);
  let date: string;
  if (input.kind === "OPENING") {
    if (input.journalDate && input.journalDate !== S) throw Errors.validation(`Jurnal akrual pembuka harus bertanggal tanggal mulai buku akrual (${formatDateLong(S)}).`, { journalDate: `Harus ${S}` });
    if (input.autoReverse === false) throw Errors.validation("Jurnal akrual pembuka selalu dibalik otomatis pada tanggal mulai buku akrual.", { autoReverse: "Selalu dibalik otomatis" });
    date = S;
  } else {
    if (!input.journalDate) throw Errors.validation("Tanggal jurnal wajib diisi.", { journalDate: "Wajib diisi" });
    date = input.journalDate;
    if (date > today) throw Errors.validation("Tanggal jurnal tidak boleh di masa depan.", { journalDate: "Tidak boleh di masa depan" });
    if (date < S) throw Errors.validation(`Tanggal mendahului tanggal mulai buku akrual (${formatDateLong(S)}).`, { journalDate: `Minimal ${S}` });
  }
  const autoReverse = input.autoReverse ?? AUTO_REVERSE_DEFAULT[input.kind];

  input.lines.forEach((l, i) => {
    if ((l.debit > 0) === (l.credit > 0)) throw Errors.validation(`Baris ${i + 1}: isi tepat salah satu — debit atau kredit (lebih dari 0).`, { [`lines.${i}`]: "Isi debit ATAU kredit" });
  });
  const totalDebit = input.lines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = input.lines.reduce((s, l) => s + l.credit, 0);
  if (totalDebit !== totalCredit) {
    throw Errors.validation(`Jurnal tidak seimbang: debit ${formatRupiah(totalDebit, "PLAIN")} ≠ kredit ${formatRupiah(totalCredit, "PLAIN")}.`, { lines: "Debit dan kredit harus sama" });
  }
  if (new Set(input.lines.map((l) => l.accountId)).size < 2) throw Errors.validation("Jurnal harus melibatkan minimal dua akun berbeda.", { lines: "Minimal dua akun berbeda" });

  // Jurnal pembuka bagian dari saldo awal akrual (keputusan 8 Des 2026): tetap boleh setelah Januari kas ditutup, beku setelah saldo awal dikunci.
  if (input.kind === "OPENING") await assertAccrualOpeningOpen(tx, "jurnal akrual pembuka");
  else await assertBooksOpen(tx, date, "jurnal akrual", "journalDate");

  const accounts = await tx.coaAccount.findMany({ where: { id: { in: input.lines.map((l) => l.accountId) } } });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const cashCoa = new Set((await tx.cashAccount.findMany({ select: { coaAccountId: true } })).map((c) => c.coaAccountId));
  input.lines.forEach((l, i) => {
    const a = byId.get(l.accountId);
    const key = `lines.${i}.accountId`;
    if (!a || !a.isActive) throw Errors.validation(`Baris ${i + 1}: akun tidak ditemukan atau tidak aktif.`, { [key]: "Pilih akun aktif" });
    if (cashCoa.has(a.id)) throw Errors.validation(`Baris ${i + 1}: akun ${a.code} dipetakan ke kas/bank dan tidak boleh dipakai pada jurnal penyesuaian akrual.`, { [key]: "Akun kas/bank tidak boleh" });
    const block = accrualJournalAccountBlock(a);
    if (block) throw Errors.validation(`Baris ${i + 1}: ${block}.`, { [key]: "Hanya akun penyesuaian" });
  });
  const shape = accrualJournalShapeError(input.kind, input.lines.map((l) => ({ ...byId.get(l.accountId)!, debit: l.debit, credit: l.credit })));
  if (shape) throw Errors.validation(`${shape[0]!.toUpperCase()}${shape.slice(1)}.`, { lines: shape });

  if (input.templateId) {
    const t = await tx.accrualTemplate.findUnique({ where: { id: input.templateId } });
    if (!t || !t.active) throw Errors.validation("Templat tidak ditemukan atau tidak aktif.", { templateId: "Pilih templat aktif" });
    if (t.kind !== input.kind) throw Errors.validation("Templat tidak sejenis dengan jurnal.", { templateId: "Jenis templat berbeda" });
  }

  let similar: SimilarAccrualJournalDto | null = null;
  if (extra.dedupe) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`accrual-journal-dup:${input.kind}`}, 0))`;
    similar = await findSimilar(tx, input, date, totalDebit);
    if (similar && !input.confirmDuplicate) {
      const who = `${similar.number}, ${formatRupiah(similar.total, "PLAIN")}, tanggal ${similar.journalDate}, oleh ${similar.createdByName}`;
      throw new AppError("DUPLICATE_SUSPECTED",
        similar.matchedBy === "TEMPLAT_SUDAH_DICATAT" ? `Templat ini sudah dicatat bulan ini (${who}). Periksa apakah ini jurnal yang sama.`
          : similar.matchedBy === "SALDO_AWAL_AKUN_SAMA" ? `Beban masih harus dibayar pembuka untuk akun ${similar.sharedAccounts?.join(", ")} sudah dicatat (${who}). Mencatat lagi membuatnya terhitung ganda.`
            : similar.matchedBy === "REFERENSI_SAMA" ? `Nomor referensi ini sudah dipakai pada jurnal akrual dengan nilai sama (${who}). Periksa apakah ini jurnal yang sama.`
              : `Jurnal akrual dengan isi baris yang sama persis sudah tercatat (${who}). Periksa apakah ini jurnal yang sama.`,
        undefined, { reason: "SIMILAR_JOURNAL", similar });
    }
    if (similar && (input.duplicateReason ?? "").trim().length < 5) {
      throw Errors.validation("Alasan pencatatan terpisah wajib diisi (minimal 5 karakter).", { duplicateReason: "Wajib diisi, minimal 5 karakter" });
    }
  }

  const j = await tx.accrualJournal.create({
    data: {
      requestKey: extra.requestKey ?? null, requestHash: extra.requestHash ?? null, duplicateOverrideReason: similar ? input.duplicateReason!.trim() : null,
      kind: input.kind, journalDate: isoToDate(date), autoReverse, description: input.description, reference: input.reference, templateId: input.templateId ?? null,
      createdById: actor.userId,
      lines: { create: input.lines.map((l, i) => ({ lineNo: i + 1, accountId: l.accountId, debit: BigInt(l.debit), credit: BigInt(l.credit), memo: l.memo })) },
    },
  });
  await writeAudit(tx, actor, {
    action: "accrualjournal.create", entityType: "AccrualJournal", entityId: j.id,
    summary: `Jurnal akrual ${accrualJournalLabel(j.numberSeq)} (${ACCRUAL_JOURNAL_KIND_LABEL[input.kind]}): ${input.description} — ${formatRupiah(totalDebit, "PLAIN")}`,
    after: {
      number: accrualJournalLabel(j.numberSeq), kind: input.kind, date, autoReverse, total: totalDebit, templateId: input.templateId ?? null, requestKey: extra.requestKey ?? null,
      lines: input.lines.map((l) => ({ account: byId.get(l.accountId)!.code, debit: l.debit, credit: l.credit })),
      ...(similar ? { duplicateOverride: { ofJournalId: similar.id, matchedBy: similar.matchedBy, reason: input.duplicateReason!.trim() } } : {}),
    },
  });
  return j.id;
}

export const accrualJournalReverseSchema = z.object({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300) }).strict();

/**
 * Koreksi = jurnal pembalik (debit ↔ kredit) bertanggal HARI INI, sekali saja (OPENING: bertanggal tanggal mulai buku akrual).
 * Jurnal yang dibalik otomatis hanya dapat dibalik manual sebelum tanggal 1 bulan berikutnya — sesudahnya pembalik otomatis sudah menetralkannya.
 */
export async function reverseAccrualJournal(actor: Actor, id: string, raw: unknown): Promise<AccrualJournalDto> {
  assertCan(actor, "expense:void");
  assertCan(actor, "journal:record");
  uuid.parse(id);
  const { reason } = parseInput(accrualJournalReverseSchema, raw);
  const today = todayIso(env().APP_TIMEZONE);
  const newId = await transaction(async (tx) => {
    const lock = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM accrual_journals WHERE id = ${id}::uuid FOR UPDATE`;
    if (lock.length === 0) throw Errors.notFound("Jurnal akrual");
    const o = await tx.accrualJournal.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { lineNo: "asc" } } } });
    if (o.entryType !== "ENTRY") throw Errors.conflict("Hanya jurnal asli yang dapat dibalikkan.");
    if (await tx.accrualJournal.findUnique({ where: { reversesId: id }, select: { id: true } })) throw Errors.conflict("Jurnal akrual ini sudah pernah dibalikkan.");
    const S = await requireStart(tx);
    const origDate = dateToIso(o.journalDate);
    const date = o.kind === "OPENING" ? S : today;
    if (o.kind !== "OPENING" && o.autoReverse && date >= autoReverseDate(origDate)) {
      throw Errors.conflict(`Jurnal ${accrualJournalLabel(o.numberSeq)} sudah dibalik otomatis pada ${formatDateLong(autoReverseDate(origDate))}: pembalikan manual tidak diperlukan. Bila nominalnya salah, catat jurnal koreksi.`, { reason: "ALREADY_AUTO_REVERSED" });
    }
    if (date < origDate) throw Errors.conflict("Jurnal bertanggal setelah hari ini tidak dapat dibalikkan hari ini.");
    if (o.kind === "OPENING") await assertAccrualOpeningOpen(tx, "jurnal akrual pembuka");
    else await assertBooksOpen(tx, date, "pembalikan jurnal akrual", "reason", "dicatat");
    const r = await tx.accrualJournal.create({
      data: {
        kind: o.kind, entryType: "REVERSAL", reversesId: o.id, journalDate: isoToDate(date), autoReverse: false,
        description: `Pembalikan: ${o.description}`.slice(0, 300), reference: o.reference, reason, createdById: actor.userId,
        lines: { create: o.lines.map((l) => ({ lineNo: l.lineNo, accountId: l.accountId, debit: l.credit, credit: l.debit, memo: l.memo })) },
      },
    });
    await writeAudit(tx, actor, {
      action: "accrualjournal.reverse", entityType: "AccrualJournal", entityId: o.id,
      summary: `Jurnal akrual ${accrualJournalLabel(o.numberSeq)} dibalikkan (${accrualJournalLabel(r.numberSeq)})`,
      before: { date: origDate, autoReverse: o.autoReverse }, after: { reversalId: r.id, date }, reason,
    });
    return r.id;
  });
  return getDto(newId);
}

const listQuerySchema = z.object({
  from: isoDate.optional(), to: isoDate.optional(), kind: z.enum(KINDS).optional(),
  page: z.number().int().min(1).optional(), pageSize: z.number().int().min(1).max(100).optional(),
});

export async function listAccrualJournals(actor: Actor, raw: unknown = {}): Promise<Paged<AccrualJournalDto>> {
  assertCan(actor, "journal:record");
  const q = parseInput(listQuerySchema, raw ?? {});
  const where: Prisma.AccrualJournalWhereInput = {
    ...(q.from || q.to ? { journalDate: { ...(q.from ? { gte: isoToDate(q.from) } : {}), ...(q.to ? { lte: isoToDate(q.to) } : {}) } } : {}),
    ...(q.kind ? { kind: q.kind } : {}),
  };
  const pageSize = q.pageSize ?? 25, page = q.page ?? 1;
  const [total, rows] = await Promise.all([
    prisma.accrualJournal.count({ where }),
    prisma.accrualJournal.findMany({ where, include, orderBy: [{ journalDate: "desc" }, { numberSeq: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { items: rows.map(toAccrualJournalDto), total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1) };
}

// ───────────────────────────── templat berulang ─────────────────────────────

export interface AccrualTemplateDto {
  id: string; name: string; kind: "ACCRUED_EXPENSE" | "ACCRUED_REVENUE"; accountId: string; accountCode: string; accountName: string;
  estimatedAmount: number; description: string | null; active: boolean; version: number; belowMateriality: boolean;
}
const templateInclude = { account: { select: { code: true, name: true } } } satisfies Prisma.AccrualTemplateInclude;
const toTemplateDto = (t: Prisma.AccrualTemplateGetPayload<{ include: typeof templateInclude }>): AccrualTemplateDto => ({
  id: t.id, name: t.name, kind: t.kind, accountId: t.accountId, accountCode: t.account.code, accountName: t.account.name,
  estimatedAmount: Number(t.estimatedAmount), description: t.description, active: t.active, version: t.version, belowMateriality: Number(t.estimatedAmount) < ACCRUAL_MATERIALITY,
});

const templateFields = {
  name: requiredText(3, 120, "Nama templat"),
  accountId: uuid,
  estimatedAmount: z.number({ error: "Perkiraan nominal harus berupa angka" }).int("Perkiraan nominal harus bilangan bulat Rupiah").min(1, "Perkiraan nominal harus lebih dari 0").max(CASH_AMOUNT_MAX, "Nominal melebihi batas wajar"),
  description: optionalText(300, "Keterangan"),
};
export const accrualTemplateCreateSchema = z.object({ kind: z.enum(["ACCRUED_EXPENSE", "ACCRUED_REVENUE"]), ...templateFields }).strict();
export const accrualTemplateUpdateSchema = z.object({
  expectedVersion: z.number().int().min(1),
  name: templateFields.name.optional(), accountId: uuid.optional(), estimatedAmount: templateFields.estimatedAmount.optional(),
  description: templateFields.description, active: z.boolean().optional(),
}).strict();

async function checkTemplateAccount(tx: Tx, kind: "ACCRUED_EXPENSE" | "ACCRUED_REVENUE", accountId: string) {
  const a = await tx.coaAccount.findUnique({ where: { id: accountId } });
  if (!a || !a.isActive) throw Errors.validation("Akun tidak ditemukan atau tidak aktif.", { accountId: "Pilih akun aktif" });
  const ok = kind === "ACCRUED_EXPENSE" ? a.type === "BEBAN" : a.type === "PENDAPATAN" && accrualJournalAccountBlock(a) === null;
  if (!ok) throw Errors.validation(kind === "ACCRUED_EXPENSE" ? `Templat beban akrual harus memakai akun beban (${a.code} bukan beban).` : `Templat pendapatan akrual harus memakai akun pendapatan selain 4-1900 (${a.code}).`, { accountId: "Akun tidak sesuai jenis templat" });
}

async function assertUniqueName(tx: Tx, name: string, exceptId?: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM accrual_templates WHERE lower(btrim(name)) = lower(btrim(${name}))`;
  if (rows.some((r) => r.id !== exceptId)) throw Errors.validation("Nama templat sudah dipakai.", { name: "Nama sudah dipakai" });
}

export async function listAccrualTemplates(actor: Actor): Promise<AccrualTemplateDto[]> {
  assertCan(actor, "journal:record");
  const rows = await prisma.accrualTemplate.findMany({ include: templateInclude, orderBy: [{ active: "desc" }, { name: "asc" }] });
  return rows.map(toTemplateDto);
}

export async function createAccrualTemplate(actor: Actor, raw: unknown): Promise<AccrualTemplateDto> {
  assertCan(actor, "journal:record");
  const input = parseInput(accrualTemplateCreateSchema, raw);
  const id = await transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('accrual-template-name'))`;
    await assertUniqueName(tx, input.name);
    await checkTemplateAccount(tx, input.kind, input.accountId);
    const t = await tx.accrualTemplate.create({
      data: { name: input.name, kind: input.kind, accountId: input.accountId, estimatedAmount: BigInt(input.estimatedAmount), description: input.description, createdById: actor.userId },
    });
    await writeAudit(tx, actor, {
      action: "accrualtemplate.create", entityType: "AccrualTemplate", entityId: t.id, summary: `Templat jurnal akrual "${input.name}" dibuat`,
      after: { name: input.name, kind: input.kind, accountId: input.accountId, estimatedAmount: input.estimatedAmount, description: input.description },
    });
    return t.id;
  });
  return toTemplateDto(await prisma.accrualTemplate.findUniqueOrThrow({ where: { id }, include: templateInclude }));
}

export async function updateAccrualTemplate(actor: Actor, id: string, raw: unknown): Promise<AccrualTemplateDto> {
  assertCan(actor, "journal:record");
  uuid.parse(id);
  const parsed = parseInput(accrualTemplateUpdateSchema, raw);
  // Ubah sebagian: keterangan yang tidak dikirim tidak boleh terhapus (optionalText mengubah kunci yang hilang menjadi null).
  const sentDescription = typeof raw === "object" && raw !== null && Object.prototype.hasOwnProperty.call(raw, "description");
  const input = sentDescription ? parsed : { ...parsed, description: undefined };
  await transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('accrual-template-name'))`;
    const lock = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM accrual_templates WHERE id = ${id}::uuid FOR UPDATE`;
    if (lock.length === 0) throw Errors.notFound("Templat");
    const cur = await tx.accrualTemplate.findUniqueOrThrow({ where: { id } });
    if (cur.version !== input.expectedVersion) throw Errors.conflict("Templat ini sudah diubah oleh pengguna lain. Muat ulang halaman.", { reason: "VERSION_MISMATCH" });
    if (input.name !== undefined) await assertUniqueName(tx, input.name, id);
    if (input.accountId !== undefined && input.accountId !== cur.accountId) await checkTemplateAccount(tx, cur.kind, input.accountId);
    const data = {
      ...(input.name !== undefined ? { name: input.name } : {}), ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
      ...(input.estimatedAmount !== undefined ? { estimatedAmount: BigInt(input.estimatedAmount) } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}), ...(input.active !== undefined ? { active: input.active } : {}),
    };
    await tx.accrualTemplate.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
    await writeAudit(tx, actor, {
      action: "accrualtemplate.update", entityType: "AccrualTemplate", entityId: id,
      summary: `Templat jurnal akrual "${input.name ?? cur.name}" diubah${input.active === false ? " (dinonaktifkan)" : input.active === true && !cur.active ? " (diaktifkan)" : ""}`,
      before: { name: cur.name, accountId: cur.accountId, estimatedAmount: Number(cur.estimatedAmount), description: cur.description, active: cur.active },
      after: { ...input, expectedVersion: undefined },
    });
  });
  return toTemplateDto(await prisma.accrualTemplate.findUniqueOrThrow({ where: { id }, include: templateInclude }));
}

export interface PendingTemplateDto extends AccrualTemplateDto { month: string }

/**
 * Templat aktif yang BELUM dicatat pada bulan `month` (YYYY-MM): tidak ada jurnal ENTRY aktif (belum dibalik manual) dengan templat itu bertanggal di bulan tsb.
 * Dipakai halaman /accruals dan kelak daftar periksa tutup buku (WP-10).
 */
export async function accrualTemplatesNotRecorded(db: Tx | typeof prisma, month: string): Promise<PendingTemplateDto[]> {
  const range = monthRange(`${month}-01`);
  const rows = await db.accrualTemplate.findMany({
    where: { active: true, journals: { none: { entryType: "ENTRY", reversal: { is: null }, journalDate: range } } },
    include: templateInclude, orderBy: { name: "asc" },
  });
  return rows.map((t) => ({ ...toTemplateDto(t), month }));
}

export async function listPendingAccrualTemplates(actor: Actor, month: string): Promise<PendingTemplateDto[]> {
  assertCan(actor, "journal:record");
  const m = parseInput(z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Bulan tidak valid (YYYY-MM)") }), { month }).month;
  return accrualTemplatesNotRecorded(prisma, m);
}

/** Templat → baris jurnal usulan (Dr akun / Cr 2-1400, atau Dr 1-1310 / Cr akun), dipakai UI untuk mengisi formulir. */
export function templateLines(t: Pick<AccrualTemplateDto, "kind" | "accountId" | "estimatedAmount">, ids: { accruedExpense: string; accruedRevenue: string }) {
  return t.kind === "ACCRUED_EXPENSE"
    ? [{ accountId: t.accountId, debit: t.estimatedAmount, credit: 0 }, { accountId: ids.accruedExpense, debit: 0, credit: t.estimatedAmount }]
    : [{ accountId: ids.accruedRevenue, debit: t.estimatedAmount, credit: 0 }, { accountId: t.accountId, debit: 0, credit: t.estimatedAmount }];
}
export const ACCRUAL_ADJUSTMENT_CODES = { accruedExpense: CODE_ACCRUED_EXPENSE, accruedRevenue: CODE_ACCRUED_REVENUE } as const;

// ───────────────────────────── pemuat mesin (R6) ─────────────────────────────

/** Jurnal penyesuaian akrual ENTRY bertanggal ≤ `upTo` beserta pembalikannya (bila bertanggal ≤ `upTo`), sebagai masukan mesin akrual. */
export async function loadAccrualJournals(db: Tx | typeof prisma, upTo: string): Promise<AccrualJournal[]> {
  const rows = await db.accrualJournal.findMany({
    where: { entryType: "ENTRY", journalDate: { lte: isoToDate(upTo) } },
    include: { lines: { orderBy: { lineNo: "asc" } }, reversal: true },
    orderBy: [{ journalDate: "asc" }, { numberSeq: "asc" }],
  });
  return rows.map((j): AccrualJournal => {
    const r = j.reversal && dateToIso(j.reversal.journalDate) <= upTo ? j.reversal : null;
    return {
      id: j.id, label: accrualJournalLabel(j.numberSeq), kind: j.kind, date: dateToIso(j.journalDate), createdAt: j.createdAt.toISOString(), autoReverse: j.autoReverse,
      description: j.description, lines: j.lines.map((l) => ({ accountId: l.accountId, debit: Number(l.debit), credit: Number(l.credit) })),
      reversal: r ? { id: r.id, label: accrualJournalLabel(r.numberSeq), date: dateToIso(r.journalDate), createdAt: r.createdAt.toISOString(), reason: r.reason ?? "" } : null,
    };
  });
}
