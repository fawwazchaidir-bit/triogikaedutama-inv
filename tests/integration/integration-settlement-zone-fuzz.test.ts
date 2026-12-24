import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { backfillSettlementMatches, importSettlementCsv } from "@/server/services/integration-settlement";

/**
 * R7-F1 (tinjauan adversarial tahap 3): UJI PROPERTI zona waktu × peran kolom tanggal × urutan impor, melalui layanan SUNGGUHAN (parser → basis data → riwayat → keputusan).
 *
 * Uji properti E1 (`integration-settlement-fuzz.test.ts`) memakai jam tanpa zona; zona waktu hanya diuji dengan contoh tangan (`integration-settlement-date-role.test.ts`). Di sini setiap baris membawa
 * TITIK WAKTU nyata yang ditulis dengan akhiran zona acak (tanpa zona = WIB, Z, UTC, +00:00, -05:00, +09:00, WIB) pada jam yang sering dekat tengah malam WIB dan UTC. ORACLE ditulis terpisah dari
 * mesin: tanggal kalender WIB tiap titik waktu dihitung dengan `Intl.DateTimeFormat` zona `Asia/Jakarta` (bukan dengan aritmetika menit milik parser), lalu aturan lengket dinyatakan langsung dari
 * dokumen (kontrak §8.11 butir 3a): ada baris lengket ⇒ SELISIH, kecuali SEMUA baris lengket bertanggal dan berperan SATU peran yang dikenal, ada ≥ 1 baris berperan sama bertanggal (hari WIB)
 * STRICT lebih akhir daripada baris lengket terakhir, dan SEMUA baris seperti itu sah; bila tergantikan, hasil = keputusan berkas yang sedang diimpor atas baris bermasalah biasa.
 * Setiap pembayaran diimpor pada dua urutan berkas (urutan semula dan acak): status akhir = oracle pada keduanya.
 */
type Kind = "S" | "C" | "CH" | "CD" | "R" | "CB" | "PR" | "RT" | "CT" | "NOM" | "PEND" | "EXP" | "UNK" | "EMP" | "TRX";
type Role = "S" | "T" | "U";
interface Spec { kind: Kind; instant: number | null; text: string; role: Role }
const STICKY = new Set<Kind>(["CH", "CD", "R", "CB", "PR", "RT", "CT"]);
const OK = new Set<Kind>(["S", "C"]);
const KINDS: readonly Kind[] = ["S", "S", "S", "C", "CH", "CD", "R", "R", "CB", "PR", "RT", "CT", "NOM", "PEND", "EXP", "UNK", "EMP", "TRX"];
const GROSS = 1_004_440;
const ZONES: readonly { t: string; offMin: number }[] = [
  { t: "", offMin: 420 }, { t: "Z", offMin: 0 }, { t: "UTC", offMin: 0 }, { t: "+00:00", offMin: 0 }, { t: "-05:00", offMin: -300 }, { t: "+09:00", offMin: 540 }, { t: "WIB", offMin: 420 }, { t: "+07:00", offMin: 420 },
];
const HEADER: Record<Role, string> = { S: "Settlement Time", T: "Transaction Time", U: "Date" };
const pad = (n: number) => String(n).padStart(2, "0");

function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = <T,>(r: () => number, a: readonly T[]): T => a[Math.floor(r() * a.length)]!;
function shuffle<T>(r: () => number, a: readonly T[]): T[] { const o = [...a]; for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [o[i], o[j]] = [o[j]!, o[i]!]; } return o; }

/** Tanggal kalender di Asia/Jakarta untuk satu titik waktu — dari basis data zona waktu sistem, bukan dari aritmetika menit. */
const WIB = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" });
const wibDay = (ms: number): string => WIB.format(new Date(ms));

function genSpec(r: () => number, role: Role): Spec {
  const kind = pick(r, KINDS);
  if (r() < 0.08) return { kind, instant: null, text: "", role };
  const z = pick(r, ZONES);
  const day = 8 + Math.floor(r() * 8); // 8..15 Jan 2027
  const hour = pick(r, [0, 0, 1, 6, 7, 12, 16, 17, 17, 23, 23, Math.floor(r() * 24)]);
  const minute = pick(r, [0, 30, 59, Math.floor(r() * 60)]);
  const text = `2027-01-${pad(day)}${pick(r, [" ", "T"])}${pad(hour)}:${pad(minute)}:00${z.t}`;
  return { kind, instant: Date.UTC(2027, 0, day, hour, minute, 0) - z.offMin * 60_000, text, role };
}

