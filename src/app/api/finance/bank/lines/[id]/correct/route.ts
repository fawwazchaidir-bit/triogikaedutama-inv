import { z } from "zod";
import { readJson, route } from "@/server/http";
import { correctEntryForLine } from "@/server/services/bank-reconciliation";
import { uuid } from "@/lib/validation/common";

/** Koreksi atomik entri dari mutasi (balik + pengganti + cocokkan ulang dalam satu transaksi) — Finance Manager, rekening koran DRAFT. */
export const POST = route<{ id: string }>(async ({ req, actor, params }) => correctEntryForLine(actor, uuid.parse(params.id), await readJson(req, z.unknown())));
