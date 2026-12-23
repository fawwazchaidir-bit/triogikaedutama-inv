import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { resetDb } from "../helpers/db";
import { settlementWorld, type SettlementWorld } from "../helpers/settlement";
import { backfillSettlementMatches, importSettlementCsv } from "@/server/services/integration-settlement";

/**
 * R7-E1 (tinjauan adversarial tahap 2): UJI PROPERTI pencocokan settlement terhadap URUTAN impor, dengan ORACLE yang ditulis TERPISAH dari mesin (`settlement-match.ts`),
 * langsung dari aturan yang dinyatakan dokumen (kontrak §8.11 butir 3a), bukan dengan menyalin kodenya:
 *   • Bukti = semua baris yang pernah diimpor untuk pembayaran itu (baris kembar = isi sama + tanggal sama dihitung sekali).
 *   • Ada baris LENGKET (refund/chargeback atau capture dengan fraud selain accept) ⇒ SELISIH, kecuali SEMUA baris yang bertanggal STRICT lebih akhir daripada baris lengket TERAKHIR
 *     sah (settlement/capture-accept, nominal dan id transaksi sama) dan ada minimal satu; baris lengket tanpa tanggal tidak pernah tergantikan; baris tanpa tanggal tidak pernah "lebih baru".
 *   • PERAN TANGGAL (R7-F1, T2-1): setiap berkas punya kolom tanggal berperan S (Settlement Time), T (Transaction Time), atau U (judul generik "Date" = tak dikenal); peran dibawa ke setiap barisnya.
 *     Baris lengket hanya dapat digantikan bila SEMUA baris lengket berperan SATU peran yang dikenal (S atau T) dan penggantinya berperan SAMA; baris peran lain tidak dibandingkan (tidak menggantikan,
 *     tidak menghalangi); baris kembar = isi sama + tanggal sama + peran sama.
 *   • PENGGANTIAN HANYA MEMBATALKAN BARIS LENGKET (R7-F2, T2-2): bila baris lengket tergantikan, hasil = keputusan berkas yang SEDANG diimpor atas baris bermasalah biasa (nominal beda, pending,
 *     status asing, ID transaksi lain, sel status kosong) — ada satu ⇒ SELISIH, tidak ada ⇒ COCOK. Berkas terakhir menentukan untuk alasan biasa (#134a), seperti pembayaran tanpa baris lengket.
 *   • Tanpa baris lengket: berkas TERAKHIR yang memuat pembayaran itu menentukan (ada satu baris tidak sah ⇒ SELISIH, selain itu COCOK).
 *   • Pembayaran yang tidak ada di sebuah berkas tidak berubah oleh berkas itu.
 *   • R7-F5 (T2-5): refund dan capture + challenge yang membawa ID transaksi LAIN (kind RT/CT) adalah baris LENGKET juga (status/fraud didahulukan atas ID transaksi); settlement ber-ID lain (TRX) tetap alasan biasa.
 * Properti yang diperiksa pada banyak permutasi urutan impor atas berkas-berkas yang SAMA: (1) status akhir = oracle; (2) untuk pembayaran yang punya baris lengket di berkas mana pun:
 * (2a) bila bukti seluruhnya TIDAK menggantikan baris lengket ⇒ SELISIH pada SEMUA permutasi; (2b) bila tidak ada baris bermasalah biasa di berkas mana pun ⇒ status akhir IDENTIK pada semua permutasi
 * (tidak bergantung urutan). Pembayaran berbaris lengket TERGANTIKAN yang juga punya baris bermasalah biasa bergantung pada berkas yang terakhir diimpor — itu DESAIN (#134a), bukan cacat: sebelum R7-F2
 * (2b) berlaku tanpa syarat justru karena cacat T2-2 (baris bermasalah di berkas pengganti dibuang), dan oracle (1) tetap mengunci hasil setiap permutasi persis; (3) matches append-only (tidak ada baris
 * tersimpan yang berubah) dan jumlah baris tersimpan = jumlah baris berkas.
 */

