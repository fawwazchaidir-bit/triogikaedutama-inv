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
import type { ReversalReviewDto } from "@/lib/finance-types";

type Kind = "RECORDING_ERROR" | "MONEY_MOVED";
const R = (n: number) => formatRupiah(n, "PLAIN");

/** Keputusan Finance atas SATU pembalikan: salah catat (dilewati bersama aslinya) atau uang nyata (tetap dihitung). Append-only; riwayat tidak dihapus. */
export function ReversalDecideButton({ item, canDecide }: { item: ReversalReviewDto; canDecide: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind | "">("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  if (!canDecide) return null;
  const current = item.decision?.kind ?? null;
  const willChangeEffect = (kind === "RECORDING_ERROR") !== (current === "RECORDING_ERROR");
  const lockedForChange = item.effectLock.blocked && kind !== "" && willChangeEffect;
  const matchedBlocksError = kind === "RECORDING_ERROR" && !!item.matchedToBank;

  async function submit() {
    if (!kind) return;
    setBusy(true); setError(null); setFe({});
    try {
      await api(`/api/finance/reversal-reviews/${item.reversalId}`, { body: { kind, reason } });
      toast.success(kind === "RECORDING_ERROR" ? "Pembalikan dinyatakan salah catat: dilewati bersama pembayaran aslinya." : "Pembalikan dinyatakan uang nyata: tetap dihitung.");
      setOpen(false); setKind(""); setReason("");
      router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) setFe(e.fieldErrors);
    } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant={item.decision ? "secondary" : "primary"} onClick={() => setOpen(true)}>
        {item.decision ? "Ubah keputusan" : "Klasifikasikan"}
      </Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="md" title="Klasifikasikan pembalikan"
        description={`Pembalikan ${R(Math.abs(item.reversal.amount))} (${item.reversal.date}) pada invoice ${item.invoiceNumber ?? ""} — akun ${item.accountName}`}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="primary" onClick={() => void submit()} loading={busy} disabled={!kind || lockedForChange || matchedBlocksError || reason.trim().length < 5}>Simpan keputusan</Button></>}>
        <div className="space-y-3" data-testid="reversal-decide">
          <Notice tone="info">
            Pembayaran aslinya bertanggal <strong>{item.original.date}</strong>, sebelum saldo awal akun ({item.openingDate}) — buku tidak pernah menghitungnya. Pembaliknya (<strong>{item.reversal.date}</strong>) dihitung.
            Tentukan sifatnya; tidak ada aturan otomatis dan tidak ada riwayat yang dihapus.
          </Notice>
          {item.suggestion && <Notice tone="success" ><span data-testid="reversal-suggestion"><strong>Saran (bukan keputusan):</strong> {item.suggestion.kind === "RECORDING_ERROR" ? "salah catat" : "uang nyata"} — {item.suggestion.why}</span></Notice>}
          <fieldset className="space-y-2 text-sm">
            <legend className="mb-1 font-medium text-ink-soft">Sifat pembalikan <span className="text-red-600">*</span></legend>
            <label className="flex items-start gap-2"><input type="radio" name="kind" className="mt-1" checked={kind === "RECORDING_ERROR"} onChange={() => setKind("RECORDING_ERROR")} />
              <span><strong>Salah catat</strong> — uang tidak pernah bergerak pada akun ini (mis. salah tanggal). Pembalik <strong>dilewati</strong> bersama aslinya.
                <span className="block text-xs text-muted">Jika dinyatakan: saldo akun {R(item.impactIfRecordingError.cash)} lebih tinggi sejak {item.reversal.date}; pendapatan {R(item.impactIfRecordingError.revenue)}; PPN keluaran {R(item.impactIfRecordingError.vat)}; PPh dipotong {R(item.impactIfRecordingError.withholding)}.</span></span></label>
            <label className="flex items-start gap-2"><input type="radio" name="kind" className="mt-1" checked={kind === "MONEY_MOVED"} onChange={() => setKind("MONEY_MOVED")} />
              <span><strong>Uang nyata</strong> keluar/berpindah (mis. dana dikembalikan lewat bank). Pembalik <strong>tetap dihitung</strong>.</span></label>
          </fieldset>
          {matchedBlocksError && <Notice tone="danger">Pembalik ini sudah dicocokkan dengan mutasi bank — uang bergerak nyata, jadi tidak dapat dinyatakan salah catat.</Notice>}
          {lockedForChange && <Notice tone="danger">{item.effectLock.reason}</Notice>}
          <TextAreaField label="Alasan & bukti" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} placeholder="mis. Uang masuk 9 Nov (mutasi TRF-01151); pembayaran 8 Nov salah tanggal" />
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      </Dialog>
    </>
  );
}
