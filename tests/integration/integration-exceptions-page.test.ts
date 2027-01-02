import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Halaman Pengecualian integrasi dirender di server (komponen server asinkron → HTML statis) terhadap DB uji sungguhan:
 * isi tab, kartu per baris, penjelasan penyebab & cara memperbaiki, tombol aksi yang hanya untuk baris OPEN, pembatasan akses, dan paginasi.
 * Aksi klien (dialog, toast, klik ganda) berada di komponen "use client" dan dicakup E2E; di sini hanya HTML yang sampai ke peramban.
 */
const session = vi.hoisted(() => ({ user: null as null | { role: "ADMIN" | "FINANCE" | "STAFF" } }));
vi.mock("@/server/auth/current", async () => {
  const nav = await import("next/navigation");
  const { can } = await import("@/lib/permissions");
  return {
    // Sama dengan perilaku asli: tanpa izin → notFound (404), bukan 403.
    requirePagePermission: async (permission: Parameters<typeof can>[1]) => {
      if (!session.user || !can(session.user.role, permission)) nav.notFound();
      return session.user;
    },
  };
});
vi.mock("next/navigation", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => undefined }) }));

import { prisma } from "@/server/db";
import { resetDb, seedFixtures, type Fixtures } from "../helpers/db";
import { createApiClient, revokeApiClient } from "@/server/services/integration-clients";
import { ToastProvider } from "@/components/ui/toast";
import IntegrationExceptionsPage from "@/app/(app)/integration-exceptions/page";
import { randomUUID } from "node:crypto";

let fx: Fixtures;
let clientId: string;

async function render(sp: Record<string, string> = {}): Promise<string> {
  const tree = await IntegrationExceptionsPage({ searchParams: Promise.resolve(sp) });
  return renderToStaticMarkup(createElement(ToastProvider, null, tree));
}

async function make(over: { status?: "OPEN" | "RESOLVED" | "DISMISSED"; reason?: string; name?: string; email?: string; program?: string; clientId?: string; message?: string } = {}) {
  const orderId = randomUUID();
  const status = over.status ?? "OPEN";
  return prisma.integrationEvent.create({
    data: {
      clientId: over.clientId ?? clientId, externalId: `midtrans:${orderId}`, orderId, status, reason: over.reason ?? "BOOKS_CLOSED", message: over.message ?? "Buku sudah ditutup sampai 2026-12-01",
      requestBody: {
        registration: { orderId, participant: { name: over.name ?? "Budi Santoso", email: over.email ?? "budi@example.com", phone: "08123456789", institution: "PT Maju Jaya" }, program: { id: 17, title: over.program ?? "Training of Trainers BNSP" }, pricing: { totalBill: 3_250_000, promoCode: "ALUMNI25" } },
        payment: { externalId: `midtrans:${orderId}`, kind: "dp", amount: 1_000_000, paidAt: "2026-11-20T14:03:22+07:00", midtrans: { transactionId: "trx-rahasia" } },
      },
      ...(status !== "OPEN" ? { resolvedAt: new Date(), resolution: status === "DISMISSED" ? "DISMISSED" : "PROCESSED" } : {}),
      ...(status === "DISMISSED" ? { resolvedById: fx.finance.userId, resolutionNote: "Dicatat manual pada invoice 00450" } : {}),
      ...(status === "RESOLVED" ? { resolvedById: fx.finance.userId } : {}),
    },
  });
}
const count = (html: string, needle: string) => html.split(needle).length - 1;

beforeEach(async () => {
  await resetDb();
  fx = await seedFixtures({ finance: true });
  clientId = (await createApiClient(fx.admin, { name: "Web utama", scopes: ["participant-payments:write"] })).client.id;
  session.user = { ...fx.finance };
});

