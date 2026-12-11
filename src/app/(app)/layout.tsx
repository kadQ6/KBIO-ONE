import { getTimeZone, getTranslations } from "next-intl/server";
import { MobileNav } from "@/components/shell/mobile-nav";
import { OfflineBanner } from "@/components/shell/offline-banner";
import { ScopeBar } from "@/components/shell/scope-bar";
import { Sidebar } from "@/components/shell/sidebar";
import { TimeZoneSync } from "@/components/shell/timezone-sync";
import { Topbar } from "@/components/shell/topbar";
import { can } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { NAV, NEW_ITEMS } from "@/lib/nav";
import { getScope } from "@/lib/scope";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const t = await getTranslations();
  const timeZone = await getTimeZone();
  const { scope, labels } = await getScope();
  const nav = NAV.filter((i) => !i.capability || can(user.role, i.capability));
  const newItems = NEW_ITEMS.filter((i) => can(user.role, i.capability));
  const newLabels = Object.fromEntries(newItems.map((i) => [i.labelKey, t(i.labelKey)]));
  return (
    <div className="flex min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">
        {t("shell.skipToContent")}
      </a>
      <Sidebar items={nav} />
      <div className="flex min-w-0 flex-1 flex-col">
        <OfflineBanner />
        <Topbar
          user={{ fullName: user.fullName, email: user.email, roleLabel: t(`roles.${user.role}`), tenantId: user.tenantId, tenantName: user.tenantName }}
          memberships={user.memberships}
          newItems={newItems}
          newLabels={newLabels}
        />
        <ScopeBar scope={scope} labels={labels} />
        <main id="main" className="flex-1 px-4 py-6 pb-20 md:px-8 md:pb-8">{children}</main>
      </div>
      <MobileNav items={nav} />
      <TimeZoneSync current={timeZone} />
    </div>
  );
}
