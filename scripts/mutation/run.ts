/**
 * P-11 (audit P0) + R6-B2 (audit PR #6): uji mutasi yang dapat diulang. Setiap mutan mengganti SATU potongan teks yang unik — di satu berkas sumber
 * (`kind` kosong/"file") atau di definisi fungsi trigger / CHECK constraint basis data TEST (`kind: "sql"`) — lalu menjalankan test targetnya.
 *
 * Mutan dinyatakan MATI hanya bila ada test target yang lulus pada garis dasar lalu GAGAL karena ASSERTION (laporan JSON vitest: status "failed",
 * pesan diawali `AssertionError` atau galat baku matcher `expect` — lihat ASSERTION — dan bukan galat koneksi). Crash, timeout, galat tingkat berkas, atau galat non-assertion dicatat CRASH/TIMEOUT dan
 * membuat exit ≠ 0 — tidak pernah dihitung "mati". Potongan teks yang tidak ditemukan tepat 1× = INVALID. Exit 0 hanya bila semua mutan MATI.
 * Berkas dan definisi basis data selalu dipulihkan (juga saat runner dihentikan; definisi SQL yang belum pulih dicatat di out/pending-restore.json
 * dan dipulihkan di awal run berikutnya). Laporan: scripts/mutation/out/report.json.
 *
 *   npm run test:mutation              # semua mutan (DB test dipakai test integrasi; jangan jalankan vitest lain bersamaan)
 *   npm run test:mutation -- B-06      # hanya mutan yang id-nya memuat "B-06"
 */
import "dotenv/config";
import { spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

type Target = { project: "unit" | "integration"; file: string; t?: string };
type SqlRef = { function: string } | { constraint: { table: string; name: string } };
interface Mutant { id: string; why: string; kind?: "file" | "sql"; file?: string; sql?: SqlRef; find: string; replace: string; targets: Target[] }
type Status = "KILLED" | "SURVIVED" | "CRASH" | "TIMEOUT" | "INVALID";
interface Outcome { status: Status; failedTests: string[]; firstMessage: string }

const root = path.resolve(import.meta.dirname, "../..");
const outDir = path.join(root, "scripts/mutation/out");
const pendingFile = path.join(outDir, "pending-restore.json");
mkdirSync(outDir, { recursive: true });
const mutants = JSON.parse(readFileSync(path.join(root, "scripts/mutation/mutants.json"), "utf8")) as Mutant[];
const filter = process.argv[2];
const selected = filter ? mutants.filter((m) => m.id.includes(filter)) : mutants;
if (!selected.length) { console.error(`Tidak ada mutan yang cocok dengan "${filter}"`); process.exit(2); }

// Klien basis data HANYA untuk TEST_DATABASE_URL (sama dengan tests/helpers/integration-env.ts) — tidak pernah DATABASE_URL.
const testUrl = process.env.TEST_DATABASE_URL;
const needsDb = selected.some((m) => m.kind === "sql");
if (needsDb && !testUrl) { console.error("TEST_DATABASE_URL belum diatur — mutan SQL butuh basis data test"); process.exit(2); }
if (testUrl && /prod/i.test(testUrl)) { console.error("TEST_DATABASE_URL tampak seperti database produksi — dibatalkan"); process.exit(2); }
const db = testUrl ? new PrismaClient({ datasourceUrl: testUrl }) : null;

// ── definisi SQL: baca / terapkan / pulihkan ──
const q1 = async <T>(sql: string, ...args: unknown[]): Promise<T> => ((await db!.$queryRawUnsafe(sql, ...args)) as Record<string, T>[]).map((r) => Object.values(r)[0] as T)[0]!;
async function readDef(ref: SqlRef): Promise<string> {
  if ("function" in ref) return q1<string>("SELECT pg_get_functiondef($1::regprocedure)", ref.function);
  return q1<string>("SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE t.relname = $1 AND c.conname = $2", ref.constraint.table, ref.constraint.name);
}
function applySql(ref: SqlRef, def: string, notValid: boolean): string {
  if ("function" in ref) return def;
  const { table, name } = ref.constraint;
  return `ALTER TABLE "${table}" DROP CONSTRAINT "${name}", ADD CONSTRAINT "${name}" ${def}${notValid ? " NOT VALID" : ""}`;
}
/** Pulihkan definisi asli. CHECK dipulihkan TERVALIDASI: baris uji yang hanya sah di bawah mutan dibuang dulu (TRUNCATE tabel itu — DB test saja;
 *  setiap test integrasi memulai dengan resetDb, jadi tidak ada data yang hilang artinya). */
async function restoreDef(ref: SqlRef, original: string): Promise<void> {
  if (!("function" in ref)) await db!.$executeRawUnsafe(`TRUNCATE TABLE "${ref.constraint.table}" RESTART IDENTITY CASCADE`);
  await db!.$executeRawUnsafe(applySql(ref, original, false));
  if ((await readDef(ref)) !== original) throw new Error("definisi sesudah pemulihan berbeda dari aslinya — pulihkan manual (hanya DB test)");
}
type Pending = { id: string; kind: "file"; file: string; original: string; mutated: string } | { id: string; kind: "sql"; ref: SqlRef; original: string; mutated: string };
/** Mutan yang tertinggal (runner mati keras: SIGKILL, terminal ditutup). Dipulihkan HANYA bila keadaan sekarang tepat sama dengan teks mutan yang
 *  dicatat — bila berbeda (berkas diubah, pindah branch, DB di-migrate ulang), runner berhenti dan meminta pemeriksaan manual (tidak menimpa buta). */
async function restorePending(): Promise<void> {
  if (!existsSync(pendingFile)) return;
  const p = JSON.parse(readFileSync(pendingFile, "utf8")) as Pending;
  const current = p.kind === "file" ? readFileSync(path.join(root, p.file), "utf8") : await readDef(p.ref);
  if (current === p.original) { rmSync(pendingFile); return; }
  if (current !== p.mutated) throw new Error(`mutan ${p.id} tertinggal di ${pendingFile}, tetapi ${p.kind === "file" ? p.file : "definisi basis data"} sudah berubah sejak itu — periksa manual lalu hapus berkas itu`);
  console.error(`Memulihkan mutan ${p.id} yang tertinggal dari run sebelumnya…`);
  if (p.kind === "file") writeFileSync(path.join(root, p.file), p.original); else await restoreDef(p.ref, p.original);
  rmSync(pendingFile);
}

let restoreFile: (() => void) | null = null;
let restoreDb: (() => Promise<void>) | null = null;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => {
  restoreFile?.();
  void (restoreDb ? restoreDb() : Promise.resolve()).finally(() => process.exit(130));
});

