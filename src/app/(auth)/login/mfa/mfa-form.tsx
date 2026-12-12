"use client";
import Link from "next/link";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";
import { mfaLoginAction } from "@/lib/actions/auth";

export function MfaLoginForm() {
  const t = useTranslations();
  const [state, action, pending] = useActionState(mfaLoginAction, undefined);
  return (
    <form action={action} className="space-y-4">
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      <Field label={t("auth.mfa.code")} htmlFor="code">
        <Input id="code" name="code" inputMode="text" autoComplete="one-time-code" required autoFocus maxLength={20} />
      </Field>
      <p className="text-xs text-muted">{t("auth.mfa.recoveryHint")}</p>
      <Button type="submit" className="w-full" disabled={pending}>{pending ? t("common.loading") : t("auth.mfa.verify")}</Button>
      <Link href="/login" className="block text-center text-xs text-accent hover:underline">{t("auth.mfa.restart")}</Link>
    </form>
  );
}
