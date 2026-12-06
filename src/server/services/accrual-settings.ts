import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db";
import { dateToIso } from "../json";

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * Tanggal mulai buku akrual (`company_settings.accrualStartDate`, keputusan #68), atau `null` bila buku akrual belum diaktifkan.
 * Dipakai pagar buku kas (jurnal manual ke 1-1300/2-1100 bertanggal ≥ tanggal ini ditolak); pagar akhirnya tetap trigger database.
 */
export async function getAccrualStartDate(db: Client = prisma): Promise<string | null> {
  const s = await db.companySettings.findUnique({ where: { id: 1 }, select: { accrualStartDate: true } });
  return s?.accrualStartDate ? dateToIso(s.accrualStartDate) : null;
}
