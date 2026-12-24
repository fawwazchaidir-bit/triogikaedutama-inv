import { expect, test, type APIRequestContext } from "@playwright/test";
import { login, logout } from "./helpers";
import { createClearingCoa } from "./clearing-coa";
import { HEADER, signedHeaders } from "../../src/lib/integration/signing";

/** Kirim permintaan bertanda tangan ke server SUNGGUHAN (build produksi) — persis seperti yang dilakukan website/Portal. */
async function signedGet(request: APIRequestContext, keyId: string, secret: string, opts: { nonce?: string; now?: number } = {}) {
  const path = "/api/integration/v1/ping";
  return request.get(path, { headers: signedHeaders({ keyId, secret, method: "GET", path, ...opts }) });
}

/** Akun penampung E2E (dibuat baru dan kosong: hanya akun seperti ini yang dapat ditandai, R7-E2). Nama unik agar tidak bentrok dengan akun spesifikasi lain. */
const GATEWAY = `Midtrans Integrasi E2E ${Date.now().toString(36)}`;

test.describe("integrasi mesin-ke-mesin (UI admin + API bertanda tangan)", () => {
  test("Admin membuat kredensial → rahasia tampil sekali → API menerima permintaan bertanda tangan; replay, salah rahasia, jam melenceng ditolak; rotasi & pencabutan berlaku seketika", async ({ page, request }) => {
    await login(page, "admin");
    // R7-E2 (P7R-2): hanya akun BARU yang kosong yang dapat ditandai sebagai akun penampung — rekening demo (Bank Mandiri IDR) sudah berisi transaksi dan saldo awal ≠ 0.
    // Akun penampung dibuat lebih dulu oleh Administrator: saldo awal 0, bertanggal sama dengan Bank Mandiri IDR (jauh sebelum go-live hari ini), tanpa transaksi apa pun.
    const origin = { Origin: "http://127.0.0.1:3100" };
    const demoAccounts = (await (await page.request.get("/api/finance/cash-accounts")).json()).data as { name: string; openingDate: string }[];
    const mandiriOpening = demoAccounts.find((a) => a.name === "Bank Mandiri IDR")!.openingDate;
    // R7-F4 (T2-4): akun penampung memakai akun bagan aset lancar BARU khusus (bukan 1-1200 milik Bank Mandiri IDR, yang ditolak karena saldonya akan bercampur dengan saldo bank).
    const gatewayCoa = await createClearingCoa(page.request, `${GATEWAY} (akun bagan)`);
    const gateway = await page.request.post("/api/finance/cash-accounts", { headers: origin, data: { name: GATEWAY, kind: "BANK", coaAccountId: gatewayCoa, openingBalance: 0, openingDate: mandiriOpening, isDefault: false } });
    expect(gateway.status(), await gateway.text()).toBe(201);
    // Akun kas BARU yang kosong tetapi memakai akun bagan 1-1200 (sama dengan Bank Mandiri IDR): ditolak penandaannya di bawah; dinonaktifkan sesudahnya (saldo 0) agar tidak mengganggu spesifikasi lain.
    const coaBank = ((await (await page.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[]).find((x) => x.code === "1-1200")!;
    const SHARED = `Rekening kosong berbagi akun bagan ${Date.now().toString(36)}`; // nama TIDAK memuat teks GATEWAY (pemilih opsi di bawah mencocokkan sebagian teks)
    const sharedRes = await page.request.post("/api/finance/cash-accounts", { headers: origin, data: { name: SHARED, kind: "BANK", coaAccountId: coaBank.id, openingBalance: 0, openingDate: mandiriOpening, isDefault: false } });
    expect(sharedRes.status(), await sharedRes.text()).toBe(201);
    const sharedId = (await sharedRes.json()).data.id as string;
    await page.goto("/settings?tab=integration");
    await expect(page.getByRole("heading", { name: "Integrasi sistem lain" })).toBeVisible();
    await expect(page.getByText("Belum ada kredensial.")).toBeVisible();

    // validasi di UI/server: nama kosong ditolak
    await page.getByRole("button", { name: "Buat kredensial" }).click();
    const dlg = page.getByRole("dialog", { name: "Buat kredensial" });
    await dlg.getByRole("button", { name: "Buat", exact: true }).click();
    await expect(dlg.getByRole("alert").first()).toBeVisible();

    await dlg.getByLabel("Nama").fill("Portal HRIS E2E");
    await dlg.getByRole("checkbox", { name: /reimbursements:write/ }).check();
    await dlg.getByRole("button", { name: "Buat", exact: true }).click();

    const shown = page.getByRole("dialog", { name: "Kredensial dibuat" });
    await expect(shown).toBeVisible();
    const keyId = await shown.getByTestId("api-key-id").inputValue();
    const secret = await shown.getByTestId("api-secret").inputValue();
    expect(keyId).toMatch(/^fmsk_[0-9a-f]{20}$/);
    expect(secret).toMatch(/^fmss_[A-Za-z0-9_-]{43}$/);
    await shown.getByRole("button", { name: "Saya sudah menyimpannya" }).click();

    // daftar tidak pernah menampilkan rahasia lagi
    const row = page.getByTestId(`client-${keyId}`);
    await expect(row).toContainText("Portal HRIS E2E");
    await expect(row).toContainText("reimbursements:write");
    await expect(row).toContainText("Aktif");
    await expect(page.locator("body")).not.toContainText(secret);

    // permintaan bertanda tangan diterima
    const ok = await signedGet(request, keyId, secret);
    expect(ok.status()).toBe(200);
    expect(ok.headers()["cache-control"]).toBe("no-store");
    expect((await ok.json()).data).toMatchObject({ ok: true, client: { name: "Portal HRIS E2E", keyId, scopes: ["reimbursements:write"] } });

    // anonim / rahasia salah / replay / jam melenceng
    expect((await request.get("/api/integration/v1/ping")).status()).toBe(401);
    expect((await signedGet(request, keyId, secret.slice(0, -1) + "x")).status()).toBe(401);
    const nonce = "e2e-replay-nonce-0001";
    expect((await signedGet(request, keyId, secret, { nonce })).status()).toBe(200);
    const replay = await signedGet(request, keyId, secret, { nonce });
    expect([replay.status(), (await replay.json()).error.code]).toEqual([401, "NONCE_REPLAYED"]);
    const skew = await signedGet(request, keyId, secret, { now: Date.now() - 10 * 60_000 });
    expect([skew.status(), (await skew.json()).error.code]).toEqual([401, "TIMESTAMP_SKEW"]);

    // kredensial tidak bisa dipakai lewat sesi browser & sebaliknya: endpoint admin menolak tanda tangan mesin
    const viaMachine = await request.get("/api/integration/clients", { headers: signedHeaders({ keyId, secret, method: "GET", path: "/api/integration/clients" }) });
    expect(viaMachine.status()).toBe(401);

    // rotasi tanpa tenggang: rahasia lama mati, baru hidup
    await row.getByRole("button", { name: "Rotasi rahasia" }).click();
    await page.getByRole("dialog", { name: /Rotasi rahasia/ }).getByRole("button", { name: "Rotasi", exact: true }).click();
    const rotated = page.getByRole("dialog", { name: "Rahasia baru" });
    const secret2 = await rotated.getByTestId("api-secret").inputValue();
    expect(secret2).not.toBe(secret);
    await rotated.getByRole("button", { name: "Saya sudah menyimpannya" }).click();
    expect((await signedGet(request, keyId, secret)).status()).toBe(401);
    expect((await signedGet(request, keyId, secret2)).status()).toBe(200);

    // ubah scope & batas lewat UI
    await row.getByRole("button", { name: "Ubah" }).click();
    const edit = page.getByRole("dialog", { name: "Ubah kredensial" });
    await edit.getByRole("checkbox", { name: /reimbursements:read/ }).check();
    await edit.getByLabel("Batas permintaan per menit").fill("60");
    await edit.getByRole("button", { name: "Simpan" }).click();
    await expect(row).toContainText("reimbursements:read");
    await expect(row).toContainText("60/menit");

    // pengaturan penerimaan pembayaran (akun + go-live) & checklist kesiapan — checklist hanya untuk kredensial ber-scope participant-payments:write
    await expect(page.getByTestId(`readiness-${keyId}`)).toHaveCount(0);
    // [#108] akun penerima wajib AKUN PENAMPUNG payment gateway: ditetapkan Administrator lebih dulu (rekening biasa tidak muncul sebagai pilihan akun penerima)
    const clearing = page.getByTestId("clearing-accounts");
    await clearing.getByRole("button", { name: "Tetapkan akun penampung" }).click();
    const designate = page.getByRole("dialog", { name: "Tetapkan sebagai akun penampung gateway" });
    const candidate = designate.getByLabel("Akun kas/bank");
    // rekening yang sudah dipakai (Bank Mandiri IDR: saldo awal ≠ 0 + transaksi demo) DITOLAK dengan pesan yang menyebut jenis jejaknya; tidak ada baris penanda yang lahir
    await candidate.selectOption(await candidate.locator("option", { hasText: "Bank Mandiri IDR" }).getAttribute("value"));
    await designate.getByRole("button", { name: "Tetapkan", exact: true }).click();
    await expect(designate.getByRole("alert").first()).toContainText('Akun "Bank Mandiri IDR" sudah dipakai');
    await expect(designate.getByRole("alert").first()).toContainText("saldo awal tidak nol");
    await expect(designate.getByRole("alert").first()).toContainText("Hanya akun BARU khusus payment gateway");
    await expect(clearing.getByRole("row", { name: /Bank Mandiri IDR/ })).toHaveCount(0);
    // R7-F4 (T2-4): akun kosong yang memakai akun bagan yang sama dengan rekening bank DITOLAK (409), pesan menyebut akun bagan, rekening yang berbagi, dan jalan keluarnya; tidak ada baris penanda
    await candidate.selectOption(await candidate.locator("option", { hasText: SHARED }).getAttribute("value"));
    await designate.getByRole("button", { name: "Tetapkan", exact: true }).click();
    await expect(designate.getByRole("alert").first()).toContainText(`Akun "${SHARED}" memakai akun bagan 1-1200`);
    await expect(designate.getByRole("alert").first()).toContainText('"Bank Mandiri IDR"');
    await expect(designate.getByRole("alert").first()).toContainText("bercampur");
    await expect(designate.getByRole("alert").first()).toContainText("akun bagan aset lancar BARU");
    await expect(clearing.getByRole("row", { name: new RegExp(SHARED) })).toHaveCount(0);
    const offShared = await page.request.patch(`/api/finance/cash-accounts/${sharedId}`, { headers: origin, data: { isActive: false } });
    expect(offShared.status(), await offShared.text()).toBe(200);
    // akun baru yang kosong pada akun bagan khusus diterima
    await candidate.selectOption(await candidate.locator("option", { hasText: GATEWAY }).getAttribute("value"));
    await designate.getByRole("button", { name: "Tetapkan", exact: true }).click();
    const clearingRow = clearing.getByRole("row", { name: new RegExp(GATEWAY) });
    await expect(clearingRow).toBeVisible();
    await row.getByRole("button", { name: "Ubah" }).click();
    const recv = page.getByRole("dialog", { name: "Ubah kredensial" });
    await recv.getByRole("checkbox", { name: /participant-payments:write/ }).check();
    // akun dipilih menurut nama (bukan urutan): spesifikasi lain membuat akun bersaldo-awal HARI INI yang ditolak aturan "saldo awal < go-live"; akun penampung ini bersaldo awal 90 hari lalu (sama dengan Bank Mandiri IDR)
    const accountSelect = recv.getByLabel("Akun penerima pembayaran");
    await accountSelect.selectOption(await accountSelect.locator("option", { hasText: GATEWAY }).getAttribute("value"));
    await recv.getByLabel("Tanggal go-live").fill(new Date().toISOString().slice(0, 10));
    await recv.getByLabel("Termin pembayaran invoice (hari kalender)").fill("7"); // R7-C6: jatuh tempo invoice web = terbit + 7 hari (kosong = bawaan Pengaturan perusahaan)
    await recv.getByRole("button", { name: "Simpan" }).click();
    await expect(row).toContainText("Akun penerima:");
    await expect(row).toContainText("Go-live:");
    await expect(row).toContainText("Termin invoice: 7 hari");
    const ready = page.getByTestId(`readiness-${keyId}`);
    await expect(ready).toContainText("Kesiapan penerimaan pembayaran");
    await expect(ready.locator('[data-check="account"]')).toHaveAttribute("data-ok", "true");
    await expect(ready.locator('[data-check="clearing"]')).toHaveAttribute("data-ok", "true"); // akun penerima = akun penampung (#108)
    await expect(ready.locator('[data-check="goLive"]')).toHaveAttribute("data-ok", "true");
    await expect(ready.locator('[data-check="numbering"]')).toHaveAttribute("data-ok", "true"); // penomoran invoice dikonfirmasi pada data demo
    await expect(ready.locator('[data-check="books"]')).toHaveAttribute("data-ok", "true"); // buku belum ditutup sejak go-live

    // go-live yang tidak SESUDAH saldo awal akun penerima ditolak dengan penjelasan; nilai yang tersimpan tidak berubah
    const goLiveToday = new Date().toISOString().slice(0, 10);
    await row.getByRole("button", { name: "Ubah" }).click();
    const bad = page.getByRole("dialog", { name: "Ubah kredensial" });
    await bad.getByLabel("Tanggal go-live").fill("2000-01-01");
    await bad.getByRole("button", { name: "Simpan" }).click();
    await expect(bad.getByRole("alert").first()).toContainText("harus SEBELUM tanggal go-live");
    await bad.getByRole("button", { name: "Batal" }).click();
    await expect(row).toContainText(`Go-live: ${goLiveToday}`);

    // penanda akun penampung tidak dapat dicabut selama kredensial aktif memakainya (tombol nonaktif)
    await expect(clearingRow.getByRole("button", { name: "Cabut penanda" })).toBeDisabled();

    // pencabutan: alasan wajib; setelah dicabut langsung ditolak & tombol aksi hilang
    await row.getByRole("button", { name: "Cabut" }).click();
    const rv = page.getByRole("dialog", { name: /Cabut kredensial/ });
    await rv.getByRole("button", { name: "Cabut kredensial" }).click();
    await expect(rv.getByRole("alert").first()).toBeVisible(); // alasan kosong ditolak
    await rv.getByLabel("Alasan").fill("Selesai uji E2E");
    await rv.getByRole("button", { name: "Cabut kredensial" }).click();
    await expect(row).toContainText("Dicabut");
    await expect(row).toContainText("Selesai uji E2E");
    await expect(row.getByRole("button", { name: "Rotasi rahasia" })).toHaveCount(0);
    expect((await signedGet(request, keyId, secret2)).status()).toBe(401);

    // kredensial sudah dicabut → penanda akun penampung boleh dicabut (alasan wajib); pulihkan keadaan semula
    await expect(clearingRow.getByRole("button", { name: "Cabut penanda" })).toBeEnabled();
    await clearingRow.getByRole("button", { name: "Cabut penanda" }).click();
    const unmark = page.getByRole("dialog", { name: /Cabut penanda akun penampung/ });
    await unmark.getByLabel("Alasan").fill("Selesai uji E2E akun penampung");
    await unmark.getByRole("button", { name: "Cabut penanda" }).click();
    await expect(clearing.getByRole("row", { name: new RegExp(GATEWAY) })).toHaveCount(0);

    // semua tercatat di audit log tanpa rahasia
    const logs = await (await page.request.get("/api/audit-logs?action=integration.client")).text();
    for (const a of ["create", "rotate", "update", "revoke"]) expect(logs).toContain(`integration.client.${a}`);
    expect(logs).not.toContain(secret2);
    expect(logs).not.toContain(secret);
  });

  test("hanya Administrator: Finance Manager & Staf tidak melihat tab Integrasi dan API admin menjawab 403", async ({ page }) => {
    for (const who of ["finance", "staff"] as const) {
      await login(page, who);
      await page.goto("/settings");
      await expect(page.getByRole("navigation", { name: "Bagian pengaturan" }).getByRole("link", { name: "Integrasi" })).toHaveCount(0);
      const r = await page.request.get("/api/integration/clients");
      expect(r.status()).toBe(403);
      const post = await page.request.post("/api/integration/clients", { headers: { Origin: "http://127.0.0.1:3100" }, data: { name: "Peretas", scopes: [] } });
      expect(post.status()).toBe(403);
      // akun penampung payment gateway (#108): daftar dan penetapan juga hanya Administrator
      expect((await page.request.get("/api/integration/clearing-accounts")).status()).toBe(403);
      const mark = await page.request.post("/api/integration/clearing-accounts", { headers: { Origin: "http://127.0.0.1:3100" }, data: { cashAccountId: "00000000-0000-4000-8000-000000000001" } });
      expect(mark.status()).toBe(403);
      await logout(page);
    }
  });

  test("header autentikasi mesin tidak dikenali oleh endpoint pengguna biasa (tanpa sesi → 401)", async ({ request }) => {
    const r = await request.get("/api/dashboard", { headers: { [HEADER.key]: "fmsk_00000000000000000000", [HEADER.signature]: "0".repeat(64) } });
    expect(r.status()).toBe(401);
  });
});
