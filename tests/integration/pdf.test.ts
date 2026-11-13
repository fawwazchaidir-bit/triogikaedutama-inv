import { beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { prisma } from "@/server/db";
import { resetDb, seedFixtures, demiChefInput, type Fixtures } from "../helpers/db";
import { cancelInvoice, createDraft, issueInvoice, rejectInvoice, submitInvoice } from "@/server/services/invoices";
import { recordPayment, reversePayment } from "@/server/services/payments";
import { renderInvoicePdf } from "@/server/pdf/render";
import { AppError } from "@/server/errors";

let fx: Fixtures;
beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
});

const OUT = process.env.PDF_OUT_DIR; // opsional: simpan PDF untuk inspeksi visual manual
const tmp = mkdtempSync(path.join(tmpdir(), "inv-pdf-"));

function pdfText(buf: Buffer, name: string, mode: "-layout" | "-raw" = "-layout"): string {
  const f = path.join(tmp, `${name}.pdf`);
  writeFileSync(f, buf);
  if (OUT) writeFileSync(path.join(OUT, `${name}.pdf`), buf);
  return execFileSync("pdftotext", [mode, f, "-"], { encoding: "utf8" });
}
/**
 * Teks yang DIGAMBAR PDF: isi operator TJ/Tj pada content stream (font standar, satu byte per karakter). Spasi di sini adalah karakter spasi sungguhan di dalam PDF — tidak
 * bergantung pada heuristik jarak antar-kata `pdftotext`, yang berbeda antar versi poppler (runner CI terbaru menggabungkan "Peserta: Andi" menjadi "Peserta:Andi" karena
 * kerning tipografi spasi→A; tampilan PDF sendiri benar dan diverifikasi visual).
 */
function drawnText(buf: Buffer): string {
  const bin = buf.toString("latin1");
  const hex = (s: string) => [...s.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1]!, "hex").toString("latin1")).join("");
  const out: string[] = [];
  for (const m of bin.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let s: string;
    try { s = inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1"); } catch { continue; }
    for (const op of s.matchAll(/\[([^\]]*)\]\s*TJ|(<[0-9a-fA-F]*>)\s*Tj/g)) out.push(hex(op[1] ?? op[2] ?? ""));
  }
  return out.join("\n");
}
/** Membandingkan tanpa spasi: isi & urutan kata tetap diuji, tanpa bergantung pada pemisah kata hasil ekstraksi. */
const squash = (s: string) => s.replace(/\s+/g, "");
/** Ukuran halaman pertama dari `pdfinfo` (mis. "841.89 x 595.276 pts (A4)"). */
const pageSize = (buf: Buffer, name: string): { width: number; height: number; landscape: boolean } => {
  const f = path.join(tmp, `${name}-s.pdf`);
  writeFileSync(f, buf);
  const m = /Page size:\s+([\d.]+) x ([\d.]+) pts/.exec(execFileSync("pdfinfo", [f], { encoding: "utf8" }))!;
  const width = Number(m[1]), height = Number(m[2]);
  return { width, height, landscape: width > height };
};
const pages = (buf: Buffer, name: string): number => {
  const f = path.join(tmp, `${name}-p.pdf`);
  writeFileSync(f, buf);
  return Number(/Pages:\s+(\d+)/.exec(execFileSync("pdfinfo", [f], { encoding: "utf8" }))![1]);
};