// ── menjalankan target & mengklasifikasi ──
interface JsonReport { success: boolean; numPassedTests: number; numFailedTests: number; numFailedTestSuites: number; testResults: { name: string; message: string; assertionResults: { fullName: string; status: string; failureMessages: string[] }[] }[] }
const tmp = mkdtempSync(path.join(os.tmpdir(), "mutasi-"));
// Kegagalan ASSERTION = AssertionError, atau galat baku yang dilempar matcher `expect` vitest sendiri (bukan kode yang diuji):
// `rejects`/`resolves` mendapat hasil sebaliknya, dan matcher yang menerima nilai bertipe salah (mis. toHaveProperty atas undefined).
const ASSERTION = /^(AssertionError\b|Error: promise (resolved|rejected) .* instead of (rejecting|resolving)|TypeError: \.\w+\(\) expects )/;
const CONNECTION = /P1001|P1017|Can't reach database|Connection terminated|ECONNREFUSED|Timed out fetching a new connection|terminating connection/;
const key = (t: Target) => `${t.project}:${t.file}:${t.t ?? ""}`;
function runTarget(t: Target): { report: JsonReport | null; timedOut: boolean; stderr: string } {
  const out = path.join(tmp, "r.json");
  rmSync(out, { force: true });
  const r = spawnSync("npx", ["vitest", "run", "--project", t.project, t.file, ...(t.t ? ["-t", t.t] : []), "--reporter=json", `--outputFile=${out}`],
    { cwd: root, env: process.env, encoding: "utf8", timeout: 15 * 60_000, maxBuffer: 64 * 1024 * 1024 });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" || !!r.signal;
  let report: JsonReport | null = null;
  try { report = JSON.parse(readFileSync(out, "utf8")) as JsonReport; } catch { report = null; }
  return { report, timedOut, stderr: (r.stderr ?? "").slice(-2000) };
}
function classify(t: Target, run: ReturnType<typeof runTarget>, baseline: Set<string>): Outcome {
  if (run.timedOut) return { status: "TIMEOUT", failedTests: [], firstMessage: "batas waktu 15 menit" };
  const r = run.report;
  if (!r) return { status: "CRASH", failedTests: [], firstMessage: `laporan JSON tidak ada: ${run.stderr.split("\n").slice(-3).join(" ")}` };
  const fileErr = r.testResults.find((f) => f.message);
  if (fileErr) return { status: "CRASH", failedTests: [], firstMessage: `galat tingkat berkas: ${fileErr.message.split("\n")[0]}` };
  if (r.success) return { status: "SURVIVED", failedTests: [], firstMessage: "" };
  const failed = r.testResults.flatMap((f) => f.assertionResults).filter((a) => a.status === "failed");
  const assertion = failed.filter((a) => baseline.has(`${key(t)}::${a.fullName}`)
    && a.failureMessages.some((m) => ASSERTION.test(m.split("\n")[0]!) && !CONNECTION.test(m)));
  if (assertion.length) return { status: "KILLED", failedTests: assertion.map((a) => a.fullName), firstMessage: assertion[0]!.failureMessages[0]!.split("\n")[0]!.slice(0, 300) };
  const msg = failed[0]?.failureMessages[0]?.split("\n")[0] ?? `test suite gagal (${r.numFailedTestSuites})`;
  return { status: /timed out/i.test(msg) ? "TIMEOUT" : "CRASH", failedTests: failed.map((a) => a.fullName), firstMessage: msg.slice(0, 300) };
}

