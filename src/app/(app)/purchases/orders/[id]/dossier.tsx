import Link from "next/link";
import type { ReactNode } from "react";
import { getFormatter, getTranslations } from "next-intl/server";
import { CreateRecordButton } from "@/components/records/record-panel";
import { Badge, Card } from "@/components/ui/feedback";
import { D } from "@/lib/domain/money";
import type { DossierStep, DossierStepKey } from "@/lib/domain/purchase-dossier";
import type { SiteChoices } from "@/lib/queries/clients";
import { cn } from "@/lib/utils";
import { AddToFleetButton } from "./fleet-client";
import { DeliverForm, DestinationSelect, PaymentForm, StockForm } from "./dossier-client";

type R = Record<string, unknown>;
type Opt = { value: string; label: string };
export type FleetRow = { id: string; code: string; lineId: string; serial: string | null; storage: string | null; deliveredOn: string | null; deliveredTo: string | null;
  stage: string | null; site: string | null; archived: boolean; receivedOn: string | null };

/** Bandeau des 7 étapes + bouton unique vers l'étape en cours. */
export async function DossierBar({ steps, current }: { steps: DossierStep[]; current: DossierStepKey | null }) {
  const t = await getTranslations("dossier");
  const visible = steps.filter((s) => s.state !== "hidden");
  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">{t("title")}</h2>
        {current ? <Link href={`#etape-${current}`} className="inline-flex h-9 items-center rounded-lg bg-accent px-4 text-sm font-medium text-white hover:opacity-90">{t(`next.${current}`)}</Link>
          : <Badge tone="ok">{t("complete")}</Badge>}
      </div>
      <ol className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7" aria-label={t("title")}>
        {visible.map((s, i) => (
          <li key={s.key}>
            <a href={`#etape-${s.key}`} className={cn("flex items-center gap-2 rounded-lg border px-2 py-1.5 text-xs hover:bg-surface-2",
              s.key === current ? "border-accent font-semibold" : "border-border")} aria-current={s.key === current ? "step" : undefined}>
              <span aria-hidden className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px]",
                s.state === "done" ? "bg-ok text-white" : s.state === "partial" ? "bg-warn/20 text-warn" : "border border-border text-muted")}>
                {s.state === "done" ? "✓" : i + 1}</span>
              <span>{t(`step.${s.key}`)}</span>
              <span className="sr-only">{t(`state.${s.state}`)}</span>
            </a>
          </li>
        ))}
      </ol>
    </Card>
  );
}

/** Section numérotée du dossier (ancre #etape-…). */
export async function Section({ step, n, state, children, help }: { step: DossierStepKey; n: number; state: DossierStep["state"]; children: ReactNode; help?: string }) {
  const t = await getTranslations("dossier");
  return (
    <Card className={cn("mt-4", state === "done" && "bg-surface-2/40")}>
      <h2 id={`etape-${step}`} className="mb-1 flex scroll-mt-20 items-center gap-2 text-sm font-semibold">
        {state === "done" ? <span aria-hidden className="text-ok">✓</span> : null}{n}. {t(`step.${step}`)}
        {state === "partial" ? <Badge tone="warn">{t("state.partial")}</Badge> : null}
      </h2>
      {help ? <p className="mb-3 text-xs text-muted">{help}</p> : null}
      {children}
    </Card>
  );
}

/** 1. Destination des lignes (site / emplacement), reprise sur les équipements.
 * Sites groupés : sites d'exécution du projet, autres sites du client, puis le reste par client. */