function csvRow(mid: string, s: Spec): string {
  const trx = s.kind === "TRX" || s.kind === "RT" || s.kind === "CT" ? `${mid.toLowerCase()}-LAIN` : `${mid.toLowerCase()}-trx`;
  const amount = s.kind === "NOM" ? GROSS - 1000 : GROSS;
  const status = ({ S: "settlement", C: "capture", CH: "capture", CD: "capture", R: "refund", CB: "chargeback", PR: "partial_refund", NOM: "settlement", PEND: "pending", EXP: "expire", UNK: "sedang-diperiksa", EMP: "", TRX: "settlement", RT: "refund", CT: "capture" } as const)[s.kind];
  const fraud = ({ C: "accept", CH: "challenge", CD: "deny", CT: "challenge" } as Partial<Record<Kind, string>>)[s.kind] ?? "";
  return `${mid},${trx},${s.text},${amount},${status},${fraud}`;
}
const head = (role: Role) => `Order ID,Transaction ID,${HEADER[role]},Gross Amount,Status,Fraud Status`;

type State = "BELUM_DICOCOKKAN" | "COCOK" | "SELISIH";
const dayOf = (s: Spec): string | null => (s.instant === null ? null : wibDay(s.instant));

/** Keputusan atas satu pembayaran setelah berkas terakhir (`files` = baris pembayaran itu per berkas, urutan impor; berkas tanpa baris pembayaran ini sudah dibuang pemanggil). */
function decide(files: Spec[][]): "COCOK" | "SELISIH" {
  const cur = files[files.length - 1]!;
  const seen = new Set<string>();
  const evidence: Spec[] = [];
  for (const f of files) for (const s of f) { const k = `${s.kind}|${dayOf(s)}|${s.role}`; if (!seen.has(k)) { seen.add(k); evidence.push(s); } }
  const sticky = evidence.filter((s) => STICKY.has(s.kind));
  if (sticky.length === 0) return cur.some((s) => !OK.has(s.kind)) ? "SELISIH" : "COCOK";
  const roles = new Set(sticky.map((s) => s.role));
  let replaced = false;
  if (sticky.every((s) => s.instant !== null) && roles.size === 1 && !roles.has("U")) {
    const role = [...roles][0]!;
    const latest = sticky.map((s) => dayOf(s)!).sort().at(-1)!;
    const newer = evidence.filter((s) => s.instant !== null && s.role === role && dayOf(s)! > latest);
    replaced = newer.length > 0 && newer.every((s) => OK.has(s.kind));
  }
  if (!replaced) return "SELISIH";
  return cur.some((s) => !OK.has(s.kind) && !STICKY.has(s.kind)) ? "SELISIH" : "COCOK";
}

function oracle(perFile: Spec[][], order: number[]): State {
  let state: State = "BELUM_DICOCOKKAN";
  const so_far: Spec[][] = [];
  for (const f of order) {
    const rows = perFile[f]!;
    if (rows.length === 0) continue;
    so_far.push(rows);
    state = decide(so_far);
  }
  return state;
}

const N_PAY = 14;
const mids = Array.from({ length: N_PAY }, (_, i) => `ZF-${String(i + 1).padStart(2, "0")}`);
let w: SettlementWorld;

beforeAll(async () => {
  await resetDb();
  w = await settlementWorld();
  for (const m of mids) await w.web(m);
}, 120_000);
afterAll(async () => { await prisma.$disconnect(); });

