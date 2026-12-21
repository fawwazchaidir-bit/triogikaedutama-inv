import { CODE_PREPAID_EXPENSE } from "@/lib/accounting/accrual/accounts";
import "server-only";
import { z, type ZodType } from "zod";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { Errors } from "../errors";
import { zodFieldErrors } from "../validate";
import { actorCan, assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { getAccrualStartDate } from "./accrual-settings";
import { accrualOpenFrom, assertAccrualPeriodOpen } from "./accrual-period-lock";
import { createEntry, getEntryDtoById, type EntryAttachment } from "./cash-entries";
import { planPrepaid, prepaidRemainingAt, type PrepaidTrack } from "@/lib/accounting/accrual/prepaid";
import { monthEnd } from "@/lib/accounting/accrual/recognition";
import { issueSink, type AccrualDiagnostic, type AccrualPrepaidSchedule } from "@/lib/accounting/accrual/types";
import type { GlEntry } from "@/lib/accounting/ledger";
import { diffDays, isValidIsoDate } from "@/lib/finance/due-date";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong, todayIso } from "@/lib/format";
import { isoDate, optionalText, rupiah, uuid } from "@/lib/validation/common";
import type { CashEntryDto } from "@/lib/finance-types";
import { accrualOpeningLocked } from "./accrual-opening-lock";

/**
 * ═══════════ BEBAN DIBAYAR DI MUKA (WP-08, R9, bagian 1-1500 R0) ═══════════
 * Data akrual-saja: buku kas TIDAK berubah (entri kas tetap Dr beban / Cr kas). `prepaid_schedules` hanya dibaca mesin akrual.
 *  • Hanya entri kas KELUAR ke akun BEBAN, menunggu/disetujui, belum dibalik, dan TIDAK tertaut tagihan pemasok (keputusan 7 Des 2026).
 *  • Jadwal pertama: akhir manfaat SETELAH akhir bulan pembayaran dan ≥ S; mulai boleh sebelum tanggal entri (catch-up); maks 1.096 hari;
 *    nominal ≤ nominal entri (sisanya tetap beban pada tanggal entri). Entri < S boleh berjadwal (bagian saldo awal; dapat diubah sampai WP-09 mengunci).
 *  • Perubahan = seq berikutnya dengan alasan (≥ 5 karakter); sampai WP-10 berlaku surut sejak tanggal entri (seq terbaru menggantikan seluruhnya).
 *    "Hentikan jadwal" = seq dengan akhir lebih awal → sampai WP-10 jadwal baru berlaku sejak tanggal entri, sehingga amortisasi
 *    bulan-bulan sebelumnya dihitung ulang (bukan dibebankan seketika pada tanggal perubahan).
 *  • Hak akses (§7, `expense:record`): Staf hanya entri miliknya yang masih menunggu; Admin/FM entri mana pun (langsung berlaku, alasan & jejak audit).
 *    Jadwal ikut disetujui bersama entri: mesin hanya membaca jadwal pada entri DISETUJUI. Penyetuju mengirim seq yang dilihatnya (approveEntry).
 *  • Pembalikan entri menghentikan amortisasi; jadwal baru pada entri yang sudah dibalik ditolak. Koreksi mutasi bank atas entri berjadwal ditolak.
 *  • Kunci buku kas TIDAK berlaku untuk jadwal (sama dengan WP-07); pembekuan buku akrual menyusul WP-10. Pagar akhirnya trigger database
 *    (migrasi 20261212000000_prepaid_schedules).
 */
export const PREPAID_MAX_DAYS = 1096;

type Db = Tx | typeof prisma;
const rp = (n: number) => formatRupiah(n, "PLAIN");
const today = () => todayIso(env().APP_TIMEZONE);
const date = (label: string) => isoDate.refine(isValidIsoDate, `${label} tidak valid`);

