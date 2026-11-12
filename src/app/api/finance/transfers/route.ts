import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { parseQuery } from "@/server/query";
import { createTransfer, listTransfers } from "@/server/services/cash-entries";
import { isoDate } from "@/lib/validation/common";

const query = z.object({ from: isoDate.optional(), to: isoDate.optional(), page: z.coerce.number().int().min(1).optional(), pageSize: z.coerce.number().int().min(1).max(100).optional() });
export const GET = route(({ req, actor }) => listTransfers(actor, parseQuery(req, query)));
/** Transfer baru → 201; pengiriman ulang dengan ID permintaan yang sama → 200 + transfer yang sudah tercatat. ID permintaan WAJIB. */
export const POST = route(async ({ req, actor }) => {
  const t = await createTransfer(actor, await readJson(req, z.unknown()), { requireKey: true });
  return new ApiResult(t, t.replayed ? 200 : 201);
});
