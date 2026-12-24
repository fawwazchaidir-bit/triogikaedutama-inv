import { route } from "@/server/http";
import { listIntegrationExceptions } from "@/server/services/integration-exceptions";

export const GET = route(({ req, actor }) => listIntegrationExceptions(actor, Object.fromEntries(new URL(req.url).searchParams)));
