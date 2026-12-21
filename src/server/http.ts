import "server-only";
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { ZodError, type ZodType } from "zod";
import { AppError, Errors } from "./errors";
import { env } from "./env";
import { zodFieldErrors } from "./validate";
import { requestMeta, type RequestMeta } from "./request-context";
import { requireApiUser } from "./auth/current";
import type { SessionUser } from "./auth/session";

const MAX_BODY_BYTES = 1_000_000;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Respons sukses dengan status khusus (mis. 201). */
export class ApiResult {
  constructor(readonly data: unknown, readonly status = 200, readonly headers?: HeadersInit) {}
}
export const created = (data: unknown) => new ApiResult(data, 201);

/**
 * Perlindungan CSRF untuk request yang mengubah data. Cookie sesi sudah SameSite=Lax; ini lapis kedua:
 * header Origin harus sama dengan Host yang dituju (browser selalu mengirim Origin pada request lintas-situs
 * dan tidak bisa dipalsukan oleh halaman web lain).
 */
export function assertSameOrigin(req: Request): void {
  if (SAFE_METHODS.has(req.method)) return;
  // X-Forwarded-Host hanya dipercaya bila aplikasi memang berada di belakang proxy tepercaya.
  const host = (env().TRUST_PROXY ? req.headers.get("x-forwarded-host") : null) ?? req.headers.get("host");
  const origin = req.headers.get("origin");
  if (origin) {
    let originHost: string | null = null;
    try { originHost = new URL(origin).host; } catch { /* fallthrough */ }
    if (originHost && host && originHost === host) return;
    throw Errors.forbidden("Permintaan ditolak (asal tidak sesuai).");
  }
  const site = req.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return;
  throw Errors.forbidden("Permintaan ditolak (asal tidak diketahui).");
}

export async function readJson<T>(req: Request, schema: ZodType<T>, maxBytes = MAX_BODY_BYTES): Promise<T> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) throw Errors.badRequest("Content-Type harus application/json.");
  const text = await req.text();
  if (text.length > maxBytes) throw Errors.badRequest("Isi permintaan terlalu besar.");
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw Errors.badRequest("JSON tidak valid."); }
  return schema.parse(body);
}

/** Seperti `readJson`, tetapi badan kosong (klien lama tanpa isi) = `{}`. Batas ukuran & tipe tetap berlaku bila ada isi. */
export async function readOptionalJson<T>(req: Request, schema: ZodType<T>, maxBytes = MAX_BODY_BYTES): Promise<T> {
  const text = await req.text();
  if (text.length > maxBytes) throw Errors.badRequest("Isi permintaan terlalu besar.");
  if (text.trim() === "") return schema.parse({});
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("application/json")) throw Errors.badRequest("Content-Type harus application/json.");
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw Errors.badRequest("JSON tidak valid."); }
  return schema.parse(body);
}

