import { z } from "zod";
import { readJson, route } from "@/server/http";
import { decideReversal } from "@/server/services/reversal-review";

/** Keputusan Finance atas SATU pembalikan: `{ kind: "RECORDING_ERROR" | "MONEY_MOVED", reason }`. Append-only; riwayat tidak dihapus. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => decideReversal(actor, params.id, await readJson(req, z.unknown())));
