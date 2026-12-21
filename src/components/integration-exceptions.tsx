"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextAreaField } from "@/components/ui/field";
import { Notice } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, errorMessage } from "@/lib/api-client";
import { newRequestId } from "@/lib/request-id";
import { formatRupiah } from "@/lib/finance/money";
import type { IntegrationExceptionDto, IntegrationReprocessResultDto } from "@/lib/finance-types";

const R = (n: number) => formatRupiah(n, "PLAIN");
const KIND_LABEL: Record<string, string> = { dp: "DP", penuh: "Pembayaran penuh", pelunasan: "Pelunasan" };

/** Ringkasan butir untuk judul/deskripsi dialog (hanya data yang memang tampil di daftar). */
function describe(item: IntegrationExceptionDto): string {
  const who = item.participantName ?? "Peserta tanpa nama";
  const what = item.amount !== null ? ` · ${KIND_LABEL[item.kind ?? ""] ?? item.kind ?? "Pembayaran"} ${R(item.amount)}` : "";
  return `${who}${what} · pesanan ${item.orderId.slice(0, 8)}`;
}

/**
 * PROSES ULANG: menjalankan kembali pemrosesan pembayaran ini di FMS memakai data tersimpan, atas nama kredensial pengirimnya.
 * Gagal → alasan baru ditampilkan di dialog (dan daftar disegarkan: percobaan + 1); sukses → pengecualian selesai.
 * `requestId` dibuat per percobaan (jejak penelusuran di audit); tombol dikunci selama permintaan berjalan sehingga klik ganda tidak mengirim dua kali.
 */
export function ReprocessExceptionButton({ item }: { item: IntegrationExceptionDto }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; reason: string | null } | null>(null);
  const [requestId, setRequestId] = useState(() => newRequestId());
  const inflight = useRef(false);
  const blocked = !item.canReprocess;

  async function submit() {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true); setError(null);
    try {
      const res = await api<IntegrationReprocessResultDto>(`/api/integration/exceptions/${item.id}/reprocess`, { body: { requestId } });
      toast.success(res.alreadyRecorded
        ? `Pembayaran ini ternyata sudah tercatat sebelumnya${res.invoiceNumber ? ` (invoice ${res.invoiceNumber})` : ""}; pengecualian ditutup.`
        : `Pembayaran dicatat${res.invoiceNumber ? ` pada invoice ${res.invoiceNumber}` : ""}; pengecualian selesai.`);
      setOpen(false); router.refresh();
    } catch (e) {
      setError({ message: errorMessage(e), reason: e instanceof ApiClientError && typeof e.details.reason === "string" ? e.details.reason : null });
      setRequestId(newRequestId()); // percobaan berikutnya = permintaan baru
      router.refresh(); // percobaan + 1 dan pesan terbaru muncul di daftar
    } finally { inflight.current = false; setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant="primary" disabled={blocked} title={blocked ? (item.clientScopeMissing && !item.clientRevoked ? "Kredensial tidak lagi berizin mengirim pembayaran (scope participant-payments:write) — kembalikan izinnya atau gunakan Tandai selesai" : "Kredensial sudah dicabut — gunakan Tandai selesai") : undefined}
        onClick={() => { setError(null); setOpen(true); }} data-testid="reprocess-open">Proses ulang</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="md" title="Proses ulang pembayaran" description={describe(item)}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Tutup</Button><Button variant="primary" onClick={() => void submit()} loading={busy} data-testid="reprocess-submit">Proses ulang sekarang</Button></>}>
        <div className="space-y-3 text-sm" data-testid="reprocess-dialog">
          <Notice tone="info">FMS akan menjalankan kembali pemrosesan pembayaran ini (pelanggan, invoice, dan pencatatan ke akun penerima) memakai data yang tersimpan, atas nama kredensial <strong>{item.clientName}</strong>. Bila berhasil, pengecualian ini selesai; bila gagal, tetap terbuka dan alasan terbarunya ditampilkan.</Notice>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Alasan penolakan terakhir</p>
            <p className="mt-0.5"><strong>{item.reasonLabel}</strong> — {item.message}</p>
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Cara memperbaiki</p>
            <p className="mt-0.5">{item.fix}</p>
          </div>
          {!item.fixableInFms && <Notice tone="warn">Memproses ulang isi yang sama akan ditolak lagi kecuali keadaan di FMS ikut berubah. Perbaikan biasanya dilakukan di web utama (kirim ulang) atau ditangani manual, lalu pengecualian ditandai selesai.</Notice>}
          {error && <Notice tone="danger"><span data-testid="reprocess-error"><strong>Belum berhasil{error.reason ? ` (${error.reason})` : ""}:</strong> {error.message}</span></Notice>}
        </div>
      </Dialog>
    </>
  );
}

/** TANDAI SELESAI: pengecualian ditangani di luar jalur otomatis; alasan wajib (≥ 5 karakter) dan tercatat di audit log. */
export function ResolveExceptionButton({ item }: { item: IntegrationExceptionDto }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const [requestId, setRequestId] = useState(() => newRequestId());
  const inflight = useRef(false);

  async function submit() {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true); setError(null); setFe({});
    try {
      await api(`/api/integration/exceptions/${item.id}/resolve`, { body: { reason, requestId } });
      toast.success("Pengecualian ditandai selesai. Tercatat di audit log.");
      setOpen(false); setReason(""); setRequestId(newRequestId()); router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) {
        setFe(e.fieldErrors);
        if (e.details.reason === "EXCEPTION_NOT_OPEN") router.refresh(); // sudah ditangani pihak lain: daftar disegarkan
      }
    } finally { inflight.current = false; setBusy(false); }
  }
  return (
    <>
      <Button size="sm" onClick={() => { setError(null); setFe({}); setOpen(true); }} data-testid="resolve-open">Tandai selesai</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="md" title="Tandai selesai" description={describe(item)}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button><Button variant="primary" onClick={() => void submit()} loading={busy} disabled={reason.trim().length < 5} data-testid="resolve-submit">Tandai selesai</Button></>}>
        <div className="space-y-3 text-sm" data-testid="resolve-dialog">
          <Notice tone="warn">Gunakan ini bila pembayaran sudah ditangani <strong>di luar</strong> jalur otomatis (mis. dicatat manual di FMS) atau memang tidak perlu dibukukan. FMS <strong>tidak</strong> mencatat apa pun saat Anda menandai selesai; keputusan dan alasan Anda tercatat di audit log.</Notice>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Alasan penolakan terakhir</p>
            <p className="mt-0.5"><strong>{item.reasonLabel}</strong> — {item.message}</p>
          </div>
          <TextAreaField label="Alasan" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason}
            hint="Minimal 5 karakter." placeholder="mis. Sudah dicatat manual pada invoice 00450 tanggal 12 Jan; bukti mutasi bank cocok" />
          {error && <Notice tone="danger"><span data-testid="resolve-error">{error}</span></Notice>}
        </div>
      </Dialog>
    </>
  );
}
