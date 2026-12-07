import { route } from "@/server/http";
import { issueCreditNote } from "@/server/services/credit-notes";
import { uuid } from "@/lib/validation/common";

export const POST = route<{ id: string }>(async ({ actor, params }) => issueCreditNote(actor, uuid.parse(params.id)));
