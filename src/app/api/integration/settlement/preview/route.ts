import { z } from "zod";
import { readJson, route } from "@/server/http";
import { previewSettlementImport } from "@/server/services/integration-settlement";

/** Pratinjau impor laporan settlement Midtrans (CSV dikirim sebagai teks di badan JSON, seperti pratinjau rekening koran): tidak menyimpan apa pun. Izin `integration:settlement`. */
export const POST = route(async ({ req, actor }) => previewSettlementImport(actor, await readJson(req, z.unknown(), 2_000_000)));
