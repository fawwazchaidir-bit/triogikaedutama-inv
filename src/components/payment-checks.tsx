"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SelectField, TextAreaField } from "@/components/ui/field";
import { Notice } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";
import type { AllocationPreview, PaymentCheckItemDto, PaymentCheckKindValue } from "@/lib/finance-types";

const R = (n: number) => formatRupiah(n, "PLAIN");

/** Pengaitan akun pada pembayaran TANPA akun: pilih akun → pratinjau dampak + penahan (tanpa tombol timpa) → alasan → simpan (diperiksa ULANG di server). */
export function AllocateButton({ item, accounts }: { item: PaymentCheckItemDto; accounts: { id: string; name: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [preview, setPreview] = useState<AllocationPreview | null>(null);
  const [reason, setReason] = useState("");
  const [dupReason, setDupReason] = useState("");
  const [confirmOpening, setConfirmOpening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});

  async function loadPreview(id: string) {
    setAccountId(id); setPreview(null); setError(null); setConfirmOpening(false);
    if (!id) return;
    try { setPreview(await api<AllocationPreview>(`/api/finance/payment-checks/${item.paymentId}/preview`, { body: { accountId: id } })); } catch (e) { setError(errorMessage(e)); }
  }
  const needOpening = preview?.warnings.some((w) => w.requires === "confirmOpeningDate") ?? false;
  const needDup = preview?.warnings.some((w) => w.requires === "notDuplicateReason") ?? false;
  const ready = !!preview && preview.allowed && reason.trim().length >= 5 && (!needOpening || confirmOpening) && (!needDup || dupReason.trim().length >= 5);

  async function submit() {
    if (!preview) return;
    setBusy(true); setError(null); setFe({});
    try {
      await api(`/api/finance/payment-checks/${item.paymentId}/allocate`, { body: { accountId, reason, token: preview.token, confirmOpeningDate: confirmOpening, ...(needDup ? { notDuplicateReason: dupReason } : {}) } });
      toast.success("Pembayaran dikaitkan ke akun dan tercatat di jejak audit.");
      setOpen(false); router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) { setFe(e.fieldErrors); if (e.details?.reason === "PREVIEW_STALE") void loadPreview(accountId); }
    } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant="primary" onClick={() => setOpen(true)}>Alokasikan…</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="md" title="Kaitkan pembayaran ke akun"
        description={`${R(item.amount)} · ${item.date} · invoice ${item.invoiceNumber ?? "—"} — ${item.customerName}`}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="primary" onClick={() => void submit()} loading={busy} disabled={!ready}>Simpan pengaitan</Button></>}>
        <div className="space-y-3" data-testid="allocate-dialog">
          <Notice tone="info">Pilih rekening yang <strong>benar-benar menerima uang</strong> (sesuai mutasi bank). Pengaitan hanya mengisi akun yang kosong; tidak ada tombol timpa — yang tertahan harus diselesaikan lewat jalur resminya.</Notice>
          <SelectField label="Akun tujuan" required value={accountId} onChange={(e) => void loadPreview(e.target.value)} error={fe.accountId}>
            <option value="">Pilih akun…</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </SelectField>
          {preview && (
            <div className="space-y-2 text-sm" data-testid="allocate-preview">
              {preview.holds.map((h) => <Notice key={h.code} tone="danger"><span data-testid="allocate-hold"><strong>Ditahan ({h.code}):</strong> {h.message}</span></Notice>)}
              {preview.warnings.map((w) => <Notice key={w.code} tone={w.code === "BANK_EVIDENCE" ? "success" : "warn"}>{w.message}</Notice>)}
              <p className="text-xs text-muted" data-testid="allocate-impact"><strong>Dampak:</strong> {preview.impact.note} Saldo akun hari ini {R(preview.impact.accountBalanceBefore)} → {R(preview.impact.accountBalanceAfter)}.</p>
              {needOpening && <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={confirmOpening} onChange={(e) => setConfirmOpening(e.target.checked)} />Saya memastikan saldo awal akun belum memuat transaksi hari itu.</label>}
              {needDup && <TextAreaField label="Alasan bahwa ini BUKAN ganda" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={fe.notDuplicateReason} />}
            </div>
          )}
          <TextAreaField label="Alasan & bukti" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} placeholder="mis. Mutasi BNI 9 Nov TRF-01151 Rp19.500.000 cocok; uang masuk ke BNI" />
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      </Dialog>
    </>
  );
}

const KIND_LABEL: Record<Exclude<PaymentCheckKindValue, "ALLOCATE">, string> = {
  CONFIRM_ACCOUNT: "Konfirmasi rekening benar", CONFIRM_IN_OPENING: "Konfirmasi sudah termasuk saldo awal", CONFIRM_OPENING_EXCLUDES: "Konfirmasi saldo awal belum memuatnya", CONFIRM_NOT_DUPLICATE: "Konfirmasi bukan ganda",
};

/** Konfirmasi bahwa sebuah dugaan sudah DIPERIKSA dengan bukti (tidak mengubah angka). */
export function ConfirmCheckButton({ paymentId, kind }: { paymentId: string; kind: Exclude<PaymentCheckKindValue, "ALLOCATE"> }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    setBusy(true); setError(null);
    try { await api(`/api/finance/payment-checks/${paymentId}/confirm`, { body: { kind, reason } }); toast.success("Konfirmasi tercatat."); setOpen(false); setReason(""); router.refresh(); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>{KIND_LABEL[kind]}</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="sm" title={KIND_LABEL[kind]} description="Tidak mengubah saldo atau laporan; hanya mencatat bahwa butir ini sudah diperiksa dengan bukti."
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="primary" onClick={() => void submit()} loading={busy} disabled={reason.trim().length < 5}>Simpan konfirmasi</Button></>}>
        <TextAreaField label="Alasan & bukti" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="mis. Dicocokkan dengan mutasi bank / saldo awal per rekening koran" />
        {error && <div className="mt-3"><Notice tone="danger">{error}</Notice></div>}
      </Dialog>
    </>
  );
}
