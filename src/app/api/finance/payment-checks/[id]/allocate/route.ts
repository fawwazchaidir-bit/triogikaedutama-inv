import { z } from "zod";
import { readJson, route } from "@/server/http";
import { allocatePayment } from "@/server/services/payment-checks";

/** Pengaitan beraudit `{ accountId, reason, token, confirmOpeningDate?, notDuplicateReason? }`. Tidak ada parameter paksa/timpa: penahan keras selalu menolak (409). */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => allocatePayment(actor, params.id, await readJson(req, z.unknown())));
