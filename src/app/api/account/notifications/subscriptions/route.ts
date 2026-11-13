import { created, readJson, route } from "@/server/http";
import { savePushSubscription, subscriptionSchema } from "@/server/services/push";

/** Daftarkan perangkat/peramban ini (idempoten menurut endpoint). Izin notifikasi dimintakan peramban di sisi klien; server hanya menerima langganan dari layanan push resmi. */
export const POST = route(async ({ req, actor }) => created(await savePushSubscription(actor, await readJson(req, subscriptionSchema), req.headers.get("user-agent"))));
