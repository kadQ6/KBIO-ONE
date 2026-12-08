"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Check, Clock } from "lucide-react";
import { EditRecordTrigger } from "@/components/records/record-panel";
import type { OptionsMap } from "@/components/records/record-form";
import { Button } from "@/components/ui/button";
import { postponeActionAction, setActionStatusAction } from "@/lib/actions/records";

/** Accès direct : terminer, reporter (+1 j / +7 j), modifier/déléguer (panneau). */
export function TodayActionControls({ action, options }: { action: Record<string, unknown>; options: OptionsMap }) {
  const t = useTranslations();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const run = (fn: () => Promise<{ ok?: boolean; error?: string } | undefined>) => start(async () => {
    const r = await fn();
    if (r?.error) setError(r.error); else router.refresh();
  });
  const id = String(action.id);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => setActionStatusAction(id, "faite"))}>
        <Check className="h-4 w-4" aria-hidden />{t("common.done")}
      </Button>
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => postponeActionAction(id, 1))} title={t("common.postpone")}>
        <Clock className="h-4 w-4" aria-hidden />+1 j
      </Button>
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => postponeActionAction(id, 7))}>+7 j</Button>
      <EditRecordTrigger kind="action" title={String(action.title)} initial={action} options={options}
        className="inline-flex h-8 items-center rounded-md px-3 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger>
      {error && <span role="alert" className="w-full text-xs text-danger">{t(error)}</span>}
    </div>
  );
}

/** Geste unique du tableau de bord : marquer l'action faite. */
export function CompleteActionButton({ id, title }: { id: string; title: string }) {
  const t = useTranslations();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <span className="flex shrink-0 flex-col items-end">
      <Button size="sm" disabled={pending} aria-label={`${t("common.done")} : ${title}`}
        onClick={() => start(async () => { const r = await setActionStatusAction(id, "faite"); if (r?.error) setError(r.error); else router.refresh(); })}>
        <Check className="h-4 w-4" aria-hidden />{t("common.done")}
      </Button>
      {error && <span role="alert" className="text-xs text-danger">{t(error)}</span>}
    </span>
  );
}
