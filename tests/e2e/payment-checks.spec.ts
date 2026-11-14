import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { login } from "./helpers";

/**
 * Tahap 2 — Pemeriksaan pembayaran (Kas & Bank → Pemeriksaan pembayaran) pada build produksi:
 * pengaitan beraudit untuk pembayaran lama TANPA akun (pratinjau dampak, penahan keras tanpa tombol timpa, pemeriksaan ulang di server), konfirmasi yang tidak mengubah angka,
 * dan pemeriksaan DP invoice (kasus 01151: DP bertanggal sebelum saldo awal akunnya → perlu pemeriksaan; "sudah termasuk" hanya setelah konfirmasi Finance; TIDAK dibalik/dicatat ulang otomatis). Data lama dibentuk lewat SQL.
 */
test.describe.configure({ mode: "serial" });
const ORIGIN = { Origin: "http://127.0.0.1:3100" };
const day = (n = 0) => new Date(Date.now() + 7 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL! } } });
test.afterAll(async () => { await db.$disconnect(); });
/** Keadaan DATA LAMA: aplikasi sudah menolak jalur ini, jadi dibentuk lewat SQL dengan trigger pengguna dimatikan sebentar. */
const legacy = async (q: string) => {
  await db.$executeRawUnsafe(`ALTER TABLE payments DISABLE TRIGGER USER`);
  try { await db.$executeRawUnsafe(q); } finally { await db.$executeRawUnsafe(`ALTER TABLE payments ENABLE TRIGGER USER`); }
};
const TAG = randomUUID().slice(0, 4);
const OLD = `Bank Lama E2E ${TAG}`;
const NEW = `BNI Baru E2E ${TAG}`;
let oldId = "", newId = "", invA = "", invANo = "", invB = "", invBNo = "", dpPayId = "";
const balance = async (page: Page, id: string) => ((await (await page.request.get("/api/finance/cash-accounts")).json()).data as { id: string; balance: number }[]).find((a) => a.id === id)!.balance;

test("siapkan: akun lama (saldo awal 60 hari lalu) + akun baru BNI (saldo awal 3 hari lalu); pembayaran lama tanpa akun; invoice ber-DP yang DP-nya bertanggal sebelum saldo awal BNI", async ({ page, browser }) => {
  const actx = await browser.newContext();
  const ap = await actx.newPage();
  await login(ap, "admin");
  const coa = ((await (await ap.request.get("/api/finance/coa")).json()).data as { id: string; code: string }[]).find((x) => x.code === "1-1200")!;
  const mk = async (name: string, openingDate: string, openingBalance: number) => {
    const r = await ap.request.post("/api/finance/cash-accounts", { headers: ORIGIN, data: { name, kind: "BANK", coaAccountId: coa.id, openingBalance, openingDate, isDefault: false } });
    expect(r.status(), await r.text()).toBe(201);
    return (await r.json()).data.id as string;
  };
  oldId = await mk(OLD, day(-60), 1_000_000);
  newId = await mk(NEW, day(-3), 500_000);
  await actx.close();

  await login(page, "finance");
  const cust = (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id as string;
  const prod = (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id as string;
  const draft = async (invoiceDate: string, note: string, extra: Record<string, unknown> = {}) => {
    const d = await page.request.post("/api/invoices", { headers: ORIGIN, data: { customerId: cust, invoiceDate, paymentMethod: "Transfer", paymentTermDays: 30, dueDateBasis: "CALENDAR_DAYS", lines: [{ productId: prod, description: note, quantity: 1, unit: "Pax", unitPrice: 10_000_000, discount: 0, taxConfigId: null }], ...extra } });
    expect(d.status(), await d.text()).toBe(201);
    const id = (await d.json()).data.id as string;
    const i = await page.request.post(`/api/invoices/${id}/issue`, { headers: ORIGIN, data: {} });
    expect(i.status(), await i.text()).toBe(200);
    return { id, number: (await (await page.request.get(`/api/invoices/${id}`)).json()).data.number as string };
  };
  // A: pembayaran lama TANPA akun (dibentuk lewat SQL setelah dicatat normal)
  ({ id: invA, number: invANo } = await draft(day(-30), "E2E pembayaran lama tanpa akun"));
  const pa = await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: invA, paymentDate: day(-20), amount: 2_000_000, method: "Transfer", reference: `LAMA-${TAG}`, cashAccountId: oldId, confirmOpeningDate: true, requestKey: randomUUID() } });
  expect(pa.status(), await pa.text()).toBe(201);
  await legacy(`UPDATE payments SET "cashAccountId" = NULL WHERE id = '${(await pa.json()).data.id}'`);
  // B: invoice ber-DP: DP dibukukan pada tanggal saldo awal BNI lalu digeser ke SEBELUM saldo awal (keadaan data lama kasus 01151)
  ({ id: invB, number: invBNo } = await draft(day(-6), "E2E invoice ber-DP", { downPayment: 5_000_000, dpReceivedDate: day(-3), dpCashAccountId: newId, dpMethod: "Transfer", dpReference: `DP-${TAG}`, dpOpeningConfirmed: true, dpProofFileId: await (async () => { const up = await page.request.post("/api/payments/proof", { headers: ORIGIN, multipart: { file: { name: "bukti-dp.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") } } }); expect(up.status(), await up.text()).toBe(201); return (await up.json()).data.id as string; })() }));
  const dp = (await db.payment.findFirstOrThrow({ where: { invoiceId: invB, isDownPayment: true } }));
  dpPayId = dp.id;
  await legacy(`UPDATE payments SET "paymentDate" = '${day(-4)}' WHERE id = '${dpPayId}'`);
});