/** Isian jadwal pada formulir pengeluaran (POST /api/finance/entries, kunci `prepaid`). `amount` kosong = seluruh nominal entri. */
export const prepaidFieldsSchema = z.object({
  coverageStart: date("Awal manfaat"),
  coverageEnd: date("Akhir manfaat"),
  amount: rupiah("Nominal dijadwalkan").min(1, "Nominal dijadwalkan harus lebih dari 0").nullable().optional(),
}).strict();
/** Isi/ubah jadwal entri yang sudah ada. `expectedSeq` = urutan jadwal yang dilihat pengguna (0 = belum berjadwal). */
export const setPrepaidSchema = prepaidFieldsSchema.extend({
  reason: optionalText(300, "Alasan"),
  expectedSeq: z.number().int().min(0),
}).strict();
type PrepaidFields = z.infer<typeof prepaidFieldsSchema>;

/** Galat kolom nominal jadwal memakai kunci `prepaidAmount` (formulir punya kolom `amount` sendiri untuk nominal entri). */
function parsePrepaid<T>(schema: ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const fe = Object.fromEntries(Object.entries(zodFieldErrors(r.error)).map(([k, v]) => [k === "amount" ? "prepaidAmount" : k, v]));
  throw Errors.validation(Object.values(fe)[0] ?? "Data tidak valid.", fe);
}

/**
 * Perubahan jadwal berlaku sejak: sampai WP-10 = tanggal entri (seq terbaru menggantikan seluruh jadwal; keputusan 7 Des 2026).
 * WP-10: max(tanggal entri, accrualLockedThrough + 1) — dan nominal baru ≥ bagian yang sudah diamortisasi sebelum tanggal itu.
 */
export async function prepaidEffectiveFrom(db: Db, entryDate: string): Promise<string> {
  return accrualOpenFrom(db, entryDate); // kunci bersama 'books_lock' (di transaksi) → tidak lolos di sela pembekuan
}
/** Saldo awal akrual (R0) sudah dikunci wizard WP-09? Selama terbuka, jadwal entri < S boleh diisi/diubah. */
export async function prepaidOpeningLocked(db: Db): Promise<boolean> {
  return accrualOpeningLocked(db);
}

/** Aturan isian (cermin trigger `prepaid_schedules_insert_check`) — pesan per kolom formulir. */
function checkFields(S: string, entry: { entryDate: string; amount: number }, p: { coverageStart: string; coverageEnd: string; amount: number }, seq: number) {
  if (p.coverageStart > p.coverageEnd) throw Errors.validation("Akhir manfaat tidak boleh sebelum awal manfaat.", { coverageEnd: "Harus ≥ awal manfaat" });
  if (diffDays(p.coverageStart, p.coverageEnd) + 1 > PREPAID_MAX_DAYS) {
    throw Errors.validation(`Periode manfaat maksimal ${PREPAID_MAX_DAYS} hari (3 tahun).`, { coverageEnd: `Maksimal ${PREPAID_MAX_DAYS} hari` });
  }
  if (p.amount > entry.amount) throw Errors.validation(`Nominal dijadwalkan melebihi nominal entri (${rp(entry.amount)}).`, { prepaidAmount: `Maksimal ${rp(entry.amount)}` });
  if (seq === 1) {
    const me = monthEnd(entry.entryDate);
    if (p.coverageEnd <= me) {
      throw Errors.validation(`Manfaat yang berakhir paling lambat akhir bulan pembayaran (${formatDateLong(me)}) bukan beban dibayar di muka; catat sebagai beban biasa (manfaat yang sudah lewat: jurnal penyesuaian akrual).`, { coverageEnd: `Harus setelah ${me}` });
    }
    if (p.coverageEnd < S) throw Errors.validation(`Periode manfaat berakhir sebelum buku akrual dimulai (${formatDateLong(S)}).`, { coverageEnd: `Minimal ${S}` });
  }
}

