import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { createDraft, submitInvoice } from "@/server/services/invoices";
import { drainOutbox, enqueueOverdueDigest, getNotificationSettings, pushConfig, queueNotification, savePushSubscription, sendTestNotification } from "@/server/services/push";
import { AppError } from "@/server/errors";

/** Tanpa kunci VAPID (keadaan bawaan sebelum Administrator mengaktifkan fitur): fitur mati total dan tidak mengganggu aksi bisnis. */
let fx: Fixtures;
beforeEach(async () => { await resetDb(); fx = await seedFixtures({ finance: true }); });
const err = async (p: Promise<unknown>) => (await p.then(() => null, (e: unknown) => e)) as AppError;

describe("notifikasi desktop nonaktif (tanpa VAPID)", () => {
  it("tidak ada yang diantrekan; aksi bisnis berjalan normal", async () => {
    expect(pushConfig()).toEqual({ enabled: false, publicKey: null, subject: "" });
    await prisma.pushSubscription.create({ data: { userId: fx.finance.userId, endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA", auth: "tBHItJI5svbpez7KI4CCXg" } });
    const d = await createDraft(fx.staff, demiChefInput(fx));
    expect((await submitInvoice(fx.staff, d.id)).status).toBe("SUBMITTED");
    expect(await prisma.notificationOutbox.count()).toBe(0);
    expect(await queueNotification(prisma, { category: "invoice.submitted", title: "T", body: "B", url: "/x", dedupeKey: "k" })).toBe(0);
    expect(await drainOutbox()).toEqual({ claimed: 0, sent: 0, noDevice: 0, failed: 0, retry: 0 });
    expect(await enqueueOverdueDigest(new Date("2026-11-12T03:00:00Z"))).toBe(0);
  });

  it("halaman pengaturan menampilkan 'belum dikonfigurasi'; pendaftaran perangkat & uji kirim ditolak jelas (409)", async () => {
    const s = await getNotificationSettings(fx.finance);
    expect(s).toMatchObject({ configured: false, publicKey: null });
    expect(s.categories.length).toBeGreaterThan(0);
    const e1 = await err(savePushSubscription(fx.finance, { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA", auth: "tBHItJI5svbpez7KI4CCXg" } }, "UA"));
    expect([e1.status, e1.extra]).toEqual([409, { reason: "PUSH_DISABLED" }]);
    const e2 = await err(sendTestNotification(fx.finance));
    expect(e2.status).toBe(409);
  });
});
