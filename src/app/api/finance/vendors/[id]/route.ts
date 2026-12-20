import { z } from "zod";
import { readJson, route } from "@/server/http";
import { getVendor, setVendorActive, updateVendor } from "@/server/services/vendor-bills";

type P = { id: string };
export const GET = route<P>(({ actor, params }) => getVendor(actor, params.id));
export const PUT = route<P>(async ({ req, actor, params }) => updateVendor(actor, params.id, await readJson(req, z.unknown())));
/** Arsipkan / aktifkan kembali (`bill:approve`). */
export const PATCH = route<P>(async ({ req, actor, params }) => {
  const { isActive } = await readJson(req, z.object({ isActive: z.boolean() }));
  return setVendorActive(actor, params.id, isActive);
});
