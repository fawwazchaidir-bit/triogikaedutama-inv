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
import { demiChefInput, resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createDraft, issueInvoice } from "@/server/services/invoices";
import { createCreditNote, issueCreditNote, recallCreditNote, returnCreditNote, submitCreditNote } from "@/server/services/credit-notes";
import { setNotificationPreference } from "@/server/services/push";
import { categoriesForRole } from "@/lib/notification-catalog";

/**
 * B-12 (P2): push "Nota kredit menunggu persetujuan" untuk pemegang creditnote:approve (Admin, Finance Manager) kecuali pengaju — ikut transaksi
 * pengajuan; isi tanpa nominal. Lonceng `creditnote-submitted` (P0-5) tidak berubah.
 */
let fx: Fixtures;
let tick = 0;
const setDay = (day: string) => vi.setSystemTime(new Date(Date.parse(`${day}T05:00:00.000Z`) + (tick++) * 1000));
const KEY = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
const device = (userId: string) => prisma.pushSubscription.create({ data: { userId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, ...KEY, label: "Chrome" } });
const rows = () => prisma.notificationOutbox.findMany({ where: { category: "creditnote.submitted" }, orderBy: { createdAt: "asc" } });
let invoiceId = "";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  setDay("2027-01-05");
  await resetDb();
  fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: new Date("2027-01-01T00:00:00.000Z") } });
  const base = demiChefInput(fx, { invoiceDate: "2027-01-05" });
  invoiceId = (await issueInvoice(fx.finance, (await createDraft(fx.finance, { ...base, lines: [{ ...base.lines[0]!, programStart: "2027-01-20", programEnd: "2027-02-18" }] })).id)).id;
  for (const u of [fx.admin, fx.finance, fx.staff]) await device(u.userId);
  setDay("2027-01-12");
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await prisma.$disconnect(); });

const draft = (a = fx.staff) => createCreditNote(a, { invoiceId, creditNoteDate: "2027-01-12", amount: 123_456, reason: "Potongan harga uji push" });

describe("B-12 push nota kredit diajukan", () => {
  it("katalog: FM & Admin dapat memilih kategori ini, Staf tidak", () => {
    expect(categoriesForRole("FINANCE").map((c) => c.id)).toContain("creditnote.submitted");
    expect(categoriesForRole("ADMIN").map((c) => c.id)).toContain("creditnote.submitted");
    expect(categoriesForRole("STAFF").map((c) => c.id)).not.toContain("creditnote.submitted");
  });

  it("Staf mengajukan → satu baris untuk Admin & FM (bukan Staf); tautan daftar; isi tanpa nominal", async () => {
    const d = await draft();
    await submitCreditNote(fx.staff, d.id);
    const r = await rows();
    expect(r.map((x) => x.userId).sort()).toEqual([fx.admin.userId, fx.finance.userId].sort());
    for (const x of r) {
      expect(x).toMatchObject({ title: "Nota kredit menunggu persetujuan", url: "/credit-notes?status=SUBMITTED", tag: `creditnote-${d.id}` });
      expect(x.body).not.toMatch(/123[.,]?456/);
    }
  });

  it("FM mengajukan sendiri → hanya Admin; ajuan ulang setelah dikembalikan/ditarik → kunci dedupe baru", async () => {
    const d = await draft(fx.finance);
    await submitCreditNote(fx.finance, d.id);
    expect((await rows()).map((x) => x.userId)).toEqual([fx.admin.userId]);
    await recallCreditNote(fx.finance, d.id);
    await submitCreditNote(fx.finance, d.id);
    const s = await draft();
    await submitCreditNote(fx.staff, s.id);
    await returnCreditNote(fx.finance, s.id, { reason: "Nilai perlu dicek ulang" });
    await submitCreditNote(fx.staff, s.id);
    const all = await rows();
    const keys = all.map((x) => x.dedupeKey);
    expect(new Set(all.map((x) => `${x.userId}|${x.dedupeKey}`)).size).toBe(all.length); // satu baris per penerima per ajuan
    expect(new Set(keys).size).toBe(4); // 4 ajuan → 4 kunci berbeda (versi naik setiap ajuan ulang)
    expect(keys.filter((k) => k.startsWith(`creditnote.submitted:${s.id}:`))).toHaveLength(4); // 2 ajuan staf × (Admin + FM)
  });

  it("preferensi dimatikan → tidak diantrekan; terbit langsung tanpa pengajuan → tanpa push", async () => {
    await setNotificationPreference(fx.finance, { category: "creditnote.submitted", enabled: false });
    const d = await draft();
    await submitCreditNote(fx.staff, d.id);
    expect((await rows()).map((x) => x.userId)).toEqual([fx.admin.userId]);
    const direct = await draft(fx.finance);
    await issueCreditNote(fx.finance, direct.id);
    expect((await rows()).filter((x) => x.tag === `creditnote-${direct.id}`)).toEqual([]);
  });

  it("pengajuan gagal (melebihi sisa tagihan) → tidak ada baris outbox", async () => {
    const big = await createCreditNote(fx.staff, { invoiceId, creditNoteDate: "2027-01-12", amount: 1_000, reason: "Potongan harga uji push" });
    await prisma.creditNote.update({ where: { id: big.id }, data: { amount: 999_999_999n } });
    await expect(submitCreditNote(fx.staff, big.id)).rejects.toThrow();
    expect(await rows()).toEqual([]);
  });
});
