import { route } from "@/server/http";
import { recallCreditNote } from "@/server/services/credit-notes";
import { uuid } from "@/lib/validation/common";

export const POST = route<{ id: string }>(async ({ actor, params }) => recallCreditNote(actor, uuid.parse(params.id)));
