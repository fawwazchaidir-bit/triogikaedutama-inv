import "server-only";
import { prisma } from "../db";
import { Errors } from "../errors";
import { assertCan, type Actor } from "../actor";
import { dateToIso } from "../json";
import { loadSettingsRow } from "../services/settings";
import type { CompanySnapshot, DisplaySnapshot } from "../services/invoices";
import { formatRupiah } from "@/lib/finance/money";
import { terbilang } from "@/lib/finance/terbilang";
import { numberForFilename } from "@/lib/finance/invoice-number";
import { formatDateShort } from "@/lib/format";
import { image, safeCustomer } from "./document-data";
import type { CreditNotePdfData } from "./CreditNotePdf";

/**
 * Data PDF nota kredit (WP-05). Kop/identitas/cap/tanda tangan dari companySnapshot INVOICE asalnya (beku saat invoice terbit), format rupiah dari
 * displaySnapshot-nya. Nota kredit draft/menunggu persetujuan: watermark DRAFT, tanpa nomor, cap, dan tanda tangan (dicegah di sumber data).
 */
export interface CreditNoteDocument { data: CreditNotePdfData; filename: string; status: "DRAFT" | "SUBMITTED" | "ISSUED" | "CANCELLED"; number: string | null }

export async function loadCreditNoteDocument(actor: Actor, id: string): Promise<CreditNoteDocument> {
  assertCan(actor, "invoice:view");
  const cn = await prisma.creditNote.findUnique({
    where: { id },
    include: { invoice: { select: { number: true, invoiceDate: true, customerNameSnapshot: true, companySnapshot: true, displaySnapshot: true } }, refund: { select: { paymentDate: true } } },
  });
  if (!cn) throw Errors.notFound("Nota kredit");
  const isDraft = cn.status === "DRAFT" || cn.status === "SUBMITTED";
  assertCan(actor, isDraft ? "invoice:preview_draft" : "invoice:pdf");

  let company = cn.invoice.companySnapshot as unknown as CompanySnapshot | null;
  let display = cn.invoice.displaySnapshot as unknown as DisplaySnapshot | null;
  if (!company || !display) {
    // Tidak terjadi untuk invoice terbit/batal (snapshot wajib); jaga-jaga memakai pengaturan saat ini tanpa cap & tanda tangan.
    const st = await loadSettingsRow();
    company = {
      schemaVersion: 1, name: st.name, tagline: st.tagline, address: st.address, phone: st.phone, email: st.email, website: st.website,
      npwp: st.npwp, signerName: st.signerName, signerTitle: st.signerTitle, closingText: st.closingText,
      logoFileId: st.showLogo ? st.logoFileId : null, stampFileId: null, signatureFileId: null, paymentNote: st.paymentNote, footerNote: st.footerNote,
    };
    display = { rupiahStyle: st.rupiahStyle, terbilangSource: st.terbilangSource };
  }
  const style = display.rupiahStyle;
  const amount = Number(cn.amount), vat = Number(cn.vatAmount);
  const [logo, stamp, signature] = await Promise.all([
    image(company.logoFileId), isDraft ? null : image(company.stampFileId, "STAMP"), isDraft ? null : image(company.signatureFileId, "SIGNATURE"),
  ]);
  const number = isDraft ? "DRAFT" : cn.number!;
  const invoiceNumber = cn.invoice.number ?? "-";
  const cancelled = cn.status === "CANCELLED";
  const data: CreditNotePdfData = {
    watermark: isDraft ? "DRAFT" : cancelled ? "DIBATALKAN" : null,
    approved: !isDraft,
    disclaimer: isDraft
      ? "DRAFT — nota kredit belum disetujui. Bukan dokumen resmi; jangan dikirim kepada pelanggan."
      : cancelled ? `Nota kredit ini telah DIBATALKAN${cn.cancelDate ? ` pada ${formatDateShort(dateToIso(cn.cancelDate))}` : ""} dan tidak berlaku.` : null,
    company: {
      name: company.name, tagline: company.tagline, addressLines: company.address.split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
      phone: company.phone, email: company.email, npwp: company.npwp, signerName: company.signerName, signerTitle: company.signerTitle,
      closingText: company.closingText, paymentNote: null, footerNote: company.footerNote, logo, stamp, signature,
    },
    meta: { number, date: formatDateShort(dateToIso(cn.creditNoteDate)), invoiceNumber, invoiceDate: formatDateShort(dateToIso(cn.invoice.invoiceDate)) },
    customerName: cn.invoice.customerNameSnapshot,
    reason: cn.reason,
    sourceNote: cn.refund ? `Diterbitkan otomatis bersama refund tanggal ${formatDateShort(dateToIso(cn.refund.paymentDate))}.` : null,
    inword: terbilang(amount),
    amount: formatRupiah(amount, style),
    summary: [
      { label: "Nilai sebelum PPN", value: formatRupiah(amount - vat, style) },
      { label: "PPN", value: vat === 0 ? "0" : formatRupiah(vat, style), rule: true },
      { label: "Total Nota Kredit", value: formatRupiah(amount, style), bold: true },
    ],
  };
  const filename = isDraft
    ? `NotaKredit_DRAFT_${cn.id.slice(0, 8)}_${safeCustomer(cn.invoice.customerNameSnapshot)}.pdf`
    : `NotaKredit_${numberForFilename(number)}_${safeCustomer(cn.invoice.customerNameSnapshot)}.pdf`;
  return { data, filename, status: cn.status, number: cn.number };
}
