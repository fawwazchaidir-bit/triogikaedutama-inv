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
 *  • uang dikembalikan (refund) → pembayaran invoice: gunakan REFUND pada pembayaran itu (satu baris ledger, terhubung ke pembayaran asal); entri kas/transfer:
 *    catat sebagai transaksi BARU yang dicocokkan ke mutasi pengembalian; yang asli tetap menjadi riwayat;
 *  • salah cocok / salah catat → lepaskan pencocokan (draft) atau buka kembali rekonsiliasi terakhir (final), baru balikkan.
 * `allowInDraft` hanya dipakai aksi Koreksi (satu transaksi: balik + pengganti + cocok ulang pada rekening koran DRAFT).
 */
export async function assertNotMatchedToBank(db: Client, source: { type: MatchedSource; id: string }, opts: { allowInDraft?: boolean; /** sumber adalah baris REFUND (pembayaran bernilai negatif) */ refund?: boolean } = {}): Promise<void> {
  await lockBankItems(db, [source]); // satu kunci per item dengan jalur pencocokan: pembalikan dan pencocokan yang serentak tidak dapat saling menyalip
  const m = await db.bankMatch.findFirst({
    where: { sourceType: source.type, sourceId: source.id, statement: { status: { in: ["DRAFT", "FINALIZED"] } } },
    include: { statement: { select: { status: true, periodStart: true, periodEnd: true, cashAccount: { select: { name: true } } } } },
  });
  if (!m) return;
  const draft = m.statement.status === "DRAFT";
  if (draft && opts.allowInDraft) return;
  const noun = source.type === "CASH_ENTRY" ? "Entri kas ini" : source.type === "PAYMENT" ? (opts.refund ? "Refund ini" : "Pembayaran ini") : "Transfer ini";
  const where = `rekening koran ${m.statement.cashAccount.name} ${dateToIso(m.statement.periodStart)} s.d. ${dateToIso(m.statement.periodEnd)} (${draft ? "DRAFT" : "FINAL"})`;
  const head = `${noun} sudah dicocokkan dengan mutasi bank pada ${where}. Membaliknya langsung membuat saldo buku menyimpang dari saldo bank, padahal uang di bank tidak berubah. `;
  const refund = source.type === "PAYMENT"
    ? "Uang benar-benar dikembalikan kepada pelanggan (refund) → jangan balikkan dan jangan catat sebagai pengeluaran biasa: gunakan tombol Refund pada pembayaran ini di halaman invoice. Pembayaran asal dan pencocokannya tetap menjadi riwayat; refund-nya yang dicocokkan ke mutasi pengembalian. "
    : "Uang benar-benar dikembalikan (refund) → jangan balikkan: catat pengembalian sebagai transaksi baru yang dicocokkan ke mutasi pengembalian; yang asli tetap menjadi riwayat. ";
  const unmatchHow = draft
    ? "Salah cocok atau salah catat → lepaskan pencocokannya di halaman Rekonsiliasi, lalu balikkan."
    : "Salah cocok atau salah catat → Finance Manager membuka kembali rekonsiliasi (hanya rekening koran terakhir pada akun; alasan wajib), lepaskan pencocokannya, lalu balikkan.";
  let body: string;
  if (opts.refund) {
    // Refund yang salah catat: uangnya memang bergerak di bank (mutasi pengembalian), jadi pembalikan hanya setelah pencocokannya dilepas.
    body = draft
      ? "Refund salah catat (nominal/akun/tanggal keliru) → lepaskan pencocokannya di halaman Rekonsiliasi, lalu batalkan refund dan catat ulang yang benar. Bila pengembalian itu memang terjadi di bank, jangan dibatalkan."
      : "Refund salah catat → Finance Manager membuka kembali rekonsiliasi terakhir (hanya rekening koran terakhir pada akun; alasan wajib), lepaskan pencocokannya, lalu batalkan refund dan catat ulang yang benar. Bila pengembalian itu memang terjadi di bank, jangan dibatalkan.";
  } else if (source.type === "CASH_ENTRY") {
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
    ids("PAYMENT").length ? db.payment.findMany({ where: { id: { in: ids("PAYMENT") }, entryType: { in: ["REVERSAL", "REFUND_REVERSAL"] }, reversesPaymentId: { not: null } }, select: { id: true, reversesPaymentId: true } }) : [],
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

const itemKeyOf = (i: { type: MatchedSource; id: string }) => `${i.type}:${i.id}`;

/**
 * Kunci penasihat per item buku (entri kas / pembayaran / transfer), dipakai BERSAMA oleh jalur pencocokan bank (manual, otomatis, Koreksi) dan semua jalur
 * pembalikan. Tanpa kunci bersama, "A mencocokkan transaksi" dan "B membalik transaksi yang sama" memakai kunci berbeda (kunci statement vs kunci entri/invoice)
 * dan dapat sama-sama lolos dalam urutan yang TIDAK sah: pembalikan terjadi SETELAH pencocokan (kas palsu — aturan di atas melarangnya). Dengan kunci ini yang
 * kedua menunggu yang pertama selesai lalu membaca keadaan TERBARU, sehingga hasilnya selalu sama dengan salah satu urutan berurutan yang sah:
 *   • pencocokan lebih dulu → pembalikan ditolak (ITEM_MATCHED_IN_STATEMENT);
 *   • pembalikan lebih dulu → pencocokan tetap sah (mutasi bank memang ada), pembaliknya ditandai peringatan "pembalik atas transaksi yang sudah cocok — periksa"
 *     bila belum ikut tercocok (jaring pengaman yang sama dengan data lama).
 * Diurutkan agar tidak saling mengunci (deadlock).
 */
export async function lockBankItems(db: Client, items: { type: MatchedSource; id: string }[]): Promise<void> {
  const keys = [...new Set(items.map(itemKeyOf))].sort();
  for (const k of keys) await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`bank-item:${k}`}, 0))`;
}

/** Kunci item (`TIPE:id`) yang SUDAH dibalik: entri/pembayaran/transfer asli yang punya baris pembalik. */
export async function reversedKeys(db: Client, items: { type: MatchedSource; id: string }[]): Promise<Map<string, string>> {
  const ids = (t: MatchedSource) => items.filter((i) => i.type === t).map((i) => i.id);
  const [e, p, t] = await Promise.all([
    ids("CASH_ENTRY").length ? db.cashEntry.findMany({ where: { reversesEntryId: { in: ids("CASH_ENTRY") } }, select: { id: true, reversesEntryId: true } }) : [],
    ids("PAYMENT").length ? db.payment.findMany({ where: { reversesPaymentId: { in: ids("PAYMENT") } }, select: { id: true, reversesPaymentId: true } }) : [],
    ids("TRANSFER").length ? db.cashTransfer.findMany({ where: { reversesTransferId: { in: ids("TRANSFER") } }, select: { id: true, reversesTransferId: true } }) : [],
  ]);
  const m = new Map<string, string>(); // kunci asli → kunci pembalik
  for (const x of e) m.set(`CASH_ENTRY:${x.reversesEntryId}`, `CASH_ENTRY:${x.id}`);
  for (const x of p) m.set(`PAYMENT:${x.reversesPaymentId}`, `PAYMENT:${x.id}`);
  for (const x of t) m.set(`TRANSFER:${x.reversesTransferId}`, `TRANSFER:${x.id}`);
  return m;
}
