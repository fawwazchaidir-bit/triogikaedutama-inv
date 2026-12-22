import { z } from "zod";
import { readJson, route } from "@/server/http";
import { getPkpStatus, recordPkpStatusChange } from "@/server/services/pkp-status";

/** Saklar status PKP manual (#129(a)): GET riwayat & status hari ini (finance:view); POST catat perubahan dengan tanggal berlaku (Administrator). */
export const GET = route(({ actor }) => getPkpStatus(actor));
export const POST = route(async ({ req, actor }) => recordPkpStatusChange(actor, await readJson(req, z.unknown())));
