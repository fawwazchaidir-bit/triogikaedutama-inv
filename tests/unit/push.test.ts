import { describe, expect, it } from "vitest";
import { createECDH, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import webpush from "web-push";
import { deviceLabel, isAllowedPushEndpoint } from "@/lib/push-endpoint";
import { NOTIFICATION_CATEGORIES, categoriesForRole, categoryById, rolesWithPermission } from "@/lib/notification-catalog";
import { ROLE_PERMISSIONS } from "@/lib/permissions";
import { urlBase64ToUint8Array } from "@/lib/push-client";

describe("endpoint push (anti-SSRF)", () => {
  it("menerima host layanan push resmi", () => {
    for (const u of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/xyz",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://web.push.apple.com/QWERTY",
    ]) expect(isAllowedPushEndpoint(u), u).toBe(true);
  });

  it("menolak alamat internal, host mirip, skema/port/kredensial salah, dan masukan non-URL", () => {
    for (const u of [
      "http://fcm.googleapis.com/fcm/send/abc",                 // bukan https
      "https://127.0.0.1/x", "https://localhost/x", "https://169.254.169.254/latest/meta-data", "https://10.0.0.5/x",
      "https://evilfcm.googleapis.com/x",                         // akhiran mirip tetapi bukan subdomain
      "https://fcm.googleapis.com.evil.example/x",                // layanan resmi hanya sebagai awalan
      "https://user:pw@fcm.googleapis.com/x",                     // kredensial
      "https://fcm.googleapis.com:8443/x",                        // port aneh
      "https://example.com/push", "javascript:alert(1)", "not a url", "",
      `https://fcm.googleapis.com/${"a".repeat(2100)}`,           // terlalu panjang
    ]) expect(isAllowedPushEndpoint(u), u).toBe(false);
  });

  it("host tambahan (PUSH_ALLOWED_HOSTS) hanya berlaku bila diberikan, dengan aturan https/port yang sama", () => {
    expect(isAllowedPushEndpoint("https://push.kantor.example/x")).toBe(false);
    expect(isAllowedPushEndpoint("https://push.kantor.example/x", ["push.kantor.example"])).toBe(true);
    expect(isAllowedPushEndpoint("http://push.kantor.example/x", ["push.kantor.example"])).toBe(false);
  });

  it("label perangkat ramah dibaca", () => {
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36")).toBe("Chrome di Windows");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/126.0 Safari/537.36 Edg/126.0")).toBe("Edge di Windows");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15")).toBe("Safari di macOS");
    expect(deviceLabel("Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0")).toBe("Firefox di Linux");
    expect(deviceLabel(null)).toBe("Peramban");
  });
});

describe("katalog notifikasi per peran", () => {
  it("id unik dan setiap izin dipegang minimal satu peran", () => {
    const ids = NOTIFICATION_CATEGORIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of NOTIFICATION_CATEGORIES) expect(rolesWithPermission(c.permission).length, c.id).toBeGreaterThan(0);
  });

  it("Finance Manager: antrean persetujuan; tidak mendapat hasil keputusan atas pekerjaan staf", () => {
    const ids = categoriesForRole("FINANCE").map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["invoice.submitted", "entry.pending", "overdue.digest", "integration.exception"]));
    expect(ids).not.toContain("invoice.returned");
    expect(ids).not.toContain("security.lockout");
  });

  it("pencocokan settlement Midtrans (#113, #117): ditentukan IZIN integration:settlement — Administrator (pelaksana) dan Finance Manager (cadangan), bukan Staf", () => {
    expect(categoryById("integration.settlement")?.permission).toBe("integration:settlement");
    expect(rolesWithPermission("integration:settlement")).toEqual(["ADMIN", "FINANCE"]);
    expect(categoriesForRole("ADMIN").map((c) => c.id)).toContain("integration.settlement");
    expect(categoriesForRole("FINANCE").map((c) => c.id)).toContain("integration.settlement");
    expect(categoriesForRole("STAFF").map((c) => c.id)).not.toContain("integration.settlement");
  });

  it("pengecualian integrasi: hanya Finance Manager & Administrator (izin integration:exceptions), bukan Staf", () => {
    expect(categoryById("integration.exception")?.permission).toBe("integration:exceptions");
    expect(rolesWithPermission("integration:exceptions")).toEqual(["ADMIN", "FINANCE"]);
    expect(categoriesForRole("STAFF").map((c) => c.id)).not.toContain("integration.exception");
    expect(categoriesForRole("ADMIN").map((c) => c.id)).toContain("integration.exception");
  });

  it("Staf: hasil keputusan atas pekerjaannya; tidak ada antrean persetujuan maupun peringatan keamanan", () => {
    const ids = categoriesForRole("STAFF").map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["invoice.returned", "invoice.issued", "entry.decided"]));
    for (const forbidden of ["invoice.submitted", "entry.pending", "security.lockout", "integration.exception"]) expect(ids).not.toContain(forbidden);
  });

  it("Administrator: memegang semua izin sehingga dapat memilih semua kategori, termasuk peringatan keamanan", () => {
    expect(categoriesForRole("ADMIN").map((c) => c.id).sort()).toEqual(NOTIFICATION_CATEGORIES.map((c) => c.id).sort());
    expect(rolesWithPermission("user:manage")).toEqual(["ADMIN"]);
  });

  it("pemetaan menurut izin, bukan nama peran: kategori hanya untuk peran yang memegang izinnya", () => {
    for (const role of ["ADMIN", "FINANCE", "STAFF"] as const) {
      for (const c of categoriesForRole(role)) expect(ROLE_PERMISSIONS[role].has(c.permission)).toBe(true);
    }
    expect(categoryById("tidak-ada")).toBeUndefined();
  });
});