test("pembayaran tanpa akun: Kas & Bank menautkan ke daftar; dialog menampilkan penahan keras (sebelum saldo awal akun tujuan) TANPA tombol timpa; akun sah → dampak terlihat → tersimpan, saldo naik, jejak tercatat", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/cash");
  await expect(page.getByText(/pembayaran invoice belum dialokasikan ke akun kas\/bank/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Periksa dan kaitkan" })).toBeVisible();
  await expect(page.getByTestId("link-payment-checks")).toBeVisible();

  await page.goto(`/cash/payment-checks?invoice=${invANo}`);
  const item = page.getByTestId("payment-check-item");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("Tanpa akun");
  await expect(item).toContainText(`LAMA-${TAG}`);
  const before = await balance(page, oldId);
  await item.getByRole("button", { name: "Alokasikan…" }).click();
  const dlg = page.getByRole("dialog", { name: /Kaitkan pembayaran/ });
  const save = dlg.getByRole("button", { name: "Simpan pengaitan" });
  await dlg.getByLabel(/Alasan & bukti/).fill(`Mutasi ${OLD} Rp2.000.000 cocok (E2E)`);
  await expect(save).toBeDisabled(); // belum memilih akun

  // akun tujuan yang saldo awalnya SESUDAH tanggal pembayaran → ditahan; tidak ada jalur memaksa
  await dlg.getByLabel(/Akun tujuan/).selectOption({ label: NEW });
  await expect(dlg.getByTestId("allocate-hold")).toContainText("BEFORE_OPENING");
  await expect(dlg.getByTestId("allocate-hold")).toContainText("tidak ada jalur timpa");
  await expect(save).toBeDisabled();
  await expect(dlg.getByRole("button", { name: /timpa|paksa|override|force/i })).toHaveCount(0);
  await expect(dlg.getByRole("checkbox")).toHaveCount(0);

  // akun sah: tanpa penahan, dampak tampil
  await dlg.getByLabel(/Akun tujuan/).selectOption({ label: OLD });
  await expect(dlg.getByTestId("allocate-impact")).toContainText("Saldo akun hari ini");
  await expect(dlg.getByTestId("allocate-hold")).toHaveCount(0);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText("Pembayaran dikaitkan ke akun dan tercatat di jejak audit.")).toBeVisible();

  await expect(item.getByRole("button", { name: "Alokasikan…" })).toHaveCount(0);
  await expect(item).toContainText(`Akun: ${OLD}`);
  expect(await balance(page, oldId)).toBe(before + 2_000_000);
  await item.getByText(/Jejak pemeriksaan/).click();
  await expect(item).toContainText("ALLOCATE");
  await expect(item).toContainText(`Mutasi ${OLD}`);
});

