import { route } from "@/server/http";
import { getInvoiceCreditSummary } from "@/server/services/credit-notes";
import { uuid } from "@/lib/validation/common";

/** GET /api/invoices/:id/credit-notes — ringkasan nota kredit invoice (nilai, sisa setelah nota kredit, batas nota kredit baru, daftar). */
export const GET = route<{ id: string }>(({ actor, params }) => getInvoiceCreditSummary(actor, uuid.parse(params.id)));
