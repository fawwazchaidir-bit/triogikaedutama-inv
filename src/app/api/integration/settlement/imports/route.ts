import { created, readJson, route } from "@/server/http";
import { importSettlementCsv, listSettlementBatches } from "@/server/services/integration-settlement";
import { z } from "zod";

/** Riwayat impor laporan settlement Midtrans (GET) dan impor berkas baru (POST; 201). Berkas dengan isi sama ditolak 409 FILE_ALREADY_IMPORTED. Izin `integration:settlement`. */
export const GET = route(({ req, actor }) => listSettlementBatches(actor, Object.fromEntries(new URL(req.url).searchParams)));
export const POST = route(async ({ req, actor }) => created(await importSettlementCsv(actor, await readJson(req, z.unknown(), 2_000_000))));
