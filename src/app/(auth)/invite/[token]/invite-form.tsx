"use client";
import { submitKeepingValues } from "@/lib/form";
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/field";
import { acceptInvitationAction } from "@/lib/actions/auth";

export function InviteForm({ token, userExists }: { token: string; userExists: boolean }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(acceptInvitationAction, undefined);
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      {userExists ? (
        <Alert tone="info">{t("auth.inviteExistingUser")}</Alert>
      ) : (
        <Field label={t("auth.fullName")} htmlFor="fullName">
          <Input id="fullName" name="fullName" autoComplete="name" required maxLength={200} />
        </Field>
      )}
      <Field label={userExists ? t("auth.password") : t("auth.choosePassword")} htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete={userExists ? "current-password" : "new-password"} required minLength={userExists ? 1 : 12} />
      </Field>
      <Button type="submit" className="w-full" disabled={pending}>{pending ? t("common.loading") : t("auth.accept")}</Button>
    </form>
  );
}
