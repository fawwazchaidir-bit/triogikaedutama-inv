import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { readOptionalJson } from "@/server/http";
import { AppError } from "@/server/errors";

/**
 * P2 C-05 — pagar struktural tambahan (file baru; api-routes.test.ts lama tidak diubah): route handler TIDAK membaca badan permintaan sendiri
 * (`req.text()`, `formData()`, `arrayBuffer()`, `blob()`, `JSON.parse`) — wajib lewat `readJson` / `readOptionalJson` (batas ukuran, Content-Type,
 * JSON tidak valid → 400 yang seragam). Unggahan berkas memakai helper server tersendiri, bukan route.
 */
const API_DIR = path.resolve(__dirname, "../../src/app/api");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => { const p = path.join(dir, n); return statSync(p).isDirectory() ? walk(p) : n === "route.ts" ? [p] : []; });

describe("C-05: badan permintaan route", () => {
  it("tidak ada route yang mem-parse badan sendiri", () => {
    const bad = walk(API_DIR).filter((f) => /\b(req|request)\.(text|formData|arrayBuffer|blob)\(|JSON\.parse\(/.test(readFileSync(f, "utf8")));
    expect(bad.map((f) => path.relative(API_DIR, f))).toEqual([]);
  });
  it("route terbit nota kredit & tarik tagihan memakai readOptionalJson (badan opsional)", () => {
    for (const f of ["credit-notes/[id]/issue/route.ts", "finance/bills/[id]/withdraw/route.ts"]) {
      expect(readFileSync(path.join(API_DIR, f), "utf8"), f).toMatch(/readOptionalJson\(req,/);
    }
  });
});

describe("readOptionalJson", () => {
  const req = (body: string | null, type?: string) => new Request("http://x/", { method: "POST", body, headers: type ? { "content-type": type } : {} });
  const err = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e as AppError; } };
  it("badan kosong / spasi = {} (tanpa Content-Type)", async () => {
    expect(await readOptionalJson(req(null), z.unknown())).toEqual({});
    expect(await readOptionalJson(req("   "), z.unknown())).toEqual({});
  });
  it("JSON sah dengan Content-Type → objek", async () => {
    expect(await readOptionalJson(req('{"expectedVersion":3}', "application/json"), z.object({ expectedVersion: z.number() }))).toEqual({ expectedVersion: 3 });
  });
  it("isi tanpa Content-Type JSON, JSON rusak, dan melebihi batas → 400", async () => {
    expect((await err(readOptionalJson(req('{"a":1}', "text/plain"), z.unknown())))?.message).toBe("Content-Type harus application/json.");
    expect((await err(readOptionalJson(req("{rusak", "application/json"), z.unknown())))?.message).toBe("JSON tidak valid.");
    expect((await err(readOptionalJson(req(`{"a":"${"x".repeat(5000)}"}`, "application/json"), z.unknown(), 4096)))?.message).toBe("Isi permintaan terlalu besar.");
  });
});
