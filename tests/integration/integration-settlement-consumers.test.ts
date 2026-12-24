import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Kunci VAPID sungguhan harus ada SEBELUM env() pertama dibaca: ringkasan harian hanya berjalan bila notifikasi desktop aktif.
vi.hoisted(async () => {
  const webpush = (await import("web-push")).default;
  const k = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = k.publicKey;
  process.env.VAPID_PRIVATE_KEY = k.privateKey;
  process.env.VAPID_SUBJECT = "mailto:admin@test.local";
});

import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { TODAY, addDays } from "../helpers/participant-payload";
import { importCsv, setPaidAt, settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { getNotifications } from "@/server/services/notifications";
import { countSettlementAttention, listSettlementMatches } from "@/server/services/integration-settlement";
import { reviewSettlementMatch } from "@/server/services/integration-settlement-review";
import { getPeriodChecklist } from "@/server/services/periods";
import { enqueueSettlementDigest } from "@/server/services/push";

/**
 * R7-E8 (tinjauan adversarial tahap 2): UJI LINTAS-KONSUMEN. Lonceng, ringkasan harian, kartu/ringkasan halaman, dan butir tutup buku `settlement-review` harus memberi ANGKA YANG SAMA
 * pada data yang sama, dan angka itu harus sama dengan ORACLE yang dihitung dari nol di sini (tanpa memakai `isSettlementReviewed`/`settlementNeedsAttention`): pembayaran web "perlu
 * perhatian" = (SELISIH, berapa pun umurnya) atau (BELUM dicocokkan dengan umur > 2 hari kalender WIB), DAN tidak ada catatan tinjauan yang dibuat SESUDAH keadaannya terakhir berubah.
 * Keadaan "berubah" = (status, alasan) berbeda dari sebelum impor; impor yang tidak mengubahnya tidak membuka kembali catatan. Skenario acak bersemi tetap: umur bayar acak, tiga berkas
 * bertanggal naik (settlement benar / nominal salah / refund), tinjauan acak di antaranya (Finance Manager atau Administrator, bergantian).
 */
type Step = "ok" | "nominal" | "refund";
type St = { status: "BELUM_DICOCOKKAN" | "COCOK" | "SELISIH"; reason: "NOMINAL_BERBEDA" | "REFUND_CHARGEBACK" | null };
const HDR = "Order ID,Transaction ID,Settlement Time,Gross Amount,Status";
const row = (mid: string, date: string, s: Step) => `${mid},${mid.toLowerCase()}-trx,${date} 03:00:00,${s === "nominal" ? 1_000_000 : 1_004_440},${s === "refund" ? "refund" : "settlement"}`;

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = <T,>(r: () => number, a: readonly T[]): T => a[Math.floor(r() * a.length)]!;

/** Hari kalender WIB (YYYY-MM-DD) dari sebuah instan. */
const wibDay = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** Hari kerja berikutnya (atau hari ini bila hari kerja) pukul 10:00 WIB — ringkasan harian hanya berjalan hari kerja sesudah jam ringkasan. */
function nextWeekday10(): Date {
  for (let k = 0; k < 4; k++) {
    const day = addDays(TODAY, k);
    const d = new Date(`${day}T10:00:00+07:00`);
    const wd = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6 && d.getTime() >= Date.now()) return d;
  }
  throw new Error("tidak ada hari kerja dalam 4 hari");
}

let w: SettlementWorld;
beforeEach(async () => { await resetDb(); w = await settlementWorld(); });

