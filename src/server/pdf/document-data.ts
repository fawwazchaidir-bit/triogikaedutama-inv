import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { Errors } from "../errors";
import { actorCan, assertCan, type Actor } from "../actor";
import { dateToIso } from "../json";
import { readFileBytes } from "../services/files";
import { loadSettingsRow } from "../services/settings";
import type { CompanySnapshot, CustomerSnapshot, DisplaySnapshot } from "../services/invoices";
import { formatNumberId, formatRupiah, type RupiahStyle } from "@/lib/finance/money";
import { terbilang } from "@/lib/finance/terbilang";
import { numberForFilename } from "@/lib/finance/invoice-number";
import { resolveRemark } from "@/lib/finance/remark";
import { env } from "../env";
import { derivePaymentStatus } from "@/lib/finance/calculate";
import { formatDateShort, todayIso } from "@/lib/format";
import { settlementDate } from "@/lib/finance/settlement";
import type { InvoicePdfData, PdfImage } from "./InvoicePdf";
import { normalizeSeal } from "../images/seal";
import type { InvoiceTaxGroupDto } from "@/lib/types";

/**
 * Menyusun data dokumen PDF dari invoice TERSIMPAN.
 *  • ISSUED / CANCELLED → HANYA dari snapshot beku (perubahan master/pengaturan tidak berpengaruh); nomor, tanda tangan
 *                         Finance Manager, dan cap muncul.
 *  • DRAFT / SUBMITTED  → dari data tersimpan + master saat ini, diberi watermark DRAFT. TANPA nomor, tanda tangan, dan cap
 *                         sampai diverifikasi (dicegah di sini, di sumber data — bukan sekadar disembunyikan di template).
 *  • ISSUED + LUNAS     → isi tetap dari snapshot; judul berganti KWITANSI + watermark LUNAS + tanggal pelunasan sehingga berfungsi sebagai bukti pembayaran.
 *                         Status lunas dibaca saat PDF dibuat: bila pembayaran dibalik, watermark otomatis hilang.
 * Tidak pernah memakai nilai dari input browser yang belum disimpan.
 */

export async function image(fileId: string | null | undefined, seal?: "STAMP" | "SIGNATURE"): Promise<PdfImage | null> {
  const f = await readFileBytes(fileId);
  if (!f) return null;
  if (seal) {
    // Berkas cap/tanda tangan lama (diunggah sebelum aturan ukuran) dinormalkan saat render: latar putih → transparan, ukuran baku.
    try { return { data: (await normalizeSeal(seal, f.data, { strict: false })).data, format: "png" }; } catch { /* gagal → pakai berkas apa adanya */ }
  }
  const format = f.mimeType === "image/png" ? "png" : f.mimeType === "image/jpeg" ? "jpg" : null;
  return format ? { data: f.data, format } : null;
}

const fmtQty = (q: string) => q.replace(".", ",");
const fmtAmt = (n: number, style: RupiahStyle) => (n === 0 ? "0" : formatRupiah(n, style));
export const safeCustomer = (name: string) => name.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);

export interface InvoiceDocument {
  data: InvoicePdfData;
  filename: string;
  status: "DRAFT" | "SUBMITTED" | "ISSUED" | "CANCELLED";
  /** Invoice terbit yang sudah lunas → PDF berjudul KWITANSI dan berwatermark LUNAS. */
  paid: boolean;
  number: string | null;
  invoiceId: string;
  /** Nilai invoice (Rp). */
  total: number;
  /** Nilai TERLUNASI menurut ledger yang dipakai saat PDF ini dibuat (uang diterima − pembalikan − refund + PPh dipotong); 0 bila belum terbit atau belum ada pembayaran. */
  settled: number;
  /**
   * Sisa tagihan yang tercermin pada PDF: invoice terbit = total − settled; draft/diajukan = total − DP (pratinjau, belum ada ledger); dibatalkan = 0.
   * Angka-angka ini dihitung dari data yang SAMA dengan teks PDF, sehingga `settled` aman dipakai sebagai "pembayaran yang tercermin di PDF".
   */
  balance: number;
}

