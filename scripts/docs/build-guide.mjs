// Membangun TIGA panduan pengguna per peran dari satu sumber: docs/panduan/bab/*.md + figures.json + img/ → docs/panduan/dist/
//   Panduan-Staf-Administrasi-Keuangan.{html,pdf} · Panduan-Finance-Manager.{html,pdf} · Panduan-Administrator.{html,pdf}   (+ *-mandiri.html dengan --embed)
// Pemakaian: node scripts/docs/build-guide.mjs [--no-pdf] [--embed] [--only STAFF,FINANCE,ADMIN]
//
// ─── Penanda di berkas bab (Markdown) ───────────────────────────────────────────────────────────────────────────────────────
//  • Baris pertama berkas (opsional):  <!--roles:STAFF,FINANCE,ADMIN-->   → bab hanya dimuat pada panduan peran tersebut (bawaan: semua).
//  • Blok khusus peran (tidak boleh bersarang), masing-masing pada barisnya sendiri:
//        <!--role:FINANCE,ADMIN-->
//        … hanya tampil pada panduan Finance Manager & Administrator …
//        <!--/role-->
//  • Nomor bab/bagian DITULIS APA ADANYA pada judul ("# Bab 5 — Invoice", "## 5.5 Verifikasi …") sebagai ID sumber, lalu DINOMORI ULANG otomatis per panduan
//    (bagian yang tidak dimuat tidak meninggalkan lubang nomor). Rujukan silang memakai token {{ref:5.5}} (atau {{ref:5}}) → nomor baru; bila yang dirujuk
//    tidak dimuat pada panduan itu, build GAGAL dan menunjuk berkas/baris sehingga kalimatnya dipindah ke dalam blok peran yang sama.
//  • Gambar: {{fig:id}} pada baris sendiri (data di figures.json). Setiap gambar harus dipakai oleh ≥ 1 panduan.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { marked } from "marked";
import sharp from "sharp";
import { chromium } from "playwright";

const ROOT = path.resolve("docs/panduan");
const OUT = path.join(ROOT, "dist");
const SMALL = path.join(OUT, "img");
mkdirSync(SMALL, { recursive: true });
const args = process.argv.slice(2);
const embed = args.includes("--embed");
const noPdf = args.includes("--no-pdf");
const onlyArg = args.find((a) => a.startsWith("--only="))?.slice(7) ?? (args.includes("--only") ? args[args.indexOf("--only") + 1] : "");
const figs = JSON.parse(readFileSync(path.join(ROOT, "figures.json"), "utf8"));
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const GUIDES = {
  STAFF: {
    slug: "Panduan-Staf-Administrasi-Keuangan", label: "Staf Administrasi Keuangan",
    audience: "Untuk Staf Administrasi Keuangan: menginput data, mengajukan, mencatat, dan mencocokkan — tanpa wewenang menyetujui atau mengoreksi.",
  },
  FINANCE: {
    slug: "Panduan-Finance-Manager", label: "Finance Manager",
    audience: "Untuk Finance Manager: menyetujui dan menerbitkan, mengoreksi lewat pembalikan, memfinalisasi rekonsiliasi, menutup buku, dan memantau dashboard.",
  },
  ADMIN: {
    slug: "Panduan-Administrator", label: "Administrator",
    audience: "Untuk Administrator (pemilik sistem): pengguna dan peran, pengaturan, penomoran, pajak, bagan akun dan saldo awal, integrasi, audit log, dan keamanan.",
  },
};
const ROLES = Object.keys(GUIDES);
const targets = (onlyArg ? onlyArg.split(",") : ROLES).filter((r) => GUIDES[r]);

// ─── Pra-pemrosesan Markdown ──────────────────────────────────────────────────────────────────────────────────────────────
const files = readdirSync(path.join(ROOT, "bab")).filter((f) => f.endsWith(".md")).sort();
const source = new Map(files.map((f) => [f, readFileSync(path.join(ROOT, "bab", f), "utf8")]));
const fail = (msg) => { console.error(`GAGAL: ${msg}`); process.exit(1); };

