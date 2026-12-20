import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { payVendorBill } from "@/server/services/vendor-bills";

/** "Bayar tagihan": entri kas keluar + tautan dalam satu transaksi → 201; kirim ulang ID permintaan + isi sama → 200. ID permintaan WAJIB. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => {
  const r = await payVendorBill(actor, params.id, await readJson(req, z.unknown()), { requireKey: true });
  return new ApiResult(r, r.replayed ? 200 : 201);
});
