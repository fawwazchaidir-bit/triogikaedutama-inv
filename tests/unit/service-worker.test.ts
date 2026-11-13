import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

/**
 * public/sw.js dijalankan di sandbox `vm` dengan `self` tiruan: membuktikan penanganan `push` & `notificationclick` tanpa peramban.
 * (Penyampaian push sungguhan lewat layanan Chrome/Firefox tidak dapat dijalankan di CI; yang diuji di sini adalah KODE yang berjalan di peramban.)
 */
const SRC = readFileSync(path.resolve(__dirname, "../../public/sw.js"), "utf8");
const ORIGIN = "https://fms.example.com";

interface Win { url: string; focus: ReturnType<typeof vi.fn>; navigate?: ReturnType<typeof vi.fn> }
function boot(windows: Win[] = []) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: ORIGIN },
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => { shown.push({ title, options }); } },
    clients: { claim: async () => undefined, matchAll: async () => windows, openWindow: async (u: string) => { opened.push(u); } },
    skipWaiting: () => undefined,
    addEventListener: (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; },
  };
  vm.runInNewContext(SRC, { self, URL, JSON }, { filename: "sw.js" });
  const waits: Promise<unknown>[] = [];
  const evt = (extra: Record<string, unknown>) => ({ waitUntil: (p: Promise<unknown>) => { waits.push(p); }, ...extra });
  return {
    shown, opened,
    push: async (data: unknown, text?: string) => {
      listeners.push!(evt({ data: { json: () => { if (data === undefined) throw new Error("bukan JSON"); return data; }, text: () => text ?? "" } }));
      await Promise.all(waits);
    },
    click: async (url: unknown) => {
      const closed = vi.fn();
      listeners.notificationclick!(evt({ notification: { close: closed, data: url === undefined ? undefined : { url } } }));
      await Promise.all(waits);
      return closed;
    },
  };
}

describe("service worker notifikasi desktop", () => {
  it("push → menampilkan notifikasi dengan judul, isi, ikon, tag, dan tautan lokal", async () => {
    const sw = boot();
    await sw.push({ t: "Invoice menunggu verifikasi", b: "CV Bima — diajukan oleh Staf", u: "/invoices/abc", g: "invoice-abc", c: "invoice.submitted" });
    expect(sw.shown).toHaveLength(1);
    expect(sw.shown[0]!.title).toBe("Invoice menunggu verifikasi");
    expect(sw.shown[0]!.options).toMatchObject({ body: "CV Bima — diajukan oleh Staf", icon: "/icon.png", tag: "invoice-abc", renotify: true, data: { url: "/invoices/abc" } });
  });

  it("tetap menampilkan sesuatu bila muatan rusak/kosong (peramban mewajibkan notifikasi terlihat)", async () => {
    const a = boot(); await a.push(undefined, "teks biasa");
    expect(a.shown).toHaveLength(1);
    expect(a.shown[0]!.title).toBe("Financial Management System");
    const b = boot(); await b.push({});
    expect(b.shown).toHaveLength(1);
    expect(b.shown[0]!.options).toMatchObject({ data: { url: "/" } });
  });

  it("tautan tidak lokal pada muatan diabaikan (→ beranda), bukan dibuka", async () => {
    for (const u of ["https://evil.example/x", "//evil.example/x", "javascript:alert(1)", 42, "invoices/x"]) {
      const sw = boot(); await sw.push({ t: "x", b: "y", u });
      expect((sw.shown[0]!.options.data as { url: string }).url, String(u)).toBe("/");
    }
  });

  it("klik → menutup notifikasi dan memfokuskan jendela FMS yang sudah terbuka lalu mengarahkannya ke tautan", async () => {
    const win: Win = { url: `${ORIGIN}/dashboard`, focus: vi.fn(async () => undefined), navigate: vi.fn(async () => undefined) };
    const other: Win = { url: "https://lain.example/", focus: vi.fn(), navigate: vi.fn() };
    const sw = boot([other, win]);
    const closed = await sw.click("/invoices/abc");
    expect(closed).toHaveBeenCalled();
    expect(win.focus).toHaveBeenCalled();
    expect(win.navigate).toHaveBeenCalledWith(`${ORIGIN}/invoices/abc`);
    expect(other.focus).not.toHaveBeenCalled();
    expect(sw.opened).toEqual([]);
  });

  it("klik tanpa jendela terbuka → membuka jendela baru ke tautan; tanpa data → beranda", async () => {
    const sw = boot([]);
    await sw.click("/expenses?status=PENDING");
    await sw.click(undefined);
    expect(sw.opened).toEqual([`${ORIGIN}/expenses?status=PENDING`, `${ORIGIN}/`]);
  });
});
