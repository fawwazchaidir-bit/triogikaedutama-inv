import { z } from "zod";
import { readJson, route } from "@/server/http";
import { previewOpeningImport } from "@/server/services/accrual-opening";

/** Pratinjau impor CSV G0-1/G0-3/G0-4/G0-5 — tidak menulis apa pun. */
export const POST = route(async ({ req, actor }) => previewOpeningImport(actor, await readJson(req, z.unknown(), 2_500_000)));
