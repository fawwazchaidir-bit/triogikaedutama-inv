import { z } from "zod";
import { readJson, route } from "@/server/http";
import { setNotificationPreference } from "@/server/services/push";

/** Aktif/matikan satu kategori (hanya kategori yang sesuai izin peran Anda). */
export const PATCH = route(async ({ req, actor }) => { await setNotificationPreference(actor, await readJson(req, z.unknown())); return { ok: true }; });
