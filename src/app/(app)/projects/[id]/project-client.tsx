"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import { changeProjectStatusAction, removeProjectMemberAction, setActionStatusAction, toggleProjectTabAction } from "@/lib/actions/records";
import type { ActionState } from "@/lib/actions/result";
import { ACTION_STATUSES, type ProjectStatus } from "@/lib/domain/enums";
import { PROJECT_TRANSITIONS } from "@/lib/domain/projects";

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [state, setState] = useState<ActionState>();
  const run = (fn: () => Promise<ActionState>, after?: () => void) => start(async () => {
    const r = await fn();
    setState(r);
    if (r?.ok) { after?.(); router.refresh(); }
  });
  return { pending, state, run };
}

export function StatusChanger({ projectId, status }: { projectId: string; status: ProjectStatus }) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<ProjectStatus | "">("");
  const [reason, setReason] = useState("");
  const { pending, state, run } = useRun();
  const next = PROJECT_TRANSITIONS[status];
  if (next.length === 0) return null;
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>{t("projects.changeStatus")}</Button>
      <SidePanel open={open} onClose={() => setOpen(false)} title={t("projects.changeStatus")}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (target) run(() => changeProjectStatusAction(projectId, target, reason), () => setOpen(false)); }}>
          {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t("fields.status")} *</span>
            <Select required value={target} onChange={(e) => setTarget(e.target.value as ProjectStatus)}>
              <option value="">—</option>
              {next.map((s) => <option key={s} value={s}>{t(`enums.projectStatus.${s}`)}</option>)}
            </Select>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">{t("projects.transitionReason")}</span>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} />
          </label>
          <Button type="submit" disabled={pending || !target}>{t("common.save")}</Button>
        </form>
      </SidePanel>
    </>
  );
}

export function ActionStatusSelect({ id, status, disabled }: { id: string; status: string; disabled?: boolean }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <span className="inline-flex flex-col">
      <Select aria-label={t("fields.status")} className="h-8 w-36" value={status} disabled={disabled || pending}
        onChange={(e) => run(() => setActionStatusAction(id, e.target.value))}>
        {ACTION_STATUSES.map((s) => <option key={s} value={s}>{t(`enums.actionStatus.${s}`)}</option>)}
      </Select>
      {state?.error && <span role="alert" className="text-xs text-danger">{t(state.error)}</span>}
    </span>
  );
}

export function TabToggle({ projectId, tab, hidden, label }: { projectId: string; tab: string; hidden: boolean; label: string }) {
  const { pending, run } = useRun();
  return (
    <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => toggleProjectTabAction(projectId, tab, !hidden))}>{label}</Button>
  );
}

export function RemoveMemberButton({ projectId, userId }: { projectId: string; userId: string }) {
  const t = useTranslations();
  const { pending, state, run } = useRun();
  return (
    <>
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run(() => removeProjectMemberAction(projectId, userId))}>{t("common.remove")}</Button>
      {state?.error && <span role="alert" className="text-xs text-danger">{t(state.error)}</span>}
    </>
  );
}
