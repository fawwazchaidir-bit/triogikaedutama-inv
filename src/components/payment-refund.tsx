"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field";
import { MoneyInput } from "@/components/ui/money-input";
import { Notice } from "@/components/ui/card";
import { FILE_INPUT } from "@/components/ui/styles";
import { useToast } from "@/components/ui/toast";
import { PendingRequestNotices } from "@/components/pending-request-notices";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong } from "@/lib/format";
import { clearPending, loadPending, savePending, type PendingBase } from "@/lib/pending-request";
import { newRequestId } from "@/lib/request-id";
import type { CashAccountOptionDto } from "@/lib/finance-types";
import { MoneyAccountField, accountBlocked } from "@/components/money-account-field";
import type { PaymentDto } from "@/lib/types";
import type { SimilarRefundDto } from "@/server/services/payments";

const METHODS = ["Transfer", "Tunai", "QRIS", "Virtual Account", "Cek/Giro", "Lainnya"];
const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const jam = (iso: string) => new Date(iso).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false });

/** Pembayaran yang dapat di-refund (sisa = jumlah asal − refund sebelumnya). */
export interface RefundablePayment {
  id: string; invoiceId: string; invoiceNumber: string | null; paymentDate: string; method: string; reference: string | null;
  amount: number; withholdingAmount: number; refundedAmount: number; refundedWithholding: number; cashAccountName: string | null; cashAccountId: string | null;
  /** Total dibayar invoice saat ini (menentukan apakah refund ini mengosongkan invoice → opsi membatalkan invoice). */
  invoicePaid: number;
}
type RefundMode = "FULL" | "PARTIAL" | "WITHHOLDING_ONLY";
interface RefundForm { mode: RefundMode; date: string; amount: number | null; withholding: number | null; method: string; cashAccountId: string; confirmOpening: boolean; reference: string; note: string; reason: string; cancel: boolean; cancelReason: string; replacement: boolean }
interface PendingRefund extends PendingBase { form: RefundForm; proofId: string | null; proofName: string | null }
const pendingKey = (paymentId: string) => `fms:pending-refund:${paymentId}`;

/**
 * Refund pembayaran invoice (uang dikembalikan kepada pelanggan). Tercatat SEKALI di ledger pembayaran (tidak sebagai pengeluaran biasa, tidak membalik
 * pembayaran asal): pembayaran asal dan pencocokannya dengan mutasi masuk tetap menjadi riwayat; refund ini yang dicocokkan ke mutasi pengembalian.
 */
export function PaymentRefundButton({ payment, canCancelInvoice }: { payment: RefundablePayment; canCancelInvoice: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>Refund</Button>
      {open && <RefundDialog payment={payment} canCancelInvoice={canCancelInvoice} onClose={() => setOpen(false)} />}
    </>
  );
}

