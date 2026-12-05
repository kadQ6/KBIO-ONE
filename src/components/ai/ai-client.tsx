"use client";
import { submitKeepingValues } from "@/lib/form";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Printer, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/feedback";
import { Input, Textarea } from "@/components/ui/field";
import {
  applyProposalAction, askAssistantAction, extractInboxAction, generateReportAction, saveAiSettingsAction, setReportStatusAction, summarizeReportAction,
  type AssistantResult,
} from "@/lib/actions/ai";
import type { ActionState } from "@/lib/actions/result";
import type { ActionProposal } from "@/lib/ai/features";
import { sourceHref, type SourceRef } from "@/lib/reporting/report";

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
const lbl = "block space-y-1 text-sm";

/** Texte avec citations [Sn] rendues en liens vers l'enregistrement source. */
export function CitedText({ text, sources }: { text: string; sources: SourceRef[] }) {
  const parts = text.split(/(\[S\d{1,4}\])/g);
  return (
    <div className="whitespace-pre-wrap text-sm leading-relaxed">
      {parts.map((p, i) => {
        const m = /^\[S(\d+)\]$/.exec(p);
        const s = m ? sources[Number(m[1]) - 1] : undefined;
        return s ? <Link key={i} href={sourceHref(s)} className="mx-0.5 rounded bg-surface-2 px-1 text-xs font-medium text-accent hover:underline" title={`${s.label} · ${s.date ?? ""}`}>{p.slice(1, -1)}</Link> : <span key={i}>{p}</span>;
      })}
    </div>
  );
}

