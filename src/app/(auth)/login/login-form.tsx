"use client";
import { submitKeepingValues } from "@/lib/form";
import { useActionState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";
import { loginAction } from "@/lib/actions/auth";

export function LoginForm() {
  const t = useTranslations();
  const [state, action, pending] = useActionState(loginAction, undefined);
  // Page terrain mise en cache hors ligne : jamais conservée d'une session à l'autre
  useEffect(() => { if ("caches" in window) void caches.delete("kbio-field-v1"); }, []);
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-4">
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      <Field label={t("auth.email")} htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
      </Field>
      <Field label={t("auth.password")} htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>{pending ? t("common.loading") : t("auth.submit")}</Button>
    </form>
  );
}