function RefundDialog({ payment, canCancelInvoice, onClose }: { payment: RefundablePayment; canCancelInvoice: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const remCash = payment.amount - payment.refundedAmount, remWh = payment.withholdingAmount - payment.refundedWithholding;
  const storageKey = pendingKey(payment.id);
  const whOnly0 = remCash <= 0; // uang sudah habis di-refund: tinggal membatalkan PPh dipotong (bukti potong dibatalkan)
  const blank = (): RefundForm => ({ mode: whOnly0 ? "WITHHOLDING_ONLY" : "FULL", date: today(), amount: whOnly0 ? 0 : remCash, withholding: remWh || null, method: "Transfer", cashAccountId: "", confirmOpening: false, reference: "", note: "", reason: "", cancel: false, cancelReason: "", replacement: false });
  const [restored, setRestored] = useState<PendingRefund | null>(() => loadPending<PendingRefund>(storageKey));
  const [key, setKey] = useState<string>(() => restored?.key ?? newRequestId());
  const [f, setFRaw] = useState<RefundForm>(() => restored?.form ?? blank());
  const [accounts, setAccounts] = useState<CashAccountOptionDto[]>([]);
  const [proof, setProof] = useState<File | null>(null);
  const [proofId, setProofId] = useState<string | null>(restored?.proofId ?? null);
  const [proofName, setProofName] = useState<string | null>(restored?.proofName ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [netErr, setNetErr] = useState(false);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [dup, setDup] = useState<SimilarRefundDto | null>(null);
  const [confirmDup, setConfirmDup] = useState(false);
  const [dupReason, setDupReason] = useState("");
  const [recovery, setRecovery] = useState<{ state: "checking" | "notsaved" | "saved"; refund?: PaymentDto } | null>(null);
  useEffect(() => {
    let live = true;
    api<CashAccountOptionDto[]>("/api/finance/cash-accounts/options").then((a) => { if (live) setAccounts(a); }, () => undefined);
    return () => { live = false; };
  }, []);

  const setF = (v: RefundForm) => { setFRaw(v); setDup(null); setConfirmDup(false); };
  const setMode = (mode: RefundMode) => setF(mode === "FULL" ? { ...f, mode, amount: remCash, withholding: remWh || null } : mode === "PARTIAL" ? { ...f, mode, amount: null, withholding: null } : { ...f, mode, amount: 0, withholding: remWh });
  const whOnly = f.mode === "WITHHOLDING_ONLY";
  // Setelah refund ini, apakah invoice tidak punya pembayaran tersisa? (hanya kemudian pembatalan invoice dimungkinkan)
  const clears = payment.invoicePaid - (whOnly ? 0 : f.amount ?? 0) - (f.withholding ?? 0) === 0;
  const showCancel = canCancelInvoice && clears;

  async function checkStatus() {
    setRecovery({ state: "checking" });
    try {
      const r = await api<PaymentDto | null>(`/api/payments/request/${key}`);
      setRecovery(r ? { state: "saved", refund: r } : { state: "notsaved" });
    } catch (e) { setRecovery(null); setError(errorMessage(e)); }
  }
  function startFresh() {
    clearPending(storageKey);
    setRestored(null); setKey(newRequestId()); setFRaw(blank()); setProof(null); setProofId(null); setProofName(null);
    setRecovery(null); setError(null); setNetErr(false); setDup(null); setConfirmDup(false); setDupReason("");
  }

  async function submit(confirm = false) {
    setBusy(true); setError(null); setFe({}); setNetErr(false);
    try {
      let proofFileId = whOnly ? null : proofId;
      if (!whOnly && proof && !proofFileId) {
        const fd = new FormData(); fd.append("file", proof);
        let res: Response;
        try { res = await fetch("/api/payments/proof", { method: "POST", body: fd }); } catch { throw new ApiClientError("Tidak dapat terhubung ke server. Periksa koneksi Anda.", 0, "NETWORK"); }
        const j = await res.json();
        if (!res.ok) throw new ApiClientError(j.error?.message ?? "Gagal mengunggah bukti.", res.status, j.error?.code ?? "UNKNOWN", j.error?.fieldErrors);
        proofFileId = j.data.id as string; setProofId(proofFileId); setProofName(proof.name);
      }
      // Simpan dulu: bila respons hilang di jalan, pengiriman ini dapat diperiksa/dikirim ulang dengan ID yang sama.
      savePending<PendingRefund>(storageKey, { key, savedAt: Date.now(), form: f, proofId: proofFileId, proofName: proof?.name ?? proofName });
      const r = await api<PaymentDto & { invoiceCancelled?: boolean; replacementId?: string | null }>(`/api/payments/${payment.id}/refund`, { body: {
        amount: whOnly ? 0 : f.amount ?? 0, withholdingAmount: f.withholding ?? 0, refundDate: f.date, method: whOnly ? "Pembatalan bukti potong" : f.method, cashAccountId: whOnly ? null : f.cashAccountId || null, confirmOpeningDate: whOnly ? false : f.confirmOpening,
        reference: f.reference, note: f.note, reason: f.reason, proofFileId, requestKey: key, confirmDuplicate: confirm, duplicateReason: confirm ? dupReason : undefined,
        cancelInvoice: showCancel && f.cancel ? { reason: f.cancelReason, createReplacement: f.replacement } : undefined,
      } });
      clearPending(storageKey);
      const nk = r.creditNoteNumber ? ` Nota kredit ${r.creditNoteNumber} terbit otomatis.` : "";
      toast.success((r.invoiceCancelled ? "Refund dicatat dan invoice dibatalkan." : "Refund dicatat.") + nk);
      onClose();
      if (r.replacementId) router.push(`/invoices/${r.replacementId}/edit`); else router.refresh();
    } catch (e) {
      if (e instanceof ApiClientError) {
        const unknownOutcome = e.status === 0 || e.status >= 500 || e.details.reason === "REQUEST_KEY_MISMATCH"; // mungkin sudah tersimpan
        if (!unknownOutcome) clearPending(storageKey);
        if (e.code === "DUPLICATE_SUSPECTED") { setDup(e.details.similar as SimilarRefundDto); setConfirmDup(false); setDupReason(""); return; }
        if (e.status === 0 || e.status >= 500) setNetErr(true);
        setFe({ ...e.fieldErrors, ...(e.fieldErrors["cancelInvoice.reason"] ? { cancelReason: e.fieldErrors["cancelInvoice.reason"]! } : {}) });
        setError(Object.keys(e.fieldErrors).length ? null : errorMessage(e));
      } else setError(errorMessage(e));
    } finally { setBusy(false); }
  }

  const saved = recovery?.state === "saved" ? recovery.refund! : null;
  const primary = saved
    ? <Button variant="primary" onClick={() => { clearPending(storageKey); onClose(); router.refresh(); }}>Selesai</Button>
    : confirmDup
      ? <Button variant="primary" loading={busy} disabled={dupReason.trim().length < 5} onClick={() => void submit(true)}>Simpan sebagai refund terpisah</Button>
      : <Button variant="primary" loading={busy} disabled={!!dup || (!whOnly && accountBlocked(accounts, f.cashAccountId, f.date, f.confirmOpening))} onClick={() => void submit(false)}>{showCancel && f.cancel ? "Simpan refund & batalkan invoice" : whOnly ? "Simpan pembatalan PPh" : "Simpan refund"}</Button>;

  return (
    <Dialog open onClose={() => !busy && onClose()} title={`Refund pembayaran${payment.invoiceNumber ? ` — ${payment.invoiceNumber}` : ""}`} size="md"
      description={`Pembayaran ${formatRupiah(payment.amount, "PLAIN")} tanggal ${formatDateLong(payment.paymentDate)} (${payment.method}${payment.cashAccountName ? ` → ${payment.cashAccountName}` : ""}). Dapat di-refund ${formatRupiah(remCash, "PLAIN")}${remWh ? ` + PPh ${formatRupiah(remWh, "PLAIN")}` : ""}.`}
      footer={<><Button onClick={onClose} disabled={busy}>Batal</Button>{primary}</>}>
      <PendingRequestNotices noun="refund" recovery={recovery} networkError={netErr} onCheck={() => void checkStatus()} onFresh={startFresh}
        restoredSummary={restored ? <>Pengiriman refund {restored.form.mode === "WITHHOLDING_ONLY" ? `pembatalan PPh ${formatRupiah(restored.form.withholding ?? 0, "PLAIN")}` : formatRupiah(restored.form.amount ?? 0, "PLAIN")} tanggal {formatDateLong(restored.form.date)}</> : null}
        savedDetail={saved ? <>Refund {saved.amount === 0 ? `(pembatalan PPh ${formatRupiah(-saved.withholdingAmount, "PLAIN")})` : formatRupiah(-saved.amount, "PLAIN")} tanggal {formatDateLong(saved.paymentDate)}, dicatat oleh {saved.recordedByName}.</> : null} />
      <Notice tone="info">
        {whOnly
          ? <p data-testid="refund-pph-only-note"><strong>Pembatalan PPh dipotong (bukti potong dibatalkan) — tanpa uang keluar.</strong> Tidak ada pergerakan kas/bank dan tidak muncul di rekonsiliasi. PPh yang dibatalkan kembali menjadi tagihan (sisa tagihan bertambah) dan kredit pajaknya berkurang. Pembayaran asal tetap menjadi riwayat.</p>
          : <p>Refund dicatat <strong>sekali</strong> di ledger pembayaran, terhubung ke pembayaran asal. Jangan mencatatnya lagi sebagai pengeluaran biasa. Pembayaran asal dan pencocokannya dengan mutasi masuk tetap menjadi riwayat; refund ini yang dicocokkan ke mutasi pengembalian di rekonsiliasi.</p>}
      </Notice>
      <div className={saved ? "pointer-events-none mt-4 grid gap-4 opacity-50 sm:grid-cols-2" : "mt-4 grid gap-4 sm:grid-cols-2"} aria-disabled={!!saved}>
        {error && !dup && !netErr && <div className="sm:col-span-2"><Notice tone="danger">{error}</Notice></div>}
        <SelectField label="Jenis refund" className="sm:col-span-2" value={f.mode} onChange={(e) => setMode(e.target.value as RefundMode)}>
          {remCash > 0 && <option value="FULL">Refund penuh (seluruh sisa pembayaran ini)</option>}
          {remCash > 0 && <option value="PARTIAL">Refund sebagian</option>}
          {remWh > 0 && <option value="WITHHOLDING_ONLY">Batalkan PPh dipotong saja (tanpa uang keluar)</option>}
        </SelectField>
        <TextField label="Tanggal refund" type="date" required value={f.date} min={payment.paymentDate} max={today()} onChange={(e) => setF({ ...f, date: e.target.value })} error={fe.refundDate} />
        {!whOnly && <MoneyInput label="Uang dikembalikan" required value={f.amount} disabled={f.mode === "FULL"} onChange={(v) => setF({ ...f, amount: v })} error={fe.amount} hint={`Maksimal ${formatRupiah(remCash, "PLAIN")}`} />}
        {(remWh > 0 || (f.withholding ?? 0) > 0) && (
          <MoneyInput label={whOnly ? "PPh dipotong yang dibatalkan" : "PPh dipotong yang ikut dibatalkan"} required={whOnly} value={f.withholding} disabled={f.mode === "FULL"} onChange={(v) => setF({ ...f, withholding: v })} error={fe.withholdingAmount ?? (whOnly ? fe.amount : undefined)}
            hint={`Bukan uang keluar. Maksimal ${formatRupiah(remWh, "PLAIN")}. ${whOnly ? "Isi sesuai bukti potong yang dibatalkan pelanggan" : "Isi bila program batal dan bukti potong ikut batal"}`} />
        )}
        {!whOnly && <SelectField label="Metode" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} error={fe.method}>{METHODS.map((m) => <option key={m}>{m}</option>)}</SelectField>}
        {!whOnly && (
          <MoneyAccountField className="sm:col-span-2" label="Dibayar dari" accounts={accounts} value={f.cashAccountId} onChange={(v) => setFRaw((p) => ({ ...p, cashAccountId: v }))} date={f.date}
            suggestion={accounts.find((a) => a.id === payment.cashAccountId)} suggestionNote="akun yang menerima pembayaran asal" confirmOpening={f.confirmOpening} onConfirmOpening={(v) => setFRaw((p) => ({ ...p, confirmOpening: v }))}
            error={fe.cashAccountId ?? fe.refundDate} hint="Pilih rekening yang BENAR-BENAR mengeluarkan uang; tidak harus sama dengan rekening yang menerima pembayaran." />
        )}
        <TextField label={whOnly ? "Referensi pembatalan bukti potong" : "Referensi transfer refund"} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} error={fe.reference} placeholder={whOnly ? "No. bukti potong / surat pembatalan" : "No. referensi / berita transfer"} />
        <TextAreaField className="sm:col-span-2" label="Alasan refund" required rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} error={fe.reason} placeholder="mis. Program dibatalkan oleh pelanggan" />
        <TextAreaField className="sm:col-span-2" label="Catatan" rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} error={fe.note} />
        {!whOnly && <div className="sm:col-span-2">
          <label className="mb-1.5 block text-sm font-medium text-ink-soft" htmlFor="refund-proof">Bukti transfer refund (opsional)</label>
          <input id="refund-proof" type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => { setProof(e.target.files?.[0] ?? null); setDup(null); setConfirmDup(false); if (e.target.files?.[0]) { setProofId(null); setProofName(null); } }} className={FILE_INPUT} />
          {!proof && proofId && <p className="mt-1 text-xs text-emerald-700">Bukti terlampir{proofName ? `: ${proofName}` : ""} (sudah terunggah).</p>}
        </div>}
        {showCancel ? (
          <div className="space-y-3 rounded-md border border-line p-3 sm:col-span-2">
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.cancel} onChange={(e) => setF({ ...f, cancel: e.target.checked })} />Program dibatalkan — batalkan invoice ini sekaligus (setelah refund, tidak ada pembayaran tersisa)</label>
            {f.cancel && (
              <>
                <TextAreaField label="Alasan pembatalan invoice" required rows={2} value={f.cancelReason} onChange={(e) => setF({ ...f, cancelReason: e.target.value })} error={fe.cancelReason} placeholder="mis. Program dibatalkan; dana dikembalikan penuh" />
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.replacement} onChange={(e) => setF({ ...f, replacement: e.target.checked })} />Buat draft pengganti (salinan) untuk diterbitkan ulang</label>
              </>
            )}
            {!f.cancel && <p className="text-xs text-muted">Tanpa dibatalkan, invoice tetap terbit dan sisa tagihan muncul kembali sebesar yang di-refund (kewajiban pelanggan tetap ada).</p>}
          </div>
        ) : (
          <p className="text-xs text-muted sm:col-span-2">Sisa tagihan akan bertambah kembali sebesar nilai yang di-refund (kewajiban pelanggan tetap ada). Untuk membatalkan invoice sekaligus, refund seluruh pembayaran (termasuk PPh dipotong) lebih dulu{canCancelInvoice ? "" : " — pembatalan invoice memerlukan izin Finance Manager"}.</p>
        )}
      </div>
      {dup && (
        <div className="mt-4 space-y-3">
          <Notice tone="warn">
            <p className="font-semibold">Refund serupa sudah tercatat</p>
            <p className="mt-1">{dup.amount > 0 ? formatRupiah(dup.amount, "PLAIN") : `Pembatalan PPh ${formatRupiah(dup.withholdingAmount, "PLAIN")}`} melalui {dup.method.toLowerCase()} pada {formatDateLong(dup.refundDate)}, dicatat oleh {dup.recordedByName} pukul {jam(dup.createdAt)} WIB{dup.reference ? ` (referensi ${dup.reference})` : ""}.</p>
            <p className="mt-1">Periksa apakah ini pengembalian yang sama sebelum melanjutkan.</p>
            {!confirmDup && <div className="mt-2"><Button size="sm" onClick={() => setConfirmDup(true)}>Tetap catat sebagai refund terpisah</Button></div>}
          </Notice>
          {confirmDup && <TextAreaField label="Alasan pencatatan terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={fe.duplicateReason} hint="Mis. refund tahap kedua dengan nominal yang sama. Alasan tercatat di audit log." />}
        </div>
      )}
      {error && !dup && netErr && <div className="mt-4"><Notice tone="danger">{error}</Notice></div>}
    </Dialog>
  );
}
