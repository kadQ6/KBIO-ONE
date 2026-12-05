"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Select, Textarea } from "@/components/ui/field";
import type { Option } from "@/components/records/record-form";
import { deleteGmaoRowAction, interventionFromWorkOrderAction, setProjectSiteAction, setWorkOrderStatusAction } from "@/lib/actions/gmao";
import type { ActionState } from "@/lib/actions/result";
import { WO_TRANSITIONS, type WoStatus } from "@/lib/domain/gmao";

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [state, setState] = useState<ActionState>();
  const run = (fn: () => Promise<ActionState>, after?: (r: ActionState) => void) => start(async () => {
    const r = await fn();
    setState(r);
    if (r?.ok) { after?.(r); router.refresh(); }
  });
  return { pending, state, run };
}

function Err({ state }: { state: ActionState }) {
  const t = useTranslations();
  return state?.error ? <span className="text-xs text-danger" role="alert">{t(state.error)}</span> : null;
}

/** Actions d'une demande / OT : transitions autorisées ; résolution et rejet demandent un texte ; création de l'intervention. */
export function WorkOrderActions({ id, status, hasIntervention }: { id: string; status: WoStatus; hasIntervention: boolean }) {
  const t = useTranslations("gmao.wo");
  const router = useRouter();
  const { pending, state, run } = useRun();
  const [ask, setAsk] = useState<"resolu" | "rejete" | null>(null);
  const [text, setText] = useState("");
  const next = WO_TRANSITIONS[status];
  if (ask) {
    const label = t(ask === "resolu" ? "resolution" : "rejectReason");
    return (
      <form className="flex min-w-64 flex-col gap-1" onSubmit={(e) => { e.preventDefault(); run(() => setWorkOrderStatusAction(id, ask, text), () => { setAsk(null); setText(""); }); }}>
        <Textarea rows={2} required value={text} onChange={(e) => setText(e.target.value)} aria-label={label} placeholder={label} />
        <span className="flex gap-1">
          <Button type="submit" size="sm" variant="outline" disabled={pending || !text.trim()}>{t(`to.${ask}`)}</Button>
          <Button size="sm" variant="ghost" onClick={() => setAsk(null)}>{t("cancel")}</Button>
        </span>
        <Err state={state} />
      </form>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1">
      {!hasIntervention && ["demande", "planifie", "en_cours"].includes(status) && (
        <Button size="sm" variant="outline" disabled={pending}
          onClick={() => run(() => interventionFromWorkOrderAction(id), (r) => { if (r?.data?.id) router.push(`/biomedical/interventions/${r.data.id}`); })}>{t("createItv")}</Button>
      )}
      {next.map((s) => (
        <Button key={s} size="sm" variant="ghost" disabled={pending}
          onClick={() => (s === "resolu" || s === "rejete" ? setAsk(s) : run(() => setWorkOrderStatusAction(id, s)))}>{t(`to.${s}`)}</Button>
      ))}
      <Err state={state} />
    </span>
  );
}

export function GmaoDelete({ kind, id }: { kind: "budget" | "cost"; id: string }) {
  const t = useTranslations("common");
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      <button type="button" disabled={pending} aria-label={t("delete")} title={t("delete")}
        onClick={() => { if (confirm(t("confirmDelete"))) run(() => deleteGmaoRowAction(kind, id)); }}
        className="rounded px-1.5 text-muted hover:bg-danger/10 hover:text-danger">×</button>
      <Err state={state} />
    </span>
  );
}

export function ProjectSiteLink({ projectId, sites }: { projectId: string; sites: Option[] }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const [site, setSite] = useState("");
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (site) run(() => setProjectSiteAction(projectId, site, true), () => setSite("")); }}>
      <Select className="h-8 w-56" value={site} onChange={(e) => setSite(e.target.value)} aria-label={t("gmao.sites.add")}>
        <option value="">{t("gmao.sites.choose")}</option>
        {sites.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </Select>
      <Button type="submit" size="sm" variant="outline" disabled={pending || !site}>{t("gmao.sites.add")}</Button>
      <Err state={state} />
    </form>
  );
}

export function ProjectSiteUnlink({ projectId, siteId }: { projectId: string; siteId: string }) {
  const t = useTranslations("common");
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => setProjectSiteAction(projectId, siteId, false))}>{t("remove")}</Button>
      <Err state={state} />
    </span>
  );
}
