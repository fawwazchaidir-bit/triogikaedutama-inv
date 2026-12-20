import { z } from "zod";
import { readJson, route } from "@/server/http";
import { reverseAccrualJournal } from "@/server/services/accrual-journals";

export const POST = route<{ id: string }>(async ({ req, actor, params }) => reverseAccrualJournal(actor, params.id, await readJson(req, z.unknown())));