/** Baris invoice beserta relasi yang dibutuhkan untuk menyusun dokumen. */
export type InvoiceForDocument = Prisma.InvoiceGetPayload<{ include: { items: true; customer: true; bankAccount: true } }>;

/** Jalur MANUSIA: visibilitas menurut peran + izin pratinjau/PDF, lalu `buildInvoiceDocument`. */
export async function loadInvoiceDocument(actor: Actor, id: string): Promise<InvoiceDocument> {
  const visibility = actorCan(actor, "invoice:view") ? {} : actorCan(actor, "invoice:view_own") ? { createdById: actor.userId } : null;
  if (!visibility) throw Errors.forbidden();
  const inv = await prisma.invoice.findFirst({
    where: { id, ...visibility },
    include: { items: { orderBy: { lineNo: "asc" } }, customer: true, bankAccount: true },
  });
  if (!inv) throw Errors.notFound("Invoice");
  // DRAFT & SUBMITTED (menunggu verifikasi) diperlakukan sama: belum resmi.
  const isDraft = inv.status === "DRAFT" || inv.status === "SUBMITTED";
  assertCan(actor, isDraft ? "invoice:preview_draft" : "invoice:pdf");
  return buildInvoiceDocument(inv);
}

/**
 * Jalur SISTEM (integrasi mesin-ke-mesin): tanpa Actor. Pemanggil bertanggung jawab atas otorisasinya (kredensial mesin sudah terautentikasi dan
 * ber-scope). Isi dokumen identik dengan jalur manusia (`buildInvoiceDocument`).
 */
export async function loadInvoiceDocumentSystem(id: string): Promise<InvoiceDocument> {
  const inv = await prisma.invoice.findUnique({
    where: { id },
    include: { items: { orderBy: { lineNo: "asc" } }, customer: true, bankAccount: true },
  });
  if (!inv) throw Errors.notFound("Invoice");
  return buildInvoiceDocument(inv);
}

