import { z } from "zod";
import { readJson, route } from "@/server/http";
import { getPrepaidSchedule, setPrepaidSchedule } from "@/server/services/prepaid";

/** Jadwal prabayar satu entri kas (WP-08): versi, rencana amortisasi, dan hak ubah. */
export const GET = route<{ id: string }>(({ actor, params }) => getPrepaidSchedule(actor, params.id));
/** Isi (urutan 1) atau ubah (urutan berikutnya, alasan wajib) jadwal; `expectedSeq` = urutan yang dilihat pengguna. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => setPrepaidSchedule(actor, params.id, await readJson(req, z.unknown())));
