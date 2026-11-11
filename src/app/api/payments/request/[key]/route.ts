import { route } from "@/server/http";
import { getPaymentByRequestKey } from "@/server/services/payments";

/** Pemulihan: apakah pembayaran dengan ID permintaan ini (milik pengguna yang login) sudah tersimpan? `data: null` bila belum. */
export const GET = route<{ key: string }>(async ({ actor, params }) => getPaymentByRequestKey(actor, params.key));
