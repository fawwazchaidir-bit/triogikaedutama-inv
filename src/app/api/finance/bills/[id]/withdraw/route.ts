import { z } from "zod";
import { readOptionalJson, route } from "@/server/http";
import { withdrawVendorBill } from "@/server/services/vendor-bills";

/** Badan opsional `{ reason }` (P2 C-05: selaras dengan service — tanpa badan = alasan bawaan). */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => withdrawVendorBill(actor, params.id, await readOptionalJson(req, z.unknown())));
