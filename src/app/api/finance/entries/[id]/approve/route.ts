import { z } from "zod";
import { readOptionalJson, route } from "@/server/http";
import { approveEntry } from "@/server/services/cash-entries";

/** Badan opsional `{ prepaidSeq }`: urutan jadwal prabayar yang dilihat penyetuju (WP-08) — berubah sejak itu → 409. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => approveEntry(actor, params.id, await readOptionalJson(req, z.unknown())));
