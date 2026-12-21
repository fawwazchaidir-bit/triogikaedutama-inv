import { z } from "zod";
import { readJson, route } from "@/server/http";
import { revokeClearingAccount } from "@/server/services/integration-clearing-accounts";

export const POST = route<{ cashAccountId: string }>(async ({ req, actor, params }) => {
  await revokeClearingAccount(actor, params.cashAccountId, await readJson(req, z.unknown()));
  return { ok: true };
});
