import type { Metadata } from "next";
import Link from "next/link";
import { requirePagePermission } from "@/server/auth/current";
import { getSettings, listBankAccounts, loadSettingsRow } from "@/server/services/settings";
import { getNumberingStatus } from "@/server/services/numbering";
import { listTaxConfigs } from "@/server/services/tax";
import { listUsers } from "@/server/services/users";
import { env } from "@/server/env";
import { PageHeader } from "@/components/ui/card";
import { CompanyForm } from "@/components/settings/company-form";
import { BanksManager } from "@/components/settings/banks-manager";
import { NumberingPanel } from "@/components/settings/numbering-panel";
import { TaxManager } from "@/components/settings/tax-manager";
import { IntegrationManager } from "@/components/settings/integration-manager";
import { getIntegrationReadiness, getIntegrationStatus, listApiClients } from "@/server/services/integration-clients";
import { listClearingAccounts } from "@/server/services/integration-clearing-accounts";
import { UsersManager } from "@/components/settings/users-manager";
import { FinanceManager } from "@/components/settings/finance-manager";
import { listCashAccountOptions, listCashAccounts } from "@/server/services/cash-accounts";
import { listCoaAccounts } from "@/server/services/finance-coa";
import { can } from "@/lib/permissions";
import { todayIso } from "@/lib/format";
import { cn } from "@/lib/cn";

export const metadata: Metadata = { title: "Pengaturan" };
export const dynamic = "force-dynamic";

/** Tab Integrasi: daftar kredensial + opsi akun penerima + akun penampung payment gateway (#108) + checklist kesiapan (dihitung di server). */
async function IntegrationTab({ user }: { user: Awaited<ReturnType<typeof requirePagePermission>> }) {
  const items = await listApiClients(user);
  const [accounts, readiness, clearingAccounts, company] = await Promise.all([listCashAccountOptions(user), getIntegrationReadiness(user, items), listClearingAccounts(user), loadSettingsRow()]);
  return <IntegrationManager status={getIntegrationStatus(user)} items={items} accounts={accounts} readiness={readiness} clearingAccounts={clearingAccounts}
    companyTerm={{ days: company.defaultPaymentTermDays, basis: company.defaultDueDateBasis }} />;
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await requirePagePermission("settings:view");
  const manage = can(user.role, "settings:manage");
  const tabs = [
    { id: "company", label: "Perusahaan & dokumen" },
    { id: "banks", label: "Rekening bank" },
    { id: "numbering", label: "Penomoran invoice" },
    ...(can(user.role, "finance:view") ? [{ id: "finance", label: "Keuangan" }] : []),
    ...(can(user.role, "tax:manage") ? [{ id: "tax", label: "Pajak" }] : []),
    ...(can(user.role, "user:manage") ? [{ id: "users", label: "Pengguna" }] : []),
    ...(can(user.role, "integration:manage") ? [{ id: "integration", label: "Integrasi" }] : []),
  ];
  const sp = await searchParams;
  const tab = tabs.some((t) => t.id === sp.tab) ? sp.tab! : "company";

  return (
    <div>
      <PageHeader title="Pengaturan" description="Identitas lembaga, rekening, penomoran, pajak, dan pengguna. Seluruhnya dapat diubah tanpa menyentuh kode." />
      <nav aria-label="Bagian pengaturan" className="mb-5 flex flex-wrap gap-2 border-b border-line pb-3">
        {tabs.map((t) => (
          <Link key={t.id} href={`/settings?tab=${t.id}`} aria-current={t.id === tab ? "page" : undefined}
            className={cn("rounded-md px-3 py-1.5 text-sm font-medium", t.id === tab ? "bg-sidebar-active text-white" : "text-ink-soft hover:bg-hover")}>{t.label}</Link>
        ))}
      </nav>
      {tab === "company" && <CompanyForm initial={await getSettings(user)} readOnly={!manage} />}
      {tab === "banks" && <BanksManager items={await listBankAccounts(user)} canManage={manage} />}
      {tab === "numbering" && <NumberingPanel status={await getNumberingStatus(user)} canManage={can(user.role, "numbering:manage")} today={todayIso(env().APP_TIMEZONE)} />}
      {tab === "finance" && <FinanceManager accounts={await listCashAccounts(user)} coa={await listCoaAccounts(user)} canManage={can(user.role, "finance:manage")} />}
      {tab === "tax" && <TaxManager items={await listTaxConfigs(user)} canManage={can(user.role, "tax:manage")} />}
      {tab === "integration" && <IntegrationTab user={user} />}
      {tab === "users" && <UsersManager items={await listUsers(user)} selfId={user.userId} />}
    </div>
  );
}
