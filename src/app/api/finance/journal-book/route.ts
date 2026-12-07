import { route } from "@/server/http";
import { parseQuery } from "@/server/query";
import { getJournalBook, journalBookQueryFor } from "@/server/services/finance-ledger";

/** Buku Jurnal: seluruh jurnal (otomatis dari kas + manual). `basis=accrual` → jurnal buku akrual (WP-04). */
export const GET = route(({ req, actor }) => getJournalBook(actor, parseQuery(req, journalBookQueryFor(new URL(req.url).searchParams.get("basis")))));
