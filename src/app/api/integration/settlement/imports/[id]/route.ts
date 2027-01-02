import { route } from "@/server/http";
import { getSettlementBatch } from "@/server/services/integration-settlement";

/** Rincian satu impor settlement: ringkasan + baris laporan beserta hasilnya (filter `outcome`, halaman). Izin `integration:settlement`. */
export const GET = route<{ id: string }>(({ req, actor, params }) => getSettlementBatch(actor, params.id, Object.fromEntries(new URL(req.url).searchParams)));
