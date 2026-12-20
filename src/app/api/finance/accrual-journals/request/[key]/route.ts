import { route } from "@/server/http";
import { getAccrualJournalByRequestKey } from "@/server/services/accrual-journals";

/** Pemulihan: jurnal akrual milik pengguna yang login menurut ID permintaannya, atau `data: null` bila belum tersimpan. */
export const GET = route<{ key: string }>(async ({ actor, params }) => getAccrualJournalByRequestKey(actor, params.key));
