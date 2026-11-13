import { route } from "@/server/http";
import { sendTestNotification } from "@/server/services/push";

/** Kirim notifikasi uji ke semua perangkat Anda dan laporkan apakah sampai ke layanan push. */
export const POST = route(({ actor }) => sendTestNotification(actor));
