import "server-only";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma, transaction, type Tx } from "../db";
import { env } from "../env";
import { createHash } from "node:crypto";
import { AppError, Errors } from "../errors";
import { parseInput } from "../validate";
import { actorCan, assertCan, type Actor } from "../actor";
import { writeAudit } from "../audit";
import { dateToIso, isoToDate } from "../json";
import { shareLockCashAccount } from "./cash-accounts";
import { assertClearingEntryAllowed } from "./integration-clearing-accounts";
import { findSimilarReceipts, lockReceiptDup } from "./receipt-dup";
import { CASH_AMOUNT_MAX, PROOF_REQUIRED_ABOVE } from "@/lib/accounting/limits";
import { cashEntryCounterBlock } from "@/lib/accounting/accrual/accounts";
import { isValidIsoDate } from "@/lib/finance/due-date";
import { formatRupiah } from "@/lib/finance/money";
import { todayIso } from "@/lib/format";
import { isoDate, optionalText, requiredText, rupiah, uuid } from "@/lib/validation/common";
import { refKey } from "@/lib/finance/reference";
import type { Paged } from "@/lib/types";
import type { CashEntryDto, CashTransferDto } from "@/lib/finance-types";
import { assertBooksOpen } from "./books-lock";
import { assertNotMatchedToBank } from "./bank-match-guard";
import { queueNotification } from "./push";

/**
 * ═══════════ ENTRI KAS MANUAL (basis kas) ═══════════
 *  • Pengeluaran (akun lawan BEBAN, arah OUT) dicatat Staff → MENUNGGU persetujuan Finance Manager; dicatat penyetuju → langsung berlaku.
 *  • Penerimaan lain / investasi / pendanaan: hanya penyetuju (`cash:record`), langsung berlaku.
 *  • Hanya entri APPROVED yang masuk saldo & laporan. Setelah berlaku entri TIDAK PERNAH diubah/dihapus (trigger DB);
 *    koreksi = baris REVERSAL bertanggal hari pembalikan (histori & periode lampau tetap utuh).
 *  • Tanggal entri ≥ tanggal saldo awal akun dan tidak boleh di masa depan.
 *  • Saldo negatif TIDAK diblokir (pencatatan bisa terlambat) tetapi ditandai sebagai peringatan di halaman Kas & Bank.
 *  • AKUN PENAMPUNG payment gateway (#108; R7-G3, keputusan CEO #145): entri kas manual pada akun itu HANYA 4-2100 (masuk) atau 6-1800 (keluar) — `assertClearingEntryAllowed` di `createEntryTx`, sesudah
 *    kunci akun FOR SHARE. Transfer (`createTransfer`/`reverseTransfer`) dan pembalikan entri (`reverseEntryTx`) tidak dipagari.
 */

const emptyToNull = (v: unknown) => (v === "" ? null : v ?? null);

const cashAmount = (label: string) => rupiah(label).min(1, `${label} harus lebih dari 0`).max(CASH_AMOUNT_MAX, `${label} melebihi batas wajar`);

export const entryInputSchema = z.object({
  entryDate: isoDate.refine(isValidIsoDate, "Tanggal tidak valid"),
  cashAccountId: uuid,
  counterAccountId: uuid,
  direction: z.enum(["IN", "OUT"]).default("OUT"),
  amount: cashAmount("Nominal"),
  description: requiredText(3, 300, "Keterangan"),
  payee: optionalText(120, "Penerima/pemberi"),
  reference: optionalText(120, "No. bukti"),
  proofFileId: z.preprocess(emptyToNull, uuid.nullable()),
  /** ID permintaan (UUID) dari klien — hanya jalur UI/API (lihat `createEntry`): pengiriman ulang yang SAMA tidak mencatat dua kali. */
  requestKey: z.preprocess((v) => (v === "" || v === null ? undefined : v), uuid.optional()),
  /** Pengguna memastikan ini entri TERPISAH walau ada entri serupa; wajib disertai alasan. */
  confirmDuplicate: z.boolean().optional().default(false),
  duplicateReason: optionalText(300, "Alasan pencatatan terpisah"),
});

const entryInclude = {
  cashAccount: { select: { name: true } },
  counterAccount: { select: { code: true, name: true, type: true } },
  createdBy: { select: { name: true } },
  approvedBy: { select: { name: true } },
  rejectedBy: { select: { name: true } },
  reversal: { select: { id: true } },
  prepaidSchedules: { orderBy: { seq: "desc" }, take: 1, select: { seq: true, coverageStart: true, coverageEnd: true, amount: true } },
  _count: { select: { billPayments: true } },
} satisfies Prisma.CashEntryInclude;
type EntryRow = Prisma.CashEntryGetPayload<{ include: typeof entryInclude }>;

export const toEntryDto = (e: EntryRow): CashEntryDto => ({
  id: e.id, entryType: e.entryType, reversesEntryId: e.reversesEntryId, reversedByEntryId: e.reversal?.id ?? null,
  entryDate: dateToIso(e.entryDate), direction: e.direction, amount: Number(e.amount),
  cashAccountId: e.cashAccountId, cashAccountName: e.cashAccount.name,
  counterAccountId: e.counterAccountId, counterCode: e.counterAccount.code, counterName: e.counterAccount.name, counterType: e.counterAccount.type,
  description: e.description, payee: e.payee, reference: e.reference, proofFileId: e.proofFileId,
  status: e.status, reason: e.reason, createdById: e.createdById, createdByName: e.createdBy.name, createdAt: e.createdAt.toISOString(),
  approvedByName: e.approvedBy?.name ?? null, approvedAt: e.approvedAt?.toISOString() ?? null,
  rejectedByName: e.rejectedBy?.name ?? null, rejectedAt: e.rejectedAt?.toISOString() ?? null, rejectionReason: e.rejectionReason,
  isCorrection: e.correctionId !== null,
  prepaid: e.prepaidSchedules[0]
    ? { seq: e.prepaidSchedules[0].seq, coverageStart: dateToIso(e.prepaidSchedules[0].coverageStart), coverageEnd: dateToIso(e.prepaidSchedules[0].coverageEnd), amount: Number(e.prepaidSchedules[0].amount) }
    : null,
  billLinked: e._count.billPayments > 0,
});