async function main(): Promise<number> {
  await restorePending();
  // Garis dasar: setiap target LULUS tanpa mutan, dengan ≥ 1 test benar-benar berjalan (saringan -t yang tidak cocok = galat).
  const baseline = new Set<string>();
  for (const t of new Map(selected.flatMap((m) => m.targets).map((t) => [key(t), t])).values()) {
    const run = runTarget(t);
    const r = run.report;
    if (!r || !r.success || r.numFailedTests > 0 || r.numPassedTests < 1 || r.testResults.some((f) => f.message)) {
      console.error(`Garis dasar gagal: ${key(t)} — ${!r ? "laporan tidak ada" : r.numPassedTests < 1 ? "tidak ada test yang berjalan (periksa -t)" : "sudah merah tanpa mutan"}. Perbaiki dulu.`);
      return 2;
    }
    for (const f of r.testResults) for (const a of f.assertionResults) if (a.status === "passed") baseline.add(`${key(t)}::${a.fullName}`);
  }

  const results: ({ id: string; kind: string } & Outcome)[] = [];
  for (const m of selected) {
    const kind = m.kind ?? "file";
    const outcomes: Outcome[] = [];
    if (kind === "file") {
      const file = path.join(root, m.file!);
      const original = readFileSync(file, "utf8");
      const count = original.split(m.find).length - 1;
      if (count !== 1) { results.push({ id: m.id, kind, status: "INVALID", failedTests: [], firstMessage: `potongan teks ditemukan ${count}× (harus tepat 1) — perbarui mutants.json` }); console.log(`✘ INVALID ${m.id}`); continue; }
      const mutated = original.replace(m.find, m.replace);
      writeFileSync(pendingFile, JSON.stringify({ id: m.id, kind: "file", file: m.file!, original, mutated } satisfies Pending));
      restoreFile = () => { writeFileSync(file, original); rmSync(pendingFile, { force: true }); };
      writeFileSync(file, mutated);
      try { for (const t of m.targets) outcomes.push(classify(t, runTarget(t), baseline)); } finally { restoreFile(); restoreFile = null; }
    } else {
      const ref = m.sql!;
      const original = await readDef(ref);
      const count = original.split(m.find).length - 1;
      if (count !== 1) { results.push({ id: m.id, kind, status: "INVALID", failedTests: [], firstMessage: `potongan teks ditemukan ${count}× di definisi basis data (harus tepat 1)` }); console.log(`✘ INVALID ${m.id}`); continue; }
      const mutated = original.replace(m.find, m.replace);
      writeFileSync(pendingFile, JSON.stringify({ id: m.id, kind: "sql", ref, original, mutated: "" } satisfies Pending));
      restoreDb = async () => {
        await restoreDef(ref, original);
        rmSync(pendingFile, { force: true });
      };
      try {
        await db!.$executeRawUnsafe(applySql(ref, mutated, true));
        const installed = await readDef(ref);
        if (!installed.includes(m.replace)) throw new Error(`mutan ${m.id} tidak terpasang`);
        writeFileSync(pendingFile, JSON.stringify({ id: m.id, kind: "sql", ref, original, mutated: installed } satisfies Pending));
        for (const t of m.targets) outcomes.push(classify(t, runTarget(t), baseline));
      } finally { await restoreDb(); restoreDb = null; }
    }
    // Basis data harus tetap sehat sesudah mutan: bila tidak, hasil tidak dapat dipercaya.
    if (db) {
      const ok = await db.$queryRawUnsafe("SELECT 1").then(() => true, () => false);
      if (!ok) { console.error(`Basis data test tidak menjawab sesudah ${m.id} — dihentikan`); return 2; }
    }
    const killed = outcomes.find((o) => o.status === "KILLED");
    const worst = killed ?? outcomes.find((o) => o.status === "CRASH" || o.status === "TIMEOUT") ?? { status: "SURVIVED" as const, failedTests: [], firstMessage: `SEMUA test target lulus — mutan HIDUP (${m.why})` };
    results.push({ id: m.id, kind, ...worst });
    console.log(`${worst.status === "KILLED" ? "✔ mati " : `✘ ${worst.status}`} ${m.id} — ${worst.status === "KILLED" ? `assertion gagal: ${worst.failedTests[0]}` : worst.firstMessage}`);
  }
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const counts = Object.fromEntries((["KILLED", "SURVIVED", "CRASH", "TIMEOUT", "INVALID"] as Status[]).map((s) => [s, results.filter((r) => r.status === s).length]));
  writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ head, at: new Date().toISOString(), filter: filter ?? null, counts, results }, null, 2));
  console.log(`\n${counts.KILLED}/${results.length} mutan mati karena assertion (hidup ${counts.SURVIVED}, crash ${counts.CRASH}, timeout ${counts.TIMEOUT}, invalid ${counts.INVALID}) — head ${head.slice(0, 7)}`);
  return counts.KILLED === results.length ? 0 : 1;
}

main().then(
  async (code) => { await db?.$disconnect(); rmSync(tmp, { recursive: true, force: true }); process.exit(code); },
  async (e: unknown) => { console.error(e); await restoreDb?.().catch(() => {}); restoreFile?.(); await db?.$disconnect(); process.exit(2); },
);
