import { z } from "zod";
import { readJson, route } from "@/server/http";
import { archiveStatement } from "@/server/services/bank-reconciliation";
import { uuid } from "@/lib/validation/common";

/** Arsipkan draft rekening koran (pengganti hapus bila ada entri kas terikat): pencocokan dilepas, entri dipertahankan, periode dapat diimpor ulang. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => archiveStatement(actor, uuid.parse(params.id), await readJson(req, z.unknown())));
