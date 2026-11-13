import { route } from "@/server/http";
import { getJournalByRequestKey } from "@/server/services/journals";

/** Pemulihan: jurnal milik pengguna yang login menurut ID permintaannya, atau `data: null` bila belum tersimpan. */
export const GET = route<{ key: string }>(async ({ actor, params }) => getJournalByRequestKey(actor, params.key));
