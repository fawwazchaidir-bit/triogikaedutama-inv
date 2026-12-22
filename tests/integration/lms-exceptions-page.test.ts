import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** Halaman `/lms-exceptions` dirender di server (HTML statis) terhadap DB uji: isi baris, saringan bulan, dan pembatasan akses. */
const session = vi.hoisted(() => ({ user: null as null | { role: "ADMIN" | "FINANCE" | "STAFF" } }));
vi.mock("@/server/auth/current", async () => {
  const nav = await import("next/navigation");
  const { can } = await import("@/lib/permissions");
  return {
    requirePagePermission: async (permission: Parameters<typeof can>[1]) => {
      if (!session.user || !can(session.user.role, permission)) nav.notFound();
      return session.user;
    },
  };
});

import LmsExceptionsPage from "@/app/(app)/lms-exceptions/page";
import { fixtureBody, send, setNow, setupLms, type LmsEnv } from "../helpers/lms-sales";

let env: LmsEnv;
beforeEach(async () => { env = await setupLms(); setNow("2027-02-01T09:00:00+07:00"); });
afterEach(() => { vi.useRealTimers(); });

const render = async (sp: Record<string, string> = {}) => renderToStaticMarkup(createElement("div", null, await LmsExceptionsPage({ searchParams: Promise.resolve(sp) })));

describe("halaman pengecualian penjualan LMS", () => {
  it("menampilkan kwitansi bertanda saja; bulan lain kosong; parameter rusak diabaikan", async () => {
    await send(env, fixtureBody("C01"));
    await send(env, fixtureBody("C17"));
    session.user = env.fx.finance;
    const html = await render({ month: "2027-01" });
    expect(html.match(/data-testid="lms-exception-row"/g)).toHaveLength(1);
    expect(html).toContain("KW-LMS-2027-000002");
    expect(html).toContain("Perlu e-meterai");
    expect(await render({ month: "2027-02" })).toContain("Tidak ada kwitansi bertanda");
    expect(await render({ month: "2027-01", flag: "y" })).toContain("KW-LMS-2027-000002");
    expect(await render({ month: "x" })).toContain('value="2027-02"'); // bulan tidak sah = bulan berjalan
  });

  it("staf tidak punya akses (404)", async () => {
    session.user = env.fx.staff;
    await expect(render()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
  });
});
