"use client";
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Crosshair } from "lucide-react";
import { ActionError, useRun } from "@/components/actions/use-run";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import { clearScopeAction, loadScopeOptionsAction, setScopeAction } from "@/lib/actions/scope";
import { SCOPE_DIMS, SCOPE_PERIODS, type Scope, type ScopeDim } from "@/lib/domain/scope";

type Options = Awaited<ReturnType<typeof loadScopeOptionsAction>>;

/** Bandeau permanent du périmètre de travail : valeurs courantes, modification dans un panneau latéral. */
export function ScopeBar({ scope, labels }: { scope: Scope; labels: Partial<Record<ScopeDim, string>> }) {
  const t = useTranslations("scope");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState<Options | null>(null);
  const [state, action, pending] = useActionState(async (prev: Awaited<ReturnType<typeof setScopeAction>>, fd: FormData) => {
    const r = await setScopeAction(prev, fd);
    if (r?.ok) { setOpen(false); router.refresh(); }
    return r;
  }, undefined);
  const clear = useRun();
  // Indication honnête : la page affichée applique-t-elle le périmètre ? (repère posé par ScopeNote)
  const [here, setHere] = useState<boolean | null>(null);
  useEffect(() => {
    const main = document.getElementById("main");
    if (!main) return;
    const check = () => setHere(Boolean(main.querySelector("[data-scope-applied]")));
    const mo = new MutationObserver(check);
    mo.observe(main, { childList: true, subtree: true });
    const raf = requestAnimationFrame(check);
    return () => { mo.disconnect(); cancelAnimationFrame(raf); };
  }, []);
  useEffect(() => { if (open && !opts) void loadScopeOptionsAction().then(setOpts); }, [open, opts]);
  const set = SCOPE_DIMS.filter((d) => scope[d]);
  const label = (d: ScopeDim) => (d === "period" ? t(`periods.${scope.period}`) : labels[d] ?? scope[d]);
  return (
    <div id="perimetre" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-surface-2 px-4 py-1.5 text-xs md:px-8" data-scope={set.length ? "actif" : "vide"}>
      <Crosshair className="h-3.5 w-3.5 text-muted" aria-hidden />
      <span className="font-medium">{t("label")}</span>
      {set.length === 0 ? <span className="text-muted">{t("none")}</span> : set.map((d) => (
        <span key={d} data-dim={d} className="rounded bg-surface px-1.5 py-0.5"><span className="text-muted">{t(`dims.${d}`)} : </span>{label(d)}</span>
      ))}
      {set.length > 0 && here !== null && (
        <span data-scope-here={here ? "oui" : "non"} className={here ? "text-fg" : "text-muted"}>· {here ? t("appliedOnPage") : t("notAppliedOnPage")}</span>
      )}
      <span className="ml-auto flex items-center gap-2">
        <button type="button" className="text-accent hover:underline" onClick={() => setOpen(true)}>{set.length ? t("edit") : t("define")}</button>
        {set.length > 0 && <button type="button" className="text-muted hover:underline" disabled={clear.pending} onClick={() => clear.run(() => clearScopeAction())}>{t("clear")}</button>}
      </span>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("panelTitle")}>
        <p className="mb-4 text-sm text-muted">{t("panelHelp")}</p>
        {!opts ? <p className="text-sm text-muted">{t("loading")}</p> : (
          <form action={action} className="space-y-4">
            <label className="block text-sm"><span className="mb-1 block font-medium">{t("dims.entity")}</span>
              <Select id="scope-entity" name="entity" defaultValue={scope.entity ?? ""}>
                <option value="">{t("all")}</option>
                {opts.entities.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select></label>
            <label className="block text-sm"><span className="mb-1 block font-medium">{t("dims.country")}</span>
              <Select id="scope-country" name="country" defaultValue={scope.country ?? ""}>
                <option value="">{t("all")}</option>
                {opts.countries.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select></label>
            <label className="block text-sm"><span className="mb-1 block font-medium">{t("dims.project")}</span>
              <Select id="scope-project" name="project" defaultValue={scope.project ?? ""}>
                <option value="">{t("all")}</option>
                {opts.projects.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select></label>
            <label className="block text-sm"><span className="mb-1 block font-medium">{t("dims.period")}</span>
              <Select id="scope-period" name="period" defaultValue={scope.period ?? ""}>
                <option value="">{t("allTime")}</option>
                {SCOPE_PERIODS.map((p) => <option key={p} value={p}>{t(`periods.${p}`)}</option>)}
              </Select></label>
            <ActionError state={state} block />
            <Button type="submit" disabled={pending}>{t("save")}</Button>
          </form>
        )}
      </SidePanel>
    </div>
  );
}

/** Mention sur une liste : dimensions du périmètre effectivement appliquées ici (un filtre de la page les remplace). */
export function ScopeNote({ applied }: { applied: { dim: ScopeDim; label: string }[] }) {
  const t = useTranslations("scope");
  if (applied.length === 0) return null;
  return (
    <p className="mb-2 flex flex-wrap items-center gap-1 text-xs text-muted" data-scope-applied={applied.map((a) => a.dim).join(",")}>
      <Crosshair className="h-3.5 w-3.5" aria-hidden />{t("appliedHere")}
      {applied.map((a) => <span key={a.dim} className="rounded bg-surface-2 px-1.5 py-0.5 text-fg">{t(`dims.${a.dim}`)} : {a.dim === "period" ? t(`periods.${a.label}`) : a.label}</span>)}
    </p>
  );
}
