import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { listTaxPayments, recordTaxPayment } from "@/server/services/finance-tax";

export const GET = route(({ actor }) => listTaxPayments(actor));
/** Setoran baru → 201; pengiriman ulang dengan ID permintaan yang sama → 200 + setoran yang sudah tercatat. ID permintaan WAJIB. */
export const POST = route(async ({ req, actor }) => {
  const e = await recordTaxPayment(actor, await readJson(req, z.unknown()), { requireKey: true });
  return new ApiResult(e, e.replayed ? 200 : 201);
});
