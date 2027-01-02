import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * R7-B2 (INSTRUKSI §3 butir 5): pengguna sistem integrasi (`users.isSystem = true`, bukan manusia, tidak dapat login) harus tersaring dari SEMUA enumerasi pengguna —
 * daftar pengguna, hitungan Administrator, penerima notifikasi push, pencarian akun login. Penjaga statis ini memindai `src/` agar kode BARU dari `main`
 * (yang tidak mengenal pengguna sistem) tidak diam-diam menghitung/menotifikasi pengguna sistem: setiap `user.findMany/findFirst/count/aggregate/groupBy` wajib
 * memuat `isSystem` pada argumennya, kecuali yang tercantum di ALLOWED beserta alasannya. Perilakunya diuji di `system-user.test.ts` dan `push-notifications.test.ts`.
 */
const SRC = path.resolve(import.meta.dirname, "../../src");
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
});
/** Teks argumen panggilan yang kurung buka-nya di indeks `open` (pencocokan kurung seimbang; string/template tidak dipertimbangkan — cukup untuk argumen objek Prisma). */
const argsAt = (src: string, open: number): string => {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
};
const CALL = /\.user\.(findMany|findFirst|count|aggregate|groupBy)\s*\(/g;
/** Enumerasi yang sengaja TIDAK memfilter pengguna sistem (path relatif terhadap src/ → alasan). Kosong = tidak ada pengecualian. */
const ALLOWED: Record<string, string> = {};

describe("enumerasi pengguna menyaring pengguna sistem integrasi", () => {
  const files = walk(SRC);
  const found: { file: string; call: string; ok: boolean }[] = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(CALL)) {
      const open = m.index! + m[0].length - 1;
      found.push({ file: path.relative(SRC, f), call: m[1]!, ok: /\bisSystem\b/.test(argsAt(src, open)) });
    }
  }

  it("penjaga memang menemukan enumerasi pengguna yang dikenal (bukan lulus karena memindai kosong)", () => {
    const where = (file: string) => found.filter((x) => x.file === file).map((x) => x.call).sort();
    expect(where("server/services/users.ts")).toEqual(["count", "findMany"]);
    expect(where("server/services/push.ts")).toEqual(["findMany"]);
    expect(where("server/services/auth.ts")).toEqual(["findFirst"]);
  });

  it("setiap findMany/findFirst/count/aggregate/groupBy pada user memuat isSystem", () => {
    const bad = found.filter((x) => !x.ok && !(`${x.file}` in ALLOWED)).map((x) => `${x.file}: user.${x.call}`);
    expect(bad, "enumerasi pengguna tanpa filter isSystem — tambahkan `isSystem: false` atau catat alasannya di ALLOWED").toEqual([]);
  });

  it("tidak ada SQL mentah yang menyusuri tabel users sebagai sumber utama (JOIN atribusi pembuat/pencatat di laporan boleh)", () => {
    const hits: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/\bFROM\s+"?users"?\b/gi)) hits.push(`${path.relative(SRC, f)}: ${src.slice(m.index!, m.index! + 40).replace(/\s+/g, " ")}`);
    }
    expect(hits).toEqual([]);
  });
});
