import "server-only";
import type { Tx } from "@/lib/db";

/**
 * Clients → projets → sites d'exécution.
 * Un client est une organisation de type « client » ou désignée client d'au moins un projet.
 * Un même client peut porter plusieurs projets ; chaque projet a ses sites d'exécution (project_sites).
 * Les sites appartenant au client (sites.organization_id) mais rattachés à aucun de ses projets sont listés à part.
 * Lectures sous RLS : seuls les projets et sites visibles de l'utilisateur apparaissent.
 */
export type ClientSite = { id: string; name: string; city: string | null; country: string | null };
export type ClientProject = { id: string; code: string; title: string; status: string; canManage: boolean; sites: ClientSite[] };
export type ClientRow = { id: string; name: string; country: string | null; city: string | null; isClientKind: boolean;
  projects: ClientProject[]; ownSites: ClientSite[]; siteCount: number };

export async function loadClients(tx: Tx, opts: { q?: string | null; archived?: boolean } = {}): Promise<{ clients: ClientRow[]; orphanSites: ClientSite[] }> {
  const like = opts.q?.trim() ? `%${opts.q.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const orgs = await tx<{ id: string; name: string; country: string | null; city: string | null; is_client: boolean }[]>`
    SELECT o.id, o.name, o.country, o.city, 'client' = ANY(o.kinds) AS is_client FROM organizations o
    WHERE ${opts.archived ? tx`o.archived_at IS NOT NULL` : tx`o.archived_at IS NULL`}
      AND ('client' = ANY(o.kinds) OR EXISTS (SELECT 1 FROM projects p WHERE p.client_org_id = o.id))
      AND ${like ? tx`(o.name ILIKE ${like} OR EXISTS (SELECT 1 FROM projects p WHERE p.client_org_id = o.id AND (p.code ILIKE ${like} OR p.title ILIKE ${like})))` : tx`true`}
    ORDER BY o.name LIMIT 500`;
  const ids = orgs.map((o) => o.id);
  const projects = ids.length ? await tx<{ id: string; code: string; title: string; status: string; client_org_id: string; can_manage: boolean }[]>`
    SELECT p.id, p.code, p.title, p.status::text AS status, p.client_org_id, app.project_manage_ok(p.tenant_id, p.id) AS can_manage
    FROM projects p WHERE p.client_org_id = ANY(${ids}) AND p.archived_at IS NULL
    ORDER BY (p.status IN ('cloture_final','annule')), p.code` : [];
  const pids = projects.map((p) => p.id);
  const links = pids.length ? await tx<(ClientSite & { project_id: string })[]>`
    SELECT ps.project_id, s.id, s.name, s.city, s.country FROM project_sites ps JOIN sites s ON s.id = ps.site_id
    WHERE ps.project_id = ANY(${pids}) AND s.archived_at IS NULL ORDER BY s.name` : [];
  const owned = ids.length ? await tx<(ClientSite & { organization_id: string })[]>`
    SELECT s.organization_id, s.id, s.name, s.city, s.country FROM sites s
    WHERE s.organization_id = ANY(${ids}) AND s.archived_at IS NULL ORDER BY s.name` : [];
  const orphanSites = await tx<ClientSite[]>`
    SELECT s.id, s.name, s.city, s.country FROM sites s
    WHERE s.archived_at IS NULL AND s.organization_id IS NULL AND NOT EXISTS (SELECT 1 FROM project_sites ps WHERE ps.site_id = s.id)
    ORDER BY s.name LIMIT 500`;
  const site = (s: ClientSite): ClientSite => ({ id: s.id, name: s.name, city: s.city, country: s.country });

  const clients = orgs.map((o): ClientRow => {
    const prj = projects.filter((p) => p.client_org_id === o.id).map((p): ClientProject => ({
      id: p.id, code: p.code, title: p.title, status: p.status, canManage: p.can_manage,
      sites: links.filter((l) => l.project_id === p.id).map(site),
    }));
    const linked = new Set(prj.flatMap((p) => p.sites.map((s) => s.id)));
    const ownSites = owned.filter((s) => s.organization_id === o.id && !linked.has(s.id)).map(site);
    return { id: o.id, name: o.name, country: o.country, city: o.city, isClientKind: o.is_client, projects: prj, ownSites,
      siteCount: linked.size + ownSites.length };
  });
  return { clients, orphanSites: orphanSites.map(site) };
}

/**
 * Choix d'un site pour un projet (destination d'une ligne de commande…), groupé pour rester lisible :
 * 1. sites d'exécution du projet ; 2. autres sites du même client (sites du client ou de ses autres projets) ;
 * 3. le reste, groupé par client (via le propriétaire du site ou le client du projet qui l'utilise).
 */
export type SiteChoice = { value: string; label: string; group: "project" | "client" | "other"; groupLabel: string };
export type SiteChoices = { choices: SiteChoice[]; projectCode: string; clientName: string | null; projectHasSites: boolean };

export async function loadSiteChoices(tx: Tx, projectId: string): Promise<SiteChoices> {
  const [p] = await tx<{ code: string; client_org_id: string | null; client_name: string | null }[]>`
    SELECT p.code, p.client_org_id, o.name AS client_name FROM projects p LEFT JOIN organizations o ON o.id = p.client_org_id WHERE p.id = ${projectId}`;
  if (!p) return { choices: [], projectCode: "", clientName: null, projectHasSites: false };
  const rows = await tx<{ id: string; name: string; city: string | null; in_project: boolean; client_site: boolean; owner: string | null }[]>`
    SELECT s.id, s.name, s.city,
      EXISTS (SELECT 1 FROM project_sites ps WHERE ps.project_id = ${projectId} AND ps.site_id = s.id) AS in_project,
      (${p.client_org_id}::uuid IS NOT NULL AND (s.organization_id = ${p.client_org_id}
        OR EXISTS (SELECT 1 FROM project_sites ps JOIN projects op ON op.id = ps.project_id WHERE ps.site_id = s.id AND op.client_org_id = ${p.client_org_id}))) AS client_site,
      coalesce(so.name, (SELECT co.name FROM project_sites ps JOIN projects op ON op.id = ps.project_id JOIN organizations co ON co.id = op.client_org_id
        WHERE ps.site_id = s.id ORDER BY op.code LIMIT 1)) AS owner
    FROM sites s LEFT JOIN organizations so ON so.id = s.organization_id
    WHERE s.archived_at IS NULL ORDER BY s.name LIMIT 2000`;
  const choices = rows.map((r): SiteChoice => {
    const label = r.city && !r.name.toLowerCase().includes(r.city.toLowerCase()) ? `${r.name} (${r.city})` : r.name;
    if (r.in_project) return { value: r.id, label, group: "project", groupLabel: "" };
    if (r.client_site) return { value: r.id, label, group: "client", groupLabel: "" };
    return { value: r.id, label, group: "other", groupLabel: r.owner ?? "" };
  });
  const rank = { project: 0, client: 1, other: 2 } as const;
  choices.sort((a, b) => rank[a.group] - rank[b.group] || (a.groupLabel || "\uffff").localeCompare(b.groupLabel || "\uffff", "fr") || a.label.localeCompare(b.label, "fr"));
  return { choices, projectCode: p.code, clientName: p.client_name, projectHasSites: choices.some((c) => c.group === "project") };
}
