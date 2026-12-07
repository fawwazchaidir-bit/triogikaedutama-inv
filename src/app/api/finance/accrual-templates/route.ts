import { z } from "zod";
import { ApiResult, readJson, route } from "@/server/http";
import { createAccrualTemplate, listAccrualTemplates } from "@/server/services/accrual-journals";

export const GET = route(({ actor }) => listAccrualTemplates(actor));
export const POST = route(async ({ req, actor }) => new ApiResult(await createAccrualTemplate(actor, await readJson(req, z.unknown())), 201));
