"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextAreaField } from "@/components/ui/field";
import { Notice } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { FILE_INPUT } from "@/components/ui/styles";
import { useToast } from "@/components/ui/toast";
import { ApiClientError, api, errorMessage } from "@/lib/api-client";
import { REVIEW_REASON_MIN, type SettlementReviewKey } from "@/lib/integration/settlement-review";
import { formatRupiah } from "@/lib/finance/money";
import { formatDateTime } from "@/lib/format";
import { ROLE_LABELS as COLUMN_LABELS, SETTLEMENT_MAX_CHARS, type SettlementColumnRole } from "@/lib/integration/settlement-csv";
import { CHANGE_LABEL, CHANGE_TONE, OUTCOME_HELP, OUTCOME_LABEL, OUTCOME_ORDER, OUTCOME_TONE, isReversal, type SettlementOutcomeKey } from "@/lib/integration/settlement-labels";
import type { SettlementImportResultDto, SettlementPreviewDto, SettlementRowDto } from "@/server/services/integration-settlement";

const R = (n: number) => formatRupiah(n, "PLAIN");
const CHANGES_SHOWN = 200;

/** Baris hasil per baris laporan (dipakai pratinjau, hasil impor, dan halaman rincian impor lewat `SettlementRowsTable`). */
export function SettlementRowsTable({ rows, caption }: { rows: SettlementRowDto[]; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full min-w-max border-collapse text-xs" data-testid="settlement-rows">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="bg-canvas/70 text-left uppercase tracking-wide text-muted">
            <th scope="col" className="px-3 py-2">Baris</th><th scope="col" className="px-3 py-2">Order ID</th><th scope="col" className="px-3 py-2 text-right">Nominal bruto</th>
            <th scope="col" className="px-3 py-2">Status di laporan</th><th scope="col" className="px-3 py-2">Hasil</th><th scope="col" className="px-3 py-2">Keterangan</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.rowNo} className="border-t border-line/70 align-top" data-testid="settlement-row" data-outcome={r.outcome}>
              <td className="tabular px-3 py-2">{r.rowNo}</td>
              <td className="px-3 py-2 font-mono">{r.midtransOrderId}{r.invoiceNumber && <span className="block font-sans text-muted">Invoice {r.invoiceNumber}</span>}</td>
              <td className="tabular px-3 py-2 text-right">{R(r.grossAmount)}</td>
              <td className="px-3 py-2">{r.statusText ?? "—"}{r.fraudStatusText && <span className="block text-muted">fraud: {r.fraudStatusText}</span>}</td>
              <td className="px-3 py-2"><Badge tone={OUTCOME_TONE[r.outcome]}>{OUTCOME_LABEL[r.outcome]}</Badge></td>
              <td className="max-w-md px-3 py-2">{r.detail ?? <span className="text-muted">{OUTCOME_HELP[r.outcome]}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Rincian satu hasil: hitungan, kolom yang terdeteksi, galat/peringatan, pembayaran yang berubah, dan baris laporan. Dipakai pratinjau DAN hasil impor (bentuk data sama). */
function ResultBody({ data, mode }: { data: SettlementPreviewDto | SettlementImportResultDto; mode: "preview" | "result" }) {
  const [filter, setFilter] = useState<SettlementOutcomeKey | "">("");
  const c = data.counts;
  const stat = (label: string, value: number, testId: string, strong = false) => (
    <div className="rounded-md border border-line px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`tabular text-lg font-semibold ${strong && value > 0 ? "text-brand-700" : ""}`} data-testid={testId}>{value}</dd>
    </div>
  );
  const present = OUTCOME_ORDER.filter((o) => data.rows.some((r) => r.outcome === o));
  const shown = filter ? data.rows.filter((r) => r.outcome === filter) : data.rows;
  const reversals = data.changes.filter((x) => isReversal(x.change));
  const errors = data.issues.filter((i) => i.severity === "ERROR");
  const warnings = data.issues.filter((i) => i.severity === "WARNING");
  const mapped = (Object.entries(data.mapping) as [SettlementColumnRole, string][]);
  return (
    <div className="space-y-4" data-testid={mode === "preview" ? "settlement-preview" : "settlement-result"}>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {stat("Baris sah", c.rows, "count-rows")}
        {stat(mode === "preview" ? "Akan menjadi cocok" : "Baru cocok", c.matched, "count-matched")}
        {stat("Selisih", c.mismatch, "count-mismatch", true)}
        {stat("Tak dikenal (informasi)", c.unknown, "count-unknown")}
        {stat("Baris ditolak", c.errors, "count-errors", true)}
        {stat("Status dibalik", c.changed, "count-changed", true)}
        {stat("Sudah cocok", c.alreadyMatched, "count-already")}
        {stat("Baris kembar", c.duplicate, "count-duplicate")}
        {stat("Ambigu", c.ambiguous, "count-ambiguous", true)}
      </dl>
      <p className="text-xs text-muted">
        Kolom terdeteksi: {mapped.length === 0 ? "—" : mapped.map(([role, header]) => `${COLUMN_LABELS[role] ?? role} = “${header}”`).join(" · ")} · pemisah {data.delimiter === "\t" ? "tab" : `“${data.delimiter}”`} · judul di baris {data.headerRowNo}.
        Hanya nominal <strong>bruto</strong> yang dibandingkan; kolom nominal bersih/biaya tidak dipakai.
      </p>
      {errors.length > 0 && (
        <Notice tone="warn">
          <p><strong>{errors.length} baris ditolak</strong> dan tidak ikut dicocokkan (impor tetap berjalan untuk baris yang sah):</p>
          <ul className="mt-1 list-disc pl-5 text-xs">{errors.slice(0, 8).map((i) => <li key={`${i.row}-${i.message}`}>Baris {i.row}: {i.message}</li>)}</ul>
          {errors.length > 8 && <p className="mt-1 text-xs">… dan {errors.length - 8} lainnya{c.errors > errors.length ? " (daftar dipangkas)" : ""}.</p>}
        </Notice>
      )}
      {warnings.length > 0 && (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">{warnings.length} peringatan baca berkas</summary>
          <ul className="mt-1 list-disc pl-5">{warnings.slice(0, 20).map((i) => <li key={`${i.row}-${i.message}`}>Baris {i.row}: {i.message}</li>)}</ul>
        </details>
      )}
      {reversals.length > 0 && (
        <Notice tone="warn" >
          <strong>{reversals.length} pembayaran akan DIBALIK dari keputusan sebelumnya</strong> (cocok ↔ selisih). Pembalikan tidak diam-diam: tercatat di Audit Log dan ditandai di riwayat impor.
        </Notice>
      )}
      {data.changes.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-semibold">{mode === "preview" ? "Pembayaran web yang statusnya akan berubah" : "Pembayaran web yang statusnya berubah"} ({data.changes.length})</h3>
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="w-full min-w-max border-collapse text-xs" data-testid="settlement-changes">
              <caption className="sr-only">Pembayaran web yang statusnya berubah oleh berkas ini</caption>
              <thead><tr className="bg-canvas/70 text-left uppercase tracking-wide text-muted">
                <th scope="col" className="px-3 py-2">Invoice</th><th scope="col" className="px-3 py-2">Pelanggan</th><th scope="col" className="px-3 py-2">Order ID</th>
                <th scope="col" className="px-3 py-2 text-right">Dicharge</th><th scope="col" className="px-3 py-2">Perubahan</th><th scope="col" className="px-3 py-2">Alasan</th>
              </tr></thead>
              <tbody>
                {data.changes.slice(0, CHANGES_SHOWN).map((x) => (
                  <tr key={x.paymentId} className="border-t border-line/70 align-top" data-testid="settlement-change" data-change={x.change}>
                    <td className="px-3 py-2">{x.invoiceNumber ?? "—"}</td><td className="px-3 py-2">{x.customerName}</td><td className="px-3 py-2 font-mono">{x.midtransOrderId}</td>
                    <td className="tabular px-3 py-2 text-right">{R(x.expectedAmount)}</td>
                    <td className="px-3 py-2"><Badge tone={CHANGE_TONE[x.change]}>{CHANGE_LABEL[x.change]}</Badge></td>
                    <td className="max-w-md px-3 py-2">{x.reasonLabel ? <><strong>{x.reasonLabel}</strong>{x.detail && <span className="block text-muted">{x.detail}</span>}</> : <span className="text-muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.changes.length > CHANGES_SHOWN && <p className="mt-1 text-xs text-muted">Menampilkan {CHANGES_SHOWN} pertama dari {data.changes.length}; rincian lengkap ada di Audit Log.</p>}
        </div>
      )}
      <div>
        <div className="mb-1 flex flex-wrap items-end justify-between gap-2">
          <h3 className="text-sm font-semibold">Hasil per baris laporan</h3>
          {present.length > 1 && (
            <label className="flex items-center gap-2 text-xs text-muted">Tampilkan
              <select value={filter} onChange={(e) => setFilter(e.target.value as SettlementOutcomeKey | "")} className="h-8 rounded-md border border-line bg-field px-2 text-sm text-ink" data-testid="outcome-filter">
                <option value="">Semua hasil</option>
                {present.map((o) => <option key={o} value={o}>{OUTCOME_LABEL[o]}</option>)}
              </select>
            </label>
          )}
        </div>
        <SettlementRowsTable rows={shown} caption="Hasil pencocokan per baris laporan settlement" />
        {data.rowsTruncated && <p className="mt-1 text-xs text-muted">Menampilkan {data.rows.length} baris pertama dari {c.rows}; hitungan di atas mencakup seluruh berkas.</p>}
      </div>
    </div>
  );
}

/**
 * IMPOR LAPORAN SETTLEMENT: pilih/tempel CSV → PRATINJAU (tidak menyimpan apa pun) → konfirmasi → IMPOR (atomik) → hasil tercatat.
 * Berkas yang isinya sama dengan yang pernah diimpor ditandai sejak pratinjau dan tombol Impor dikunci (server menolak 409 juga). Impor tidak membuat jurnal.
 */
export function SettlementImportButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)} data-testid="settlement-import-open">Impor laporan settlement</Button>
      {open && <ImportDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [fileName, setFileName] = useState("");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<SettlementPreviewDto | null>(null);
  const [result, setResult] = useState<SettlementImportResultDto | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState<{ message: string; headers: string[] | null } | null>(null);
  const [ack, setAck] = useState(false);
  const inflight = useRef(false);

  const reset = () => { setPreview(null); setResult(null); setError(null); setAck(false); };
  async function readFile(f: File | undefined) {
    if (!f) return;
    reset();
    if (f.size > SETTLEMENT_MAX_CHARS * 4) { setError({ message: "Berkas terlalu besar (maksimal 1 juta karakter). Ekspor laporan per rentang tanggal yang lebih pendek.", headers: null }); return; }
    setFileName(f.name); setText(await f.text());
  }
  const tooLong = text.length > SETTLEMENT_MAX_CHARS;

  async function run(kind: "preview" | "import") {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(kind); setError(null);
    try {
      const body = { fileName: fileName.trim() || "laporan-settlement.csv", text };
      if (kind === "preview") { setPreview(await api<SettlementPreviewDto>("/api/integration/settlement/preview", { body })); setAck(false); }
      else {
        const res = await api<SettlementImportResultDto>("/api/integration/settlement/imports", { body });
        setResult(res); setPreview(null);
        toast.success(`Impor tercatat: ${res.counts.matched} pembayaran baru cocok, ${res.counts.mismatch} selisih.`);
        router.refresh();
      }
    } catch (e) {
      const headers = e instanceof ApiClientError && Array.isArray(e.details.headers) ? (e.details.headers as unknown[]).filter((h): h is string => typeof h === "string").slice(0, 15) : null;
      setError({ message: errorMessage(e), headers });
      if (e instanceof ApiClientError && e.details.reason === "FILE_ALREADY_IMPORTED") router.refresh();
    } finally { inflight.current = false; setBusy(null); }
  }

  const reversalCount = preview?.changes.filter((x) => isReversal(x.change)).length ?? 0;
  const blocked = !!preview?.alreadyImported;
  const canImport = !!preview && !blocked && (reversalCount === 0 || ack);
  return (
    <Dialog open onClose={() => !busy && onClose()} size="xl" title="Impor laporan settlement Midtrans"
      description="Unggah CSV laporan settlement dari dashboard Midtrans, lihat pratinjau, lalu impor. Impor hanya mencocokkan bukti: tidak membuat jurnal dan tidak mengubah invoice atau pembayaran."
      footer={result ? (
        <><Link href={`/integration-settlement/imports/${result.batch.id}`} className="inline-flex h-10 items-center rounded-md border border-line bg-surface px-4 text-sm font-medium hover:bg-canvas" data-testid="settlement-result-link">Lihat rincian impor</Link>
          <Button variant="primary" onClick={onClose} data-testid="settlement-done">Selesai</Button></>
      ) : (
        <><Button onClick={onClose} disabled={!!busy}>Batal</Button>
          <Button onClick={() => void run("preview")} loading={busy === "preview"} disabled={!text.trim() || tooLong || !!busy} data-testid="settlement-preview-btn">Pratinjau</Button>
          <Button variant="primary" onClick={() => void run("import")} loading={busy === "import"} disabled={!canImport || !!busy} data-testid="settlement-import-btn">Impor ke FMS</Button></>
      )}>
      <div className="space-y-4">
        {error && (
          <Notice tone="danger">
            <span data-testid="settlement-error">{error.message}</span>
            {error.headers && error.headers.length > 0 && <span className="mt-1 block text-xs">Judul kolom yang terbaca: {error.headers.join(" | ")}</span>}
          </Notice>
        )}
        {result ? (
          <>
            <Notice tone="success"><span data-testid="settlement-imported">Impor tercatat: <strong>{result.fileName}</strong> — {result.counts.rows} baris sah{result.counts.errors > 0 ? `, ${result.counts.errors} ditolak` : ""}. Hasilnya tersimpan di riwayat impor dan Audit Log.</span></Notice>
            <ResultBody data={result} mode="result" />
          </>
        ) : (
          <>
            <div>
              <label htmlFor="settlement-file" className="mb-1.5 block text-sm font-medium text-ink-soft">Berkas CSV laporan settlement</label>
              <input id="settlement-file" type="file" accept=".csv,.txt,text/csv,text/plain" onChange={(e) => void readFile(e.target.files?.[0])} className={FILE_INPUT} data-testid="settlement-file" />
              <p className="mt-1 text-xs text-muted">Maksimal 1 juta karakter / 5.000 baris. Hanya nominal bruto yang dicocokkan; baris yang order ID-nya tidak dikenal hanya informasi.</p>
            </div>
            <TextAreaField label="atau tempel isi CSV" rows={4} value={text} data-testid="settlement-text"
              onChange={(e) => { setText(e.target.value); if (!fileName) setFileName("laporan-settlement.csv"); reset(); }}
              error={tooLong ? "Isi terlalu panjang (maksimal 1 juta karakter)." : undefined} />
          </>
        )}
        {preview && !result && (
          <>
            {blocked && (
              <Notice tone="warn"><span data-testid="settlement-already">Berkas ini <strong>sudah pernah diimpor</strong> ({formatDateTime(preview.alreadyImported!.importedAt)} oleh {preview.alreadyImported!.importedByName}); isinya sama persis, jadi tidak dapat diimpor lagi. Untuk pembayaran yang baru sampai ke FMS, impor laporan yang lebih baru.</span></Notice>
            )}
            <Notice tone="info">Ini <strong>pratinjau</strong>: belum ada yang disimpan. Periksa hasilnya, lalu klik <strong>Impor ke FMS</strong> untuk mencatatnya.</Notice>
            <ResultBody data={preview} mode="preview" />
            {reversalCount > 0 && !blocked && (
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1" data-testid="settlement-ack" />
                <span>Saya mengerti {reversalCount} pembayaran akan dibalik dari keputusan sebelumnya dan sudah memeriksa alasannya.</span></label>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

/**
 * CATATAN TINJAUAN (R7-E8, #121): tombol pada baris SELISIH / BELUM_DICOCOKKAN yang membuka dialog alasan (≥ 5 karakter). Catatan hanya menutup lonceng dan ringkasan harian selama
 * keadaannya sama; status pencocokan, invoice, pembayaran, dan pembukuan TIDAK berubah, dan selisih tetap tercatat serta terlihat. `reviewKey` = keadaan yang sedang dilihat peninjau
 * (dikirim kembali: bila impor sudah mengubahnya, server menolak 409 dan daftar disegarkan). Pada baris yang sudah ditinjau tombolnya "Tambah catatan" (riwayat append-only).
 */
export function SettlementReviewButton({ paymentId, reviewKey, summary, stateLabel, reviewed, orderId }: { paymentId: string; reviewKey: SettlementReviewKey; summary: string; stateLabel: string; reviewed: boolean; orderId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fe, setFe] = useState<Record<string, string>>({});
  const inflight = useRef(false);
  const title = reviewed ? "Tambah catatan tinjauan" : "Tinjau pembayaran web";

  async function submit() {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true); setError(null); setFe({});
    try {
      const r = await api<{ created: boolean }>(`/api/integration/settlement/matches/${paymentId}/review`, { body: { reason, reasonAtReview: reviewKey } });
      toast.success(r.created ? "Catatan tinjauan tersimpan. Tercatat di audit log." : "Catatan identik sudah tercatat; tidak ada yang berubah.");
      setOpen(false); setReason(""); router.refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiClientError) {
        setFe(e.fieldErrors);
        if (e.details.reason === "SETTLEMENT_STATE_CHANGED" || e.details.reason === "SETTLEMENT_ALREADY_MATCHED") router.refresh(); // keadaan berubah: daftar disegarkan
      }
    } finally { inflight.current = false; setBusy(false); }
  }
  return (
    <>
      <Button size="sm" variant={reviewed ? "secondary" : "primary"} onClick={() => { setError(null); setFe({}); setOpen(true); }} data-testid="review-open"
        aria-label={`${reviewed ? "Tambah catatan tinjauan" : "Tinjau"} pembayaran web ${orderId}`}>{reviewed ? "Tambah catatan" : "Tinjau"}</Button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="md" title={title} description={summary}
        footer={<><Button onClick={() => setOpen(false)} disabled={busy}>Batal</Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy} disabled={reason.trim().length < REVIEW_REASON_MIN} data-testid="review-submit">Simpan catatan</Button></>}>
        <div className="space-y-3 text-sm" data-testid="review-dialog">
          <Notice tone="info">
            Catatan tinjauan <strong>tidak mengubah</strong> status pencocokan, invoice, pembayaran, maupun pembukuan: selisih tetap tercatat dan tetap terlihat di daftar. Catatan hanya
            menghentikan pengingat (lonceng dan ringkasan harian) <strong>selama keadaannya sama</strong>. Bila laporan berikutnya mengubah alasan selisih atau membalik keputusan, pembayaran ini
            otomatis kembali &ldquo;belum ditinjau&rdquo;. Mengimpor ulang laporan lama <strong>bukan</strong> cara membersihkan lonceng.
          </Notice>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Keadaan yang ditinjau</p>
            <p className="mt-0.5" data-testid="review-state"><strong>{stateLabel}</strong></p>
          </div>
          <TextAreaField label="Alasan / hasil tinjauan" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason}
            hint={`Minimal ${REVIEW_REASON_MIN} karakter. Tulis apa yang diperiksa dan hasilnya.`} placeholder="mis. Dicek di dashboard Midtrans: refund Rp1.004.440 tgl 15 Jan sudah dicatat manual pada invoice 00450" data-testid="review-reason" />
          {error && <Notice tone="danger"><span data-testid="review-error">{error}</span></Notice>}
        </div>
      </Dialog>
    </>
  );
}
