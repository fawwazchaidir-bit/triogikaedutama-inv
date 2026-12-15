import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { expect } from "vitest";
import { toCsv, toXlsx, type ReportTable } from "@/server/export";
import { renderReportPdf } from "@/server/pdf/render";
import { pdfSafe } from "@/server/pdf/ReportPdf";

const tmp = mkdtempSync(path.join(tmpdir(), "rpt-accrual-"));

/**
 * Layar = CSV = Excel = PDF: tabel `ReportTable` yang dirender layar (halaman /statements basis akrual) dibandingkan sel demi sel dengan CSV & Excel,
 * dan setiap uraian/angka harus ada di teks PDF (pdftotext). Mengembalikan teks PDF.
 */
const csvCell = (v: string | number | null | undefined) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const NUM = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
export async function sameEverywhere(t: ReportTable, name: string) {
  // CSV: judul, periode, penafian, kepala kolom, setiap baris & total PERSIS sesuai tabel (yang juga dirender layar).
  const csv = toCsv(t).replace(/^﻿/, "").split("\r\n");
  expect(csv.slice(0, 3)).toEqual([csvCell(t.title), csvCell(`Periode: ${t.periodLabel}`), csvCell(t.disclaimer)]);
  expect(csv[4]).toBe(t.columns.map((c) => csvCell(c.label)).join(","));
  t.rows.forEach((r, i) => expect(csv[5 + i]).toBe(t.columns.map((c) => csvCell(r[c.key])).join(",")));
  // Excel: sel yang sama
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await toXlsx(t)) as unknown as ArrayBuffer);
  const ws = wb.worksheets[0]!;
  expect([ws.getRow(1).getCell(1).value, ws.getRow(2).getCell(1).value, ws.getRow(3).getCell(1).value]).toEqual([t.title, `Periode: ${t.periodLabel}`, t.disclaimer]);
  t.rows.forEach((r, i) => {
    const row = ws.getRow(6 + i);
    t.columns.forEach((c, ci) => {
      const v = row.getCell(ci + 1).value;
      const want = r[c.key] ?? null;
      if (c.type === "date" && typeof want === "string") expect((v as Date).toISOString().slice(0, 10)).toBe(want);
      else expect(v ?? null).toEqual(want);
    });
  });
  if (t.summary) t.summary.lines.forEach((l) => expect(csv).toContain([csvCell(l.label), csvCell(l.count ?? null), csvCell(l.amount)].join(",")));
  // PDF: judul, penafian, setiap uraian dan setiap angka
  const f = path.join(tmp, `${name}.pdf`);
  writeFileSync(f, await renderReportPdf(t, { companyName: "TRILOGIKA EDUTAMA", printedBy: "Finance Uji" }));
  const text = flat(execFileSync("pdftotext", ["-raw", f, "-"], { encoding: "utf8" }));
  expect(text).toContain(flat(pdfSafe(t.title)));
  expect(text).toContain(flat(pdfSafe(t.disclaimer)));
  for (const r of t.rows) {
    for (const c of t.columns) {
      const v = r[c.key];
      if (typeof v === "number") expect(text).toContain(NUM.format(v));
      else if (typeof v === "string" && c.type === "text" && v.trim()) expect(text).toContain(flat(pdfSafe(v)));
    }
  }
  return text;
}