async function lockEntry(tx: Tx, id: string): Promise<void> {
  const r = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cash_entries WHERE id = ${id}::uuid FOR UPDATE`;
  if (r.length === 0) throw Errors.notFound("Entri kas");
}

const rp = (n: number) => formatRupiah(n, "PLAIN");

export type EntryInput = z.infer<typeof entryInputSchema>;

/** Izin dasar + validasi isian (di luar transaksi). Izin menurut jenis entri ditegakkan lagi di `createEntryTx`. */
export function parseEntryInput(actor: Actor, raw: unknown): EntryInput {
  if (!actorCan(actor, "expense:record") && !actorCan(actor, "cash:record") && !actorCan(actor, "cash:receipt")) throw Errors.forbidden();
  const input = parseInput(entryInputSchema, raw);
  const today = todayIso(env().APP_TIMEZONE);
  if (input.entryDate > today) throw Errors.validation("Tanggal tidak boleh di masa depan.", { entryDate: "Tidak boleh di masa depan" });
  return input;
}

/** DTO sebuah entri kas menurut id (dipakai pemanggil yang membuat entri lewat `createEntryTx` dalam transaksinya sendiri). */
export async function getEntryDtoById(id: string): Promise<CashEntryDto> {
  return toEntryDto(await prisma.cashEntry.findUniqueOrThrow({ where: { id }, include: entryInclude }));
}

/** Ringkasan entri serupa yang ditampilkan pada peringatan. `matchedBy`: nomor bukti sama, atau tanggal + kategori + penerima/pemberi sama. */
export interface SimilarEntryDto {
  id: string; entryDate: string; amount: number; direction: "IN" | "OUT"; status: "PENDING" | "APPROVED"; counterCode: string; counterName: string; cashAccountName: string;
  payee: string | null; reference: string | null; description: string; createdByName: string; createdAt: string; matchedBy: "NO_BUKTI" | "TANGGAL_KATEGORI";
}
/** Sidik jari isi permintaan (tanpa ID dan tanpa konfirmasi) untuk mendeteksi ID sama dengan isi berbeda. */
/** `extra` (mis. jadwal prabayar WP-08) ikut disidik HANYA bila ada — sidik permintaan tanpa tambahan tetap sama persis seperti sebelumnya. */
const entryHash = (i: EntryInput, extra?: unknown) =>
  createHash("sha256").update(JSON.stringify([i.entryDate, i.cashAccountId, i.counterAccountId, i.direction, i.amount, norm(i.description), norm(i.payee), norm(i.reference), i.proofFileId ?? null, ...(extra === undefined ? [] : [extra])])).digest("hex");

/**
 * Langkah tambahan yang dijalankan DI TRANSAKSI YANG SAMA setelah entri dibuat (mis. jadwal prabayar WP-08); `hash` ikut sidik ID permintaan.
 * Buku kas tidak berubah: langkah ini hanya menulis tabel lain.
 */
export interface EntryAttachment { hash: unknown; run: (tx: Tx, entry: { id: string; status: "PENDING" | "APPROVED" }) => Promise<void> }

/**
 * Entri AKTIF (menunggu persetujuan, atau berlaku dan belum dibalik) pada akun dan arah yang sama dengan nominal sama, dan:
 *  • nomor bukti sama (tidak kosong; spasi/tanda baca/huruf besar-kecil diabaikan) — kuitansi/nota yang sama; ATAU
 *  • tanggal + kategori sama dan penerima/pemberi sama (atau keduanya kosong), kecuali kedua nomor bukti terisi dan berbeda (dua nota berbeda).
 * Entri yang ditolak atau sudah dibalik TIDAK dihitung. Semua kandidat dibaca (kolom ringkas, tanpa batas jumlah); rincian dimuat untuk yang cocok saja.
 */
export async function findSimilarEntry(tx: Tx, i: EntryInput): Promise<SimilarEntryDto | null> {
  const rows = await tx.cashEntry.findMany({
    where: { entryType: "ENTRY", status: { in: ["PENDING", "APPROVED"] }, cashAccountId: i.cashAccountId, direction: i.direction, amount: BigInt(i.amount), reversal: { is: null } },
    select: { id: true, entryDate: true, counterAccountId: true, payee: true, reference: true }, orderBy: { createdAt: "desc" },
  });
  const refNew = refKey(i.reference);
  const strong = refNew ? rows.find((r) => refKey(r.reference) === refNew) : undefined;
  const weak = rows.find((r) => {
    const refOld = refKey(r.reference);
    if (refNew && refOld) return false; // dua nomor bukti berbeda = dua transaksi berbeda
    return dateToIso(r.entryDate) === i.entryDate && r.counterAccountId === i.counterAccountId && refKey(r.payee) === refKey(i.payee);
  });
  const hitRow = strong ?? weak;
  if (!hitRow) return null;
  const e = await tx.cashEntry.findUniqueOrThrow({
    where: { id: hitRow.id }, include: { counterAccount: { select: { code: true, name: true } }, cashAccount: { select: { name: true } }, createdBy: { select: { name: true } } },
  });
  return {
    id: e.id, entryDate: dateToIso(e.entryDate), amount: Number(e.amount), direction: e.direction, status: e.status as "PENDING" | "APPROVED", counterCode: e.counterAccount.code, counterName: e.counterAccount.name,
    cashAccountName: e.cashAccount.name, payee: e.payee, reference: e.reference, description: e.description, createdByName: e.createdBy.name, createdAt: e.createdAt.toISOString(),
    matchedBy: strong ? "NO_BUKTI" : "TANGGAL_KATEGORI",
  };
}

/** Status ID permintaan milik pengguna ini (pemulihan setelah koneksi terputus / halaman dimuat ulang): tersimpan, dibatalkan, atau belum ada (`null`). */
export type EntryRequestStatus = { state: "SAVED"; entry: CashEntryDto } | { state: "CANCELLED"; cancelledAt: string; summary: string };
export async function getEntryByRequestKey(actor: Actor, key: string): Promise<EntryRequestStatus | null> {
  if (!actorCan(actor, "expense:record") && !actorCan(actor, "cash:record") && !actorCan(actor, "cash:receipt")) throw Errors.forbidden();
  const k = parseInput(z.object({ key: uuid }), { key }).key;
  const e = await prisma.cashEntry.findFirst({ where: { requestKey: k, createdById: actor.userId }, select: { id: true } });
  if (e) return { state: "SAVED", entry: await getEntryDtoById(e.id) };
  const t = await prisma.requestTombstone.findFirst({ where: { requestKey: k, actorId: actor.userId, scope: "CASH_ENTRY" } }); // R6-A4: jejak nota kredit bukan pengajuan kas
  return t ? { state: "CANCELLED", cancelledAt: t.createdAt.toISOString(), summary: t.summary } : null;
}

/**
 * Catat entri kas.
 *  • Jalur internal (tanpa `requireKey`: layanan lain, seed, tes) = perilaku dasar, tanpa lapisan anti-ganda.
 *  • Jalur UI/API (`requireKey: true`) memakai ANTI-GANDA berlapis, di server, dalam transaksi yang diserialkan kunci penasihat:
 *    1. ID permintaan: ID sama + isi sama → mengembalikan entri yang SUDAH tercatat (`replayed: true`; apa pun statusnya sekarang — menunggu,
 *       berlaku, ditolak, sudah dibalik) tanpa efek baru. ID yang pengajuannya sudah DIBATALKAN pencatat (entri dihapus; jejak ID disimpan di
 *       `request_tombstones`) → 409 REQUEST_CANCELLED, tidak membuat pengajuan baru. ID sama + isi berbeda / pengguna lain → 409 REQUEST_KEY_MISMATCH.
 *    2. Entri serupa (ID berbeda — dua tab/perangkat/pengguna): 409 DUPLICATE_SUSPECTED + ringkasan; dilanjutkan dengan `confirmDuplicate` + alasan.
 */
export async function createEntry(actor: Actor, raw: unknown, opts: { requireKey?: boolean; attach?: EntryAttachment } = {}): Promise<CashEntryDto & { replayed?: boolean }> {
  const input = parseEntryInput(actor, raw);
  if (!opts.requireKey) {
    const { id } = await transaction(async (tx) => {
      const e = await createEntryTx(tx, actor, input);
      await opts.attach?.run(tx, e);
      return e;
    });
    return getEntryDtoById(id);
  }
  if (!input.requestKey) throw Errors.validation("ID permintaan wajib disertakan.", { requestKey: "Muat ulang halaman lalu coba lagi" });
  const key = input.requestKey;
  const hash = entryHash(input, opts.attach?.hash);
  const res = await transaction(async (tx): Promise<{ id: string; replayed: boolean }> => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`entry-key:${key}`}, 0))`; // ID sama diserialkan: yang kedua melihat yang pertama
    const prev = await tx.cashEntry.findUnique({ where: { requestKey: key } });
    if (prev) {
      if (prev.createdById !== actor.userId || prev.requestHash !== hash) {
        throw Errors.conflict("ID permintaan ini sudah dipakai untuk entri lain (nominal, kategori, atau isi berbeda). Periksa daftar entri sebelum mengirim ulang.", { reason: "REQUEST_KEY_MISMATCH" });
      }
      return { id: prev.id, replayed: true }; // sudah tercatat: tanpa efek baru
    }
    const gone = await tx.requestTombstone.findUnique({ where: { requestKey: key } });
    if (gone) {
      // R6-A4 (A-05): jejak dari cakupan lain (mis. draft nota kredit yang dihapus) = ID dipakai untuk dokumen lain, bukan "pengajuan dibatalkan".
      if (gone.scope !== "CASH_ENTRY" || gone.actorId !== actor.userId || (gone.requestHash && gone.requestHash !== hash)) {
        throw Errors.conflict("ID permintaan ini sudah dipakai untuk entri lain (nominal, kategori, atau isi berbeda). Periksa daftar entri sebelum mengirim ulang.", { reason: "REQUEST_KEY_MISMATCH" });
      }
      throw Errors.conflict("Pengajuan ini sudah dibatalkan oleh pencatat. Mulai pengajuan baru bila masih diperlukan.", { reason: "REQUEST_CANCELLED" });
    }
    // Uang MASUK memakai kunci (akun, nominal) yang sama dengan DP & pembayaran invoice (receipt-dup.ts): dicatat serentak dengan pintu mana pun, yang kedua selalu melihat yang pertama.
    if (input.direction === "IN") await lockReceiptDup(tx, input.cashAccountId, input.amount);
    else await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`entry-dup:${input.cashAccountId}:${input.direction}:${input.amount}`}, 0))`; // entri serupa dari ID berbeda diserialkan
    const similar = await findSimilarEntry(tx, input);
    // Uang masuk yang sama sudah dibukukan sebagai DP / pembayaran invoice (pintu lain)? Entri sesama penerimaan lain didahulukan; bila tidak ada, bandingkan dengan pembayaran invoice.
    const similarPayment = !similar && input.direction === "IN"
      ? (await findSimilarReceipts(tx, { accountId: input.cashAccountId, date: input.entryDate, cash: input.amount, entries: false, payments: true }))[0] ?? null : null;
    if (similarPayment && !input.confirmDuplicate) {
      throw new AppError("DUPLICATE_SUSPECTED",
        `${similarPayment.label} sebesar ${rp(similarPayment.amount)} pada ${similarPayment.date} sudah tercatat di akun yang sama (oleh ${similarPayment.recordedByName}). Bila ini uang yang sama, jangan dicatat lagi sebagai penerimaan lain.`,
        undefined, { reason: "SIMILAR_INVOICE_PAYMENT", similarPayment });
    }
    if (similar && !input.confirmDuplicate) {
      throw new AppError("DUPLICATE_SUSPECTED", similar.matchedBy === "NO_BUKTI"
        ? `Nomor bukti ini sudah tercatat pada entri ${rp(similar.amount)} tanggal ${similar.entryDate} (${similar.counterName}, oleh ${similar.createdByName}). Periksa apakah ini transaksi yang sama.`
        : `Entri serupa sudah tercatat (${similar.counterName}, ${rp(similar.amount)} pada ${similar.entryDate}, oleh ${similar.createdByName}). Periksa apakah ini transaksi yang sama.`, undefined, { similar });
    }
    const anySimilar = !!similar || !!similarPayment;
    if (anySimilar && (input.duplicateReason ?? "").trim().length < 5) {
      throw Errors.validation("Alasan pencatatan terpisah wajib diisi (minimal 5 karakter).", { duplicateReason: "Wajib diisi, minimal 5 karakter" });
    }
    const e = await createEntryTx(tx, actor, input, { requestKey: key, requestHash: hash, duplicateOverrideReason: anySimilar ? input.duplicateReason!.trim() : undefined });
    await opts.attach?.run(tx, e);
    return { id: e.id, replayed: false };
  });
  return { ...(await getEntryDtoById(res.id)), ...(res.replayed ? { replayed: true } : {}) };
}

/**
 * Pembuatan entri DI DALAM transaksi pemanggil (agar dapat digabung atomik dengan langkah lain, mis. pencocokan mutasi bank).
 * `extra.bankLineId` mengikat entri ke baris rekening koran asalnya (satu baris hanya boleh punya satu pengajuan menunggu — indeks unik parsial).
 */
export async function createEntryTx(tx: Tx, actor: Actor, input: EntryInput, extra: { bankLineId?: string; copyProof?: boolean; requestKey?: string; requestHash?: string; duplicateOverrideReason?: string; correctionId?: string } = {}): Promise<{ id: string; status: "PENDING" | "APPROVED" }> {
  {
    await assertBooksOpen(tx, input.entryDate, "entri kas", "entryDate");
    const counter = await tx.coaAccount.findUnique({ where: { id: input.counterAccountId } });
    // Akun khusus buku akrual tidak pernah menjadi kategori entri kas (juga dijaga trigger `cash_entries_zz_counter_accrual`).
    const accrualBlock = counter ? cashEntryCounterBlock(counter.code) : null;
    if (accrualBlock) throw Errors.validation(accrualBlock, { counterAccountId: "Pilih kategori yang tersedia" });
    if (!counter || !counter.isActive || !counter.manualEntry) {
      throw Errors.validation("Akun kategori tidak tersedia untuk pencatatan manual.", { counterAccountId: "Pilih kategori yang tersedia" });
    }
    if (await tx.cashAccount.findFirst({ where: { coaAccountId: counter.id }, select: { id: true } })) {
      throw Errors.validation("Akun kategori ini dipetakan ke akun kas/bank. Gunakan transfer antar akun.", { counterAccountId: "Pilih kategori yang tersedia" });
    }
    const isExpense = counter.type === "BEBAN";
    // Izin menurut jenis entri (ditegakkan di service, bukan hanya UI): pengeluaran → expense:record; penerimaan lain (akun pendapatan) →
    // cash:receipt atau cash:record; investasi/pendanaan/uang keluar non-operasional → cash:record saja.
    if (isExpense) assertCan(actor, "expense:record");
    else if (counter.type === "PENDAPATAN") { if (!actorCan(actor, "cash:record") && !actorCan(actor, "cash:receipt")) throw Errors.forbidden(); }
    else assertCan(actor, "cash:record");
    if (isExpense && input.direction !== "OUT") throw Errors.validation("Pengeluaran harus berarah keluar. Koreksi dilakukan lewat pembalikan.", { direction: "Pengeluaran = keluar" });
    if (counter.type === "PENDAPATAN" && input.direction !== "IN") throw Errors.validation("Pendapatan harus berarah masuk.", { direction: "Pendapatan = masuk" });

    // Bukti transaksi wajib untuk setiap uang KELUAR di atas ambang (pengeluaran, pembelian aset, prive, pembayaran pinjaman).
    if (input.direction === "OUT" && input.amount > PROOF_REQUIRED_ABOVE && !input.proofFileId) {
      throw Errors.validation(`Pengeluaran di atas ${rp(PROOF_REQUIRED_ABOVE)} wajib melampirkan bukti transaksi.`, { proofFileId: `Bukti wajib untuk pengeluaran di atas ${rp(PROOF_REQUIRED_ABOVE)}` });
    }
    // R7-G3 (keputusan CEO #145 (a)): pada akun PENAMPUNG payment gateway (#108) entri kas manual hanya 4-2100 (masuk) atau 6-1800 (keluar) — selisih pencairan (#109). Satu-satunya pembuat entri ENTRY, jadi
    // entri manual, entri dari mutasi bank, tagihan pemasok, setoran pajak, prabayar, dan pengganti Koreksi ikut dipagari; pembalikan (`reverseEntryTx`) tidak. URUTAN KUNCI: pagar (baris ketiga di bawah)
    // HARUS sesudah `shareLockCashAccount` (FOR SHARE; penetapan memegang baris itu FOR UPDATE) agar penanda dibaca setelah penetapan yang sedang berjalan selesai (READ COMMITTED) — jangan dipindah ke atas
    // kunci. Sebelum cek aktif: penampung nonaktif tetap dipagari. Hanya membaca tabel penanda (tanpa kunci baru).
    await shareLockCashAccount(tx, input.cashAccountId);
    const acct = await tx.cashAccount.findUniqueOrThrow({ where: { id: input.cashAccountId } });
    await assertClearingEntryAllowed(tx, { cashAccountId: acct.id, direction: input.direction, counter });
    if (!acct.isActive) throw Errors.validation("Akun kas/bank tidak aktif.", { cashAccountId: "Pilih akun aktif" });
    if (input.entryDate < dateToIso(acct.openingDate)) {
      throw Errors.validation(`Tanggal mendahului saldo awal akun (${dateToIso(acct.openingDate)}).`, { entryDate: `Minimal ${dateToIso(acct.openingDate)}` });
    }
    if (input.proofFileId) {
      const f = await tx.storedFile.findUnique({ where: { id: input.proofFileId }, select: { kind: true, uploadedById: true } });
      if (f?.kind !== "EXPENSE_PROOF" || (f.uploadedById !== actor.userId && !extra.copyProof)) throw Errors.validation("Bukti tidak valid.", { proofFileId: "File tidak valid" });
    }

    const approvedDirectly = actorCan(actor, "expense:approve");
    const now = new Date();
    let e;
    try {
      e = await tx.cashEntry.create({
        data: {
          entryDate: isoToDate(input.entryDate), direction: input.direction, amount: BigInt(input.amount),
          cashAccountId: acct.id, counterAccountId: counter.id, description: input.description, payee: input.payee, reference: input.reference,
          proofFileId: input.proofFileId, createdById: actor.userId, bankLineId: extra.bankLineId ?? null,
          requestKey: extra.requestKey ?? null, requestHash: extra.requestKey ? (extra.requestHash ?? null) : null, duplicateOverrideReason: extra.duplicateOverrideReason ?? null, correctionId: extra.correctionId ?? null,
          ...(approvedDirectly ? { status: "APPROVED", approvedById: actor.userId, approvedAt: now } : { status: "PENDING" }),
        },
      });
    } catch (err) {
      // Pagar database (indeks unik / trigger "satu entri aktif per baris mutasi") menolak penyisipan yang kalah balapan: beri pesan yang jelas, bukan 409 umum.
      if (extra.bankLineId && err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw Errors.conflict("Baris mutasi ini sudah diproses pengguna lain. Muat ulang halaman dan periksa transaksi yang sudah ada sebelum mencatat lagi.", { reason: "LINE_ENTRY_EXISTS" });
      }
      throw err;
    }
    await writeAudit(tx, actor, {
      action: isExpense ? "expense.create" : "cash.entry_create", entityType: "CashEntry", entityId: e.id,
      summary: `${isExpense ? "Pengeluaran" : input.direction === "IN" ? "Penerimaan" : "Pengeluaran non-operasional"} ${rp(input.amount)} (${counter.code} ${counter.name}) pada ${acct.name}${approvedDirectly ? "" : " — menunggu persetujuan"}`,
      after: { date: input.entryDate, direction: input.direction, amount: input.amount, account: acct.name, counter: counter.code, status: e.status, payee: input.payee, reference: input.reference, ...(extra.requestKey ? { requestKey: extra.requestKey } : {}), ...(extra.duplicateOverrideReason ? { duplicateOverride: { reason: extra.duplicateOverrideReason } } : {}) },
    });
    // Menunggu persetujuan → beri tahu penyetuju (kecuali pengaju). Ikut transaksi; tidak pernah memblokir pencatatan.
    if (e.status === "PENDING") {
      await queueNotification(tx, {
        category: "entry.pending", exceptUserId: actor.userId,
        title: isExpense ? "Pengeluaran menunggu persetujuan" : "Penerimaan/entri kas menunggu persetujuan", body: `${counter.name} — diajukan oleh ${actor.name}`,
        url: "/expenses?status=PENDING", tag: `entry-${e.id}`, dedupeKey: `entry.pending:${e.id}`,
      });
    }
    return { id: e.id, status: e.status as "PENDING" | "APPROVED" };
  }
}

/** `prepaidSeq` (WP-08): urutan jadwal prabayar yang DILIHAT penyetuju (0 = tanpa jadwal). Bila jadwal berubah sejak itu → 409 PREPAID_CHANGED. */
export const approveSchema = z.object({ prepaidSeq: z.number().int().min(0).nullable().optional() });

export async function approveEntry(actor: Actor, id: string, raw: unknown = {}): Promise<CashEntryDto> {
  assertCan(actor, "expense:approve");
  uuid.parse(id);
  const { prepaidSeq } = parseInput(approveSchema, raw ?? {});
  await transaction(async (tx) => {
    await lockEntry(tx, id);
    const e = await tx.cashEntry.findUniqueOrThrow({ where: { id }, include: { cashAccount: true, counterAccount: true } });
    if (e.entryType !== "ENTRY" || e.status !== "PENDING") throw Errors.conflict(e.status === "APPROVED" ? "Entri ini sudah disetujui." : e.status === "REJECTED" ? "Entri ini sudah ditolak." : "Entri tidak dapat disetujui.");
    if (e.createdById === actor.userId) throw Errors.forbidden("Anda tidak dapat menyetujui entri yang Anda catat sendiri.");
    { // tanpa `prepaidSeq` (klien lama / API langsung) = penyetuju tidak melihat jadwal → hanya lolos bila entri memang tanpa jadwal
      const last = (await tx.prepaidSchedule.aggregate({ where: { cashEntryId: id }, _max: { seq: true } }))._max.seq ?? 0;
      if (last !== (prepaidSeq ?? 0)) {
        throw Errors.conflict("Jadwal prabayar entri ini berubah sejak Anda membukanya. Muat ulang lalu periksa jadwalnya sebelum menyetujui.", { reason: "PREPAID_CHANGED" });
      }
    }
    await assertBooksOpen(tx, dateToIso(e.entryDate), "pengeluaran ini", "entryDate", "disetujui; tolak pengajuan lalu catat ulang dengan tanggal baru");
    await shareLockCashAccount(tx, e.cashAccountId);
    const acct = await tx.cashAccount.findUniqueOrThrow({ where: { id: e.cashAccountId } });
    if (!acct.isActive) throw Errors.conflict("Akun kas/bank sudah dinonaktifkan. Tolak entri ini lalu catat ulang pada akun aktif.");
    if (!e.counterAccount.isActive || !e.counterAccount.manualEntry) throw Errors.conflict("Akun kategori sudah dinonaktifkan. Tolak entri ini lalu catat ulang.");
    await tx.cashEntry.update({ where: { id }, data: { status: "APPROVED", approvedById: actor.userId, approvedAt: new Date() } });
    await writeAudit(tx, actor, {
      action: "expense.approve", entityType: "CashEntry", entityId: id,
      summary: `Pengeluaran ${rp(Number(e.amount))} (${e.counterAccount.code}) disetujui`,
      before: { status: "PENDING" }, after: { status: "APPROVED", amount: Number(e.amount), account: e.cashAccount.name },
    });
    await queueNotification(tx, {
      category: "entry.decided", userIds: e.createdById === actor.userId ? [] : [e.createdById], title: "Pengajuan disetujui", body: `${e.counterAccount.name} — disetujui oleh ${actor.name}`,
      url: "/expenses", tag: `entry-${id}`, dedupeKey: `entry.decided:${id}:APPROVED`,
    });
    // Entri yang berasal dari baris rekening koran: otomatis dicocokkan ke barisnya (di transaksi yang sama) bila rekening koran masih draft.
    // Impor dinamis menghindari siklus modul (bank-reconciliation memakai modul ini).
    if (e.bankLineId) {
      const { matchApprovedEntryTx } = await import("./bank-reconciliation");
      await matchApprovedEntryTx(tx, actor, { id: e.id, direction: e.direction, amount: e.amount, bankLineId: e.bankLineId });
    }
  });
  return toEntryDto(await prisma.cashEntry.findUniqueOrThrow({ where: { id }, include: entryInclude }));
}

export const decisionSchema = z.object({ reason: z.string().trim().min(5, "Alasan minimal 5 karakter").max(300) });

export async function rejectEntry(actor: Actor, id: string, raw: unknown): Promise<CashEntryDto> {
  assertCan(actor, "expense:approve");
  uuid.parse(id);
  const { reason } = parseInput(decisionSchema, raw);
  await transaction(async (tx) => {
    await lockEntry(tx, id);
    const e = await tx.cashEntry.findUniqueOrThrow({ where: { id } });
    if (e.entryType !== "ENTRY" || e.status !== "PENDING") throw Errors.conflict("Hanya entri yang menunggu persetujuan yang dapat ditolak.");
    await tx.cashEntry.update({ where: { id }, data: { status: "REJECTED", rejectedById: actor.userId, rejectedAt: new Date(), rejectionReason: reason } });
    await writeAudit(tx, actor, {
      action: "expense.reject", entityType: "CashEntry", entityId: id, summary: `Pengeluaran ${rp(Number(e.amount))} ditolak`,
      before: { status: "PENDING" }, after: { status: "REJECTED" }, reason,
    });
    await queueNotification(tx, {
      category: "entry.decided", userIds: e.createdById === actor.userId ? [] : [e.createdById], title: "Pengajuan ditolak", body: `Ditolak oleh ${actor.name}. Buka untuk melihat alasannya.`,
      url: "/expenses", tag: `entry-${id}`, dedupeKey: `entry.decided:${id}:REJECTED`,
    });
  });
  return toEntryDto(await prisma.cashEntry.findUniqueOrThrow({ where: { id }, include: entryInclude }));
}

/** Pencatat membatalkan pengajuannya sendiri selagi belum diputuskan (satu-satunya penghapusan yang diizinkan). */
export async function cancelPendingEntry(actor: Actor, id: string): Promise<void> {
  assertCan(actor, "expense:record");
  uuid.parse(id);
  await transaction(async (tx) => {
    await lockEntry(tx, id);
    const e = await tx.cashEntry.findUniqueOrThrow({ where: { id } });
    if (e.createdById !== actor.userId) throw Errors.notFound("Entri kas");
    if (e.entryType !== "ENTRY" || e.status !== "PENDING") throw Errors.conflict("Hanya pengajuan yang masih menunggu yang dapat dibatalkan.");
    // Pengajuan dihapus, tetapi ID permintaannya disimpan selamanya: kirim ulang dengan ID itu dijawab "sudah dibatalkan", bukan membuat pengajuan baru.
    if (e.requestKey) {
      await tx.requestTombstone.create({ data: { requestKey: e.requestKey, scope: "CASH_ENTRY", actorId: actor.userId, requestHash: e.requestHash, outcome: "CANCELLED", summary: `Pengajuan ${rp(Number(e.amount))} — ${e.description}`.slice(0, 300) } });
    }
    await tx.cashEntry.delete({ where: { id } });
    await writeAudit(tx, actor, {
      action: "expense.cancel_pending", entityType: "CashEntry", entityId: id, summary: `Pengajuan pengeluaran ${rp(Number(e.amount))} dibatalkan oleh pencatat`,
      before: { date: dateToIso(e.entryDate), amount: Number(e.amount), description: e.description, status: "PENDING" },
    });
  });
}

/** Koreksi entri yang sudah berlaku: baris pembalik bertanggal hari ini (tepat satu kali). */
export async function reverseEntry(actor: Actor, id: string, raw: unknown): Promise<CashEntryDto> {
  assertCan(actor, "expense:void");
  uuid.parse(id);
  const { reason } = parseInput(decisionSchema, raw);
  const newId = await transaction((tx) => reverseEntryTx(tx, actor, id, reason));
  return toEntryDto(await prisma.cashEntry.findUniqueOrThrow({ where: { id: newId }, include: entryInclude }));
}

/**
 * Pembalikan di dalam transaksi pemanggil. `allowMatchedInDraft` hanya dipakai aksi Koreksi (rekonsiliasi), yang menyelesaikan pembalikan,
 * entri pengganti, dan pencocokan dalam satu transaksi. Pembalikan langsung atas entri yang tercocok pada rekening koran (DRAFT maupun FINAL)
 * DITOLAK — lihat bank-match-guard.ts: pilih Koreksi (salah kategori), transaksi baru (uang kembali), atau lepaskan/buka kembali pencocokan dulu.
 */
export async function reverseEntryTx(tx: Tx, actor: Actor, id: string, reason: string, opts: { allowMatchedInDraft?: boolean; correctionId?: string } = {}): Promise<string> {
  const today = todayIso(env().APP_TIMEZONE);
  await lockEntry(tx, id);
  const o = await tx.cashEntry.findUniqueOrThrow({ where: { id }, include: { counterAccount: true, cashAccount: true } });
  if (o.entryType !== "ENTRY" || o.status !== "APPROVED") throw Errors.conflict("Hanya entri yang sudah berlaku yang dapat dibalikkan.");
  if (await tx.cashEntry.findUnique({ where: { reversesEntryId: id }, select: { id: true } })) throw Errors.conflict("Entri ini sudah pernah dibalikkan.");
  await assertNotMatchedToBank(tx, { type: "CASH_ENTRY", id }, { allowInDraft: opts.allowMatchedInDraft });
  await shareLockCashAccount(tx, o.cashAccountId);
  const r = await tx.cashEntry.create({
    data: {
      entryType: "REVERSAL", reversesEntryId: o.id, entryDate: isoToDate(today), direction: o.direction === "IN" ? "OUT" : "IN", amount: o.amount,
      cashAccountId: o.cashAccountId, counterAccountId: o.counterAccountId, description: `Pembalikan: ${o.description}`.slice(0, 300), payee: o.payee, reference: o.reference,
      reason, status: "APPROVED", createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(), correctionId: opts.correctionId ?? null,
    },
  });
  await writeAudit(tx, actor, {
    action: "cash.entry_reverse", entityType: "CashEntry", entityId: o.id,
    summary: `Entri ${rp(Number(o.amount))} (${o.counterAccount.code}) pada ${o.cashAccount.name} dibalikkan`,
    before: { date: dateToIso(o.entryDate), direction: o.direction, amount: Number(o.amount) }, after: { reversalId: r.id, date: today }, reason,
  });
  return r.id;
}

export interface EntryListQuery {
  status?: "PENDING" | "APPROVED" | "REJECTED"; accountId?: string; counterId?: string; from?: string; to?: string; q?: string;
  kind?: "EXPENSE" | "OTHER"; page?: number; pageSize?: number;
}

export async function listEntries(actor: Actor, query: EntryListQuery = {}): Promise<Paged<CashEntryDto>> {
  let visibility: Prisma.CashEntryWhereInput;
  if (actorCan(actor, "finance:view")) visibility = {};
  else if (actorCan(actor, "expense:view_own")) visibility = { createdById: actor.userId };
  else throw Errors.forbidden();
  const q = query.q?.trim();
  const where: Prisma.CashEntryWhereInput = {
    ...visibility,
    ...(query.status ? { status: query.status } : {}),
    ...(query.accountId ? { cashAccountId: query.accountId } : {}),
    ...(query.counterId ? { counterAccountId: query.counterId } : {}),
    ...(query.kind === "EXPENSE" ? { counterAccount: { type: "BEBAN" } } : query.kind === "OTHER" ? { counterAccount: { type: { not: "BEBAN" } } } : {}),
    ...(query.from || query.to ? { entryDate: { ...(query.from ? { gte: isoToDate(query.from) } : {}), ...(query.to ? { lte: isoToDate(query.to) } : {}) } } : {}),
    ...(q ? { OR: [
      { description: { contains: q, mode: "insensitive" } }, { payee: { contains: q, mode: "insensitive" } }, { reference: { contains: q, mode: "insensitive" } },
    ] } : {}),
  };
  const pageSize = Math.min(Math.max(query.pageSize ?? 25, 1), 100);
  const page = Math.max(query.page ?? 1, 1);
  const [total, rows] = await Promise.all([
    prisma.cashEntry.count({ where }),
    prisma.cashEntry.findMany({ where, include: entryInclude, orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { items: rows.map(toEntryDto), total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1) };
}

export async function countPendingEntries(actor: Actor): Promise<number> {
  assertCan(actor, "expense:approve");
  return prisma.cashEntry.count({ where: { status: "PENDING" } });
}

// ───────────────────────────── Transfer antar akun ─────────────────────────────

export const transferInputSchema = z.object({
  transferDate: isoDate.refine(isValidIsoDate, "Tanggal tidak valid"),
  fromAccountId: uuid,
  toAccountId: uuid,
  amount: cashAmount("Nominal"),
  description: optionalText(200, "Keterangan"),
  reference: optionalText(120, "Referensi"),
  /** ID permintaan (UUID) dari klien: pengiriman ulang yang SAMA tidak mencatat dua kali (lihat `createTransfer`). */
  requestKey: z.preprocess((v) => (v === "" || v === null ? undefined : v), uuid.optional()),
  /** Pengguna memastikan ini transfer TERPISAH walau ada transfer serupa; wajib disertai alasan. */
  confirmDuplicate: z.boolean().optional().default(false),
  duplicateReason: optionalText(300, "Alasan transfer terpisah"),
});

const transferInclude = {
  fromAccount: { select: { name: true } }, toAccount: { select: { name: true } }, createdBy: { select: { name: true } }, reversal: { select: { id: true } },
} satisfies Prisma.CashTransferInclude;
const toTransferDto = (t: Prisma.CashTransferGetPayload<{ include: typeof transferInclude }>): CashTransferDto => ({
  id: t.id, entryType: t.entryType, reversesTransferId: t.reversesTransferId, reversedByTransferId: t.reversal?.id ?? null,
  transferDate: dateToIso(t.transferDate), fromAccountId: t.fromAccountId, fromName: t.fromAccount.name, toAccountId: t.toAccountId, toName: t.toAccount.name,
  amount: Number(t.amount), description: t.description, reference: t.reference, reason: t.reason, createdByName: t.createdBy.name, createdAt: t.createdAt.toISOString(),
});

/** Ringkasan transfer serupa yang ditampilkan pada peringatan. */
export interface SimilarTransferDto { id: string; transferDate: string; amount: number; fromName: string; toName: string; reference: string | null; description: string | null; createdByName: string; createdAt: string }

const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
/** Sidik jari isi permintaan (tanpa ID dan tanpa konfirmasi) untuk mendeteksi ID sama dengan isi berbeda. */
const transferHash = (i: z.infer<typeof transferInputSchema>) =>
  createHash("sha256").update(JSON.stringify([i.transferDate, i.fromAccountId, i.toAccountId, i.amount, norm(i.description), norm(i.reference)])).digest("hex");
const keyLock = (tx: Tx, scope: string, key: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${scope}:${key}`}, 0))`;

/**
 * Transfer AKTIF (belum dibalik) dengan akun asal, akun tujuan, dan nominal sama, dan:
 *  • nomor referensi sama (tidak kosong; spasi/tanda baca/huruf besar-kecil diabaikan) — transfer yang sama; ATAU
 *  • tanggal sama dan salah satu referensi kosong — kemungkinan input ganda.
 * Transfer yang sudah dibalik TIDAK dihitung (transfer pengganti sah).
 * SEMUA kandidat dengan akun+nominal sama dibaca (tanpa batas jumlah), hanya kolom ringkas; rincian dimuat untuk yang cocok saja —
 * agar transaksi yang sama tidak terlewat hanya karena sudah tergeser dari N transaksi terbaru.
 */
async function findSimilarTransfer(tx: Tx, i: z.infer<typeof transferInputSchema>): Promise<SimilarTransferDto | null> {
  const rows = await tx.cashTransfer.findMany({
    where: { entryType: "ENTRY", fromAccountId: i.fromAccountId, toAccountId: i.toAccountId, amount: BigInt(i.amount), reversal: { is: null } },
    select: { id: true, transferDate: true, reference: true }, orderBy: { createdAt: "desc" },
  });
  const refNew = refKey(i.reference);
  // Kecocokan referensi (kuat) didahulukan daripada kecocokan tanggal dengan referensi kosong (lemah).
  const hit = (refNew ? rows.find((r) => refKey(r.reference) === refNew) : undefined)
    ?? rows.find((r) => (!refNew || !refKey(r.reference)) && dateToIso(r.transferDate) === i.transferDate);
  if (!hit) return null;
  const t = await tx.cashTransfer.findUniqueOrThrow({ where: { id: hit.id }, include: { fromAccount: { select: { name: true } }, toAccount: { select: { name: true } }, createdBy: { select: { name: true } } } });
  return {
    id: t.id, transferDate: dateToIso(t.transferDate), amount: Number(t.amount), fromName: t.fromAccount.name, toName: t.toAccount.name,
    reference: t.reference, description: t.description, createdByName: t.createdBy.name, createdAt: t.createdAt.toISOString(),
  };
}

const loadTransferDto = async (id: string) => toTransferDto(await prisma.cashTransfer.findUniqueOrThrow({ where: { id }, include: transferInclude }));

/** Cari transfer milik pengguna ini menurut ID permintaannya (pemulihan setelah koneksi terputus / halaman dimuat ulang). */
export async function getTransferByRequestKey(actor: Actor, key: string): Promise<CashTransferDto | null> {
  assertCan(actor, "cash:transfer");
  const k = parseInput(z.object({ key: uuid }), { key }).key;
  const t = await prisma.cashTransfer.findFirst({ where: { requestKey: k, createdById: actor.userId }, include: transferInclude });
  return t ? toTransferDto(t) : null;
}

/**
 * Catat transfer. ANTI-GANDA (berlapis, di server, di dalam transaksi yang diserialkan dengan kunci penasihat):
 *  1. ID permintaan (`requestKey`): ID sama + isi sama → mengembalikan transfer yang SUDAH tercatat (`replayed: true`) tanpa mengubah saldo.
 *     Diperiksa SEBELUM pengecekan "buku ditutup", agar pengiriman ulang tetap menemukan transfer aslinya. ID sama + isi berbeda → 409.
 *  2. Transfer serupa (ID berbeda — dua tab/perangkat/pengguna): 409 DUPLICATE_SUSPECTED beserta ringkasan transfer sebelumnya;
 *     dapat dilanjutkan dengan `confirmDuplicate` + alasan (tercatat di baris transfer dan audit log).
 *  `requireKey`: jalur UI/API mewajibkan ID; pemanggil internal/tes boleh tanpa ID.
 */
export async function createTransfer(actor: Actor, raw: unknown, opts: { requireKey?: boolean } = {}): Promise<CashTransferDto & { replayed?: boolean }> {
  assertCan(actor, "cash:transfer");
  const input = parseInput(transferInputSchema, raw);
  if (opts.requireKey && !input.requestKey) throw Errors.validation("ID permintaan wajib disertakan.", { requestKey: "Muat ulang halaman lalu coba lagi" });
  const today = todayIso(env().APP_TIMEZONE);
  if (input.transferDate > today) throw Errors.validation("Tanggal tidak boleh di masa depan.", { transferDate: "Tidak boleh di masa depan" });
  if (input.fromAccountId === input.toAccountId) throw Errors.validation("Akun asal dan tujuan harus berbeda.", { toAccountId: "Harus berbeda dari akun asal" });
  const hash = transferHash(input);
  const res = await transaction(async (tx): Promise<{ id: string; replayed: boolean }> => {
    if (input.requestKey) {
      await keyLock(tx, "transfer-key", input.requestKey); // dua pengiriman dengan ID sama diserialkan: yang kedua melihat yang pertama
      const prev = await tx.cashTransfer.findUnique({ where: { requestKey: input.requestKey } });
      if (prev) {
        if (prev.createdById !== actor.userId || prev.requestHash !== hash) {
          throw Errors.conflict("ID permintaan ini sudah dipakai untuk transfer lain (nominal, akun, atau isi berbeda). Periksa daftar transfer sebelum mengirim ulang.", { reason: "REQUEST_KEY_MISMATCH" });
        }
        return { id: prev.id, replayed: true }; // sudah tercatat: tanpa efek baru
      }
    }
    await keyLock(tx, "transfer-dup", `${input.fromAccountId}:${input.toAccountId}:${input.amount}`); // penyisipan serupa dari ID berbeda diserialkan
    await assertBooksOpen(tx, input.transferDate, "transfer", "transferDate");
    for (const aid of [input.fromAccountId, input.toAccountId].sort()) await shareLockCashAccount(tx, aid);
    const [from, to] = await Promise.all([
      tx.cashAccount.findUniqueOrThrow({ where: { id: input.fromAccountId } }), tx.cashAccount.findUniqueOrThrow({ where: { id: input.toAccountId } }),
    ]);
    if (!from.isActive || !to.isActive) throw Errors.validation("Akun kas/bank tidak aktif.", { fromAccountId: "Pilih akun aktif" });
    const floor = [dateToIso(from.openingDate), dateToIso(to.openingDate)].sort().at(-1)!;
    if (input.transferDate < floor) throw Errors.validation(`Tanggal mendahului saldo awal salah satu akun (${floor}).`, { transferDate: `Minimal ${floor}` });
    const similar = await findSimilarTransfer(tx, input);
    if (similar && !input.confirmDuplicate) {
      throw new AppError("DUPLICATE_SUSPECTED", `Transfer serupa sudah tercatat (${rp(similar.amount)} dari ${similar.fromName} ke ${similar.toName} pada ${similar.transferDate}, oleh ${similar.createdByName}). Periksa apakah ini transfer yang sama.`, undefined, { similar });
    }
    if (similar && (input.duplicateReason ?? "").trim().length < 5) {
      throw Errors.validation("Alasan transfer terpisah wajib diisi (minimal 5 karakter).", { duplicateReason: "Wajib diisi, minimal 5 karakter" });
    }
    const overrideReason = similar ? input.duplicateReason!.trim() : null;
    const t = await tx.cashTransfer.create({
      data: {
        transferDate: isoToDate(input.transferDate), fromAccountId: from.id, toAccountId: to.id, amount: BigInt(input.amount),
        description: input.description, reference: input.reference, createdById: actor.userId,
        requestKey: input.requestKey ?? null, requestHash: input.requestKey ? hash : null, duplicateOverrideReason: overrideReason,
      },
    });
    await writeAudit(tx, actor, {
      action: "cash.transfer", entityType: "CashTransfer", entityId: t.id, summary: `Transfer ${rp(input.amount)} dari ${from.name} ke ${to.name}`,
      after: { date: input.transferDate, from: from.name, to: to.name, amount: input.amount, requestKey: input.requestKey ?? null, ...(similar ? { duplicateOverride: { ofTransferId: similar.id, reason: overrideReason } } : {}) },
    });
    return { id: t.id, replayed: false };
  });
  return { ...(await loadTransferDto(res.id)), ...(res.replayed ? { replayed: true } : {}) };
}

export async function reverseTransfer(actor: Actor, id: string, raw: unknown): Promise<CashTransferDto> {
  assertCan(actor, "expense:void");
  uuid.parse(id);
  const { reason } = parseInput(decisionSchema, raw);
  const today = todayIso(env().APP_TIMEZONE);
  const newId = await transaction(async (tx) => {
    const lock = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cash_transfers WHERE id = ${id}::uuid FOR UPDATE`;
    if (lock.length === 0) throw Errors.notFound("Transfer");
    const o = await tx.cashTransfer.findUniqueOrThrow({ where: { id }, include: { fromAccount: true, toAccount: true } });
    if (o.entryType !== "ENTRY") throw Errors.conflict("Hanya transfer asli yang dapat dibalikkan.");
    if (await tx.cashTransfer.findUnique({ where: { reversesTransferId: id }, select: { id: true } })) throw Errors.conflict("Transfer ini sudah pernah dibalikkan.");
    await assertNotMatchedToBank(tx, { type: "TRANSFER", id });
    for (const aid of [o.fromAccountId, o.toAccountId].sort()) await shareLockCashAccount(tx, aid);
    const r = await tx.cashTransfer.create({
      data: {
        entryType: "REVERSAL", reversesTransferId: o.id, transferDate: isoToDate(today), fromAccountId: o.toAccountId, toAccountId: o.fromAccountId,
        amount: o.amount, description: `Pembalikan transfer`, reference: o.reference, reason, createdById: actor.userId,
      },
    });
    await writeAudit(tx, actor, {
      action: "cash.transfer_reverse", entityType: "CashTransfer", entityId: o.id, summary: `Transfer ${rp(Number(o.amount))} ${o.fromAccount.name} → ${o.toAccount.name} dibalikkan`,
      before: { date: dateToIso(o.transferDate), amount: Number(o.amount) }, after: { reversalId: r.id, date: today }, reason,
    });
    return r.id;
  });
  return toTransferDto(await prisma.cashTransfer.findUniqueOrThrow({ where: { id: newId }, include: transferInclude }));
}

export async function listTransfers(actor: Actor, query: { from?: string; to?: string; page?: number; pageSize?: number } = {}): Promise<Paged<CashTransferDto>> {
  assertCan(actor, "finance:view");
  const where: Prisma.CashTransferWhereInput = query.from || query.to
    ? { transferDate: { ...(query.from ? { gte: isoToDate(query.from) } : {}), ...(query.to ? { lte: isoToDate(query.to) } : {}) } } : {};
  const pageSize = Math.min(Math.max(query.pageSize ?? 25, 1), 100);
  const page = Math.max(query.page ?? 1, 1);
  const [total, rows] = await Promise.all([
    prisma.cashTransfer.count({ where }),
    prisma.cashTransfer.findMany({ where, include: transferInclude, orderBy: [{ transferDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  return { items: rows.map(toTransferDto), total, page, pageSize, pageCount: Math.max(Math.ceil(total / pageSize), 1) };
}
