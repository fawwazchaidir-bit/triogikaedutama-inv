import { route } from "@/server/http";
import { getVendorBill, listLinkableEntries } from "@/server/services/vendor-bills";

/** Detail tagihan; `?linkable=1` → entri kas yang dapat ditautkan ke tagihan ini. */
export const GET = route<{ id: string }>(async ({ req, actor, params }) =>
  new URL(req.url).searchParams.get("linkable") === "1" ? listLinkableEntries(actor, params.id) : getVendorBill(actor, params.id));
