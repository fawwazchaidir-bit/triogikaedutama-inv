"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { TextAreaField } from "@/components/ui/field";
import { Notice } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";

/**
 * Batalkan REFUND yang salah catat (uang tidak jadi dikembalikan, atau nominal/akun/PPh keliru): menambah baris pembalik (cermin persis) — baris refund
 * asli tetap terlihat. Bukan untuk membatalkan pengembalian yang SUDAH terjadi di bank; refund yang sudah dicocokkan ke mutasi harus dilepas dulu.
 */
export function RefundReverseButton({ refundId, amount, withholding, invoiceNumber }: { refundId: string; amount: number; withholding: number; invoiceNumber: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const money = -amount, pph = -withholding; // refund bernilai negatif di ledger
  const what = money > 0 ? `Refund ${formatRupiah(money, "PLAIN")}${pph > 0 ? ` (+ PPh ${formatRupiah(pph, "PLAIN")})` : ""}` : `Pembatalan PPh ${formatRupiah(pph, "PLAIN")}`;

  async function submit() {
    setBusy(true); setError(null); setFe({});
    try {
      const r = await api<{ creditNoteNumber?: string | null }>(`/api/payments/${refundId}/reverse`, { body: { reason } });
      toast.success(`Refund dibatalkan (dibalikkan).${r.creditNoteNumber ? ` Nota kredit ${r.creditNoteNumber} ikut dibatalkan.` : ""}`);
      setOpen(false); setReason("");
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) setFe(e.fieldErrors);
    } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant="danger" onClick={() => setOpen(true)}>Batalkan refund</Button>
      <ConfirmDialog open={open} onClose={() => !busy && setOpen(false)} onConfirm={submit} loading={busy} tone="danger" confirmLabel="Batalkan refund"
        title="Batalkan refund yang salah catat?" description={`${what} pada invoice ${invoiceNumber ?? ""} akan dibalikkan. Catatan refund asli tetap tersimpan; sisa tagihan berkurang kembali dan pembayaran dapat di-refund lagi dengan nilai yang benar.`}>
        <Notice tone="warn">Hanya untuk refund yang <strong>salah catat</strong> (uang tidak jadi dikembalikan, atau nominal/akun/PPh keliru). Bila uang memang sudah dikembalikan ke pelanggan di bank, jangan dibatalkan.</Notice>
        <div className="mt-3"><TextAreaField label="Alasan pembatalan refund" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} placeholder="mis. Nominal refund salah ketik; transfer belum dilakukan" /></div>
        {error && <div className="mt-3"><Notice tone="danger">{error}</Notice></div>}
      </ConfirmDialog>
    </>
  );
}
