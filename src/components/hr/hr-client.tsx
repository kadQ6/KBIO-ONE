"use client";

import { ActionError, DeleteButton, useRun } from "@/components/actions/use-run";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import type { Option } from "@/components/records/record-form";
import { allocateAction, deleteHrRowAction, type HrDeletable } from "@/lib/actions/hr";

/** Affectation sur une période : une personne (fiche) ou un projet donnés, % du temps appliqué à chaque mois. */
export function AllocationForm({ personId, people, projects, month }: { personId?: string; people?: Option[]; projects: Option[]; month: string }) {
  const t = useTranslations("hr.alloc");
  const { pending, state, run } = useRun();
  const [open, setOpen] = useState(false);
  const [person, setPerson] = useState(personId ?? "");
  const [project, setProject] = useState("");
  const [from, setFrom] = useState(month.slice(0, 7));
  const [to, setTo] = useState(month.slice(0, 7));
  const [pct, setPct] = useState("100");
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{t("new")}</Button>;
  return (
    <form className="flex w-full flex-wrap items-end gap-2 rounded border border-border p-2" aria-label={t("new")}
      onSubmit={(e) => { e.preventDefault(); run(() => allocateAction({ person_id: person, project_id: project, from, to, percent: pct }), () => setOpen(false)); }}>
      {!personId && (
        <label className="flex flex-col text-xs">{t("person")}
          <Select className="h-8 w-56" required value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">—</option>{(people ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select></label>
      )}
      <label className="flex flex-col text-xs">{t("project")}
        <Select className="h-8 w-64" required value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">—</option>{projects.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select></label>
      <label className="flex flex-col text-xs">{t("from")}<Input className="h-8 w-36" type="month" required value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="flex flex-col text-xs">{t("to")}<Input className="h-8 w-36" type="month" required value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <label className="flex flex-col text-xs">{t("percent")}<Input className="h-8 w-20" required inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /></label>
      <Button type="submit" size="sm" disabled={pending || !person || !project}>{t("save")}</Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{t("cancel")}</Button>
      <ActionError state={state} />
    </form>
  );
}

export function HrDelete({ kind, id }: { kind: HrDeletable; id: string }) {
  return <DeleteButton action={() => deleteHrRowAction(kind, id)} />;
}
