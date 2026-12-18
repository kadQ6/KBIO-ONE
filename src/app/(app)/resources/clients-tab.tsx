import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { OptionsMap } from "@/components/records/record-form";
import { CreateRecordButton } from "@/components/records/record-panel";
import { ProjectSiteLink, ProjectSiteUnlink } from "@/components/gmao/gmao-client";
import { StatusBadge } from "@/components/status-badges";
import { Badge, Card, EmptyState } from "@/components/ui/feedback";
import { OrgLink } from "@/components/ui/org-link";
import type { ClientRow, ClientSite } from "@/lib/queries/clients";

const place = (s: ClientSite) => [s.city, s.country].filter(Boolean).join(", ");

function SiteChip({ s, children }: { s: ClientSite; children?: React.ReactNode }) {
  return (
    <li className="inline-flex items-center gap-1 rounded border border-border pl-2 text-xs">
      <Link href={`/resources?tab=sites&q=${encodeURIComponent(s.name)}`} className="hover:underline">{s.name}</Link>
      {place(s) && <span className="text-muted">· {place(s)}</span>}
      {children ?? <span className="pr-2" />}
    </li>
  );
}

/** Annuaire › Clients : client → projets → sites d'exécution (et sites du client hors projet). */
export async function ClientsTab({ clients, orphanSites, allSites, options, canEdit, canLinkSites }: {
  clients: ClientRow[]; orphanSites: ClientSite[]; allSites: { value: string; label: string; org: string | null }[];
  options: OptionsMap; canEdit: boolean; canLinkSites: boolean;
}) {
  const t = await getTranslations();
  if (clients.length === 0 && orphanSites.length === 0) return <EmptyState title={t("resources.emptyClients")} />;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">{t("resources.clientsHint")}</p>
      {clients.map((c) => {
        // Sites proposés à l'ajout : ceux du client d'abord (propres ou déjà utilisés sur ses projets), puis les autres
        const mine = new Set([...c.ownSites.map((s) => s.id), ...c.projects.flatMap((p) => p.sites.map((s) => s.id))]);
        const ordered = [...allSites.filter((s) => mine.has(s.value) || s.org === c.id), ...allSites.filter((s) => !(mine.has(s.value) || s.org === c.id))];
        return (
          <Card key={c.id}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold"><OrgLink id={c.id} name={c.name} className="text-accent hover:underline" /></h3>
                <p className="text-xs text-muted">
                  {[c.city, c.country].filter(Boolean).join(", ")}{c.city || c.country ? " · " : ""}
                  {t("resources.clientProjects", { count: c.projects.length })} · {t("resources.clientSites", { count: c.siteCount })}
                  {!c.isClientKind && <> · <Badge tone="warn">{t("resources.notClientKind")}</Badge></>}
                </p>
              </div>
              {canEdit && <CreateRecordButton kind="site" title={`${t("resources.newSite")} — ${c.name}`} label={t("resources.newClientSite")}
                variant="outline" size="sm" options={options} defaults={{ organization_id: c.id }} />}
            </div>
            {c.projects.length === 0 ? <p className="mt-2 text-xs text-muted">{t("resources.noClientProject")}</p> : (
              <ul className="mt-3 divide-y divide-border">
                {c.projects.map((p) => {
                  const linked = new Set(p.sites.map((s) => s.id));
                  const editable = canLinkSites && p.canManage && p.status !== "cloture_final";
                  return (
                    <li key={p.id} className="grid gap-2 py-2 sm:grid-cols-[minmax(0,16rem)_1fr]">
                      <div className="text-sm">
                        <Link href={`/projects/${p.id}`} className="font-mono text-xs text-accent hover:underline">{p.code}</Link>{" "}
                        <StatusBadge kind="projectStatus" value={p.status} />
                        <span className="block text-xs text-muted">{p.title}</span>
                      </div>
                      <div>
                        {p.sites.length === 0 ? <p className="text-xs text-muted">{t("resources.noProjectSites")}</p> : (
                          <ul className="flex flex-wrap gap-1.5">
                            {p.sites.map((s) => <SiteChip key={s.id} s={s}>{editable ? <ProjectSiteUnlink projectId={p.id} siteId={s.id} /> : undefined}</SiteChip>)}
                          </ul>
                        )}
                        {editable && <div className="mt-2"><ProjectSiteLink projectId={p.id} sites={ordered.filter((s) => !linked.has(s.value)).map(({ value, label }) => ({ value, label }))} /></div>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {c.ownSites.length > 0 && (
              <div className="mt-3 border-t border-border pt-2">
                <h4 className="mb-1 text-xs font-medium text-muted">{t("resources.ownSites")}</h4>
                <ul className="flex flex-wrap gap-1.5">{c.ownSites.map((s) => <SiteChip key={s.id} s={s} />)}</ul>
              </div>
            )}
          </Card>
        );
      })}
      {orphanSites.length > 0 && (
        <Card>
          <h3 className="text-sm font-semibold">{t("resources.orphanSites")} <Badge tone="warn">{orphanSites.length}</Badge></h3>
          <p className="mb-2 text-xs text-muted">{t("resources.orphanSitesHint")}</p>
          <ul className="flex flex-wrap gap-1.5">{orphanSites.map((s) => <SiteChip key={s.id} s={s} />)}</ul>
        </Card>
      )}
    </div>
  );
}
