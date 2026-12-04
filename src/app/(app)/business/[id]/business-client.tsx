"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Check, Copy, FileUp, Trash2, Wand2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import {
  addQuoteToProposalAction, autoMatchAction, changeOpportunityStageAction, commitQuoteImportAction, convertOpportunityAction, manualMatchAction,
  markProposalSentAction, newProposalVersionAction, previewQuoteImportAction, setMatchStatusAction, validateProposalAction, type ImportState,
} from "@/lib/actions/business";
import { deleteRecordAction } from "@/lib/actions/records";
import type { ActionState } from "@/lib/actions/result";
import { OPP_TRANSITIONS, stageReasonRequired } from "@/lib/domain/business";
import type { OppStage } from "@/lib/domain/enums";
import { COLUMN_KEYS, type Mapping } from "@/lib/import/quote-sheet";
import type { RecordKind } from "@/lib/records/defs";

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

function ErrorText({ state }: { state: ActionState }) {
  const t = useTranslations();
  return state?.error ? <span role="alert" className="text-xs text-danger">{t(state.error)}</span> : null;
}

export function StageChanger({ id, stage }: { id: string; stage: OppStage }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<OppStage | "">("");
  const [reason, setReason] = useState("");
  const { pending, state, run } = useRun();
  const next = OPP_TRANSITIONS[stage];
  if (next.length === 0) return null;
  const needReason = target !== "" && stageReasonRequired(stage, target);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{t("business.changeStage")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("business.changeStage")}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (target) run(() => changeOpportunityStageAction(id, target, reason), () => setOpen(false)); }}>
          {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
          {stage === "go_nogo" && <Alert tone="info">{t("business.goNoGoHint")}</Alert>}
          <Field label={`${t("fields.stage")} *`} htmlFor="stage-target">
            <Select id="stage-target" required value={target} onChange={(e) => setTarget(e.target.value as OppStage)}>
              <option value="">—</option>
              {next.map((s) => <option key={s} value={s}>{stage === "go_nogo" && s !== "abandonne" ? `Go → ${t(`enums.oppStage.${s}`)}` : stage === "go_nogo" ? `No-Go → ${t(`enums.oppStage.${s}`)}` : t(`enums.oppStage.${s}`)}</option>)}
            </Select>
          </Field>
          <Field label={`${t("business.reason")}${needReason ? " *" : ""}`} htmlFor="stage-reason">
            <Textarea id="stage-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} required={needReason} rows={3} />
          </Field>
          <Button type="submit" disabled={pending || !target || (needReason && !reason.trim())}>{t("common.save")}</Button>
        </form>
      </SidePanel>
    </>
  );
}

export function ConvertButton({ id }: { id: string }) {
  const t = useTranslations();
  const router = useRouter();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-col items-end">
      <Button size="sm" variant="accent" disabled={pending}
        onClick={() => run(() => convertOpportunityAction(id), (r) => router.push(`/projects/${r?.data?.projectId}`))}>{t("business.convert")}</Button>
      <ErrorText state={state} />
    </span>
  );
}

export function DeleteButton({ kind, id, label }: { kind: RecordKind; id: string; label?: string }) {
  const t = useTranslations();
  const [confirm, setConfirm] = useState(false);
  const { pending, state, run } = useRun();
  if (!confirm) {
    return <Button size="sm" variant="ghost" aria-label={label ?? t("common.delete")} title={label ?? t("common.delete")} onClick={() => setConfirm(true)}><Trash2 className="h-4 w-4" aria-hidden /></Button>;
  }
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="danger" disabled={pending} onClick={() => run(() => deleteRecordAction(kind, id))}>{t("common.confirmDelete")}</Button>
      <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
      <ErrorText state={state} />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Import de devis : dépôt → aperçu (correspondance modifiable, lignes excluables) → création
// ---------------------------------------------------------------------------
export function QuoteImport({ opportunityId, rfqId, suppliers, defaultCurrency }: {
  opportunityId: string; rfqId: string; suppliers: { value: string; label: string }[]; defaultCurrency: string;
}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [pState, preview, previewing] = useActionState<ImportState, FormData>(previewQuoteImportAction, undefined);
  const p = pState?.preview;
  const ctx = { opportunityId, rfqId };
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}><FileUp className="h-4 w-4" aria-hidden />{t("business.import.button")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("business.import.title")}>
        <div className="space-y-4">
          <form action={preview} className="space-y-3">
            <CtxFields {...ctx} />
            <p className="text-sm text-muted">{t("business.import.hint")}</p>
            <Input type="file" name="file" accept=".xlsx,.csv,.txt,.pdf" required aria-label={t("business.import.file")} />
            <Button type="submit" size="sm" disabled={previewing}>{previewing ? t("common.loading") : t("business.import.analyze")}</Button>
            {pState?.error && <Alert tone="danger">{t(pState.error)}</Alert>}
          </form>
          {p && <ImportPreviewPanel key={`${p.documentId}-${p.headerRow}-${JSON.stringify(p.mapping)}`} p={p} {...ctx} preview={preview} previewing={previewing}
            suppliers={suppliers} defaultCurrency={defaultCurrency} onDone={() => setOpen(false)} />}
        </div>
      </SidePanel>
    </>
  );
}

