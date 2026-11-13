import { route } from "@/server/http";
import { listPaymentChecks } from "@/server/services/payment-checks";

/** Daftar pemeriksaan pembayaran lama (5 kelompok) beserta ringkasan. Filter: `category`, `open`, `invoice` (nomor/id), `accountId`, `q`, `proof=NONE`, `page`, `pageSize`. */
export const GET = route(({ req, actor }) => listPaymentChecks(actor, Object.fromEntries(new URL(req.url).searchParams)));
