"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { NAV_SECTIONS, type NavItem } from "@/lib/nav";
import { ICONS } from "./icons";
import { BrandLogo } from "@/components/brand/brand-logo";

const KEY = "kbio.sidebar.collapsed";

export function Sidebar({ items }: { items: NavItem[] }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- préférence locale lue après hydratation
      setCollapsed(localStorage.getItem(KEY) === "1");
    } catch { /* stockage indisponible */ }
  }, []);
  const toggle = () => {
    setCollapsed((c) => {
      try { localStorage.setItem(KEY, c ? "0" : "1"); } catch { /* ignore */ }
      return !c;
    });
  };

  const render = (list: NavItem[]) =>
    list.map((item) => {
      const Icon = ICONS[item.icon]!;
      const active = pathname === item.href || pathname.startsWith(item.href + "/");
      return (
        <li key={item.key}>
          <Link
            href={item.href}
            aria-current={active ? "page" : undefined}
            title={collapsed ? t(item.key) : undefined}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
              active ? "bg-sidebar-active font-medium text-white" : "hover:bg-sidebar-active/60",
              collapsed && "justify-center px-0",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            <span className={cn(collapsed && "sr-only")}>{t(item.key)}</span>
          </Link>
        </li>
      );
    });

  return (
    <aside className={cn("hidden shrink-0 flex-col bg-sidebar text-sidebar-fg md:flex", collapsed ? "w-16" : "w-60")}>
      <Link href="/today" className={cn("flex items-center px-5 py-5", collapsed && "justify-center px-0 py-4")}>
        {collapsed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src="/icon.svg" alt="K’BIO ONE" className="h-8 w-8" />
        ) : (
          <BrandLogo size="md" />
        )}
      </Link>
      <nav aria-label={t("mainNav")} className="flex flex-1 flex-col gap-4 overflow-y-auto px-2 py-2">
        {NAV_SECTIONS.map((section) => {
          const list = items.filter((i) => i.group === "main" && i.section === section);
          if (!list.length) return null;
          return (
            <div key={section} role="group" aria-labelledby={`nav-section-${section}`}>
              <h2 id={`nav-section-${section}`} className={cn("mb-1 px-3 text-[11px] font-semibold uppercase tracking-wide text-sidebar-fg/60", collapsed && "sr-only")}>
                {t(`section.${section}`)}
              </h2>
              <ul className={cn("space-y-1", collapsed && "border-t border-white/10 pt-2")}>{render(list)}</ul>
            </div>
          );
        })}
        <ul className="space-y-1 border-t border-white/10 pt-3">{render(items.filter((i) => i.group === "secondary"))}</ul>
      </nav>
      <button
        type="button"
        onClick={toggle}
        className="flex h-10 items-center justify-center border-t border-white/10 hover:bg-sidebar-active/60"
        aria-label={collapsed ? t("expand") : t("collapse")}
      >
        {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
      </button>
    </aside>
  );
}
