import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { parseQuery } from "@/server/query";
import { createJournal, listManualJournals } from "@/server/services/journals";
import { isoDate } from "@/lib/validation/common";

const query = z.object({ from: isoDate.optional(), to: isoDate.optional(), page: z.coerce.number().int().min(1).optional(), pageSize: z.coerce.number().int().min(1).max(100).optional() });
export const GET = route(({ req, actor }) => listManualJournals(actor, parseQuery(req, query)));
/** Jurnal baru → 201; pengiriman ulang dengan ID permintaan yang sama + isi sama → 200 + jurnal yang sudah tercatat. ID permintaan WAJIB. Jurnal serupa → 409 DUPLICATE_SUSPECTED. */
export const POST = route(async ({ req, actor }) => {
  const j = await createJournal(actor, await readJson(req, z.unknown()), { requireKey: true });
  return new ApiResult(j, j.replayed ? 200 : 201);
});
