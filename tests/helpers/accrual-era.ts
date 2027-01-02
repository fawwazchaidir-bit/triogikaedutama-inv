import { prisma } from "@/server/db";
import { D, addDays, TODAY } from "./participant-payload";

/**
 * Era pembukuan tanpa memutar jam sistem: `company_settings.accrualStartDate` (S) disetel LANGSUNG lewat UPDATE (trigger hanya menolak bila saldo awal akrual
 * sudah dikunci atau ada foto akrual — tidak di DB uji yang baru di-reset). Tanggal tes memakai tanggal RELATIF, jadi S relatif juga.
 */
export async function setAccrualStart(iso: string | null): Promise<void> {
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: iso ? new Date(`${iso}T00:00:00.000Z`) : null } });
}

export interface Era { name: string; start: string | null; accrual: boolean }

/**
 * Dua era untuk `describe.each`: ERA KAS = buku akrual belum aktif (S kosong) dan belum berlaku (S = besok; invoice hari ini < S);
 * ERA AKRUAL = S = D(45) (< go-live D(30) < semua `paidAt` uji), sehingga setiap invoice uji bertanggal ≥ S.
 */
export const ERAS: Era[] = [
  { name: "era kas (S kosong)", start: null, accrual: false },
  { name: "era kas (S = besok)", start: addDays(TODAY, 1), accrual: false },
  { name: "era akrual (S = D(45))", start: D(45), accrual: true },
];
