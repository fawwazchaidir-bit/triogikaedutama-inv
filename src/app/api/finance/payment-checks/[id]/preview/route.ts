import { z } from "zod";
import { readJson, route } from "@/server/http";
import { previewPaymentAllocation } from "@/server/services/payment-checks";

/** Pratinjau dampak + penahan/peringatan pengaitan ke akun tujuan `{ accountId }` (tidak mengubah data). */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => previewPaymentAllocation(actor, params.id, await readJson(req, z.unknown())));
