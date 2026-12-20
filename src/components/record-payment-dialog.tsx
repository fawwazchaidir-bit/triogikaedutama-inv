"use client";
import { useEffect, useState } from "react";
import { FILE_INPUT } from "@/components/ui/styles";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field";
import { MoneyInput } from "@/components/ui/money-input";
import { Notice } from "@/components/ui/card";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateLong } from "@/lib/format";
import { newRequestId } from "@/lib/request-id";
import type { SimilarReceiptDto } from "@/server/services/receipt-dup";
import type { PaymentDto } from "@/lib/types";
import type { SimilarPaymentDto } from "@/server/services/payments";
import type { CashAccountOptionDto } from "@/lib/finance-types";
import { MoneyAccountField, accountBlocked, suggestAccount } from "@/components/money-account-field";

const METHODS = ["Transfer", "Tunai", "QRIS", "Virtual Account", "Cek/Giro", "Lainnya"];
// Tanggal awal tampilan (WIB). Server tetap memvalidasi tanggal pembayaran.
const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);

/** balanceAmount = yang masih dapat dibayar (sisa tagihan, atau sisa setelah nota kredit bila creditNoted). */
export interface PayableInvoice { id: string; number: string | null; customerName: string; balanceAmount: number; creditNoted?: boolean }

/**
 * Dialog pencatatan pembayaran (dipakai di daftar/detail invoice dan halaman Pembayaran).
 * Isi dialog dipasang HANYA saat terbuka, sehingga setiap pembukaan mulai dari state bersih
 * (tanpa efek yang me-reset state).
 */
export function RecordPaymentDialog(props: { open: boolean; onClose: () => void; invoice: PayableInvoice | null; onDone: () => void }) {
  return props.open && props.invoice ? <PaymentDialogBody {...props} invoice={props.invoice} /> : null;
}

/** Bentuk isian dialog yang disimpan untuk pemulihan setelah koneksi terputus / halaman dimuat ulang. */
interface PayForm { date: string; amount: number | null; withholding: number | null; withholdingRef: string; method: string; reference: string; note: string; cashAccountId: string; confirmOpening: boolean }
interface Pending { key: string; savedAt: number; form: PayForm; proofId: string | null; proofName: string | null }
const PENDING_TTL_MS = 24 * 3_600_000;
const pendingKey = (invoiceId: string) => `fms:pending-payment:${invoiceId}`;
function loadPending(invoiceId: string): Pending | null {
  try {
    const raw = localStorage.getItem(pendingKey(invoiceId));
    if (!raw) return null;
    const p = JSON.parse(raw) as Pending;
    if (!p?.key || Date.now() - p.savedAt > PENDING_TTL_MS) { localStorage.removeItem(pendingKey(invoiceId)); return null; }
    return p;
  } catch { return null; }
}
function savePending(invoiceId: string, p: Pending) { try { localStorage.setItem(pendingKey(invoiceId), JSON.stringify(p)); } catch { /* penyimpanan tidak tersedia: pemulihan dinonaktifkan */ } }
function clearPending(invoiceId: string) { try { localStorage.removeItem(pendingKey(invoiceId)); } catch { /* abaikan */ } }
const jam = (iso: string) => new Date(iso).toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hour12: false });

