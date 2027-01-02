import { z } from "zod";
import { created, readJson, route } from "@/server/http";
import { designateClearingAccount, listClearingAccounts } from "@/server/services/integration-clearing-accounts";

/** Akun penampung payment gateway (keputusan CEO #108): daftar dan penetapan — hanya Administrator (`integration:manage`). */
export const GET = route(async ({ actor }) => ({ clearingAccounts: await listClearingAccounts(actor) }));
export const POST = route(async ({ req, actor }) => created(await designateClearingAccount(actor, await readJson(req, z.unknown()))));
