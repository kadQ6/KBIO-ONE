"use client";
import { submitKeepingValues } from "@/lib/form";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";
import { acceptInvitationAction } from "@/lib/actions/auth";

export function InviteForm({ token }: { token: string }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(acceptInvitationAction, undefined);
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      {/* Même formulaire que le compte existe ou non : l'existence d'un compte n'est pas révélée */}
      <Alert tone="info">{t("auth.inviteHint")}</Alert>
      <Field label={t("auth.fullName")} htmlFor="fullName">
        <Input id="fullName" name="fullName" autoComplete="name" maxLength={200} />
      </Field>
      <Field label={t("auth.invitePassword")} htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required minLength={1} />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>{pending ? t("common.loading") : t("auth.accept")}</Button>
    </form>
  );
}
