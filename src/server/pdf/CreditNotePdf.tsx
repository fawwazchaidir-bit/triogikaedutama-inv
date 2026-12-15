/* eslint-disable jsx-a11y/alt-text -- <Image> milik @react-pdf/renderer (bukan elemen DOM); PDF tidak memakai atribut alt */
import { Document, Image, Page, Text, View } from "@react-pdf/renderer";
import { MetaRow, Pair, s, type InvoicePdfData } from "./InvoicePdf";

/**
 * Template PDF NOTA KREDIT (buku akrual WP-05) — A4 landscape, kop/identitas/cap/tanda tangan IDENTIK dengan invoice asalnya (companySnapshot invoice).
 * Isi: nomor, rujukan invoice, nilai, PPN, alasan, terbilang. Draft/menunggu persetujuan → watermark DRAFT tanpa nomor, cap, dan tanda tangan;
 * dibatalkan → watermark DIBATALKAN. Komponen MURNI presentasi: seluruh teks sudah diformat di `credit-note-document.ts`.
 */
export interface CreditNotePdfData {
  watermark: "DRAFT" | "DIBATALKAN" | null;
  approved: boolean;
  disclaimer: string | null;
  company: InvoicePdfData["company"];
  meta: { number: string; date: string; invoiceNumber: string; invoiceDate: string };
  customerName: string;
  reason: string;
  /** Keterangan sumber (mis. "Refund atas pembayaran …"), opsional. */
  sourceNote: string | null;
  inword: string;
  summary: { label: string; value: string; bold?: boolean; rule?: boolean }[];
  amount: string;
}

export function CreditNotePdf({ data }: { data: CreditNotePdfData }) {
  const c = data.company;
  const wmColor = data.watermark === "DIBATALKAN" ? "#B3161F" : "#444444";
  return (
    <Document title={`Nota Kredit ${data.meta.number}`} author={c.name} subject={`Nota Kredit ${data.meta.number} — ${data.customerName}`} creator="Trilogika Financial Management System" producer="Trilogika Financial Management System">
      <Page size="A4" orientation="landscape" style={s.page}>
        <View style={s.content}>
          <View style={s.header}>
            <View style={s.brand}>
              {c.logo && <Image src={{ data: c.logo.data, format: c.logo.format }} style={s.logo} />}
              <View style={s.brandText}>
                <Text style={s.companyName}>{c.name}</Text>
                {c.tagline && <Text style={s.tagline}>“{c.tagline}”</Text>}
                {c.addressLines.map((l, i) => <Text key={i}>{l}</Text>)}
                {c.phone && <Pair label="Phone" value={c.phone} labelStyle={s.kvLabel} />}
                {c.email && <Pair label="Email" value={c.email} labelStyle={s.kvLabel} />}
                {c.npwp && <Pair label="NPWP" value={c.npwp} labelStyle={s.kvLabel} />}
              </View>
            </View>
            <View style={s.titleWrap}>
              <Text style={s.title}>NOTA KREDIT</Text>
              {data.watermark && <Text style={[s.statusTag, { color: wmColor }]}>** {data.watermark} **</Text>}
            </View>
            <View style={s.metaWrap}>
              <View style={s.metaBox}>
                <MetaRow label="Number" value={data.meta.number} bold />
                <MetaRow label="Date" value={data.meta.date} />
                <MetaRow label="Invoice" value={data.meta.invoiceNumber} />
                <MetaRow label="Inv. Date" value={data.meta.invoiceDate} />
              </View>
            </View>
          </View>

          <View style={s.customer}>
            <Text style={s.customerLabel}>Customer</Text>
            <Text style={s.bold}>: {data.customerName}</Text>
          </View>

          <View style={s.tableHead}>
            <Text style={[s.cNo, s.bold]}>No.</Text>
            <Text style={[s.cDesc, s.bold]}>Keterangan</Text>
            <Text style={[s.cNet, s.bold]}>Nilai</Text>
          </View>
          <View style={s.row}>
            <Text style={s.cNo}>1</Text>
            <View style={s.cDesc}>
              <Text>Pengurangan tagihan atas invoice {data.meta.invoiceNumber}</Text>
              <Text>Alasan: {data.reason}</Text>
              {data.sourceNote && <Text style={s.rowNote}>{data.sourceNote}</Text>}
            </View>
            <Text style={s.cNet}>{data.amount}</Text>
          </View>
          <View style={{ height: 40 }} />

          <View wrap={false}>
            <View style={s.bottom}>
              <View style={s.bottomLeft}>
                <View style={s.lr}><Text style={s.lrLabel}>Inword</Text><Text style={s.lrColon}>:</Text><Text style={s.lrValue}>{data.inword}</Text></View>
              </View>
              <View style={s.bottomMid}>
                <View style={s.closing}>
                  {data.approved && c.stamp && <Image src={{ data: c.stamp.data, format: c.stamp.format }} style={s.stamp} />}
                  {data.approved && c.signature && <Image src={{ data: c.signature.data, format: c.signature.format }} style={s.signature} />}
                  <Text>{c.closingText}</Text>
                  <Text>{c.signerTitle}</Text>
                  {data.approved ? <Text style={s.signer}>({c.signerName})</Text> : <Text style={s.pending}>( menunggu persetujuan )</Text>}
                </View>
              </View>
              <View style={s.bottomRight}>
                {data.summary.map((r, i) => (
                  <View key={i} style={r.rule ? [s.sumRow, s.sumRule] : s.sumRow}>
                    <Text style={r.bold ? s.bold : undefined}>{r.label}</Text>
                    <Text style={r.bold ? s.bold : undefined}>{r.value}</Text>
                  </View>
                ))}
              </View>
            </View>
          </View>
        </View>

        {(data.disclaimer || c.footerNote) && (
          <View fixed style={s.footer}>
            {data.disclaimer && <Text style={s.disclaimer}>{data.disclaimer}</Text>}
            {c.footerNote && <Text>{c.footerNote}</Text>}
          </View>
        )}
        <Text fixed style={s.pageNo} render={({ pageNumber, totalPages }) => `Halaman ${pageNumber} / ${totalPages}`} />
        {data.watermark && (
          <Text fixed style={[s.watermark, { color: wmColor, fontSize: data.watermark === "DIBATALKAN" ? 92 : 150 }]}>{data.watermark}</Text>
        )}
      </Page>
    </Document>
  );
}
