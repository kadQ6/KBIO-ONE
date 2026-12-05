"use client";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Input } from "@/components/ui/field";
import { disconnectCalendarAction, refreshCalendarAction, saveCalendarAction } from "@/lib/actions/calendar";
import { submitKeepingValues } from "@/lib/form";

const lbl = "flex flex-col gap-1 text-sm";

export function CalendarConnectionForm({ label, connected }: { label: string; connected: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [state, action, pending] = useActionState(saveCalendarAction, undefined);
  const formRef = useRef<HTMLFormElement>(null);
  // Après succès : l'adresse privée est effacée du champ (jamais réaffichée)
  useEffect(() => { if (state?.ok) { const el = formRef.current?.elements.namedItem("url"); if (el instanceof HTMLInputElement) el.value = ""; router.refresh(); } }, [state, router]);
  return (
    <form ref={formRef} onSubmit={submitKeepingValues(action)} className="space-y-3">
      <label className={lbl}><span className="font-medium">{t("agenda.f.label")}</span>
        <Input name="label" defaultValue={label} maxLength={120} /></label>
      <label className={lbl}><span className="font-medium">{t("agenda.f.url")}</span>
        <Input name="url" type="text" inputMode="url" autoComplete="off" spellCheck={false} required={!connected}
          placeholder={connected ? t("agenda.f.urlKept") : "https://calendar.google.com/calendar/ical/…/basic.ics"} aria-invalid={!!state?.fieldErrors?.url} />
        <span className="text-xs text-muted">{t("agenda.f.urlHint")}</span></label>
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      {state?.ok && <Alert tone="ok">{t("agenda.tested", { n: Number(state.data?.events ?? 0) })}</Alert>}
      <Button type="submit" disabled={pending}>{pending ? t("agenda.testing") : t("agenda.save")}</Button>
    </form>
  );
}

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const run = (fn: () => Promise<{ ok?: boolean; error?: string } | undefined>) => start(async () => {
    const r = await fn(); setError(r?.error); router.refresh();
  });
  return { pending, error, run };
}

export function RefreshCalendarButton({ compact = false }: { compact?: boolean }) {
  const t = useTranslations();
  const { pending, error, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(refreshCalendarAction)} title={t("agenda.refresh")}>
        <RefreshCw className={`h-4 w-4 ${pending ? "animate-spin" : ""}`} aria-hidden />{compact ? <span className="sr-only">{t("agenda.refresh")}</span> : t("agenda.refresh")}
      </Button>
      {error && <span role="alert" className="text-xs text-danger">{t(error)}</span>}
    </span>
  );
}

export function DisconnectCalendarButton() {
  const t = useTranslations();
  const { pending, error, run } = useRun();
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => { if (confirm(t("agenda.confirmDisconnect"))) run(disconnectCalendarAction); }}>{t("agenda.disconnect")}</Button>
      {error && <span role="alert" className="text-xs text-danger">{t(error)}</span>}
    </span>
  );
}
