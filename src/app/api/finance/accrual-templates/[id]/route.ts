import { z } from "zod";
import { readJson, route } from "@/server/http";
import { updateAccrualTemplate } from "@/server/services/accrual-journals";

/** Ubah / nonaktifkan templat (wajib `expectedVersion`). Templat tidak dihapus. */
export const PATCH = route<{ id: string }>(async ({ req, actor, params }) => updateAccrualTemplate(actor, params.id, await readJson(req, z.unknown())));
