import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { Errors } from "../errors";
import { dateToIso } from "../json";

type Client = PrismaClient | Prisma.TransactionClient;
export type MatchedSource = "CASH_ENTRY" | "PAYMENT" | "TRANSFER";

/**
 * ═══════════ ITEM YANG SUDAH TERCOCOK DENGAN BANK TIDAK DIBALIK LANGSUNG ═══════════
 * Entri kas / pembayaran / transfer yang sudah dicocokkan dengan sebuah baris rekening koran mewakili pergerakan uang yang NYATA di bank.
 * Membaliknya langsung membuat saldo buku menyimpang dari saldo bank tanpa ada yang menyadarinya (pembalik hanya tampil sebagai "transaksi beredar",
 * yang memang wajar dalam rekonsiliasi). Karena itu pembalikan langsung DITOLAK untuk rekening koran DRAFT maupun FINAL, dengan arahan sesuai tujuan:
 *  • salah kategori   → Koreksi (draft, periode mencakup hari ini); pada rekening koran final belum tersedia (catat sebagai temuan);
 *  • uang dikembalikan (refund) → catat sebagai transaksi BARU yang dicocokkan ke mutasi pengembalian; yang asli tetap menjadi riwayat;
 *  • salah cocok / salah catat → lepaskan pencocokan (draft) atau buka kembali rekonsiliasi terakhir (final), baru balikkan.
 * `allowInDraft` hanya dipakai aksi Koreksi (satu transaksi: balik + pengganti + cocok ulang pada rekening koran DRAFT).
 */
export async function assertNotMatchedToBank(db: Client, source: { type: MatchedSource; id: string }, opts: { allowInDraft?: boolean } = {}): Promise<void> {
  const m = await db.bankMatch.findFirst({
    where: { sourceType: source.type, sourceId: source.id, statement: { status: { in: ["DRAFT", "FINALIZED"] } } },
    include: { statement: { select: { status: true, periodStart: true, periodEnd: true, cashAccount: { select: { name: true } } } } },
  });
  if (!m) return;
  const draft = m.statement.status === "DRAFT";
  if (draft && opts.allowInDraft) return;
  const noun = source.type === "CASH_ENTRY" ? "Entri kas ini" : source.type === "PAYMENT" ? "Pembayaran ini" : "Transfer ini";
  const where = `rekening koran ${m.statement.cashAccount.name} ${dateToIso(m.statement.periodStart)} s.d. ${dateToIso(m.statement.periodEnd)} (${draft ? "DRAFT" : "FINAL"})`;
  const head = `${noun} sudah dicocokkan dengan mutasi bank pada ${where}. Membaliknya langsung membuat saldo buku menyimpang dari saldo bank, padahal uang di bank tidak berubah. `;
  const refund = "Uang benar-benar dikembalikan (refund) → jangan balikkan: catat pengembalian sebagai transaksi baru yang dicocokkan ke mutasi pengembalian; yang asli tetap menjadi riwayat. ";
  const unmatchHow = draft
    ? "Salah cocok atau salah catat → lepaskan pencocokannya di halaman Rekonsiliasi, lalu balikkan."
    : "Salah cocok atau salah catat → Finance Manager membuka kembali rekonsiliasi (hanya rekening koran terakhir pada akun; alasan wajib), lepaskan pencocokannya, lalu balikkan.";
  let body: string;
  if (source.type === "CASH_ENTRY") {
    const category = draft
      ? "Salah kategori → gunakan Koreksi pada baris mutasinya di halaman Rekonsiliasi (bila periodenya mencakup hari ini). "
      : "Salah kategori pada rekening koran final belum dapat dikoreksi di sistem (reklasifikasi menyusul): catat sebagai temuan, jangan dibalik. ";
    body = category + refund + unmatchHow;
  } else {
    body = refund + unmatchHow;
  }
  throw Errors.conflict(head + body, { reason: "ITEM_MATCHED_IN_STATEMENT", sourceType: source.type, statementStatus: m.statement.status });
}

/**
 * Dari sekumpulan item buku: id pembalik (entri kas / pembayaran / transfer) yang item ASLINYA sudah dicocokkan dengan mutasi bank.
 * Dipakai rekonsiliasi untuk memberi peringatan (jaring pengaman untuk data lama): pembalik yang tidak punya mutasi bank hanya boleh terjadi bila
 * uangnya memang tidak pernah bergerak.
 */
export async function reversalsOfMatched(db: Client, cashAccountId: string, items: { type: MatchedSource; id: string }[]): Promise<Set<string>> {
  const ids = (t: MatchedSource) => items.filter((i) => i.type === t).map((i) => i.id);
  const [e, p, t] = await Promise.all([
    ids("CASH_ENTRY").length ? db.cashEntry.findMany({ where: { id: { in: ids("CASH_ENTRY") }, entryType: "REVERSAL", reversesEntryId: { not: null } }, select: { id: true, reversesEntryId: true } }) : [],
    ids("PAYMENT").length ? db.payment.findMany({ where: { id: { in: ids("PAYMENT") }, entryType: "REVERSAL", reversesPaymentId: { not: null } }, select: { id: true, reversesPaymentId: true } }) : [],
    ids("TRANSFER").length ? db.cashTransfer.findMany({ where: { id: { in: ids("TRANSFER") }, entryType: "REVERSAL", reversesTransferId: { not: null } }, select: { id: true, reversesTransferId: true } }) : [],
  ]);
  const pairs: { type: MatchedSource; reversal: string; original: string }[] = [
    ...e.map((x) => ({ type: "CASH_ENTRY" as const, reversal: x.id, original: x.reversesEntryId! })),
    ...p.map((x) => ({ type: "PAYMENT" as const, reversal: x.id, original: x.reversesPaymentId! })),
    ...t.map((x) => ({ type: "TRANSFER" as const, reversal: x.id, original: x.reversesTransferId! })),
  ];
  if (pairs.length === 0) return new Set();
  const matched = await db.bankMatch.findMany({
    where: { cashAccountId, statement: { status: { in: ["DRAFT", "FINALIZED"] } }, OR: (["CASH_ENTRY", "PAYMENT", "TRANSFER"] as const).map((type) => ({ sourceType: type, sourceId: { in: pairs.filter((x) => x.type === type).map((x) => x.original) } })) },
    select: { sourceType: true, sourceId: true },
  });
  const key = new Set(matched.map((m) => `${m.sourceType}:${m.sourceId}`));
  return new Set(pairs.filter((x) => key.has(`${x.type}:${x.original}`)).map((x) => `${x.type}:${x.reversal}`));
}