/** R7-F5 (T2-5): RT = refund dan CT = capture + challenge yang membawa ID transaksi LAIN — tetap LENGKET (dipakai hanya oleh uji properti R7-F5 di bawah; daftar KINDS/KINDS2 lama tidak berubah). */
type Kind = "S" | "C" | "CH" | "CD" | "R" | "CB" | "PR" | "NOM" | "PEND" | "EXP" | "UNK" | "EMP" | "TRX" | "RT" | "CT";
/** Peran kolom tanggal berkas (R7-F1): S = Settlement Time, T = Transaction Time, U = judul generik "Date" (tak dikenal). */
type Role = "S" | "T" | "U";
interface Spec { kind: Kind; date: string | null; role: Role }
const STICKY: readonly Kind[] = ["CH", "CD", "R", "CB", "PR", "RT", "CT"];
const OK: readonly Kind[] = ["S", "C"];
const GROSS = 1_004_440;

/** Baris CSV untuk satu spesifikasi: kolom Order ID, Transaction ID, Settlement Time, Gross Amount, Status, Fraud Status. */
function csvRow(mid: string, s: Spec): string {
  const trx = s.kind === "TRX" || s.kind === "RT" || s.kind === "CT" ? `${mid.toLowerCase()}-LAIN` : `${mid.toLowerCase()}-trx`;
  const amount = s.kind === "NOM" ? GROSS - 1000 : GROSS;
  const status = ({ S: "settlement", C: "capture", CH: "capture", CD: "capture", R: "refund", CB: "chargeback", PR: "partial_refund", NOM: "settlement", PEND: "pending", EXP: "expire", UNK: "sedang-diperiksa", EMP: "", TRX: "settlement", RT: "refund", CT: "capture" } as const)[s.kind];
  const fraud = ({ C: "accept", CH: "challenge", CD: "deny", CT: "challenge" } as Partial<Record<Kind, string>>)[s.kind] ?? "";
  return `${mid},${trx},${s.date ? `${s.date} 03:00:00` : ""},${amount},${status},${fraud}`;
}
const DATE_HEADER: Record<Role, string> = { S: "Settlement Time", T: "Transaction Time", U: "Date" };
const hdr = (role: Role) => `Order ID,Transaction ID,${DATE_HEADER[role]},Gross Amount,Status,Fraud Status`;

// ───────────────────────────── oracle (terpisah dari mesin) ─────────────────────────────
type Verdict = "OK" | "STICKY" | "BAD";
const verdictOf = (k: Kind): Verdict => (OK.includes(k) ? "OK" : STICKY.includes(k) ? "STICKY" : "BAD");
type State = "BELUM_DICOCOKKAN" | "COCOK" | "SELISIH";

/**
 * Nasib baris lengket terhadap SELURUH bukti `seen` (tidak bergantung urutan impor): NONE = tidak ada baris lengket; REPLACED = SEMUA baris lengket tergantikan; HELD = tetap berlaku.
 * Dapat digantikan hanya bila semua baris lengket bertanggal dan berperan SATU peran yang dikenal (S atau T), dan ada ≥ 1 baris berperan SAMA bertanggal STRICT lebih akhir daripada baris lengket
 * terakhir dan SEMUA baris seperti itu sah.
 */
type Fate = "NONE" | "HELD" | "REPLACED";
function stickyFate(seen: Spec[]): Fate {
  const sticky = seen.filter((r) => verdictOf(r.kind) === "STICKY");
  if (sticky.length === 0) return "NONE";
  if (sticky.some((r) => r.date === null)) return "HELD";
  // R7-F1: dapat digantikan hanya bila semua baris lengket berperan SATU peran yang dikenal; penggantinya wajib berperan sama
  const roles = new Set(sticky.map((r) => r.role));
  if (roles.size !== 1 || roles.has("U")) return "HELD";
  const role = [...roles][0]!;
  const latest = sticky.map((r) => r.date!).sort().at(-1)!;
  const newer = seen.filter((r) => r.date !== null && r.role === role && r.date > latest);
  return newer.length > 0 && newer.every((r) => verdictOf(r.kind) === "OK") ? "REPLACED" : "HELD";
}