export function SourceList({ sources }: { sources: SourceRef[] }) {
  const t = useTranslations();
  if (!sources.length) return null;
  return (
    <ol className="space-y-1 text-xs">
      {sources.map((s, i) => (
        <li key={`${s.kind}:${s.id}`}><span className="font-medium">S{i + 1}</span> · {t(`ai.kind.${s.kind}`)} · {s.date ?? t("ai.noDate")} ·{" "}
          <Link href={sourceHref(s)} className="text-accent hover:underline">{s.label || s.id}</Link></li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------------ Paramètres */
export function AiSettingsForm({ initial }: { initial: { data_consent: boolean; enabled: boolean; monthly_token_limit: number } }) {
  const t = useTranslations();
  const router = useRouter();
  const [state, action, pending] = useActionState(async (p: ActionState, f: FormData) => { const r = await saveAiSettingsAction(p, f); if (r?.ok) router.refresh(); return r; }, undefined);
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-4">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="data_consent" defaultChecked={initial.data_consent} className="mt-1" />
        <span><span className="font-medium">{t("ai.settings.consent")}</span><span className="block text-xs text-muted">{t("ai.settings.consentHint")}</span></span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="enabled" defaultChecked={initial.enabled} className="mt-1" />
        <span><span className="font-medium">{t("ai.settings.enabled")}</span><span className="block text-xs text-muted">{t("ai.settings.enabledHint")}</span></span>
      </label>
      <label className={lbl}><span>{t("ai.settings.limit")}</span>
        <Input name="monthly_token_limit" type="number" min={0} step={1000} defaultValue={initial.monthly_token_limit} className="max-w-xs" /></label>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>{t("common.save")}</Button>
        {state?.ok && <span role="status" className="text-sm text-muted">{t("common.saved")}</span>}
        {state?.error && <span role="alert" className="text-sm text-danger">{t(state.error)}</span>}
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ Assistant */
export function Assistant() {
  const t = useTranslations();
  const [pending, start] = useTransition();
  const [q, setQ] = useState("");
  const [res, setRes] = useState<AssistantResult | null>(null);
  const ask = (purpose: "assistant" | "briefing") => start(async () => { setRes(await askAssistantAction(q, purpose)); });
  return (
    <div className="space-y-4">
      <form onSubmit={(e) => { e.preventDefault(); ask("assistant"); }} className="space-y-2">
        <label className={lbl}><span>{t("ai.assistant.question")}</span>
          <Textarea id="ai-question" value={q} onChange={(e) => setQ(e.target.value)} rows={3} maxLength={2000} placeholder={t("ai.assistant.placeholder")} /></label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending || q.trim().length < 2}><Sparkles className="h-4 w-4" aria-hidden />{t("ai.assistant.ask")}</Button>
          <Button type="button" variant="outline" disabled={pending} onClick={() => ask("briefing")}>{t("ai.assistant.briefing")}</Button>
          {pending && <span role="status" className="self-center text-sm text-muted">{t("ai.assistant.thinking")}</span>}
        </div>
        <p className="text-xs text-muted">{t("ai.assistant.notice")}</p>
      </form>
      {res && !res.ok && <Alert tone="danger">{t(res.error)}</Alert>}
      {res && res.ok && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-4">
            <p className="mb-2 text-xs text-muted"><Badge tone="info">{t("ai.generated")}</Badge> {t("ai.verify")}</p>
            <CitedText text={res.text} sources={res.sources} />
            {res.invalidCitations.length > 0 && <p className="mt-2 text-xs text-warn">{t("ai.invalidCitations", { n: res.invalidCitations.length })}</p>}
          </div>
          {res.proposals.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold">{t("ai.proposals.title")}</h3>
              {res.proposals.map((p, i) => <ProposalCard key={i} p={p} />)}
            </div>
          )}
          <details open className="text-sm"><summary className="cursor-pointer font-medium">{t("ai.sources", { n: res.sources.length })}</summary>
            <div className="mt-2"><SourceList sources={res.sources} /></div></details>
        </div>
      )}
    </div>
  );
}

function ProposalCard({ p }: { p: ActionProposal }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  const rows: [string, string][] = [[t("fields.project_id"), p.project_code], [t("fields.title"), p.title], [t("fields.due_date"), p.due_date ?? "—"],
    [t("fields.priority"), t(`enums.priority.${p.priority}`)], [t("ai.proposals.reason"), p.reason || "—"]];
  return (
    <div className="rounded-lg border border-border p-3 text-sm">
      <p className="mb-2 text-xs text-muted">{t("ai.proposals.diff")}</p>
      <table className="w-full text-sm"><tbody>{rows.map(([k, v]) => (
        <tr key={k}><td className="w-40 py-0.5 text-muted">{k}</td><td className="py-0.5"><span className="text-muted line-through">∅</span> → <span className="rounded bg-ok/10 px-1">{v}</span></td></tr>
      ))}</tbody></table>
      <div className="mt-2 flex items-center gap-2">
        {state?.ok ? <span role="status" className="text-sm">{t("ai.proposals.created")} <Link className="text-accent hover:underline" href={`/projects/${p.project_id}?tab=actions`}>{p.project_code}</Link></span> : (
          <Button size="sm" disabled={pending} onClick={() => { if (confirm(t("ai.proposals.confirm", { title: p.title }))) run(() => applyProposalAction(p)); }}>{t("ai.proposals.apply")}</Button>
        )}
        {state?.error && <span role="alert" className="text-xs text-danger">{t(state.error)}</span>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Rapports */
export function GenerateReportForm({ projectId, start, end }: { projectId: string; start: string; end: string }) {
  const t = useTranslations();
  const router = useRouter();
  const [state, action, pending] = useActionState(async (p: ActionState, f: FormData) => {
    const r = await generateReportAction(p, f);
    if (r?.ok && r.data?.id) router.push(`/projects/${projectId}/reports/${r.data.id}`);
    return r;
  }, undefined);
  return (
    <form onSubmit={submitKeepingValues(action)} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="project_id" value={projectId} />
      <label className={lbl}><span>{t("reports.start")}</span><Input type="date" name="period_start" defaultValue={start} required /></label>
      <label className={lbl}><span>{t("reports.end")}</span><Input type="date" name="period_end" defaultValue={end} required /></label>
      <Button type="submit" disabled={pending}>{t("reports.generate")}</Button>
      {state?.error && <span role="alert" className="text-sm text-danger">{t(state.error)}</span>}
    </form>
  );
}

export function ReportButtons({ id, projectId, canEdit, draft, aiAvailable }: { id: string; projectId: string; canEdit: boolean; draft: boolean; aiAvailable: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const { pending, state, run } = useRun();
  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <Button variant="outline" size="sm" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden />{t("reports.print")}</Button>
      {canEdit && draft && aiAvailable && (
        <Button size="sm" variant="accent" disabled={pending} onClick={() => { if (confirm(t("reports.confirmAi"))) run(() => summarizeReportAction(id)); }}>
          <Sparkles className="h-4 w-4" aria-hidden />{pending ? t("ai.assistant.thinking") : t("reports.aiSummary")}</Button>
      )}
      {canEdit && draft && <Button size="sm" disabled={pending} onClick={() => { if (confirm(t("reports.confirmValidate"))) run(() => setReportStatusAction(id, "valider")); }}>{t("reports.validate")}</Button>}
      {canEdit && draft && <Button size="sm" variant="ghost" disabled={pending}
        onClick={() => { if (confirm(t("reports.confirmDelete"))) run(() => setReportStatusAction(id, "supprimer"), () => router.push(`/projects/${projectId}?tab=reporting`)); }}>{t("common.delete")}</Button>}
      {state?.error && <span role="alert" className="text-sm text-danger">{t(state.error)}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ Extraction */
export function ExtractButton({ id, again }: { id: string; again: boolean }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button size="sm" variant="accent" disabled={pending} onClick={() => { if (confirm(t("inbox.ai.confirm"))) run(() => extractInboxAction(id)); }}>
        <Sparkles className="h-4 w-4" aria-hidden />{pending ? t("ai.assistant.thinking") : again ? t("inbox.ai.again") : t("inbox.ai.extract")}</Button>
      {state?.error && <span role="alert" className="text-xs text-danger">{t(state.error)}</span>}
    </span>
  );
}
