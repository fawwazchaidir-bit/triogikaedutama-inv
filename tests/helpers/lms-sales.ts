import { vi } from "vitest";
import { POST } from "@/app/api/integration/v1/lms-sales/route";
import { prisma } from "@/server/db";
import { createApiClient } from "@/server/services/integration-clients";
import { resetDb, seedFixtures, type Fixtures } from "./db";
import { markClearing } from "./clearing";
import { machineCall, type MachineCreds } from "./machine";
import fixtures from "../fixtures/kontrak-fixtures-lms-fms-v1.json";

/**
 * Pembantu uji penerima `lms-sales`. Jam uji dipalsukan (hanya `Date`) karena kontrak memakai tanggal 2027–2028. Penutupan buku memakai
 * `lockBooksThrough` (trigger penutupan periode memakai jam basis data yang tidak ikut dipalsukan).
 */
export const PATH = "/api/integration/v1/lms-sales";
export { fixtures };

export interface LmsItem { product_code: string | null; lms_course_id: number; title: string; list_price: number; discount: number; net_amount: number; access_start: string | null; access_end: string | null }
export interface LmsBody {
  event: string; source: string; lms_transaction_id: number; order_id: string; midtrans_transaction_id: string | null; paid_at: string; payment_method: string | null;
  gross_amount: number; voucher_code: string | null; buyer: { name: string; email: string }; company: { is_company_paid: boolean; name: string | null; npwp: string | null } | null; items: LmsItem[];
}

export const fixtureBody = (id: string): LmsBody => structuredClone(fixtures.cases.find((c) => c.id === id)!.request as unknown as LmsBody);

export function setNow(iso: string): void {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(new Date(iso));
}
/** Satu menit sesudah waktu bayar. */
export const setNowAfter = (body: { paid_at: string }) => setNow(new Date(Date.parse(body.paid_at) + 60_000).toISOString());

export const PRODUCT_CODES = ["EL-PTOT-L4", "EL-A-L1", "EL-B-L1", "EL-C-L1"];

export interface LmsEnv {
  fx: Fixtures;
  accountId: string;
  creds: MachineCreds & { id: string };
}

export async function setupLms(opts: { accrualStart?: string | null; accountOpening?: string } = {}): Promise<LmsEnv> {
  await resetDb();
  const fx = await seedFixtures({ finance: true, openingDate: "2026-01-01" });
  const coa = await prisma.coaAccount.create({ data: { code: "1-1210", name: "Midtrans (dalam penyelesaian)", type: "ASET", manualEntry: false } });
  const account = await prisma.cashAccount.create({
    data: { name: "Midtrans (dalam penyelesaian)", kind: "BANK", coaAccountId: coa.id, openingBalance: 0n, openingDate: new Date(`${opts.accountOpening ?? "2027-01-01"}T00:00:00.000Z`) },
  });
  await markClearing(fx.admin, account.id);
  const start = opts.accrualStart === undefined ? "2027-01-01" : opts.accrualStart;
  await prisma.companySettings.update({ where: { id: 1 }, data: { accrualStartDate: start ? new Date(`${start}T00:00:00.000Z`) : null } });
  for (const code of PRODUCT_CODES) {
    await prisma.product.create({ data: { code, name: `E-Learning ${code}`, unit: "Peserta", descriptionTemplate: "{name}", defaultPrice: 299_000n, category: "E-Learning" } });
  }
  const { client, secret } = await createApiClient(fx.admin, { name: "LMS", scopes: ["lms-sales:write"], receivingCashAccountId: account.id });
  return { fx, accountId: account.id, creds: { keyId: client.keyId, secret, id: client.id } };
}

export interface LmsResponse {
  status: number;
  replay: string | null;
  data?: { receipt_number: string; invoice_id: string; total: number; tax: number; payment_date: string; flags: string[] };
  error?: { code: string; reason?: string; message: string };
}

export async function send(env: LmsEnv, body: unknown, key?: string): Promise<LmsResponse> {
  const id = (body as { lms_transaction_id?: number }).lms_transaction_id;
  const r = await machineCall(POST, env.creds, { path: PATH, json: body, idem: key ?? `lms-tx:${id}` });
  return { status: r.status, replay: r.res.headers.get("Idempotent-Replay"), data: r.body.data as LmsResponse["data"], error: r.body.error };
}

export const receipt = (invoiceId: string) =>
  prisma.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { items: { orderBy: { lineNo: "asc" }, include: { product: true } }, customer: true, payments: { include: { settlementMatch: true } } },
  });

/** Jejak yang TIDAK boleh ada sesudah penolakan. */
export const counts = async () => ({
  invoices: await prisma.invoice.count(),
  payments: await prisma.payment.count(),
  customers: await prisma.customer.count({ where: { externalSource: "lms-sales" } }),
  lmsSequences: await prisma.invoiceNumberSequence.count({ where: { scopeKey: { startsWith: "LMS:" } } }),
});
export const NOTHING = { invoices: 0, payments: 0, customers: 0, lmsSequences: 0 };
