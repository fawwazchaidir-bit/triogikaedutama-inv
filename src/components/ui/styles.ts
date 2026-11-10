/**
 * Konstanta kelas yang dipakai BERSAMA oleh server & client component.
 * Jangan taruh di file "use client": nilai yang diekspor dari modul client berubah menjadi client reference
 * ketika diimpor server component (bukan string), sehingga className hilang diam-diam.
 */
import { cn } from "@/lib/cn";

export const CONTROL =
  "w-full rounded-md border border-line bg-field px-3 text-sm text-ink placeholder:text-muted/70 " +
  "focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-600/20 disabled:bg-canvas disabled:text-muted";

/** Kontrol polos (tanpa label) untuk sel tabel & filter. */
export const controlClass = cn(CONTROL, "h-9");

/** Kolom pilih berkas: kotak berborder jelas + tombol "Choose file" berborder (terlihat di tema terang & gelap). */
export const FILE_INPUT =
  "block w-full cursor-pointer rounded-md border border-muted/60 bg-field p-1.5 text-sm text-ink-soft " +
  "focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-600/20 disabled:cursor-not-allowed disabled:opacity-60 " +
  "file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-muted/70 file:bg-surface file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-ink hover:file:bg-hover";
