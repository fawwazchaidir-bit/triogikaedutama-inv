import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { parseQuery } from "@/server/query";
import { createAccrualJournal, listAccrualJournals } from "@/server/services/accrual-journals";
import { isoDate } from "@/lib/validation/common";

const query = z.object({
  from: isoDate.optional(), to: isoDate.optional(), kind: z.enum(["ACCRUED_EXPENSE", "ACCRUED_REVENUE", "OPENING", "OTHER"]).optional(),
  page: z.coerce.number().int().min(1).optional(), pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
/** Daftar jurnal penyesuaian akrual (Finance Manager/Administrator). */
export const GET = route(({ req, actor }) => listAccrualJournals(actor, parseQuery(req, query)));
/** Jurnal akrual baru → 201; kirim ulang dengan ID permintaan + isi sama → 200 (jurnal yang sudah tercatat). ID permintaan WAJIB. Jurnal serupa → 409 DUPLICATE_SUSPECTED. */
export const POST = route(async ({ req, actor }) => {
  const j = await createAccrualJournal(actor, await readJson(req, z.unknown()), { requireKey: true });
  return new ApiResult(j, j.replayed ? 200 : 201);
});
