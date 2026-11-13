import { route } from "@/server/http";
import { getNotificationSettings } from "@/server/services/push";

/** Status notifikasi desktop pengguna ini: apakah fitur aktif di server, kunci publik VAPID, kategori sesuai peran (+ pilihan), dan perangkat terdaftar. */
export const GET = route(({ actor }) => getNotificationSettings(actor));
