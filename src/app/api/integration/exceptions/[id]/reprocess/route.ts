import { z } from "zod";
import { readJson, route } from "@/server/http";
import { reprocessIntegrationException } from "@/server/services/integration-exceptions";

export const POST = route<{ id: string }>(async ({ req, actor, params }) => reprocessIntegrationException(actor, params.id, await readJson(req, z.unknown())));
