import { route } from "@/server/http";
import { submitCreditNote } from "@/server/services/credit-notes";
import { uuid } from "@/lib/validation/common";

export const POST = route<{ id: string }>(async ({ actor, params }) => submitCreditNote(actor, uuid.parse(params.id)));
