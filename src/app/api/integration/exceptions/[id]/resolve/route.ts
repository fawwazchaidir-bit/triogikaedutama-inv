import { z } from "zod";
import { readJson, route } from "@/server/http";
import { resolveIntegrationException } from "@/server/services/integration-exceptions";

export const POST = route<{ id: string }>(async ({ req, actor, params }) => resolveIntegrationException(actor, params.id, await readJson(req, z.unknown())));
