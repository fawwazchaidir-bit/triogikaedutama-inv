import { z } from "zod";
import { readJson, route } from "@/server/http";
import { rejectVendorBill } from "@/server/services/vendor-bills";

export const POST = route<{ id: string }>(async ({ req, actor, params }) => rejectVendorBill(actor, params.id, await readJson(req, z.unknown())));
