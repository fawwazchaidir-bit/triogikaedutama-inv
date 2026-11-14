"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SelectField, TextAreaField } from "@/components/ui/field";
import { Notice } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, errorMessage } from "@/lib/api-client";
import { newRequestId } from "@/lib/request-id";
import { formatRupiah } from "@/lib/finance/money";
import { TEST_DATA_CONFIRMATION, TEST_DATA_SCOPE_STATEMENT } from "@/lib/accounting/test-data-review";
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

const INVOICE_STATUS_ID: Record<string, string> = { DRAFT: "Draft", SUBMITTED: "Diajukan", ISSUED: "Diterbitkan", CANCELLED: "Dibatalkan" };
const ACCOUNT_STATE = (has: boolean) => (has ? "sudah berakun kas/bank" : "belum berakun kas/bank");
const when = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;

/**
 * Tandai SATU pembayaran lama sebagai DATA UJI yang sudah diperiksa (mis. invoice 00434). Hanya menutup pemeriksaan: tidak ada angka pembukuan yang berubah.
 * Dialog membaca ulang syarat dari server SAAT DIBUKA dan menampilkan fakta pembayaran, pembalik, dan status akunnya; server memeriksa ULANG semua syarat saat menyimpan.
 */
export function TestDataButton({ item }: { item: PaymentCheckItemDto }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [live, setLive] = useState<PaymentCheckItemDto>(item);
  const [loading, setLoading] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [key, setKey] = useState(() => newRequestId());

  async function openDialog() {
    setOpen(true); setError(null); setFe({}); setReason(""); setConfirmed(false); setKey(newRequestId()); setLoading(true);
    try { setLive(await api<PaymentCheckItemDto>(`/api/finance/payment-checks/${item.paymentId}/test-data`)); } catch (e) { setError(errorMessage(e)); } finally { setLoading(false); }
  }
  const td = live.testData;
  const failures = td.eligibility.checks.filter((c) => !c.ok);
  const ready = td.eligibility.eligible && reason.trim().length >= 10 && confirmed && !busy && !loading;

  async function submit() {
    setBusy(true); setError(null); setFe({});
    try {
      await api(`/api/finance/payment-checks/${item.paymentId}/test-data`, { body: { reason, confirmed, requestKey: key } });
      toast.success("Ditandai sebagai data uji yang sudah diperiksa. Pembukuan tidak berubah; tercatat di jejak audit.");
      setOpen(false); router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) setFe(e.fieldErrors);
    } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant="primary" onClick={() => void openDialog()} data-testid="test-data-open">Tandai sebagai data uji — selesai diperiksa</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="lg" title="Tandai sebagai data uji — selesai diperiksa"
        description={`Invoice ${item.invoiceNumber ?? "—"} — ${item.customerName}`}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="primary" onClick={() => void submit()} loading={busy} disabled={!ready} data-testid="test-data-submit">Tandai selesai diperiksa</Button></>}>
        <div className="space-y-3 text-sm" data-testid="test-data-dialog">
          <dl className="grid gap-x-6 gap-y-1 rounded-md border border-line p-3 sm:grid-cols-2" data-testid="test-data-facts">
            <div><dt className="text-xs text-muted">Invoice</dt><dd className="font-medium">{live.invoiceNumber ?? "—"} · status {INVOICE_STATUS_ID[live.invoiceStatus] ?? live.invoiceStatus}</dd></div>
            <div><dt className="text-xs text-muted">Pembayaran asli</dt><dd className="font-medium">{live.date} · {R(live.amount)}</dd></div>
            <div><dt className="text-xs text-muted">Akun pembayaran asli</dt><dd className="font-medium">{ACCOUNT_STATE(live.accountId !== null)}</dd></div>
            <div><dt className="text-xs text-muted">Pembalik</dt><dd className="font-medium">{td.reversal ? `${td.reversal.date} · ${R(td.reversal.amount)}` : "Belum ada pembalik"}</dd></div>
            <div><dt className="text-xs text-muted">Akun pembalik</dt><dd className="font-medium">{td.reversal ? ACCOUNT_STATE(td.reversal.hasAccount) : "—"}</dd></div>
          </dl>

          <div data-testid="test-data-checks">
            <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Syarat yang diperiksa server (dibaca langsung dari data)</p>
            <ul className="space-y-1">
              {td.eligibility.checks.map((c) => (
                <li key={c.code} className="flex gap-2" data-testid={`check-${c.code}`}>
                  <span aria-hidden className={c.ok ? "text-emerald-600" : "text-brand-700"}>{c.ok ? "✓" : "✗"}</span>
                  <span><span className="sr-only">{c.ok ? "Terpenuhi: " : "Tidak terpenuhi: "}</span>{c.label} — <span className="text-muted">{c.detail}</span></span>
                </li>
              ))}
            </ul>
          </div>

          {!loading && failures.length > 0 && (
            <Notice tone="danger"><span data-testid="test-data-blocked"><strong>Belum dapat ditandai sebagai data uji:</strong> {failures.map((c) => c.detail).join("; ")}. Kondisi yang netral saja tidak otomatis membuktikan data uji; semua syarat di atas harus terpenuhi.</span></Notice>
          )}
          <Notice tone="info"><span data-testid="test-data-scope">{TEST_DATA_SCOPE_STATEMENT}</span></Notice>

          <TextAreaField label="Alasan" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason}
            placeholder="mis. Transaksi uji coba awal. Tidak ada uang yang benar-benar diterima atau dikeluarkan. Pembayaran telah dibalik dan invoice dibatalkan dengan alasan contoh." hint="Minimal 10 karakter. Tercatat di jejak audit bersama nama Anda dan waktunya." />
          <label className="flex items-start gap-2" data-testid="test-data-confirm">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>{TEST_DATA_CONFIRMATION}{fe.confirmed && <span role="alert" className="block text-xs font-medium text-brand-700">{fe.confirmed}</span>}</span>
          </label>
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      </Dialog>
    </>
  );
}