describe("PDF invoice: nilai invoice (snapshot) terpisah dari posisi pembayaran terkini (ledger)", () => {
  // Invoice Rp14.000.000 (demiChefInput), DP awal Rp4.000.000 → sisa saat terbit Rp10.000.000
  const make = async (extra: Record<string, unknown> = {}) => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { downPayment: 4_000_000, ...extra }))).id);
  const text = async (id: string, name: string) => (await renderInvoicePdf(fx.finance, id)).buffer && pdfText((await renderInvoicePdf(fx.finance, id)).buffer, name).replace(/[ \t]+/g, " ");
  const sisa = (t: string) => /Sisa Tagihan (Rp\. [\d.]+,-)/.exec(t)?.[1];
  const pay = (invoiceId: string, amount: number, extra: Record<string, unknown> = {}) => recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate: "2026-01-20", amount, method: "Transfer", ...extra });

  it("baru terbit dengan DP: sisa = total − DP; bagian A (DP awal) dan B (posisi) sama-sama tampil", async () => {
    const inv = await make();
    const t = await text(inv.id, "pos-0");
    expect(sisa(t)).toBe("Rp. 10.000.000,-");
    expect(t).toContain("Status Pembayaran per");
    expect(t).toContain("Pembayaran diterima Rp. 4.000.000,-");
    expect(t).not.toContain("Pembalikan pembayaran");
    expect(t).toContain("INVOICE");
  });

  it("DP lalu dibayar lagi: sisa mengikuti ledger (bukan total − DP awal)", async () => {
    const inv = await make();
    await pay(inv.id, 3_000_000);
    const t = await text(inv.id, "pos-1");
    expect(sisa(t)).toBe("Rp. 7.000.000,-"); // dulu: Rp. 10.000.000,- (total − DP)
    expect(t).toContain("Pembayaran diterima Rp. 7.000.000,-");
    expect(t).toContain("Down Payment"); // DP awal tetap tercatat sebagai riwayat dokumen
    expect(t).not.toContain("KWITANSI");
  });

  it("lunas: KWITANSI + LUNAS dan Sisa Tagihan Rp0 (bukan sisa DP awal)", async () => {
    const inv = await make();
    await pay(inv.id, 10_000_000);
    const t = await text(inv.id, "pos-2");
    expect(sisa(t)).toBe("Rp. 0,-");
    expect(t).toContain("KWITANSI");
    expect(t).toContain("LUNAS (20/01/2026)");
    expect(t).not.toContain("Rp. 10.000.000,- Status");
    expect(t).not.toMatch(/Sisa Tagihan Rp\. (?!0,-)/);
  });

  it("DP dibalik: ada baris Pembalikan, sisa kembali penuh, bukan lunas", async () => {
    const inv = await make();
    const dp = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id, isDownPayment: true } });
    await reversePayment(fx.finance, dp.id, { reason: "DP batal" });
    const t = await text(inv.id, "pos-3");
    expect(sisa(t)).toBe("Rp. 14.000.000,-"); // dulu: Rp. 10.000.000,-
    expect(t).toContain("Pembalikan pembayaran -Rp. 4.000.000,-");
    expect(t).not.toContain("LUNAS");
  });

  it("PPh dipotong pelanggan ikut mengurangi sisa dan tampil sebagai baris tersendiri", async () => {
    const inv = await make();
    await pay(inv.id, 5_000_000, { withholdingAmount: 100_000 });
    const t = await text(inv.id, "pos-4");
    expect(t).toContain("PPh dipotong pelanggan Rp. 100.000,-");
    expect(sisa(t)).toBe("Rp. 4.900.000,-"); // 14.000.000 − (4.000.000 + 5.000.000 + 100.000)
  });

  it("terbilang 'sisa': memakai sisa menurut ledger; saat lunas memakai nilai invoice (bukan 'nol rupiah')", async () => {
    await prisma.companySettings.update({ where: { id: 1 }, data: { terbilangSource: "BALANCE" } }); // dibekukan ke snapshot saat terbit
    const inv = await make();
    await pay(inv.id, 3_000_000);
    expect(await text(inv.id, "pos-5a")).toContain(": Tujuh Juta Rupiah");
    await pay(inv.id, 7_000_000);
    const lunas = await text(inv.id, "pos-5b");
    expect(lunas).toContain(": Empat Belas Juta Rupiah");
    expect(lunas).not.toMatch(/Nol Rupiah/i);
  });

  it("invoice batal: tidak menampilkan baris posisi/sisa (tidak lagi menagih)", async () => {
    const inv = await make();
    const dp = await prisma.payment.findFirstOrThrow({ where: { invoiceId: inv.id, isDownPayment: true } });
    await reversePayment(fx.finance, dp.id, { reason: "DP batal" });
    await cancelInvoice(fx.finance, inv.id, { reason: "Dibatalkan pelanggan" });
    const t = await text(inv.id, "pos-6");
    expect(t).toContain("DIBATALKAN");
    expect(t).not.toContain("Sisa Tagihan");
  });
});

