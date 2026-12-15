import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { parseQuery } from "@/server/query";
import { listEntries } from "@/server/services/cash-entries";
import { createEntryWithPrepaid } from "@/server/services/prepaid";
import { isoDate } from "@/lib/validation/common";

const query = z.object({
  status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional(), accountId: z.string().uuid().optional(), counterId: z.string().uuid().optional(),
  from: isoDate.optional(), to: isoDate.optional(), q: z.string().max(100).optional(), kind: z.enum(["EXPENSE", "OTHER"]).optional(),
  page: z.coerce.number().int().min(1).optional(), pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
export const GET = route(({ req, actor }) => listEntries(actor, parseQuery(req, query)));
/**
 * Entri baru → 201; pengiriman ulang dengan ID permintaan yang sama → 200 + entri yang sudah tercatat. ID permintaan WAJIB.
 * Kunci opsional `prepaid: { coverageStart, coverageEnd, amount? }` = jadwal beban dibayar di muka dibuat bersama entri (WP-08).
 */
export const POST = route(async ({ req, actor }) => {
  const e = await createEntryWithPrepaid(actor, await readJson(req, z.unknown()));
  return new ApiResult(e, e.replayed ? 200 : 201);
});
