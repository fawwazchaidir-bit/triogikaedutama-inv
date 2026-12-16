import { z } from "zod";
import { readOptionalJson, route } from "@/server/http";
import { issueCreditNote } from "@/server/services/credit-notes";
import { uuid } from "@/lib/validation/common";

/** POST /api/credit-notes/:id/issue — body opsional { expectedVersion } (UI selalu mengirim versi yang dilihat penyetuju). Tanpa body = tanpa pemeriksaan versi. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => issueCreditNote(actor, uuid.parse(params.id), await readOptionalJson(req, z.unknown(), 4096)));