/** Keadaan akhir satu pembayaran setelah berkas-berkas diimpor dalam `order` (indeks berkas). `files[f]` = baris pembayaran itu di berkas f (dalam urutan berkas). */
function oracle(files: Spec[][], order: number[]): State {
  let state: State = "BELUM_DICOCOKKAN";
  const seen: Spec[] = [];
  for (const f of order) {
    const rows = files[f]!;
    if (rows.length === 0) continue;
    // baris kembar (isi sama + tanggal sama + peran sama) dihitung sekali — di seluruh berkas dan di dalam berkas
    for (const r of rows) if (!seen.some((x) => x.kind === r.kind && x.date === r.date && x.role === r.role)) seen.push(r);
    const fate = stickyFate(seen);
    if (fate === "NONE") {
      state = rows.some((r) => verdictOf(r.kind) !== "OK") ? "SELISIH" : "COCOK";
      continue;
    }
    // R7-F2 (T2-2): penggantian hanya membatalkan baris LENGKET; baris bermasalah biasa di berkas yang sedang diimpor tetap menentukan (berkas terakhir menentukan, #134a) ⇒ SELISIH
    state = fate === "REPLACED" && !rows.some((r) => verdictOf(r.kind) === "BAD") ? "COCOK" : "SELISIH";
  }
  return state;
}

// ───────────────────────────── pembangkit acak bersemi tetap ─────────────────────────────
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const DATES = ["2027-01-10", "2027-01-12", "2027-01-15", "2027-01-15", "2027-01-20", null];
const KINDS: Kind[] = ["S", "S", "S", "C", "C", "CH", "CD", "R", "R", "CB", "PR", "NOM", "NOM", "PEND", "EXP", "UNK", "EMP", "TRX"];
const pick = <T,>(r: () => number, a: readonly T[]): T => a[Math.floor(r() * a.length)]!;
function shuffle<T>(r: () => number, a: readonly T[]): T[] { const o = [...a]; for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [o[i], o[j]] = [o[j]!, o[i]!]; } return o; }

/** Peran kolom tanggal berkas pada uji properti urutan (R7-F1): condong ke S agar penggantian oleh peran sama tetap sering terjadi. */
const ROLES: readonly Role[] = ["S", "S", "S", "T", "T", "U"];
const roleCount: Record<Role, number> = { S: 0, T: 0, U: 0 };

const N_PAY = 24;
const mids = Array.from({ length: N_PAY }, (_, i) => `FZ-${String(i + 1).padStart(2, "0")}`);
let w: SettlementWorld;

beforeAll(async () => {
  await resetDb();
  w = await settlementWorld();
  for (const m of mids) await w.web(m);
}, 120_000);
afterAll(async () => { await prisma.$disconnect(); });