function CtxFields({ opportunityId, rfqId }: { opportunityId: string; rfqId: string }) {
  return <><input type="hidden" name="opportunity_id" value={opportunityId} /><input type="hidden" name="rfq_id" value={rfqId} /></>;
}

/** Aperçu : correspondance de colonnes modifiable, lignes excluables, puis création du devis. */
function ImportPreviewPanel({ p, opportunityId, rfqId, preview, previewing, suppliers, defaultCurrency, onDone }: {
  p: NonNullable<NonNullable<ImportState>["preview"]>; opportunityId: string; rfqId: string; preview: (f: FormData) => void; previewing: boolean;
  suppliers: { value: string; label: string }[]; defaultCurrency: string; onDone: () => void;
}) {
  const t = useTranslations();
  const router = useRouter();
  const [mapping, setMapping] = useState<Mapping>(p.mapping);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [cState, commit, committing] = useActionState<ActionState, FormData>(async (prev, form) => {
    const r = await commitQuoteImportAction(prev, form);
    if (r?.ok) { onDone(); router.refresh(); }
    return r;
  }, undefined);
  const ctx = { opportunityId, rfqId };
  return (
    <div className="space-y-3 border-t border-border pt-3">
      <p className="text-sm"><span className="font-medium">{p.filename}</span> · <a href={`/api/documents/${p.documentId}`} className="text-accent hover:underline">{t("business.import.original")}</a></p>
      {p.alreadyImported && <Alert tone="warn">{t("business.import.already")}</Alert>}
      {p.kind === "pdf" && <Alert tone="info">{t("business.import.pdfManual")}</Alert>}
      {p.kind !== "pdf" && p.headerRow === null && <Alert tone="warn">{t("business.import.noHeader")}</Alert>}

      {p.kind !== "pdf" && p.headerRow !== null && (
        <form action={preview} className="space-y-2">
          <CtxFields {...ctx} />
          <input type="hidden" name="document_id" value={p.documentId} />
          <input type="hidden" name="header_row" value={p.headerRow} />
          <input type="hidden" name="mapping" value={JSON.stringify(mapping)} />
          <p className="text-xs text-muted">{t("business.import.mapping", { row: p.headerRow })}</p>
          <div className="grid grid-cols-2 gap-2">
            {COLUMN_KEYS.map((k) => (
              <label key={k} className="space-y-0.5 text-xs">
                <span>{t(`business.import.col.${k}`)}</span>
                <Select className="h-8" value={mapping[k] ?? ""} onChange={(e) => setMapping({ ...mapping, [k]: e.target.value === "" ? undefined : Number(e.target.value) })}>
                  <option value="">—</option>
                  {p.headers.map((h, i) => <option key={i} value={i}>{h || `#${i + 1}`}</option>)}
                </Select>
              </label>
            ))}
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={previewing}>{t("business.import.reanalyze")}</Button>
        </form>
      )}

      {p.lines.length > 0 && (
        <div className="max-h-72 overflow-auto rounded border border-border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-surface-2 text-left"><tr>
              <th className="px-2 py-1">{t("business.import.keep")}</th><th className="px-2 py-1">{t("business.import.row")}</th>
              <th className="px-2 py-1">{t("fields.designation")}</th><th className="px-2 py-1 text-right">{t("fields.quantity")}</th>
              <th className="px-2 py-1 text-right">{t("fields.unit_price")}</th><th className="px-2 py-1">{t("business.confidence")}</th>
            </tr></thead>
            <tbody>
              {p.lines.map((l) => (
                <tr key={l.source_row} className="border-t border-border align-top">
                  <td className="px-2 py-1"><input type="checkbox" aria-label={`${t("business.import.keep")} ${l.source_row}`} checked={!excluded.has(l.source_row)}
                    onChange={(e) => { const s = new Set(excluded); if (e.target.checked) s.delete(l.source_row); else s.add(l.source_row); setExcluded(s); }} /></td>
                  <td className="px-2 py-1 text-muted">{l.source_row}</td>
                  <td className="px-2 py-1">{l.reference && <span className="font-mono">{l.reference} · </span>}{l.designation}
                    {l.is_option && <Badge tone="info">{t("fields.is_option")}</Badge>}
                    {l.warnings.map((w) => <span key={w} className="block text-warn">{t(`business.import.warn.${w}`)}</span>)}</td>
                  <td className="px-2 py-1 text-right">{l.quantity}</td>
                  <td className="px-2 py-1 text-right">{l.unit_price}</td>
                  <td className="px-2 py-1"><Badge tone={l.confidence >= 0.8 ? "ok" : l.confidence >= 0.6 ? "warn" : "danger"}>{Math.round(l.confidence * 100)} %</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!p.alreadyImported && (p.kind === "pdf" || p.lines.length > 0) && (
        <form action={commit} className="grid grid-cols-2 gap-3 border-t border-border pt-3">
          <CtxFields {...ctx} />
          <input type="hidden" name="document_id" value={p.documentId} />
          {p.headerRow !== null && <input type="hidden" name="header_row" value={p.headerRow} />}
          <input type="hidden" name="mapping" value={JSON.stringify(mapping)} />
          {[...excluded].map((r) => <input key={r} type="hidden" name="exclude" value={r} />)}
          <Field label={`${t("fields.supplier_org_id")} *`} htmlFor="imp-sup" className="col-span-2">
            <Select id="imp-sup" name="supplier_org_id" required>
              <option value="">—</option>
              {suppliers.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </Select>
          </Field>
          <Field label={t("fields.reference")} htmlFor="imp-ref"><Input id="imp-ref" name="reference" /></Field>
          <Field label={`${t("fields.currency")} *`} htmlFor="imp-cur"><Input id="imp-cur" name="currency" required maxLength={3} defaultValue={defaultCurrency} /></Field>
          <Field label={`${t("business.fxTo", { currency: defaultCurrency })} *`} htmlFor="imp-fx"><Input id="imp-fx" name="fx_rate" required defaultValue="1" /></Field>
          <Field label={t("fields.fx_date")} htmlFor="imp-fxd"><Input id="imp-fxd" name="fx_date" type="date" /></Field>
          <Field label={t("fields.fx_source")} htmlFor="imp-fxs" className="col-span-2"><Input id="imp-fxs" name="fx_source" /></Field>
          {cState?.error && <Alert tone="danger" className="col-span-2">{t(cState.error)}</Alert>}
          <div className="col-span-2 flex justify-end">
            <Button type="submit" disabled={committing}>{committing ? t("common.loading") : t("business.import.create", { count: p.lines.length - excluded.size })}</Button>
          </div>
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Comparateur
// ---------------------------------------------------------------------------
export function AutoMatchButton({ rfqId }: { rfqId: string }) {
  const t = useTranslations();
  const [msg, setMsg] = useState<string | null>(null);
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => autoMatchAction(rfqId), (r) => setMsg(t("business.autoMatchDone", { count: Number(r?.data?.created ?? 0) })))}>
        <Wand2 className="h-4 w-4" aria-hidden />{t("business.autoMatch")}
      </Button>
      {msg && <span role="status" className="text-xs text-muted">{msg}</span>}
      <ErrorText state={state} />
    </span>
  );
}

export function MatchDecision({ matchId }: { matchId: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex items-center gap-0.5">
      <Button size="sm" variant="ghost" className="h-6 px-1.5" disabled={pending} title={t("business.validateMatch")} aria-label={t("business.validateMatch")}
        onClick={() => run(() => setMatchStatusAction(matchId, "valide"))}><Check className="h-3.5 w-3.5 text-ok" aria-hidden /></Button>
      <Button size="sm" variant="ghost" className="h-6 px-1.5" disabled={pending} title={t("business.rejectMatch")} aria-label={t("business.rejectMatch")}
        onClick={() => run(() => setMatchStatusAction(matchId, "rejete"))}><X className="h-3.5 w-3.5 text-danger" aria-hidden /></Button>
      <ErrorText state={state} />
    </span>
  );
}

export function ManualMatch({ quoteLineId, requirements }: { quoteLineId: string; requirements: { value: string; label: string }[] }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-col">
      <Select className="h-8 w-56 py-1 text-xs" aria-label={t("business.attachTo")} disabled={pending} defaultValue=""
        onChange={(e) => e.target.value && run(() => manualMatchAction(e.target.value, quoteLineId))}>
        <option value="">{t("business.attachTo")}…</option>
        {requirements.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
      </Select>
      <ErrorText state={state} />
    </span>
  );
}

export function CopyDraft({ text, label }: { text: string; label: string }) {
  const t = useTranslations();
  const [copied, setCopied] = useState(false);
  return (
    <details className="rounded border border-border">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{label}</summary>
      <div className="space-y-2 p-3">
        <Textarea readOnly value={text} rows={14} className="font-mono text-xs" aria-label={label} />
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(text).then(() => setCopied(true))}>
            <Copy className="h-4 w-4" aria-hidden />{copied ? t("business.copied") : t("business.copy")}
          </Button>
          <span className="text-xs text-muted">{t("business.draftNotSent")}</span>
        </div>
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------
// Offres
// ---------------------------------------------------------------------------
export function NewVersionButton({ opportunityId, fromVersionId, label }: { opportunityId: string; fromVersionId: string | null; label: string }) {
  const router = useRouter();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-col">
      <Button size="sm" variant={fromVersionId ? "outline" : "primary"} disabled={pending}
        onClick={() => run(() => newProposalVersionAction(opportunityId, fromVersionId), (r) => router.push(`/business/${opportunityId}?tab=offre&v=${r?.data?.id}`))}>{label}</Button>
      <ErrorText state={state} />
    </span>
  );
}

export function ProposalStatusButtons({ versionId, status, canValidate }: { versionId: string; status: string; canValidate: boolean }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {status === "brouillon" && canValidate && <Button size="sm" variant="accent" disabled={pending} onClick={() => run(() => validateProposalAction(versionId))}>{t("business.validateVersion")}</Button>}
      {status === "brouillon" && !canValidate && <span className="text-xs text-muted">{t("business.validateByDirection")}</span>}
      {status === "validee" && <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => markProposalSentAction(versionId))}>{t("business.markSent")}</Button>}
      <ErrorText state={state} />
    </span>
  );
}

export function AddQuoteToProposal({ versionId, quotes }: { versionId: string; quotes: { value: string; label: string }[] }) {
  const t = useTranslations();
  const [quote, setQuote] = useState("");
  const [margin, setMargin] = useState("");
  const { pending, state, run } = useRun();
  if (quotes.length === 0) return null;
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (quote && margin) run(() => addQuoteToProposalAction(versionId, quote, margin), () => setQuote("")); }}>
      <Field label={t("business.fromQuote")} htmlFor="aq-quote">
        <Select id="aq-quote" className="w-64" value={quote} onChange={(e) => setQuote(e.target.value)} required>
          <option value="">—</option>
          {quotes.map((q) => <option key={q.value} value={q.value}>{q.label}</option>)}
        </Select>
      </Field>
      <Field label={`${t("fields.margin_pct")} *`} htmlFor="aq-margin">
        <Input id="aq-margin" className="w-24" value={margin} onChange={(e) => setMargin(e.target.value)} required inputMode="decimal" />
      </Field>
      <Button type="submit" size="sm" variant="outline" disabled={pending || !quote || !margin}>{t("business.addQuote")}</Button>
      <ErrorText state={state} />
    </form>
  );
}

export function TabLink({ href, current, children }: { href: string; current: boolean; children: React.ReactNode }) {
  return (
    <Link href={href} aria-current={current ? "page" : undefined}
      className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${current ? "border-accent font-medium" : "border-transparent text-muted hover:border-border hover:text-fg"}`}>
      {children}
    </Link>
  );
}
