"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Bookmark, Star, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { deleteViewAction, saveViewAction, toggleFavoriteAction } from "@/lib/actions/favorites";
import type { ActionState } from "@/lib/actions/result";
import { normalizeViewQuery } from "@/lib/domain/saved-views";
import { cn } from "@/lib/utils";

export function FavoriteButton({ kind, id, initial }: { kind: "project" | "opportunity" | "equipment"; id: string; initial: boolean }) {
  const t = useTranslations("favorites");
  const router = useRouter();
  const [on, setOn] = useState(initial);
  const [pending, start] = useTransition();
  return (
    <button type="button" aria-pressed={on} disabled={pending} title={on ? t("remove") : t("add")}
      onClick={() => start(async () => { const r = await toggleFavoriteAction(kind, id); if (r?.ok) { setOn(r.data?.on === "true"); router.refresh(); } })}
      className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2 text-sm hover:bg-surface-2 disabled:opacity-50">
      <Star className={cn("h-4 w-4", on && "fill-current text-warn")} aria-hidden />
      <span>{on ? t("on") : t("add")}</span>
    </button>
  );
}

/** Vues enregistrées d'une liste : liens vers la requête mémorisée, enregistrement de la vue courante, suppression. */
export function SavedViews({ listKey, views, baseKeys = [] }: { listKey: string; views: { id: string; name: string; query: string }[]; baseKeys?: string[] }) {
  const t = useTranslations("views");
  const tc = useTranslations();
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [state, setState] = useState<ActionState>();
  const [pending, start] = useTransition();
  const current = normalizeViewQuery(params.toString());
  const hasFilter = [...new URLSearchParams(current).keys()].some((k) => !baseKeys.includes(k));
  const run = (fn: () => Promise<ActionState>) => start(async () => {
    const r = await fn(); setState(r);
    if (r?.ok) { setNaming(false); setName(""); router.refresh(); }
  });
  return (
    <div className="-mt-2 mb-4 flex flex-wrap items-center gap-2 text-sm" aria-label={t("title")} role="group">
      <Bookmark className="h-4 w-4 text-muted" aria-hidden /><span className="text-muted">{t("title")} :</span>
      {views.length === 0 && <span className="text-muted">{t("none")}</span>}
      {views.map((v) => (
        <span key={v.id} className={cn("inline-flex items-center rounded-full border border-border", v.query === current && "border-accent bg-accent/10")}>
          <Link href={`${pathname}?${v.query}`} className="px-2.5 py-0.5 hover:underline" aria-current={v.query === current ? "true" : undefined}>{v.name}</Link>
          <button type="button" aria-label={t("delete", { name: v.name })} disabled={pending}
            onClick={() => { if (confirm(t("confirmDelete", { name: v.name }))) run(() => deleteViewAction(v.id)); }}
            className="rounded-full p-0.5 pr-1.5 text-muted hover:text-danger"><X className="h-3.5 w-3.5" aria-hidden /></button>
        </span>
      ))}
      {naming ? (
        <form className="inline-flex items-center gap-1" onSubmit={(e) => { e.preventDefault();
          const f = new FormData(); f.set("list_key", listKey); f.set("name", name); f.set("query", current);
          run(() => saveViewAction(undefined, f)); }}>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required aria-label={t("name")} placeholder={t("name")}
            className="h-8 w-44 rounded-md border border-border bg-surface px-2 text-sm" />
          <Button type="submit" size="sm" disabled={pending}>{t("save")}</Button>
          <Button size="sm" variant="ghost" onClick={() => setNaming(false)}>{tc("common.cancel")}</Button>
        </form>
      ) : (
        <Button size="sm" variant="ghost" disabled={!hasFilter} title={hasFilter ? undefined : t("emptyHint")} onClick={() => setNaming(true)}>{t("saveCurrent")}</Button>
      )}
      {state?.error && <span role="alert" className="text-danger">{tc(state.error)}</span>}
    </div>
  );
}