/** Memuat bab hanya bila perannya termasuk; menyaring blok peran; mengembalikan baris + nomor baris asal. */
function filterRoles(file, md, role) {
  const lines = md.split("\n");
  const head = lines[0]?.match(/^<!--roles:([A-Z,]+)-->\s*$/);
  if (head) {
    const set = head[1].split(",");
    for (const r of set) if (!GUIDES[r]) fail(`${file}:1 peran tidak dikenal "${r}"`);
    if (!set.includes(role)) return null;
  }
  const out = [];
  let block = null;
  lines.forEach((line, i) => {
    if (i === 0 && head) return;
    const open = line.match(/^<!--role:([A-Z,]+)-->\s*$/);
    if (open) {
      if (block) fail(`${file}:${i + 1} blok peran tidak boleh bersarang`);
      block = open[1].split(",");
      for (const r of block) if (!GUIDES[r]) fail(`${file}:${i + 1} peran tidak dikenal "${r}"`);
      return;
    }
    if (/^<!--\/role-->\s*$/.test(line)) { if (!block) fail(`${file}:${i + 1} penutup blok tanpa pembuka`); block = null; return; }
    if (block && !block.includes(role)) return;
    out.push({ text: line, n: i + 1 });
  });
  if (block) fail(`${file}: blok peran tidak ditutup`);
  return out;
}

const usedFigs = new Set();
const missingFigs = [];

async function small(id) {
  const dst = path.join(SMALL, `${id}.jpg`);
  await sharp(path.join(ROOT, "img", `${id}.jpg`)).resize({ width: 1100, withoutEnlargement: true }).jpeg({ quality: 72, mozjpeg: true }).toFile(dst);
  return dst;
}

