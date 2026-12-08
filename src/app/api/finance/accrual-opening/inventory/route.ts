import { z } from "zod";
import { readJson, route } from "@/server/http";
import { saveInventory } from "@/server/services/accrual-opening";

/** Inventarisasi periode program (`revenue:reschedule`): seq 1 untuk baris tanpa periode, koreksi mundur invoice < S sebelum kunci. */
export const POST = route(async ({ req, actor }) => saveInventory(actor, await readJson(req, z.unknown())));