describe("lonceng = ringkasan harian = ringkasan halaman = butir tutup buku = oracle", () => {
  it.each([101, 202, 303])("skenario acak bersemi %i: 18 pembayaran web, 3 berkas bertanggal naik, tinjauan acak", async (seed) => {
    const r = rng(seed);
    const N = 18;
    const mids = Array.from({ length: N }, (_, i) => `XC${seed}-${String(i + 1).padStart(2, "0")}`);
    // umur bayar (hari): 0..1 baru, 2 tepat batas, 3+ terlambat; satu pembayaran tanpa waktu bayar diketahui
    const age = mids.map((_, i) => (i === 0 ? null : pick(r, [0, 1, 2, 2, 3, 4, 9, 20])));
    const pays: Awaited<ReturnType<SettlementWorld["web"]>>[] = [];
    for (const [i, m] of mids.entries()) {
      pays.push(await w.web(m));
      await setPaidAt(m, age[i] === null ? null : `${addDays(TODAY, -age[i]!)}T09:00:00+07:00`);
    }
    // oracle: keadaan per pembayaran, langkah perubahan terakhir, dan langkah tinjauan terakhir
    const state: St[] = mids.map(() => ({ status: "BELUM_DICOCOKKAN", reason: null }));
    const changedAt: number[] = mids.map(() => 0);
    const reviewedAt: number[] = mids.map(() => -1);
    let step = 0;
    const actors = [w.fx.finance, w.fx.admin];
    const doReviews = async () => {
      for (const [i, p] of pays.entries()) {
        if (r() < 0.35) {
          const st = state[i]!;
          const key = st.status === "BELUM_DICOCOKKAN" ? "BELUM_DICOCOKKAN" : st.status === "SELISIH" ? st.reason! : null;
          if (key === null) continue; // COCOK tidak dapat ditinjau
          step++;
          await reviewSettlementMatch(pick(r, actors), p.paymentId, { reason: `Tinjauan acak ${seed}-${i}-${step}`, reasonAtReview: key });
          reviewedAt[i] = step;
        }
      }
    };
    // bukti per pembayaran (urutan impor = urutan tanggal berkas: 10, 13, 16 Jan); aturan lengket ditulis ulang di sini dari dokumen, bukan disalin dari mesin
    const seen: { s: Step; date: string }[][] = mids.map(() => []);
    const decide = (i: number, s: Step, date: string): St => {
      seen[i]!.push({ s, date });
      const refunds = seen[i]!.filter((x) => x.s === "refund");
      if (refunds.length === 0) return s === "ok" ? { status: "COCOK", reason: null } : { status: "SELISIH", reason: "NOMINAL_BERBEDA" }; // tanpa baris lengket: berkas terakhir menentukan
      const latest = refunds.map((x) => x.date).sort().at(-1)!;
      const newer = seen[i]!.filter((x) => x.date > latest);
      return newer.length > 0 && newer.every((x) => x.s === "ok") ? { status: "COCOK", reason: null } : { status: "SELISIH", reason: "REFUND_CHARGEBACK" };
    };
    const applyFile = (steps: (Step | null)[], date: string) => {
      step++;
      steps.forEach((s, i) => {
        if (s === null) return;
        const before = state[i]!;
        const next = decide(i, s, date);
        if (next.status !== before.status || next.reason !== before.reason) changedAt[i] = step;
        state[i] = next;
      });
    };
    const files: (Step | null)[][] = [0, 1, 2].map(() => mids.map(() => pick(r, [null, null, "ok", "nominal", "refund"] as const)));
    for (const [k, f] of files.entries()) {
      const date = `2027-01-${String(10 + k * 3).padStart(2, "0")}`; // 10, 13, 16 Jan: naik
      const text = [HDR, ...mids.flatMap((m, i) => (f[i] ? [row(m, date, f[i]!)] : [])), `ASING-${seed}-${k},asing-trx,${date} 03:00:00,1,settlement`].join("\n");
      await importCsv(w.fx.admin, text, `xc-${seed}-${k}.csv`);
      applyFile(f, date);
      await doReviews();
    }

    // hitungan oracle pada saat `now`
    const expected = (now: Date) => {
      const today = wibDay(now);
      let stale = 0, mismatch = 0;
      mids.forEach((_, i) => {
        const st = state[i]!;
        const reviewed = reviewedAt[i]! > changedAt[i]!;
        if (reviewed) return;
        if (st.status === "SELISIH") mismatch++;
        else if (st.status === "BELUM_DICOCOKKAN" && age[i] !== null && daysBetween(addDays(TODAY, -age[i]!), today) > 2) stale++;
      });
      return { stale, mismatch };
    };

    const real = new Date();
    const want = expected(real);
    // 1) mesin hitungan bersama
    expect(await countSettlementAttention(prisma, real)).toMatchObject({ staleUnmatched: want.stale, mismatch: want.mismatch });
    // 2) lonceng (dua butir; butir bernilai 0 tidak tampil)
    for (const actor of [w.fx.admin, w.fx.finance]) {
      const bells = Object.fromEntries((await getNotifications(actor)).filter((n) => n.id.startsWith("settlement-")).map((n) => [n.id, n.count]));
      expect({ stale: bells["settlement-unmatched"] ?? 0, mismatch: bells["settlement-mismatch"] ?? 0 }, `lonceng ${actor.role}`).toEqual(want);
    }
    // 3) ringkasan halaman (kartu "belum ditinjau")
    const list = await listSettlementMatches(w.fx.admin, {});
    expect({ stale: list.summary.belumLebihDari2HariBelumDitinjau, mismatch: list.summary.selisihBelumDitinjau }).toEqual(want);
    // seluruh baris tetap tampil di tab statusnya (hitungan tab = jumlah pembayaran per status menurut oracle)
    expect(list.summary).toMatchObject({
      total: N, cocok: state.filter((s) => s.status === "COCOK").length, selisih: state.filter((s) => s.status === "SELISIH").length, belumDicocokkan: state.filter((s) => s.status === "BELUM_DICOCOKKAN").length,
    });
    // 4) butir peringatan tutup buku (bulan berjalan: semua tanggal bayar ≤ akhir bulan; tanpa waktu bayar → SELISIH tetap dihitung)
    const ym = { year: Number(TODAY.slice(0, 4)), month: Number(TODAY.slice(5, 7)) };
    const item = (await getPeriodChecklist(w.fx.finance, ym)).checks.find((c) => c.id === "settlement-review")!;
    const total = want.stale + want.mismatch;
    expect(item.ok, item.detail).toBe(total === 0);
    if (total > 0) {
      expect(item.detail).toContain(`${total} pembayaran web`);
      expect(item.detail).toContain(`(${want.mismatch} selisih, ${want.stale} belum dicocokkan`);
    }
    // 5) ringkasan harian pada hari kerja berikutnya (oracle dihitung pada instan itu)
    const next = nextWeekday10();
    const wantNext = expected(next);
    for (const u of [w.fx.admin, w.fx.finance]) await prisma.pushSubscription.create({ data: { userId: u.userId, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg", label: "Chrome" } });
    const queued = await enqueueSettlementDigest(next);
    if (wantNext.stale + wantNext.mismatch === 0) expect(queued).toBe(0);
    else {
      expect(queued).toBe(2);
      const body = (await prisma.notificationOutbox.findMany({ where: { category: "integration.settlement" } }))[0]!.body;
      const m1 = /(\d+) pembayaran web belum dicocokkan/.exec(body), m2 = /(\d+) selisih settlement belum ditinjau/.exec(body);
      expect({ stale: m1 ? Number(m1[1]) : 0, mismatch: m2 ? Number(m2[1]) : 0 }, body).toEqual(wantNext);
    }
    // sanity: skenario bermakna (ada yang ditinjau dan ada yang masih terhitung)
    expect(reviewedAt.some((x) => x > 0)).toBe(true);
  }, 300_000);
});