async function buildGuide(role) {
  const g = GUIDES[role];
  // 1) saring peran + nomori ulang judul
  const idMap = new Map(); // ID sumber → nomor baru
  const parts = [];
  let chapterNo = 0, sectionNo = 0, curOld = null;
  for (const f of files) {
    const filtered = filterRoles(f, source.get(f), role);
    if (!filtered) continue;
    const lines = [];
    for (const { text, n } of filtered) {
      let m;
      if ((m = text.match(/^# Bab (\d+) — (.*)$/))) {
        chapterNo++; sectionNo = 0; curOld = m[1];
        idMap.set(m[1], String(chapterNo));
        lines.push({ text: `# Bab ${chapterNo} — ${m[2]}`, n, f });
      } else if ((m = text.match(/^## (\d+\.\d+[a-z]?) (.*)$/))) {
        if (!curOld || !m[1].startsWith(`${curOld}.`)) fail(`${f}:${n} nomor bagian "${m[1]}" tidak cocok dengan bab induknya`);
        sectionNo++;
        idMap.set(m[1], `${chapterNo}.${sectionNo}`);
        lines.push({ text: `## ${chapterNo}.${sectionNo} ${m[2]}`, n, f });
      } else lines.push({ text, n, f });
    }
    parts.push({ f, lines });
  }
  // 2) rujukan silang + gambar
  const toc = [];
  let figNo = 0;
  let body = "";
  for (const { f, lines } of parts) {
    const figHtml = [];
    const md = lines.map(({ text, n }) => {
      let t = text.replace(/\{\{ref:([0-9]+(?:\.[0-9]+[a-z]?)?)\}\}/g, (_, id) => {
        const v = idMap.get(id);
        if (!v) fail(`${f}:${n} rujukan {{ref:${id}}} menunjuk bagian yang TIDAK dimuat pada panduan ${g.label} — pindahkan kalimatnya ke blok peran yang sama`);
        return v;
      });
      t = t.replace(/^\{\{fig:([a-z0-9-]+)\}\}$/, (_, id) => {
        if (!figs[id]) { missingFigs.push(`${f}:${n} ${id}`); return ""; }
        usedFigs.add(id);
        figHtml.push(id);
        return `\n<!--FIG:${id}-->\n`;
      });
      if (/\{\{ref:/.test(t)) fail(`${f}:${n} token rujukan tidak valid: ${t.trim().slice(0, 80)}`);
      return t;
    }).join("\n");
    let html = marked.parse(md, { gfm: true });
    for (const id of figHtml) {
      const fg = figs[id];
      figNo++;
      const src = embed ? `data:image/jpeg;base64,${(await sharp(await small(id)).toBuffer()).toString("base64")}` : `img/${id}.jpg`;
      if (!embed) await small(id);
      const legend = fg.marks.length ? `<ol class="legend">${fg.marks.map((m) => `<li value="${m.n}"><span class="n">${m.n}</span><span>${esc(m.text)}</span></li>`).join("")}</ol>` : "";
      html = html.replace(`<!--FIG:${id}-->`, `<figure id="fig-${id}"><figcaption class="ft">Gambar ${figNo} — ${esc(fg.title)}</figcaption><img src="${src}" alt="${esc(fg.title)}" ><p class="cap">${esc(fg.caption)}</p>${legend}</figure>`);
    }
    html = html.replace(/<h([12])>(.*?)<\/h\1>/g, (_, lv, t) => {
      const slug = `s-${toc.length}`;
      toc.push({ lv: Number(lv), t: t.replace(/<[^>]+>/g, ""), slug });
      return `<h${lv} id="${slug}">${t}</h${lv}>`;
    });
    body += `<section class="bab">${html}</section>\n`;
  }
  return { role, g, body, toc, figNo, chapterNo };
}

const CSS = `
:root{--brand:#8a0f35;--ink:#1c1917;--muted:#57534e;--line:#e7e5e4}
*{box-sizing:border-box} body{font:14px/1.6 "Inter","Segoe UI",system-ui,sans-serif;color:var(--ink);margin:0;background:#fff}
main{max-width:900px;margin:0 auto;padding:24px}
.cover{min-height:92vh;display:flex;flex-direction:column;justify-content:center;border-left:10px solid var(--brand);padding-left:32px;page-break-after:always}
.cover h1{font-size:40px;margin:0 0 8px;color:var(--brand)} .cover p{font-size:18px;color:var(--muted);margin:4px 0} .cover .role{font-size:26px;color:var(--ink);font-weight:700;margin:10px 0 2px}
.cover .aud{font-size:15px;max-width:620px;margin-top:10px} .cover .fam{font-size:13px;margin-top:26px;border-top:1px solid var(--line);padding-top:10px;max-width:620px}
h1{font-size:26px;color:var(--brand);border-bottom:2px solid var(--brand);padding-bottom:6px;margin-top:0;page-break-before:always}
.bab:first-of-type h1{page-break-before:auto}
h2{font-size:19px;margin-top:28px;border-bottom:1px solid var(--line);padding-bottom:3px} h3{font-size:16px;margin-top:22px}
table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px} th,td{border:1px solid var(--line);padding:6px 9px;text-align:left;vertical-align:top} th{background:#f5f5f4}
blockquote{margin:12px 0;padding:8px 14px;border-left:4px solid var(--brand);background:#fdf2f5;color:#44403c}
code,pre{background:#f5f5f4;border-radius:4px;font-size:12.5px} code{padding:1px 4px} pre{padding:10px;overflow:auto}
figure{margin:16px 0;border:1px solid var(--line);border-radius:8px;padding:10px;page-break-inside:avoid;background:#fafaf9}
figure img{width:100%;height:auto;border:1px solid var(--line);border-radius:4px;display:block}
.ft{font-weight:600;font-size:13px;color:var(--brand);margin-bottom:6px}
.cap{margin:8px 0 4px;color:var(--muted);font-size:12.5px}
.legend{list-style:none;padding:0;margin:6px 0 0;font-size:12.5px} .legend li{display:flex;gap:8px;margin:3px 0;align-items:flex-start}
.n{flex:none;width:19px;height:19px;border-radius:50%;background:#dc2626;color:#fff;font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;margin-top:1px}
.toc ul{list-style:none;padding:0;columns:1} .toc li{margin:2px 0} .toc .l1{font-weight:600;margin-top:8px} .toc .l2{padding-left:18px;font-size:12.5px} .toc a{color:var(--ink);text-decoration:none}
.toc{page-break-after:always} .toc-h{border:0;margin-top:0}
@media print{main{max-width:none;padding:0} h2,h3{page-break-after:avoid}}
`;
const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

function render({ g, body, toc, figNo, chapterNo }, role) {
  const tocHtml = `<nav class="toc"><h2 class="toc-h">Daftar Isi</h2><ul>${toc.filter((t) => t.lv <= 2).map((t) => `<li class="l${t.lv}"><a href="#${t.slug}">${t.t}</a></li>`).join("")}</ul></nav>`;
  const fam = ROLES.filter((r) => r !== role).map((r) => `<b>${GUIDES[r].label}</b>`).join(" · ");
  const cover = `<header class="cover"><h1>Panduan Pengguna</h1><p><b>Trilogika Financial Management System</b></p><div class="role">${g.label}</div><p class="aud">${g.audience}</p>`
    + `<p>${figNo} tangkapan layar bernomor · ${chapterNo} bab + lampiran</p><p>Versi ${today}</p>`
    + `<p class="fam">Panduan ini satu dari tiga, masing-masing untuk satu peran. Panduan lain: ${fam}. Nomor bab disusun per panduan; bagian yang khusus peran lain tidak dimuat.</p></header>`;
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Panduan ${g.label} — Trilogika FMS</title><style>${CSS}</style></head><body><main>${cover}${tocHtml}${body}</main></body></html>`;
}

const built = [];
for (const role of targets) built.push(await buildGuide(role));
if (missingFigs.length) fail("gambar tidak ditemukan di figures.json:\n" + missingFigs.join("\n"));
if (!onlyArg) {
  const unused = Object.keys(figs).filter((k) => !usedFigs.has(k));
  if (unused.length) fail("gambar belum dipakai oleh panduan mana pun (tidak lengkap):\n" + unused.join("\n"));
}

let browser = null;
if (!noPdf) browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
for (const b of built) {
  const htmlPath = path.join(OUT, `${b.g.slug}${embed ? "-mandiri" : ""}.html`);
  writeFileSync(htmlPath, render(b, b.role));
  console.log(`HTML ${b.role}: ${htmlPath} (${b.figNo} gambar, ${b.toc.length} judul, ${b.chapterNo} bab)`);
  if (browser) {
    const page = await browser.newPage();
    await page.goto("file://" + htmlPath, { waitUntil: "load" });
    await page.evaluate(() => Promise.all([...document.images].map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })))));
    const pdfPath = path.join(OUT, `${b.g.slug}.pdf`);
    await page.pdf({ path: pdfPath, format: "A4", printBackground: true, margin: { top: "16mm", bottom: "16mm", left: "14mm", right: "14mm" }, displayHeaderFooter: true,
      headerTemplate: `<div style="font-size:8px;color:#78716c;width:100%;padding:0 14mm">Trilogika FMS — Panduan ${b.g.label}</div>`,
      footerTemplate: `<div style="font-size:8px;color:#78716c;width:100%;text-align:right;padding:0 14mm">Halaman <span class="pageNumber"></span> / <span class="totalPages"></span></div>` });
    await page.close();
    console.log(`PDF  ${b.role}: ${pdfPath}`);
  }
}
if (browser) await browser.close();
