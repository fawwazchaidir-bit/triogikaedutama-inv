/**
 * P-11 (audit P0): uji mutasi yang dapat diulang. Setiap mutan mengganti SATU potongan teks yang unik di satu berkas sumber, lalu menjalankan test
 * targetnya — test WAJIB gagal (mutan "mati"). Berkas selalu dipulihkan (juga bila runner dihentikan). Mutan yang tetap hidup = test kurang tajam.
 *
 *   npm run test:mutation              # semua mutan (DB test dipakai test integrasi; jangan jalankan vitest lain bersamaan)
 *   npm run test:mutation -- B-06      # hanya mutan yang id-nya memuat "B-06"
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

interface Mutant { id: string; why: string; file: string; find: string; replace: string; targets: { project: "unit" | "integration"; file: string; t?: string }[] }
const root = path.resolve(import.meta.dirname, "../..");
const mutants = JSON.parse(readFileSync(path.join(root, "scripts/mutation/mutants.json"), "utf8")) as Mutant[];
const filter = process.argv[2];
const selected = filter ? mutants.filter((m) => m.id.includes(filter)) : mutants;
if (!selected.length) { console.error(`Tidak ada mutan yang cocok dengan "${filter}"`); process.exit(2); }

let restore: (() => void) | null = null;
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { restore?.(); process.exit(130); });

// Garis dasar: setiap target harus LULUS tanpa mutan — agar "gagal" di bawah memang disebabkan mutan, bukan test yang sudah merah.
const run = (t: Mutant["targets"][number]) => execFileSync("npx", ["vitest", "run", "--project", t.project, t.file, ...(t.t ? ["-t", t.t] : [])], { cwd: root, stdio: "pipe", env: process.env });
for (const t of new Map(selected.flatMap((m) => m.targets).map((t) => [`${t.project}:${t.file}:${t.t ?? ""}`, t])).values()) {
  try { run(t); } catch { console.error(`Garis dasar gagal: ${t.project}:${t.file} sudah merah tanpa mutan — perbaiki dulu.`); process.exit(2); }
}

const results: { id: string; killed: boolean; detail: string }[] = [];
for (const m of selected) {
  const file = path.join(root, m.file);
  const original = readFileSync(file, "utf8");
  const count = original.split(m.find).length - 1;
  if (count !== 1) { results.push({ id: m.id, killed: false, detail: `potongan teks ditemukan ${count}× (harus tepat 1) — perbarui mutants.json` }); continue; }
  restore = () => writeFileSync(file, original);
  writeFileSync(file, original.replace(m.find, m.replace));
  const failed: string[] = [];
  try {
    for (const t of m.targets) {
      try { run(t); }
      catch { failed.push(`${t.project}:${t.file}${t.t ? ` -t ${t.t}` : ""}`); }
    }
  } finally { restore(); restore = null; }
  results.push({ id: m.id, killed: failed.length > 0, detail: failed.length ? `gagal (benar): ${failed.join(", ")}` : `SEMUA test target lulus — mutan HIDUP (${m.why})` });
  console.log(`${failed.length ? "✔ mati " : "✘ HIDUP"} ${m.id} — ${results.at(-1)!.detail}`);
}
const alive = results.filter((r) => !r.killed);
console.log(`\n${results.length - alive.length}/${results.length} mutan mati.`);
process.exit(alive.length ? 1 : 0);
