import { z } from "zod";
import { created, readJson, route } from "@/server/http";
import { Errors } from "@/server/errors";
import { parseQuery } from "@/server/query";
import { createCreditNote, listCreditNotes } from "@/server/services/credit-notes";
import { isValidIsoDate } from "@/lib/finance/due-date";

const date = z.string().refine(isValidIsoDate, "Tanggal tidak valid (YYYY-MM-DD)");
const listQuery = z.object({
  status: z.enum(["DRAFT", "SUBMITTED", "ISSUED", "CANCELLED"]).optional(),
  q: z.string().trim().max(100).optional(),
  from: date.optional(),
  to: date.optional(),
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

/** GET /api/credit-notes?status=&q=&from=&to=&page=&pageSize= — daftar nota kredit (WP-05). POST — buat draft nota kredit manual. */
export const GET = route(({ req, actor }) => listCreditNotes(actor, parseQuery(req, listQuery)));
/** P2 C-03 (keputusan #93): `requestKey` (UUID) WAJIB lewat API — klik ganda / kirim ulang aman; layar selalu mengirimnya. */
export const POST = route(async ({ req, actor }) => {
  const body = await readJson(req, z.unknown());
  const key = body && typeof body === "object" ? (body as { requestKey?: unknown }).requestKey : undefined;
  if (typeof key !== "string" || key.trim() === "") throw Errors.validation("ID permintaan wajib dikirim (requestKey) agar pengiriman ulang tidak membuat nota kredit ganda.", { requestKey: "Wajib" });
  return created(await createCreditNote(actor, body));
});
