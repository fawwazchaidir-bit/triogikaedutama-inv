import "server-only";
import { prisma, type Tx } from "../db";
import { isoToDate } from "../json";
import { getAccrualStartDate } from "./accrual-settings";
import { getAccrualLockedThrough, nextDay } from "./accrual-period-lock";
import { dppPerLine } from "@/lib/accounting/accrual/allocation";
import { ACCRUAL_MATERIALITY } from "@/lib/accounting/limits";

/**
 * Keputusan #95 (WP-11) — lonceng "program berakhir": pengingat tutup buku buku akrual.
 *  • Bulan = bulan TERLAMA yang belum ditutup buku akrualnya (bulan setelah `accrualLockedThrough`, atau bulan tanggal mulai buku akrual);
 *    tidak ada butir bila bulan itu belum dimulai (sesudah hari ini) atau buku akrual belum diaktifkan.
 *  • Baris invoice TERBIT (batal tidak dihitung) yang rencana pengakuan TERKINI-nya PROGRAM dengan tanggal selesai di bulan itu, nilai sebelum
 *    pajak (DPP baris, `dppPerLine` — sama dengan butir daftar periksa tutup buku) ≥ batas materialitas K-7. Termasuk invoice 2026 berjadwal.
 * Hitungan murah (beberapa query kecil; tidak memuat buku akrual) — lonceng dimuat di setiap halaman.
 */
type Db = typeof prisma | Tx;
const monthEnd = (iso: string) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).toISOString().slice(0, 10);

export interface ProgramBellMonth { from: string; to: string }

/** Bulan terlama yang belum ditutup buku akrualnya, atau `null` (buku akrual belum aktif / bulan itu belum dimulai). */
export async function programBellMonth(today: string, db: Db = prisma): Promise<ProgramBellMonth | null> {
  const S = await getAccrualStartDate(db);
  if (!S) return null;
  const locked = await getAccrualLockedThrough(db);
  const first = locked && nextDay(locked) > S ? nextDay(locked) : S;
  const from = `${first.slice(0, 7)}-01`;
  if (from > today) return null;
  return { from, to: monthEnd(from) };
}

export interface ProgramsEnding { count: number; dpp: number; invoiceIds: string[] }

/** Baris program (rencana terkini PROGRAM) yang berakhir di [from, to] pada invoice TERBIT, DPP ≥ batas materialitas. */
export async function programsEnding(from: string, to: string, db: Db = prisma): Promise<ProgramsEnding> {
  const cand = await db.revenueRecognitionPlan.findMany({
    where: { recognition: "PROGRAM", programEnd: { gte: isoToDate(from), lte: isoToDate(to) }, invoiceItem: { invoice: { status: "ISSUED" } } },
    select: { invoiceItemId: true, seq: true },
  });
  if (!cand.length) return { count: 0, dpp: 0, invoiceIds: [] };
  const latest = await db.revenueRecognitionPlan.groupBy({ by: ["invoiceItemId"], where: { invoiceItemId: { in: [...new Set(cand.map((c) => c.invoiceItemId))] } }, _max: { seq: true } });
  const maxSeq = new Map(latest.map((l) => [l.invoiceItemId, l._max.seq]));
  const itemIds = new Set(cand.filter((c) => maxSeq.get(c.invoiceItemId) === c.seq).map((c) => c.invoiceItemId));
  if (!itemIds.size) return { count: 0, dpp: 0, invoiceIds: [] };
  const invoices = await db.invoice.findMany({
    where: { items: { some: { id: { in: [...itemIds] } } } },
    select: { id: true, totalAmount: true, taxAmount: true, extraDiscountAmount: true, items: { orderBy: { lineNo: "asc" }, select: { id: true, netAmount: true } } },
  });
  let count = 0, dpp = 0;
  const ids: string[] = [];
  for (const inv of invoices) {
    let shares: number[];
    try {
      shares = dppPerLine({ total: Number(inv.totalAmount), tax: Number(inv.taxAmount), extraDiscount: Number(inv.extraDiscountAmount), items: inv.items.map((i) => ({ netAmount: Number(i.netAmount) })) });
    } catch { continue; } // invoice tidak sah (diagnostik mesin akrual) — bukan urusan lonceng
    let hit = false;
    inv.items.forEach((it, k) => {
      if (itemIds.has(it.id) && (shares[k] ?? 0) >= ACCRUAL_MATERIALITY) { count++; dpp += shares[k]!; hit = true; }
    });
    if (hit) ids.push(inv.id);
  }
  return { count, dpp, invoiceIds: ids.sort() };
}

export const monthLabel = (from: string) => new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${from}T00:00:00Z`));
