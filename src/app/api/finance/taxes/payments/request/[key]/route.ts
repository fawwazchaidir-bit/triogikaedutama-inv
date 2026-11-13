import { route } from "@/server/http";
import { getTaxPaymentByRequestKey } from "@/server/services/finance-tax";

/** Pemulihan: apakah setoran pajak dengan ID permintaan ini (milik pengguna yang login) sudah tersimpan? `data: null` bila belum. */
export const GET = route<{ key: string }>(async ({ actor, params }) => getTaxPaymentByRequestKey(actor, params.key));
