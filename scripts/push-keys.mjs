#!/usr/bin/env node
// Membuat sepasang kunci VAPID untuk notifikasi desktop (Web Push). Jalankan SEKALI per lingkungan, simpan ke environment server (private key = rahasia, jangan di-commit).
// Mengganti kunci kemudian membuat semua langganan perangkat lama tidak berlaku (pengguna perlu mengaktifkan ulang di halaman Notifikasi desktop).
import webpush from "web-push";

const { publicKey, privateKey } = webpush.generateVAPIDKeys();
console.log("# Tempel ke environment server (mis. .env.staging / secrets). VAPID_PRIVATE_KEY bersifat rahasia.");
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log("# Kontak pengelola layanan push (mailto: atau URL https). Kosongkan untuk memakai APP_URL bila https.");
console.log("VAPID_SUBJECT=mailto:admin@perusahaan-anda.id");
