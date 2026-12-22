import "server-only";
import { z } from "zod";
import { prisma } from "../db";
import { env } from "../env";
import { assertCan, type Actor } from "../actor";
import { parseInput } from "../validate";
import { dateToIso, isoToDate } from "../json";
import { todayIso } from "@/lib/format";
import { LMS_SOURCE, type LmsFlag } from "@/lib/integration/lms-sales";

/**
 * Daftar pengecualian harian penjualan LMS (F-5, INSTRUKSI-04 §4.6): kwitansi yang ditandai saat diterima (e-meterai, metode tidak dikenal, pelunasan manual),
 * per bulan pembayaran. HANYA MEMBACA. "Selisih vs Midtrans" ada di halaman Pencocokan settlement.
 */
const querySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  flag: z.enum(["EMETERAI", "METODE_TIDAK_DIKENAL", "PELUNASAN_MANUAL"]).optional(),
});

export interface LmsExceptionRow {
  invoiceId: string;
  receiptNumber: string;
  paymentDate: string;
  customerName: string;
  orderId: string;
  method: string;
  amount: number;
  flags: LmsFlag[];
  cancelled: boolean;
}

export async function listLmsExceptions(actor: Actor, raw: unknown = {}): Promise<{ month: string; items: LmsExceptionRow[]; total: number }> {
  assertCan(actor, "integration:exceptions");
  const q = parseInput(querySchema, raw);
  const month = q.month ?? todayIso(env().APP_TIMEZONE).slice(0, 7);
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  const rows = await prisma.payment.findMany({
    where: { externalSource: LMS_SOURCE, entryType: "PAYMENT", paymentDate: { gte: isoToDate(`${month}-01`), lt: isoToDate(`${next}-01`) } },
    include: { invoice: { select: { number: true, status: true, customerNameSnapshot: true } } },
    orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }],
  });
  const items = rows.flatMap((p): LmsExceptionRow[] => {
    const meta = (p.externalMeta ?? {}) as { flags?: LmsFlag[]; orderId?: string };
    const flags = meta.flags ?? [];
    if (flags.length === 0 || (q.flag && !flags.includes(q.flag))) return [];
    return [{
      invoiceId: p.invoiceId, receiptNumber: p.invoice.number ?? "—", paymentDate: dateToIso(p.paymentDate), customerName: p.invoice.customerNameSnapshot,
      orderId: meta.orderId ?? "—", method: p.method, amount: Number(p.amount), flags, cancelled: p.invoice.status === "CANCELLED",
    }];
  });
  return { month, items, total: rows.length };
}
