import { route } from "@/server/http";
import { listSettlementMatches } from "@/server/services/integration-settlement";

/** Pembayaran web beserta status pencocokan settlement (BELUM_DICOCOKKAN / COCOK / SELISIH) + ringkasan. Filter: status, staleOnly (belum dicocokkan > 2 hari), q, page. Izin `integration:settlement`. */
export const GET = route(({ req, actor }) => listSettlementMatches(actor, Object.fromEntries(new URL(req.url).searchParams)));
