import { machineRoute } from "@/server/integration/machine-route";
import { ApiResult, created } from "@/server/http";
import { receiveLmsSale } from "@/server/services/lms-sales";
import { LMS_SCOPE, lmsSaleSchema } from "@/lib/integration/lms-sales";
import { HEADER } from "@/lib/integration/signing";

/** Penjualan checkout LMS yang sudah lunas → kwitansi seri `KW-LMS-`. Kontrak dan kode jawaban: docs/INTEGRATION.md bagian lms-sales. */
export const POST = machineRoute({ scope: LMS_SCOPE }, async ({ req, principal, rawBody, json }) => {
  const result = await receiveLmsSale(principal, { idempotencyKey: req.headers.get(HEADER.idempotency) ?? "", rawBody, parse: () => json(lmsSaleSchema) });
  return result.status === 201 ? created(result.data) : new ApiResult(result.data, 200);
});