interface EntryRow { id: string; entryType: string; direction: string; status: string; entryDate: string; amount: number; counterType: string; counterCode: string; createdById: string; reversed: boolean; billLinked: boolean; description: string }
async function lockEntryRow(tx: Tx, id: string): Promise<EntryRow> {
  const lock = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cash_entries WHERE id = ${id}::uuid FOR UPDATE`;
  if (lock.length === 0) throw Errors.notFound("Entri kas");
  const e = await tx.cashEntry.findUniqueOrThrow({
    where: { id }, include: { counterAccount: { select: { type: true, code: true } }, reversal: { select: { id: true } }, _count: { select: { billPayments: true } } },
  });
  return {
    id, entryType: e.entryType, direction: e.direction, status: e.status, entryDate: dateToIso(e.entryDate), amount: Number(e.amount), counterType: e.counterAccount.type,
    counterCode: e.counterAccount.code, createdById: e.createdById, reversed: !!e.reversal, billLinked: e._count.billPayments > 0, description: e.description,
  };
}
function checkEntry(e: EntryRow) {
  if (e.entryType !== "ENTRY" || e.direction !== "OUT" || !["PENDING", "APPROVED"].includes(e.status) || e.reversed) {
    throw Errors.conflict("Jadwal prabayar hanya untuk pengeluaran yang menunggu persetujuan atau sudah berlaku dan belum dibalik.", { reason: "ENTRY_NOT_ELIGIBLE" });
  }
  if (e.counterType !== "BEBAN") throw Errors.validation(`Jadwal prabayar hanya untuk pengeluaran ke akun beban (akun ${e.counterCode}).`, { counterAccountId: "Pilih akun beban" });
  if (e.billLinked) {
    throw Errors.conflict("Entri ini sudah tertaut tagihan pemasok; pembayaran tagihan tidak dapat diberi jadwal prabayar (belum didukung).", { reason: "ENTRY_LINKED_TO_BILL" });
  }
}
async function requireStart(db: Db): Promise<string> {
  const S = await getAccrualStartDate(db);
  if (!S) throw Errors.conflict("Buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi): jadwal prabayar belum dapat dicatat.");
  return S;
}

/**
 * WP-10: perubahan berlaku sejak hari setelah periode akrual beku terakhir; nominal baru tidak boleh lebih kecil daripada bagian yang SUDAH
 * diamortisasi/dibebankan sebelum tanggal itu (angka bulan beku tidak berubah). Disimulasikan dengan mesin yang sama (`planPrepaid`).
 */
async function checkChangeAmount(tx: Tx, e: EntryRow, S: string, next: AccrualPrepaidSchedule["versions"][number]) {
  const rows = await tx.prepaidSchedule.findMany({ where: { cashEntryId: e.id }, orderBy: { seq: "asc" } });
  const versions = [...rows.map((v) => ({ seq: v.seq, coverageStart: dateToIso(v.coverageStart), coverageEnd: dateToIso(v.coverageEnd), amount: Number(v.amount), effectiveFrom: dateToIso(v.effectiveFrom) })), next];
  const entry: GlEntry = { id: e.id, date: e.entryDate, createdAt: "", direction: "OUT", amount: e.amount, accountId: "", counterAccountId: "", description: e.description, entryType: "ENTRY" };
  const diags: AccrualDiagnostic[] = [];
  planPrepaid({ schedules: [{ cashEntryId: e.id, label: e.description, versions, reversal: null }], entries: [entry], startDate: S, isExpense: () => true, ids: { prepaid: () => CODE_PREPAID_EXPENSE }, issue: issueSink(true, diags) });
  if (diags.some((d) => d.code === "PREPAID_BELOW_AMORTIZED")) {
    const msg = `Nominal baru lebih kecil daripada bagian yang sudah dibebankan sebelum ${formatDateLong(next.effectiveFrom)} (periode akrual sampai tanggal itu sudah dibekukan). Naikkan nominalnya, atau buka kembali periodenya di halaman Tutup Buku.`;
    throw Errors.validation(msg, { prepaidAmount: msg });
  }
}

async function insertSchedule(tx: Tx, actor: Actor, e: EntryRow, p: PrepaidFields, seq: number, reason: string | null) {
  const S = await requireStart(tx);
  if (e.entryDate < S && await prepaidOpeningLocked(tx)) throw Errors.conflict("Saldo awal akrual sudah dikunci: jadwal prabayar entri sebelum tanggal mulai buku akrual tidak dapat diubah lagi.");
  const amount = p.amount ?? e.amount;
  checkFields(S, e, { coverageStart: p.coverageStart, coverageEnd: p.coverageEnd, amount }, seq);
  // WP-10: jadwal pertama berlaku sejak tanggal entri → entri di periode akrual yang sudah dibekukan tidak dapat diberi jadwal baru.
  if (seq === 1 && e.entryDate >= S) await assertAccrualPeriodOpen(tx, e.entryDate, "jadwal prabayar untuk entri", "coverageStart");
  const effectiveFrom = seq === 1 ? e.entryDate : await prepaidEffectiveFrom(tx, e.entryDate);
  if (seq > 1) await checkChangeAmount(tx, e, S, { seq, coverageStart: p.coverageStart, coverageEnd: p.coverageEnd, amount, effectiveFrom });
  await tx.prepaidSchedule.create({
    data: {
      cashEntryId: e.id, seq, coverageStart: isoToDate(p.coverageStart), coverageEnd: isoToDate(p.coverageEnd), amount: BigInt(amount),
      effectiveFrom: isoToDate(effectiveFrom), reason, createdById: actor.userId,
    },
  });
  const what = `${rp(amount)} manfaat ${p.coverageStart} s.d. ${p.coverageEnd}`;
  await writeAudit(tx, actor, {
    action: seq === 1 ? "prepaid.create" : "prepaid.change", entityType: "CashEntry", entityId: e.id,
    summary: seq === 1 ? `Jadwal prabayar ${what} pada entri ${rp(e.amount)} (${e.entryDate})` : `Jadwal prabayar diubah (urutan ${seq}): ${what}`,
    after: { seq, coverageStart: p.coverageStart, coverageEnd: p.coverageEnd, amount, effectiveFrom, entryStatus: e.status }, ...(reason ? { reason } : {}),
  });
}

/**
 * Catat entri kas dari formulir pengeluaran, BESERTA jadwal prabayar (kunci `prepaid` pada badan; null/tidak ada = entri biasa, perilaku lama
 * persis). Jadwal dibuat di transaksi yang sama dan ikut sidik ID permintaan (kirim ulang dengan periode berbeda = ID dipakai untuk isi lain).
 */
export async function createEntryWithPrepaid(actor: Actor, raw: unknown): Promise<CashEntryDto & { replayed?: boolean }> {
  const body = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (body.prepaid == null) return createEntry(actor, raw, { requireKey: true });
  const p = parsePrepaid(prepaidFieldsSchema, body.prepaid);
  const attach: EntryAttachment = {
    hash: ["prepaid", p.coverageStart, p.coverageEnd, p.amount ?? null],
    run: async (tx, created) => {
      const e = await lockEntryRow(tx, created.id);
      checkEntry(e);
      await insertSchedule(tx, actor, e, p, 1, null);
    },
  };
  return createEntry(actor, raw, { requireKey: true, attach });
}

export interface PrepaidVersionDto { seq: number; coverageStart: string; coverageEnd: string; amount: number; effectiveFrom: string; reason: string | null; createdByName: string; createdAt: string }
export interface PrepaidSegmentDto { date: string; kind: "PREPAY" | "AMORTIZE" | "ADJUST" | "REVERSE"; amount: number; remaining: number; booked: boolean }
export interface PrepaidScheduleDto {
  entry: CashEntryDto;
  versions: PrepaidVersionDto[];
  /** Rencana mutasi 1-1500 menurut jadwal berlaku (null bila buku akrual belum aktif atau belum berjadwal). `booked` = entri disetujui & tanggal ≤ hari ini. */
  plan: { segments: PrepaidSegmentDto[]; expensedAtEntry: number; remainingToday: number } | null;
  /** Boleh mengisi/mengubah jadwal (hak akses & kelayakan entri). */
  canEdit: boolean;
  /** Alasan entri tidak dapat berjadwal (untuk ditampilkan), null bila dapat. */
  blockedReason: string | null;
}

const canEditFor = (actor: Actor, e: { createdById: string; status: string }) =>
  actorCan(actor, "expense:record") && (actorCan(actor, "expense:approve") || (e.createdById === actor.userId && e.status === "PENDING"));

/** Panel "Jadwal prabayar" satu entri. Finance:view melihat semua; selain itu hanya entri sendiri. */
export async function getPrepaidSchedule(actor: Actor, entryId: string): Promise<PrepaidScheduleDto> {
  if (!uuid.safeParse(entryId).success) throw Errors.notFound("Entri kas");
  const e = await prisma.cashEntry.findUnique({
    where: { id: entryId },
    include: {
      counterAccount: { select: { type: true } }, reversal: { select: { id: true, entryDate: true, createdAt: true, amount: true, counterAccountId: true, cashAccountId: true, description: true } },
      prepaidSchedules: { orderBy: { seq: "asc" }, include: { createdBy: { select: { name: true } } } }, _count: { select: { billPayments: true } },
    },
  });
  if (!e) throw Errors.notFound("Entri kas");
  if (!actorCan(actor, "finance:view") && !(actorCan(actor, "expense:record") && e.createdById === actor.userId)) throw Errors.notFound("Entri kas");
  const S = await getAccrualStartDate();
  const versions: PrepaidVersionDto[] = e.prepaidSchedules.map((v) => ({
    seq: v.seq, coverageStart: dateToIso(v.coverageStart), coverageEnd: dateToIso(v.coverageEnd), amount: Number(v.amount), effectiveFrom: dateToIso(v.effectiveFrom),
    reason: v.reason, createdByName: v.createdBy.name, createdAt: v.createdAt.toISOString(),
  }));
  let plan: PrepaidScheduleDto["plan"] = null;
  if (S && versions.length) {
    const ge = (x: { id: string; entryDate: Date; createdAt: Date; amount: bigint; counterAccountId: string; cashAccountId: string; description: string }, type: "ENTRY" | "REVERSAL"): GlEntry => ({
      id: x.id, date: dateToIso(x.entryDate), createdAt: x.createdAt.toISOString(), direction: type === "ENTRY" ? "OUT" : "IN", amount: Number(x.amount),
      accountId: x.cashAccountId, counterAccountId: x.counterAccountId, description: x.description, entryType: type,
    });
    const entries = [ge(e, "ENTRY"), ...(e.reversal ? [ge(e.reversal, "REVERSAL")] : [])];
    const sch: AccrualPrepaidSchedule = {
      cashEntryId: e.id, label: e.description, versions: versions.map((v) => ({ seq: v.seq, coverageStart: v.coverageStart, coverageEnd: v.coverageEnd, amount: v.amount, effectiveFrom: v.effectiveFrom })),
      reversal: e.reversal ? { entryId: e.reversal.id, date: dateToIso(e.reversal.entryDate) } : null,
    };
    const track = planPrepaid({ schedules: [sch], entries, startDate: S, isExpense: () => true, ids: { prepaid: () => CODE_PREPAID_EXPENSE }, issue: issueSink(true, []) }).tracks[0];
    const t = today();
    let run = 0;
    // Jadwal yang tidak sah (data di luar pagar) tidak punya rencana — ditampilkan tanpa rencana, buku akrual memuat diagnostiknya (P0-2).
    if (track) {
      const segments = track.movements.map((m) => ({ date: m.date, kind: m.kind, amount: Math.abs(m.amount), remaining: (run += m.amount), booked: e.status === "APPROVED" && m.date <= t }));
      plan = { segments, expensedAtEntry: Number(e.amount) - (track.movements[0]?.amount ?? 0), remainingToday: e.status === "APPROVED" ? prepaidRemainingAt(track, t) : 0 };
    }
  }
  const blockedReason = e.entryType !== "ENTRY" || e.direction !== "OUT" ? "Hanya pengeluaran (bukan pembalik) yang dapat berjadwal."
    : e.counterAccount.type !== "BEBAN" ? "Hanya pengeluaran ke akun beban yang dapat berjadwal."
    : e.reversal ? "Entri sudah dibalik: amortisasi berhenti pada tanggal pembalikan."
    : e.status === "REJECTED" ? "Entri ditolak."
    : e._count.billPayments > 0 ? "Entri tertaut tagihan pemasok: jadwal prabayar untuk pembayaran tagihan belum didukung."
    : !S ? "Buku akrual belum diaktifkan." : null;
  return { entry: await getEntryDtoById(e.id), versions, plan, canEdit: blockedReason === null && canEditFor(actor, e), blockedReason };
}

/**
 * Isi (seq 1) atau ubah (seq berikutnya, alasan wajib) jadwal prabayar entri yang SUDAH ada — termasuk entri dari mutasi bank.
 * Staf: hanya entri miliknya yang masih menunggu. Admin/FM: entri mana pun yang layak; pada entri yang sudah berlaku perubahan langsung berlaku.
 * `expectedSeq` ≠ urutan terakhir → 409 PREPAID_CHANGED, kecuali kiriman ulang yang isinya sama persis dengan urutan terakhir (dianggap sudah tercatat).
 */
export async function setPrepaidSchedule(actor: Actor, entryId: string, raw: unknown): Promise<PrepaidScheduleDto> {
  assertCan(actor, "expense:record");
  if (!uuid.safeParse(entryId).success) throw Errors.notFound("Entri kas");
  const input = parsePrepaid(setPrepaidSchema, raw);
  await transaction(async (tx) => {
    const e = await lockEntryRow(tx, entryId);
    if (!canEditFor(actor, e)) throw Errors.forbidden("Anda hanya dapat mengisi jadwal prabayar pada pengeluaran milik Anda yang masih menunggu persetujuan.");
    const last = await tx.prepaidSchedule.findFirst({ where: { cashEntryId: entryId }, orderBy: { seq: "desc" } });
    const lastSeq = last?.seq ?? 0;
    if (lastSeq !== input.expectedSeq) {
      const same = last && lastSeq === input.expectedSeq + 1 && last.createdById === actor.userId && dateToIso(last.coverageStart) === input.coverageStart
        && dateToIso(last.coverageEnd) === input.coverageEnd && Number(last.amount) === (input.amount ?? e.amount) && (last.reason ?? null) === (input.reason ?? null);
      if (same) return; // kiriman ulang yang sudah tercatat
      throw Errors.conflict("Jadwal prabayar entri ini sudah diubah orang lain sejak Anda membukanya. Muat ulang lalu periksa jadwalnya.", { reason: "PREPAID_CHANGED" });
    }
    checkEntry(e);
    const seq = lastSeq + 1;
    if (seq > 1 && (input.reason ?? "").trim().length < 5) throw Errors.validation("Alasan perubahan jadwal wajib diisi (minimal 5 karakter).", { reason: "Wajib diisi, minimal 5 karakter" });
    await insertSchedule(tx, actor, e, input, seq, seq > 1 ? input.reason!.trim() : null);
  });
  return getPrepaidSchedule(actor, entryId);
}

/**
 * Jadwal pertama (seq 1) pada entri yang sudah ada, di dalam transaksi pemanggil — impor G0-5 wizard saldo awal akrual (WP-09).
 * Aturan sama dengan `setPrepaidSchedule` untuk Admin/FM; entri yang sudah berjadwal ditolak (ubah lewat halaman entri).
 */
export async function createPrepaidScheduleTx(tx: Tx, actor: Actor, entryId: string, p: { coverageStart: string; coverageEnd: string; amount?: number }): Promise<void> {
  assertCan(actor, "expense:record");
  const e = await lockEntryRow(tx, entryId);
  if (!canEditFor(actor, e)) throw Errors.forbidden("Anda tidak dapat mengisi jadwal prabayar pada entri ini.");
  if (await tx.prepaidSchedule.count({ where: { cashEntryId: entryId } })) throw Errors.conflict("Entri ini sudah berjadwal prabayar; ubah jadwalnya dari halaman entri.", { reason: "PREPAID_EXISTS" });
  checkEntry(e);
  await insertSchedule(tx, actor, e, { coverageStart: p.coverageStart, coverageEnd: p.coverageEnd, amount: p.amount ?? null } as PrepaidFields, 1, null);
}

/** Entri kas ini berjadwal prabayar (dipakai Koreksi rekonsiliasi bank & tautan tagihan). */
export async function entryHasPrepaid(db: Db, cashEntryId: string): Promise<boolean> {
  return (await db.prepaidSchedule.count({ where: { cashEntryId } })) > 0;
}

// ───────────────────────────── pemuat mesin (R9, R0) ─────────────────────────────

export interface PrepaidInfo { entryId: string; entryDate: string; description: string; payee: string | null; counterCode: string; counterName: string; cashAccountName: string }

/**
 * Masukan mesin akrual per `upTo`: jadwal (semua seq) pada entri kas DISETUJUI bertanggal ≤ `upTo`; pembalikan hanya bila ≤ `upTo`.
 * Jadwal pada entri menunggu/ditolak tidak dibukukan (ikut disetujui bersama entri).
 */
export async function loadAccrualPrepaid(db: Db, upTo: string): Promise<{ prepaidSchedules: AccrualPrepaidSchedule[]; info: Map<string, PrepaidInfo> }> {
  const until = isoToDate(upTo);
  const rows = await db.cashEntry.findMany({
    where: { status: "APPROVED", entryType: "ENTRY", entryDate: { lte: until }, prepaidSchedules: { some: {} } },
    include: {
      prepaidSchedules: { orderBy: { seq: "asc" } }, reversal: { select: { id: true, entryDate: true } },
      counterAccount: { select: { code: true, name: true } }, cashAccount: { select: { name: true } },
    },
    orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }],
  });
  const prepaidSchedules: AccrualPrepaidSchedule[] = [];
  const info = new Map<string, PrepaidInfo>();
  for (const e of rows) {
    const r = e.reversal && dateToIso(e.reversal.entryDate) <= upTo ? e.reversal : null;
    const label = (e.payee ? `${e.payee} — ` : "") + e.description;
    prepaidSchedules.push({
      cashEntryId: e.id, label,
      versions: e.prepaidSchedules.map((v) => ({ seq: v.seq, coverageStart: dateToIso(v.coverageStart), coverageEnd: dateToIso(v.coverageEnd), amount: Number(v.amount), effectiveFrom: dateToIso(v.effectiveFrom) })),
      reversal: r ? { entryId: r.id, date: dateToIso(r.entryDate) } : null,
    });
    info.set(e.id, { entryId: e.id, entryDate: dateToIso(e.entryDate), description: e.description, payee: e.payee, counterCode: e.counterAccount.code, counterName: e.counterAccount.name, cashAccountName: e.cashAccount.name });
  }
  return { prepaidSchedules, info };
}

export type { PrepaidTrack };
