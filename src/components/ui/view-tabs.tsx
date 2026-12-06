import Link from "next/link";
import { cn } from "@/lib/utils";

export interface ViewTab { key: string; label: string; href: string }

/**
 * Onglets de vue communs à tous les modules (une seule présentation, un seul comportement).
 * `sub` affiche un second niveau discret sous l'onglet actif (ex. Finances › Trésorerie › Banque).
 */
export function ViewTabs({ label, tabs, current, sub }: {
  label: string;
  tabs: ViewTab[];
  current: string;
  sub?: { tabs: ViewTab[]; current: string };
}) {
  return (
    <div className="mb-4">
      <nav className="flex gap-1 overflow-x-auto border-b border-border" aria-label={label}>
        {tabs.map((v) => (
          <Link key={v.key} href={v.href} aria-current={current === v.key ? "page" : undefined}
            className={cn("whitespace-nowrap border-b-2 px-3 py-2 text-sm", current === v.key ? "border-accent font-medium" : "border-transparent text-muted hover:text-fg")}>
            {v.label}
          </Link>
        ))}
      </nav>
      {sub && sub.tabs.length > 1 && (
        <nav className="mt-2 flex flex-wrap gap-1" aria-label={tabs.find((x) => x.key === current)?.label ?? label}>
          {sub.tabs.map((v) => (
            <Link key={v.key} href={v.href} aria-current={sub.current === v.key ? "page" : undefined}
              className={cn("whitespace-nowrap rounded-full px-3 py-1 text-xs", sub.current === v.key ? "bg-accent/15 font-medium text-fg" : "text-muted hover:bg-surface-2 hover:text-fg")}>
              {v.label}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}
