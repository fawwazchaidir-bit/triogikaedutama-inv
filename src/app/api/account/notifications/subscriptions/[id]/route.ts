import { route } from "@/server/http";
import { removePushSubscription } from "@/server/services/push";

/** Hapus perangkat milik sendiri. */
export const DELETE = route<{ id: string }>(async ({ actor, params }) => { await removePushSubscription(actor, params.id); return { ok: true }; });
