"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, BellOff, MonitorSmartphone, Send, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, Notice } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { endpointFingerprint as fingerprint, pushSupport, urlBase64ToUint8Array } from "@/lib/push-client";
import type { NotificationSettingsDto } from "@/server/services/push";

type Perm = NotificationPermission | "unsupported";

async function registration() {
  return (await navigator.serviceWorker.getRegistration("/")) ?? (await navigator.serviceWorker.register("/sw.js", { scope: "/" }));
}

export function PushSettings({ initial }: { initial: NotificationSettingsDto }) {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState(initial);
  const [perm, setPerm] = useState<Perm>("default");
  const [hereFp, setHereFp] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(async () => { setData(await api<NotificationSettingsDto>("/api/account/notifications")); }, []);

  // Status perangkat INI (izin peramban + apakah sudah berlangganan). Dibaca di klien: server tidak tahu izin peramban.
  const refreshHere = useCallback(async () => {
    if (pushSupport() === "unsupported") { setPerm("unsupported"); return; }
    setPerm(Notification.permission);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      setHereFp(sub ? await fingerprint(sub.endpoint) : null);
    } catch { setHereFp(null); }
  }, []);
  useEffect(() => { const t = setTimeout(() => void refreshHere(), 0); return () => clearTimeout(t); }, [refreshHere]);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try { await fn(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  const enable = () => run("enable", async () => {
    if (!data.publicKey) throw new Error("Server belum dikonfigurasi untuk notifikasi desktop.");
    const result = await Notification.requestPermission();
    setPerm(result);
    if (result !== "granted") { toast.error(result === "denied" ? "Izin notifikasi ditolak. Ubah di pengaturan situs pada peramban Anda." : "Izin notifikasi belum diberikan."); return; }
    const reg = await registration();
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(data.publicKey) });
    const json = sub.toJSON();
    await api("/api/account/notifications/subscriptions", { method: "POST", body: { endpoint: json.endpoint, keys: json.keys } });
    toast.success("Notifikasi desktop aktif di perangkat ini.");
    await reload(); await refreshHere(); router.refresh();
  });

  const disableHere = () => run("disable", async () => {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = await reg?.pushManager.getSubscription();
    const fp = sub ? await fingerprint(sub.endpoint) : null;
    const mine = fp ? data.devices.find((d) => d.fingerprint === fp) : undefined;
    if (mine) await api(`/api/account/notifications/subscriptions/${mine.id}`, { method: "DELETE" });
    await sub?.unsubscribe();
    toast.success("Notifikasi dimatikan di perangkat ini.");
    await reload(); await refreshHere(); router.refresh();
  });

  const removeDevice = (id: string) => run(`rm-${id}`, async () => {
    await api(`/api/account/notifications/subscriptions/${id}`, { method: "DELETE" });
    toast.success("Perangkat dihapus.");
    await reload(); await refreshHere();
  });

  // Saklar berubah seketika (optimistik); bila server menolak, dikembalikan ke nilai semula dan galatnya ditampilkan.
  const setCategory = (category: string, enabled: boolean) => setData((d) => ({ ...d, categories: d.categories.map((c) => (c.id === category ? { ...c, enabled } : c)) }));
  const toggle = (category: string, enabled: boolean) => run(`c-${category}`, async () => {
    setCategory(category, enabled);
    try { await api("/api/account/notifications/preferences", { method: "PATCH", body: { category, enabled } }); }
    catch (e) { setCategory(category, !enabled); throw e; }
  });

  const test = () => run("test", async () => {
    const r = await api<{ delivered: boolean; devices: number; devicesRemoved: number }>("/api/account/notifications/test", { method: "POST", body: {} });
    if (r.delivered) toast.success("Notifikasi uji dikirim. Periksa pojok layar desktop Anda.");
    else if (r.devicesRemoved > 0) toast.error("Layanan push menyatakan perangkat ini sudah tidak berlaku, sehingga dihapus. Klik \"Aktifkan notifikasi desktop\" untuk mendaftarkannya lagi.");
    else toast.error("Layanan push belum menerima kiriman. Server akan mencoba lagi otomatis; bila tetap tidak muncul, aktifkan ulang di perangkat ini.");
    await reload(); await refreshHere();
  });

  const hereRegistered = !!hereFp && data.devices.some((d) => d.fingerprint === hereFp);

  return (
    <div className="space-y-5">
      {!data.configured && (
        <Notice tone="warn">Notifikasi desktop belum diaktifkan di server. Administrator perlu mengisi kunci VAPID (<code>VAPID_PUBLIC_KEY</code>, <code>VAPID_PRIVATE_KEY</code>, <code>VAPID_SUBJECT</code>) pada konfigurasi server. Lihat Bab 21 Panduan Administrator.</Notice>
      )}

      <Card>
        <CardHeader title="Perangkat ini" description="Notifikasi tampil di pojok layar desktop meskipun FMS tidak sedang dibuka (peramban harus berjalan)." />
        <div className="space-y-3 px-5 py-4">
          {perm === "unsupported" && <Notice tone="warn">Peramban ini tidak mendukung notifikasi desktop, atau halaman tidak dibuka lewat HTTPS. Gunakan Chrome, Edge, Firefox, atau Safari versi terbaru lewat alamat HTTPS.</Notice>}
          {perm === "denied" && <Notice tone="danger">Izin notifikasi untuk situs ini diblokir di peramban. Buka ikon gembok di kolom alamat → Pengaturan situs → Notifikasi → Izinkan, lalu muat ulang halaman.</Notice>}
          <div className="flex flex-wrap items-center gap-3">
            {hereRegistered
              ? <><Badge tone="green">Aktif di perangkat ini</Badge><Button onClick={disableHere} loading={busy === "disable"} data-testid="push-disable"><BellOff className="size-4" aria-hidden />Matikan di perangkat ini</Button></>
              : <><Badge>Belum aktif</Badge><Button variant="primary" onClick={enable} loading={busy === "enable"} disabled={!data.configured || perm === "unsupported" || perm === "denied"} data-testid="push-enable"><Bell className="size-4" aria-hidden />Aktifkan notifikasi desktop</Button></>}
            <Button onClick={test} loading={busy === "test"} disabled={!data.configured || data.devices.length === 0} data-testid="push-test"><Send className="size-4" aria-hidden />Kirim notifikasi uji</Button>
          </div>
          <p className="text-xs text-muted">Peramban akan meminta izin satu kali. Isi notifikasi sengaja singkat (tanpa nominal rinci); klik notifikasi untuk membuka halaman terkait setelah masuk.</p>
        </div>
      </Card>

      <Card>
        <CardHeader title="Jenis notifikasi untuk peran Anda" description="Hanya kejadian yang relevan dengan wewenang peran Anda yang tersedia. Matikan yang tidak Anda perlukan." />
        <ul className="divide-y divide-line">
          {data.categories.map((c) => (
            <li key={c.id} className="flex items-start justify-between gap-4 px-5 py-3.5">
              <div className="min-w-0"><p className="text-sm font-medium">{c.label}</p><p className="mt-0.5 text-sm text-muted">{c.description}</p></div>
              <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" role="switch" className="size-4 accent-[var(--color-brand-600,#9f1239)]" checked={c.enabled} onChange={(e) => void toggle(c.id, e.target.checked)} data-testid={`pref-${c.id}`} aria-label={c.label} />
                <span className="w-12 text-muted">{c.enabled ? "Aktif" : "Mati"}</span>
              </label>
            </li>
          ))}
        </ul>
      </Card>

      <Card>
        <CardHeader title="Perangkat terdaftar" description="Akun Anda dapat menerima notifikasi di beberapa perangkat (maks. 10). Hapus perangkat yang tidak dipakai lagi." />
        {data.devices.length === 0 ? <p className="px-5 py-6 text-sm text-muted">Belum ada perangkat terdaftar.</p> : (
          <ul className="divide-y divide-line">
            {data.devices.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5" data-testid="push-device">
                <div className="flex items-center gap-3"><MonitorSmartphone className="size-5 text-muted" aria-hidden />
                  <div><p className="text-sm font-medium">{d.label}{d.fingerprint === hereFp && <Badge tone="blue" className="ml-2">Perangkat ini</Badge>}</p>
                    <p className="text-xs text-muted">Didaftarkan {formatDateTime(d.createdAt)} · {d.lastSuccessAt ? `terkirim terakhir ${formatDateTime(d.lastSuccessAt)}` : "belum pernah terkirim"}{d.failureCount > 0 && ` · ${d.failureCount} kegagalan berturut-turut`}</p></div></div>
                <Button size="sm" variant="danger" onClick={() => void removeDevice(d.id)} loading={busy === `rm-${d.id}`} aria-label={`Hapus ${d.label}`}><Trash2 className="size-4" aria-hidden />Hapus</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
