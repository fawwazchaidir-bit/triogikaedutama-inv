import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/auth/current", () => ({ requireApiUser: async () => session.user }));

import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import * as REVIEW_ROUTE_MODULE from "@/app/api/integration/settlement/matches/[paymentId]/review/route";

/**
 * R7-F8 (audit tahap 2, temuan T2-9): di route catatan tinjauan, alasan yang hanya berisi karakter KOSONG yang bukan karakter format/kontrol (U+3164 Hangul filler, U+2800 braille blank,
 * dst.) ditolak 422 VALIDATION seperti lima zero-width space — sebelumnya diterima 201 dan tersimpan sebagai "alasan" yang tampak kosong. Pagar ada di LAYANAN (skema Zod); CHECK basis data
 * (`length(btrim(reason)) >= 5`) memang lebih longgar dan tidak diubah (tidak ada migrasi: CHECK Postgres tidak dapat menyatakan `\p{Cf}`/`Default_Ignorable_Code_Point` tanpa daftar panjang).
 * Hitung tangan: 6 alasan buruk → 0 baris catatan; alasan sah dengan satu karakter kosong di tengah → 1 baris, isinya persis sama dengan yang dikirim (karakter kosong tidak dibuang dari teks).
 */
let w: SettlementWorld;
beforeEach(async () => { await resetDb(); w = await settlementWorld(); session.user = null; });

describe("route catatan tinjauan: karakter kosong bukan format (T2-9)", () => {
  it("5 × U+3164, 5 × U+2800, campuran, dan 4 huruf + filler → 422 (bukan 201), tidak ada catatan; 5 huruf terlihat + filler → 201 dengan teks utuh", async () => {
    const p = await w.web("BLK-1");
    await setPaidAt("BLK-1", `${D(9)}T09:00:00+07:00`);
    const same = { "sec-fetch-site": "same-origin", "content-type": "application/json" };
    const post = (body: unknown) => REVIEW_ROUTE_MODULE.POST(
      new Request(`http://app.test/api/integration/settlement/matches/${p.paymentId}/review`, { method: "POST", headers: same, body: JSON.stringify(body) }), { params: Promise.resolve({ paymentId: p.paymentId }) });
    session.user = w.fx.finance;
    const bad = ["\u3164".repeat(5), "\u2800".repeat(5), "\u3164\u2800\u3164\u2800\u3164", "\u115f\u1160\uffa0\u17b4\u17b5", "abcd\u3164", "ab\u2800\u2800\u2800"];
    for (const reason of bad) {
      const res = await post({ reason, reasonAtReview: "BELUM_DICOCOKKAN" });
      expect(res.status, JSON.stringify(reason)).toBe(422);
      expect(((await res.json()) as { error: { code: string; fieldErrors: Record<string, string> } }).error).toMatchObject({ code: "VALIDATION", fieldErrors: { reason: expect.any(String) } });
    }
    expect(await prisma.integrationSettlementReview.count()).toBe(0);
    const ok = "sudah\u3164dicek";
    expect((await post({ reason: ok, reasonAtReview: "BELUM_DICOCOKKAN" })).status).toBe(201);
    expect((await prisma.integrationSettlementReview.findFirstOrThrow()).reason).toBe(ok);
    expect(await prisma.integrationSettlementReview.count()).toBe(1);
  });
});
