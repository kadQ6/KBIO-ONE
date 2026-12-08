"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** Onglets des Paramètres : l'onglet courant est déduit de l'adresse (aria-current). */
export function SettingsTabs({ label, tabs }: { label: string; tabs: { href: string; label: string }[] }) {
  const path = usePathname();
  return (
    <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-border" aria-label={label}>
      {tabs.map((tab) => {
        const active = tab.href === "/settings" ? path === "/settings" : path.startsWith(tab.href);
        return (
          <Link key={tab.href} href={tab.href} aria-current={active ? "page" : undefined}
            className={cn("whitespace-nowrap border-b-2 px-3 py-2 text-sm", active ? "border-accent font-medium" : "border-transparent text-muted hover:text-fg")}>
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
