import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { FieldApp, type FieldProject } from "@/components/field/field-app";
import { StatusBadge } from "@/components/status-badges";
import { PageHeader } from "@/components/ui/feedback";
import { requirePage } from "@/lib/auth/guards";
import { dbAsCurrentUser } from "@/lib/auth/session";

export const metadata = { title: "Terrain" };

/** Interface terrain : saisie d'interventions hors ligne (brouillons locaux) et synchronisation explicite. */
export default async function FieldPage() {
  const user = await requirePage("field.use");
  const t = await getTranslations();
  const data = await dbAsCurrentUser(async (tx) => {
    const projects = await tx`SELECT p.id, p.code || ' — ' || p.title AS label FROM projects p
      WHERE p.archived_at IS NULL AND p.status IN ('preparation','actif','suspendu','cloture') AND app.project_write_ok(p.tenant_id, p.id)
        AND (p.manager_id = ${user.userId} OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = ${user.userId}))
      ORDER BY p.code LIMIT 200`;
    const sites = projects.length ? await tx`SELECT ps.project_id, s.id AS value, s.name AS label FROM project_sites ps JOIN sites s ON s.id = ps.site_id
      WHERE ps.project_id = ANY(${projects.map((p) => p.id as string)}) ORDER BY s.name` : [];
    const mine = await tx`SELECT i.id, i.code, i.title, i.status, i.started_on FROM interventions i
      WHERE (i.lead_id = ${user.userId} OR i.created_by = ${user.userId}) AND i.status IN ('brouillon','terminee') ORDER BY i.started_on DESC LIMIT 30`;
    return { projects, sites, mine };
  });
  const projects: FieldProject[] = data.projects.map((p) => ({
    id: String(p.id), label: String(p.label),
    sites: data.sites.filter((s) => s.project_id === p.id).map((s) => ({ value: String(s.value), label: String(s.label) })),
  }));
  return (
    <>
      <PageHeader title={t("field.title")} description={t("field.subtitle")} />
      <FieldApp userId={user.userId} projects={projects} />
      <section className="mt-8">
        <h2 className="mb-2 text-sm font-semibold">{t("field.mine")}</h2>
        {data.mine.length === 0 ? <p className="text-sm text-muted">{t("bio.itv.empty")}</p> : (
          <ul className="space-y-1 text-sm">{data.mine.map((i) => (
            <li key={String(i.id)} className="flex flex-wrap items-center gap-2"><StatusBadge kind="interventionStatus" value={String(i.status)} />
              <Link href={`/biomedical/interventions/${i.id}`} className="hover:underline">{String(i.title)}</Link><span className="text-xs text-muted">{String(i.code)}</span></li>))}</ul>
        )}
      </section>
    </>
  );
}