async function resetSettlement(): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE "integration_settlement_reviews", "integration_settlement_rows", "integration_settlement_matches", "integration_settlement_batches" RESTART IDENTITY CASCADE`);
  expect(await backfillSettlementMatches(prisma)).toEqual({ created: N_PAY, skipped: [] });
}
const finalStates = async (): Promise<State[]> => {
  const rows = await prisma.integrationSettlementMatch.findMany({ where: { midtransOrderId: { in: mids } } });
  const by = new Map(rows.map((x) => [x.midtransOrderId, x.status]));
  return mids.map((m) => by.get(m)!);
};

describe("properti zona waktu × peran tanggal × urutan impor (oracle berbasis Intl Asia/Jakarta)", () => {
  it("120 skenario acak × 2 urutan (240 permutasi) atas 3–4 berkas: status akhir = oracle; pembayaran berbaris lengket tergantikan, tertahan karena peran lain, dan tertahan karena hari WIB sama semuanya terjangkau", async () => {
    const rand = rng(20261224);
    let permutations = 0, sticky = 0, cocokAfterSticky = 0, heldSameDayOnly = 0;
    for (let iter = 0; iter < 120; iter++) {
      const K = 3 + (iter % 2);
      const roles: Role[] = Array.from({ length: K }, () => pick(rand, ["S", "S", "S", "T", "T", "U"] as const));
      const perPay: Spec[][][] = mids.map(() => Array.from({ length: K }, (_, f) => {
        const n = rand() < 0.35 ? 0 : rand() < 0.7 ? 1 : 2;
        const rows: Spec[] = [];
        for (let i = 0; i < n; i++) { const s = genSpec(rand, roles[f]!); if (!rows.some((x) => x.kind === s.kind && x.text === s.text)) rows.push(s); }
        return rows;
      }));
      const texts = Array.from({ length: K }, (_, f) => [head(roles[f]!), ...mids.flatMap((m, i) => perPay[i]![f]!.map((s) => csvRow(m, s))), `ASING-${iter}-${f},asing-trx,2027-01-05 03:00:00,1000,settlement,`].join("\n"));
      const orders = [Array.from({ length: K }, (_, i) => i), shuffle(rand, Array.from({ length: K }, (_, i) => i))];
      for (const order of orders) {
        await resetSettlement();
        for (const f of order) await importSettlementCsv(w.fx.admin, { fileName: `zf-${iter}-f${f}.csv`, text: texts[f]! });
        const got = await finalStates();
        const want = mids.map((_, i) => oracle(perPay[i]!, order));
        const bad = got.map((g, i) => (g === want[i] ? null : { mid: mids[i], order, got: g, want: want[i], files: perPay[i]!.map((fl) => fl.map((s) => `${s.kind}@${s.text || "-"}[${s.role}]`)) })).filter(Boolean);
        expect(bad, `iter ${iter} order ${order.join(",")}`).toEqual([]);
        permutations++;
        mids.forEach((_, i) => {
          const all = perPay[i]!.flat();
          if (!all.some((s) => STICKY.has(s.kind))) return;
          sticky++;
          if (want[i] === "COCOK") cocokAfterSticky++;
          // lengket tertahan hanya karena hari WIB sama: ada baris sah berperan sama yang jam UTC-nya "lebih akhir" tetapi hari WIB-nya sama dengan baris lengket terakhir
          const stickyRows = all.filter((s) => STICKY.has(s.kind) && s.instant !== null);
          if (want[i] === "SELISIH" && stickyRows.length > 0 && stickyRows.every((s) => s.role === stickyRows[0]!.role)) {
            const last = stickyRows.map((s) => s.instant!).reduce((a, b) => Math.max(a, b));
            const lastDay = wibDay(last);
            if (all.some((s) => OK.has(s.kind) && s.instant !== null && s.role === stickyRows[0]!.role && s.instant > last && wibDay(s.instant) === lastDay)) heldSameDayOnly++;
          }
        });
      }
    }
    console.log(`[fuzz zona] permutasi=${permutations} pembayaran-berbaris-lengket=${sticky} berakhir-COCOK=${cocokAfterSticky} tertahan-hari-WIB-sama=${heldSameDayOnly}`);
    expect(permutations).toBe(240);
    expect(sticky).toBeGreaterThan(1500); // semai tetap: 2574
    expect(cocokAfterSticky).toBeGreaterThan(50); // semai tetap: 82 — penggantian oleh baris sah berperan sama pada hari WIB berikutnya benar-benar terjangkau
    expect(heldSameDayOnly).toBeGreaterThan(10); // semai tetap: 19 — baris sah "lebih akhir" menurut jam tetapi hari WIB-nya sama tidak menggantikan (inti T2-1 zona)
  }, 900_000);
});
