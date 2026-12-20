import { route } from "@/server/http";
import { approveVendorBill } from "@/server/services/vendor-bills";

export const POST = route<{ id: string }>(({ actor, params }) => approveVendorBill(actor, params.id));
