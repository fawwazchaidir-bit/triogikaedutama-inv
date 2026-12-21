"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, EmptyState, Notice } from "@/components/ui/card";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { TextAreaField, TextField } from "@/components/ui/field";
import { MoneyInput } from "@/components/ui/money-input";
import { Table, TableWrap, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateShort } from "@/lib/format";
import type { CreditNoteDto, InvoiceCreditSummaryDto } from "@/lib/types";

/**
 * NOTA KREDIT pada halaman invoice (buku akrual WP-05). Manual: draft → ajukan → terbit (penyetuju) → (batal = jurnal balik bertanggal hari pembatalan).
 * Nota kredit dari refund tampil di sini juga, tetapi hanya batal lewat pembalikan refund-nya.
 */
const R = (n: number) => formatRupiah(n, "PLAIN");
const STATUS: Record<CreditNoteDto["status"], [string, "gray" | "purple" | "green" | "dark"]> = {
  DRAFT: ["Draft", "gray"], SUBMITTED: ["Menunggu persetujuan", "purple"], ISSUED: ["Terbit", "green"], CANCELLED: ["Dibatalkan", "dark"],
};

type Action = { kind: "issue" | "submit" | "recall" | "delete"; cn: CreditNoteDto } | { kind: "return" | "cancel"; cn: CreditNoteDto };