describe("halaman /integration-exceptions", () => {
  it("bawaan = tab OPEN: hitungan tiap tab, baris OPEN dengan peserta/program/nominal/alasan/penyebab & cara memperbaiki, dan kedua tombol aksi", async () => {
    await make();
    await make({ reason: "PRICE_MISMATCH", name: "Siti Rahma", email: "siti@kampus.ac.id", message: "Total tagihan tidak sama" });
    await make({ status: "RESOLVED" });
    await make({ status: "DISMISSED" });
    const html = await render();
    expect(html).toContain("<h1");
    expect(html).toContain("Pengecualian integrasi");
    expect(html).toMatch(/data-testid="count-OPEN">\(2\)</);
    expect(html).toMatch(/data-testid="count-RESOLVED">\(1\)</);
    expect(html).toMatch(/data-testid="count-DISMISSED">\(1\)</);
    expect(count(html, 'data-testid="exception-row"')).toBe(2);
    for (const t of ["Budi Santoso", "budi@example.com", "Training of Trainers BNSP", "Rp 1.000.000", "Rp 3.250.000", "Web utama", "Buku periode sudah ditutup", "Total tagihan tidak sama dengan harga dikurangi diskon", "Siti Rahma"]) expect(html, t).toContain(t);
    // penjelasan berbahasa Indonesia: penyebab & cara memperbaiki (tampil terbuka di tab OPEN)
    expect(html).toContain("Penyebab &amp; cara memperbaiki");
    expect(html).toMatch(/<details[^>]*open/);
    expect(html).toContain("Buka kembali periode yang bersangkutan di halaman Tutup Buku");
    expect(html).toContain("Periksa pendaftaran di web utama");
    expect(count(html, 'data-testid="reprocess-open"')).toBe(2);
    expect(count(html, 'data-testid="resolve-open"')).toBe(2);
  });

  it("tidak memuat data pribadi berlebih atau rahasia dari badan permintaan (telepon, instansi, kode promo, ID transaksi)", async () => {
    await make();
    const html = await render();
    for (const leak of ["08123456789", "PT Maju Jaya", "ALUMNI25", "trx-rahasia"]) expect(html, leak).not.toContain(leak);
  });

  it("tab RESOLVED/DISMISSED: ringkasan penutupan (siapa, kapan, alasan) dan TANPA tombol aksi", async () => {
    await make({ status: "OPEN" });
    await make({ status: "RESOLVED" });
    await make({ status: "DISMISSED", name: "Rina Putri" });
    const resolved = await render({ status: "RESOLVED" });
    expect(count(resolved, 'data-testid="exception-row"')).toBe(1);
    expect(resolved).toMatch(/Diproses oleh Finance Uji/);
    expect(resolved).not.toContain('data-testid="reprocess-open"');
    expect(resolved).not.toContain('data-testid="resolve-open"');
    const dismissed = await render({ status: "DISMISSED" });
    expect(count(dismissed, 'data-testid="exception-row"')).toBe(1);
    expect(dismissed).toContain("Rina Putri");
    expect(dismissed).toMatch(/Ditandai selesai oleh Finance Uji/);
    expect(dismissed).toContain("Dicatat manual pada invoice 00450");
    expect(dismissed).not.toContain('data-testid="resolve-open"');
  });

  it("filter alasan & kata kunci; kosong → keterangan kosong yang sesuai; status tidak sah kembali ke OPEN", async () => {
    await make({ reason: "BOOKS_CLOSED", name: "Budi Santoso" });
    await make({ reason: "OVERPAYMENT", name: "Siti Rahma", email: "siti@kampus.ac.id" });
    const byReason = await render({ status: "OPEN", reason: "OVERPAYMENT" });
    expect(byReason).toContain("Siti Rahma");
    expect(byReason).not.toContain("Budi Santoso");
    const byQuery = await render({ status: "OPEN", q: "BUDI" });
    expect(byQuery).toContain("Budi Santoso");
    expect(byQuery).not.toContain("Siti Rahma");
    const none = await render({ status: "OPEN", q: "tidak-ada" });
    expect(none).toContain("Tidak ada data pada filter ini");
    expect(none).not.toContain('data-testid="exception-row"');
    expect(await render({ status: "SEMUA" })).toContain("Budi Santoso"); // kembali ke OPEN
    await prisma.integrationEvent.deleteMany();
    expect(await render()).toContain("Tidak ada pengecualian yang menunggu penanganan");
  });

  it("kredensial dicabut: baris OPEN diberi catatan dan tombol Proses ulang dinonaktifkan; Tandai selesai tetap ada", async () => {
    await make();
    await revokeApiClient(fx.admin, clientId, { reason: "Dicabut untuk uji halaman" });
    const html = await render();
    expect(html).toContain("Kredensial sudah dicabut: tidak dapat diproses ulang.");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="reprocess-open"|<button[^>]*data-testid="reprocess-open"[^>]*disabled=""/);
    expect(html).toContain('data-testid="resolve-open"');
  });

  it("paginasi: 25 per halaman; tautan halaman berikutnya mempertahankan status, alasan, dan kata kunci", async () => {
    for (let i = 0; i < 27; i++) await make({ name: `Peserta ${String(i).padStart(2, "0")}` });
    const p1 = await render({ status: "OPEN", reason: "BOOKS_CLOSED", q: "peserta" });
    expect(count(p1, 'data-testid="exception-row"')).toBe(25);
    expect(p1).toMatch(/href="\/integration-exceptions\?status=OPEN&amp;reason=BOOKS_CLOSED&amp;q=peserta&amp;page=2"/);
    const p2 = await render({ status: "OPEN", reason: "BOOKS_CLOSED", q: "peserta", page: "2" });
    expect(count(p2, 'data-testid="exception-row"')).toBe(2);
    expect(p2).toContain("27 data · halaman 2 dari 2");
  });

  it("Administrator dapat membuka halaman; Staf mendapat 404 (notFound), bukan 403 dan bukan isi halaman", async () => {
    await make();
    session.user = { ...fx.admin };
    expect(await render()).toContain("Budi Santoso");
    for (const staff of [fx.staff, fx.staff2]) {
      session.user = { ...staff };
      const e = await render().then(() => null, (x: unknown) => x as { digest?: string });
      expect(e?.digest, "staf harus mendapat notFound").toMatch(/404/);
    }
  });
});