describe("kunci VAPID & enkripsi Web Push (RFC 8291 aes128gcm)", () => {
  it("urlBase64ToUint8Array menghasilkan titik P-256 tak terkompresi 65 byte dari kunci publik VAPID", () => {
    const { publicKey } = webpush.generateVAPIDKeys();
    const bytes = urlBase64ToUint8Array(publicKey);
    expect(bytes.length).toBe(65);
    expect(bytes[0]).toBe(0x04);
  });

  it("payload yang dikirim dapat didekripsi persis oleh penerima (peramban) dan berisi kunci t/b/u/g yang dibaca service worker", () => {
    // Peran peramban: pasangan kunci langganan + rahasia auth.
    const ua = createECDH("prime256v1"); ua.generateKeys();
    const auth = randomBytes(16);
    const vapid = webpush.generateVAPIDKeys();
    const payload = JSON.stringify({ t: "Invoice menunggu verifikasi", b: "CV Bima — diajukan oleh Staf", u: "/invoices/abc", g: "invoice-abc", c: "invoice.submitted" });

    const d = webpush.generateRequestDetails(
      { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } },
      payload,
      { TTL: 600, urgency: "normal", vapidDetails: { subject: "mailto:admin@example.com", publicKey: vapid.publicKey, privateKey: vapid.privateKey } },
    );
    expect(d.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(String(d.headers["Authorization"])).toMatch(/^vapid t=.+, k=/);
    expect(Number(d.headers["TTL"])).toBe(600);

    // Dekripsi sisi penerima (RFC 8188/8291).
    const body = d.body as Buffer;
    const salt = body.subarray(0, 16);
    const idlen = body[20]!;
    const asPublic = body.subarray(21, 21 + idlen);
    const cipher = body.subarray(21 + idlen);
    const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();
    // HKDF-SHA256 (extract lalu expand satu blok; cukup untuk keluaran ≤ 32 byte)
    const hkdf = (saltB: Buffer, ikm: Buffer, info: Buffer, len: number) => hmac(hmac(saltB, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, len);
    const shared = ua.computeSecret(asPublic);
    const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]);
    const ikm = hkdf(auth, shared, keyInfo, 32);
    const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
    const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
    const dec = createDecipheriv("aes-128-gcm", cek, nonce);
    dec.setAuthTag(cipher.subarray(cipher.length - 16));
    const plain = Buffer.concat([dec.update(cipher.subarray(0, cipher.length - 16)), dec.final()]);
    // buang padding: 0x02 penutup rekaman terakhir
    const text = plain.subarray(0, plain.lastIndexOf(0x02)).toString("utf8");
    const parsed = JSON.parse(text) as Record<string, string>;
    expect(parsed).toEqual(JSON.parse(payload));
    // Kunci yang dibaca public/sw.js
    for (const k of ["t", "b", "u", "g"]) expect(typeof parsed[k]).toBe("string");
  });
});