export function CreditNotesCard({ summary, invoiceId, invoiceIssued, userId, canSubmit, canApprove, canPdf, canPreviewDraft, today }: {
  summary: InvoiceCreditSummaryDto; invoiceId: string; invoiceIssued: boolean; userId: string; canSubmit: boolean; canApprove: boolean; canPdf: boolean; /** P2 C-15: PDF draft/menunggu = invoice:preview_draft (pagar server sama). */ canPreviewDraft: boolean; today: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [form, setForm] = useState<null | { id?: string; version?: number; date: string; amount: number | null; reason: string; key: string }>(null);
  const [act, setAct] = useState<Action | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const S = summary.accrualStartDate;
  const canCreate = canSubmit && invoiceIssued && !!S && summary.room > 0;
  const mine = (c: CreditNoteDto) => canApprove || c.createdById === userId;

  function openCreate() {
    setError(null); setFe({});
    setForm({ date: today, amount: null, reason: "", key: crypto.randomUUID() });
  }
  function openEdit(c: CreditNoteDto) {
    setError(null); setFe({});
    setForm({ id: c.id, version: c.version, date: c.creditNoteDate, amount: c.amount, reason: c.reason, key: crypto.randomUUID() });
  }

  async function saveForm() {
    if (!form) return;
    setBusy(true); setError(null); setFe({});
    try {
      const body = { creditNoteDate: form.date, amount: form.amount, reason: form.reason };
      if (form.id) await api(`/api/credit-notes/${form.id}`, { method: "PUT", body: { ...body, expectedVersion: form.version } });
      else await api(`/api/credit-notes`, { body: { ...body, invoiceId, requestKey: form.key } });
      toast.success(form.id ? "Draft nota kredit disimpan." : "Draft nota kredit dibuat. Ajukan untuk persetujuan, atau terbitkan bila Anda penyetuju.");
      setForm(null);
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) setFe(e.fieldErrors);
    } finally { setBusy(false); }
  }

  async function runAction() {
    if (!act) return;
    setBusy(true); setError(null); setFe({});
    try {
      const id = act.cn.id;
      if (act.kind === "delete") await api(`/api/credit-notes/${id}`, { method: "DELETE" });
      else if (act.kind === "return" || act.kind === "cancel") await api(`/api/credit-notes/${id}/${act.kind}`, { body: { reason } });
      else {
        const r = await api<CreditNoteDto>(`/api/credit-notes/${id}/${act.kind}`, { body: act.kind === "issue" ? { expectedVersion: act.cn.version } : {} });
        if (act.kind === "issue") toast.success(`Nota kredit ${r.number} diterbitkan.`);
      }
      if (act.kind !== "issue") toast.success({ submit: "Nota kredit diajukan untuk persetujuan.", recall: "Pengajuan ditarik kembali menjadi draft.", delete: "Draft nota kredit dihapus.", return: "Nota kredit dikembalikan ke pembuat.", cancel: "Nota kredit dibatalkan (jurnal balik hari ini)." }[act.kind]);
      setAct(null); setReason("");
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) setFe(e.fieldErrors);
    } finally { setBusy(false); }
  }

  const actTitle = act ? {
    issue: `Terbitkan nota kredit ${R(act.cn.amount)}?`, submit: "Ajukan nota kredit untuk persetujuan?", recall: "Tarik kembali pengajuan?", delete: "Hapus draft nota kredit?",
    return: "Kembalikan nota kredit ke pembuat?", cancel: `Batalkan nota kredit ${act.cn.number}?`,
  }[act.kind] : "";
  const actDesc = act ? {
    issue: `Nomor NK dialokasikan sekarang. Tagihan invoice berkurang ${R(act.cn.amount)} (PPN dihitung ulang saat terbit). Pembayaran tercatat tidak berubah.`,
    submit: "Isi nota kredit dikunci selama diperiksa penyetuju.", recall: "Nota kredit kembali menjadi draft dan dapat diubah.", delete: "Draft yang dihapus tidak meninggalkan nomor.",
    return: "Nota kredit kembali menjadi draft beserta catatan Anda.", cancel: "Nota kredit tetap tercatat; buku akrual membuat jurnal balik bertanggal hari ini. Sisa tagihan setelah nota kredit naik kembali.",
  }[act.kind] : "";

  return (
    <Card>
      <CardHeader title="Nota kredit" description="Pengurangan tagihan (buku akrual). Pembayaran tercatat, sisa tagihan, dan status pembayaran invoice tidak berubah."
        actions={canCreate ? <Button size="sm" variant="primary" onClick={openCreate} data-testid="credit-note-new">Buat nota kredit</Button> : undefined} />
      {!S && <div className="px-5 pb-4"><Notice tone="info">Buku akrual belum diaktifkan (tanggal mulai buku akrual belum diisi), sehingga nota kredit belum dapat dibuat.</Notice></div>}
      {S && invoiceIssued && summary.room <= 0 && canSubmit && (
        <div className="px-5 pb-4"><Notice tone="info">Tidak ada sisa tagihan setelah nota kredit. Pengembalian uang yang sudah dibayar dilakukan lewat <strong>Refund</strong> pada pembayaran (nota kredit dibuat otomatis).</Notice></div>
      )}
      {summary.items.length === 0 ? <EmptyState title="Belum ada nota kredit" /> : (
        <TableWrap>
          <Table>
            <thead><tr><Th>Nomor</Th><Th>Tanggal</Th><Th>Sumber / alasan</Th><Th align="right">Nilai</Th><Th align="right">PPN</Th><Th align="right">Aksi</Th></tr></thead>
            <tbody>
              {summary.items.map((c) => (
                <tr key={c.id} data-testid={`credit-note-row-${c.id}`}>
                  <Td><span className="font-medium">{c.number ?? "DRAFT"}</span><Badge tone={STATUS[c.status][1]} className="ml-1.5">{STATUS[c.status][0]}</Badge></Td>
                  <Td>{formatDateShort(c.creditNoteDate)}{c.cancelDate && <span className="block text-xs text-muted">batal {formatDateShort(c.cancelDate)}</span>}</Td>
                  <Td>
                    {c.refundPaymentId ? <Badge tone="amber">Dari refund</Badge> : <Badge>Manual</Badge>}
                    <span className="block text-sm">{c.reason}</span>
                    {c.returnReason && c.status === "DRAFT" && <span className="block text-xs text-brand-700">Dikembalikan {c.returnedByName}: {c.returnReason}</span>}
                    {c.cancelReason && <span className="block text-xs text-muted">Alasan batal: {c.cancelReason}</span>}
                  </Td>
                  <Td align="right">{R(c.amount)}</Td>
                  <Td align="right">{R(c.vatAmount)}{(c.status === "DRAFT" || c.status === "SUBMITTED") && <span className="block text-xs text-muted">pratinjau</span>}</Td>
                  <Td align="right">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {(c.status === "DRAFT" || c.status === "SUBMITTED" ? canPreviewDraft : canPdf) && <a className="text-sm underline" href={`/api/credit-notes/${c.id}/pdf`} target="_blank" rel="noreferrer">PDF</a>}
                      {c.status === "DRAFT" && canSubmit && mine(c) && <>
                        <Button size="sm" onClick={() => openEdit(c)}>Ubah</Button>
                        <Button size="sm" onClick={() => setAct({ kind: "submit", cn: c })}>Ajukan</Button>
                        <Button size="sm" variant="danger" onClick={() => setAct({ kind: "delete", cn: c })}>Hapus</Button>
                      </>}
                      {c.status === "SUBMITTED" && canSubmit && mine(c) && <Button size="sm" onClick={() => setAct({ kind: "recall", cn: c })}>Tarik kembali</Button>}
                      {c.status === "SUBMITTED" && canApprove && <Button size="sm" onClick={() => { setReason(""); setAct({ kind: "return", cn: c }); }}>Kembalikan</Button>}
                      {(c.status === "DRAFT" || c.status === "SUBMITTED") && canApprove && <Button size="sm" variant="primary" onClick={() => setAct({ kind: "issue", cn: c })} data-testid="credit-note-issue">Terbitkan</Button>}
                      {c.status === "ISSUED" && !c.refundPaymentId && canApprove && invoiceIssued && <Button size="sm" variant="danger" onClick={() => { setReason(""); setAct({ kind: "cancel", cn: c }); }}>Batalkan</Button>}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </TableWrap>
      )}

      {form && (
        <Dialog open onClose={() => !busy && setForm(null)} title={form.id ? "Ubah draft nota kredit" : "Buat nota kredit"} size="md"
          description={`Maksimal ${R(summary.room)} (sisa tagihan setelah nota kredit). Tanggal ≥ ${S ? formatDateShort(S) : "-"} dan tidak di masa depan.`}
          footer={<><Button onClick={() => setForm(null)} disabled={busy}>Batal</Button><Button variant="primary" loading={busy} onClick={() => void saveForm()} data-testid="credit-note-save">Simpan draft</Button></>}>
          {error && <div className="mb-3"><Notice tone="danger">{error}</Notice></div>}
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Tanggal nota kredit" type="date" required value={form.date} min={S ?? undefined} max={today} onChange={(e) => setForm({ ...form, date: e.target.value })} error={fe.creditNoteDate} />
            <MoneyInput label="Nilai nota kredit (termasuk PPN)" required value={form.amount} onChange={(v) => setForm({ ...form, amount: v })} error={fe.amount} hint={`Maksimal ${R(summary.room)}`} />
            <TextAreaField className="sm:col-span-2" label="Alasan" required rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} error={fe.reason} placeholder="mis. Potongan harga karena 2 peserta batal hadir" />
          </div>
          <p className="mt-3 text-xs text-muted">PPN dihitung otomatis secara proporsional (sama dengan pembayaran) dan dihitung ulang saat diterbitkan.</p>
        </Dialog>
      )}

      {act && (
        <ConfirmDialog open onClose={() => !busy && setAct(null)} onConfirm={() => void runAction()} loading={busy} tone={act.kind === "delete" || act.kind === "cancel" ? "danger" : "primary"}
          confirmLabel={{ issue: "Terbitkan", submit: "Ajukan", recall: "Tarik kembali", delete: "Hapus", return: "Kembalikan", cancel: "Batalkan nota kredit" }[act.kind]}
          title={actTitle} description={actDesc}>
          {(act.kind === "return" || act.kind === "cancel") && (
            <TextAreaField label={act.kind === "cancel" ? "Alasan pembatalan" : "Catatan untuk pembuat"} required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} />
          )}
          {error && <div className="mt-3"><Notice tone="danger">{error}</Notice></div>}
        </ConfirmDialog>
      )}
    </Card>
  );
}
