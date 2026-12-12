"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronDown, LogOut, Plus, Search, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { logoutAction, setLocaleAction, setThemeAction, switchTenantAction } from "@/lib/actions/preferences";
import type { NewItem } from "@/lib/nav";

interface Props {
  user: { fullName: string; email: string; roleLabel: string; tenantId: string; tenantName: string };
  memberships: { tenantId: string; tenantName: string }[];
  newItems: NewItem[];
  newLabels: Record<string, string>;
}

function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, close]);
  return ref;
}

export function Topbar({ user, memberships, newItems, newLabels }: Props) {
  const t = useTranslations("shell");
  const locale = useLocale();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [, start] = useTransition();
  const searchRef = useRef<HTMLInputElement>(null);
  const newRef = useDismiss(newOpen, () => setNewOpen(false));
  const userRef = useDismiss(userOpen, () => setUserOpen(false));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); searchRef.current?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-surface/95 px-3 backdrop-blur md:px-6">
      <Link href="/today" className="shrink-0 md:hidden" aria-label="K’BIO ONE">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icon.svg" alt="" className="h-8 w-8" />
      </Link>
      <form role="search" className="relative flex-1 max-w-xl"
        onSubmit={(e) => { e.preventDefault(); if (q.trim()) router.push(`/search?q=${encodeURIComponent(q.trim())}`); }}>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} type="search" aria-label={t("searchLabel")}
          placeholder={`${t("search")}  ⌘K`}
          className="h-9 w-full rounded-md border border-border bg-bg pl-9 pr-3 text-sm placeholder:text-muted" />
      </form>

      {newItems.length > 0 && (
        <div className="relative" ref={newRef}>
          <Button variant="accent" size="md" onClick={() => setNewOpen((o) => !o)} aria-expanded={newOpen} aria-haspopup="menu">
            <Plus className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">{t("new")}</span>
          </Button>
          {newOpen && (
            <ul role="menu" className="absolute right-0 mt-1 w-56 rounded-md border border-border bg-surface p-1 shadow-lg">
              {newItems.map((i) => (
                <li key={i.href} role="none">
                  <Link role="menuitem" href={i.href} onClick={() => setNewOpen(false)} className="block rounded px-3 py-2 text-sm hover:bg-surface-2">
                    {newLabels[i.labelKey]}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="relative" ref={userRef}>
        <button type="button" onClick={() => setUserOpen((o) => !o)} aria-expanded={userOpen} aria-haspopup="menu"
          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-fg" aria-hidden>
            {user.fullName.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase()}
          </span>
          <span className="hidden text-left leading-tight lg:block">
            <span className="block font-medium">{user.fullName}</span>
            <span className="block text-xs text-muted">{user.tenantName} · {user.roleLabel}</span>
          </span>
          <ChevronDown className="h-4 w-4 text-muted" aria-hidden />
        </button>
        {userOpen && (
          <div role="menu" className="absolute right-0 mt-1 w-64 space-y-3 rounded-md border border-border bg-surface p-3 text-sm shadow-lg">
            <div>
              <p className="font-medium">{user.fullName}</p>
              <p className="text-xs text-muted">{user.email}</p>
            </div>
            {memberships.length > 1 && (
              <label className="block space-y-1">
                <span className="text-xs text-muted">{t("switchTenant")}</span>
                <select className="h-8 w-full rounded border border-border bg-surface px-2" value={user.tenantId}
                  onChange={(e) => start(() => switchTenantAction(e.target.value))}>
                  {memberships.map((m) => <option key={m.tenantId} value={m.tenantId}>{m.tenantName}</option>)}
                </select>
              </label>
            )}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted">{t("language")}</span>
              <div className="flex gap-1">
                {(["fr", "en"] as const).map((l) => (
                  <button key={l} type="button" onClick={() => start(() => setLocaleAction(l))} aria-pressed={locale === l}
                    className="rounded border border-border px-2 py-0.5 text-xs uppercase aria-pressed:bg-primary aria-pressed:text-primary-fg">{l}</button>
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted">{t("theme")}</span>
              <div className="flex gap-1">
                {(["light", "dark", "system"] as const).map((th) => (
                  <button key={th} type="button" onClick={() => start(() => setThemeAction(th))}
                    className="rounded border border-border px-2 py-0.5 text-xs">
                    {t(th === "light" ? "themeLight" : th === "dark" ? "themeDark" : "themeSystem")}
                  </button>
                ))}
              </div>
            </div>
            <Link href="/account/security" className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface-2" onClick={() => setUserOpen(false)}>
              <ShieldCheck className="h-4 w-4" aria-hidden />{t("security")}</Link>
            <form action={logoutAction}>
              <Button type="submit" variant="outline" size="sm" className="w-full"><LogOut className="h-4 w-4" aria-hidden />{t("logout")}</Button>
            </form>
          </div>
        )}
      </div>
    </header>
  );
}