test("API: parameter paksa/timpa diabaikan — pengaitan ke akun yang tertahan tetap 409; pembayaran yang sudah berakun tidak dapat dipindah; staf hanya melihat", async ({ page, browser }) => {
  await login(page, "finance");
  // pembayaran baru tanpa akun, dipakai hanya untuk menguji penahan lewat API
  const inv = (await (await page.request.post("/api/invoices", { headers: ORIGIN, data: { customerId: (await (await page.request.get("/api/customers/search?q=Bima")).json()).data[0].id, invoiceDate: day(-30), paymentMethod: "Transfer", paymentTermDays: 30, dueDateBasis: "CALENDAR_DAYS", lines: [{ productId: (await (await page.request.get("/api/products/search?q=Demi")).json()).data[0].id, description: "E2E tahan", quantity: 1, unit: "Pax", unitPrice: 4_000_000, discount: 0, taxConfigId: null }] } })).json()).data.id as string;
  expect((await page.request.post(`/api/invoices/${inv}/issue`, { headers: ORIGIN, data: {} })).status()).toBe(200);
  const p = await page.request.post("/api/payments", { headers: ORIGIN, data: { invoiceId: inv, paymentDate: day(-20), amount: 1_000_000, method: "Transfer", reference: `TAHAN-${TAG}`, cashAccountId: oldId, confirmOpeningDate: true, requestKey: randomUUID() } });
  const pid = (await p.json()).data.id as string;
  await legacy(`UPDATE payments SET "cashAccountId" = NULL WHERE id = '${pid}'`);
  const pv = await page.request.post(`/api/finance/payment-checks/${pid}/preview`, { headers: ORIGIN, data: { accountId: newId } });
  expect(pv.status(), await pv.text()).toBe(200);
  const pvd = (await pv.json()).data as { allowed: boolean; token: string; holds: { code: string }[] };
  expect(pvd.allowed).toBe(false);
  expect(pvd.holds.map((h) => h.code)).toEqual(["BEFORE_OPENING"]);
  for (const extra of [{}, { force: true }, { override: true, ignoreHold: true, confirmOpeningDate: true }]) {
    const r = await page.request.post(`/api/finance/payment-checks/${pid}/allocate`, { headers: ORIGIN, data: { accountId: newId, reason: "Mencoba memaksa (E2E)", token: pvd.token, ...extra } });
    expect(r.status(), JSON.stringify(extra)).toBe(409);
    expect((await r.json()).error.reason).toBe("ALLOCATION_HELD");
  }
  expect((await db.payment.findUniqueOrThrow({ where: { id: pid } })).cashAccountId).toBeNull();
  // pembayaran yang sudah berakun (invoice A di test sebelumnya) tidak dapat dikaitkan ulang
  const already = await db.payment.findFirstOrThrow({ where: { invoiceId: invA } });
  const pv2 = await page.request.post(`/api/finance/payment-checks/${already.id}/preview`, { headers: ORIGIN, data: { accountId: oldId } });
  expect(((await pv2.json()).data.holds as { code: string }[]).map((h) => h.code)).toContain("ALREADY_ALLOCATED");

  const sctx = await browser.newContext();
  const sp = await sctx.newPage();
  await login(sp, "staff");
  // Staf Administrasi Keuangan boleh MELIHAT (finance:view, seperti Kas & Bank) tetapi tidak punya tombol aksi, dan API aksi menolak (payment:reverse)
  expect((await sp.request.get("/api/finance/payment-checks")).status()).toBe(200);
  await sp.goto("/cash/payment-checks?category=NO_ACCOUNT&open=1");
  await expect(sp.getByTestId("payment-check-item").first()).toBeVisible();
  await expect(sp.getByRole("button", { name: "Alokasikan…" })).toHaveCount(0);
  await expect(sp.getByRole("button", { name: /^Konfirmasi/ })).toHaveCount(0);
  expect((await sp.request.post(`/api/finance/payment-checks/${pid}/allocate`, { headers: ORIGIN, data: { accountId: oldId, reason: "Uji izin staf (E2E)", token: pvd.token } })).status()).toBe(403);
  expect((await sp.request.post(`/api/finance/payment-checks/${pid}/confirm`, { headers: ORIGIN, data: { kind: "CONFIRM_NOT_DUPLICATE", reason: "Uji izin staf (E2E)" } })).status()).toBe(403);
  await sctx.close();
});

