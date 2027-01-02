import { machineRoute } from "@/server/integration/machine-route";
import { ApiResult, created } from "@/server/http";
import { receiveLmsSale, recordLmsRawRejection } from "@/server/services/lms-sales";
import { LMS_SALES_SCOPE, lmsSaleSchema } from "@/lib/integration/lms-sales";
import { HEADER } from "@/lib/integration/signing";

/**
 * POST /api/integration/v1/lms-sales — checkout LMS melaporkan SATU penjualan lunas (format kontrak final LMS, #133). Satu transaksi: pelanggan (pembeli per email)
 * + invoice terbit seri KW-LMS- (satu baris per item) + pembayaran penuh ke akun penampung Midtrans. 201 = dicatat; 200 = transaksi LMS yang sama sudah tercatat
 * dengan isi sama; 409 LMS_TRANSACTION_CONFLICT = sudah tercatat dengan isi berbeda; 422 + reason = penolakan bisnis (kotak Pengecualian). Wajib Idempotency-Key
 * `lms-tx:<lms_transaction_id>[:r<n>]`. Kontrak: docs/INTEGRASI-WEB-UTAMA.md §18 (v1.3).
 */
export const POST = machineRoute({
  scope: LMS_SALES_SCOPE,
  // [LMS-R2] Kunci dipakai ulang dengan isi beda (sesudah autentikasi lengkap) → kotak Pengecualian sumber LMS. [LMS-R8, T15-12] 413 tidak dicatat ke kotak.
  onRejected: ({ principal, code, message, rawBody, idempotencyKey }) => recordLmsRawRejection(principal, { reason: code, message, rawBody, idempotencyKey }),
}, async ({ req, principal, rawBody, json }) => {
  const result = await receiveLmsSale(principal, { idempotencyKey: req.headers.get(HEADER.idempotency) ?? "", rawBody, parse: () => json(lmsSaleSchema) });
  return result.status === 201 ? created(result.data) : new ApiResult(result.data, 200);
});
