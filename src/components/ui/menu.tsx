"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal } from "lucide-react";
import { cn } from "@/lib/cn";

const PANEL_WIDTH = 208; // w-52
const GAP = 4;

/**
 * Menu aksi sederhana (klik di luar / Esc menutup). Item `danger` bernada merah.
 * Panel dirender lewat PORTAL ke <body> dengan posisi `fixed`, sehingga TIDAK terpotong oleh `overflow` pembungkus tabel
 * (berapa pun tinggi tabelnya) dan otomatis membuka ke atas bila ruang di bawah tombol tidak cukup.
 */
export function Menu({ items, label = "Aksi" }: {
  label?: string;
  items: ({ label: string; onSelect?: () => void; href?: string; danger?: boolean; download?: boolean; hidden?: boolean } | "sep")[];
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; maxHeight: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const place = useCallback(() => {
    const b = btn.current?.getBoundingClientRect();
    if (!b) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const need = panel.current?.offsetHeight ?? 0;
    const below = vh - b.bottom - GAP - 8, above = b.top - GAP - 8;
    const openUp = need > below && above > below; // tidak muat di bawah dan di atas lebih lega → buka ke atas
    const left = Math.min(Math.max(8, b.right - PANEL_WIDTH), vw - PANEL_WIDTH - 8);
    setPos(openUp
      ? { bottom: vh - b.top + GAP, left, maxHeight: Math.max(120, above) }
      : { top: b.bottom + GAP, left, maxHeight: Math.max(120, below) });
  }, []);

  useLayoutEffect(() => { if (open) place(); }, [open, place]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !panel.current?.contains(t)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    const reflow = () => place();
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    window.addEventListener("resize", reflow);
    window.addEventListener("scroll", reflow, true); // gulir halaman ATAU pembungkus tabel: panel ikut posisi tombol
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("resize", reflow);
      window.removeEventListener("scroll", reflow, true);
    };
  }, [open, place]);

  const visible = items.filter((i) => i === "sep" || !i.hidden);
  const cls = "block w-full px-3 py-2 text-left text-sm hover:bg-canvas";
  return (
    <div className="relative inline-block">
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen((o) => !o)}
        className="inline-flex size-8 items-center justify-center rounded-md border border-line bg-surface text-ink-soft hover:bg-canvas">
        <MoreHorizontal className="size-4" />
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <div ref={panel} role="menu" aria-label={label}
          style={{ position: "fixed", top: pos?.top, bottom: pos?.bottom, left: pos?.left ?? 0, width: PANEL_WIDTH, maxHeight: pos?.maxHeight, visibility: pos ? "visible" : "hidden" }}
          className="z-[60] overflow-y-auto rounded-md border border-line bg-surface py-1 text-ink shadow-lg">
          {visible.map((it, i) =>
            it === "sep" ? <hr key={i} className="my-1 border-line" /> : it.href ? (
              <a key={i} role="menuitem" href={it.href} {...(it.download ? { download: true } : {})} className={cn(cls, it.danger && "text-brand-700")} onClick={() => setOpen(false)}>{it.label}</a>
            ) : (
              <button key={i} type="button" role="menuitem" className={cn(cls, it.danger && "text-brand-700")} onClick={() => { setOpen(false); it.onSelect?.(); }}>{it.label}</button>
            ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