/** Kosongkan seluruh jejak pencocokan lalu buat ulang baris pencocokan dari pembayaran yang ada (setara dengan DB baru, tanpa membuat pembayaran lagi). */
async function resetSettlement(): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE "integration_settlement_reviews", "integration_settlement_rows", "integration_settlement_matches", "integration_settlement_batches" RESTART IDENTITY CASCADE`);
  const r = await backfillSettlementMatches(prisma);
  expect(r).toEqual({ created: N_PAY, skipped: [] });
}
const finalStates = async (): Promise<State[]> => {
  const rows = await prisma.integrationSettlementMatch.findMany({ where: { midtransOrderId: { in: mids } } });
  const by = new Map(rows.map((x) => [x.midtransOrderId, x.status]));
  return mids.map((m) => by.get(m)!);
};

describe("properti urutan impor (oracle independen)", () => {
  it("70 skenario acak × 3 urutan impor (210 permutasi) atas 4–5 berkas bertumpuk: status akhir = oracle; baris lengket tertahan ⇒ SELISIH di semua urutan; tanpa baris bermasalah biasa ⇒ tidak bergantung urutan (R7-F2)", async () => {
    const rand = rng(20261222);
    let permutations = 0, stickyTotal = 0, stickyChecked = 0, flips = 0, replaced = 0, crossRoleHeld = 0, heldChecked = 0, replacedWithBad = 0, lastFileDecides = 0, f2Selisih = 0;
    for (let iter = 0; iter < 70; iter++) {
      const K = 4 + (iter % 2);
      // R7-F1: peran kolom tanggal PER BERKAS (aliran acak terpisah agar struktur baris di bawah tetap persis seperti sebelum peran ada); condong ke S supaya penggantian tetap sering terjadi
      const roleRand = rng(910_000 + iter);
      const fileRoles: Role[] = Array.from({ length: K }, () => pick(roleRand, ROLES));
      for (const r of fileRoles) roleCount[r]++;
      // per pembayaran: baris per berkas (0–2 baris; tanpa dua baris berisi sama dengan tanggal berbeda di berkas yang sama — itu diuji terpisah di bawah)
      const files: Spec[][][] = mids.map(() => Array.from({ length: K }, (_, f) => {
        const n = rand() < 0.4 ? 0 : rand() < 0.75 ? 1 : 2;
        const rows: Spec[] = [];
        for (let i = 0; i < n; i++) { const s: Spec = { kind: pick(rand, KINDS), date: pick(rand, DATES), role: fileRoles[f]! }; if (!rows.some((x) => x.kind === s.kind)) rows.push(s); }
        return rows;
      }));
      const text = (f: number): string => [hdr(fileRoles[f]!), ...mids.flatMap((m, i) => files[i]![f]!.map((s) => csvRow(m, s))), `ASING-${iter}-${f},asing-trx,2027-01-05 03:00:00,1000,settlement,`].join("\n");
      const texts = Array.from({ length: K }, (_, f) => text(f));
      const orders = [Array.from({ length: K }, (_, i) => i), shuffle(rand, Array.from({ length: K }, (_, i) => i)), shuffle(rand, Array.from({ length: K }, (_, i) => i))];
      const results: State[][] = [];
      for (const order of orders) {
        await resetSettlement();
        let storedRows = 0;
        for (const f of order) {
          const before = await prisma.integrationSettlementRow.count();
          await importSettlementCsv(w.fx.admin, { fileName: `iter${iter}-f${f}.csv`, text: texts[f]! });
          storedRows += texts[f]!.split("\n").length - 1;
          expect(await prisma.integrationSettlementRow.count()).toBe(before + texts[f]!.split("\n").length - 1);
        }
        expect(await prisma.integrationSettlementRow.count()).toBe(storedRows);
        const got = await finalStates();
        const want = mids.map((_, i) => oracle(files[i]!, order));
        const bad = got.map((g, i) => (g === want[i] ? null : { mid: mids[i], order, got: g, want: want[i], files: files[i] })).filter(Boolean);
        expect(bad, `iter ${iter} order ${order.join(",")}`).toEqual([]);
        results.push(got);
        permutations++;
      }
      // pembayaran dengan baris lengket di mana pun (R7-F2: properti dipecah dua; lihat kepala berkas)
      mids.forEach((_, i) => {
        const all = files[i]!.flat();
        const hasSticky = all.some((s) => verdictOf(s.kind) === "STICKY");
        const hasBad = all.some((s) => verdictOf(s.kind) === "BAD");
        const fate = stickyFate(all);
        if (hasSticky) {
          stickyTotal++;
          const distinct = [...new Set(results.map((r) => r[i]))];
          // (2a) bukti seluruhnya TIDAK menggantikan baris lengket ⇒ SELISIH pada SEMUA permutasi, ada atau tidak baris bermasalah biasa
          if (fate === "HELD") { heldChecked++; expect(distinct, `iter ${iter} ${mids[i]} tertahan lengket tetapi tidak SELISIH di semua urutan: ${JSON.stringify(files[i])} → ${results.map((r) => r[i]).join("/")}`).toEqual(["SELISIH"]); }
          // (2b) tanpa baris bermasalah biasa di berkas mana pun ⇒ identik pada semua permutasi (tidak bergantung urutan)
          if (!hasBad) { stickyChecked++; expect(distinct.length, `iter ${iter} ${mids[i]} bergantung urutan: ${JSON.stringify(files[i])} → ${results.map((r) => r[i]).join("/")}`).toBe(1); }
          // lengket TERGANTIKAN + baris bermasalah biasa: berkas terakhir menentukan (desain, #134a); oracle (1) sudah mengunci setiap permutasi persis
          if (fate === "REPLACED" && hasBad) { replacedWithBad++; if (distinct.length > 1) lastFileDecides++; f2Selisih += results.filter((r) => r[i] === "SELISIH").length; }
        }
        if (new Set(results.map((r) => r[i])).size > 1) flips++;
        // cakupan R7-F1: ada pembayaran berbaris lengket yang berakhir COCOK (penggantian peran sama) DAN yang tetap SELISIH padahal ada baris sah lebih akhir berperan lain
        if (hasSticky && results[0]![i] === "COCOK") replaced++;
        const stickyRoles = new Set(files[i]!.flat().filter((s) => verdictOf(s.kind) === "STICKY").map((s) => s.role));
        const laterOtherRole = files[i]!.flat().some((s) => verdictOf(s.kind) === "OK" && s.date !== null && !stickyRoles.has(s.role));
        if (hasSticky && stickyRoles.size === 1 && !stickyRoles.has("U") && laterOtherRole && results[0]![i] === "SELISIH") crossRoleHeld++;
      });
    }
    expect(permutations).toBe(210);
    expect(stickyTotal).toBeGreaterThan(300); // semai tetap: lihat log; sama dengan ambang sebelum R7-F2 (semua pembayaran berbaris lengket tetap diperiksa — kini lewat (2a), (2b), atau oracle penggantian)
    expect(stickyChecked).toBeGreaterThan(200); // (2b) semai tetap: 301
    // R7-F1: ketiga peran benar-benar dipakai, penggantian oleh peran sama terjadi, dan baris sah berperan lain terbukti tidak menggantikan
    expect(roleCount.S).toBeGreaterThan(0); expect(roleCount.T).toBeGreaterThan(0); expect(roleCount.U).toBeGreaterThan(0);
    expect(replaced).toBeGreaterThan(35); // semai tetap: 50 (62 sebelum R7-F2: 12 pembayaran yang dulu COCOK karena cacat T2-2 kini SELISIH)
    expect(crossRoleHeld).toBeGreaterThan(150); // semai tetap: 222
    // R7-F2: cabang (2a) dan cabang penggantian + baris bermasalah biasa benar-benar terjangkau, termasuk permutasi yang hasilnya BERBEDA menurut berkas terakhir
    expect(heldChecked).toBeGreaterThan(800); // semai tetap: 1104
    expect(replacedWithBad).toBeGreaterThan(20); // semai tetap: 36
    expect(f2Selisih).toBeGreaterThan(25); // semai tetap: 42 permutasi yang dulu COCOK (cacat T2-2) kini SELISIH
    expect(lastFileDecides).toBeGreaterThan(10); // semai tetap: 25
    console.log(`[fuzz E1] permutasi=${permutations} pembayaran-berbaris-lengket=${stickyTotal} lengket-tanpa-baris-bermasalah-biasa(2b)=${stickyChecked} lengket-tertahan(2a)=${heldChecked} pembayaran-yang-hasilnya-berbeda-menurut-urutan(non-lengket,sesuai-desain)=${flips} peran-berkas(S/T/U)=${roleCount.S}/${roleCount.T}/${roleCount.U} lengket-digantikan=${replaced} lengket-bertahan-karena-peran-lain=${crossRoleHeld} F2:digantikan+bermasalah-biasa=${replacedWithBad} F2:permutasi-SELISIH-karena-berkas-terakhir=${f2Selisih} F2:bergantung-berkas-terakhir=${lastFileDecides}`);
  }, 900_000);

  it("PARTISI: baris-baris yang SAMA (dengan isi kembar bertanggal berbeda) diimpor dalam SATU berkas atau terpecah di beberapa berkas ⇒ status akhir = oracle untuk pembayaran berbaris lengket, dan identik bila tidak ada baris bermasalah biasa (R7-F2)", async () => {
    const rand = rng(77031);
    const KINDS2: Kind[] = ["S", "S", "C", "R", "R", "CH", "CB", "NOM"];
    const DATES2 = ["2027-01-10", "2027-01-12", "2027-01-15", "2027-01-20"];
    let compared = 0, identical = 0, byDesign = 0;
    for (let iter = 0; iter < 30; iter++) {
      // per pembayaran: 1–4 baris berurutan; isi yang sama boleh berulang dengan tanggal berbeda (yang diuji)
      // R7-F1: satu berkas hanya punya SATU kolom tanggal, jadi seluruh iterasi (berkas tunggal maupun terpecah) memakai satu peran; ketiganya bergiliran (S dominan)
      const role: Role = (["S", "S", "T", "S", "T", "U"] as const)[iter % 6]!;
      const rows: Spec[][] = mids.map(() => Array.from({ length: 1 + Math.floor(rand() * 4) }, () => ({ kind: pick(rand, KINDS2), date: pick(rand, DATES2), role })));
      const maxRows = Math.max(...rows.map((r) => r.length));
      // A: satu berkas memuat semuanya
      const single = [hdr(role), ...mids.flatMap((m, i) => rows[i]!.map((s) => csvRow(m, s))), `ASING-A-${iter},asing-trx,2027-01-05 03:00:00,1000,settlement,`].join("\n");
      // B: baris ke-j dari tiap pembayaran masuk berkas ke-j (berkas diimpor berurutan)
      const split = Array.from({ length: maxRows }, (_, j) => [hdr(role), ...mids.flatMap((m, i) => (rows[i]![j] ? [csvRow(m, rows[i]![j]!)] : [])), `ASING-B${j}-${iter},asing-trx,2027-01-05 03:00:00,1000,settlement,`].join("\n"));
      await resetSettlement();
      await importSettlementCsv(w.fx.admin, { fileName: `a-${iter}.csv`, text: single });
      const a = await finalStates();
      await resetSettlement();
      for (const [j, t] of split.entries()) await importSettlementCsv(w.fx.admin, { fileName: `b-${iter}-${j}.csv`, text: t });
      const b = await finalStates();
      mids.forEach((m, i) => {
        const hasSticky = rows[i]!.some((s) => verdictOf(s.kind) === "STICKY");
        if (!hasSticky) return;
        compared++;
        const wantA = oracle([rows[i]!], [0]);
        const wantB = oracle(rows[i]!.map((s) => [s]), rows[i]!.map((_, j) => j));
        expect({ iter, m, rows: rows[i], single: a[i], split: b[i] }).toEqual({ iter, m, rows: rows[i], single: wantA, split: wantB });
        // R7-F2: tanpa baris bermasalah biasa, status identik pada berkas tunggal dan terpecah. Dengan baris bermasalah biasa + baris lengket TERGANTIKAN, berkas yang memuatnya (tunggal) atau berkas
        // TERAKHIR (terpecah) menentukan — desain #134a (mis. berkas terakhir hanya memuat challenge lama yang sudah tergantikan ⇒ COCOK, sedangkan berkas tunggal memuat NOM ⇒ SELISIH); oracle di atas mengunci keduanya persis.
        if (!rows[i]!.some((s) => verdictOf(s.kind) === "BAD")) { identical++; expect(a[i], `iter ${iter} ${m}: berkas tunggal ≠ terpecah untuk ${JSON.stringify(rows[i])}`).toBe(b[i]); }
        else if (a[i] !== b[i]) byDesign++;
      });
    }
    console.log(`[fuzz E1 partisi] dibandingkan=${compared} identik-wajib(tanpa-baris-bermasalah-biasa)=${identical} berbeda-menurut-desain(berkas-terakhir)=${byDesign}`);
    expect(compared).toBeGreaterThan(300); // semai tetap: 570
    expect(identical).toBeGreaterThan(300); // semai tetap: 449
    expect(byDesign).toBeGreaterThan(2); // semai tetap: 5 (berkas terakhir menentukan terbukti terjangkau)
  }, 600_000);
  it("R7-F5 (T2-5, #134a): refund (RT) dan capture + challenge (CT) ber-ID transaksi LAIN lengket seperti yang ber-ID sama — 24 skenario acak × 3 urutan impor (72 permutasi): status akhir = oracle yang sama; tertahan ⇒ SELISIH di semua urutan; tanpa baris bermasalah biasa ⇒ tidak bergantung urutan", async () => {
    const rand = rng(20261223);
    // RT/CT sering; TRX (settlement ber-ID lain) tetap alasan BIASA (BAD, non-lengket) sebagai pembanding; daftar KINDS lama di atas tidak diubah
    const KINDS5: Kind[] = ["S", "S", "S", "C", "C", "RT", "RT", "CT", "R", "CH", "NOM", "TRX"];
    let permutations = 0, otherIdSticky = 0, held = 0, heldOtherOnly = 0, replacedOtherOnly = 0, plainOnlyOrder = 0;
    for (let iter = 0; iter < 24; iter++) {
      const K = 4;
      const roleRand = rng(930_000 + iter);
      const fileRoles: Role[] = Array.from({ length: K }, () => pick(roleRand, ROLES));
      const files: Spec[][][] = mids.map(() => Array.from({ length: K }, (_, f) => {
        const n = rand() < 0.4 ? 0 : rand() < 0.75 ? 1 : 2;
        const rows: Spec[] = [];
        for (let i = 0; i < n; i++) { const sp: Spec = { kind: pick(rand, KINDS5), date: pick(rand, DATES), role: fileRoles[f]! }; if (!rows.some((x) => x.kind === sp.kind)) rows.push(sp); }
        return rows;
      }));
      const texts = Array.from({ length: K }, (_, f) => [hdr(fileRoles[f]!), ...mids.flatMap((m, i) => files[i]![f]!.map((sp) => csvRow(m, sp))), `ASING-F5-${iter}-${f},asing-trx,2027-01-05 03:00:00,1000,settlement,`].join("\n"));
      const orders = [Array.from({ length: K }, (_, i) => i), shuffle(rand, Array.from({ length: K }, (_, i) => i)), shuffle(rand, Array.from({ length: K }, (_, i) => i))];
      const results: State[][] = [];
      for (const order of orders) {
        await resetSettlement();
        for (const f of order) await importSettlementCsv(w.fx.admin, { fileName: `f5-iter${iter}-f${f}.csv`, text: texts[f]! });
        const got = await finalStates();
        const want = mids.map((_, i) => oracle(files[i]!, order));
        const bad = got.map((g, i) => (g === want[i] ? null : { mid: mids[i], order, got: g, want: want[i], files: files[i] })).filter(Boolean);
        expect(bad, `iter ${iter} order ${order.join(",")}`).toEqual([]);
        results.push(got);
        permutations++;
      }
      mids.forEach((_, i) => {
        const all = files[i]!.flat();
        const hasOtherSticky = all.some((sp) => sp.kind === "RT" || sp.kind === "CT");
        const stickyKinds = all.filter((sp) => verdictOf(sp.kind) === "STICKY");
        const hasBad = all.some((sp) => verdictOf(sp.kind) === "BAD");
        if (hasOtherSticky) otherIdSticky++;
        if (stickyKinds.length === 0) return;
        const distinct = [...new Set(results.map((r) => r[i]))];
        const fate = stickyFate(all);
        // (2a) bukti seluruhnya TIDAK menggantikan baris lengket ⇒ SELISIH pada SEMUA permutasi (juga bila lengketnya hanya refund/fraud ber-ID lain — sebelum R7-F5 itu COCOK pada urutan tertentu)
        if (fate === "HELD") { held++; if (stickyKinds.every((sp) => sp.kind === "RT" || sp.kind === "CT")) heldOtherOnly++; expect(distinct, `iter ${iter} ${mids[i]} tertahan lengket tetapi tidak SELISIH di semua urutan: ${JSON.stringify(files[i])} → ${results.map((r) => r[i]).join("/")}`).toEqual(["SELISIH"]); }
        // (2b) tanpa baris bermasalah biasa di berkas mana pun ⇒ identik pada semua permutasi
        if (!hasBad) { expect(distinct.length, `iter ${iter} ${mids[i]} bergantung urutan: ${JSON.stringify(files[i])} → ${results.map((r) => r[i]).join("/")}`).toBe(1); if (fate === "REPLACED" && stickyKinds.every((sp) => sp.kind === "RT" || sp.kind === "CT")) { replacedOtherOnly++; expect(distinct).toEqual(["COCOK"]); } }
        else if (distinct.length > 1) plainOnlyOrder++;
      });
    }
    console.log(`[fuzz F5] permutasi=${permutations} pembayaran-dengan-RT/CT=${otherIdSticky} tertahan(2a)=${held} tertahan-hanya-ber-ID-lain=${heldOtherOnly} tergantikan-hanya-ber-ID-lain(COCOK)=${replacedOtherOnly} bergantung-berkas-terakhir(desain)=${plainOnlyOrder}`);
    expect(permutations).toBe(72);
    expect(otherIdSticky).toBeGreaterThan(200); // semai tetap: 304
    expect(held).toBeGreaterThan(200); // semai tetap: 388
    expect(heldOtherOnly).toBeGreaterThan(60); // semai tetap: 177 — lengketnya HANYA refund/fraud ber-ID lain: inti T2-5 benar-benar terjangkau
    expect(replacedOtherOnly).toBeGreaterThan(5); // semai tetap: 9 — dan penggantiannya (COCOK) juga terjangkau
  }, 600_000);
});
