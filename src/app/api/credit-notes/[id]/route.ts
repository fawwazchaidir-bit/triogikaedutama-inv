import { z } from "zod";
import { readJson, route } from "@/server/http";
import { deleteCreditNote, getCreditNote, updateCreditNote } from "@/server/services/credit-notes";
import { uuid } from "@/lib/validation/common";

type P = { id: string };
export const GET = route<P>(({ actor, params }) => getCreditNote(actor, uuid.parse(params.id)));
export const PUT = route<P>(async ({ req, actor, params }) => updateCreditNote(actor, uuid.parse(params.id), await readJson(req, z.unknown())));
export const DELETE = route<P>(async ({ actor, params }) => {
  await deleteCreditNote(actor, uuid.parse(params.id));
  return { ok: true };
});
