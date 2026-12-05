import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { Search } from "lucide-react";
import { SavedViews } from "@/components/favorites/favorites-client";
import { Button } from "@/components/ui/button";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { loadSavedViews } from "@/lib/queries/favorites";
import { PersistFilters } from "./persist-filters";

export interface FilterSelect { name: string; label: string; value?: string; options: { value: string; label: string }[] }

/** Barre de filtres en GET (URL partageable, retour arrière natif) avec persistance locale et vues enregistrées (par utilisateur). */
export async function FilterBar({ action, q, selects = [], hidden = {}, persistKey, children }: {
  action: string; q?: string; selects?: FilterSelect[]; hidden?: Record<string, string>; persistKey: string; children?: ReactNode;
}) {
  const t = await getTranslations("common");
  const listKey = persistKey.toLowerCase().replace(/[^a-z0-9.-]/g, "-").slice(0, 60);
  const views = await dbAsCurrentUser((tx) => loadSavedViews(tx, listKey));
  return (
    <>
    <form key={JSON.stringify([q ?? "", ...selects.map((s) => s.value ?? "")])} action={action} method="get" className="mb-4 flex flex-wrap items-end gap-2" role="search">
      <PersistFilters storageKey={persistKey} />
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className="relative min-w-48 flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <input name="q" defaultValue={q} type="search" aria-label={t("search")} placeholder={t("search")}
          className="h-9 w-full rounded-md border border-border bg-surface pl-9 pr-3 text-sm" />
      </div>
      {selects.map((s) => (
        <select key={s.name} name={s.name} defaultValue={s.value ?? ""} aria-label={s.label}
          className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
          <option value="">{s.label} : {t("all")}</option>
          {s.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ))}
      {children}
      <Button type="submit" variant="outline">{t("apply")}</Button>
      <a href={`${action}?reset=1${Object.entries(hidden).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join("")}`} className="h-9 px-2 text-sm leading-9 text-muted hover:underline">{t("reset")}</a>
    </form>
    <SavedViews listKey={listKey} views={[...views]} baseKeys={Object.keys(hidden)} />
    </>
  );
}