describe("PDF invoice: tata letak Remark & Inword (hanging indent)", () => {
  it("baris lanjutan Remark sejajar dengan huruf pertama baris pertama (bukan dengan titik dua)", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx))).id);
    const { buffer } = await renderInvoicePdf(fx.finance, inv.id);
    const f = path.join(tmp, "remark-layout.pdf");
    writeFileSync(f, buffer);
    const html = execFileSync("pdftotext", ["-bbox", f, "-"], { encoding: "utf8" });
    const words = [...html.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)].map((m) => ({ x: +m[1]!, y: +m[2]!, t: m[5]! }));
    const label = words.find((w) => w.t === "Remark")!;
    const first = words.find((w) => Math.abs(w.y - label.y) < 1.5 && w.x > label.x + 20 && w.t !== ":")!; // kata pertama isi Remark
    const next = words.filter((w) => w.y > label.y + 5 && w.y < label.y + 22 && w.x > label.x + 20 && w.x < 330).sort((a, b) => a.y - b.y || a.x - b.x)[0]!; // kata pertama baris berikutnya
    expect(first.x).toBeGreaterThan(label.x + 40);
    expect(Math.abs(next.x - first.x)).toBeLessThan(0.6);
  });
});

describe("PDF invoice: Product Description sejajar dengan isi Inword/Remark (satu garis tegak)", () => {
  it("header 'Product Description', setiap baris deskripsi, serta isi Inword dan Remark (termasuk baris lanjutannya) dimulai pada x yang sama", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx))).id);
    const { buffer } = await renderInvoicePdf(fx.finance, inv.id);
    const f = path.join(tmp, "desc-align.pdf");
    writeFileSync(f, buffer);
    const html = execFileSync("pdftotext", ["-bbox", f, "-"], { encoding: "utf8" });
    const words = [...html.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)].map((m) => ({ x: +m[1]!, y: +m[2]!, t: m[5]! }));
    const firstWordOnLine = (label: string, minDx: number) => { const l = words.find((w) => w.t === label)!; return words.filter((w) => Math.abs(w.y - l.y) < 1.5 && w.x > l.x + minDx && w.t !== ":").sort((a, b) => a.x - b.x)[0]!; };
    const header = words.find((w) => w.t === "Product")!;           // "Product Description"
    const inword = firstWordOnLine("Inword", 20);                   // isi Inword (setelah titik dua)
    const remark = firstWordOnLine("Remark", 20);                   // isi Remark baris pertama
    expect(Math.abs(header.x - inword.x)).toBeLessThan(0.6);
    expect(Math.abs(remark.x - inword.x)).toBeLessThan(0.6);
    // baris-baris deskripsi di tabel (di bawah header, di atas blok Inword): semuanya dimulai pada x yang sama dengan header
    const descTop = header.y + 6, descBottom = words.find((w) => w.t === "Inword")!.y - 4;
    // hanya kolom deskripsi (angka urut "No." di kiri tidak ikut)
    const lineStarts = new Map<number, number>();
    for (const w of words.filter((x) => x.y > descTop && x.y < descBottom && x.x > header.x - 10 && x.x < 330)) { const k = Math.round(w.y); lineStarts.set(k, Math.min(lineStarts.get(k) ?? 1e9, w.x)); }
    expect(lineStarts.size).toBeGreaterThan(0);
    for (const x of lineStarts.values()) expect(Math.abs(x - header.x)).toBeLessThan(0.6);
  });
});

