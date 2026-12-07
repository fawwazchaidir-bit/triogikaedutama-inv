import { z } from "zod";
import { readJson, route } from "@/server/http";
import { withdrawVendorBill } from "@/server/services/vendor-bills";

export const POST = route<{ id: string }>(async ({ req, actor, params }) => withdrawVendorBill(actor, params.id, await readJson(req, z.unknown())));
