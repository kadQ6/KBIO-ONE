import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { GmaoDelete } from "@/components/gmao/gmao-client";
import { DataTable } from "@/components/list/data-table";
import { CreateRecordButton, EditRecordTrigger } from "@/components/records/record-panel";
import { Badge, PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { can } from "@/lib/auth/permissions";
import { dbAsCurrentUser } from "@/lib/auth/session";
import { loadProtocol } from "@/lib/queries/gmao";

export const metadata = { title: "Protocole" };

/** Protocole d'intervention : points de contrôle (constat ou mesure avec critère sourcé), instanciés en checklist sur les interventions. */
export default async function ProtocolPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePage("biomedical.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const t = await getTranslations();
  const fmt = await getFormatter();
  const data = await dbAsCurrentUser((tx) => loadProtocol(tx, id));
  if (!data) notFound();
  const { protocol: p, items } = data;
  const manage = can(user.role, "biomedical.validate") && !!p.manage;
  const ctx = { protocol_id: id };
  const nextPos = items.reduce((a, i) => Math.max(a, Number(i.position)), 0) + 10;
  const num = (v: unknown) => fmt.number(Number(v));

  return (
    <>
      <nav className="mb-1 text-xs text-muted">
        <Link href={`/biomedical/bases/${p.project_id}?tab=referentiels`} className="hover:underline">{t("gmao.title")} — {String(p.project_code)}</Link> / {t("gmao.ref.protocols")}
      </nav>
      <PageHeader title={String(p.name)}
        description={[t(`enums.interventionType.${p.intervention_type}`), p.family, p.revision ? `${t("fields.revision")} ${p.revision}` : null, p.reference].filter(Boolean).join(" · ")}
        actions={manage ? <EditRecordTrigger kind="gmaoProtocol" title={String(p.name)} initial={p} context={{ project_id: String(p.project_id) }}
          className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">{t("common.edit")}</EditRecordTrigger> : null} />
      {!p.active && <p className="mb-4"><Badge tone="neutral">{t("gmao.ref.inactive")}</Badge></p>}

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("gmao.ref.items")}</h2>
          {manage && <CreateRecordButton kind="gmaoProtocolItem" title={t("gmao.ref.newItem")} label={t("gmao.ref.newItem")} size="sm" variant="outline" context={ctx} defaults={{ position: String(nextPos) }} />}
        </div>
        <p className="mb-2 text-xs text-muted">{t("gmao.ref.itemsHint")}</p>
        {items.length === 0 ? <p className="text-sm text-muted">{t("gmao.ref.noItem")}</p> : (
          <DataTable rows={items} rowKey={(r) => String(r.id)} columns={[
            { key: "p", header: "#", className: "w-12 text-xs text-muted", render: (r) => String(r.position) },
            { key: "l", header: t("fields.label"), render: (r) => <>{manage
              ? <EditRecordTrigger kind="gmaoProtocolItem" title={String(r.label)} initial={r} context={ctx}>{String(r.label)}</EditRecordTrigger>
              : String(r.label)}{r.required ? null : <span className="ml-1 text-xs text-muted">({t("gmao.ref.optional")})</span>}</> },
            { key: "k", header: t("fields.kind"), render: (r) => t(`enums.protocolItemKind.${r.kind}`) },
            { key: "c", header: t("bio.pv.criterion"), render: (r) => r.min_value === null && r.max_value === null ? (r.unit ? String(r.unit) : "—")
              : <>{[r.min_value !== null ? `≥ ${num(r.min_value)}` : null, r.max_value !== null ? `≤ ${num(r.max_value)}` : null].filter(Boolean).join(" ")} {String(r.unit ?? "")}
                <span className="block text-xs text-muted">{String(r.criterion_source)}</span></> },
            ...(manage ? [{ key: "x", header: "", className: "text-right", render: (r: Record<string, unknown>) => <GmaoDelete kind="protocolItem" id={String(r.id)} /> }] : []),
          ]} />
        )}
      </section>
    </>
  );
}
