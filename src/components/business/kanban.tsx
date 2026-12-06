"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import { changeOpportunityStageAction } from "@/lib/actions/business";
import type { ActionState } from "@/lib/actions/result";
import { OPPORTUNITY_TRANSITIONS, STAGES_REQUIRING_REASON, type OpportunityStage } from "@/lib/domain/business";
import { cn } from "@/lib/utils";

export interface KanbanCard {
  id: string; title: string; stage: OpportunityStage; currency: string; amount: number | null; probability: number | null;
  client: string | null; entity: string; nextAction: string | null; nextDate: string | null; goDecision: string | null;
}

export interface WonCard { id: string; title: string; currency: string; amount: number | null; client: string | null; entity: string; projectId: string | null; projectCode: string | null }

/** Pipeline commercial en colonnes : glisser une carte vers une étape autorisée, ou « Changer d'étape » au clavier. */
export function OpportunityKanban({ stages, cards, won = [], today, canEdit }: { stages: OpportunityStage[]; cards: KanbanCard[]; won?: WonCard[]; today: string; canEdit: boolean }) {
  const t = useTranslations();
  const fmt = useFormatter();
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<OpportunityStage | null>(null);
  const [move, setMove] = useState<{ card: KanbanCard; target: OpportunityStage | "" } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const money = (v: number, ccy: string) => fmt.number(v, { style: "currency", currency: ccy, maximumFractionDigits: 0 });
  const days = (iso: string) => Math.round((Date.parse(iso) - Date.parse(today)) / 86_400_000);

  const drop = (target: OpportunityStage) => {
    const card = cards.find((c) => c.id === dragId);
    setDragId(null); setOver(null);
    if (!card || card.stage === target) return;
    if (!OPPORTUNITY_TRANSITIONS[card.stage].includes(target)) {
      setNotice(t("business.kanban.notAllowed", { from: t(`enums.opportunityStage.${card.stage}`), to: t(`enums.opportunityStage.${target}`) }));
      return;
    }
    setNotice(null);
    setMove({ card, target });
  };

  return (
    <>
      {notice && <Alert tone="warn" className="mb-3">{notice}</Alert>}
      <div className="overflow-x-auto pb-2" tabIndex={0} aria-label={t("business.pipeline")}>
        <div className="grid min-w-[1100px] auto-cols-[minmax(220px,1fr)] grid-flow-col gap-3">
          {stages.map((s) => {
            const col = cards.filter((c) => c.stage === s);
            const weighted = new Map<string, number>();
            for (const c of col) if (c.amount !== null) weighted.set(c.currency, (weighted.get(c.currency) ?? 0) + c.amount * (c.probability ?? 0) / 100);
            const allowed = dragId ? OPPORTUNITY_TRANSITIONS[cards.find((c) => c.id === dragId)?.stage ?? s].includes(s) : false;
            return (
              <section key={s} aria-label={t(`enums.opportunityStage.${s}`)}
                onDragOver={(e) => { if (canEdit && dragId) { e.preventDefault(); setOver(s); } }}
                onDragLeave={() => setOver((o) => (o === s ? null : o))}
                onDrop={(e) => { e.preventDefault(); drop(s); }}
                className={cn("flex flex-col gap-2 rounded-lg bg-surface-2 p-3 transition-colors",
                  over === s && (allowed ? "ring-2 ring-accent" : "ring-2 ring-danger/60"))}>
                <header className="flex items-baseline justify-between gap-2 text-sm font-semibold">
                  <span>{t(`enums.opportunityStage.${s}`)} <span className="font-normal text-muted">{col.length}</span></span>
                </header>
                {weighted.size > 0 && (
                  <p className="-mt-1 text-xs text-muted">{t("business.weighted")} {[...weighted].map(([ccy, v]) => money(v, ccy)).join(" · ")}</p>
                )}
                {col.length === 0 && <p className="rounded-md border border-dashed border-border px-2 py-4 text-center text-xs text-muted">{canEdit ? t("business.kanban.dropHere") : t("business.kanban.emptyColumn")}</p>}
                {col.map((c) => {
                  const due = c.nextDate ? days(c.nextDate) : null;
                  return (
                    <article key={c.id} draggable={canEdit} onDragStart={(e) => { setDragId(c.id); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => { setDragId(null); setOver(null); }}
                      className={cn("space-y-2 rounded-lg border border-border bg-surface p-3 text-sm", canEdit && "cursor-grab", dragId === c.id && "opacity-60 shadow-lg")}>
                      <Link href={`/business/opportunities/${c.id}`} className="block font-medium hover:underline">{c.title}</Link>
                      <div className="flex items-center justify-between gap-2 text-xs text-muted">
                        <span className="truncate">{[c.client, c.entity].filter(Boolean).join(" · ")}</span>
                        {c.amount !== null && <span className="whitespace-nowrap font-semibold text-fg">{money(c.amount, c.currency)}</span>}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        {c.nextDate && due !== null
                          ? <Badge tone={due < 0 ? "danger" : due <= 7 ? "warn" : "neutral"}>{due < 0 ? t("business.kanban.nextLate", { days: -due }) : t("business.kanban.nextIn", { days: due })}</Badge>
                          : <span className="text-muted">{t("business.kanban.noNext")}</span>}
                        {c.probability !== null && <span className="text-muted">{c.probability} %</span>}
                      </div>
                      {canEdit && OPPORTUNITY_TRANSITIONS[c.stage].length > 0 && (
                        <Button size="sm" variant="ghost" className="-ml-2" onClick={() => setMove({ card: c, target: "" })}>{t("business.changeStage")}</Button>
                      )}
                    </article>
                  );
                })}
              </section>
            );
          })}
          <section aria-label={t("enums.opportunityStage.gagne")} className="flex flex-col gap-2 rounded-lg bg-surface-2 p-3">
            <header className="flex items-baseline justify-between gap-2 text-sm font-semibold">
              <span>{t("enums.opportunityStage.gagne")} <span className="font-normal text-muted">{won.length}</span></span>
            </header>
            <p className="-mt-1 text-xs text-muted">{t("business.kanban.wonHint")}</p>
            {won.length === 0 && <p className="rounded-md border border-dashed border-border px-2 py-4 text-center text-xs text-muted">{t("business.kanban.emptyColumn")}</p>}
            {won.map((w) => (
              <article key={w.id} className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
                <Link href={`/business/opportunities/${w.id}`} className="block font-medium hover:underline">{w.title}</Link>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="truncate font-mono text-muted">{w.projectCode ?? w.entity}</span>
                  {w.projectId
                    ? <Link href={`/projects/${w.projectId}`} className="rounded-sm bg-ok/15 px-1.5 py-0.5 font-medium text-ok hover:underline">{t("business.converted")}</Link>
                    : <Badge tone="warn">{t("business.kanban.toConvert")}</Badge>}
                </div>
              </article>
            ))}
          </section>
        </div>
      </div>
      {move && <MovePanel key={`${move.card.id}-${move.target}`} card={move.card} initialTarget={move.target} onClose={() => setMove(null)} />}
    </>
  );
}

function MovePanel({ card, initialTarget, onClose }: { card: KanbanCard; initialTarget: OpportunityStage | ""; onClose: () => void }) {
  const t = useTranslations();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [state, setState] = useState<ActionState>();
  const [target, setTarget] = useState<OpportunityStage | "">(initialTarget);
  const [reason, setReason] = useState("");
  const [go, setGo] = useState(card.goDecision ?? "");
  const needReason = target !== "" && STAGES_REQUIRING_REASON.includes(target);
  const submit = () => start(async () => {
    if (!target) return;
    const r = await changeOpportunityStageAction(card.id, target, reason, card.stage === "go_nogo" ? go : null);
    setState(r);
    if (r?.ok) { onClose(); router.refresh(); }
  });
  return (
    <SidePanel open onClose={onClose} title={`${t("business.changeStage")} — ${card.title}`}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {state?.error ? <Alert tone="danger">{t(state.error)}</Alert> : null}
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t("fields.stage")} *</span>
          <Select required value={target} onChange={(e) => setTarget(e.target.value as OpportunityStage)}>
            <option value="">—</option>
            {OPPORTUNITY_TRANSITIONS[card.stage].map((s) => <option key={s} value={s}>{t(`enums.opportunityStage.${s}`)}</option>)}
          </Select>
        </label>
        {card.stage === "go_nogo" && (
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t("fields.go_decision")}</span>
            <Select value={go} onChange={(e) => setGo(e.target.value)}>
              <option value="">—</option>
              <option value="go">{t("enums.goDecision.go")}</option>
              <option value="nogo">{t("enums.goDecision.nogo")}</option>
            </Select>
          </label>
        )}
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t("projects.transitionReason")}{needReason ? " *" : ""}</span>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} required={needReason} />
        </label>
        <p className="text-xs text-muted">{t("business.kanban.probabilityHint")}</p>
        <Button type="submit" disabled={pending || !target}>{t("common.save")}</Button>
      </form>
    </SidePanel>
  );
}