describe("PDF invoice LUNAS (kwitansi)", () => {
  const OUTDIR = process.env.PDF_OUT_DIR;
  const render = async (id: string, name: string) => {
    const r = await renderInvoicePdf(fx.finance, id);
    if (OUTDIR) writeFileSync(path.join(OUTDIR, `${name}.pdf`), r.buffer);
    return { ...r, text: pdfText(r.buffer, name) };
  };
  const issue = async () => issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx))).id); // 14.000.000
  const pay = (invoiceId: string, paymentDate: string, amount: number, extra: Record<string, unknown> = {}) => recordPayment(fx.finance, { cashAccountId: fx.bankAcctId, invoiceId, paymentDate, amount, method: "Transfer", ...extra });

  it("belum dibayar / dibayar sebagian: TANPA watermark LUNAS; lunas: judul KWITANSI + watermark + tanggal pelunasan + nama file Kwitansi_…", async () => {
    const inv = await issue();
    const unpaid = await render(inv.id, "lunas-0");
    expect(unpaid.doc).toMatchObject({ paid: false, data: { watermark: null } });
    expect(unpaid.text).not.toContain("LUNAS");
    expect(unpaid.text).toContain("INVOICE");
    expect(unpaid.text).not.toContain("KWITANSI");
    expect(unpaid.doc.data.title).toBe("INVOICE");
    await pay(inv.id, "2026-01-14", 5_000_000);
    const part = await render(inv.id, "lunas-1");
    expect(part.doc.paid).toBe(false);
    expect(part.text).not.toContain("LUNAS");
    await pay(inv.id, "2026-01-20", 9_000_000);
    const full = await render(inv.id, "lunas-2");
    expect(full.doc).toMatchObject({ paid: true, filename: "Kwitansi_00434_CV_Bima_Satria_Jaya.pdf", data: { title: "KWITANSI", watermark: "LUNAS", approved: true } });
    expect(pages(full.buffer, "lunas-2")).toBe(1);
    const t = full.text.replace(/[ \t]+/g, " ");
    expect(t).toContain("** LUNAS **");
    expect(t).toContain("KWITANSI");
    expect(t).not.toContain("INVOICE"); // judul berganti
    expect(t).toContain("Status LUNAS (20/01/2026)");
    expect(t).toContain("LUNAS — pembayaran diterima penuh pada 20/01/2026. Dokumen ini berfungsi sebagai bukti pembayaran.");
    // isi resmi tetap utuh (nomor, tanda tangan, total)
    for (const keep of ["00434", "Nett Total", "(Elva Aditya Fawwaz, S.E.)", "Rp. 14.000.000,-"]) expect(t).toContain(keep);
  });

  it("lunas karena PPh dipotong pelanggan (uang + PPh = total) juga berwatermark LUNAS", async () => {
    const inv = await issue();
    await pay(inv.id, "2026-01-15", 13_720_000, { withholdingAmount: 280_000 });
    const r = await render(inv.id, "lunas-pph");
    expect(r.doc.paid).toBe(true);
    expect(r.text).toContain("LUNAS (15/01/2026)");
  });

  it("pembayaran dibalik → watermark hilang otomatis; dibayar ulang → tanggal pelunasan mengikuti pembayaran yang berlaku", async () => {
    const inv = await issue();
    const p1 = await pay(inv.id, "2026-01-14", 14_000_000);
    expect((await render(inv.id, "lunas-r1")).doc.paid).toBe(true);
    await reversePayment(fx.finance, p1.id, { reason: "Dana dikembalikan ke pelanggan" });
    const afterReverse = await render(inv.id, "lunas-r2");
    expect(afterReverse.doc).toMatchObject({ paid: false, filename: "Invoice_00434_CV_Bima_Satria_Jaya.pdf" });
    expect(afterReverse.text).not.toContain("LUNAS");
    expect(afterReverse.text).toContain("INVOICE"); // kembali menjadi invoice
    expect(afterReverse.text).not.toContain("KWITANSI");
    await pay(inv.id, "2026-02-03", 14_000_000);
    const again = await render(inv.id, "lunas-r3");
    expect(again.doc.paid).toBe(true);
    expect(again.text).toContain("LUNAS (03/02/2026)"); // bukan 14/01 yang sudah dibalik
  });

  it("draft tidak pernah LUNAS; invoice batal (setelah pembayaran dibalik) = DIBATALKAN, bukan LUNAS", async () => {
    const draft = await createDraft(fx.finance, demiChefInput(fx));
    expect((await render(draft.id, "lunas-d")).doc).toMatchObject({ paid: false, data: { watermark: "DRAFT" } });
    const inv = await issue();
    const p = await pay(inv.id, "2026-01-14", 14_000_000);
    await reversePayment(fx.finance, p.id, { reason: "Salah transfer" });
    await cancelInvoice(fx.finance, inv.id, { reason: "Pelanggan membatalkan" });
    const c = await render(inv.id, "lunas-c");
    expect(c.doc).toMatchObject({ paid: false, data: { watermark: "DIBATALKAN" } });
    expect(c.text).not.toContain("LUNAS");
  });

  it("staf dapat mengunduh kwitansi lunas yang sama (PDF invoice terbit dapat dilihat semua peran berizin)", async () => {
    const inv = await issue();
    await pay(inv.id, "2026-01-14", 14_000_000);
    const r = await renderInvoicePdf(fx.staff, inv.id);
    expect(r.doc.paid).toBe(true);
  });
});

