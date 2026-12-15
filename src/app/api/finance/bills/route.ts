import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { parseQuery } from "@/server/query";
import { createVendorBill, listVendorBills } from "@/server/services/vendor-bills";

const query = z.object({
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED"]).optional(), view: z.enum(["OPEN", "OVERDUE", "ALL"]).optional(),
  vendorId: z.string().uuid().optional(), q: z.string().max(120).optional(), mine: z.enum(["1", "true"]).transform(() => true).optional(),
  page: z.coerce.number().int().min(1).optional(), pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
/** Daftar tagihan pemasok (`finance:view`). */
export const GET = route(({ req, actor }) => listVendorBills(actor, parseQuery(req, query)));
/** Tagihan pemasok baru → 201; kirim ulang dengan ID permintaan + isi sama → 200. ID permintaan WAJIB. Tagihan serupa → 409 DUPLICATE_SUSPECTED. */
export const POST = route(async ({ req, actor }) => {
  const b = await createVendorBill(actor, await readJson(req, z.unknown()), { requireKey: true });
  return new ApiResult(b, b.replayed ? 200 : 201);
});
