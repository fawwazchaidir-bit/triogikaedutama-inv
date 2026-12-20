import { route } from "@/server/http";
import { getVendorBillByRequestKey } from "@/server/services/vendor-bills";

/** Pemulihan: tagihan milik pengguna yang login menurut ID permintaannya, atau `data: null` bila belum tersimpan. */
export const GET = route<{ key: string }>(async ({ actor, params }) => getVendorBillByRequestKey(actor, params.key));