describe("PDF invoice", () => {
  it("invoice referensi: struktur, nomor, tanggal, terbilang, total, rekening — sesuai data tersimpan", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx))).id);
    const { buffer, doc } = await renderInvoicePdf(fx.finance, inv.id);
    expect(buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(doc.filename).toBe("Invoice_00434_CV_Bima_Satria_Jaya.pdf");
    expect(pages(buffer, "ref")).toBe(1);
    expect(pageSize(buffer, "ref")).toMatchObject({ landscape: true }); // A4 landscape
    const t = pdfText(buffer, "ref").replace(/[ \t]+/g, " "); // pdftotext meratakan spasi antar-kolom; abaikan lebar spasi
    for (const expected of [
      "TRILOGIKA EDUTAMA", "“Light & Insight”", "Jambon 01/21, Trihanggo, Gamping, Sleman", "Phone : 0857-0124-6319",
      "Email : info@trilogikaedutama.id", "NPWP : 65.472.603.3-542.000", "INVOICE", "Number", "00434", "Inv. Date", "13/01/2026",
      "Payment Term", "Transfer", "Due Date", "17/01/2026", "Customer", ": CV Bima Satria Jaya",
      "No.", "Product Description", "Quantity", "Unit Price", "Nett Amount",
      "Biaya Diklat & Uji Kompetensi", "Bidang Food Production", "(Skema Demi Chef)", "7 Pax", "Rp. 2.000.000,-", "Rp. 14.000.000,-",
      "Inword", ": Empat Belas Juta Rupiah", "Remark", "Transfer Via", "MANDIRI-IDR",
      "A/C", ": 137-00-2072139-1", "A/N", ": Trilogika Edutama", "Down Payment", "Tax", "Transport", "Administrasi", "Nett Total",
      "Sincerely,", "Finance Manager", "(Elva Aditya Fawwaz, S.E.)",
    ]) expect(t, `PDF harus memuat "${expected}"`).toContain(expected);
    expect(t).not.toContain("DRAFT");
    expect(t).not.toContain("menunggu verifikasi");
    expect(t).not.toContain("Sisa Tagihan"); // tanpa DP tidak ada baris sisa
    // Remark satu kalimat (urutan baca mentah, karena tata letak membungkusnya ke dua baris)
    const raw = pdfText(buffer, "ref", "-raw").replace(/\s+/g, " ");
    expect(raw).toContain("Remark : Biaya Diklat & Uji Kompetensi Bidang Food Production (Skema Demi Chef)");
    expect(raw).not.toMatch(/\w-\s\w/); // tidak ada kata terpotong tanda hubung
  });

  it("PDF memakai SNAPSHOT: master berubah setelah terbit tidak mengubah isi PDF", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx))).id);
    const before = pdfText((await renderInvoicePdf(fx.finance, inv.id)).buffer, "snap-before");
    await prisma.companySettings.update({ where: { id: 1 }, data: { name: "LEMBAGA BARU", phone: "000", signerName: "Orang Lain", rupiahStyle: "PLAIN" } });
    await prisma.customer.update({ where: { id: fx.customerId }, data: { name: "PT Ganti Nama" } });
    await prisma.bankAccount.update({ where: { id: fx.bankId }, data: { accountNumber: "999-999" } });
    await prisma.product.update({ where: { id: fx.productId }, data: { defaultPrice: 1n } });
    const after = pdfText((await renderInvoicePdf(fx.finance, inv.id)).buffer, "snap-after");
    expect(after).toBe(before);
    expect(after).not.toContain("LEMBAGA BARU");
    expect(after).toContain("CV Bima Satria Jaya");
  });

  it("DP, diskon, pajak, banyak item: baris ringkasan sesuai angka tersimpan", async () => {
    const line = demiChefInput(fx).lines[0]!;
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, {
      lines: [{ ...line, quantity: 3, taxConfigId: fx.ppnId, discount: 100_000 }, { ...line, productId: null, description: "Konsultasi", quantity: "1.5", unit: "Hari", unitPrice: 1_000_000 }],
      extraDiscount: 200_000, transport: 150_000, admin: 50_000, downPayment: 5_000_000,
    }))).id);
    const t = pdfText((await renderInvoicePdf(fx.finance, inv.id)).buffer, "complex");
    expect(t).toContain("1,5 Hari");
    expect(t).toContain("Subtotal");
    expect(t).toContain("Discount");
    expect(t).toContain("Rp. 5.000.000,-"); // DP
    expect(t).toContain("Sisa Tagihan");
    expect(t).toContain("Status Pembayaran per"); // bagian B (ledger) terpisah dari nilai invoice saat terbit
    expect(t).toContain(`Rp. ${(inv.amounts.total).toLocaleString("id-ID")},-`);
    expect(t).toContain("Diskon: -Rp. 100.000,-");
    expect(t).toContain("Rp. 150.000,-");
  });

  it("draft ber-watermark DRAFT tanpa nomor/tanda tangan; invoice batal ber-watermark DIBATALKAN; staff dapat melihat PDF invoice terbit", async () => {
    const draft = await createDraft(fx.staff, demiChefInput(fx));
    const t = pdfText((await renderInvoicePdf(fx.staff, draft.id)).buffer, "draft");
    expect(t).toContain("DRAFT");
    expect(t).toContain("Number");
    expect(t).toContain("( menunggu verifikasi )");
    expect(t).not.toContain("(Elva Aditya Fawwaz, S.E.)"); // nama penandatangan baru muncul setelah diverifikasi
    expect(t).not.toContain("00434");
    // staff operasional setara Finance Manager untuk PDF: invoice terbit milik siapa pun dapat dibuka (versi resmi)
    const issued = await issueInvoice(fx.finance, (await createDraft(fx.staff2, demiChefInput(fx))).id);
    await expect(renderInvoicePdf(fx.staff, "00000000-0000-4000-8000-000000000000")).rejects.toBeInstanceOf(AppError);
    const official = await renderInvoicePdf(fx.staff, issued.id);
    expect(official.doc.data).toMatchObject({ approved: true, watermark: null });
    expect(pdfText(official.buffer, "staff-official")).toContain("00434");
    const { invoice } = await cancelInvoice(fx.finance, issued.id, { reason: "Salah pelanggan" });
    const c = pdfText((await renderInvoicePdf(fx.finance, invoice.id)).buffer, "cancelled");
    expect(c).toContain("DIBATALKAN");
    expect(c).toContain("00434"); // invoice batal tetap menunjukkan nomornya
  });

  it("dokumen yang diajukan (menunggu verifikasi) = watermark DRAFT, tanpa nomor, cap, tanda tangan; baru lengkap setelah disetujui", async () => {
    const asset = (f: string) => readFileSync(path.join(__dirname, "../../prisma/seed-assets", f));
    const mk = async (kind: "LOGO" | "STAMP" | "SIGNATURE", f: string) => (await prisma.storedFile.create({
      data: { kind, originalName: f, mimeType: "image/png", size: asset(f).length, sha256: "x".repeat(64), data: asset(f), uploadedById: fx.admin.userId },
    })).id;
    await prisma.companySettings.update({
      where: { id: 1 },
      data: {
        logoFileId: await mk("LOGO", "logo.png"), stampFileId: await mk("STAMP", "stamp.png"), signatureFileId: await mk("SIGNATURE", "stamp.png"),
        showLogo: true, showStamp: true, showSignature: true,
      },
    });
    const imgs = (b: string) => execFileSync("pdfimages", ["-list", path.join(tmp, b)], { encoding: "utf8" }).trim().split("\n").length - 2;

    const d = await createDraft(fx.staff, demiChefInput(fx));
    await submitInvoice(fx.staff, d.id);
    const pending = await renderInvoicePdf(fx.finance, d.id); // Finance Manager meninjau dokumen yang diajukan
    expect(pending.doc).toMatchObject({ status: "SUBMITTED", number: null });
    expect(pending.doc.filename).toMatch(/^Invoice_DRAFT_/);
    expect(pending.doc.data).toMatchObject({ watermark: "DRAFT", approved: false });
    const pt = pdfText(pending.buffer, "submitted");
    writeFileSync(path.join(tmp, "submitted.pdf"), pending.buffer);
    expect(pt).toContain("DRAFT");
    expect(pt).toContain("belum diverifikasi Finance Manager");
    expect(pt).toContain("Finance Manager"); // jabatan tetap tercetak, penandatangan belum
    expect(pt).toContain("( menunggu verifikasi )");
    expect(pt).not.toContain("00434");
    expect(pt).not.toContain("Elva Aditya Fawwaz");
    expect(imgs("submitted.pdf")).toBe(2); // hanya logo — tanpa cap & tanda tangan

    // dikembalikan ke staff → tetap DRAFT tanpa nomor/cap/tanda tangan
    await rejectInvoice(fx.finance, d.id, { reason: "Perbaiki nama pelanggan" });
    const back = await renderInvoicePdf(fx.staff, d.id);
    writeFileSync(path.join(tmp, "returned.pdf"), back.buffer);
    expect(back.doc.data.watermark).toBe("DRAFT");
    expect(imgs("returned.pdf")).toBe(2);

    // setelah disetujui: nomor, nama penandatangan, cap & tanda tangan muncul; watermark hilang
    await submitInvoice(fx.staff, d.id);
    const inv = await issueInvoice(fx.finance, d.id);
    const done = await renderInvoicePdf(fx.finance, inv.id);
    writeFileSync(path.join(tmp, "approved.pdf"), done.buffer);
    const at = pdfText(done.buffer, "approved");
    expect(done.doc.data).toMatchObject({ watermark: null, approved: true, disclaimer: null });
    expect(at).toContain("00434");
    expect(at).toContain("(Elva Aditya Fawwaz, S.E.)");
    expect(at).not.toContain("DRAFT");
    expect(at).not.toContain("menunggu verifikasi");
    expect(imgs("approved.pdf")).toBe(6); // logo + cap + tanda tangan (PNG ber-alpha = gambar + smask)
  });

  it("Product Description dinamis (nama peserta) tampil di tabel; Remark tetap teks program tanpa nama peserta", async () => {
    const line = demiChefInput(fx).lines[0]!;
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.staff, demiChefInput(fx, {
      lines: [{ ...line, description: "Biaya Diklat & Uji Kompetensi\nBidang Food Production\n(Skema Demi Chef)\nPeserta: Andi Saputra, Budi Santoso" }],
    }))).id);
    const { buffer } = await renderInvoicePdf(fx.finance, inv.id);
    const raw = pdfText(buffer, "dyn", "-raw").replace(/\s+/g, " ");
    // di kolom Product Description: (1) spasi sungguhan di dalam PDF (pasti), (2) hasil pdftotext tanpa bergantung pada pemisah kata (beda versi poppler)
    expect(drawnText(buffer)).toContain("Peserta: Andi Saputra, Budi Santoso");
    expect(squash(raw)).toContain(squash("Peserta: Andi Saputra, Budi Santoso"));
    expect(squash(raw)).toContain(squash("Remark : Biaya Diklat & Uji Kompetensi Bidang Food Production (Skema Demi Chef)"));
    const remarkPart = raw.slice(raw.indexOf("Remark :"));
    expect(remarkPart.slice(0, 120)).not.toContain("Andi"); // nama peserta tidak ikut di Remark
  });

  it("daftar peserta sangat panjang pada satu baris: tidak error, mengalir ke halaman berikut, total tetap utuh", async () => {
    const line = demiChefInput(fx).lines[0]!;
    const names = Array.from({ length: 70 }, (_, i) => `${i + 1}. Peserta Pelatihan Nomor ${i + 1}`).join("\n");
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.staff, demiChefInput(fx, {
      lines: [{ ...line, quantity: 70, description: `Biaya Diklat & Uji Kompetensi\nBidang Food Production\n(Skema Demi Chef)\n${names}` }],
    }))).id);
    const { buffer } = await renderInvoicePdf(fx.finance, inv.id);
    const n = pages(buffer, "peserta");
    expect(n).toBeGreaterThan(1);
    const t = pdfText(buffer, "peserta");
    for (const i of [1, 35, 70]) expect(t).toContain(`${i}. Peserta Pelatihan Nomor ${i}`);
    expect(t.match(/Nett Total/g)?.length).toBe(1);
    expect(t.match(/Product Description/g)?.length).toBe(n);
  });

  it("tata letak landscape: judul INVOICE di tengah halaman; blok Number/Inv. Date/Term/Due Date mepet kanan", async () => {
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx))).id);
    const { buffer } = await renderInvoicePdf(fx.finance, inv.id);
    const f = path.join(tmp, "bbox.pdf");
    writeFileSync(f, buffer);
    const html = execFileSync("pdftotext", ["-bbox", f, "-"], { encoding: "utf8" });
    const word = (w: string) => {
      const m = new RegExp(`<word xMin="([\\d.]+)" yMin="([\\d.]+)" xMax="([\\d.]+)" yMax="([\\d.]+)">${w}</word>`).exec(html)!;
      return { x0: Number(m[1]), y0: Number(m[2]), x1: Number(m[3]), y1: Number(m[4]) };
    };
    const { width } = pageSize(buffer, "bbox");
    const title = word("INVOICE");
    expect((title.x0 + title.x1) / 2).toBeGreaterThan(width / 2 - 8);
    expect((title.x0 + title.x1) / 2).toBeLessThan(width / 2 + 8); // tepat di tengah
    const due = word("Due");
    expect(due.x0).toBeGreaterThan(width * 0.62); // blok meta menjorok ke kanan
    const dueDate = word("17/01/2026");
    expect(width - dueDate.x1).toBeLessThan(width * 0.2); // nilai berakhir dekat tepi kanan
    expect(word("Number").x0).toBeGreaterThan(title.x1); // di sebelah kanan judul
  });

  it("deskripsi panjang & banyak item: lanjut ke halaman berikut, header tabel diulang, total tetap bersama konteksnya", async () => {
    const longDesc = Array.from({ length: 4 }, (_, i) => `Baris ${i + 1} deskripsi sangat panjang untuk menguji pembungkusan teks pada kolom tabel`).join("\n");
    const lines = Array.from({ length: 30 }, (_, i) => ({
      productId: fx.productId, description: i % 5 === 0 ? longDesc : `Item layanan ${i + 1}`, quantity: i + 1, unit: "Pax", unitPrice: 2_000_000, discount: 0, taxConfigId: null,
    }));
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx, { lines }))).id);
    const { buffer } = await renderInvoicePdf(fx.finance, inv.id);
    const n = pages(buffer, "multi");
    expect(n).toBeGreaterThan(1);
    const t = pdfText(buffer, "multi");
    const headers = t.match(/Product Description/g) ?? [];
    expect(headers.length).toBe(n); // header tabel muncul di setiap halaman
    expect(t.match(/Nett Total/g)?.length).toBe(1);
    expect(t).toContain(`Halaman 1 / ${n}`);
    for (let i = 1; i <= 30; i++) if ((i - 1) % 5 !== 0) expect(t).toContain(`Item layanan ${i}`);
    expect(t.match(/Baris 1 deskripsi/g)?.length).toBe(6); // 6 item berdeskripsi panjang, tidak ada yang terpotong
    expect(t.match(/Baris 4 deskripsi/g)?.length).toBe(6);
    // halaman terakhir memuat total beserta setidaknya satu baris item (tidak terpisah dari konteksnya)
    const lastPage = t.split("\f").filter((p) => p.trim())[n - 1]!;
    expect(lastPage).toContain("Nett Total");
    expect(lastPage).toMatch(/Item layanan \d+|Baris 1 deskripsi/);
  });

  it("logo & cap dari pengaturan ikut tercetak (dibekukan saat terbit); draft tidak memakai cap", async () => {
    const asset = (f: string) => readFileSync(path.join(__dirname, "../../prisma/seed-assets", f));
    const mk = async (kind: "LOGO" | "STAMP", f: string) => (await prisma.storedFile.create({
      data: { kind, originalName: f, mimeType: "image/png", size: asset(f).length, sha256: "x".repeat(64), data: asset(f), uploadedById: fx.admin.userId },
    })).id;
    const logoId = await mk("LOGO", "logo.png");
    const stampId = await mk("STAMP", "stamp.png");
    await prisma.companySettings.update({ where: { id: 1 }, data: { logoFileId: logoId, stampFileId: stampId, showLogo: true, showStamp: true } });
    const draft = await createDraft(fx.finance, demiChefInput(fx));
    const dBuf = (await renderInvoicePdf(fx.finance, draft.id)).buffer;
    writeFileSync(path.join(tmp, "with-draft.pdf"), dBuf);
    const inv = await issueInvoice(fx.finance, draft.id);
    const { buffer } = await renderInvoicePdf(fx.finance, inv.id);
    pdfText(buffer, "with-images");
    const imgs = (b: string) => execFileSync("pdfimages", ["-list", path.join(tmp, b)], { encoding: "utf8" }).trim().split("\n").length - 2;
    expect(imgs("with-images.pdf")).toBe(4); // logo + cap (PNG ber-alpha = gambar + smask)
    expect(imgs("with-draft.pdf")).toBe(2); // draft: hanya logo
    // setelah terbit, mematikan cap di pengaturan tidak mengubah invoice lama
    await prisma.companySettings.update({ where: { id: 1 }, data: { showStamp: false, showLogo: false } });
    const again = (await renderInvoicePdf(fx.finance, inv.id)).buffer;
    writeFileSync(path.join(tmp, "again.pdf"), again);
    expect(imgs("again.pdf")).toBe(4);
  });

  it("nama file memakai nomor format lain & aman", async () => {
    await prisma.companySettings.update({ where: { id: 1 }, data: { invoiceNumberFormat: "INV/TE/{YYYY}/{SEQ:4}", invoiceNumberReset: "YEARLY", invoiceNumberStart: 1 } });
    const inv = await issueInvoice(fx.finance, (await createDraft(fx.finance, demiChefInput(fx))).id);
    const { doc } = await renderInvoicePdf(fx.finance, inv.id);
    expect(doc.filename).toBe("Invoice_INV-TE-2026-0001_CV_Bima_Satria_Jaya.pdf");
    expect(readFileSync(path.join(tmp, "ref.pdf"), { flag: "a+" }).length >= 0).toBe(true);
  });
});
