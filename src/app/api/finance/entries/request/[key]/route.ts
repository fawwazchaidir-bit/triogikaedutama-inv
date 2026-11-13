import { route } from "@/server/http";
import { getEntryByRequestKey } from "@/server/services/cash-entries";

/**
 * Pemulihan: status ID permintaan milik pengguna yang login — `{ state: "SAVED", entry }`, `{ state: "CANCELLED", cancelledAt, summary }`
 * (pengajuan sudah dibatalkan pencatat), atau `data: null` bila belum ada.
 */
export const GET = route<{ key: string }>(async ({ actor, params }) => getEntryByRequestKey(actor, params.key));
