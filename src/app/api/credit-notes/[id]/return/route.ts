import { z } from "zod";
import { readJson, route } from "@/server/http";
import { returnCreditNote } from "@/server/services/credit-notes";
import { uuid } from "@/lib/validation/common";

export const POST = route<{ id: string }>(async ({ req, actor, params }) => returnCreditNote(actor, uuid.parse(params.id), await readJson(req, z.unknown())));