/** Ubah galat apa pun menjadi respons JSON yang aman (pesan guard database kita ditulis untuk pengguna; sisanya disamarkan). */
export function errorResponse(err: unknown): NextResponse {
  if (err instanceof AppError) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message, fieldErrors: err.fieldErrors, ...err.extra } },
      { status: err.status },
    );
  }
  if (err instanceof ZodError) {
    const fieldErrors = zodFieldErrors(err);
    const first = Object.values(fieldErrors)[0] ?? "Data tidak valid.";
    return NextResponse.json({ error: { code: "VALIDATION", message: first, fieldErrors } }, { status: 422 });
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") {
      return NextResponse.json({ error: { code: "CONFLICT", message: "Data dengan nilai yang sama sudah ada." } }, { status: 409 });
    }
    if (err.code === "P2025") {
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Data tidak ditemukan." } }, { status: 404 });
    }
    if (err.code === "P2003") {
      return NextResponse.json({ error: { code: "CONFLICT", message: "Data masih dipakai oleh data lain." } }, { status: 409 });
    }
  }
  // Guard database (trigger/CHECK) — pesan trigger kita memang ditulis untuk pengguna.
  const msg = err instanceof Error ? err.message : "";
  // Trigger kunci buku menolak transaksi yang kalah balapan dengan penutupan bulan (service sudah memeriksa lebih dulu; ini jaring terakhir).
  const locked = /Buku sudah ditutup sampai \d{4}-\d{2}-\d{2}: [^\n"`]*/.exec(msg)?.[0];
  if (locked) return NextResponse.json({ error: { code: "VALIDATION", message: locked } }, { status: 422 });
  // Pagar pembekuan buku akrual (trigger *_yy_accrual_period → accrual_freeze_guard, WP-10): kalah balapan dengan tutup buku/pembekuan → 422 seperti kunci buku kas.
  const accrualLocked = /Buku akrual sudah ditutup sampai \d{4}-\d{2}-\d{2}: [^\n"`]*/.exec(msg)?.[0];
  if (accrualLocked) return NextResponse.json({ error: { code: "VALIDATION", message: accrualLocked } }, { status: 422 });
  // P0-6 (K-13 cabang A): pajak INCLUSIVE pada invoice ≥ S (trigger invoices_zz_inclusive_tax) — galat isian, seperti service.
  const inclusive = /Pajak 'harga sudah termasuk PPN' tidak dapat dipakai[^\n"`]*/.exec(msg)?.[0];
  if (inclusive) return NextResponse.json({ error: { code: "VALIDATION", message: inclusive } }, { status: 422 });
  // P0-2: dua aturan service yang kini juga di trigger — galat per kolom (422) dengan kunci yang sama seperti galat service.
  const prepaidBelow = /Jadwal prabayar: nominal baru [^\n"`]*/.exec(msg)?.[0];
  if (prepaidBelow) return NextResponse.json({ error: { code: "VALIDATION", message: prepaidBelow, fieldErrors: { prepaidAmount: prepaidBelow } } }, { status: 422 });
  const linkOver = /Tautan pembayaran tagihan: Σ pembayaran tertaut pada [^\n"`]*/.exec(msg)?.[0];
  if (linkOver) return NextResponse.json({ error: { code: "VALIDATION", message: linkOver, fieldErrors: { amount: linkOver } } }, { status: 422 });
  // Pagar foto buku akrual (trigger trg_accrual_snapshots_guard / accounting_periods_zz_accrual_*, WP-10).
  const accrualPeriod = /(?:Foto buku akrual|Buku akrual bulan sebelumnya|Buka kembali buku akrual|Buku akrual dimulai|Buku akrual belum diaktifkan|Periode kas \S+ belum ditutup: buku akrual)[^\n"`]*/.exec(msg)?.[0];
  if (accrualPeriod) return NextResponse.json({ error: { code: "CONFLICT", message: accrualPeriod } }, { status: 409 });
  // R6-B5 (audit PR #6 A-12): CHECK alasan nota kredit ≥ 5 karakter (C-04, dibuat NOT VALID — baris lama yang melanggar tetap ada sampai
  // diperbaiki). Mengubah baris itu (ajukan/terbitkan/batalkan) melanggar CHECK → galat isian per kolom (422), bukan 500.
  if (/credit_notes_cancel_reason_min5/.test(msg)) {
    const m = "Alasan pembatalan nota kredit wajib diisi (minimal 5 karakter). Lengkapi alasannya lewat Administrator.";
    return NextResponse.json({ error: { code: "VALIDATION", message: m, fieldErrors: { cancelReason: m } } }, { status: 422 });
  }
  if (/credit_notes_reason_min5/.test(msg)) {
    const m = "Alasan nota kredit wajib diisi (minimal 5 karakter). Lengkapi alasannya lewat Administrator.";
    return NextResponse.json({ error: { code: "VALIDATION", message: m, fieldErrors: { reason: m } } }, { status: 422 });
  }
  // Pagar nota kredit (trigger credit_notes_check / payments_credit_notes, WP-05): pesannya ditulis untuk pengguna.
  const creditNote = /Nota kredit[^\n"`]*/.exec(msg)?.[0];
  if (creditNote) return NextResponse.json({ error: { code: "CONFLICT", message: creditNote } }, { status: 409 });
  // Pagar tagihan pemasok (trigger vendor_bills_* / vendor_bill_payments_*, WP-07).
  const bill = /(?:Tagihan pemasok|Tautan pembayaran tagihan|Baris tagihan pemasok|Pemasok)[^\n"`]*/.exec(msg)?.[0];
  if (bill) return NextResponse.json({ error: { code: "CONFLICT", message: bill } }, { status: 409 });
  // Pagar jadwal prabayar (trigger prepaid_schedules_* / coa_zz_prepaid_freeze, WP-08).
  const prepaid = /(?:Jadwal prabayar|Perubahan jadwal prabayar|Akun \S+ sudah dipakai entri berjadwal prabayar)[^\n"`]*/.exec(msg)?.[0];
  if (prepaid) return NextResponse.json({ error: { code: "CONFLICT", message: prepaid } }, { status: 409 });
  // Pagar saldo awal akrual (trigger accrual_opening_* / *_zz_accrual_opening, WP-09).
  const opening = /(?:Saldo awal akrual|Foto saldo awal akrual|Kunci saldo awal akrual|Tanggal saldo awal akrual|Periode kas sampai \S+ belum ditutup: saldo awal|Masih ada (?:tagihan pemasok pembuka|pengeluaran sebelum))[^\n"`]*/.exec(msg)?.[0];
  if (opening) return NextResponse.json({ error: { code: "CONFLICT", message: opening } }, { status: 409 });
  // B-16: pagar akrual & bagan akun yang dapat tercapai lewat aplikasi (kalah balapan dengan pemeriksaan service) — pesan trigger utuh, tidak peka huruf besar.
  const coaFrozen = /(?:Akun \S+ sudah dipakai (?:transaksi\/jurnal|tagihan pemasok|jurnal\/templat penyesuaian akrual)|Akun sistem \S+ tidak boleh diubah kode\/jenisnya|Akun \S+ dipetakan ke akun kas\/bank|Penanda akun sistem)[^\n"`]*/i.exec(msg)?.[0];
  if (coaFrozen) return NextResponse.json({ error: { code: "CONFLICT", message: coaFrozen } }, { status: 409 });
  const cashMap = /(?:Akun bagan akun ini sudah|Akun kas\/bank harus dipetakan|Akun sistem \S+ tidak dapat dipetakan|Akun \S+ dapat dipilih pada entri kas manual)[^\n"`]*/i.exec(msg)?.[0];
  if (cashMap) return NextResponse.json({ error: { code: "VALIDATION", message: cashMap, fieldErrors: { coaAccountId: cashMap } } }, { status: 422 });
  const cashMoved = /(?:Akun sudah memiliki mutasi:|Sudah ada jurnal manual: tanggal mulai pembukuan)[^\n"`]*/i.exec(msg)?.[0];
  if (cashMoved) return NextResponse.json({ error: { code: "CONFLICT", message: cashMoved } }, { status: 409 });
  const template = /(?:Akun templat tidak aktif|Templat (?:beban|pendapatan) akrual harus)[^\n"`]*/i.exec(msg)?.[0];
  if (template) return NextResponse.json({ error: { code: "VALIDATION", message: template, fieldErrors: { accountId: template } } }, { status: 422 });
  const templateLocked = /Jenis dan pembuat templat jurnal akrual tidak dapat diubah[^\n"`]*/i.exec(msg)?.[0];
  if (templateLocked) return NextResponse.json({ error: { code: "CONFLICT", message: templateLocked } }, { status: 409 });
  const plan = /(?:Urutan rencana pengakuan harus|Rencana pengakuan pendapatan hanya untuk invoice terbit|Perubahan jadwal tidak boleh berlaku sebelum buku akrual dimulai|Rencana pengakuan pertama harus berlaku sejak tanggal invoice)[^\n"`]*/i.exec(msg)?.[0];
  if (plan) return NextResponse.json({ error: { code: "CONFLICT", message: plan } }, { status: 409 });
  if (/restrict_violation|bersifat append-only|sudah terbit|tidak boleh dihapus|hanya dapat diubah saat invoice/i.test(msg)) {
    const readable = /(Invoice [^\n]*|Rincian invoice[^\n]*|\w+ bersifat append-only[^\n]*)/.exec(msg)?.[1];
    return NextResponse.json(
      { error: { code: "CONFLICT", message: readable ?? "Perubahan ditolak oleh aturan integritas data." } },
      { status: 409 },
    );
  }
  // Jangan bocorkan detail internal ke pengguna.
  console.error("[api] unhandled error:", err);
  return NextResponse.json({ error: { code: "INTERNAL", message: "Terjadi kesalahan pada server. Coba lagi." } }, { status: 500 });
}

interface HandlerArgs<P> {
  req: Request;
  actor: SessionUser;
  params: P;
  meta: RequestMeta;
}

interface PublicHandlerArgs<P> {
  req: Request;
  params: P;
  meta: RequestMeta;
}

type RouteContext<P> = { params: Promise<P> };

/** Route handler terautentikasi: cek Origin → sesi → jalankan → serialisasi hasil/error. */
export function route<P = Record<string, never>>(
  handler: (args: HandlerArgs<P>) => Promise<unknown>,
  opts: { allowMustChange?: boolean; allowMfaSetup?: boolean } = {},
) {
  return async (req: Request, ctx?: RouteContext<P>): Promise<Response> => {
    try {
      assertSameOrigin(req);
      const actor = await requireApiUser({ allowMustChange: opts.allowMustChange, allowMfaSetup: opts.allowMfaSetup });
      const params = (ctx?.params ? await ctx.params : {}) as P;
      return toResponse(await handler({ req, actor, params, meta: requestMeta(req.headers) }));
    } catch (err) {
      return errorResponse(err);
    }
  };
}

/** Route handler publik (hanya login). Tetap memeriksa Origin. */
export function publicRoute<P = Record<string, never>>(handler: (args: PublicHandlerArgs<P>) => Promise<unknown>) {
  return async (req: Request, ctx?: RouteContext<P>): Promise<Response> => {
    try {
      assertSameOrigin(req);
      const params = (ctx?.params ? await ctx.params : {}) as P;
      return toResponse(await handler({ req, params, meta: requestMeta(req.headers) }));
    } catch (err) {
      return errorResponse(err);
    }
  };
}

function toResponse(result: unknown): Response {
  if (result instanceof Response) return result;
  if (result instanceof ApiResult) {
    return NextResponse.json({ data: result.data }, { status: result.status, headers: result.headers });
  }
  return NextResponse.json({ data: result ?? null });
}
