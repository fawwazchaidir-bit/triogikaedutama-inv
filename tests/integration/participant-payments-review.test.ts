import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { MachineCreds } from "../helpers/machine";
import { GO_LIVE, OPENING, extIdOf, makeCallers, orderOf, payloadAhead as payload } from "../helpers/participant-payload";
import { createApiClient } from "@/server/services/integration-clients";
import { markClearing } from "../helpers/clearing";

/**
 * Tahap R (review adversarial independen PR #7) — pengikatan pesanan ke kredensial TIDAK boleh dilewati lewat kunci idempotensi.
 * Kunci idempotensi (`api_idempotency`) berlaku per KREDENSIAL: kunci yang sama dari kredensial lain tidak boleh memutar jawaban tersimpan milik kredensial pertama
 * (yang memuat nama/email peserta dan nomor invoice), dan permintaan yang isinya sama dari kredensial lain tetap menjalani aturan pengikatan pesanan (R7-C5).
 */
type Cred = MachineCreds & { id: string };
let fx: Fixtures;
let acct: string;

async function makeCredential(name: string): Promise<Cred> {
  const { client, secret } = await createApiClient(fx.admin, {
    name, scopes: ["participant-payments:write", "participant-payments:read"], receivingCashAccountId: acct, goLiveDate: GO_LIVE, rateLimitPerMinute: 3000,
  });
  return { keyId: client.keyId, secret, id: client.id };
}

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: OPENING });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  acct = (await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${OPENING}T00:00:00.000Z`) },
  })).id;
  await markClearing(fx.admin, acct);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("R-3: kunci idempotensi yang sama dari kredensial berbeda tidak memutar jawaban kredensial lain", () => {
  it("B memakai Idempotency-Key milik A dengan isi PERSIS sama → bukan replay jawaban A: 422 EXTERNAL_ID_REUSED tanpa data; A tetap dapat memutar jawabannya", async () => {
    const a = await makeCredential("Web utama — A");
    const b = await makeCredential("Web utama — B");
    const { post } = makeCallers(() => a);
    const p = payload();
    const KEY = "idem-lintas-kredensial-0001";

    const first = await post(p, { idem: KEY }, a);
    expect(first.status).toBe(201);

    const stolen = await post(p, { idem: KEY }, b);
    expect(stolen.status).toBe(422);
    expect(stolen.body.error?.reason).toBe("EXTERNAL_ID_REUSED");
    expect(stolen.res.headers.get("Idempotent-Replay")).toBeNull();
    expect(stolen.body.data).toBeUndefined();
    const raw = JSON.stringify(stolen.body);
    for (const leak of ["Budi Santoso", "budi@example.com", (first.body.data as { invoice: { number: string } }).invoice.number]) expect(raw).not.toContain(leak);

    // Kunci milik A tetap berfungsi untuk A (replay sah) dan tidak ada pembayaran/invoice baru.
    const replay = await post(p, { idem: KEY }, a);
    expect(replay.status).toBe(201);
    expect(replay.res.headers.get("Idempotent-Replay")).toBe("true");
    expect(await prisma.payment.count()).toBe(1);
    expect(await prisma.invoice.count()).toBe(1);
  });

  it("B memakai kunci yang sama untuk pesanan BERBEDA → diproses sebagai permintaan B sendiri (tidak ditolak IDEMPOTENCY_KEY_REUSED milik A, tidak memutar jawaban A)", async () => {
    const a = await makeCredential("Web utama — A");
    const b = await makeCredential("Web utama — B");
    const { post } = makeCallers(() => a);
    const KEY = "idem-lintas-kredensial-0002";
    const pa = payload();
    const pb = payload({ registration: { participant: { name: "Citra Lestari", email: "citra@example.com" } } });

    expect((await post(pa, { idem: KEY }, a)).status).toBe(201);
    const rb = await post(pb, { idem: KEY }, b);
    expect(rb.status).toBe(201);
    expect(rb.res.headers.get("Idempotent-Replay")).toBeNull();
    expect(orderOf(pb)).not.toBe(orderOf(pa));
    expect(extIdOf(pb)).not.toBe(extIdOf(pa));
    const rows = await prisma.apiIdempotency.findMany({ where: { key: KEY } });
    expect(rows.map((r) => r.clientId).sort()).toEqual([a.id, b.id].sort());
  });
});
