/** Tautan bukti dokumen: "Lihat" (dibuka di tab baru) dan "Unduh" (berkas disimpan). Server/client-safe. */
export function ProofLinks({ fileId, className = "" }: { fileId: string; className?: string }) {
  const cls = "text-brand-700 underline hover:text-brand-800";
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <a className={cls} href={`/api/files/${fileId}?view=1`} target="_blank" rel="noopener noreferrer">Lihat</a>
      <span aria-hidden className="text-muted">·</span>
      <a className={cls} href={`/api/files/${fileId}`} download>Unduh</a>
    </span>
  );
}
