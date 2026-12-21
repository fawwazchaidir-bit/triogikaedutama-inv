import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

// Kunci VAPID sungguhan harus ada SEBELUM env() pertama dibaca (pola push-notifications.test.ts).
vi.hoisted(async () => {
  const webpush = (await import("web-push")).default;
  const k = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = k.publicKey;
  process.env.VAPID_PRIVATE_KEY = k.privateKey;
  process.env.VAPID_SUBJECT = "mailto:admin@test.local";
});

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import type { Actor } from "@/server/actor";
import { createVendor, createVendorBill } from "@/server/services/vendor-bills";
import { setNotificationPreference } from "@/server/services/push";
import { categoriesForRole, categoryById } from "@/lib/notification-catalog";

/**
 * WP-11: push "Tagihan pemasok menunggu persetujuan" (`bill.pending`) untuk pemegang bill:approve kecuali pencatat (maker ≠ checker) — ikut
 * transaksi pencatatan; tagihan yang langsung disetujui (dicatat FM/Admin) tidak memicu; isi tanpa nominal.
 */
let fx: Fixtures;
const KEY = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
const device = (userId: string) => prisma.pushSubscription.create({ data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, ...KEY, label: "Chrome" } });
const rows = () => prisma.notificationOutbox.findMany({ where: { category: "bill.pending" }, orderBy: { createdAt: "asc" } });
let vendorId = "";
let n = 0;
const body = (o: Record<string, unknown> = {}) => ({
  requestKey: randomUUID(), vendorId, billNumber: `INV-${randomUUID().slice(0, 8)}`, billDate: "2027-01-10", dueDate: "2027-02-09",
  description: "Honor asesor Januari", vatAmount: 0, lines: [{ accountId: fx.coa["5-1100"]!, amount: 765_432 + 1_000 * n++ }], ...o, // nominal berbeda: hindari guard tagihan serupa
});
const record = (a: Actor, o: Record<string, unknown> = {}) => createVendorBill(a, body(o), { requireKey: true });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-12T05:00:00.000Z"));
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
  vendorId = (await createVendor(fx.finance, { name: "CV Sumber Rejeki" })).id;
  for (const u of [fx.admin, fx.finance, fx.staff]) await device(u.userId);
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("WP-11 push bill.pending", () => {
  it("katalog: FM & Admin dapat memilih kategori ini (izin bill:approve), Staf tidak", () => {
    expect(categoryById("bill.pending")?.permission).toBe("bill:approve");
    expect(categoriesForRole("FINANCE").map((c) => c.id)).toContain("bill.pending");
    expect(categoriesForRole("ADMIN").map((c) => c.id)).toContain("bill.pending");
    expect(categoriesForRole("STAFF").map((c) => c.id)).not.toContain("bill.pending");
  });

  it("Staf mencatat → satu baris untuk Admin & FM (bukan Staf); tautan rincian; isi tanpa nominal & nomor tagihan pemasok", async () => {
    n = 0;
    const b = await record(fx.staff, { billNumber: "VND-RAHASIA-77" });
    expect(b.status).toBe("PENDING");
    const r = await rows();
    expect(r.map((x) => x.userId).sort()).toEqual([fx.admin.userId, fx.finance.userId].sort());
    for (const x of r) {
      expect(x).toMatchObject({ title: "Tagihan pemasok menunggu persetujuan", url: `/bills/${b.id}`, tag: `bill-${b.id}`, dedupeKey: `bill.pending:${b.id}` });
      expect(x.body).toContain("CV Sumber Rejeki");
      expect(x.body).toContain(b.number);
      expect(x.body).not.toMatch(/765[.,]?432|Rp|VND-RAHASIA-77/);
    }
  });

  it("FM/Admin mencatat (langsung disetujui) → tanpa push; kirim ulang ID permintaan yang sama → tanpa baris baru", async () => {
    await record(fx.finance);
    await record(fx.admin);
    expect(await rows()).toEqual([]);
    const key = randomUUID();
    const b = body({ requestKey: key });
    await createVendorBill(fx.staff, b, { requireKey: true });
    const again = await createVendorBill(fx.staff, b, { requireKey: true });
    expect(again.replayed).toBe(true);
    expect(await rows()).toHaveLength(2);
  });

  it("preferensi dimatikan → tidak diantrekan; pencatatan gagal (nomor ganda) → tidak ada baris", async () => {
    await setNotificationPreference(fx.finance, { category: "bill.pending", enabled: false });
    const first = await record(fx.staff, { billNumber: "DUP-1" });
    expect((await rows()).map((x) => x.userId)).toEqual([fx.admin.userId]);
    await expect(record(fx.staff, { billNumber: "DUP-1" })).rejects.toThrow();
    expect((await rows()).filter((x) => x.tag !== `bill-${first.id}`)).toEqual([]);
  });
});