/** Buka kembali penandaan data uji (alasan wajib). Keputusan lama TIDAK dihapus; tetap sebagai riwayat. */
export function ReopenTestDataButton({ item }: { item: PaymentCheckItemDto }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [key, setKey] = useState(() => newRequestId());
  const cur = item.testData.current;
  async function submit() {
    setBusy(true); setError(null); setFe({});
    try {
      await api(`/api/finance/payment-checks/${item.paymentId}/test-data/reopen`, { body: { reason, requestKey: key } });
      toast.success("Penandaan data uji dibuka kembali. Pemeriksaan terbuka lagi; keputusan lama tersimpan sebagai riwayat.");
      setOpen(false); setReason(""); setKey(newRequestId()); router.refresh();
    } catch (e) { setError(errorMessage(e)); if (e instanceof ApiClientError) setFe(e.fieldErrors); } finally { setBusy(false); }
  }
  return (
    <>
      <Button size="sm" onClick={() => { setOpen(true); setError(null); }} data-testid="test-data-reopen">Buka kembali pemeriksaan</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="md" title="Buka kembali pemeriksaan"
        description={`Invoice ${item.invoiceNumber ?? "—"} — ${item.customerName} · ${item.date} · ${R(item.amount)}`}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="primary" onClick={() => void submit()} loading={busy} disabled={reason.trim().length < 10} data-testid="test-data-reopen-submit">Buka kembali</Button></>}>
        <div className="space-y-3 text-sm" data-testid="test-data-reopen-dialog">
          {cur && <Notice tone="info">Ditandai sebagai data uji oleh <strong>{cur.byName}</strong> pada {when(cur.at)} — “{cur.reason}”. Membuka kembali tidak menghapus keputusan itu (tetap tersimpan sebagai riwayat) dan tidak mengubah angka pembukuan; pemeriksaan hanya terbuka lagi.</Notice>}
          <TextAreaField label="Alasan membuka kembali" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} hint="Minimal 10 karakter." />
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      </Dialog>
    </>
  );
}
