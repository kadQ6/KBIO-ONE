"use client";
import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";
import { beginMfaAction, confirmMfaAction, disableMfaAction, reauthAction, regenerateRecoveryAction } from "@/lib/actions/mfa";
import type { ActionState } from "@/lib/actions/result";

function Codes({ codes }: { codes: string }) {
  const t = useTranslations("auth.mfa");
  return (
    <div className="space-y-2" id="codes-secours">
      <Alert tone="warn">{t("codesOnce")}</Alert>
      <pre className="rounded-md border border-border bg-surface-2 p-3 font-mono text-sm">{codes}</pre>
      <Link href="/today" className="text-sm text-accent hover:underline">{t("continue")}</Link>
    </div>
  );
}

function CodeForm({ action, label, submit, variant = "accent" }: {
  action: (s: ActionState, f: FormData) => Promise<ActionState>; label: string; submit: string; variant?: "accent" | "outline";
}) {
  const t = useTranslations();
  const [state, run, pending] = useActionState(action, undefined);
  if (state?.ok && state.data?.codes) return <Codes codes={state.data.codes} />;
  return (
    <form action={run} className="space-y-2" aria-label={submit}>
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      {state?.ok && <Alert tone="ok">{t("auth.mfa.done")}</Alert>}
      <Field label={label} htmlFor={`code-${submit}`}><Input id={`code-${submit}`} name="code" autoComplete="one-time-code" required maxLength={20} /></Field>
      <Button type="submit" variant={variant} disabled={pending}>{submit}</Button>
    </form>
  );
}

export function SecurityClient({ enabled, pending, canDisable }: { enabled: boolean; pending: { secret: string; qr: string } | null; canDisable: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  if (!enabled && !pending) {
    return <div className="space-y-2">
      {err && <Alert tone="danger">{t(err)}</Alert>}
      <Button variant="accent" disabled={busy} onClick={() => start(async () => { const r = await beginMfaAction(); setErr(r?.error ?? null); if (!r?.error) router.refresh(); })}>{t("auth.mfa.enable")}</Button>
    </div>;
  }
  if (!enabled && pending) {
    return (
      <div className="space-y-3">
        <p className="text-sm">{t("auth.mfa.scan")}</p>
        <div className="h-44 w-44 rounded bg-white p-1" aria-label={t("auth.mfa.qr")} dangerouslySetInnerHTML={{ __html: pending.qr }} />
        <p className="text-xs text-muted">{t("auth.mfa.manual")} <code className="break-all font-mono text-sm" id="mfa-secret">{pending.secret}</code></p>
        <CodeForm action={confirmMfaAction} label={t("auth.mfa.code")} submit={t("auth.mfa.confirm")} />
      </div>
    );
  }
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <CodeForm action={regenerateRecoveryAction} label={t("auth.mfa.code")} submit={t("auth.mfa.regenerate")} variant="outline" />
      {canDisable ? <CodeForm action={disableMfaAction} label={t("auth.mfa.code")} submit={t("auth.mfa.disable")} variant="outline" />
        : <p className="text-sm text-muted">{t("auth.mfa.requiredNoDisable")}</p>}
    </div>
  );
}

/** Audit 2026-12 : confirmation du mot de passe avant toute modification de la double authentification. */
export function ReauthForm() {
  const t = useTranslations();
  const router = useRouter();
  const [state, run, pending] = useActionState(async (s: ActionState, f: FormData) => {
    const r = await reauthAction(s, f);
    if (r?.ok) router.refresh();
    return r;
  }, undefined);
  return (
    <form action={run} className="space-y-2" aria-label={t("auth.reauth.submit")} data-reauth>
      <Alert tone="info">{t("auth.reauth.help")}</Alert>
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      <Field label={t("auth.reauth.password")} htmlFor="reauth-password"><Input id="reauth-password" name="password" type="password" autoComplete="current-password" required maxLength={200} /></Field>
      <Button type="submit" variant="accent" disabled={pending}>{t("auth.reauth.submit")}</Button>
    </form>
  );
}
