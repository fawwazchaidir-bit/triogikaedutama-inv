import { z } from "zod";
import { readJson, route } from "@/server/http";
import { confirmPaymentCheck } from "@/server/services/payment-checks";

/** Konfirmasi butir pemeriksaan `{ kind: CONFIRM_ACCOUNT | CONFIRM_IN_OPENING | CONFIRM_OPENING_EXCLUDES | CONFIRM_NOT_DUPLICATE, reason }` (tidak mengubah angka). */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => confirmPaymentCheck(actor, params.id, await readJson(req, z.unknown())));
