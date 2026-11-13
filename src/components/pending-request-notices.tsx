"use client";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";

export type RecoveryState = { state: "checking" | "notsaved" | "saved" | "cancelled" } | null;

/**
 * Pemberitahuan pemulihan untuk dialog dengan ID permintaan: (1) ada pengiriman terputus yang belum terkonfirmasi, (2) hasil "Periksa status",
 * (3) petunjuk setelah galat jaringan. `noun` = kata benda ("transfer" / "setoran"); `savedDetail` = ringkasan data yang sudah tersimpan.
 */
export function PendingRequestNotices({ noun, restoredSummary, recovery, savedDetail, cancelledDetail, networkError, onCheck, onFresh, onResubmitNew }: {
  noun: string; restoredSummary: React.ReactNode | null; recovery: RecoveryState; savedDetail: React.ReactNode | null; networkError: boolean;
  onCheck: () => void; onFresh: () => void;
  /** Pengajuan dengan ID ini sudah DIBATALKAN pencatat: ringkasan + tombol memakai isian yang sama dengan ID baru. */
  cancelledDetail?: React.ReactNode | null; onResubmitNew?: () => void;
}) {
  const saved = recovery?.state === "saved";
  return (
    <>
      {restoredSummary && !saved && (
        <div className="mb-4" data-testid="pending-restored">
          <Notice tone="warn">
            <p className="font-semibold">Ada pengiriman {noun} yang belum terkonfirmasi</p>
            <p className="mt-1">{restoredSummary} terputus sebelum ada jawaban dari server, sehingga mungkin <strong>sudah tersimpan</strong>. Periksa dulu agar tidak tercatat dua kali. Isian dipulihkan; mengirim ulang aman karena memakai ID yang sama.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" loading={recovery?.state === "checking"} onClick={onCheck}>Periksa status</Button>
              <Button size="sm" onClick={onFresh}>Mulai {noun} baru</Button>
            </div>
          </Notice>
        </div>
      )}
      {recovery?.state === "cancelled" && (
        <div className="mb-4" data-testid="pending-cancelled">
          <Notice tone="info">
            <p className="font-semibold">Pengajuan ini sudah dibatalkan</p>
            <p className="mt-1">{cancelledDetail ?? `Pengajuan ${noun} dengan ID ini sudah dibatalkan oleh pencatat, jadi tidak dikirim ulang.`} Bila masih diperlukan, buat pengajuan baru.</p>
            {onResubmitNew && <div className="mt-2"><Button size="sm" onClick={onResubmitNew}>Ajukan lagi dengan isian ini</Button></div>}
          </Notice>
        </div>
      )}
      {recovery?.state === "notsaved" && <div className="mb-4"><Notice tone="info">Pengiriman sebelumnya <strong>belum tersimpan</strong>. Silakan klik Simpan; ID permintaan yang sama dipakai sehingga tidak akan tercatat dua kali.</Notice></div>}
      {saved && savedDetail && (
        <div className="mb-4" data-testid="pending-saved">
          <Notice tone="success"><p className="font-semibold">Sudah tersimpan — tidak perlu dikirim ulang</p><p className="mt-1">{savedDetail}</p></Notice>
        </div>
      )}
      {networkError && !saved && (
        <div className="mb-4">
          <Notice tone="danger">
            <p>Koneksi terputus: {noun} mungkin sudah tersimpan. Klik Simpan lagi (aman, tidak akan tercatat dua kali) atau periksa dulu.</p>
            <div className="mt-2"><Button size="sm" onClick={onCheck}>Periksa status</Button></div>
          </Notice>
        </div>
      )}
    </>
  );
}
