import { z } from "zod";
import { route } from "@/server/http";
import { parseQuery } from "@/server/query";
import { listPendingAccrualTemplates } from "@/server/services/accrual-journals";

const query = z.object({ month: z.string() });
/** Templat aktif yang belum dicatat pada bulan `month` (YYYY-MM). */
export const GET = route(({ req, actor }) => listPendingAccrualTemplates(actor, parseQuery(req, query).month));