test("DP 01151-like: DP bertanggal SEBELUM saldo awal BNI → 'sebelum saldo awal — perlu pemeriksaan' (bukan langsung 'sudah termasuk'); baru setelah Finance mengonfirmasi dengan bukti dinyatakan sudah termasuk; saldo tak bergeser & tidak ada uang masuk baru", async ({ page }) => {
  await login(page, "finance");
  // jalan masuk dari halaman invoice
  await page.goto(`/invoices/${invB}`);
  await page.getByTestId("invoice-payment-checks").click();
  await expect(page).toHaveURL(new RegExp(`/cash/payment-checks\\?invoice=${invBNo}`));
  const dp = page.getByTestId("dp-check");
  await expect(dp).toContainText(`Pemeriksaan DP — invoice ${invBNo}`);
  await expect(dp).toContainText(NEW);
  await expect(dp).toContainText("PERLU PEMERIKSAAN");
  await expect(dp).toContainText("Jangan dibalik atau dicatat ulang otomatis");
  await expect(dp).toContainText("sebelum saldo awal — perlu pemeriksaan");
  await expect(dp).toContainText("Dampak buku: tidak dihitung di saldo rekening");
  await expect(dp).not.toContainText("DIKONFIRMASI Finance"); // belum ada konfirmasi

  const item = page.getByTestId("payment-check-item");
  await expect(item).toContainText("Sebelum saldo awal — perlu pemeriksaan");
  // rekening belum terbukti (tanpa mutasi bank) → tombol konfirmasi rekening tersedia walau tanpa petunjuk keliru (bukan hanya yang berbendera merah)
  await expect(item.getByRole("button", { name: "Konfirmasi rekening benar" })).toBeVisible();
  const bal = await balance(page, newId);
  const count = await db.payment.count({ where: { invoiceId: invB } });
  await item.getByRole("button", { name: "Konfirmasi sudah termasuk saldo awal" }).click();
  const dlg = page.getByRole("dialog", { name: /Konfirmasi sudah termasuk saldo awal/ });
  const save = dlg.getByRole("button", { name: "Simpan konfirmasi" });
  await expect(save).toBeDisabled(); // alasan wajib
  await dlg.getByLabel(/Alasan & bukti/).fill("Per rekening koran BNI, saldo awal sudah memuat DP (E2E)");
  await save.click();
  await expect(page.getByText("Konfirmasi tercatat.")).toBeVisible();
  await expect(item.getByRole("button", { name: "Konfirmasi sudah termasuk saldo awal" })).toHaveCount(0);
  await expect(page.getByTestId("dp-check")).toContainText("DIKONFIRMASI Finance"); // baru sekarang dinyatakan sudah termasuk saldo awal
  expect(await balance(page, newId)).toBe(bal); // tidak ada angka yang bergeser
  expect(await db.payment.count({ where: { invoiceId: invB } })).toBe(count); // tidak ada uang masuk baru
  expect((await db.paymentAccountCheck.findMany({ where: { paymentId: dpPayId } })).map((c) => c.kind)).toEqual(["CONFIRM_IN_OPENING"]);
  expect(await db.auditLog.count({ where: { entityId: invB, action: "payment.check_confirm" } })).toBe(1);
});

test("daftar: kelompok & ringkasan; filter 'rekening belum terbukti'; ringkasan sama dengan db yang dihitung ulang", async ({ page }) => {
  await login(page, "finance");
  await page.goto("/cash/payment-checks");
  for (const c of ["NO_ACCOUNT", "ACCOUNT", "OPENING", "REVERSAL_REFUND", "DUPLICATE"]) await expect(page.getByTestId(`sum-${c}`)).toBeVisible();
  const noAcct = Number(await page.getByTestId("sum-NO_ACCOUNT").innerText());
  // yang sudah ditandai "data uji — sudah diperiksa" (penandaan berlaku) tidak lagi perlu tindakan: aturan yang sama dengan halaman & db:audit-payments
  const dbNoAcct = await db.payment.count({ where: { entryType: "PAYMENT", cashAccountId: null } })
    - Number((await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM payments p WHERE p."entryType" = 'PAYMENT' AND p."cashAccountId" IS NULL AND (SELECT r.action::text FROM payment_test_data_reviews r WHERE r."paymentId" = p.id ORDER BY r.seq DESC LIMIT 1) = 'MARK'`)[0]!.n);
  expect(noAcct).toBe(dbNoAcct);
  // kartu "pembalikan/refund" menghitung pembayaran berbendera (bukan "perlu tindakan" yang selalu 0)
  const dbRevRefund = await db.payment.count({ where: { entryType: "PAYMENT", OR: [{ reversal: { isNot: null } }, { refunds: { some: { entryType: "REFUND" } } }] } });
  expect(Number(await page.getByTestId("sum-REVERSAL_REFUND").innerText())).toBe(dbRevRefund);
  await page.getByRole("link", { name: "Rekening belum terbukti", exact: true }).click();
  await expect(page).toHaveURL(/proof=NONE/);
  for (const t of await page.getByTestId("payment-check-item").allInnerTexts()) expect(t).toMatch(/belum terbukti|belum berakun|—/);
});
