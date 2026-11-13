import { route } from "@/server/http";
import { getTransferByRequestKey } from "@/server/services/cash-entries";

/** Pemulihan: apakah transfer dengan ID permintaan ini (milik pengguna yang login) sudah tersimpan? `data: null` bila belum. */
export const GET = route<{ key: string }>(async ({ actor, params }) => getTransferByRequestKey(actor, params.key));
