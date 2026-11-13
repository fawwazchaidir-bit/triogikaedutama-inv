"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextAreaField } from "@/components/ui/field";
import { Notice } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong } from "@/lib/format";

/**
 * Pembalikan pembayaran: menambah baris koreksi (histori asli tidak dihapus) dengan alasan wajib.
 * Bila pembayaran ASLI bertanggal sebelum saldo awal akunnya (buku tidak pernah menghitungnya), pengguna WAJIB menyatakan sifatnya:
 *  • salah catat (uang tidak pernah bergerak pada akun ini) → pembalik ikut dilewati bersama aslinya;
 *  • uang memang sudah masuk lalu dikembalikan → bukan pembalikan: gunakan Refund (uang keluar nyata).
 */
export function PaymentReverseButton({ paymentId, amount, invoiceNumber, beforeOpening = false, paymentDate, openingDate, accountName }: {
  paymentId: string; amount: number; invoiceNumber: string | null;
  beforeOpening?: boolean; paymentDate?: string; openingDate?: string | null; accountName?: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [kind, setKind] = useState<"" | "ERROR" | "MONEY">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const blocked = beforeOpening && kind !== "ERROR";

  async function submit() {
    setBusy(true); setError(null); setFe({});
    try {
      await api(`/api/payments/${paymentId}/reverse`, { body: { reason, ...(beforeOpening ? { preOpeningKind: "RECORDING_ERROR" } : {}) } });
      toast.success("Pembayaran dibalikkan.");
      setOpen(false); setReason(""); setKind("");
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) setFe(e.fieldErrors);
    } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant="danger" onClick={() => setOpen(true)}>Balikkan</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="sm" title="Balikkan pembayaran?"
        description={`Pembayaran ${formatRupiah(amount, "PLAIN")} pada invoice ${invoiceNumber ?? ""} akan dibalikkan. Catatan asli tetap tersimpan; sisa tagihan bertambah kembali.`}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="danger" onClick={() => void submit()} loading={busy} disabled={blocked}>Balikkan pembayaran</Button></>}>
        {beforeOpening && (
          <div className="mb-4 space-y-3" data-testid="pre-opening-reversal">
            <Notice tone="warn">
              Pembayaran ini bertanggal <strong>{paymentDate ? formatDateLong(paymentDate) : "—"}</strong>, sebelum saldo awal akun <strong>{accountName ?? "—"}</strong>
              {openingDate ? ` (${formatDateLong(openingDate)})` : ""}. Buku <strong>tidak pernah menghitungnya</strong> (diperlakukan sebagai bagian saldo awal; belum tentu terbukti), jadi pembaliknya harus dinyatakan jelas — bila tidak, uang tampak keluar tanpa pasangan dan saldo akun kurang.
            </Notice>
            <fieldset className="space-y-2 text-sm">
              <legend className="mb-1 font-medium text-ink-soft">Sifat pembalikan <span className="text-red-600">*</span></legend>
              <label className="flex items-start gap-2"><input type="radio" name="pre-kind" className="mt-1" checked={kind === "ERROR"} onChange={() => setKind("ERROR")} />
                <span><strong>Salah catat</strong> — uang tidak pernah bergerak pada akun ini (mis. salah tanggal, akun, atau nominal). Pembalik ikut dilewati bersama aslinya.</span></label>
              <label className="flex items-start gap-2"><input type="radio" name="pre-kind" className="mt-1" checked={kind === "MONEY"} onChange={() => setKind("MONEY")} />
                <span><strong>Uang memang sudah masuk lalu dikembalikan</strong> ke pelanggan.</span></label>
            </fieldset>
            {kind === "MONEY" && <Notice tone="info">Itu bukan pembalikan: gunakan tombol <strong>Refund</strong> pada pembayaran ini (uang keluar nyata, dengan rekening dan tanggal pengembalian sebenarnya). Tutup dialog ini lalu klik Refund.</Notice>}
          </div>
        )}
        <TextAreaField label="Alasan pembalikan" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} placeholder="mis. Salah input nominal" />
        {error && <div className="mt-3"><Notice tone="danger">{error}</Notice></div>}
      </Dialog>
    </>
  );
}