function PaymentDialogBody({ onClose, invoice, onDone }: { open: boolean; onClose: () => void; invoice: PayableInvoice; onDone: () => void }) {
  const blank = (): PayForm => ({ date: today(), amount: invoice.balanceAmount, withholding: null, withholdingRef: "", method: "Transfer", reference: "", note: "", cashAccountId: "", confirmOpening: false });
  // Pengiriman sebelumnya yang belum terkonfirmasi (koneksi putus / halaman dimuat ulang) → ID permintaan & isian dipulihkan.
  const [restored, setRestored] = useState<Pending | null>(() => loadPending(invoice.id));
  const [key, setKey] = useState<string>(() => restored?.key ?? newRequestId());
  const [pay, setPayRaw] = useState<PayForm>(() => restored?.form ?? blank());
  const [accounts, setAccounts] = useState<CashAccountOptionDto[]>([]);
  useEffect(() => {
    let live = true;
    api<CashAccountOptionDto[]>("/api/finance/cash-accounts/options").then((a) => { if (live) setAccounts(a); }, () => undefined);
    return () => { live = false; };
  }, []);
  const suggested = suggestAccount(accounts, pay.method); // hanya SARAN; akun harus dipilih/dikonfirmasi pengguna
  const [recorded, setRecorded] = useState<PaymentDto[]>([]);
  useEffect(() => {
    let live = true;
    api<{ items: PaymentDto[] }>(`/api/payments?invoiceId=${invoice.id}&pageSize=50`).then((r) => { if (live) setRecorded(r.items.filter((p) => p.entryType === "PAYMENT" && !p.reversedByPaymentId)); }, () => undefined);
    return () => { live = false; };
  }, [invoice.id]);
  const [proof, setProof] = useState<File | null>(null);
  const [proofId, setProofId] = useState<string | null>(restored?.proofId ?? null); // berkas bukti yang sudah terunggah (dipakai ulang saat kirim ulang)
  const [proofName, setProofName] = useState<string | null>(restored?.proofName ?? null);
  const [uploadedSig, setUploadedSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [netErr, setNetErr] = useState(false);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [dup, setDup] = useState<SimilarPaymentDto | null>(null);
  const [dupOther, setDupOther] = useState<SimilarReceiptDto | null>(null); // penerimaan lain (entri kas masuk) bernominal sama pada akun yang sama
  const [confirmDup, setConfirmDup] = useState(false);
  const [dupReason, setDupReason] = useState("");
  const [recovery, setRecovery] = useState<{ state: "checking" | "notsaved" | "saved"; payment?: PaymentDto } | null>(null);

  // Mengubah isian membatalkan peringatan "serupa" (isi permintaan sudah berbeda).
  const setPay = (f: PayForm | ((p: PayForm) => PayForm)) => { setPayRaw(f); setDup(null); setDupOther(null); setConfirmDup(false); };

  async function checkStatus() {
    setRecovery({ state: "checking" });
    try {
      const p = await api<PaymentDto | null>(`/api/payments/request/${key}`);
      setRecovery(p ? { state: "saved", payment: p } : { state: "notsaved" });
    } catch (e) { setRecovery(null); setError(errorMessage(e)); }
  }
  function startFresh() {
    clearPending(invoice.id);
    setRestored(null); setKey(newRequestId()); setPayRaw(blank()); setProof(null); setProofId(null); setProofName(null); setUploadedSig(null);
    setRecovery(null); setError(null); setNetErr(false); setDup(null); setDupOther(null); setConfirmDup(false); setDupReason("");
  }

  async function submit(confirm = false) {
    setBusy(true); setError(null); setFe({}); setNetErr(false);
    try {
      let proofFileId = proofId;
      if (proof) {
        const sig = `${proof.name}:${proof.size}:${proof.lastModified}`;
        if (uploadedSig !== sig || !proofFileId) { // berkas yang sama tidak diunggah ulang saat kirim ulang
          const fd = new FormData(); fd.append("file", proof);
          let res: Response;
          try { res = await fetch("/api/payments/proof", { method: "POST", body: fd }); } catch { throw new ApiClientError("Tidak dapat terhubung ke server. Periksa koneksi Anda.", 0, "NETWORK"); }
          const j = await res.json();
          if (!res.ok) throw new ApiClientError(j.error?.message ?? "Gagal mengunggah bukti.", res.status, j.error?.code ?? "UNKNOWN", j.error?.fieldErrors);
          proofFileId = j.data.id as string;
          setProofId(proofFileId); setProofName(proof.name); setUploadedSig(sig);
        }
      }
      // Simpan dulu: bila respons hilang di jalan, pengiriman ini dapat diperiksa/dikirim ulang dengan ID yang sama.
      savePending(invoice.id, { key, savedAt: Date.now(), form: pay, proofId: proofFileId, proofName: proof?.name ?? proofName });
      await api("/api/payments", { body: {
        invoiceId: invoice.id, paymentDate: pay.date, amount: pay.amount ?? 0, withholdingAmount: pay.withholding ?? 0, withholdingRef: pay.withholding ? pay.withholdingRef : "",
        method: pay.method, reference: pay.reference, note: pay.note, proofFileId, cashAccountId: pay.cashAccountId || null, confirmOpeningDate: pay.confirmOpening,
        requestKey: key, confirmDuplicate: confirm, duplicateReason: confirm ? dupReason : undefined,
      } });
      clearPending(invoice.id);
      setBusy(false);
      onDone();
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiClientError) {
        const unknownOutcome = e.status === 0 || e.status >= 500 || e.details.reason === "REQUEST_KEY_MISMATCH"; // mungkin sudah tersimpan
        if (!unknownOutcome) clearPending(invoice.id);
        if (e.code === "DUPLICATE_SUSPECTED") {
          if (e.details.reason === "SIMILAR_CASH_ENTRY") { setDup(null); setDupOther(e.details.similarReceipt as SimilarReceiptDto); } else { setDupOther(null); setDup(e.details.similar as SimilarPaymentDto); }
          setConfirmDup(false); setDupReason(""); return;
        }
        if (e.status === 0 || e.status >= 500) setNetErr(true);
        setFe(e.fieldErrors);
      }
      setError(errorMessage(e));
    }
  }

  const saved = recovery?.state === "saved" ? recovery.payment! : null;
  const dupBlocking = (!!dup || !!dupOther) && !confirmDup;
  const primary = saved
    ? <Button variant="primary" onClick={() => { clearPending(invoice.id); onDone(); }}>Selesai</Button>
    : confirmDup
      ? <Button variant="primary" loading={busy} disabled={dupReason.trim().length < 5} onClick={() => void submit(true)}>Simpan sebagai pembayaran terpisah</Button>
      : <Button variant="primary" loading={busy} disabled={dupBlocking || accountBlocked(accounts, pay.cashAccountId, pay.date, pay.confirmOpening)} onClick={() => void submit(false)}>Simpan pembayaran</Button>;

  return (
    <Dialog open onClose={() => !busy && onClose()} title={`Catat pembayaran${invoice.number ? ` — ${invoice.number}` : ""}`}
      description={`${invoice.customerName} · Sisa tagihan${invoice.creditNoted ? " setelah nota kredit" : ""} ${formatRupiah(invoice.balanceAmount, "PLAIN")}`}
      footer={<><Button onClick={onClose} disabled={busy}>Batal</Button>{primary}</>}>
      {restored && !saved && (
        <div className="mb-4">
          <Notice tone="warn">
            <p className="font-semibold">Ada pengiriman pembayaran yang belum terkonfirmasi</p>
            <p className="mt-1">Pengiriman {formatRupiah(restored.form.amount ?? 0, "PLAIN")} tanggal {formatDateLong(restored.form.date)} terputus sebelum ada jawaban dari server, sehingga mungkin <strong>sudah tersimpan</strong>. Periksa dulu agar tidak tercatat dua kali. Isian dipulihkan; mengirim ulang aman karena memakai ID yang sama.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" loading={recovery?.state === "checking"} onClick={() => void checkStatus()}>Periksa status</Button>
              <Button size="sm" onClick={startFresh}>Mulai pembayaran baru</Button>
            </div>
          </Notice>
        </div>
      )}
      {recovery?.state === "notsaved" && <div className="mb-4"><Notice tone="info">Pengiriman sebelumnya <strong>belum tersimpan</strong>. Silakan klik Simpan pembayaran; ID permintaan yang sama dipakai sehingga tidak akan tercatat dua kali.</Notice></div>}
      {saved && (
        <div className="mb-4">
          <Notice tone="success">
            <p className="font-semibold">Pembayaran ini sudah tersimpan</p>
            <p className="mt-1">{formatRupiah(saved.amount, "PLAIN")} via {saved.method} tanggal {formatDateLong(saved.paymentDate)}, dicatat oleh {saved.recordedByName}{saved.reversedByPaymentId ? " — sudah DIBALIK oleh Finance Manager" : ""}. Tidak perlu dikirim ulang.</p>
          </Notice>
        </div>
      )}
      {recorded.length > 0 && !saved && (
        <div className="mb-4" data-testid="recorded-payments">
          <Notice tone="info">
            <p className="font-semibold">Pembayaran yang sudah tercatat pada invoice ini</p>
            <ul className="mt-1 space-y-0.5 text-sm">
              {recorded.map((p) => <li key={p.id}>{formatDateLong(p.paymentDate)} · {formatRupiah(p.amount, "PLAIN")}{p.withholdingAmount ? ` + PPh ${formatRupiah(p.withholdingAmount, "PLAIN")}` : ""} · {p.method}{p.cashAccountName ? ` → ${p.cashAccountName}` : ""}{p.isDownPayment ? " · Down Payment" : ""}{p.reference ? ` · ${p.reference}` : ""}</li>)}
            </ul>
            <p className="mt-1 text-xs">Periksa agar uang yang sama (mis. DP yang sudah dibukukan saat invoice terbit) tidak dicatat dua kali.</p>
          </Notice>
        </div>
      )}
      <div className={saved ? "pointer-events-none grid gap-4 opacity-50 sm:grid-cols-2" : "grid gap-4 sm:grid-cols-2"} aria-disabled={!!saved}>
        <TextField label="Tanggal pembayaran" type="date" required value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} error={fe.paymentDate} />
        <MoneyInput label="Nominal" required value={pay.amount} onChange={(v) => setPay({ ...pay, amount: v })} error={fe.amount} hint="Uang yang benar-benar diterima. Uang + PPh dipotong tidak boleh melebihi sisa tagihan" />
        <SelectField label="Metode" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })} error={fe.method}>{METHODS.map((m) => <option key={m}>{m}</option>)}</SelectField>
        <MoneyAccountField className="sm:col-span-2" label="Diterima di" accounts={accounts} value={pay.cashAccountId} onChange={(v) => setPay({ ...pay, cashAccountId: v })} date={pay.date}
          suggestion={suggested} suggestionNote={`default untuk metode ${pay.method}`} confirmOpening={pay.confirmOpening} onConfirmOpening={(v) => setPayRaw((p) => ({ ...p, confirmOpening: v }))} error={fe.cashAccountId ?? fe.paymentDate}
          hint="Pilih rekening yang BENAR-BENAR menerima uang (sesuai bukti pembayaran); rekening di invoice belum tentu yang dipakai pelanggan." />
        <MoneyInput label="PPh dipotong pelanggan (opsional)" value={pay.withholding}
          onChange={(v) => setPay((p) => ({ ...p, withholding: v, amount: p.amount === invoice.balanceAmount - (p.withholding ?? 0) ? Math.max(invoice.balanceAmount - (v ?? 0), 0) : p.amount }))}
          error={fe.withholdingAmount} hint="Mis. PPh 23 sesuai bukti potong. Ikut melunasi invoice, tetapi bukan uang masuk" />
        {(pay.withholding ?? 0) > 0 && <TextField label="Nomor bukti potong" value={pay.withholdingRef} onChange={(e) => setPay({ ...pay, withholdingRef: e.target.value })} error={fe.withholdingRef} placeholder="Opsional, bisa dilengkapi kemudian lewat catatan" />}
        <TextField label="Referensi transfer" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} error={fe.reference} placeholder="No. referensi / berita transfer" />
        <TextAreaField className="sm:col-span-2" label="Catatan" rows={2} value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} error={fe.note} />
        <div className="sm:col-span-2">
          <label className="mb-1.5 block text-sm font-medium text-ink-soft" htmlFor="proof">Bukti pembayaran (opsional)</label>
          <input id="proof" type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => { setProof(e.target.files?.[0] ?? null); setDup(null); setDupOther(null); setConfirmDup(false); if (e.target.files?.[0]) { setProofId(null); setProofName(null); setUploadedSig(null); } }} className={FILE_INPUT} />
          {!proof && proofId && <p className="mt-1 text-xs text-emerald-700">Bukti terlampir{proofName ? `: ${proofName}` : ""} (sudah terunggah; dipakai kembali saat kirim ulang).</p>}
          <p className="mt-1 text-xs text-muted">PNG, JPEG, atau PDF — maksimal 3 MB.</p>
        </div>
      </div>
      {dupOther && (
        <div className="mt-4 space-y-3" data-testid="payment-similar-entry">
          <Notice tone="warn">
            <p className="font-semibold">Penerimaan lain dengan uang yang sama sudah tercatat</p>
            <p className="mt-1">{dupOther.label}: {formatRupiah(dupOther.amount, "PLAIN")} pada {formatDateLong(dupOther.date)}{dupOther.reference ? ` (no. bukti ${dupOther.reference})` : ""}, dicatat oleh {dupOther.recordedByName} pukul {jam(dupOther.createdAt)} WIB{dupOther.status === "PENDING" ? " — menunggu persetujuan" : ""}.</p>
            <p className="mt-1">Akun dan nominal sama dalam ±7 hari. Bila ini uang yang sama, <strong>jangan dicatat dua kali</strong>: pembayaran ini sudah termasuk di penerimaan lain tersebut.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <a href="/expenses" target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas">Lihat penerimaan lain</a>
              {!confirmDup && <Button size="sm" onClick={() => setConfirmDup(true)}>Tetap catat sebagai pembayaran terpisah</Button>}
            </div>
          </Notice>
          {confirmDup && <TextAreaField label="Alasan pencatatan terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={fe.duplicateReason} hint="Mis. setoran sponsor berbeda dari pembayaran peserta, nominal kebetulan sama. Alasan tercatat di audit log." />}
        </div>
      )}
      {dup && (
        <div className="mt-4 space-y-3">
          <Notice tone="warn">
            <p className="font-semibold">Pembayaran serupa sudah tercatat</p>
            <p className="mt-1">{formatRupiah(dup.amount, "PLAIN")} melalui {dup.method.toLowerCase()} pada {formatDateLong(dup.paymentDate)}, dicatat oleh {dup.recordedByName} pukul {jam(dup.createdAt)} WIB{dup.reference ? ` (referensi ${dup.reference})` : ""}.</p>
            <p className="mt-1">Periksa apakah ini transaksi yang sama sebelum melanjutkan.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <a href={`/invoices/${invoice.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-canvas">Lihat pembayaran sebelumnya</a>
              {!confirmDup && <Button size="sm" onClick={() => setConfirmDup(true)}>Tetap catat sebagai pembayaran terpisah</Button>}
            </div>
          </Notice>
          {confirmDup && <TextAreaField label="Alasan pencatatan terpisah" required rows={2} value={dupReason} onChange={(e) => setDupReason(e.target.value)} error={fe.duplicateReason} hint="Mis. cicilan kedua dengan nominal yang sama. Alasan tercatat di audit log." />}
        </div>
      )}
      {error && !dup && !dupOther && (
        <div className="mt-4">
          <Notice tone="danger">
            {error}
            {netErr && <span className="mt-2 flex flex-wrap items-center gap-2"><span>Pembayaran mungkin sudah tersimpan. Klik Simpan lagi (aman, tidak akan tercatat dua kali) atau</span><Button size="sm" onClick={() => void checkStatus()}>Periksa status</Button></span>}
          </Notice>
        </div>
      )}
    </Dialog>
  );
}
