import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/auth/current", () => ({ requireApiUser: async () => session.user }));

import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import * as REVIEW_ROUTE_MODULE from "@/app/api/integration/settlement/matches/[paymentId]/review/route";

/**
 * R7-E8 (tinjauan adversarial tahap 2): teks alasan tinjauan yang tidak dapat disimpan basis data (NUL, separuh pasangan surrogate) dan alasan yang hanya berisi karakter tak terlihat
 * ditolak di route sebagai 422 VALIDATION — sebelumnya NUL dan surrogate tunggal lolos validasi lalu meledak di basis data (galat tak terduga, 500). HTML disimpan sebagai TEKS apa adanya.
 * Hitung tangan: 4 alasan buruk → 0 baris catatan; alasan HTML sah → 1 baris, isinya persis sama dengan yang dikirim.
 */
let w: SettlementWorld;
beforeEach(async () => { await resetDb(); w = await settlementWorld(); session.user = null; });

describe("route catatan tinjauan: teks alasan", () => {
  it("NUL / surrogate tunggal / lima karakter tak terlihat → 422 (bukan 500), tidak ada catatan; HTML disimpan sebagai teks", async () => {
    const p = await w.web("TXT-1");
    await setPaidAt("TXT-1", `${D(9)}T09:00:00+07:00`);
    const same = { "sec-fetch-site": "same-origin", "content-type": "application/json" };
    const post = (body: unknown) => REVIEW_ROUTE_MODULE.POST(
      new Request(`http://app.test/api/integration/settlement/matches/${p.paymentId}/review`, { method: "POST", headers: same, body: JSON.stringify(body) }), { params: Promise.resolve({ paymentId: p.paymentId }) });
    session.user = w.fx.finance;
    for (const reason of ["alasan\u0000kotor", "alasan \ud83d", "\u200b\u200b\u200b\u200b\u200b", "\u00a0\u00a0\u00a0\u00a0\u00a0"]) {
      const res = await post({ reason, reasonAtReview: "BELUM_DICOCOKKAN" });
      expect(res.status, JSON.stringify(reason)).toBe(422);
      expect(((await res.json()) as { error: { code: string; fieldErrors: Record<string, string> } }).error).toMatchObject({ code: "VALIDATION", fieldErrors: { reason: expect.any(String) } });
    }
    expect(await prisma.integrationSettlementReview.count()).toBe(0);
    const html = "<img src=x onerror=alert(1)> sudah dicek";
    expect((await post({ reason: html, reasonAtReview: "BELUM_DICOCOKKAN" })).status).toBe(201);
    expect((await prisma.integrationSettlementReview.findFirstOrThrow()).reason).toBe(html);
  });
});
