import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Kunci VAPID sungguhan (dibuat sekali per proses tes) harus ada SEBELUM env() pertama dibaca: ringkasan harian hanya berjalan bila notifikasi desktop aktif.
vi.hoisted(async () => {
  const webpush = (await import("web-push")).default;
  const k = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = k.publicKey;
  process.env.VAPID_PRIVATE_KEY = k.privateKey;
  process.env.VAPID_SUBJECT = "mailto:admin@test.local";
});

import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { D } from "../helpers/participant-payload";
import { csv, csvLine, importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { getNotifications } from "@/server/services/notifications";
import { countSettlementAttention } from "@/server/services/integration-settlement";
import { enqueueSettlementDigest, setNotificationPreference } from "@/server/services/push";

/**
 * R7-C2 bagian 2 (keputusan #113, #117): LONCENG dan RINGKASAN HARIAN pencocokan settlement Midtrans.
 *   • "N pembayaran web belum dicocokkan lebih dari 2 hari" (BELUM_DICOCOKKAN dengan umur > 2 hari kalender WIB sejak dibayar) dan
 *     "N selisih settlement belum ditinjau" (SELISIH) — dua angka dari satu fungsi yang sama untuk lonceng dan notifikasi desktop.
 *   • Penerima = pemegang izin `integration:settlement` (Administrator pelaksana + Finance Manager cadangan: peran, bukan nama); pengguna sistem integrasi
 *     (berperan Finance Manager) tidak pernah menerima; Staf tidak. Satu ringkasan per hari kerja; hilang saat bersih.
 *
 * HITUNG TANGAN umur (hari kalender WIB, "lebih dari 2" = 3 atau lebih):
 *   dibayar 21 Des 23:50 WIB, hari ini 23 Des  → 2 hari → BELUM terlambat;  dibayar 20 Des 23:50 WIB, hari ini 23 Des → 3 hari → terlambat.
 */
let w: SettlementWorld;
const FIN = () => w.fx.finance;

/** Pembayaran web (bruto 1.004.440 secara bawaan) dengan waktu bayar tertentu. */
async function pay(mid: string, paidAt: string | null) {
  const p = await w.web(mid, {}, `${mid.toLowerCase()}-trx`);
  await setPaidAt(mid, paidAt);
  return p;
}
const ok = (mid: string) => csvLine(mid, `${mid.toLowerCase()}-trx`, "1004440.00");
const wrong = (mid: string) => csvLine(mid, `${mid.toLowerCase()}-trx`, "1000000.00");
const settlementBells = async (a: SettlementWorld["fx"]["admin"]) => (await getNotifications(a)).filter((n) => n.id.startsWith("settlement-"));

beforeEach(async () => {
  await resetDb();
  w = await settlementWorld();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("lonceng: pembayaran web belum dicocokkan > 2 hari dan selisih settlement", () => {
  it("bersih = tidak ada butir (tanpa pembayaran web; dan pembayaran web yang masih baru/tepat 2 hari tidak dihitung)", async () => {
    expect(await settlementBells(w.fx.admin)).toEqual([]);
    expect(await settlementBells(FIN())).toEqual([]);
    await pay("BEL-BARU", `${D(0)}T09:00:00+07:00`);
    await pay("BEL-TEPAT2", `${D(2)}T23:59:00+07:00`); // 2 hari kalender: belum "lebih dari 2"
    expect(await settlementBells(w.fx.admin)).toEqual([]);
  });

  it("hitung tangan: A (3 hari) dan C (10 hari) terlambat; B (tepat 2 hari) dan D (waktu bayar tak diketahui) tidak; E COCOK tidak; F SELISIH dihitung di butir selisih", async () => {
    await pay("BEL-A", `${D(3)}T12:00:00+07:00`);
    await pay("BEL-B", `${D(2)}T23:59:00+07:00`);
    await pay("BEL-C", `${D(10)}T08:00:00+07:00`);
    await pay("BEL-D", null);
    await pay("BEL-E", `${D(9)}T08:00:00+07:00`);
    await pay("BEL-F", `${D(9)}T08:00:00+07:00`);
    await importCsv(w.fx.admin, csv(ok("BEL-E"), wrong("BEL-F")));
    expect(await prisma.integrationSettlementMatch.groupBy({ by: ["status"], _count: { _all: true }, orderBy: { status: "asc" } }).then((g) => g.map((x) => [x.status, x._count._all]))).toEqual([["BELUM_DICOCOKKAN", 4], ["COCOK", 1], ["SELISIH", 1]]);

    const expected = [
      { id: "settlement-unmatched", label: "pembayaran web belum dicocokkan lebih dari 2 hari", count: 2, href: "/integration-settlement?tab=BELUM_DICOCOKKAN&stale=1", tone: "amber" },
      { id: "settlement-mismatch", label: "selisih settlement belum ditinjau", count: 1, href: "/integration-settlement?tab=SELISIH", tone: "red" },
    ];
    // Administrator (pelaksana) DAN Finance Manager (cadangan) melihat butir yang sama; Staf tidak melihat satu pun.
    expect(await settlementBells(w.fx.admin)).toMatchObject(expected);
    expect(await settlementBells(FIN())).toMatchObject(expected);
    expect(await settlementBells(w.fx.staff)).toEqual([]);
    expect(await settlementBells(w.fx.staff2)).toEqual([]);
    // Fungsi hitung yang sama dengan ringkasan di halaman (satu sumber angka).
    expect(await countSettlementAttention()).toEqual({ staleUnmatched: 2, mismatch: 1, staleDays: 2 });
  });

  it("hilang saat bersih: A dan C dicocokkan oleh laporan, F dikoreksi oleh laporan berikutnya → butir hilang (tanpa tindakan 'tandai selesai')", async () => {
    await pay("BEL-A", `${D(3)}T12:00:00+07:00`);
    await pay("BEL-C", `${D(10)}T08:00:00+07:00`);
    await pay("BEL-F", `${D(9)}T08:00:00+07:00`);
    await importCsv(w.fx.admin, csv(wrong("BEL-F")));
    expect((await settlementBells(w.fx.admin)).map((n) => [n.id, n.count])).toEqual([["settlement-unmatched", 2], ["settlement-mismatch", 1]]);
    await importCsv(w.fx.admin, csv(ok("BEL-A"), ok("BEL-C")));
    expect((await settlementBells(w.fx.admin)).map((n) => [n.id, n.count])).toEqual([["settlement-mismatch", 1]]); // tinggal selisih
    await importCsv(w.fx.finance, csv(ok("BEL-F"))); // Finance Manager (cadangan) mengimpor berkas koreksi: SELISIH → COCOK
    expect(await settlementBells(w.fx.admin)).toEqual([]);
    expect(await settlementBells(FIN())).toEqual([]);
  });

  it("umur dihitung pada hari kalender WIB, bukan UTC: dibayar 08 Mar 00:30 WIB (= 07 Mar 17:30 UTC) pada 10 Mar 12:00 WIB = 2 hari (belum terlambat); sehari kemudian 3 hari", async () => {
    await pay("UMR-X1", null); await pay("UMR-X2", null); await pay("UMR-X3", null); await pay("UMR-X4", null); await pay("UMR-X5", null); await pay("UMR-X6", null);
    await setPaidAt("UMR-X1", "2027-03-07T16:50:00Z"); // 07 Mar 23:50 WIB
    await setPaidAt("UMR-X2", "2027-03-07T17:30:00Z"); // 08 Mar 00:30 WIB (tanggal UTC masih 07 Mar)
    await setPaidAt("UMR-X3", "2027-03-09T05:00:00Z"); // 09 Mar 12:00 WIB
    await setPaidAt("UMR-X4", "2027-03-10T01:00:00Z"); // 10 Mar 08:00 WIB
    await setPaidAt("UMR-X5", "2027-02-01T00:00:00Z"); // 01 Feb 07:00 WIB
    // X6: waktu bayar tak diketahui (null) — tidak pernah dihitung terlambat
    const at = (iso: string) => countSettlementAttention(prisma, new Date(iso));
    // 10 Mar 12:00 WIB: X1 = 3 hari (terlambat), X2 = 2 (tidak), X3 = 1, X4 = 0, X5 = 37 (terlambat)
    expect(await at("2027-03-10T05:00:00Z")).toEqual({ staleUnmatched: 2, mismatch: 0, staleDays: 2 });
    // 11 Mar 12:00 WIB: X2 menjadi 3 hari, X3 = 2 (tidak) → X1, X2, X5
    expect(await at("2027-03-11T05:00:00Z")).toEqual({ staleUnmatched: 3, mismatch: 0, staleDays: 2 });
    // 09 Mar 12:00 WIB: X1 = 2 hari (tidak) → hanya X5
    expect(await at("2027-03-09T05:00:00Z")).toEqual({ staleUnmatched: 1, mismatch: 0, staleDays: 2 });
    // 09 Mar 00:10 WIB (= 08 Mar 17:10 UTC): X1 dibayar 07 Mar → 2 hari (tidak); tengah malam WIB sudah menggeser hari
    expect(await at("2027-03-08T17:10:00Z")).toEqual({ staleUnmatched: 1, mismatch: 0, staleDays: 2 });
  });
});

describe("ringkasan notifikasi desktop harian (kategori integration.settlement)", () => {
  const THU = new Date("2026-11-12T03:00:00Z"); // Kamis 12 Nov 2026 10:00 WIB
  const FRI = new Date("2026-11-13T03:00:00Z");
  const FIX_ENDPOINT = () => `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
  const KEY = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
  const device = (userId: string) => prisma.pushSubscription.create({ data: { userId, endpoint: FIX_ENDPOINT(), ...KEY, label: "Chrome di Windows" } });
  const digestRows = () => prisma.notificationOutbox.findMany({ where: { category: "integration.settlement" }, orderBy: [{ createdAt: "asc" }, { userId: "asc" }] });
  const ids = (...a: { userId: string }[]) => a.map((x) => x.userId).sort();

  /** Keadaan pada Kamis 12 Nov (WIB): A dibayar 08 Nov (4 hari, terlambat), B 10 Nov (2 hari, belum), C 01 Nov (11 hari, terlambat), F SELISIH. */
  async function scenario() {
    await pay("DGS-A", "2026-11-08T05:00:00Z");
    await pay("DGS-B", "2026-11-10T05:00:00Z");
    await pay("DGS-C", "2026-11-01T05:00:00Z");
    await pay("DGS-F", "2026-11-05T05:00:00Z");
    await importCsv(w.fx.admin, csv(wrong("DGS-F")));
    for (const u of [w.fx.admin, w.fx.finance, w.fx.staff]) await device(u.userId);
    expect(w.creds.systemUserId).toBeTruthy();
    await device(w.creds.systemUserId!); // pengguna sistem integrasi (berperan Finance Manager) punya perangkat: tetap tidak boleh menerima
  }

  it("bersih → tidak ada notifikasi sama sekali (tidak ada ringkasan kosong)", async () => {
    for (const u of [w.fx.admin, w.fx.finance]) await device(u.userId);
    expect(await enqueueSettlementDigest(THU)).toBe(0);
    await pay("DGS-B", "2026-11-10T05:00:00Z"); // 2 hari: belum terlambat
    expect(await enqueueSettlementDigest(THU)).toBe(0);
    expect(await digestRows()).toEqual([]);
  });

  it("penerima = Administrator (pelaksana) + Finance Manager (cadangan) pemegang izin; BUKAN Staf dan BUKAN pengguna sistem integrasi (yang berperan Finance Manager); isi hitung tangan", async () => {
    await scenario();
    const sys = await prisma.user.findUniqueOrThrow({ where: { id: w.creds.systemUserId! } });
    expect([sys.role, sys.isSystem]).toEqual(["FINANCE", true]); // jebakan: lolos izin, hanya isSystem yang menahannya
    expect(await enqueueSettlementDigest(THU)).toBe(2);
    const r = await digestRows();
    expect(r.map((x) => x.userId).sort()).toEqual(ids(w.fx.admin, w.fx.finance));
    expect(r.map((x) => x.userId)).not.toContain(w.creds.systemUserId);
    expect(r.map((x) => x.userId)).not.toContain(w.fx.staff.userId);
    // A (4 hari) dan C (11 hari) terlambat = 2; B tepat 2 hari tidak; F SELISIH = 1
    expect(r[0]).toMatchObject({
      title: "Pencocokan settlement Midtrans", url: "/integration-settlement?tab=BELUM_DICOCOKKAN&stale=1", tag: "integration-settlement", dedupeKey: "settlement-digest:2026-11-12", category: "integration.settlement",
    });
    expect(r[0]!.body).toBe("2 pembayaran web belum dicocokkan lebih dari 2 hari; 1 selisih settlement belum ditinjau. Impor laporan settlement terbaru dan tinjau daftarnya.");
    expect(r[0]!.body).not.toMatch(/Rp|1\.?004\.?440|DGS-/); // ringkas: tanpa nominal maupun id pesanan
  });

  it("satu ringkasan per hari: panggilan berulang tidak menggandakan; hari kerja berikutnya mengirim lagi dengan angka yang bergeser (B menjadi 3 hari = terlambat)", async () => {
    await scenario();
    expect(await enqueueSettlementDigest(THU)).toBe(2);
    expect(await enqueueSettlementDigest(THU)).toBe(0);
    expect(await enqueueSettlementDigest(new Date("2026-11-12T08:00:00Z"))).toBe(0); // sore hari yang sama: tetap sekali
    expect(await digestRows()).toHaveLength(2);
    expect(await enqueueSettlementDigest(FRI)).toBe(2);
    const fri = (await digestRows()).filter((x) => x.dedupeKey === "settlement-digest:2026-11-13");
    expect(fri).toHaveLength(2);
    expect(fri[0]!.body).toMatch(/^3 pembayaran web belum dicocokkan lebih dari 2 hari; 1 selisih settlement belum ditinjau\./); // A, B, C
  });

  it("tidak dikirim akhir pekan maupun sebelum jam ringkasan (sama dengan ringkasan jatuh tempo)", async () => {
    await scenario();
    expect(await enqueueSettlementDigest(new Date("2026-11-14T03:00:00Z"))).toBe(0); // Sabtu
    expect(await enqueueSettlementDigest(new Date("2026-11-15T03:00:00Z"))).toBe(0); // Minggu
    expect(await enqueueSettlementDigest(new Date("2026-11-11T22:00:00Z"))).toBe(0); // Kamis 05:00 WIB, sebelum jam 08
    expect(await digestRows()).toEqual([]);
    expect(await enqueueSettlementDigest(THU)).toBe(2);
  });

  it("hanya selisih (tak ada yang terlambat): isi hanya selisih dan tautan ke tab Selisih", async () => {
    await pay("DGS-F", "2026-11-11T05:00:00Z");
    await importCsv(w.fx.admin, csv(wrong("DGS-F")));
    for (const u of [w.fx.admin, w.fx.finance]) await device(u.userId);
    expect(await enqueueSettlementDigest(THU)).toBe(2);
    const r = (await digestRows())[0]!;
    expect(r.body).toMatch(/^1 selisih settlement belum ditinjau\. Impor laporan/);
    expect(r.body).not.toContain("belum dicocokkan lebih dari");
    expect(r.url).toBe("/integration-settlement?tab=SELISIH");
  });

  it("pengguna dapat mematikan kategorinya (pilihan pengguna dihormati); izin tetap menentukan siapa yang boleh memilih", async () => {
    await scenario();
    await setNotificationPreference(w.fx.finance, { category: "integration.settlement", enabled: false });
    expect(await enqueueSettlementDigest(THU)).toBe(1);
    expect((await digestRows()).map((x) => x.userId)).toEqual([w.fx.admin.userId]);
    await expect(setNotificationPreference(w.fx.staff, { category: "integration.settlement", enabled: false })).rejects.toMatchObject({ status: 403 });
  });

  it("hilang saat bersih: setelah laporan mencocokkan semuanya, hari kerja berikutnya tidak ada ringkasan", async () => {
    await scenario();
    expect(await enqueueSettlementDigest(THU)).toBe(2);
    await importCsv(w.fx.admin, csv(ok("DGS-A"), ok("DGS-B"), ok("DGS-C"), ok("DGS-F")));
    expect(await countSettlementAttention(prisma, FRI)).toEqual({ staleUnmatched: 0, mismatch: 0, staleDays: 2 });
    expect(await enqueueSettlementDigest(FRI)).toBe(0);
    expect(await digestRows()).toHaveLength(2); // hanya milik Kamis
  });
});
