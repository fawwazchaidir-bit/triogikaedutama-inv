import { Errors } from "@/server/errors";
import { route } from "@/server/http";
import { issueCreditNote } from "@/server/services/credit-notes";
import { uuid } from "@/lib/validation/common";

/** POST /api/credit-notes/:id/issue — body opsional { expectedVersion } (UI selalu mengirim versi yang dilihat penyetuju). Tanpa body = tanpa pemeriksaan versi. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => {
  const text = (await req.text()).trim();
  if (text.length > 4096) throw Errors.badRequest("Isi permintaan terlalu besar.");
  let body: unknown = {};
  if (text) {
    if (!(req.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) throw Errors.badRequest("Content-Type harus application/json.");
    try { body = JSON.parse(text); } catch { throw Errors.badRequest("JSON tidak valid."); }
  }
  return issueCreditNote(actor, uuid.parse(params.id), body);
});
