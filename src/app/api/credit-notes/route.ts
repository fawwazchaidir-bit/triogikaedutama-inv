import { z } from "zod";
import { created, readJson, route } from "@/server/http";
import { createCreditNote, listCreditNotes } from "@/server/services/credit-notes";

/** GET /api/credit-notes?status=&q=&from=&to=&page=&pageSize= — daftar nota kredit (WP-05). POST — buat draft nota kredit manual. */
export const GET = route(({ req, actor }) => {
  const sp = new URL(req.url).searchParams;
  const num = (k: string) => (sp.get(k) ? Number(sp.get(k)) : undefined);
  const date = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(sp.get(k) ?? "") ? sp.get(k)! : undefined);
  return listCreditNotes(actor, { status: sp.get("status") ?? undefined, q: sp.get("q") ?? undefined, from: date("from"), to: date("to"), page: num("page"), pageSize: num("pageSize") });
});
export const POST = route(async ({ req, actor }) => created(await createCreditNote(actor, await readJson(req, z.unknown()))));