/** Inti penyusunan dokumen dari baris invoice yang SUDAH lolos otorisasi pemanggil. */
export async function buildInvoiceDocument(inv: InvoiceForDocument): Promise<InvoiceDocument> {
  const isDraft = inv.status === "DRAFT" || inv.status === "SUBMITTED";

  // ── Sumber data: snapshot (terbit/batal) atau master saat ini (draft) ──
  let company: CompanySnapshot;
  let display: DisplaySnapshot;
  let customerName: string;
  let bank: { label: string; accountNumber: string; accountName: string } | null;
  if (isDraft) {
    const st = await loadSettingsRow();
    company = {
      schemaVersion: 1, name: st.name, tagline: st.tagline, address: st.address, phone: st.phone, email: st.email, website: st.website,
      npwp: st.npwp, signerName: st.signerName, signerTitle: st.signerTitle, closingText: st.closingText,
      logoFileId: st.showLogo ? st.logoFileId : null, stampFileId: null, signatureFileId: null, // belum diverifikasi: tanpa cap & tanda tangan
      paymentNote: st.paymentNote, footerNote: st.footerNote,
    };
    display = { rupiahStyle: st.rupiahStyle, terbilangSource: st.terbilangSource };
    customerName = inv.customer.name;
    const b = inv.bankAccount ?? (await prisma.bankAccount.findFirst({ where: { isActive: true, isDefault: true } }));
    bank = b ? { label: b.label, accountNumber: b.accountNumber, accountName: b.accountName } : null;
  } else {
    if (!inv.companySnapshot || !inv.displaySnapshot) throw new Error(`Invoice ${inv.number} tidak memiliki snapshot — data tidak konsisten`);
    company = inv.companySnapshot as unknown as CompanySnapshot;
    display = inv.displaySnapshot as unknown as DisplaySnapshot;
    customerName = inv.customerNameSnapshot;
    bank = inv.bankLabel ? { label: inv.bankLabel, accountNumber: inv.bankAccountNumber ?? "", accountName: inv.bankAccountName ?? "" } : null;
  }
  void (inv.customerSnapshot as CustomerSnapshot | null);

  const style = display.rupiahStyle;
  const total = Number(inv.totalAmount);
  const dp = Number(inv.downPaymentAmount);
  const descriptions = inv.items.map((i) => i.description);
  const programTexts = inv.items.map((i) => i.programText);
  const taxGroups = ((inv.taxSnapshot as { groups?: InvoiceTaxGroupDto[] } | null)?.groups ?? []);
  const includedTax = taxGroups.filter((g) => !g.addedToTotal).reduce((a, g) => a + g.taxAmount, 0);

  const lines = inv.items.map((it) => ({
    no: it.lineNo,
    descriptionLines: it.description.split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
    quantity: `${fmtQty(it.quantity.toString())} ${it.unit}`,
    unitPrice: formatRupiah(Number(it.unitPrice), style),
    netAmount: formatRupiah(Number(it.netAmount), style),
    note: Number(it.discountAmount) > 0 ? `Diskon: -${formatRupiah(Number(it.discountAmount), style)}` : null,
  }));

  const summary: InvoicePdfData["summary"] = [];
  const extraDiscount = Number(inv.extraDiscountAmount);
  if (inv.items.length > 1 || extraDiscount > 0) summary.push({ label: "Subtotal", value: formatRupiah(Number(inv.subtotalAmount), style) });
  if (extraDiscount > 0) summary.push({ label: "Discount", value: `-${formatRupiah(extraDiscount, style)}` });
  summary.push({ label: "Down Payment", value: fmtAmt(dp, style), bold: true, rule: true });
  summary.push({ label: includedTax > 0 ? "Tax (sudah termasuk)" : "Tax", value: fmtAmt(includedTax > 0 ? includedTax : Number(inv.taxAmount), style) });
  summary.push({ label: "Transport", value: fmtAmt(Number(inv.transportAmount), style) });
  summary.push({ label: "Administrasi", value: fmtAmt(Number(inv.adminAmount), style) });
  summary.push({ label: "Nett Total", value: formatRupiah(total, style), bold: true });

  // ── Dua bagian yang dipisahkan jelas ──
  //  A. NILAI INVOICE saat diterbitkan (baris di atas: DP awal, pajak, Nett Total) = snapshot, tidak berubah selamanya.
  //  B. POSISI PEMBAYARAN TERKINI (di bawah) = dihitung dari LEDGER pembayaran saat PDF dibuat: diterima, pembalikan, PPh dipotong, sisa.
  // Sisa Tagihan TIDAK PERNAH dihitung dari "total − DP awal" pada invoice terbit (DP bisa dibalik / ada pembayaran berikutnya).
  let paidOn: string | null = null;
  let balance: number | null = null; // sisa menurut ledger (hanya invoice terbit yang punya pembayaran)
  let settledNow = 0; // nilai terlunasi menurut ledger (0 bila belum ada pembayaran)
  if (inv.status === "ISSUED") {
    const pays = await prisma.payment.findMany({
      where: { invoiceId: inv.id }, orderBy: { createdAt: "asc" },
      select: { id: true, entryType: true, reversesPaymentId: true, paymentDate: true, amount: true, withholdingAmount: true },
    });
    if (pays.length > 0) {
      const received = pays.filter((p) => p.entryType === "PAYMENT").reduce((a, p) => a + Number(p.amount), 0);
      const reversed = -pays.filter((p) => p.entryType === "REVERSAL").reduce((a, p) => a + Number(p.amount), 0); // pembalikan bernilai negatif di ledger
      const refunded = -pays.filter((p) => p.entryType === "REFUND" || p.entryType === "REFUND_REVERSAL").reduce((a, p) => a + Number(p.amount), 0); // refund NETO kepada pelanggan (refund negatif; pembalikan refund positif)
      const withheld = pays.reduce((a, p) => a + Number(p.withholdingAmount), 0); // PPh dipotong (pembalikan/refund = negatif)
      const settled = received - reversed - refunded + withheld;
      balance = total - settled;
      settledNow = settled;
      if (derivePaymentStatus(total, settled) === "PAID") {
        paidOn = settlementDate(pays.map((p) => ({ id: p.id, entryType: p.entryType, reversesPaymentId: p.reversesPaymentId, date: dateToIso(p.paymentDate) })));
      }
      summary.push({ label: `Status Pembayaran per ${formatDateShort(todayIso(env().APP_TIMEZONE))}`, value: "", bold: true, rule: true });
      if (received > 0) summary.push({ label: "Pembayaran diterima", value: formatRupiah(received, style) });
      if (reversed > 0) summary.push({ label: "Pembalikan pembayaran", value: `-${formatRupiah(reversed, style)}` });
      if (refunded > 0) summary.push({ label: "Refund kepada pelanggan", value: `-${formatRupiah(refunded, style)}` });
      if (withheld !== 0) summary.push({ label: "PPh dipotong pelanggan", value: formatRupiah(withheld, style) });
      summary.push({ label: "Sisa Tagihan", value: formatRupiah(balance, style), bold: true });
    }
  } else if (isDraft && dp > 0) {
    summary.push({ label: "Sisa Tagihan", value: formatRupiah(total - dp, style), bold: true }); // pratinjau draft: belum ada ledger
  }
  const paid = paidOn !== null;
  if (paid) summary.push({ label: "Status", value: `LUNAS (${formatDateShort(paidOn)})`, bold: true, rule: false });

  const number = isDraft ? "DRAFT" : inv.number!;
  // Terbilang "sisa": pada invoice terbit memakai sisa menurut ledger; bila sudah lunas (sisa 0) memakai nilai invoice agar tidak "nol rupiah".
  const inwordAmount = display.terbilangSource !== "BALANCE" ? total : balance !== null ? (balance > 0 ? balance : total) : isDraft ? total - dp : total;

  const [logo, stamp, signature] = await Promise.all([image(company.logoFileId), image(company.stampFileId, "STAMP"), image(company.signatureFileId, "SIGNATURE")]);

  const data: InvoicePdfData = {
    title: paid ? "KWITANSI" : "INVOICE",
    watermark: isDraft ? "DRAFT" : inv.status === "CANCELLED" ? "DIBATALKAN" : paid ? "LUNAS" : null,
    approved: !isDraft,
    disclaimer: isDraft
      ? "DRAFT — belum diverifikasi Finance Manager. Bukan invoice resmi; jangan dikirim atau ditagihkan kepada pelanggan."
      : inv.status === "CANCELLED" ? "Invoice ini telah DIBATALKAN dan tidak berlaku sebagai tagihan."
        : paid ? `LUNAS — pembayaran diterima penuh pada ${formatDateShort(paidOn)}. Dokumen ini berfungsi sebagai bukti pembayaran.` : null,
    company: {
      name: company.name, tagline: company.tagline,
      addressLines: company.address.split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
      phone: company.phone, email: company.email, npwp: company.npwp,
      signerName: company.signerName, signerTitle: company.signerTitle, closingText: company.closingText,
      paymentNote: company.paymentNote, footerNote: company.footerNote, logo, stamp, signature,
    },
    meta: { number, invoiceDate: formatDateShort(dateToIso(inv.invoiceDate)), paymentTerm: inv.paymentMethod, dueDate: formatDateShort(dateToIso(inv.dueDate)) },
    customerName,
    lines,
    inword: terbilang(inwordAmount),
    invoicePaymentNote: inv.paymentNote?.trim() || null,
    // Remark = teks PROGRAM tetap (bukan Product Description yang dinamis / berisi nama peserta).
    remark: resolveRemark(inv.remark, programTexts, descriptions),
    bank,
    summary,
  };

  const filename = isDraft
    ? `Invoice_DRAFT_${inv.id.slice(0, 8)}_${safeCustomer(customerName)}.pdf`
    : `${paid ? "Kwitansi" : "Invoice"}_${numberForFilename(number)}_${safeCustomer(customerName)}.pdf`;
  const balanceNow = inv.status === "CANCELLED" ? 0 : balance !== null ? balance : isDraft ? total - dp : total;
  return { data, filename, status: inv.status, paid, number: inv.number, invoiceId: inv.id, total, settled: settledNow, balance: balanceNow };
}

export { formatNumberId };
