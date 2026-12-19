import { HEADER, signedHeaders } from "@/lib/integration/signing";

/**
 * Pembantu uji untuk route mesin-ke-mesin: membentuk `Request` bertanda tangan (HMAC) persis seperti klien sungguhan, lalu memanggil handler `machineRoute`.
 * Path = pathname URL persis (itulah yang ditandatangani); badan yang ditandatangani = string yang dikirim.
 */
export interface MachineCreds { keyId: string; secret: string }

export interface MachineReqOpts {
  method?: string;
  path: string;
  query?: string;
  json?: unknown;
  rawBody?: string;
  /** `null` = tanpa header Idempotency-Key; bawaan: kunci acak (hanya untuk metode selain GET). */
  idem?: string | null;
  now?: number;
  nonce?: string;
  extra?: Record<string, string>;
  /** Tanpa header Content-Type. */
  noContentType?: boolean;
}

const BASE = "http://app.test";

export function machineRequest(c: MachineCreds, o: MachineReqOpts): Request {
  const method = o.method ?? "POST";
  const body = method === "GET" ? "" : (o.rawBody ?? (o.json === undefined ? "" : JSON.stringify(o.json)));
  const headers: Record<string, string> = {
    ...signedHeaders({ keyId: c.keyId, secret: c.secret, method, path: o.path, query: o.query ?? "", body, now: o.now, nonce: o.nonce }),
    ...o.extra,
  };
  if (method !== "GET") {
    if (!o.noContentType) headers["content-type"] = "application/json";
    if (o.idem !== null) headers[HEADER.idempotency] = o.idem ?? `idem-${Math.random().toString(36).slice(2, 12)}-${Date.now()}`;
  }
  return new Request(`${BASE}${o.path}${o.query ? `?${o.query}` : ""}`, { method, headers, body: method === "GET" ? undefined : body });
}

export interface MachineBody {
  data?: unknown;
  error?: { code: string; message: string; reason?: string; fieldErrors?: Record<string, string>; [k: string]: unknown };
}

/** Panggil handler route mesin dengan permintaan bertanda tangan; `ctx` untuk route dinamis (`{ params: Promise.resolve({ orderId }) }`). */
export async function machineCall<P = Record<string, never>>(
  handler: (req: Request, ctx?: { params: Promise<P> }) => Promise<Response>,
  c: MachineCreds, o: MachineReqOpts, ctx?: { params: Promise<P> },
): Promise<{ res: Response; status: number; body: MachineBody }> {
  const res = await handler(machineRequest(c, o), ctx);
  return { res, status: res.status, body: (await res.json()) as MachineBody };
}
