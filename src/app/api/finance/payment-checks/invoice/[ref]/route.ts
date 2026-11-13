import { route } from "@/server/http";
import { getInvoiceDpCheck } from "@/server/services/payment-checks";

/** Pemeriksaan DP sebuah invoice (nomor atau id): rekening yang benar-benar menerima DP dan apakah sudah termasuk saldo awal. */
export const GET = route<{ ref: string }>(({ actor, params }) => getInvoiceDpCheck(actor, decodeURIComponent(params.ref)));
