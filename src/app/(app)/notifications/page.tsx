import type { Metadata } from "next";
import { requirePageUser } from "@/server/auth/current";
import { getNotificationSettings } from "@/server/services/push";
import { PageHeader } from "@/components/ui/card";
import { PushSettings } from "@/components/push-settings";

export const metadata: Metadata = { title: "Notifikasi Desktop" };
export const dynamic = "force-dynamic";

/** Pengaturan pribadi: tiap pengguna mengatur notifikasi desktop untuk dirinya sendiri (semua peran). */
export default async function NotificationSettingsPage() {
  const user = await requirePageUser();
  return (
    <>
      <PageHeader title="Notifikasi Desktop" description="Dapatkan pemberitahuan di layar desktop saat ada pekerjaan yang menunggu Anda — misalnya invoice menunggu verifikasi atau pengeluaran menunggu persetujuan." />
      <PushSettings initial={await getNotificationSettings(user)} />
    </>
  );
}
