import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { refundPayment } from "@/server/services/payments";
import { uuid } from "@/lib/validation/common";

/**
 * Refund = uang dikembalikan kepada pelanggan atas SATU pembayaran (penuh atau sebagian). Refund baru → 201; pengiriman ulang dengan ID permintaan
 * yang sama → 200 + refund yang sudah tercatat. ID permintaan WAJIB. Pemulihan: GET /api/payments/request/:key.
 */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => {
  const r = await refundPayment(actor, uuid.parse(params.id), await readJson(req, z.unknown()), { requireKey: true });
  return new ApiResult(r, (r as { replayed?: boolean }).replayed ? 200 : 201);
});
