"use client";
import { submitKeepingValues } from "@/lib/form";
import { useActionState, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, Badge } from "@/components/ui/feedback";
import { Field, Input, Textarea } from "@/components/ui/field";
import { SidePanel } from "@/components/ui/side-panel";
import { saveLegalEntityAction, setLegalEntityArchivedAction } from "@/lib/actions/settings";

export interface EntityRow {
  id: string; code: string; name: string; country: string; currency: string;
  registration_number: string | null; tax_id: string | null; address: string | null; archived_at: string | null; version: number;
}

function EntityForm({ row, onDone }: { row: EntityRow | null; onDone: () => void }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(saveLegalEntityAction, undefined);
  useEffect(() => { if (state?.ok) onDone(); }, [state, onDone]);
  const fe = state?.fieldErrors ?? {};
  const f = (name: keyof EntityRow, label: string, props: Record<string, unknown> = {}) => (
    <Field label={label} htmlFor={`e-${name}`} error={fe[name]}>
      <Input id={`e-${name}`} name={name} defaultValue={(row?.[name] as string) ?? ""} aria-invalid={!!fe[name]} {...props} />
    </Field>
  );
  return (
    <form onSubmit={submitKeepingValues(action)} className="space-y-4">
      {row && <><input type="hidden" name="id" value={row.id} /><input type="hidden" name="version" value={row.version} /></>}
      {state?.error && <Alert tone="danger">{t(state.error)}</Alert>}
      <div className="grid grid-cols-2 gap-3">
        {f("code", t("settings.entity.code"), { required: true, maxLength: 20 })}
        {f("currency", t("settings.entity.currency"), { required: true, maxLength: 3, list: "currencies" })}
      </div>
      {f("name", t("settings.entity.name"), { required: true, maxLength: 200 })}
      {f("country", t("settings.entity.country"), { required: true, maxLength: 2 })}
      <div className="grid grid-cols-2 gap-3">
        {f("registration_number", t("settings.entity.registration"))}
        {f("tax_id", t("settings.entity.taxId"))}
      </div>
      <Field label={t("settings.entity.address")} htmlFor="e-address">
        <Textarea id="e-address" name="address" defaultValue={row?.address ?? ""} maxLength={500} />
      </Field>
      <datalist id="currencies">{["EUR", "USD", "DJF", "RWF", "XOF", "XAF", "MAD", "GBP"].map((c) => <option key={c} value={c} />)}</datalist>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onDone}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={pending}>{t("common.save")}</Button>
      </div>
    </form>
  );
}

export function EntitiesClient({ rows, openNew }: { rows: EntityRow[]; openNew: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const [editing, setEditing] = useState<EntityRow | null | undefined>(openNew ? null : undefined);
  const [, start] = useTransition();
  const close = () => { setEditing(undefined); router.replace("/settings/entities"); };
  return (
    <>
      <div className="mb-3 flex justify-end">
        <Button onClick={() => setEditing(null)}><Plus className="h-4 w-4" aria-hidden />{t("settings.entity.new")}</Button>
      </div>
      {rows.length > 0 && (
        <div tabIndex={0} className="overflow-x-auto rounded-lg border border-border bg-surface focus-visible:outline-2 focus-visible:outline-accent">
          <table className="w-full text-sm">
            <thead className="bg-surface-2 text-left text-xs uppercase text-muted">
              <tr>
                <th className="px-3 py-2">{t("settings.entity.code")}</th>
                <th className="px-3 py-2">{t("settings.entity.name")}</th>
                <th className="px-3 py-2">{t("settings.entity.country")}</th>
                <th className="px-3 py-2">{t("settings.entity.currency")}</th>
                <th className="px-3 py-2 text-right">{t("common.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="px-3 py-2 font-mono">{r.code}</td>
                  <td className="px-3 py-2">{r.name} {r.archived_at && <Badge>{t("common.archived")}</Badge>}</td>
                  <td className="px-3 py-2">{r.country}</td>
                  <td className="px-3 py-2">{r.currency}</td>
                  <td className="space-x-1 px-3 py-2 text-right">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>{t("common.edit")}</Button>
                    <Button size="sm" variant="ghost" onClick={() => start(async () => { await setLegalEntityArchivedAction(r.id, !r.archived_at); })}>
                      {r.archived_at ? t("common.restore") : t("common.archive")}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <SidePanel open={editing !== undefined} onClose={close} title={editing ? `${t("common.edit")} — ${editing.code}` : t("settings.entity.new")}>
        <EntityForm row={editing ?? null} onDone={close} />
      </SidePanel>
    </>
  );
}
