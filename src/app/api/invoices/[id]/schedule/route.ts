import { z } from "zod";
import { readJson, route } from "@/server/http";
import { getRevenueSchedule, rescheduleInvoice } from "@/server/services/revenue-plans";
import { uuid } from "@/lib/validation/common";

/** Jadwal pengakuan pendapatan invoice terbit (buku akrual, WP-03). */
export const GET = route<{ id: string }>(async ({ actor, params }) => getRevenueSchedule(actor, uuid.parse(params.id)));

/** Ubah jadwal program (Administrator/Finance Manager, alasan wajib). */
export const POST = route<{ id: string }>(async ({ req, actor, params }) =>
  rescheduleInvoice(actor, uuid.parse(params.id), await readJson(req, z.unknown())));
