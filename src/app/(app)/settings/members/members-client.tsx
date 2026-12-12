"use client";
import { submitKeepingValues } from "@/lib/form";
import { useActionState, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import { ROLES, type Role } from "@/lib/auth/permissions";
import { inviteMemberAction, revokeInvitationAction, updateMemberAction } from "@/lib/actions/settings";
import type { ActionState } from "@/lib/actions/result";
import { adminResetMfaAction } from "@/lib/actions/mfa";

export interface MemberRow { id: string; role: string; is_active: boolean; full_name: string; email: string; user_id: string; mfa?: boolean }
export interface InvitationRow { id: string; email: string; role: string; expires_at: string }

function InviteForm() {
  const t = useTranslations();
  const [state, action, pending] = useActionState(inviteMemberAction, undefined);
  if (state?.ok && state.data?.link) {
    return (
      <div className="space-y-3">
        <Alert tone="ok">{t("settings.member.inviteSent")}</Alert>
        <Input readOnly value={state.data.link} onFocus={(e) => e.currentTarget.select()} aria-label={t("common.inviteLink")} />
        <p className="text-xs text-muted">{t("settings.member.inviteNoEmail")}</p>
      </div>
    );
  }
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-4">
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      <Field label={t("settings.member.email")} htmlFor="inv-email" error={state?.fieldErrors?.email}>
        <Input id="inv-email" name="email" type="email" required />
      </Field>
      <Field label={t("settings.member.role")} htmlFor="inv-role">
        <Select id="inv-role" name="role" defaultValue="chef_projet">
          {ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
        </Select>
      </Field>
      <Button type="submit" disabled={pending}>{t("settings.member.invite")}</Button>
    </form>
  );
}

export function MembersClient({ members, invitations, meId, openInvite }: { members: MemberRow[]; invitations: InvitationRow[]; meId: string; openInvite: boolean }) {
  const t = useTranslations();
  const [inviteOpen, setInviteOpen] = useState(openInvite);
  const [result, setResult] = useState<ActionState>();
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<ActionState>) => start(async () => setResult(await fn()));
  return (
    <div className="space-y-6">
      {result?.error && <Alert tone="danger">{t(result.error)}</Alert>}
      <div className="flex justify-end">
        <Button onClick={() => setInviteOpen(true)}><UserPlus className="h-4 w-4" aria-hidden />{t("settings.member.invite")}</Button>
      </div>
      <div tabIndex={0} className="overflow-x-auto rounded-lg border border-border bg-surface focus-visible:outline-2 focus-visible:outline-accent">
        <table className="w-full text-sm">
          <thead className="bg-surface-2 text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-2">{t("settings.member.name")}</th>
              <th className="px-3 py-2">{t("settings.member.email")}</th>
              <th className="px-3 py-2">{t("settings.member.role")}</th>
              <th className="px-3 py-2">{t("settings.member.status")}</th>
              <th className="px-3 py-2">{t("auth.mfa.column")}</th>
              <th className="px-3 py-2 text-right">{t("common.actions")}</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const self = m.user_id === meId;
              return (
                <tr key={m.id} className="border-t border-border">
                  <td className="px-3 py-2 font-medium">{m.full_name}</td>
                  <td className="px-3 py-2 text-muted">{m.email}</td>
                  <td className="px-3 py-2">
                    <Select aria-label={t("settings.member.role")} value={m.role} disabled={self || pending} title={self ? t("settings.member.selfChange") : undefined}
                      onChange={(e) => run(() => updateMemberAction({ membershipId: m.id, role: e.target.value as Role }))} className="h-8 w-44">
                      {ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
                    </Select>
                  </td>
                  <td className="px-3 py-2">
                    <Badge tone={m.is_active ? "ok" : "neutral"}>{m.is_active ? t("settings.member.active") : t("settings.member.inactive")}</Badge>
                  </td>
                  <td className="px-3 py-2" data-mfa={m.mfa ? "on" : "off"}>
                    <Badge tone={m.mfa ? "ok" : "warn"}>{m.mfa ? t("auth.mfa.on") : t("auth.mfa.off")}</Badge>
                    {m.mfa && !self && <Button size="sm" variant="ghost" disabled={pending}
                      onClick={() => { if (window.confirm(t("auth.mfa.resetConfirm"))) run(() => adminResetMfaAction(m.user_id)); }}>{t("auth.mfa.reset")}</Button>}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {!self && (
                      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => updateMemberAction({ membershipId: m.id, isActive: !m.is_active }))}>
                        {m.is_active ? t("settings.member.deactivate") : t("settings.member.activate")}
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {invitations.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">{t("settings.member.pending")}</h2>
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface text-sm">
            {invitations.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-2 px-3 py-2">
                <span>{i.email} · {t(`roles.${i.role}`)}</span>
                <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => revokeInvitationAction(i.id))}>{t("settings.member.revoke")}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <SidePanel open={inviteOpen} onClose={() => setInviteOpen(false)} title={t("settings.member.invite")}>
        <InviteForm />
      </SidePanel>
    </div>
  );
}