export async function DestinationTable({ lines, sites, locations, canEdit, projectId }: {
  lines: R[]; sites: SiteChoices; locations: (Opt & { site: string })[]; canEdit: boolean; projectId: string;
}) {
  const t = await getTranslations("dossier");
  if (lines.length === 0) return null;
  const groups: { label: string; options: Opt[] }[] = [];
  const push = (label: string, o: Opt) => { const g = groups.find((x) => x.label === label); if (g) g.options.push(o); else groups.push({ label, options: [o] }); };
  for (const c of sites.choices) {
    push(c.group === "project" ? t("destination.groupProject", { code: sites.projectCode })
      : c.group === "client" ? t("destination.groupClient", { client: sites.clientName ?? "" })
      : c.groupLabel ? t("destination.groupOther", { client: c.groupLabel }) : t("destination.groupNone"), { value: c.value, label: c.label });
  }
  return (
    <div className="mt-3">
      <h3 className="mb-1 text-xs font-medium text-muted">{t("destination.title")}</h3>
      <p className="mb-2 text-xs text-muted">
        {sites.clientName ? t("destination.context", { client: sites.clientName, code: sites.projectCode }) : t("destination.noClient", { code: sites.projectCode })}
        {!sites.projectHasSites && <> {t("destination.noProjectSites")} </>}
        {" "}<Link href={`/projects/${projectId}`} className="text-accent hover:underline">{t("destination.manageSites")}</Link>
        {" · "}<Link href="/resources?tab=clients" className="text-accent hover:underline">{t("destination.clients")}</Link>
      </p>
      <ul className="divide-y divide-border text-sm">
        {lines.map((l) => (
          <li key={String(l.id)} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
            <span><span className="mr-2 text-xs text-muted">{String(l.line_no)}</span>{String(l.designation)}</span>
            {canEdit ? <DestinationSelect lineId={String(l.id)} siteId={(l.site_id as string | null) ?? null} locationId={(l.location_id as string | null) ?? null} groups={groups} locations={locations} />
              : <span className="text-xs text-muted">{sites.choices.find((s) => s.value === l.site_id)?.label ?? t("destination.none")}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 2. Paiements rattachés à la commande (écrits dans Finances). */
export async function PaymentsBlock({ poId, payments, currency, totalTtc, canPay, today, open }: {
  poId: string; payments: R[]; currency: string; totalTtc: string; canPay: boolean; today: string; open: boolean;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const money = (v: unknown) => fmt.number(Number(v), { style: "currency", currency });
  const paid = payments.reduce((a, p) => a.plus(String(p.amount)), D(0));
  const rest = D(totalTtc).minus(paid);
  return (
    <>
      <p className="mb-2 text-sm">{t("dossier.pay.summary", { paid: money(paid.toString()), total: money(totalTtc) })}
        {rest.gt(0) ? <span className="ml-2 text-muted">· {t("dossier.pay.rest", { rest: money(rest.toString()) })}</span> : null}</p>
      {payments.length > 0 && (
        <ul className="mb-3 divide-y divide-border text-sm">
          {payments.map((p) => (
            <li key={String(p.id)} className="flex flex-wrap justify-between gap-2 py-1">
              <span>{fmt.dateTime(new Date(`${String(p.paid_on)}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })} · {String(p.reference ?? "")}
                {p.method ? <span className="text-xs text-muted"> · {t(`enums.paymentMethod.${p.method}`)}</span> : null}</span>
              <span className="tabular-nums">{money(p.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {canPay && open && rest.gt(0) ? <PaymentForm poId={poId} currency={currency} today={today} suggested={rest.toFixed(2)} /> : null}
      <p className="mt-2 text-xs text-muted">{t("dossier.pay.inFinance")} <Link href="/finance?view=paiements" className="text-accent hover:underline">{t("nav.finance")} ›</Link></p>
    </>
  );
}

/** 4. Réception par ligne + entrée au parc sans ressaisie. */
export async function ReceiveBlock({ lines, fleet, receivable, canEdit, canAddFleet, today }: {
  lines: R[]; fleet: FleetRow[]; receivable: boolean; canEdit: boolean; canAddFleet: boolean; today: string;
}) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  return (
    <table id="commande-parc" className="w-full text-sm">
      <thead><tr className="text-left text-xs text-muted"><th className="py-1">#</th><th className="py-1">{t("fields.designation")}</th>
        <th className="py-1 text-right">{t("finance.po.ordered")}</th><th className="py-1 pr-4 text-right">{t("finance.po.received")}</th><th className="py-1">{t("fleet.inFleet")}</th><th /></tr></thead>
      <tbody className="divide-y divide-border">
        {lines.map((l) => {
          const q = Number(l.quantity), r = Number(l.received_qty);
          const eqs = fleet.filter((e) => e.lineId === l.id);
          const todo = Math.floor(r) - eqs.length;
          return (
            <tr key={String(l.id)} data-line={Number(l.line_no)}>
              <td className="py-1.5 text-xs text-muted">{String(l.line_no)}</td>
              <td className="py-1.5">{String(l.designation)}</td>
              <td className="py-1.5 text-right tabular-nums">{fmt.number(q)}</td>
              <td className={cn("py-1.5 pr-4 text-right tabular-nums", r > 0 && r < q && "text-warn")}>{fmt.number(r)}</td>
              <td className="py-1.5">{eqs.length === 0 ? <span className="text-muted">—</span> : eqs.map((e, i) => (
                <span key={e.id} data-receipt={e.receivedOn ?? "aucune"}>{i > 0 && ", "}<Link href={`/biomedical/equipment/${e.id}`} className="font-mono text-xs text-accent hover:underline">{e.code}</Link>
                  {e.archived ? <span className="text-xs text-muted"> ({t("fleet.archived")})</span> : null}
                  {e.receivedOn ? <span className="text-xs text-muted"> ({t("fleet.receivedOn", { date: e.receivedOn })})</span> : <> <Badge tone="warn">{t("fleet.noReceipt")}</Badge></>}</span>))}</td>
              <td className="py-1.5 text-right">
                <span className="inline-flex flex-wrap justify-end gap-1">
                  {canEdit && receivable && r < q && <CreateRecordButton kind="receipt" title={`${t("finance.po.receive")} — ${String(l.designation)}`} label={t("finance.po.receive")}
                    size="sm" variant="outline" context={{ po_line_id: String(l.id) }} defaults={{ received_on: today, quantity: String(q - r) }} />}
                  {canAddFleet && todo > 0 && <AddToFleetButton lineId={String(l.id)} label={t("fleet.add", { n: todo, line: Number(l.line_no) })} />}
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** 5–7. Une ligne par équipement : stock, livraison sur site, suivi au parc. */
export async function EquipmentBlock({ fleet, mode, canEdit, today }: { fleet: FleetRow[]; mode: "stock" | "deliver" | "parc"; canEdit: boolean; today: string }) {
  const t = await getTranslations();
  const fmt = await getFormatter();
  const rows = fleet.filter((e) => !e.archived);
  if (rows.length === 0) return <p className="text-sm text-muted">{t("dossier.noFleet")}</p>;
  const d = (v: string) => fmt.dateTime(new Date(`${v}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  return (
    <ul className="divide-y divide-border text-sm">
      {rows.map((e) => (
        <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="min-w-40"><Link href={`/biomedical/equipment/${e.id}`} className="font-mono text-xs text-accent hover:underline">{e.code}</Link>
            {e.site ? <span className="ml-2 text-xs text-muted">→ {e.site}</span> : null}</span>
          {mode === "stock" && (e.deliveredOn
            ? <span className="text-xs text-muted">{t("dossier.stock.left", { date: d(e.deliveredOn) })}</span>
            : canEdit ? <StockForm equipmentId={e.id} serial={e.serial ?? ""} location={e.storage ?? ""} />
            : <span className="text-xs">{[e.serial, e.storage].filter(Boolean).join(" · ") || "—"}</span>)}
          {mode === "deliver" && (e.deliveredOn
            ? <span className="text-xs">✓ {t("dossier.deliver.done", { date: d(e.deliveredOn), to: e.deliveredTo ?? "" })}</span>
            : !e.site ? <Badge tone="warn">{t("dossier.deliver.needSite")}</Badge>
            : canEdit ? <DeliverForm equipmentId={e.id} today={today} /> : <span className="text-xs text-muted">—</span>)}
          {mode === "parc" && (
            <span className="inline-flex items-center gap-2">
              <Badge tone={e.stage && ["installe", "mis_en_service", "forme", "autorise"].includes(e.stage) ? "ok" : "neutral"}>
                {e.stage ? t(`enums.lifecycleStage.${e.stage}`) : "—"}</Badge>
              <Link href={`/biomedical/equipment/${e.id}#cycle-de-vie`} className="text-xs text-accent hover:underline">{t("dossier.parc.open")} ›</Link>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** 3. Colisage (repris des documents de transport / packing list) : nombre de colis, poids, volume, détail par colis. */
export async function PackingSummary({ po }: { po: R }) {
  const t = await getTranslations("poDocs");
  const fmt = await getFormatter();
  const list = Array.isArray(po.packing_list) ? (po.packing_list as Record<string, string | null>[]) : [];
  const n = (v: unknown) => (v == null ? null : fmt.number(Number(v)));
  const facts = [
    po.supplier_ref ? t("summary.supplierRef", { ref: String(po.supplier_ref) }) : null,
    po.package_count != null ? t("summary.packages", { n: String(po.package_count) }) : null,
    po.gross_weight_kg != null ? t("summary.gross", { kg: n(po.gross_weight_kg)! }) : null,
    po.chargeable_weight_kg != null ? t("summary.chargeable", { kg: n(po.chargeable_weight_kg)! }) : null,
    po.volume_m3 != null ? t("summary.volume", { m3: n(po.volume_m3)! }) : null,
  ].filter(Boolean);
  if (facts.length === 0 && list.length === 0) return null;
  return (
    <div className="mt-3 text-sm" data-testid="packing-summary">
      <p className="text-xs text-muted">{facts.join(" · ")}</p>
      {list.length > 0 && (
        <table className="mt-1 w-full text-xs"><thead><tr className="text-left text-muted"><th className="py-1">{t("f.col.numero")}</th><th className="py-1">{t("f.col.dimensions_cm")}</th>
          <th className="py-1 text-right">{t("f.col.poids_kg")}</th><th className="py-1">{t("f.col.contenu")}</th></tr></thead>
          <tbody className="divide-y divide-border">{list.map((c, i) => (
            <tr key={i}><td className="py-1">{c.numero ?? "—"}</td><td className="py-1">{c.dimensions_cm ?? "—"}</td>
              <td className="py-1 text-right tabular-nums">{c.poids_kg ? n(c.poids_kg) : "—"}</td><td className="py-1">{c.contenu ?? "—"}</td></tr>
          ))}</tbody></table>
      )}
    </div>
  );
}
