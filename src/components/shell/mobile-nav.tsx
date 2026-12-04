"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { MoreHorizontal } from "lucide-react";
import { cn } from "@/lib/utils";
import type { NavItem } from "@/lib/nav";
import { ICONS } from "./icons";

const PRIMARY: NavItem["key"][] = ["today", "projects", "field", "inbox"];

export function MobileNav({ items }: { items: NavItem[] }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const primary = items.filter((i) => PRIMARY.includes(i.key));
  const rest = items.filter((i) => !PRIMARY.includes(i.key));
  const link = (item: NavItem, onClick?: () => void) => {
    const Icon = ICONS[item.icon]!;
    const active = pathname.startsWith(item.href);
    return (
      <Link key={item.key} href={item.href} onClick={onClick} aria-current={active ? "page" : undefined}
        className={cn("flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px]", active ? "text-accent" : "text-muted")}>
        <Icon className="h-5 w-5" aria-hidden />{t(item.key)}
      </Link>
    );
  };
  return (
    <>
      {open && (
        <div className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setOpen(false)}>
          <nav aria-label={t("more")} className="absolute inset-x-0 bottom-14 rounded-t-xl border-t border-border bg-surface p-2" onClick={(e) => e.stopPropagation()}>
            <div className="grid grid-cols-4 gap-1">{rest.map((i) => link(i, () => setOpen(false)))}</div>
          </nav>
        </div>
      )}
      <nav aria-label={t("mainNav")} className="fixed inset-x-0 bottom-0 z-50 flex h-14 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
        {primary.map((i) => link(i))}
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
          className="flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] text-muted">
          <MoreHorizontal className="h-5 w-5" aria-hidden />{t("more")}
        </button>
      </nav>
    </>
  );
}
